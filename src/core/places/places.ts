import { createHash } from 'node:crypto';
import { copyFileSync, existsSync, lstatSync, mkdirSync, readdirSync, readFileSync, rmdirSync, rmSync, statSync, chmodSync, renameSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import type { DatabaseSync } from 'node:sqlite';
import type { MovedPlaces, PlaceKind, PlacesView, PlaceView } from '../../shared/places.ts';
import { PICTURES_FOLDER, placesIn } from '../config.ts';
import { letInboxIntoGit } from '../service/inbox-files.ts';
import { ApiError, conflict, notFound, unprocessable } from '../errors.ts';

// Where LUDYN keeps what it makes for a project. The project's own folder stays the user's: what LUDYN writes is in
// the profile, in projects\<project>\, in two parts:
//
//   shared\   what members' CLIs read: pictures of messages, the team's data, the art references
//   files\    the design doc, the GDD, the game's text, skill cards, own tools, the inbox. No CLI is given it.
//
// Six of them the user may put into the project instead, to share them through git; each is chosen when it is made. A
// teammate reads a skill card or a tool's registration from there in full, and allows it, before anybody has it.
// In a project an earlier LUDYN wrote into, they stay where they are until the user moves them.

/** Each kind's folder, as it has always been named. */
export const FOLDER_OF: Record<PlaceKind, string> = {
  'design-doc': 'design-doc',
  gdd: 'gdd',
  'game-text': 'game-text',
  'art-reference': 'art-reference',
  skills: path.join('.ludyn', 'skills'),
  'own-tools': path.join('.ludyn', 'own-tools'),
  inbox: 'ludyn-inbox',
  pictures: PICTURES_FOLDER,
  team: path.join('.ludyn', 'team'),
};
/** What the user may keep in the project; the others are LUDYN's alone. */
export const CHOSEN_KINDS: readonly PlaceKind[] = ['design-doc', 'gdd', 'game-text', 'art-reference', 'skills', 'own-tools'];
/** Those in .ludyn, which an earlier LUDYN kept out of git as a whole once the project had a team. */
const IN_LUDYN: readonly PlaceKind[] = ['skills', 'own-tools'];
/** Always in the profile now: an earlier LUDYN's are only read, until they are moved. */
const ALWAYS_OURS: readonly PlaceKind[] = ['pictures', 'team'];
const KINDS = Object.keys(FOLDER_OF) as PlaceKind[];
/** What Codex members read, in the project, once the user agreed. */
export const CODEX_FOLDER = '.ludyn/shared';
/** Never in a repository: found in a project, it is an earlier LUDYN's of this computer. The rest may have come with git. */
const NEVER_SHARED: readonly PlaceKind[] = ['pictures', 'team', 'inbox'];
/** Names of others' files shown in the list. */
const OTHERS_SHOWN = 20;

const PICTURE = /^\d{14}-[0-9a-f]{6}\.(png|jpg|webp|gif)$/;
const TEAM_FILES = new Set(['README.md', 'roster.md', 'notices.md', 'common-ground.md', 'commissions.md', 'shift-notes.md']);
const sha256 = (file: string) => createHash('sha256').update(readFileSync(file)).digest('hex');

export interface PlacesOptions {
  db: DatabaseSync;
  home: string;
  folderOf(projectId: string): string | undefined;
}

export class ProjectPlaces {
  #o: PlacesOptions;
  #db: DatabaseSync;
  /** Something moved: whatever watches those folders looks at the new place. Before the old files go. */
  onMoved: (projectId: string, kinds: PlaceKind[]) => void = () => {};
  /** Codex members got or lost their folder. */
  onCodex: (projectId: string) => void = () => {};
  /** One line in or out of .git/info/exclude, for files the user agreed to only (project-files.ts). */
  exclude: { add(projectId: string, line: string): void; remove(projectId: string, line: string): void; share(projectId: string, folders: string[]): void } = { add: () => {}, remove: () => {}, share: () => {} };

  constructor(options: PlacesOptions) {
    this.#o = options;
    this.#db = options.db;
  }

  /** The part of the profile no CLI is given. */
  own(projectId: string): string {
    return path.join(placesIn(this.#o.home).projectDir(projectId), 'files');
  }

  /** The part members' CLIs read. */
  shared(projectId: string): string {
    return path.join(placesIn(this.#o.home).projectDir(projectId), 'shared');
  }

  #profileBase(projectId: string, kind: PlaceKind): string {
    return kind === 'art-reference' || kind === 'pictures' || kind === 'team' ? this.shared(projectId) : this.own(projectId);
  }

  #row(projectId: string, kind: string): boolean | null {
    const row = this.#db.prepare('SELECT in_project FROM project_places WHERE project_id = ? AND kind = ?').get(projectId, kind) as { in_project: number } | undefined;
    return row ? row.in_project === 1 : null;
  }

  #record(projectId: string, kind: string, inProject: boolean): void {
    this.#db.prepare('INSERT INTO project_places (project_id, kind, in_project) VALUES (?, ?, ?) ON CONFLICT (project_id, kind) DO UPDATE SET in_project = excluded.in_project').run(projectId, kind, inProject ? 1 : 0);
  }

  /**
   * Whether this kind is in the project's folder. What the user chose; without a choice, where it is: an earlier LUDYN
   * put it there, or it came with the repository. Nothing anywhere: the profile.
   */
  inProject(projectId: string, kind: PlaceKind): boolean {
    if (ALWAYS_OURS.includes(kind)) return false;
    const chosen = this.#row(projectId, kind);
    if (chosen !== null) return chosen;
    const project = this.#o.folderOf(projectId);
    if (project === undefined) return false;
    // A doc or a GDD without a choice was made by an earlier LUDYN, which knew only the project's folder.
    if (kind === 'design-doc' && this.#db.prepare('SELECT 1 FROM design_docs WHERE project_id = ?').get(projectId)) return true;
    if (kind === 'gdd') return this.#db.prepare('SELECT 1 FROM gdd_folders WHERE project_id = ?').get(projectId) !== undefined;
    if (existsSync(path.join(this.#profileBase(projectId, kind), FOLDER_OF[kind]))) return false;
    if (kind === 'game-text') return existsSync(path.join(project, 'game-text', 'game-text.json'));
    // LUDYN's own files in it, not just a folder of that name.
    return existsSync(path.join(project, FOLDER_OF[kind])) && (kind === 'design-doc' ? this.#filesOf(projectId, kind, project).ours.length > 0 : true);
  }

  /** The folder the kind's own folder is in; undefined for no such project. */
  base(projectId: string, kind: PlaceKind): string | undefined {
    const project = this.#o.folderOf(projectId);
    if (project === undefined) return undefined;
    return this.inProject(projectId, kind) ? project : this.#profileBase(projectId, kind);
  }

  /**
   * A file named as in the project ("design-doc/商店.md") that is kept in the profile, by its whole path; undefined when
   * it is not one, so the project's own is meant.
   */
  keptFile(projectId: string, file: string): string | undefined {
    const name = path.normalize(file.replace(/^[\\/]+/, ''));
    for (const kind of CHOSEN_KINDS) {
      const folder = path.normalize(this.#folderName(projectId, kind));
      if (!name.toLowerCase().startsWith(`${folder}${path.sep}`.toLowerCase()) || this.inProject(projectId, kind)) continue;
      const full = path.join(this.#profileBase(projectId, kind), name);
      // ".." is worked out above, so this is inside the folder.
      return existsSync(full) ? full : undefined;
    }
    return undefined;
  }

  /** The folder a file named as in the project is in, when it is kept in the profile. */
  keptIn(projectId: string, file: string): string | undefined {
    const name = file.replace(/#L\d.*$|:\d+(-\d+)?$/, '');
    const full = this.keptFile(projectId, name);
    return full && CHOSEN_KINDS.map((kind) => this.#profileBase(projectId, kind)).find((base) => full.startsWith(base + path.sep));
  }

  /** The documents kept in the profile, each by its folder's name and the folder that one is in. */
  keptDocuments(projectId: string): Array<{ name: string; base: string }> {
    return (['design-doc', 'gdd', 'game-text'] as const)
      .filter((kind) => !this.inProject(projectId, kind))
      .map((kind) => ({ name: this.#folderName(projectId, kind), base: this.#profileBase(projectId, kind) }))
      .filter(({ name, base }) => existsSync(path.join(base, name)));
  }

  #folderName(projectId: string, kind: PlaceKind): string {
    return kind === 'design-doc' ? this.#docFolder(projectId) : kind === 'gdd' ? this.#gddFolder(projectId) : FOLDER_OF[kind];
  }

  /** The user's choice as it is made: the doc, the GDD, the text or the first board. */
  choose(projectId: string, kind: PlaceKind, inProject: boolean): void {
    if (!CHOSEN_KINDS.includes(kind)) throw unprocessable('place_not_allowed', 'This is not kept in a project.');
    this.#record(projectId, kind, inProject);
    if (!inProject) mkdirSync(this.#profileBase(projectId, kind), { recursive: true });
    this.#shareInGit(projectId);
  }

  /** The choice made with the first card or tool of a project: later ones go where the others are. */
  chooseFirst(projectId: string, kind: PlaceKind, inProject: boolean): void {
    const project = this.#o.folderOf(projectId);
    if (project === undefined || [project, this.#profileBase(projectId, kind)].some((base) => this.#filesOf(projectId, kind, base).ours.length > 0)) return;
    this.choose(projectId, kind, inProject);
  }

  /** Git is let see the cards and the tools the user put into the project (only what they chose, not what is there), where an earlier LUDYN left .ludyn out. */
  #shareInGit(projectId: string): void {
    this.exclude.share(projectId, IN_LUDYN.filter((kind) => this.#row(projectId, kind) === true).map((kind) => FOLDER_OF[kind].replaceAll(path.sep, '/')));
  }

  // ---- what Codex members read --------------------------------------------------------------------------------------

  /** Null: not asked yet. */
  codexAnswer(projectId: string): boolean | null {
    return this.#row(projectId, 'codex');
  }

  /** The folder in the project Codex members read, once the user agreed. */
  codexFolder(projectId: string): string | null {
    const project = this.#o.folderOf(projectId);
    return project !== undefined && this.codexAnswer(projectId) === true ? path.join(project, ...CODEX_FOLDER.split('/')) : null;
  }

  /** Where a member of this CLI finds what is shared. Codex without the user's yes: refused, and the window asks. */
  sharedWith(projectId: string, cli: string): string {
    if (cli !== 'codex') return this.shared(projectId);
    const folder = this.codexFolder(projectId);
    if (folder === null) throw new ApiError(409, 'codex_files_needed', 'A Codex member may not be able to read files outside the project. The user is asked first whether LUDYN may put copies into it.', { projectId });
    return folder;
  }

  answerCodex(projectId: string, yes: boolean): void {
    const project = this.#o.folderOf(projectId);
    if (project === undefined) throw notFound('project_not_found', 'No project has this ID.');
    const before = this.codexFolder(projectId);
    this.#record(projectId, 'codex', yes);
    if (yes) {
      mkdirSync(path.join(project, ...CODEX_FOLDER.split('/')), { recursive: true });
      this.exclude.add(projectId, `${CODEX_FOLDER}/`);
    } else {
      if (before) {
        writable(before);
        rmSync(before, { recursive: true, force: true });
        emptyUp(path.dirname(before), project);
      }
      this.exclude.remove(projectId, `${CODEX_FOLDER}/`);
    }
    this.onCodex(projectId);
  }

  // ---- looking and moving ------------------------------------------------------------------------------------------

  /** The files of a kind that LUDYN made or keeps, relative to `base`, and the others beside them. */
  #filesOf(projectId: string, kind: PlaceKind, base: string): { ours: string[]; others: string[] } {
    const folder = this.#folderName(projectId, kind);
    const root = path.join(base, folder);
    // A link leads elsewhere: nothing of it is LUDYN's to move.
    if (!existsSync(root) || lstatSync(root).isSymbolicLink()) return { ours: [], others: [] };
    const known = this.#known(projectId, kind);
    const ours: string[] = [];
    const others: string[] = [];
    for (const file of walk(root)) (known(file) ? ours : others).push(path.join(folder, file));
    return { ours, others };
  }

  #docFolder(projectId: string): string {
    return (this.#db.prepare('SELECT folder FROM design_docs WHERE project_id = ?').get(projectId) as { folder: string } | undefined)?.folder ?? FOLDER_OF['design-doc'];
  }
  #gddFolder(projectId: string): string {
    return (this.#db.prepare('SELECT folder FROM gdd_folders WHERE project_id = ?').get(projectId) as { folder: string } | undefined)?.folder ?? FOLDER_OF.gdd;
  }

  /** Whether a file, relative to the kind's folder with either slash, is one LUDYN put there. */
  #known(projectId: string, kind: PlaceKind): (file: string) => boolean {
    const parts = (file: string) => file.split(/[\\/]/);
    if (kind === 'pictures') return (file) => PICTURE.test(file);
    if (kind === 'team') return (file) => TEAM_FILES.has(file);
    if (kind === 'own-tools') return (file) => /^[0-9a-f]{6}\.json$/.test(file);
    if (kind === 'design-doc') {
      // Before there is a doc here, only a file with a chapter's mark says that this folder is one.
      return (file) => parts(file).length === 1 && file.toLowerCase().endsWith('.md');
    }
    // The GDD is a whole folder the user opens in Obsidian: its settings and the user's own pages belong to it.
    if (kind === 'gdd') return () => true;
    if (kind === 'game-text') return (file) => /^(based-on[\\/])?[\w-]+\.json$/.test(file);
    if (kind === 'skills') {
      const codes = new Set((this.#db.prepare("SELECT code FROM skill_cards WHERE layer = 'project' AND project_id = ?").all(projectId) as Array<{ code: string }>).map((one) => one.code));
      return (file) => codes.has(parts(file)[0]!) && parts(file).length > 1;
    }
    if (kind === 'art-reference') {
      const rows = this.#db.prepare('SELECT r.file, r.angle_file FROM art_refs r JOIN art_boards b ON b.id = r.board_id WHERE b.project_id = ?').all(projectId) as Array<{ file: string | null; angle_file: string | null }>;
      const files = new Set(rows.flatMap((one) => [one.file, one.angle_file]).flatMap((one) => (one === null ? [] : [one.replace(/\\/g, '/').toLowerCase()])));
      return (file) => {
        const name = file.replace(/\\/g, '/').toLowerCase();
        return files.has(name) || name === 'sources.md' || name === '.gdignore' || /^style-books\/[^/]+\.md$/.test(name);
      };
    }
    // The inbox: everything in the folders LUDYN made for its orders ("0001-…").
    return (file) => /^\d{4,9}-/.test(file);
  }

  view(projectId: string): PlacesView {
    const project = this.#o.folderOf(projectId);
    if (project === undefined) throw notFound('project_not_found', 'No project has this ID.');
    const wasHere = this.#row(projectId, 'earlier') === true;
    const places = KINDS.map((kind): PlaceView => {
      const inProject = ALWAYS_OURS.includes(kind) ? this.#filesOf(projectId, kind, project).ours.length > 0 : this.inProject(projectId, kind);
      const base = inProject ? project : this.#profileBase(projectId, kind);
      const { ours, others } = this.#filesOf(projectId, kind, base);
      return {
        kind,
        inProject,
        // An earlier LUDYN put it into the project; the user was never asked.
        earlier: inProject && ours.length > 0 && (wasHere || NEVER_SHARED.includes(kind)) && (ALWAYS_OURS.includes(kind) || this.#row(projectId, kind) === null),
        choosable: CHOSEN_KINDS.includes(kind),
        path: path.join(base, kind === 'team' && !inProject ? 'team' : this.#folderName(projectId, kind)),
        files: ours.length,
        bytes: ours.reduce((sum, file) => sum + (statSync(path.join(base, file), { throwIfNoEntry: false })?.size ?? 0), 0),
        others: others.slice(0, OTHERS_SHOWN).map((file) => file.replace(/\\/g, '/')),
      };
    });
    return { places, gitignore: this.#gitignoreLines(project), codex: { answer: this.codexAnswer(projectId), path: path.join(project, ...CODEX_FOLDER.split('/')) } };
  }

  /** Lines an earlier LUDYN added to .gitignore: the user's own file, so they are only told of. */
  #gitignoreLines(project: string): string[] {
    const file = path.join(project, '.gitignore');
    if (!existsSync(file)) return [];
    return readFileSync(file, 'utf8')
      .split(/\r?\n/)
      .map((line) => line.trim())
      .filter((line) => line === '/art-reference/' || /^\/.+\/\.obsidian\/$/.test(line) || /^\/.+\/(_縮圖|_thumbnails)\/$/.test(line));
  }

  /** The user leaves these where an earlier LUDYN put them. */
  keep(projectId: string, kinds: readonly PlaceKind[]): void {
    for (const kind of kinds) if (CHOSEN_KINDS.includes(kind) && this.inProject(projectId, kind)) this.#record(projectId, kind, true);
  }

  /**
   * The user's press: the files of these kinds go to the profile, or into the project. Every file is copied and read
   * back before the place changes, and only then the old ones go. A file that changed meanwhile, or that cannot be
   * removed, stays and is named; files LUDYN does not know are never touched.
   */
  move(projectId: string, kinds: readonly PlaceKind[], to: 'ludyn' | 'project'): MovedPlaces {
    const project = this.#o.folderOf(projectId);
    if (project === undefined || !existsSync(project)) throw conflict('project_missing', "The project's folder is not there.");
    if (to === 'project' && kinds.some((kind) => !CHOSEN_KINDS.includes(kind))) throw unprocessable('place_not_allowed', 'This is not kept in a project.');
    const going = [...new Set(kinds)].filter((kind) => KINDS.includes(kind)).flatMap((kind) => {
      const from = to === 'ludyn' ? project : this.#profileBase(projectId, kind);
      const there = to === 'ludyn' ? this.#profileBase(projectId, kind) : project;
      if (!ALWAYS_OURS.includes(kind) && this.inProject(projectId, kind) !== (to === 'ludyn')) return [];
      return [{ kind, from, there, files: this.#filesOf(projectId, kind, from).ours }];
    });
    // The team's data is written again by itself; an earlier copy is only removed.
    const copied = going.filter((one) => one.kind !== 'team');
    for (const { from, there, files } of copied) {
      for (const file of files) {
        const target = path.join(there, file);
        if (existsSync(target) && sha256(target) !== sha256(path.join(from, file))) throw new ApiError(409, 'place_taken', 'Another file of that name is already there.', { file: file.replace(/\\/g, '/') });
      }
    }
    const made: string[] = [];
    try {
      for (const { from, there, files } of copied) {
        for (const file of files) {
          const target = path.join(there, file);
          if (existsSync(target)) continue;
          mkdirSync(path.dirname(target), { recursive: true });
          copyFileSync(path.join(from, file), target);
          made.push(target);
          if (sha256(target) !== sha256(path.join(from, file))) throw new Error('not the same');
        }
      }
    } catch (error) {
      for (const file of made) rmSync(file, { force: true });
      throw conflict('place_not_moved', `The files could not be copied; everything is where it was. ${error instanceof Error ? error.message : ''}`);
    }
    for (const { kind, from, there } of going) {
      if (!ALWAYS_OURS.includes(kind)) this.#record(projectId, kind, to === 'project');
      if (kind === 'pictures') this.#rename(path.join(from, FOLDER_OF.pictures), path.join(there, FOLDER_OF.pictures));
    }
    if (going.some((one) => IN_LUDYN.includes(one.kind))) this.#shareInGit(projectId);
    this.onMoved(projectId, going.map((one) => one.kind));
    const left: string[] = [];
    let files = 0;
    for (const { kind, from, there, files: names } of going) {
      for (const file of names) {
        const old = path.join(from, file);
        try {
          if (kind !== 'team' && sha256(old) !== sha256(path.join(there, file))) throw new Error('changed meanwhile');
          chmodSync(old, 0o644);
          rmSync(old);
          files += 1;
          emptyUp(path.dirname(old), from);
        } catch {
          left.push(file.replace(/\\/g, '/'));
        }
      }
    }
    if (to === 'ludyn') this.#tidyExclude(project);
    return { files, left };
  }

  /** Pictures of drafts are kept with their whole path. */
  #rename(from: string, to: string): void {
    const rows = this.#db.prepare('SELECT rowid AS id, path FROM draft_pictures').all() as Array<{ id: number; path: string }>;
    for (const row of rows) if (path.dirname(row.path).toLowerCase() === from.toLowerCase()) this.#db.prepare('UPDATE draft_pictures SET path = ? WHERE rowid = ?').run(path.join(to, path.basename(row.path)), row.id);
  }

  /** The lines an earlier LUDYN wrote into .git/info/exclude go once their folder is gone. No other line is touched. */
  #tidyExclude(project: string): void {
    if (!existsSync(path.join(project, FOLDER_OF.inbox))) letInboxIntoGit(project);
    const file = path.join(project, '.git', 'info', 'exclude');
    if (!existsSync(file)) return;
    const before = readFileSync(file, 'utf8');
    const lines = before.split('\n');
    const gone = [PICTURES_FOLDER, '.ludyn'].filter((name) => !existsSync(path.join(project, name))).map((name) => `/${name}/`);
    const kept = lines.filter((line) => !gone.includes(line.trimEnd()));
    if (kept.length === lines.length) return;
    writeOver(file, kept.join('\n'));
  }

  /**
   * The project is removed from LUDYN. What the user made (the design doc, the pictures, the text) is not thrown away:
   * it goes into removed-projects\ in the profile, and the folder is named. Null when there was nothing.
   */
  setAside(projectId: string, name: string, now: Date = new Date()): string | null {
    const kinds = (['design-doc', 'gdd', 'game-text', 'art-reference', 'skills', 'inbox'] as const).filter((kind) => !this.inProject(projectId, kind));
    const there = kinds.map((kind) => path.join(this.#profileBase(projectId, kind), this.#folderName(projectId, kind))).filter((folder) => existsSync(folder) && walk(folder).length > 0);
    if (there.length === 0) return null;
    const clean = [...name.replace(/[<>:"/\\|?*\u0000-\u001f]/g, '_').replace(/[. ]+$/, '')].slice(0, 60).join('') || 'project';
    const day = now.toISOString().slice(0, 10);
    const parent = path.join(this.#o.home, 'removed-projects');
    let target = path.join(parent, `${clean} ${day}`);
    for (let n = 2; existsSync(target); n += 1) target = path.join(parent, `${clean} ${day} (${n})`);
    mkdirSync(target, { recursive: true });
    for (const folder of there) renameSync(folder, path.join(target, path.basename(folder)));
    return target;
  }
}

/** Every file under a folder, relative to it; links are neither followed nor listed. */
function walk(root: string, inside = ''): string[] {
  return readdirSync(path.join(root, inside), { withFileTypes: true }).flatMap((entry) => {
    const name = path.join(inside, entry.name);
    return entry.isDirectory() ? walk(root, name) : entry.isFile() ? [name] : [];
  });
}

/** Removes folders that are empty now, from `folder` up to, but not, `top`. */
function emptyUp(folder: string, top: string): void {
  for (let at = folder; path.relative(top, at) !== '' && !path.relative(top, at).startsWith('..'); at = path.dirname(at)) {
    try {
      rmdirSync(at);
    } catch {
      return;
    }
  }
}

/** The team's files are read only; Windows does not delete such a file. */
function writable(folder: string): void {
  if (!existsSync(folder)) return;
  for (const file of walk(folder)) chmodSync(path.join(folder, file), 0o644);
}

function writeOver(file: string, text: string): void {
  const beside = `${file}.ludyn`;
  // Written whole beside it first: git reads this file.
  writeFileSync(beside, text, 'utf8');
  renameSync(beside, file);
}
