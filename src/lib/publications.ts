import { publicationSkipReason, type Publication, type StrikeLeg } from "./backtest";
import { loadBook } from "./books";
import { loadMeta } from "./contracts";
import { etWallToUnix } from "./ingest";
import { strikeFor, type IndexRow } from "./matchIndex";
import type { PipelineResult } from "./pipeline";

async function loadLegs(event: IndexRow): Promise<StrikeLeg[]> {
  const legs = await Promise.all(event.r2Paths.map(async (path, i) => {
    const marketTicker = path.split("/").pop()!;
    const meta = await loadMeta("kalshi", marketTicker).catch(() => null);
    const strike = strikeFor(event, meta?.strike, i);
    if (typeof strike !== "number" || !Number.isFinite(strike)) return null;
    const outcome = meta?.outcome === "yes" || meta?.outcome === "no" ? meta.outcome : null;
    return { marketTicker, strike, outcome, book: await loadBook(marketTicker) };
  }));
  return legs.filter((leg): leg is StrikeLeg => leg !== null).sort((a, b) => a.strike - b.strike);
}

/** A date-only estimate trades at the latest time on its date (11:59 p.m. New York), so it can never act before M Science
 * could have published. Null if the date does not parse. */
function endOfEtDay(date: string): number | null {
  const m = date.match(/^(\d{4})-(\d{2})-(\d{2})$/);
  return m ? etWallToUnix(+m[1], +m[2], +m[3], 23, 59, 0) : null;
}

/** Every linked estimate after manual exclusions. Only eligible estimates need public market assets. */
export async function loadPublications(res: Pick<PipelineResult, "selection">, excluded: ReadonlySet<string>): Promise<Publication[]> {
  const legsByEvent = new Map<string, StrikeLeg[]>();
  const publications: Publication[] = [];
  for (const { row, event } of res.selection.matched) {
    if (excluded.has(row.matchKey)) continue;
    const pub: Publication = {
      line: row.line, key: row.matchKey, display: row.keyDisplay, eventTicker: event.eventTicker,
      date: row.estimateDate, T: row.dateOnly ? endOfEtDay(row.estimateDate) : row.estimateTs, timeAssumed: row.dateOnly,
      sourceTimeReliable: row.sourceTimeReliable !== false,
      M: row.M, A: row.A, reportTs: event.reportTs ?? null, strikeType: event.strikeType, settleTs: event.settlementTs, legs: [],
    };
    if (publicationSkipReason(pub) === null) {
      let legs = legsByEvent.get(event.eventTicker);
      if (!legs) {
        legs = await loadLegs(event);
        legsByEvent.set(event.eventTicker, legs);
      }
      pub.legs = legs;
    }
    publications.push(pub);
  }
  return publications;
}
