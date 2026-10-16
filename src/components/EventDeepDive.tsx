import { useEffect, useState } from "react";
import { EventData, KalshiCandle } from "../lib/event";
import { TimeSeriesChart } from "./TimeSeriesChart";
import { Flag } from "./ui";

function RawJson({ label, data }: { label: string; data: unknown }) {
  if (!data) return null;
  return (
    <details style={{ marginTop: 10 }}>
      <summary className="label-sm" style={{ cursor: "pointer" }}>Show one real {label} record, raw</summary>
      <pre style={{ fontSize: 11, maxHeight: 280, overflow: "auto", background: "var(--grid)", padding: 10, borderRadius: 6, marginTop: 6 }}>
        {JSON.stringify(data, null, 2)}
      </pre>
    </details>
  );
}

function reportTs(data: EventData): number {
  return Math.floor(new Date(`${data.reportDate}T21:00:00Z`).getTime() / 1000);
}

export function EventDeepDive() {
  const [index, setIndex] = useState<string[]>([]);
  const [q, setQ] = useState("META");
  const [key, setKey] = useState<string | null>(null);
  const [data, setData] = useState<EventData | null | "missing">(null);

  useEffect(() => {
    fetch("/data/events/index.json").then((r) => (r.ok ? r.json() : [])).then(setIndex).catch(() => setIndex([]));
  }, []);

  useEffect(() => {
    if (!key) return;
    setData(null);
    fetch(`/data/events/${key}.json`)
      .then((r) => (r.ok ? r.json() : Promise.reject()))
      .then(setData)
      .catch(() => setData("missing"));
  }, [key]);

  const go = () => {
    const t = q.trim().toUpperCase();
    if (!t) return;
    if (t.includes("-") && /\d{4}-\d{2}-\d{2}$/.test(t)) return setKey(t); // exact TICKER-YYYY-MM-DD
    const matches = index.filter((k) => k.startsWith(`${t}-`)).sort();
    setKey(matches.length ? matches[matches.length - 1] : `${t}-unknown`); // latest cached date, or force "missing" state
  };

  return (
    <>
      <div className="card card-pad" style={{ marginBottom: 16 }}>
        <div className="filters">
          <input className="search" placeholder="TICKER (most recent finalized report)" value={q}
            onChange={(e) => setQ(e.target.value)} onKeyDown={(e) => e.key === "Enter" && go()} />
          <button className="btn" onClick={go}>Look up</button>
          {index.length > 0 && (
            <>
              <span className="label-sm">Already fetched:</span>
              {index.map((k) => <button key={k} className="btn" onClick={() => { setQ(k); setKey(k); }}>{k}</button>)}
            </>
          )}
        </div>
      </div>

      {!key && <div className="card empty">Type a ticker (or an exact TICKER-YYYY-MM-DD) and hit Look up.</div>}
      {key && data === null && <div className="card empty">Loading…</div>}
      {key && data === "missing" && (
        <div className="callout">
          <b>No cached event for {key}.</b> Run <code>python scripts/fetch_event.py {key.split("-")[0]}</code> from
          the repo root (optionally add a date, e.g. <code>2026-04-29</code>, for an older finalized report). It
          always picks the most recent <b>resolved</b> report, never an open/upcoming one. Writes{" "}
          <code>public/data/events/{"{TICKER}"}-{"{DATE}"}.json</code> (git-ignored); refresh after.
        </div>
      )}

      {key && data && data !== "missing" && (
        <div style={{ display: "flex", flexDirection: "column", gap: 16 }}>
          <div className="card card-pad" style={{ display: "flex", alignItems: "center", gap: 16 }}>
            <div>
              <div style={{ fontWeight: 600 }}>{data.title}</div>
              <div className="label-sm">Reported {data.reportDate} · Consensus EPS {data.consensusEps === null ? "—" : `$${data.consensusEps.toFixed(2)}`}</div>
            </div>
            <span className="spacer" />
            {data.beat ? <Flag state="yes" text="Beat" /> : <Flag state="no" text="Miss" />}
          </div>

          <div className="card card-pad">
            <div style={{ fontWeight: 600, marginBottom: 2 }}>Polymarket: Yes price around the report (free, verified)</div>
            <div className="label-sm" style={{ marginBottom: 10 }}>4-day window, 1-min resolution, dashed line = contract's scheduled report time.</div>
            <TimeSeriesChart
              series={[{ label: "Polymarket Yes", color: "var(--pm)", points: data.polymarket.priceHistory.map((p) => ({ t: p.t, v: p.p })) }]}
              marker={reportTs(data)}
              markerLabel="Scheduled report"
            />
            <div className="label-sm" style={{ marginTop: 8 }}>{data.polymarket.trades.length} recent trades pulled (profile fields dropped per repo convention)</div>
            <RawJson label="Polymarket contract" data={data.polymarket.rawContract} />
            <RawJson label="Polymarket trade" data={data.polymarket.trades[0]} />
          </div>

          <div className="card card-pad">
            <div style={{ fontWeight: 600, marginBottom: 2 }}>Kalshi: "what will they say" mention market (free, verified)</div>
            {!data.kalshi.ok ? (
              <div className="empty">{data.kalshi.reason}</div>
            ) : (
              <>
                <div className="label-sm" style={{ marginBottom: 10 }}>
                  {data.kalshi.eventTicker} · {data.kalshi.marketCount} mention markets that night · showing the highest-volume one, bid vs ask
                </div>
                <TimeSeriesChart
                  series={[
                    { label: "Yes bid", color: "var(--kalshi)", points: historyPoints(data.kalshi.candles, "yes_bid") },
                    { label: "Yes ask", color: "var(--accent)", points: historyPoints(data.kalshi.candles, "yes_ask") },
                  ]}
                  marker={reportTs(data)}
                  markerLabel="Scheduled report"
                />
                <div className="label-sm" style={{ marginTop: 8 }}>{data.kalshi.trades.length} recent trades pulled, {data.kalshi.candles.length} 1-min candles</div>
                <RawJson label="Kalshi contract" data={data.kalshi.rawContract} />
                <RawJson label="Kalshi trade" data={data.kalshi.trades[0]} />
              </>
            )}
          </div>

          <div className="card card-pad">
            <div style={{ fontWeight: 600, marginBottom: 2 }}>Marketlens: historical order book (paid)</div>
            {!data.marketlens.ok ? (
              <div className="empty">{data.marketlens.reason}</div>
            ) : (
              <RawJson label="Marketlens order book" data={data.marketlens.orderbookHistory} />
            )}
          </div>
        </div>
      )}
    </>
  );
}

function historyPoints(candles: KalshiCandle[], field: "yes_bid" | "yes_ask") {
  return candles
    .filter((c) => c[field]?.close != null)
    .map((c) => ({ t: c.end_period_ts, v: Number(c[field].close) }));
}
