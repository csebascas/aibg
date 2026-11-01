// DRAFT sector map. Every ticker with a Polymarket earnings (EPS beat) contract, sorted into a sector, and
// each sector into one of the client's coverage groups. Our own first guess from general knowledge (426
// tickers as of Oct 2026); confirm with the client before using it in analysis. Unmapped tickers show as
// "Unassigned". Polymarket adds companies each earnings season: append new tickers to their sector's list.

export const COVERAGE_GROUPS = [
  "Consumer",
  "TMT",
  "Payments & Fintech",
  "Industrials",
  "Financials (other)",
  "Other sectors",
  "Unassigned",
] as const;
export type CoverageGroup = (typeof COVERAGE_GROUPS)[number];

export interface Sector { name: string; group: CoverageGroup; tickers: string[] }

export const UNASSIGNED = "Unassigned";

export const SECTORS: Sector[] = [
  // Consumer
  { name: "Restaurants", group: "Consumer", tickers: ["CMG", "MCD", "SBUX", "YUM", "DPZ", "PZZA", "WEN", "WING", "SHAK", "SG", "TXRH", "CBRL", "PLAY", "DNUT"] },
  { name: "Food, Beverage & Tobacco", group: "Consumer", tickers: ["PEP", "KO", "GIS", "CAG", "CPB", "KHC", "SJM", "MKC", "LW", "TSN", "BYND", "OTLY", "CELH", "MNST", "BUD", "STZ", "SAM", "PM"] },
  { name: "Grocery & Food Distribution", group: "Consumer", tickers: ["KR", "SYY", "USFD", "UNFI", "CASY"] },
  { name: "Household & Personal Care", group: "Consumer", tickers: ["PG", "CL", "CLX", "EL", "HELE", "WDFC", "EWCZ"] },
  { name: "Big Box, Discount & Department Stores", group: "Consumer", tickers: ["WMT", "COST", "TGT", "BJ", "DG", "DLTR", "FIVE", "BURL", "KSS", "M", "BBY"] },
  { name: "Apparel & Footwear", group: "Consumer", tickers: ["NKE", "LULU", "UAA", "AS", "BIRD", "LEVI", "RL", "VSCO", "GAP", "ANF", "AEO", "URBN", "DBI"] },
  { name: "Specialty Retail", group: "Consumer", tickers: ["ASO", "DKS", "BBWI", "BBW", "WRBY", "TSCO", "GME"] },
  { name: "Home & Housing", group: "Consumer", tickers: ["HD", "LOW", "LEN", "PHM", "KBH", "RH", "WSM", "LZB", "MLKN", "BBBY", "FTDR"] },
  { name: "Autos & Mobility", group: "Consumer", tickers: ["TSLA", "F", "GM", "RIVN", "APTV", "GT", "HOG", "KMX", "CVNA", "PAG", "AZO", "ORLY", "HTZ"] },
  { name: "Travel & Lodging", group: "Consumer", tickers: ["MAR", "HLT", "H", "HGV", "ABNB", "BKNG", "EXPE", "TRIP", "CCL", "RCL", "VIK", "MTN"] },
  { name: "Casinos & Sports Betting", group: "Consumer", tickers: ["LVS", "MGM", "WYNN", "CZR", "CHDN", "DKNG", "FLUT", "GAMB"] },
  { name: "Leisure Products & Electronics", group: "Consumer", tickers: ["HAS", "MAT", "PTON", "SWBI", "BYRN", "GPRO", "SONO", "GRMN", "PLBY"] },
  // TMT
  { name: "Internet Platforms", group: "TMT", tickers: ["META", "GOOGL", "PINS", "RDDT", "BMBL", "YELP", "WB", "RUM", "GRPN", "COUR", "CHGG", "EB"] },
  { name: "E-commerce & Marketplaces", group: "TMT", tickers: ["AMZN", "EBAY", "ETSY", "SHOP", "CHWY", "PDD", "BABA", "DASH", "UBER", "LYFT", "GRAB", "STUB", "REAL"] },
  { name: "Enterprise & Application Software", group: "TMT", tickers: ["MSFT", "ORCL", "CRM", "ADBE", "ADSK", "INTU", "WDAY", "HUBS", "ASAN", "AMPL", "BRZE", "CXM", "GTM", "DOCU", "DBX", "BOX", "ZM", "FIG", "WIX", "PRGS", "OS", "SSNC", "PLTR", "SOUN", "IOT", "PD"] },
  { name: "Cloud, Data & Security Software", group: "TMT", tickers: ["SNOW", "DDOG", "MDB", "NET", "OKTA", "CRWD", "PANW", "CFLT", "GTLB", "RBRK", "AKAM"] },
  { name: "IT Services & Hardware", group: "TMT", tickers: ["AAPL", "ACN", "IBM", "INFY", "CNXC", "DELL", "HPE", "HPQ", "CSCO", "JBL", "PENG", "LITE", "DLB", "APLD", "IONQ", "QUBT"] },
  { name: "Semiconductors", group: "TMT", tickers: ["NVDA", "AMD", "INTC", "AVGO", "QCOM", "TXN", "ADI", "MCHP", "MU", "MRVL", "NXPI", "ON", "AMAT", "ARM", "TSM", "TSEM", "NVTS", "SMTC", "PXLW", "SNDK", "RELL"] },
  { name: "Media, Gaming & Advertising", group: "TMT", tickers: ["NFLX", "DIS", "WBD", "PSKY", "FOXA", "NWSA", "NYT", "ROKU", "IHRT", "IMAX", "AMC", "LYV", "TKO", "EA", "RBLX", "GETY", "SSTK", "OMC", "TTD", "APP", "TDAY", "NMAX", "BZFD"] },
  { name: "Telecom", group: "TMT", tickers: ["T", "VZ", "TMUS"] },
  // Payments & Fintech
  { name: "Payments & Consumer Finance", group: "Payments & Fintech", tickers: ["V", "MA", "AXP", "PYPL", "COF", "ALLY", "SOFI", "CHYM", "FIS", "TOST", "PAYX", "CASH"] },
  { name: "Brokers, Exchanges & Market Data", group: "Payments & Fintech", tickers: ["SCHW", "IBKR", "HOOD", "ETOR", "VIRT", "SNEX", "MRX", "BGC", "FRGE", "CME", "ICE", "CBOE", "NDAQ", "MKTX", "TW", "FDS", "MSCI", "MCO", "SPGI", "EFX"] },
  { name: "Crypto & Digital Assets", group: "Payments & Fintech", tickers: ["COIN", "CRCL", "BLSH", "MSTR", "BTM", "DEFT"] },
  // Industrials
  { name: "Airlines & Transport", group: "Industrials", tickers: ["AAL", "DAL", "UAL", "LUV", "JBLU", "FDX", "UPS", "UNP", "UHALB"] },
  { name: "Aerospace & Defense", group: "Industrials", tickers: ["BA", "LMT", "NOC", "GD", "RKLB", "SPCE", "SPCX", "WWD", "MOGA"] },
  { name: "Machinery & Industrial Products", group: "Industrials", tickers: ["CAT", "DE", "HON", "MMM", "OTIS", "FAST", "MSM", "POWL", "AZZ"] },
  { name: "Business & Professional Services", group: "Industrials", tickers: ["CTAS", "DY", "ACM", "KFY", "FCN", "RGP"] },
  // Financials (other): banks, asset managers, insurers
  { name: "Banks", group: "Financials (other)", tickers: ["JPM", "BAC", "C", "WFC", "USB", "PNC", "TFC", "MTB", "CFG", "KEY", "BK", "BNY", "STT", "NTRS", "EWBC", "GBCI", "MBWM", "UBSI", "STBA", "SFBS", "UNTY", "BFC", "WTFC"] },
  { name: "Investment Banks & Asset Managers", group: "Financials (other)", tickers: ["GS", "MS", "JEF", "EVR", "PIPR", "PJT", "RJF", "AMP", "BLK", "BX", "KKR", "APO", "ARES", "TPG", "IVZ", "BEN", "AB", "SEIC", "ARCC", "FSK", "BCSF", "CGBD", "IEP"] },
  { name: "Insurance", group: "Financials (other)", tickers: ["AFL", "ALL", "CB", "MET", "FNF", "BRKA"] },
  // Other sectors: outside the core coverage groups
  { name: "Health Care", group: "Other sectors", tickers: ["ABT", "JNJ", "LLY", "MRK", "PFE", "MRNA", "CRSP", "NRIX", "TBPH", "UNH", "HUM", "CI", "CVS", "DGX", "LH", "CRL", "ICUI", "IART", "TFX", "AVR", "FEMY", "HIMS", "TDOC", "HNGE", "NEOG", "WAY"] },
  { name: "Energy & Utilities", group: "Other sectors", tickers: ["XOM", "CVX", "COP", "OXY", "BP", "MPC", "HAL", "KMI", "WMB", "HESM", "SUN", "FRO", "ATO", "ED", "PCG", "OKLO"] },
  { name: "Materials & Chemicals", group: "Other sectors", tickers: ["DD", "DOW", "CBT", "USAR"] },
  { name: "Real Estate", group: "Other sectors", tickers: ["CBRE", "CSGP", "HHH", "OPEN"] },
];

const BY_TICKER = new Map(SECTORS.flatMap((s) => s.tickers.map((t) => [t, s] as const)));

export const sectorFor = (ticker: string): string => BY_TICKER.get(ticker.toUpperCase())?.name ?? UNASSIGNED;

export function groupFor(ticker: string): CoverageGroup {
  return BY_TICKER.get(ticker.toUpperCase())?.group ?? "Unassigned";
}
