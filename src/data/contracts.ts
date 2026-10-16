// Which contract types exist on each venue, for the client's coverage list.
// status: "yes" = we saw real markets; "not-found" = looked, didn't see any;
// "unchecked" = nobody has looked yet. Update as the team checks.

export type CoverageStatus = "yes" | "not-found" | "unchecked";

export interface ContractType {
  id: string;
  name: string;
  group: "Company" | "Macro";
  why: string;
  polymarket: { status: CoverageStatus; note: string; example?: string };
  kalshi: { status: CoverageStatus; note: string; example?: string };
}

export const CONTRACT_TYPES: ContractType[] = [
  {
    id: "eps",
    name: "Earnings: EPS beat / miss",
    group: "Company",
    why: "Direct test of the core question: does the market's probability of a beat predict the result better than the client's data?",
    polymarket: {
      status: "yes",
      note: "~1,360 resolved since Sep 2025 under the Earnings tag (id 1013). One binary market per report, consensus EPS in the slug.",
      example: "meta-quarterly-earnings-gaap-eps-04-29-2026-6pt62",
    },
    kalshi: { status: "not-found", note: "No EPS beat/miss series found under the Earnings tag." },
  },
  {
    id: "mentions",
    name: "Earnings call: word mentions",
    group: "Company",
    why: "Signals what management will talk about (AI, guidance, tariffs). Indirect for EPS, but available on many tickers.",
    polymarket: { status: "unchecked", note: "Not checked yet." },
    kalshi: {
      status: "yes",
      note: "~134 series (KXEARNINGSMENTION*), ~15 words per call, back to at least Jul 2025.",
      example: "KXEARNINGSMENTIONMETA-26APR29",
    },
  },
  {
    id: "kpi",
    name: "Company KPIs (users, subs, volume)",
    group: "Company",
    why: "Threshold ladders imply a full distribution for a reported metric, which is closest to how the client models companies.",
    polymarket: { status: "unchecked", note: "Not checked yet." },
    kalshi: {
      status: "yes",
      note: "'Annual KPI' series (Robinhood, Costco, United, Klarna, ...) with multiple thresholds, sourced from Fiscal.ai.",
      example: "KXHOODA-28JANFUNDED",
    },
  },
  {
    id: "ma",
    name: "Acquisitions / M&A",
    group: "Company",
    why: "Event probability ahead of announcements.",
    polymarket: {
      status: "yes",
      note: "Multi-outcome markets, e.g. 'Which companies will be acquired before 2027?' (~$18M volume).",
      example: "which-companies-will-be-acquired-before-2027",
    },
    kalshi: { status: "unchecked", note: "Not checked yet." },
  },
  {
    id: "launch",
    name: "Product launches",
    group: "Company",
    why: "Launch timing / announcement probability.",
    polymarket: { status: "unchecked", note: "Not checked yet." },
    kalshi: {
      status: "yes",
      note: "Companies category: Apple foldable, Microsoft product announcement, PS6, Robotaxi, etc.",
      example: "KXNEWPRODUCTMICROSOFT",
    },
  },
  {
    id: "cpi",
    name: "CPI / Core CPI",
    group: "Macro",
    why: "Macro / regional coverage; monthly prints give many events per year.",
    polymarket: {
      status: "yes",
      note: "Monthly markets, e.g. Core CPI YoY.",
      example: "core-cpi-yoy-september-2026",
    },
    kalshi: {
      status: "yes",
      note: "Monthly: core CPI YoY, CPI components (gas, food, used cars), Euro area / France inflation.",
      example: "KXCPICOREYOY",
    },
  },
  {
    id: "pce",
    name: "PCE / Core PCE",
    group: "Macro",
    why: "The Fed's preferred inflation gauge.",
    polymarket: { status: "unchecked", note: "Not checked yet." },
    kalshi: { status: "not-found", note: "Not in the Economics series we read (list was truncated, so re-check)." },
  },
  {
    id: "jobs",
    name: "Jobs / payrolls",
    group: "Macro",
    why: "Monthly macro print.",
    polymarket: { status: "unchecked", note: "Not checked yet." },
    kalshi: { status: "yes", note: "Nonfarm payrolls, revisions, weekly jobless claims, unemployment.", example: "KXUSNFP" },
  },
  {
    id: "fed",
    name: "Fed decisions",
    group: "Macro",
    why: "Rate path context for every other contract.",
    polymarket: { status: "unchecked", note: "Not checked yet." },
    kalshi: { status: "yes", note: "Fed meeting outcome, cuts, FOMC guidance.", example: "KXFEDDECISION" },
  },
];
