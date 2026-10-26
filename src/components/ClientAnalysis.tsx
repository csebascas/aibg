import { useMemo } from "react";
import { Obs, MIN_ROWS, analyze, verdict } from "../lib/analysis";

const f3 = (v: number | null) => (v === null ? "—" : v.toFixed(3));
const pct = (v: number) => `${(v * 100).toFixed(0)}%`;
const pv = (v: number | null) => (v === null ? "—" : v < 0.001 ? "<0.001" : v.toFixed(3));

/** Statistical test of "would the market have informed the client better?" Runs in the browser only. */
export function ClientAnalysis({ obs, hours }: { obs: Obs[]; hours: string }) {
  const a = useMemo(() => analyze(obs), [obs]);
  if (!a) {
    return (
      <div className="card empty">
        Need at least {MIN_ROWS} resolved reports with a market price {hours}h before the report (have {obs.length}).
        Run <code>python scripts/fetch_priors.py</code> for the tickers in your file, or widen the date window.
      </div>
    );
  }
  const v = verdict(a);
  const bestBrier = Math.min(a.brier.market, a.brier.client, a.brier.combined);
  const row = (label: string, b: number, skill: number, auc: number | null, note: string) => (
    <tr key={label}>
      <td>{label}<div className="label-sm">{note}</div></td>
      <td className="num">{f3(b)} {b === bestBrier ? "▲ best" : ""}</td>
      <td className="num">{pct(skill)}</td>
      <td className="num">{auc === null ? "—" : auc.toFixed(2)}</td>
    </tr>
  );
  return (
    <div className="card card-pad" style={{ marginTop: 16 }}>
      <div style={{ fontWeight: 600, marginBottom: 2 }}>Would the market have informed you better?</div>
      <div className="label-sm" style={{ marginBottom: 10 }}>
        {a.n} resolved reports ({a.nBeat} beat, {a.n - a.nBeat} missed) · market price taken {hours}h before the report day ·
        your signal scored out-of-sample ({a.folds}-fold cross-validation) so it can't cheat by memorizing.
      </div>
      <div className="callout" style={{ marginBottom: 12 }}><b>{v.headline}</b></div>
      <table className="tbl" style={{ width: "100%" }}>
        <thead><tr><th>Forecast</th><th>Brier score (lower = better)</th><th>Skill vs guessing</th><th>AUC (0.5 = coin flip)</th></tr></thead>
        <tbody>
          {row("Always guess the base rate", a.brier.baseline, 0, null, `Says "${pct(a.baseRate)} beat" every time. The bar to clear.`)}
          {row("Polymarket price", a.brier.market, a.skill.market, a.auc.market, "The market's own probability, used as-is.")}
          {row("Your signal", a.brier.client, a.skill.client, a.auc.client, "Turned into a probability by a simple fitted model.")}
          {row("Your signal + market", a.brier.combined, a.skill.combined, null, "Both together. If this beats your signal alone, the market is worth buying.")}
        </tbody>
      </table>
      <div className="tiles" style={{ gridTemplateColumns: "repeat(3, 1fr)", marginTop: 12 }}>
        <div className="card tile"><div className="k">Market vs your signal (p)</div><div className="v">{pv(a.paired.p)}</div>
          <div className="label-sm">Paired test on squared errors. Under 0.05 = unlikely luck.</div></div>
        <div className="card tile"><div className="k">Market adds to your signal (p)</div><div className="v">{pv(a.lr.marketAddsToClient.p)}</div>
          <div className="label-sm">Likelihood-ratio test. Under 0.05 = the market knows something you don't.</div></div>
        <div className="card tile"><div className="k">Your signal adds to market (p)</div><div className="v">{pv(a.lr.clientAddsToMarket.p)}</div>
          <div className="label-sm">Under 0.05 = your data has value the market lacks.</div></div>
      </div>
      <ul className="label-sm" style={{ marginTop: 10, paddingLeft: 18 }}>
        {v.detail.map((d) => <li key={d}>{d}</li>)}
      </ul>
      <div style={{ fontWeight: 600, margin: "14px 0 4px" }}>Calibration: when the market said X%, how often did it happen?</div>
      <table className="tbl">
        <thead><tr><th>Market said</th><th>Reports</th><th>Avg price</th><th>Actually beat</th></tr></thead>
        <tbody>{a.calibration.map((b) => (
          <tr key={b.lo}><td>{pct(b.lo)}–{pct(b.hi)}</td><td className="num">{b.n}</td><td className="num">{pct(b.meanP)}</td><td className="num">{pct(b.rate)}</td></tr>
        ))}</tbody>
      </table>
      <div className="label-sm" style={{ marginTop: 10 }}>
        Caveats: the market predicts an EPS beat/miss, so "your signal" should be a pre-report forecast related to that
        (never a reported actual — that would be knowing the answer in advance). Only resolved markets are used, and
        the price is from before the report day starts (UTC), so it is not contaminated by the result.
      </div>
    </div>
  );
}
