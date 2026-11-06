/** Public Kalshi series metadata. Company names from the uploaded CSV never enter this type or leave the browser. */
export interface PublicKalshiSeries { ticker: string; title: string; tags: string[] }

const NOISE = new Set(["inc", "incorporated", "corp", "corporation", "co", "company", "ltd", "plc", "holdings", "holding", "group", "global", "technologies", "technology", "annual", "quarter", "quarterly", "kpi", "kpis", "volume", "deliveries", "delivery", "by"]);
const generic = new Set(["volume", "deliveries", "delivery", "revenue", "sales", "members", "orders", "customers"]);

export function companyKey(text: string): string {
  const ascii = text.normalize("NFKD").replace(/[\u0300-\u036f]/g, "");
  return (ascii.toLowerCase().match(/[a-z0-9]+/g) ?? []).filter((w) => !NOISE.has(w)).join("");
}

/**
 * Runs only in browser memory. It returns public series codes, never the private
 * company names used to select them. Exact normalized company-name agreement only.
 */
export function publicSeriesFor(rows: { parts: { ticker: string }; companyName?: string }[], catalog: PublicKalshiSeries[]): Record<string, string[]> {
  const names = new Map<string, Set<string>>();
  for (const row of rows) {
    const key = companyKey(row.companyName ?? "");
    if (key && !generic.has(key)) (names.get(row.parts.ticker) ?? names.set(row.parts.ticker, new Set()).get(row.parts.ticker)!).add(key);
  }
  const out: Record<string, string[]> = {};
  for (const [ticker, keys] of names) {
    const hits = catalog.filter((s) => [s.title, ...s.tags].some((name) => keys.has(companyKey(name)))).map((s) => s.ticker);
    if (hits.length) out[ticker] = [...new Set(hits)];
  }
  return out;
}
