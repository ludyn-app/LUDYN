import { USER } from './user-name.ts';
import { MARKET_FIELDS, type MarketField, type MarketGame, type MarketSource } from './market.ts';

// The footnotes under a chapter's market data, and the numbers they stand for. The chapter file is the record that
// travels: a footnote names its source, its date, its values and its address, and can be read without LUDYN. It may
// also have been changed by hand or come with somebody else's project, so what it says is checked before it is shown as
// a source. Used by core and by the window; no I/O.

export type CiteLanguage = 'zh-TW' | 'en';
/** `other`: a number the user gave a source without saying what it is. */
export type NoteField = MarketField | 'other';

export const FIELD_NAMES: Record<NoteField, Record<CiteLanguage, string>> = {
  genre: { 'zh-TW': '類型', en: 'Genre' },
  platform: { 'zh-TW': '平台', en: 'Platform' },
  developer: { 'zh-TW': '開發商', en: 'Developer' },
  publisher: { 'zh-TW': '發行商', en: 'Publisher' },
  released: { 'zh-TW': '發行日', en: 'Released' },
  mode: { 'zh-TW': '遊玩模式', en: 'Play mode' },
  price: { 'zh-TW': '定價', en: 'List price' },
  reviews: { 'zh-TW': '評價數', en: 'Reviews' },
  positive: { 'zh-TW': '好評率', en: 'Positive' },
  tags: { 'zh-TW': '標籤', en: 'Tags' },
  other: { 'zh-TW': '數字', en: 'Number' },
};
const GAME: Record<CiteLanguage, string> = { 'zh-TW': '遊戲', en: 'Game' };
/** Written into a chapter for every field without a value: never a reason, never a guess. */
export const TO_CHECK: Record<CiteLanguage, string> = { 'zh-TW': '待查', en: 'To check' };
const SOURCE_NAMES: Record<MarketSource, Record<CiteLanguage, string>> = {
  wikidata: { 'zh-TW': 'Wikidata', en: 'Wikidata' },
  cheapshark: { 'zh-TW': 'CheapShark（Steam 店）', en: 'CheapShark (Steam store)' },
};
const SOURCE_HOSTS: Record<MarketSource, string> = { wikidata: 'www.wikidata.org', cheapshark: 'www.cheapshark.com' };

// ---- text from outside inside Markdown --------------------------------------------------------

/** Every mark that could start a link, a tag, a table cell or a style is written as itself. */
export const escapeMarkdown = (text: string) =>
  text
    .replace(/[\r\n\u2028\u2029]+/g, ' ')
    .replace(/[\\|[\]<>*_`~@#$]/g, '\\$&')
    .replace(/:(?=\/\/)/g, '\\:')
    .replace(/www\./gi, (found) => `${found.slice(0, 3)}\\.`);
export const unescapeMarkdown = (text: string) => text.replace(/\\([!-/:-@[-`{-~])/g, '$1');

/**
 * Where the backslashes of Markdown's own escapes stand in one line: US\$9.99 is read as US$9.99. A backslash in
 * `code` is a character of the code, except in a table's cell, where \| is always the mark itself.
 */
export function escapesIn(line: string, cell = false): number[] {
  const found: number[] = [];
  for (const one of line.matchAll(/`[^`]+`|\\[!-/:-@[-`{-~]/g)) {
    if (!one[0].startsWith('`')) found.push(one.index);
    else if (cell) for (const mark of one[0].matchAll(/\\\|/g)) found.push(one.index + mark.index);
  }
  return found;
}

/** One line as it is read, without the backslashes of its escapes. */
export function readMarkdown(line: string): string {
  const hidden = new Set(escapesIn(line));
  return [...Array(line.length).keys()].filter((at) => !hidden.has(at)).map((at) => line[at]).join('');
}

// ---- values as text ----------------------------------------------------------------------------

export function valueText(field: MarketField, values: readonly string[], language: CiteLanguage): string {
  const zh = language === 'zh-TW';
  const one = values[0] ?? '';
  if (field === 'price') return zh ? `${one} 美元` : `US$${one}`;
  if (field === 'reviews') return `${Number(one).toLocaleString('en-US')} ${zh ? '則' : 'reviews'}`;
  if (field === 'positive') return `${one}%`;
  return values.join(zh ? '、' : ', ');
}

const two = (n: number) => String(n).padStart(2, '0');
const localDay = (iso: string) => {
  const at = new Date(iso);
  return `${at.getFullYear()}-${two(at.getMonth() + 1)}-${two(at.getDate())}`;
};
/** In this computer's own time, the way it is written into a chapter. */
export const localMinute = (iso: string) => `${localDay(iso)} ${two(new Date(iso).getHours())}:${two(new Date(iso).getMinutes())}`;

// ---- writing a footnote ------------------------------------------------------------------------

export interface CiteField {
  field: NoteField;
  text: string;
}

/** The marks that separate a footnote's parts do not stand inside a part. */
const part = (text: string) => escapeMarkdown(text.replace(/；/g, '，').replace(/;/g, ',').replace(/〈/g, '（').replace(/〉/g, '）'));
const gameAndFields = (game: string, fields: readonly CiteField[], language: CiteLanguage) =>
  `${game === '' ? '' : `〈${part(game)}〉${language === 'en' ? ' ' : ''}`}${fields.map(({ field, text }) => `${FIELD_NAMES[field][language]} ${part(text)}`).join(language === 'en' ? '; ' : '；')}`;
const address = (url: string) => `<${url.replace(/[<>\s]/g, encodeURIComponent)}>`;

export function lookedUpFootnote(input: { cite: string; source: MarketSource; readAt: string; game: string; fields: readonly CiteField[]; url: string }, language: CiteLanguage): string {
  const { cite, source, readAt, game, fields, url } = input;
  const name = SOURCE_NAMES[source][language];
  return language === 'en'
    ? `[^${cite}]: ${name}, read ${localMinute(readAt)}: ${gameAndFields(game, fields, language)}. ${address(url)}`
    : `[^${cite}]: ${name}，${localMinute(readAt)} 查到：${gameAndFields(game, fields, language)}。${address(url)}`;
}

/**
 * The line without whom it says entered the value, to compare two: the user may have been called something else when it was
 * written into the chapter.
 */
export const whoeverEntered = (line: string): string => line.replace(/^(\[\^[^\]]+\]: (?:手動填（|Entered by hand \()).*?(?=(?:）|\))[，,] ?\d{4}-\d\d-\d\d)/, '$1');

/** By the user: LUDYN's mark for their name stands in it (user-name.ts), put in where the line goes out. */
export function manualFootnote(input: { cite: string; memberName: string | null; createdAt: string; game: string; field: NoteField; value: string; url: string; place: string }, language: CiteLanguage): string {
  const { cite, memberName, createdAt, game, field, value, url, place } = input;
  const body = gameAndFields(game, [{ field, text: value }], language);
  const from = url === '' ? part(place) : `${address(url)}${place === '' ? '' : language === 'en' ? ` (${part(place)})` : `（${part(place)}）`}`;
  return language === 'en'
    ? `[^${cite}]: Entered by hand (${memberName === null ? USER : `member ${part(memberName)}`}), ${localDay(createdAt)}: ${body}. From: ${from}`
    : `[^${cite}]: 手動填（${memberName === null ? USER : `隊員${part(memberName)}`}），${localDay(createdAt)}：${body}。出處：${from}`;
}

// ---- reading a footnote --------------------------------------------------------------------------

/**
 * Whether its address may be opened. `mismatch`: the address is not the named source's, or is not a plain address
 * at all. `none`: it names no address.
 */
export type CiteTrust = 'ok' | 'not_https' | 'mismatch' | 'none';

export interface Footnote {
  cite: string;
  /** `own`: a footnote the user wrote in their own way ([^1]). */
  kind: 'looked_up' | 'manual' | 'own';
  language: CiteLanguage;
  source: MarketSource | null;
  /** The source or the person as written. */
  from: string;
  when: string;
  game: string;
  fields: CiteField[];
  url: string | null;
  host: string | null;
  place: string;
  trust: CiteTrust;
  /** The whole text as written. */
  text: string;
}

export const LUDYN_CITE = /^[mh][0-9a-hjkmnp-tv-z]{7}$/;
const DEFINITION = /^ {0,3}\[\^([^\]\s]+)\]:\s*(.*)$/;

const PATTERNS = {
  looked_up: {
    'zh-TW': /^(?<from>.+?)，(?<when>\d{4}-\d\d-\d\d \d\d:\d\d) 查到：(?:〈(?<game>[^〉]*)〉)?(?<fields>.*)。<(?<url>[^>]*)>$/,
    en: /^(?<from>.+?), read (?<when>\d{4}-\d\d-\d\d \d\d:\d\d): (?:〈(?<game>[^〉]*)〉 )?(?<fields>.*)\. <(?<url>[^>]*)>$/,
  },
  manual: {
    'zh-TW': /^手動填（(?<from>.+?)），(?<when>\d{4}-\d\d-\d\d)：(?:〈(?<game>[^〉]*)〉)?(?<fields>.*?)。出處：(?:<(?<url>[^>]*)>)?(?<place>.*)$/,
    en: /^Entered by hand \((?<from>.+?)\), (?<when>\d{4}-\d\d-\d\d): (?:〈(?<game>[^〉]*)〉 )?(?<fields>.*?)\. From: (?:<(?<url>[^>]*)>)?(?<place>.*)$/,
  },
} as const;

/** Judges an address against the source a footnote names. */
export function trustOf(kind: Footnote['kind'], source: MarketSource | null, url: string | null): { trust: CiteTrust; host: string | null } {
  if (url === null || url === '') return { trust: kind === 'looked_up' ? 'mismatch' : 'none', host: null };
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    return { trust: 'mismatch', host: null };
  }
  // eslint-disable-next-line no-control-regex
  if (parsed.username !== '' || parsed.password !== '' || /[\u0000-\u0020\u007f\\]/.test(url) || parsed.host === '') return { trust: 'mismatch', host: null };
  if (parsed.protocol !== 'https:') return { trust: 'not_https', host: parsed.host };
  if (kind === 'looked_up' && (source === null || parsed.host !== SOURCE_HOSTS[source])) return { trust: 'mismatch', host: parsed.host };
  return { trust: 'ok', host: parsed.host };
}

function readFields(text: string, language: CiteLanguage): CiteField[] {
  return text.split(language === 'en' ? '; ' : '；').flatMap((one) => {
    const found = ([...MARKET_FIELDS, 'other'] as const).find((field) => one.startsWith(`${FIELD_NAMES[field][language]} `));
    return found ? [{ field: found, text: unescapeMarkdown(one.slice(FIELD_NAMES[found][language].length + 1)) }] : [];
  });
}

export function readFootnote(line: string): Footnote | null {
  const definition = DEFINITION.exec(line.replace(/\r$/, ''));
  if (!definition) return null;
  const cite = definition[1]!;
  const text = definition[2]!.trim();
  const kind = !LUDYN_CITE.test(cite) ? 'own' : cite.startsWith('m') ? 'looked_up' : 'manual';
  const blank: Footnote = { cite, kind, language: 'zh-TW', source: null, from: '', when: '', game: '', fields: [], url: null, host: null, place: '', trust: 'none', text };
  if (kind !== 'own') {
    for (const language of ['zh-TW', 'en'] as const) {
      const found = PATTERNS[kind][language].exec(text)?.groups;
      if (!found) continue;
      const from = unescapeMarkdown(found['from']!);
      const source = kind === 'looked_up' ? ((['wikidata', 'cheapshark'] as const).find((one) => SOURCE_NAMES[one][language] === from) ?? null) : null;
      const url = found['url'] ?? null;
      const place = unescapeMarkdown((found['place'] ?? '').trim().replace(/^[（(](.*)[）)]$/, '$1'));
      return { ...blank, language, source, from, when: found['when']!, game: unescapeMarkdown(found['game'] ?? ''), fields: readFields(found['fields']!, language), url, place, ...trustOf(kind, source, url) };
    }
  }
  // Changed by hand, or the user's own: what it says is shown as it is; a looked-up one no longer names its source.
  const url = /<(https?:[^>\s]*)>/i.exec(text)?.[1] ?? /\bhttps?:\/\/[^\s<>()]+/i.exec(text)?.[0] ?? null;
  return { ...blank, url, ...(kind === 'looked_up' ? { trust: 'mismatch' as const, host: null } : trustOf(kind, null, url)) };
}

// ---- a chapter, line by line ---------------------------------------------------------------------

type LineKind = 'prose' | 'heading' | 'table' | 'rule' | 'footnote' | 'code' | 'blank';

/** What each line is. A table is a line starting with | (or a row under a header) with its rule line below the header. */
export function lineKinds(lines: readonly string[]): LineKind[] {
  const kinds: LineKind[] = [];
  let fence: string | null = null;
  let comment = false;
  lines.forEach((raw) => {
    const line = raw.replace(/\r$/, '');
    if (fence !== null) {
      kinds.push('code');
      if (line.trim().startsWith(fence) && line.trim().replace(/[`~]/g, '') === '') fence = null;
      return;
    }
    if (comment) {
      kinds.push('code');
      if (line.includes('-->')) comment = false;
      return;
    }
    const open = /^ {0,3}(`{3,}|~{3,})/.exec(line);
    if (open) {
      fence = open[1]!;
      kinds.push('code');
    } else if (/^ {0,3}<!--/.test(line)) {
      comment = !line.includes('-->');
      kinds.push('code');
    } else if (line.trim() === '') kinds.push('blank');
    else if (/^ {0,3}#{1,6}\s/.test(line)) kinds.push('heading');
    else if (DEFINITION.test(line)) kinds.push('footnote');
    else if (/^\s*\|/.test(line)) kinds.push(isRule(line) ? 'rule' : 'table');
    else kinds.push('prose');
  });
  return kinds;
}

const isRule = (line: string) => /^\s*\|?(\s*:?-{3,}:?\s*\|)*\s*:?-{3,}:?\s*\|?\s*$/.test(line);

/** The cells of a table row with where each starts in the line. A \| is not a border. */
export function cellsOf(line: string): Array<{ at: number; raw: string }> {
  const cells: Array<{ at: number; raw: string }> = [];
  let start = 0;
  for (let at = 0; at <= line.length; at += 1) {
    if (line[at] === '\\') at += 1;
    else if (at === line.length || line[at] === '|') {
      cells.push({ at: start, raw: line.slice(start, at) });
      start = at + 1;
    }
  }
  if (cells.length > 0 && cells[0]!.raw.trim() === '') cells.shift();
  if (cells.length > 0 && cells.at(-1)!.raw.trim() === '') cells.pop();
  return cells;
}

/** A Markdown table in read mode: rows of raw cells, the header first. Null when the lines are not one. */
export function tableOf(text: string): string[][] | null {
  const lines = text.split('\n');
  if (lines.length < 2 || !lines.every((line) => /^\s*\|/.test(line)) || !isRule(lines[1]!)) return null;
  return lines.filter((_, index) => index !== 1).map((line) => cellsOf(line).map((cell) => cell.raw.trim()));
}

export function footnotesOf(text: string): Map<string, Footnote> {
  const lines = text.split('\n');
  const kinds = lineKinds(lines);
  const found = new Map<string, Footnote>();
  lines.forEach((line, index) => {
    const one = kinds[index] === 'footnote' ? readFootnote(line) : null;
    if (one && !found.has(one.cite)) found.set(one.cite, one);
  });
  return found;
}

// ---- the numbers -----------------------------------------------------------------------------------

export interface Figure {
  /** Where it stands: the line of the text, and the characters in that line. */
  line: number;
  from: number;
  to: number;
  text: string;
  cites: string[];
  /** What it says by its unit or its column, when that is clear. */
  field: MarketField | null;
}

const FIGURE = /\d{4}-\d\d(?:-\d\d)?|\d[\d,]*(?:\.\d+)?%?/g;
const REF = /\[\^([^\]\s]+)\]/g;

/** Numbers in one piece of text, code, addresses, footnote marks and the given names left out. */
function figuresIn(raw: string, names: readonly string[]): Array<{ from: number; to: number; text: string }> {
  let masked = raw;
  const hide = (pattern: RegExp) => (masked = masked.replace(pattern, (found) => ' '.repeat(found.length)));
  hide(/`[^`]*`/g);
  hide(/<[^>]*>/g);
  hide(/\bhttps?:\/\/\S+/gi);
  hide(REF);
  hide(/^\s*(?:>\s*)*\d+[.)]\s/);
  for (const name of names) if (name !== '') masked = masked.split(name).join(' '.repeat(name.length));
  return [...masked.matchAll(FIGURE)].flatMap((found) => {
    const text = found[0].replace(/,+$/, '');
    const from = found.index;
    const to = from + text.length;
    // Part of a word or a name (3D, PS5, v2): not a figure.
    if (/[\p{Script=Latin}_]/u.test(masked[from - 1] ?? '') || /[\p{Script=Latin}_]/u.test(masked[to] ?? '')) return [];
    return [{ from, to, text }];
  });
}

/** The footnotes after a number in the same cell or sentence. */
function citesAfter(raw: string, to: number, cell: boolean): string[] {
  const rest = raw.slice(to);
  const end = cell ? rest.length : (/[。！？!?]|\.(?=\s|$)/.exec(rest)?.index ?? rest.length);
  // "…美元。[^m…]": a mark right after the full stop still belongs to the sentence.
  const tail = /^[。！？!?.]?(?:\s*\[\^[^\]\s]+\])*/.exec(rest.slice(end))?.[0] ?? '';
  return [...(rest.slice(0, end) + tail).matchAll(REF)].map((found) => found[1]!);
}

function fieldBy(text: string, after: string, before: string, header: string | null): MarketField | null {
  if (header !== null) {
    const found = MARKET_FIELDS.find((field) => Object.values(FIELD_NAMES[field]).some((name) => name.toLowerCase() === header.toLowerCase()));
    if (found) return found;
  }
  if (text.endsWith('%')) return 'positive';
  if (/^\d{4}-\d\d/.test(text)) return 'released';
  if (/^\s*美元/.test(after) || /US\$$/.test(before)) return 'price';
  if (/^\s*(則|reviews?\b)/.test(after)) return 'reviews';
  return null;
}

/** Every number a market chapter has in its text and tables (some do not count, below). */
export function figuresOf(text: string): Figure[] {
  const lines = text.split('\n').map((line) => line.replace(/\r$/, ''));
  const kinds = lineKinds(lines);
  const names = [...footnotesOf(text).values()].map((one) => one.game).filter((name) => name !== '').flatMap((name) => [escapeMarkdown(name), name]).sort((a, b) => b.length - a.length);
  const figures: Figure[] = [];
  let header: string[] = [];
  lines.forEach((line, index) => {
    if (kinds[index] === 'prose') {
      for (const one of figuresIn(line, names)) figures.push({ line: index, ...one, cites: citesAfter(line, one.to, false), field: fieldBy(one.text, line.slice(one.to), line.slice(0, one.from), null) });
    } else if (kinds[index] === 'table') {
      const cells = cellsOf(line);
      if (kinds[index - 1] !== 'table' && kinds[index - 1] !== 'rule') {
        header = cells.map((cell) => unescapeMarkdown(cell.raw.trim()));
        if (kinds[index + 1] === 'rule') return;
      }
      cells.forEach((cell, column) => {
        if (column === 0) return;
        for (const one of figuresIn(cell.raw, names)) figures.push({ line: index, from: cell.at + one.from, to: cell.at + one.to, text: one.text, cites: citesAfter(cell.raw, one.to, true), field: fieldBy(one.text, cell.raw.slice(one.to), cell.raw.slice(0, one.from), header[column] ?? null) });
      });
    }
  });
  return figures;
}

const plain = (figure: string) => (/^\d{4}-\d\d/.test(figure) ? figure : String(Number(figure.replace(/[,%]/g, ''))));
/** Whether a number is one of the numbers these values say. */
export const saysFigure = (fields: readonly CiteField[], figure: string): boolean => fields.some(({ text }) => [...text.matchAll(FIGURE)].some((found) => plain(found[0].replace(/,+$/, '')) === plain(figure)));

export type FigureState = { state: 'ok' } | { state: 'bare' } | { state: 'unknown' } | { state: 'differs'; was: string };

/** A number against its footnote: no footnote, a footnote that is not there, or another value than it says. */
export function judgeFigure(figure: Figure, fieldsOf: (cite: string) => readonly CiteField[] | 'own' | null): FigureState {
  if (figure.cites.length === 0) return { state: 'bare' };
  const known = figure.cites.map(fieldsOf);
  if (known.includes('own')) return { state: 'ok' };
  const fields = known.filter((one): one is readonly CiteField[] => Array.isArray(one)).flat();
  if (fields.length === 0) return { state: 'unknown' };
  // A price is compared with the price, not with the review count the same footnote gives.
  const same = fields.filter((one) => one.field === figure.field);
  const meant = same.length > 0 ? same : fields;
  return saysFigure(meant, figure.text) ? { state: 'ok' } : { state: 'differs', was: meant.map((one) => one.text).join('；') };
}
export const fieldsIn = (footnotes: ReadonlyMap<string, Footnote>) => (cite: string) => {
  const one = footnotes.get(cite);
  return one ? (one.kind === 'own' ? ('own' as const) : one.fields) : null;
};

// ---- what is put into a chapter --------------------------------------------------------------------

/** A value the user (or a member) registered by hand for one field of one game. */
export interface ManualValue {
  cite: string;
  key: string;
  field: NoteField;
  value: string;
  footnote: string;
}

const COLUMNS: readonly MarketField[] = ['genre', 'platform', 'released', 'price', 'reviews', 'tags'];

/** The games as a table with a footnote per read, and the footnotes under it. */
export function marketTable(games: readonly MarketGame[], manual: readonly ManualValue[], language: CiteLanguage): string {
  const footnotes: string[] = [];
  const rows = games.map((game) => {
    const cells = COLUMNS.map((field) => {
      const own = manual.find((one) => one.key === game.key && one.field === field);
      if (own) {
        footnotes.push(own.footnote);
        return `${escapeMarkdown(own.value)}[^${own.cite}]`;
      }
      const fact = game.facts.find((one) => one.field === field);
      return fact?.state === 'value' && fact.cite !== null ? `${escapeMarkdown(valueText(field, fact.values, language))}[^${fact.cite}]` : TO_CHECK[language];
    });
    footnotes.push(...game.reads.flatMap((read) => (cells.some((cell) => cell.includes(`[^${read.cite}]`)) ? [readFootnoteOf(game, read.cite, language)!] : [])));
    return [escapeMarkdown(game.name), ...cells];
  });
  const header = [GAME[language], ...COLUMNS.map((field) => FIELD_NAMES[field][language])];
  const line = (cells: readonly string[]) => `| ${cells.join(' | ')} |`;
  return [line(header), `|${header.map(() => '---').join('|')}|`, ...rows.map(line), ...(footnotes.length > 0 ? ['', ...footnotes] : [])].join('\n');
}

/** The footnote of one read of a game, with every value it found. */
export function readFootnoteOf(game: MarketGame, cite: string, language: CiteLanguage): string | null {
  const read = game.reads.find((one) => one.cite === cite);
  if (!read) return null;
  const fields = MARKET_FIELDS.flatMap((field) => game.facts.filter((fact) => fact.field === field && fact.cite === cite && fact.state === 'value')).map((fact) => ({ field: fact.field, text: valueText(fact.field, fact.values, language) }));
  return lookedUpFootnote({ cite, source: read.source, readAt: read.readAt, game: game.name, fields, url: read.url }, language);
}

// ---- looking a table up again ------------------------------------------------------------------------

export interface Renewal {
  cite: string;
  field: MarketField;
  game: string;
  from: string;
  to: string;
  newCite: string;
  footnote: string;
}

/** What a new read changes about the values standing in the text with an older footnote. */
export function renewalsOf(text: string, cite: string, game: MarketGame): Renewal[] {
  const old = footnotesOf(text).get(cite);
  if (!old || old.kind !== 'looked_up') return [];
  return old.fields.flatMap(({ field, text: from }) => {
    const fact = game.facts.find((one) => one.field === field);
    if (field === 'other' || !fact || fact.state !== 'value' || fact.cite === null || fact.cite === cite) return [];
    if (!text.includes(`${escapeMarkdown(from)}[^${cite}]`)) return [];
    return [{ cite, field, game: game.name, from, to: valueText(field, fact.values, old.language), newCite: fact.cite, footnote: readFootnoteOf(game, fact.cite, old.language)! }];
  });
}

/** Puts the chosen new values in: the value, its mark, and the new footnote after the old one (gone once unused). */
export function applyRenewals(text: string, chosen: readonly Renewal[]): string {
  let next = text;
  for (const one of chosen) next = next.split(`${escapeMarkdown(one.from)}[^${one.cite}]`).join(`${escapeMarkdown(one.to)}[^${one.newCite}]`);
  const lines = next.split('\n');
  for (const cite of new Set(chosen.map((one) => one.cite))) {
    const at = lines.findIndex((line) => line.startsWith(`[^${cite}]:`));
    if (at < 0) continue;
    const added = [...new Set(chosen.filter((one) => one.cite === cite).map((one) => one.footnote))].filter((line) => !lines.some((other) => other.startsWith(line.slice(0, line.indexOf(':') + 1))));
    const used = lines.some((line, index) => index !== at && line.includes(`[^${cite}]`));
    lines.splice(at, used ? 0 : 1, ...(used ? [lines[at]!, ...added] : added));
    if (used) lines.splice(at + 1 + added.length, 1);
  }
  return lines.join('\n');
}

/** Gives a number without a source its footnote. */
export function giveSource(text: string, figure: Figure, footnote: string): string {
  const lines = text.split('\n');
  const line = lines[figure.line];
  if (line === undefined || line.slice(figure.from, figure.to) !== figure.text) return text;
  const cite = footnote.slice(0, footnote.indexOf(':'));
  // After its unit, so it reads "24.99 美元[^…]".
  const unit = /^(?:\s*(?:美元|則|reviews?\b))?/.exec(line.slice(figure.to))![0];
  const at = figure.to + unit.length;
  lines[figure.line] = line.slice(0, at) + cite + line.slice(at);
  return `${lines.join('\n').replace(/\n*$/, '')}\n\n${footnote}\n`;
}
