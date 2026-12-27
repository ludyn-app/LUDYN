import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, rmdirSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import type { DatabaseSync } from 'node:sqlite';
import type { CliId } from '../../shared/api-types.ts';
import { AGY_HOOKS_FILE, agyHooksJson } from '../adapters/agy-hooks.ts';
import { AGY_MCP_FILE, agyMcpJson } from '../adapters/agy-tools-relay.ts';
import type { DiffLine } from '../design/store.ts';
import { changesBetween, readable } from './readable.ts';
import { CODEX_HOOKS_FILE, codexHooksJson } from '../adapters/codex-hooks.ts';
import { notFound, unprocessable } from '../errors.ts';
import type { EventHub } from '../events.ts';

// LUDYN's files in a user's project.
// - Asked once per project and CLI, the first time a member of that CLI is shown there; "not now" is kept too. After a
//   yes it is asked again when LUDYN would write other contents, with what changes.
// - The card lists each file with its whole content, what it makes possible, that it goes into .git/info/exclude
//   (itself a file in the user's repo), and how to remove it.
// - A file already there that LUDYN did not write is never touched or merged; that feature is then unavailable.
// - What LUDYN wrote is recorded with its sha256, in LUDYN's own database (not in the project). Removing deletes only
//   files whose content still has that sha256, and only the exclude lines LUDYN marked.

export interface PlannedFile {
  /** Relative to the project folder, with forward slashes. */
  path: string;
  content: string;
  /** What the file makes possible (a message key on the card). */
  purpose: string;
}

export interface ProjectFilesState {
  cli: CliId;
  /** Null: not asked yet. */
  answer: 'yes' | 'no' | null;
  /** Whether the project is a git repository (then the exclude lines are written). */
  git: boolean;
  /**
   * 'outdated': as LUDYN wrote it, but this LUDYN would write something else. It stays until the user asks for the new
   * one. 'new': the user agreed, but to files this one was not among (or it was someone else's then). `program`: the
   * content with its encoded programs readable; `changes`: for an outdated one, what would change, readable too.
   */
  files: Array<PlannedFile & { state: 'absent' | 'new' | 'ours' | 'outdated' | 'changed' | 'not-ours'; program: string; changes?: DiffLine[] }>;
  /** The user agreed to other contents than these, and was not asked about these yet. */
  asksAgain: boolean;
  /** Codex runs a project hook only after the user reviews it in /hooks. */
  needsReview: boolean;
}

/** The marker around LUDYN's lines in .git/info/exclude; only lines between them are ever removed. */
const EXCLUDE_START = '# LUDYN: files LUDYN put in this project (remove them in LUDYN, project settings)';
const EXCLUDE_END = '# LUDYN: end';
/** The marked lines of shareLudyn. */
const LETS_IN = (line: string) => line.startsWith('!') || line === '/.ludyn/*';

const sha256 = (content: string | Buffer) => createHash('sha256').update(content).digest('hex');

/** The files each CLI would get; Claude Code needs none. `seats`: where agy's seats are, null in LUDYN's usual profile. */
export function plannedFiles(cli: CliId, seats: string | null = null): PlannedFile[] {
  if (cli === 'codex') return [{ path: CODEX_HOOKS_FILE, content: codexHooksJson(), purpose: 'codex-hooks' }];
  if (cli === 'antigravity') {
    return [
      { path: AGY_MCP_FILE, content: agyMcpJson(seats), purpose: 'agy-tools' },
      { path: AGY_HOOKS_FILE, content: agyHooksJson(), purpose: 'agy-hooks' },
    ];
  }
  return [];
}

/** Which contents a question was about. */
const digestOf = (files: PlannedFile[]) => sha256(JSON.stringify(files.map((file) => [file.path, file.content])));

export class ProjectFiles {
  #db: DatabaseSync;
  #events: EventHub;
  #folderOf: (projectId: string) => string | undefined;
  #seats: string | null;
  /** Files went in or out of a project; set by core. */
  onChanged: (projectId: string, cli: CliId) => void = () => {};

  constructor(db: DatabaseSync, events: EventHub, folderOf: (projectId: string) => string | undefined, seats: string | null = null) {
    this.#seats = seats;
    this.#db = db;
    this.#events = events;
    this.#folderOf = folderOf;
  }

  #folder(projectId: string): string {
    const folder = this.#folderOf(projectId);
    if (!folder) throw notFound('project_not_found', 'No project has this ID.');
    return folder;
  }

  #recorded(projectId: string, file: string): string | undefined {
    return (this.#db.prepare('SELECT sha256 FROM project_files WHERE project_id = ? AND path = ?').get(projectId, file) as { sha256: string } | undefined)?.sha256;
  }

  /** The exclude file of the repository (also for a worktree, where .git is a file), or null outside git. */
  #excludeFile(folder: string): string | null {
    try {
      const relative = execFileSync('git', ['rev-parse', '--git-path', 'info/exclude'], { cwd: folder, encoding: 'utf8', windowsHide: true, stdio: ['ignore', 'pipe', 'ignore'] }).trim();
      return relative === '' ? null : path.resolve(folder, relative);
    } catch {
      return null;
    }
  }

  state(projectId: string, cli: CliId): ProjectFilesState {
    const folder = this.#folder(projectId);
    const row = this.#db.prepare('SELECT answer, asked_digest FROM project_file_consents WHERE project_id = ? AND cli = ?').get(projectId, cli) as { answer: 'yes' | 'no'; asked_digest: string } | undefined;
    const planned = plannedFiles(cli, this.#seats);
    const files = planned.map((plan) => {
      const file = { ...plan, program: readable(plan.content) };
      const full = path.join(folder, file.path);
      const recorded = this.#recorded(projectId, file.path);
      if (!existsSync(full)) return { ...file, state: row?.answer === 'yes' && !recorded ? ('new' as const) : ('absent' as const) };
      if (!recorded) return { ...file, state: 'not-ours' as const };
      const there = readFileSync(full);
      if (sha256(there) !== recorded) return { ...file, state: 'changed' as const };
      if (recorded === sha256(file.content)) return { ...file, state: 'ours' as const };
      return { ...file, state: 'outdated' as const, changes: changesBetween(there.toString('utf8'), file.content) };
    });
    const asksAgain = row?.answer === 'yes' && row.asked_digest !== digestOf(planned) && files.some((file) => file.state === 'outdated' || file.state === 'new');
    return { cli, answer: row?.answer ?? null, git: this.#excludeFile(folder) !== null, files, asksAgain, needsReview: cli === 'codex' };
  }

  /**
   * The file that gives agy LUDYN's tools (looked at for every member shown, so without git or the contents' comparison):
   * since when it is there as LUDYN wrote it, 'unasked', or null when it is not there.
   */
  toolsFile(projectId: string): { since: number } | 'unasked' | null {
    const folder = this.#folderOf(projectId);
    if (!folder) return null;
    const row = this.#db.prepare('SELECT sha256, written_at FROM project_files WHERE project_id = ? AND path = ?').get(projectId, AGY_MCP_FILE) as { sha256: string; written_at: string } | undefined;
    if (!row) return this.#db.prepare("SELECT 1 FROM project_file_consents WHERE project_id = ? AND cli = 'antigravity'").get(projectId) ? null : 'unasked';
    try {
      return sha256(readFileSync(path.join(folder, AGY_MCP_FILE))) === row.sha256 ? { since: Date.parse(row.written_at) } : null;
    } catch {
      return null;
    }
  }

  /**
   * The user's answer, on the card or the settings' update button. Yes: each file not there is written and recorded, and
   * one that is still as an earlier LUDYN wrote it is replaced; any other file already there is left alone.
   * 'keep', when asked again about new contents: what the user agreed to stays as it is, and these are not asked again.
   */
  answer(projectId: string, cli: CliId, answer: 'yes' | 'no' | 'keep'): ProjectFilesState {
    const folder = this.#folder(projectId);
    const planned = plannedFiles(cli, this.#seats);
    if (planned.length === 0) throw unprocessable('no_project_files', 'This CLI needs no files in the project.');
    const before = this.state(projectId, cli);
    if (answer === 'keep' && before.answer !== 'yes') throw unprocessable('invalid_answer', 'There is nothing to keep: the user has not agreed to any files yet.');
    const outdated = new Set(before.files.filter((file) => file.state === 'outdated').map((file) => file.path));
    const now = new Date().toISOString();
    this.#db
      .prepare('INSERT INTO project_file_consents (project_id, cli, answer, answered_at, asked_digest) VALUES (?, ?, ?, ?, ?) ON CONFLICT (project_id, cli) DO UPDATE SET answer = excluded.answer, answered_at = excluded.answered_at, asked_digest = excluded.asked_digest')
      .run(projectId, cli, answer === 'no' ? 'no' : 'yes', now, digestOf(planned));
    if (answer === 'yes') {
      const written: string[] = [];
      for (const file of planned) {
        const full = path.join(folder, file.path);
        if (existsSync(full) && !outdated.has(file.path)) continue; // never overwritten, never merged
        const made = mkdirSync(path.dirname(full), { recursive: true }) !== undefined;
        writeFileSync(full, file.content, 'utf8');
        this.#db
          .prepare('INSERT INTO project_files (project_id, cli, path, sha256, written_at, made_folder) VALUES (?, ?, ?, ?, ?, ?) ON CONFLICT (project_id, path) DO UPDATE SET sha256 = excluded.sha256, written_at = excluded.written_at, made_folder = max(made_folder, excluded.made_folder)')
          .run(projectId, cli, file.path, sha256(file.content), now, made ? 1 : 0);
        written.push(file.path);
      }
      if (written.length > 0) this.#exclude(folder, written);
    }
    this.#events.publish('project-files.changed', projectId, { projectId, cli });
    this.onChanged(projectId, cli);
    return this.state(projectId, cli);
  }

  /** One more path of LUDYN's in the marked lines: the folder Codex members read, once the user agreed (places.ts). */
  keepOut(projectId: string, line: string): void {
    this.#exclude(this.#folder(projectId), [line]);
  }

  letIn(projectId: string, line: string): void {
    const exclude = this.#excludeFile(this.#folder(projectId));
    if (exclude) this.#leaveOut(exclude, new Set([line]));
  }

  /**
   * An earlier LUDYN left all of .ludyn out of git with a line of its own that has no mark. That line is not touched:
   * marked lines after it let git see these folders again and nothing else of .ludyn. No such line, or no folders: none.
   */
  shareLudyn(projectId: string, folders: string[]): void {
    const exclude = this.#excludeFile(this.#folder(projectId));
    if (!exclude || !existsSync(exclude)) return;
    const before = readFileSync(exclude, 'utf8');
    const kept = this.#ourLines(before).filter((line) => !LETS_IN(line));
    const leftOut = this.#withoutOurLines(before).split(/\r?\n/).some((line) => line.trim() === '/.ludyn/');
    const lets = leftOut && folders.length > 0 ? ['!/.ludyn/', '/.ludyn/*', ...folders.map((folder) => `!/${folder}/`)] : [];
    if (lets.length === 0 && kept.length === this.#ourLines(before).length) return;
    this.#writeOurs(exclude, before, [...kept, ...lets]);
  }

  /** The file with these as LUDYN's marked lines, at its end; without any, the marks go too. */
  #writeOurs(exclude: string, before: string, ours: string[]): void {
    const base = this.#withoutOurLines(before).replace(/\s*$/, '');
    writeFileSync(exclude, ours.length > 0 ? `${base}${base === '' ? '' : '\n'}${EXCLUDE_START}\n${ours.join('\n')}\n${EXCLUDE_END}\n` : base === '' ? '' : `${base}\n`, 'utf8');
  }

  /** Takes these paths out of the marked lines, and the marks with the last one. */
  #leaveOut(exclude: string, gone: ReadonlySet<string>): void {
    if (!existsSync(exclude)) return;
    const current = readFileSync(exclude, 'utf8');
    this.#writeOurs(exclude, current, this.#ourLines(current).filter((line) => !gone.has(line.replace(/^\//, ''))));
  }

  #exclude(folder: string, files: string[]): void {
    const exclude = this.#excludeFile(folder);
    if (!exclude) return;
    const current = existsSync(exclude) ? readFileSync(exclude, 'utf8') : '';
    // What leaves out stands before what lets in: git goes by the last line that fits.
    const ours = this.#ourLines(current);
    const all = [...new Set([...ours.filter((line) => !LETS_IN(line)), ...files.map((file) => `/${file}`), ...ours.filter(LETS_IN)])];
    mkdirSync(path.dirname(exclude), { recursive: true });
    this.#writeOurs(exclude, current, all);
  }

  #ourLines(text: string): string[] {
    const start = text.indexOf(EXCLUDE_START);
    const end = text.indexOf(EXCLUDE_END);
    if (start < 0 || end < start) return [];
    return text
      .slice(start + EXCLUDE_START.length, end)
      .split(/\r?\n/)
      .map((line) => line.trim())
      .filter(Boolean);
  }

  #withoutOurLines(text: string): string {
    const start = text.indexOf(EXCLUDE_START);
    const end = text.indexOf(EXCLUDE_END);
    if (start < 0 || end < start) return text;
    return text.slice(0, start) + text.slice(end + EXCLUDE_END.length).replace(/^\r?\n/, '');
  }

  /**
   * Removes LUDYN's files for this CLI: only those whose content still has the recorded sha256; a changed one is left
   * and reported. LUDYN's exclude lines go; the answer is forgotten, so the card can ask again.
   */
  remove(projectId: string, cli: CliId): { removed: string[]; left: string[] } {
    const folder = this.#folder(projectId);
    const rows = this.#db.prepare('SELECT path, sha256, made_folder FROM project_files WHERE project_id = ? AND cli = ?').all(projectId, cli) as Array<{ path: string; sha256: string; made_folder: number }>;
    const removed: string[] = [];
    const left: string[] = [];
    for (const row of rows) {
      const full = path.join(folder, row.path);
      if (existsSync(full) && sha256(readFileSync(full)) !== row.sha256) {
        left.push(row.path);
        continue;
      }
      rmSync(full, { force: true });
      removed.push(row.path);
    }
    for (const row of rows.filter((one) => one.made_folder === 1)) {
      try {
        rmdirSync(path.join(folder, path.dirname(row.path))); // Only an empty folder goes this way.
      } catch {
        // Something else is in it, or it is gone already.
      }
    }
    this.#db.prepare('DELETE FROM project_files WHERE project_id = ? AND cli = ?').run(projectId, cli);
    this.#db.prepare('DELETE FROM project_file_consents WHERE project_id = ? AND cli = ?').run(projectId, cli);
    const exclude = this.#excludeFile(folder);
    // LUDYN's marked lines for this CLI's files all go, also for a file left because the user changed it: it is theirs
    // now, and git should see it again.
    if (exclude) this.#leaveOut(exclude, new Set(rows.map((row) => row.path)));
    this.#events.publish('project-files.changed', projectId, { projectId, cli });
    this.onChanged(projectId, cli);
    return { removed, left };
  }
}
