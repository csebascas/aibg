import { useMemo, useState } from "react";
import type { PipelineRow } from "../../lib/pipeline";
import { buildTradeReplay } from "../../lib/tradeReplay";

const rules = [
  { key: "mscience", label: "M Science only" },
  { key: "consensus", label: "Consensus only" },
  { key: "agreement", label: "Both agree" },
] as const;

const money = new Intl.NumberFormat("en-US", { style: "currency", currency: "USD" });
const signedMoney = new Intl.NumberFormat("en-US", { style: "currency", currency: "USD", signDisplay: "exceptZero" });
const percent = new Intl.NumberFormat("en-US", { style: "percent", maximumFractionDigits: 1, signDisplay: "exceptZero" });

export function HistoricalTradeReplay({ rows, excludedKeys }: {
  rows: readonly PipelineRow[];
  excludedKeys: ReadonlySet<string>;
}) {
  const [budget, setBudget] = useState(100);
  const [participation, setParticipation] = useState(0.05);
  const [costCents, setCostCents] = useState("0");
  const extraCostCents = Number(costCents);
  const validCost = costCents.trim() !== "" && Number.isFinite(extraCostCents) && extraCostCents >= 0;
  const included = useMemo(() => rows.filter(row => !excludedKeys.has(row.key)), [rows, excludedKeys]);
  const { periods, exclusions } = useMemo(() => buildTradeReplay(included, budget, participation), [included, budget, participation]);
  const hasOpportunities = periods.some(period => period.opportunities > 0);
  const hasTrades = periods.some(period => rules.some(({ key }) => period.strategies[key].trades > 0));
  const reasons = Object.entries(exclusions).filter(([, count]) => count > 0);

  return (
    <section className="card card-pad mt-strategy" aria-labelledby="mt-replay-title">
      <h4 id="mt-replay-title">Historical Kalshi trade replay</h4>
      <p>What would each forecast rule have earned if trades filled at the recorded quotes and were held to settlement?
        Each period and rule is a separate scenario. The same event can appear in several scenarios. Timing uses the report date in Kalshi metadata, often inferred from market close.</p>
      <div className="mt-row mt-strategy-controls">
        <label>Premium budget per trade
          <select className="mt-in" value={budget} onChange={event => setBudget(Number(event.target.value))}>
            {[10, 100, 1000, 10000].map(amount => <option key={amount} value={amount}>${amount.toLocaleString("en-US")}</option>)}
          </select>
        </label>
        <label>Share of prior strike volume
          <select className="mt-in" value={participation} onChange={event => setParticipation(Number(event.target.value))}>
            {[0.01, 0.05, 0.1].map(rate => <option key={rate} value={rate}>{rate * 100}%</option>)}
          </select>
        </label>
        <label>Assumed extra cost (¢ per contract)
          <input className="mt-in" type="number" min="0" step="any" value={costCents} aria-invalid={!validCost}
            onChange={event => setCostCents(event.target.value)} style={{ width: "6em" }} />
        </label>
        {!validCost && <span role="status">Enter a cost of zero cents or more to see adjusted results.</span>}
      </div>
      <p className="muted">Gross profit or loss equals the settlement payout minus the cost to buy the contracts.
        Adjusted profit subtracts your assumed total fees and slippage per contract. Adjusted return divides it by the premium and extra costs paid.
        The premium budget applies separately to every trade. Extra costs are charged on top.
        Past volume caps simulated size. Actual fills depend on available orders.</p>
      {!hasTrades && <p className="mt-strategy-empty"><b>No qualifying historical trades.</b> Each scored trade needs a forecast in a study window, usable quotes, sufficient prior volume and a known Kalshi settlement.</p>}
      {hasOpportunities && (
        <div className="mt-scroll" role="region" aria-label="Historical trade results by period and forecast rule" tabIndex={0}>
          <table className="mt-table mt-strategy-table">
            <thead><tr>
              <th scope="col">Before report</th><th scope="col">Forecast rule</th>
              <th scope="col" className="num">Trades</th><th scope="col" className="num">Contracts</th>
              <th scope="col" className="num">Spent</th><th scope="col" className="num">Payout</th>
              <th scope="col" className="num">Gross profit / loss</th><th scope="col" className="num">Adjusted profit / loss</th>
              <th scope="col" className="num">Adjusted return</th>
            </tr></thead>
            {periods.map((period, index) => (
              <tbody key={period.label}>
                {rules.map(({ key, label }, ruleIndex) => {
                  const result = period.strategies[key];
                  const extraCost = result.contracts * extraCostCents / 100;
                  const adjustedPnl = result.grossPnlDollars - extraCost;
                  const totalCost = result.costDollars + extraCost;
                  return <tr key={key}>
                    {ruleIndex === 0 && <th scope="rowgroup" rowSpan={rules.length}>
                      Period {index + 1} · {period.label}<small>{period.window} days</small>
                      <small>{period.opportunities} {period.opportunities === 1 ? "event" : "events"} considered</small>
                      {period.delayedDecisions > 0 && <small>{period.delayedDecisions} with date-only timing</small>}
                    </th>}
                    <th scope="row">{label}</th>
                    <td className="num">{result.trades}</td><td className="num">{result.contracts.toLocaleString("en-US")}</td>
                    {result.trades > 0 ? <>
                      <td className="num">{money.format(result.costDollars)}</td>
                      <td className="num">{money.format(result.payoutDollars)}</td>
                      <td className="num"><b>{signedMoney.format(result.grossPnlDollars)}</b></td>
                      <td className="num">{validCost ? signedMoney.format(adjustedPnl) : "—"}</td>
                      <td className="num">{validCost && totalCost > 0 ? percent.format(adjustedPnl / totalCost) : "—"}</td>
                    </> : <td colSpan={5}>No qualifying trade</td>}
                  </tr>;
                })}
              </tbody>
            ))}
          </table>
        </div>
      )}
      {reasons.length > 0 && <details className="mt-how"><summary>Why events produced no trades</summary>
        <ul>{reasons.map(([reason, count]) => <li key={reason}>{reason} · {count}</li>)}</ul>
      </details>}
      <details className="mt-how"><summary>Trade and sizing rules</summary>
        <p>The replay uses the first decision for each event in each window. An exact publication timestamp sets the decision time.
          For a date-only forecast, the decision waits until the next midnight in New York. The window is measured from the decision to the report.
          The replay selects the above-threshold contract whose YES midpoint was closest to 50¢ at the decision, using quotes up to 24 hours old.
          A forecast above its threshold buys YES. A forecast below buys NO. An exact tie skips the trade.
          “Both agree” requires M Science and consensus to choose the same side.</p>
        <p>Entry uses the first usable two-sided quote within 24 hours after the decision, before the report and market close.
          Qualifying quotes have a positive YES bid, a YES ask below $1 and a spread of 10¢ or less.
          YES costs the quoted ask. NO costs $1 minus the YES bid.
          Size is the whole number of contracts allowed by both the budget and the selected share of prior volume on that strike.
          A winning contract pays $1 and a losing contract pays $0 at official Kalshi settlement.</p>
        <p>Includes all groups and applies your contract exclusions. An exclusion chosen after seeing an outcome can change the measured return.</p>
      </details>
    </section>
  );
}
