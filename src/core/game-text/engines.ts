// The CSV of two engines, as their manuals have it (read on 2026-12-19). Neither has been tried in the engine itself:
// that waits for the user.

/** What an export needs of the texts. */
export interface EngineLines {
  source: string;
  languages: readonly string[];
  keys: readonly string[];
  /** A language's text, '' when there is none to write. */
  textOf(language: string, key: string): string;
}

/** The language a Unity column is for: "English(en)", "Chinese (Traditional)(zh-TW)", or the bare code. */
export const languageOfHeader = (header: string): string => (/\(([^()]+)\)\s*$/.exec(header)?.[1] ?? header).trim().replaceAll('_', '-').toLowerCase();

export interface UnityTemplate {
  /** The headers of its languages as the project has them, by code in lower case. */
  headers: Map<string, string>;
  ids: Map<string, string>;
}

/** A CSV the user exported from Unity: its language headers and each key's Id. null: it has no Key column. */
export function readUnityTemplate(rows: readonly string[][]): UnityTemplate | null {
  const [head, ...rest] = rows;
  const names = (head ?? []).map((one) => one.trim().toLowerCase());
  const keyAt = names.indexOf('key');
  if (!head || keyAt < 0) return null;
  const idAt = names.indexOf('id');
  return {
    headers: new Map(head.flatMap((header, n) => (n === keyAt || n === idAt ? [] : [[languageOfHeader(header), header] as const])).reverse()),
    ids: new Map(idAt < 0 ? [] : rest.filter((row) => /^\d+$/.test(row[idAt]?.trim() ?? '')).map((row) => [row[keyAt] ?? '', row[idAt]!.trim()])),
  };
}

/** Key, Id, each language. A line the template does not know has an empty Id: Unity gives it one. */
export function unityRows(lines: EngineLines, template: UnityTemplate | null): { rows: string[][]; lacking: string[] } {
  const english = new Intl.DisplayNames(['en'], { type: 'language' });
  const all = [lines.source, ...lines.languages];
  // A header the project does not have would not be read there: that language is left out and said.
  const lacking = template ? all.filter((code) => !template.headers.has(code.toLowerCase())) : [];
  const languages = all.filter((code) => !lacking.includes(code));
  const header = (code: string) => template?.headers.get(code.toLowerCase()) ?? `${english.of(code) ?? code}(${code})`;
  return { rows: [['Key', 'Id', ...languages.map(header)], ...lines.keys.map((key) => [key, template?.ids.get(key) ?? '', ...languages.map((code) => lines.textOf(code, key))])], lacking };
}

const COCOS_HEAD = ['key', 'sourceValue', 'targetValue'];
const COCOS_TAG = 'LanguageTag';

/** One target language: the head, the languages, then the lines. A line with nothing to write is left out. */
export const cocosRows = (lines: EngineLines, language: string): string[][] => [
  COCOS_HEAD,
  [COCOS_TAG, lines.source, language],
  ...lines.keys.map((key) => [key, lines.textOf(lines.source, key), lines.textOf(language, key)]).filter((row) => row[1] !== '' && row[2] !== ''),
];

/** A Cocos file as an ordinary table: its second row names the languages. Any other table as it is. */
export function plainTable(rows: string[][]): string[][] {
  const [head, tags, ...rest] = rows;
  if (!head || !tags || tags[0] !== COCOS_TAG || COCOS_HEAD.some((name, n) => head[n]?.trim() !== name)) return rows;
  return [['key', tags[1] ?? '', tags[2] ?? ''], ...rest];
}
