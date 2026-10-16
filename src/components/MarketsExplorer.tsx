import { useEffect, useMemo, useState } from "react";
import { EarningsMarket } from "../lib/markets";
import { SAMPLE_MARKETS } from "../data/sampleMarkets";
import { COVERAGE_GROUPS, CoverageGroup, groupFor } from "../data/sectors";
import { fmtCompactUsd, multiSort, SortKey } from "../lib/sort";
import { Flag, Seg, SortTh } from "./ui";

type Key = "ticker" | "group" | "date" | "eps" | "type" | "volume" | "outcome" | "price";
type Row = EarningsMarket & { group: CoverageGroup };

const ACC: Record<Key, (r: Row) => string | number | null> = {
  ticker: (r) => r.ticker,
  group: (r) => r.group,
  date: (r) => r.reportDate || null,
  eps: (r) => r.consensusEps,
  type: (r) => r.epsType,
  volume: (r) => r.volume,
  outcome: (r) => (r.beat === true ? 2 : r.beat === false ? 1 : r.resolved ? 0 : null),
  price: (r) => r.lastPrice,
};

const BINS = [
  { label: "< $1k", lo: 0, hi: 1_000 },
  { label: "$1–5k", lo: 1_000, hi: 5_000 },
  { label: "$5–10k", lo: 5_000, hi: 10_000 },
  { label: "$10–50k", lo: 10_000, hi: 50_000 },
  { label: "$50–100k", lo: 50_000, hi: 100_000 },
  { label: "$100k+", lo: 100_000, hi: Infinity },
];

const median = (xs: number[]) => {
  if (!xs.length) return 0;
  const s = [...xs].sort((a, b) => a - b);
  const m = Math.floor(s.length / 2);
  return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
};
const pct = (n: number) => `${(n * 100).toFixed(0)}%`;
const PAGE = 200;

export function MarketsExplorer() {
  const [data, setData] = useState<EarningsMarket[] | null>(null);
  const [isSample, setIsSample] = useState(false);
  const [q, setQ] = useState("");
  const [group, setGroup] = useState<"all" | CoverageGroup>("all");
  const [outcome, setOutcome] = useState<"all" | "beat" | "miss" | "open">("all");
  const [epsType, setEpsType] = useState<"all" | "GAAP" | "non-GAAP">("all");
  const [minVol, setMinVol] = useState<number | "">("");
  const [from, setFrom] = useState("");
  const [to, setTo] = useState("");
  const [sort, setSort] = useState<SortKey<Key>[]>([{ key: "volume", dir: "desc" }]);
  const [limit, setLimit] = useState(PAGE);
  const [hoverBin, setHoverBin] = useState<number | null>(null);

  useEffect(() => {
    fetch("/data/markets.json")
      .then((r) => (r.ok ? r.json() : Promise.reject()))
      .then((j: EarningsMarket[]) => {
        setData(j);
        setIsSample(false);
      })
      .catch(() => {
        setData(SAMPLE_MARKETS);
        setIsSample(true);
      });
  }, []);

  const all: Row[] = useMemo(() => (data ?? []).map((m) => ({ ...m, group: groupFor(m.ticker) })), [data]);

  const rows = useMemo(() => {
    const needle = q.trim().toLowerCase();
    const f = all.filter((r) => {
      if (group !== "all" && r.group !== group) return false;
      if (outcome === "beat" && r.beat !== true) return false;
      if (outcome === "miss" && r.beat !== false) return false;
      if (outcome === "open" && r.resolved) return false;
      if (epsType !== "all" && r.epsType !== epsType) return false;
      if (minVol !== "" && r.volume < minVol) return false;
      if (from && r.reportDate < from) return false;
      if (to && r.reportDate > to) return false;
      if (needle && !`${r.ticker} ${r.title}`.toLowerCase().includes(needle)) return false;
      return true;
    });
    return multiSort(f, sort, ACC);
  }, [all, q, group, outcome, epsType, minVol, from, to, sort]);

  const stats = useMemo(() => {
    const known = rows.filter((r) => r.beat !== null);
    const beats = known.filter((r) => r.beat).length;
    return {
      n: rows.length,
      resolved: rows.filter((r) => r.resolved).length,
      beatRate: known.length ? beats / known.length : null,
      known: known.length,
      medVol: median(rows.map((r) => r.volume)),
      liquid: rows.filter((r) => r.volume >= 10_000).length,
    };
  }, [rows]);

  const byGroup = useMemo(
    () =>
      COVERAGE_GROUPS.map((g) => {
        const rs = rows.filter((r) => r.group === g);
        const known = rs.filter((r) => r.beat !== null);
        return {
          g,
          n: rs.length,
          liquid: rs.filter((r) => r.volume >= 10_000).length,
          beatRate: known.length ? known.filter((r) => r.beat).length / known.length : null,
          medVol: median(rs.map((r) => r.volume)),
        };
      }).filter((x) => x.n > 0),
    [rows],
  );

  const bins = BINS.map((b) => ({ ...b, n: rows.filter((r) => r.volume >= b.lo && r.volume < b.hi).length }));
  const maxBin = Math.max(1, ...bins.map((b) => b.n));

  if (!data) return <div className="card empty">Loading…</div>;

  return (
    <>
      {isSample && (
        <div className="callout">
          <b>Showing {SAMPLE_MARKETS.length} sample markets.</b> To load all ~1,400 Polymarket earnings markets, run{" "}
          <code>python scripts/fetch_markets.py</code> from the repo root. It writes <code>public/data/markets.json</code>{" "}
          on your machine (git-ignored); refresh this page after.
        </div>
      )}

      <div className="tiles">
        <div className="card tile"><div className="k">Markets</div><div className="v">{stats.n.toLocaleString()}</div><div className="s">{stats.resolved.toLocaleString()} resolved</div></div>
        <div className="card tile"><div className="k">Beat rate</div><div className="v">{stats.beatRate === null ? "—" : pct(stats.beatRate)}</div><div className="s">of {stats.known} with known outcome · the "always guess beat" baseline</div></div>
        <div className="card tile"><div className="k">Median volume</div><div className="v">{fmtCompactUsd(stats.medVol)}</div><div className="s">per market</div></div>
        <div className="card tile"><div className="k">Liquid (≥ $10k)</div><div className="v">{stats.liquid.toLocaleString()}</div><div className="s">{stats.n ? pct(stats.liquid / stats.n) : "—"} of filtered · usable sample size</div></div>
      </div>

      <div className="two-col" style={{ marginBottom: 16 }}>
        <div className="card card-pad">
          <div style={{ fontWeight: 600, marginBottom: 2 }}>Markets by traded volume</div>
          <div className="label-sm" style={{ marginBottom: 10 }}>Thin markets give noisy prices. This is how many you'd keep at each cutoff.</div>
          <svg viewBox="0 0 480 190" width="100%" role="img" aria-label="Histogram of markets by volume">
            {[0, 0.5, 1].map((f) => (
              <g key={f}>
                <line x1={36} x2={472} y1={160 - f * 140} y2={160 - f * 140} stroke="var(--grid)" />
                <text x={30} y={164 - f * 140} fontSize={10.5} fill="var(--muted)" textAnchor="end">{Math.round(f * maxBin)}</text>
              </g>
            ))}
            {bins.map((b, i) => {
              const bw = 436 / bins.length;
              const h = (b.n / maxBin) * 140;
              const x = 36 + i * bw + 3;
              return (
                <g key={b.label} onMouseEnter={() => setHoverBin(i)} onMouseLeave={() => setHoverBin(null)}>
                  <rect x={36 + i * bw} y={10} width={bw} height={160} fill="transparent" />
                  <path
                    d={h > 0 ? `M${x},160 V${160 - h + 4} q0,-4 4,-4 H${x + bw - 10} q4,0 4,4 V160 Z` : ""}
                    fill="var(--accent)"
                    opacity={hoverBin === null || hoverBin === i ? 1 : 0.45}
                  />
                  {hoverBin === i && (
                    <text x={x + (bw - 6) / 2} y={160 - h - 6} fontSize={11} fill="var(--ink)" textAnchor="middle" fontWeight={600}>{b.n}</text>
                  )}
                  <text x={x + (bw - 6) / 2} y={178} fontSize={10.5} fill="var(--muted)" textAnchor="middle">{b.label}</text>
                </g>
              );
            })}
            <line x1={36} x2={472} y1={160} y2={160} stroke="var(--axis)" />
          </svg>
        </div>
        <div className="card">
          <table className="grid">
            <thead><tr><th>Coverage group <span className="label-sm">(draft map)</span></th><th className="num">Markets</th><th className="num">≥ $10k</th><th className="num">Beat rate</th><th className="num">Median vol</th></tr></thead>
            <tbody>
              {byGroup.map((x) => (
                <tr key={x.g} onClick={() => setGroup(group === x.g ? "all" : x.g)} style={{ cursor: "pointer" }} className={group === x.g ? "selected" : ""}>
                  <td>{x.g}</td>
                  <td className="num">{x.n}</td>
                  <td className="num">{x.liquid}</td>
                  <td className="num">{x.beatRate === null ? "—" : pct(x.beatRate)}</td>
                  <td className="num">{fmtCompactUsd(x.medVol)}</td>
                </tr>
              ))}
            </tbody>
          </table>
          <div className="hint">Click a group to filter. Ticker → group mapping lives in <code>src/data/sectors.ts</code>; confirm it with the client.</div>
        </div>
      </div>

      <div className="card">
        <div className="filters">
          <input className="search" placeholder="Ticker or company…" value={q} onChange={(e) => setQ(e.target.value)} aria-label="Search markets" />
          <select className="sel" value={group} onChange={(e) => setGroup(e.target.value as typeof group)} aria-label="Coverage group">
            <option value="all">All coverage groups</option>
            {COVERAGE_GROUPS.map((g) => <option key={g}>{g}</option>)}
          </select>
          <Seg label="Outcome" value={outcome} onChange={setOutcome} options={[{ value: "all", label: "All" }, { value: "beat", label: "Beat" }, { value: "miss", label: "Miss" }, { value: "open", label: "Open" }]} />
          <Seg label="EPS type" value={epsType} onChange={setEpsType} options={[{ value: "all", label: "Any EPS" }, { value: "GAAP", label: "GAAP" }, { value: "non-GAAP", label: "Non-GAAP" }]} />
        </div>
        <div className="filters">
          <label className="chk"><span className="label-sm">Min volume $</span><input className="num" type="number" min={0} step={1000} value={minVol} onChange={(e) => setMinVol(e.target.value === "" ? "" : Number(e.target.value))} /></label>
          <label className="chk"><span className="label-sm">Report from</span><input className="sel" type="date" value={from} onChange={(e) => setFrom(e.target.value)} /></label>
          <label className="chk"><span className="label-sm">to</span><input className="sel" type="date" value={to} onChange={(e) => setTo(e.target.value)} /></label>
          <span className="spacer" />
          <button className="btn" onClick={() => { setQ(""); setGroup("all"); setOutcome("all"); setEpsType("all"); setMinVol(""); setFrom(""); setTo(""); }}>Reset</button>
        </div>
        <div className="table-wrap">
          <table className="grid">
            <thead>
              <tr>
                <SortTh k="ticker" sort={sort} setSort={setSort} defaultDir="asc">Ticker</SortTh>
                <SortTh k="group" sort={sort} setSort={setSort} defaultDir="asc">Group</SortTh>
                <SortTh k="date" sort={sort} setSort={setSort}>Report date</SortTh>
                <SortTh k="eps" sort={sort} setSort={setSort} num>Consensus EPS</SortTh>
                <SortTh k="type" sort={sort} setSort={setSort} defaultDir="asc">Type</SortTh>
                <SortTh k="volume" sort={sort} setSort={setSort} num>Volume</SortTh>
                <SortTh k="outcome" sort={sort} setSort={setSort}>Outcome</SortTh>
                <SortTh k="price" sort={sort} setSort={setSort} num>Yes price</SortTh>
                <th />
              </tr>
            </thead>
            <tbody>
              {rows.slice(0, limit).map((r) => (
                <tr key={r.slug}>
                  <td className="name">{r.ticker}</td>
                  <td>{r.group}</td>
                  <td>{r.reportDate || "—"}</td>
                  <td className="num">{r.consensusEps === null ? "—" : `${r.consensusEps < 0 ? "-" : ""}$${Math.abs(r.consensusEps).toFixed(2)}`}</td>
                  <td>{r.epsType}</td>
                  <td className="num">{fmtCompactUsd(r.volume)}</td>
                  <td>
                    {r.beat === true ? <Flag state="yes" text="Beat" /> : r.beat === false ? <Flag state="no" text="Miss" /> : r.resolved ? <span className="label-sm">Not recorded</span> : <span className="pill">Open</span>}
                  </td>
                  <td className="num">{r.lastPrice === null ? "—" : `${(r.lastPrice * 100).toFixed(0)}%`}</td>
                  <td><a href={`https://polymarket.com/event/${r.slug}`} target="_blank" rel="noreferrer">Open ↗</a></td>
                </tr>
              ))}
              {rows.length === 0 && <tr><td colSpan={9} className="empty">No markets match.</td></tr>}
            </tbody>
          </table>
        </div>
        {rows.length > limit && (
          <div className="hint"><button className="btn" onClick={() => setLimit(limit + PAGE)}>Show {Math.min(PAGE, rows.length - limit)} more</button> · {rows.length - limit} hidden</div>
        )}
      </div>
    </>
  );
}
