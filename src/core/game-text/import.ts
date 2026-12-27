import { randomBytes } from 'node:crypto';
import { checkText, keyProblem, NOTE_MAX, sameText, TEXT_MAX, type ImportChoice, type ImportColumn, type ImportLineProblem, type ImportPlan, type ImportRead, type ImportRole } from '../../shared/game-text.ts';
import { notFound, unprocessable } from '../errors.ts';
import { readCsv } from './csv.ts';
import { languageOfHeader, plainTable } from './engines.ts';
import { decode, readObject, type TextNote } from './format.ts';
import { USER, type GameTextStore } from './store.ts';

// Taking in a file: read, say which column is what, look at the differences, then take. Nothing is written before the
// last step, lines the file does not have are kept, and the whole can be undone. A source text that came in the file is
// what its translations were made from, so one changed meanwhile shows as outdated.

export const IMPORT_MAX_BYTES = 10 * 1024 * 1024;
/** Encodings tried when a file is not UTF-8 (the user picks by looking). */
export const ENCODINGS = ['big5', 'gb18030', 'shift_jis'] as const;
const TOKENS_KEPT = 4;
const ASK_KEYS = new Set(['key', 'keys', 'id key', 'string id', 'identifier']);
const NOTE_HEADERS = new Set(['note', 'notes', 'comment', 'comments', 'description', 'context', '說明', '備註', '註解']);

interface Table {
  columns: ImportColumn[];
  rows: string[][];
}

/** Every text in a JSON tree by its path: { "menu": { "start": … } } → menu.start. */
function flatten(value: unknown, at: string, into: Map<string, string>, left: { skipped: number; twice: Set<string> }): void {
  if (typeof value === 'string') {
    // "menu.start" beside { "menu": { "start": … } }: two lines with one key.
    if (into.has(at)) left.twice.add(at);
    into.set(at, value);
  } else if (value !== null && typeof value === 'object') for (const [key, one] of Object.entries(value)) flatten(one, at === '' ? key : `${at}.${key}`, into, left);
  else left.skipped += 1;
}

function guessOf(header: string, languages: readonly string[]): ImportRole {
  const plain = header.trim().toLowerCase();
  if (ASK_KEYS.has(plain)) return 'key';
  if (NOTE_HEADERS.has(plain)) return 'note';
  if (plain === 'max') return 'max';
  // Also "English(en)", as Unity writes a language's header.
  return languages.find((one) => one.toLowerCase() === languageOfHeader(header)) ?? '';
}

export class GameTextImports {
  #store: GameTextStore;
  #tables = new Map<string, Table>();

  constructor(store: GameTextStore) {
    this.#store = store;
  }

  /** Reads a file and guesses its columns. `encoding`: the one the user picked. */
  read(root: string, name: string, bytes: Uint8Array, encoding?: string): ImportRead {
    const { settings } = this.#store.everything(root);
    const languages = [settings.source, ...settings.languages];
    if (bytes.length > IMPORT_MAX_BYTES) return { state: 'bad', problem: 'too_big', line: null };
    if (encoding !== undefined && !(ENCODINGS as readonly string[]).includes(encoding)) throw unprocessable('bad_encoding', 'This encoding is not offered.');
    const text = decode(bytes, encoding);
    if (text === null) {
      const tries = ENCODINGS.flatMap((one) => {
        const read = decode(bytes, one);
        return read === null ? [] : [{ encoding: one, text: read.slice(0, 300) }];
      });
      return { state: 'encoding', tries };
    }
    const made = /\.json$/i.test(name) || (/^\s*\{/.test(text) && !/\.(?:csv|tsv|txt)$/i.test(name)) ? this.#json(name, text, languages) : this.#csv(text, languages);
    if ('state' in made) return made;
    if (made.table.rows.length === 0) return { state: 'bad', problem: 'empty', line: null };
    const token = randomBytes(9).toString('base64url');
    this.#tables.set(token, made.table);
    for (const old of [...this.#tables.keys()].slice(0, -TOKENS_KEPT)) this.#tables.delete(old);
    const columns = made.table.columns.map((column, n) => ({ ...column, sample: made.table.rows.map((row) => row[n] ?? '').filter(Boolean).slice(0, 3).map((one) => one.slice(0, 80)) }));
    return { state: 'ok', token, rows: made.table.rows.length, columns, skipped: made.skipped };
  }

  #json(name: string, text: string, languages: readonly string[]): { table: Table; skipped: number } | ImportRead {
    const read = readObject(text);
    if (read.state !== 'ok') return { state: 'bad', problem: read.state === 'bad' && read.problem.code === 'duplicate' ? 'duplicate' : 'syntax', line: read.state === 'bad' ? read.problem.line : null, ...(read.state === 'bad' && read.problem.key !== undefined ? { key: read.problem.key } : {}) };
    const left = { skipped: 0, twice: new Set<string>() };
    const top = read.data;
    // One file for all: { "en": { … }, "ja": { … } }.
    const together = top.length > 0 && top.every(([key, value]) => languages.includes(key) && value !== null && typeof value === 'object');
    const parts = together ? top.map(([key, value]) => ({ header: key, value })) : [{ header: name.replace(/\.json$/i, ''), value: Object.fromEntries(top.map(([key, value]) => [key, value])) as unknown }];
    const texts = parts.map(({ value }) => {
      const found = new Map<string, string>();
      flatten(value, '', found, left);
      return found;
    });
    // A key that stands twice gets two rows, so it is said and not taken.
    const keys = [...new Set(texts.flatMap((one) => [...one.keys()])), ...left.twice];
    return {
      table: {
        columns: [{ header: 'key', guess: 'key', sample: [] }, ...parts.map(({ header }) => ({ header, guess: guessOf(header.split(/[./\\]/).at(-1)!, languages), sample: [] }))],
        rows: keys.map((key) => [key, ...texts.map((one) => one.get(key) ?? '')]),
      },
      skipped: left.skipped,
    };
  }

  #csv(text: string, languages: readonly string[]): { table: Table; skipped: number } | ImportRead {
    const read = readCsv(text);
    if (read.state === 'quote') return { state: 'bad', problem: 'quote', line: read.line };
    const [head, ...rows] = plainTable(read.rows);
    if (!head) return { state: 'bad', problem: 'empty', line: null };
    const columns = head.map((header) => ({ header, guess: guessOf(header, languages), sample: [] }));
    // Without a header that says so, the first column is the likeliest key.
    if (columns[0] && !columns.some((one) => one.guess === 'key') && columns[0].guess === '') columns[0].guess = 'key';
    return { table: { columns, rows }, skipped: 0 };
  }

  #work(root: string, choice: ImportChoice) {
    const table = this.#tables.get(choice.token);
    if (!table) throw notFound('import_gone', 'This file has to be chosen again.');
    const all = this.#store.everything(root);
    const { source: sourceLanguage, languages: targets, variables } = all.settings;
    const columnOf = (role: string) => {
      const at = choice.roles.indexOf(role);
      if (at !== choice.roles.lastIndexOf(role)) throw unprocessable('column_twice', 'Two columns are the same thing.');
      return at;
    };
    const keyAt = columnOf('key');
    if (keyAt < 0) throw unprocessable('no_key_column', 'One column has to be the key.');
    const sourceAt = columnOf(sourceLanguage);
    const columns = targets.map((language) => ({ language, at: columnOf(language) })).filter((one) => one.at >= 0);
    const noteAt = columnOf('note');
    const maxAt = columnOf('max');
    if (sourceAt < 0 && columns.length === 0 && noteAt < 0 && maxAt < 0) throw unprocessable('no_language_column', 'No column is a language of this project.');

    const problems: ImportPlan['problems'] = [];
    const times = new Map<string, number>();
    for (const row of table.rows) times.set(row[keyAt] ?? '', (times.get(row[keyAt] ?? '') ?? 0) + 1);
    const rows: Array<{ key: string; row: string[] }> = [];
    for (const row of table.rows) {
      const key = row[keyAt] ?? '';
      if (keyProblem(key)) problems.push({ key: key.slice(0, 80), language: '', problem: 'bad_key' });
      else if (times.get(key)! > 1) {
        // Nobody knows which of the two is right: neither is taken.
        if (times.get(key) !== Infinity) problems.push({ key, language: '', problem: 'twice' });
        times.set(key, Infinity);
      } else rows.push({ key, row });
    }
    /** Why a text is not taken at all, whatever the user chooses. */
    const refused = (key: string, language: string, text: string): boolean => {
      const bad = checkText('', text, { variables }).breaks[0]?.code;
      const problem: ImportLineProblem | null = text.length > TEXT_MAX ? 'too_long' : bad === 'excel_error' || bad === 'bad_characters' ? bad : null;
      if (problem) problems.push({ key, language, problem });
      return problem !== null;
    };

    const source = new Map<string, string>();
    const plans: Array<ImportPlan['languages'][number] & { take: Map<string, { text: string; from: string | null; kind: 'added' | 'same' | 'different' }> }> = [];
    const fileSource = new Map<string, string>();
    if (sourceAt >= 0) {
      const plan = { language: sourceLanguage, added: 0, same: 0, absent: 0, breaks: 0, different: [] as Array<{ key: string; now: string; next: string }>, take: new Map() };
      const seen = new Set<string>();
      for (const { key, row } of rows) {
        const text = row[sourceAt] ?? '';
        if (text === '' || refused(key, sourceLanguage, text)) continue;
        seen.add(key);
        fileSource.set(key, text);
        const now = all.source.get(key) ?? '';
        if (now === '') {
          plan.added += 1;
          source.set(key, text);
        } else if (sameText(now, text)) plan.same += 1;
        else {
          plan.different.push({ key, now, next: text });
        }
      }
      plan.absent = all.keys.filter((key) => !seen.has(key)).length;
      plans.push(plan);
    }
    for (const { language, at } of columns) {
      const plan: (typeof plans)[number] = { language, added: 0, same: 0, absent: 0, breaks: 0, different: [], take: new Map() };
      const texts = all.texts.get(language)!;
      const seen = new Set<string>();
      for (const { key, row } of rows) {
        const text = row[at] ?? '';
        if (text === '') continue;
        const mine = all.source.get(key) || source.get(key);
        if (mine === undefined || mine === '') {
          problems.push({ key, language, problem: 'no_source' });
          continue;
        }
        if (refused(key, language, text)) continue;
        const now = texts.get(key) ?? '';
        // An export fills what is not translated with the source: coming back, that is not a translation.
        if (now === '' && /\p{L}/u.test(text) && (sameText(text, mine) || sameText(text, fileSource.get(key) ?? ''))) {
          problems.push({ key, language, problem: 'same_as_source' });
          continue;
        }
        seen.add(key);
        const from = fileSource.get(key) ?? (choice.madeFrom === 'now' ? mine : null);
        const kind = now === '' ? 'added' : sameText(now, text) ? 'same' : 'different';
        if (kind === 'added') plan.added += 1;
        else if (kind === 'same') plan.same += 1;
        else plan.different.push({ key, now, next: text });
        if (checkText(mine, text, { variables }).breaks.length > 0) plan.breaks += 1;
        plan.take.set(key, { text, from, kind });
      }
      plan.absent = all.keys.filter((key) => !seen.has(key)).length;
      plans.push(plan);
    }
    const notes = new Map<string, TextNote>();
    for (const { key, row } of rows) {
      if (!all.source.has(key) && !source.has(key)) continue;
      const before = all.notes.get(key);
      const note = noteAt < 0 ? '' : (row[noteAt] ?? '').trim().slice(0, NOTE_MAX);
      const max = maxAt < 0 || !/^[1-9]\d{0,3}$/.test((row[maxAt] ?? '').trim()) ? undefined : Number(row[maxAt]);
      const change: TextNote = { ...(note !== '' && note !== before?.note ? { note } : {}), ...(max !== undefined && max !== before?.max ? { max } : {}) };
      if (Object.keys(change).length > 0) notes.set(key, change);
    }
    const askSource = columns.length > 0 && sourceAt < 0;
    return { all, sourceLanguage, plans, source, notes, problems, askSource };
  }

  plan(root: string, choice: ImportChoice): ImportPlan {
    const { plans, notes, problems, askSource } = this.#work(root, choice);
    return { languages: plans.map(({ take: _, ...plan }) => plan), notes: notes.size, problems, askSource };
  }

  /** `keep`: for a language, the different lines whose own text stays. */
  take(root: string, projectId: string, choice: ImportChoice, keep: Readonly<Record<string, readonly string[]>>): void {
    const { sourceLanguage, plans, source, notes } = this.#work(root, choice);
    const texts = new Map<string, Map<string, { text: string; from: string | null }>>();
    for (const plan of plans) {
      const mine = new Set(keep[plan.language] ?? []);
      if (plan.language === sourceLanguage) {
        for (const { key, next } of plan.different) if (!mine.has(key)) source.set(key, next);
        continue;
      }
      const lines = new Map<string, { text: string; from: string | null }>();
      for (const [key, { text, from, kind }] of plan.take) {
        if (kind === 'different' && mine.has(key)) continue;
        // The same text again says nothing: LUDYN's own export puts today's source beside a translation nobody confirmed.
        if (kind === 'same') continue;
        lines.set(key, { text, from });
      }
      texts.set(plan.language, lines);
    }
    this.#store.take(root, projectId, USER, { source, texts, notes });
    this.#tables.delete(choice.token);
  }
}
