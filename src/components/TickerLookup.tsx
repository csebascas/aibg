import { useEffect, useState } from "react";
import { TickerData, PaidResult } from "../lib/ticker";
import { fmtCompactUsd } from "../lib/sort";
import { Flag } from "./ui";
import { PriceChart } from "./PriceChart";

function RawContract({ label, data }: { label: string; data: unknown }) {
  if (!data) return null;
  return (
    <details style={{ marginTop: 10 }}>
      <summary className="label-sm" style={{ cursor: "pointer" }}>Show one real {label} contract, raw</summary>
      <pre style={{ fontSize: 11, maxHeight: 280, overflow: "auto", background: "var(--grid)", padding: 10, borderRadius: 6, marginTop: 6 }}>
        {JSON.stringify(data, null, 2)}
      </pre>
    </details>
  );
}

const PAID_VENDORS = [
  { key: "marketlens", label: "Marketlens" },
  { key: "predexon", label: "Predexon" },
  { key: "polymarketdata", label: "PolymarketData" },
  { key: "convexlake", label: "Convex Lake" },
] as const;

function isOk(r: PaidResult | undefined): r is Extract<PaidResult, { ok: true }> {
  return !!r && r.ok === true;
}

export function TickerLookup() {
  const [index, setIndex] = useState<string[]>([]);
  const [q, setQ] = useState("");
  const [ticker, setTicker] = useState<string | null>(null);
  const [data, setData] = useState<TickerData | null | "missing">(null);

  useEffect(() => {
    fetch("/data/tickers/index.json")
      .then((r) => (r.ok ? r.json() : []))
      .then(setIndex)
      .catch(() => setIndex([]));
  }, []);

  useEffect(() => {
    if (!ticker) return;
    setData(null);
    fetch(`/data/tickers/${ticker}.json`)
      .then((r) => (r.ok ? r.json() : Promise.reject()))
      .then(setData)
      .catch(() => setData("missing"));
  }, [ticker]);

  const go = () => {
    const t = q.trim().toUpperCase();
    if (t) setTicker(t);
  };

  return (
    <>
      <div className="card card-pad" style={{ marginBottom: 16 }}>
        <div className="filters">
          <input
            className="search"
            placeholder="Ticker, e.g. META"
            value={q}
            onChange={(e) => setQ(e.target.value)}
            onKeyDown={(e) => e.key === "Enter" && go()}
            aria-label="Ticker"
          />
          <button className="btn" onClick={go}>Look up</button>
          {index.length > 0 && (
            <>
              <span className="label-sm">Already fetched:</span>
              {index.map((t) => (
                <button key={t} className="btn" onClick={() => { setQ(t); setTicker(t); }}>{t}</button>
              ))}
            </>
          )}
        </div>
      </div>

      {!ticker && <div className="card empty">Type a ticker and hit Look up.</div>}

      {ticker && data === null && <div className="card empty">Loading…</div>}

      {ticker && data === "missing" && (
        <div className="callout">
          <b>No cached data for {ticker}.</b> Run{" "}
          <code>python scripts/fetch_ticker.py {ticker}</code> from the repo root. It pulls
          Polymarket and Kalshi for free, plus Marketlens, Predexon, PolymarketData and Convex
          Lake if their keys are in <code>.env</code>. Writes{" "}
          <code>public/data/tickers/{ticker}.json</code> (git-ignored); refresh this page after.
        </div>
      )}

      {ticker && data && data !== "missing" && (
        <div className="stack" style={{ display: "flex", flexDirection: "column", gap: 16 }}>
          <div className="label-sm">Fetched {new Date(data.fetchedAt).toLocaleString()}</div>

          <div className="card">
            <div className="card-pad" style={{ fontWeight: 600 }}>Polymarket (free, verified)</div>
            <div className="table-wrap">
              <table className="grid">
                <thead><tr><th>Title</th><th>Report date</th><th className="num">Consensus EPS</th><th className="num">Volume</th><th>Outcome</th><th className="num">Yes price</th></tr></thead>
                <tbody>
                  {data.polymarket.markets.map((m) => (
                    <tr key={m.slug}>
                      <td>{m.title}</td>
                      <td>{m.reportDate ?? "—"}</td>
                      <td className="num">{m.consensusEps === null ? "—" : `$${m.consensusEps.toFixed(2)}`}</td>
                      <td className="num">{fmtCompactUsd(m.volume)}</td>
                      <td>{m.beat === true ? <Flag state="yes" text="Beat" /> : m.beat === false ? <Flag state="no" text="Miss" /> : <span className="pill">Open</span>}</td>
                      <td className="num">{m.lastPrice === null ? "—" : `${(m.lastPrice * 100).toFixed(0)}%`}</td>
                    </tr>
                  ))}
                  {data.polymarket.markets.length === 0 && <tr><td colSpan={6} className="empty">No earnings markets found for this ticker.</td></tr>}
                </tbody>
              </table>
            </div>
            <div className="card-pad">
              <RawContract label="Polymarket" data={data.polymarket.rawContract} />
            </div>
          </div>

          {data.polymarketPriceHistory && (
            <div className="card card-pad">
              <PriceChart history={data.polymarketPriceHistory} />
            </div>
          )}

          <div className="card card-pad">
            <div style={{ fontWeight: 600, marginBottom: 6 }}>Kalshi (free, verified)</div>
            {data.kalshi.series.length === 0 ? (
              <div className="empty">No "earnings call mention" series found for this ticker.</div>
            ) : (
              <div className="label-sm">
                Series: {data.kalshi.series.map((s) => String((s as { ticker: string }).ticker)).join(", ")} ·{" "}
                {data.kalshi.events.length} event{data.kalshi.events.length === 1 ? "" : "s"}
              </div>
            )}
            <RawContract label="Kalshi" data={data.kalshi.rawContract} />
          </div>

          {PAID_VENDORS.map(({ key, label }) => {
            const r = data[key as keyof TickerData] as PaidResult | undefined;
            return (
              <div className="card card-pad" key={key}>
                <div style={{ fontWeight: 600, marginBottom: 6 }}>{label} (paid)</div>
                {!r && <div className="label-sm">Not fetched (run the script with paid vendors enabled).</div>}
                {r && !isOk(r) && <div className="label-sm">Skipped: {(r as { reason: string }).reason}</div>}
                {r && isOk(r) && <PaidBody vendor={key} label={label} data={r} />}
              </div>
            );
          })}
        </div>
      )}
    </>
  );
}

function PaidBody({ vendor, label, data }: { vendor: string; label: string; data: Extract<PaidResult, { ok: true }> }) {
  if (vendor === "marketlens") {
    const markets = (data.markets as { event_title: string; question: string; outcomes: { name: string; last_price: number }[] }[]) ?? [];
    const ob = data.sampleOrderbook as { best_bid?: number; best_ask?: number; spread?: number } | null;
    return (
      <>
        <div className="label-sm" style={{ marginBottom: 6 }}>{markets.length} market(s) matched</div>
        <ul style={{ margin: 0, paddingLeft: 18 }}>
          {markets.slice(0, 5).map((m, i) => (
            <li key={i}>{m.question} — {m.outcomes?.map((o) => `${o.name} ${(o.last_price * 100).toFixed(0)}%`).join(" / ")}</li>
          ))}
        </ul>
        {ob && (
          <div className="label-sm" style={{ marginTop: 8 }}>
            Sample order book on the top match: best bid {ob.best_bid ?? "—"}, best ask {ob.best_ask ?? "—"}, spread {ob.spread ?? "—"}
          </div>
        )}
        <RawContract label={label} data={markets[0]} />
        {ob && <RawContract label={`${label} order book`} data={ob} />}
      </>
    );
  }
  if (vendor === "predexon") {
    const k = (data.kalshi as { markets?: { title: string }[] })?.markets ?? [];
    const p = (data.polymarket as { markets?: { title: string }[] })?.markets ?? [];
    return (
      <>
        <div className="label-sm">
          Kalshi: {k.length} match(es){k[0] ? ` — "${k[0].title}"` : ""}. Polymarket: {p.length} match(es)
          {p[0] ? ` — "${p[0].title}" (search is fuzzy; double-check relevance)` : ""}.
        </div>
        <RawContract label={`${label} Kalshi`} data={k[0]} />
        <RawContract label={`${label} Polymarket`} data={p[0]} />
      </>
    );
  }
  if (vendor === "polymarketdata") {
    const markets = (data.markets as { question: string }[]) ?? [];
    return (
      <>
        <div className="label-sm">
          {markets.length} market(s) matched{markets[0] ? ` — e.g. "${markets[0].question}"` : ""}.
        </div>
        <RawContract label={label} data={markets[0]} />
      </>
    );
  }
  return <RawContract label={label} data={data} />;
}
