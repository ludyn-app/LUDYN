import type { MarketField, MarketSource } from '../../shared/market.ts';

// The two sources and how their answers are read. Everything here is pure: what is asked, and what an answer says.
// An answer whose shape is not the documented one is FormatChanged: nothing of it is kept. Text from outside is
// cleaned before it goes anywhere.

/**
 * CheapShark stays off in what is shipped until it has answered whether LUDYN may use it. Only the product owner's word
 * turns this on.
 */
export const CHEAPSHARK_ON: boolean = false;

export const FRESH_MS: Record<MarketSource, number> = { wikidata: 30 * 86_400_000, cheapshark: 86_400_000 };
export const GAMES_PER_PICK = 5;
export const NAME_MAX = 200;
const CANDIDATES = 10;
const IDS_PER_REQUEST = 50;

export interface Ask {
  path: string;
  query: Record<string, string>;
}

/** The answer does not look like the documented one. `where`: the field only, for the diagnostics. */
export class FormatChanged extends Error {
  readonly where: string;
  constructor(where: string) {
    super(`unexpected ${where}`);
    this.where = where;
  }
}

/** One value as read: the text shown, its English when the source has one, and the source's own text. */
export interface ReadValue {
  value: string;
  valueEn?: string;
  raw: string;
}
export interface ReadField {
  field: MarketField;
  rawField: string;
  /** Empty: the source has no such value. */
  values: ReadValue[];
}

// ---- text from outside ------------------------------------------------------------------------

/** Outside text on one line: no control or direction characters, at most 200 characters. */
export function cleanText(text: unknown, max = NAME_MAX): string {
  if (typeof text !== 'string') return '';
  const line = text.replace(/[\p{Cc}\p{Cf}\u2028\u2029]/gu, ' ').replace(/\s+/g, ' ').trim();
  return [...line].slice(0, max).join('').trim();
}

const isObject = (value: unknown): value is Record<string, unknown> => value !== null && typeof value === 'object' && !Array.isArray(value);
const object = (value: unknown, where: string) => {
  if (!isObject(value)) throw new FormatChanged(where);
  return value;
};

// ---- Wikidata -----------------------------------------------------------------------------------

export const isWikidataId = (text: unknown): text is string => typeof text === 'string' && /^Q[1-9]\d{0,11}$/.test(text);

/** The properties read, per field. Steam's own number ties a game to CheapShark. */
const ITEM_FIELDS = [
  ['genre', 'P136'],
  ['platform', 'P400'],
  ['developer', 'P178'],
  ['publisher', 'P123'],
  ['mode', 'P404'],
] as const satisfies ReadonlyArray<readonly [MarketField, string]>;
export const WIKIDATA_FIELDS: readonly MarketField[] = ['genre', 'platform', 'developer', 'publisher', 'released', 'mode'];
const LANGUAGES = 'zh-tw|zh-hant|zh|en';

const api = (query: Record<string, string>): Ask => ({ path: '/w/api.php', query: { ...query, format: 'json', formatversion: '2', maxlag: '5' } });

/** Only video games with these words. The search's own marks are taken out of the title. */
export const askSearch = (title: string): Ask =>
  api({ action: 'query', list: 'search', srsearch: `${title.replace(/["|!~*?\\:]/g, ' ').replace(/(^|\s)-+/g, ' ').replace(/\s+/g, ' ').trim()} haswbstatement:P31=Q7889`, srlimit: String(CANDIDATES), srprop: '' });

export function readSearch(json: unknown): string[] {
  const list = object(object(json, 'answer')['query'], 'query')['search'];
  if (!Array.isArray(list)) throw new FormatChanged('query.search');
  return list.map((one) => {
    const title = object(one, 'query.search')['title'];
    if (!isWikidataId(title)) throw new FormatChanged('query.search.title');
    return title;
  });
}

/** Names (and descriptions) of these numbers, at most 50 at once. */
export const askNames = (ids: readonly string[]): Ask[] => {
  const asks: Ask[] = [];
  for (let at = 0; at < ids.length; at += IDS_PER_REQUEST) asks.push(api({ action: 'wbgetentities', ids: ids.slice(at, at + IDS_PER_REQUEST).join('|'), props: 'labels|descriptions', languages: LANGUAGES }));
  return asks;
};

export interface Names {
  name: string;
  nameEn: string | null;
  note: string;
  noteEn: string | null;
}

function inLanguages(value: unknown, where: string): { text: string; en: string | null } {
  // Wikidata writes an empty map as [].
  if (value === undefined || (Array.isArray(value) && value.length === 0)) return { text: '', en: null };
  const map = object(value, where);
  const at = (language: string) => {
    if (map[language] === undefined) return '';
    const text = object(map[language], where)['value'];
    if (typeof text !== 'string') throw new FormatChanged(where);
    return cleanText(text);
  };
  const en = at('en');
  return { text: at('zh-tw') || at('zh-hant') || at('zh') || en, en: en || null };
}

function entities(json: unknown): Record<string, unknown> {
  return object(object(json, 'answer')['entities'], 'entities');
}

export function readNames(json: unknown): Map<string, Names> {
  const names = new Map<string, Names>();
  for (const [id, raw] of Object.entries(entities(json))) {
    const one = object(raw, 'entities');
    if ('missing' in one || !isWikidataId(id)) continue;
    const label = inLanguages(one['labels'], 'labels');
    const note = inLanguages(one['descriptions'], 'descriptions');
    names.set(id, { name: label.text || id, nameEn: label.en, note: note.text, noteEn: note.en });
  }
  return names;
}

/** One game with its statements: one per request, because a well-known game's page alone is hundreds of KB. */
export const askGame = (id: string): Ask => api({ action: 'wbgetentities', ids: id, props: 'info|labels|claims', languages: LANGUAGES });

export interface WikidataGame {
  id: string;
  name: string;
  nameEn: string | null;
  revision: string;
  steamAppId: string | null;
  /** The numbers of genres, platforms and so on: their names are asked apart. */
  items: Array<{ field: MarketField; rawField: string; ids: string[] }>;
  released: ReadField;
}

/** The statements of a property that count: deprecated ones and "unknown value" do not. */
function statements(claims: Record<string, unknown>, property: string, type: string): unknown[] {
  const list = claims[property];
  if (list === undefined) return [];
  if (!Array.isArray(list)) throw new FormatChanged(`claims.${property}`);
  const values: unknown[] = [];
  for (const raw of list) {
    const one = object(raw, `claims.${property}`);
    const snak = object(one['mainsnak'], `claims.${property}.mainsnak`);
    if (one['rank'] === 'deprecated' || snak['snaktype'] !== 'value') continue;
    const data = object(snak['datavalue'], `claims.${property}.datavalue`);
    if (data['type'] !== type) throw new FormatChanged(`claims.${property}.datavalue.type`);
    values.push(data['value']);
  }
  return values;
}

/** "+2018-08-07T00:00:00Z" with its precision (9 year, 10 month, 11 day) as "2018", "2018-08" or "2018-08-07". */
function dateOf(value: unknown): { text: string; raw: string } | null {
  const { time, precision } = object(value, 'claims.P577.value');
  if (typeof time !== 'string' || typeof precision !== 'number') throw new FormatChanged('claims.P577.value');
  const match = /^\+(\d{4})-(\d{2})-(\d{2})T/.exec(time);
  if (!match) throw new FormatChanged('claims.P577.time');
  const [, year, month, day] = match;
  const text = precision === 9 ? year! : precision === 10 ? `${year}-${month}` : precision === 11 ? `${year}-${month}-${day}` : null;
  return text === null ? null : { text, raw: time };
}

export function readGame(json: unknown, id: string): WikidataGame | null {
  const raw = entities(json)[id];
  // A merged page answers under its new number: not the one asked for, so it is "not found" here.
  if (raw === undefined) return null;
  const one = object(raw, 'entities');
  if ('missing' in one) return null;
  if (typeof one['lastrevid'] !== 'number') throw new FormatChanged('lastrevid');
  const claims = Array.isArray(one['claims']) && one['claims'].length === 0 ? {} : object(one['claims'], 'claims');
  const label = inLanguages(one['labels'], 'labels');
  const items = ITEM_FIELDS.map(([field, property]) => ({
    field,
    rawField: property,
    ids: [...new Set(statements(claims, property, 'wikibase-entityid').map((value) => object(value, `claims.${property}.value`)['id']).map((item) => {
      if (!isWikidataId(item)) throw new FormatChanged(`claims.${property}.id`);
      return item;
    }))],
  }));
  // Several dates (stores, countries): the earliest first, the others kept for the source card.
  const dates = statements(claims, 'P577', 'time').map(dateOf).filter((date) => date !== null).sort((a, b) => a.text.localeCompare(b.text));
  const steam = statements(claims, 'P1733', 'string').find(isSteamId);
  return {
    id,
    name: label.text || id,
    nameEn: label.en,
    revision: String(one['lastrevid']),
    steamAppId: steam ?? null,
    items,
    released: { field: 'released', rawField: 'P577', values: dates.filter((date, at) => dates.findIndex((other) => other.text === date.text) === at).map((date) => ({ value: date.text, raw: date.raw })) },
  };
}

/** The page as it was when it was read. */
export const wikidataUrl = (id: string, revision: string) => `https://www.wikidata.org/w/index.php?title=${id}&oldid=${encodeURIComponent(revision)}`;

// ---- CheapShark --------------------------------------------------------------------------------

export const isSteamId = (text: unknown): text is string => typeof text === 'string' && /^[1-9]\d{0,9}$/.test(text);
export const CHEAPSHARK_FIELDS: readonly MarketField[] = ['price', 'reviews', 'positive'];
/** CheapShark's number for the Steam store. */
const STEAM_STORE = '1';

export const askDeals = (steamIds: readonly string[]): Ask => ({ path: '/api/1.0/deals', query: { storeID: STEAM_STORE, steamAppID: steamIds.join(',') } });
export const askTitles = (title: string): Ask => ({ path: '/api/1.0/games', query: { title, limit: String(CANDIDATES) } });

export interface SharkGame {
  steamAppId: string;
  name: string;
  url: string;
  fields: ReadField[];
}

/** Only through CheapShark's own link (its one condition). The number may come already encoded. */
function dealUrl(dealId: unknown): string {
  if (typeof dealId !== 'string' || dealId === '' || dealId.length > 300) throw new FormatChanged('dealID');
  const encoded = /%[0-9a-f]{2}/i.test(dealId) && /^[\w.~%-]+$/.test(dealId) ? dealId : encodeURIComponent(dealId);
  return `https://www.cheapshark.com/redirect?dealID=${encoded}`;
}

/**
 * A number the source writes as text. Zero is taken as "no value": the answer does not say whether it means "none" or
 * "not known".
 */
function numberField(item: Record<string, unknown>, field: MarketField, rawField: string, pattern: RegExp): ReadField {
  const raw = item[rawField];
  if (raw === undefined || raw === null || raw === '') return { field, rawField, values: [] };
  if (typeof raw !== 'string' && typeof raw !== 'number') throw new FormatChanged(rawField);
  const text = String(raw);
  if (!pattern.test(text)) throw new FormatChanged(rawField);
  return { field, rawField, values: Number(text) === 0 ? [] : [{ value: text, raw: text }] };
}

export function readDeals(json: unknown, names: ReadonlyMap<string, string> = new Map()): Map<string, SharkGame> {
  if (!Array.isArray(json)) throw new FormatChanged('answer');
  const games = new Map<string, SharkGame>();
  for (const raw of json) {
    const item = object(raw, 'deal');
    const steamAppId = item['steamAppID'];
    if (String(item['storeID']) !== STEAM_STORE || !isSteamId(steamAppId)) continue;
    const name = cleanText(item['title']);
    // Steam may sell several things under one number: the one with the game's own name, or else the first.
    const own = names.get(steamAppId);
    if (games.has(steamAppId) && (own === undefined || name.toLowerCase() !== own.toLowerCase())) continue;
    if (typeof item['normalPrice'] !== 'string') throw new FormatChanged('normalPrice');
    games.set(steamAppId, {
      steamAppId,
      name: name || steamAppId,
      url: dealUrl(item['dealID']),
      fields: [
        numberField(item, 'price', 'normalPrice', /^\d{1,6}(\.\d{1,2})?$/),
        numberField(item, 'reviews', 'steamRatingCount', /^\d{1,10}$/),
        numberField(item, 'positive', 'steamRatingPercent', /^\d{1,3}$/),
      ],
    });
  }
  return games;
}

/** The games CheapShark has under a title; only those with a Steam number are of use here. */
export function readTitles(json: unknown): Array<{ steamAppId: string; name: string }> {
  if (!Array.isArray(json)) throw new FormatChanged('answer');
  const found = new Map<string, string>();
  for (const raw of json) {
    const item = object(raw, 'game');
    const id = item['steamAppID'];
    if (id === null || id === undefined) continue;
    if (!isSteamId(id) || typeof item['external'] !== 'string') throw new FormatChanged('steamAppID');
    if (!found.has(id)) found.set(id, cleanText(item['external']) || id);
  }
  return [...found].map(([steamAppId, name]) => ({ steamAppId, name }));
}
