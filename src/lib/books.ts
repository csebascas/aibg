// Historical Kalshi order books (public market data), written by scripts/fetch_kalshi_books.py from Predexon.
// One file per strike market: public/data/contracts/kalshi/<market>/book.json. Prices are in cents, for YES.
// The book at time T is the newest stored snapshot at or before T. Nothing later is ever returned.

import { assertNotAfter } from "./prices";

/** One stored book. YES bids (best first) and YES asks (best first). Cents and contracts. */
export interface Book { t: number; bidPx: number[]; bidSz: number[]; askPx: number[]; askSz: number[] }
export interface BookFile { from: number; to: number; complete: boolean; snaps: Book[] }
/** A price level we could buy from: price in cents of the side we buy, size in contracts. */
export interface Level { px: number; sz: number }

/** Predexon's Kalshi book history starts here (unix s). Earlier estimates have no book. */
export const BOOK_HISTORY_START = Date.UTC(2026, 0, 8) / 1000;

type RawFile = { from: number; to: number; complete: boolean; snaps: [number, number[], number[], number[], number[]][] };

export function parseBookFile(raw: RawFile): BookFile {
  if (!raw || !Array.isArray(raw.snaps)) throw new Error("book.json: expected { snaps: [...] }");
  const snaps = raw.snaps.map(([t, bidPx, bidSz, askPx, askSz]) => ({ t, bidPx, bidSz, askPx, askSz }));
  for (let i = 1; i < snaps.length; i++) if (snaps[i].t < snaps[i - 1].t) throw new Error("book.json: snapshots out of order");
  return { from: raw.from, to: raw.to, complete: raw.complete, snaps };
}

const cache = new Map<string, Promise<BookFile | null>>();

/** null when the book has not been pulled for this market (run scripts/fetch_kalshi_books.py). */
export function loadBook(marketTicker: string): Promise<BookFile | null> {
  let p = cache.get(marketTicker);
  if (!p) {
    p = fetch(`/data/contracts/kalshi/${encodeURIComponent(marketTicker)}/book.json`)
      .then(async (r) => {
        if (!r.ok || !(r.headers.get("content-type") ?? "").includes("json")) return null;
        return parseBookFile(await r.json());
      })
      .catch(() => null);
    cache.set(marketTicker, p);
  }
  return p;
}

/** Newest snapshot at or before T (binary search), with its age in seconds. null if none. */
export function bookAt(f: BookFile, T: number): { book: Book; ageSec: number } | null {
  let lo = 0, hi = f.snaps.length - 1, best = -1;
  while (lo <= hi) { const mid = (lo + hi) >> 1; if (f.snaps[mid].t <= T) { best = mid; lo = mid + 1; } else hi = mid - 1; }
  if (best < 0) return null;
  const book = f.snaps[best];
  assertNotAfter(book.t, T, "order book");
  return { book, ageSec: T - book.t };
}

/**
 * What we could buy, cheapest first. Buying YES takes the YES asks. Buying NO at q cents is the same as
 * selling YES at 100 - q, so the NO asks are the YES bids, flipped.
 */
export function asksFor(book: Book, side: "YES" | "NO"): Level[] {
  const out: Level[] = side === "YES"
    ? book.askPx.map((px, i) => ({ px, sz: book.askSz[i] ?? 0 }))
    : book.bidPx.map((px, i) => ({ px: Math.round((100 - px) * 100) / 100, sz: book.bidSz[i] ?? 0 }));
  return out.filter((l) => l.sz > 0 && l.px > 0 && l.px < 100).sort((a, b) => a.px - b.px);
}

/** Contracts offered on both sides within `cents` of the middle: a simple "how deep is this book" number. */
export function depthNearMid(book: Book, cents = 5): number | null {
  const bb = book.bidPx[0], ba = book.askPx[0];
  if (bb === undefined || ba === undefined) return null;
  const mid = (bb + ba) / 2;
  let n = 0;
  book.bidPx.forEach((px, i) => { if (mid - px <= cents) n += book.bidSz[i] ?? 0; });
  book.askPx.forEach((px, i) => { if (px - mid <= cents) n += book.askSz[i] ?? 0; });
  return n;
}
