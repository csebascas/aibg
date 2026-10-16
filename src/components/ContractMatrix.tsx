import { useState } from "react";
import { CONTRACT_TYPES, CoverageStatus } from "../data/contracts";
import { Seg } from "./ui";

const LABEL: Record<CoverageStatus, string> = { yes: "✓ Available", "not-found": "✕ Not found", unchecked: "? Unchecked" };

function Cell({ c }: { c: { status: CoverageStatus; note: string; example?: string } }) {
  return (
    <td className="cell">
      <span className={`cov ${c.status}`}>{LABEL[c.status]}</span>
      <div className="note">{c.note}</div>
      {c.example && <code>{c.example}</code>}
    </td>
  );
}

export function ContractMatrix() {
  const [group, setGroup] = useState<"all" | "Company" | "Macro">("all");
  const [hideUnchecked, setHideUnchecked] = useState(false);
  const rows = CONTRACT_TYPES.filter(
    (c) =>
      (group === "all" || c.group === group) &&
      (!hideUnchecked || c.polymarket.status !== "unchecked" || c.kalshi.status !== "unchecked"),
  );
  const count = (v: "polymarket" | "kalshi", s: CoverageStatus) => CONTRACT_TYPES.filter((c) => c[v].status === s).length;

  return (
    <>
      <div className="tiles">
        <div className="card tile">
          <div className="k"><span className="venue-dot Polymarket" />Polymarket</div>
          <div className="v">{count("polymarket", "yes")} / {CONTRACT_TYPES.length}</div>
          <div className="s">contract types confirmed · {count("polymarket", "unchecked")} unchecked</div>
        </div>
        <div className="card tile">
          <div className="k"><span className="venue-dot Kalshi" />Kalshi</div>
          <div className="v">{count("kalshi", "yes")} / {CONTRACT_TYPES.length}</div>
          <div className="s">contract types confirmed · {count("kalshi", "unchecked")} unchecked</div>
        </div>
      </div>
      <div className="card">
        <div className="filters">
          <Seg label="Group" value={group} onChange={setGroup} options={[{ value: "all", label: "All" }, { value: "Company", label: "Company" }, { value: "Macro", label: "Macro" }]} />
          <label className="chk"><input type="checkbox" checked={hideUnchecked} onChange={(e) => setHideUnchecked(e.target.checked)} />Hide rows nobody has checked</label>
        </div>
        <div className="table-wrap">
          <table className="grid matrix">
            <thead>
              <tr>
                <th>Contract type</th>
                <th><span className="venue-dot Polymarket" />Polymarket</th>
                <th><span className="venue-dot Kalshi" />Kalshi</th>
              </tr>
            </thead>
            <tbody>
              {rows.map((c) => (
                <tr key={c.id}>
                  <td className="wrap">
                    <div className="name">{c.name}</div>
                    <div className="label-sm">{c.group} · {c.why}</div>
                  </td>
                  <Cell c={c.polymarket} />
                  <Cell c={c.kalshi} />
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        <div className="hint">Edit <code>src/data/contracts.ts</code> as the team checks each "Unchecked" cell.</div>
      </div>
    </>
  );
}
