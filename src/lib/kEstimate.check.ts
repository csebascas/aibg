// Self-check for lib/kEstimate.ts end to end (steps 3-5) on a synthetic Normal(100, 5) ladder.
import { AuditLog } from "./audit";
import { Phi } from "./distribution";
import type { MsRow } from "./ingest";
import { estimateK, tagVolumes } from "./kEstimate";
import type { LadderTicks, Tick } from "./prices";
import type { IndexRow } from "./matchIndex";
import type { Matched } from "./select";

const ok = (c: boolean, what: string) => { if (!c) throw new Error(`FAIL: ${what}`); };
const T = Date.UTC(2026, 9, 20, 14, 0) / 1000;
const strikes = [90, 95, 100, 105, 110];

const ladder = (mu: number, sd: number, vol: number, afterPrice = 0.5): LadderTicks[] => strikes.map((k) => {
  const p = 1 - Phi((k - mu) / sd);
  const ticks: Tick[] = [
    { t: T - 7200, p, bid: p - 0.01, ask: p + 0.01, vol, oi: 50 },
    // a later, very different price: if it leaked, K would move
    { t: T + 60, p: afterPrice, bid: afterPrice - 0.01, ask: afterPrice + 0.01, vol: 1000, oi: 50 },
  ];
  return { marketTicker: `E-${k}`, strike: k, ticks };
});
const matched = (key: string, C: number | null = 99): Matched => {
  const parts = { ticker: "AAL", metric: key, fiscalYear: 2026, fiscalQuarter: 3 as const };
  const row: MsRow = { line: 2, matchKey: `AAL|${key.toLowerCase()}|2026|Q3`, keyDisplay: `AAL|${key}|2026|Q3`, parts, periodEnd: "2026-09-30", estimateType: "END_OF_QUARTER", estimateTs: T, estimateDate: "2026-10-20", dateOnly: false, M: 101, C, A: null, unit: "", unitKind: "unknown", tier: "T1" };
  const event = { eventTicker: `E-${key}`, strikeType: "ABOVE", strikes, settlementTs: T } as IndexRow;
  return { row, event, daysAfterPeriodEnd: 20, via: "exact_key" };
};

const a = new AuditLog("t");
const k = estimateK(matched("a"), ladder(100, 5, 10), a);
ok(k.K !== null && Math.abs(k.K - 100) < 0.5 && Math.abs(k.sigmaK! - 5) < 0.5, `K recovers mu (got ${k.K})`);
ok(k.KMedianInterp !== null && Math.abs(k.gap!) < 0.5, "median check agrees");
ok(k.snapshot.strikes.every((s) => s.obsT! <= T && s.source === "mid"), "no price after t, quotes used");
ok(Math.abs(k.K! - estimateK(matched("a"), ladder(100, 5, 10, 0.99), new AuditLog("t")).K!) < 1e-9, "changing the post-t price changes nothing (no leakage)");
ok(k.volume === 50 && k.flags.length === 0, "volume to t and no flags");
ok(a.forKey("AAL|a|2026|Q3").some((r) => r.rule === "k_estimate") && a.forKey("AAL|a|2026|Q3").some((r) => r.rule === "sanity" && r.action === "COMPUTED"), "estimate audited, sanity passed");

// Stale prices remain inspectable and cannot supply a second strike for either method.
const staleLadder = ladder(100, 5, 10).map((leg, i) => ({
  ...leg,
  ticks: [{ ...leg.ticks[0], t: T - 24 * 3600 - (i === 0 ? 0 : 1) }, leg.ticks[1]],
}));
const staleFit = estimateK(matched("stale"), staleLadder, a);
ok(!staleFit.snapshot.strikes[0].stale && staleFit.snapshot.strikes[1].stale, "24 hours inclusive, older prices flagged");
ok(staleFit.K === null && staleFit.KMedianInterp === null, "one fresh strike cannot produce either estimate");
const freshLadder = ladder(100, 5, 10);
freshLadder[2].ticks[0].t = T - 24 * 3600 - 1;
const freshFit = estimateK(matched("fresh"), freshLadder, a);
ok(freshFit.fit.rows.length === 4 && !freshFit.fit.rows.some((r) => r.strike === 100), "stale strike is dropped before pooling and fitting");
ok(freshFit.K !== null && freshFit.KMedianInterp !== null, "fresh strikes can still produce both estimates");

// sanity flags: consensus 70 is far from K
const far = estimateK(matched("b", 70), ladder(100, 5, 10), new AuditLog("t"));
ok(far.flags.includes("SANITY_C") && !far.flags.includes("SANITY_RANGE"), "K far from C flagged");
// out of strike range: mu = 112 (a saturated ladder such as 130 clips flat and is INVERTED instead)
const out = estimateK(matched("c"), ladder(112, 5, 10), new AuditLog("t"));
ok(out.flags.includes("SANITY_RANGE"), "K outside strike range flagged");

// volume split at the batch median
const rs = [10, 20, 30].map((v, i) => estimateK(matched(`v${i}`), ladder(100, 5, v), new AuditLog("t")));
const cut = tagVolumes(rs, a);
ok(cut === 100 && rs.map((r) => r.volumeTag).join() === "LOW_VOL,LOW_VOL,HIGH_VOL", `median split (cut ${cut}, ${rs.map((r) => r.volume)})`);

console.log("kEstimate.check: all passed");
