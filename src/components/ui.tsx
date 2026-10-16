import { ReactNode } from "react";
import { SortKey, nextSort } from "../lib/sort";
import { Depth, TopOfBook } from "../data/sources";

export function Dots({ value, max = 3, label }: { value: number; max?: number; label: string }) {
  return (
    <span className="dots" role="img" aria-label={`${label}: ${value} of ${max}`} title={`${value} / ${max}`}>
      {Array.from({ length: max }, (_, i) => {
        const cls = value >= i + 1 ? "on" : value > i ? "half" : "";
        return <i key={i} className={cls} />;
      })}
    </span>
  );
}

/** Yes / no / partial with an icon AND a word, so meaning never rides on color alone. */
export function Flag({ state, text }: { state: "yes" | "no" | "part"; text?: string }) {
  const icon = state === "yes" ? "✓" : state === "no" ? "–" : "◐";
  const word = text ?? (state === "yes" ? "Yes" : state === "no" ? "No" : "Partial");
  return (
    <span className={state}>
      <span className="state-icon" aria-hidden>
        {icon}
      </span>
      {word}
    </span>
  );
}

export function bookFlag(v: TopOfBook | Depth) {
  switch (v) {
    case "minute":
      return <Flag state="yes" text="1 min" />;
    case "sub-minute":
      return <Flag state="yes" text="Sub-min" />;
    case "full-L2":
      return <Flag state="yes" text="Full L2" />;
    case "hourly":
    case "hourly-L2":
      return <Flag state="part" text="Hourly" />;
    case "live-only":
      return <Flag state="no" text="Live only" />;
    case "unknown":
      return <Flag state="part" text="Unclear" />;
    default:
      return <Flag state="no" text="None" />;
  }
}

export function SortTh<K extends string>({
  k,
  sort,
  setSort,
  children,
  num,
  defaultDir = "desc",
  title,
}: {
  k: K;
  sort: SortKey<K>[];
  setSort: (s: SortKey<K>[]) => void;
  children: ReactNode;
  num?: boolean;
  defaultDir?: "asc" | "desc";
  title?: string;
}) {
  const i = sort.findIndex((s) => s.key === k);
  const active = i >= 0 ? sort[i] : null;
  return (
    <th
      className={`sortable${num ? " num" : ""}`}
      title={title ?? "Click to sort, shift-click to add a tie-breaker"}
      aria-sort={active ? (active.dir === "asc" ? "ascending" : "descending") : "none"}
      onClick={(e) => setSort(nextSort(sort, k, e.shiftKey, defaultDir))}
    >
      {children}
      {active && (
        <>
          <span className="arrow">{active.dir === "asc" ? "▲" : "▼"}</span>
          {sort.length > 1 && <span className="rank">{i + 1}</span>}
        </>
      )}
    </th>
  );
}

export function Seg<T extends string>({
  value,
  options,
  onChange,
  label,
}: {
  value: T;
  options: { value: T; label: string }[];
  onChange: (v: T) => void;
  label: string;
}) {
  return (
    <div className="seg" role="group" aria-label={label}>
      {options.map((o) => (
        <button key={o.value} aria-pressed={value === o.value} onClick={() => onChange(o.value)}>
          {o.label}
        </button>
      ))}
    </div>
  );
}
