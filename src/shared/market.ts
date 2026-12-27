// What the window and core say to each other about public data on released games.

export const MARKET_SOURCES = ['wikidata', 'cheapshark'] as const;
export type MarketSource = (typeof MARKET_SOURCES)[number];

/** The facts LUDYN can read, in the order they are shown. `tags` has no source that may be asked by a program. */
export const MARKET_FIELDS = ['genre', 'platform', 'developer', 'publisher', 'released', 'mode', 'price', 'reviews', 'positive', 'tags'] as const;
export type MarketField = (typeof MARKET_FIELDS)[number];

/**
 * Why a source gave nothing. `off`: the source is switched off in this build. `no_contact`: the user has not filled in
 * a contact (Settings, market.contact), so nothing goes outside. `not_agreed`: the user has not been told yet what is
 * sent. `hourly`: LUDYN's own limit, not the source's. `quest_limit`: a member's limit on one quest.
 */
export type MarketTrouble = 'offline' | 'timeout' | 'blocked' | 'slow_down' | 'busy' | 'format_changed' | 'off' | 'no_contact' | 'not_agreed' | 'hourly' | 'quest_limit';

export interface MarketTroubleView {
  source: MarketSource;
  trouble: MarketTrouble;
  /** slow_down and hourly: when it may be asked again (ISO). */
  until?: string;
}

export interface MarketSourceView {
  source: MarketSource;
  state: 'on' | 'off' | 'no_contact';
  /** The source asked LUDYN to wait until then (ISO). */
  pausedUntil?: string;
}

export interface MarketState {
  sources: MarketSourceView[];
  /** The user has read what is sent outside. */
  agreed: boolean;
}

/** One game a search found. `key` is `Q123` (Wikidata) or `steam:123` (a game only CheapShark knows). */
export interface MarketCandidate {
  key: string;
  name: string;
  note: string;
  source: MarketSource;
  /** Read before on this computer. */
  known: boolean;
}

export interface MarketSearchResult {
  candidates: MarketCandidate[];
  /** True when the answer is what this computer already had: nothing went outside. */
  local: boolean;
  troubles: MarketTroubleView[];
}

export interface MarketFact {
  field: MarketField;
  /** `missing`: the source was read and has no such value. `to_check`: it could not be read, or no source may be asked. */
  state: 'value' | 'missing' | 'to_check';
  /** The values as text, in the language asked for: names for lists, "2018-08-07", "24.99", "12345", "91". */
  values: string[];
  source: MarketSource | null;
  /** The source's own field name and text. */
  raw: { field: string; value: string } | null;
  /** The footnote of the read it comes from, and when that was. */
  cite: string | null;
  readAt: string | null;
}

export interface MarketRead {
  cite: string;
  source: MarketSource;
  readAt: string;
  url: string;
  /** Older than the source's freshness. */
  old: boolean;
}

/** What this computer knows behind a footnote (the source card). `key`: the game, to look it up again. */
export type MarketCite =
  | { known: false }
  | { known: true; kind: 'looked_up'; key: string; game: string; source: MarketSource; readAt: string; url: string; old: boolean; memberName: string | null; values: Array<{ field: MarketField; values: string[]; raw: { field: string; value: string } }> }
  | { known: true; kind: 'manual'; game: string; field: MarketField | 'other'; value: string; url: string; place: string; memberName: string | null; createdAt: string; seenAt: string | null };

/** A number registered by hand, as the window gets it back. */
export interface MarketNote {
  cite: string;
  game: string;
  field: MarketField | 'other';
  value: string;
  url: string;
  place: string;
  memberName: string | null;
  createdAt: string;
}

export interface MarketGame {
  key: string;
  name: string;
  facts: MarketFact[];
  reads: MarketRead[];
  troubles: MarketTroubleView[];
  /** Wikidata gives no Steam number: the games of that name CheapShark has, for the user to choose from. */
  steamChoices: Array<{ steamAppId: string; name: string }> | null;
}
