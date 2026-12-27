import { createHash } from 'node:crypto';
import { existsSync, lstatSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import type { DatabaseSync } from 'node:sqlite';
import {
  checkText, keyProblem, languageCodeOk, NOTE_MAX, sameText, TEXT_MAX, VARIABLE_STYLES,
  type FileProblem, type LanguageCounts, type TextDetail, type TextExport, type TextLine, type TextList, type TextOverview, type TextProblems, type TextStatus, type WriteOutcome,
} from '../../shared/game-text.ts';
import { writeAtomically } from '../design/format.ts';
import { designFolderPlace } from '../design/store.ts';
import { ApiError, conflict, notFound, unprocessable } from '../errors.ts';
import {
  conflictLine, decode, FILE_MAX_BYTES, NOTES_FILE, readNotes, readRecords, readSettings, readTexts, RECORDS_FOLDER, recordsInConflict, SETTINGS_FILE, stylesOf, TEXT_FOLDER, writeNotes, writeRecords, writeSettings, writeTexts,
  type Read, type TextNote, type TextRecord, type TextSettings,
} from './format.ts';
import { fingerprint, revOf, sawSource, settle, statusOf } from './status.ts';

// A project's game text: reading its files, and the one way LUDYN changes them. The window and the members' tools both
// come through here. `root` is the project folder, or a quest's own branch folder. What was read is kept in memory
// while the files' sizes and times stay the same.

/** Pairs of source and translation kept for each line. */
export const HISTORY_KEPT = 5;
/** Copies kept for undoing an import, a delete or a rename. */
export const BACKUPS_KEPT = 20;

export type UndoKind = 'import' | 'delete' | 'rename';

export interface Writer {
  /** Null: the user, in LUDYN's own window. */
  memberId: string | null;
  questId: string | null;
}
export const USER: Writer = { memberId: null, questId: null };

export interface WriteItem {
  key: string;
  language: string;
  text: string;
  rev?: string;
  note?: string;
  max?: number | null;
  /** Why a break is meant. */
  onPurpose?: string;
}

interface Language {
  texts: Read<Map<string, string>>;
  records: Map<string, TextRecord>;
  /** The texts or the records cannot be read whole: shown, never written. */
  locked: boolean;
}
interface Model {
  settings: TextSettings;
  source: Read<Map<string, string>>;
  languages: Map<string, Language>;
  notes: Read<Map<string, TextNote>>;
  problems: FileProblem[];
  recordConflicts: string[];
  /** The source's keys in the order people read them (line2 before line10). */
  keys: string[];
  rows: Map<string, TextLine[]>;
}

const order = new Intl.Collator('en', { numeric: true });
export const byKey = (a: string, b: string) => order.compare(a, b) || (a < b ? -1 : a > b ? 1 : 0);
const NONE: TextProblems = { breaks: [], reminders: [] };
const isMissing = (error: unknown) => (error as NodeJS.ErrnoException).code === 'ENOENT';
const sha256 = (bytes: Uint8Array | string) => createHash('sha256').update(bytes).digest('hex');
const textsOf = (language: Language): ReadonlyMap<string, string> => (language.texts.state === 'ok' ? language.texts.data : new Map());
const filesOf = (languages: readonly string[]) => [...languages.map((code) => `${code}.json`), ...languages.map((code) => `${RECORDS_FOLDER}/${code}.json`)];

/** Writes one file; a program that holds it for a moment (a scanner, an editor) is waited for. */
export function writeFile(file: string, text: string): void {
  mkdirSync(path.dirname(file), { recursive: true });
  for (let attempt = 0; ; attempt += 1) {
    try {
      writeAtomically(file, text);
      return;
    } catch (error) {
      const code = (error as NodeJS.ErrnoException).code;
      if (attempt >= 5 || (code !== 'EPERM' && code !== 'EBUSY' && code !== 'EACCES')) throw conflict('text_file_busy', `${path.basename(file)} could not be written: ${code ?? 'unknown'}.`);
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 40);
    }
  }
}

export interface StoreOptions {
  db: DatabaseSync;
  /** The profile's game-text-backups folder. */
  backups: string;
  clock?: () => number;
  /** Something was written in this folder. */
  changed?(projectId: string): void;
}

export class GameTextStore {
  #o: StoreOptions;
  #models = new Map<string, { signature: string; model: Model | null }>();

  constructor(options: StoreOptions) {
    this.#o = options;
  }

  #now(): string {
    return new Date((this.#o.clock ?? Date.now)()).toISOString();
  }

  // ---- reading ----

  /** The folder, its real place checked to be inside the project each time (a junction put there since is refused). */
  folder(root: string): string {
    const folder = designFolderPlace(root, TEXT_FOLDER);
    designFolderPlace(root, `${TEXT_FOLDER}/${RECORDS_FOLDER}`);
    return folder;
  }

  #signature(folder: string, languages: readonly string[]): string {
    return [SETTINGS_FILE, NOTES_FILE, ...filesOf(languages)]
      .map((name) => {
        try {
          const stat = lstatSync(path.join(folder, name), { bigint: true });
          return `${name}|${stat.size}|${stat.mtimeNs}|${stat.ino}`;
        } catch {
          return `${name}|-`;
        }
      })
      .join('\n');
  }

  #read<T>(folder: string, name: string, parse: (text: string) => Read<T>): { read: Read<T>; text: string } {
    const file = path.join(folder, name);
    try {
      const stat = lstatSync(file);
      // A link could show a file from outside the project to a member.
      if (!stat.isFile()) return { read: { state: 'bad', problem: { code: 'syntax', line: null } }, text: '' };
      if (stat.size > FILE_MAX_BYTES) return { read: { state: 'bad', problem: { code: 'too_big', line: null } }, text: '' };
      const text = decode(readFileSync(file));
      return text === null ? { read: { state: 'bad', problem: { code: 'encoding', line: null } }, text: '' } : { read: parse(text), text };
    } catch (error) {
      if (isMissing(error)) return { read: { state: 'missing' }, text: '' };
      throw error;
    }
  }

  #load(folder: string): Model | null {
    const problems: FileProblem[] = [];
    const noted = <T>(name: string, read: Read<T>): Read<T> => {
      if (read.state === 'bad') problems.push({ file: `${TEXT_FOLDER}/${name}`, ...read.problem });
      return read;
    };
    const settings = noted(SETTINGS_FILE, this.#read(folder, SETTINGS_FILE, readSettings).read);
    if (settings.state === 'missing') return null;
    if (settings.state === 'bad') {
      return { settings: { source: '', languages: [], variables: [], exports: [] }, source: { state: 'missing' }, languages: new Map(), notes: { state: 'missing' }, problems, recordConflicts: [], keys: [], rows: new Map() };
    }
    const source = noted(`${settings.data.source}.json`, this.#read(folder, `${settings.data.source}.json`, readTexts).read);
    const notes = noted(NOTES_FILE, this.#read(folder, NOTES_FILE, readNotes).read);
    const recordConflicts: string[] = [];
    const languages = new Map<string, Language>();
    for (const code of settings.data.languages) {
      const texts = noted(`${code}.json`, this.#read(folder, `${code}.json`, readTexts).read);
      const { read, text } = this.#read(folder, `${RECORDS_FOLDER}/${code}.json`, readRecords);
      let records = new Map<string, TextRecord>();
      let locked = texts.state === 'bad';
      if (read.state === 'ok') records = read.data;
      else if (read.state === 'bad' && read.problem.code === 'conflict') {
        recordConflicts.push(code);
        locked = true;
        for (const [key, both] of recordsInConflict(text)) {
          const now = texts.state === 'ok' ? texts.data.get(key) : undefined;
          const right = now === undefined ? undefined : both.find((one) => one.text === fingerprint(now));
          if (right) records.set(key, right);
        }
      } else if (read.state === 'bad') {
        noted(`${RECORDS_FOLDER}/${code}.json`, read);
        locked = true;
      }
      languages.set(code, { texts, records, locked });
    }
    const keys = source.state === 'ok' ? [...source.data.keys()].sort(byKey) : [];
    return { settings: settings.data, source, languages, notes, problems, recordConflicts, keys, rows: new Map() };
  }

  #model(root: string): Model | null {
    const folder = this.folder(root);
    const kept = this.#models.get(folder);
    const languagesOf = (model: Model | null) => (model && model.settings.source !== '' ? [model.settings.source, ...model.settings.languages] : []);
    if (kept && kept.signature === this.#signature(folder, languagesOf(kept.model))) return kept.model;
    // The signature is taken before reading: a change made meanwhile shows as a difference next time.
    for (let attempt = 0; ; attempt += 1) {
      const settings = this.#read(folder, SETTINGS_FILE, readSettings).read;
      const signature = this.#signature(folder, settings.state === 'ok' ? [settings.data.source, ...settings.data.languages] : []);
      const model = this.#load(folder);
      if (attempt < 2 && signature !== this.#signature(folder, languagesOf(model))) continue;
      this.#models.set(folder, { signature, model });
      return model;
    }
  }

  #need(root: string): Model {
    const model = this.#model(root);
    if (!model) throw notFound('no_game_text', 'This project has no game text yet.');
    return model;
  }

  #source(model: Model): ReadonlyMap<string, string> {
    return model.source.state === 'ok' ? model.source.data : new Map();
  }

  #maxFor(note: TextNote | undefined, language: string): number | null {
    return note?.maxBy?.[language] ?? note?.max ?? null;
  }

  #line(model: Model, code: string, key: string, language: Language): TextLine {
    const source = this.#source(model).get(key) ?? '';
    const text = textsOf(language).get(key) ?? '';
    const record = language.records.get(key);
    const status = statusOf(source, text, record);
    const checked = status === 'blank' ? NONE : checkText(source, text, { variables: model.settings.variables, max: this.#maxFor(model.notes.state === 'ok' ? model.notes.data.get(key) : undefined, code) });
    return { key, source, text, status, ...checked, meant: record?.meant !== undefined && record.text === fingerprint(text) };
  }

  /** Every line of a language, in reading order; worked out once for as long as the files stay the same. */
  #rows(model: Model, code: string): TextLine[] {
    const kept = model.rows.get(code);
    if (kept) return kept;
    let rows: TextLine[];
    if (code === model.settings.source) {
      rows = model.keys.map((key) => {
        const source = this.#source(model).get(key)!;
        return { key, source, text: source, status: source === '' ? 'blank' : 'done', ...NONE, meant: false };
      });
    } else {
      const language = model.languages.get(code);
      rows = !language || language.texts.state === 'bad' ? [] : model.keys.map((key) => this.#line(model, code, key, language));
    }
    model.rows.set(code, rows);
    return rows;
  }

  #counts(model: Model, code: string): LanguageCounts {
    const counts: LanguageCounts = { language: code, missing: 0, outdated: 0, unconfirmed: 0, done: 0, broken: 0, reminders: 0 };
    for (const row of this.#rows(model, code)) {
      if (row.status !== 'blank') counts[row.status] += 1;
      if (row.breaks.length > 0 && !row.meant) counts.broken += 1;
      if (row.reminders.length > 0) counts.reminders += 1;
    }
    return counts;
  }

  /** Only the numbers (for the progress and next-step screens as well). Null: no game text, or it cannot be read. */
  summary(root: string): { source: string; lines: number; languages: LanguageCounts[] } | null {
    const model = this.#model(root);
    if (!model || model.settings.source === '') return null;
    return { source: model.settings.source, lines: model.keys.filter((key) => this.#source(model).get(key) !== '').length, languages: model.settings.languages.map((code) => this.#counts(model, code)) };
  }

  overview(root: string, projectId: string): TextOverview {
    const model = this.#model(root);
    const empty: TextOverview = { exists: false, source: '', lines: 0, blank: 0, languages: [], variables: [], exports: [], groups: [], problems: [], recordConflicts: [], strays: [], canUndo: null };
    if (!model) return empty;
    const source = this.#source(model);
    const blank = model.keys.filter((key) => source.get(key) === '').length;
    const groups = [...new Set(model.keys.filter((key) => key.includes('.')).map((key) => `${key.slice(0, key.indexOf('.'))}.`))];
    return {
      exists: true,
      source: model.settings.source,
      lines: model.keys.length - blank,
      blank,
      languages: model.settings.languages.map((code) => this.#counts(model, code)),
      variables: model.settings.variables,
      exports: model.settings.exports,
      groups,
      problems: model.problems,
      recordConflicts: model.recordConflicts,
      strays: this.#strays(model),
      canUndo: this.#lastBackup(root, projectId)?.kind ?? null,
    };
  }

  /** Keys only translations have, and the new key each seems to have been renamed to (same source, nothing there yet). */
  #strays(model: Model): TextOverview['strays'] {
    const source = this.#source(model);
    if (model.source.state !== 'ok') return [];
    const found = new Map<string, { languages: string[]; from: string | null }>();
    for (const [code, language] of model.languages) {
      for (const key of textsOf(language).keys()) {
        if (source.has(key)) continue;
        const one = found.get(key) ?? { languages: [], from: null };
        one.languages.push(code);
        one.from ??= language.records.get(key)?.from ?? null;
        found.set(key, one);
      }
    }
    if (found.size === 0) return [];
    const untranslated = model.keys.filter((key) => [...model.languages.values()].every((language) => (textsOf(language).get(key) ?? '') === ''));
    return [...found].sort(([a], [b]) => byKey(a, b)).map(([key, one]) => {
      const same = one.from === null || one.from === '' ? [] : untranslated.filter((other) => sameText(source.get(other)!, one.from!));
      return { key, languages: one.languages, renamedTo: same.length === 1 ? same[0]! : null };
    });
  }

  #language(model: Model, code: string): void {
    if (code !== model.settings.source && !model.settings.languages.includes(code)) throw notFound('no_such_language', `This project's game text has no language "${code}".`);
  }

  /** The lines of a language that fit, in reading order. `after`: from the line behind this key. */
  list(root: string, ask: { language: string; statuses?: readonly TextStatus[]; broken?: boolean; group?: string; search?: string; keys?: readonly string[]; after?: string; from?: number; count: number }): TextList {
    const model = this.#need(root);
    this.#language(model, ask.language);
    const statuses = ask.statuses && ask.statuses.length > 0 ? new Set(ask.statuses) : null;
    const keys = ask.keys ? new Set(ask.keys) : null;
    const search = ask.search?.trim().toLowerCase() ?? '';
    const fits = this.#rows(model, ask.language).filter(
      (row) =>
        (!statuses || statuses.has(row.status) || (ask.broken === true && row.breaks.length > 0 && !row.meant)) &&
        (statuses !== null || ask.broken !== true || (row.breaks.length > 0 && !row.meant)) &&
        (!ask.group || row.key.startsWith(ask.group)) &&
        (!keys || keys.has(row.key)) &&
        (ask.after === undefined || byKey(row.key, ask.after) > 0) &&
        (search === '' || row.key.toLowerCase().includes(search) || row.source.toLowerCase().includes(search) || row.text.toLowerCase().includes(search)),
    );
    const from = Math.min(Math.max(0, ask.from ?? 0), fits.length);
    return { total: fits.length, from, lines: fits.slice(from, from + ask.count) };
  }

  detail(root: string, projectId: string, key: string): TextDetail {
    const model = this.#need(root);
    const source = this.#source(model).get(key);
    if (source === undefined) throw notFound('no_such_key', 'The game text has no such key.');
    const note = model.notes.state === 'ok' ? model.notes.data.get(key) : undefined;
    return {
      key,
      source,
      sourceRev: revOf(source, source),
      note: note?.note ?? '',
      max: note?.max ?? null,
      maxBy: note?.maxBy ?? {},
      languages: [...model.languages].filter(([, language]) => language.texts.state !== 'bad').map(([code, language]) => {
        const line = this.#line(model, code, key, language);
        const record = language.records.get(key);
        return {
          language: code,
          text: line.text,
          status: line.status,
          before: line.text !== '' && record && !sameText(record.from, source) ? record.from : null,
          earlier: line.status === 'done' || line.status === 'blank' ? null : this.#earlier(projectId, code, key, source, line.text),
          breaks: line.breaks,
          reminders: line.reminders,
          meant: line.meant ? record!.meant! : null,
          rev: revOf(source, line.text),
        };
      }),
    };
  }

  /** What a member is given for a line: its own fields and the source it was translated from. */
  beforeOf(root: string, language: string, key: string): string | null {
    const model = this.#need(root);
    const record = model.languages.get(language)?.records.get(key);
    const source = this.#source(model).get(key);
    return record && source !== undefined && !sameText(record.from, source) ? record.from : null;
  }
  noteOf(root: string, key: string, language: string): { note: string; max: number | null } {
    const model = this.#need(root);
    const note = model.notes.state === 'ok' ? model.notes.data.get(key) : undefined;
    return { note: note?.note ?? '', max: this.#maxFor(note, language) };
  }

  /** The whole text, for an export. Refused while a file it needs cannot be read. */
  everything(root: string): { settings: TextSettings; keys: string[]; source: ReadonlyMap<string, string>; texts: Map<string, ReadonlyMap<string, string>>; notes: ReadonlyMap<string, TextNote> } {
    const model = this.#need(root);
    if (model.problems.length > 0) throw this.#blocked(model.problems[0]!);
    return { settings: model.settings, keys: model.keys, source: this.#source(model), texts: new Map([...model.languages].map(([code, language]) => [code, textsOf(language)])), notes: model.notes.state === 'ok' ? model.notes.data : new Map() };
  }

  /** Why a language's lines cannot be counted now (its file or the source's is damaged), as the error to answer with. */
  problemWith(root: string, language: string): ApiError | null {
    const { problems, settings } = this.#need(root);
    const files = [SETTINGS_FILE, `${settings.source}.json`, `${language}.json`].map((name) => `${TEXT_FOLDER}/${name}`);
    const problem = problems.find((one) => files.includes(one.file));
    return problem ? this.#blocked(problem) : null;
  }

  #blocked(problem: FileProblem): ApiError {
    return new ApiError(409, 'text_file_problem', `${problem.file} cannot be used as it is (${problem.code}).`, { file: problem.file, line: problem.line ?? 0 });
  }

  // ---- history ----

  #earlier(projectId: string, language: string, key: string, source: string, now: string): string | null {
    const rows = this.#o.db.prepare('SELECT source, text FROM game_text_history WHERE project_id = ? AND language = ? AND key = ? ORDER BY id DESC').all(projectId, language, key) as Array<{ source: string; text: string }>;
    return rows.find((row) => sameText(row.source, source) && row.text !== now)?.text ?? null;
  }

  #remember(projectId: string, pairs: Array<{ language: string; key: string; source: string; text: string }>): void {
    const db = this.#o.db;
    const last = db.prepare('SELECT source, text FROM game_text_history WHERE project_id = ? AND language = ? AND key = ? ORDER BY id DESC LIMIT 1');
    const add = db.prepare('INSERT INTO game_text_history (project_id, language, key, source, text, at) VALUES (?, ?, ?, ?, ?, ?)');
    const trim = db.prepare('DELETE FROM game_text_history WHERE project_id = ?1 AND language = ?2 AND key = ?3 AND id NOT IN (SELECT id FROM game_text_history WHERE project_id = ?1 AND language = ?2 AND key = ?3 ORDER BY id DESC LIMIT ?4)');
    const at = this.#now();
    for (const pair of pairs) {
      const before = last.get(projectId, pair.language, pair.key) as { source: string; text: string } | undefined;
      if (before && before.source === pair.source && before.text === pair.text) continue;
      add.run(projectId, pair.language, pair.key, pair.source, pair.text, at);
      trim.run(projectId, pair.language, pair.key, HISTORY_KEPT);
    }
  }

  #transaction(run: () => void): void {
    this.#o.db.exec('SAVEPOINT game_text');
    try {
      run();
      this.#o.db.exec('RELEASE game_text');
    } catch (error) {
      this.#o.db.exec('ROLLBACK TO game_text');
      this.#o.db.exec('RELEASE game_text');
      throw error;
    }
  }

  // ---- writing ----

  /**
   * Copies of the maps to change, and one way to put them on disk. The files are looked at again right before: if
   * another program wrote one since they were read, nothing is written and the whole change is worked out again.
   */
  #change<T>(root: string, projectId: string, work: (draft: Draft) => T): T {
    const folder = this.folder(root);
    for (let attempt = 0; ; attempt += 1) {
      const model = this.#need(root);
      if (model.settings.source === '') throw this.#blocked(model.problems[0]!);
      const signature = this.#models.get(folder)!.signature;
      const draft = new Draft(model);
      const answer = work(draft);
      const all = [model.settings.source, ...model.settings.languages];
      if (this.#signature(folder, all) !== signature) {
        if (attempt < 3) continue;
        throw conflict('text_files_changing', 'The game text files keep changing on disk. Try again in a moment.');
      }
      const wrote = draft.save(folder);
      if (draft.pairs.length > 0 || draft.sourceEdits.length > 0) {
        this.#transaction(() => {
          this.#remember(projectId, draft.pairs);
          const add = this.#o.db.prepare('INSERT INTO game_text_source_edits (project_id, quest_id, member_id, key, kind, before, after, at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)');
          const at = this.#now();
          for (const edit of draft.sourceEdits) add.run(projectId, edit.by.questId, edit.by.memberId, edit.key, edit.kind, edit.before, edit.after, at);
        });
      }
      if (wrote) {
        this.#models.delete(folder);
        this.#o.changed?.(projectId);
      }
      return answer;
    }
  }

  /** Saves lines, each on its own: one that is refused does not hold the others back. */
  write(root: string, projectId: string, items: readonly WriteItem[], by: Writer): WriteOutcome[] {
    return this.#change(root, projectId, (draft) => items.map((item) => this.#writeOne(draft, item, by)));
  }

  #writeOne(draft: Draft, item: WriteItem, by: Writer): WriteOutcome {
    const { key, language, text } = item;
    const { model } = draft;
    const refuse = (code: Extract<WriteOutcome, { saved: false }>['code'], more: object = {}): WriteOutcome => ({ key, language, saved: false, code, ...more });
    if (text.length > TEXT_MAX || (item.note?.length ?? 0) > NOTE_MAX) return refuse('too_long');
    // A note that cannot be kept is said, not dropped.
    if (model.notes.state === 'bad' && (item.note !== undefined || item.max !== undefined)) return refuse('file_has_problem');
    const isSource = language === model.settings.source;
    if (!isSource && !model.languages.has(language)) return refuse('no_such_language');
    if (model.source.state === 'bad' || draft.locked(language)) return refuse('file_has_problem');
    const source = draft.source.get(key);
    const now = () => ({ source: source ?? '', text: isSource ? (source ?? '') : (draft.texts(language).get(key) ?? '') });
    const current = now();
    const rev = revOf(current.source, current.text);
    const stale = () => refuse(item.rev === undefined ? 'rev_needed' : 'text_changed', { ...current, rev });

    if (isSource) {
      const added = source === undefined;
      if (added && keyProblem(key)) return refuse('bad_key');
      if (!added && item.rev !== rev) return stale();
      const makesOutdated: string[] = [];
      if (added || source !== text) {
        draft.settleAll();
        for (const [code, one] of model.languages) {
          if (one.texts.state === 'bad' || added) continue;
          const old = draft.texts(code).get(key) ?? '';
          if (statusOf(source, old, draft.records(code).get(key)) === 'done') {
            draft.pairs.push({ language: code, key, source, text: old });
            if (!sameText(source, text)) makesOutdated.push(code);
          }
        }
        draft.setSource(key, text);
        draft.sourceEdits.push({ key, kind: added ? 'added' : 'changed', before: source ?? '', after: text, by });
        if (added) draft.added.add(key);
      }
      draft.setNote(key, item);
      return { key, language, saved: true, rev: revOf(text, text), ...(makesOutdated.length > 0 ? { makesOutdated } : {}) };
    }

    if (source === undefined) return refuse('no_such_key');
    // A key added in this same batch has no rev to send back yet.
    if (item.rev !== rev && !(item.rev === undefined && draft.added.has(key) && current.text === '')) {
      if (item.rev !== undefined && !sawSource(item.rev, source)) return refuse('source_changed', { ...current, rev });
      return stale();
    }
    const note = model.notes.state === 'ok' ? draft.notes.get(key) : undefined;
    const { breaks } = checkText(source, text, { variables: model.settings.variables, max: this.#maxFor(note, language) });
    const meant = item.onPurpose?.trim() ?? '';
    if (breaks.length > 0 && by.memberId !== null && meant === '') return refuse('breaks_text', { breaks });
    draft.settle(language);
    const records = draft.records(language);
    const record = records.get(key);
    if (current.text !== '' && record && record.text === fingerprint(current.text)) draft.pairs.push({ language, key, source: record.from, text: current.text });
    draft.setText(language, key, text);
    if (text === '') records.delete(key);
    else {
      const kept = meant !== '' ? meant : record?.text === fingerprint(text) ? record.meant : undefined;
      records.set(key, { from: source, text: fingerprint(text), ...(breaks.length > 0 && kept !== undefined ? { meant: kept } : {}) });
      draft.pairs.push({ language, key, source, text });
    }
    draft.touchRecords(language);
    draft.setNote(key, item);
    return { key, language, saved: true, rev: revOf(source, text) };
  }

  /** 照舊 / these were made from the source as it is now: the records take today's source. */
  confirm(root: string, projectId: string, language: string, which: { keys?: readonly string[]; statuses: readonly TextStatus[] }): { confirmed: number } {
    return this.#change(root, projectId, (draft) => {
      this.#language(draft.model, language);
      if (language === draft.model.settings.source) return { confirmed: 0 };
      this.#writable(draft, [language]);
      const keys = which.keys ? new Set(which.keys) : null;
      const records = draft.records(language);
      let confirmed = 0;
      for (const row of this.#rows(draft.model, language)) {
        if (!which.statuses.includes(row.status) || row.text === '' || row.status === 'blank' || (keys && !keys.has(row.key))) continue;
        records.set(row.key, { from: row.source, text: fingerprint(row.text), ...(row.meant ? { meant: records.get(row.key)!.meant! } : {}) });
        draft.pairs.push({ language, key: row.key, source: row.source, text: row.text });
        confirmed += 1;
      }
      if (confirmed > 0) draft.touchRecords(language);
      return { confirmed };
    });
  }

  /** 這是故意的: the break of this very text is meant; another text is checked again. */
  markMeant(root: string, projectId: string, language: string, key: string, why: string): void {
    this.#change(root, projectId, (draft) => {
      this.#language(draft.model, language);
      this.#writable(draft, [language]);
      const text = draft.texts(language).get(key) ?? '';
      const record = draft.records(language).get(key);
      if (text === '' || !record) throw conflict('not_confirmed_line', 'Say first which source this translation was made from.');
      draft.settle(language);
      const now = draft.records(language).get(key);
      if (!now) throw conflict('not_confirmed_line', 'Say first which source this translation was made from.');
      draft.records(language).set(key, { ...now, meant: why });
      draft.touchRecords(language);
    });
  }

  setNote(root: string, projectId: string, key: string, note: { note?: string; max?: number | null; maxBy?: Record<string, number> }): void {
    this.#change(root, projectId, (draft) => {
      if (!draft.source.has(key)) throw notFound('no_such_key', 'The game text has no such key.');
      if (draft.model.notes.state === 'bad') throw this.#blocked(draft.model.problems.find((one) => one.file.endsWith(`/${NOTES_FILE}`))!);
      if (note.note !== undefined && note.note.length > NOTE_MAX) throw unprocessable('note_too_long', `A note is at most ${NOTE_MAX} characters.`);
      draft.setNote(key, note);
    });
  }

  #writable(draft: Draft, languages: readonly string[]): void {
    for (const code of languages) {
      if (!draft.locked(code)) continue;
      const { model } = draft;
      if (model.recordConflicts.includes(code)) throw this.#blocked({ file: `${TEXT_FOLDER}/${RECORDS_FOLDER}/${code}.json`, code: 'conflict', line: null });
      throw this.#blocked(model.problems.find((one) => one.file.endsWith(`/${code}.json`)) ?? { file: `${TEXT_FOLDER}/${code}.json`, code: 'syntax', line: null });
    }
    if (draft.model.source.state === 'bad') throw this.#blocked(draft.model.problems[0]!);
  }

  /** Renames a key everywhere: source, translations, records, notes. The game's code still has the old name. */
  rename(root: string, projectId: string, from: string, to: string): void {
    if (keyProblem(to)) throw unprocessable('bad_key', 'A key is one line of 1 to 200 characters, with no space at its ends.');
    this.#kept(root, projectId, 'rename', () =>
      this.#change(root, projectId, (draft) => {
        this.#writable(draft, [...draft.model.languages.keys()]);
        const codes = [...draft.model.languages.keys()];
        const inSource = draft.source.has(from);
        if (!inSource && !codes.some((code) => draft.texts(code).has(from))) throw notFound('no_such_key', 'The game text has no such key.');
        // A key only translations have is moved onto the new key the user made in the source.
        if (inSource && draft.source.has(to)) throw conflict('key_taken', 'Another line has this key.');
        if (codes.some((code) => (draft.texts(code).get(to) ?? '') !== '' && draft.texts(code).has(from))) throw conflict('key_taken', 'Another line has this key.');
        draft.settleAll();
        if (inSource) draft.setSource(to, draft.source.get(from)!, from);
        for (const code of codes) {
          const text = draft.texts(code).get(from);
          if (text === undefined) continue;
          draft.setText(code, to, text, from);
          const records = draft.records(code);
          const record = records.get(from);
          records.delete(from);
          if (record) records.set(to, record);
          draft.touchRecords(code);
        }
        draft.moveNote(from, to);
      }),
    );
  }

  /** Deletes lines everywhere (also the ones only translations have). */
  remove(root: string, projectId: string, keys: readonly string[]): void {
    this.#kept(root, projectId, 'delete', () =>
      this.#change(root, projectId, (draft) => {
        const codes = [...draft.model.languages.keys()];
        this.#writable(draft, codes);
        for (const key of keys) {
          draft.dropSource(key);
          for (const code of codes) draft.drop(code, key);
          draft.moveNote(key, null);
        }
      }),
    );
  }

  /** What an import decided (import.ts): the whole change at once, kept for 復原. */
  take(root: string, projectId: string, by: Writer, change: { source: ReadonlyMap<string, string>; texts: ReadonlyMap<string, ReadonlyMap<string, { text: string; from: string | null }>>; notes: ReadonlyMap<string, TextNote> }): void {
    this.#kept(root, projectId, 'import', () =>
      this.#change(root, projectId, (draft) => {
        this.#writable(draft, [...change.texts.keys()]);
        draft.settleAll();
        for (const [key, text] of change.source) {
          const before = draft.source.get(key);
          if (before === text) continue;
          if (before !== undefined) {
            for (const code of draft.model.languages.keys()) {
              const old = draft.texts(code).get(key) ?? '';
              if (statusOf(before, old, draft.records(code).get(key)) === 'done') draft.pairs.push({ language: code, key, source: before, text: old });
            }
          }
          draft.setSource(key, text);
          draft.sourceEdits.push({ key, kind: before === undefined ? 'added' : 'changed', before: before ?? '', after: text, by });
        }
        for (const [code, lines] of change.texts) {
          const records = draft.records(code);
          for (const [key, { text, from }] of lines) {
            const old = draft.texts(code).get(key) ?? '';
            const record = records.get(key);
            if (old !== '' && record) draft.pairs.push({ language: code, key, source: record.from, text: old });
            draft.setText(code, key, text);
            if (from === null) records.delete(key);
            else {
              records.set(key, { from, text: fingerprint(text) });
              draft.pairs.push({ language: code, key, source: from, text });
            }
          }
          draft.touchRecords(code);
        }
        for (const [key, note] of change.notes) draft.setNote(key, note);
      }),
    );
  }

  // ---- the folder itself ----

  /** 開始整理: the settings and an empty file where there is none. Language files already there are kept as they are. */
  create(root: string, projectId: string, input: { source: string; languages: readonly string[] }): void {
    const folder = this.folder(root);
    if (existsSync(path.join(folder, SETTINGS_FILE))) throw conflict('game_text_exists', 'This project already has game text.');
    const languages = this.#codes(input.source, input.languages);
    mkdirSync(folder, { recursive: true });
    const source = this.#read(folder, `${input.source}.json`, readTexts).read;
    for (const code of [input.source, ...languages]) if (!existsSync(path.join(folder, `${code}.json`))) writeFile(path.join(folder, `${code}.json`), writeTexts(new Map()));
    writeFile(path.join(folder, SETTINGS_FILE), writeSettings({ source: input.source, languages, variables: source.state === 'ok' ? stylesOf(source.data) : ['brace'], exports: [] }));
    this.#models.delete(folder);
    this.#o.changed?.(projectId);
  }

  #codes(source: unknown, languages: readonly unknown[]): string[] {
    const all = [source, ...languages];
    const invalid = all.find((code) => !languageCodeOk(code) || `${code.toLowerCase()}.json` === NOTES_FILE);
    if (invalid !== undefined) throw unprocessable('bad_language', 'A language is a code such as zh-TW, en or ja.', { language: String(invalid) });
    if (new Set(all.map((code) => (code as string).toLowerCase())).size !== all.length) throw conflict('language_taken', 'This language is already there.');
    return languages as string[];
  }

  /** Languages, variable styles, export places. A language taken off the list keeps its files. */
  setSettings(root: string, projectId: string, change: { languages?: readonly string[]; variables?: readonly unknown[]; exports?: readonly TextExport[] }): void {
    const folder = this.folder(root);
    const model = this.#need(root);
    if (model.settings.source === '') throw this.#blocked(model.problems[0]!);
    const languages = change.languages ? this.#codes(model.settings.source, change.languages) : model.settings.languages;
    const variables = change.variables ? VARIABLE_STYLES.filter((style) => change.variables!.includes(style)) : model.settings.variables;
    for (const code of languages) if (!existsSync(path.join(folder, `${code}.json`))) writeFile(path.join(folder, `${code}.json`), writeTexts(new Map()));
    writeFile(path.join(folder, SETTINGS_FILE), writeSettings({ source: model.settings.source, languages, variables, exports: change.exports ? [...change.exports] : model.settings.exports }));
    this.#models.delete(folder);
    this.#o.changed?.(projectId);
  }

  /** 整理紀錄檔: a based-on file with git's marks written again from the entries that fit the translations. */
  tidyRecords(root: string, projectId: string, language: string): void {
    const folder = this.folder(root);
    const model = this.#need(root);
    if (!model.recordConflicts.includes(language)) throw conflict('nothing_to_tidy', 'This record file has no conflict.');
    const file = path.join(folder, RECORDS_FOLDER, `${language}.json`);
    const text = decode(readFileSync(file));
    if (text === null || conflictLine(text) === null) throw conflict('nothing_to_tidy', 'This record file has no conflict.');
    if (model.languages.get(language)!.texts.state === 'bad') throw this.#blocked(model.problems.find((one) => one.file === `${TEXT_FOLDER}/${language}.json`)!);
    writeFile(file, writeRecords(model.languages.get(language)!.records));
    this.#models.delete(folder);
    this.#o.changed?.(projectId);
  }

  // ---- undo ----

  #backupDir(projectId: string): string {
    return path.join(this.#o.backups, projectId.replace(/[^\w-]/g, '_'));
  }
  #hashes(folder: string): Record<string, string> {
    const found: Record<string, string> = {};
    for (const sub of ['', RECORDS_FOLDER]) {
      const place = path.join(folder, sub);
      if (!existsSync(place)) continue;
      for (const entry of readdirSync(place, { withFileTypes: true })) if (entry.isFile() && entry.name.endsWith('.json')) found[sub ? `${sub}/${entry.name}` : entry.name] = sha256(readFileSync(path.join(place, entry.name)));
    }
    return found;
  }

  /** Runs a large change with the folder's files copied first; a change that failed leaves no copy behind. */
  #kept<T>(root: string, projectId: string, kind: UndoKind, run: () => T): T {
    const folder = this.folder(root);
    this.#need(root);
    const dir = this.#backupDir(projectId);
    mkdirSync(dir, { recursive: true });
    const numbers = readdirSync(dir).map(Number).filter((n) => Number.isInteger(n) && n > 0).sort((a, b) => a - b);
    const place = path.join(dir, String((numbers.at(-1) ?? 0) + 1));
    const before = Object.keys(this.#hashes(folder));
    for (const name of before) {
      mkdirSync(path.dirname(path.join(place, name)), { recursive: true });
      writeFileSync(path.join(place, name), readFileSync(path.join(folder, name)));
    }
    try {
      const answer = run();
      writeFileSync(path.join(place, 'undo'), JSON.stringify({ kind, root, files: before, after: this.#hashes(folder) }));
      for (const old of numbers.slice(0, Math.max(0, numbers.length + 1 - BACKUPS_KEPT))) rmSync(path.join(dir, String(old)), { recursive: true, force: true });
      return answer;
    } catch (error) {
      rmSync(place, { recursive: true, force: true });
      throw error;
    }
  }

  /** The last large change, when the files are still exactly as it left them. */
  #lastBackup(root: string, projectId: string): { kind: UndoKind; files: string[]; place: string } | null {
    const dir = this.#backupDir(projectId);
    if (!existsSync(dir)) return null;
    const last = Math.max(0, ...readdirSync(dir).map(Number).filter(Number.isInteger));
    try {
      const place = path.join(dir, String(last));
      const kept = JSON.parse(readFileSync(path.join(place, 'undo'), 'utf8')) as { kind: UndoKind; root: string; files: string[]; after: Record<string, string> };
      const now = this.#hashes(this.folder(root));
      const same = kept.root === root && Object.keys(now).length === Object.keys(kept.after).length && Object.entries(now).every(([name, hash]) => kept.after[name] === hash);
      return same ? { kind: kept.kind, files: kept.files, place } : null;
    } catch {
      return null;
    }
  }

  undo(root: string, projectId: string): void {
    const last = this.#lastBackup(root, projectId);
    if (!last) throw conflict('cannot_undo', 'The files changed since, so this cannot be undone here.');
    const folder = this.folder(root);
    for (const name of Object.keys(this.#hashes(folder))) if (!last.files.includes(name)) rmSync(path.join(folder, name), { force: true });
    // Byte for byte: a file the user wrote may be UTF-16.
    for (const name of last.files) {
      const bytes = readFileSync(path.join(last.place, name));
      const file = path.join(folder, name);
      if (existsSync(file) && bytes.equals(readFileSync(file))) continue;
      mkdirSync(path.dirname(file), { recursive: true });
      writeFileSync(file, bytes);
    }
    rmSync(last.place, { recursive: true, force: true });
    this.#models.delete(folder);
    this.#o.changed?.(projectId);
  }
}

/** One change being worked out: copies of the maps it touches, and which files to write. */
class Draft {
  readonly model: Model;
  readonly pairs: Array<{ language: string; key: string; source: string; text: string }> = [];
  readonly sourceEdits: Array<{ key: string; kind: 'added' | 'changed'; before: string; after: string; by: Writer }> = [];
  readonly added = new Set<string>();
  #source: Map<string, string> | null = null;
  #notes: Map<string, TextNote> | null = null;
  #texts = new Map<string, Map<string, string>>();
  #records = new Map<string, Map<string, TextRecord>>();
  #writeRecords = new Set<string>();
  #settled = new Set<string>();

  constructor(model: Model) {
    this.model = model;
  }

  locked(language: string): boolean {
    return this.model.languages.get(language)?.locked === true;
  }
  get source(): ReadonlyMap<string, string> {
    return this.#source ?? (this.model.source.state === 'ok' ? this.model.source.data : new Map());
  }
  get notes(): ReadonlyMap<string, TextNote> {
    return this.#notes ?? (this.model.notes.state === 'ok' ? this.model.notes.data : new Map());
  }
  texts(language: string): ReadonlyMap<string, string> {
    return this.#texts.get(language) ?? textsOf(this.model.languages.get(language)!);
  }
  records(language: string): Map<string, TextRecord> {
    let records = this.#records.get(language);
    if (!records) this.#records.set(language, (records = new Map(this.model.languages.get(language)!.records)));
    return records;
  }
  touchRecords(language: string): void {
    this.#writeRecords.add(language);
  }

  settle(language: string): void {
    if (this.#settled.has(language) || this.locked(language)) return;
    this.#settled.add(language);
    if (settle(this.source, this.texts(language), this.records(language))) this.touchRecords(language);
  }
  settleAll(): void {
    for (const code of this.model.languages.keys()) this.settle(code);
  }

  setSource(key: string, text: string, insteadOf?: string): void {
    this.#source ??= new Map(this.source);
    if (insteadOf !== undefined) this.#source.delete(insteadOf);
    this.#source.set(key, text);
  }
  dropSource(key: string): void {
    if (!this.source.has(key)) return;
    this.#source ??= new Map(this.source);
    this.#source.delete(key);
  }
  setText(language: string, key: string, text: string, insteadOf?: string): void {
    let texts = this.#texts.get(language);
    if (!texts) this.#texts.set(language, (texts = new Map(this.texts(language))));
    if (insteadOf !== undefined) texts.delete(insteadOf);
    if (text === '') texts.delete(key);
    else texts.set(key, text);
  }
  drop(language: string, key: string): void {
    if (this.texts(language).has(key)) this.setText(language, key, '');
    if (this.records(language).delete(key)) this.touchRecords(language);
  }
  setNote(key: string, change: { note?: string; max?: number | null; maxBy?: Record<string, number> }): void {
    if (this.model.notes.state === 'bad' || (change.note === undefined && change.max === undefined && change.maxBy === undefined)) return;
    const next: TextNote = { ...this.notes.get(key) };
    if (change.note !== undefined) next.note = change.note.trim().slice(0, NOTE_MAX);
    if (change.max !== undefined) next.max = change.max ?? undefined;
    if (change.maxBy !== undefined) next.maxBy = change.maxBy;
    if (!next.note) delete next.note;
    if (!next.max) delete next.max;
    if (!next.maxBy || Object.keys(next.maxBy).length === 0) delete next.maxBy;
    this.#notes ??= new Map(this.notes);
    if (Object.keys(next).length === 0) this.#notes.delete(key);
    else this.#notes.set(key, next);
  }
  moveNote(from: string, to: string | null): void {
    const note = this.notes.get(from);
    if (!note || this.model.notes.state === 'bad') return;
    this.#notes ??= new Map(this.notes);
    this.#notes.delete(from);
    if (to !== null && !this.#notes.has(to)) this.#notes.set(to, note);
  }

  /** Texts first, then the records: stopped in between, a line is at worst "unconfirmed", never wrongly done. */
  save(folder: string): boolean {
    const { settings } = this.model;
    if (this.#source) writeFile(path.join(folder, `${settings.source}.json`), writeTexts(this.#source));
    for (const [code, texts] of this.#texts) writeFile(path.join(folder, `${code}.json`), writeTexts(texts));
    for (const code of this.#writeRecords) writeFile(path.join(folder, RECORDS_FOLDER, `${code}.json`), writeRecords(this.records(code)));
    if (this.#notes) writeFile(path.join(folder, NOTES_FILE), writeNotes(this.#notes));
    return this.#source !== null || this.#texts.size > 0 || this.#writeRecords.size > 0 || this.#notes !== null;
  }
}
