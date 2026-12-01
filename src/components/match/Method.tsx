import { DEFAULT_THRESHOLDS } from "../../lib/audit";
import { DEFAULT_RULES } from "../../lib/backtest";
import { FAR_OUT, MASE_MAX_CHANGES, MASE_MIN_CHANGES } from "../../lib/errorBase";
import { LEAD_TIME_WINDOWS } from "../../lib/mkTests";
import { MIN_REPORT_QUARTERS } from "../../lib/scoring";
import { NEAR_CLOSE_HOURS } from "../../lib/select";

const th = DEFAULT_THRESHOLDS, rules = DEFAULT_RULES;

export function Method() {
  return <section className="card card-pad mt-method" aria-labelledby="method-title">
    <h3 id="method-title">Research methods</h3>
    <p>For each linked company metric and fiscal period, the study compares M Science and Kalshi forecasts against the reported outcome. A separate historical simulation asks what the specified trading rules would have earned with the order books available.</p>

    <h4>1. Matching and coverage</h4>
    <p><b>Matching variables</b> · company ticker, metric definition, fiscal year, fiscal quarter and units. A full fiscal year uses quarter 0. A publication is one forecast update. A contract-quarter groups updates about the same metric and fiscal period.</p>
    <p>The matcher uses approved mappings and can extend a reviewed series to another period. It also checks for a unique exact phrase, a clear wording match, or a unique ladder consistent with the wording and the forecast range. Ambiguous cases require review. Matching counts include links with insufficient prices or outcomes for scoring.</p>
    <ul>
      <li>For a trusted period end and an available company report or settlement date, the interval must fall within {th.fiscalWindowDays[0]} to {th.fiscalWindowDays[1]} days. The company report date takes precedence.</li>
      <li>Reliable timestamps must precede market close by more than {NEAR_CLOSE_HOURS} hours. Date-only and unverified timestamps use the close itself as the cutoff.</li>
      <li>Unit and strike-range checks flag likely mismatches. The settlement review compares the reported value with the available resolved strikes. Flagged links remain visible until a reviewer excludes or rejects them.</li>
    </ul>

    <h4>2. Estimate the Kalshi forecast</h4>
    <p>A strike is the threshold in an “above” contract. A ladder groups contracts on the same outcome at different thresholds. Their prices give an estimate of how likely the reported value is to exceed each threshold.</p>
    <ol>
      <li><b>Set the observation cutoff.</b> Use the supplied time. For date-only rows, use 23:59 New York time on the preceding day. Raw export times are proxies for publication.</li>
      <li><b>Select one price per strike.</b> At or before the cutoff, use the latest two-sided quote's midpoint when its spread is at most {th.spreadCapCents}¢. Otherwise use the latest trade.</li>
      <li><b>Exclude stale and missing prices.</b> Remove prices more than {th.staleHours} hours old. At least two strike prices must remain.</li>
      <li><b>Pool adjacent strikes where prices rise.</b> A higher threshold should be harder to exceed. Replace inconsistent groups with their weighted average, using cumulative contracts traded as weights with a minimum of one. Bound the result to 1–99¢.</li>
      <li><b>Read the forecast.</b> The default interpolates where the cleaned ladder crosses 50%. The distribution mean uses the center of a fitted normal curve.</li>
    </ol>

    <h4>3. Compare forecast errors</h4>
    <p className="mt-warn"><b>Testing a new error base.</b> Misses used to be divided by the reported value (% of reported). That lets metrics near zero, like comps and growth rates, swamp the average: on a comps ladder one strike-to-strike gap can be 100% of the reported value, while on a store-count ladder it is under 0.1%. The page now defaults to <b>MASE</b> and offers <b>Steps</b> as a check. Choose with <b>Error base</b> above the Results, Contracts and Report tabs.</p>
    <p><b>Error base</b> · the number each miss is divided by before misses from different metrics are averaged. Pick one of three:</p>
    <dl className="mt-test-variables">
      <div><dt>MASE scale</dt><dd><b>Default.</b> The metric&rsquo;s typical change from the same period a year earlier. Take every earlier period of the same ticker and metric in the M Science file whose value a year before is also known, keep the {MASE_MAX_CHANGES} most recent, and average |A − A one year before|. MASE is the pre-chosen primary base; Steps and % of reported are sensitivity checks. At least {MASE_MIN_CHANGES} such changes are required: about two years of earlier quarters for a quarterly row, or five earlier full years for a full-year row (full-year rows use only earlier full years). This is the mean absolute scaled error of Hyndman &amp; Koehler (2006). Error 1.0 = missed by a typical year&rsquo;s change.</dd></div>
      <div><dt>Steps</dt><dd>The gap between neighbouring strikes on that event&rsquo;s Kalshi ladder. Sort the distinct strikes, take each gap to the next one, and use the median gap (so one wide tail rung does not set it). Strikes 90, 100, 110 give Steps = 10, so a miss of 25 is 2.5 steps. Needs at least two strikes. Error 1.0 = one rung off.</dd></div>
      <div><dt>% of reported (|A|)</dt><dd>The original measure: the size of the reported value. Undefined when A = 0, and very large when A is near 0.</dd></div>
    </dl>
    <ol>
      <li>Keep an update when both forecasts are available, the reported value is finite, and the chosen error base is defined for it (MASE: at least {MASE_MIN_CHANGES} earlier same-period-last-year changes; Steps: two or more strikes; % of reported: a nonzero reported value). A Kalshi forecast of zero qualifies.</li>
      <li>For each forecaster, divide the absolute difference from the reported value by the error base: <code>|M − A| ÷ base</code> and <code>|K − A| ÷ base</code>.</li>
      <li>Average each forecaster's errors across the same updates within a contract-quarter. Give each quarter equal weight.</li>
      <li>Subtract Kalshi's error from M Science's error. The difference is in the base&rsquo;s unit (multiples of the yearly change, ladder steps, or percentage points). Negative values favor M Science.</li>
    </ol>
    <p>Within a contract-quarter M Science and Kalshi are divided by the same number, so the base never changes who was closer on that quarter. It changes how much each quarter weighs in the average and the tests, and overall win counts can still move because each base includes a different set of quarters. The timing check and the Matching tab&rsquo;s settlement check always use % of reported, because they flag suspicious rows rather than score accuracy. <b>Does the error base change the answer?</b> on the Results tab runs all three side by side and shows how many quarters have the history MASE needs.</p>
    <p>For the consensus comparison, calculate both consensus and Kalshi errors on the subset of updates with consensus available. The far-out shortcut offers to leave out quarters whose error difference exceeds {FAR_OUT.pct * 100} points (% of reported), {FAR_OUT.steps} steps, or {FAR_OUT.mase}× the yearly change (MASE).</p>

    <h4>4. Uncertainty and direction</h4>
    <p><b>n</b> counts contributing contract-quarters. The paired t-test evaluates a mean difference of zero and supplies a 95% confidence interval. The signed-rank test compares paired differences using their ranks.</p>
    <p>For the direction check, measure how far the M Science forecast and the reported value are above or below the Kalshi forecast. Divide both signed gaps by the error base and average each gap within the quarter (the base is the same for both gaps, so it never flips a sign). Matching signs count as hits. Ties are omitted. The two-sided binomial test compares the resulting hit rate to 50%. A p-value measures how extreme the observations are under the test assumptions. Multiple metrics from one company can be related, and subgroup comparisons are exploratory.</p>

    <h4>5. Timing and volume</h4>
    <p><b>Lead time</b> is the elapsed time from the market observation cutoff to midnight UTC on the indexed public report day. Window labels in days are {LEAD_TIME_WINDOWS.map((w) => w.label).join(", ")}. Fractional days fall in the window above each shared boundary. A quarter contributes once to each window in which it has eligible observations.</p>
    <p><b>Volume</b> counts contracts traded across the ladder through that cutoff. The headline ranks quarters into thirds by their average volume. The detailed high-volume analysis uses publication volumes above the batch median and groups quarters by their publication tags.</p>

    <h4>6. Historical trading simulation</h4>
    <ul>
      <li><b>Require a verified publication time.</b> Start with linked updates on above-threshold markets. If the report day is known, require publication before midnight UTC on that day.</li>
      <li><b>Read the book.</b> Use the newest stored snapshot at or before publication, within {rules.maxBookAgeHours} hours.</li>
      <li><b>Choose a side.</b> Buy YES when the forecast exceeds the strike and NO when it falls below. Skip equal values.</li>
      <li><b>Simulate purchases.</b> The default takes the cheapest available offers strictly between {rules.minPx}¢ and {rules.maxPx}¢, with a fresh ${rules.budget.toLocaleString()} per update including fees.</li>
      <li><b>Charge fees.</b> Multiply {Math.round(rules.feeRate * 100)}% by the number bought, the price in dollars, and one minus that price. Round each purchase fee up to a cent.</li>
      <li><b>Measure returns.</b> Use Kalshi settlements or infer the outcome from the reported value. Divide net profit by purchase cost plus fees across updates whose purchases all resolved.</li>
    </ul>
    <p>Historical snapshots approximate fills. The simulation reuses observed liquidity. Alternative price bands and publication choices are tested on the same historical sample.</p>

    <h4>7. Exclusions and exports</h4>
    <p>Leaving out a contract-quarter changes accuracy, the backtest, and the report. You can still inspect that quarter in Contracts. The PDF uses the selected Kalshi method across all tiers. The findings JSON uses the detailed Results group. Both exports show counts and withhold performance for groups below {MIN_REPORT_QUARTERS} contributing contract-quarters.</p>

    <h4>8. Data sources</h4>
    <p><b>Forecasts and outcomes</b> come from the locally selected M Science file. <b>Market data</b> comes from the local Kalshi contract store. It contains contract terms, minute quotes and trades, and available historical order books from Predexon. Coverage depends on the local snapshot. The backtest uses an order-book history cutoff of January 8, 2026.</p>
  </section>;
}
