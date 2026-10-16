// Real Polymarket earnings markets we looked at by hand (as of Oct 11, 2026).
// beat = null on a resolved row means we did not record the outcome.
// Shown until you run scripts/fetch_markets.py, which writes the full set
// (~1,400 markets) to public/data/markets.json.

import { EarningsMarket, parseSlug } from "../lib/markets";

type Row = [slug: string, title: string, volume: number, beat: boolean | null, lastPrice?: number];

const ROWS: Row[] = [
  ["meta-quarterly-earnings-gaap-eps-04-29-2026-6pt62", "Meta Platforms", 164783.71, true],
  ["msft-quarterly-earnings-gaap-eps-04-29-2026-4pt05", "Microsoft", 130046.52, true],
  ["amzn-quarterly-earnings-gaap-eps-04-29-2026-1pt65", "Amazon", 76059.69, true],
  ["bbby-quarterly-earnings-nongaap-eps-04-27-2026-neg0pt25", "Bed Bath & Beyond", 63019.75, false],
  ["tsla-quarterly-earnings-nongaap-eps-04-22-2026-0pt39", "Tesla", 59683.42, true],
  ["kmx-quarterly-earnings-gaap-eps-04-14-2026-0pt22", "Carmax", 38533.96, false],
  ["googl-quarterly-earnings-gaap-eps-04-29-2026-2pt66", "Alphabet", 32734.58, true],
  ["ebay-quarterly-earnings-nongaap-eps-04-29-2026-1pt58", "eBay", 31298.89, true],
  ["ibkr-quarterly-earnings-nongaap-eps-04-21-2026-0pt60", "Interactive Brokers", 30806.81, false],
  ["nflx-quarterly-earnings-gaap-eps-04-16-2026-0pt76", "Netflix", 28348.69, true],
  ["dal-quarterly-earnings-nongaap-eps-10-09-2026-2pt05", "Delta Air Lines", 3616.01, false],
  ["pep-quarterly-earnings-nongaap-eps-10-08-2026-2pt32", "PepsiCo", 7958.44, true],
  ["lw-quarterly-earnings-nongaap-eps-10-06-2026-0pt61", "Lamb Weston", 995.78, true],
  ["mkc-quarterly-earnings-nongaap-eps-10-05-2026-0pt76", "McCormick", 1113.44, true],
  ["dy-quarterly-earnings-gaap-eps-08-19-2026-3pt26", "Dycom Industries", 2018.68, true],
  ["nke-quarterly-earnings-gaap-eps-09-28-2026-0pt45", "Nike", 2568.67, true],
  ["acn-quarterly-earnings-gaap-eps-10-01-2026-3pt21", "Accenture", 4248.61, true],
  ["mu-quarterly-earnings-nongaap-eps-09-30-2026-32pt22", "Micron", 6843.25, true],
  ["jef-quarterly-earnings-gaap-eps-09-30-2026-0pt95", "Jefferies", 3187.93, true],
  ["will-gis-beat-earnings-estimate-2025-09-17-0pt82", "General Mills", 18668.05, null],
  ["will-fds-beat-earnings-estimate-2025-09-18-4pt15", "FactSet", 21779.19, null],
  ["will-fdx-beat-earnings-estimate-2025-09-18-3pt62", "FedEx", 13560.23, null],
  ["jef-quarterly-earnings-gaap-eps-2025-09-29-0pt8", "Jefferies", 45005.46, null],
  ["nke-quarterly-earnings-gaap-eps-2025-09-30-0pt27", "Nike", 159213.63, null],
  ["gs-quarterly-earnings-gaap-eps-10-13-2026-16pt41", "Goldman Sachs", 13319.12, null, 0.46],
];

export const SAMPLE_MARKETS: EarningsMarket[] = ROWS.map(([slug, company, volume, beat, lastPrice]) => {
  const p = parseSlug(slug);
  return {
    slug,
    ticker: p?.ticker ?? "?",
    title: `Will ${company} (${p?.ticker}) beat quarterly earnings?`,
    reportDate: p?.date ?? "",
    consensusEps: p?.eps ?? null,
    epsType: p?.epsType ?? "unknown",
    volume,
    resolved: lastPrice === undefined,
    beat,
    lastPrice: lastPrice ?? null,
    createdAt: null,
  };
});
