/** Stable references and interpretation notes shared by the interactive study and its PDF. */
export const REPORT_REFERENCES: readonly { id: number; title: string; detail: string; url?: string }[] = [
  {
    id: 1,
    title: "M Science. Forecast and reported actuals export.",
    detail: "Local study input supplied by the analyst. The underlying file is not distributed with this report.",
  },
  {
    id: 2,
    title: "Kalshi. API documentation for historical market candlesticks.",
    detail: "Market metadata and contract rules identify the comparison markets. Quote and trade history provide the observed prices.",
    url: "https://docs.kalshi.com/api-reference/historical/get-historical-market-candlesticks",
  },
  {
    id: 3,
    title: "Predexon. Historical prediction-market order book data.",
    detail: "Archived Kalshi order book snapshots supply the displayed offers and depth for the historical simulation.",
    url: "https://predexon.com/",
  },
  {
    id: 4,
    title: "Hyndman RJ, Koehler AB. Another look at measures of forecast accuracy.",
    detail: "International Journal of Forecasting. 2006, 22(4), 679–688. Shows when percentage-based errors mislead and proposes the mean absolute scaled error (MASE), the default error base here.",
    url: "https://doi.org/10.1016/j.ijforecast.2006.03.001",
  },
  {
    id: 5,
    title: "NIST/SEMATECH. e-Handbook of Statistical Methods.",
    detail: "Section 7.3.1.1 describes the paired-sample t-test.",
    url: "https://www.itl.nist.gov/div898/handbook/prc/section3/prc311.htm",
  },
];

export const REPORT_LIMITATIONS = [
  {
    title: "Matched sample",
    detail: "Eligibility depends on Kalshi listing a comparable market and on usable prices and reported values. The accuracy sample may differ systematically from the full export.",
  },
  {
    title: "Error base",
    detail: "Averages depend on what each miss is divided by. MASE (miss ÷ the metric's typical change from a year earlier) needs earlier reported values for the same metric, so quarters without that history drop out. Steps (miss ÷ the median gap between neighbouring Kalshi strikes) depends on how Kalshi spaced the ladder. Percentage errors exclude zero actuals, and values close to zero can dominate the mean [4]. The base never changes which forecaster was closer on any one quarter, but each base can include a different set of quarters.",
  },
  {
    title: "Statistical dependence",
    detail: "The paired test [5] treats contract-quarter differences as independent. Observations can share companies and market conditions. Subgroup comparisons are exploratory.",
  },
  {
    title: "Simulated execution",
    detail: "Simulated fills use observed offers and displayed depth [3]. Snapshots may miss changes between observations, and simulated orders do not affect later books. Rule variants reuse the same historical data.",
  },
];
