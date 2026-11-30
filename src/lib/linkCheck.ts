// Is a linked Kalshi event really the same number M Science reports? Kalshi says how each "above X?" strike
// settled; M Science's reported number (A) implies how each should have settled. If they disagree, the two
// sides measure different things (segment vs total, units, growth vs level), whatever the wording says.
// Pure, deterministic, no AI. Runs on the page's in-memory rows only.

export interface StrikeResult { strike: number; outcome: "yes" | "no" | null }

export type LinkVerdict = "same" | "units" | "different" | "unknown";
export interface LinkCheck {
  verdict: LinkVerdict;
  /** Strikes whose settled result contradicts A (ignoring strikes within 0.5% of A, rounding). */
  disagree: number; checked: number;
  /** Kalshi's settled number on the strike scale, when known. */
  kalshiValue: number | null;
  /** A ÷ Kalshi's settled number. */
  ratio: number | null;
  /** Power of ten that would make A agree (e.g. 3 = A is 1000x too big), when that explains it. */
  unitShift: number | null;
  note: string;
}

const close = (a: number, b: number, tol: number) => Math.abs(a - b) <= tol * Math.max(Math.abs(a), Math.abs(b), 1e-12);

/** Kalshi sometimes stores the settled value on another scale than the strikes; bring it onto the strike scale. */
export function onStrikeScale(value: number | null, strikes: number[]): number | null {
  if (value === null || !strikes.length || !Number.isFinite(value)) return null;
  const mid = strikes.reduce((s, x) => s + Math.abs(x), 0) / strikes.length;
  if (!mid || !value) return value;
  const k = Math.round(Math.log10(Math.abs(value) / mid) / 3) * 3; // shift by whole thousands
  return k === 0 ? value : value / 10 ** k;
}

function disagreements(A: number, strikes: StrikeResult[]) {
  let checked = 0, disagree = 0;
  for (const s of strikes) {
    if (!s.outcome || close(A, s.strike, 0.005)) continue;
    checked++;
    if ((A > s.strike) !== (s.outcome === "yes")) disagree++;
  }
  return { checked, disagree };
}

export function checkLink(A: number, strikes: StrikeResult[], settlementValue: number | null): LinkCheck {
  const ladder = strikes.map((s) => s.strike);
  const kalshiValue = onStrikeScale(settlementValue, ladder);
  const ratio = kalshiValue ? A / kalshiValue : null;
  const { checked, disagree } = disagreements(A, strikes);

  // Would A agree if it were 1000x (or 1e6x...) off? Then it is a units problem, not a different metric.
  let unitShift: number | null = null;
  if (disagree) for (const k of [-9, -6, -3, 3, 6, 9]) {
    const d = disagreements(A / 10 ** k, strikes);
    if (d.checked && !d.disagree) { unitShift = k; break; }
  }
  // The settled value alone (strikes agree, or no strike results): only a clear power-of-ten gap counts as units.
  if (unitShift === null && !disagree && ratio !== null && !close(ratio, 1, 0.1)) {
    const k = Math.round(Math.log10(Math.abs(ratio)));
    if (k !== 0 && close(Math.abs(ratio) / 10 ** k, 1, 0.02)) unitShift = k;
  }

  if (unitShift !== null) return { verdict: "units", disagree, checked, kalshiValue, ratio, unitShift, note: `Reported number looks ${10 ** Math.abs(unitShift)}× ${unitShift > 0 ? "too big" : "too small"} for this ladder.` };
  if (disagree) return { verdict: "different", disagree, checked, kalshiValue, ratio, unitShift, note: `${disagree} of ${checked} strikes settled the other way from M Science's reported number.` };
  // Strikes agree but the settled number is >10% away: the ladder was too coarse to tell; still a different number.
  if (ratio !== null && !close(ratio, 1, 0.1)) return { verdict: "different", disagree, checked, kalshiValue, ratio, unitShift, note: `Kalshi settled on a number ${Math.abs(ratio - 1) * 100 > 999 ? "far" : `${Math.round(Math.abs(ratio - 1) * 100)}%`} away from M Science's reported number.` };
  if (kalshiValue === 0 && A !== 0) return { verdict: "different", disagree, checked, kalshiValue, ratio, unitShift, note: "Kalshi records zero and M Science reports a nonzero outcome." };
  if (checked || kalshiValue !== null) return { verdict: "same", disagree, checked, kalshiValue, ratio, unitShift, note: "Kalshi settled consistently with M Science's reported number." };
  return { verdict: "unknown", disagree, checked, kalshiValue, ratio, unitShift, note: "Kalshi has not settled this, or its results are not in the store." };
}
