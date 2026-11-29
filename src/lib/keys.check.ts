// Self-check for lib/keys.ts (synthetic strings only). Run: npm run check:keys (esbuild + node, same as estimates)
import { MATCH_KEY_RE, TICKER_ALIASES, buildKey, normalizeKey, parseKey, validateKey, type KeyParts } from "./keys";

const ok = (cond: boolean, what: string) => { if (!cond) throw new Error(`FAIL: ${what}`); };

const parts: KeyParts = { ticker: "AAL", metric: "Passenger Load Factor", fiscalYear: 2026, fiscalQuarter: 3 };
const key = buildKey(parts);
ok(key === "AAL|Passenger Load Factor|2026|Q3", "buildKey format");
ok(MATCH_KEY_RE.test(key), "built key matches the regex");
const back = parseKey(key)!;
ok(back.ticker === "AAL" && back.fiscalYear === 2026 && back.fiscalQuarter === 3 && back.metric === parts.metric.toLowerCase(), "round trip (metric casefolded for comparing)");
ok(buildKey(back) === buildKey({ ...parts, metric: parts.metric.toLowerCase() }), "parse -> build is stable");
for (const q of [1, 2, 3, 4] as const) ok(parseKey(buildKey({ ...parts, fiscalQuarter: q }))!.fiscalQuarter === q, `quarter ${q}`);

for (const bad of ["", "   ", "AAL|Load|2026", "AAL|Load|2026|Q3|x", "aal|Load|2026|Q5", "AAL||2026|Q3", "AAL|Load|26|Q3", "AAL|Load|2026|Q5", "AAL|Load|2026|FY",
  "1AAL|Load|2026|Q3", "AAL|Load|2026|3", "AAL|Load|20266|Q3", "|Load|2026|Q3", "AAL| |2026|Q3"])
  ok(validateKey(bad).ok === false && parseKey(bad) === null, `rejected: ${JSON.stringify(bad)}`);
const why = validateKey("AAL|Load|2026|Q9");
ok(!why.ok && why.reason.includes("Q1"), "rejection says why");
let threw = false; try { buildKey({ ...parts, metric: "a|b" }); } catch { threw = true; } ok(threw, "buildKey refuses a metric containing |");
threw = false; try { buildKey({ ...parts, fiscalYear: 26 }); } catch { threw = true; } ok(threw, "buildKey refuses a 2-digit year");

// mechanical normalization only
const n = normalizeKey("  aal |  Passenger   LOAD factor | 2026 | q3 ");
ok(n === "AAL|passenger load factor|2026|Q3", "trim, collapse, uppercase ticker, casefold metric");
ok(normalizeKey("AAL|Passenger Load Factor|2026|Q3") === normalizeKey("aal|passenger  load factor|2026|q3"), "same key, different typing");
ok(normalizeKey(normalizeKey(key)) === normalizeKey(key), "idempotent");
ok(validateKey("  aal|Passenger Load Factor|2026|Q3").ok, "lowercase ticker accepted after normalizing");

// near misses never compare equal
const base = normalizeKey("AAL|Passenger Load Factor|2026|Q3");
for (const other of ["AAL|Passenger Load|2026|Q3", "AAL|Mainline Passenger Load Factor|2026|Q3", "AAL|Passenger Load Factors|2026|Q3", "AAL|Load Factor|2026|Q3",
  "AAL|Passenger-Load Factor|2026|Q3", "AAL|Passenger Load Factor|2026|Q4", "AAL|Passenger Load Factor|2025|Q3", "DAL|Passenger Load Factor|2026|Q3"])
  ok(normalizeKey(other) !== base, `near miss differs: ${other}`);
ok(normalizeKey("AAL|Revenue (GAAP)|2026|Q3") !== normalizeKey("AAL|Revenue|2026|Q3"), "no synonym or fuzzy folding");

// ticker aliases apply to the ticker only
ok(TICKER_ALIASES.FB === "META" && normalizeKey("FB|Daily Active People|2026|Q1") === "META|daily active people|2026|Q1", "FB -> META");
ok(normalizeKey("AAL|FB|2026|Q1") === "AAL|fb|2026|Q1", "aliases never touch the metric");
console.log("keys.check: ok");
// Full fiscal year (M Science AF_QUARTER_NUM 0, Kalshi "in fiscal 2026") is quarter 0.
{ const v = validateKey("ACME|Demo US Comps|2027|Q0"); if (!v.ok || v.parts.fiscalQuarter !== 0) throw new Error("FAIL: Q0 = full year accepted"); }
console.log("keys.check: full-year keys ok");
