import { createHash } from 'node:crypto';
import { existsSync, readFileSync, statSync } from 'node:fs';
import path from 'node:path';
import type { DatabaseSync } from 'node:sqlite';
import { perLanguage, type ExportFile, type ExportPreview, type ExportProblem, type ExportResult, type TextExport } from '../../shared/game-text.ts';
import { realPlace } from '../design/store.ts';
import { looksLikeFormula, readCsv, writeCsv } from './csv.ts';
import { cocosRows, readUnityTemplate, unityRows, type UnityTemplate } from './engines.ts';
import { decode, TEXT_FOLDER, writeTexts } from './format.ts';
import { writeFile, type GameTextStore } from './store.ts';

// The game's text written where the game reads it. The places come from game-text.json, which may be someone else's:
// only a relative path whose real place is in the project, only .json and .csv, never game-text/ itself or a folder
// that begins with a dot. A file LUDYN did not write is asked about first.

type Everything = ReturnType<GameTextStore['everything']>;

/** Where the game's text is kept, and the project its exports are written into; one folder when it is kept there. */
export type TextFolders = string | { text: string; project: string };
const both = (folders: TextFolders) => (typeof folders === 'string' ? { text: folders, project: folders } : folders);

const inside = (root: string, place: string): string | null => {
  const relative = path.relative(realPlace(root).toLowerCase(), realPlace(place).toLowerCase());
  return relative === '' || relative === '..' || relative.startsWith(`..${path.sep}`) || path.isAbsolute(relative) ? null : relative;
};

const DEVICE = /^(?:con|prn|aux|nul|com\d|lpt\d)(?:\.|$)/i;

/** The place checked: its path with forward slashes ({lang} still in it), or why it is refused. */
export function placeOf(root: string, target: TextExport, languages: readonly string[]): { to: string } | { problem: ExportProblem } {
  const to = target.to.trim().replaceAll('\\', '/').replace(/^\.\//, '');
  const parts = to.split('/');
  if (to === '' || to.startsWith('/') || /^[A-Za-z]:/.test(to) || parts.some((part) => part === '' || part.startsWith('.') || /[. ]$/.test(part) || DEVICE.test(part) || /[<>:"|?*\u0000-\u001f]/.test(part))) return { problem: 'place_outside' };
  if (path.extname(to).toLowerCase() !== (target.format === 'json' ? '.json' : '.csv')) return { problem: 'place_kind' };
  // A file for each language, or one for all of them.
  if (to.includes('{lang}') !== perLanguage(target.format)) return { problem: 'place_language' };
  // Each language's own place: only one of the folders may be a link that leads out.
  for (const code of languages) {
    const place = path.join(root, ...to.replaceAll('{lang}', code).split('/'));
    const relative = inside(root, place);
    if (relative === null) return { problem: 'place_outside' };
    // Also through a link: the sources are never an export's place, nor is git's or another tool's folder.
    if (relative.split(path.sep).some((part) => part.startsWith('.'))) return { problem: 'place_outside' };
    if (inside(path.join(root, TEXT_FOLDER), place) !== null) return { problem: 'place_taken' };
  }
  return { to };
}

/** Flat keys as a tree: menu.start → { "menu": { "start": … } }. Returns the key that is both a text and a group, if any. */
export function nest(texts: ReadonlyMap<string, string>): { tree: object } | { clash: string } {
  // No prototype: a key called __proto__ is a key like the others.
  const tree = Object.create(null) as Record<string, unknown>;
  for (const key of [...texts.keys()].sort((a, b) => (a < b ? -1 : 1))) {
    const parts = key.split('.');
    let at = tree;
    for (const [n, part] of parts.slice(0, -1).entries()) {
      at[part] ??= Object.create(null);
      if (typeof at[part] === 'string') return { clash: parts.slice(0, n + 1).join('.') };
      at = at[part] as Record<string, unknown>;
    }
    const last = parts.at(-1)!;
    if (at[last] !== undefined) return { clash: key };
    at[last] = texts.get(key)!;
  }
  return { tree };
}

/** What a language's file holds: a line without a translation gets the source or is left out; one without a source is left out. */
function linesFor(all: Everything, language: string, missing: TextExport['missing']): Map<string, string> {
  const texts = language === all.settings.source ? all.source : all.texts.get(language)!;
  const lines = new Map<string, string>();
  for (const key of all.keys) {
    const source = all.source.get(key)!;
    if (source === '') continue;
    const text = texts.get(key) ?? '';
    if (text !== '') lines.set(key, text);
    else if (missing === 'source') lines.set(key, source);
  }
  return lines;
}

/** The user's CSV from Unity, read again at each export: it may have been exported again since. */
function templateOf(root: string, target: TextExport): UnityTemplate | null | { problem: ExportProblem } {
  if (target.template === undefined) return null;
  // The same rules as a place to write: in the project, a .csv, through no link that leads out.
  const place = placeOf(root, { ...target, to: target.template }, ['en']);
  if ('problem' in place) return place;
  const file = path.join(root, ...place.to.split('/'));
  if (!existsSync(file) || !statSync(file).isFile()) return { problem: 'template_missing' };
  if (statSync(file).size > 10 * 1024 * 1024) return { problem: 'template_unreadable' };
  const text = decode(readFileSync(file));
  const read = text === null ? null : readCsv(text);
  return (read?.state === 'ok' ? readUnityTemplate(read.rows) : null) ?? { problem: 'template_unreadable' };
}

type Built = { files: Array<{ file: string; text: string }>; lacking?: string[] } | { problem: ExportProblem; detail?: string };

function build(root: string, all: Everything, target: TextExport, to: string): Built {
  const languages = [all.settings.source, ...all.settings.languages];
  if (target.format === 'unity' || target.format === 'cocos') {
    const made = new Map(languages.map((code) => [code, linesFor(all, code, target.missing)]));
    const lines = { source: all.settings.source, languages: all.settings.languages, keys: all.keys.filter((key) => all.source.get(key) !== ''), textOf: (code: string, key: string) => made.get(code)!.get(key) ?? '' };
    if (target.format === 'cocos') return { files: all.settings.languages.map((code) => ({ file: to.replaceAll('{lang}', code), text: writeCsv(cocosRows(lines, code), target.bom) })) };
    const template = templateOf(root, target);
    if (template && 'problem' in template) return template;
    const { rows, lacking } = unityRows(lines, template);
    return { files: [{ file: to, text: writeCsv(rows, target.bom) }], ...(lacking.length > 0 ? { lacking } : {}) };
  }
  if (target.format === 'csv') {
    const rows = all.keys.map((key) => {
      const note = all.notes.get(key);
      const source = all.source.get(key)!;
      return [key, ...languages.map((code) => (code === all.settings.source ? source : all.texts.get(code)!.get(key) || (target.missing === 'source' ? source : ''))), note?.note ?? '', note?.max ? String(note.max) : ''];
    });
    return { files: [{ file: to, text: writeCsv([['key', ...languages, 'note', 'max'], ...rows], target.bom) }] };
  }
  const files: Array<{ file: string; text: string }> = [];
  for (const code of languages) {
    const lines = linesFor(all, code, target.missing);
    const tree = target.nested ? nest(lines) : null;
    if (tree && 'clash' in tree) return { problem: 'nested_clash', detail: tree.clash };
    files.push({ file: to.replaceAll('{lang}', code), text: tree ? `${JSON.stringify(tree.tree, null, 2)}\n` : writeTexts(lines) });
  }
  return { files };
}

/** git may have changed the newlines of a file LUDYN wrote: it is still the same text. */
const sha = (text: string) => createHash('sha256').update(text.replaceAll('\r\n', '\n')).digest('hex');

export class GameTextExports {
  #db: DatabaseSync;
  #store: GameTextStore;

  constructor(db: DatabaseSync, store: GameTextStore) {
    this.#db = db;
    this.#store = store;
  }

  #stateOf(root: string, projectId: string, file: string, text: string): ExportFile['state'] {
    const place = path.join(root, ...file.split('/'));
    if (!existsSync(place)) return 'new';
    // A folder of that name, or a file far larger than any export: not LUDYN's.
    const stat = statSync(place);
    if (!stat.isFile() || stat.size > 100 * 1024 * 1024) return 'theirs';
    const there = readFileSync(place, 'utf8');
    if (sha(there) === sha(text)) return 'same';
    return this.#db.prepare('SELECT 1 FROM game_text_exports WHERE project_id = ? AND file = ? AND sha256 = ?').get(projectId, file, sha(there)) ? 'ours' : 'theirs';
  }

  #work(folders: TextFolders, projectId: string, targets: readonly TextExport[]) {
    const { text, project: root } = both(folders);
    const all = this.#store.everything(text);
    const taken = new Set<string>();
    return targets.map((target) => {
      const place = placeOf(root, target, [all.settings.source, ...all.settings.languages]);
      if ('problem' in place) return { target, problem: place.problem, files: [] };
      const made = build(root, all, target, place.to);
      if ('problem' in made) return { target, ...made, files: [] };
      const { files: built, lacking } = made;
      // Two exports to one file: the second would write over the first each time.
      const real = built.map((one) => realPlace(path.join(root, ...one.file.split('/'))).toLowerCase());
      if (real.some((one) => taken.has(one)) || new Set(real).size !== real.length) return { target, problem: 'place_taken' as const, files: [] };
      for (const one of real) taken.add(one);
      return { target, problem: null, ...(lacking ? { lacking } : {}), files: built.map((one) => ({ ...one, state: this.#stateOf(root, projectId, one.file, one.text) })) };
    });
  }

  /** What would be written. `targets`: the ones being set up; without them, the saved ones. */
  preview(folders: TextFolders, projectId: string, targets?: readonly TextExport[]): ExportPreview {
    const text = both(folders).text;
    const all = this.#store.everything(text);
    const places = targets ?? all.settings.exports;
    const csv = places.some((one) => one.format === 'csv');
    return {
      targets: this.#work(folders, projectId, places).map(({ files, ...one }) => ({ ...one, files: files.map(({ file, state }) => ({ file, state })) })),
      languages: this.#store.summary(text)?.languages ?? [],
      smart: places.some((one) => one.format === 'unity') ? [...all.source.values()].filter((text) => /\{[^{}]+\}/.test(text)).length : 0,
      formulas: csv ? [all.source, ...all.texts.values()].reduce((sum, texts) => sum + [...texts.values()].filter(looksLikeFormula).length, 0) : 0,
    };
  }

  /** Writes the saved exports. Somebody else's file is written over only when the user agreed to that very file. */
  run(folders: TextFolders, projectId: string, agreed: readonly string[] = []): ExportResult {
    const { text: from, project: root } = both(folders);
    const result: ExportResult = { written: [], same: [], kept: [], problems: [] };
    const note = this.#db.prepare('INSERT OR IGNORE INTO game_text_exports (project_id, file, sha256, at) VALUES (?, ?, ?, ?)');
    for (const one of this.#work(folders, projectId, this.#store.everything(from).settings.exports)) {
      const { target, files } = one;
      if (one.problem !== null) result.problems.push({ to: target.to, problem: one.problem, ...(one.detail === undefined ? {} : { detail: one.detail }) });
      else if (one.lacking) (result.lacking ??= []).push({ to: target.to, languages: one.lacking });
      for (const { file, text, state } of files) {
        if (state === 'theirs' && !agreed.includes(file)) {
          result.kept.push(file);
          continue;
        }
        if (state !== 'same') writeFile(path.join(root, ...file.split('/')), text);
        (state === 'same' ? result.same : result.written).push(file);
        note.run(projectId, file, sha(text), new Date().toISOString());
      }
    }
    return result;
  }
}
