import { useEffect, useRef, useState } from "react";
import { SOURCES } from "./data/sources";
import { CONTRACT_TYPES } from "./data/contracts";
import { FINDINGS } from "./data/findings";
import { SourcesTable } from "./components/SourcesTable";
import { Timeline } from "./components/Timeline";
import { ContractMatrix } from "./components/ContractMatrix";
import { MarketsExplorer } from "./components/MarketsExplorer";
import { Findings } from "./components/Findings";
import { Planner } from "./components/Planner";
import { TickerLookup } from "./components/TickerLookup";
import { EventDeepDive } from "./components/EventDeepDive";
import { ClientCorrelation } from "./components/ClientCorrelation";
import { ContractPage } from "./components/ContractPage";
import { EstimatesPage } from "./components/EstimatesPage";

const TABS = [
  { id: "sources", label: "Data sources", count: SOURCES.length, title: "Every Polymarket + Kalshi data source", blurb: "Sort and filter on what matters for the study: price at a given time (P1) and order flow / spreads (P2). Click a row for details, tick rows to compare." },
  { id: "timeline", label: "History coverage", title: "How far back each source goes", blurb: "Shaded bands are earnings seasons. More bands inside a bar means more reports to test on." },
  { id: "contracts", label: "Contract types", count: CONTRACT_TYPES.length, title: "Which contracts exist on each venue", blurb: "Mapped to the client's coverage list: earnings, acquisitions, product launches, and macro prints like CPI and PCE." },
  { id: "markets", label: "Earnings markets", title: "Polymarket earnings markets", blurb: "Every 'will X beat EPS?' market, filterable by coverage group, outcome, EPS type and volume. Use it to size the usable sample." },
  { id: "contract", label: "Contract page", title: "Open any stored contract", blurb: "Pick a sector, a company, a contract series and a report date to see the price history the way the venue shows it: chance of Yes over time, the price before each report, and the rules. Reads the local contract store only." },
  { id: "ticker", label: "Ticker lookup", title: "One ticker, every source", blurb: "Pull Polymarket and Kalshi free, plus whichever paid vendors have a key in .env, for a single company. Run scripts/fetch_ticker.py TICKER to cache a new one." },
  { id: "event", label: "Earnings deep dive", title: "One finalized report, every source, on a graph", blurb: "Picks the most recent RESOLVED earnings report (never an open one) and charts price/order flow around it from every source. Run scripts/fetch_event.py TICKER to cache a new one." },
  { id: "correlation", label: "Client correlation", title: "Correlate your own data against the market, privately", blurb: "Upload a CSV and see how it correlates with market prices/outcomes. The file is parsed entirely in your browser -- it is never sent anywhere." },
  { id: "estimates", label: "MScience estimates", title: "MScience estimates against the market", blurb: "Type or load MScience's KPI estimates with the time they were published, see them on the Kalshi contract timeline, and compare each one with what the market priced at that moment. Everything stays in this browser tab; nothing is uploaded." },
  { id: "findings", label: "Verified findings", count: FINDINGS.length, title: "What we checked ourselves", blurb: "Each finding links to the raw API response so anyone can confirm it." },
  { id: "planner", label: "Budget planner", title: "What would we get for the money?", blurb: "Free sources are always included. Add paid ones by the month to see what each priority gains." },
] as const;
type TabId = (typeof TABS)[number]["id"];

/** The hash is `#<tab>` or `#<tab>/<rest>`; the tab is the part before the first "/" and `rest` is handed to the page. */
function useHashTab(): [TabId, string, (t: TabId) => void] {
  const read = () => {
    const h = window.location.hash.slice(1);
    const i = h.indexOf("/");
    const id = i < 0 ? h : h.slice(0, i);
    return { tab: (TABS.some((t) => t.id === id) ? id : "sources") as TabId, rest: i < 0 ? "" : h.slice(i + 1) };
  };
  const [state, setState] = useState(read);
  useEffect(() => {
    const on = () => setState(read());
    window.addEventListener("hashchange", on);
    return () => window.removeEventListener("hashchange", on);
  }, []);
  return [state.tab, state.rest, (t) => { window.location.hash = t; }];
}

function ThemeToggle() {
  const [theme, setTheme] = useState<string>(() => {
    try { return localStorage.getItem("theme") ?? "system"; } catch { return "system"; }
  });
  useEffect(() => {
    const root = document.documentElement;
    if (theme === "system") root.removeAttribute("data-theme");
    else root.setAttribute("data-theme", theme);
    try { localStorage.setItem("theme", theme); } catch { /* storage unavailable */ }
  }, [theme]);
  return (
    <select className="sel" value={theme} onChange={(e) => setTheme(e.target.value)} aria-label="Theme">
      <option value="system">System theme</option>
      <option value="light">Light</option>
      <option value="dark">Dark</option>
    </select>
  );
}

export default function App() {
  const [tab, route, setTab] = useHashTab();
  const meta = TABS.find((t) => t.id === tab)!;
  // the estimates tab holds typed-in client rows in memory only, so once opened it stays mounted (hidden) across tab switches
  const estRoute = useRef<string | null>(null);
  if (tab === "estimates") estRoute.current = route;
  return (
    <>
      <header className="topbar">
        <div className="topbar-inner">
          <div className="brand">
            <div>
              <h1>Prediction Market Data Explorer</h1>
              <div className="sub">Polymarket + Kalshi sources for earnings prediction research · runs locally</div>
            </div>
            <ThemeToggle />
          </div>
          <nav className="tabs" role="tablist">
            {TABS.map((t) => (
              <button key={t.id} role="tab" className="tab" aria-selected={tab === t.id} onClick={() => setTab(t.id)}>
                {t.label}
                {"count" in t && <span className="count">{t.count}</span>}
              </button>
            ))}
          </nav>
        </div>
      </header>
      <main className="shell">
        <div className="page-head">
          <h2>{meta.title}</h2>
          <p>{meta.blurb}</p>
        </div>
        {tab === "sources" && <SourcesTable />}
        {tab === "timeline" && <Timeline />}
        {tab === "contracts" && <ContractMatrix />}
        {tab === "markets" && <MarketsExplorer />}
        {tab === "contract" && <ContractPage route={route} />}
        {tab === "ticker" && <TickerLookup />}
        {tab === "event" && <EventDeepDive />}
        {tab === "correlation" && <ClientCorrelation />}
        {estRoute.current !== null && <div hidden={tab !== "estimates"}><EstimatesPage route={estRoute.current} /></div>}
        {tab === "findings" && <Findings />}
        {tab === "planner" && <Planner />}
      </main>
    </>
  );
}
