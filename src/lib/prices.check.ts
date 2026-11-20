// Self-check for lib/prices.ts (synthetic numbers only).
import { AuditLog } from "./audit";
import { type Tick, asOfFor, assertNotAfter, etWallToUnix, observe, snapshotAt } from "./prices";

const ok = (c: boolean, what: string) => { if (!c) throw new Error(`FAIL: ${what}`); };
const throws = (f: () => void) => { try { f(); } catch (e) { return String(e); } return null; };

// ET helper, both sides of DST (EDT = UTC-4 in July, EST = UTC-5 in November)
ok(etWallToUnix("2026-07-01", 23, 59) === Date.UTC(2026, 6, 2, 3, 59) / 1000, "23:59 EDT");
ok(etWallToUnix("2026-11-02", 23, 59) === Date.UTC(2026, 10, 3, 4, 59) / 1000, "23:59 EST");
// date-only rule: 23:59 ET the day BEFORE; a timestamped row is used as is
const dateOnly = { estimateTs: null, estimateDate: "2026-11-03", dateOnly: true };
ok(asOfFor(dateOnly) === Date.UTC(2026, 10, 3, 4, 59) / 1000, "date-only 2026-11-03 -> 23:59 ET on 11-02");
ok(asOfFor({ estimateTs: 12345, estimateDate: "2026-11-03", dateOnly: false }) === 12345, "timestamped row uses its own time");

const T = 10_000;
const min = (t: number, o: Partial<Tick> = {}): Tick => ({ t, p: null, ...o });

// source order: tight quote -> mid
let o = observe({ marketTicker: "M", strike: 1, ticks: [min(T - 100, { p: 0.5 }), min(T - 60, { bid: 0.4, ask: 0.46 })] }, T);
ok(o.source === "mid" && Math.abs(o.p! - 0.43) < 1e-9 && o.obsT === T - 60, "mid when spread <= cap");
// wide quote -> last trade
o = observe({ marketTicker: "M", strike: 1, ticks: [min(T - 100, { p: 0.5 }), min(T - 60, { bid: 0.2, ask: 0.6 })] }, T);
ok(o.source === "last_trade" && o.p === 0.5 && o.spreadCents! > 10, "wide spread falls back to last trade");
// nothing -> none
o = observe({ marketTicker: "M", strike: 1, ticks: [min(T + 5, { p: 0.9 })] }, T);
ok(o.source === "none" && o.p === null && o.stale, "only future ticks = no price");
// future ticks never used even when much better
o = observe({ marketTicker: "M", strike: 1, ticks: [min(T - 10, { p: 0.3 }), min(T + 1, { p: 0.99, bid: 0.98, ask: 0.99 })] }, T);
ok(o.p === 0.3 && o.obsT === T - 10, "backward as-of, never nearest");
// exactly at T is allowed
ok(observe({ marketTicker: "M", strike: 1, ticks: [min(T, { p: 0.4 })] }, T).p === 0.4, "tick at T is used");
// staleness
o = observe({ marketTicker: "M", strike: 1, ticks: [min(T - 25 * 3600, { p: 0.4 })] }, T);
ok(o.stale && o.ageSec === 25 * 3600, "older than 24h = stale");
// volume and OI use only <= T
o = observe({ marketTicker: "M", strike: 1, ticks: [min(T - 20, { p: 0.4, vol: 3, oi: 7 }), min(T - 10, { vol: 2, oi: 9 }), min(T + 10, { vol: 100, oi: 100 })] }, T);
ok(o.volume === 5 && o.oi === 9, "volume/oi to T only");

// leakage assertion is enforced in code
ok(throws(() => assertNotAfter(T + 1, T, "x"))?.includes("LEAKAGE") === true, "assertNotAfter throws on a later observation");
ok(throws(() => assertNotAfter(T, T, "x")) === null, "equal is fine");

// snapshot: LOW_QUALITY when most strikes are stale/empty
const a = new AuditLog("t");
const snap = snapshotAt([
  { marketTicker: "A", strike: 2, ticks: [min(T - 3 * 86400, { p: 0.5 })] },
  { marketTicker: "B", strike: 1, ticks: [] },
  { marketTicker: "C", strike: 3, ticks: [min(T - 5, { p: 0.2 })] },
], T, a, { matchKey: "K|x|2026|Q1", eventTicker: "E" });
ok(snap.strikes.map((s) => s.strike).join() === "1,2,3" && snap.flags[0] === "LOW_QUALITY", "sorted by strike; 2 of 3 stale -> LOW_QUALITY");
ok(a.all().filter((r) => r.rule === "asof_price").length === 3 && a.all().some((r) => r.rule === "low_quality"), "per-strike and event records");

console.log("prices.check: all passed");

ok(observe({ marketTicker: "M", strike: 1, ticks: [min(T, { bid: .24, ask: .34 })] }, T).source === "mid", "exact ten-cent spread is inside cap");
