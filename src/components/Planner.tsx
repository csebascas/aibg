import { useMemo, useState } from "react";
import { SOURCES, Source } from "../data/sources";
import { flowScore, historyMonths, priceScore } from "../lib/score";
import { fmtUsd } from "../lib/sort";
import { Dots, Flag } from "./ui";

// Free sources are always "in". Pick paid ones and how many months you'd keep
// them: the usual move is one month, bulk-download everything, cancel.

function best(list: Source[], f: (s: Source) => number) {
  return list.reduce((m, s) => Math.max(m, f(s)), 0);
}

function earliest(list: Source[], pred: (s: Source) => boolean) {
  const d = list.filter(pred).map((s) => s.historyStart).filter((x): x is string => !!x).sort();
  return d[0] ?? null;
}

const hasSpreads = (s: Source) => ["minute", "sub-minute"].includes(s.topOfBook);
const hasDepth = (s: Source) => s.depth === "full-L2";

export function Planner() {
  const free = SOURCES.filter((s) => s.tier === "free");
  const paid = SOURCES.filter((s) => s.tier === "paid");
  const [months, setMonths] = useState<Record<string, number>>({});

  const chosen = paid.filter((s) => (months[s.id] ?? 0) > 0);
  const stack = [...free, ...chosen];
  const total = chosen.reduce((sum, s) => sum + s.costMonthly * (months[s.id] ?? 0), 0);

  const summary = useMemo(
    () => (["Polymarket", "Kalshi"] as const).map((v) => {
      const list = stack.filter((s) => s.venue === v);
      return {
        venue: v,
        price: best(list, priceScore),
        flow: best(list, flowScore),
        spreadsSince: earliest(list, hasSpreads),
        depthSince: earliest(list, hasDepth),
      };
    }),
    [stack],
  );

  return (
    <div className="two-col">
      <div className="card">
        <div className="filters"><b>Paid sources</b><span className="spacer" /><span className="label-sm">Months to keep</span></div>
        <table className="grid">
          <tbody>
            {paid.map((s) => (
              <tr key={s.id} className={(months[s.id] ?? 0) > 0 ? "selected" : ""}>
                <td>
                  <span className={`venue-dot ${s.venue}`} />
                  <span className="name">{s.name}</span>
                  <div className="label-sm">{fmtUsd(s.costMonthly, 2)}/mo · history {historyMonths(s)?.toFixed(0) ?? "?"} mo · {s.depth === "full-L2" ? "has depth" : "no depth"}</div>
                </td>
                <td className="num">
                  <input
                    className="num"
                    type="number"
                    min={0}
                    max={12}
                    value={months[s.id] ?? 0}
                    aria-label={`Months of ${s.name}`}
                    onChange={(e) => setMonths({ ...months, [s.id]: Math.max(0, Number(e.target.value)) })}
                  />
                </td>
              </tr>
            ))}
          </tbody>
        </table>
        <div className="hint">Free sources ({free.length}) are always included: {free.map((s) => s.name).join(", ")}.</div>
      </div>

      <div>
        <div className="tiles">
          <div className="card tile">
            <div className="k">Total spend</div>
            <div className="v">{fmtUsd(total, 2)}</div>
            <div className="s">{chosen.length ? chosen.map((s) => `${s.name} × ${months[s.id]}`).join(", ") : "Free sources only"}</div>
          </div>
        </div>
        <div className="card">
          <table className="grid">
            <thead>
              <tr><th>What you'd have</th>{summary.map((r) => <th key={r.venue}><span className={`venue-dot ${r.venue}`} />{r.venue}</th>)}</tr>
            </thead>
            <tbody>
              <tr><td>P1 price at a given time</td>{summary.map((r) => <td key={r.venue}><Dots value={r.price} label="Price" /></td>)}</tr>
              <tr><td>P2 order flow / spreads</td>{summary.map((r) => <td key={r.venue}><Dots value={r.flow} label="Flow" /></td>)}</tr>
              <tr>
                <td>Historical bid/ask since</td>
                {summary.map((r) => <td key={r.venue}>{r.spreadsSince ? <Flag state="yes" text={r.spreadsSince} /> : <Flag state="no" text="None" />}</td>)}
              </tr>
              <tr>
                <td>Historical depth since</td>
                {summary.map((r) => <td key={r.venue}>{r.depthSince ? <Flag state="yes" text={r.depthSince} /> : <Flag state="no" text="None" />}</td>)}
              </tr>
            </tbody>
          </table>
          <div className="hint">
            Tip: one month of a vendor is usually enough if you bulk-download every earnings market into Parquet, then cancel.
          </div>
        </div>
      </div>
    </div>
  );
}
