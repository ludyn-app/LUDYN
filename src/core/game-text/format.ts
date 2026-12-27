import { EXPORT_FORMATS, languageCodeOk, VARIABLE_STYLES, variableStylesIn, type FileProblem, type TextExport, type VariableStyle } from '../../shared/game-text.ts';

// The files of a project's game text: one flat JSON for each language, the notes, the settings, and
// based-on/<language>.json, which keeps the source each translation was made from. The user, a member or git may have
// written any of them, so a file LUDYN cannot read whole is named with its line and never written over.

/** The folder in the project, and the names in it. */
export const TEXT_FOLDER = 'game-text';
export const SETTINGS_FILE = 'game-text.json';
export const NOTES_FILE = 'notes.json';
export const RECORDS_FOLDER = 'based-on';
/** The largest file read: far past any game's text, small enough to hold in memory. */
export const FILE_MAX_BYTES = 20 * 1024 * 1024;

export type Read<T> = { state: 'ok'; data: T } | { state: 'missing' } | { state: 'bad'; problem: Omit<FileProblem, 'file'> };

export interface TextRecord {
  /** The source the translation was made from, whole. */
  from: string;
  /** The translation's fingerprint then. */
  text: string;
  /** Why a break is meant; counts only while the fingerprint holds. */
  meant?: string;
}
export interface TextNote {
  note?: string;
  max?: number;
  maxBy?: Record<string, number>;
}
export interface TextSettings {
  source: string;
  languages: string[];
  variables: VariableStyle[];
  exports: TextExport[];
}

const isObject = (value: unknown): value is Record<string, unknown> => value !== null && typeof value === 'object' && !Array.isArray(value);
const bad = (code: FileProblem['code'], line: number | null, key?: string): { state: 'bad'; problem: Omit<FileProblem, 'file'> } => ({ state: 'bad', problem: { code, line, ...(key === undefined ? {} : { key }) } });
const lineAt = (text: string, at: number) => text.slice(0, at).split('\n').length;

// ---- bytes to text ----

/** The bytes as text: UTF-8 (a BOM is dropped) or UTF-16 with a BOM. Null when they are neither. */
export function decode(bytes: Uint8Array, encoding?: string): string | null {
  const known = encoding ?? (bytes[0] === 0xff && bytes[1] === 0xfe ? 'utf-16le' : bytes[0] === 0xfe && bytes[1] === 0xff ? 'utf-16be' : 'utf-8');
  try {
    return new TextDecoder(known, { fatal: true }).decode(bytes);
  } catch {
    return null;
  }
}

// ---- reading ----

const CONFLICT = /^(?:<<<<<<<|>>>>>>>|\|\|\|\|\|\|\|)(?: |\r?$)|^=======\r?$/;
/** The line of the first git conflict mark. A JSON string cannot hold a real line break, so a mark is always a mark. */
export function conflictLine(text: string): number | null {
  const at = text.split('\n').findIndex((line) => CONFLICT.test(line));
  return at < 0 ? null : at + 1;
}

/** The keys of the outermost object of a valid JSON text, with their lines (JSON.parse keeps only a repeated key's last). */
function outerKeys(text: string): Array<{ key: string; line: number }> {
  const found: Array<{ key: string; line: number }> = [];
  let depth = 0;
  let line = 1;
  for (let at = 0; at < text.length; at += 1) {
    const char = text[at]!;
    if (char === '\n') line += 1;
    else if (char === '{' || char === '[') depth += 1;
    else if (char === '}' || char === ']') depth -= 1;
    else if (char === '"') {
      const start = at;
      for (at += 1; text[at] !== '"'; at += 1) if (text[at] === '\\') at += 1;
      if (depth !== 1) continue;
      let next = at + 1;
      while (/\s/.test(text[next] ?? '')) next += 1;
      if (text[next] === ':') found.push({ key: JSON.parse(text.slice(start, at + 1)) as string, line });
    }
  }
  return found;
}

/** A JSON object with no key twice, or why not and where. */
export function readObject(text: string): Read<Array<[string, unknown, number]>> {
  const mark = conflictLine(text);
  if (mark !== null) return bad('conflict', mark);
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch (error) {
    const position = /position (\d+)/.exec(error instanceof Error ? error.message : '')?.[1];
    return bad('syntax', position === undefined ? null : lineAt(text, Number(position)));
  }
  if (!isObject(value)) return bad('syntax', 1);
  const entries: Array<[string, unknown, number]> = [];
  const seen = new Set<string>();
  for (const { key, line } of outerKeys(text)) {
    if (seen.has(key)) return bad('duplicate', line, key);
    seen.add(key);
    entries.push([key, Object.getOwnPropertyDescriptor(value, key)?.value, line]);
  }
  return { state: 'ok', data: entries };
}

/** A language's file: key → text, nothing else. */
export function readTexts(text: string): Read<Map<string, string>> {
  const read = readObject(text);
  if (read.state !== 'ok') return read;
  const data = new Map<string, string>();
  for (const [key, value, line] of read.data) {
    if (typeof value !== 'string') return bad('not_text', line, key);
    data.set(key, value);
  }
  return { state: 'ok', data };
}

function recordOf(value: unknown): TextRecord | null {
  if (!isObject(value) || typeof value['from'] !== 'string' || typeof value['text'] !== 'string') return null;
  return { from: value['from'], text: value['text'], ...(typeof value['meant'] === 'string' ? { meant: value['meant'] } : {}) };
}

/** based-on/<language>.json. An entry of another shape counts as no record (the line is then "unconfirmed"). */
export function readRecords(text: string): Read<Map<string, TextRecord>> {
  const read = readObject(text);
  if (read.state !== 'ok') return read;
  const data = new Map<string, TextRecord>();
  for (const [key, value] of read.data) {
    const record = recordOf(value);
    if (record) data.set(key, record);
  }
  return { state: 'ok', data };
}

/**
 * A based-on file with git's conflict marks: every entry of both sides, one on each line as LUDYN writes them. The
 * caller keeps the one whose fingerprint is the translation's. The user never wrote this file, so they are not asked to
 * solve it.
 */
export function recordsInConflict(text: string): Map<string, TextRecord[]> {
  const found = new Map<string, TextRecord[]>();
  for (const line of text.split('\n')) {
    const entry = line.trim().replace(/,$/, '');
    if (!entry.startsWith('"')) continue;
    let value: unknown;
    try {
      value = JSON.parse(`{${entry}}`);
    } catch {
      continue;
    }
    for (const [key, part] of Object.entries(value as Record<string, unknown>)) {
      const record = recordOf(part);
      if (record) found.set(key, [...(found.get(key) ?? []), record]);
    }
  }
  return found;
}

const limit = (value: unknown) => (typeof value === 'number' && Number.isInteger(value) && value > 0 ? value : undefined);

export function readNotes(text: string): Read<Map<string, TextNote>> {
  const read = readObject(text);
  if (read.state !== 'ok') return read;
  const data = new Map<string, TextNote>();
  for (const [key, value, line] of read.data) {
    if (!isObject(value)) return bad('not_text', line, key);
    const max = limit(value['max']);
    const by = isObject(value['maxBy']) ? Object.entries(value['maxBy']).filter((one): one is [string, number] => limit(one[1]) !== undefined) : [];
    data.set(key, { ...(typeof value['note'] === 'string' && value['note'] !== '' ? { note: value['note'] } : {}), ...(max ? { max } : {}), ...(by.length > 0 ? { maxBy: Object.fromEntries(by) } : {}) });
  }
  return { state: 'ok', data };
}

/** Where to export, as the settings file or the window gives it. The place itself is checked each time it is used. */
export function exportOf(value: unknown): TextExport | null {
  if (!isObject(value) || typeof value['to'] !== 'string') return null;
  const format = EXPORT_FORMATS.find((one) => one === value['format']);
  if (!format) return null;
  const template = format === 'unity' && typeof value['template'] === 'string' && value['template'].trim() !== '' ? { template: value['template'] } : {};
  // A BOM by default for a spreadsheet; none for an engine.
  return { format, to: value['to'], ...template, nested: value['nested'] === true, missing: value['missing'] === 'skip' ? 'skip' : 'source', bom: format === 'csv' ? value['bom'] !== false : value['bom'] === true };
}

export function readSettings(text: string): Read<TextSettings> {
  const read = readObject(text);
  if (read.state !== 'ok') return read;
  const value = new Map(read.data.map(([key, one]) => [key, one]));
  const source = value.get('source');
  const languages = value.get('languages');
  if (!languageCodeOk(source) || !Array.isArray(languages) || !languages.every(languageCodeOk)) return bad('bad_settings', null);
  const all = languages as string[];
  // The codes are file names, and Windows takes EN.json and en.json for one file.
  if (new Set([source, ...all].map((code) => code.toLowerCase())).size !== all.length + 1) return bad('bad_settings', null);
  if ([source, ...all].some((code) => `${code.toLowerCase()}.json` === NOTES_FILE)) return bad('bad_settings', null);
  const variables = value.get('variables');
  const exports = value.get('exports');
  return {
    state: 'ok',
    data: {
      source,
      languages: all,
      variables: Array.isArray(variables) ? VARIABLE_STYLES.filter((style) => variables.includes(style)) : ['brace'],
      exports: Array.isArray(exports) ? exports.map(exportOf).filter((one): one is TextExport => one !== null) : [],
    },
  };
}

// ---- writing (keys by character code, two spaces, LF, no BOM, one line each) ----

function objectText(entries: Iterable<[string, unknown]>): string {
  const sorted = [...entries].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
  // Written by hand: a JavaScript object would put keys that look like numbers first.
  return sorted.length === 0 ? '{}\n' : `{\n${sorted.map(([key, value]) => `  ${JSON.stringify(key)}: ${inLine(value)}`).join(',\n')}\n}\n`;
}
/** A value on one line, with the spaces people write: { "from": "…", "text": "…" }. */
function inLine(value: unknown): string {
  if (!isObject(value)) return JSON.stringify(value);
  return `{ ${Object.entries(value).map(([key, one]) => `${JSON.stringify(key)}: ${inLine(one)}`).join(', ')} }`;
}

export const writeTexts = (texts: ReadonlyMap<string, string>): string => objectText(texts);
export const writeRecords = (records: ReadonlyMap<string, TextRecord>): string => objectText(records);
export const writeNotes = (notes: ReadonlyMap<string, TextNote>): string => objectText([...notes].filter(([, note]) => Object.keys(note).length > 0));
export const writeSettings = (settings: TextSettings): string => `${JSON.stringify({ format: 1, source: settings.source, languages: settings.languages, variables: settings.variables, exports: settings.exports }, null, 2)}\n`;

export const stylesOf = (texts: ReadonlyMap<string, string>): VariableStyle[] => {
  const found = variableStylesIn(texts.values());
  return found.length > 0 ? found : ['brace'];
};
