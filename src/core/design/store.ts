import { existsSync, mkdirSync, readFileSync, realpathSync } from 'node:fs';
import path from 'node:path';
import type { DatabaseSync } from 'node:sqlite';
import { conflict, notFound, unprocessable } from '../errors.ts';
import { CONFLICT_MARKERS } from './say.ts';
import { inFileEndings, settleProblem } from './conflicts.ts';
import { chapterIdProblem, hasConflictMarkers, normalize, parseChapter, sha256, styled, styleOf, writeAtomically } from './format.ts';

// This computer's side of a project's design doc: which folder, which chapters, and every version of a chapter the
// user accepted, kept in the append-only revisions table (entity 'design_chapter'). LUDYN writes a chapter only when
// the file on disk is still the version it last read or wrote; anything else is "changed outside" and does not count
// until the user accepts it. What is stored is the file's exact text as written (newlines and BOM included). The
// comparison ignores only newlines (CRLF/LF) and a BOM: git's newline conversion on Windows changes those all the
// time, and a diff would show no line. Writing follows the disk's current newlines and BOM, so such a change is
// never undone.

/** `gdd`: the boss confirmed a change made in the GDD folder. */
export type RevisionSource = 'user' | 'member_redraft' | 'outside' | 'git' | 'gdd';

export interface ChapterRevision {
  revision: number;
  text: string;
  hash: string;
  file: string;
  source: RevisionSource;
  /** Kept only (the disk version saved before going back to the accepted one); never the accepted version. */
  keptOnly: boolean;
  /** LUDYN wrote the front-matter lines into the user's file when taking it in. Not in the API. */
  frontMatterAdded: boolean;
  authorKind: 'user' | 'member';
  authorId: string;
  at: string;
}

export type DiskState = { state: 'same' } | { state: 'changed'; text: string } | { state: 'missing' };

export type DiffLine = { op: 'same' | 'add' | 'del'; line: string };

/** The revisions entity id: a chapter id is only unique inside its project (two checkouts of one repo share ids). */
const entityId = (projectId: string, chapterId: string) => `${projectId}:${chapterId}`;

export class DesignStore {
  #db: DatabaseSync;
  #clock: () => number;
  #projectFolder: (projectId: string) => string;

  /** Where the doc's folder is: the project's, unless LUDYN keeps the doc itself (places.ts). */
  #docBase: (projectId: string) => string;
  /** The user's choice, kept as the doc is made or taken in. */
  chosen: (projectId: string, inProject: boolean) => void;

  constructor(db: DatabaseSync, projectFolder: (projectId: string) => string, clock: () => number = Date.now, place?: { base(projectId: string): string; chosen(projectId: string, inProject: boolean): void }) {
    this.#db = db;
    this.#projectFolder = projectFolder;
    this.#docBase = place?.base ?? projectFolder;
    this.chosen = place?.chosen ?? (() => {});
    this.#clock = clock;
  }

  #now(): string {
    return new Date(this.#clock()).toISOString();
  }

  // ---- the doc ----

  /** Records which folder holds the project's doc (relative to the project; no "..", no absolute path). */
  register(projectId: string, folder: string): void {
    designFolderPlace(this.#docBase(projectId), folder);
    this.#db.prepare('INSERT INTO design_docs (project_id, folder, created_at) VALUES (?, ?, ?) ON CONFLICT (project_id) DO UPDATE SET folder = excluded.folder').run(projectId, folder, this.#now());
  }

  doc(projectId: string): { folder: string; confirmedAt: string | null } | undefined {
    const row = this.#db.prepare('SELECT folder, confirmed_at FROM design_docs WHERE project_id = ?').get(projectId) as { folder: string; confirmed_at: string | null } | undefined;
    return row ? { folder: row.folder, confirmedAt: row.confirmed_at } : undefined;
  }

  /**
   * Earlier folders whose files LUDYN gave front matter and that are no longer part of the doc: kept until the user
   * dismisses them, oldest first. Each switch adds one; the same folder again adds its new files.
   */
  earlierFolders(projectId: string): Array<{ folder: string; frontMatterAdded: string[] }> {
    const row = this.#db.prepare('SELECT earlier_folder FROM design_docs WHERE project_id = ?').get(projectId) as { earlier_folder: string | null } | undefined;
    if (!row?.earlier_folder) return [];
    const parsed = JSON.parse(row.earlier_folder) as unknown;
    return Array.isArray(parsed) ? (parsed as Array<{ folder: string; frontMatterAdded: string[] }>) : [];
  }

  /** Adds one earlier folder's list (the doc's row must exist). */
  keepEarlierFolder(projectId: string, earlier: { folder: string; frontMatterAdded: string[] }): void {
    const kept = this.earlierFolders(projectId);
    const same = kept.find((one) => one.folder.toLowerCase() === earlier.folder.toLowerCase());
    if (same) same.frontMatterAdded = [...same.frontMatterAdded, ...earlier.frontMatterAdded.filter((file) => !same.frontMatterAdded.includes(file))];
    else kept.push({ folder: earlier.folder, frontMatterAdded: [...earlier.frontMatterAdded] });
    this.#db.prepare('UPDATE design_docs SET earlier_folder = ? WHERE project_id = ?').run(JSON.stringify(kept), projectId);
  }

  /** The user dismissed the lists (the window's button). */
  dismissEarlierFolders(projectId: string): void {
    this.#db.prepare('UPDATE design_docs SET earlier_folder = NULL WHERE project_id = ?').run(projectId);
  }

  /**
   * The folder now in use is not an "earlier" one: switching back to a folder takes it off the list. Compared as
   * resolved paths, ignoring case, like the switch itself.
   */
  dropEarlierFolder(projectId: string, folder: string): void {
    const place = (name: string) => path.resolve(path.join(this.#docBase(projectId), name)).toLowerCase();
    const kept = this.earlierFolders(projectId);
    const left = kept.filter((one) => place(one.folder) !== place(folder));
    if (left.length === kept.length) return;
    this.#db.prepare('UPDATE design_docs SET earlier_folder = ? WHERE project_id = ?').run(left.length > 0 ? JSON.stringify(left) : null, projectId);
  }

  /** The project's own folder (where simulation files must be). */
  projectFolder(projectId: string): string {
    return this.#projectFolder(projectId);
  }

  /** The folder the doc's folder is in. Before there is a doc: the project's, where one may have come with it. */
  docBase(projectId: string): string {
    return this.doc(projectId) ? this.#docBase(projectId) : this.#projectFolder(projectId);
  }

  /** The doc's folder on disk; created when asked to. */
  folderPath(projectId: string, create = false): string {
    const doc = this.doc(projectId);
    if (!doc) throw notFound('no_design_doc', 'This project has no design doc.');
    // Checked every time, not only when recorded: a folder recorded by an older version, or one replaced by a
    // junction since, is refused before anything is read or written there.
    const folder = designFolderPlace(this.#docBase(projectId), doc.folder);
    if (create) mkdirSync(folder, { recursive: true });
    return folder;
  }

  /** Where a recorded folder name would be, without checking it (only to compare it with another folder). */
  folderPathOf(projectId: string, folder: string): string {
    return path.join(this.#docBase(projectId), folder);
  }

  /**
   * A first confirmation that stopped half-way and is now run on another folder: the chapters it took in are
   * forgotten, so they are not mixed with the new folder's. Only while the doc is not confirmed; members cannot read
   * an unconfirmed doc, so nothing hangs on them. The revisions stay (append-only history), and front matter already
   * written into the first folder's files stays in those files (not taken out: that would be another change nobody
   * asked for). Returns those files, so the user is told which of their files LUDYN changed and are no longer part
   * of the doc.
   */
  forgetUnconfirmed(projectId: string): string[] {
    if (this.doc(projectId)?.confirmedAt) return [];
    const rows = this.#db.prepare('SELECT chapter_id, file, revision FROM design_chapters WHERE project_id = ? ORDER BY rowid').all(projectId) as Array<{ chapter_id: string; file: string; revision: number }>;
    const changed = rows.filter((row) => this.#revision(projectId, row.chapter_id, row.revision)?.frontMatterAdded === true).map((row) => row.file);
    this.#db.prepare('DELETE FROM design_chapters WHERE project_id = ?').run(projectId);
    return changed;
  }

  /** The user looked at the whole existing doc and started using it (once for the whole doc). */
  confirm(projectId: string): void {
    this.#db.prepare('UPDATE design_docs SET confirmed_at = ? WHERE project_id = ? AND confirmed_at IS NULL').run(this.#now(), projectId);
  }

  // ---- versions ----

  #insert(projectId: string, chapterId: string, file: string, text: string, source: RevisionSource, author: { kind: 'user' | 'member'; id: string }, keptOnly: boolean, frontMatterAdded = false): number {
    const id = entityId(projectId, chapterId);
    const last = this.#db.prepare("SELECT MAX(version) AS v FROM revisions WHERE entity = 'design_chapter' AND entity_id = ?").get(id) as { v: number | null };
    const version = (last.v ?? 0) + 1;
    // frontMatterAdded: LUDYN wrote the front-matter lines into the user's file to take it in (only on the first
    // confirmation or adding a file to the contents); kept so the user can be told later.
    const body = JSON.stringify(frontMatterAdded ? { text, hash: sha256(text), file, source, keptOnly, frontMatterAdded } : { text, hash: sha256(text), file, source, keptOnly });
    this.#db
      .prepare("INSERT INTO revisions (entity, entity_id, version, author_kind, author_id, body, reason, at) VALUES ('design_chapter', ?, ?, ?, ?, ?, ?, ?)")
      .run(id, version, author.kind, author.id, body, source, this.#now());
    return version;
  }

  /** Records `text` (the file's exact text) as the chapter's accepted version. Returns the new revision number. */
  adopt(projectId: string, chapterId: string, file: string, text: string, source: RevisionSource, author: { kind: 'user' | 'member'; id: string }, frontMatterAdded = false): number {
    const version = this.#insert(projectId, chapterId, file, text, source, author, false, frontMatterAdded);
    this.#db
      .prepare('INSERT INTO design_chapters (project_id, chapter_id, file, revision) VALUES (?, ?, ?, ?) ON CONFLICT (project_id, chapter_id) DO UPDATE SET file = excluded.file, revision = excluded.revision, deleted_at = NULL')
      .run(projectId, chapterId, file, version);
    return version;
  }

  #revision(projectId: string, chapterId: string, version: number): ChapterRevision | undefined {
    const row = this.#db.prepare("SELECT * FROM revisions WHERE entity = 'design_chapter' AND entity_id = ? AND version = ?").get(entityId(projectId, chapterId), version) as Record<string, unknown> | undefined;
    return row ? revisionOf(row) : undefined;
  }

  /** The accepted version now: what members read, what quests compare with, what is exported. */
  accepted(projectId: string, chapterId: string): ChapterRevision | undefined {
    const row = this.#db.prepare('SELECT revision FROM design_chapters WHERE project_id = ? AND chapter_id = ? AND deleted_at IS NULL').get(projectId, chapterId) as { revision: number } | undefined;
    return row && row.revision > 0 ? this.#revision(projectId, chapterId, row.revision) : undefined;
  }

  /** Every kept version of a chapter, oldest first. */
  history(projectId: string, chapterId: string): ChapterRevision[] {
    return (this.#db.prepare("SELECT * FROM revisions WHERE entity = 'design_chapter' AND entity_id = ? ORDER BY version").all(entityId(projectId, chapterId)) as Record<string, unknown>[]).map(revisionOf);
  }

  /** A chapter moved to the trash (its file is moved by the caller); adopt() brings it back. */
  markDeleted(projectId: string, chapterId: string, place: number | null = null): void {
    this.#db.prepare('UPDATE design_chapters SET deleted_at = ?, deleted_place = ? WHERE project_id = ? AND chapter_id = ?').run(this.#now(), place, projectId, chapterId);
  }

  /** Where a deleted chapter was in the contents when it was deleted (null when not known). */
  deletedPlace(projectId: string, chapterId: string): number | null {
    const row = this.#db.prepare('SELECT deleted_place FROM design_chapters WHERE project_id = ? AND chapter_id = ? AND deleted_at IS NOT NULL').get(projectId, chapterId) as { deleted_place: number | null } | undefined;
    return row?.deleted_place ?? null;
  }

  /**
   * "刪掉的章節": every deleted chapter whose last accepted version is kept, the most recently deleted first, with
   * when and how many quests are linked to it.
   */
  deletedChapters(projectId: string): Array<{ chapterId: string; title: string; deletedAt: string; quests: number }> {
    const rows = this.#db.prepare('SELECT chapter_id, file, deleted_at FROM design_chapters WHERE project_id = ? AND deleted_at IS NOT NULL ORDER BY deleted_at DESC, rowid DESC').all(projectId) as Array<{ chapter_id: string; file: string; deleted_at: string }>;
    const out: Array<{ chapterId: string; title: string; deletedAt: string; quests: number }> = [];
    for (const row of rows) {
      const last = this.deleted(projectId, row.chapter_id);
      if (!last) continue;
      const quests = (this.#db.prepare('SELECT COUNT(DISTINCT quest_id) AS n FROM design_links WHERE project_id = ? AND chapter_id = ? AND quest_id IS NOT NULL').get(projectId, row.chapter_id) as { n: number }).n;
      out.push({ chapterId: row.chapter_id, title: parseChapter(last.text).title || row.file.replace(/\.md$/i, ''), deletedAt: row.deleted_at, quests });
    }
    return out;
  }

  /** The file this chapter id belongs to in the table (deleted chapters too), or undefined when it is not recorded. */
  ownerFile(projectId: string, chapterId: string): string | undefined {
    return (this.#db.prepare('SELECT file FROM design_chapters WHERE project_id = ? AND chapter_id = ?').get(projectId, chapterId) as { file: string } | undefined)?.file;
  }

  /** A deleted chapter's title from its last accepted version, or undefined when none is kept. */
  deletedTitle(projectId: string, chapterId: string): string | undefined {
    const last = this.deleted(projectId, chapterId);
    if (!last) return undefined;
    const title = parseChapter(last.text).title;
    return title || undefined;
  }

  /** The last accepted version of a deleted chapter (to restore it). */
  deleted(projectId: string, chapterId: string): ChapterRevision | undefined {
    const row = this.#db.prepare('SELECT revision FROM design_chapters WHERE project_id = ? AND chapter_id = ? AND deleted_at IS NOT NULL').get(projectId, chapterId) as { revision: number } | undefined;
    return row ? this.#revision(projectId, chapterId, row.revision) : undefined;
  }

  chapters(projectId: string): Array<{ chapterId: string; file: string; revision: number }> {
    return (this.#db.prepare('SELECT chapter_id, file, revision FROM design_chapters WHERE project_id = ? AND deleted_at IS NULL ORDER BY rowid').all(projectId) as Array<{ chapter_id: string; file: string; revision: number }>).map((row) => ({ chapterId: row.chapter_id, file: row.file, revision: row.revision }));
  }

  // ---- the file on disk against the accepted version ----

  /** Same as the accepted version, changed outside (with the disk text), or missing. */
  diskState(projectId: string, chapterId: string): DiskState {
    const accepted = this.accepted(projectId, chapterId);
    if (!accepted) throw notFound('chapter_not_found', 'No such chapter.');
    const file = path.join(this.folderPath(projectId), accepted.file);
    if (!existsSync(file)) return { state: 'missing' };
    const text = readFileSync(file, 'utf8');
    return sameContent(text, accepted.text) ? { state: 'same' } : { state: 'changed', text };
  }

  /**
   * The file's text as it is on disk, byte for byte, when it holds the accepted version (it may differ in line endings
   * or BOM only); null when it was changed outside or is missing. What a change put into the file is built on, so the
   * disk's own line endings stay.
   */
  diskTextWhenSame(projectId: string, chapterId: string): string | null {
    const accepted = this.accepted(projectId, chapterId);
    if (!accepted) throw notFound('chapter_not_found', 'No such chapter.');
    const file = path.join(this.folderPath(projectId), accepted.file);
    if (!existsSync(file)) return null;
    const text = readFileSync(file, 'utf8');
    return sameContent(text, accepted.text) ? text : null;
  }

  /**
   * The only way LUDYN writes a chapter: only when the disk still holds the accepted version (or the chapter is
   * new). Otherwise nothing is written and the answer says the chapter changed outside.
   */
  write(projectId: string, chapterId: string, file: string, text: string, source: RevisionSource, author: { kind: 'user' | 'member'; id: string }): { written: true; revision: number } | { written: false; outside: DiskState } {
    keepsChapterId(text, chapterId);
    const accepted = this.accepted(projectId, chapterId);
    let style = styleOf(text);
    if (accepted) {
      const disk = this.diskState(projectId, chapterId);
      if (disk.state !== 'same') return { written: false, outside: disk };
      // The disk's newlines and BOM now (git may have converted them), not the ones LUDYN last wrote.
      style = styleOf(readFileSync(path.join(this.folderPath(projectId), accepted.file), 'utf8'));
    } else if (existsSync(path.join(this.folderPath(projectId), file))) {
      throw conflict('file_exists', `A file named ${file} is already in the design doc folder.`);
    }
    const folder = this.folderPath(projectId, true);
    // Text already in the disk's style (a line edited in place) is written as it is, so a file mixing newlines keeps
    // them; text in another style (from the editor) gets the disk's.
    const given = styleOf(text);
    const out = given.newline === style.newline && given.bom === style.bom ? text : styled(normalize(text), style);
    writeAtomically(path.join(folder, file), out);
    return { written: true, revision: this.adopt(projectId, chapterId, file, out, source, author) };
  }

  /**
   * The GDD's "是我改的" on a chapter's page: `text` (a whole chapter file) written and accepted with the source `gdd`.
   * Written over the disk while it holds the accepted version, or the conflict-marked text the GDD put there
   * (`overHash`, its hash newlines aside); otherwise nothing is written (the chapter changed outside).
   */
  writeFromGdd(projectId: string, chapterId: string, text: string, overHash: string | null): { written: true; revision: number } | { written: false } {
    const disk = this.diskState(projectId, chapterId);
    if (disk.state === 'same') {
      const wrote = this.write(projectId, chapterId, this.accepted(projectId, chapterId)!.file, text, 'gdd', { kind: 'user', id: '' });
      return wrote.written ? wrote : { written: false };
    }
    if (disk.state !== 'changed' || overHash === null || sha256(normalize(disk.text)) !== overHash) return { written: false };
    keepsChapterId(text, chapterId);
    const accepted = this.accepted(projectId, chapterId)!;
    const out = styled(normalize(text), styleOf(disk.text));
    writeAtomically(path.join(this.folderPath(projectId), accepted.file), out);
    return { written: true, revision: this.adopt(projectId, chapterId, accepted.file, out, 'gdd', { kind: 'user', id: '' }) };
  }

  /** The GDD's "改回 LUDYN 記的版本" on a chapter's page: the folder's text kept as a kept-only version, never lost. */
  keepFromGdd(projectId: string, chapterId: string, text: string): number {
    const accepted = this.accepted(projectId, chapterId);
    if (!accepted) throw notFound('chapter_not_found', 'No such chapter.');
    return this.#insert(projectId, chapterId, accepted.file, text, 'gdd', { kind: 'user', id: '' }, true);
  }

  /** "Use the outside version": the disk text becomes the accepted version (from git when the caller knows so). */
  adoptOutside(projectId: string, chapterId: string, from: 'outside' | 'git'): number {
    const disk = this.diskState(projectId, chapterId);
    if (disk.state !== 'changed') throw conflict('not_changed_outside', 'This chapter was not changed outside.');
    // A file whose chapter id was changed or removed outside is not taken as this chapter (fix it outside, or go back).
    keepsChapterId(disk.text, chapterId);
    return this.adopt(projectId, chapterId, this.accepted(projectId, chapterId)!.file, disk.text, from, { kind: 'user', id: '' });
  }

  /**
   * A git conflict settled by the user ("用我這邊", "用合併進來的", or their own merge): `text` is written over the file and
   * recorded as the user's change, only while the disk is still the conflicted text the user was shown (`diskHash`,
   * the hash of that text, newlines aside). The disk text is kept first as a kept-only version. The chapter id must
   * stay and no conflict marker may be left (keepsChapterId). No git command is run.
   */
  settleConflict(projectId: string, chapterId: string, diskHash: string, text: string): number {
    const disk = this.diskState(projectId, chapterId);
    if (disk.state !== 'changed' || sha256(normalize(disk.text)) !== diskHash) throw conflict('disk_moved', 'The file changed after it was shown; look at it again.');
    // The same judgement the conflict route shows per side, with the existing codes, then the usual chapter id
    // check.
    const problem = settleProblem(text, chapterId);
    if (problem === 'conflict_markers') throw unprocessable('conflict_markers', CONFLICT_MARKERS.en);
    if (problem === 'invalid_text') throw unprocessable('invalid_text', 'The chapter id line cannot be changed or removed.');
    keepsChapterId(text, chapterId);
    // New lines in the file's own line endings, the rest byte for byte.
    const written = inFileEndings(text, disk.text);
    const accepted = this.accepted(projectId, chapterId)!;
    this.#insert(projectId, chapterId, accepted.file, disk.text, 'outside', { kind: 'user', id: '' }, true);
    writeAtomically(path.join(this.folderPath(projectId), accepted.file), written);
    return this.adopt(projectId, chapterId, accepted.file, written, 'user', { kind: 'user', id: '' });
  }

  /**
   * "Go back to LUDYN's version": the disk text is kept first (a kept-only version, never lost), then the accepted
   * version is written back. Returns the kept version's number.
   */
  revertOutside(projectId: string, chapterId: string): number {
    const accepted = this.accepted(projectId, chapterId)!;
    const disk = this.diskState(projectId, chapterId);
    if (disk.state === 'same') throw conflict('not_changed_outside', 'This chapter was not changed outside.');
    const kept = disk.state === 'changed' ? this.#insert(projectId, chapterId, accepted.file, disk.text, 'outside', { kind: 'user', id: '' }, true) : 0;
    const out = disk.state === 'changed' ? styled(normalize(accepted.text), styleOf(disk.text)) : accepted.text;
    writeAtomically(path.join(this.folderPath(projectId, true), accepted.file), out);
    return kept;
  }
}

function revisionOf(row: Record<string, unknown>): ChapterRevision {
  const body = JSON.parse(row['body'] as string) as { text: string; hash: string; file: string; source: RevisionSource; keptOnly?: boolean; frontMatterAdded?: boolean };
  return {
    revision: Number(row['version']),
    text: body.text,
    hash: body.hash,
    file: body.file,
    source: body.source,
    keptOnly: body.keptOnly === true,
    frontMatterAdded: body.frontMatterAdded === true,
    authorKind: row['author_kind'] as 'user' | 'member',
    authorId: row['author_id'] as string,
    at: row['at'] as string,
  };
}

/**
 * A line diff (longest common subsequence): what was removed, added and kept, in order. Lines are compared after
 * normalizing newlines, so CRLF against LF is not a change.
 */
export function diffLines(before: string, after: string): DiffLine[] {
  const a = before.replace(/\r\n/g, '\n').split('\n');
  const b = after.replace(/\r\n/g, '\n').split('\n');
  const n = a.length;
  const m = b.length;
  const table: Uint32Array[] = Array.from({ length: n + 1 }, () => new Uint32Array(m + 1));
  for (let i = n - 1; i >= 0; i -= 1) {
    for (let j = m - 1; j >= 0; j -= 1) table[i]![j] = a[i] === b[j] ? table[i + 1]![j + 1]! + 1 : Math.max(table[i + 1]![j]!, table[i]![j + 1]!);
  }
  const out: DiffLine[] = [];
  let i = 0;
  let j = 0;
  while (i < n && j < m) {
    if (a[i] === b[j]) {
      out.push({ op: 'same', line: a[i]! });
      i += 1;
      j += 1;
    } else if (table[i + 1]![j]! >= table[i]![j + 1]!) out.push({ op: 'del', line: a[i++]! });
    else out.push({ op: 'add', line: b[j++]! });
  }
  while (i < n) out.push({ op: 'del', line: a[i++]! });
  while (j < m) out.push({ op: 'add', line: b[j++]! });
  return out;
}

/** The same chapter apart from newlines (CRLF/LF) and a BOM. */
export const sameContent = (a: string, b: string) => sha256(normalize(a)) === sha256(normalize(b));

/**
 * The chapter id line is what questions, quests and redrafts hang on: no text whose id is missing or different is
 * written or accepted as this chapter. Checked here, in the store, so that every path that writes or accepts a whole
 * chapter (a save, adopting an outside change, a redraft) goes through it. The user is told, nothing is put back
 * silently.
 */
export function keepsChapterId(text: string, chapterId: string): void {
  // The chapter key twice in the front matter is refused, not one of them taken; a second front matter is refused
  // too; a body line starting with "chapter:" is the user's text. The same check as settling a conflict
  // (chapterIdProblem).
  if (chapterIdProblem(text, chapterId)) throw unprocessable('invalid_text', 'The chapter id line cannot be changed or removed.');
  // git conflict markers are never accepted: the accepted version is what members read, the export and quests
  // use. The user removes them and saves again. Code and sentence chosen (A).
  if (hasConflictMarkers(text)) throw unprocessable('conflict_markers', CONFLICT_MARKERS.en);
}

const INVALID_FOLDER = 'The design doc folder must be a folder name inside the project.';

/**
 * The first check on a design doc folder, on the name alone: a relative name, one or more parts separated by either
 * slash. Refused: an empty name, a full path, a drive letter (also "C:x", which is relative to that drive), a share,
 * an empty part, a part ending in a dot or a space ("design-doc." or "design-doc ", which Windows would quietly turn
 * into another name; "." and ".." are such parts too; refused rather than accepted and left to Windows), and
 * characters Windows does not allow in a folder name (":" would name a stream). The second check is
 * designFolderPlace.
 */
export function checkFolderName(folder: string): void {
  // The separator class is built from a character code (a backslash written into a regular expression through
  // a shell heredoc lost its escape, and "..\outside" got past).
  const parts = folder.split(PATH_SEPARATOR);
  const bad = folder === '' || path.isAbsolute(folder) || /^[a-zA-Z]:/.test(folder) || parts.some((part) => part === '' || /[. ]$/.test(part) || /[<>:"|?*\u0000-\u001f]/.test(part));
  if (bad) throw unprocessable('invalid_folder', INVALID_FOLDER);
}

/** Either slash. */
export const PATH_SEPARATOR = new RegExp(`[/${String.fromCharCode(92).repeat(2)}]`);

/** A path's real place, also for one that does not exist yet (its nearest existing folder is resolved). */
export function realPlace(target: string): string {
  let existing = path.resolve(target);
  const rest: string[] = [];
  while (!existsSync(existing)) {
    const parent = path.dirname(existing);
    if (parent === existing) return path.resolve(target);
    rest.unshift(path.basename(existing));
    existing = parent;
  }
  try {
    return path.join(realpathSync.native(existing), ...rest);
  } catch {
    return path.resolve(target);
  }
}

/**
 * The design doc folder on disk, after both checks: the name check, then the folder's real place (junctions and
 * links followed) must be under the project folder's real place, not the project folder itself. Every entry point
 * goes through here: creating a doc, the first confirmation, the overview, the guard hook, and everything else that
 * reads or writes the doc's files (DesignStore.folderPath).
 */
export function designFolderPlace(projectFolder: string, folder: string): string {
  checkFolderName(folder);
  const full = path.join(projectFolder, folder);
  const relative = path.relative(realPlace(projectFolder).toLowerCase(), realPlace(full).toLowerCase());
  if (relative === '' || relative === '..' || relative.startsWith(`..${path.sep}`) || path.isAbsolute(relative)) throw unprocessable('invalid_folder', INVALID_FOLDER);
  return full;
}
