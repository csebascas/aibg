// Wording similarity between an M Science metric and a Kalshi metric phrase. Only ever compared inside one
// ticker + fiscal quarter, so the pool is a handful of events. Words that change what is being measured
// (geography, growth vs level, adjusted, net...) can never be waved through as "close enough".

/** Words that add no meaning to a metric name. */
const FILLER = new Set(["the", "of", "and", "in", "a", "an", "for", "to", "by", "total", "consolidated", "company", "overall", "reported", "number",
  // whole-company scope, same as "total": a segment on the other side still conflicts through its own word (us, international...)
  "global", "globally", "worldwide",
  // "X with ACV over $100k" = "X contributing >$100K ACV": the threshold figure carries the meaning ("under"/"below" are kept)
  "with", "contributing", "over", "above", "exceeding", "greater", "more", "than",
  // "digital-only" = "digital"
  "only"]);
/** If exactly one side has one of these, the two metrics are probably different numbers (US vs global, level vs growth). */
const CHANGES_MEANING = new Set([
  "domestic", "us", "international", "restofworld", "americas", "america", "north", "europe", "asia", "canada", "china", "emea", "apac",
  "growth", "rate", "margin", "percent", "pct", "share", "mix", "per", "excl", "excluding", "ex", "exfuel", "exfx", "constantfx", "adjusted", "organic", "net", "gross", "digital",
  "online", "ecommerce", "store", "instore", "wholesale", "retail", "franchise", "owned", "standalone", "segment", "northamerica",
  // customer segments (consumer vs institutional volume, consumer vs business net adds)
  "consumer", "institutional", "enterprise", "commercial", "business",
  // flow vs level (members added vs total members) and money vs count (passenger revenue vs passengers)
  "new", "add", "revenue", "sale", "booking",
]);

/** Plural to singular: deliveries -> delivery, subscribers -> subscriber, sales -> sale (not "ss" words). */
const stem = (w: string) => (w.length > 4 && w.endsWith("ies") ? `${w.slice(0, -3)}y` : w.length > 3 && w.endsWith("s") && !w.endsWith("ss") ? w.slice(0, -1) : w);

/**
 * Common public KPI shorthand, spelled out before comparing. Same number, different spelling only: never a
 * mapping between two different measures (GMV and GMS stay different; "net adds" is not "subscribers").
 */
const ABBREV: Record<string, string> = {
  subs: "subscribers", sub: "subscriber", gtv: "gross transaction volume", gpv: "gross payment volume", tpv: "total payment volume",
  mup: "monthly unique payers", mups: "monthly unique payers", asm: "available seat miles", asms: "available seat miles", rpm: "revenue passenger miles", rpms: "revenue passenger miles", mau: "monthly active users", maus: "monthly active users", dau: "daily active users", daus: "daily active users",
  gmv: "gross merchandise volume", gms: "gross merchandise sales", gbv: "gross booking value", arpu: "average revenue per user",
  rev: "revenue", qty: "quantity", vol: "volume",
  cust: "customers", accts: "accounts", acct: "account", mbrs: "members", mbr: "member", shpts: "shipments", deliv: "deliveries",
  };

/** One spelling per concept, applied to whole phrases before splitting into words. Order matters. */
const PHRASES: [RegExp, string][] = [
  [/\by\s*\/\s*y\b|\by-o-y\b|\byear[- ]over[- ]year\b/g, " yoy "],
  [/\bu\.\s?s\.?(?=\s|$|[^a-z])/g, " us "],
  [/\bus\s*(?:&|and)\s*canada\b|\bucan\b/g, " northamerica "],
  [/\bsame[- ]?(?:store|restaurant|shop)s?\b/g, " comp "],
  [/\b(?:ex|excl|excluding|without|w\/o)[.\s-]*(fuel|fx|currency|acquisitions?|m&a)\b/g, " ex$1 "],
  [/\bconstant[- ](?:currency|dollars?)\b|\bcc\b/g, " constantfx "],
  [/\bunit sales\b|\bunits sold\b|\bunit volumes?\b/g, " volume "],
  [/\brest of (?:the )?world\b/g, " restofworld "],
  [/\be-commerce\b/g, " ecommerce "], // else "ecommerce" in CHANGES_MEANING never matches
  // A level is the default: "period-ending / end of period subscribers" are just "subscribers".
  [/\b(?:period|quarter|year)[- ]?end(?:ing)?\b|\bend(?:ing)? of (?:the )?(?:period|quarter|year)\b|\b(?:ending|eop)\b/g, " "],
  // Monthly/daily user counts are averages by definition: "average monthly unique payers" = "monthly unique payers" (MUPs).
  [/\b(?:average|avg\.?)\s+(?=(?:monthly|daily|weekly)\b)/g, " "],
  // For an exchange or broker, "volume" is trading volume.
  [/\btrading volumes?\b/g, " volume "],
];

const GEO = new Set(["us", "domestic", "international", "canada", "china", "europe", "emea", "apac", "asia", "americas", "northamerica"]);
/**
 * Parenthetical hints, after PHRASES: a unit/scale hint "(000s)" is dropped; a known acronym "(MUPs)" replaces the
 * spelled-out words before it when their initials match (the acronym is the reliable part); a geography glossing the
 * geography just before it ("Domestic (US)") is dropped. Anything else ("(ex-fuel)", "(y/y)") is kept as words.
 */
function parentheticals(t: string): string {
  t = t.replace(/\(\s*(?:\$|usd|#)?\s*(?:'?000s?|thousands?|mm|mn|m|millions?|bn|b|billions?|k|units?)?\s*\)/g, " ");
  t = t.replace(/((?:[a-z][a-z0-9-]*\s+)+)\(\s*([a-z]+)\s*\)/g, (m, before: string, acr: string) => {
    const exp = ABBREV[acr]; if (!exp) return m;
    const words = before.trim().split(/\s+/), n = exp.split(" ").length, tail = words.slice(-n);
    return n > 1 && tail.length === n && tail.map((w) => w[0]).join("") === acr.slice(0, n) ? ` ${[...words.slice(0, -n), exp].join(" ")} ` : m;
  });
  return t.replace(/\b([a-z]+)\s*\(\s*([a-z]+)\s*\)/g, (m, a: string, b: string) => (GEO.has(a) && GEO.has(b) ? ` ${a} ` : m));
}
/** Single words that mean the same thing here. */
const SAME: Record<string, string> = {
  comparable: "comp", comps: "comp", identical: "comp", sss: "comp",
  change: "growth", increase: "growth", yoy: "growth", grew: "growth",
  membership: "member", memberships: "member", adds: "add", added: "add", addition: "add", additions: "add",
  customer: "customer", clients: "customer", client: "customer",
  tran: "transaction", trans: "transaction", traffic: "transaction", tickets: "ticket", volumes: "volume",
  employees: "employee", headcount: "employee", staff: "employee",
  shipped: "shipment", delivered: "delivery",
};

export function metricTokens(s: string): Set<string> {
  let t = ` ${s.normalize("NFC").toLowerCase().replace(/&/g, " & ")} `;
  for (const [re, to] of PHRASES) t = t.replace(re, to);
  t = parentheticals(t);
  const words = t.replace(/&/g, " and ").replace(/[^a-z0-9]+/g, " ").split(" ").filter(Boolean)
    .flatMap((w) => (ABBREV[w] ?? w).split(" "));
  const out = new Set(words.map(stem).map((w) => SAME[w] ?? w).filter((w) => !FILLER.has(w)));
  // "Comp" is always a % change; "sales / store / restaurant / brand" only say which comp ("comp transactions" keeps its word).
  // "retail / segment" only say where comps are measured ("total retail segment comparable sales" = "total comps").
  if (out.has("comp")) { out.add("growth"); for (const w of ["sale", "revenue", "store", "restaurant", "brand", "location", "retail", "segment"]) out.delete(w); }
  // Transaction and ticket changes are only quoted on a comparable basis: "comp transactions growth" = "transactions growth".
  if (out.has("comp") && (out.has("transaction") || out.has("ticket"))) out.delete("comp");
  // Adds are net unless called gross or new; a net add counts subscribers and is paid by definition, so those words say nothing.
  if (out.has("add")) {
    if (!out.has("gross") && !out.has("new")) out.add("net");
    for (const w of ["subscriber", "subscription", "paid"]) out.delete(w);
  }
  return out;
}

export interface Similarity { score: number; conflict: boolean }

const RATE_WORDS = ["growth", "comp", "margin", "rate", "share", "mix", "percent", "pct"];

/**
 * True when the Kalshi ladder is in percent: a "%" or "percent" in the rules, a rate-type metric phrase
 * ("transactions change", "comparable sales growth"), or a negative strike (a level cannot be negative here).
 */
export function kalshiIsPercent(rulesText: string, phrase = "", strikes: number[] = []): boolean {
  if (/%|\bpercent(?:age)?\b|\bbasis points\b/i.test(rulesText)) return true;
  const t = metricTokens(`${phrase} ${rulesText.slice(0, 200)}`);
  return RATE_WORDS.some((w) => t.has(w)) || strikes.some((x) => x < 0);
}

/** A % metric against a level ladder (or the reverse). Unknown units or empty rules never clash. */
export const unitClash = (unitKind: "currency" | "count" | "percent" | "unknown", rulesText: string, phrase = "", strikes: number[] = []) =>
  unitKind !== "unknown" && rulesText.trim() !== "" && (unitKind === "percent") !== kalshiIsPercent(rulesText, phrase, strikes);

/** score = shared words / all words (0 to 1). conflict = a meaning-changing word is on one side only. */
export function metricSimilarity(a: string, b: string): Similarity {
  const A = metricTokens(a), B = metricTokens(b);
  if (!A.size || !B.size) return { score: 0, conflict: false };
  let shared = 0;
  for (const w of A) if (B.has(w)) shared++;
  const union = A.size + B.size - shared;
  let conflict = false;
  for (const w of A) if (!B.has(w) && CHANGES_MEANING.has(w)) conflict = true;
  for (const w of B) if (!A.has(w) && CHANGES_MEANING.has(w)) conflict = true;
  return { score: shared / union, conflict };
}

/**
 * True when a forecast sits inside the ladder's strike range, widened by 15% each side. Used as evidence that a
 * Kalshi event measures the same thing (a segment or a different unit usually lands far away).
 */
export function fitsLadder(strikes: number[], v: number | null): boolean {
  if (v === null || !strikes.length || !Number.isFinite(v)) return false;
  const lo = Math.min(...strikes), hi = Math.max(...strikes), pad = 0.15 * Math.max(Math.abs(lo), Math.abs(hi));
  return v >= lo - pad && v <= hi + pad;
}

/** With a unique ladder fit and no meaning conflict, this much shared wording is enough to link automatically. */
export const FIT_SCORE = 0.6;

/** At or above this (and no conflict, and clearly ahead of the runner-up) the match is made automatically. */
export const AUTO_SCORE = 0.8;
/** Between this and AUTO_SCORE the Kalshi event is shown for a person to approve, best first. */
export const REVIEW_SCORE = 0.5;
/** The best candidate must beat the second best by this much to be auto-matched. */
export const AUTO_MARGIN = 0.25;
