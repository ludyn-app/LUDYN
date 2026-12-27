import { createHash, randomBytes } from 'node:crypto';
import { existsSync, lstatSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import type { DatabaseSync } from 'node:sqlite';
import { conflict, notFound, unprocessable } from '../errors.ts';
import { hasConflictMarkers, writeAtomically } from '../design/format.ts';
import { diffLines } from '../design/store.ts';
import { CONFLICT_MARKERS } from '../design/say.ts';
import { buildPages, cleanName, contentKey, GDD_FOLDERS, GDD_THUMBS, headerValue, linksIn, otherHeaderLines, pageText, splitPage, type GddKind, type GddLanguage, type GddPage, type GddRemembered, type GddSources } from './pages.ts';
import { chapterTextFrom, conflictText, onlyLinksRenamed, PUT_BACK_DAYS, READ_BACK_MAX, retitled, wikiBlocksText, wikiEdits, type WikiEdit } from './read-back.ts';

// The GDD area, writing side (rule 5A): the project's `gdd/` folder is made once by the user (建立 GDD) and from then on
// every page follows LUDYN's content within about two seconds of the last change. A page is written only while the file
// on disk is the text LUDYN last wrote (or read back): a page changed in the folder is left as it is and counted as
// waiting for the boss until the reading-back side settles it (every change read back waits for the boss). Nothing here
// is an import / export / conflict engine (avoid list): one list of pages, written the way the design doc writes its
// chapters.

/** The folder's default name. */
export const GDD_FOLDER = 'gdd';
/** A page is written once its new text has stood this long. */
export const GDD_SETTLE_MS = 2000;
/** How often the pages are worked out again while LUDYN runs. */
export const GDD_TICK_MS = 500;

export interface GddDeps {
  db: DatabaseSync;
  /** The folder the GDD's folder is in: the profile's for this project, or the project's own (places.ts). */
  projectFolder(projectId: string): string | undefined;
  /** Which of the two the user chose, as it is made. */
  chosen?(projectId: string, inProject: boolean): void;
  /** The project's content now (collect.ts). */
  sources(projectId: string): GddSources;
  clock?: () => number;
  /** For the status line on the screen. */
  publish?(projectId: string): void;
  /** The reading-back side; without it a page changed in the folder only waits. */
  readBack?: GddReadBackDeps;
  /** A PNG thumbnail, the longer side at most `size` px (main's nativeImage); without it art pages have no pictures. */
  makeThumb?(source: string, target: string, size: number): Promise<boolean>;
}

/** The art thumbnails' longer side (PNG). */
export const GDD_THUMB_PX = 480;
/** Folders under gdd/ looked at: gdd/ itself is level 0, six levels of folders below it; a seventh is neither read nor
 * written. */
export const GDD_MAX_DEPTH = 6;

/** What reading back needs from the rest of LUDYN (wired in index.ts). */
export interface GddReadBackDeps {
  /** Where read-only pages' put-back texts are kept (the profile's `gdd-put-back/`). */
  putBackDir: string;
  /** Members whose running turn changed the file, and all whose turn runs (FileMarks.touchedNow). */
  touchedNow(projectId: string, file: string): Promise<{ memberIds: string[]; running: string[] }>;
  /** Members whose turn touched the file and ended after `since` (FileMarks.touchedSince). */
  touchedSince(projectId: string, file: string, since: string): string[];
  nameOf(memberId: string): string;
  /** A member's change in the waiting tray (a redraft, or the encyclopedia's proposals, comma-separated) still waits. */
  draftWaiting(draftId: string): boolean;
  chapter: {
    acceptedRaw(projectId: string, chapterId: string): string | null;
    /** DesignStore.writeFromGdd: false when the chapter changed outside meanwhile. */
    writeFromGdd(projectId: string, chapterId: string, text: string, overHash: string | null): boolean;
    keep(projectId: string, chapterId: string, text: string): void;
    /** A member's draft from the folder, in the waiting tray; its id. */
    draft(projectId: string, chapterId: string, memberId: string, text: string): string;
    /** DesignDocs.rename (title line and file name together); false when the chapter changed outside. */
    rename(projectId: string, chapterId: string, title: string): boolean;
    /** A new chapter at the end of the contents (a copied page the boss added); its id. */
    add(projectId: string, title: string, body: string): string;
  };
  wiki: {
    blocks(pageId: string): Array<{ id: string; text: string }>;
    apply(pageId: string, edits: WikiEdit[]): Promise<void>;
    /** A member's paragraphs as proposals on My Desk; their ids, or null when it cannot be one. */
    propose(memberId: string, pageId: string, edits: WikiEdit[]): string[] | null;
    rename(pageId: string, title: string): void;
    /** A new encyclopedia page from a copied page the boss added; its id. */
    create(projectId: string, title: string, text: string): Promise<string>;
  };
  style: {
    /** The style book page as the boss confirmed it: a new version in effect (StyleBook.fromGdd). */
    confirm(pageId: string, text: string): Promise<void>;
  };
}

/**
 * What LUDYN made of a page changed in the folder: `wait` for the boss; `member`'s draft in the waiting tray;
 * `conflict`, both sides changed; `too_big`; `put_back`, a read-only page restored; `confirmed` by the boss.
 */
export type GddChangeState = 'wait' | 'member' | 'conflict' | 'too_big' | 'put_back' | 'confirmed' | 'copy';

export interface GddChangeView {
  state: GddChangeState;
  /** When it was found (or confirmed, or put back). */
  at: string;
  /** `member` (and `wait` when a member's turn was the only one): who. */
  memberName: string | null;
  draftId: string | null;
  /** Members whose turns were running when it was found (names two). */
  running: string[];
  /** The name the page took in the folder (its file renamed in Obsidian), waiting for the boss. */
  renamedTo: string | null;
}

/** A page copied in the folder: given a new id, waiting for the boss as a new page. */
export interface GddCopyView {
  id: string;
  /** Relative to the gdd folder. */
  file: string;
  name: string;
  /** The page it was copied from (its name now). */
  copyOf: string;
  at: string;
}

interface ChangeRow {
  state: GddChangeState;
  disk_hash: string;
  member_id: string | null;
  draft_id: string | null;
  running: string;
  ludyn_key: string | null;
  put_back: string | null;
  at: string;
  name: string | null;
  file: string | null;
  copy_of: string | null;
}

export type GddStatus = { state: 'match' } | { state: 'writing'; pages: number } | { state: 'waiting'; pages: number };

export interface GddPageView {
  id: string;
  kind: GddKind;
  name: string;
  file: string;
  editable: boolean;
  from: string;
  /** When LUDYN last wrote it (the header's `updated`), or null before the first write. */
  updated: string | null;
  /** The file differs from what LUDYN last wrote or read back: it waits for the boss. */
  changedInFolder: boolean;
  /** The file is not there (deleted in the folder). */
  missing: boolean;
  /** What LUDYN made of a change in the folder, or null. */
  change: GddChangeView | null;
  /** The names it had (its header's aliases): links to them find it. */
  aliases: string[];
}

/** A page in the folder with no id: the user's own; LUDYN reads it and never changes it. */
export interface GddOwnPage {
  /** "file:" and its file, to open it like any page. */
  id: string;
  file: string;
  name: string;
}

export interface GddView {
  projectId: string;
  /** null before the user made it. */
  folder: string | null;
  /** The folder's full path, for the dialog and "在檔案總管打開資料夾". */
  path: string | null;
  language: GddLanguage | null;
  status: GddStatus;
  pages: GddPageView[];
  /** Pages copied in the folder, waiting for the boss. */
  copies: GddCopyView[];
  /** Pages the user put in the folder. */
  own: GddOwnPage[];
}

interface PageRow {
  page_id: string;
  kind: GddKind;
  name: string;
  file: string;
  hash: string;
  aliases: string;
  updated: string;
  text: string;
  written_at: string;
}

const sha256 = (text: string) => createHash('sha256').update(text, 'utf8').digest('hex');

/** "2026-12-12 14:31": local time to the minute (the `updated` key). */
export function localMinute(ms: number): string {
  const at = new Date(ms);
  const two = (n: number) => String(n).padStart(2, '0');
  return `${at.getFullYear()}-${two(at.getMonth() + 1)}-${two(at.getDate())} ${two(at.getHours())}:${two(at.getMinutes())}`;
}

/** A folder name for the GDD: one plain name inside the project, not hidden, no path (may be renamed). */
export function checkGddFolderName(raw: string): string {
  const name = raw.trim();
  if (name === '' || name.startsWith('.') || /[<>:"/\\|?*\u0000-\u001f]/.test(name) || [...name].length > 60) throw unprocessable('invalid_folder', 'The GDD folder is one plain name inside the project (no path, not hidden).');
  return name;
}

export class Gdd {
  #o: GddDeps;
  /** Per project and page: the text waiting to be written and since when it has stood (the two-second settle). */
  #pending = new Map<string, Map<string, { text: string; since: number }>>();
  #timer: ReturnType<typeof setInterval> | null = null;
  #lastStatus = new Map<string, string>();
  /** Thumbnails LUDYN made ("picture>target"), by time and size, to tell one replaced in the folder. */
  #thumbs = new Map<string, { mtime: number; size: number }>();
  #making = new Set<string>();
  /** Pictures main could not read (no thumbnail), not asked again while LUDYN runs. */
  #unreadable = new Set<string>();
  /** The header id of files in the folder LUDYN did not write, by full path, while their time and size stay. */
  #ids = new Map<string, { mtime: number; size: number; id: string | null }>();
  /** Pages being worked out (who wrote them) right now: "project page". */
  #classifying = new Map<string, Promise<void>>();

  constructor(deps: GddDeps) {
    this.#o = deps;
  }

  #now(): number {
    return (this.#o.clock ?? Date.now)();
  }

  #folderRow(projectId: string): { folder: string; language: GddLanguage } | undefined {
    return this.#o.db.prepare('SELECT folder, language FROM gdd_folders WHERE project_id = ?').get(projectId) as { folder: string; language: GddLanguage } | undefined;
  }

  #root(projectId: string): { project: string; root: string; language: GddLanguage } | null {
    const row = this.#folderRow(projectId);
    const project = this.#o.projectFolder(projectId);
    if (!row || !project) return null;
    return { project, root: path.join(project, row.folder), language: row.language };
  }

  #rows(projectId: string): Map<string, PageRow> {
    const rows = this.#o.db.prepare('SELECT page_id, kind, name, file, hash, aliases, updated, text, written_at FROM gdd_pages WHERE project_id = ?').all(projectId) as unknown as PageRow[];
    return new Map(rows.map((row) => [row.page_id, row]));
  }

  #remembered(projectId: string, rows: Map<string, PageRow>): Map<string, GddRemembered> {
    const holds = new Map(
      (this.#o.db.prepare("SELECT page_id, name FROM gdd_changes WHERE project_id = ? AND name IS NOT NULL AND state IN ('wait', 'conflict', 'too_big')").all(projectId) as Array<{ page_id: string; name: string }>).map((one) => [one.page_id, one.name]),
    );
    return new Map([...rows].map(([id, row]) => [id, { name: row.name, aliases: JSON.parse(row.aliases) as string[], ...(holds.has(id) ? { hold: holds.get(id)! } : {}) }]));
  }

  /** The text on disk, or null when the file is not there (or is not a plain file). */
  #disk(root: string, file: string): string | null {
    const full = path.join(root, file);
    try {
      if (!lstatSync(full).isFile()) return null;
      return readFileSync(full, 'utf8');
    } catch {
      return null;
    }
  }

  /** The projects with a GDD. */
  projects(): string[] {
    return (this.#o.db.prepare('SELECT project_id FROM gdd_folders').all() as Array<{ project_id: string }>).map((row) => row.project_id);
  }

  /**
   * 建立 GDD: the folder made, in the profile unless the user wants it in the project, and every page written. LUDYN makes
   * no `.obsidian` folder itself.
   */
  create(projectId: string, input: { folder?: string; inProject?: boolean; language: GddLanguage }): GddView {
    if (this.#folderRow(projectId)) throw conflict('gdd_exists', 'This project already has a GDD.');
    this.#o.chosen?.(projectId, input.inProject ?? false);
    const project = this.#o.projectFolder(projectId);
    if (!project) throw notFound('project_not_found', 'No such project.');
    const folder = checkGddFolderName(input.folder ?? GDD_FOLDER);
    const root = path.join(project, folder);
    if (existsSync(root) && lstatSync(root).isSymbolicLink()) throw unprocessable('invalid_folder', 'The GDD folder is a link; LUDYN does not write through it.');
    mkdirSync(root, { recursive: true });
    this.#o.db.prepare('INSERT INTO gdd_folders (project_id, folder, language, created_at) VALUES (?, ?, ?, ?)').run(projectId, folder, input.language, new Date(this.#now()).toISOString());
    this.#write(projectId, { all: true });
    return this.view(projectId);
  }

  /**
   * Works the pages out again and writes the ones that changed and have stood for two seconds. `all`: every page
   * now, without waiting (建立 and 整份重寫).
   */
  #write(projectId: string, options: { all?: boolean } = {}): void {
    const where = this.#root(projectId);
    if (!where) return;
    const { root, language } = where;
    const now = this.#now();
    // Files renamed or copied in the folder first, so the pages below are worked out with them.
    this.#scan(projectId, root, this.#rows(projectId), now);
    const rows = this.#rows(projectId);
    const sources = this.#o.sources(projectId);
    this.#thumbnails(projectId, root, language, sources);
    const pages = buildPages(sources, language, this.#remembered(projectId, rows));
    const pending = this.#pending.get(projectId) ?? new Map<string, { text: string; since: number }>();
    this.#pending.set(projectId, pending);
    const wanted = new Set(pages.map((page) => page.id));
    for (const page of pages) {
      const row = rows.get(page.id);
      const disk = row ? this.#disk(root, row.file) : null;
      // Written over only while the file is what LUDYN last wrote (or not there yet, for a page never written, or a
      // read-only page put back): a page changed or deleted in the folder waits for the boss.
      if (row && disk !== null && sha256(disk) !== row.hash) {
        this.#changed(projectId, root, language, page, row, disk, now, pages);
        continue;
      }
      // Changed back in the folder to what LUDYN has: nothing waits any more (a page renamed there still waits).
      if (row && disk !== null) this.#o.db.prepare("DELETE FROM gdd_changes WHERE project_id = ? AND page_id = ? AND state IN ('wait', 'conflict', 'too_big') AND name IS NULL").run(projectId, page.id);
      if (row && disk === null && page.editable) continue;
      if (row && disk !== null && hasConflictMarkers(disk)) continue;
      const others = row && disk !== null ? otherHeaderLines(splitPage(disk).header) : [];
      const text = pageText(page, row?.updated ?? localMinute(now), others);
      const same = row && disk !== null && contentKey(disk) === contentKey(text) && row.file === page.file;
      if (same) {
        pending.delete(page.id);
        continue;
      }
      if (!options.all) {
        const waiting = pending.get(page.id);
        if (!waiting || waiting.text !== text) {
          pending.set(page.id, { text, since: now });
          continue;
        }
        if (now - waiting.since < GDD_SETTLE_MS) continue;
      }
      pending.delete(page.id);
      this.#put(projectId, root, page, row, others, now);
    }
    // Pages LUDYN no longer has (a chapter deleted, a board removed): their file goes while it is still LUDYN's text.
    for (const [id, row] of rows) {
      if (wanted.has(id)) continue;
      const disk = this.#disk(root, row.file);
      if (disk !== null && sha256(disk) !== row.hash) continue;
      if (disk !== null) rmSync(path.join(root, row.file), { force: true });
      this.#o.db.prepare('DELETE FROM gdd_pages WHERE project_id = ? AND page_id = ?').run(projectId, id);
      pending.delete(id);
    }
    this.#announce(projectId);
  }

  /**
   * The art pages' thumbnails: one PNG a picture in `美術參考/_縮圖/`, named after the picture (one name across the folder),
   * made by main when missing or no longer the one LUDYN made (replaced or deleted in the folder: put back). A picture
   * main cannot read gets none. The page shows a thumbnail once it is there.
   */
  #thumbnails(projectId: string, root: string, language: GddLanguage, sources: GddSources): void {
    const make = this.#o.makeThumb;
    if (!make) return;
    const folder = `${GDD_FOLDERS[language].art}/${GDD_THUMBS[language]}`;
    const taken = new Set<string>();
    for (const board of sources.art) {
      for (const ref of board.refs) {
        if (!ref.source) continue;
        const stem = cleanName(path.basename(ref.source).replace(/\.[^.]+$/, '')) || 'picture';
        let name = `${stem}.png`;
        for (let n = 2; taken.has(name.toLowerCase()); n += 1) name = `${stem}-${n}.png`;
        taken.add(name.toLowerCase());
        const target = path.join(root, folder, name);
        const key = `${ref.source}>${target}`;
        let stat: { mtimeMs: number; size: number } | null = null;
        try {
          stat = statSync(target);
        } catch {
          stat = null;
        }
        const made = this.#thumbs.get(key);
        if (stat && (!made || (made.mtime === stat.mtimeMs && made.size === stat.size))) {
          if (!made) this.#thumbs.set(key, { mtime: stat.mtimeMs, size: stat.size });
          ref.thumb = name;
          continue;
        }
        if (this.#making.has(key) || this.#unreadable.has(ref.source) || !existsSync(ref.source)) continue;
        this.#making.add(key);
        make(ref.source, target, GDD_THUMB_PX)
          .then((ok) => {
            if (!ok) return void this.#unreadable.add(ref.source!);
            const now = statSync(target);
            this.#thumbs.set(key, { mtime: now.mtimeMs, size: now.size });
          })
          .catch((error: unknown) => console.error('[core] gdd: a thumbnail failed', error))
          .finally(() => this.#making.delete(key));
      }
    }
  }

  /** One page written (atomically, UTF-8 without BOM, LF) and remembered; a renamed page's old file goes. */
  #put(projectId: string, root: string, page: GddPage, row: PageRow | undefined, others: string[], now: number): void {
    const updated = localMinute(now);
    const text = pageText(page, updated, others);
    const full = path.join(root, page.file);
    mkdirSync(path.dirname(full), { recursive: true });
    writeAtomically(full, text);
    if (row && row.file !== page.file) {
      const old = this.#disk(root, row.file);
      if (old !== null && sha256(old) === row.hash) rmSync(path.join(root, row.file), { force: true });
    }
    this.#o.db
      .prepare('INSERT INTO gdd_pages (project_id, page_id, kind, name, file, hash, aliases, updated, text, written_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?) ON CONFLICT (project_id, page_id) DO UPDATE SET kind = excluded.kind, name = excluded.name, file = excluded.file, hash = excluded.hash, aliases = excluded.aliases, updated = excluded.updated, text = excluded.text, written_at = excluded.written_at')
      .run(projectId, page.id, page.kind, page.name, page.file, sha256(text), JSON.stringify(page.aliases), updated, text, new Date(now).toISOString());
  }

  #change(projectId: string, pageId: string): ChangeRow | undefined {
    return this.#o.db.prepare('SELECT state, disk_hash, member_id, draft_id, running, ludyn_key, put_back, at, name, file, copy_of FROM gdd_changes WHERE project_id = ? AND page_id = ?').get(projectId, pageId) as ChangeRow | undefined;
  }

  /** What LUDYN made of a page; the name it took in the folder is kept unless given (a renamed page changed again). */
  #setChange(projectId: string, pageId: string, change: Partial<ChangeRow> & { state: GddChangeState; disk_hash: string }, now: number): void {
    const name = 'name' in change ? (change.name ?? null) : (this.#change(projectId, pageId)?.name ?? null);
    this.#o.db
      .prepare('INSERT OR REPLACE INTO gdd_changes (project_id, page_id, state, disk_hash, member_id, draft_id, running, ludyn_key, put_back, at, name, file, copy_of) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)')
      .run(projectId, pageId, change.state, change.disk_hash, change.member_id ?? null, change.draft_id ?? null, change.running ?? '[]', change.ludyn_key ?? null, change.put_back ?? null, new Date(now).toISOString(), name, change.file ?? null, change.copy_of ?? null);
  }

  /** Every `.md` file in the folder, relative with "/" (Obsidian's own folder and other dot folders left out). */
  #mdFiles(root: string): string[] {
    const out: string[] = [];
    const walk = (dir: string, prefix: string, depth: number) => {
      if (depth > GDD_MAX_DEPTH || out.length > 5000) return;
      let entries: import('node:fs').Dirent[];
      try {
        entries = readdirSync(dir, { withFileTypes: true });
      } catch {
        return;
      }
      for (const entry of entries) {
        if (entry.name.startsWith('.')) continue;
        if (entry.isDirectory()) walk(path.join(dir, entry.name), `${prefix}${entry.name}/`, depth + 1);
        else if (entry.isFile() && entry.name.toLowerCase().endsWith('.md')) out.push(`${prefix}${entry.name}`);
      }
    };
    walk(root, '', 0);
    return out;
  }

  /**
   * Files in the folder LUDYN did not write whose header names one of LUDYN's pages:
   * - the page's own file is still there: each such file is a copy, given a new id and waiting as a new page;
   * - the page's file is gone: the earliest changed of them is the page renamed in the folder (the rest are copies).
   * A renamed read-only page (and a style book, whose name follows its board) gets its file name back; an editable one
   * keeps the name it took there until the boss confirms it, LUDYN's links following the file meanwhile.
   */
  #scan(projectId: string, root: string, rows: Map<string, PageRow>, now: number): void {
    const known = new Set([...rows.values()].map((row) => row.file.toLowerCase()));
    for (const one of this.#o.db.prepare("SELECT file FROM gdd_changes WHERE project_id = ? AND state = 'copy'").all(projectId) as Array<{ file: string }>) known.add(one.file.toLowerCase());
    const found = new Map<string, Array<{ file: string; text: string; mtime: number }>>();
    for (const file of this.#mdFiles(root)) {
      if (known.has(file.toLowerCase())) continue;
      const full = path.join(root, file);
      let text: string;
      let mtime: number;
      try {
        const stat = statSync(full);
        if (stat.size > READ_BACK_MAX) continue;
        mtime = stat.mtimeMs;
        // A file seen before, unchanged and naming none of LUDYN's pages (the user's own page) is not read again.
        const seen = this.#ids.get(full);
        if (seen && seen.mtime === mtime && seen.size === stat.size && (seen.id === null || !rows.has(seen.id))) continue;
        text = readFileSync(full, 'utf8');
        this.#ids.set(full, { mtime, size: stat.size, id: headerValue(splitPage(text).header, 'id') });
      } catch {
        continue;
      }
      const id = this.#ids.get(full)!.id;
      if (id === null || !rows.has(id)) continue;
      found.set(id, [...(found.get(id) ?? []), { file, text, mtime }]);
    }
    for (const [id, files] of found) {
      const row = rows.get(id)!;
      files.sort((a, b) => a.mtime - b.mtime);
      const copies = [...files];
      if (this.#disk(root, row.file) === null) {
        const moved = copies.shift()!;
        this.#renamedInFolder(projectId, root, row, moved.file, moved.text, now);
      }
      for (const copy of copies) this.#copied(projectId, root, row, copy.file, copy.text, now);
    }
  }

  /** A page whose file Obsidian renamed. */
  #renamedInFolder(projectId: string, root: string, row: PageRow, file: string, text: string, now: number): void {
    const name = path.posix.basename(file).replace(/\.md$/i, '');
    if (row.kind === 'chapter' || row.kind === 'wiki') {
      // The page lives in that file now; the new name waits for the boss (a content change with it waits too).
      this.#o.db.prepare('UPDATE gdd_pages SET file = ? WHERE project_id = ? AND page_id = ?').run(file, projectId, row.page_id);
      this.#setChange(projectId, row.page_id, { state: 'wait', disk_hash: sha256(text), name }, now);
      return;
    }
    // Read-only pages and the style book: the file name goes back (its text then compared as usual: a read-only page
    // changed is put back).
    mkdirSync(path.dirname(path.join(root, row.file)), { recursive: true });
    renameSync(path.join(root, file), path.join(root, row.file));
    if (row.kind !== 'style') {
      const kept = this.#keepPutBack(projectId, row.page_id, text, now);
      this.#setChange(projectId, row.page_id, { state: 'put_back', disk_hash: sha256(text), put_back: kept, name: null }, now);
    }
  }

  /** A copy of a page made in the folder: its header given a new id; it waits for the boss as a new page. */
  #copied(projectId: string, root: string, row: PageRow, file: string, text: string, now: number): void {
    const id = `copy-${randomBytes(4).toString('hex')}`;
    const normal = text.replace(/^\uFEFF/, '').replace(/\r\n/g, '\n');
    const end = normal.indexOf('\n---\n', 3);
    const head = normal.slice(0, end).replace(/^id:.*$/m, `id: ${id}`);
    const next = `${head}${normal.slice(end)}`;
    writeAtomically(path.join(root, file), next);
    this.#setChange(projectId, id, { state: 'copy', disk_hash: sha256(next), file, copy_of: row.page_id, name: path.posix.basename(file).replace(/\.md$/i, '') }, now);
  }

  /** "是我加的": a copy in the design doc's folder becomes a new chapter at the end, in the encyclopedia's a new page;
   * anywhere else it becomes one of the user's own pages (its id taken out of the header). */
  async addCopy(projectId: string, copyId: string): Promise<GddView> {
    const { root, language, change, text } = this.#copyOf(projectId, copyId);
    const readBack = this.#o.readBack;
    const top = change.file!.split('/')[0]!;
    const folders = GDD_FOLDERS[language];
    const name = change.name ?? copyId;
    const body = splitPage(text).body.replace(/^\s*#\s.*\n?/, '').replace(/^\n+/, '');
    if (readBack && change.file!.includes('/') && top === folders.chapter) {
      readBack.chapter.add(projectId, name, body);
      rmSync(path.join(root, change.file!), { force: true });
    } else if (readBack && change.file!.includes('/') && top === folders.wiki) {
      await readBack.wiki.create(projectId, name, wikiBlocksText(splitPage(text).body));
      rmSync(path.join(root, change.file!), { force: true });
    } else {
      const normal = text.replace(/\r\n/g, '\n');
      const end = normal.indexOf('\n---\n', 3);
      writeAtomically(path.join(root, change.file!), `${normal.slice(0, end).replace(/^id:.*\n?/m, '')}${normal.slice(end)}`);
    }
    this.#o.db.prepare('DELETE FROM gdd_changes WHERE project_id = ? AND page_id = ?').run(projectId, copyId);
    this.#write(projectId, { all: true });
    return this.view(projectId);
  }

  /** "不要這一頁": the copy kept in the profile's put-back folder first, then taken out of the folder. */
  dropCopy(projectId: string, copyId: string): GddView {
    const { root, change, text } = this.#copyOf(projectId, copyId);
    this.#keepPutBack(projectId, copyId, text, this.#now());
    rmSync(path.join(root, change.file!), { force: true });
    this.#o.db.prepare('DELETE FROM gdd_changes WHERE project_id = ? AND page_id = ?').run(projectId, copyId);
    this.#announce(projectId);
    return this.view(projectId);
  }

  #copyOf(projectId: string, copyId: string): { root: string; language: GddLanguage; change: ChangeRow; text: string } {
    const where = this.#root(projectId);
    const change = this.#change(projectId, copyId);
    if (!where || !change || change.state !== 'copy' || !change.file) throw notFound('gdd_page_not_found', 'No such copied page.');
    const text = this.#disk(where.root, change.file);
    if (text === null) {
      this.#o.db.prepare('DELETE FROM gdd_changes WHERE project_id = ? AND page_id = ?').run(projectId, copyId);
      throw notFound('gdd_page_not_found', 'The copied page is no longer in the folder.');
    }
    if (sha256(text) !== change.disk_hash) throw conflict('disk_moved', 'The file changed after it was shown; look at it again.');
    return { root: where.root, language: where.language, change, text };
  }

  /** The page file relative to the project folder, with / (as git and the file marks name it). */
  #relative(projectId: string, file: string): string {
    return `${this.#folderRow(projectId)!.folder}/${file}`.replace(/\\/g, '/');
  }

  /**
   * A page whose file differs from what LUDYN last wrote or read back. Every change waits for the boss; what it is
   * decides only what the screen says and whether it becomes a member's draft:
   * - over 2 MB: not read;
   * - a read-only page: put back now, the folder's text kept 7 days;
   * - LUDYN's side changed too since: conflict markers in the page (and in the chapter's file);
   * - in exactly one member's turn (running, or ended since LUDYN wrote it), a chapter: a draft in the waiting tray and
   *   the page put back as it was;
   * - else it waits for the boss, naming the members whose turns ran.
   */
  #changed(projectId: string, root: string, language: GddLanguage, page: GddPage, row: PageRow, disk: string, now: number, pages: GddPage[]): void {
    const hash = sha256(disk);
    const before = this.#change(projectId, page.id);
    const others = otherHeaderLines(splitPage(disk).header);
    const ludyn = pageText(page, row.updated, others);
    // Seen already. A page in conflict is settled in the folder only: LUDYN never writes over it.
    if (before && before.disk_hash === hash) return;
    const key = `${projectId} ${page.id}`;
    if (this.#classifying.has(key)) return;
    if (Buffer.byteLength(disk, 'utf8') > READ_BACK_MAX) return this.#setChange(projectId, page.id, { state: 'too_big', disk_hash: hash }, now);
    if (!page.editable) {
      // Only links renamed (Obsidian rewrote [[old]] when it renamed a page): LUDYN writes its own version again, with
      // nothing kept and nothing to say.
      const pageOfName = new Map<string, string>();
      for (const one of pages) for (const name of [one.name, ...one.aliases]) pageOfName.set(name.toLowerCase(), one.id);
      for (const one of this.#rows(projectId).values()) for (const name of [one.name, ...(JSON.parse(one.aliases) as string[])]) if (!pageOfName.has(name.toLowerCase())) pageOfName.set(name.toLowerCase(), one.page_id);
      if (onlyLinksRenamed(splitPage(disk).body, page.body, pageOfName)) {
        this.#put(projectId, root, page, row, others, now);
        this.#o.db.prepare("DELETE FROM gdd_changes WHERE project_id = ? AND page_id = ? AND state = 'put_back'").run(projectId, page.id);
        return;
      }
      const kept = this.#keepPutBack(projectId, page.id, disk, now);
      this.#put(projectId, root, page, row, others, now);
      return this.#setChange(projectId, page.id, { state: 'put_back', disk_hash: sha256(pageText(page, localMinute(now), others)), put_back: kept }, now);
    }
    if (before?.state === 'conflict' && hasConflictMarkers(disk)) return this.#setChange(projectId, page.id, { ...before, disk_hash: hash }, now);
    // Markers taken out in the folder: it waits for the boss (LUDYN's side is still the version before the conflict).
    const ludynChanged = before?.state !== 'conflict' && row.text !== '' && contentKey(ludyn) !== contentKey(row.text) && splitPage(row.text).body !== page.body;
    if (ludynChanged) {
      // Both sides changed: the markers go into the folder's page only, for every kind alike. The design doc's chapter
      // file is not touched, so members never read text the boss has not looked at; it is written through the design
      // doc's own way only after the markers are taken out and the boss presses 是我改的.
      const marked = conflictText(page.body, splitPage(disk).body, language);
      const text = pageText({ ...page, body: marked }, row.updated, others);
      writeAtomically(path.join(root, row.file), text);
      return this.#setChange(projectId, page.id, { state: 'conflict', disk_hash: sha256(text), ludyn_key: contentKey(ludyn) }, now);
    }
    const readBack = this.#o.readBack;
    if (!readBack) return this.#setChange(projectId, page.id, { state: 'wait', disk_hash: hash }, now);
    const file = this.#relative(projectId, row.file);
    const work = (async () => {
      const seen = await readBack.touchedNow(projectId, file);
      const members = [...new Set([...seen.memberIds, ...(row.written_at ? readBack.touchedSince(projectId, file, row.written_at) : [])])];
      // Changed again meanwhile: worked out on the next round.
      const again = this.#disk(root, row.file);
      if (again === null || sha256(again) !== hash) return;
      const at = this.#now();
      const renamed = this.#change(projectId, page.id)?.name ?? null;
      if (members.length === 1 && page.kind === 'wiki' && renamed === null) {
        // The encyclopedia's own way: proposals on My Desk, the page put back.
        const ids = readBack.wiki.propose(members[0]!, page.id, wikiEdits(readBack.wiki.blocks(page.id), wikiBlocksText(splitPage(disk).body)));
        if (ids !== null && ids.length > 0) {
          const fresh = this.#rows(projectId).get(page.id)!;
          this.#put(projectId, root, page, fresh, others, at);
          this.#setChange(projectId, page.id, { state: 'member', disk_hash: hash, member_id: members[0]!, draft_id: ids.join(',') }, at);
          return;
        }
      }
      if (members.length === 1 && page.kind === 'chapter' && renamed === null) {
        const accepted = readBack.chapter.acceptedRaw(projectId, page.id);
        if (accepted !== null) {
          const draftId = readBack.chapter.draft(projectId, page.id, members[0]!, chapterTextFrom(accepted, splitPage(disk).body, page.id));
          const fresh = this.#rows(projectId).get(page.id)!;
          this.#put(projectId, root, page, fresh, others, at);
          this.#setChange(projectId, page.id, { state: 'member', disk_hash: hash, member_id: members[0]!, draft_id: draftId }, at);
          return;
        }
      }
      this.#setChange(projectId, page.id, { state: 'wait', disk_hash: hash, member_id: members.length === 1 ? members[0]! : null, running: JSON.stringify(seen.running) }, at);
    })()
      .catch((error: unknown) => console.error('[core] gdd: reading a page back failed', error))
      .finally(() => {
        this.#classifying.delete(key);
        this.#announce(projectId);
      });
    this.#classifying.set(key, work);
  }

  /** A read-only page's text from the folder, kept in the profile for 7 days; its file name. */
  #keepPutBack(projectId: string, pageId: string, text: string, now: number): string | null {
    const dir = this.#o.readBack?.putBackDir;
    if (!dir) return null;
    const folder = path.join(dir, projectId);
    mkdirSync(folder, { recursive: true });
    const name = `${now}-${pageId.replace(/[^0-9A-Za-z_-]/g, '_')}.md`;
    writeFileSync(path.join(folder, name), text, 'utf8');
    return name;
  }

  /** Put-back texts older than 7 days go, with their notes. */
  #forgetOld(now: number): void {
    const dir = this.#o.readBack?.putBackDir;
    const limit = now - PUT_BACK_DAYS * 86_400_000;
    this.#o.db.prepare("DELETE FROM gdd_changes WHERE state = 'put_back' AND at < ?").run(new Date(limit).toISOString());
    if (!dir || !existsSync(dir)) return;
    for (const project of readdirSync(dir)) {
      const folder = path.join(dir, project);
      try {
        // The time is the one in the file's name (#keepPutBack writes `${now}-…`), so the whole clean-up uses the injected
        // clock; a file whose name carries no time falls back to its modified time.
        for (const name of readdirSync(folder)) {
          const named = /^(\d{12,})-/.exec(name);
          const at = named ? Number(named[1]) : statSync(path.join(folder, name)).mtimeMs;
          if (at < limit) rmSync(path.join(folder, name), { force: true });
        }
      } catch {
        // Not a folder: left alone.
      }
    }
  }

  /** Resolves once every page being worked out is done (tests). */
  async settled(): Promise<void> {
    while (this.#classifying.size > 0) await Promise.all([...this.#classifying.values()]);
  }

  /** The file is a GDD page as LUDYN last wrote it (FileMarks leaves it out of a member's marks). */
  isOwnFile(projectId: string, file: string, absolute: string): boolean {
    const folder = this.#folderRow(projectId)?.folder;
    if (!folder) return false;
    const normal = file.replace(/\\/g, '/');
    for (const row of this.#rows(projectId).values()) {
      if (`${folder}/${row.file}`.replace(/\\/g, '/') !== normal) continue;
      try {
        return sha256(readFileSync(absolute, 'utf8')) === row.hash;
      } catch {
        return false;
      }
    }
    return false;
  }

  #pageAndRow(projectId: string, pageId: string): { root: string; language: GddLanguage; page: GddPage; row: PageRow; change: ChangeRow | undefined } {
    const where = this.#root(projectId);
    if (!where) throw notFound('gdd_not_found', 'This project has no GDD yet.');
    const rows = this.#rows(projectId);
    const page = buildPages(this.#o.sources(projectId), where.language, this.#remembered(projectId, rows)).find((one) => one.id === pageId);
    const row = rows.get(pageId);
    if (!page || !row) throw notFound('gdd_page_not_found', 'No such GDD page.');
    return { root: where.root, language: where.language, page, row, change: this.#change(projectId, pageId) };
  }

  /**
   * "是我改的": the page as it is in the folder becomes LUDYN's: a chapter is written into the design doc and accepted with
   * the source `gdd` (members read it from their next read); an encyclopedia page's changed paragraphs become the
   * boss's edits (the changed blocks lose their sources, "無出處"). Only for a page waiting for the boss, still as it was
   * shown (`disk_moved` otherwise), with no conflict marker left.
   */
  /**
   * "我來合併": the boss's merged text of a page in conflict, from the GDD tab's one edit box, written into the folder's
   * page (its header kept) and then 是我改的 as for any page waiting. The same as taking the markers out in Obsidian and
   * pressing 是我改的. Only while the page is still as it was shown, with no marker left.
   */
  async merge(projectId: string, pageId: string, body: string): Promise<GddView> {
    const { root, page, row, change } = this.#pageAndRow(projectId, pageId);
    if (!change || change.state !== 'conflict') throw conflict('gdd_not_in_conflict', 'This page is not in conflict.');
    const disk = this.#disk(root, row.file);
    if (disk === null || sha256(disk) !== change.disk_hash) throw conflict('disk_moved', 'The file changed after it was shown; look at it again.');
    const merged = body.replace(/\r\n/g, '\n');
    if (hasConflictMarkers(merged)) throw unprocessable('conflict_markers', CONFLICT_MARKERS.en);
    const text = pageText({ ...page, body: merged.endsWith('\n') ? merged : `${merged}\n` }, row.updated, otherHeaderLines(splitPage(disk).header));
    writeAtomically(path.join(root, row.file), text);
    this.#setChange(projectId, pageId, { state: 'wait', disk_hash: sha256(text) }, this.#now());
    return this.confirm(projectId, pageId);
  }

  async confirm(projectId: string, pageId: string): Promise<GddView> {
    const { root, page, row, change } = this.#pageAndRow(projectId, pageId);
    if (!change || change.state !== 'wait') throw conflict('gdd_not_waiting', 'This page does not wait for you.');
    const disk = this.#disk(root, row.file);
    // A renamed page LUDYN wrote since (its old name added to aliases) is still the page as it was shown.
    if (disk === null || (sha256(disk) !== change.disk_hash && !(change.name !== null && sha256(disk) === row.hash))) throw conflict('disk_moved', 'The file changed after it was shown; look at it again.');
    if (hasConflictMarkers(disk)) throw unprocessable('conflict_markers', CONFLICT_MARKERS.en);
    const readBack = this.#o.readBack;
    if (!readBack) throw conflict('gdd_not_waiting', 'This page does not wait for you.');
    const renamed = change.name;
    // The text changed too (not only the name): LUDYN's version of the page is what it last wrote or read back.
    const textChanged = contentKey(disk) !== contentKey(row.text) && splitPage(disk).body !== splitPage(row.text).body;
    const body = renamed !== null ? retitled(splitPage(disk).body, renamed) : splitPage(disk).body;
    if (page.kind === 'chapter') {
      if (renamed !== null && !readBack.chapter.rename(projectId, pageId, renamed)) throw conflict('changed_outside', 'The chapter changed outside LUDYN meanwhile; look at it in the design doc first.');
      const accepted = readBack.chapter.acceptedRaw(projectId, pageId);
      if (textChanged || renamed === null) {
        if (accepted === null || !readBack.chapter.writeFromGdd(projectId, pageId, chapterTextFrom(accepted, body, pageId), change.put_back)) throw conflict('changed_outside', 'The chapter changed outside LUDYN meanwhile; look at it in the design doc first.');
      }
    } else if (page.kind === 'wiki') {
      if (renamed !== null) readBack.wiki.rename(pageId, renamed);
      if (textChanged || renamed === null) await readBack.wiki.apply(pageId, wikiEdits(readBack.wiki.blocks(pageId), wikiBlocksText(body)));
    } else if (page.kind === 'style') {
      await readBack.style.confirm(pageId, body);
    } else {
      throw unprocessable('gdd_not_readable', 'This kind of page cannot be read back.');
    }
    const now = this.#now();
    this.#o.db.prepare('UPDATE gdd_pages SET hash = ?, text = ?, written_at = ? WHERE project_id = ? AND page_id = ?').run(sha256(disk), disk, new Date(now).toISOString(), projectId, pageId);
    this.#setChange(projectId, pageId, { state: 'confirmed', disk_hash: sha256(disk), name: null }, now);
    if (renamed !== null) this.#o.db.prepare('UPDATE gdd_pages SET name = ? WHERE project_id = ? AND page_id = ?').run(renamed, projectId, pageId);
    this.#announce(projectId);
    return this.view(projectId);
  }

  /**
   * "改回 LUDYN 記的版本": the folder's text kept first (a chapter: a kept-only version in its history; other pages: the
   * profile's put-back folder, 7 days), then LUDYN's version written into the folder.
   */
  revert(projectId: string, pageId: string): GddView {
    const { root, page, row, change } = this.#pageAndRow(projectId, pageId);
    const disk = this.#disk(root, row.file);
    // A page deleted in the folder: "把這一頁放回去".
    const deleted = disk === null && page.editable;
    if (!deleted && (!change || !['wait', 'too_big', 'conflict'].includes(change.state))) throw conflict('gdd_not_waiting', 'This page does not wait for you.');
    const now = this.#now();
    if (disk !== null && sha256(disk) !== row.hash) {
      const accepted = page.kind === 'chapter' ? (this.#o.readBack?.chapter.acceptedRaw(projectId, pageId) ?? null) : null;
      if (accepted !== null && change?.state !== 'too_big') this.#o.readBack!.chapter.keep(projectId, pageId, chapterTextFrom(accepted, splitPage(disk).body, pageId));
      else this.#keepPutBack(projectId, pageId, disk, now);
    }
    this.#o.db.prepare('DELETE FROM gdd_changes WHERE project_id = ? AND page_id = ?').run(projectId, pageId);
    // A page renamed in the folder goes back to LUDYN's name: the pages worked out again without the folder's name.
    const back = change?.name ? buildPages(this.#o.sources(projectId), this.#folderRow(projectId)!.language, this.#remembered(projectId, this.#rows(projectId))).find((one) => one.id === pageId)! : page;
    if (change?.name && disk !== null && back.file !== row.file) rmSync(path.join(root, row.file), { force: true });
    this.#put(projectId, root, back, change?.name ? { ...row, file: back.file } : row, disk === null ? [] : otherHeaderLines(splitPage(disk).header), now);
    this.#announce(projectId);
    return this.view(projectId);
  }

  /** "看被還原的內容": the text a read-only page held before it was put back. */
  putBackText(projectId: string, pageId: string): { text: string; at: string } {
    const change = this.#change(projectId, pageId);
    const dir = this.#o.readBack?.putBackDir;
    if (!change || change.state !== 'put_back' || !change.put_back || !dir) throw notFound('gdd_page_not_found', 'Nothing was put back on this page.');
    try {
      return { text: readFileSync(path.join(dir, projectId, change.put_back), 'utf8'), at: change.at };
    } catch {
      throw notFound('gdd_page_not_found', 'Nothing was put back on this page.');
    }
  }

  /** Every project's pages worked out again (the timer; tests call it with their own clock). */
  tick(): void {
    try {
      this.#forgetOld(this.#now());
    } catch (error) {
      console.error('[core] gdd: forgetting old put-back texts failed', error);
    }
    for (const projectId of this.projects()) {
      try {
        this.#write(projectId);
      } catch (error) {
        console.error('[core] gdd: writing a page failed', error);
      }
    }
  }

  start(): void {
    if (this.#timer) return;
    this.#timer = setInterval(() => this.tick(), GDD_TICK_MS);
    this.#timer.unref?.();
  }

  stop(): void {
    if (this.#timer) clearInterval(this.#timer);
    this.#timer = null;
  }

  /**
   * 整份重寫: every page written from LUDYN's content now; pages waiting for the boss and pages holding conflict
   * markers are left alone.
   */
  rewriteAll(projectId: string): GddView {
    if (!this.#folderRow(projectId)) throw notFound('gdd_not_found', 'This project has no GDD yet.');
    this.#write(projectId, { all: true });
    return this.view(projectId);
  }

  view(projectId: string): GddView {
    const where = this.#root(projectId);
    if (!where) return { projectId, folder: null, path: null, language: null, status: { state: 'match' }, pages: [], copies: [], own: [] };
    const row = this.#folderRow(projectId)!;
    const rows = this.#rows(projectId);
    const pages = buildPages(this.#o.sources(projectId), where.language, this.#remembered(projectId, rows));
    const list: GddPageView[] = pages.map((page) => {
      const kept = rows.get(page.id);
      const disk = kept ? this.#disk(where.root, kept.file) : null;
      return {
        id: page.id,
        kind: page.kind,
        name: kept?.name ?? page.name,
        file: kept?.file ?? page.file,
        editable: page.editable,
        from: page.from,
        updated: kept?.updated ?? null,
        changedInFolder: !!kept && disk !== null && sha256(disk) !== kept.hash,
        missing: !!kept && disk === null,
        change: this.#changeView(projectId, page.id),
        aliases: kept ? (JSON.parse(kept.aliases) as string[]) : page.aliases,
      };
    });
    const names = new Map(list.map((page) => [page.id, page.name]));
    const copies = (this.#o.db.prepare("SELECT page_id, file, name, copy_of, at FROM gdd_changes WHERE project_id = ? AND state = 'copy' ORDER BY at").all(projectId) as Array<{ page_id: string; file: string; name: string; copy_of: string; at: string }>).map((one) => ({
      id: one.page_id,
      file: one.file,
      name: one.name,
      copyOf: names.get(one.copy_of) ?? one.copy_of,
      at: one.at,
    }));
    const theirs = new Set([...list.map((page) => page.file.toLowerCase()), ...copies.map((copy) => copy.file.toLowerCase())]);
    const own = this.#mdFiles(where.root)
      .filter((file) => !theirs.has(file.toLowerCase()))
      .filter((file) => {
        const full = path.join(where.root, file);
        const seen = this.#ids.get(full);
        if (seen) return seen.id === null;
        const text = this.#disk(where.root, file);
        return text !== null && headerValue(splitPage(text).header, 'id') === null;
      })
      .map((file) => ({ id: `file:${file}`, file, name: path.posix.basename(file).replace(/\.md$/i, '') }));
    return { projectId, folder: row.folder, path: where.root, language: where.language, status: this.#status(projectId, list, copies.length), pages: list, copies, own };
  }

  #changeView(projectId: string, pageId: string): GddChangeView | null {
    const row = this.#change(projectId, pageId);
    if (!row) return null;
    // A member's draft decided in the waiting tray: nothing waits on this page any more.
    if (row.state === 'member' && row.draft_id && this.#o.readBack && !this.#o.readBack.draftWaiting(row.draft_id)) {
      this.#o.db.prepare('DELETE FROM gdd_changes WHERE project_id = ? AND page_id = ?').run(projectId, pageId);
      return null;
    }
    const name = (id: string) => this.#o.readBack?.nameOf(id) ?? id;
    return { state: row.state, at: row.at, memberName: row.member_id ? name(row.member_id) : null, draftId: row.draft_id, running: (JSON.parse(row.running) as string[]).map(name), renamedTo: row.name };
  }

  /** Waiting for the boss first, then writing, else both sides match. */
  #status(projectId: string, pages: GddPageView[], copies = 0): GddStatus {
    const waits = (page: GddPageView) => page.change !== null && ['wait', 'member', 'conflict', 'too_big'].includes(page.change.state);
    const waiting = pages.filter((page) => waits(page) || (page.changedInFolder && page.change?.state !== 'put_back') || (page.missing && page.editable)).length + copies;
    if (waiting > 0) return { state: 'waiting', pages: waiting };
    const writing = this.#pending.get(projectId)?.size ?? 0;
    return writing > 0 ? { state: 'writing', pages: writing } : { state: 'match' };
  }

  #announce(projectId: string): void {
    if (!this.#o.publish) return;
    // Not only the status line: a page put back or a change settled leaves "兩邊一致" as it was, and the tab must still hear of it.
    const view = this.view(projectId);
    const status = JSON.stringify([
      view.status,
      view.pages.map((page) => [page.id, page.name, page.change?.state ?? null, page.change?.at ?? null, page.missing, page.changedInFolder]),
      view.copies.map((copy) => copy.id),
      view.own.map((own) => own.id),
    ]);
    if (this.#lastStatus.get(projectId) === status) return;
    this.#lastStatus.set(projectId, status);
    this.#o.publish(projectId);
  }

  /**
   * One page's text as it is in the folder (the GDD tab shows the file itself), with its header split off, and the
   * pages whose links reach it (a link by its name or one of its aliases, in any page of the folder). A deleted page
   * shows LUDYN's own text. A copied page or one of the user's own is opened by its id too.
   */
  page(projectId: string, pageId: string): (GddPageView | (GddOwnPage & { kind: 'own' }) | (GddCopyView & { kind: 'copy' })) & { header: string[]; body: string; linkedFrom: Array<{ id: string; name: string }>; diff: Array<{ op: 'same' | 'del' | 'add'; line: string }> | null } {
    const view = this.view(projectId);
    if (!view.path) throw notFound('gdd_page_not_found', 'No such GDD page.');
    const root = view.path;
    const ludyn = view.pages.find((page) => page.id === pageId);
    const own = view.own.find((page) => page.id === pageId);
    const copy = view.copies.find((page) => page.id === pageId);
    const one = ludyn ?? (own ? { ...own, kind: 'own' as const } : copy ? { ...copy, kind: 'copy' as const } : null);
    if (!one) throw notFound('gdd_page_not_found', 'No such GDD page.');
    let disk = this.#disk(root, one.file);
    const built = ludyn ? buildPages(this.#o.sources(projectId), view.language!, this.#remembered(projectId, this.#rows(projectId))).find((page) => page.id === pageId) : undefined;
    if (disk === null && ludyn) disk = built ? pageText(built, ludyn.updated ?? '') : '';
    const { header, body } = splitPage(disk ?? '');
    // 看差異 on a page waiting for the boss: LUDYN's version against the folder's.
    const diff = built && ludyn?.change && ['wait', 'too_big'].includes(ludyn.change.state) ? diffLines(built.body.replace(/\n+$/, ''), body.replace(/\n+$/, '')) : null;
    const names = new Set([one.name, ...(ludyn?.aliases ?? [])].map((name) => name.toLowerCase()));
    const idOf = new Map<string, { id: string; name: string }>();
    for (const page of view.pages) idOf.set(page.file.toLowerCase(), { id: page.id, name: page.name });
    for (const page of [...view.own, ...view.copies]) idOf.set(page.file.toLowerCase(), { id: page.id, name: page.name });
    const linkedFrom: Array<{ id: string; name: string }> = [];
    for (const file of this.#mdFiles(root)) {
      if (file.toLowerCase() === one.file.toLowerCase()) continue;
      const from = idOf.get(file.toLowerCase());
      const text = from ? this.#disk(root, file) : null;
      if (!from || text === null || Buffer.byteLength(text, 'utf8') > READ_BACK_MAX) continue;
      if (linksIn(splitPage(text).body).some((target) => names.has(target.toLowerCase().replace(/\.md$/, '').split('/').at(-1)!))) linkedFrom.push(from);
    }
    return { ...one, header, body, linkedFrom, diff };
  }
}
