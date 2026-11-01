import { ReactNode, useEffect } from "react";
import { SOURCES } from "../data/sources";
import { FINDINGS } from "../data/findings";
import { SourcesTable } from "./SourcesTable";
import { Timeline } from "./Timeline";
import { Planner } from "./Planner";
import { Findings } from "./Findings";

export type Theme = "system" | "light" | "dark";

// Reference pages that used to be top-level tabs. Each says in plain words what it is and when you'd open it.
const SECTIONS = [
  { id: "general", label: "General", title: "General", what: "How this site looks.", when: "" },
  {
    id: "sources", label: "Data sources", count: SOURCES.length, title: "Data sources",
    what: "Every place we could get Polymarket or Kalshi price data from: the two venues' own free feeds and the paid vendors that resell them. Each row says how far back the data goes, how detailed it is (one price per minute or per hour), whether it includes the buy and sell offers, what it costs, and whether someone on the team has actually pulled data from it.",
    when: "Open this when deciding where to get more or better data. Click a row for pros and cons; tick up to 4 rows to compare them side by side.",
  },
  {
    id: "coverage", label: "History coverage", title: "History coverage",
    what: "The same sources drawn as bars on a calendar: where a bar starts is the oldest data that source has. The shaded bands are earnings seasons, the weeks when most companies report.",
    when: "Open this to see how many past reports a source could let us test on: more shaded bands inside a bar means more reports.",
  },
  {
    id: "planner", label: "Budget planner", title: "Budget planner",
    what: "A what-if calculator for the paid vendors. Free sources are always included; pick paid ones and how many months you'd pay for, and it adds up the cost and shows what each kind of data gets better.",
    when: "Open this before asking for budget.",
  },
  {
    id: "findings", label: "Verified findings", count: FINDINGS.length, title: "Verified findings",
    what: "Things about the data that someone on the team checked by hand, for example that Kalshi's free feed has minute-by-minute buy and sell offers. Each one links to the raw response from the venue so anyone can check it again.",
    when: "Open this when you need proof for a claim about a data source.",
  },
] as const;
type SectionId = (typeof SECTIONS)[number]["id"];

const isSection = (s: string): s is SectionId => SECTIONS.some((x) => x.id === s);

/** A Claude-style settings row: name and explanation on the left, the control on the right. */
function Row({ k, s, children }: { k: string; s: string; children: ReactNode }) {
  return (
    <div className="st-row">
      <div><div className="st-k">{k}</div><div className="st-s">{s}</div></div>
      <div className="st-c">{children}</div>
    </div>
  );
}

export function Settings({ section, theme, onTheme, onClose }: { section: string; theme: Theme; onTheme: (t: Theme) => void; onClose: () => void }) {
  const cur = SECTIONS.find((s) => s.id === (isSection(section) ? section : "general"))!;
  useEffect(() => {
    const esc = (e: KeyboardEvent) => { if (e.key === "Escape" && !(e.target instanceof HTMLInputElement || e.target instanceof HTMLSelectElement)) onClose(); };
    document.addEventListener("keydown", esc);
    return () => document.removeEventListener("keydown", esc);
  }, [onClose]);
  useEffect(() => { window.scrollTo(0, 0); }, [cur.id]);

  return (
    <div className="st">
      <nav className="st-nav" aria-label="Settings sections">
        <button className="st-back" onClick={onClose}><span aria-hidden>←</span> Back</button>
        <div className="st-nav-h">Settings</div>
        {SECTIONS.map((s) => (
          <a key={s.id} className="st-link" href={`#settings/${s.id}`} aria-current={s.id === cur.id ? "page" : undefined}>
            {s.label}
            {"count" in s && <span className="st-count">{s.count}</span>}
          </a>
        ))}
      </nav>
      <section className="st-body">
        <header className="st-head">
          <h2>{cur.title}</h2>
          <p>{cur.what}</p>
          {cur.when && <p className="st-when">{cur.when}</p>}
        </header>
        {cur.id === "general" && (
          <div className="st-group">
            <Row k="Theme" s="Light, dark, or follow your computer's setting.">
              <select className="sel" value={theme} onChange={(e) => onTheme(e.target.value as Theme)} aria-label="Theme">
                <option value="system">System</option>
                <option value="light">Light</option>
                <option value="dark">Dark</option>
              </select>
            </Row>
            <Row k="Where your data goes" s="Nowhere. The site runs only on this computer (127.0.0.1) and the page is blocked from talking to any other address. Client files are read in the browser and never uploaded.">
              <span className="st-pill">Local only</span>
            </Row>
          </div>
        )}
        {cur.id === "sources" && <SourcesTable />}
        {cur.id === "coverage" && <Timeline />}
        {cur.id === "planner" && <Planner />}
        {cur.id === "findings" && <Findings />}
      </section>
    </div>
  );
}
