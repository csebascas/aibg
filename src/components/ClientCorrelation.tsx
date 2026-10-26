import { useEffect, useMemo, useState } from "react";
import { EarningsMarket } from "../lib/markets";
import { SAMPLE_MARKETS } from "../data/sampleMarkets";
import { parseCsv } from "../lib/csv";
import { pearson } from "../lib/correlation";
import { CLIENT_COLS, UNIT_COL, bareTicker, dayDiff, parseUnit, toIsoDate } from "../lib/clientSchema";
import { ScatterChart } from "./ScatterChart";
import { ClientAnalysis } from "./ClientAnalysis";
import { RowExplorer } from "./RowExplorer";
import { Obs } from "../lib/analysis";

export function ClientCorrelation() {
  const [markets, setMarkets] = useState<EarningsMarket[]>(SAMPLE_MARKETS);
  const [fileName, setFileName] = useState<string | null>(null);
  const [headers, setHeaders] = useState<string[]>([]);
  const [rows, setRows] = useState<string[][]>([]);
  const [tickerCol, setTickerCol] = useState("");
  const [dateCol, setDateCol] = useState("");
  const [valueCol, setValueCol] = useState("");
  const [nameFilter, setNameFilter] = useState("");
  const [typeFilter, setTypeFilter] = useState("");
  const [unitFilter, setUnitFilter] = useState("");
  const [tolerance, setTolerance] = useState(3);
  const [hours, setHours] = useState("24");
  const [view, setView] = useState<"row" | "file">("row");
  const [priors, setPriors] = useState<Record<string, Record<string, number | null>>>({});

  useEffect(() => {
    fetch("/data/priors.json").then((r) => (r.ok ? r.json() : Promise.reject())).then(setPriors).catch(() => {});
    fetch("/data/markets.json").then((r) => (r.ok ? r.json() : Promise.reject())).then(setMarkets).catch(() => {});
  }, []);

  const onFile = (file: File) => {
    // Read entirely client-side. This file is never sent over the network --
    // no fetch/XHR call touches `text` below, and nothing is written to
    // localStorage/IndexedDB. It lives only in this component's React state
    // and is gone on refresh.
    const reader = new FileReader();
    reader.onload = () => {
      const { headers: h, rows: r } = parseCsv(String(reader.result ?? ""));
      setHeaders(h);
      setRows(r);
      setFileName(file.name);
      const guess = (names: string[]) => h.find((c) => names.includes(c.toLowerCase())) ?? h[0] ?? "";
      setTickerCol(guess([CLIENT_COLS.ticker.toLowerCase(), "ticker", "symbol"]));
      setDateCol(guess([CLIENT_COLS.date.toLowerCase(), "date", "reportdate", "report_date"]));
      setValueCol(guess([CLIENT_COLS.value.toLowerCase(), "value", "signal", "score", "probability"]));
      setNameFilter("");
      setTypeFilter("");
      setUnitFilter("");
    };
    reader.readAsText(file);
  };

  const byTicker = useMemo(() => {
    const m = new Map<string, EarningsMarket[]>();
    for (const mk of markets) m.set(mk.ticker, [...(m.get(mk.ticker) ?? []), mk]);
    return m;
  }, [markets]);

  const nameCol = headers.indexOf(CLIENT_COLS.metricName);
  const typeCol = headers.indexOf(CLIENT_COLS.metricType);
  const distinct = (ci: number) => (ci < 0 ? [] : [...new Set(rows.map((r) => r[ci] ?? ""))].filter(Boolean).sort());
  const unitCol = headers.indexOf(UNIT_COL);
  // Unit groups present: "USD", "RMB", "%", "count", plus "Unrecognized" (never guessed, never mixed in silently).
  const unitGroups = useMemo(() => {
    if (unitCol < 0) return [];
    return [...new Set(rows.map((r) => parseUnit(r[unitCol] ?? "")?.group ?? "Unrecognized"))].sort();
  }, [rows, unitCol]);
  const names = useMemo(() => distinct(nameCol), [rows, nameCol]);
  const types = useMemo(() => distinct(typeCol), [rows, typeCol]);

  // Show values in the most common scale of the chosen unit group (e.g. USD in millions), so mixed
  // "USD (M)" and "USD (B)" rows line up on one axis.
  const displayScale = useMemo(() => {
    if (unitCol < 0 || !unitFilter) return 1;
    const counts = new Map<number, number>();
    for (const r of rows) {
      const u = parseUnit(r[unitCol] ?? "");
      if (u && u.group === unitFilter) counts.set(u.scale, (counts.get(u.scale) ?? 0) + 1);
    }
    return [...counts.entries()].sort((a, b) => b[1] - a[1])[0]?.[0] ?? 1;
  }, [rows, unitCol, unitFilter]);
  const scaleName = displayScale >= 1e12 ? "T" : displayScale >= 1e9 ? "B" : displayScale >= 1e6 ? "M" : displayScale >= 1e3 ? "K" : "";
  const unitLabel = unitFilter && unitFilter !== "Unrecognized" ? `${unitFilter}${scaleName ? ` (${scaleName})` : ""}` : "";

  // Rows that pass the metric / kind / unit pickers (shared by both views).
  const eligible = useMemo(() => rows.map((_, i) => i).filter((i) => {
    const r = rows[i];
    if (nameFilter && r[nameCol] !== nameFilter) return false;
    if (typeFilter && r[typeCol] !== typeFilter) return false;
    if (unitCol >= 0 && unitFilter && (parseUnit(r[unitCol] ?? "")?.group ?? "Unrecognized") !== unitFilter) return false;
    return true;
  }), [rows, nameFilter, typeFilter, unitFilter, nameCol, typeCol, unitCol]);

  const matched = useMemo(() => {
    if (!tickerCol || !dateCol || !valueCol) return [];
    const ti = headers.indexOf(tickerCol), di = headers.indexOf(dateCol), vi = headers.indexOf(valueCol);
    if (ti < 0 || di < 0 || vi < 0) return [];
    const out: { x: number; y: number; label: string; mk: EarningsMarket }[] = [];
    for (const row of rows) {
      if (nameFilter && row[nameCol] !== nameFilter) continue;
      if (typeFilter && row[typeCol] !== typeFilter) continue;
      const ticker = bareTicker(row[ti] ?? "");
      const date = toIsoDate(row[di] ?? "");
      let x = Number(row[vi]);
      if (unitCol >= 0 && unitFilter) {
        const u = parseUnit(row[unitCol] ?? "");
        if ((u?.group ?? "Unrecognized") !== unitFilter) continue;
        if (u) x = (x * u.scale) / displayScale;
      }
      if (!ticker || !date || !Number.isFinite(x)) continue;
      const mk = (byTicker.get(ticker) ?? [])
        .filter((c) => dayDiff(c.reportDate, date) <= tolerance)
        .sort((a, b) => dayDiff(a.reportDate, date) - dayDiff(b.reportDate, date))[0];
      if (!mk) continue;
      const y = mk.lastPrice !== null ? mk.lastPrice : mk.beat === null ? null : mk.beat ? 1 : 0;
      if (y === null) continue;
      out.push({ x, y, label: `${ticker} ${date}`, mk });
    }
    return out;
  }, [rows, headers, tickerCol, dateCol, valueCol, byTicker, nameFilter, typeFilter, tolerance, nameCol, typeCol, unitCol, unitFilter, displayScale]);

  // Tickers in the file with no cached market: only these public ticker symbols are ever shown as commands.
  const missing = useMemo(() => {
    const ti = headers.indexOf(tickerCol);
    if (ti < 0) return [];
    const set = new Set(rows.map((r) => bareTicker(r[ti] ?? "")).filter((t) => /^[A-Z0-9]{1,6}$/.test(t) && !byTicker.has(t)));
    return [...set].sort();
  }, [rows, headers, tickerCol, byTicker]);

  // Market price used for plotting: the pre-report price for settled markets, the live price for open ones.
  const pricePts = useMemo(() => matched.flatMap((m) => {
    const price = m.mk.resolved ? priors[m.mk.slug]?.[hours] : m.mk.lastPrice;
    return price === null || price === undefined ? [] : [{ x: m.x, y: price, label: m.label, group: m.mk.beat === null ? undefined : (m.mk.beat ? 1 : 0) as 0 | 1 }];
  }), [matched, priors, hours]);
  const outcomePts = useMemo(() => matched.filter((m) => m.mk.resolved && m.mk.beat !== null).map((m) => ({ x: m.x, y: m.mk.beat ? 1 : 0 })), [matched]);
  const statPrice = useMemo(() => pearson(pricePts), [pricePts]);
  const statOutcome = useMemo(() => pearson(outcomePts), [outcomePts]);
  const strength = (r: number | null, p: number | null) => r === null ? "Need at least 3 points." :
    `${Math.abs(r) < 0.1 ? "No meaningful relationship" : Math.abs(r) < 0.3 ? "Weak relationship" : Math.abs(r) < 0.5 ? "Moderate relationship" : "Strong relationship"}${p !== null ? (p < 0.05 ? ", statistically significant (p < 0.05)." : ", not statistically significant.") : "."}`;

  // Resolved reports that also have a market price from before the report: the fair-test sample.
  const obs = useMemo<Obs[]>(() => matched.flatMap((m) => {
    const p = priors[m.mk.slug]?.[hours];
    return m.mk.resolved && m.mk.beat !== null && p !== null && p !== undefined
      ? [{ x: m.x, p, y: (m.mk.beat ? 1 : 0) as 0 | 1, label: m.label }] : [];
  }), [matched, priors, hours]);

  return (
    <>
      <div className="callout" style={{ marginBottom: 16 }}>
        <b>Nothing you upload here is sent anywhere.</b> The file is read and parsed entirely in your browser
        (no network request carries its contents) and is held only in this page's memory -- reload the page and
        it's gone. Nothing is written to a server, a database, or even browser storage.
      </div>

      <div className="card card-pad" style={{ marginBottom: 16 }}>
        <div className="filters">
          <label className="btn" style={{ cursor: "pointer" }}>
            Choose file…
            <input type="file" accept=".csv,.tsv,.txt,text/csv,text/tab-separated-values" style={{ display: "none" }}
              onChange={(e) => e.target.files?.[0] && onFile(e.target.files[0])} />
          </label>
          {fileName && <span className="label-sm">{fileName} · {rows.length} row(s)</span>}
        </div>
        {headers.length > 0 && (
          <div className="filters" style={{ marginTop: 10 }}>
            <label className="chk"><span className="label-sm">Ticker column</span>
              <select className="sel" value={tickerCol} onChange={(e) => setTickerCol(e.target.value)}>
                {headers.map((h) => <option key={h}>{h}</option>)}
              </select>
            </label>
            <label className="chk"><span className="label-sm">Date column (M/D/YY or YYYY-MM-DD)</span>
              <select className="sel" value={dateCol} onChange={(e) => setDateCol(e.target.value)}>
                {headers.map((h) => <option key={h}>{h}</option>)}
              </select>
            </label>
            <label className="chk"><span className="label-sm">Your signal column (numeric)</span>
              <select className="sel" value={valueCol} onChange={(e) => setValueCol(e.target.value)}>
                {headers.map((h) => <option key={h}>{h}</option>)}
              </select>
            </label>
          </div>
        )}
        {headers.length > 0 && (
          <div className="filters" style={{ marginTop: 10 }}>
            {names.length > 0 && (
              <label className="chk"><span className="label-sm">Metric (one at a time)</span>
                <select className="sel" value={nameFilter} onChange={(e) => setNameFilter(e.target.value)}>
                  <option value="">All metrics</option>{names.map((n) => <option key={n}>{n}</option>)}
                </select>
              </label>
            )}
            {types.length > 0 && (
              <label className="chk"><span className="label-sm">Kind (Consensus = analysts' guess, Reported = actual)</span>
                <select className="sel" value={typeFilter} onChange={(e) => setTypeFilter(e.target.value)}>
                  <option value="">All kinds</option>{types.map((n) => <option key={n}>{n}</option>)}
                </select>
              </label>
            )}
            {unitGroups.length > 0 && (
              <label className="chk"><span className="label-sm">Unit (don't mix dollars, yuan, % and counts)</span>
                <select className="sel" value={unitFilter} onChange={(e) => setUnitFilter(e.target.value)}>
                  <option value="">All units (not comparable)</option>{unitGroups.map((n) => <option key={n}>{n}</option>)}
                </select>
              </label>
            )}
            <label className="chk"><span className="label-sm">Market price taken … hours before the report day</span>
              <select className="sel" value={hours} onChange={(e) => setHours(e.target.value)}>
                {["168", "72", "24", "6"].map((h) => <option key={h} value={h}>{h}h</option>)}
              </select>
            </label>
            <label className="chk"><span className="label-sm">Date match window (± days)</span>
              <select className="sel" value={tolerance} onChange={(e) => setTolerance(Number(e.target.value))}>
                {[0, 1, 3, 7, 14].map((d) => <option key={d} value={d}>{d}</option>)}
              </select>
            </label>
          </div>
        )}
      </div>

      {headers.length === 0 && <div className="card empty">Choose a CSV/TSV with a ticker, a date, and a numeric column of your own (the client FactSet layout is detected automatically).</div>}

      {headers.length > 0 && (
        <div className="filters" style={{ margin: "4px 0 12px" }}>
          <button className={`btn${view === "row" ? " primary" : ""}`} aria-pressed={view === "row"} onClick={() => setView("row")}>Row by row (minute-level)</button>
          <button className={`btn${view === "file" ? " primary" : ""}`} aria-pressed={view === "file"} onClick={() => setView("file")}>Whole file (statistics)</button>
          <span className="label-sm">{view === "row" ? "Step through one report at a time and see the market minute by minute." : "Pool every matched row and test whether the market beat your signal."}</span>
        </div>
      )}
      {headers.length > 0 && view === "row" && (
        <RowExplorer headers={headers} rows={rows} eligible={eligible} tickerCol={tickerCol} dateCol={dateCol} valueCol={valueCol}
          byTicker={byTicker} tolerance={tolerance} hours={hours} priors={priors} />
      )}
      {view === "file" && (
        <>
      {headers.length > 0 && (
        <div className="two-col">
          <div className="card card-pad">
            <div style={{ fontWeight: 600, marginBottom: 2 }}>Your signal vs. Polymarket's price {hours}h before the report</div>
            <div className="label-sm" style={{ marginBottom: 10 }}>
              Each dot is one earnings report: green ● = the company beat its estimate, red ✕ = it missed, hollow blue ○ = not settled yet.
              Open markets use today's price. Change the hours or date window above and the dots move.
            </div>
            <ScatterChart points={pricePts} xLabel={`${valueCol || "your signal"}${unitLabel ? ` · ${unitLabel}` : ""}`} yLabel={`Yes price (${hours}h before)`} />
          </div>
          <div className="card card-pad">
            <div style={{ fontWeight: 600, marginBottom: 10 }}>How strongly does your signal move with…</div>
            <div className="tiles" style={{ gridTemplateColumns: "1fr 1fr" }}>
              <div className="card tile"><div className="k">…the market price (r, n={pricePts.length})</div><div className="v">{statPrice.r === null ? "—" : statPrice.r.toFixed(3)}</div><div className="label-sm">p = {statPrice.p === null ? "—" : statPrice.p.toFixed(4)}</div></div>
              <div className="card tile"><div className="k">…what actually happened (r, n={outcomePts.length})</div><div className="v">{statOutcome.r === null ? "—" : statOutcome.r.toFixed(3)}</div><div className="label-sm">p = {statOutcome.p === null ? "—" : statOutcome.p.toFixed(4)}</div></div>
            </div>
            <div className="label-sm" style={{ marginTop: 10 }}>
              <b>Matched:</b> {matched.length} of {rows.length} rows · <b>settled:</b> {outcomePts.length} · <b>with a {hours}h price:</b> {obs.length}.
              {matched.length < 3 && " Need at least 3 matched rows for a correlation."}
            </div>
            <div className="label-sm" style={{ marginTop: 6 }}>Signal vs price: {strength(statPrice.r, statPrice.p)}</div>
            <div className="label-sm" style={{ marginTop: 4 }}>Signal vs outcome: {strength(statOutcome.r, statOutcome.p)}</div>
            {missing.length > 0 && (
              <div className="label-sm" style={{ marginTop: 6 }}>
                No cached market for: {missing.join(", ")}. Fetch one with <code>python scripts/fetch_ticker.py TICKER</code> (sends only the ticker symbol).
              </div>
            )}
          </div>
        </div>
      )}
      {headers.length > 0 && (
        <>
          <div className="filters" style={{ marginTop: 16 }}>
            {Object.keys(priors).length === 0 && <span className="label-sm">No pre-report prices cached yet: run <code>python scripts/fetch_priors.py</code></span>}
            {unitGroups.length > 1 && !unitFilter && <span className="label-sm" style={{ color: "var(--bad)" }}>⚠ File mixes units ({unitGroups.join(", ")}). Pick one unit above before trusting the correlation.</span>}
            {unitFilter === "Unrecognized" && <span className="label-sm" style={{ color: "var(--bad)" }}>⚠ These unit labels weren't recognised, so values are used as-is.</span>}
            {typeFilter === "Reported" && <span className="label-sm" style={{ color: "var(--bad)" }}>⚠ "Reported" values are only known after the event: that is look-ahead, not a forecast.</span>}
          </div>
          <ClientAnalysis obs={obs} hours={hours} />
        </>
      )}
        </>
      )}
    </>
  );
}
