import { closeSync, fstatSync, lstatSync, openSync, readFileSync, realpathSync } from 'node:fs';
import path from 'node:path';
import type { DatabaseSync } from 'node:sqlite';
import type { RoundTableSource } from '../../shared/round-table.ts';
import { refusedName, secretName } from '../outside/reading.ts';
import { findSecret } from '../people/secrets.ts';
import { SECRET_NAMES } from '../version-control/commit-message.ts';
import { parseFileRef } from './sources.ts';

// Where a point at a round table comes from: a seat only names it; LUDYN finds it, in this project, or the point is
// shown as a view. What it said then is kept with the point.

const TEXT = 1500;
const OFFERED = 400;
const FILE_BYTES = 512 * 1024;

export interface RoundTableSourcesOptions {
  db: DatabaseSync;
  folderOf(projectId: string): string | undefined;
  /** The folder a file named as in the project is in, when LUDYN keeps it outside the project. */
  keptIn(projectId: string, file: string): string | undefined;
  /** The text of a scrap, a lesson, a wiki page or a system map. */
  material(projectId: string, ref: string): { title: string; text: string } | null;
  wikiBlock(projectId: string, ref: string): { text: string } | null;
  commonGround(projectId: string): Array<{ entryId: string; title: string; text: string }>;
  /** The refs of what the Shelf finds for a question. */
  ask(projectId: string, question: string): Promise<string[]>;
  scrapsLike(projectId: string, question: string): Promise<string[]>;
}

const cut = (text: string, most: number) => ([...text].length > most ? `${[...text].slice(0, most).join('')}…` : text);
const firstLine = (text: string) => cut(text.trim().split('\n')[0] ?? '', 60);

/** Some lines of a project file (`whole`: all of it); null when it is not there, is not text, or is a link to somewhere else. */
export function fileSource(folder: string, ref: string, whole = false): RoundTableSource | null {
  const { file, range } = parseFileRef(ref.replace(/:(\d+)(?:-(\d+))?$/, (_, from: string, to?: string) => `#L${from}${to ? `-L${to}` : ''}`));
  try {
    const root = realpathSync(folder);
    const full = path.resolve(root, file);
    const within = path.relative(root, full);
    if (file === '' || within === '' || within.startsWith('..') || path.isAbsolute(within) || within.split(path.sep).some(refusedName)) return null;
    if (path.relative(root, realpathSync(full)).toLowerCase() !== within.toLowerCase()) return null;
    const seen = lstatSync(full);
    if (!seen.isFile() || seen.size > FILE_BYTES) return null;
    const handle = openSync(full, 'r');
    try {
      const opened = fstatSync(handle);
      if (opened.ino !== seen.ino || opened.size > FILE_BYTES) return null;
      const bytes = readFileSync(handle);
      if (bytes.includes(0)) return null;
      const lines = bytes.toString('utf8').split(/\r?\n/);
      if (range && (range.from < 1 || range.to < range.from || range.to > lines.length)) return null;
      const name = within.replaceAll(path.sep, '/');
      const title = range ? `${name}#L${range.from}${range.to > range.from ? `-L${range.to}` : ''}` : name;
      const text = range ? lines.slice(range.from - 1, range.to).join('\n') : (whole ? lines : lines.slice(0, 20)).join('\n');
      // What holds keys or passwords is named, never quoted.
      if (within.split(path.sep).some(secretName) || SECRET_NAMES.some((pattern) => pattern.test(name)) || findSecret(text)) return { kind: 'file', ref: `file:${name}`, title, text: '' };
      return { kind: 'file', ref: `file:${name}`, title, text: whole ? text : cut(text, TEXT) };
    } finally {
      closeSync(handle);
    }
  } catch {
    return null;
  }
}

export class RoundTableSources {
  #o: RoundTableSourcesOptions;

  constructor(options: RoundTableSourcesOptions) {
    this.#o = options;
  }

  /** What a ref names. Something shaped like a key or a password is never quoted: only its name is kept, or not even that. */
  find(projectId: string, ref: string): RoundTableSource | null {
    const found = this.#find(projectId, ref);
    if (!found) return null;
    if (findSecret(found.title)) return null;
    return found.text !== '' && findSecret(found.text) ? { ...found, text: '' } : found;
  }

  #find(projectId: string, ref: string): RoundTableSource | null {
    const at = ref.indexOf(':');
    const kind = at < 0 ? '' : ref.slice(0, at);
    const target = ref.slice(at + 1);
    const here = (table: 'scraps' | 'lessons') => this.#o.db.prepare(`SELECT 1 FROM ${table} WHERE id = ? AND project_id = ?`).get(target, projectId) !== undefined;
    try {
      if (kind === 'scrap' || kind === 'lesson') {
        if (!here(kind === 'scrap' ? 'scraps' : 'lessons')) return null;
        const found = this.#o.material(projectId, ref);
        return found ? { kind, ref, title: cut(found.title.replace(/^\w+: /, '') || firstLine(found.text), 80), text: cut(found.text || found.title, TEXT) } : null;
      }
      if (kind === 'wiki-page' || kind === 'system-map') {
        const found = this.#o.material(projectId, ref);
        return found ? { kind: kind === 'wiki-page' ? 'wiki' : 'map', ref, title: found.title.replace(/^[\w ]+: /, ''), text: cut(found.text, TEXT) } : null;
      }
      if (kind === 'wiki-block') {
        const found = this.#o.wikiBlock(projectId, ref);
        return found ? { kind: 'wiki', ref, title: firstLine(found.text), text: cut(found.text, TEXT) } : null;
      }
      if (kind === 'common-ground') {
        const found = this.#o.commonGround(projectId).find((entry) => entry.entryId === target);
        return found ? { kind, ref, title: found.title, text: cut(found.text, TEXT) } : null;
      }
    } catch {
      return null;
    }
    const file = kind === 'file' ? target : ref;
    const folder = this.#o.keptIn(projectId, file) ?? this.#o.folderOf(projectId);
    return folder ? fileSource(folder, file) : null;
  }

  /** What the project has written down that may bear on the topic. */
  async citable(projectId: string, topic: string): Promise<Array<{ ref: string; title: string; text: string }>> {
    const refs = [...(await this.#o.ask(projectId, topic).catch(() => [])), ...(await this.#o.scrapsLike(projectId, topic).catch(() => []))];
    return refs.flatMap((ref) => {
      const found = this.find(projectId, ref);
      return found && found.text !== '' ? [{ ref, title: found.title, text: cut(found.text, OFFERED) }] : [];
    });
  }
}
