"""
Make a FAKE M Science-style estimates file to try the match-key pipeline without
real client data. Every number and metric name is invented (metrics start with
"DEMO "); only tickers, event titles, strikes and settled results come from the
PUBLIC local contract store (public/data/contracts/index.json).

    python scripts/make_demo_mscience_file.py
    python scripts/make_demo_mscience_file.py --out-dir ~/client-data

Writes OUTSIDE the repo (default ~/client-data), nothing is read from there:
  demo_mscience.csv           a FAKE raw MScience-style export (comma separated)
  demo_mscience.tsv           the same rows, tab separated
  demo_metric_crosswalk.csv   ticker,kalshi_metric_phrase,mscience_metric
  demo_mscience_expected.csv  match_key,expected_outcome,expected_rule  (answer key for tests)

Fixed seed: re-running gives byte-identical files. Run from the repo root.

Expected-file promises describe the internal synthetic records before they are
expanded into raw Estimate / Consensus / Reported export rows:
  expected_outcome is one of
    matched        clean row that should join an APPROVED Kalshi event (the
                   crosswalk is the label: approve the events first)
    no_contract    clean row, but no Kalshi event has that key
    blocked        key matches but a check stops it (expected_rule names it)
    rejected       ingest refuses the row (expected_rule names the reason)
    dropped        ingest drops it as an exact duplicate snapshot (same contract + time)
    not_asserted   annual events: whether the index gives them a quarter is up
                   to the index, so tests must not assert these
  expected_rule: ok, date_only, unit_scaled, no_contract, near_miss_metric,
    fiscal_window, unit_bracket, duplicate_snapshot, duplicate_snapshot_kept_latest, multi_update,
    key_format, key_ticker_mismatch, nonpositive_estimate, annual_event_unasserted.
Rows for OPEN events have a blank `reported` (A). Only resolved events have A,
always inside the settled ladder (between the highest strike that settled Yes
and the lowest strike that settled No).
"""
import argparse
import csv
import json
import random
import re
from datetime import datetime, timedelta, timezone
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
INDEX = ROOT / "public" / "data" / "contracts" / "index.json"
TODAY = datetime(2026, 11, 3, tzinfo=timezone.utc)

HEADER = ["match_key", "ticker", "period_end_date", "estimate_type", "estimate_ts",
          "mscience_estimate", "consensus", "reported", "unit", "tier"]

# Shape of the source file users actually receive. The app should derive its
# internal key from these columns; the synthetic export intentionally has no
# match_key column.
RAW_HEADER = [
    "METRIC_VALUE", "START_DATE", "END_DATE", "LAST_MODIFIED", "AF_METRIC_UNIT",
    "AF_YEAR_NUM", "AF_QUARTER_NUM", "DATA_FEED_NAME", "ENTITY_NAME", "ENTITY_TYPE",
    "TICKER_SYMBOL", "BLOOMBERG_CODE", "IDENTIFIERS", "METRIC_NAME", "METRIC_TYPE",
    "PERIOD", "PRODUCT_NAME",
]

# fake M Science metric name per ticker (each ticker has one KPI family in the store)
METRIC = {
    "COST": "DEMO Cardholders", "DUOL": "DEMO Paid Subs", "ETSY": "DEMO Marketplace GMS",
    "HIMS": "DEMO Subscribers", "LMT": "DEMO F35 Deliveries", "MDT": "DEMO Cardio Growth",
    "MELI": "DEMO Items Sold", "MNST": "DEMO Case Sales", "MTCH": "DEMO Payers",
    "NYT": "DEMO Subs Total", "RACE": "DEMO Shipments", "RIVN": "DEMO Deliveries",
}
TIER1 = {"COST", "MDT", "LMT", "MELI", "NYT", "RACE", "ETSY"}  # arbitrary: the rest are T2


def iso(dt):
    return dt.strftime("%Y-%m-%dT%H:%M:%SZ")


def parse_time(s):
    return datetime.strptime(s[:19], "%Y-%m-%dT%H:%M:%S").replace(tzinfo=timezone.utc)


def raw_rows(record):
    """Expand one synthetic analysis record into raw long-form export rows."""
    bits = record["match_key"].split("|")
    ticker = record["ticker"]
    metric, fy, fq = "DEMO Unknown Metric", "2026", "3"
    if len(bits) == 4:
        ticker, metric, fy, quarter = bits
        fq = quarter.removeprefix("Q")
    base = {
        "START_DATE": record["period_end_date"], "END_DATE": record["period_end_date"],
        "LAST_MODIFIED": record["estimate_ts"], "AF_METRIC_UNIT": record["unit"],
        "AF_YEAR_NUM": fy, "AF_QUARTER_NUM": fq, "DATA_FEED_NAME": "MScience Demo",
        "ENTITY_NAME": f"Demo {ticker}",
        "ENTITY_TYPE": "Public", "TICKER_SYMBOL": ticker, "BLOOMBERG_CODE": f"{ticker} US Equity",
        "IDENTIFIERS": f"DEMO-{ticker}",
        "METRIC_NAME": metric, "PERIOD": "fiscal_quarter", "PRODUCT_NAME": "analysis",
    }
    values = (("Estimate", record["mscience_estimate"]), ("Consensus", record["consensus"]), ("Reported", record["reported"]))
    # Invented no-market fixtures have no public report date. Give their
    # outcome a later timestamp so it cannot appear known at publication.
    report_date = record.get("report_date") or str(datetime.fromisoformat(record["estimate_ts"][:10]).date() + timedelta(days=7))
    return [{**base, "LAST_MODIFIED": report_date if kind == "Reported" else record["estimate_ts"],
             "METRIC_VALUE": value, "METRIC_TYPE": kind} for kind, value in values if value != ""]


def load_events():
    ev = {}
    for m in json.loads(INDEX.read_text()):
        e = ev.setdefault(m["eventId"], dict(id=m["eventId"], ticker=m["ticker"], title=m["eventTitle"],
                                             open=m["openTime"], close=m["closeTime"], report_date=m.get("reportDate"), mk=[]))
        e["mk"].append((m["strike"], m["outcome"]))
    for e in ev.values():
        e["mk"] = [(s, o) for s, o in e["mk"] if isinstance(s, (int, float))]
        if not e["mk"]:
            e["strikes"] = []
            continue
        e["mk"].sort()
        e["strikes"] = [s for s, _ in e["mk"]]
        e["resolved"] = all(o in ("yes", "no") for _, o in e["mk"])
        q = re.search(r"\bQ([1-4])\b", e["title"])
        y = re.findall(r"\b(20\d\d)\b", e["title"])
        e["q"] = int(q.group(1)) if q else None
        e["fy"] = int(y[-1]) if y else None
    return list(ev.values())


def phrases(title):
    """Kalshi metric phrase variants for the crosswalk (lowercase, no period)."""
    out = []
    par = re.search(r"\(([^)]*)\)", title)
    strip = r"\s*\b(in|for)\s+(fiscal\s+)?(Q[1-4]\s*)?(20\d\d)?\b|\s+in\s+Q[1-4]\b"
    if par:
        out.append(re.sub(strip, "", par.group(1), flags=re.I).strip().lower())
    base = re.sub(r"\([^)]*\)", "", title)
    base = re.sub(strip, "", base, flags=re.I).strip().lower()
    out.append(base)
    return [p for p in dict.fromkeys(out) if p]


def unit_for(e, strikes):
    """(unit label, divisor) so that value*divisor = base units."""
    hi = max(strikes)
    t = e["title"].lower()
    if "growth" in t:
        return "%", 1
    if "gross merchandise" in t or "gms" in t:
        return "USD (B)", 1e9
    if hi >= 1e6:
        return "COUNT (M)", 1e6
    return "COUNT", 1


def settled_range(e):
    s = e["strikes"]
    yes = [k for k, o in e["mk"] if o == "yes"]
    no = [k for k, o in e["mk"] if o == "no"]
    step = (s[-1] - s[0]) / max(len(s) - 1, 1)
    lo = max(yes) if yes else s[0] - step
    hi = min(no) if no else s[-1] + step
    return lo, hi


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--out-dir", default=str(Path.home() / "client-data"))
    args = ap.parse_args()
    if not INDEX.exists():
        raise SystemExit("contract store missing: python scripts/sync_store.py pull")
    rnd = random.Random(20261103)
    events = load_events()
    out = Path(args.out_dir).expanduser()
    out.mkdir(parents=True, exist_ok=True)

    rows = []  # (csv row dict, expected_outcome, expected_rule)

    def key_of(t, metric, fy, q):
        return f"{t}|{metric}|{fy}|Q{q}"

    def add(row, outcome, rule):
        rows.append((row, outcome, rule))

    def mk_row(e, *, metric=None, key=None, ticker=None, period_end=None, ts=None, unit=None,
               scale=None, M=None, C=None, A="auto", tier=None, date_only=False):
        t = e["ticker"]
        u, div = unit_for(e, e["strikes"])
        if scale is not None:  # override the label and keep the value consistent with it
            u, div = scale
        lo, hi = (settled_range(e) if e["resolved"] else (e["strikes"][0], e["strikes"][-1]))
        mid = (lo + hi) / 2 if e["resolved"] else (e["strikes"][0] + e["strikes"][-1]) / 2
        step = (e["strikes"][-1] - e["strikes"][0]) / max(len(e["strikes"]) - 1, 1)
        truth = rnd.uniform(lo + 0.1 * (hi - lo), hi - 0.1 * (hi - lo)) if e["resolved"] else mid
        base_m = truth + rnd.gauss(0, 0.6 * step) if M is None else M * div
        base_c = truth + rnd.gauss(0, 1.0 * step) if C is None else C * div
        close = parse_time(e["close"])
        if period_end is None:
            period_end = (close - timedelta(days=rnd.randint(18, 40))).date()
        if ts is None:
            a = parse_time(e["open"]) + timedelta(days=2)
            b = min(close - timedelta(days=2), TODAY - timedelta(days=1))
            # The public catalog can contain a future event whose opening date
            # is after this demo's fixed as-of date. Keep the invented export
            # valid rather than asking randint for a negative interval.
            ts = a if b <= a else a + timedelta(seconds=rnd.randint(0, int((b - a).total_seconds())))
        rep = ""
        if A == "auto" and e["resolved"]:
            rep = f"{truth / div:.4f}".rstrip("0").rstrip(".")
        elif A not in ("auto", None):
            rep = A
        fy, q = e["fy"], e["q"]
        metric = metric or METRIC[t]
        r = {
            "match_key": key or key_of(t, metric, fy, q),
            "ticker": ticker or t,
            "period_end_date": str(period_end),
            "estimate_type": "END_OF_QUARTER",
            "estimate_ts": ts if isinstance(ts, str) else (ts.strftime("%Y-%m-%d") if date_only else iso(ts)),
            "mscience_estimate": f"{base_m / div:.4f}".rstrip("0").rstrip("."),
            "consensus": f"{base_c / div:.4f}".rstrip("0").rstrip("."),
            "reported": rep,
            "report_date": e["report_date"] or str(close.date()),
            "unit": u,
            "tier": tier or ("T1" if t in TIER1 else "T2"),
        }
        if M is not None:
            r["mscience_estimate"] = str(M)
        if C is not None:
            r["consensus"] = str(C)
        return r

    def add_multi_updates(e):
        """Three synthetic estimates at different times for one contract-quarter and one reported value."""
        base = mk_row(e)
        start = parse_time(e["open"]) + timedelta(days=2)
        end = min(parse_time(e["close"]) - timedelta(days=2), TODAY - timedelta(days=1))
        if end <= start:
            add(base, "matched", "multi_update")
            return
        _, div = unit_for(e, e["strikes"])
        step = (e["strikes"][-1] - e["strikes"][0]) / max(len(e["strikes"]) - 1, 1) / div
        base_m, base_c = float(base["mscience_estimate"]), float(base["consensus"])
        for fraction, drift in ((0.18, -0.55), (0.52, 0.10), (0.84, 0.45)):
            row = dict(base)
            row["estimate_ts"] = iso(start + (end - start) * fraction)
            row["mscience_estimate"] = f"{base_m + drift * step + rnd.gauss(0, 0.08 * step):.4f}".rstrip("0").rstrip(".")
            row["consensus"] = f"{base_c + drift * 0.35 * step + rnd.gauss(0, 0.05 * step):.4f}".rstrip("0").rstrip(".")
            add(row, "matched", "multi_update")

    by_id = {e["id"]: e for e in events}
    # Only use KPI families covered by the synthetic metric map; the public store may include
    # unrelated tickers as it grows.
    events = [e for e in events if e["ticker"] in METRIC and e["strikes"]]
    quarterly = [e for e in events if e["q"] is not None and not re.search(r"\b(in|fiscal) 20\d\d\b", e["title"].split("(")[0]) ]
    annual = [e for e in events if e not in quarterly]

    # events reserved for edge cases (open ones: nothing to score, rules fire anyway)
    edge = {
        "KXLMT-27APRF35": "fiscal", "KXMNST-26NOVCASES": "unit_bracket",
        "KXNYT-26NOVSUBS": "ticker_mismatch", "KXRIVN-27APRDELIV": "nonpositive",
    }
    dup_event = "KXHIMS-26AUGSUBS"
    eligible_multi = [e for e in quarterly if e["resolved"] and e["id"] not in edge and e["id"] != dup_event]
    multi_update_ids = {e["id"] for e in eligible_multi[::5][:8]}

    for e in quarterly:
        eid = e["id"]
        k = key_of(e["ticker"], METRIC[e["ticker"]], e["fy"], e["q"])
        if eid in edge:
            kind = edge[eid]
            if kind == "fiscal":
                # period end a calendar quarter too early -> settlement ~190 days after it
                pe = (parse_time(e["close"]) - timedelta(days=190)).date()
                add(mk_row(e, period_end=pe), "blocked", "fiscal_window")
            elif kind == "unit_bracket":
                # 300 (M) typed as base units with the label left at base: 3e8 vs strikes -> value in $M/ M units mislabelled
                u, div = unit_for(e, e["strikes"])
                mid = (e["strikes"][0] + e["strikes"][-1]) / 2 / div
                add(mk_row(e, scale=("COUNT", 1), M=round(mid, 2), C=round(mid * 1.01, 2)), "blocked", "unit_bracket")
            elif kind == "ticker_mismatch":
                add(mk_row(e, ticker="TSLA"), "rejected", "key_ticker_mismatch")
            elif kind == "nonpositive":
                u, div = unit_for(e, e["strikes"])
                add(mk_row(e, M=-1.5 if div == 1 else -2.5), "rejected", "nonpositive_estimate")
            continue
        if eid == dup_event:
            older = mk_row(e)
            newer = mk_row(e)
            newer["estimate_ts"] = older["estimate_ts"]
            add(older, "dropped", "duplicate_snapshot")
            add(newer, "matched", "duplicate_snapshot_kept_latest")
            continue
        if eid == "KXETSY-26OCTGMS":  # $B strikes written in $M: scaled correctly, must match
            truth = None
            lo, hi = settled_range(e)
            t = rnd.uniform(lo + 0.1 * (hi - lo), hi - 0.1 * (hi - lo))
            row = mk_row(e, scale=("USD (M)", 1e6), M=round((t + rnd.gauss(0, 20e6)) / 1e6, 1),
                         C=round((t + rnd.gauss(0, 40e6)) / 1e6, 1), A=f"{t / 1e6:.1f}")
            add(row, "matched", "unit_scaled")
            continue
        if eid == "KXCOST-26MAYCARDS" or eid == "KXHIMS-26NOVSUBS":
            add(mk_row(e, date_only=True), "matched", "date_only")
            continue
        if eid in multi_update_ids:
            add_multi_updates(e)
            continue
        add(mk_row(e), "matched", "ok")
        if eid == "KXCOST-26DECCARDS":  # one word off: no contract has this metric
            add(mk_row(e, metric="DEMO Cardholders Net"), "no_contract", "near_miss_metric")

    # annual ladders: not asserted (the index decides whether a Q4 key can bind them)
    for e in annual:
        if e["fy"] is None:
            continue
        e2 = dict(e, q=4)
        add(mk_row(e2), "not_asserted", "annual_event_unasserted")

    # malformed keys and a bad ticker column (rejected at ingest)
    e = by_id["KXRIVN-26OCTDELIV"]
    r = mk_row(e)
    r["match_key"] = "RIVN-DEMO Deliveries-2026-Q3"
    add(r, "rejected", "key_format")
    r = mk_row(e)
    r["match_key"] = "RIVN|DEMO Deliveries|2026|Q5"
    add(r, "rejected", "key_format")
    r = mk_row(e)
    r["match_key"] = "RIVN|DEMO Deliveries|26|Q3"
    add(r, "rejected", "key_format")
    # exact row for the same event (the malformed ones above must not collide with it)
    add(mk_row(e), "matched", "ok")

    # no-contract fillers: past quarters nobody listed (and Tesla, which has no KPI ladders)
    seed_events = {}
    for e in events:
        seed_events.setdefault(e["ticker"], e)
    ends = {1: (3, 31), 2: (6, 30), 3: (9, 30), 4: (12, 31)}
    for t, e in sorted(seed_events.items()):
        u, div = unit_for(e, e["strikes"])
        lo, hi = e["strikes"][0] / div, e["strikes"][-1] / div
        for q in (1, 2, 3, 4):
            lvl = rnd.uniform(0.9, 1.0) * (lo + hi) / 2
            mm, cc = lvl * rnd.uniform(0.98, 1.02), lvl * rnd.uniform(0.97, 1.03)
            aa = lvl * rnd.uniform(0.97, 1.03)
            mo, dy = ends[q]
            pe = datetime(2025, mo, dy)
            ts = pe + timedelta(days=rnd.randint(40, 60), hours=rnd.randint(13, 21), minutes=rnd.randint(0, 59))
            add({
                "match_key": key_of(t, METRIC[t], 2025, q), "ticker": t, "period_end_date": str(pe.date()),
                "estimate_type": "END_OF_QUARTER", "estimate_ts": ts.strftime("%Y-%m-%dT%H:%M:%SZ"),
                "mscience_estimate": f"{mm:.4f}".rstrip("0").rstrip("."), "consensus": f"{cc:.4f}".rstrip("0").rstrip("."),
                "reported": f"{aa:.4f}".rstrip("0").rstrip("."), "unit": u,
                "tier": "T1" if t in TIER1 else "T2",
            }, "no_contract", "no_contract")
    for q in (1, 2, 3, 4):
        mo, dy = ends[q]
        pe = datetime(2025, mo, dy)
        base = rnd.uniform(330, 500)
        add({
            "match_key": key_of("TSLA", "DEMO Vehicle Deliveries", 2025, q), "ticker": "TSLA",
            "period_end_date": str(pe.date()), "estimate_type": "END_OF_QUARTER",
            "estimate_ts": (pe + timedelta(days=21, hours=15)).strftime("%Y-%m-%dT%H:%M:%SZ"),
            "mscience_estimate": f"{base:.1f}", "consensus": f"{base * 1.02:.1f}", "reported": f"{base * 0.99:.1f}",
            "unit": "COUNT (000's)", "tier": "T1",
        }, "no_contract", "no_contract")

    # Write a raw long-form export rather than the old analysis-only template.
    export_rows = [raw for r, _, _ in rows for raw in raw_rows(r)]
    for name, delim in (("demo_mscience.csv", ","), ("demo_mscience.tsv", "\t")):
        with (out / name).open("w", newline="") as f:
            w = csv.writer(f, delimiter=delim)
            w.writerow(RAW_HEADER)
            for r in export_rows:
                w.writerow([r[h] for h in RAW_HEADER])
    with (out / "demo_mscience_expected.csv").open("w", newline="") as f:
        w = csv.writer(f)
        w.writerow(["match_key", "expected_outcome", "expected_rule"])
        for r, o, rule in rows:
            w.writerow([r["match_key"], o, rule])
    # crosswalk: every Kalshi phrase variant seen for the ticker -> its fake M Science metric
    cw = []
    for e in events:
        for p in phrases(e["title"]):
            cw.append((e["ticker"], p, METRIC[e["ticker"]]))
    with (out / "demo_metric_crosswalk.csv").open("w", newline="") as f:
        w = csv.writer(f)
        w.writerow(["ticker", "kalshi_metric_phrase", "mscience_metric"])
        for t, p, m in sorted(dict.fromkeys(cw)):
            w.writerow([t, p, m])

    counts = {}
    for _, o, rule in rows:
        counts[(o, rule)] = counts.get((o, rule), 0) + 1
    print(f"wrote {len(export_rows)} FAKE raw export rows ({len(events)} Kalshi events) -> {out}")
    for (o, rule), n in sorted(counts.items()):
        print(f"  {o:13s} {rule:28s} {n}")


if __name__ == "__main__":
    main()
