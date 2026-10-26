import { useEffect, useMemo, useState } from "react";
import { EarningsMarket } from "../lib/markets";
import { CLIENT_COLS, UNIT_COL, bareTicker, dayDiff, toIsoDate } from "../lib/clientSchema";
import { Pt, rowStats, scoreOne } from "../lib/rowStats";
import { MinuteChart, YMode } from "./MinuteChart";

const PAGE = 100;
const DAY = 86400;
const pct = (p: number | null, d = 1) => (p === null ? "—" : `${(p * 100).toFixed(d)}%`);

interface Enriched {
  idx: number;
  ticker: string;
  date: string | null;
  value: string;
  unit: string;
  metric: string;
  kind: string;
  candidates: { mk: EarningsMarket; off: number }[];
}

type Load = { state: "idle" } | { state: "loading" } | { state: "error"; msg: string } | { state: "ok"; points: Pt[]; source: string };

function MarketStatus({ e }: { e: Enriched }) {
  const mk = e.candidates[0]?.mk;
  if (!mk) return <span className="flag-open">no market</span>;
  if (!mk.resolved) return <span className="flag-open">open ○</span>;
  return mk.beat ? <span className="flag-beat">beat ✓</span> : mk.beat === false ? <span className="flag-miss">missed ✗</span> : <span className="flag-open">settled</span>;
}

/** One row of the client's file at a time, with the matching Polymarket market minute by minute. */
export function RowExplorer({
  headers, rows, eligible, tickerCol, dateCol, valueCol, byTicker, tolerance, hours,
}: {
  headers: string[];
  rows: string[][];
  eligible: number[];
  tickerCol: string;
  dateCol: string;
  valueCol: string;
  byTicker: Map<string, EarningsMarket[]>;
  tolerance: number;
  hours: string;
}) {
  const col = (name: string) => headers.indexOf(name);
  const ti = col(tickerCol), di = col(dateCol), vi = col(valueCol);
  const ui = col(UNIT_COL), ni = col(CLIENT_COLS.metricName), ki = col(CLIENT_COLS.metricType);

  const all = useMemo<Enriched[]>(() => eligible.map((idx) => {
    const r = rows[idx];
    const ticker = bareTicker(r[ti] ?? "");
    const date = toIsoDate(r[di] ?? "");
    const candidates = date
      ? (byTicker.get(ticker) ?? []).map((mk) => ({ mk, off: dayDiff(mk.reportDate, date) })).filter((c) => c.off <= tolerance).sort((a, b) => a.off - b.off)
      : [];
    return { idx, ticker, date, value: r[vi] ?? "", unit: ui >= 0 ? r[ui] ?? "" : "", metric: ni >= 0 ? r[ni] ?? "" : "", kind: ki >= 0 ? r[ki] ?? "" : "", candidates };
  }), [eligible, rows, ti, di, vi, ui, ni, ki, byTicker, tolerance]);

  const [tickerQ, setTickerQ] = useState("");
  const [search, setSearch] = useState("");
  const [status, setStatus] = useState<"all" | "market" | "settled" | "none">("all");
  const [page, setPage] = useState(0);
  const [selected, setSelected] = useState<number | null>(null);
  const [collapsed, setCollapsed] = useState(false);

  const filtered = useMemo(() => {
    const tickers = tickerQ.split(/[\s,]+/).map((t) => t.trim().toUpperCase()).filter(Boolean);
    const q = search.trim().toLowerCase();
    return all.filter((e) => {
      if (tickers.length && !tickers.some((t) => e.ticker.startsWith(t))) return false;
      if (status === "market" && !e.candidates.length) return false;
      if (status === "none" && e.candidates.length) return false;
      if (status === "settled" && !e.candidates[0]?.mk.resolved) return false;
      if (q && !rows[e.idx].some((c) => c.toLowerCase().includes(q))) return false;
      return true;
    });
  }, [all, tickerQ, search, status, rows]);

  useEffect(() => { setPage(0); }, [tickerQ, search, status]);
  const pageRows = filtered.slice(page * PAGE, (page + 1) * PAGE);
  const cur = filtered.find((e) => e.idx === selected) ?? filtered[0] ?? null;
  const pos = cur ? filtered.indexOf(cur) : -1;
  const go = (delta: number) => {
    const next = filtered[Math.min(filtered.length - 1, Math.max(0, pos + delta))];
    if (next) { setSelected(next.idx); setPage(Math.floor(filtered.indexOf(next) / PAGE)); }
  };

  return (
    <div>
      <div className="filters" style={{ marginBottom: 10 }}>
        <label className="chk"><span className="label-sm">Ticker(s), e.g. AMD, TSLA</span>
          <input className="sel" value={tickerQ} onChange={(e) => setTickerQ(e.target.value)} placeholder="all" />
        </label>
        <label className="chk"><span className="label-sm">Search any column</span>
          <input className="sel" value={search} onChange={(e) => setSearch(e.target.value)} placeholder="text in any cell" />
        </label>
        <label className="chk"><span className="label-sm">Polymarket match</span>
          <select className="sel" value={status} onChange={(e) => setStatus(e.target.value as typeof status)}>
            <option value="all">All rows</option>
            <option value="market">Has a market</option>
            <option value="settled">Market already settled</option>
            <option value="none">No market found</option>
          </select>
        </label>
        <span className="label-sm">{filtered.length} of {all.length} rows · use ↑ / ↓ in the table to step through</span>
      </div>

      <div className={`rows-layout${collapsed ? " collapsed" : ""}`}
        onKeyDown={(e) => {
          const t = e.target as HTMLElement;
          if (["INPUT", "SELECT", "TEXTAREA"].includes(t.tagName)) return;
          if (e.key === "ArrowRight") { e.preventDefault(); go(1); } else if (e.key === "ArrowLeft") { e.preventDefault(); go(-1); }
        }}>
        {collapsed ? (
          <div className="card rows-strip">
            <button className="btn" onClick={() => setCollapsed(false)} aria-label="Show the row list" title="Show the row list">›</button>
            <span className="label-sm vert">Rows ({filtered.length})</span>
          </div>
        ) : (
          <div>
            <div className="filters" style={{ marginBottom: 6 }}>
              <button className="btn" onClick={() => setCollapsed(true)} aria-label="Hide the row list to the left" title="Hide the row list">‹ Hide rows</button>
            </div>
        <div className="card" style={{ maxHeight: 640, overflow: "auto" }} tabIndex={0}
          onKeyDown={(e) => { if (e.key === "ArrowDown") { e.preventDefault(); go(1); } else if (e.key === "ArrowUp") { e.preventDefault(); go(-1); } }}>
          <table className="tbl" style={{ width: "100%" }}>
            <thead><tr><th>#</th><th>Ticker</th><th>Date</th><th>Metric · kind</th><th>Value</th><th>Polymarket</th></tr></thead>
            <tbody>
              {pageRows.map((e) => (
                <tr key={e.idx} onClick={() => setSelected(e.idx)} style={{ cursor: "pointer", background: cur?.idx === e.idx ? "var(--selected)" : undefined, fontWeight: cur?.idx === e.idx ? 600 : undefined }}>
                  <td className="num">{e.idx + 1}</td>
                  <td>{e.ticker}</td>
                  <td>{e.date ?? "?"}</td>
                  <td>{e.metric}{e.kind && <span className="label-sm"> · {e.kind}</span>}</td>
                  <td className="num">{e.value}{e.unit && <span className="label-sm"> {e.unit}</span>}</td>
                  <td><MarketStatus e={e} /></td>
                </tr>
              ))}
              {pageRows.length === 0 && <tr><td colSpan={6} className="empty">No rows match these filters.</td></tr>}
            </tbody>
          </table>
          {filtered.length > PAGE && (
            <div className="filters" style={{ padding: 8 }}>
              <button className="btn" disabled={page === 0} onClick={() => setPage(page - 1)}>← Prev</button>
              <span className="label-sm">Rows {page * PAGE + 1}–{Math.min(filtered.length, (page + 1) * PAGE)} of {filtered.length}</span>
              <button className="btn" disabled={(page + 1) * PAGE >= filtered.length} onClick={() => setPage(page + 1)}>Next →</button>
            </div>
          )}
        </div>
          </div>
        )}
        {cur ? <RowDetail key={cur.idx} e={cur} headers={headers} row={rows[cur.idx]} hours={hours} pos={pos} total={filtered.length} onStep={go} /> : <div className="card empty">Nothing selected.</div>}
      </div>
    </div>
  );
}

function RowDetail({ e, headers, row, hours, pos, total, onStep }: { e: Enriched; headers: string[]; row: string[]; hours: string; pos: number; total: number; onStep: (d: number) => void }) {
  const [pick, setPick] = useState(0);
  const mk = e.candidates[pick]?.mk ?? null;
  const [load, setLoad] = useState<Load>({ state: "idle" });
  const [view, setView] = useState<[number, number] | null>(null);
  const [yMode, setYMode] = useState<YMode>("prob");
  const [markers, setMarkers] = useState(true);

  const dayStart = mk ? Math.floor(Date.parse(`${mk.reportDate}T00:00:00Z`) / 1000) : 0;
  const winStart = dayStart - 8 * DAY;
  const winEnd = Math.min(dayStart + 2 * DAY, Math.floor(Date.now() / 1000));

  useEffect(() => {
    if (!mk?.yesToken || winEnd <= winStart) { setLoad({ state: "idle" }); return; }
    const ac = new AbortController();
    setLoad({ state: "loading" });
    fetch(`/api/pm/minutes?token=${mk.yesToken}&start=${winStart}&end=${winEnd}`, { signal: ac.signal })
      .then(async (r) => {
        const j = await r.json().catch(() => ({}));
        if (!r.ok) throw new Error(j.error ?? `HTTP ${r.status}`);
        setLoad({ state: "ok", points: j.points as Pt[], source: j.source });
      })
      .catch((err) => { if (!ac.signal.aborted) setLoad({ state: "error", msg: String(err.message ?? err) }); });
    return () => ac.abort();
  }, [mk?.yesToken, winStart, winEnd]);

  const points = load.state === "ok" ? load.points : [];
  const stats = useMemo(() => (points.length ? rowStats(points, dayStart) : null), [points, dayStart]);
  const full: [number, number] = [winStart, winEnd];
  const v = view ?? full;
  const presets: [string, [number, number]][] = [
    ["Full window", full],
    ["3 days before + report day", [dayStart - 3 * DAY, dayStart + DAY]],
    ["Final 24h before", [dayStart - DAY, dayStart]],
    ["Report day", [dayStart, dayStart + DAY]],
  ];
  const read = stats?.reads.find((r) => String(r.hours) === hours) ?? null;
  const y = mk && mk.resolved && mk.beat !== null ? ((mk.beat ? 1 : 0) as 0 | 1) : null;
  const score = read?.price != null && y !== null ? scoreOne(read.price, y) : null;

  return (
    <div className="card card-pad">
      <div className="filters" style={{ justifyContent: "space-between", marginBottom: 2 }}>
        <div style={{ fontWeight: 600 }}>Row {e.idx + 1}: {e.ticker} · {e.metric || "value"} {e.kind && `(${e.kind})`}</div>
        <div className="filters">
          <button className="btn" disabled={pos <= 0} onClick={() => onStep(-1)} title="Previous row (←)">← Prev</button>
          <span className="label-sm">{pos + 1} / {total}</span>
          <button className="btn" disabled={pos >= total - 1} onClick={() => onStep(1)} title="Next row (→)">Next →</button>
        </div>
      </div>
      <div className="label-sm" style={{ margin: "2px 0 8px" }}>
        Client value <b>{e.value} {e.unit}</b> · file date {e.date ?? "unparsed"}
      </div>
      <details style={{ marginBottom: 10 }}>
        <summary className="label-sm" style={{ cursor: "pointer" }}>All columns in this row (local only)</summary>
        <table className="tbl" style={{ width: "100%" }}><tbody>
          {headers.map((h, i) => <tr key={h}><td className="label-sm">{h}</td><td>{row[i]}</td></tr>)}
        </tbody></table>
      </details>

      {!mk ? (
        <div className="callout">No Polymarket earnings market found for {e.ticker} within the date window of this row. Widen "Date match window" above, or fetch it: <code>python scripts/fetch_ticker.py {e.ticker}</code> (sends only the ticker).</div>
      ) : (
        <>
          {e.candidates.length > 1 && (
            <label className="chk" style={{ marginBottom: 8 }}><span className="label-sm">Several markets fit: choose one</span>
              <select className="sel" value={pick} onChange={(ev) => { setPick(Number(ev.target.value)); setView(null); }}>
                {e.candidates.map((c, i) => <option key={c.mk.slug} value={i}>{c.mk.reportDate} ({c.off.toFixed(0)}d off) · EPS est. {c.mk.consensusEps ?? "?"} · {c.mk.epsType} · {c.mk.resolved ? (c.mk.beat ? "beat" : "missed") : "open"}</option>)}
              </select>
            </label>
          )}
          <div className="label-sm" style={{ marginBottom: 8 }}>
            Market <code>{mk.slug}</code> · asks "will {e.ticker} beat EPS of ${mk.consensusEps ?? "?"}?" ({mk.epsType}) · report day {mk.reportDate} ·{" "}
            {mk.resolved ? (mk.beat ? <b className="flag-beat">outcome: BEAT ✓ (Yes)</b> : <b className="flag-miss">outcome: MISSED ✗ (No)</b>) : <span className="flag-open">not settled yet ○</span>} · ${Math.round(mk.volume).toLocaleString()} traded
          </div>

          <div className="filters" style={{ marginBottom: 6 }}>
            {presets.map(([label, range]) => <button key={label} className="btn" onClick={() => setView(label === "Full window" ? null : range)}>{label}</button>)}
            <label className="chk"><span className="label-sm">Y scale</span>
              <select className="sel" value={yMode} onChange={(ev) => setYMode(ev.target.value as YMode)}>
                <option value="prob">0–100% (honest scale)</option>
                <option value="fit">Zoom to the data</option>
                <option value="logit">Log-odds (stretches 1–10% and 90–99%)</option>
              </select>
            </label>
            <label className="chk"><input type="checkbox" checked={markers} onChange={(ev) => setMarkers(ev.target.checked)} /> <span className="label-sm">Show 168/72/24/6h markers</span></label>
          </div>

          {load.state === "loading" && <div className="empty">Loading minute prices from Polymarket (public data; only the market id is sent)…</div>}
          {load.state === "error" && <div className="callout">Couldn't load minute prices: {load.msg}. This view needs <code>npm run dev</code> (the local endpoint is not part of a production build).</div>}
          {load.state === "ok" && points.length === 0 && <div className="empty">Polymarket returned no prices for this window (the market may have been created later or never traded).</div>}
          {load.state === "ok" && points.length > 0 && (
            <>
              <MinuteChart points={points} view={v} onView={setView} dayStart={dayStart} yMode={yMode} showHorizons={markers} />
              <div className="label-sm">Source: {load.source === "cache" ? "local cache (data/cache, git-ignored)" : "Polymarket live, now cached locally"} · price = Polymarket's own 1-minute price series.</div>
            </>
          )}

          {stats && (
            <>
              <div style={{ fontWeight: 600, margin: "14px 0 6px" }}>What the market said before the report</div>
              <table className="tbl" style={{ width: "100%" }}>
                <thead><tr><th>Time before report day (UTC)</th><th>Yes price (= P(beat))</th><th>Price last updated</th></tr></thead>
                <tbody>{stats.reads.map((r) => (
                  <tr key={r.hours} style={{ fontWeight: String(r.hours) === hours ? 700 : undefined }}>
                    <td>{r.hours}h {String(r.hours) === hours && "← used in whole-file stats"}</td>
                    <td className="num">{pct(r.price)}</td>
                    <td className="num">{r.ageMin === null ? "no trades yet" : r.ageMin < 90 ? `${r.ageMin} min earlier` : `${(r.ageMin / 60).toFixed(1)} h earlier`}</td>
                  </tr>))}</tbody>
              </table>
              <div className="tiles" style={{ gridTemplateColumns: "repeat(3, 1fr)", marginTop: 10 }}>
                <Stat k="Drift 168h → 24h" v={stats.drift168to24 === null ? "—" : `${stats.drift168to24 > 0 ? "+" : ""}${stats.drift168to24.toFixed(1)} pp`}
                  plain="How much the market changed its mind in the week before." formula="pp = percentage points = (P₂₄ − P₁₆₈) × 100" />
                <Stat k="7-day range" v={stats.range7d ? `${pct(stats.range7d[0], 0)}–${pct(stats.range7d[1], 0)}` : "—"}
                  plain="Lowest and highest price in the 7 days before the report day." formula="min, max of p over [T−7d, T)" />
                <Stat k="Data coverage" v={`${(stats.coverage7d * 100).toFixed(1)}%`}
                  plain="Share of minutes in that week with a price update. Low = thinly traded, so the price may be stale." formula="distinct minutes with a print ÷ 10,080" />
                <Stat k="Jumpiness" v={stats.hourlySd === null ? "—" : `${stats.hourlySd.toFixed(1)} pp`}
                  plain="Typical size of hour-to-hour moves. Big = the market is still unsure." formula="sd of hourly Δp (pp), 7 days" />
                {score && (
                  <>
                    <Stat k={`Brier score @ ${hours}h`} v={score.brier.toFixed(3)} tone={score.brier < 0.25 ? "good" : "bad"}
                      plain={`The market said ${pct(read!.price, 0)}; ${y ? "it beat" : "it missed"}. ${score.brier < 0.25 ? "Green: better than a 50/50 shrug (0.25)." : "Red: no better than a 50/50 shrug (0.25)."} 0 = perfect, 1 = confidently wrong.`} formula="(p − y)², y = 1 beat / 0 miss" />
                    <Stat k={`Log loss @ ${hours}h`} v={score.logLoss.toFixed(3)} tone={score.logLoss < Math.LN2 ? "good" : "bad"}
                      plain="Like Brier but punishes confident mistakes much harder. 0 = perfect. Green: beats a 50/50 shrug (0.693)." formula="−ln(p) if beat, −ln(1−p) if miss" />
                    <Stat k="Leaned the right way?" v={score.leanedRight ? "Yes ✓" : "No ✗"} tone={score.leanedRight ? "good" : "bad"}
                      plain="Was the price above 50% for a beat (or below for a miss)?" formula="1[(p > 0.5) = y]" />
                  </>
                )}
              </div>
              {!score && <div className="label-sm" style={{ marginTop: 8 }}>{y === null ? "This market hasn't settled, so there's no outcome to score." : `No price existed ${hours}h before the report day, so it can't be scored.`}</div>}
            </>
          )}

          <details style={{ marginTop: 12 }}>
            <summary className="label-sm" style={{ cursor: "pointer" }}>Glossary (plain words + formulas)</summary>
            <ul className="label-sm" style={{ paddingLeft: 18 }}>
              <li><b>Yes price / probability:</b> the market's price for "Yes, the company beats". 71% means traders collectively put roughly a 7-in-10 chance on a beat. It is a belief, not a guarantee.</li>
              <li><b>Brier score:</b> mean of (p − y)². Lower is better. Always saying 50% scores 0.25.</li>
              <li><b>Log loss:</b> −ln of the probability assigned to what actually happened. Lower is better.</li>
              <li><b>Percentage point (pp):</b> a plain difference between two percentages (60% → 65% is +5 pp).</li>
              <li><b>Log-odds:</b> ln(p / (1−p)). Makes 90%→95% look as big a step as 50%→65%, which matches how much information it carries.</li>
              <li><b>Report day band:</b> the whole UTC day of the report. Companies report before the open or after the close and we only know the date, so −168/72/24/6h are measured from 00:00 UTC that day, guaranteeing they precede the release.</li>
              <li><b>Step line:</b> a price holds until the next trade, so the chart is drawn as steps, not a smoothed curve.</li>
            </ul>
          </details>
        </>
      )}
    </div>
  );
}

function Stat({ k, v, plain, formula, tone }: { k: string; v: string; plain: string; formula: string; tone?: "good" | "bad" }) {
  return (
    <div className={`card tile${tone ? ` tone-${tone}` : ""}`} title={formula}>
      <div className="k">{k}</div><div className="v">{v}</div>
      <div className="label-sm">{plain}</div>
      <div className="label-sm" style={{ opacity: 0.7, fontFamily: "monospace" }}>{formula}</div>
    </div>
  );
}
