// DRAFT ticker -> client coverage group. Our own first guess; confirm with the
// client before using it in analysis. Unmapped tickers show as "Unassigned".

export const COVERAGE_GROUPS = [
  "Consumer",
  "TMT",
  "Payments & Fintech",
  "Industrials",
  "Financials (other)",
  "Unassigned",
] as const;
export type CoverageGroup = (typeof COVERAGE_GROUPS)[number];

const MAP: Record<string, CoverageGroup> = {
  // Consumer
  PEP: "Consumer", NKE: "Consumer", MKC: "Consumer", LW: "Consumer", DPZ: "Consumer",
  COST: "Consumer", CBRL: "Consumer", KMX: "Consumer", CCL: "Consumer", AZO: "Consumer",
  CAG: "Consumer", HAS: "Consumer", PG: "Consumer", CL: "Consumer", TSN: "Consumer",
  MAR: "Consumer", MTN: "Consumer", KBH: "Consumer", GIS: "Consumer", BBBY: "Consumer",
  WDFC: "Consumer", TSLA: "Consumer",
  // TMT
  META: "TMT", MSFT: "TMT", AMZN: "TMT", GOOGL: "TMT", NFLX: "TMT", MU: "TMT",
  ACN: "TMT", IBM: "TMT", TXN: "TMT", T: "TMT", VZ: "TMT", EBAY: "TMT", AVGO: "TMT",
  COUR: "TMT", SSNC: "TMT",
  // Payments & Fintech
  IBKR: "Payments & Fintech", SCHW: "Payments & Fintech", FDS: "Payments & Fintech",
  MSCI: "Payments & Fintech", CME: "Payments & Fintech", MCO: "Payments & Fintech",
  MKTX: "Payments & Fintech", COF: "Payments & Fintech", ALLY: "Payments & Fintech",
  PAYX: "Payments & Fintech", EFX: "Payments & Fintech", BLSH: "Payments & Fintech",
  // Industrials
  DAL: "Industrials", UAL: "Industrials", AAL: "Industrials", MMM: "Industrials",
  FDX: "Industrials", DY: "Industrials", CTAS: "Industrials",
  // Not mapped on purpose (healthcare, energy): JNJ, UNH, IART, KMI, HAL, HESM
  // Financials (banks, asset managers) - not a listed coverage group
  GS: "Financials (other)", JPM: "Financials (other)", C: "Financials (other)",
  WFC: "Financials (other)", BAC: "Financials (other)", MS: "Financials (other)",
  BLK: "Financials (other)", STT: "Financials (other)", USB: "Financials (other)",
  PNC: "Financials (other)", BNY: "Financials (other)", MTB: "Financials (other)",
  TFC: "Financials (other)", CFG: "Financials (other)", KEY: "Financials (other)",
  JEF: "Financials (other)", BX: "Financials (other)", WTFC: "Financials (other)",
  UNTY: "Financials (other)", BFC: "Financials (other)", MBWM: "Financials (other)",
  UBSI: "Financials (other)", STBA: "Financials (other)", BEN: "Financials (other)",
};

export function groupFor(ticker: string): CoverageGroup {
  return MAP[ticker.toUpperCase()] ?? "Unassigned";
}
