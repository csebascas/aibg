import { gapPct, latestRows, scaleHint } from "./reviewInfo";
const ok = (c: boolean, w: string) => { if (!c) throw new Error(`FAIL: ${w}`); };
ok(gapPct(110, 100) === 0.1 && gapPct(1, 0) === null && gapPct(null, 5) === null, "gapPct");
ok(scaleHint(5e9, 5e6).includes("1,000x") && scaleHint(5e6, 5e9).includes("1,000x"), "scale 1000");
ok(scaleHint(100, 98) === "" && scaleHint(1, 0) === "", "no hint");
ok(scaleHint(25, 0.25).includes("100x"), "pct hint");
const rs = [1, 2, 3, 4, 5, 6, 7].map((i) => ({ estimateTs: i * 100, estimateDate: "2026-01-01", i }));
const l = latestRows(rs);
ok(l.length === 5 && l[0].i === 7 && l[4].i === 3, "latestRows");
