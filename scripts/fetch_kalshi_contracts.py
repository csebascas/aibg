"""
Pull the FULL record of every Kalshi contract tied to one company's earnings, across all quarters, into the
local contract store (scripts/contract_store.py): metadata, 1-minute candles with bid/ask, and the trade tape.

    python scripts/fetch_kalshi_contracts.py --ticker HOOD --dry-run      # list what exists, write nothing
    python scripts/fetch_kalshi_contracts.py --ticker HOOD                # everything for Robinhood
    python scripts/fetch_kalshi_contracts.py --ticker HOOD --max-markets 5 --no-trades     # quick test
    python scripts/fetch_kalshi_contracts.py --ticker AMD --series KXEARNINGSMENTIONAMD    # any series, any company
    python scripts/fetch_kalshi_contracts.py --ticker HOOD --since 2025-10-01

Run from the repo root. Resumable: finished UTC days are kept, so a second run (or a run after Ctrl-C) only
asks for the days that were missing or still in progress. Only public series/market tickers and time ranges
leave the machine; no client data is involved. No key is needed.

Writes (git-ignored), see contract_store.py for the layout:
  public/data/contracts/kalshi/<MARKET_TICKER>/{meta.json, raw.json, trades.json, 1m/<day>.json}
  data/contracts/kalshi/<MARKET_TICKER>/{prices_1m.parquet, trades.parquet}
  public/data/contracts/index.json   (rebuilt at the end; also lists Polymarket contracts)

What Kalshi has for a company (there are NO EPS beat/miss markets on Kalshi):
  KX<T>                 quarterly KPI ladders ("Above 28.4 million funded customers in Q2 2026")  -> kind "kpi"
  KX<T>A                annual KPI ladders                                                         -> kind "kpi"
  KXEARNINGSMENTION<T>  "will the company say <word> on the earnings call" markets, one event per call -> "mention"
Built-in map: HOOD -> KXHOOD, KXHOODA, KXEARNINGSMENTIONHOOD. Use --series for any other series.

Endpoints (https://api.elections.kalshi.com/trade-api/v2), all public GETs:
  /series/{s}  /events?series_ticker=   /events/{e}      series + events (settled events are listed here too)
  /markets  /historical/markets        ?series_ticker= / ?event_ticker=   live markets / markets settled before the cutoff
  /series/{s}/markets/{m}/candlesticks      live 1-min candles   (max 5000 candles per request -> 3-day windows)
  /markets/candlesticks?market_tickers=a,b,..   batch version of the live candles, used for open markets: the cap is
                                            10,000 candles across all tickers, so 6 markets x 1 day per request
  /historical/markets/{m}/candlesticks      same as the single live path for markets settled before the cutoff
                                            (no batch version exists)
  /markets/trades  /historical/trades       trade tape; a market that was open when the cutoff was drawn has trades
                                            on BOTH, so both are read and merged by trade_id
  /historical/cutoff                        market_settled_ts and trades_created_ts decide live vs historical
Rate limit: Kalshi answers HTTP 429 beyond roughly 1-2 requests per second and keeps refusing for a while after a
burst, so the script spaces requests (--sleep), cools down on every 429 and widens the gap, then recovers slowly.
A first full pull of HOOD is a few thousand requests (tens of minutes); later runs only ask for missing days.
The two API versions differ in shape (integer cents vs "0.0700" strings vs *_dollars / *_fp fields); everything
is normalised to 0-1 floats and contract counts here.

Minute data: only minutes Kalshi returned a candle for are stored (a candle exists when something traded or the
quote changed), so a quiet market has few rows. p = trade close (null if no trade that minute), bid / ask = best
Yes bid / ask at the end of the minute, vol = contracts traded, oi = open interest.
Trades: price is always the YES price (0-1); outcome is the side the taker bought ("No" taker at 2c shows
price 0.98, outcome "No"); side is always "BUY"; tx is Kalshi's trade_id; size can be fractional.

reportDate = calendar date (US/Eastern) of the earnings release / call. For these US after-close releases that is
also the UTC date of the release itself, but NOT of the call's end time (calls end after 00:00 UTC in winter).
Derived per event, most reliable source first (reportDateSource in meta says which was used):
  1. close_time: Kalshi closes these markets as soon as the event happens (early close), so the Eastern date of the
     close_time of the resolved markets is the actual date. Majority date wins; disagreement is written to
     reportDateNote. Markets still sitting on their original scheduled expiry (close_time == expected_expiration_time)
     did not close early and are ignored for this vote.
  2. event sub_title ("On Oct 27, 2026") for a mention event that has not happened yet = the SCHEDULED call date.
  3. a KPI event not yet resolved: the date of the earnings-call event of the same company that falls 0-100 days
     after the end of the KPI quarter (calendar quarters assumed); otherwise null.
The event ticker suffix (26JUL17) and sub_title are NOT trusted for finished events: they are the date first
announced / a backstop expiry and can be wrong (see reportDateNote). KNOWN_REPORT_DATES is used only to flag
dates that do not match what the team already knows; it never sets a date.
"""
import argparse
import re
import sys
import time
from collections import Counter
from datetime import datetime, timezone
from pathlib import Path
from zoneinfo import ZoneInfo

import requests

sys.path.insert(0, str(Path(__file__).resolve().parent))
import contract_store as cs  # noqa: E402

BASE = "https://api.elections.kalshi.com/trade-api/v2"
VENUE = "kalshi"
SERIES_BY_TICKER = {"HOOD": ["KXHOOD", "KXHOODA", "KXEARNINGSMENTIONHOOD"]}
# Release dates the team already knows, used only to flag derived dates that disagree (never to set one).
KNOWN_REPORT_DATES = {"HOOD": ["2025-11-05", "2026-02-10", "2026-04-28", "2026-07-29", "2026-10-27"]}
ET = ZoneInfo("America/New_York")
WINDOW_DAYS = 3  # 3 days = 4320 one-minute candles; the API refuses more than 5000 per request
DAY = cs.DAY


# ----------------------------------------------------------------------------- HTTP
class NotFound(Exception):
    pass


class Api:
    """requests wrapper: polite spacing, retries on 429 / 5xx / network errors, request counter.

    Kalshi's limiter is bursty and also counts rejected calls: after a burst of 429s it can refuse everything for
    a minute. So a 429 triggers a real cool-down (2s, 4s, 8s ... up to 45s while it keeps happening) AND widens
    the gap between requests; the gap shrinks again slowly after a run of successes."""

    def __init__(self, interval: float):
        self.s = requests.Session()
        self.floor = self.interval = interval
        self.n = 0          # requests sent (including retries)
        self.n429 = 0
        self.t0 = time.monotonic()
        self._last = 0.0
        self._ok_streak = 0
        self._bad_streak = 0
        self._next_report = 250

    def _report(self):
        if self.n >= self._next_report:
            self._next_report += 250
            print(f"  .. {self.n} requests, {self.n429} x 429, gap {self.interval:.2f}s, {time.monotonic() - self.t0:.0f}s elapsed", flush=True)

    def get(self, path: str, **params):
        for attempt in range(12):
            wait = self._last + self.interval - time.monotonic()
            if wait > 0:
                time.sleep(wait)
            self._last = time.monotonic()
            try:
                r = self.s.get(BASE + path, params=params, timeout=60)
            except requests.RequestException:
                self.n += 1
                time.sleep(min(2 ** attempt, 30))
                continue
            self.n += 1
            self._report()
            if r.status_code == 429 or r.status_code >= 500:
                if r.status_code == 429:
                    self.n429 += 1
                    self._bad_streak += 1
                    self._ok_streak = 0
                    self.interval = min(self.interval * 1.3, 3.0)
                    time.sleep(min(2 * 2 ** (self._bad_streak - 1), 45))
                else:
                    time.sleep(min(2 ** attempt, 30))
                continue
            if r.status_code == 404:
                raise NotFound(path)
            if r.status_code != 200:
                raise RuntimeError(f"HTTP {r.status_code} {path} {params}: {r.text[:200]}")
            self._bad_streak = 0
            self._ok_streak += 1
            if self._ok_streak >= 40 and self.interval > self.floor:
                self.interval = max(self.floor, self.interval * 0.85)
                self._ok_streak = 0
            return r.json()
        raise RuntimeError(f"gave up after retries: {path} {params}")

    def pages(self, path: str, key: str, **params):
        cursor = None
        while True:
            p = dict(params)
            if cursor:
                p["cursor"] = cursor
            j = self.get(path, **p)
            yield from (j.get(key) or [])
            cursor = j.get("cursor")
            if not cursor:
                break


# ----------------------------------------------------------------------------- value normalisers
def parse_iso(s):
    return datetime.fromisoformat(s.replace("Z", "+00:00")) if s else None


def ts_of(s):
    d = parse_iso(s)
    return int(d.timestamp()) if d else None


def et_date(s):
    d = parse_iso(s)
    return d.astimezone(ET).date().isoformat() if d else None


def fnum(v):
    if v is None or v == "":
        return None
    try:
        return float(v)
    except (TypeError, ValueError):
        return None


def dollars(d, key):
    """A price as a 0-1 float whatever shape this API version used: key_dollars ("0.9800"), key as a decimal
    string ("0.0700", historical), or key as integer cents (older versions)."""
    if not isinstance(d, dict):
        return None
    v = d.get(key + "_dollars")
    if v not in (None, ""):
        x = fnum(v)
        return None if x is None else round(x, 4)
    v = d.get(key)
    x = fnum(v)
    if x is None:
        return None
    if isinstance(v, str):
        return round(x, 4)
    return round(x / 100, 4) if isinstance(v, int) or x > 1 else round(x, 4)


def qty(d, key):
    """Contract count: key_fp ("2535.29") or key (int / string)."""
    if not isinstance(d, dict):
        return None
    v = d.get(key + "_fp")
    if v in (None, ""):
        v = d.get(key)
    return fnum(v)


# ----------------------------------------------------------------------------- gather series / events / markets
def series_kind(series: dict) -> str:
    if series["ticker"].startswith("KXEARNINGSMENTION"):
        return "mention"
    scope = (series.get("product_metadata") or {}).get("scope") or ""
    if "KPI" in f"{series.get('title', '')} {scope}".upper() or "KPIs" in (series.get("tags") or []):
        return "kpi"
    return "other"


def gather(api: Api, series_ticker: str) -> dict:
    """series object, its events, and every market on both the live and the historical endpoints."""
    series = api.get(f"/series/{series_ticker}")["series"]
    events = {e["event_ticker"]: e for e in api.pages("/events", "events", series_ticker=series_ticker, limit=200)}
    markets: dict[str, dict] = {}  # ticker -> {"live": obj, "historical": obj}

    def add(src, m):
        markets.setdefault(m["ticker"], {})[src] = m

    for src, path in (("live", "/markets"), ("historical", "/historical/markets")):
        for m in api.pages(path, "markets", series_ticker=series_ticker, limit=1000):
            add(src, m)
    # safety net: an event with no market found by series (or an event only seen on a market) is asked for directly
    seen_events = {v.get("live", v.get("historical"))["event_ticker"] for v in markets.values()}
    for et in sorted(set(events) | seen_events):
        if et in seen_events:
            continue
        for src, path in (("live", "/markets"), ("historical", "/historical/markets")):
            for m in api.pages(path, "markets", event_ticker=et, limit=1000):
                add(src, m)
    for et in sorted({v.get("live", v.get("historical"))["event_ticker"] for v in markets.values()} - set(events)):
        try:
            events[et] = api.get(f"/events/{et}")["event"]
        except NotFound:
            events[et] = {"event_ticker": et, "series_ticker": series_ticker, "title": et, "sub_title": "", "synthetic": True}
    return {"series": series, "events": events, "markets": markets}


# ----------------------------------------------------------------------------- reportDate
MONTHS = {m: i + 1 for i, m in enumerate(["jan", "feb", "mar", "apr", "may", "jun", "jul", "aug", "sep", "oct", "nov", "dec"])}


def subtitle_date(text: str):
    """'On Oct 27, 2026' / 'Feb 10 , 2026' -> '2026-10-27'; None if there is no day-level date."""
    m = re.search(r"\b([A-Za-z]{3,9})\.?\s+(\d{1,2})\s*,?\s*(20\d\d)\b", text or "")
    if not m or m.group(1)[:3].lower() not in MONTHS:
        return None
    try:
        return f"{int(m.group(3)):04d}-{MONTHS[m.group(1)[:3].lower()]:02d}-{int(m.group(2)):02d}"
    except ValueError:
        return None


def suffix_date(event_ticker: str):
    """KXEARNINGSMENTIONHOOD-26JUL17 -> '2026-07-17' (None for month-only suffixes like 26JULFUNDED)."""
    m = re.search(r"-(\d{2})([A-Z]{3})(\d{2})$", event_ticker)
    if not m or m.group(2).lower() not in MONTHS:
        return None
    try:
        return f"{2000 + int(m.group(1)):04d}-{MONTHS[m.group(2).lower()]:02d}-{int(m.group(3)):02d}"
    except ValueError:
        return None


def quarter_end(*texts):
    for t in texts:
        m = re.search(r"\bQ([1-4])\s*(?:FY)?\s*(20\d\d)\b", t or "", re.I)
        if m:
            q, y = int(m.group(1)), int(m.group(2))
            return f"{y}-{['03-31', '06-30', '09-30', '12-31'][q - 1]}"
    return None


def days_apart(a: str, b: str) -> int:
    return (datetime.fromisoformat(b) - datetime.fromisoformat(a)).days


def derive_report_date(kind, ev, mkts, call_dates, company):
    """-> (reportDate | None, source, note | None). See the module docstring for the rules."""
    et = ev["event_ticker"]
    notes = []
    resolved = [m for m in mkts if (m.get("result") or "").lower() in ("yes", "no") and m.get("close_time")]
    moved = [m for m in resolved if m["close_time"] != m.get("expected_expiration_time")] or resolved
    votes = Counter(et_date(m["close_time"]) for m in moved)
    sub_d = subtitle_date(ev.get("sub_title") or "")
    suf_d = suffix_date(et) if kind == "mention" else None
    qend = quarter_end(ev.get("sub_title"), ev.get("title")) if kind == "kpi" else None
    call = None
    if qend:  # nearest known earnings call 0-100 days after the quarter ended
        near = sorted(d for d in call_dates if 0 < days_apart(qend, d) <= 100)
        call = near[0] if near else None

    derived = source = None
    if votes:
        derived, source = max(votes, key=lambda d: (votes[d], d)), "close_time"
        if len(votes) > 1:
            notes.append("resolved markets closed on different dates " + ", ".join(f"{d} x{n}" for d, n in sorted(votes.items())) + f"; used {derived}")
    elif kind == "mention" and sub_d:
        derived, source = sub_d, "event_sub_title (scheduled, not happened yet)"
    elif kind == "mention" and suf_d:
        derived, source = suf_d, "event_ticker suffix (scheduled, not happened yet)"
    elif kind == "kpi" and call:
        derived, source = call, "matched earnings call"
        notes.append(f"inferred: first known earnings call after the {qend} quarter end")
    if derived is None:
        source = "none"
        notes.append("no date known yet" + (" (annual KPI: reported with the Q4 release, not announced)" if kind == "kpi" and not qend else ""))

    if kind == "mention":
        if derived and sub_d and sub_d != derived:
            notes.append(f"ANOMALY: event sub_title says {sub_d} but the markets closed on {derived} (the event happened then); sub_title is the date first announced")
        elif not sub_d:
            notes.append("event sub_title has no parsable date")
        if derived and suf_d and suf_d != derived:
            notes.append(f"ANOMALY: event ticker suffix {et.rsplit('-', 1)[1]} ({suf_d}) is not the call date {derived}"
                         + (" (it matches the backstop expiry, not the call)" if any(m.get("expected_expiration_time", "").startswith(suf_d) for m in mkts) else ""))
    if kind == "kpi" and source == "close_time" and call and call != derived:
        notes.append(f"ANOMALY: markets closed {derived} but the matching earnings call is {call}")
    today = datetime.now(timezone.utc).date().isoformat()
    if derived and source != "close_time" and derived < today:
        notes.append(f"ANOMALY: date {derived} is in the past but the markets are not settled")
    known = KNOWN_REPORT_DATES.get(company)
    if known and derived and derived not in known:
        notes.append(f"ANOMALY: {derived} is not in the known {company} release dates {', '.join(known)}")
    return derived, source, "; ".join(notes) or None


def pick(pair: dict) -> dict:
    """A market seen on both endpoints: keep the copy that carries the result, else the live one."""
    h, l = pair.get("historical"), pair.get("live")
    if h and l:
        return h if h.get("result") and not l.get("result") else l
    return h or l


def plan(api: Api, company: str, series_tickers: list[str]) -> list[dict]:
    """Every market as {market, source, series, event, kind, reportDate, ...}, ordered series -> event date -> ticker."""
    groups = [dict(gather(api, s), kind=None) for s in series_tickers]
    for g in groups:
        g["kind"] = series_kind(g["series"])
    # earnings-call dates first (mention events), so unresolved KPI quarters can be matched to them
    by_event: dict[str, tuple] = {}
    call_dates: set[str] = set()
    for g in sorted(groups, key=lambda g: g["kind"] != "mention"):
        per_event: dict[str, list] = {}
        for pair in g["markets"].values():
            m = pick(pair)
            per_event.setdefault(m["event_ticker"], []).append(m)
        for et, mkts in per_event.items():
            rd, src, note = derive_report_date(g["kind"], g["events"][et], mkts, call_dates, company)
            by_event[et] = (rd, src, note)
            if g["kind"] == "mention" and rd:
                call_dates.add(rd)
    out = []
    for g in groups:
        for pair in g["markets"].values():
            m = pick(pair)
            rd, src, note = by_event[m["event_ticker"]]
            out.append({"market": m, "sources": sorted(pair), "series": g["series"], "event": g["events"][m["event_ticker"]],
                        "kind": g["kind"], "reportDate": rd, "reportDateSource": src, "reportDateNote": note})
    order = {s: i for i, s in enumerate(series_tickers)}
    out.sort(key=lambda x: (order[x["series"]["ticker"]], x["reportDate"] or "9999", x["event"]["event_ticker"],
                            x["market"].get("floor_strike") or 0, x["market"]["ticker"]))
    return out


# ----------------------------------------------------------------------------- meta
def map_status(m):
    result = (m.get("result") or "").lower()
    status = (m.get("status") or "").lower()
    if result in ("yes", "no"):
        return "resolved", result
    if status in ("closed", "inactive", "determined", "disputed", "amended", "settled", "finalized"):
        return "closed", None  # ended without a yes/no result (void / scalar)
    return "open", None


def build_meta(p: dict, company: str) -> tuple[dict, dict]:
    m, series, ev = p["market"], p["series"], p["event"]
    status, outcome = map_status(m)
    strike = m.get("floor_strike") if m.get("floor_strike") is not None else m.get("cap_strike")
    label = m.get("yes_sub_title") or m.get("subtitle") or m.get("title")
    sub = (ev.get("sub_title") or "").strip()
    ev_title = ev.get("title") or ev["event_ticker"]
    if sub and sub.lower() not in ev_title.lower():
        ev_title = f"{ev_title} ({sub})"
    sources = "; ".join(f"{s['name']} ({s['url']})" if s.get("url") else s["name"] for s in series.get("settlement_sources") or [] if s.get("name"))
    rules = "\n\n".join(x.strip() for x in (m.get("rules_primary"), m.get("rules_secondary")) if x and x.strip())
    meta = {
        "venue": VENUE, "id": m["ticker"], "url": None,  # no invented Kalshi URLs
        "series": series["ticker"], "seriesTitle": series.get("title"), "ticker": company, "kind": p["kind"],
        "eventId": m["event_ticker"], "eventTitle": ev_title, "title": label,
        "reportDate": p["reportDate"], "strike": strike,
        "strikeLabel": label if strike is not None else None,
        "status": status, "outcome": outcome,
        "createdAt": m.get("created_time"), "openTime": m.get("open_time"), "closeTime": m.get("close_time"),
        "volume": qty(m, "volume"), "volumeUnit": "contracts",
        "liquidity": fnum(m.get("liquidity_dollars")) if m.get("liquidity_dollars") not in (None, "") else None,
        "lastPrice": dollars(m, "last_price"),
        "rules": rules, "resolutionSource": sources or None,
        "fetchedAt": datetime.now(timezone.utc).isoformat(timespec="seconds"),
        # extras beyond REQUIRED: how reportDate was derived, and when Kalshi settled the market
        "reportDateSource": p["reportDateSource"], "reportDateNote": p["reportDateNote"],
        "settledAt": m.get("settlement_ts"),
    }
    return meta, {"series": series, "event": ev, "market": m}


# ----------------------------------------------------------------------------- minute candles and trades
class Route:
    """Which endpoint family serves one market. Starts from the cutoff rule and flips if the other one answers."""

    def __init__(self, m: dict, series: str, sources: list[str], cutoff: dict):
        self.series = series
        settled = ts_of(m.get("settlement_ts"))
        c = ts_of(cutoff.get("market_settled_ts"))
        if settled is not None and c is not None:
            self.hist = settled < c
        else:
            self.hist = sources == ["historical"]
        self.trades_cutoff = ts_of(cutoff.get("trades_created_ts"))


def candles(api: Api, m: dict, v: Route, a: int, b: int) -> list:
    for hist in (v.hist, not v.hist):
        path = (f"/historical/markets/{m['ticker']}/candlesticks" if hist
                else f"/series/{v.series}/markets/{m['ticker']}/candlesticks")
        try:
            rows = api.get(path, start_ts=a, end_ts=b, period_interval=1).get("candlesticks") or []
        except NotFound:
            continue
        v.hist = hist  # remember what worked for the next window
        return rows
    raise RuntimeError(f"candlesticks for {m['ticker']} not found on the live or the historical endpoint")


def candle_cols(rows: list) -> dict:
    cols = {k: [] for k in ("t", "p", "bid", "ask", "vol", "oi")}
    for c in rows:
        cols["t"].append(int(c["end_period_ts"]))
        cols["p"].append(dollars(c.get("price"), "close"))
        cols["bid"].append(dollars(c.get("yes_bid"), "close"))
        cols["ask"].append(dollars(c.get("yes_ask"), "close"))
        cols["vol"].append(qty(c, "volume"))
        cols["oi"].append(qty(c, "open_interest"))
    return cols


def day_windows(days: list[str]) -> list[list[str]]:
    """Missing days -> runs of consecutive days, each cut into windows of at most WINDOW_DAYS."""
    out: list[list[str]] = []
    for d in days:
        if out and cs.day_start(d) - cs.day_start(out[-1][-1]) == DAY and len(out[-1]) < WINDOW_DAYS:
            out[-1].append(d)
        else:
            out.append([d])
    return out


def pull_minutes(api: Api, m: dict, v: Route, start_ts: int, end_ts: int) -> tuple[dict, int]:
    """Request only missing / in-progress days, write each window as it arrives. -> (rows fetched this run, days requested)."""
    days = cs.days_to_fetch(VENUE, m["ticker"], start_ts, end_ts)
    fetched = {k: [] for k in ("t", "p", "bid", "ask", "vol", "oi")}
    for win in day_windows(days):
        a = max(cs.day_start(win[0]), start_ts) - 60  # one minute early so a candle ending exactly at 00:00 is kept
        b = min(cs.day_start(win[-1]) + DAY, end_ts)
        if b <= a:
            cs.write_minutes(VENUE, m["ticker"], {"t": []}, win)
            continue
        cols = candle_cols(candles(api, m, v, a, b))
        cs.write_minutes(VENUE, m["ticker"], cols, win)
        for k in fetched:
            fetched[k] += cols[k]
    return fetched, len(days)


def market_window(m: dict, now: int) -> tuple[int, int]:
    """[open_time, min(now, close_time + 1 day)). A few markets settle later than their stated close_time, so the
    later of the two is used."""
    opened = ts_of(m.get("open_time")) or ts_of(m.get("created_time"))
    closed = ts_of(m.get("close_time")) or now
    settled = ts_of(m.get("settlement_ts")) or 0
    return opened, min(now, max(closed, settled) + DAY)


BATCH_TICKERS = 6  # /markets/candlesticks allows 10,000 candles across all tickers: 6 tickers x (1 day + 1 min)


def prefetch_live(api: Api, company: str, plans: list[dict], now: int) -> None:
    """Minute candles for markets served by the LIVE endpoints, several markets per request: one request per
    (UTC day, up to 6 markets) instead of one per market per 3 days. Same data as the single-market endpoint.
    Whatever is not stored here (e.g. the batch endpoint is unavailable) is picked up per market by process()."""
    need: dict[str, list[dict]] = {}
    for p in plans:
        if p["route"].hist:
            continue
        m = p["market"]
        meta, raw = build_meta(p, company)
        cs.save_contract(meta, raw)  # write_minutes() needs the meta file to exist
        a, b = market_window(m, now)
        for d in cs.days_to_fetch(VENUE, m["ticker"], a, b):
            need.setdefault(d, []).append(p)
    failures = 0
    for d in sorted(need):  # oldest day first, so an interrupted run leaves a clean prefix
        a, b = cs.day_start(d) - 60, min(cs.day_start(d) + DAY, now)  # a minute early: keep a candle ending at 00:00
        for i in range(0, len(need[d]), BATCH_TICKERS):
            group = need[d][i:i + BATCH_TICKERS]
            try:
                j = api.get("/markets/candlesticks", market_tickers=",".join(g["market"]["ticker"] for g in group),
                            start_ts=a, end_ts=b, period_interval=1)
            except (NotFound, RuntimeError) as e:
                failures += 1
                print(f"  batch candlesticks failed for {d} ({str(e)[:90]}); those markets fall back to one request each")
                if failures >= 3:
                    print("  3 batch failures in a row: giving up on batching for this run")
                    return
                continue
            failures = 0
            got = {x["market_ticker"]: x.get("candlesticks") or [] for x in j.get("markets") or []}
            for g in group:
                tid = g["market"]["ticker"]
                if tid not in got:  # not served as a live market: leave the day for the per-market path
                    continue
                cols = candle_cols(got[tid])
                cs.write_minutes(VENUE, tid, cols, [d])
                pre = g.setdefault("pre", {"n": 0, "ba": 0, "days": 0})
                pre["n"] += len(cols["t"])
                pre["ba"] += sum(1 for x, y in zip(cols["bid"], cols["ask"]) if x is not None and y is not None)
                pre["days"] += 1


def trade_row(tr: dict):
    side = (tr.get("taker_side") or "").lower()
    return (ts_of(tr["created_time"]), tr["created_time"], dollars(tr, "yes_price"), qty(tr, "count"),
            "BUY", {"yes": "Yes", "no": "No"}.get(side), tr.get("trade_id"))


def pull_trades(api: Api, m: dict, v: Route, opened: int) -> dict:
    """Trade tape merged by trade_id. Settled before the cutoff: /historical/trades has all of it. Otherwise
    /markets/trades, plus /historical/trades if the market was already open when the trade cutoff was drawn
    (those markets have trades on both)."""
    if v.hist:
        paths = ["/historical/trades"]
    else:
        paths = ["/markets/trades"]
        if v.trades_cutoff is None or opened < v.trades_cutoff:
            paths.append("/historical/trades")
    seen: dict[str, tuple] = {}

    def read(path):
        for tr in api.pages(path, "trades", ticker=m["ticker"], limit=1000):
            seen.setdefault(tr.get("trade_id") or f"{tr['created_time']}-{len(seen)}", trade_row(tr))

    for path in paths:
        read(path)
    if not seen and (qty(m, "volume") or 0) > 0:  # volume but no trades: ask the endpoint we skipped
        for path in ("/markets/trades", "/historical/trades"):
            if path not in paths:
                read(path)
    rows = sorted(seen.values(), key=lambda r: (r[1], r[6] or ""))
    return {"t": [r[0] for r in rows], "price": [r[2] for r in rows], "size": [r[3] for r in rows],
            "side": [r[4] for r in rows], "outcome": [r[5] for r in rows], "tx": [r[6] for r in rows]}


# ----------------------------------------------------------------------------- one contract
def process(api: Api, p: dict, company: str, args, now: int) -> dict:
    m = p["market"]
    tid = m["ticker"]
    req0 = api.n
    old = p["prev"]  # meta as it was BEFORE this run (prefetch_live() may already have rewritten the file)
    meta, raw = build_meta(p, company)
    cs.save_contract(meta, raw)
    v = p["route"]

    opened, end = market_window(m, now)
    new, n_days = pull_minutes(api, m, v, opened, end)
    pre = p.get("pre") or {"n": 0, "ba": 0, "days": 0}

    trades_note = "skipped (--no-trades)"
    if not args.no_trades:
        # a market that already ended when its trades were last fetched cannot have new ones
        if old.get("trades") is not None and old.get("status") in ("resolved", "closed"):
            trades_note = f"{old['trades']['n']} (kept)"
        else:
            tr = pull_trades(api, m, v, opened)
            cs.write_trades(VENUE, tid, tr)
            traded = sum(x or 0 for x in tr["size"])
            trades_note = f"{len(tr['t'])} (size {traded:,.0f} vs market volume {meta['volume']:,.0f})"
    cs.compact_parquet(VENUE, tid)

    stored = cs.load_meta(VENUE, tid)
    n = len(new["t"]) + pre["n"]
    ba = pre["ba"] + sum(1 for b, a in zip(new["bid"], new["ask"]) if b is not None and a is not None)
    days = n_days + pre["days"]
    batched = f", {pre['days']} via batch" if pre["days"] else ""
    return {"id": tid, "points": stored["nPoints"], "new": n, "ba": ba, "days": days, "req": api.n - req0,
            "line": f"{meta['status']}{'/' + meta['outcome'] if meta['outcome'] else ''} | {stored['nPoints']} pts "
                    f"(+{n} new, bid&ask {ba}/{n}, {days} days asked{batched}) | trades {trades_note} | {api.n - req0} req"}


# ----------------------------------------------------------------------------- CLI
def print_plan(plans: list[dict]):
    cur_series = cur_event = None
    by_event = Counter(p["event"]["event_ticker"] for p in plans)
    for p in plans:
        s, e = p["series"], p["event"]
        if s["ticker"] != cur_series:
            cur_series = s["ticker"]
            n = sum(1 for q in plans if q["series"]["ticker"] == cur_series)
            print(f"\nSERIES {cur_series}  \"{s.get('title')}\"  kind={p['kind']}  events={len({q['event']['event_ticker'] for q in plans if q['series']['ticker'] == cur_series})}  markets={n}")
        if e["event_ticker"] != cur_event:
            cur_event = e["event_ticker"]
            st = Counter(map_status(q["market"])[0] for q in plans if q["event"]["event_ticker"] == cur_event)
            src = Counter("+".join(q["sources"]) for q in plans if q["event"]["event_ticker"] == cur_event)
            print(f"  EVENT {cur_event}  {by_event[cur_event]} markets  {dict(st)}  from {dict(src)}\n"
                  f"        \"{e.get('title')}\" / \"{e.get('sub_title')}\"\n"
                  f"        reportDate={p['reportDate']}  [{p['reportDateSource']}]" + (f"\n        note: {p['reportDateNote']}" if p["reportDateNote"] else ""))


def main():
    ap = argparse.ArgumentParser(description="Pull all Kalshi earnings-related contracts for one company into the local contract store.")
    ap.add_argument("--ticker", required=True, help="company ticker, e.g. HOOD (sets the meta ticker; with no --series uses the built-in map)")
    ap.add_argument("--series", nargs="+", help="Kalshi series tickers to pull, e.g. KXHOOD KXEARNINGSMENTIONHOOD")
    ap.add_argument("--since", default="2024-01-01", help="skip markets that closed before this date (YYYY-MM-DD)")
    ap.add_argument("--max-markets", type=int, help="stop after N markets (for testing)")
    ap.add_argument("--no-trades", action="store_true", help="skip the trade tape")
    ap.add_argument("--no-batch", action="store_true", help="fetch open markets' candles one market at a time (default: batched)")
    ap.add_argument("--dry-run", action="store_true", help="list series / events / markets and derived report dates; write nothing")
    ap.add_argument("--sleep", type=float, default=0.6, help="minimum seconds between requests (default 0.6; Kalshi rate-limits to roughly 1-2 per second and answers HTTP 429 beyond that; the gap widens automatically on 429)")
    args = ap.parse_args()

    company = args.ticker.upper()
    series = args.series or SERIES_BY_TICKER.get(company)
    if not series:
        sys.exit(f"no built-in series for {company}; pass --series KX... (built-in: {', '.join(SERIES_BY_TICKER)})")
    since = cs.day_start(args.since)
    api = Api(args.sleep)
    t0 = time.time()

    cutoff = api.get("/historical/cutoff")
    print(f"historical cutoff: markets settled before {cutoff.get('market_settled_ts')}, trades before {cutoff.get('trades_created_ts')}")
    plans = plan(api, company, series)
    plans = [p for p in plans if (ts_of(p["market"].get("close_time")) or since) >= since or map_status(p["market"])[0] == "open"]
    if args.max_markets:
        plans = plans[: args.max_markets]
    print_plan(plans)
    print(f"\n{len(plans)} markets, {api.n} requests so far")
    if args.dry_run:
        return

    now = cs.now_ts()
    for p in plans:
        p["prev"] = cs.load_meta(VENUE, p["market"]["ticker"]) or {}
        p["route"] = Route(p["market"], p["series"]["ticker"], p["sources"], cutoff)
    done, failed = [], []
    try:
        if not args.no_batch:
            prefetch_live(api, company, plans, now)
            print(f"live candles prefetched, {api.n} requests so far", flush=True)
        for i, p in enumerate(plans, 1):
            tid = p["market"]["ticker"]
            try:
                r = process(api, p, company, args, now)
                done.append(r)
                print(f"[{i}/{len(plans)}] {tid} | {r['line']}", flush=True)
            except Exception as e:  # keep going; the run is resumable
                failed.append((tid, str(e)))
                print(f"[{i}/{len(plans)}] {tid} | FAILED: {e}", flush=True)
    finally:
        rows = cs.rebuild_index()
        print(f"\nindex.json: {len(rows)} contracts ({sum(1 for r in rows if r['venue'] == 'kalshi')} kalshi)")
    print(f"done: {len(done)} contracts, {len(failed)} failed, {sum(r['points'] for r in done):,} minute rows stored "
          f"({sum(r['new'] for r in done):,} fetched this run), {api.n} requests ({api.n429} were 429s), {time.time() - t0:.0f}s")
    for tid, msg in failed:
        print(f"  FAILED {tid}: {msg}")
    if failed:
        sys.exit(1)


if __name__ == "__main__":
    main()
