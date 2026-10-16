// Multi-column sort: click a header to sort by it, shift-click to add it as a
// tie-breaker. Nulls always sort last regardless of direction.

export type Dir = "asc" | "desc";
export interface SortKey<K extends string = string> {
  key: K;
  dir: Dir;
}

export type Accessor<T> = (row: T) => string | number | boolean | null | undefined;

export function multiSort<T, K extends string>(
  rows: T[],
  keys: SortKey<K>[],
  accessors: Record<K, Accessor<T>>,
): T[] {
  if (keys.length === 0) return rows;
  return [...rows].sort((a, b) => {
    for (const { key, dir } of keys) {
      const va = accessors[key](a);
      const vb = accessors[key](b);
      const an = va === null || va === undefined;
      const bn = vb === null || vb === undefined;
      if (an && bn) continue;
      if (an) return 1;
      if (bn) return -1;
      let c: number;
      if (typeof va === "string" && typeof vb === "string") c = va.localeCompare(vb);
      else c = Number(va) - Number(vb);
      if (c !== 0) return dir === "asc" ? c : -c;
    }
    return 0;
  });
}

/** Header click handler logic. Returns the new sort list. */
export function nextSort<K extends string>(
  current: SortKey<K>[],
  key: K,
  additive: boolean,
  defaultDir: Dir = "desc",
): SortKey<K>[] {
  const i = current.findIndex((s) => s.key === key);
  if (!additive) {
    if (i === 0 && current.length === 1) {
      // toggle, then clear on third click
      return current[0].dir === defaultDir
        ? [{ key, dir: defaultDir === "asc" ? "desc" : "asc" }]
        : [];
    }
    return [{ key, dir: defaultDir }];
  }
  if (i === -1) return [...current, { key, dir: defaultDir }];
  const flipped: Dir = current[i].dir === "asc" ? "desc" : "asc";
  if (current[i].dir !== defaultDir) return current.filter((_, j) => j !== i);
  return current.map((s, j) => (j === i ? { ...s, dir: flipped } : s));
}

export function fmtUsd(n: number, digits = 0): string {
  return n.toLocaleString("en-US", { style: "currency", currency: "USD", maximumFractionDigits: digits });
}

export function fmtCompactUsd(n: number): string {
  if (n >= 1_000_000) return `$${(n / 1_000_000).toFixed(1)}M`;
  if (n >= 1_000) return `$${(n / 1_000).toFixed(n >= 10_000 ? 0 : 1)}k`;
  return `$${n.toFixed(0)}`;
}
