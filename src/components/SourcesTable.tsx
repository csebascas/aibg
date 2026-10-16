import { Fragment, useMemo, useState } from "react";
import { SOURCES, Source, Venue } from "../data/sources";
import { flowScore, historyMonths, priceScore, SCORE_RUBRIC, seasonsCovered } from "../lib/score";
import { multiSort, SortKey, fmtUsd } from "../lib/sort";
import { bookFlag, Dots, Flag, Seg, SortTh } from "./ui";
import { CompareView } from "./CompareView";

type Key =
  | "name" | "venue" | "cost" | "history" | "seasons" | "price"
  | "trades" | "tob" | "depth" | "pScore" | "fScore" | "verification";

const ACCESSORS: Record<Key, (s: Source) => string | number | boolean | null> = {
  name: (s) => s.name,
  venue: (s) => s.venue,
  cost: (s) => s.costMonthly,
  history: (s) => historyMonths(s),
  seasons: (s) => seasonsCovered(s),
  price: (s) => (s.price.seconds === null ? null : -s.price.seconds), // finer = bigger
  trades: (s) => (s.trades ? 1 : 0),
  tob: (s) => ({ "sub-minute": 4, minute: 3, hourly: 2, unknown: 1, "live-only": 0, none: 0 })[s.topOfBook],
  depth: (s) => ({ "full-L2": 3, "hourly-L2": 2, unknown: 1, "live-only": 0, none: 0 })[s.depth],
  pScore: (s) => priceScore(s),
  fScore: (s) => flowScore(s),
  verification: (s) => ({ verified: 2, "team-research": 1, "to-verify": 0 })[s.verification],
};

const MAX_COMPARE = 4;

export function SourcesTable() {
  const [q, setQ] = useState("");
  const [venue, setVenue] = useState<"all" | Venue>("all");
  const [tier, setTier] = useState<"all" | "free" | "paid">("all");
  const [needTrades, setNeedTrades] = useState(false);
  const [needSpreads, setNeedSpreads] = useState(false);
  const [needDepth, setNeedDepth] = useState(false);
  const [crossVenue, setCrossVenue] = useState(false);
  const [maxCost, setMaxCost] = useState<number | "">("");
  const [format, setFormat] = useState("all");
  const [sort, setSort] = useState<SortKey<Key>[]>([
    { key: "fScore", dir: "desc" },
    { key: "pScore", dir: "desc" },
  ]);
  const [open, setOpen] = useState<string | null>(null);
  const [picked, setPicked] = useState<string[]>([]);
  const [comparing, setComparing] = useState(false);

  const formats = useMemo(() => [...new Set(SOURCES.flatMap((s) => s.formats))].sort(), []);

  const rows = useMemo(() => {
    const needle = q.trim().toLowerCase();
    const filtered = SOURCES.filter((s) => {
      if (venue !== "all" && s.venue !== venue && !(s.alsoCovers ?? []).includes(venue)) return false;
      if (tier !== "all" && s.tier !== tier) return false;
      if (needTrades && !s.trades) return false;
      if (needSpreads && !["minute", "sub-minute", "hourly"].includes(s.topOfBook)) return false;
      if (needDepth && !["full-L2", "hourly-L2"].includes(s.depth)) return false;
      if (crossVenue && !s.alsoCovers?.length) return false;
      if (maxCost !== "" && s.costMonthly > maxCost) return false;
      if (format !== "all" && !s.formats.includes(format)) return false;
      if (needle) {
        const hay = [s.name, s.venue, s.plan, s.historyNote, ...s.pros, ...s.cons, ...s.formats]
          .join(" ")
          .toLowerCase();
        if (!hay.includes(needle)) return false;
      }
      return true;
    });
    return multiSort(filtered, sort, ACCESSORS);
  }, [q, venue, tier, needTrades, needSpreads, needDepth, crossVenue, maxCost, format, sort]);

  const togglePick = (id: string) =>
    setPicked((p) => (p.includes(id) ? p.filter((x) => x !== id) : p.length >= MAX_COMPARE ? p : [...p, id]));

  const reset = () => {
    setQ(""); setVenue("all"); setTier("all"); setNeedTrades(false); setNeedSpreads(false);
    setNeedDepth(false); setCrossVenue(false); setMaxCost(""); setFormat("all");
  };

  if (comparing) {
    return (
      <CompareView
        sources={picked.map((id) => SOURCES.find((s) => s.id === id)!)}
        onBack={() => setComparing(false)}
      />
    );
  }

  return (
    <>
      <div className="card">
        <div className="filters">
          <input
            className="search"
            placeholder="Search names, pros, cons, formats…"
            value={q}
            onChange={(e) => setQ(e.target.value)}
            aria-label="Search sources"
          />
          <Seg
            label="Venue"
            value={venue}
            onChange={setVenue}
            options={[
              { value: "all", label: "Both" },
              { value: "Polymarket", label: "Polymarket" },
              { value: "Kalshi", label: "Kalshi" },
            ]}
          />
          <Seg
            label="Price tier"
            value={tier}
            onChange={setTier}
            options={[
              { value: "all", label: "All" },
              { value: "free", label: "Free" },
              { value: "paid", label: "Paid" },
            ]}
          />
          <label className="chk">
            <span className="label-sm">Max $/mo</span>
            <input
              className="num"
              type="number"
              min={0}
              step={10}
              value={maxCost}
              onChange={(e) => setMaxCost(e.target.value === "" ? "" : Number(e.target.value))}
            />
          </label>
          <select className="sel" value={format} onChange={(e) => setFormat(e.target.value)} aria-label="Format">
            <option value="all">Any format</option>
            {formats.map((f) => (
              <option key={f}>{f}</option>
            ))}
          </select>
        </div>
        <div className="filters">
          <span className="label-sm">Must have:</span>
          <label className="chk"><input type="checkbox" checked={needTrades} onChange={(e) => setNeedTrades(e.target.checked)} />Trade tape</label>
          <label className="chk"><input type="checkbox" checked={needSpreads} onChange={(e) => setNeedSpreads(e.target.checked)} />Historical spreads</label>
          <label className="chk"><input type="checkbox" checked={needDepth} onChange={(e) => setNeedDepth(e.target.checked)} />Historical depth</label>
          <label className="chk"><input type="checkbox" checked={crossVenue} onChange={(e) => setCrossVenue(e.target.checked)} />Covers both venues</label>
          <span className="spacer" />
          <span className="label-sm">{rows.length} of {SOURCES.length}</span>
          <button className="btn" onClick={reset}>Reset</button>
        </div>

        <div className="table-wrap">
          <table className="grid">
            <thead>
              <tr>
                <th aria-label="Compare" />
                <SortTh k="name" sort={sort} setSort={setSort} defaultDir="asc">Source</SortTh>
                <SortTh k="cost" sort={sort} setSort={setSort} num defaultDir="asc">$/mo</SortTh>
                <SortTh k="history" sort={sort} setSort={setSort} num>History</SortTh>
                <SortTh k="seasons" sort={sort} setSort={setSort} num title="Approx. earnings seasons inside the history window">Seasons</SortTh>
                <SortTh k="price" sort={sort} setSort={setSort}>Price res.</SortTh>
                <SortTh k="trades" sort={sort} setSort={setSort}>Trades</SortTh>
                <SortTh k="tob" sort={sort} setSort={setSort}>Past bid/ask</SortTh>
                <SortTh k="depth" sort={sort} setSort={setSort}>Past depth</SortTh>
                <SortTh k="pScore" sort={sort} setSort={setSort} title={`Priority 1, price at a given time. ${SCORE_RUBRIC.price}`}>P1 price</SortTh>
                <SortTh k="fScore" sort={sort} setSort={setSort} title={`Priority 2, order flow/spreads. ${SCORE_RUBRIC.flow}`}>P2 flow</SortTh>
                <th>Formats</th>
                <SortTh k="verification" sort={sort} setSort={setSort}>Status</SortTh>
              </tr>
            </thead>
            <tbody>
              {rows.map((s) => {
                const months = historyMonths(s);
                const seasons = seasonsCovered(s);
                const isOpen = open === s.id;
                const isPicked = picked.includes(s.id);
                return (
                  <Fragment key={s.id}>
                    <tr
                      className={`${isPicked ? "selected" : ""} ${isOpen ? "expanded" : ""}`}
                      onClick={() => setOpen(isOpen ? null : s.id)}
                      style={{ cursor: "pointer" }}
                    >
                      <td onClick={(e) => e.stopPropagation()}>
                        <input
                          type="checkbox"
                          aria-label={`Compare ${s.name}`}
                          checked={isPicked}
                          disabled={!isPicked && picked.length >= MAX_COMPARE}
                          onChange={() => togglePick(s.id)}
                        />
                      </td>
                      <td>
                        <span className={`venue-dot ${s.venue}`} aria-hidden />
                        <span className="name">{s.name}</span>
                        {s.alsoCovers?.length ? <span className="label-sm"> · +{s.alsoCovers.join(", ")}</span> : null}
                      </td>
                      <td className="num">
                        {s.costMonthly === 0 ? <span className="pill free">Free</span> : fmtUsd(s.costMonthly, 2).replace(".00", "")}
                      </td>
                      <td className="num">
                        {months === null ? <span className="no">Undisclosed</span> : `${months.toFixed(0)} mo`}
                        <div className="label-sm">{s.historyStart ? `since ${s.historyStart.slice(0, 7)}` : ""}</div>
                      </td>
                      <td className="num">{seasons ?? <span className="no">?</span>}</td>
                      <td>{s.price.label}</td>
                      <td>{s.trades ? <Flag state="yes" /> : <Flag state="no" />}</td>
                      <td>{bookFlag(s.topOfBook)}</td>
                      <td>{bookFlag(s.depth)}</td>
                      <td><Dots value={priceScore(s)} label="Price score" /></td>
                      <td><Dots value={flowScore(s)} label="Flow score" /></td>
                      <td>{s.formats.map((f) => <span key={f} className="pill fmt">{f}</span>)}</td>
                      <td>
                        <span className={`pill ${s.verification}`}>
                          {s.verification === "verified" ? "✓ Verified" : s.verification === "team-research" ? "Team research" : "To verify"}
                        </span>
                      </td>
                    </tr>
                    {isOpen && (
                      <tr className="detail-row">
                        <td colSpan={13}>
                          <div className="detail-grid">
                            <div>
                              <h4>Pros</h4>
                              <ul>{s.pros.map((p) => <li key={p}>{p}</li>)}</ul>
                            </div>
                            <div>
                              <h4>Cons</h4>
                              <ul>{s.cons.map((p) => <li key={p}>{p}</li>)}</ul>
                            </div>
                            <div>
                              <h4>Plan</h4>
                              <div>{s.plan}</div>
                              {s.otherPlans && <div className="label-sm" style={{ marginTop: 4 }}>{s.otherPlans}</div>}
                              <h4 style={{ marginTop: 12 }}>History</h4>
                              <div>{s.historyNote ?? "—"}</div>
                              <h4 style={{ marginTop: 12 }}>Access</h4>
                              <div>{s.access.join(", ")}</div>
                              {s.url && (
                                <div style={{ marginTop: 8 }}>
                                  <a href={s.url} target="_blank" rel="noreferrer">Docs ↗</a>
                                </div>
                              )}
                              {s.verifiedOn && <div className="label-sm" style={{ marginTop: 8 }}>Verified {s.verifiedOn}</div>}
                            </div>
                          </div>
                        </td>
                      </tr>
                    )}
                  </Fragment>
                );
              })}
              {rows.length === 0 && (
                <tr>
                  <td colSpan={13} className="empty">No sources match these filters.</td>
                </tr>
              )}
            </tbody>
          </table>
        </div>
        <div className="hint">
          Click a row for pros, cons and plans. Click a header to sort, <b>shift-click</b> to add tie-breakers. Tick up to {MAX_COMPARE} rows to compare side by side.
        </div>
      </div>

      {picked.length > 0 && (
        <div className="compare-bar">
          <span>{picked.length} selected</span>
          <span style={{ flex: 1 }} />
          <button className="btn" onClick={() => setPicked([])}>Clear</button>
          <button className="btn" disabled={picked.length < 2} onClick={() => setComparing(true)}>
            Compare {picked.length >= 2 ? picked.length : ""} →
          </button>
        </div>
      )}
    </>
  );
}
