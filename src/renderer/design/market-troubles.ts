import type { MarketSource, MarketTrouble, MarketTroubleView } from '../../shared/market.ts';

// Which lines the market screens show about sources that gave nothing. Apart from the words (market-words.ts), so it
// can be tested without a window.

/** One line: about one source, or about all of them (`view` null) when none of them could be reached. */
export interface TroubleLine {
  source: MarketSource | 'all';
  trouble: MarketTrouble;
  view: MarketTroubleView | null;
  /** What is shown below was read before, and the line has to say so. */
  before: boolean;
}

const SOURCE_COUNT = 2;
/** Sources that were not asked at all: nothing about the connection follows from them. */
const NOT_ASKED: readonly MarketTrouble[] = ['off', 'no_contact', 'not_agreed'];

/** `shown`: something is shown below the lines. */
export function troubleLines(troubles: readonly MarketTroubleView[], shown: boolean): TroubleLine[] {
  const offline = troubles.filter((one) => one.trouble === 'offline').length;
  if (offline === SOURCE_COUNT) return [{ source: 'all', trouble: 'offline', view: null, before: shown }];
  // The only source that may be asked is out of reach: what is below cannot be from just now.
  const onlyOne = offline > 0 && offline === SOURCE_COUNT - troubles.filter((one) => NOT_ASKED.includes(one.trouble)).length;
  return troubles.map((view) => ({ source: view.source, trouble: view.trouble, view, before: shown && onlyOne && view.trouble === 'offline' }));
}
