import { ChangeEvent, useEffect, useMemo, useRef, useState } from "react";
import { type ContractSummary, loadIndex } from "../lib/contracts";
import {
  type Estimate, dummyEstimate, estimatesFromCsv, estimatesToCsv, fmtAsOf, impliedMedian, inStrikeUnits, lanesOf, loadLadder, newId,
  parseUtc, readLadder, settledRange, unitScale,
} from "../lib/estimates";
import { type EventInfo, fmtDuration, fmtNum, fmtUtc, seriesOfTicker, tickersOf } from "./contractNav";
import { useAsync } from "./ContractPage";
import { EstimateBars } from "./EstimateBars";
import { EstimateTimeline } from "./EstimateTimeline";
import { EstimateSummary } from "./EstimateSummary";
import { dummyDataset } from "../lib/estimateStats";

// MScience estimates are CLIENT DATA (CLAUDE.md rule 4): rows live in React state only, never in web storage, never logged,
// and leave this tab only through the Save CSV download the user clicks.

const DEFAULT_EVENT = "KXTSLA-26OCTDELIV";
const UNITS = ["COUNT (K)", "COUNT (M)", "USD (M)", "USD (B)", "%"];
const FIELD = { estimate: "Estimate", consensus: "Consensus", reported: "Reported" } as const;

const go = (eventId: string) => { window.location.hash = `estimates/${encodeURIComponent(eventId)}`; };
const toNum = (s: string) => (s.trim() === "" || !Number.isFinite(Number(s)) ? null : Number(s));
const isDummyNote = (n: string) => /^DUMMY\b/.test(n);

/** The event to open for a company (or for everyone): the Tesla deliveries demo, else the newest resolved one, else the first. */
const pickDefault = (evs: EventInfo[]) =>
  evs.find((e) => e.id === DEFAULT_EVENT) ?? evs.filter((e) => e.status === "resolved").sort((a, b) => (b.date ?? "").localeCompare(a.date ?? ""))[0] ?? evs[0];

function download(name: string, text: string) {
  const url = URL.createObjectURL(new Blob([text], { type: "text/csv" }));
  const a = document.createElement("a");
  a.href = url; a.download = name;
  document.body.appendChild(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

export function EstimatesPage({ route }: { route: string }) {
  const idx = useAsync("index", loadIndex);
  const kpi = useMemo(() => (idx.data ?? []).filter((m) => m.venue === "kalshi" && m.kind === "kpi"), [idx.data]);
  if (idx.loading) return <div className="card card-pad cp-msg">Loading the contract index…</div>;
  if (!kpi.length) {
    return (
      <div className="card card-pad cp-msg">
        <h3 style={{ margin: "0 0 6px" }}>No Kalshi company-number contracts fetched yet</h3>
        <p style={{ margin: "0 0 10px", color: "var(--ink-2)" }}>
          This tab compares estimates with Kalshi&rsquo;s &ldquo;Above X&rdquo; contracts on company numbers (deliveries, subscribers, GMV…), read from the local contract store (<code>public/data/contracts/</code>, git-ignored). Fill it from the repo root, then refresh this page:
        </p>
        <pre className="cp-code">.venv/bin/python scripts/fetch_kalshi_contracts.py --ticker TSLA</pre>
        <p style={{ margin: "10px 0 0", color: "var(--muted)", fontSize: 12.5 }}>Swap TSLA for any ticker. Only public market data is stored here, never client data.</p>
      </div>
    );
  }
  return <Workspace kpi={kpi} route={route} />;
}

interface Msg { loaded: number; errors: string[]; missing: string[] }

function Workspace({ kpi, route }: { kpi: ContractSummary[]; route: string }) {
  const tickers = useMemo(() => tickersOf(kpi), [kpi]);
  const { byEvent, dflt } = useMemo(() => {
    const m = new Map<string, { ticker: string; event: EventInfo }>();
    for (const t of tickers) for (const s of seriesOfTicker(kpi, t)) for (const event of s.events) m.set(event.id, { ticker: t, event });
    return { byEvent: m, dflt: pickDefault([...m.values()].map((v) => v.event)).id };
  }, [kpi, tickers]);

  let want = "";
  try { want = decodeURIComponent(route); } catch { /* bad escape: fall back to the default event */ }
  const { ticker, event } = byEvent.get(want) ?? byEvent.get(want.toUpperCase()) ?? byEvent.get(dflt)!;
  const eventId = event.id;

  // every Kalshi KPI event of every company: the dummy dataset and the all-events summary span all of them
  const allLanes = useMemo(() => lanesOf([...byEvent.values()].map((v) => v.event)), [byEvent]);
  const marketsByEvent = useMemo(() => new Map([...byEvent].map(([id, v]) => [id, v.event.markets])), [byEvent]);
  const labelOf = useMemo(() => { const m = new Map(allLanes.map((l) => [l.event.id, l.label])); return (id: string) => m.get(id) ?? id; }, [allLanes]);

  const events = useMemo(() => seriesOfTicker(kpi, ticker).flatMap((s) => s.events), [kpi, ticker]);
  const lanes = useMemo(() => lanesOf(events), [events]);
  const lane = lanes.find((l) => l.event.id === eventId);
  const ladderQ = useAsync(`ladder:${eventId}`, () => loadLadder(event.markets));
  const rungs = ladderQ.data;
  const now = Math.floor(Date.now() / 1000);

  const [rows, setRows] = useState<Estimate[]>([]);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [sigmaPct, setSigmaPct] = useState(0.03);
  const [sigmaText, setSigmaText] = useState("3");
  const [dirty, setDirty] = useState(false);
  const [msg, setMsg] = useState<Msg | null>(null);
  const seeded = useRef(new Set<string>());
  const fileRef = useRef<HTMLInputElement>(null);

  // first look at an event with no rows: drop in an invented estimate so the charts have something to show
  useEffect(() => {
    if (!rungs?.length || !lane || seeded.current.has(eventId)) return;
    seeded.current.add(eventId);
    if (rows.some((r) => r.eventId === eventId)) return;
    const d = dummyEstimate(lane, rungs, now);
    setRows((rs) => [...rs, d]);
    setSelectedId(d.id);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [rungs, lane, eventId]);

  // leaving the page with unsaved real rows would lose them
  useEffect(() => {
    if (!dirty) return;
    const warn = (e: BeforeUnloadEvent) => { e.preventDefault(); e.returnValue = ""; };
    window.addEventListener("beforeunload", warn);
    return () => window.removeEventListener("beforeunload", warn);
  }, [dirty]);

  const laneIds = useMemo(() => new Set(lanes.map((l) => l.event.id)), [lanes]);
  const here = useMemo(() => rows.filter((r) => laneIds.has(r.eventId)), [rows, laneIds]);
  const row = rows.find((r) => r.id === selectedId && r.eventId === eventId) ?? rows.find((r) => r.eventId === eventId);

  // drags (timeline, bars) leave a dummy a dummy so playing around does not count as work to save; table edits make it real
  const update = (id: string, patch: Partial<Estimate>, real: boolean) => {
    const was = rows.find((r) => r.id === id);
    if (!was) return;
    if (real || !was.dummy) setDirty(true);
    setRows((rs) => rs.map((r) => r.id !== id ? r : r.dummy && !real ? { ...r, ...patch } : { ...r, dummy: false, note: r.dummy && isDummyNote(r.note) ? "" : r.note, ...patch }));
  };
  const pick = (r: Estimate) => { setSelectedId(r.id); if (r.eventId !== eventId) go(r.eventId); };
  const remove = (id: string) => {
    if (rows.find((r) => r.id === id)?.dummy === false) setDirty(true);
    setRows((rs) => rs.filter((r) => r.id !== id));
  };
  const add = () => {
    if (!lane) return;
    const r: Estimate = {
      id: newId(), ticker, eventId, metric: lane.label.split(" · ").pop() ?? "", asOf: Math.floor(Math.min(now, lane.end) / 60) * 60,
      estimate: null, consensus: null, reported: null, unit: "", note: "", dummy: false,
    };
    setRows((rs) => [...rs, r]); setSelectedId(r.id); setDirty(true);
  };

  const onFile = async (e: ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = ""; // so the same file can be chosen again
    if (!file) return;
    let text: string;
    try { text = await file.text(); } catch { setMsg({ loaded: 0, errors: ["Could not read that file."], missing: [] }); return; }
    const { rows: got, errors } = estimatesFromCsv(text);
    if (got.length) {
      const covered = new Set(got.map((r) => r.eventId));
      const first = got.find((r) => byEvent.has(r.eventId)) ?? got[0];
      setRows((rs) => [...rs.filter((r) => !(r.dummy && covered.has(r.eventId))), ...got]);
      setSelectedId(first.id);
      if (got.some((r) => !r.dummy)) setDirty(true);
      if (byEvent.has(first.eventId)) go(first.eventId);
    }
    setMsg({ loaded: got.length, errors, missing: [...new Set(got.filter((r) => !byEvent.has(r.eventId)).map((r) => r.eventId))] });
  };
  // invented rows for every settled event, in the real CSV shape; replaces earlier dummies, never touches real rows
  const loadDummy = () => {
    const d = dummyDataset(allLanes, newId);
    const covered = new Set(d.map((r) => r.eventId));
    // only swap dummies for the events being filled in: the event you are looking at stays on screen, and the summary above updates
    setRows((rs) => [...rs.filter((r) => !(r.dummy && covered.has(r.eventId))), ...d]);
  };
  const clearDummy = () => setRows((rs) => rs.filter((r) => !r.dummy));
  // dummies stay out of the saved file so invented numbers never sit next to real MScience rows
  const save = () => { download(`mscience_estimates_${new Date().toISOString().slice(0, 10)}.csv`, estimatesToCsv(rows.filter((r) => !r.dummy))); setDirty(false); };
  const template = () => { if (lane && rungs?.length) download("mscience_estimates_template.csv", estimatesToCsv([dummyEstimate(lane, rungs, now)])); };

  // ── what the market showed when the selected estimate was published ──
  const reads = useMemo(() => (rungs && row ? readLadder(rungs, row.asOf) : null), [rungs, row?.asOf]); // eslint-disable-line react-hooks/exhaustive-deps
  const traded = reads?.filter((r) => r.p !== null).length ?? 0;
  const oldest = reads?.reduce<number | null>((m, r) => (r.ageSec === null ? m : Math.max(m ?? 0, r.ageSec)), null) ?? null;
  const values = row ? inStrikeUnits(row) : null;
  const scale = row ? unitScale(row.unit) : 1;
  const lo = rungs?.[0]?.strike, hi = rungs?.[rungs.length - 1]?.strike;
  const unitsOff = values?.estimate != null && lo != null && hi != null && (values.estimate < 0.2 * lo || values.estimate > 5 * hi);
  const nHidden = rows.length - here.length;
  const nStrikes = event.markets.filter((m) => m.strike !== null).length;

  return (
    <div className="es">
      <div className="es-picker card">
        <b>Dummy data</b>
        <button className="btn" onClick={loadDummy} title="Made-up estimate, consensus and reported number for each settled event. Never saved.">Load dummy dataset</button>
        <button className="btn" onClick={clearDummy} disabled={!rows.some((r) => r.dummy)}>Clear dummy rows</button>
      </div>

      <EstimateSummary rows={rows} markets={marketsByEvent} labelOf={labelOf} onOpen={pick} />

      <div className="es-picker card">
        <label className="es-pick">
          <span className="label-sm">Company</span>
          <select className="sel" value={ticker} aria-label="Company ticker" onChange={(e) => go(pickDefault(seriesOfTicker(kpi, e.target.value).flatMap((s) => s.events)).id)}>
            {tickers.map((t) => <option key={t} value={t}>{t}</option>)}
          </select>
        </label>
        <label className="es-pick es-pick-ev">
          <span className="label-sm">Event</span>
          <select className="sel" value={eventId} aria-label="Kalshi event" onChange={(e) => go(e.target.value)}>
            {!lane && <option value={eventId}>{event.title}</option>}
            {lanes.map((l) => <option key={l.event.id} value={l.event.id}>{l.label} ({l.event.status})</option>)}
          </select>
        </label>
        <span className="es-evinfo label-sm">
          <span className="venue-dot Kalshi" /><code>{eventId}</code> · {nStrikes} strike{nStrikes === 1 ? "" : "s"}
          {lo != null && hi != null && <> from {fmtNum(lo, 4)} to {fmtNum(hi, 4)}</>}
        </span>
      </div>

      <EstimateTimeline lanes={lanes} selectedEventId={eventId} estimates={here} selectedId={row?.id ?? null} now={now}
        onPickEvent={go} onSelect={(id) => { const r = rows.find((x) => x.id === id); if (r) pick(r); }} onMove={(id, asOf) => update(id, { asOf }, false)} />

      <div className="es-grid">
        <aside className="es-side">
          <section className="card card-pad">
            <h4 className="es-h">Market when MScience published</h4>
            {!row ? <p className="label-sm es-p">Pick an estimate to see what the market showed when it was published.</p>
              : !reads ? <p className="label-sm es-p">{ladderQ.error ? "Prices did not load." : "Loading prices…"}</p>
              : (
                <p className="es-p">
                  {fmtUtc(row.asOf)}. {traded} of {reads.length} strikes had traded
                  {oldest !== null && <>; oldest trade <span className={oldest > 360 * 60 ? "flag-warn" : undefined}>{fmtDuration(oldest / 60)} old</span></>}.
                </p>
              )}
          </section>
        </aside>
        <div className="es-main">
          {row && scale === null && (
            <div className="es-note flag-warn" role="alert">
              The unit &ldquo;{row.unit}&rdquo; is not recognised, so this estimate cannot be compared with the strikes. Use COUNT (M), USD (B), % and so on, or leave the Unit empty if the numbers are already in the strikes&rsquo; unit.
            </div>
          )}
          {unitsOff && values?.estimate != null && (
            <div className="es-note flag-warn" role="alert">
              Units look off: this ladder&rsquo;s strikes run {fmtNum(lo, 4)}–{fmtNum(hi, 4)}; your estimate is {fmtNum(values.estimate, 4)} in those units. Set the Unit column (e.g. COUNT (M) for millions).
            </div>
          )}
          {ladderQ.error ? (
            <div className="card card-pad cp-msg"><b>Could not load this event&rsquo;s prices.</b> <span className="label-sm">{ladderQ.error}</span><div style={{ marginTop: 8 }}><button className="btn" onClick={ladderQ.reload}>Try again</button></div></div>
          ) : ladderQ.loading ? (
            <div className="card card-pad cp-msg label-sm">Loading this event&rsquo;s strike prices…</div>
          ) : !rungs?.length ? (
            <div className="card card-pad cp-msg label-sm">No strike prices are stored for this event. Re-run the fetch script for this ticker.</div>
          ) : !row || !reads ? (
            <div className="card card-pad cp-msg label-sm">No estimate for this event yet. Use &ldquo;Add estimate&rdquo; below or load a CSV.</div>
          ) : (
            <EstimateBars row={row} values={values!} reads={reads} marketMedian={impliedMedian(reads)} settled={settledRange(event.markets)} sigmaPct={sigmaPct}
              onChangeEstimate={(v) => { if (scale) update(row.id, { estimate: +(v / scale).toPrecision(6) }, false); }}
              sigmaControl={
                <label className="es-sigma">
                  <span className="es-h">Typical miss (%)</span>
                  <input className="num" type="number" step={0.5} min={0.1} max={100} value={sigmaText} aria-label="Typical miss in percent"
                    onChange={(e) => { setSigmaText(e.target.value); const n = Number(e.target.value); if (e.target.value !== "" && n >= 0.1 && n <= 100) setSigmaPct(n / 100); }}
                    onBlur={() => setSigmaText(String(+(sigmaPct * 100).toFixed(2)))} />
                  <span className="label-sm"> how far MScience usually lands from reported. Placeholder until the team picks a method.</span>
                </label>
              } />
          )}
        </div>

      </div>

      <section className="card es-entry">
        <div className="es-entry-h">
          <div>
            <h3>Enter estimates by hand</h3>
            <div className="label-sm">{here.length} estimate{here.length === 1 ? "" : "s"} for {ticker}. Times are UTC. Click a row to chart it.</div>
          </div>
          <div className="es-actions">
            <button className="btn" onClick={() => fileRef.current?.click()}>Load CSV…</button>
            <input ref={fileRef} type="file" accept=".csv,.tsv,.txt" hidden aria-label="Choose an estimates CSV file" onChange={onFile} />
            <button className="btn" onClick={save} disabled={!rows.some((r) => !r.dummy)} title="Saves every real row (all companies); dummy rows are left out">Save CSV</button>
            {dirty && <span className="pill es-dirty" role="status">Unsaved changes</span>}
            <button className="btn" onClick={template} disabled={!lane || !rungs?.length}>Download template</button>
          </div>
        </div>
        <p className="label-sm es-privacy">Rows stay in this tab only; nothing is saved until you click Save CSV (keep files in ~/client-data/). Dummy rows are never saved.</p>

        {msg && (
          <div className="es-msg" role="status">
            <div className="es-msg-h">
              <b>{msg.loaded ? `Loaded ${msg.loaded} estimate${msg.loaded === 1 ? "" : "s"}.` : "Nothing was loaded."}</b>
              <button className="btn" onClick={() => setMsg(null)}>Dismiss</button>
            </div>
            {msg.errors.length > 0 && (
              <ul className="es-list">
                {msg.errors.slice(0, 40).map((e, i) => <li key={i}>{e}</li>)}
                {msg.errors.length > 40 && <li>…and {msg.errors.length - 40} more.</li>}
              </ul>
            )}
            {msg.missing.length > 0 && (
              <div className="es-miss">
                Not in the local contract store: {msg.missing.map((id, i) => <span key={id}>{i ? ", " : ""}<code>{id}</code></span>)}.
                {" "}Those rows are kept and saved but not shown. Fetch the company with <code>.venv/bin/python scripts/fetch_kalshi_contracts.py --ticker TICKER</code> and refresh.
              </div>
            )}
          </div>
        )}

        <div className="table-wrap">
          <table className="grid es-table">
            <thead>
              <tr>
                <th>Event</th><th>Metric</th><th>Published (UTC)</th>
                <th className="num">Estimate</th><th className="num">Consensus</th><th className="num">Reported</th>
                <th>Unit</th><th>Note</th><th><span className="es-sr">Flag and delete</span></th>
              </tr>
            </thead>
            <tbody>
              {here.map((r, i) => {
                const n = i + 1;
                return (
                  <tr key={r.id} className={r.id === row?.id ? "selected" : undefined} onClick={() => pick(r)}
                    onFocus={(e) => { if ((e.target as HTMLElement).tagName !== "BUTTON") pick(r); }}>
                    <td>
                      <select className="sel es-w-ev" aria-label={`Event, row ${n}`} value={r.eventId} onChange={(e) => update(r.id, { eventId: e.target.value }, true)}>
                        {lanes.map((l) => <option key={l.event.id} value={l.event.id}>{l.label}</option>)}
                      </select>
                    </td>
                    <td><input className="es-in es-w-m" type="text" aria-label={`Metric, row ${n}`} value={r.metric} onChange={(e) => update(r.id, { metric: e.target.value }, true)} /></td>
                    <td>
                      <input key={r.asOf} className="es-in es-w-dt" type="text" placeholder="YYYY-MM-DD HH:MM" aria-label={`Published (UTC), row ${n}`}
                        title="UTC, 24-hour clock. A bare date means 00:00 UTC. Press Enter or leave the box to apply; anything unreadable is put back."
                        defaultValue={fmtAsOf(r.asOf).slice(0, 16).replace("T", " ")}
                        onBlur={(e) => { const t = parseUtc(e.target.value); if (t === null) e.target.value = fmtAsOf(r.asOf).slice(0, 16).replace("T", " "); else if (t !== r.asOf) update(r.id, { asOf: t }, true); }}
                        onKeyDown={(e) => { if (e.key === "Enter") e.currentTarget.blur(); }} />
                    </td>
                    {(["estimate", "consensus", "reported"] as const).map((k) => (
                      <td key={k}>
                        <input className="es-in es-w-n" type="number" step="any" inputMode="decimal" aria-label={`${FIELD[k]}, row ${n}`} value={r[k] ?? ""}
                          onChange={(e) => update(r.id, { [k]: toNum(e.target.value) } as Partial<Estimate>, true)} />
                      </td>
                    ))}
                    <td>
                      <input className="es-in es-w-u" type="text" list="es-units" placeholder="strike unit" aria-label={`Unit, row ${n}`} aria-invalid={unitScale(r.unit) === null}
                        value={r.unit} onChange={(e) => update(r.id, { unit: e.target.value }, true)} />
                    </td>
                    <td><input className="es-in es-w-note" type="text" aria-label={`Note, row ${n}`} value={r.note} onChange={(e) => update(r.id, { note: e.target.value }, true)} /></td>
                    <td>
                      <div className="es-end">
                        {r.dummy && <span className="pill es-dummy" title="Invented placeholder, not MScience data. Editing it in this table makes it a real row.">dummy</span>}
                        <button className="btn" aria-label={`Delete row ${n}`} onClick={(e) => { e.stopPropagation(); remove(r.id); }}>Delete</button>
                      </div>
                    </td>
                  </tr>
                );
              })}
              {!here.length && <tr><td colSpan={9} className="es-none">No estimates for {ticker} yet. Add one below or load a CSV.</td></tr>}
            </tbody>
          </table>
          <datalist id="es-units">{UNITS.map((u) => <option key={u} value={u} />)}</datalist>
        </div>

        <div className="es-foot">
          <button className="btn primary" onClick={add} disabled={!lane}>Add estimate</button>
          <span className="label-sm">
            New rows start at the end of the selected event (or now, if it is still open). Leave Unit empty when the numbers are already in the strikes&rsquo; unit.
            {nHidden > 0 && <> {nHidden} loaded row{nHidden === 1 ? "" : "s"} belong{nHidden === 1 ? "s" : ""} to other companies or to events not in the store; they are kept and saved but not shown for {ticker}.</>}
          </span>
        </div>
      </section>
    </div>
  );
}
