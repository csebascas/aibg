// Self-check for lib/similar.ts: invented metric names shaped like the real failure cases found on 2026-11-30.
import { AUTO_SCORE, FIT_SCORE, metricSimilarity } from "./similar";

const ok = (c: boolean, what: string) => { if (!c) throw new Error(`FAIL: ${what}`); };
const links = (a: string, b: string, what: string) => { const s = metricSimilarity(a, b); ok(s.score >= AUTO_SCORE && !s.conflict, `${what} (score ${s.score.toFixed(2)}, conflict ${s.conflict})`); };
const apart = (a: string, b: string, what: string) => { const s = metricSimilarity(a, b); ok(s.conflict || s.score < FIT_SCORE, `${what} (score ${s.score.toFixed(2)})`); };

// Same number, different wording: these now link.
links("Period-ending members", "members", "a level marker says nothing");
links("Paid app-only net adds", "net app subscribers added", "adds are net; 'paid' / 'only' / 'subscribers' say nothing");
links("Total trading volume", "total volume", "trading volume = volume");
links("Comparable Sales Domestic (US)", "domestic comparable store sales", "a geography glossing a geography");
links("Rider Trips (000s)", "rider trips", "a scale hint in brackets");
links("Monthly Unique Players (MUPs)", "average monthly unique payers", "the bracketed acronym wins; monthly counts are averages");
links("Accounts contributing >$1M ARR", "accounts with arr over $1m", "threshold wording");
links("Comp. Ticket Growth", "ticket growth", "ticket changes are comparable by definition");
links("Total Comps", "total retail segment comparable sales", "retail / segment only say where comps are measured");

// Different numbers: these must never link automatically.
apart("Gross Merchandise Volume", "gross merchandise sales", "GMV vs GMS");
apart("Accounts contributing >$100K ARR", "accounts with arr over $1m", "a different threshold");
apart("Rest of World DAUs", "global daily active users", "a region vs the whole company");
apart("New members", "total members", "a flow vs a level");
apart("Gross subscriber adds", "subscribers added", "gross adds vs net adds");
apart("Consumer trading volume", "total volume", "one customer segment vs the total");
apart("Trading revenue", "revenue", "a revenue line vs total revenue");
apart("US comparable sales", "comparable sales growth", "one region vs the total");
console.log("similar.check: ok");
