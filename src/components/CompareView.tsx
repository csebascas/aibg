import { ReactNode } from "react";
import { Source } from "../data/sources";
import { flowScore, historyMonths, priceScore, seasonsCovered } from "../lib/score";
import { fmtUsd } from "../lib/sort";
import { bookFlag, Dots, Flag } from "./ui";

interface Row {
  label: string;
  render: (s: Source) => ReactNode;
  /** Higher-is-better numeric value, used to highlight the winner. */
  best?: (s: Source) => number | null;
}

const ROWS: Row[] = [
  { label: "Venue", render: (s) => <><span className={`venue-dot ${s.venue}`} />{s.venue}{s.alsoCovers?.length ? ` (+${s.alsoCovers.join(", ")})` : ""}</> },
  { label: "Cost / month", render: (s) => (s.costMonthly === 0 ? "Free" : fmtUsd(s.costMonthly, 2)), best: (s) => -s.costMonthly },
  { label: "Plan", render: (s) => <>{s.plan}{s.otherPlans && <div className="label-sm">{s.otherPlans}</div>}</> },
  { label: "History starts", render: (s) => s.historyStart ?? "Not disclosed", best: (s) => historyMonths(s) },
  { label: "Earnings seasons", render: (s) => seasonsCovered(s) ?? "?", best: (s) => seasonsCovered(s) },
  { label: "Price resolution", render: (s) => s.price.label, best: (s) => priceScore(s) },
  { label: "Trade tape", render: (s) => <Flag state={s.trades ? "yes" : "no"} />, best: (s) => (s.trades ? 1 : 0) },
  { label: "Historical bid/ask", render: (s) => bookFlag(s.topOfBook) },
  { label: "Historical depth", render: (s) => bookFlag(s.depth) },
  { label: "P1 price score", render: (s) => <Dots value={priceScore(s)} label="Price" />, best: priceScore },
  { label: "P2 flow score", render: (s) => <Dots value={flowScore(s)} label="Flow" />, best: flowScore },
  { label: "Formats", render: (s) => s.formats.join(", ") },
  { label: "Access", render: (s) => s.access.join(", ") },
  { label: "History notes", render: (s) => s.historyNote ?? "—" },
  { label: "Pros", render: (s) => <ul style={{ margin: 0, paddingLeft: 16 }}>{s.pros.map((p) => <li key={p}>{p}</li>)}</ul> },
  { label: "Cons", render: (s) => <ul style={{ margin: 0, paddingLeft: 16 }}>{s.cons.map((p) => <li key={p}>{p}</li>)}</ul> },
  { label: "Status", render: (s) => (s.verification === "verified" ? `Verified ${s.verifiedOn ?? ""}` : s.verification === "team-research" ? "Team research (not tested)" : "To verify") },
];

export function CompareView({ sources, onBack }: { sources: Source[]; onBack: () => void }) {
  return (
    <div className="card">
      <div className="filters">
        <button className="btn" onClick={onBack}>← Back to all sources</button>
        <span className="label-sm">Shaded cells are the best value in that row.</span>
      </div>
      <div className="table-wrap">
        <table className="grid compare-table">
          <thead>
            <tr>
              <th />
              {sources.map((s) => (
                <th key={s.id} style={{ color: "var(--ink)", fontSize: 13 }}>{s.name}</th>
              ))}
            </tr>
          </thead>
          <tbody>
            {ROWS.map((r) => {
              const vals = r.best ? sources.map((s) => r.best!(s)) : [];
              const nums = vals.filter((v): v is number => v !== null);
              const top = nums.length ? Math.max(...nums) : null;
              const allSame = nums.length > 0 && nums.every((v) => v === top);
              return (
                <tr key={r.label}>
                  <th scope="row">{r.label}</th>
                  {sources.map((s, i) => (
                    <td key={s.id} className={r.best && !allSame && vals[i] === top ? "best" : ""}>
                      {r.render(s)}
                    </td>
                  ))}
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
    </div>
  );
}
