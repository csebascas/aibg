// The shape shows the sequence; the labels carry the quantitative comparison.
export const FUNNEL_HEIGHT = 108;
export const FUNNEL_COLORS = ["#e7bdc2", "#c37d88", "#9c4252", "#701c30"];

/** A tapered stage with a curved inlet and outlet, in SVG coordinates. */
export function funnelSegment(index: number, stages: number, width: number): string {
  const edge = width / stages;
  const left = edge * index + 4;
  const right = edge * (index + 1) - 4;
  const mid = FUNNEL_HEIGHT / 2;
  const radius = (stage: number) => 49 - 37 * stage / stages;
  const a = radius(index);
  const b = radius(index + 1);
  return `M ${left} ${mid - a} L ${right} ${mid - b} Q ${right + 7} ${mid} ${right} ${mid + b}
    L ${left} ${mid + a} Q ${left - 7} ${mid} ${left} ${mid - a} Z`;
}
