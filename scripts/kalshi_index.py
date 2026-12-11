"""
Pass 1 of the match-key index: a deterministic parser (no AI, no network) over the LOCAL contract store.

    python scripts/kalshi_index.py build  [--crosswalk PATH] [--force]
    python scripts/kalshi_index.py update [--crosswalk PATH]
    python scripts/kalshi_index.py approve EVENT_TICKER --by NAME [--note TEXT] [--key "TICKER|Metric|2026|Q3"]   (also public/match_approvals.json)
    python scripts/kalshi_index.py reject  EVENT_TICKER --by NAME [--note TEXT]
    python scripts/kalshi_index.py crosswalk-add --ticker T --phrase "kalshi phrase" --metric "M Science metric" [--crosswalk PATH]
    python scripts/kalshi_index.py status

Reads public/data/contracts/kalshi/*/meta.json (public Kalshi text, strikes, dates; never prices) and writes
public/data/contracts/match_index.json: one row per Kalshi EVENT (schema IndexRow / MatchIndex, camelCase).

match key = TICKER|Metric|FiscalYear|Qn. The metric is M Science's name, which only the crosswalk knows:
    ~/client-data/metric_crosswalk.csv   columns: ticker,kalshi_metric_phrase,mscience_metric
The crosswalk is proprietary: it must live OUTSIDE the repo (the script refuses a path inside it) and its
contents are never printed. No crosswalk (or no row for an event) = that event stays UNLABELED.

Status flow: UNLABELED -> (parser + crosswalk row) PROPOSED -> (human `approve`) APPROVED, or REJECTED.
`update` re-parses the store but never touches an APPROVED or REJECTED row. Only APPROVED rows should join.

Fiscal vs calendar: Kalshi's "Q3 2026" is the company's own quarter. FISCAL_YE_MONTH says which month each
company's fiscal year ends; the period's expected end is compared with when the event actually settled.
Where the settled date only fits one reading, that wins; where neither (or both) fit, the event is
UNLABELED with a flag instead of a guess. Open events (no real settle date) inherit the basis only if the
same ticker has a settled event that confirmed it.

Public data only: rules text, titles, strikes, timestamps. Run from the repo root.
"""
import argparse
import calendar
import csv
import hashlib
import json
import re
import sys
import unicodedata
from datetime import datetime, timezone
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
import contract_store as cs  # noqa: E402

ROOT = cs.ROOT
STORE = cs.PUBLIC / "kalshi"
OUT = cs.PUBLIC / "match_index.json"
# Team-wide approvals, committed to git and applied by every copy of the site (src/lib/approvals.ts). Metric names are
# stored only as fingerprints; approve/reject write here as well as to the local index.
APPROVALS = ROOT / "public" / "match_approvals.json"
DEFAULT_CROSSWALK = Path.home() / "client-data" / "metric_crosswalk.csv"
INDEX_VERSION = "1"
KEY_RE = re.compile(r"^[A-Z][A-Z0-9.\-]*\|[^|]+\|\d{4}\|Q[0-4]$")  # Q0 = full fiscal year

# Month (1-12) each company's fiscal year ends. Hand-checked, small on purpose; a ticker missing here is
# flagged "unknown_fiscal_year_end" and its events stay UNLABELED unless the year is clearly calendar-safe
# (never assumed). Fiscal year is named by the calendar year it ENDS in (Costco FY2026 ends Aug 2026).
FISCAL_YE_MONTH = {
    "COST": 8, "MDT": 4, "AAPL": 9, "MSFT": 6, "NKE": 5, "ORCL": 5, "FDX": 5, "ADBE": 11, "CRM": 1,
    "NVDA": 1, "WMT": 1, "TGT": 1, "HD": 1, "LOW": 1, "BBY": 1, "DG": 1, "KR": 1, "ULTA": 1, "WSM": 1,
    "DKS": 1, "URBN": 1, "CHWY": 1, "GIS": 5, "DPZ": 12, "YUM": 12, "CMG": 12, "SBUX": 9, "DIS": 9,
    "LULU": 1, "CAKE": 12, "WEN": 12, "NFLX": 12, "TSLA": 12, "AMZN": 12, "META": 12, "GOOGL": 12,
    "DUOL": 12, "ETSY": 12, "HIMS": 12, "LMT": 12, "MELI": 12, "MNST": 12, "MTCH": 12, "NYT": 12,
    "RACE": 12, "RIVN": 12, "COIN": 12, "HOOD": 12, "ABNB": 12, "DASH": 12, "LYFT": 12, "SPOT": 12,
    "EBAY": 12, "SHOP": 12, "SOFI": 12, "AFRM": 6, "AAL": 12, "VZ": 12, "CVNA": 12, "RBLX": 12,
    "TOST": 12, "DKNG": 12, "OKTA": 1, "SE": 12, "CART": 12, "MTN": 7, "PLNT": 12, "RELY": 12,
    "PSKY": 12, "TTAN": 12,
    # Added 2026-12-04 from company filings (10-K/annual report fiscal year ends). 52/53-week years ending near
    # a month end use that month. The settlement-window check in basis_for still flags a wrong entry.
    "GOOG": 12, "AC": 12, "ALK": 12, "AXP": 12, "BA": 12, "BCE": 12, "BROS": 12, "BTSG": 12, "BULL": 12,
    "CAVA": 12, "CDE": 12, "CHYM": 12, "CRWV": 12, "DAVE": 12, "DDOG": 12, "ETOR": 12, "EVLV": 12, "F": 12,
    "FIG": 12, "FSLR": 12, "FUTU": 12, "GM": 12, "GRAB": 12, "GRND": 12, "HLT": 12, "INTC": 12, "JBLU": 12,
    "KLAR": 12, "KVYO": 12, "LIF": 12, "LMND": 12, "LOB": 12, "LUV": 12, "MAR": 12, "MCD": 12, "MNDY": 12,
    "MO": 12, "NCLH": 12, "NET": 12, "NTRA": 12, "NU": 12, "PAY": 12, "PBR": 12, "PLTR": 12, "PM": 12,
    "RDDT": 12, "RKLB": 12, "ROKU": 12, "SCHW": 12, "SEZL": 12, "SG": 12, "SHAK": 12, "SNAP": 12, "STUB": 12,
    "T": 12, "TLN": 12, "UAL": 12, "UBER": 12, "ULCC": 12, "VG": 12, "WH": 12, "WING": 12, "WK": 12,
    "YOU": 12, "ZETA": 12,
    "CCL": 11, "KMX": 2, "STZ": 2, "ATZ": 2, "ZS": 7,
    "DOL": 1, "FIVE": 1, "GTLB": 1, "IOT": 1, "PATH": 1, "VSXY": 1, "ZM": 1,
}
# "unfiscal" window, days after the expected period end that the venue settles (outline: 0-75). Companies
# report a bit before a month-end approximation of a 52/53-week quarter, so allow a few weeks early.
WINDOW = (-21, 75)

RULE_RE = re.compile(
    r"reports\s+(?P<dir>above|below|at least|at most|between|exactly)?\s*"
    r"(?P<num>\$?-?[\d][\d.,]*)\s*(?P<unit>%|million|billion|thousand|trillion|[kmbt]\b)?\s+"
    r"(?P<phrase>.+?)\s+in\s+(?:(?P<q>Q[1-4])\s+)?(?:fiscal\s+)?(?P<year>\d{4})\b",
    re.I | re.S,
)
# Older Kalshi events word the rule differently and put the year before the quarter:
#   "If Coinbase has more than 468 billion total volume in 2024 Q1"
#   "If Netflix adds 2 million subscribers or more in 2024 Q1"
LEGACY_RULE_RE = re.compile(
    r"\b(?:has|have)\s+(?P<added>added\s+)?(?P<dir>more than|at least|less than|at most)\s+"
    r"(?P<num>\$?-?[\d][\d.,]*)\s*(?P<unit>%|million|billion|thousand|trillion|[kmbt]\b)?\s+"
    r"(?P<phrase>.+?)\s+in\s+(?:(?P<year>\d{4})\s+(?P<q>Q[1-4])|(?P<q3>Q[1-4])\s+(?P<year3>\d{4}))\b"
    r"|\badds\s+(?P<num2>\$?-?[\d][\d.,]*)\s*(?P<unit2>%|million|billion|thousand|trillion|[kmbt]\b)?\s+"
    r"(?P<phrase2>.+?)\s+or more\s+in\s+(?P<year2>\d{4})\s+(?P<q2>Q[1-4])\b",
    re.I | re.S,
)
TITLE_Q_RE = re.compile(r"\bin\s+(Q[1-4])\b", re.I)


# --------------------------------------------------------------------------------------------- parsing
def norm_phrase(s: str) -> str:
    return re.sub(r"\s+", " ", s or "").strip().casefold()


def parse_rules(text: str) -> dict | None:
    """Pull direction / metric phrase / year / quarter out of one market's rules text; None if no match."""
    first = (text or "").split("\n\n")[0] if text else ""
    m = RULE_RE.search(first)
    if m:
        return {
            "direction": (m["dir"] or "").lower() or None,
            "phrase": re.sub(r"\s+", " ", m["phrase"]).strip(),
            "quarter": int(m["q"][1]) if m["q"] else None,
            "year": int(m["year"]),
        }
    m = LEGACY_RULE_RE.search(first)
    if not m:
        return None
    # "more than X" and "X or more" are both ladders of "above" strikes (at-least vs greater-than is a tie-only difference).
    direction = (m["dir"] or "").lower()
    phrase = re.sub(r"\s+", " ", m["phrase"] or m["phrase2"]).strip()
    # "adds X subscribers" / "has added X subscribers" is a net change in the quarter, not the level at its end:
    # keep the verb, or the ladder reads like a subscriber count and never pairs with a net-adds metric.
    if m["added"] or m["phrase2"]:
        phrase += " added"
    return {
        "direction": "above" if direction in ("more than", "at least", "") else "below",
        "phrase": phrase,
        "quarter": int((m["q"] or m["q2"] or m["q3"])[1]),
        "year": int(m["year"] or m["year2"] or m["year3"]),
    }


def quarter_end(fy: int, q: int, ye_month: int) -> tuple[int, int]:
    """(calendar year, month) of the last month of fiscal quarter q of fiscal year fy."""
    months_before_ye = 3 * (4 - q)
    idx = fy * 12 + (ye_month - 1) - months_before_ye
    return idx // 12, idx % 12 + 1


def days_after(y: int, mo: int, ts: int) -> float:
    end = datetime(y, mo, calendar.monthrange(y, mo)[1], tzinfo=timezone.utc).timestamp()
    return (ts - end) / 86400


def parse_value(s) -> float | None:
    """'148.5M' / '2.5 billion' / '2.64689e+09' / '10%' / '3225' -> base number (percent stays in points).
    Strings like 'above 13.5 million' describe a strike, not the reported figure, so they return None."""
    if s is None:
        return None
    m = re.fullmatch(r"\s*\$?(-?\d[\d,]*\.?\d*(?:e[+-]?\d+)?)\s*(thousand|million|billion|trillion|[KMBT%])?\s*", str(s), re.I)
    if not m:
        return None
    try:
        v = float(m[1].replace(",", ""))
    except ValueError:
        return None
    u = (m[2] or "").lower()
    return v * {"": 1, "%": 1, "k": 1e3, "thousand": 1e3, "m": 1e6, "million": 1e6, "b": 1e9, "billion": 1e9,
                "t": 1e12, "trillion": 1e12}[u]


def iso_ts(s) -> int | None:
    if not s:
        return None
    try:
        return int(datetime.fromisoformat(str(s).replace("Z", "+00:00")).timestamp())
    except ValueError:
        return None


# --------------------------------------------------------------------------------------------- crosswalk
def load_crosswalk(path: Path) -> tuple[dict, str]:
    """({(TICKER, norm phrase): mscience metric}, message). Never prints rows; the file is proprietary."""
    p = path.expanduser().resolve()
    try:
        p.relative_to(ROOT)
        sys.exit(f"refusing crosswalk inside the repo ({p}). Keep it outside, e.g. {DEFAULT_CROSSWALK}")
    except ValueError:
        pass
    if not p.exists():
        return {}, (f"no crosswalk at {path}: every event stays UNLABELED. Create it with columns "
                    "ticker,kalshi_metric_phrase,mscience_metric (outside the repo) and re-run `update`.")
    out, bad = {}, 0
    with open(p, newline="", encoding="utf-8-sig") as f:
        rd = csv.DictReader(f)
        need = {"ticker", "kalshi_metric_phrase", "mscience_metric"}
        if not need <= set(rd.fieldnames or []):
            sys.exit("crosswalk needs columns: ticker,kalshi_metric_phrase,mscience_metric")
        for i, r in enumerate(rd, start=2):
            t, ph, ms = (r["ticker"] or "").strip().upper(), norm_phrase(r["kalshi_metric_phrase"]), (r["mscience_metric"] or "").strip()
            if not t or not ph or not ms or "|" in ms:
                bad += 1  # names the line only, never the value
                print(f"crosswalk line {i}: skipped (empty field or '|' in metric)")
                continue
            if (t, ph) in out and out[(t, ph)] != ms:
                sys.exit(f"crosswalk line {i}: same ticker + phrase mapped to two different metrics")
            out[(t, ph)] = ms
    return out, f"crosswalk: {len(out)} pair(s) loaded" + (f", {bad} skipped" if bad else "")


# --------------------------------------------------------------------------------------------- build
def load_events() -> dict:
    ev = {}
    for meta in sorted(STORE.glob("*/meta.json")):
        m = json.loads(meta.read_text())
        ev.setdefault(m.get("eventId"), []).append(m)
    return ev


def basis_for(ticker: str, fy: int, q: int, settle: int | None) -> tuple[str, str | None]:
    """('fiscal'|'calendar'|'same'|'unclear'|'open', note). 'same' = fiscal year is the calendar year."""
    ye = FISCAL_YE_MONTH.get(ticker)
    if ye is None:
        return "unclear", "unknown_fiscal_year_end"
    if settle is None:
        return ("same" if ye == 12 else "open"), None
    fy_ok = WINDOW[0] <= days_after(*quarter_end(fy, q, ye), settle) <= WINDOW[1]
    if ye == 12:
        return ("same", None) if fy_ok else ("unclear", "settle_date_outside_window")
    cal_ok = WINDOW[0] <= days_after(*quarter_end(fy, q, 12), settle) <= WINDOW[1]
    if fy_ok and not cal_ok:
        return "fiscal", None
    if cal_ok and not fy_ok:
        return "calendar", "kalshi_quarter_looks_calendar"
    return "unclear", "fiscal_calendar_both_or_neither_fit"


def build_row(ms: list[dict], crosswalk: dict) -> dict:
    ms = sorted(ms, key=lambda m: (m.get("strike") is None, m.get("strike") or 0, m["id"]))
    m0 = ms[0]
    flags, ticker = [], (m0.get("ticker") or "").upper()
    parsed = [parse_rules(m.get("rules") or "") for m in ms]
    p0 = parsed[0]
    if any(p is None for p in parsed):
        flags.append("rules_not_parsed")
    elif len({(p["phrase"].casefold(), p["year"], p["quarter"]) for p in parsed}) > 1:
        flags.append("markets_disagree_on_phrase_or_period")
    dirs = {p["direction"] for p in parsed if p}
    strike_type = "ABOVE" if dirs <= {"above", None} else "RANGE"
    if strike_type == "RANGE":
        flags.append("non_above_strikes")
    strikes = sorted({float(m["strike"]) for m in ms if m.get("strike") is not None})
    # reportDate is an ISO calendar day in the normalized public metadata. A release
    # time is not available, so expose day start rather than pretending close time
    # is the report time; lead-time analysis treats this as a calendar-day boundary.
    report_days = {m.get("reportDate") for m in ms if re.fullmatch(r"\d{4}-\d{2}-\d{2}", str(m.get("reportDate") or ""))}
    report_ts = int(datetime.fromisoformat(f"{next(iter(report_days))}T00:00:00+00:00").timestamp()) if len(report_days) == 1 else None
    close_ts = max(filter(None, (iso_ts(m.get("closeTime")) for m in ms)), default=None)
    settled = [m for m in ms if m.get("status") == "resolved"]
    settle_ts = max(filter(None, (iso_ts(m.get("settledAt")) for m in settled)), default=None)
    settle_val = None
    for m in settled:  # event-level actual: every market of a settled event carries the same expiration_value
        try:
            raw = json.loads((STORE / m["id"] / "raw.json").read_text())["market"].get("expiration_value")
        except (OSError, KeyError, json.JSONDecodeError):
            continue
        v = parse_value(raw)
        if v is not None:
            settle_val = v
            break
    row = {
        "eventTicker": m0["eventId"], "marketTickers": [m["id"] for m in ms],
        "matchKey": None, "ticker": ticker, "metric": None, "fiscalYear": None, "fiscalQuarter": None,
        "kalshiTitle": m0.get("eventTitle") or "", "kalshiRulesText": (m0.get("rules") or "").split("\n\n")[0],
        "kalshiMetricPhrase": p0["phrase"] if p0 else None,
        "strikeType": strike_type, "strikes": strikes,
        "reportTs": report_ts, "closeTs": close_ts, "settlementTs": settle_ts, "settlementValue": settle_val,
        "labelSource": "PARSER", "labelStatus": "UNLABELED",
        "reviewedBy": None, "reviewedAt": None, "definitionNote": None,
        "r2Paths": [f"contracts/kalshi/{ticker}/{m['id']}" for m in ms],
        # extras beyond the shared schema (ignored by readers that only know IndexRow):
        "periodBasis": None, "parseFlags": flags, "unlabeledReason": None,
    }
    if p0 is None or "markets_disagree_on_phrase_or_period" in flags:
        row["unlabeledReason"] = "rules text not parsed with certainty"
        return row
    row["fiscalYear"] = p0["year"]
    tq = TITLE_Q_RE.search(row["kalshiTitle"])
    if p0["quarter"] is None:
        flags.append("annual_not_quarterly")
        row["fiscalQuarter"] = 0  # full fiscal year; M Science files label it AF_QUARTER_NUM 0
        row["periodBasis"] = "annual"
        return row
    if tq and tq[1].upper() != f"Q{p0['quarter']}":
        flags.append("title_quarter_disagrees_with_rules")
        row["unlabeledReason"] = "title and rules name different quarters"
        return row
    row["fiscalQuarter"] = p0["quarter"]
    basis, note = basis_for(ticker, p0["year"], p0["quarter"], settle_ts)
    row["periodBasis"] = basis
    if note:
        flags.append(note)
    row["_basis"] = basis
    return row


def finish(rows: list[dict], crosswalk: dict, cw_msg: str) -> None:
    """Second pass: open events inherit a confirmed fiscal basis; then apply the crosswalk."""
    confirmed = {}
    for r in rows:
        if r.get("_basis") in ("fiscal", "calendar", "same"):
            confirmed.setdefault(r["ticker"], set()).add(r["_basis"])
    for r in rows:
        b = r.pop("_basis", None)
        if b == "open":
            known = confirmed.get(r["ticker"], set())
            if len(known) == 1:
                r["periodBasis"] = f"{next(iter(known))}_inferred"
                r["parseFlags"].append("basis_inferred_from_settled_event")
            else:
                r["periodBasis"] = "unclear"
                r["parseFlags"].append("open_event_no_settled_evidence")
                r["unlabeledReason"] = "off-calendar fiscal year and no settled event confirms the basis"
        if b in ("unclear", "calendar") or r["periodBasis"] == "unclear":
            r["unlabeledReason"] = r["unlabeledReason"] or "fiscal vs calendar quarter not certain"
        if r["unlabeledReason"] or r["fiscalQuarter"] is None:
            continue
        ms = crosswalk.get((r["ticker"], norm_phrase(r["kalshiMetricPhrase"])))
        if ms is None:
            r["unlabeledReason"] = "no crosswalk row for this ticker + Kalshi phrase" if crosswalk else "no crosswalk loaded"
            continue
        r["metric"] = ms
        r["matchKey"] = f"{r['ticker']}|{ms}|{r['fiscalYear']}|Q{r['fiscalQuarter']}"
        r["labelStatus"] = "PROPOSED"
    print(cw_msg)


def reparse(crosswalk: dict, cw_msg: str) -> list[dict]:
    rows = [build_row(ms, crosswalk) for e, ms in sorted(load_events().items()) if e]
    finish(rows, crosswalk, cw_msg)
    return rows


def write_index(rows: list[dict]) -> None:
    rows = sorted(rows, key=lambda r: r["eventTicker"])
    cs.write_json(OUT, {"version": INDEX_VERSION, "builtAt": datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ"), "rows": rows})
    print(f"wrote {OUT}: {len(rows)} events; " + summary(rows))


def summary(rows) -> str:
    c = {}
    for r in rows:
        c[r["labelStatus"]] = c.get(r["labelStatus"], 0) + 1
    return ", ".join(f"{k} {v}" for k, v in sorted(c.items()))


def read_index() -> dict | None:
    return json.loads(OUT.read_text()) if OUT.exists() else None


# --------------------------------------------------------------------------------------------- commands
def cmd_build(a):
    old = read_index()
    if old and not a.force and any(r["labelStatus"] in ("APPROVED", "REJECTED") for r in old["rows"]):
        sys.exit("match_index.json holds APPROVED/REJECTED rows: use `update` (keeps them) or --force")
    cw, msg = load_crosswalk(a.crosswalk)
    write_index(reparse(cw, msg))


def cmd_update(a):
    old = read_index()
    cw, msg = load_crosswalk(a.crosswalk)
    new = {r["eventTicker"]: r for r in reparse(cw, msg)}
    kept = 0
    for r in (old["rows"] if old else []):
        if r["labelStatus"] in ("APPROVED", "REJECTED"):
            # Preserve the human decision, but refresh public metadata (especially
            # reportTs) from the newly parsed local contract store.
            fresh = new.get(r["eventTicker"])
            if fresh is None:
                new[r["eventTicker"]] = r  # event genuinely left the store
            else:
                for key in ("matchKey", "metric", "fiscalYear", "fiscalQuarter", "labelSource", "labelStatus", "reviewedBy", "reviewedAt", "definitionNote"):
                    fresh[key] = r.get(key)
            kept += 1
    print(f"kept {kept} reviewed row(s) unchanged")
    write_index(list(new.values()))


def review(a, status):
    idx = read_index() or sys.exit("no match_index.json yet: run `build`")
    r = next((x for x in idx["rows"] if x["eventTicker"] == a.event), None) or sys.exit(f"unknown event {a.event}")
    if status == "APPROVED":
        if a.key:
            if not KEY_RE.match(a.key):
                sys.exit("key must look like TICKER|Metric|2026|Q3")
            t, metric, fy, q = a.key.split("|")
            annual = "annual_not_quarterly" in (r.get("parseFlags") or []) or r["fiscalQuarter"] == 0
            if annual != (int(q[1]) == 0):
                sys.exit("a yearly Kalshi market needs a Q0 (full-year) key, and a quarterly one needs Q1-Q4")
            kq = 0 if annual else r["fiscalQuarter"]
            period_differs = (r["fiscalYear"] is not None and int(fy) != r["fiscalYear"]) or (kq is not None and int(q[1]) != kq)
            one_apart = not annual and r["fiscalYear"] is not None and kq is not None and abs((int(fy) * 4 + int(q[1])) - (r["fiscalYear"] * 4 + kq)) == 1
            if t != r["ticker"] or (period_differs and not (getattr(a, "period_shift", False) and one_apart)):
                sys.exit("--key disagrees with the ticker / period read from Kalshi's own text (use --period-shift for a one-quarter fiscal vs calendar label difference)")
            if period_differs:
                shift = f"M Science labels this {fy} {q}; Kalshi's text says {r['fiscalYear']} Q{r['fiscalQuarter']} (fiscal vs calendar)."
                r["kalshiFiscalLabel"] = f"{r['fiscalYear']}|Q{r['fiscalQuarter']}"
                a.note = f"{shift} {a.note or ''}".strip()
            r.update(matchKey=a.key, metric=metric, fiscalYear=int(fy), fiscalQuarter=int(q[1]), labelSource="MANUAL")
        elif not r["matchKey"]:
            sys.exit("no match key on this event: pass --key or add a crosswalk row and `update` first")
        if r["periodBasis"] == "unclear":
            print("warning: fiscal-vs-calendar basis is unclear for this event; you are vouching for it")
    r.update(labelStatus=status, reviewedBy=a.by, reviewedAt=datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ"))
    if a.note:
        r["definitionNote"] = a.note  # local only: a note can name the metric, so it never goes into the shared file
    cs.write_json(OUT, idx)
    share_decision(r, r["reviewedAt"])
    print(f"{a.event}: {status} by {a.by} (shared with the team in {APPROVALS.name})")


def check_outside_repo(path: Path) -> Path:
    p = path.expanduser().resolve()
    try:
        p.relative_to(ROOT)
        sys.exit(f"refusing crosswalk inside the repo ({p}). Keep it outside, e.g. {DEFAULT_CROSSWALK}")
    except ValueError:
        return p


def cmd_crosswalk_add(a):
    """Append one (ticker, Kalshi phrase, M Science metric) row; creates the file (and its folder) if absent.
    Idempotent for an identical pair; refuses a pair already mapped to a different metric. Never prints values."""
    p = check_outside_repo(a.crosswalk)
    t, ph, ms = a.ticker.strip().upper(), re.sub(r"\s+", " ", a.phrase).strip(), re.sub(r"\s+", " ", a.metric).strip()
    if not re.fullmatch(r"[A-Z][A-Z0-9.\-]{0,9}", t):
        sys.exit("bad ticker")
    if not ph or not ms or "|" in ms or len(ms) > 120 or len(ph) > 300:
        sys.exit("phrase and metric must be non-empty; metric max 120 chars and no '|'")
    existing, _ = load_crosswalk(p) if p.exists() else ({}, "")
    cur = existing.get((t, norm_phrase(ph)))
    if cur is not None:
        if cur == ms:
            print("crosswalk row already present")
            return
        sys.exit("this ticker + phrase is already mapped to a different metric; edit the file by hand to change it")
    new = not p.exists() or p.stat().st_size == 0
    p.parent.mkdir(parents=True, exist_ok=True)
    needs_nl = False
    if not new:
        with open(p, "rb") as f:
            f.seek(-1, 2)
            needs_nl = f.read(1) not in (b"\n", b"\r")
    with open(p, "a", newline="", encoding="utf-8") as f:
        if needs_nl:
            f.write("\n")
        w = csv.writer(f)
        if new:
            w.writerow(["ticker", "kalshi_metric_phrase", "mscience_metric"])
        w.writerow([t, ph, ms])
    print("crosswalk row added")


def metric_fingerprint(metric: str) -> str:
    """SHA-256 of the metric as keys.ts normalises it (spaces collapsed, NFC, lower case); mirrors metricFingerprint."""
    return hashlib.sha256(unicodedata.normalize("NFC", re.sub(r"\s+", " ", metric).strip()).lower().encode()).hexdigest()


def share_decision(r: dict, at: str) -> None:
    """Upsert this event's decision into the shared approvals file (one entry per Kalshi event, newest wins)."""
    data = json.loads(APPROVALS.read_text()) if APPROVALS.exists() else {"version": 1, "approvals": []}
    entry = {"eventTicker": r["eventTicker"], "status": r["labelStatus"]}
    if r["labelStatus"] == "APPROVED":
        t, metric, fy, q = r["matchKey"].split("|")
        entry.update(ticker=t, fiscalYear=int(fy), fiscalQuarter=int(q[1]), metricSha256=metric_fingerprint(metric),
                     kalshiFiscalLabel=r.get("kalshiFiscalLabel"))
    entry.update(by=r.get("reviewedBy"), at=at)
    data["approvals"] = sorted([x for x in data["approvals"] if x["eventTicker"] != r["eventTicker"]] + [entry], key=lambda x: x["eventTicker"])
    APPROVALS.write_text(json.dumps(data, indent=1) + "\n")


def cmd_status(a):
    idx = read_index() or sys.exit("no match_index.json yet")
    print(f"{len(idx['rows'])} events; {summary(idx['rows'])}")


def main():
    ap = argparse.ArgumentParser(description=__doc__.split("\n\n")[0])
    sub = ap.add_subparsers(dest="cmd", required=True)
    for n in ("build", "update"):
        p = sub.add_parser(n)
        p.add_argument("--crosswalk", type=Path, default=DEFAULT_CROSSWALK)
        if n == "build":
            p.add_argument("--force", action="store_true")
    for n in ("approve", "reject"):
        p = sub.add_parser(n)
        p.add_argument("event")
        p.add_argument("--by", required=True)
        p.add_argument("--note")
        if n == "approve":
            p.add_argument("--key")
            p.add_argument("--period-shift", action="store_true", help="allow a key one quarter off Kalshi's label (fiscal vs calendar)")
    p = sub.add_parser("crosswalk-add")
    p.add_argument("--ticker", required=True)
    p.add_argument("--phrase", required=True)
    p.add_argument("--metric", required=True)
    p.add_argument("--crosswalk", type=Path, default=DEFAULT_CROSSWALK)
    sub.add_parser("status")
    a = ap.parse_args()
    {"build": cmd_build, "update": cmd_update, "status": cmd_status, "crosswalk-add": cmd_crosswalk_add,
     "approve": lambda x: review(x, "APPROVED"), "reject": lambda x: review(x, "REJECTED")}[a.cmd](a)


if __name__ == "__main__":
    main()
