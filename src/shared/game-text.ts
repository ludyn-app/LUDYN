// The game's own text and its translations: what core answers and the checks both sides run (the window shows a problem
// while the user types; core decides). Only the translation is compared with its source: no engine's syntax is judged
// here.

/** `blank`: the source itself is empty, so there is nothing to translate yet. */
export type TextStatus = 'missing' | 'unconfirmed' | 'done' | 'outdated' | 'blank';
/** The four a line of a translation can be in; `broken` is a filter beside them, not a status. */
export const TEXT_STATUSES = ['missing', 'outdated', 'unconfirmed', 'done'] as const;

/** How the game writes a variable: {name}, {{name}}, %s. */
export const VARIABLE_STYLES = ['brace', 'double', 'percent'] as const;
export type VariableStyle = (typeof VARIABLE_STYLES)[number];

export type BreakCode = 'variables_missing' | 'variables_extra' | 'tags_differ' | 'tags_crossed' | 'braces_open' | 'bad_characters' | 'excel_error';
export type ReminderCode = 'too_long' | 'line_breaks' | 'edge_space' | 'variable_order' | 'variable_count' | 'same_as_source';
export interface TextProblem {
  code: BreakCode | ReminderCode;
  /** The names or numbers the sentence on screen shows. */
  detail?: string;
}
export interface TextProblems {
  breaks: TextProblem[];
  reminders: TextProblem[];
}

/** The longest one line may be, and the longest key and note. */
export const TEXT_MAX = 5_000;
export const KEY_MAX = 200;
export const NOTE_MAX = 2_000;

/** A key: one line, no control characters, no space at its ends, at most KEY_MAX characters. */
export function keyProblem(key: unknown): boolean {
  return typeof key !== 'string' || key === '' || key !== key.trim() || key.length > KEY_MAX || /[\u0000-\u001f\u007f\ufeff]/.test(key);
}

/** A language's code (BCP 47's plain shape: zh-TW, en, zh-Hans-CN). It is also a file name, so nothing else is taken, nor a name Windows keeps for itself. */
export const languageCodeOk = (code: unknown): code is string => typeof code === 'string' && !/^(?:con|prn|aux|nul)$/i.test(code) && /^[A-Za-z]{2,3}(?:-[A-Za-z0-9]{2,8}){0,3}$/.test(code);

/** Only newlines are evened out before two texts are compared. */
export const sameText = (a: string, b: string): boolean => a === b || a.replaceAll('\r\n', '\n') === b.replaceAll('\r\n', '\n');

// ---- variables ----

interface Found {
  /** The names in the order they stand. */
  names: string[];
  /** Every brace has its partner. */
  closed: boolean;
}

/** The outermost {…} of a text: `{count:plural:one|{} more}` is one variable, count. */
function braced(text: string, double: boolean): Found {
  const names: string[] = [];
  const width = double ? 2 : 1;
  const open = '{'.repeat(width);
  const close = '}'.repeat(width);
  let depth = 0;
  let start = 0;
  let closed = true;
  for (let at = 0; at < text.length; ) {
    if (text.startsWith(open, at)) {
      if (depth === 0) start = at + width;
      depth += 1;
      at += width;
    } else if (text.startsWith(close, at)) {
      if (depth === 0) closed = false;
      else {
        depth -= 1;
        if (depth === 0) names.push((text.slice(start, at).split(/[:,]/)[0] ?? '').trim());
      }
      at += width;
    } else at += 1;
  }
  return { names, closed: closed && depth === 0 };
}

const PERCENT = /%%|%(?:(\d+)\$)?[-+#0]*\d*(?:\.\d+)?(?:hh|ll|[hl])?([@a-zA-Z])/g;
const CONVERSIONS = 'sdiufxXc@';

/** printf-like variables: a numbered one keeps its number (%1$s), the others are counted by what they print. */
function percents(text: string): string[] {
  const found: string[] = [];
  for (const match of text.matchAll(PERCENT)) {
    if (match[0] === '%%' || !CONVERSIONS.includes(match[2]!)) continue;
    found.push(match[1] ? `%${match[1]}$${match[2]}` : `%${match[2]}`);
  }
  return found;
}

/** The styles a set of source lines uses, to fill in the setting the first time. */
export function variableStylesIn(texts: Iterable<string>): VariableStyle[] {
  const seen = new Set<VariableStyle>();
  for (const text of texts) {
    if (/\{\{[^{}]+\}\}/.test(text)) seen.add('double');
    if (/(^|[^{])\{[^{}]*\}(?!\})/.test(text)) seen.add('brace');
    if (percents(text).length > 0) seen.add('percent');
    if (seen.size === VARIABLE_STYLES.length) break;
  }
  return VARIABLE_STYLES.filter((style) => seen.has(style));
}

const counted = (names: string[]): Map<string, number> => {
  const counts = new Map<string, number>();
  for (const name of names) counts.set(name, (counts.get(name) ?? 0) + 1);
  return counts;
};
const shown = (names: string[]) => names.map((name) => (name === '' ? '{}' : name)).join(', ');

// ---- tags ----

const TAG = /<(\/?)([A-Za-z][\w-]*|#[0-9A-Fa-f]{3,8})?((?:[=\s][^<>]*)?)>/g;

/** The markup tags of a text, in order: `<b>`, `</b>`, `<color=#fff>`, `<br/>`, `</>`, `<#ff0000>`. */
function tags(text: string): Array<{ name: string; kind: 'open' | 'close' | 'alone' }> {
  const found: Array<{ name: string; kind: 'open' | 'close' | 'alone' }> = [];
  for (const match of text.matchAll(/<[^<>]*>/g)) {
    const alone = match[0].endsWith('/>') && match[0] !== '</>';
    TAG.lastIndex = 0;
    const part = TAG.exec(alone ? `${match[0].slice(0, -2).trimEnd()}>` : match[0]);
    if (!part || part[0].length === 0) continue;
    const name = part[2] ? (part[2].startsWith('#') ? '#' : part[2].toLowerCase()) : '';
    if (name === '' && part[1] !== '/') continue;
    found.push({ name, kind: alone ? 'alone' : part[1] === '/' ? 'close' : 'open' });
  }
  return found;
}

const written = (tag: string) => {
  const [kind, name] = tag.split(' ') as [string, string];
  return kind === 'close' ? `</${name}>` : `<${name}${kind === 'alone' ? '/' : ''}>`;
};

/** A closing tag stands before its opening one. */
function crossed(list: ReturnType<typeof tags>): boolean {
  const open = new Map<string, number>();
  for (const { name, kind } of list) {
    if (kind === 'open') open.set(name, (open.get(name) ?? 0) + 1);
    if (kind === 'close' && name !== '') {
      const left = (open.get(name) ?? 0) - 1;
      if (left < 0) return true;
      open.set(name, left);
    }
  }
  return false;
}

// ---- length ----

const segmenter = new Intl.Segmenter(undefined, { granularity: 'grapheme' });

/** How many characters a reader sees, without markup, line breaks and variables. */
export function shownLength(text: string, styles: readonly VariableStyle[]): number {
  let left = text.replace(/<\/?(?:[A-Za-z#][^<>]*)?\/?>/g, '').replace(/\r?\n/g, '');
  if (styles.includes('double')) left = left.replace(/\{\{[^{}]*\}\}/g, '');
  if (styles.includes('brace')) for (let before = ''; before !== left; ) (before = left), (left = left.replace(/\{[^{}]*\}/g, ''));
  if (styles.includes('percent')) left = left.replace(PERCENT, (all, _n, kind: string | undefined) => (all === '%%' ? '%' : kind && CONVERSIONS.includes(kind) ? '' : all));
  let count = 0;
  for (const _ of segmenter.segment(left)) count += 1;
  return count;
}

// ---- the whole check ----

const BAD = /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f\ufffd\ufeff]/;
/** What Excel writes into a cell it took for a formula. */
const EXCEL_ERROR = /^#(?:NAME\?|REF!|VALUE!|DIV\/0!|N\/A|NUM!|NULL!)$/;
const breaksIn = (text: string) => (text.match(/\r?\n|\\n/g) ?? []).length;
const edges = (text: string) => [/^\s*/.exec(text)![0], /\s*$/.exec(text)![0]].join('|');

/** Compares a translation with its source. An empty translation or source has nothing to check. */
export function checkText(source: string, text: string, options: { variables: readonly VariableStyle[]; max?: number | null }): TextProblems {
  const breaks: TextProblem[] = [];
  const reminders: TextProblem[] = [];
  if (text === '') return { breaks, reminders };
  if (BAD.test(text)) breaks.push({ code: 'bad_characters' });
  if (EXCEL_ERROR.test(text) && source !== text) breaks.push({ code: 'excel_error', detail: text });
  const { variables: styles } = options;
  if (source !== '') {
    const missing: string[] = [];
    const extra: string[] = [];
    const times: string[] = [];
    const compare = (from: string[], to: string[]) => {
      const a = counted(from);
      const b = counted(to);
      for (const name of a.keys()) if (!b.has(name)) missing.push(name);
      for (const name of b.keys()) if (!a.has(name)) extra.push(name);
      for (const [name, n] of a) if (b.has(name) && b.get(name) !== n) times.push(name);
    };
    let open = false;
    for (const style of ['double', 'brace'] as const) {
      if (!styles.includes(style)) continue;
      // With both styles in use, {{name}} is read as the double one only.
      const hide = (value: string) => (style === 'brace' && styles.includes('double') ? value.replace(/\{\{[^{}]*\}\}/g, '') : value);
      const from = braced(hide(source), style === 'double');
      const to = braced(hide(text), style === 'double');
      compare(from.names, to.names);
      if (from.closed && !to.closed) open = true;
    }
    if (styles.includes('percent')) {
      const from = percents(source);
      const to = percents(text);
      compare(from, to);
      const plain = (list: string[]) => list.filter((one) => !one.includes('$')).join(' ');
      if (plain(from) !== plain(to) && [...from].sort().join(' ') === [...to].sort().join(' ')) reminders.push({ code: 'variable_order', detail: plain(from) });
    }
    if (missing.length > 0) breaks.push({ code: 'variables_missing', detail: shown(missing) });
    if (extra.length > 0) breaks.push({ code: 'variables_extra', detail: shown(extra) });
    if (open) breaks.push({ code: 'braces_open' });
    if (times.length > 0) reminders.push({ code: 'variable_count', detail: shown(times) });
    const from = tags(source);
    const to = tags(text);
    const a = counted(from.map((tag) => `${tag.kind} ${tag.name}`));
    const b = counted(to.map((tag) => `${tag.kind} ${tag.name}`));
    const different = [...new Set([...a.keys(), ...b.keys()])].filter((tag) => a.get(tag) !== b.get(tag));
    if (different.length > 0) breaks.push({ code: 'tags_differ', detail: different.map(written).join(' ') });
    else if (crossed(to) && !crossed(from)) breaks.push({ code: 'tags_crossed' });
    if (breaksIn(source) !== breaksIn(text)) reminders.push({ code: 'line_breaks', detail: `${breaksIn(source)} → ${breaksIn(text)}` });
    if (edges(source) !== edges(text)) reminders.push({ code: 'edge_space' });
    if (source === text && /\p{L}{2}/u.test(source)) reminders.push({ code: 'same_as_source' });
  }
  if (options.max) {
    const length = shownLength(text, styles);
    if (length > options.max) reminders.push({ code: 'too_long', detail: `${length}/${options.max}` });
  }
  return { breaks, reminders };
}

// ---- what core answers ----

export type FileProblemCode = 'conflict' | 'syntax' | 'duplicate' | 'not_text' | 'encoding' | 'too_big' | 'bad_settings';
export interface FileProblem {
  /** Relative to the project, with forward slashes. */
  file: string;
  code: FileProblemCode;
  line: number | null;
  key?: string;
}

export interface LanguageCounts {
  language: string;
  missing: number;
  outdated: number;
  unconfirmed: number;
  done: number;
  /** Lines with something that would break in the game and is not marked as meant. */
  broken: number;
  reminders: number;
}

export const EXPORT_FORMATS = ['json', 'csv', 'unity', 'cocos'] as const;
export type ExportFormat = (typeof EXPORT_FORMATS)[number];
/** json: a file for each language; cocos: one for each language but the source; csv and unity: one for all. */
export const perLanguage = (format: ExportFormat): boolean => format === 'json' || format === 'cocos';
export interface TextExport {
  format: ExportFormat;
  /** Inside the project; {lang} is the language's code where there is a file for each. */
  to: string;
  /** unity only: a CSV exported from Unity, in the project, whose language headers and Ids are used. */
  template?: string;
  /** json only: menu.start becomes { "menu": { "start": … } }. */
  nested: boolean;
  /** What a line without a translation gets: the source, or nothing. */
  missing: 'source' | 'skip';
  /** All but json: a BOM, which Excel needs to read UTF-8. The engines' manuals say nothing of one. */
  bom: boolean;
}

/** Why an export's place cannot be used, or its lines cannot be written in its format. */
export type ExportProblem = 'place_outside' | 'place_kind' | 'place_language' | 'place_taken' | 'nested_clash' | 'template_missing' | 'template_unreadable';
export interface ExportFile {
  /** Relative to the project, with forward slashes. */
  file: string;
  /** new; same: nothing to write; ours: LUDYN wrote what is there; theirs: somebody else's file or change, asked first. */
  state: 'new' | 'same' | 'ours' | 'theirs';
}
export interface ExportPreview {
  /** lacking: languages the Unity template has no column for, so they are not written. */
  targets: Array<{ target: TextExport; problem: ExportProblem | null; detail?: string; lacking?: string[]; files: ExportFile[] }>;
  languages: LanguageCounts[];
  /** Source lines with a {variable}, which need Smart in Unity; only counted when a unity file is written. */
  smart: number;
  /** Lines a spreadsheet takes for a formula (they begin with = + - @); only counted when a csv is written. */
  formulas: number;
}
export interface ExportResult {
  written: string[];
  same: string[];
  /** Not written: the user was not asked yet, or said no. */
  kept: string[];
  problems: Array<{ to: string; problem: ExportProblem; detail?: string }>;
  /** Languages not written because the Unity template has no column for them. */
  lacking?: Array<{ to: string; languages: string[] }>;
}

/** What a column of an imported file is: the key, a language's code, the note, the limit, or nothing to take. */
export type ImportRole = 'key' | 'note' | 'max' | '' | (string & {});
export interface ImportColumn {
  header: string;
  guess: ImportRole;
  /** The first few texts in it. */
  sample: string[];
}
export type ImportRead =
  | { state: 'encoding'; /** The file as each encoding would read it, cut short. */ tries: Array<{ encoding: string; text: string }> }
  | { state: 'bad'; problem: 'syntax' | 'duplicate' | 'empty' | 'too_big' | 'quote'; line: number | null; key?: string }
  | { state: 'ok'; token: string; rows: number; columns: ImportColumn[]; /** Values that are not texts, left out. */ skipped: number };
export type ImportLineProblem = 'bad_key' | 'twice' | 'too_long' | 'excel_error' | 'bad_characters' | 'no_source' | 'same_as_source';
export interface ImportPlan {
  languages: Array<{
    language: string;
    added: number;
    same: number;
    /** Lines the project has and the file has not (kept as they are). */
    absent: number;
    /** Taken lines that would break in the game. */
    breaks: number;
    different: Array<{ key: string; now: string; next: string }>;
  }>;
  notes: number;
  problems: Array<{ key: string; language: string; problem: ImportLineProblem }>;
  /** The file has no source beside its translations: the user says what they were made from. */
  askSource: boolean;
}
export interface ImportChoice {
  token: string;
  /** The role of each column. */
  roles: ImportRole[];
  /** Only used when askSource: made from the source as it is now, or not known. */
  madeFrom: 'now' | 'unknown';
}

/** What LUDYN counted for a quest's turn-in, from the files. */
export interface TextQuestReport {
  /** A quest given from the game text page: its lines at the start, and how those stand now. */
  given: { language: string; total: number; done: number; missing: number; outdated: number; unconfirmed: number; broken: number; /** Keys that are not there any more. */ gone: number; unreadable: boolean } | null;
  /** Source lines changed and added with the tools, in the quest or its parts. */
  changed: number;
  added: number;
  /** The first of the changed ones. */
  sources: Array<{ key: string; before: string; after: string }>;
}

export interface TextOverview {
  exists: boolean;
  source: string;
  /** Lines whose source is written, and lines whose source is still empty. */
  lines: number;
  blank: number;
  languages: LanguageCounts[];
  variables: VariableStyle[];
  exports: TextExport[];
  groups: string[];
  problems: FileProblem[];
  /** based-on files with git's conflict marks, which LUDYN can put in order itself. */
  recordConflicts: string[];
  /** Keys only a translation has; `renamedTo`: a new key with the source that translation was made from. */
  strays: Array<{ key: string; languages: string[]; renamedTo: string | null }>;
  canUndo: 'import' | 'delete' | 'rename' | null;
}

export interface TextLine {
  key: string;
  source: string;
  text: string;
  status: TextStatus;
  breaks: TextProblem[];
  reminders: TextProblem[];
  /** The user or a member said the break is meant. */
  meant: boolean;
}
export interface TextList {
  total: number;
  from: number;
  lines: TextLine[];
}

export interface TextDetail {
  key: string;
  source: string;
  sourceRev: string;
  note: string;
  max: number | null;
  maxBy: Record<string, number>;
  languages: Array<{
    language: string;
    text: string;
    status: TextStatus;
    /** The source this translation was made from, when it is another one. */
    before: string | null;
    /** A translation this same source had before. */
    earlier: string | null;
    breaks: TextProblem[];
    reminders: TextProblem[];
    meant: string | null;
    rev: string;
  }>;
}

export type WriteRefusal = 'source_changed' | 'text_changed' | 'breaks_text' | 'no_such_key' | 'no_such_language' | 'bad_key' | 'too_long' | 'file_has_problem' | 'rev_needed';
export type WriteOutcome =
  | { key: string; language: string; saved: true; rev: string; makesOutdated?: string[] }
  | { key: string; language: string; saved: false; code: WriteRefusal; source?: string; text?: string; rev?: string; breaks?: TextProblem[] };
