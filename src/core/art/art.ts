import { copyFileSync, existsSync, lstatSync, mkdirSync, readFileSync, realpathSync, rmSync, statSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import type { DatabaseSync } from 'node:sqlite';
import { conflict, notFound, unprocessable } from '../errors.ts';
import { newId } from '../ids.ts';
import { designFolderPlace } from '../design/store.ts';
import { escapeHtml } from '../../shared/wiki-format.ts';
import { pageSaysNoAi, siteSaysNoAi } from '../../shared/art-pin.ts';
import { GATE_TAKE_MAX, GATE_TITLE_MAX, type GateBrowser, type GateRefusal } from '../../shared/browser-ext.ts';
import { ART_MODEL_EXTENSIONS, type ArtModelExtension, CLIP_TITLE_MAX, checkPicture, cleanFileName, clipName, PAGE_TITLE_LABEL, pageTitleForFile, PASTE_MAX_BYTES, PASTE_MAX_COUNT, PICTURE_EXTENSION, pictureFacts, typeNameOf, webAddress, type PasteRefusal } from '../../shared/art-paste.ts';
import { checkMarks, markLines, marksSvg, readMarks, type ArtMark } from '../../shared/art-marks.ts';

// Art references, first version. A board is a kind of layout on the bench; a project can have several. Each reference
// keeps where it came from, its licence and "what to take from it", wherever it is moved or copied. The pictures and 3D
// files are the user's files in the project's art-reference folder (readable outside LUDYN); LUDYN never deletes them,
// and it keeps a readable list of every reference's source next to them (sources.md, written again on every change).
// Nothing here fetches anything from the web: a pasted address is kept as a link only.

/** The project's folder for art references. */
export const ART_FOLDER = 'art-reference';
/** The list of sources LUDYN keeps in that folder. */
export const SOURCES_FILE = 'sources.md';
/** What an unknown picture type was called, at most (nit). */
const TYPE_NAME_MAX = 60;
/** The largest file taken onto a board: pictures and 3D files of a reference board, not assets. */
export const ART_FILE_MAX_BYTES = 100 * 1024 * 1024;
/** Deleted marks remembered per picture, the latest (nit). */
const MARKS_GONE_KEPT = 200;
/** How long a folder export waits for its marked copies (the marked.png window). */
const MARKED_WAIT_MS = 10 * 60_000;
/** A board's name, in characters (the same limit as a template name, new for boards). */
export const ART_BOARD_NAME_MAX = 40;

export type ArtKind = 'image' | 'link' | 'model';
export type ArtLicense = 'unknown' | 'own' | 'cc0' | 'ccby' | 'ccbysa' | 'ccbync' | 'bought' | 'custom';
export const ART_LICENSES: readonly ArtLicense[] = ['unknown', 'own', 'cc0', 'ccby', 'ccbysa', 'ccbync', 'bought', 'custom'];

// AVIF and BMP since the fourth version (the six types pasting takes; dropped files take them too).
const IMAGE_TYPES: Record<string, string> = { '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.gif': 'image/gif', '.webp': 'image/webp', '.avif': 'image/avif', '.bmp': 'image/bmp' };
/** 3D files taken in the first version: Wavefront OBJ (read and drawn by LUDYN itself, no package). */
const MODEL_MIME: Record<ArtModelExtension, string> = { '.obj': 'model/obj' };
const MODEL_TYPES: Record<string, string> = Object.fromEntries(ART_MODEL_EXTENSIONS.map((extension) => [extension, MODEL_MIME[extension]]));

export interface ArtBoard {
  id: string;
  projectId: string;
  name: string;
  chosen: string | null;
  position: number;
  /** Fourth version, part two (choice 5): the view the user last had on this board. */
  view: 'cards' | 'board';
  /** The whiteboard's first-time line was put away. */
  boardIntroSeen: boolean;
}

interface BoardRow {
  id: string;
  project_id: string;
  name: string;
  chosen: string | null;
  position: number;
  view: string;
  board_intro_seen: number;
}

const boardOf = (row: BoardRow): ArtBoard => ({ id: row.id, projectId: row.project_id, name: row.name, chosen: row.chosen, position: row.position, view: row.view === 'board' ? 'board' : 'cards', boardIntroSeen: row.board_intro_seen === 1 });

export interface ArtDirection {
  id: string;
  letter: string;
}

export interface ArtRef {
  id: string;
  boardId: string;
  directionId: string | null;
  kind: ArtKind;
  /** Relative to the project's art-reference folder; null for a link. */
  file: string | null;
  origin: 'computer' | 'web';
  /** The address, or the file's own name (not its path) for one from the computer. */
  url: string;
  site: string;
  author: string;
  license: ArtLicense;
  licenseNote: string;
  usable: boolean;
  take: string;
  addedAt: string;
  addedBy: string;
  /** A 3D reference's saved angle (a PNG in the art-reference folder), or null. */
  angleFile: string | null;
  /**
   * A Sketchfab work's ID when this link is shown with Sketchfab's own embed viewer (second version), else null.
   * Nothing is downloaded: the card is a link plus the site's viewer.
   */
  embedUid: string | null;
  /**
   * The site is treated as not agreeing to AI use (ArtStation and DeviantArt by default). The card says so;
   * members do not read or analyse it (second version). Kept as the user gave it either way.
   */
  noAi: boolean;
  /** The page itself said so when the user pinned it (second version): the card says so, not the site default. */
  noAiPage: boolean;
  /** How it came, when that matters (fourth version): 'clipboard' for a pasted one, 'browser' from the extension, else
   * ''. */
  via: '' | 'clipboard' | 'browser';
  /** Which browser's extension sent it, else ''. */
  viaBrowser: '' | 'Chrome' | 'Edge';
  /** The picture's own address when the clipboard carried it beside the page's, else ''. */
  pictureUrl: string;
  /** The page title when the clipboard carried it, else ''. */
  pageTitle: string;
  /** Pasted with no address at all: the source says 來源不明 and the card asks for it until one is added. */
  sourceUnknown: boolean;
  /** Marks on the picture (2.3), kept apart from its file. */
  marks: ArtMark[];
  /** The number the next mark gets (numbers are never reused). */
  markNext: number;
  /** Goes up by one on every saved change of the marks; a save names the revision it started from. */
  marksRevision: number;
}

/** What a whiteboard's reference card reads of its reference (ArtReferences.cardOf). */
export interface RefCard {
  projectId: string;
  boardId: string;
  boardName: string;
  /** Taken off its board, or its board deleted. */
  removed: boolean;
  name: string;
  kind: ArtKind;
  origin: 'computer' | 'web';
  /** The web address it came from; '' for one from this computer. */
  url: string;
  site: string;
  take: string;
  noAi: boolean;
  sourceUnknown: boolean;
  /** It has a picture the card can draw (by its id, from the art-reference route). */
  picture: boolean;
  /** The notes written on its marks (numbered), for members. */
  marks: Array<{ n: number; note: string }>;
}

/**
 * Whether an address's host is one of the sites whose pages are treated as not agreeing to AI use by default
 * (ArtStation, DeviantArt, and their subdomains). The list is in shared/art-pin.ts, shared with the play window's pin
 * pane.
 */
export const noAiSite = siteSaysNoAi;

interface RefRow {
  id: string;
  board_id: string;
  direction_id: string | null;
  kind: ArtKind;
  file: string | null;
  origin: 'computer' | 'web';
  url: string;
  site: string;
  author: string;
  license: ArtLicense;
  license_note: string;
  usable: number;
  take: string;
  added_at: string;
  added_by: string;
  position: number;
  removed_at: string | null;
  angle_file: string | null;
  embed_uid: string | null;
  /** The page itself said no AI use when the user pinned it (second version). */
  no_ai_page: number;
  via: string;
  via_browser?: string;
  unchecked?: number;
  picture_url: string;
  page_title: string;
  marks: string;
  mark_next: number;
  marks_revision: number;
  marks_gone: string;
}

const present = (row: RefRow): ArtRef => ({
  id: row.id,
  boardId: row.board_id,
  directionId: row.direction_id,
  kind: row.kind,
  file: row.file,
  origin: row.origin,
  url: row.url,
  site: row.site,
  author: row.author,
  license: row.license,
  licenseNote: row.license_note,
  usable: row.usable === 1,
  take: row.take,
  addedAt: row.added_at,
  addedBy: row.added_by,
  angleFile: row.angle_file,
  embedUid: row.embed_uid ?? null,
  noAi: row.no_ai_page === 1 || (row.origin === 'web' && noAiSite(row.url)),
  noAiPage: row.no_ai_page === 1,
  via: row.via === 'clipboard' ? 'clipboard' : row.via === 'browser' ? 'browser' : '',
  viaBrowser: row.via === 'browser' && (row.via_browser === 'Chrome' || row.via_browser === 'Edge') ? row.via_browser : '',
  pictureUrl: row.picture_url ?? '',
  pageTitle: row.page_title ?? '',
  sourceUnknown: row.via === 'clipboard' && row.url === '',
  marks: readMarks(row.marks ?? '[]'),
  markNext: row.mark_next ?? 1,
  marksRevision: row.marks_revision ?? 0,
});

export interface ArtDeps {
  /** The project's folder, or undefined for an unknown project. */
  /** The folder art-reference is in: the profile's for this project, or the project's own (places.ts). */
  projectFolder(projectId: string): string | undefined;
  /** The project's own folder, for its engine; the same when this is absent. */
  ownFolder?(projectId: string): string | undefined;
  /** They are kept in the project's own folder. */
  inProject?(projectId: string): boolean;
  /** Where the user wants them, as the first board is made. */
  chosen?(projectId: string, inProject: boolean): void;
  clock?: () => number;
  /** Second version, members' suggestions: the member (name and project), or undefined. */
  member?(memberId: string): { name: string; projectId: string } | undefined;
  /** The play window screenshot (play_screenshot) by its id: who took it, of which page, where its file is. */
  shot?(shotId: string): { projectId: string; memberId: string | null; file: string; url: string; sha256: string } | undefined;
  /** The quest the member holds now, or null. */
  questOf?(memberId: string): { id: string; title: string } | null;
  /** The sites the member's round has read so far. */
  readSitesNow?(memberId: string): string[];
  /** Tells the window a board's suggestions changed. */
  onSuggestions?(boardId: string): void;
  /** A reference was deleted: the whiteboards' cards of it keep its source. */
  referenceGone?(refId: string): void;
}

/** A member's suggestion beside a board (second version). */
export interface ArtSuggestion {
  id: string;
  boardId: string;
  memberId: string;
  memberName: string;
  questId: string | null;
  questTitle: string | null;
  url: string;
  site: string;
  author: string;
  license: ArtLicense;
  why: string;
  readSites: string[];
  state: 'waiting' | 'taken' | 'refused';
  createdAt: string;
  decidedAt: string | null;
  refId: string | null;
}

interface SuggestionRow {
  id: string;
  board_id: string;
  member_id: string;
  member_name: string;
  quest_id: string | null;
  quest_title: string | null;
  shot_id: string;
  url: string;
  site: string;
  author: string;
  license: string;
  why: string;
  read_sites: string;
  state: 'waiting' | 'taken' | 'refused';
  created_at: string;
  decided_at: string | null;
  ref_id: string | null;
}

const suggestionOf = (row: SuggestionRow): ArtSuggestion => ({
  id: row.id,
  boardId: row.board_id,
  memberId: row.member_id,
  memberName: row.member_name,
  questId: row.quest_id,
  questTitle: row.quest_title,
  url: row.url,
  site: row.site,
  author: row.author,
  license: (ART_LICENSES as readonly string[]).includes(row.license) ? (row.license as ArtLicense) : 'unknown',
  why: row.why,
  readSites: (() => {
    try {
      const value = JSON.parse(row.read_sites) as unknown;
      return Array.isArray(value) ? value.filter((one): one is string => typeof one === 'string') : [];
    } catch {
      return [];
    }
  })(),
  state: row.state,
  createdAt: row.created_at,
  decidedAt: row.decided_at,
  refId: row.ref_id,
});

/** What a suggestion's why may be at most (one paragraph). */
export const SUGGESTION_WHY_MAX = 1000;

export class ArtReferences {
  #db: DatabaseSync;
  #deps: ArtDeps;

  constructor(db: DatabaseSync, deps: ArtDeps) {
    this.#db = db;
    this.#deps = deps;
  }

  #now(): string {
    return new Date((this.#deps.clock ?? Date.now)()).toISOString();
  }

  /**
   * The art-reference folder, after the design doc folder's own checks: its real place, links and junctions followed,
   * must be under the project folder; and the folder itself is not a link.
   */
  #folder(projectId: string): string {
    const project = this.#deps.projectFolder(projectId);
    if (!project) throw notFound('project_not_found', 'No such project.');
    const folder = designFolderPlace(project, ART_FOLDER);
    if (isLink(folder)) throw unprocessable('invalid_folder', 'The art-reference folder is a link; LUDYN does not write through it.');
    return folder;
  }

  #board(boardId: string): ArtBoard {
    const row = this.#db.prepare('SELECT * FROM art_boards WHERE id = ? AND deleted_at IS NULL').get(boardId) as BoardRow | undefined;
    if (!row) throw notFound('board_not_found', 'No such art reference board.');
    return boardOf(row);
  }

  #ref(refId: string): RefRow {
    const row = this.#db.prepare('SELECT * FROM art_refs WHERE id = ?').get(refId) as RefRow | undefined;
    if (!row) throw notFound('reference_not_found', 'No such reference.');
    return row;
  }

  #touch(boardId: string): void {
    this.#db.prepare('UPDATE art_boards SET updated_at = ? WHERE id = ?').run(this.#now(), boardId);
  }

  /** The project's boards, in their order (deleted ones left out). */
  boards(projectId: string): ArtBoard[] {
    return (this.#db.prepare('SELECT * FROM art_boards WHERE project_id = ? AND deleted_at IS NULL ORDER BY position, rowid').all(projectId) as unknown as BoardRow[]).map(boardOf);
  }

  /** A new board with two directions (A, B) to sort into. */
  createBoard(projectId: string, rawName: string, inProject?: boolean): ArtBoard {
    // Asked with the first board only: later ones go where the others are.
    if (inProject !== undefined && !this.#db.prepare('SELECT 1 FROM art_boards WHERE project_id = ?').get(projectId)) this.#deps.chosen?.(projectId, inProject);
    this.#folder(projectId);
    const name = checkName(rawName);
    const now = this.#now();
    const id = newId('art');
    const position = ((this.#db.prepare('SELECT MAX(position) AS p FROM art_boards WHERE project_id = ?').get(projectId) as { p: number | null }).p ?? -1) + 1;
    this.#db.prepare('INSERT INTO art_boards (id, project_id, name, chosen, position, created_at, updated_at) VALUES (?, ?, ?, NULL, ?, ?, ?)').run(id, projectId, name, position, now, now);
    this.addDirection(id);
    this.addDirection(id);
    return this.#board(id);
  }

  /** 改名: the same name rules as a new board. */
  renameBoard(boardId: string, rawName: string): ArtBoard {
    const board = this.#board(boardId);
    const name = checkName(rawName);
    this.#db.prepare('UPDATE art_boards SET name = ?, updated_at = ? WHERE id = ?').run(name, this.#now(), boardId);
    this.#writeSources(board.projectId);
    return this.#board(boardId);
  }

  /**
   * 刪掉這張美術參考: no confirmation; the board's record goes (undone with restoreBoard); the pictures stay in the
   * art-reference folder, they are the user's files.
   */
  deleteBoard(boardId: string): void {
    const board = this.#board(boardId);
    this.#db.prepare('UPDATE art_boards SET deleted_at = ? WHERE id = ?').run(this.#now(), boardId);
    this.#writeSources(board.projectId);
    for (const one of this.#db.prepare('SELECT id FROM art_refs WHERE board_id = ? AND removed_at IS NULL').all(boardId) as Array<{ id: string }>) this.#deps.referenceGone?.(one.id);
  }

  restoreBoard(boardId: string): ArtBoard {
    const row = this.#db.prepare('SELECT project_id FROM art_boards WHERE id = ? AND deleted_at IS NOT NULL').get(boardId) as { project_id: string } | undefined;
    if (!row) throw notFound('board_not_found', 'No such deleted board.');
    this.#db.prepare('UPDATE art_boards SET deleted_at = NULL, updated_at = ? WHERE id = ?').run(this.#now(), boardId);
    this.#writeSources(row.project_id);
    return this.#board(boardId);
  }

  /**
   * 匯出（帶出處）: every reference with its source, licence and what to take; an unknown licence still says so. "html": one
   * file, the pictures inside it (data: URLs), nothing else read from anywhere. "folder": a new folder in the one the
   * user picked, named after the board, with copies of the pictures and 3D files and a sources.md. With onlyChosen,
   * only the chosen direction (refused while none is chosen). The words in the files are the field names in English and
   * Chinese both, as in the art-reference folder's own sources.md.
   */
  exportBoard(boardId: string, input: { format: 'html' | 'folder'; onlyChosen: boolean; folder?: string; marked?: boolean }): { html?: string; folder?: string; count: number; exportId?: string; markedFor?: Array<{ refId: string; name: string }> } {
    const { board, directions, refs: all } = this.view(boardId);
    if (input.onlyChosen && !board.chosen) throw unprocessable('nothing_chosen', 'No direction is chosen on this board yet.');
    const refs = input.onlyChosen ? all.filter((ref) => ref.directionId === board.chosen) : all;
    const folder = this.#folder(board.projectId);
    const letter = (ref: ArtRef) => directions.find((one) => one.id === ref.directionId)?.letter ?? null;
    const facts = (ref: ArtRef): Array<[string, string]> => [
      ['source / 來源', sourceText(ref)],
      ...(ref.pictureUrl ? ([['picture address / 圖片網址', ref.pictureUrl]] as Array<[string, string]>) : []),
      ...(ref.pageTitle ? ([[PAGE_TITLE_LABEL, pageTitleForFile(ref.pageTitle)]] as Array<[string, string]>) : []),
      ...(ref.site ? ([['site / 網站', ref.site]] as Array<[string, string]>) : []),
      ['author / 作者', ref.author || 'not known / 不知道'],
      ['license / 授權', `${ref.license}${ref.licenseNote ? ` (${ref.licenseNote})` : ''}${ref.usable ? '; usable itself / 可以用' : ''}`],
      ['what to take / 取它的哪一點', ref.take || '-'],
      ['direction / 方向', letter(ref) ?? '-'],
      ...(ref.noAi ? ([['AI', 'the site is treated as not agreeing to AI use / 這個網站預設不同意 AI 使用']] as Array<[string, string]>) : []),
      ['added / 加入', `${ref.addedAt} (${ref.addedBy}${ref.via === 'clipboard' ? ', from the clipboard / 從剪貼簿' : ref.via === 'browser' ? `, browser extension (${ref.viaBrowser}) / 瀏覽器插件（${ref.viaBrowser}）` : ''})`],
      ...(ref.marks.length > 0 ? ([['marks / 標記', marksForFiles(ref).join('\n')]] as Array<[string, string]>) : []),
    ];
    if (input.format === 'html') {
      const picture = (ref: ArtRef) => {
        const file = ref.kind === 'image' ? ref.file : ref.kind === 'model' || ref.embedUid ? ref.angleFile : null;
        if (!file) return '';
        try {
          const { contentType, bytes } = this.readFile(ref.id, ref.kind === 'image' ? 'file' : 'angle');
          const img = `<img src="data:${contentType};base64,${bytes.toString('base64')}" alt="">`;
          // Exported with its marks: the marks over the picture, numbers only; the notes are in the list below.
          const facts = input.marked && ref.marks.length > 0 ? pictureFacts(bytes) : null;
          return facts ? `<div class="marked">${img}${marksSvg(ref.marks, facts.width, facts.height)}</div>` : img;
        } catch {
          return '';
        }
      };
      const items = refs.map((ref) => `<section>${picture(ref)}<h2>${escapeHtml(ref.file ?? ref.url)}</h2><dl>${facts(ref).map(([name, value]) => `<dt>${escapeHtml(name)}</dt><dd>${escapeHtml(value).replace(/\n/g, '<br>')}</dd>`).join('')}</dl></section>`);
      const style = 'body{font-family:system-ui,sans-serif;max-width:56em;margin:2em auto;padding:0 1em;color:#222}section{border-top:1px solid #ccc;padding:1em 0}img{max-width:100%;max-height:24em;display:block;margin-bottom:.5em}.marked{position:relative;display:inline-block;max-width:100%}.marked img{margin:0}.marked svg{position:absolute;inset:0;width:100%;height:100%}dl{display:grid;grid-template-columns:auto 1fr;gap:.2em 1em}dt{font-weight:bold}dd{margin:0}';
      const html = `<!doctype html>\n<html>\n<head>\n<meta charset="utf-8">\n<title>${escapeHtml(board.name)}</title>\n<style>${style}</style>\n</head>\n<body>\n<h1>${escapeHtml(board.name)}</h1>\n${items.join('\n')}\n</body>\n</html>\n`;
      return { html, count: refs.length };
    }
    if (!input.folder || !path.isAbsolute(input.folder) || !existsSync(input.folder) || !statSync(input.folder).isDirectory()) throw unprocessable('invalid_folder', 'Pick an existing folder to export into.');
    const target = path.join(input.folder, freeName(input.folder, board.name));
    mkdirSync(target);
    const lines = [`# ${board.name}`, ''];
    // The marked copies are drawn by the window (core has no canvas) and sent to this export, under names chosen here
    // (<file>.marked.png) and written into sources.md now.
    const markedFor: Array<{ refId: string; name: string }> = [];
    for (const ref of refs) {
      const copy = (one: string | null): string | null => {
        if (one === null) return null;
        // Only a file whose real place is in the art-reference folder is copied (a link to elsewhere is not).
        const place = realPlaceInside(folder, one);
        if (place === 'gone' || place === 'outside') return null;
        const name = freeName(target, one);
        copyFileSync(place, notALink(path.join(target, name)));
        return name;
      };
      const copiedFile = copy(ref.file);
      const copiedAngle = copy(ref.angleFile);
      lines.push(`- ${copiedFile ?? ref.url}`);
      for (const [name, value] of facts(ref)) lines.push(`  - ${name}: ${value.replace(/\n/g, '\n    ')}`);
      if (copiedAngle) lines.push(`  - saved angle / 存下的角度: ${copiedAngle}`);
      const marksOn = ref.kind === 'image' ? copiedFile : copiedAngle;
      if (input.marked && ref.marks.length > 0 && marksOn) {
        const name = freeName(target, `${path.basename(marksOn, path.extname(marksOn))}.marked.png`);
        writeFileSync(notALink(path.join(target, name)), Buffer.alloc(0));
        markedFor.push({ refId: ref.id, name });
        lines.push(`  - marked copy / 帶標記的圖: ${name}`);
      }
    }
    writeFileSync(notALink(path.join(target, SOURCES_FILE)), `${lines.join('\n')}\n`, 'utf8');
    if (markedFor.length === 0) return { folder: target, count: refs.length };
    const exportId = newId('aexp');
    this.#forgetExports();
    this.#exports.set(exportId, { folder: target, names: new Map(markedFor.map((one) => [one.refId, one.name])), until: (this.#deps.clock ?? Date.now)() + MARKED_WAIT_MS });
    // The empty files still waiting after 10 minutes go (nit), even when nothing else happens meanwhile.
    setTimeout(() => this.#forgetExports(), MARKED_WAIT_MS + 1000).unref?.();
    return { folder: target, count: refs.length, exportId, markedFor };
  }

  /** Folder exports waiting for their marked copies (10 minutes; then the empty files still waiting are deleted). */
  #exports = new Map<string, { folder: string; names: Map<string, string>; until: number }>();

  /** Exports whose 10 minutes are over: each name still waiting is deleted if it is still the empty file LUDYN made. */
  #forgetExports(): void {
    const now = (this.#deps.clock ?? Date.now)();
    for (const [exportId, known] of this.#exports) {
      if (known.until >= now) continue;
      this.#exports.delete(exportId);
      for (const name of known.names.values()) {
        const file = path.join(known.folder, name);
        try {
          const found = lstatSync(file);
          if (found.isFile() && found.size === 0) rmSync(file, { force: true });
        } catch {
          // Gone already, or not ours to touch.
        }
      }
      // sources.md still names the copy: the line goes with it.
      try {
        const sources = path.join(known.folder, SOURCES_FILE);
        const gone = new Set([...known.names.values()].filter((name) => !existsSync(path.join(known.folder, name))));
        if (gone.size > 0) {
          const kept = readFileSync(sources, 'utf8').split('\n').filter((line) => ![...gone].some((name) => line === `  - marked copy / 帶標記的圖: ${name}`));
          writeFileSync(notALink(sources), kept.join('\n'), 'utf8');
        }
      } catch {
        // The folder was moved or deleted: nothing to tidy.
      }
    }
  }

  /**
   * A marked copy the window drew for an export it just made: only a PNG, only into that export's folder, only under
   * the name chosen for that reference, once.
   */
  saveMarkedCopy(exportId: string, refId: string, png: Buffer): { name: string } {
    this.#forgetExports();
    const known = this.#exports.get(exportId);
    if (!known || known.until < (this.#deps.clock ?? Date.now)()) throw notFound('export_not_found', 'No export is waiting for marked copies.');
    const name = known.names.get(refId);
    if (!name) throw notFound('reference_not_found', 'This export has no marked copy for that reference.');
    if (pictureFacts(png)?.type !== 'png') throw unprocessable('not_a_png', 'A marked copy must be a PNG picture.');
    writeFileSync(notALink(path.join(known.folder, name)), png);
    known.names.delete(refId);
    if (known.names.size === 0) this.#exports.delete(exportId);
    return { name };
  }

  /**
   * The hint that reference pictures might be packed into the game (the engines' own docs read on 2026-12-05): shown
   * once per project, once it has a reference, until added or declined. Only Godot says how in its docs (an empty
   * .gdignore in the folder: not imported, not exported); for every other project the general line and nothing is
   * changed by itself.
   */
  ignoreHint(projectId: string): { show: boolean; engine: 'godot' | 'other' } {
    const project = (this.#deps.ownFolder ?? this.#deps.projectFolder)(projectId);
    if (!project) throw notFound('project_not_found', 'No such project.');
    const engine = existsSync(path.join(project, 'project.godot')) ? 'godot' : 'other';
    const settled = this.#db.prepare('SELECT 1 FROM art_ignore_hints WHERE project_id = ?').get(projectId) !== undefined;
    // Only references in the project can be packed into the game, and only Godot says how to keep them out.
    if (engine !== 'godot' || this.#deps.inProject?.(projectId) === false) return { show: false, engine };
    const any = this.#db.prepare('SELECT 1 FROM art_refs JOIN art_boards ON art_boards.id = art_refs.board_id WHERE art_boards.project_id = ? AND art_boards.deleted_at IS NULL LIMIT 1').get(projectId) !== undefined;
    return { show: !settled && any, engine };
  }

  /**
   * The hint's buttons: "add" puts an empty .gdignore in the art-reference folder of a Godot project; "decline" changes
   * no file. Either way the hint does not come back for this project.
   */
  settleIgnoreHint(projectId: string, input: { action: 'add' | 'decline' }): { gdignore: boolean } {
    const project = this.#deps.projectFolder(projectId);
    if (!project) throw notFound('project_not_found', 'No such project.');
    const done = { gdignore: false };
    if (input.action === 'add') {
      if (this.ignoreHint(projectId).engine === 'godot') {
        const folder = this.#folder(projectId);
        mkdirSync(folder, { recursive: true });
        const file = notALink(path.join(folder, '.gdignore'));
        if (!existsSync(file)) writeFileSync(file, '');
        done.gdignore = true;
      }
    }
    this.#db.prepare('INSERT INTO art_ignore_hints (project_id, how, settled_at) VALUES (?, ?, ?) ON CONFLICT (project_id) DO UPDATE SET how = excluded.how, settled_at = excluded.settled_at').run(projectId, input.action === 'add' ? 'done' : 'declined', this.#now());
    return done;
  }

  /** The reference whose file this is, by its path in the project ("art-reference/…"); null when no board has it. */
  ofFile(projectId: string, file: string): ArtRef | null {
    if (!file.toLowerCase().startsWith(`${ART_FOLDER}/`)) return null;
    const row = this.#db
      .prepare('SELECT r.* FROM art_refs r JOIN art_boards b ON b.id = r.board_id WHERE b.project_id = ? AND r.removed_at IS NULL AND b.deleted_at IS NULL AND r.file = ? COLLATE NOCASE ORDER BY r.rowid DESC LIMIT 1')
      .get(projectId, file.slice(ART_FOLDER.length + 1)) as unknown as RefRow | undefined;
    return row ? present(row) : null;
  }

  /** One board as the bench shows it: its directions and its references (removed ones left out). */
  view(boardId: string): { board: ArtBoard; directions: ArtDirection[]; refs: ArtRef[] } {
    const board = this.#board(boardId);
    const directions = this.#db.prepare('SELECT id, letter FROM art_directions WHERE board_id = ? AND removed_at IS NULL ORDER BY position').all(boardId) as unknown as ArtDirection[];
    const refs = (this.#db.prepare('SELECT * FROM art_refs WHERE board_id = ? AND removed_at IS NULL ORDER BY position, rowid').all(boardId) as unknown as RefRow[]).map(present);
    return { board, directions: directions.map((one) => ({ id: one.id, letter: one.letter })), refs };
  }

  /** "＋ 新的方向": the next letter. */
  addDirection(boardId: string): ArtDirection {
    this.#board(boardId);
    const count = (this.#db.prepare('SELECT COUNT(*) AS n FROM art_directions WHERE board_id = ?').get(boardId) as { n: number }).n;
    if (count >= 26) throw unprocessable('too_many_directions', 'A board has at most 26 directions (A to Z).');
    const direction = { id: newId('adr'), letter: String.fromCharCode(65 + count) };
    this.#db.prepare('INSERT INTO art_directions (id, board_id, letter, position) VALUES (?, ?, ?, ?)').run(direction.id, boardId, direction.letter, count);
    this.#touch(boardId);
    return direction;
  }

  /**
   * A file dropped or picked by the user (a picture or a 3D file): copied into the art-reference folder under its own
   * name (a number added when taken), never moved; the source is "from your computer" with the file's own name only
   * (its path on this computer is not kept, so a shared list does not carry it).
   */
  addFile(boardId: string, sourcePath: string, how: { paste?: boolean } = {}): ArtRef {
    const board = this.#board(boardId);
    const extension = path.extname(sourcePath).toLowerCase();
    const kind: ArtKind | null = IMAGE_TYPES[extension] ? 'image' : MODEL_TYPES[extension] ? 'model' : null;
    if (!kind) {
      if (how.paste) throw pasteRefused({ why: 'format', type: typeNameOf(sourcePath, '') }, path.basename(sourcePath));
      throw unprocessable('unsupported_file', 'Only pictures (PNG, JPEG, GIF, WebP, AVIF, BMP) and 3D files (OBJ) can be added.');
    }
    // Its size first, before anything is read.
    let size: number;
    try {
      const found = statSync(sourcePath);
      if (!found.isFile()) throw new Error('not a file');
      size = found.size;
    } catch {
      throw notFound('file_not_found', 'The file cannot be read.');
    }
    // Every picture file, pasted, dropped or chosen: the same limits as a pasted picture, checked before it is
    // copied; one over 20 MB is not read at all.
    if (kind === 'image') {
      if (size > PASTE_MAX_BYTES) throw pasteRefused({ why: 'too_big', size }, path.basename(sourcePath));
      let bytes: Buffer;
      try {
        bytes = readFileSync(sourcePath);
      } catch {
        throw notFound('file_not_found', 'The file cannot be read.');
      }
      const checked = checkPicture(bytes, typeNameOf(sourcePath, ''));
      if (!checked.ok) throw pasteRefused(checked, path.basename(sourcePath));
    }
    if (size > ART_FILE_MAX_BYTES) throw unprocessable('file_too_large', `The file is larger than ${ART_FILE_MAX_BYTES / 1024 / 1024} MB.`);
    const folder = this.#folder(board.projectId);
    mkdirSync(folder, { recursive: true });
    const name = freeName(folder, path.basename(sourcePath));
    copyFileSync(sourcePath, notALink(path.join(folder, name)));
    return this.#insert(board, { kind, file: name, origin: 'computer', url: path.basename(sourcePath), site: '' });
  }

  /**
   * A picture pasted from the clipboard (fourth version, 2.1): checked by its bytes before anything is written (size,
   * type, sides and pixels from its header; SVG and other types refused), saved as it came under clip-date-time(-n) in
   * the art-reference folder, into Not grouped. Its source is only what the clipboard carried, never fetched or
   * guessed: the page's address first, else the picture's; with neither it is 來源不明 until the user adds one. The window
   * decodes it before sending (a picture that does not decode is not sent); core cannot decode every type itself.
   */
  pastePicture(boardId: string, bytes: Buffer, input: { typeName?: string; page?: string | null; picture?: string | null; title?: string | null; index?: number; count?: number }): ArtRef {
    const board = this.#board(boardId);
    // The count and the number in the paste are what the window says: they name the file (-2, -3) and nothing is
    // checked against them (nit); the 20-picture limit is the window's, before anything is sent. The type name only
    // says what an unknown type was called: one line, at most 60 characters (nit).
    const typeName = (input.typeName ?? '').replace(/[\u0000-\u001f\u007f]/g, '').slice(0, TYPE_NAME_MAX);
    const checked = checkPicture(bytes, typeName);
    if (!checked.ok) throw pasteRefused(checked, typeName);
    const page = webAddress(input.page);
    const picture = webAddress(input.picture);
    const url = page ?? picture ?? '';
    const folder = this.#folder(board.projectId);
    mkdirSync(folder, { recursive: true });
    const when = new Date((this.#deps.clock ?? Date.now)());
    const index = Number.isFinite(input.index) ? Math.min(PASTE_MAX_COUNT, Math.max(1, Math.floor(input.index!))) : 1;
    const name = freeName(folder, clipName(when, index, checked.type));
    writeFileSync(notALink(path.join(folder, name)), bytes);
    return this.#insert(board, {
      kind: 'image',
      file: name,
      origin: 'web',
      url,
      site: url === '' ? '' : new URL(url).host,
      via: 'clipboard',
      pictureUrl: page && picture && picture !== page ? picture : '',
      pageTitle: (input.title ?? '').replace(/\s+/g, ' ').trim().slice(0, CLIP_TITLE_MAX),
    });
  }

  /**
   * 補上出處: the address a pasted picture came from, added by the user afterwards; the reminder goes. Only for a
   * reference whose source is still unknown; only http or https.
   */
  addSource(refId: string, rawUrl: string): ArtRef {
    const row = this.#ref(refId);
    if (row.removed_at !== null) throw conflict('reference_removed', 'This reference was removed.');
    if (!(row.via === 'clipboard' && row.url === '')) throw conflict('source_known', 'This reference already has its source.');
    const url = webAddress(rawUrl);
    if (!url) throw unprocessable('invalid_url', 'The address must start with http:// or https://.');
    const board = this.#board(row.board_id);
    this.#db.prepare('UPDATE art_refs SET url = ?, site = ? WHERE id = ?').run(url, new URL(url).host, refId);
    this.#touch(board.id);
    this.#writeSources(board.projectId);
    return present(this.#ref(refId));
  }

  /**
   * The marks on a picture (2.3), as the mark view keeps them after every change: the whole list, checked (five shapes,
   * shares of the picture, at most 50, notes at most 500 characters). Never written into the picture file. Numbers are
   * never reused: the next is one past the highest ever given, kept even when that mark is deleted.
   */
  setMarks(refId: string, input: unknown, baseRevision?: unknown): ArtRef {
    const row = this.#ref(refId);
    if (row.removed_at !== null) throw conflict('reference_removed', 'This reference was removed.');
    const markable = row.kind === 'image' || ((row.kind === 'model' || row.embed_uid !== null) && row.angle_file !== null);
    if (!markable) throw unprocessable('not_markable', 'Only a picture (or a saved angle of a 3D reference) can be marked.');
    // Only a save from the newest list: an older one would write over marks it never saw.
    if (typeof baseRevision !== 'number' || !Number.isInteger(baseRevision)) throw unprocessable('invalid_marks', 'base_revision must be a whole number.');
    if (baseRevision !== (row.marks_revision ?? 0)) throw conflict('marks_moved', 'The marks were changed somewhere else; they are shown again as they are now.');
    let marks: ArtMark[];
    try {
      marks = checkMarks(input);
    } catch (error) {
      throw unprocessable('invalid_marks', (error as Error).message);
    }
    // A number is never given to another mark (nit): a mark not on the picture now and below mark_next is only taken
    // when it is a deleted mark coming back as it was (undo), the same kind, colour and place.
    const was = readMarks(row.marks);
    const gone = readGone(row.marks_gone);
    for (const mark of marks) {
      if (was.some((one) => one.n === mark.n) || mark.n >= (row.mark_next ?? 1)) continue;
      if (gone.some((one) => one.n === mark.n && one.shape === shapeOf(mark))) continue;
      throw unprocessable('mark_number_used', `Mark ${mark.n} was given before; a new mark takes the next number.`);
    }
    const back = new Set(marks.map((mark) => mark.n));
    const left = [...gone.filter((one) => !back.has(one.n)), ...was.filter((mark) => !back.has(mark.n)).map((mark) => ({ n: mark.n, shape: shapeOf(mark) }))].slice(-MARKS_GONE_KEPT);
    const next = Math.max(row.mark_next ?? 1, ...marks.map((mark) => mark.n + 1));
    const board = this.#board(row.board_id);
    this.#db.prepare('UPDATE art_refs SET marks = ?, mark_next = ?, marks_gone = ?, marks_revision = marks_revision + 1 WHERE id = ?').run(JSON.stringify(marks), next, JSON.stringify(left), refId);
    this.#touch(board.id);
    this.#writeSources(board.projectId);
    return present(this.#ref(refId));
  }

  /** A pasted address: kept as a link only; nothing is fetched (requirement 2.1.2: 只有連結). */
  addLink(boardId: string, rawUrl: string): ArtRef {
    const board = this.#board(boardId);
    const url = rawUrl.trim();
    let site: string;
    try {
      const parsed = new URL(url);
      if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') throw new Error('scheme');
      site = parsed.host;
    } catch {
      throw unprocessable('invalid_url', 'The address must start with http:// or https://.');
    }
    // A Sketchfab work's page: the same link, shown with Sketchfab's own embed viewer (nothing is asked of the site).
    const embedUid = sketchfabUid(url);
    if (embedUid) return this.#insert(board, { kind: 'link', file: null, origin: 'web', url, site: 'sketchfab.com', embedUid });
    return this.#insert(board, { kind: 'link', file: null, origin: 'web', url, site });
  }

  // ---- fourth version, part three: the browser extension -----------------------

  /**
   * The board the user used last: opened in the window or added to. Kept for the extension (any project) and per
   * project, for a file dropped on a whiteboard of that project.
   */
  #used(boardId: string): void {
    const at = this.#now();
    this.#db.prepare('INSERT INTO art_last_used (only, board_id, used_at) VALUES (1, ?, ?) ON CONFLICT(only) DO UPDATE SET board_id = excluded.board_id, used_at = excluded.used_at').run(boardId, at);
    const board = this.#db.prepare('SELECT project_id FROM art_boards WHERE id = ?').get(boardId) as { project_id: string } | undefined;
    if (board) this.#db.prepare('INSERT INTO art_last_used_by_project (project_id, board_id, used_at) VALUES (?, ?, ?) ON CONFLICT(project_id) DO UPDATE SET board_id = excluded.board_id, used_at = excluded.used_at').run(board.project_id, boardId, at);
  }

  /**
   * Where a file dropped on a whiteboard goes: only a board of the whiteboard's own project. The board of this project
   * used last, else its first board, else none (the page asks to make one first).
   */
  landingBoardIn(projectId: string): ArtBoard | null {
    const last = this.#db.prepare('SELECT b.* FROM art_last_used_by_project l JOIN art_boards b ON b.id = l.board_id WHERE l.project_id = ? AND b.project_id = ? AND b.deleted_at IS NULL').get(projectId, projectId) as BoardRow | undefined;
    return last ? boardOf(last) : (this.boards(projectId)[0] ?? null);
  }

  /**
   * A reference as a whiteboard's reference card sees it: whose project it is in, whether it was deleted (taken off its
   * board, or its board deleted: the row stays, so its source can still be told), and what the card shows. Undefined
   * when there is no such reference.
   */
  cardOf(refId: string): RefCard | undefined {
    const row = this.#db.prepare('SELECT r.*, b.project_id AS b_project, b.name AS b_name, b.deleted_at AS b_deleted FROM art_refs r JOIN art_boards b ON b.id = r.board_id WHERE r.id = ?').get(refId) as (RefRow & { b_project: string; b_name: string; b_deleted: string | null }) | undefined;
    if (!row) return undefined;
    const ref = present(row);
    return {
      projectId: row.b_project,
      boardId: row.board_id,
      boardName: row.b_name,
      removed: row.removed_at !== null || row.b_deleted !== null,
      name: ref.file ?? ref.url,
      kind: ref.kind,
      origin: ref.origin,
      url: ref.origin === 'web' ? ref.url : '',
      site: ref.site,
      take: ref.take,
      noAi: ref.noAi,
      sourceUnknown: ref.sourceUnknown,
      picture: ref.kind === 'image' && ref.file !== null,
      marks: ref.marks.filter((mark) => mark.note !== '').map((mark) => ({ n: mark.n, note: mark.note })),
    };
  }

  /** The window opened a board (the art references page showed it). */
  opened(boardId: string): void {
    this.#board(boardId);
    this.#used(boardId);
  }

  /**
   * Where something from the extension goes: the board used last, if it is still there and its project is open;
   * else the first board of the first open project; else nowhere (no project open, or it has no board yet).
   */
  landingBoard(openProjectIds: readonly string[]): ArtBoard | null {
    const last = this.#db.prepare('SELECT board_id FROM art_last_used WHERE only = 1').get() as { board_id: string } | undefined;
    if (last) {
      const row = this.#db.prepare('SELECT * FROM art_boards WHERE id = ? AND deleted_at IS NULL').get(last.board_id) as BoardRow | undefined;
      if (row && openProjectIds.includes(row.project_id)) return boardOf(row);
    }
    for (const projectId of openProjectIds) {
      const first = this.boards(projectId)[0];
      if (first) return first;
    }
    return null;
  }

  /**
   * One picture or one link from the browser extension. Every field is data. Only http(s) addresses; nothing is ever
   * fetched: a picture the extension could not read comes as a link only with the picture's address beside the
   * page's. A picture is checked here from its header (size, type, sides and pixels) and kept marked unchecked.
   * LUDYN's window then decodes it once, as a pasted one, and checks the decoded sides and pixels again: when it gets
   * the event that the extension added one, about to say so, or, with no window open then, the next time the art page
   * opens (uncheckedPictures, checkedPicture, refusePicture). The extension's own reading is never taken as checked.
   * Whether the page says no AI use is decided here from what the page carried (robots noai / noimageai, TDMRep),
   * with the site defaults, as for a pin.
   */
  fromBrowser(
    boardId: string,
    input: { kind: 'picture' | 'link'; page: string; picture: string | null; title: string; take: string; robots: string[]; tdmReserved: boolean; image: Buffer | null; typeName: string; browser: GateBrowser },
  ): ArtRef | { refused: GateRefusal } {
    const board = this.#board(boardId);
    const page = webAddress(input.page);
    if (!page) return { refused: 'invalid' };
    const picture = input.picture === null ? null : webAddress(input.picture);
    if (input.picture !== null && !picture) return { refused: 'invalid' };
    if (input.take.length > GATE_TAKE_MAX) return { refused: 'invalid' };
    const oneLine = input.title.replace(/[\u0000-\u001f\u007f]/g, ' ').replace(/\s+/g, ' ').trim();
    const pageTitle = oneLine.length > GATE_TITLE_MAX ? `${oneLine.slice(0, GATE_TITLE_MAX)}…` : oneLine;
    const take = input.take.trim();
    const noAiPage = pageSaysNoAi({ robots: input.robots, tdmReserved: input.tdmReserved });
    const common = { origin: 'web' as const, url: page, site: new URL(page).host, take, via: 'browser' as const, viaBrowser: input.browser, pageTitle, pictureUrl: picture && picture !== page ? picture : '' };
    let ref: ArtRef;
    if (input.kind === 'picture' && input.image) {
      const checked = checkPicture(input.image, input.typeName.replace(/[\u0000-\u001f\u007f]/g, '').slice(0, TYPE_NAME_MAX));
      if (!checked.ok) return { refused: checked.why === 'too_big' || checked.why === 'too_wide' || checked.why === 'too_many_pixels' ? 'too_big' : 'unreadable' };
      const folder = this.#folder(board.projectId);
      mkdirSync(folder, { recursive: true });
      const fromAddress = picture ? decodeURIComponentSafe(new URL(picture).pathname.split('/').pop() ?? '') : '';
      const base = fromAddress.replace(/[\\/:*?"<>|\u0000-\u001f]/g, '_').replace(/\.[^.]*$/, '').slice(0, 80) || 'web-picture';
      const name = freeName(folder, `${base}${PICTURE_EXTENSION[checked.type]}`);
      writeFileSync(notALink(path.join(folder, name)), input.image);
      ref = this.#insert(board, { kind: 'image', file: name, ...common });
      // Decoded once in LUDYN's window before it is shown as added: unchecked until then.
      this.#db.prepare('UPDATE art_refs SET unchecked = 1 WHERE id = ?').run(ref.id);
    } else {
      ref = this.#insert(board, { kind: 'link', file: null, ...common });
    }
    if (noAiPage) {
      this.#db.prepare('UPDATE art_refs SET no_ai_page = 1 WHERE id = ?').run(ref.id);
      this.#writeSources(board.projectId);
      return present(this.#ref(ref.id));
    }
    return ref;
  }

  /** 改放到…: the reference moves to another board of the same project, out of any direction. */
  move(refId: string, toBoardId: string): ArtRef {
    const row = this.#ref(refId);
    if (row.removed_at !== null) throw conflict('reference_removed', 'This reference was removed.');
    const from = this.#board(row.board_id);
    const to = this.#board(toBoardId);
    if (to.projectId !== from.projectId) throw unprocessable('other_project', 'A reference only moves to a board of the same project.');
    if (to.id === from.id) return present(row);
    const position = ((this.#db.prepare('SELECT MAX(position) AS top FROM art_refs WHERE board_id = ?').get(to.id) as { top: number | null }).top ?? -1) + 1;
    this.#db.prepare('UPDATE art_refs SET board_id = ?, direction_id = NULL, position = ? WHERE id = ?').run(to.id, position, refId);
    this.#touch(from.id);
    this.#touch(to.id);
    this.#used(to.id);
    this.#writeSources(from.projectId);
    return present(this.#ref(refId));
  }

  /**
   * A picture the user pinned from the play window (second version): the picture under the pointer, or what the page
   * showed. Only LUDYN's own window reaches this (members have no pin tool). The source comes filled in from what the
   * page says, as the user left it in the pane; whether the page said no AI use is kept with it. The picture is checked
   * to be one (PNG, JPEG, GIF, WebP by its first bytes), whatever its name says.
   */
  pin(
    boardId: string,
    input: { picture: Buffer; fileName: string; url: string; site?: string; author?: string; license?: string; licenseNote?: string; take?: string; directionId?: string | null; noAiPage?: boolean },
  ): ArtRef {
    const board = this.#board(boardId);
    let url: URL;
    try {
      url = new URL(input.url.trim());
      if (url.protocol !== 'https:' && url.protocol !== 'http:') throw new Error('scheme');
    } catch {
      throw unprocessable('invalid_url', 'The address must start with http:// or https://.');
    }
    const kind = pictureKind(input.picture);
    if (!kind) throw unprocessable('not_a_picture', 'What was pinned is not a PNG, JPEG, GIF or WebP picture.');
    if (input.picture.length > ART_FILE_MAX_BYTES) throw unprocessable('file_too_large', `The file is larger than ${ART_FILE_MAX_BYTES / 1024 / 1024} MB.`);
    const license = (ART_LICENSES as readonly string[]).includes(input.license ?? '') ? (input.license as ArtLicense) : 'unknown';
    if (input.directionId != null && !this.view(boardId).directions.some((one) => one.id === input.directionId)) throw notFound('direction_not_found', 'No direction of this board has this ID.');
    const folder = this.#folder(board.projectId);
    mkdirSync(folder, { recursive: true });
    const base = path.basename(input.fileName || 'pinned').replace(/[\\/:*?"<>|\u0000-\u001f]/g, '_').replace(/\.[^.]*$/, '').slice(0, 80) || 'pinned';
    const name = freeName(folder, `${base}${kind}`);
    writeFileSync(notALink(path.join(folder, name)), input.picture);
    const ref = this.#insert(board, {
      kind: 'image',
      file: name,
      origin: 'web',
      url: url.href,
      site: (input.site ?? '').trim().slice(0, 200) || url.host,
      author: (input.author ?? '').trim().slice(0, 200),
      license,
      licenseNote: license === 'custom' || license === 'unknown' ? (input.licenseNote ?? '').trim().slice(0, 200) : '',
      take: (input.take ?? '').trim().slice(0, 2000),
      directionId: input.directionId ?? null,
    });
    if (input.noAiPage) {
      this.#db.prepare('UPDATE art_refs SET no_ai_page = 1 WHERE id = ?').run(ref.id);
      this.#writeSources(board.projectId);
      return present(this.#ref(ref.id));
    }
    return ref;
  }

  // ---- second version: members' suggestions -----------------

  /**
   * A member suggests a reference: the picture is one it took itself with play_screenshot in this project (so the page
   * is the one LUDYN let it read, through a window pass), the source is that page's address as LUDYN recorded it (not
   * what the member says), with why, the quest it holds and the sites its round read. It waits beside the board; only
   * the user takes it in (or not). A site treated as not agreeing to AI use cannot be suggested from.
   */
  suggest(memberId: string, input: { board?: string; shotId: string; why: string; site?: string; author?: string; license?: string }): ArtSuggestion {
    const member = this.#deps.member?.(memberId);
    if (!member) throw notFound('member_not_found', 'No member has this ID.');
    const boards = this.boards(member.projectId);
    const wanted = (input.board ?? '').trim();
    const board = wanted === '' ? (boards.length === 1 ? boards[0] : undefined) : boards.find((one) => one.id === wanted || one.name === wanted);
    if (!board) throw unprocessable('board_not_found', wanted === '' ? 'Name the board (this project has more or fewer than one).' : 'No art reference board of this project has that name or ID.');
    const shot = this.#deps.shot?.(input.shotId);
    if (!shot || shot.memberId !== memberId || shot.projectId !== member.projectId) throw unprocessable('not_your_shot', 'picture must be a file play_screenshot gave you in this project.');
    let url: URL;
    try {
      url = new URL(shot.url);
      if (url.protocol !== 'https:' && url.protocol !== 'http:') throw new Error('scheme');
    } catch {
      throw unprocessable('not_a_page', 'That screenshot is not of a web page.');
    }
    if (noAiSite(url.href)) throw unprocessable('no_ai_site', 'This site treats works as not agreeing to AI use; a reference from it cannot be suggested.');
    const why = input.why.trim();
    if (why === '' || why.length > SUGGESTION_WHY_MAX) throw unprocessable('invalid_why', `why must be 1 to ${SUGGESTION_WHY_MAX} characters.`);
    const license = (ART_LICENSES as readonly string[]).includes(input.license ?? '') ? (input.license as ArtLicense) : 'unknown';
    const quest = this.#deps.questOf?.(memberId) ?? null;
    const id = newId('asug');
    this.#db
      .prepare('INSERT INTO art_suggestions (id, board_id, member_id, member_name, quest_id, quest_title, shot_id, url, site, author, license, why, read_sites, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)')
      .run(id, board.id, memberId, member.name, quest?.id ?? null, quest?.title ?? null, input.shotId, url.href, (input.site ?? '').trim().slice(0, 200) || url.host, (input.author ?? '').trim().slice(0, 200), license, why, JSON.stringify(this.#deps.readSitesNow?.(memberId) ?? []), this.#now());
    this.#deps.onSuggestions?.(board.id);
    return this.#suggestion(id);
  }

  #suggestion(id: string): ArtSuggestion {
    const row = this.#db.prepare('SELECT * FROM art_suggestions WHERE id = ?').get(id) as SuggestionRow | undefined;
    if (!row) throw notFound('suggestion_not_found', 'No suggestion has this ID.');
    return suggestionOf(row);
  }

  /** The suggestions waiting beside a board, oldest first. */
  suggestions(boardId: string): ArtSuggestion[] {
    this.#board(boardId);
    return (this.#db.prepare("SELECT * FROM art_suggestions WHERE board_id = ? AND state = 'waiting' ORDER BY created_at, rowid").all(boardId) as unknown as SuggestionRow[]).map(suggestionOf);
  }

  /** The picture of a suggestion, for its card (the member's screenshot). */
  suggestionPicture(id: string): { contentType: string; bytes: Buffer } {
    const row = this.#db.prepare('SELECT * FROM art_suggestions WHERE id = ?').get(id) as SuggestionRow | undefined;
    if (!row) throw notFound('suggestion_not_found', 'No suggestion has this ID.');
    const shot = this.#deps.shot?.(row.shot_id);
    if (!shot) throw notFound('picture_gone', 'The picture of this suggestion is gone.');
    return { contentType: 'image/png', bytes: readFileSync(shot.file) };
  }

  /**
   * 收下 (the user's own act): the suggestion becomes a reference in 還沒分組, its picture copied into art-reference, its
   * source the page; the member is kept as who suggested it. Only once.
   */
  takeSuggestion(id: string): ArtRef {
    const suggestion = this.#suggestion(id);
    if (suggestion.state !== 'waiting') throw conflict('suggestion_decided', 'This suggestion was already taken or not taken.');
    const board = this.#board(suggestion.boardId);
    const row = this.#db.prepare('SELECT shot_id FROM art_suggestions WHERE id = ?').get(id) as { shot_id: string };
    const shot = this.#deps.shot?.(row.shot_id);
    if (!shot) throw notFound('picture_gone', 'The picture of this suggestion is gone.');
    const picture = readFileSync(shot.file);
    const kind = pictureKind(picture);
    if (!kind) throw unprocessable('not_a_picture', 'The picture of this suggestion is not a picture.');
    const folder = this.#folder(board.projectId);
    mkdirSync(folder, { recursive: true });
    const base = (suggestion.site || 'suggestion').replace(/[\\/:*?"<>|\u0000-\u001f]/g, '_').slice(0, 60) || 'suggestion';
    const name = freeName(folder, `${base}${kind}`);
    writeFileSync(notALink(path.join(folder, name)), picture);
    const ref = this.#insert(board, { kind: 'image', file: name, origin: 'web', url: suggestion.url, site: suggestion.site, author: suggestion.author, license: suggestion.license, directionId: null, addedBy: `member:${suggestion.memberId}` });
    this.#db.prepare("UPDATE art_suggestions SET state = 'taken', decided_at = ?, ref_id = ? WHERE id = ?").run(this.#now(), ref.id, id);
    this.#deps.onSuggestions?.(board.id);
    return ref;
  }

  /** 不收 (the user's own act): it never goes on the board. Only once. */
  refuseSuggestion(id: string): ArtSuggestion {
    const suggestion = this.#suggestion(id);
    if (suggestion.state !== 'waiting') throw conflict('suggestion_decided', 'This suggestion was already taken or not taken.');
    this.#db.prepare("UPDATE art_suggestions SET state = 'refused', decided_at = ? WHERE id = ?").run(this.#now(), id);
    this.#deps.onSuggestions?.(suggestion.boardId);
    return this.#suggestion(id);
  }

  #insert(board: ArtBoard, input: { kind: ArtKind; file: string | null; origin: 'computer' | 'web'; url: string; site: string; author?: string; license?: ArtLicense; licenseNote?: string; usable?: boolean; take?: string; directionId?: string | null; addedAt?: string; addedBy?: string; angleFile?: string | null; embedUid?: string | null; via?: '' | 'clipboard' | 'browser'; viaBrowser?: string; pictureUrl?: string; pageTitle?: string; marks?: string; markNext?: number }): ArtRef {
    const id = newId('aref');
    const position = ((this.#db.prepare('SELECT MAX(position) AS p FROM art_refs WHERE board_id = ?').get(board.id) as { p: number | null }).p ?? -1) + 1;
    this.#db
      .prepare('INSERT INTO art_refs (id, board_id, direction_id, kind, file, origin, url, site, author, license, license_note, usable, take, added_at, added_by, position, angle_file, embed_uid, via, via_browser, picture_url, page_title, marks, mark_next) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)')
      .run(id, board.id, input.directionId ?? null, input.kind, input.file, input.origin, input.url, input.site, input.author ?? '', input.license ?? 'unknown', input.licenseNote ?? '', input.usable ? 1 : 0, input.take ?? '', input.addedAt ?? this.#now(), input.addedBy ?? 'user', position, input.angleFile ?? null, input.embedUid ?? null, input.via ?? '', input.viaBrowser ?? '', input.pictureUrl ?? '', input.pageTitle ?? '', input.marks ?? '[]', input.markNext ?? 1);
    this.#touch(board.id);
    this.#used(board.id);
    this.#writeSources(board.projectId);
    return present(this.#ref(id));
  }

  /**
   * What the opened card changes: what to take, the licence (and its note for "custom"), "it can be used itself", the
   * site and author, which direction it is in. "Usable" needs a known licence: refused while the licence is not
   * known, and choosing "not known" takes it off.
   */
  update(refId: string, change: { take?: string; license?: string; licenseNote?: string; usable?: boolean; site?: string; author?: string; directionId?: string | null }): ArtRef {
    const row = this.#ref(refId);
    if (row.removed_at !== null) throw conflict('reference_removed', 'This reference was removed.');
    const board = this.#board(row.board_id);
    const license = change.license === undefined ? row.license : (change.license as ArtLicense);
    if (!ART_LICENSES.includes(license)) throw unprocessable('invalid_license', `license is one of ${ART_LICENSES.join(', ')}.`);
    let usable = change.usable === undefined ? row.usable === 1 : change.usable;
    if (license === 'unknown') {
      if (change.usable === true) throw unprocessable('license_unknown', 'A reference with an unknown license cannot be marked usable.');
      usable = false;
    }
    let directionId = row.direction_id;
    if (change.directionId !== undefined) {
      if (change.directionId !== null && !this.#db.prepare('SELECT 1 FROM art_directions WHERE id = ? AND board_id = ? AND removed_at IS NULL').get(change.directionId, board.id)) throw notFound('direction_not_found', 'No such direction on this board.');
      directionId = change.directionId;
    }
    const text = (value: string | undefined, before: string, max: number) => (value === undefined ? before : value.slice(0, max));
    this.#db
      .prepare('UPDATE art_refs SET take = ?, license = ?, license_note = ?, usable = ?, site = ?, author = ?, direction_id = ? WHERE id = ?')
      .run(text(change.take, row.take, 2000), license, text(change.licenseNote, row.license_note, 500), usable ? 1 : 0, text(change.site, row.site, 200), text(change.author, row.author, 200), directionId, refId);
    this.#touch(board.id);
    this.#writeSources(board.projectId);
    return present(this.#ref(refId));
  }

  /**
   * "存這個角度": a PNG of the angle the user turned a 3D reference to, drawn on this computer, saved next to the model as
   * "〈model〉 angle.png" (a number added when taken) and shown on its card. A new save replaces which file the card
   * shows; the earlier PNG stays in the folder (the user's file).
   */
  saveAngle(refId: string, png: Buffer): ArtRef {
    const row = this.#ref(refId);
    const embedded = row.kind === 'link' && row.embed_uid !== null;
    if (!embedded && (row.kind !== 'model' || !row.file)) throw unprocessable('not_a_model', 'Only a 3D reference has angles.');
    if (png.length < 8 || png.subarray(0, 8).toString('hex') !== '89504e470d0a1a0a') throw unprocessable('not_a_png', 'The angle must be a PNG picture.');
    if (png.length > 20 * 1024 * 1024) throw unprocessable('file_too_large', 'The angle picture is larger than 20 MB.');
    const board = this.#board(row.board_id);
    const folder = this.#folder(board.projectId);
    mkdirSync(folder, { recursive: true });
    const name = freeName(folder, `${embedded ? sketchfabName(row.url, row.embed_uid!) : path.basename(row.file!, path.extname(row.file!))} angle.png`);
    writeFileSync(notALink(path.join(folder, name)), png);
    this.#db.prepare('UPDATE art_refs SET angle_file = ? WHERE id = ?').run(name, refId);
    this.#touch(board.id);
    this.#writeSources(board.projectId);
    return present(this.#ref(refId));
  }

  /** Pictures from the browser extension in this project that LUDYN's window has not decoded yet. */
  uncheckedPictures(projectId: string): Array<{ id: string; boardId: string; file: string }> {
    return (
      this.#db
        .prepare("SELECT r.id, r.board_id, r.file FROM art_refs r JOIN art_boards b ON b.id = r.board_id WHERE b.project_id = ? AND b.deleted_at IS NULL AND r.unchecked = 1 AND r.removed_at IS NULL AND r.kind = 'image' ORDER BY r.rowid")
        .all(projectId) as Array<{ id: string; board_id: string; file: string }>
    ).map((row) => ({ id: row.id, boardId: row.board_id, file: row.file }));
  }

  /** The window decoded it and its sides and pixels are within the limits. */
  checkedPicture(refId: string): void {
    this.#db.prepare('UPDATE art_refs SET unchecked = 0 WHERE id = ?').run(this.#ref(refId).id);
  }

  /**
   * The window could not decode it, or it decoded past the limits: it is taken off and its file deleted, as a pasted one
   * that is refused is never written. Only an unchecked one; there is nothing to undo.
   */
  refusePicture(refId: string): void {
    const row = this.#ref(refId);
    if (row.unchecked !== 1) throw conflict('already_checked', 'Only a picture not yet checked can be refused.');
    const board = this.#board(row.board_id);
    if (row.file) rmSync(path.join(this.#folder(board.projectId), row.file), { force: true });
    this.#db.prepare('UPDATE art_refs SET removed_at = ?, unchecked = 0 WHERE id = ?').run(this.#now(), refId);
    this.#touch(board.id);
    this.#writeSources(board.projectId);
    this.#deps.referenceGone?.(refId);
  }

  /** "拿掉這張": off the board (no confirmation, undone with restore); the file stays where it is. */
  remove(refId: string): void {
    const row = this.#ref(refId);
    const board = this.#board(row.board_id);
    this.#db.prepare('UPDATE art_refs SET removed_at = ? WHERE id = ?').run(this.#now(), refId);
    this.#touch(board.id);
    this.#writeSources(board.projectId);
    this.#deps.referenceGone?.(refId);
  }

  restore(refId: string): ArtRef {
    const row = this.#ref(refId);
    const board = this.#board(row.board_id);
    // Its direction may have been removed in between (fourth version, choice 3): it comes back Not grouped.
    const gone = row.direction_id !== null && !this.#db.prepare('SELECT 1 FROM art_directions WHERE id = ? AND removed_at IS NULL').get(row.direction_id);
    this.#db.prepare(`UPDATE art_refs SET removed_at = NULL${gone ? ', direction_id = NULL' : ''} WHERE id = ?`).run(refId);
    this.#touch(board.id);
    this.#writeSources(board.projectId);
    return present(this.#ref(refId));
  }

  /**
   * 拿掉方向 (fourth version, choice 3): the direction goes, its references stay and move to Not grouped; when it was the
   * chosen one, nothing is chosen. What it held is handed back for 復原.
   */
  removeDirection(directionId: string): { directionId: string; letter: string; refIds: string[]; wasChosen: boolean } {
    const row = this.#db.prepare('SELECT * FROM art_directions WHERE id = ? AND removed_at IS NULL').get(directionId) as { id: string; board_id: string; letter: string } | undefined;
    if (!row) throw notFound('direction_not_found', 'No such direction.');
    const board = this.#board(row.board_id);
    const refIds = (this.#db.prepare('SELECT id FROM art_refs WHERE direction_id = ? AND removed_at IS NULL').all(directionId) as Array<{ id: string }>).map((one) => one.id);
    const wasChosen = board.chosen === directionId;
    this.#db.prepare('UPDATE art_directions SET removed_at = ? WHERE id = ?').run(this.#now(), directionId);
    this.#db.prepare('UPDATE art_refs SET direction_id = NULL WHERE direction_id = ?').run(directionId);
    if (wasChosen) this.#db.prepare('UPDATE art_boards SET chosen = NULL WHERE id = ?').run(board.id);
    this.#touch(board.id);
    this.#writeSources(board.projectId);
    return { directionId, letter: row.letter, refIds, wasChosen };
  }

  /** 復原 after 拿掉方向: the direction back with the references it held (those still on the board and still Not grouped). */
  restoreDirection(directionId: string, input: { refIds: string[]; wasChosen: boolean }): ArtDirection {
    const row = this.#db.prepare('SELECT * FROM art_directions WHERE id = ? AND removed_at IS NOT NULL').get(directionId) as { id: string; board_id: string; letter: string } | undefined;
    if (!row) throw notFound('direction_not_found', 'No removed direction has this ID.');
    const board = this.#board(row.board_id);
    this.#db.prepare('UPDATE art_directions SET removed_at = NULL WHERE id = ?').run(directionId);
    const put = this.#db.prepare('UPDATE art_refs SET direction_id = ? WHERE id = ? AND board_id = ? AND direction_id IS NULL AND removed_at IS NULL');
    for (const refId of input.refIds) put.run(directionId, refId, board.id);
    if (input.wasChosen && board.chosen === null) this.#db.prepare('UPDATE art_boards SET chosen = ? WHERE id = ?').run(directionId, board.id);
    this.#touch(board.id);
    this.#writeSources(board.projectId);
    return { id: row.id, letter: row.letter };
  }

  /** Choice 5: the view the user last had (cards or board), and the board's first-time line put away. */
  setView(boardId: string, input: { view?: unknown; boardIntroSeen?: unknown }): ArtBoard {
    this.#board(boardId);
    if (input.view !== undefined) {
      if (input.view !== 'cards' && input.view !== 'board') throw unprocessable('invalid_view', 'view must be "cards" or "board".');
      this.#db.prepare('UPDATE art_boards SET view = ? WHERE id = ?').run(input.view, boardId);
    }
    if (input.boardIntroSeen === true) this.#db.prepare('UPDATE art_boards SET board_intro_seen = 1 WHERE id = ?').run(boardId);
    return this.#board(boardId);
  }

  /** "複製到「{board}」": a copy on another board of the same project, its source, licence and what to take with it. */
  copy(refId: string, toBoardId: string): ArtRef {
    const row = this.#ref(refId);
    const from = this.#board(row.board_id);
    const to = this.#board(toBoardId);
    if (to.projectId !== from.projectId) throw unprocessable('other_project', 'References are copied within one project.');
    return this.#insert(to, { kind: row.kind, file: row.file, origin: row.origin, url: row.url, site: row.site, author: row.author, license: row.license, licenseNote: row.license_note, usable: row.usable === 1, take: row.take, directionId: null, addedAt: row.added_at, addedBy: row.added_by, angleFile: row.angle_file, embedUid: row.embed_uid, via: row.via === 'clipboard' ? 'clipboard' : row.via === 'browser' ? 'browser' : '', viaBrowser: row.via_browser ?? '', pictureUrl: row.picture_url, pageTitle: row.page_title, marks: row.marks, markNext: row.mark_next });
  }

  /** 蓋章: the chosen direction, which must hold a reference; null for 改選. */
  choose(boardId: string, directionId: string | null): ArtBoard {
    const board = this.#board(boardId);
    if (directionId !== null) {
      if (!this.#db.prepare('SELECT 1 FROM art_directions WHERE id = ? AND board_id = ? AND removed_at IS NULL').get(directionId, boardId)) throw notFound('direction_not_found', 'No such direction on this board.');
      if (!this.#db.prepare('SELECT 1 FROM art_refs WHERE board_id = ? AND direction_id = ? AND removed_at IS NULL').get(boardId, directionId)) throw unprocessable('direction_empty', 'An empty direction cannot be chosen.');
    }
    this.#db.prepare('UPDATE art_boards SET chosen = ?, updated_at = ? WHERE id = ?').run(directionId, this.#now(), boardId);
    this.#writeSources(board.projectId);
    return this.#board(boardId);
  }

  /** The picture or 3D file of a reference, for the window (never a file outside the art-reference folder). */
  readFile(refId: string, which: 'file' | 'angle' = 'file'): { contentType: string; bytes: Buffer } {
    const row = this.#ref(refId);
    const wanted = which === 'angle' ? row.angle_file : row.file;
    if (!wanted) throw notFound('no_file', which === 'angle' ? 'No angle is saved.' : 'A link has no file.');
    const board = this.#db.prepare('SELECT project_id FROM art_boards WHERE id = ?').get(row.board_id) as { project_id: string } | undefined;
    if (!board) throw notFound('board_not_found', 'No such art reference board.');
    const folder = this.#folder(board.project_id);
    const full = path.resolve(folder, wanted);
    const place = realPlaceInside(folder, wanted);
    if (place === 'gone') throw notFound('file_gone', 'The file is no longer in the art-reference folder.');
    if (place === 'outside') throw notFound('no_file', 'The file is not in the art-reference folder.');
    const extension = path.extname(full).toLowerCase();
    try {
      return { contentType: IMAGE_TYPES[extension] ?? MODEL_TYPES[extension] ?? 'application/octet-stream', bytes: readFileSync(full) };
    } catch {
      throw notFound('file_gone', 'The file is no longer in the art-reference folder.');
    }
  }

  /**
   * sources.md in the art-reference folder: every board's references with their source, licence and what to take, so
   * the folder makes sense outside LUDYN (requirement 5.7). Written by LUDYN again on every change; the words are the
   * field names in English and Chinese both (a file, not the window), the values as the user gave them.
   */
  #writeSources(projectId: string): void {
    const folder = this.#folder(projectId);
    const boards = this.boards(projectId);
    const refs = boards.map((board) => ({ board, view: this.view(board.id) }));
    if (!existsSync(folder) && refs.every((one) => one.view.refs.length === 0)) return;
    mkdirSync(folder, { recursive: true });
    const lines = ['# Art references / 美術參考', '', 'Written by LUDYN on every change; edits here are not read back. / LUDYN 每次變動都會重寫這個檔，在這裡改不會讀回去。', ''];
    for (const { board, view } of refs) {
      lines.push(`## ${board.name}`, '');
      if (view.refs.length === 0) lines.push('-', '');
      for (const ref of view.refs) {
        const direction = view.directions.find((one) => one.id === ref.directionId);
        lines.push(`- ${ref.file ?? ref.url}`);
        lines.push(`  - source / 來源: ${sourceText(ref)}`);
        if (ref.pictureUrl) lines.push(`  - picture address / 圖片網址: ${ref.pictureUrl}`);
        if (ref.pageTitle) lines.push(`  - ${PAGE_TITLE_LABEL}: ${pageTitleForFile(ref.pageTitle)}`);
        if (ref.site) lines.push(`  - site / 網站: ${ref.site}`);
        lines.push(`  - author / 作者: ${ref.author || 'not known / 不知道'}`);
        lines.push(`  - license / 授權: ${ref.license}${ref.licenseNote ? ` (${ref.licenseNote})` : ''}${ref.usable ? '; usable itself / 可以用' : ''}`);
        lines.push(`  - what to take / 取它的哪一點: ${ref.take || '-'}`);
        lines.push(`  - direction / 方向: ${direction ? direction.letter : '-'}${direction && board.chosen === direction.id ? ' (chosen / 選定)' : ''}`);
        if (ref.angleFile) lines.push(`  - saved angle / 存下的角度: ${ref.angleFile}`);
        if (ref.noAi) lines.push('  - the site is treated as not agreeing to AI use / 這個網站預設不同意 AI 使用');
        lines.push(`  - added / 加入: ${ref.addedAt} (${ref.addedBy}${ref.via === 'clipboard' ? ', from the clipboard / 從剪貼簿' : ref.via === 'browser' ? `, browser extension (${ref.viaBrowser}) / 瀏覽器插件（${ref.viaBrowser}）` : ''})`);
        const marks = marksForFiles(ref);
        if (marks.length > 0) lines.push('  - marks / 標記:', ...marks.map((line) => `    ${line}`));
      }
      lines.push('');
    }
    writeFileSync(notALink(path.join(folder, SOURCES_FILE)), `${lines.join('\n').replace(/\n+$/, '')}\n`, 'utf8');
  }
}

/**
 * Where a file named in the art-reference folder really is: its real path when that is inside the folder (links
 * followed), "outside" when the name or the link leads out of it, "gone" when it is missing.
 */
export function realPlaceInside(folder: string, name: string): string | 'outside' | 'gone' {
  const full = path.resolve(folder, name);
  const named = path.relative(folder, full);
  if (named === '' || named.startsWith('..') || path.isAbsolute(named)) return 'outside';
  let real: string;
  let realFolder: string;
  try {
    real = realpathSync.native(full);
    realFolder = realpathSync.native(folder);
  } catch {
    return 'gone';
  }
  const inside = path.relative(realFolder.toLowerCase(), real.toLowerCase());
  if (inside === '' || inside.startsWith('..') || path.isAbsolute(inside)) return 'outside';
  return real;
}

/** Whether a path is a symbolic link or a junction (lstat; a missing path is not). */
function isLink(target: string): boolean {
  try {
    return lstatSync(target).isSymbolicLink();
  } catch {
    return false;
  }
}

/** The path itself, refused when it is a link: LUDYN never writes through one into somewhere else. */
/** A picture's extension by its first bytes (PNG, JPEG, GIF, WebP), or null when it is none of them. */
export function pictureKind(bytes: Buffer): string | null {
  // AVIF and BMP since the fourth version (shared/art-paste.ts reads their headers).
  const facts = pictureFacts(bytes);
  if (facts && (facts.type === 'avif' || facts.type === 'bmp')) return PICTURE_EXTENSION[facts.type];
  if (bytes.length >= 8 && bytes.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) return '.png';
  if (bytes.length >= 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) return '.jpg';
  if (bytes.length >= 6 && /^GIF8[79]a$/.test(bytes.subarray(0, 6).toString('latin1'))) return '.gif';
  if (bytes.length >= 12 && bytes.subarray(0, 4).toString('latin1') === 'RIFF' && bytes.subarray(8, 12).toString('latin1') === 'WEBP') return '.webp';
  return null;
}

function decodeURIComponentSafe(text: string): string {
  try {
    return decodeURIComponent(text);
  } catch {
    return text;
  }
}

function notALink(target: string): string {
  if (isLink(target)) throw unprocessable('invalid_folder', 'A link is in the art-reference folder; LUDYN does not write through it.');
  return target;
}

function checkName(raw: string): string {
  const name = raw.trim();
  if (name === '' || [...name].length > ART_BOARD_NAME_MAX || /[\r\n]/.test(name)) throw unprocessable('invalid_board_name', `A board name is 1 to ${ART_BOARD_NAME_MAX} characters on one line.`);
  return name;
}

/** The file's own name in the folder, or the same with " (2)", " (3)"… before the extension when it is taken. */
export function freeName(folder: string, wanted: string): string {
  const clean = wanted.replace(/[<>:"/\\|?*]/g, '_').replace(/[\u0000-\u001f]/g, '').trim() || 'reference';
  const extension = path.extname(clean);
  const stem = clean.slice(0, clean.length - extension.length);
  let name = clean;
  for (let n = 2; existsSync(path.join(folder, name)) || name.toLowerCase() === SOURCES_FILE; n += 1) name = `${stem} (${n})${extension}`;
  return name;
}

/** A Sketchfab work's ID: 16 to 64 letters and digits (the official pages say no more). */
const SKETCHFAB_UID = /^[A-Za-z0-9]{16,64}$/;

/**
 * The work's ID when an address is a Sketchfab work's page (https://sketchfab.com/3d-models/{name}-{ID} or
 * https://sketchfab.com/models/{ID}, with or without www.), else null.
 */
export function sketchfabUid(raw: string): string | null {
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    return null;
  }
  if (url.protocol !== 'https:' || (url.hostname !== 'sketchfab.com' && url.hostname !== 'www.sketchfab.com') || url.port !== '') return null;
  const parts = url.pathname.split('/').filter(Boolean);
  if (parts.length !== 2) return null;
  const candidate = parts[0] === '3d-models' ? parts[1]!.slice(parts[1]!.lastIndexOf('-') + 1) : parts[0] === 'models' ? parts[1]! : '';
  return SKETCHFAB_UID.test(candidate) ? candidate : null;
}

/** A saved angle's name for a Sketchfab work: the name in its page address, else "sketchfab {ID}". */
function sketchfabName(raw: string, uid: string): string {
  const parts = new URL(raw).pathname.split('/').filter(Boolean);
  const name = parts[0] === '3d-models' ? parts[1]!.slice(0, parts[1]!.lastIndexOf('-')) : '';
  return name || `sketchfab ${uid}`;
}

/**
 * A picture not taken from a paste, with what the window needs to say why. Codes: paste_too_big, paste_too_wide,
 * paste_too_many_pixels, paste_format, paste_unreadable.
 */
function pasteRefused(refusal: PasteRefusal, name: string): Error {
  const details: Record<string, string | number> = { name: cleanFileName(name, '') };
  for (const [key, value] of Object.entries(refusal)) if (key !== 'why' && key !== 'ok') details[key] = value as string | number;
  const sentence: Record<PasteRefusal['why'], string> = {
    too_big: 'The picture is over the 20 MB limit for one picture; LUDYN does not shrink it.',
    too_wide: 'The picture is over 16384 px on a side; LUDYN does not shrink it.',
    too_many_pixels: 'The picture has more pixels than LUDYN takes; LUDYN does not shrink it.',
    format: 'Art references take PNG, JPEG, WebP, GIF, AVIF and BMP.',
    unreadable: 'The picture could not be opened.',
  };
  return unprocessable(`paste_${refusal.why}`, sentence[refusal.why], details);
}

/** The lines of a reference's marks in sources.md and exports (members' words, both languages; none without marks). */
export function marksForFiles(ref: Pick<ArtRef, 'marks'>): string[] {
  if (ref.marks.length === 0) return [];
  return [...markLines(ref.marks, 'en', ''), ...markLines(ref.marks, 'zh-TW', '')];
}

/** A reference's source in the files LUDYN writes (both languages): the computer, the address, or unknown. */
function sourceText(ref: Pick<ArtRef, 'origin' | 'url' | 'sourceUnknown'>): string {
  if (ref.sourceUnknown) return 'from the clipboard, source unknown / 從剪貼簿，出處不知道';
  return ref.origin === 'computer' ? `from this computer (${ref.url}) / 從你的電腦` : ref.url;
}

/** A mark's shape without its number and note: what makes a mark coming back by undo the same mark. */
function shapeOf(mark: ArtMark): string {
  const { n: _n, note: _note, ...shape } = mark;
  return JSON.stringify(shape, Object.keys(shape).sort());
}

/** The deleted marks remembered on a picture; anything unreadable is none. */
function readGone(raw: string | null | undefined): Array<{ n: number; shape: string }> {
  try {
    const list: unknown = JSON.parse(raw ?? '[]');
    return Array.isArray(list) ? list.filter((one): one is { n: number; shape: string } => typeof one?.n === 'number' && typeof one?.shape === 'string') : [];
  } catch {
    return [];
  }
}
