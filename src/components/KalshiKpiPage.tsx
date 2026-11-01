// Kalshi KPI tab: every stored Kalshi company-KPI contract in one table, one row per company metric
// (series + metric code), one chip per quarter that opens it on the Contract page. Reads index.json only.
import { useMemo, useState } from "react";
import { type ContractSummary, loadIndex } from "../lib/contracts";
import { useAsync } from "./ContractPage";
import { EventInfo, contractHash, defaultMarket, fmtDay, fmtNum, periodOf, seriesOfTicker, tickersOf } from "./contractNav";

interface KpiRow { key: string; ticker: string; series: string; kpi: string; events: EventInfo[]; settled: number; since: string | null; volume: number; markets: number }

/** "Hims subscribers in Q3 (subscribers in Q3 2026)" -> "Hims subscribers" */
const kpiName = (title: string) =>
  title.replace(/\s*\(.*\)\s*$/, "").replace(/\?$/, "").replace(/\s+(?:in|during|for|before)\s+(?:Q[1-4]\b\s*)?(?:fiscal\s+)?(?:20\d\d)?$/i, "").trim();

/** KXTSLA-26OCTDELIV -> "DELIV" (one series can hold several KPIs); legacy ids like TESLA-24-Q1 -> "". */
const metricCode = (eventId: string) => /^\d{2}[A-Z]{3}(?:\d{2})?([A-Z][A-Z0-9]*)$/.exec(eventId.split("-").slice(1).join("-"))?.[1] ?? "";

function kpiRows(index: ContractSummary[]): KpiRow[] {
  const kpis = index.filter((m) => m.venue === "kalshi" && m.kind === "kpi");
  const rows: KpiRow[] = [];
  for (const t of tickersOf(kpis)) {
    for (const s of seriesOfTicker(kpis, t)) {
      const byCode = new Map<string, EventInfo[]>();
      for (const e of s.events) { const c = metricCode(e.id); byCode.set(c, [...(byCode.get(c) ?? []), e]); }
      for (const [code, events] of byCode) {
        const markets = events.flatMap((e) => e.markets);
        const since = markets.map((m) => m.openTime ?? m.createdAt).filter((x): x is string => !!x).sort()[0] ?? null;
        rows.push({
          key: `${s.series}:${code}`, ticker: t, series: code ? `${s.series} · ${code}` : s.series, kpi: kpiName(events[events.length - 1].title),
          events, settled: events.filter((e) => e.status === "resolved").length, since: since?.slice(0, 10) ?? null,
          volume: markets.reduce((a, m) => a + (m.volume ?? 0), 0), markets: markets.length,
        });
      }
    }
  }
  return rows;
}

export function KalshiKpiPage() {
  const idx = useAsync("index", loadIndex);
  const [q, setQ] = useState("");
  const [onlySettled, setOnlySettled] = useState(false);
  const [sort, setSort] = useState<"company" | "settled">("company");
  const all = useMemo(() => kpiRows(idx.data ?? []), [idx.data]);

  if (idx.loading) return <div className="card card-pad cp-msg">Loading the contract index…</div>;
  if (all.length === 0) {
    return (
      <div className="card card-pad cp-msg">
        <h3 style={{ margin: "0 0 6px" }}>No Kalshi KPI contracts stored yet</h3>
        <p style={{ margin: "0 0 10px", color: "var(--ink-2)" }}>Pull the team's store from R2, or fetch a company yourself, then refresh this page:</p>
        <pre className="cp-code">{`python scripts/sync_store.py pull
python scripts/fetch_kalshi_contracts.py --ticker TSLA --series KXTSLA`}</pre>
      </div>
    );
  }

  const needle = q.trim().toLowerCase();
  const rows = all
    .filter((r) => (!onlySettled || r.settled > 0) && (!needle || `${r.ticker} ${r.kpi} ${r.series}`.toLowerCase().includes(needle)))
    .sort((a, b) => (sort === "settled" ? b.settled - a.settled : 0) || a.ticker.localeCompare(b.ticker) || a.kpi.localeCompare(b.kpi));
  const events = all.reduce((a, r) => a + r.events.length, 0);

  return (
    <div className="card">
      <div className="filters">
        <input className="search" placeholder="Ticker, company or KPI…" value={q} onChange={(e) => setQ(e.target.value)} aria-label="Search KPIs" />
        <label className="chk"><input type="checkbox" checked={onlySettled} onChange={(e) => setOnlySettled(e.target.checked)} /> Only KPIs with settled quarters</label>
        <span className="spacer" />
        <label className="chk"><span className="label-sm">Sort</span>
          <select className="sel" value={sort} onChange={(e) => setSort(e.target.value as typeof sort)} aria-label="Sort">
            <option value="company">Company</option>
            <option value="settled">Most settled quarters</option>
          </select>
        </label>
      </div>
      <div className="hint">
        {all.length} company KPIs across {new Set(all.map((r) => r.ticker)).size} companies · {events} quarters ({all.reduce((a, r) => a + r.settled, 0)} settled) · {all.reduce((a, r) => a + r.markets, 0).toLocaleString("en-US")} strike markets.
        {" "}Each quarter is a ladder of Yes/No questions ("above 3 million?", "above 3.05 million?"); click one to see its strikes and price history. ○ = still trading, – = closed without a result, no mark = settled.
      </div>
      <div className="table-wrap">
        <table className="grid">
          <thead>
            <tr><th>Ticker</th><th>KPI</th><th>Kalshi series</th><th>Quarters</th><th>Settled</th><th>Listed since</th><th>Volume</th></tr>
          </thead>
          <tbody>
            {rows.map((r) => (
              <tr key={r.key}>
                <td><b>{r.ticker}</b></td>
                <td>{r.kpi}</td>
                <td className="label-sm">{r.series}</td>
                <td className="wrap">
                  <div className="cp-chips tight">
                    {r.events.map((e) => (
                      <a key={e.id} className="cp-chip sm" href={contractHash(defaultMarket(e))}
                        title={`${e.title} · ${e.markets.length} strike${e.markets.length === 1 ? "" : "s"} · ${e.status === "resolved" ? "settled" : e.status === "open" ? "still trading" : "closed without a result"}`}>
                        {periodOf(e) ?? fmtDay(e.date, true)}
                        {e.status === "open" && <span className="g open" aria-label="still trading">○</span>}
                        {e.status === "closed" && <span className="g open" aria-label="closed without a result">–</span>}
                      </a>
                    ))}
                  </div>
                </td>
                <td>{r.settled} of {r.events.length}</td>
                <td>{fmtDay(r.since, true)}</td>
                <td title="contracts traded, all strikes">{fmtNum(r.volume, 0)}</td>
              </tr>
            ))}
          </tbody>
        </table>
        {rows.length === 0 && <div className="empty">No KPI matches that filter.</div>}
      </div>
    </div>
  );
}
