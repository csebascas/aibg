import { useEffect, useRef, useState } from "react";
import { CONTRACT_TYPES } from "./data/contracts";
import { ContractMatrix } from "./components/ContractMatrix";
import { MarketsExplorer } from "./components/MarketsExplorer";
import { TickerLookup } from "./components/TickerLookup";
import { EventDeepDive } from "./components/EventDeepDive";
import { ClientCorrelation } from "./components/ClientCorrelation";
import { ContractPage } from "./components/ContractPage";
import { KalshiKpiPage } from "./components/KalshiKpiPage";
import { EstimatesPage } from "./components/EstimatesPage";
import { Settings, type Theme } from "./components/Settings";

const TABS = [
  { id: "contracts", label: "Contract types", count: CONTRACT_TYPES.length, title: "Which contracts exist on each venue", blurb: "Mapped to the client's coverage list: earnings, acquisitions, product launches, and macro prints like CPI and PCE." },
  { id: "markets", label: "Earnings markets", title: "Polymarket earnings markets", blurb: "Every 'will X beat EPS?' market, filterable by coverage group, outcome, EPS type and volume. Use it to size the usable sample." },
  { id: "contract", label: "Contract page", title: "Open any stored contract", blurb: "Pick a sector, a company, a contract series and a report date to see the price history the way the venue shows it: chance of Yes over time, the price before each report, and the rules. Reads the local contract store only." },
  { id: "kalshi", label: "Kalshi KPI", title: "Kalshi company-KPI contracts", blurb: "Every Kalshi KPI contract in the local store (deliveries, subscribers, merchandise volume, comparable sales...), one row per company metric and one chip per quarter. Click a quarter to open its strike ladder and price history on the Contract page." },
  { id: "ticker", label: "Ticker lookup", title: "One ticker, every source", blurb: "Pull Polymarket and Kalshi free, plus whichever paid vendors have a key in .env, for a single company. Run scripts/fetch_ticker.py TICKER to cache a new one." },
  { id: "event", label: "Earnings deep dive", title: "One finalized report, every source, on a graph", blurb: "Picks the most recent RESOLVED earnings report (never an open one) and charts price/order flow around it from every source. Run scripts/fetch_event.py TICKER to cache a new one." },
  { id: "correlation", label: "Client correlation", title: "Correlate your own data against the market, privately", blurb: "Upload a CSV and see how it correlates with market prices/outcomes. The file is parsed entirely in your browser -- it is never sent anywhere." },
  { id: "estimates", label: "MScience estimates", title: "MScience estimates against the market", blurb: "Type or load MScience's KPI estimates with the time they were published, see them on the Kalshi contract timeline, and compare each one with what the market priced at that moment. Everything stays in this browser tab; nothing is uploaded." },
] as const;
type TabId = (typeof TABS)[number]["id"] | "settings";
// old tab links now open their Settings section
const MOVED: Record<string, string> = { sources: "sources", timeline: "coverage", planner: "planner", findings: "findings" };

/** The hash is `#<tab>` or `#<tab>/<rest>`; the tab is the part before the first "/" and `rest` is handed to the page. */
function useHashTab(): [TabId, string, (t: TabId) => void] {
  const read = () => {
    const h = window.location.hash.slice(1);
    const i = h.indexOf("/");
    const id = i < 0 ? h : h.slice(0, i);
    if (id in MOVED) return { tab: "settings" as TabId, rest: MOVED[id] };
    return { tab: (id === "settings" || TABS.some((t) => t.id === id) ? id : TABS[0].id) as TabId, rest: i < 0 ? "" : h.slice(i + 1) };
  };
  const [state, setState] = useState(read);
  useEffect(() => {
    const on = () => setState(read());
    window.addEventListener("hashchange", on);
    return () => window.removeEventListener("hashchange", on);
  }, []);
  return [state.tab, state.rest, (t) => { window.location.hash = t; }];
}

/** Applied here (not in Settings) so a saved theme takes effect on load even if Settings is never opened. */
function useTheme(): [Theme, (t: Theme) => void] {
  const [theme, setTheme] = useState<Theme>(() => {
    try { return (localStorage.getItem("theme") as Theme | null) ?? "system"; } catch { return "system"; }
  });
  useEffect(() => {
    const root = document.documentElement;
    if (theme === "system") root.removeAttribute("data-theme");
    else root.setAttribute("data-theme", theme);
    try { localStorage.setItem("theme", theme); } catch { /* storage unavailable */ }
  }, [theme]);
  return [theme, setTheme];
}

const Gear = () => (
  <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden>
    <path d="M12 15a3 3 0 1 0 0-6 3 3 0 0 0 0 6Z" />
    <path d="M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 1 1-2.83 2.83l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 1 1-4 0v-.09A1.65 1.65 0 0 0 9 19.4a1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 1 1-2.83-2.83l.06-.06A1.65 1.65 0 0 0 4.68 15a1.65 1.65 0 0 0-1.51-1H3a2 2 0 1 1 0-4h.09A1.65 1.65 0 0 0 4.6 9a1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 1 1 2.83-2.83l.06.06A1.65 1.65 0 0 0 9 4.68a1.65 1.65 0 0 0 1-1.51V3a2 2 0 1 1 4 0v.09a1.65 1.65 0 0 0 1 1.51 1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 1 1 2.83 2.83l-.06.06A1.65 1.65 0 0 0 19.4 9a1.65 1.65 0 0 0 1.51 1H21a2 2 0 1 1 0 4h-.09a1.65 1.65 0 0 0-1.51 1Z" />
  </svg>
);

export default function App() {
  const [tab, route, setTab] = useHashTab();
  const [theme, setTheme] = useTheme();
  const meta = TABS.find((t) => t.id === tab);
  // Settings' Back returns to the last real tab (with its route)
  const lastPage = useRef<string>(TABS[0].id);
  if (tab !== "settings") lastPage.current = route ? `${tab}/${route}` : tab;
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
            <a className="icon-btn" href={tab === "settings" ? `#${lastPage.current}` : "#settings"} aria-label={tab === "settings" ? "Close settings" : "Settings"}
              title="Settings: data sources, history coverage, budget planner, verified findings, theme" aria-current={tab === "settings" ? "page" : undefined}>
              <Gear />
            </a>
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
        {meta && (
          <div className="page-head">
            <h2>{meta.title}</h2>
            <p>{meta.blurb}</p>
          </div>
        )}
        {tab === "settings" && <Settings section={route} theme={theme} onTheme={setTheme} onClose={() => { window.location.hash = lastPage.current; }} />}
        {tab === "contracts" && <ContractMatrix />}
        {tab === "markets" && <MarketsExplorer />}
        {tab === "contract" && <ContractPage route={route} />}
        {tab === "kalshi" && <KalshiKpiPage />}
        {tab === "ticker" && <TickerLookup />}
        {tab === "event" && <EventDeepDive />}
        {tab === "correlation" && <ClientCorrelation />}
        {estRoute.current !== null && <div hidden={tab !== "estimates"}><EstimatesPage route={estRoute.current} /></div>}
      </main>
    </>
  );
}
