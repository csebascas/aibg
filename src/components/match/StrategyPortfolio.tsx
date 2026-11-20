import { useMemo, useState } from "react";
import type { KFlag } from "../../lib/kEstimate";
import { HINT_BELOW, type MkInput, type PairedT } from "../../lib/mkTests";
import {
  buildPortfolio, threePeriodSummary,
  type PeriodSummary, type PortfolioCandidate, type PortfolioExclusion, type PortfolioExclusionReason,
} from "../../lib/strategy";
import { pctTxt, utc } from "./shared";

const SOURCES = [
  { key: "m", label: "M Science" },
  { key: "c", label: "Consensus" },
  { key: "k", label: "Kalshi" },
] as const;

const CONSENSUS_LABELS: Record<PortfolioCandidate["consensusAgreement"], string> = {
  agrees: "Agrees",
  disagrees: "Disagrees",
  neutral: "Neutral",
  missing: "Unavailable",
};

const FLAG_LABELS: Record<KFlag, string> = {
  INVERTED: "Inverted price ladder",
  OUT_OF_LADDER: "Forecast outside the ladder",
  LOW_QUALITY: "Low-quality price snapshot",
  POOR_FIT: "Poor ladder fit",
  FEW_STRIKES: "Few usable strikes",
  SANITY_RANGE: "Kalshi forecast far outside the strike range",
  SANITY_C: "Kalshi forecast far from consensus",
};

const EXCLUSION_LABELS: Record<PortfolioExclusionReason, string> = {
  INVERTED: FLAG_LABELS.INVERTED,
  OUT_OF_LADDER: FLAG_LABELS.OUT_OF_LADDER,
  LOW_QUALITY: FLAG_LABELS.LOW_QUALITY,
  REPORTED: "Outcome already reported",
  CLOSED: "Market closed before this analysis",
  MISSING_EVENT_TICKER: "Missing market event",
  MISSING_ESTIMATE_TIME: "Missing publication timestamp",
  TOO_LATE: "Fewer than 3 days before the report",
  INVALID_M: "M Science estimate unavailable",
  INVALID_K: "Kalshi forecast unavailable",
  INVALID_SIGMA_K: "Positive Kalshi spread unavailable",
  INVALID_VOLUME: "Positive traded volume unavailable",
  NO_DIVERGENCE: "M Science and Kalshi forecasts equal",
  SUPERSEDED: "Newer eligible publication for the event",
};

const topOptions = Array.from({ length: 25 }, (_, i) => i + 1);
const participationOptions = Array.from({ length: 10 }, (_, i) => i + 1);
const count = new Intl.NumberFormat("en-US", { maximumFractionDigits: 4 });
const dollars = new Intl.NumberFormat("en-US", {
  style: "currency", currency: "USD", minimumFractionDigits: 0, maximumFractionDigits: 2,
});
const signedPercent = new Intl.NumberFormat("en-US", {
  style: "percent", signDisplay: "exceptZero", minimumFractionDigits: 1, maximumFractionDigits: 1,
});
const percentagePoints = new Intl.NumberFormat("en-US", { signDisplay: "exceptZero", maximumFractionDigits: 1 });
const signedNumber = new Intl.NumberFormat("en-US", { signDisplay: "exceptZero", maximumSignificantDigits: 4 });

function Unavailable() {
  return <><span aria-hidden="true" title="Unavailable">—</span><span className="mt-strategy-sr">Unavailable</span></>;
}

function APE({ value, change = false }: { value: number | null; change?: boolean }) {
  if (value === null || !Number.isFinite(value)) return <Unavailable />;
  return <>{change ? signedPercent.format(value) : pctTxt(value)}</>;
}

function PairedDifference({ label, comparison }: { label: string; comparison: PairedT }) {
  const { n, meanD, ci, hint } = comparison;
  return (
    <span>
      {label} <b>{meanD === null ? <Unavailable /> : `${percentagePoints.format(meanD * 100)} pp`}</b>
      <br />{n} paired {n === 1 ? "contract" : "contracts"}
      {ci && <> · 95% CI {percentagePoints.format(ci[0] * 100)} to {percentagePoints.format(ci[1] * 100)} pp</>}
      {n === 1 && " · Too few for a confidence interval"}
      {hint && n > 0 && " · Directional only"}
    </span>
  );
}

function PeriodTile({ period, number, maxMean }: { period: PeriodSummary; number: number; maxMean: number }) {
  const position = (value: number) => pctTxt(value / maxMean, 3);
  const compareEarly = number > 1;
  return (
    <article className="mt-strategy-tile mt-strategy-period">
      <h5>Period {number} · {period.label}</h5>
      <p className="muted">{period.window} days before the report</p>
      <div className="mt-strategy-plot" aria-hidden="true">
        {period.m.mean !== null && <b style={{ width: position(period.m.mean) }} title={`M Science mean APE ${pctTxt(period.m.mean)}`} />}
        {period.c.mean !== null && <i className="mt-strategy-consensus" style={{ left: position(period.c.mean) }} title={`Consensus mean APE ${pctTxt(period.c.mean)}`} />}
        {period.k.mean !== null && <i className="mt-strategy-kalshi" style={{ left: position(period.k.mean) }} title={`Kalshi mean APE ${pctTxt(period.k.mean)}`} />}
      </div>
      <table className="mt-strategy-ape">
        <thead>
          <tr><th scope="col">Forecast</th><th scope="col">Mean</th><th scope="col">Median</th><th scope="col">N</th></tr>
        </thead>
        <tbody>
          {SOURCES.map(({ key, label }) => (
            <tr key={key}>
              <th scope="row">{label}</th>
              <td><APE value={period[key].mean} /></td>
              <td><APE value={period[key].median} /></td>
              <td>{period[key].n}</td>
            </tr>
          ))}
        </tbody>
        {compareEarly && (
          <tbody>
            <tr><th colSpan={4} scope="rowgroup">% change from period 1 · same contracts</th></tr>
            {SOURCES.map(({ key, label }) => (
              <tr key={key}>
                <th scope="row">{label}</th>
                <td><APE value={period[key].changeFromEarly.mean} change /></td>
                <td><APE value={period[key].changeFromEarly.median} change /></td>
                <td>{period[key].earlyMinusCurrent.n}</td>
              </tr>
            ))}
          </tbody>
        )}
      </table>
      <p className="mt-strategy-deltas muted">
        <PairedDifference label="M Science − consensus" comparison={period.mMinusC} />
        <PairedDifference label="M Science − Kalshi" comparison={period.mMinusK} />
      </p>
    </article>
  );
}

function CandidateTable({ candidates, keyDisplay }: { candidates: PortfolioCandidate[]; keyDisplay: Map<string, string> }) {
  return (
    <div className="mt-scroll" role="region" aria-label="Ranked candidates table" tabIndex={0}>
      <table className="mt-table mt-strategy-table">
        <thead>
          <tr>
            <th scope="col">Contract</th><th scope="col">Direction</th><th scope="col" className="num">Signal z</th>
            <th scope="col">Consensus</th><th scope="col" className="num">Volume (contracts)</th>
            <th scope="col" className="num">Capacity (contracts)</th><th scope="col" className="num">Capacity proxy</th>
            <th scope="col" className="num">Upside proxy</th><th scope="col">Warnings</th>
          </tr>
        </thead>
        <tbody>
          {candidates.map((candidate) => (
            <tr key={candidate.eventTicker}>
              <td>
                <b>{keyDisplay.get(candidate.matchKey) ?? candidate.matchKey}</b>
                <small>{candidate.eventTicker} · as of {utc(candidate.estimateTs)}</small>
              </td>
              <td>{candidate.direction === "above" ? "Above Kalshi" : "Below Kalshi"}</td>
              <td className="num">{candidate.signalZ.toFixed(2)}</td>
              <td>
                {CONSENSUS_LABELS[candidate.consensusAgreement]}
                {candidate.consensusDivergence !== null && <small>{signedNumber.format(candidate.consensusDivergence)} vs Kalshi</small>}
              </td>
              <td className="num">{count.format(candidate.volume)}</td>
              <td className="num">{count.format(candidate.capacityContracts)}</td>
              <td className="num">{dollars.format(candidate.capacityDollars)}</td>
              <td className="num">{dollars.format(candidate.upsideProxyDollars)}</td>
              <td>{candidate.warnings.map((warning) => FLAG_LABELS[warning]).join(", ") || "None"}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

function PortfolioExclusions({ exclusions, keyDisplay }: { exclusions: PortfolioExclusion[]; keyDisplay: Map<string, string> }) {
  return (
    <details className="mt-how">
      <summary><b>Portfolio exclusions</b> · {count.format(exclusions.length)} {exclusions.length === 1 ? "publication" : "publications"}</summary>
      <div className="mt-scroll" role="region" aria-label="Portfolio exclusions table" tabIndex={0}>
        <table className="mt-table mt-strategy-table">
          <thead><tr><th scope="col">Contract</th><th scope="col">Snapshot cutoff (UTC)</th><th scope="col">Reasons</th><th scope="col">Warnings</th></tr></thead>
          <tbody>
            {exclusions.map((exclusion, index) => (
              <tr key={index}>
                <td><b>{keyDisplay.get(exclusion.matchKey) ?? exclusion.matchKey}</b><small>{exclusion.eventTicker}</small></td>
                <td>{exclusion.estimateTs === null ? <Unavailable /> : utc(exclusion.estimateTs)}</td>
                <td>{exclusion.reasons.map((reason) => EXCLUSION_LABELS[reason]).join(", ")}</td>
                <td>{exclusion.warnings.map((warning) => FLAG_LABELS[warning]).join(", ") || "None"}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </details>
  );
}

export function StrategyPortfolio({ inputs, keyDisplay, reportedMatchKeys }: {
  inputs: MkInput[];
  keyDisplay: Map<string, string>;
  reportedMatchKeys: ReadonlySet<string>;
}) {
  const [limit, setLimit] = useState(10);
  const [participation, setParticipation] = useState(5);
  const { periods, excluded } = useMemo(() => threePeriodSummary(inputs), [inputs]);
  const { candidates, exclusions, totals } = useMemo(
    () => buildPortfolio(inputs, { limit, participationRate: participation / 100, reportedMatchKeys }),
    [inputs, limit, participation, reportedMatchKeys],
  );
  const [, , late] = periods;
  const summaries = periods.flatMap((period) => SOURCES.map(({ key }) => period[key]));
  const maxMean = Math.max(0, ...summaries.map(({ mean }) => mean ?? 0)) || 1;
  const hasTiming = summaries.some(({ n }) => n > 0);
  const smallSample = summaries.some(({ n }) => n > 0 && n < HINT_BELOW);

  return (
    <section className="card card-pad mt-strategy" aria-labelledby="mt-strategy-title">
      <h4 id="mt-strategy-title">Strategy &amp; portfolio</h4>
      <p className="muted">Includes all groups, using the selected market forecast and contract exclusions.</p>
      <div className="mt-row mt-strategy-controls">
        <label>Top candidates
          <select className="mt-in" value={limit} onChange={(e) => setLimit(Number(e.target.value))}>
            {topOptions.map((n) => <option key={n} value={n}>{n}</option>)}
          </select>
        </label>
        <label>Volume participation
          <select className="mt-in" value={participation} onChange={(e) => setParticipation(Number(e.target.value))}>
            {participationOptions.map((n) => <option key={n} value={n}>{n}%</option>)}
          </select>
        </label>
      </div>
      <dl className="mt-strategy-grid mt-strategy-totals" aria-live="polite">
        <div className="mt-strategy-tile">
          <dt>Estimated capacity (proxy)</dt>
          <dd>{dollars.format(totals.capacityDollars)}<small>{count.format(totals.capacityContracts)} contracts</small></dd>
        </div>
        <div className="mt-strategy-tile">
          <dt>Upside proxy</dt>
          <dd>{dollars.format(totals.upsideProxyDollars)}<small>Capacity weighted by capped signal strength</small></dd>
        </div>
        <div className="mt-strategy-tile">
          <dt>Consensus-confirmed</dt>
          <dd>{totals.consensusConfirmed} of {candidates.length}<small>Same direction relative to Kalshi</small></dd>
        </div>
      </dl>
      {candidates.length === 0 && <div className="mt-warn"><b>No eligible candidates among {inputs.length} publications.</b>
        <ul>{(Object.keys(EXCLUSION_LABELS) as (keyof typeof EXCLUSION_LABELS)[]).map(reason => {
          const n = exclusions.filter(row => row.reasons.includes(reason)).length;
          return n > 0 ? <li key={reason}>{EXCLUSION_LABELS[reason]} · {n}</li> : null;
        })}</ul><small>A publication can have several exclusion reasons.</small></div>}
      <p className="muted">Capacity applies the participation rate to cumulative contracts traded across the event ladder through the as-of cutoff, using a $1 maximum payout per contract. Both dollar figures are research proxies. Executable sizing requires order-book depth and fill information.</p>

      <h5 className="mt-strategy-subtitle">Forecast error by period</h5>
      <p className="muted">Absolute percentage error (APE) measures the size of the miss. Revisions are averaged once per contract-quarter within each period. N is the number of contracts with a usable forecast for each source.</p>
      <p className="mt-strategy-headline">
        <PairedDifference label="M Science mean APE, Early − Late" comparison={late.m.earlyMinusCurrent} />
        <span className="muted"> Lower early error gives a negative gap. Each timing comparison uses only contracts present in both periods for that source. Percentage changes require a nonzero early baseline.</span>
      </p>
      {!hasTiming && <p className="muted">Timing needs a usable reported outcome and a publication 3 to 90 days before a known report date.</p>}
      <div className="mt-legend mt-strategy-legend">
        <span><i className="mt-strategy-legend-bar" aria-hidden="true" />M Science mean APE</span>
        <span><i className="mt-strategy-consensus" aria-hidden="true" />Consensus mean APE</span>
        <span><i className="mt-strategy-kalshi" aria-hidden="true" />Kalshi mean APE</span>
      </div>
      <div className="mt-strategy-grid">
        {periods.map((period, i) => <PeriodTile key={period.label} period={period} number={i + 1} maxMean={maxMean} />)}
      </div>
      <p className="muted">Each comparison uses publications with both forecasts. Differences in APE are averaged within each contract-quarter, then across contracts. Negative values favor M Science.</p>
      {smallSample && <p className="mt-warn">Small samples. Results with fewer than {HINT_BELOW} contracts are directional only.</p>}
      {(excluded.noReportTime > 0 || excluded.tooLate > 0 || excluded.tooEarly > 0) && (
        <p className="muted">Timing exclusions by publication · {excluded.noReportTime} missing report date · {excluded.tooLate} fewer than 3 days early · {excluded.tooEarly} more than 90 days early.</p>
      )}

      <h5 className="mt-strategy-subtitle">Ranked candidates</h5>
      <p className="muted">Signal z is the size of the M Science–Kalshi forecast gap in units of Kalshi’s spread. The newest eligible publication per event is ranked by upside proxy.</p>
      {candidates.length ? <CandidateTable candidates={candidates} keyDisplay={keyDisplay} /> : (
        <p className="mt-strategy-empty">
          <b>No eligible candidates.</b>{" "}
          {inputs.length
            ? "Ranking requires an unreported event with a usable as-of Kalshi snapshot, positive traded volume, and a directional forecast gap."
            : "No matched publications with a Kalshi snapshot are available under the current filters."}
        </p>
      )}
      {exclusions.length > 0 && <PortfolioExclusions exclusions={exclusions} keyDisplay={keyDisplay} />}
    </section>
  );
}
