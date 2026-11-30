import { PhiInv } from "../../lib/distribution";
import { etWallToUnix } from "../../lib/prices";
import type { PipelineRow } from "../../lib/pipeline";
import { marketEstimate, type KMethod } from "../../lib/scoring";
import { ageTxt } from "./AtThatMoment";
import { compact, utc } from "./shared";

// Walk through the selected publication's stored ladder and fit.
const p0 = (p: number | null | undefined) => (p === null || p === undefined ? "–" : `${Math.round(p * 100)}%`);
const n3 = (v: number | null | undefined, d = 3) => (v === null || v === undefined || !Number.isFinite(v) ? "–" : v.toFixed(d));

const FLAG_WORDS: Record<string, string> = {
  POOR_FIT: "the points do not follow a bell curve closely", INVERTED: "chances rose with the strike, so the fit was dropped",
  OUT_OF_LADDER: "the 50% point is outside the strikes", FEW_STRIKES: "fewer than 3 priced strikes", LOW_QUALITY: "most prices were old or missing",
  SANITY_RANGE: "K is outside the strike range", SANITY_C: "K is more than 20% from consensus",
};

export function HowWeGotK({ row, method = "pdf", defaultOpen = false }: { row: PipelineRow; method?: KMethod; defaultOpen?: boolean }) {
  const k = row.k, r = row.row;
  if (!k || !r) return null;
  const fit = k.fit, snap = k.snapshot.strikes;
  const priced = snap.filter((s) => s.p !== null), stale = snap.filter((s) => s.stale);
  const moved = fit.rows.filter((x) => x.adjust > 1e-12);
  const clipped = moved.filter((x) => x.raw < 0.01 || x.raw > 0.99);
  const reordered = moved.filter((x) => !(x.raw < 0.01 || x.raw > 0.99));
  const biggest = moved.reduce<typeof moved[number] | null>((b, x) => (!b || x.adjust > b.adjust ? x : b), null);
  const dateRule = r.dateOnly
    ? `M Science gave only a date (${r.estimateDate}), so we use the last price at or before 23:59 New York time on the day before. Here that is ${utc(etWallToUnix(new Date(Date.parse(`${r.estimateDate}T00:00:00Z`) - 86400000).toISOString().slice(0, 10), 23, 59))}.`
    : r.sourceTimeReliable === false ? "The raw export supplies a modification timestamp. We use it as a proxy for publication in the accuracy study." : "We use the last price at or before the publication timestamp supplied in the study file.";
  const lo = fit.rows.length ? Math.min(...fit.rows.map((x) => x.strike)) : null, hi = fit.rows.length ? Math.max(...fit.rows.map((x) => x.strike)) : null;
  const inRange = k.K !== null && lo !== null && hi !== null ? k.K >= lo && k.K <= hi : null;
  const nearC = r.C ? (k.K !== null ? Math.abs(k.K - r.C) / Math.abs(r.C) : null) : null;
  const K = marketEstimate(k, method);

  return (
    <details className="mt-how" open={defaultOpen} key={row.key + String(defaultOpen)}>
      <summary><b>How we got the market estimate</b></summary>
      <ol>
        <li><b>The moment.</b> <span className="muted">t = {utc(k.T)}</span><br />{dateRule}</li>
        <li><b>The price of each contract at t.</b> {priced.length} of {snap.length} strikes had a price; {stale.length} {stale.length === 1 ? "is" : "are"} excluded from the estimate because the price was stale or missing.
          <ul>{snap.map((s) => (
            <li key={s.marketTicker}>Above {compact(s.strike)}: {s.p === null ? "no price yet" : `${p0(s.p)} from ${s.source === "mid" ? "the bid/ask middle" : "the last trade"}, ${ageTxt(s.ageSec)} old${s.stale ? " (stale)" : ""}`}</li>
          ))}</ul>
          {k.flags.includes("LOW_QUALITY") && <span className="muted">Most strikes had stale or missing prices, so this ladder is flagged low quality.</span>}
        </li>
        <li><b>Cleaning.</b>{" "}
          {moved.length === 0 ? "The chances already fell as the strike rose, and none were at the extremes. Nothing was changed."
            : <>{reordered.length > 0 && <>{reordered.length} {reordered.length === 1 ? "price was" : "prices were"} out of order (a higher strike priced above a lower one) and were averaged with neighbours (weighted by volume). </>}
              {clipped.length > 0 && <>{clipped.length} {clipped.length === 1 ? "was" : "were"} pulled into the 1% to 99% band. </>}
              Biggest change: above {compact(biggest!.strike)} went from {p0(biggest!.raw)} to {p0(biggest!.clean)}.</>}
          {moved.length > 0 && <ul>{moved.map((x) => <li key={x.strike}>Above {compact(x.strike)}: {p0(x.raw)} to {p0(x.clean)} (moved {n3(x.adjust * 100, 1)} points)</li>)}</ul>}
        </li>
        <li><b>The fit.</b> Each cleaned chance is turned into a z-value (how many spreads from the middle), then a straight line is fitted through z against strike.
          {fit.slope === null ? <> No fit was possible: {fit.flags.join(", ") || "too few strikes"}.</> : (
            <ul>
              <li>z-values by strike: {fit.rows.map((x) => `${compact(x.strike)}: ${n3(PhiInv(1 - x.clean), 2)}`).join(" · ")}</li>
              <li>Slope {n3(fit.slope, 6)}, intercept {n3(fit.intercept, 3)}, R&sup2; {n3(fit.r2, 2)}{fit.rows.length === 2 && " (two points determine a line)"}</li>
              <li>Flags: {fit.flags.length ? fit.flags.map((f) => `${f} (${FLAG_WORDS[f] ?? f})`).join("; ") : "none"}</li>
            </ul>)}
        </li>
        <li><b>Selected estimate.</b> {method === "median" ? "50% threshold" : "Distribution mean"}: {K === null ? "unavailable" : compact(K)}.
          <ul>
            <li>50% threshold on the cleaned prices: {k.KMedianInterp === null ? "unavailable" : compact(k.KMedianInterp)}.</li>
            <li>Fitted distribution mean: {k.K === null ? "unavailable" : `${compact(k.K)} (spread ${compact(k.sigmaK)})`}.</li>
          </ul>
        </li>
        <li><b>Checks on the fitted mean.</b>
          {k.K === null ? " Skipped because the fit has no mean." : (
            <ul>
              <li>{inRange ? "✓" : "⚑"} The fitted mean is {inRange ? "inside" : "outside"} the strike range {compact(lo)} to {compact(hi)}</li>
              <li>{nearC === null ? "– No nonzero consensus for a percentage comparison" : `${nearC <= 0.2 ? "✓" : "⚑"} The fitted mean is ${(nearC * 100).toFixed(1)}% from consensus ${compact(r.C)} (limit 20%)`}</li>
            </ul>)}
        </li>
      </ol>
    </details>
  );
}
