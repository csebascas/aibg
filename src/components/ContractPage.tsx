import { ReactNode, useEffect, useMemo, useRef, useState } from "react";
import { ContractMeta, ContractSummary, Trade, loadIndex, loadMeta, loadMinutes, loadTrades, periodGuess } from "../lib/contracts";
import { Pt, lastAtOrBefore, rowStats } from "../lib/rowStats";
import { Band, ContractChart, Range, viewFor } from "./ContractChart";
import {
  EventInfo, SeriesInfo, VENUE_NAME, contractHash, dayStartOf, defaultContract, defaultMarket, fmtDay, fmtDuration, fmtMoney, fmtNum,
  fmtPct, fmtUtc, isHttp, marketLabel, paidPrice, parseRoute, seriesOfTicker, sortStrikes, tickersOf, venueColor,
} from "./contractNav";

// ── tiny async hook: key = what is loaded; null = nothing to load yet ──
function useAsync<T>(key: string | null, fn: () => Promise<T>) {
  const [st, setSt] = useState<{ key: string | null; data?: T; error?: string }>({ key: null });
  const [tick, setTick] = useState(0);
  useEffect(() => {
    if (key === null) return;
    let alive = true;
    fn().then(
      (data) => alive && setSt({ key, data }),
      (e) => alive && setSt({ key, error: String(e?.message ?? e) }),
    );
    return () => { alive = false; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key, tick]);
  const cur = st.key === key && key !== null ? st : null;
  return { data: cur?.data, error: cur?.error, loading: !cur, reload: () => { setSt({ key: null }); setTick((t) => t + 1); } };
}

const go = (m: Pick<ContractSummary, "venue" | "id">) => { window.location.hash = contractHash(m).slice(1); };
const eventLabel = (ev: EventInfo, withYear: boolean) => (ev.date ? fmtDay(ev.date, withYear) : ev.title.slice(0, 24));
const periodLabel = (date: string | null) => { const p = periodGuess(date); return p ? `${p} results (assumes calendar fiscal year)` : "report period unknown"; };

/** Outcome with an icon AND words (never color alone): beat = green ●, missed = red ✕, open = hollow ○. */
function Outcome({ status, outcome, kind }: { status: string; outcome: "yes" | "no" | null; kind: string }) {
  if (status === "resolved" && outcome === "yes") return <span className="flag-beat"><span aria-hidden>● </span>{kind === "eps-beat" ? "Beat (resolved Yes)" : "Resolved Yes"}</span>;
  if (status === "resolved" && outcome === "no") return <span className="flag-miss"><span aria-hidden>✕ </span>{kind === "eps-beat" ? "Missed (resolved No)" : "Resolved No"}</span>;
  if (status === "resolved") return <span className="flag-open">Resolved (outcome not stored)</span>;
  return <span className="flag-open"><span aria-hidden>○ </span>{status === "open" ? "Open: still trading" : "Trading closed, not resolved yet"}</span>;
}

/** Short glyph + word for compact spots (chips, lists). */
function Glyph({ status, outcome, kind }: { status: string; outcome: "yes" | "no" | null; kind?: string }) {
  if (status === "resolved" && outcome === "yes") return <span className="flag-beat" title="Resolved Yes"><span aria-hidden>●</span> {kind === "eps-beat" ? "Beat" : "Yes"}</span>;
  if (status === "resolved" && outcome === "no") return <span className="flag-miss" title="Resolved No"><span aria-hidden>✕</span> {kind === "eps-beat" ? "Missed" : "No"}</span>;
  return <span className="flag-open" title={status === "open" ? "Open" : "Not resolved"}><span aria-hidden>○</span> {status === "resolved" ? "Resolved" : "Open"}</span>;
}

/** Neutral on purpose: in this repo blue = Polymarket and orange = Kalshi, so a company badge takes neither. */
function Badge({ ticker }: { ticker: string }) {
  return <div className="cp-badge" style={{ fontSize: ticker.length > 4 ? 12 : 14 }} aria-hidden>{ticker}</div>;
}

function Fact({ k, v, hint, sub }: { k: string; v: ReactNode; hint: string; sub?: ReactNode }) {
  return (
    <div className="cp-fact">
      <div className="k">{k}</div>
      <div className="v">{v}</div>
      {sub && <div className="sub">{sub}</div>}
      <div className="s">{hint}</div>
    </div>
  );
}

// ── page ──

export function ContractPage({ route }: { route: string }) {
  const idx = useAsync("index", loadIndex);
  const index = idx.data; // ContractSummary[] | null (null = nothing fetched yet)

  if (idx.loading) return <div className="card card-pad cp-msg">Loading the contract index…</div>;
  if (!index || index.length === 0) {
    return (
      <div className="card card-pad cp-msg">
        <h3 style={{ margin: "0 0 6px" }}>No contracts fetched yet</h3>
        <p style={{ margin: "0 0 10px", color: "var(--ink-2)" }}>
          This tab reads the local contract store (<code>public/data/contracts/</code>, git-ignored). Fill it from the repo root, then refresh this page:
        </p>
        <pre className="cp-code">{`python scripts/fetch_contracts.py --ticker HOOD
python scripts/fetch_kalshi_contracts.py --ticker HOOD`}</pre>
        <p style={{ margin: "10px 0 0", color: "var(--muted)", fontSize: 12.5 }}>Swap HOOD for any ticker. Only public market data is stored here, never client data.</p>
      </div>
    );
  }
  return <Browser index={index} route={route} />;
}

function Browser({ index, route }: { index: ContractSummary[]; route: string }) {
  const parsed = parseRoute(route);
  const selected = parsed ? index.find((m) => m.venue === parsed.venue && m.id === parsed.id) : undefined;
  const current = selected ?? (parsed ? undefined : defaultContract(index));
  const tickers = useMemo(() => tickersOf(index), [index]);

  if (!current) {
    const d = defaultContract(index);
    return (
      <div className="card card-pad cp-msg">
        <h3 style={{ margin: "0 0 6px" }}>That contract is not in the local index</h3>
        <p style={{ margin: "0 0 10px", color: "var(--ink-2)" }}>
          <code>{parsed?.venue}/{parsed?.id}</code> has not been fetched (or the link is mistyped). Re-run the fetch script for its ticker, then refresh.
        </p>
        {d && <a className="btn" href={contractHash(d)}>Open {d.ticker} instead</a>}
      </div>
    );
  }

  const seriesList = seriesOfTicker(index, current.ticker);
  const series = seriesList.find((s) => s.key === `${current.venue}:${current.series}`)!;
  const ev = series.events.find((e) => e.id === current.eventId)!;
  const strikes = ev.markets.length > 1 ? sortStrikes(ev.markets) : [];
  const related = current.venue === "polymarket" && current.kind === "eps-beat" ? relatedKalshi(index, current) : [];
  const hasAside = strikes.length > 0 || related.length > 0;

  return (
    <div className="cp">
      <div className="cp-picker card">
        <label className="cp-pick">
          <span className="label-sm">Company</span>
          <select className="sel" value={current.ticker} onChange={(e) => { const d = defaultContract(index, e.target.value); if (d) go(d); }} aria-label="Company ticker">
            {tickers.map((t) => <option key={t} value={t}>{t}</option>)}
          </select>
        </label>
        <div className="cp-series" role="group" aria-label="Contract series">
          <span className="label-sm">Series</span>
          {seriesList.map((s) => {
            const latest = s.events[s.events.length - 1];
            const target = defaultMarket(latest);
            return (
              <a key={s.key} className="cp-pill" href={contractHash(target)} aria-current={s.key === series.key ? "true" : undefined}
                title={`${VENUE_NAME[s.venue]} · ${s.events.length} event${s.events.length === 1 ? "" : "s"}`}>
                <span className={`venue-dot ${VENUE_NAME[s.venue]}`} />{s.title}
                <span className="cnt">{s.events.length}</span>
              </a>
            );
          })}
        </div>
      </div>

      <div className={`cp-grid${hasAside ? "" : " no-aside"}`}>
        <ContractView key={`${current.venue}/${current.id}`} summary={current} event={ev} chips={<EventChips series={series} current={ev} />} />
        {hasAside && (
          <aside className="cp-aside">
            {strikes.length > 0 && <StrikeList event={ev} markets={strikes} selectedId={current.id} />}
            {related.length > 0 && <RelatedKalshi groups={related} />}
          </aside>
        )}
      </div>
    </div>
  );
}

// ── event chips + Past dropdown ──

const CHIPS = 4;

function EventChips({ series, current }: { series: SeriesInfo; current: EventInfo }) {
  const [open, setOpen] = useState(false);
  const wrap = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!open) return;
    const away = (e: MouseEvent) => { if (!wrap.current?.contains(e.target as Node)) setOpen(false); };
    const esc = (e: KeyboardEvent) => { if (e.key === "Escape") setOpen(false); };
    document.addEventListener("mousedown", away);
    document.addEventListener("keydown", esc);
    return () => { document.removeEventListener("mousedown", away); document.removeEventListener("keydown", esc); };
  }, [open]);
  useEffect(() => setOpen(false), [current.id]);

  const years = new Set(series.events.map((e) => e.date?.slice(0, 4)));
  const withYear = years.size > 1;
  const chips = series.events.slice(-CHIPS);
  const past = series.events.filter((e) => e.status === "resolved").reverse();
  const pastSelected = current.status === "resolved" && !chips.some((c) => c.id === current.id);

  return (
    <div className="cp-chips" aria-label="Report dates">
      {past.length > 0 && (
        <div className="cp-past" ref={wrap}>
          <button className="cp-chip" aria-expanded={open} aria-haspopup="true" aria-pressed={pastSelected} onClick={() => setOpen(!open)}>
            {pastSelected ? eventLabel(current, withYear) : "Past"} <span aria-hidden>▾</span>
          </button>
          {open && (
            <div className="cp-menu card" role="menu">
              <div className="cp-menu-h">All resolved reports (newest first) · dates are UTC</div>
              {past.map((e) => (
                <a key={e.id} role="menuitem" className="cp-menu-item" href={contractHash(defaultMarket(e))} aria-current={e.id === current.id ? "true" : undefined}>
                  <span className="d">{e.date ? fmtDay(e.date, true) : e.title}</span>
                  <span className="p">{periodLabel(e.date)}</span>
                  <span className="o">{e.markets.length === 1 ? <Glyph status={e.status} outcome={e.outcome} kind={series.kind} /> : <span className="flag-open">{e.markets.length} markets</span>}</span>
                </a>
              ))}
            </div>
          )}
        </div>
      )}
      {chips.map((e) => (
        <a key={e.id} className="cp-chip" href={contractHash(defaultMarket(e))} aria-current={e.id === current.id ? "true" : undefined}
          title={`${e.date ?? ""} · ${periodLabel(e.date)}${e.status === "resolved" && e.markets.length === 1 ? (e.outcome === "yes" ? " · resolved Yes" : e.outcome === "no" ? " · resolved No" : "") : e.status === "resolved" ? "" : " · not resolved yet"}`}>
          {eventLabel(e, withYear)}
          {e.markets.length === 1 && <span className={`g ${e.outcome === "yes" ? "yes" : e.outcome === "no" ? "no" : "open"}`} aria-label={e.outcome === "yes" ? "resolved Yes" : e.outcome === "no" ? "resolved No" : "not resolved"}>{e.outcome === "yes" ? "●" : e.outcome === "no" ? "✕" : "○"}</span>}
        </a>
      ))}
    </div>
  );
}

// ── aside: strikes of a many-market event, and Kalshi contracts for the same release ──

function StrikeList({ event, markets, selectedId }: { event: EventInfo; markets: ContractSummary[]; selectedId: string }) {
  const [q, setQ] = useState("");
  const shown = q ? markets.filter((m) => marketLabel(m).toLowerCase().includes(q.toLowerCase())) : markets;
  return (
    <section className="card card-pad cp-side">
      <h4>Markets in this event ({markets.length})</h4>
      <div className="label-sm" style={{ marginBottom: 6 }}>{event.title}. Each row is its own Yes/No question; pick one to chart it.</div>
      {markets.length > 10 && <input className="search" style={{ maxWidth: "none", width: "100%", marginBottom: 6 }} placeholder="Filter…" value={q} onChange={(e) => setQ(e.target.value)} aria-label="Filter markets" />}
      <div className="cp-list">
        {shown.map((m) => (
          <a key={m.id} href={contractHash(m)} className="cp-row" aria-current={m.id === selectedId ? "true" : undefined}>
            <span className="n">{marketLabel(m)}</span>
            <span className="pr">{fmtPct(m.lastPrice)}</span>
            <span className="o"><Glyph status={m.status} outcome={m.outcome} kind={m.kind} /></span>
          </a>
        ))}
        {shown.length === 0 && <div className="label-sm">No match.</div>}
      </div>
      <div className="label-sm" style={{ marginTop: 6 }}>Percent = last price the venue reported.</div>
    </section>
  );
}

interface RelatedGroup { eventId: string; title: string; seriesTitle: string; date: string | null; markets: ContractSummary[] }

function relatedKalshi(index: ContractSummary[], cur: ContractSummary): RelatedGroup[] {
  const base = dayStartOf(cur.reportDate);
  if (base === null) return [];
  const by = new Map<string, RelatedGroup>();
  for (const m of index) {
    if (m.venue !== "kalshi" || m.ticker !== cur.ticker) continue;
    const d = dayStartOf(m.reportDate);
    if (d === null || Math.abs(d - base) > 7 * 86400) continue;
    const g = by.get(m.eventId) ?? { eventId: m.eventId, title: m.eventTitle || m.title, seriesTitle: m.seriesTitle || m.series, date: m.reportDate, markets: [] };
    g.markets.push(m);
    by.set(m.eventId, g);
  }
  return [...by.values()].sort((a, b) => (a.date ?? "").localeCompare(b.date ?? "") || a.title.localeCompare(b.title));
}

function RelatedKalshi({ groups }: { groups: RelatedGroup[] }) {
  const [all, setAll] = useState<Set<string>>(new Set());
  return (
    <section className="card card-pad cp-side">
      <h4>Kalshi contracts about the same earnings release</h4>
      <div className="label-sm" style={{ marginBottom: 8 }}>Same ticker, report date within 7 days. Other questions about the same event, not the same question as this Polymarket contract.</div>
      {groups.map((g) => {
        const sorted = [...g.markets].sort((a, b) => (b.volume ?? 0) - (a.volume ?? 0));
        const more = !all.has(g.eventId) && sorted.length > 8;
        return (
          <div key={g.eventId} className="cp-rel">
            <div className="cp-rel-h"><span className="venue-dot Kalshi" />{g.title}</div>
            <div className="label-sm">{g.seriesTitle} · {g.date ? fmtDay(g.date, true) : ""} · {g.markets.length} market{g.markets.length === 1 ? "" : "s"}</div>
            <div className="cp-rel-list">
              {(more ? sorted.slice(0, 8) : sorted).map((m) => (
                <a key={m.id} className="cp-tag" href={contractHash(m)} title={`${m.title} · last ${fmtPct(m.lastPrice)}`}>{marketLabel(m)} <b>{fmtPct(m.lastPrice)}</b></a>
              ))}
              {more && <button className="cp-tag more" onClick={() => setAll(new Set(all).add(g.eventId))}>Show all {sorted.length}</button>}
            </div>
          </div>
        );
      })}
    </section>
  );
}

// ── one contract: header, price, chart, details ──

const CHANGE_WORDS: Record<Exclude<Range, "ALL">, string> = { "1H": "over the last hour", "6H": "over the last 6 hours", "1D": "over the last day", "1W": "over the last week", "1M": "over the last month" };

function ContractView({ summary, event, chips }: { summary: ContractSummary; event: EventInfo; chips: ReactNode }) {
  const key = `${summary.venue}/${summary.id}`;
  const metaQ = useAsync(key, () => loadMeta(summary.venue, summary.id));
  const meta = metaQ.data;
  const minQ = useAsync(meta ? `${key}:m` : null, () => loadMinutes(meta!));
  const tradeQ = useAsync(meta ? `${key}:t` : null, () => loadTrades(meta!));
  const [range, setRange] = useState<Range>("ALL");
  const [zoom, setZoom] = useState<[number, number] | null>(null);

  const { points, bands } = useMemo(() => {
    const pts: Pt[] = [], bs: Band[] = [];
    for (const m of minQ.data ?? []) {
      if (m.p !== null && m.p !== undefined) pts.push({ t: m.t, p: m.p });
      if (m.bid !== null && m.bid !== undefined && m.ask !== null && m.ask !== undefined) bs.push({ t: m.t, bid: m.bid, ask: m.ask });
    }
    return { points: pts, bands: bs };
  }, [minQ.data]);

  const s = meta ?? summary;
  const dayStart = dayStartOf(s.reportDate);
  const color = venueColor(s.venue);
  const resolved = s.status === "resolved";
  const link = isHttp(s.url) ? s.url : null;

  // the stored span covers every minute row, including Kalshi minutes that only have a bid/ask
  const rows = minQ.data ?? [];
  const firstT = rows.length ? rows[0].t : null, lastT = rows.length ? rows[rows.length - 1].t : null;
  const view = firstT !== null && lastT !== null ? (zoom ?? viewFor(range, firstT, lastT)) : null;

  // headline number and its change over the visible window
  const head = (() => {
    if (!rows.length || !view) return null;
    const preReport = resolved && dayStart !== null; // a settled market ends at ~0% or ~100%, which says nothing: show the pre-report price
    const endT = preReport ? dayStart! : lastT!;
    const endPt = lastAtOrBefore(points, endT);
    const winEnd = Math.min(view[1], endT);
    const startPt = lastAtOrBefore(points, view[0]) ?? points[0];
    const winEndPt = lastAtOrBefore(points, winEnd);
    const change = endPt && startPt && winEndPt && winEnd > view[0] ? (winEndPt.p - startPt.p) * 100 : null;
    const words = zoom ? "in the zoomed window" : view[0] <= firstT! ? "since the first stored price" : CHANGE_WORDS[range as Exclude<Range, "ALL">];
    return { price: endPt?.p ?? null, asOf: endPt?.t ?? null, preReport, change, words };
  })();

  const reads = useMemo(() => (dayStart !== null && points.length ? rowStats(points, dayStart).reads : null), [points, dayStart]);

  return (
    <>
      <section className="card cp-main">
        <div className="cp-head">
          <Badge ticker={s.ticker} />
          <div className="cp-titles">
            {event.markets.length > 1 && <div className="label-sm">{s.eventTitle}</div>}
            <h3 className="cp-title">{s.title}</h3>
            <div className="cp-subline">
              <span className={`venue-dot ${VENUE_NAME[s.venue]}`} />{VENUE_NAME[s.venue]} · {s.seriesTitle}
              {s.reportDate && <> · report date {s.reportDate}{dateSourceOf(s).reportDateSource === "close_time" && " (from close time)"}</>}
              {link && <> · <a href={link} target="_blank" rel="noreferrer">View on {VENUE_NAME[s.venue]} ↗</a></>}
            </div>
          </div>
        </div>
        {chips}

        {metaQ.error ? (
          <div className="cp-msg"><b>Could not load this contract.</b> <span className="label-sm">{metaQ.error}</span><div style={{ marginTop: 8 }}><button className="btn" onClick={metaQ.reload}>Try again</button></div></div>
        ) : !meta || minQ.loading ? (
          <div className="cp-msg label-sm">{minQ.error ? <>Could not load the minute prices: {minQ.error} <button className="btn" onClick={minQ.reload}>Try again</button></> : "Loading prices…"}</div>
        ) : !rows.length || !view || !head ? (
          <div className="cp-msg">
            <b>No minute prices are stored for this contract.</b>
            <div className="label-sm" style={{ marginTop: 4 }}>The fetch found no price history (a market that never traded, or only the last price: {fmtPct(s.lastPrice, 1)}). Re-run the fetch script to try again.</div>
          </div>
        ) : (
          <>
            <div className="cp-price">
              <span className="cp-big" style={{ color }}>{fmtPct(head.price ?? s.lastPrice)} chance</span>
              {head.change !== null && (
                <span className={`cp-delta ${Math.abs(head.change) < 0.05 ? "flat" : head.change > 0 ? "up" : "down"}`} title="pts = percentage points: a move from 55% to 80% is 25 pts">
                  {Math.abs(head.change) < 0.05 ? "–" : head.change > 0 ? "▲" : "▼"} {Math.abs(head.change) >= 1 ? Math.round(Math.abs(head.change)) : Math.abs(head.change).toFixed(1)} pts
                  <span className="w"> {head.words}{head.preReport ? ", up to the report day" : ""}</span>
                </span>
              )}
              <span className="cp-status"><Outcome status={s.status} outcome={s.outcome} kind={s.kind} /></span>
            </div>
            <div className="label-sm cp-cap">
              {head.price === null
                ? <>No trade has a stored price yet, so this is the venue&rsquo;s last price ({fmtUtc(s.fetchedAt)}). The light band shows the best bid and ask.</>
                : head.preReport
                ? <>Last price before the report day started ({fmtUtc(dayStart)}); seen at {fmtUtc(head.asOf)}. The market has since settled, so its final price is not shown here.</>
                : <>Last stored price, {fmtUtc(head.asOf)}.</>}
              {" "}A &ldquo;Yes&rdquo; share pays $1 if this happens, so a price of 80¢ is the market&rsquo;s 80% guess.
            </div>
            <ContractChart points={points} bands={bands} trades={tradeQ.data ?? []} venue={s.venue} dayStart={dayStart} dataEnd={lastT!} view={view}
              range={zoom ? null : range} onRange={(r) => { setZoom(null); setRange(r); }} onZoom={setZoom} />
          </>
        )}
      </section>

      <div className="cp-rest">
        {meta && reads && dayStart !== null && (
          <section className="card card-pad">
            <h4 className="cp-h">Price before the report</h4>
            <p className="cp-p">The Yes price at four moments before the report day began (00:00 UTC on {meta.reportDate}). &ldquo;Stale&rdquo; says how old that price was: a quiet market can hold an old price for hours, so a stale price says less about what traders thought at that moment.</p>
            <div className="cp-facts four">
              {reads.map((r) => {
                const ts = dayStart - r.hours * 3600;
                const future = ts > Date.parse(meta.fetchedAt) / 1000;
                return (
                  <Fact key={r.hours} k={`${r.hours === 168 ? "7 days" : r.hours === 72 ? "3 days" : r.hours === 24 ? "1 day" : "6 hours"} before (${r.hours} h)`}
                    v={future ? "Not reached yet" : r.price === null ? "No price yet" : fmtPct(r.price, 1)}
                    sub={future ? fmtUtc(ts) : r.ageMin === null ? fmtUtc(ts) : <span className={r.ageMin > 360 ? "flag-warn" : undefined}>{r.ageMin > 360 ? "Stale: " : ""}price was {fmtDuration(r.ageMin)} old</span>}
                    hint={future ? "That moment is after the last data we stored." : r.price === null ? "The market had not printed a price by then." : `Last price at or before ${fmtUtc(ts)}.`} />
                );
              })}
            </div>
          </section>
        )}

        {meta && <About meta={meta} />}

        {meta && (
          <section className="card card-pad">
            <h4 className="cp-h">Rules</h4>
            <p className="cp-p">The exact wording the venue settles by. Read this before trusting any reading of the price.</p>
            <div className="cp-rules">{meta.rules || "No rules text stored."}</div>
            <div className="cp-p" style={{ marginTop: 10 }}>
              <b>Resolution source: </b>
              {isHttp(meta.resolutionSource) ? <a href={meta.resolutionSource} target="_blank" rel="noreferrer">{meta.resolutionSource}</a> : meta.resolutionSource || "not stored"}
            </div>
          </section>
        )}

        {meta && <TradesCard meta={meta} trades={tradeQ.data} loading={tradeQ.loading} error={tradeQ.error} reload={tradeQ.reload} />}
      </div>
    </>
  );
}

/** Extra fields the Polymarket fetcher keeps on `trades` (the shared type only declares `n`). */
interface TapeInfo { n: number; takerOnly?: boolean; truncated?: boolean; shares?: number; notionalUsd?: number }
const tapeOf = (m: ContractSummary) => (m.trades ?? null) as TapeInfo | null;
/** Where the Kalshi fetcher got the report date (it is not always the real release date). */
const dateSourceOf = (m: ContractSummary) => m as unknown as { reportDateSource?: string | null; reportDateNote?: string | null };

function About({ meta }: { meta: ContractMeta }) {
  const usd = meta.volumeUnit === "usd";
  const tape = tapeOf(meta);
  // The venue's "volume" can be the share count rather than dollars: detect it from the stored tape instead of assuming.
  const volIsShares = usd && meta.volume !== null && tape?.shares != null && Math.abs(meta.volume - tape.shares) <= Math.max(0.01, meta.volume * 0.001);
  const money = (n: number | null) => (n === null ? "n/a" : usd ? fmtMoney(n) : fmtNum(n, 0));
  const days = meta.days.filter((d) => d.n > 0), open = days.filter((d) => !d.complete).length;
  const eps = meta.kind === "eps-beat";
  return (
    <section className="card card-pad">
      <h4 className="cp-h">About this contract</h4>
      <div className="cp-facts">
        <Fact k="Report date (UTC)" v={meta.reportDate ?? "n/a"}
          sub={dateSourceOf(meta).reportDateSource ? <>source: {dateSourceOf(meta).reportDateSource!.replace(/_/g, " ")}{dateSourceOf(meta).reportDateNote ? ` · ${dateSourceOf(meta).reportDateNote}` : ""}</> : undefined}
          hint={meta.reportDate
            ? `Covers roughly ${periodGuess(meta.reportDate)} results (a guess: assumes the fiscal year is the calendar year, which is not true for every company). The release time inside the day is not stored.${dateSourceOf(meta).reportDateSource === "close_time" ? " This date comes from when trading closed, so it only approximates the real release date." : ""}`
            : "This contract is not tied to one earnings date."} />
        <Fact k={eps ? "Strike: consensus EPS" : "Strike / line"} v={eps && meta.strike !== null ? `$${meta.strike.toFixed(2)}` : meta.strikeLabel ?? (meta.strike !== null ? fmtNum(meta.strike) : "n/a")}
          hint={eps ? "Analysts' average forecast of earnings per share (profit divided by shares). Yes means the company beat it; the exact wording is under Rules." : "The threshold or word this question is about. Yes if it is met; the exact wording is under Rules."} />
        <Fact k="Status" v={<Outcome status={meta.status} outcome={meta.outcome} kind={meta.kind} />}
          hint="Open: still trading. Closed: trading stopped but the answer is not official yet. Resolved: the venue has settled it." />
        <Fact k="Last price (venue field)" v={fmtPct(meta.lastPrice, 1)} hint="The last price the venue reported when we fetched. Settled markets sit near 0% or 100%." />
        {volIsShares ? (
          <Fact k="Volume (shares)" v={`${fmtNum(meta.volume, 0)} shares`} sub={tape?.notionalUsd != null ? <>about {fmtMoney(tape.notionalUsd)} actually paid (trade tape)</> : undefined}
            hint="Stored as USD, but this number equals the total shares on the trade tape, so read it as shares traded. A share pays $1 if Yes. More volume means the price reflects more people putting money behind it." />
        ) : (
          <Fact k={usd ? "Volume (USD)" : "Volume (contracts)"} v={usd ? money(meta.volume) : `${money(meta.volume)} contracts`}
            sub={tape?.notionalUsd != null ? <>trade tape: about {fmtMoney(tape.notionalUsd)} paid</> : undefined}
            hint={usd ? "Total dollars traded. More volume means the price reflects more people putting money behind it." : "Total contracts traded; each pays $1 if Yes. More volume means the price reflects more people putting money behind it."} />
        )}
        <Fact k="Liquidity" v={money(meta.liquidity)} hint="How much is resting on the order book, as the venue reports it (unit as given). Higher means you can trade without moving the price." />
        <Fact k="Created" v={fmtUtc(meta.createdAt)} hint="When the venue listed this contract." />
        <Fact k="Trading opened" v={fmtUtc(meta.openTime)} hint="When trading could start. Can be later than creation." />
        <Fact k="Trading closed" v={fmtUtc(meta.closeTime)} hint="When trading stops (or stopped). May be a scheduled time, not the real stop." />
        <Fact k="Minute prices stored" v={`${meta.nPoints.toLocaleString()} points`} sub={<>{days.length} UTC day{days.length === 1 ? "" : "s"}{open ? `, ${open} still in progress` : ""}<br />first {fmtUtc(meta.firstT)}<br />last {fmtUtc(meta.lastT)}</>}
          hint="One price per minute that had one. Quiet minutes carry the last price forward on the chart." />
        <Fact k="Trades stored" v={meta.trades?.n ? meta.trades.n.toLocaleString() : "none"} sub={tape?.truncated ? <span className="flag-warn">cut off: older trades are missing</span> : tape?.takerOnly ? "taker side only" : undefined}
          hint="Individual trades (time, side, price, size) saved for this contract." />
        <Fact k="Data fetched at" v={fmtUtc(meta.fetchedAt)} hint="When this copy was downloaded. Newer prices need the fetch script run again." />
      </div>
    </section>
  );
}

const PAGE = 50;

function TradesCard({ meta, trades, loading, error, reload }: { meta: ContractMeta; trades?: Trade[]; loading: boolean; error?: string; reload: () => void }) {
  const [shown, setShown] = useState(PAGE);
  const sorted = useMemo(() => [...(trades ?? [])].sort((a, b) => b.t - a.t), [trades]);
  const tape = tapeOf(meta);
  return (
    <section className="card card-pad">
      <h4 className="cp-h">Trades</h4>
      <p className="cp-p">The most recent trades first (times UTC). Price paid is per share of the outcome named in the Outcome column (a share pays $1 if that outcome happens); notional is size × price paid, in dollars.{meta.venue === "kalshi" && " Kalshi stores the Yes price on every trade, so for a No purchase this table shows 1 − Yes price."}{tape?.takerOnly && " The stored tape lists one row per trade, from the side that took the order."}</p>
      {tape?.truncated && <div className="callout"><b>Cut off.</b> The fetch stopped before reaching the oldest trades, so this list and the volume strip under the chart are incomplete.</div>}
      {error ? <div className="cp-msg"><b>Could not load trades.</b> <span className="label-sm">{error}</span> <button className="btn" onClick={reload}>Try again</button></div>
        : loading ? <div className="label-sm">Loading trades…</div>
        : !sorted.length ? <div className="label-sm">{meta.trades?.n ? "No trades loaded." : "No trades stored for this contract."}</div>
        : (
          <>
            <div className="table-wrap">
              <table className="grid cp-trades">
                <thead><tr><th>Time (UTC)</th><th>Side</th><th>Outcome</th><th className="num" title="Paid per share of the outcome bought">Price paid</th><th className="num">Size</th><th className="num">Notional</th></tr></thead>
                <tbody>
                  {sorted.slice(0, shown).map((t, i) => (
                    <tr key={`${t.t}-${t.tx ?? i}-${i}`}>
                      <td>{fmtUtc(t.t)}</td><td>{t.side}</td><td>{t.outcome}</td>
                      <td className="num">{fmtPct(paidPrice(meta.venue, t.outcome, t.price), 1)}</td><td className="num">{fmtNum(t.size, 2)}</td><td className="num">{fmtMoney(paidPrice(meta.venue, t.outcome, t.price) * t.size)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            <div className="cp-more">
              <span className="label-sm">Showing {Math.min(shown, sorted.length).toLocaleString()} of {sorted.length.toLocaleString()}</span>
              {shown < sorted.length && <button className="btn" onClick={() => setShown(shown + PAGE)}>Show {Math.min(PAGE, sorted.length - shown)} more</button>}
            </div>
          </>
        )}
    </section>
  );
}
