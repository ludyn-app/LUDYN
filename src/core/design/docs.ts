import { existsSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync } from 'node:fs';
import path from 'node:path';
import { ApiError, conflict, notFound, unprocessable } from '../errors.ts';
import {
  DEFAULT_FOLDER, NEW_FILE_STYLE, editFrontMatter, editTitleLine, editToc, fileNameFor, frontMatterKeyCount, hasConflictMarkers, newChapterId, normalize, parseChapter, parseToc, serializeChapter, serializeToc,
  splitFrontMatter, styled, writeAtomically, type TableOfContents,
} from './format.ts';
import { designFolderPlace, type DesignStore } from './store.ts';
import { CONFLICT_MARKERS } from './say.ts';

// Making a design doc and keeping its table of contents. Every chapter write goes through DesignStore (only over the
// accepted version). README.md is the order of reading; it is read loosely and rewritten in its own newlines and BOM.
// Deleted chapters go to the profile's trash, not left in the project. The sentence README.md carries under its title
// is passed in by the caller.

export interface NewChapter {
  title: string;
  numbers: boolean;
  market?: boolean;
}

const USER = { kind: 'user' as const, id: '' };
const TITLE_MAX = 200;

function checkTitle(title: unknown): string {
  const text = typeof title === 'string' ? title.trim() : '';
  if (!text || [...text].length > TITLE_MAX || /[\r\n]/.test(text)) throw unprocessable('invalid_title', `A chapter title is one line of 1 to ${TITLE_MAX} characters.`);
  return text;
}

export class DesignDocs {
  #store: DesignStore;
  #trashDir: string;

  /** `trashDir` is the profile's design-doc-trash folder. */
  #write: (file: string, text: string) => void;

  /** `write` is for tests only (a stand-in that fails on a chosen file); LUDYN writes through writeAtomically. */
  constructor(store: DesignStore, trashDir: string, options: { write?: (file: string, text: string) => void } = {}) {
    this.#store = store;
    this.#trashDir = trashDir;
    this.#write = options.write ?? writeAtomically;
  }

  #folder(projectId: string): string {
    return this.#store.folderPath(projectId);
  }

  #readToc(projectId: string): { toc: TableOfContents; raw: string | null } {
    const file = path.join(this.#folder(projectId), 'README.md');
    if (!existsSync(file)) return { toc: { title: '', targetPlayTime: null, files: [] }, raw: null };
    const raw = readFileSync(file, 'utf8');
    return { toc: parseToc(raw), raw };
  }

  /** Rewrites README.md in its own newlines and BOM, with each listed chapter's current title. */
  #writeToc(projectId: string, toc: TableOfContents, raw: string | null, readingLine: string): void {
    const titles = new Map<string, string>();
    for (const file of toc.files) {
      const full = path.join(this.#folder(projectId), file);
      if (existsSync(full)) titles.set(file, parseChapter(readFileSync(full, 'utf8')).title || file.replace(/\.md$/i, ''));
    }
    // An existing README.md is edited in place (only the list and changed values); a new one is written whole.
    const text = raw === null ? styled(serializeToc(toc, titles, readingLine), NEW_FILE_STYLE) : editToc(raw, toc, titles);
    writeAtomically(path.join(this.#folder(projectId), 'README.md'), text);
  }

  #filesInFolder(projectId: string): string[] {
    return readdirSync(this.#folder(projectId)).filter((name) => name.toLowerCase().endsWith('.md'));
  }

  /**
   * A new doc: the folder (design-doc by default, in the profile unless the user wants it in the project), README.md, one file per chosen chapter. The user made it here, so it
   * counts as confirmed on this computer. Refuses a folder that already holds a README.md.
   */
  create(projectId: string, input: { folder?: string; inProject?: boolean; title: string; targetPlayTime?: string | null; chapters: NewChapter[]; readingLine: string }): { chapters: Array<{ chapterId: string; file: string }> } {
    const folder = input.folder?.trim() || DEFAULT_FOLDER;
    const title = checkTitle(input.title);
    if (this.#store.doc(projectId)) throw conflict('design_doc_exists', 'This project already has a design doc.');
    this.#store.chosen(projectId, input.inProject ?? false);
    this.#store.register(projectId, folder);
    const dir = this.#store.folderPath(projectId, true);
    if (existsSync(path.join(dir, 'README.md'))) throw conflict('file_exists', 'The folder already has a README.md.');
    const made: Array<{ chapterId: string; file: string }> = [];
    const taken = this.#filesInFolder(projectId);
    for (const chapter of input.chapters) {
      const chapterTitle = checkTitle(chapter.title);
      const file = fileNameFor(chapterTitle, [...taken, 'README.md']);
      taken.push(file);
      const chapterId = newChapterId();
      this.#store.write(projectId, chapterId, file, serializeChapter({ id: chapterId, ready: false, numbers: chapter.numbers, market: chapter.market, title: chapterTitle, body: '' }), 'user', USER);
      made.push({ chapterId, file });
    }
    const target = typeof input.targetPlayTime === 'string' && input.targetPlayTime.trim() ? input.targetPlayTime.trim() : null;
    this.#writeToc(projectId, { title, targetPlayTime: target, files: made.map((one) => one.file) }, null, input.readingLine);
    this.#store.confirm(projectId);
    return { chapters: made };
  }

  /** The table of contents as written, plus chapter files in the folder it does not list. */
  contents(projectId: string): TableOfContents & { notListed: string[] } {
    const { toc } = this.#readToc(projectId);
    const listed = new Set(toc.files.map((file) => file.toLowerCase()));
    return { ...toc, notListed: this.#filesInFolder(projectId).filter((file) => file.toLowerCase() !== 'readme.md' && !listed.has(file.toLowerCase())) };
  }

  /** "＋ 新增一章": a new empty chapter at the end of the list. */
  addChapter(projectId: string, chapter: NewChapter, readingLine: string): { chapterId: string; file: string } {
    const title = checkTitle(chapter.title);
    const file = fileNameFor(title, [...this.#filesInFolder(projectId), 'README.md']);
    const chapterId = newChapterId();
    this.#store.write(projectId, chapterId, file, serializeChapter({ id: chapterId, ready: false, numbers: chapter.numbers, market: chapter.market, title, body: '' }), 'user', USER);
    const { toc, raw } = this.#readToc(projectId);
    this.#writeToc(projectId, { ...toc, files: [...toc.files, file] }, raw, readingLine);
    return { chapterId, file };
  }

  /** A file the list did not name, added at the end ("加進目錄"). */
  addToContents(projectId: string, file: string, readingLine: string): { chapterId: string; addedFrontMatter: boolean } {
    if (!this.contents(projectId).notListed.includes(file)) throw notFound('chapter_not_found', 'That file is not an unlisted chapter.');
    // Taken in as a chapter: its id is kept unless it has none or the table says the id belongs to another file (a
    // copied chapter); the original keeps its id, so its questions and quests stay right. A file with git conflict
    // markers or the chapter key twice is refused, the file untouched.
    const problem = takeInProblem(readFileSync(path.join(this.#folder(projectId), file), 'utf8'));
    if (problem) throw new ApiError(422, problem, problem === 'conflict_markers' ? CONFLICT_MARKERS.en : 'The chapter id line cannot be changed or removed.');
    const id = parseChapter(readFileSync(path.join(this.#folder(projectId), file), 'utf8')).id;
    const owner = id === null ? undefined : this.#store.ownerFile(projectId, id);
    const keep = id !== null && (owner === undefined || owner.toLowerCase() === file.toLowerCase());
    const taken = this.#takeIn(projectId, file, keep);
    const { toc, raw } = this.#readToc(projectId);
    this.#writeToc(projectId, { ...toc, files: [...toc.files, file] }, raw, readingLine);
    return taken;
  }

  /** Accepts a chapter file as it is, giving it a new id (written into its front matter) unless `keepId`. */
  #takeIn(projectId: string, file: string, keepId: boolean): { chapterId: string; addedFrontMatter: boolean } {
    const full = path.join(this.#folder(projectId), file);
    const raw = readFileSync(full, 'utf8');
    const chapter = parseChapter(raw);
    let text = raw;
    let chapterId = chapter.id;
    if (!keepId || chapterId === null) {
      chapterId = newChapterId();
    }
    // The only change LUDYN makes to a user's file by itself: the front-matter lines are inserted (or the chapter id
    // replaced, for a copy). Nothing else, not even a title line, is added or moved.
    const values: Array<[string, string]> = [];
    if (chapterId !== chapter.id) values.push(['chapter', chapterId]);
    const fields = splitFrontMatter(normalize(raw)).fields;
    if (!fields.has('ready')) values.push(['ready', 'no']);
    if (!fields.has('numbers')) values.push(['numbers', 'no']);
    if (values.length > 0) {
      text = editFrontMatter(raw, values);
      this.#write(full, text);
    }
    // Taken in already by an earlier run that stopped half-way: not recorded twice.
    const accepted = this.#store.accepted(projectId, chapterId);
    if (!(accepted && accepted.file === file && accepted.text === text)) this.#store.adopt(projectId, chapterId, file, text, 'outside', USER, text !== raw);
    return { chapterId, addedFrontMatter: text !== raw };
  }

  /** New reading order: exactly the listed files, in another order. */
  reorder(projectId: string, files: string[], readingLine: string): void {
    const { toc, raw } = this.#readToc(projectId);
    const same = files.length === toc.files.length && [...files].sort().join('\n') === [...toc.files].sort().join('\n');
    if (!same) throw unprocessable('invalid_order', 'The new order must list the same chapters.');
    this.#writeToc(projectId, { ...toc, files }, raw, readingLine);
  }

  /** The book's title and target play time (front matter of README.md). */
  setDoc(projectId: string, input: { title?: string; targetPlayTime?: string | null }, readingLine: string): void {
    const { toc, raw } = this.#readToc(projectId);
    const title = input.title === undefined ? toc.title : checkTitle(input.title);
    const target = input.targetPlayTime === undefined ? toc.targetPlayTime : input.targetPlayTime && input.targetPlayTime.trim() ? input.targetPlayTime.trim() : null;
    this.#writeToc(projectId, { ...toc, title, targetPlayTime: target }, raw, readingLine);
  }

  /**
   * Renames a chapter: the title line and the file name change together (git sees a rename); links use the chapter id,
   * so nothing breaks. Refused, like any write, when the chapter changed outside.
   */
  rename(projectId: string, chapterId: string, newTitle: string, readingLine: string): { file: string } | { outside: true } {
    const title = checkTitle(newTitle);
    const accepted = this.#store.accepted(projectId, chapterId);
    if (!accepted) throw notFound('chapter_not_found', 'No such chapter.');
    const others = this.#filesInFolder(projectId).filter((file) => file.toLowerCase() !== accepted.file.toLowerCase());
    const file = fileNameFor(title, [...others, 'README.md']);
    // Only the title line changes.
    const wrote = this.#store.write(projectId, chapterId, file, editTitleLine(accepted.text, title), 'user', USER);
    if (!wrote.written) return { outside: true };
    if (file.toLowerCase() !== accepted.file.toLowerCase()) rmSync(path.join(this.#folder(projectId), accepted.file), { force: true });
    const { toc, raw } = this.#readToc(projectId);
    this.#writeToc(projectId, { ...toc, files: toc.files.map((one) => (one === accepted.file ? file : one)) }, raw, readingLine);
    return { file };
  }

  /** Marks or unmarks "ready to build", "numbers chapter" or "market data" (written into the file's front matter). */
  setFlags(projectId: string, chapterId: string, flags: { ready?: boolean; numbers?: boolean; market?: boolean }): { written: boolean } {
    const accepted = this.#store.accepted(projectId, chapterId);
    if (!accepted) throw notFound('chapter_not_found', 'No such chapter.');
    // Only those front-matter values change.
    const values: Array<[string, string]> = [];
    if (flags.ready !== undefined) values.push(['ready', flags.ready ? 'yes' : 'no']);
    if (flags.numbers !== undefined) values.push(['numbers', flags.numbers ? 'yes' : 'no']);
    if (flags.market !== undefined) values.push(['market', flags.market ? 'yes' : 'no']);
    return { written: this.#store.write(projectId, chapterId, accepted.file, editFrontMatter(accepted.text, values), 'user', USER).written };
  }

  /**
   * Deletes a chapter: its file moves to the profile's trash (nothing left in the project), it leaves the list, and
   * the database remembers it so restore brings it back with the same id (links come back too). No confirmation: it
   * can be undone.
   */
  remove(projectId: string, chapterId: string, readingLine: string): void {
    const accepted = this.#store.accepted(projectId, chapterId);
    if (!accepted) throw notFound('chapter_not_found', 'No such chapter.');
    const from = path.join(this.#folder(projectId), accepted.file);
    const trash = path.join(this.#trashDir, projectId);
    mkdirSync(trash, { recursive: true });
    if (existsSync(from)) renameSync(from, path.join(trash, `${chapterId}-${Date.now()}.md`));
    const { toc, raw } = this.#readToc(projectId);
    const place = toc.files.indexOf(accepted.file);
    this.#store.markDeleted(projectId, chapterId, place >= 0 ? place : null);
    this.#writeToc(projectId, { ...toc, files: toc.files.filter((file) => file !== accepted.file) }, raw, readingLine);
  }

  /**
   * Brings a deleted chapter back at its place in the contents (at the end when the place is not known, for
   * chapters deleted before it was kept), with a new file name if the old one is taken.
   */
  restore(projectId: string, chapterId: string, readingLine: string): { file: string } {
    const last = this.#store.deleted(projectId, chapterId);
    if (!last) throw notFound('chapter_not_found', 'No such deleted chapter.');
    const place = this.#store.deletedPlace(projectId, chapterId);
    const title = parseChapter(last.text).title;
    const file = existsSync(path.join(this.#folder(projectId), last.file)) ? fileNameFor(title, [...this.#filesInFolder(projectId), 'README.md']) : last.file;
    writeAtomically(path.join(this.#folder(projectId), file), last.text);
    this.#store.adopt(projectId, chapterId, file, last.text, 'user', USER);
    const { toc, raw } = this.#readToc(projectId);
    const files = [...toc.files];
    files.splice(place === null ? files.length : Math.min(place, files.length), 0, file);
    this.#writeToc(projectId, { ...toc, files }, raw, readingLine);
    return { file };
  }

  /**
   * The first time on this computer with a doc that is already there (decided: the whole doc at once): every chapter
   * file is accepted as it is; a file without the three front-matter lines gets them (the only change LUDYN makes to
   * the user's files by itself, said on the screen before the button). Chapters listed first, in order.
   */
  confirmExisting(projectId: string, folder?: string): Array<{ chapterId: string; file: string; addedFrontMatter: boolean }> {
    return this.confirmWithReport(projectId, folder).chapters;
  }

  /**
   * confirmExisting, with what the user is told after switching folders: when an earlier run on another folder
   * stopped half-way and is forgotten, earlierFolder lists that folder's files LUDYN had given front matter (left
   * as they are; they are no longer part of the doc). Absent when nothing like that happened.
   */
  /**
   * The first-open page: every chapter of a design doc not confirmed on this computer yet, as it is on disk, in the
   * contents' order (then the files not listed), with its title, how many characters it has (white space and the
   * title line not counted), its readable text, and whether it already has its first lines. Read only: nothing is
   * recorded or written.
   */
  firstLook(projectId: string, folder?: string): { folder: string; title: string; chapters: Array<{ file: string; title: string; characters: number; text: string; hasHead: boolean }> } {
    const existing = this.#store.doc(projectId);
    const chosen = folder ?? existing?.folder ?? DEFAULT_FOLDER;
    const dir = designFolderPlace(this.#store.docBase(projectId), chosen);
    const readme = path.join(dir, 'README.md');
    const toc = existsSync(readme) ? parseToc(readFileSync(readme, 'utf8')) : { title: '', targetPlayTime: null, files: [] as string[] };
    const inFolder = existsSync(dir) ? readdirSync(dir).filter((name) => name.toLowerCase().endsWith('.md') && name.toLowerCase() !== 'readme.md') : [];
    const listed = new Set(toc.files.map((file) => file.toLowerCase()));
    const files = [...toc.files.filter((file) => existsSync(path.join(dir, file))), ...inFolder.filter((file) => !listed.has(file.toLowerCase()))];
    // A README written elsewhere may carry its title only on its "# " line, not in its first lines.
    const headed = existsSync(readme) ? (/^# (.+)$/m.exec(splitFrontMatter(normalize(readFileSync(readme, 'utf8'))).rest)?.[1]?.trim() ?? '') : '';
    return {
      folder: chosen,
      title: toc.title || headed,
      chapters: files.map((file) => {
        const raw = readFileSync(path.join(dir, file), 'utf8');
        const chapter = parseChapter(raw);
        const text = splitFrontMatter(normalize(raw)).rest;
        const body = text.split('\n').filter((line) => !/^# \S/.test(line)).join('');
        return { file, title: chapter.title || file.replace(/\.md$/i, ''), characters: [...body.replace(/\s+/gu, '')].length, text, hasHead: frontMatterKeyCount(raw, 'chapter') === 1 };
      }),
    };
  }

  confirmWithReport(projectId: string, folder?: string): { chapters: Array<{ chapterId: string; file: string; addedFrontMatter: boolean }>; earlierFolder?: EarlierFolder } {
    const existing = this.#store.doc(projectId);
    if (existing?.confirmedAt) throw conflict('already_confirmed', 'This design doc is already confirmed on this computer.');
    const chosen = folder ?? existing?.folder ?? DEFAULT_FOLDER;
    // Nothing is recorded until the files have passed: a refused folder leaves no trace, and confirming another
    // folder afterwards uses that one. The folder is checked first, by name and by its real place, before any file
    // in it is read or written.
    const dir = designFolderPlace(this.#store.docBase(projectId), chosen);
    const readme = path.join(dir, 'README.md');
    const toc = existsSync(readme) ? parseToc(readFileSync(readme, 'utf8')) : { title: '', targetPlayTime: null, files: [] as string[] };
    const inFolder = existsSync(dir) ? readdirSync(dir).filter((name) => name.toLowerCase().endsWith('.md') && name.toLowerCase() !== 'readme.md') : [];
    const listed = new Set(toc.files.map((file) => file.toLowerCase()));
    const files = [...toc.files.filter((file) => existsSync(path.join(dir, file))), ...inFolder.filter((file) => !listed.has(file.toLowerCase()))];
    // If any file has git conflict markers or the chapter key twice, nothing is confirmed (not half of it), and the
    // answer lists each file with its problem so the screen can say which to fix first.
    const problems = files.flatMap((file) => {
      const problem = takeInProblem(readFileSync(path.join(dir, file), 'utf8'));
      return problem ? [{ file, code: problem }] : [];
    });
    if (problems.length > 0) throw new DesignProblemsError(problems);
    // An earlier run on another folder that stopped half-way: its chapters are forgotten before this folder is taken
    // in, so the two are not mixed. The same folder again goes on from where it stopped.
    let earlierFolder: EarlierFolder | undefined;
    if (existing && path.resolve(this.#store.folderPathOf(projectId, existing.folder)).toLowerCase() !== path.resolve(dir).toLowerCase()) {
      const changed = this.#store.forgetUnconfirmed(projectId);
      if (changed.length > 0) earlierFolder = { folder: existing.folder, frontMatterAdded: changed };
    }
    // One that came with the project stays in it.
    if (!existing) this.#store.chosen(projectId, true);
    this.#store.register(projectId, chosen);
    // Kept until the user dismisses it, so the overview shows it even if the screen missed this answer.
    if (earlierFolder) this.#store.keepEarlierFolder(projectId, earlierFolder);
    // The folder taken in now is no longer an earlier one, also when the user switched back to it.
    this.#store.dropEarlierFolder(projectId, chosen);
    // Who keeps an id that two files carry (a copied chapter): the file the table records for it; with no record
    // (the usual case on the first confirmation), the first one in this order.
    const idOf = new Map(files.map((file) => [file, parseChapter(readFileSync(path.join(dir, file), 'utf8')).id]));
    const keeper = new Map<string, string>();
    for (const file of files) {
      const id = idOf.get(file);
      if (!id) continue;
      const owner = this.#store.ownerFile(projectId, id);
      if (owner !== undefined && files.some((one) => one.toLowerCase() === owner.toLowerCase())) keeper.set(id, files.find((one) => one.toLowerCase() === owner.toLowerCase())!);
      else if (!keeper.has(id)) keeper.set(id, file);
    }
    // One file after another. If writing one fails, the answer says which are done and which are not, and the doc is
    // not marked confirmed; running it again goes on from there (a file that already got its front matter keeps it and
    // is not given it twice).
    const result: Array<{ chapterId: string; file: string; addedFrontMatter: boolean }> = [];
    for (const [index, file] of files.entries()) {
      const id = idOf.get(file);
      try {
        const taken = this.#takeIn(projectId, file, id !== null && id !== undefined && keeper.get(id) === file);
        result.push({ chapterId: taken.chapterId, file, addedFrontMatter: taken.addedFrontMatter });
      } catch (error) {
        // The earlier folder's files are told here too: the next run on this folder will not know them any more.
        throw new DesignIncompleteError(result.map((one) => one.file), files.slice(index), error, earlierFolder);
      }
    }
    this.#store.confirm(projectId);
    return earlierFolder ? { chapters: result, earlierFolder } : { chapters: result };
  }


  /** The body of a chapter's accepted version as LUDYN reads it (LF, no BOM). */
  static bodyOf(text: string): string {
    return parseChapter(normalize(text)).body;
  }
}

/** What keeps a user's file from being taken in as a chapter: git conflict markers, or the chapter key twice. */
export function takeInProblem(raw: string): 'conflict_markers' | 'invalid_text' | null {
  if (hasConflictMarkers(raw)) return 'conflict_markers';
  if (frontMatterKeyCount(raw, 'chapter') > 1) return 'invalid_text';
  return null;
}

/** The first confirmation refused: every file that needs fixing first, each with its problem's code. */
export class DesignProblemsError extends ApiError {
  readonly problems: Array<{ file: string; code: 'conflict_markers' | 'invalid_text' }>;
  constructor(problems: Array<{ file: string; code: 'conflict_markers' | 'invalid_text' }>) {
    super(422, problems[0]!.code, problems[0]!.code);
    this.problems = problems;
  }
}

/** The first confirmation stopped while writing: which files are done and which are not (the doc is not confirmed). */
export class DesignIncompleteError extends ApiError {
  readonly written: string[];
  readonly notWritten: string[];
  readonly earlierFolder: EarlierFolder | undefined;
  constructor(written: string[], notWritten: string[], cause: unknown, earlierFolder?: EarlierFolder) {
    super(500, 'confirm_incomplete', cause instanceof Error ? cause.message : String(cause));
    this.written = written;
    this.notWritten = notWritten;
    this.earlierFolder = earlierFolder;
  }
}

/** After switching folders: the earlier folder and its files LUDYN had given front matter. */
export interface EarlierFolder {
  folder: string;
  frontMatterAdded: string[];
}
