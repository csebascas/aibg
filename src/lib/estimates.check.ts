// Self-check for lib/estimates.ts (synthetic numbers only). Run: npm run check:estimates
import type { ContractSummary } from "./contracts";
import { edgeAt, estimatesFromCsv, estimatesToCsv, impliedMedian, impliedYes, monotone, parseUtc, readLadder, settledRange, unitScale } from "./estimates";

const ok = (cond: boolean, what: string) => { if (!cond) throw new Error(`FAIL: ${what}`); };
const near = (a: number, b: number, tol = 1e-6) => Math.abs(a - b) <= tol;

ok(parseUtc("2026-10-15") === Date.UTC(2026, 9, 15) / 1000, "date only = 00:00 UTC");
ok(parseUtc("2026-10-15 14:30") === Date.UTC(2026, 9, 15, 14, 30) / 1000, "date + time, no zone = UTC");
ok(parseUtc("2026-10-15T14:30Z") === Date.UTC(2026, 9, 15, 14, 30) / 1000, "ISO with Z");
ok(parseUtc("2026-10-15T16:30+02:00") === Date.UTC(2026, 9, 15, 14, 30) / 1000, "ISO with offset");
ok(parseUtc("10/15/2026") === Date.UTC(2026, 9, 15) / 1000, "US date");
ok(parseUtc("soon") === null, "junk rejected");

ok(unitScale("") === 1 && unitScale("COUNT (M)") === 1e6 && unitScale("%") === 1 && unitScale("parsecs") === null, "unit scales");

const csv = estimatesToCsv([{ id: "x", ticker: "TSLA", eventId: "KXTSLA-26OCTDELIV", metric: 'Deliveries, "total"', asOf: Date.UTC(2026, 8, 20, 9, 5) / 1000,
  estimate: 0.47, consensus: 0.46, reported: null, unit: "COUNT (M)", note: "", dummy: true }]);
const back = estimatesFromCsv(csv);
ok(back.errors.length === 0 && back.rows.length === 1, "CSV round trip parses");
const r = back.rows[0];
ok(r.metric === 'Deliveries, "total"' && r.estimate === 0.47 && r.reported === null && r.dummy && r.asOf === Date.UTC(2026, 8, 20, 9, 5) / 1000, "CSV round trip keeps values");
ok(estimatesFromCsv("ticker,estimate\nTSLA,1\n").errors[0].startsWith("Missing column"), "missing columns reported");
ok(estimatesFromCsv(`${"ticker,kalshi_event,as_of_utc,estimate"}\nTSLA,KX,2026-01-01,abc\n`).errors.length === 1, "bad number reported");

ok(JSON.stringify(monotone([0.9, 0.5, 0.7, 0.2])) === JSON.stringify([0.9, 0.6, 0.6, 0.2]), "pool adjacent violators");

const m = (strike: number, outcome: "yes" | "no" | null = null) => ({ strike, outcome }) as ContractSummary;
const rungs = [100, 110, 120].map((s, i) => ({ market: m(s), strike: s, pts: [{ t: 0, p: [0.9, 0.7, 0.3][i] }, { t: 100, p: 0.5 }] }));
const reads = readLadder(rungs, 50);
ok(reads[1].p === 0.7 && reads[1].ageSec === 50, "ladder read = last trade at or before t");
const med = impliedMedian(reads)!;
ok(med.side === "inside" && near(med.value, 115), "median interpolated between 110 (70%) and 120 (30%)");
ok(impliedMedian(readLadder(rungs, -1)) === null, "no prices yet = no median");

ok(near(impliedYes(100, 100, 0.03), 0.5) && impliedYes(110, 100, 0.03) > 0.99 && impliedYes(100, 100, 0) === 0, "normal model");
const edge = edgeAt(reads, 115, 0.03);
ok(edge[0].cents! > 0 && edge[2].cents! < 0 && edge[2].modelP < 0.5, "edge sign: estimate 115 says above-100 is cheap, above-120 is dear");

ok(JSON.stringify(settledRange([m(100, "yes"), m(110, "yes"), m(120, "no")])) === JSON.stringify({ lo: 110, hi: 120 }), "settled bracket");
ok(settledRange([m(100)]) === null, "unsettled = null");

console.log("estimates.check: all passed");
