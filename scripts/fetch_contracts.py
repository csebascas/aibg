"""
Pull the FULL data for every Polymarket earnings contract of one company (all quarters) into the
local contract store (see scripts/contract_store.py for the layout):

  - meta.json + raw.json            normalized fields + the untouched Gamma event / market / series objects
  - 1m/<UTC day>.json               1-minute Yes price, one file per UTC day, from market creation until
                                    it closes (the CLOB history stops at close; open markets: until now)
  - trades.json                     the full taker trade tape (t, price, size, side, outcome, tx)
  - data/contracts/.../*.parquet    analysis copies; public/data/contracts/index.json is rebuilt at the end

    python scripts/fetch_contracts.py --ticker HOOD              # every HOOD earnings contract since 2024-01-01
    python scripts/fetch_contracts.py --ticker HOOD AMD          # several companies
    python scripts/fetch_contracts.py --series hood-earnings     # by Polymarket series slug
    python scripts/fetch_contracts.py --ticker HOOD --dry-run    # list what would be pulled, write nothing
    python scripts/fetch_contracts.py --ticker HOOD --no-trades  # skip the trade tape
    python scripts/fetch_contracts.py --ticker HOOD --since 2025-06-01

How a company's contracts are found: every Earnings-tag (1013) event whose slug parses to the ticker
(new and old slug formats), plus every event of the series those events belong to (a company's recent
quarters sit in a series such as "hood-earnings"; older quarters often have no series at all, so the
tag events with no series are included too).

Re-runs are cheap: finished UTC days are kept and only days that were still in progress when last
fetched (an open contract's current day) are requested again. The trade tape is re-fetched in full.
Interrupted runs resume: minutes are written every few days.

Only public market ids (slugs, condition ids, token ids) leave the machine. This script never reads any
client file. Free public APIs, no key. Run from the repo root.
"""
import argparse
import re
import sys
import time
from collections import Counter
from datetime import datetime, timezone
from pathlib import Path

import requests

sys.path.insert(0, str(Path(__file__).resolve().parent))
import contract_store as cs  # noqa: E402
from fetch_markets import EARNINGS_TAG, GAMMA, PAGE, S, as_list, get, parse_slug  # noqa: E402

VENUE = "polymarket"
CLOB = "https://clob.polymarket.com/prices-history"
TRADES = "https://data-api.polymarket.com/trades"
TRADES_PAGE = 1000  # the API's maximum page size
BATCH_DAYS = 5      # minute days written per write_minutes call

SLEEP = 0.1  # seconds between requests (overridden by --sleep)
STATS = {"http": 0, "retried": 0}


# ------------------------------------------------------------------ http
def _count(resp, *_a, **_k):
    """Counts every real HTTP response, including the ones fetch_markets.get() retries."""
    STATS["http"] += 1
    if resp.status_code == 429 or resp.status_code >= 500:
        STATS["retried"] += 1


S.hooks["response"].append(_count)


def api(url, **params):
    """Polite wrapper around the shared retrying get(): small sleep, plus retries on dropped connections."""
    for attempt in range(4):
        time.sleep(SLEEP)
        try:
            return get(url, **params)
        except (requests.ConnectionError, requests.Timeout):
            if attempt == 3:
                raise
            time.sleep(2 ** attempt)


# ------------------------------------------------------------------ small helpers
def parse_dt(s):
    """Any of '2025-11-06 00:47:05+00', '2025-10-29T16:22:04.462Z', '2025-11-05T22:00:00Z' -> aware UTC datetime."""
    if not s:
        return None
    s = str(s).strip().replace(" ", "T")
    s = re.sub(r"Z$", "+00:00", s)
    s = re.sub(r"([+-]\d{2})$", r"\1:00", s)
    d = datetime.fromisoformat(s)
    return (d if d.tzinfo else d.replace(tzinfo=timezone.utc)).astimezone(timezone.utc)


def iso(s):
    d = parse_dt(s)
    return d.strftime("%Y-%m-%dT%H:%M:%SZ") if d else None


def ts_of(s):
    d = parse_dt(s)
    return int(d.timestamp()) if d else None


def utc_str(t):
    return datetime.fromtimestamp(t, timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ") if t else "-"


def to_float(v):
    try:
        return float(v)
    except (TypeError, ValueError):
        return None


# Slugs Polymarket sometimes writes with a single-digit month/day (nrix-...-2025-10-9-neg0pt85,
# hog-...-11-4-2025-1pt7). fetch_markets.parse_slug() does not match those, so this script tries a
# looser version only when parse_slug() fails. (parse_slug is shared with the TS parser; not edited here.)
_LOOSE_US = re.compile(r"^([a-z0-9.]+)-quarterly-earnings-(gaap|nongaap)-eps-(\d{1,2})-(\d{1,2})-(\d{4})-(neg)?([\dpt]+)$")
_LOOSE_ISO = re.compile(r"^([a-z0-9.]+)-quarterly-earnings-(gaap|nongaap)-eps-(\d{4})-(\d{1,2})-(\d{1,2})-(neg)?([\dpt]+)$")


def parse_slug_loose(slug):
    try:
        if m := _LOOSE_US.match(slug):
            y, mo, d, neg, num = m[5], m[3], m[4], m[6], m[7]
        elif m := _LOOSE_ISO.match(slug):
            y, mo, d, neg, num = m[3], m[4], m[5], m[6], m[7]
        else:
            return None
        v = float(num.replace("pt", "."))
        return (m[1].upper(), "GAAP" if m[2] == "gaap" else "non-GAAP",
                f"{y}-{int(mo):02d}-{int(d):02d}", -v if neg else v)
    except ValueError:
        return None


def parse_contract(market, event):
    """(ticker, eps type, report date, consensus EPS) from the market slug (event slug if it has one market), or None."""
    slugs = [market.get("slug")]
    if len(event.get("markets") or []) == 1:
        slugs.append(event.get("slug"))
    for parser in (parse_slug, parse_slug_loose):
        for s in slugs:
            if s and (p := parser(s)):
                return p
    return None


def money(v):
    s = f"{abs(v):.4f}".rstrip("0")
    whole, _, frac = s.partition(".")
    return ("-" if v < 0 else "") + "$" + whole + "." + frac.ljust(2, "0")


def strike_label(eps_type, v):
    kind = {"GAAP": "GAAP EPS", "non-GAAP": "non-GAAP EPS"}.get(eps_type, "EPS")
    return f"{kind} > {money(v)}"


# ------------------------------------------------------------------ discovery
def paged_events(**params):
    out, offset = [], 0
    while True:
        page = api(f"{GAMMA}/events", limit=PAGE, offset=offset, order="endDate", ascending="true", **params)
        if not page:
            return out
        out += page
        offset += PAGE


def scan_earnings_tag():
    """Every event under the Earnings tag, closed and open (~20 requests for the whole tag)."""
    events = {}
    for closed in ("true", "false"):
        for ev in paged_events(tag_id=EARNINGS_TAG, closed=closed):
            events[ev["slug"]] = ev
    return list(events.values())


def series_events(series_id):
    events = {}
    for closed in ("true", "false"):
        for ev in paged_events(series_id=series_id, closed=closed):
            events[ev["slug"]] = ev
    return list(events.values())


def event_ticker(ev):
    for m in ev.get("markets") or []:
        if p := parse_contract(m, ev):
            return p[0]
    return None


def discover(tickers, series_slugs, since):
    """-> list of {"event", "market", "series", "ticker"} for every market found, filtered by report date."""
    series_cache = {}  # series id -> series object without its events list

    def series_obj(sid):
        if sid not in series_cache:
            obj = api(f"{GAMMA}/series/{sid}")
            series_cache[sid] = {k: v for k, v in obj.items() if k != "events"}
        return series_cache[sid]

    chosen = {}  # event slug -> (event, series id or None, ticker hint)

    def add(ev, sid, hint):
        chosen[ev["slug"]] = (ev, sid, hint)

    if tickers:
        print("scanning the Earnings tag ...", file=sys.stderr)
        tag_events = scan_earnings_tag()
        print(f"  {len(tag_events)} events under the tag", file=sys.stderr)
        for tk in tickers:
            mine = [ev for ev in tag_events if event_ticker(ev) == tk]
            sids = []
            for ev in mine:
                s = (ev.get("series") or [])
                if s:
                    sid = str(s[0]["id"])
                    if sid not in sids:
                        sids.append(sid)
                    add(ev, sid, tk)
                else:
                    add(ev, None, tk)  # older quarters often have no series
            for sid in sids:
                for ev in series_events(sid):  # picks up series events that lack the tag
                    add(ev, sid, tk)

    for slug in series_slugs:
        found = api(f"{GAMMA}/series", slug=slug)
        if not found:
            print(f"warning: no series with slug {slug!r}", file=sys.stderr)
            continue
        sid = str(found[0]["id"])
        evs = series_events(sid)
        seen = Counter(t for t in map(event_ticker, evs) if t)
        hint = seen.most_common(1)[0][0] if seen else slug.split("-")[0].upper()
        for ev in evs:
            chosen.setdefault(ev["slug"], (ev, sid, hint))

    out, dropped = [], 0
    for ev, sid, hint in chosen.values():
        # series id from the event itself wins when the tag scan did not tell us
        if sid is None and ev.get("series"):
            sid = str(ev["series"][0]["id"])
        for m in ev.get("markets") or []:
            p = parse_contract(m, ev)
            if p and p[2] < since:
                dropped += 1
                continue
            out.append({"event": ev, "market": m, "series": series_obj(sid) if sid else None,
                        "ticker": p[0] if p else hint, "parsed": p})
    out.sort(key=lambda c: (c["ticker"], (c["parsed"] or (0, 0, ""))[2], c["market"].get("slug") or ""))
    if dropped:
        print(f"  {dropped} contract(s) dropped by --since {since}", file=sys.stderr)
    return out


# ------------------------------------------------------------------ meta
def build_meta(c, fetched_at):
    ev, m, ticker, parsed = c["event"], c["market"], c["ticker"], c["parsed"]
    ev_series = (ev.get("series") or [None])[0]
    series_slug = (ev_series or {}).get("slug") or f"{ticker.lower()}-earnings"
    series_title = (ev_series or {}).get("title") or f"{ticker} Earnings"

    prices = [to_float(p) for p in as_list(m.get("outcomePrices"))]
    last_price = prices[0] if prices else None
    closed = bool(m.get("closed"))
    resolved = closed and last_price in (0.0, 1.0)
    status = "resolved" if resolved else ("closed" if closed else "open")
    outcome = ("yes" if last_price == 1.0 else "no") if resolved else None
    close_time = iso(m.get("closedTime")) if closed and m.get("closedTime") else iso(m.get("endDate") or ev.get("endDate"))

    meta = {
        "venue": VENUE,
        "id": m.get("slug") or ev["slug"],
        "url": f"https://polymarket.com/event/{ev['slug']}",
        "series": series_slug,
        "seriesTitle": series_title,
        "ticker": ticker,
        "kind": "eps-beat" if parsed else "other",
        "eventId": ev["slug"],
        "eventTitle": ev.get("title"),
        "title": m.get("question") or ev.get("title"),
        "reportDate": parsed[2] if parsed else None,
        "strike": parsed[3] if parsed else None,
        "strikeLabel": strike_label(parsed[1], parsed[3]) if parsed else None,
        "status": status,
        "outcome": outcome,
        "createdAt": iso(m.get("createdAt") or ev.get("createdAt")),
        "openTime": iso(m.get("startDate") or ev.get("startDate")),
        "closeTime": close_time,
        # Polymarket's "volume" field. Checked against the trade tape it equals the number of SHARES the
        # takers traded, not dollars (Polymarket shows it with a $ sign). Dollars paid: meta.trades.notionalUsd.
        "volume": to_float(m.get("volume") if m.get("volume") is not None else m.get("volumeNum")) or 0.0,
        "volumeUnit": "contracts",
        "liquidity": to_float(m.get("liquidityNum") if m.get("liquidityNum") is not None else m.get("liquidity")),
        "lastPrice": last_price,
        "rules": m.get("description") or ev.get("description"),
        "resolutionSource": m.get("resolutionSource") or ev.get("resolutionSource") or None,
        "fetchedAt": fetched_at,
    }
    raw = {"event": ev, "market": m, "series": c["series"]}
    return meta, raw


# ------------------------------------------------------------------ minute prices
def fetch_minutes(meta, yes_token, now):
    """Fetch the UTC days not stored yet (or stored before they were over). Returns (days fetched, points)."""
    cid = meta["id"]
    start = min(t for t in (ts_of(meta["createdAt"]), ts_of(meta["openTime"])) if t)
    # an open market can trade past its scheduled end while it waits to resolve, so follow it until now
    end = now if meta["status"] == "open" else min(now, ts_of(meta["closeTime"]) + cs.DAY)
    todo = cs.days_to_fetch(VENUE, cid, start, end)
    pts, batch_t, batch_p, batch_days, batch_at = 0, [], [], [], None
    fetched = 0

    def flush():
        nonlocal batch_t, batch_p, batch_days, batch_at
        if batch_days:
            cs.write_minutes(VENUE, cid, {"t": batch_t, "p": batch_p}, batch_days, fetched_at=batch_at)
        batch_t, batch_p, batch_days, batch_at = [], [], [], None

    for day in todo:
        ds = cs.day_start(day)
        if batch_at is None:
            batch_at = cs.now_ts()
        # one UTC day per request: longer ranges return HTTP 400
        hist = api(CLOB, market=yes_token, startTs=ds, endTs=min(ds + cs.DAY, now), fidelity=1).get("history", [])
        batch_t += [int(h["t"]) for h in hist]
        batch_p += [h["p"] for h in hist]
        batch_days.append(day)
        pts += len(hist)
        fetched += 1
        if len(batch_days) >= BATCH_DAYS:
            flush()
    flush()
    return fetched, pts


# ------------------------------------------------------------------ trades
def fetch_trades(condition_id):
    """
    Full taker trade tape, newest first from the API, returned oldest first.
    takerOnly=true (also the API default) gives one row per matched trade; takerOnly=false adds the
    maker-side row of every fill (about 2.5x the rows, shares summing to twice the market's volume).
    The API refuses offsets above 10,000 (HTTP 400), so a tape that long is cut off and flagged.
    """
    rows, seen, offset, truncated = [], set(), 0, False
    while True:
        try:
            page = api(TRADES, market=condition_id, limit=TRADES_PAGE, offset=offset, takerOnly="true")
        except requests.HTTPError as e:
            if e.response is not None and e.response.status_code == 400 and offset > 0:
                truncated = True  # "max historical trades offset of 10000 exceeded"
                break
            raise
        if isinstance(page, dict):
            page = page.get("data", [])
        if not page:
            break
        for x in page:
            # only the documented columns; wallet and every profile field (name, pseudonym, bio, images) are dropped
            r = (int(x["timestamp"]), float(x["price"]), float(x["size"]), x.get("side"), x.get("outcome"), x.get("transactionHash"))
            if r not in seen:  # pages can overlap when trades arrive while we page through an open market
                seen.add(r)
                rows.append(r)
        offset += len(page)
    rows.sort(key=lambda r: (r[0], r[5] or ""))
    cols = {k: [r[i] for r in rows] for i, k in enumerate(("t", "price", "size", "side", "outcome", "tx"))}
    return cols, truncated


def store_trades(meta, cols, truncated):
    cs.write_trades(VENUE, meta["id"], cols)
    m = cs.load_meta(VENUE, meta["id"])
    # The store only keeps {"n": ...}; add the tape's own totals so the volume gap stays explainable.
    m["trades"] = {
        "n": len(cols["t"]),
        "takerOnly": True,
        "truncated": truncated,
        "shares": round(sum(cols["size"]), 4),
        "notionalUsd": round(sum(p * s for p, s in zip(cols["price"], cols["size"])), 2),
        "fetchedAt": utc_str(cs.now_ts()),
    }
    cs.write_json(cs.contract_dir(VENUE, meta["id"]) / "meta.json", m)


# ------------------------------------------------------------------ run
def summary_line(cid, extra=""):
    m = cs.load_meta(VENUE, cid)
    tr = (m.get("trades") or {}).get("n")
    outcome = f"/{m['outcome']}" if m.get("outcome") else ""
    return (f"  {cid}  {m['status']}{outcome}  days {len(m['days'])}  pts {m['nPoints']}  "
            f"{utc_str(m['firstT'])} -> {utc_str(m['lastT'])}  trades {tr if tr is not None else '-'}{extra}")


def process(c, args):
    now = cs.now_ts()
    meta, raw = build_meta(c, utc_str(now))
    cid = meta["id"]
    http0 = STATS["http"]
    cs.save_contract(meta, raw)
    note = ""
    yes_token = (as_list(c["market"].get("clobTokenIds")) or [None])[0]
    if yes_token:
        fetched, _ = fetch_minutes(meta, yes_token, now)
        note += f"  [+{fetched} day(s) fetched"
    else:
        note += "  [no clob token, no prices"
    if not args.no_trades and c["market"].get("conditionId"):
        cols, truncated = fetch_trades(c["market"]["conditionId"])
        store_trades(meta, cols, truncated)
        if truncated:
            note += ", TRADES TRUNCATED at the API's 10,000-offset cap"
    cs.compact_parquet(VENUE, cid)
    return summary_line(cid, f"{note}, {STATS['http'] - http0} requests]")


def main():
    global SLEEP
    ap = argparse.ArgumentParser(description="Pull every Polymarket earnings contract of a company into the local contract store.")
    ap.add_argument("--ticker", nargs="+", default=[], metavar="TICKER", help="company ticker(s), e.g. HOOD AMD")
    ap.add_argument("--series", nargs="+", default=[], metavar="SLUG", help="Polymarket series slug(s), e.g. hood-earnings")
    ap.add_argument("--since", default="2024-01-01", metavar="YYYY-MM-DD", help="skip contracts whose report date is earlier (default 2024-01-01)")
    ap.add_argument("--no-trades", action="store_true", help="skip the trade tape")
    ap.add_argument("--dry-run", action="store_true", help="list the contracts found, write nothing")
    ap.add_argument("--sleep", type=float, default=SLEEP, help="seconds between requests (default 0.1)")
    args = ap.parse_args()
    if not args.ticker and not args.series:
        ap.error("give --ticker and/or --series")
    try:
        datetime.strptime(args.since, "%Y-%m-%d")
    except ValueError:
        ap.error("--since must be YYYY-MM-DD")
    SLEEP = args.sleep

    tickers = [t.upper() for t in args.ticker]
    contracts = discover(tickers, args.series, args.since)
    if not contracts:
        print("no contracts found", file=sys.stderr)
        sys.exit(1)
    for t in tickers:
        if not any(c["ticker"] == t for c in contracts):
            print(f"warning: no contracts found for {t}", file=sys.stderr)

    if args.dry_run:
        print(f"{len(contracts)} contract(s) found (dry run, nothing written):")
        for c in contracts:
            meta, _ = build_meta(c, "")
            print(f"  {meta['ticker']:<6} {meta['reportDate'] or '-':<10} {meta['status']:<8} {meta['outcome'] or '-':<3} "
                  f"vol {meta['volume']:>11,.0f}  {meta['kind']:<8} {meta['series']:<16} {meta['id']}")
        print(f"requests made: {STATS['http']}")
        return

    print(f"{len(contracts)} contract(s):")
    failed = []
    for i, c in enumerate(contracts, 1):
        cid = c["market"].get("slug") or c["event"]["slug"]
        print(f"[{i}/{len(contracts)}] {cid}", file=sys.stderr)
        try:
            print(process(c, args), flush=True)
        except Exception as e:  # keep going; a re-run resumes where this one stopped
            failed.append(cid)
            print(f"  FAILED {cid}: {type(e).__name__}: {e}", flush=True)
    rows = cs.rebuild_index()
    poly = sum(1 for r in rows if r["venue"] == VENUE)
    print(f"index.json: {len(rows)} contracts ({poly} polymarket)")
    print(f"requests made: {STATS['http']} (including {STATS['retried']} retried after 429/5xx)")
    if failed:
        print(f"{len(failed)} contract(s) failed; re-run to resume: {', '.join(failed)}")
        sys.exit(1)


if __name__ == "__main__":
    main()
