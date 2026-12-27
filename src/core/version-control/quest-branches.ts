import { existsSync } from 'node:fs';
import path from 'node:path';
import type { DatabaseSync } from 'node:sqlite';
import type { GitOutcome, OwnBranch, OwnBranchList } from '../../shared/api-types.ts';
import { ApiError, notFound } from '../errors.ts';
import { runGit, type GitResult } from '../people/git.ts';
import type { Origins } from './origins.ts';

// A quest on a branch of its own: its files are changed in another working folder (`git worktree`), beside the
// project's, and the main line is not touched. Only the user begins one, merges it and puts it away. Nothing here can
// lose work: no force anywhere, so git itself refuses to remove a folder with work not committed (and LUDYN asks itself
// first, whatever the user's settings), and a branch with commits not merged stays.

const conflict = (code: string, message: string, details?: Record<string, string | number>) => new ApiError(409, code, message, details);
const SECOND = 1000;
const LIMIT = { read: 15 * SECOND, change: 10 * 60 * SECOND };
const SLUG_LENGTH = 30;

interface Row {
  quest_id: string;
  project_id: string;
  branch: string;
  /** The worktree's own top folder. */
  worktree: string;
  /** Where in it the project is (a project may be a folder inside its repository). */
  inside: string;
  base: string;
}

export interface QuestBranchesOptions {
  db: DatabaseSync;
  folderOf(projectId: string): string;
  quest(questId: string): { id: string; projectId: string; title: string; holderMemberId: string | null; acceptedAt: string | null; droppedAt?: string | null; parentId: string | null };
  /** One change at a time in a project's git (VersionControl). */
  inTurn<T>(projectId: string, work: (folder: string) => Promise<T>): Promise<T>;
  /** The design doc's folder inside the project, or null. */
  designFolder(projectId: string): string | null;
  /** The quest shows something new. */
  changed(questId: string): void;
  /** Tells the member who holds the quest (a service member has no terminal: nobody is told). */
  tell(memberId: string, text: string): void;
  /** Whoever has the quest, or a part of it, is in the middle of a turn. */
  busy(questId: string): boolean;
  languageOf(memberId: string): 'zh-TW' | 'en';
}

const SAY = {
  'zh-TW': {
    begin: (branch: string, folder: string) => `（LUDYN）這件差事在自己的分支上做：分支 ${branch}，資料夾 ${folder}。這件差事的檔案只在那個資料夾裡改，做到一個段落就在那裡 commit；不要改專案資料夾裡的檔，不要合回主線，也不要 push。`,
    over: (title: string) => `（LUDYN）差事「${title}」不再用自己的分支；之後照常在專案資料夾裡做。`,
  },
  en: {
    begin: (branch: string, folder: string) => `(LUDYN) This quest has a branch of its own: branch ${branch}, folder ${folder}. Change this quest's files only in that folder and commit there as you finish each piece; do not change files in the project folder, do not merge into the main line and do not push.`,
    over: (title: string) => `(LUDYN) The quest "${title}" no longer has a branch of its own; work in the project folder as usual.`,
  },
};

const decode = (buffer: Buffer) => buffer.toString('utf8');
const said = (result: GitResult) => [decode(result.stdout), result.stderr].filter((part) => part.trim() !== '').join('\n').trim();
/** A few of them, for a sentence. */
const some = (files: string[]) => files.slice(0, 5).join(', ') + (files.length > 5 ? ' …' : '');
const names = (result: GitResult) => decode(result.stdout).split('\0').filter(Boolean);

/** A branch's own name: the title's plain letters and figures, and the end of the quest's ID so two never meet. */
export function branchSlug(title: string, questId: string): string {
  const plain = title.normalize('NFKD').toLowerCase().replace(/[^a-z0-9]+/g, '-').slice(0, SLUG_LENGTH).replace(/^-+|-+$/g, '');
  const tail = questId.slice(-5);
  return plain === '' ? tail : `${plain}-${tail}`;
}

export class QuestBranches {
  #options: QuestBranchesOptions;
  #db: DatabaseSync;
  /** A line's origin (自研點子 2.6): told which commits a merge brought in. */
  #origins: Origins | null = null;

  constructor(options: QuestBranchesOptions) {
    this.#options = options;
    this.#db = options.db;
  }

  useOrigins(origins: Origins): void {
    this.#origins = origins;
  }

  #row(questId: string): Row | undefined {
    return this.#db.prepare('SELECT * FROM quest_branches WHERE quest_id = ?').get(questId) as Row | undefined;
  }

  /** The branch a quest (or the quest it is a part of) is worked on, or undefined. */
  of(questId: string, parentId: string | null = null): { branch: string; folder: string } | undefined {
    const row = this.#row(questId) ?? (parentId ? this.#row(parentId) : undefined);
    return row ? { branch: row.branch, folder: path.join(row.worktree, row.inside) } : undefined;
  }

  /** The branch folders of a project's unfinished quests that are there on the disk. */
  foldersIn(projectId: string): Array<{ questId: string; folder: string }> {
    const rows = this.#db.prepare('SELECT b.* FROM quest_branches b JOIN quests q ON q.id = b.quest_id WHERE q.project_id = ? AND q.accepted_at IS NULL').all(projectId) as unknown as Row[];
    return rows.map((row) => ({ questId: row.quest_id, folder: path.join(row.worktree, row.inside) })).filter((one) => existsSync(one.folder));
  }

  /** The quest whose branch the quest in a member's hands is worked on: the quest itself, or the one it is a part of. */
  questOf(questId: string): string | null {
    const row = this.#db.prepare('SELECT b.quest_id AS id FROM quest_branches b JOIN quests q ON b.quest_id IN (q.id, q.parent_id) WHERE q.id = ? ORDER BY b.quest_id = q.id DESC LIMIT 1').get(questId) as { id: string } | undefined;
    return row?.id ?? null;
  }

  /** The folders of the unfinished quests in a member's hands: their CLI may work there too. */
  foldersOf(memberId: string): string[] {
    const rows = this.#db
      .prepare('SELECT b.* FROM quest_branches b JOIN quests q ON q.id = b.quest_id OR q.parent_id = b.quest_id WHERE q.holder_member_id = ? AND q.accepted_at IS NULL')
      .all(memberId) as unknown as Row[];
    return [...new Set(rows.map((row) => path.join(row.worktree, row.inside)))].filter((folder) => existsSync(folder));
  }

  /** What the receiver of a quest is told about its branch; '' when it has none. */
  words(questId: string, parentId: string | null, memberId: string): string {
    const branch = this.of(questId, parentId);
    return branch ? SAY[this.#options.languageOf(memberId)].begin(branch.branch, branch.folder) : '';
  }

  #git(folder: string, args: string[], timeoutMs = LIMIT.read): Promise<GitResult> {
    return runGit(folder, args, { profile: 'user', timeoutMs });
  }

  #read(folder: string, args: string[]): Promise<GitResult> {
    return this.#git(folder, ['--no-optional-locks', ...args]);
  }

  /** "在自己的分支上做". */
  async begin(questId: string): Promise<{ branch: string; folder: string; leftBehind: number }> {
    const quest = this.#options.quest(questId);
    if (quest.acceptedAt !== null || quest.parentId !== null) throw conflict('quest_not_for_branch', 'Only a quest that is not finished, and is not a part, can have a branch of its own.');
    const made = await this.#options.inTurn(quest.projectId, async (folder) => {
      if (this.#row(questId)) throw conflict('quest_has_branch', 'This quest already has a branch of its own.');
      const place = await this.#read(folder, ['rev-parse', '--show-toplevel', '--show-prefix']);
      if (place.code !== 0) throw conflict('git_not_a_repository', 'LUDYN found no git history in this folder. Run git init there first, then try again.');
      const [top, inside = ''] = decode(place.stdout).split('\n').map((line) => line.trim());
      const head = await this.#read(folder, ['symbolic-ref', '--short', '-q', 'HEAD']);
      const base = decode(head.stdout).trim();
      if (head.code !== 0 || base === '') throw conflict('quest_branch_detached', 'There is no branch to start from (detached HEAD).');
      if ((await this.#read(folder, ['rev-parse', '--verify', '-q', 'HEAD^{commit}'])).code !== 0) throw conflict('git_no_commit', 'This repository has no commit yet, so a branch has nothing to start from.');
      const slug = branchSlug(quest.title, questId);
      const branch = `quest/${slug}`;
      const worktree = path.join(path.dirname(path.resolve(top!)), `${path.basename(top!)}-quests`, slug);
      if (existsSync(worktree)) throw conflict('quest_folder_taken', `There is already a folder at ${worktree}.`, { folder: worktree });
      const dirty = names(await this.#read(folder, ['status', '--porcelain', '--no-renames', '-z', '--untracked-files=all'])).length;
      const added = await this.#git(folder, ['worktree', 'add', '-b', branch, worktree, 'HEAD'], LIMIT.change);
      if (added.code !== 0) throw conflict('git_failed', said(added), { output: said(added) });
      this.#db
        .prepare('INSERT INTO quest_branches (quest_id, project_id, branch, worktree, inside, base, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)')
        .run(questId, quest.projectId, branch, worktree, inside, base, new Date().toISOString());
      return { branch, folder: path.join(worktree, inside), leftBehind: dirty };
    });
    // Whoever holds it now; one who gets it later is told with the quest.
    const holder = this.#options.quest(questId).holderMemberId;
    if (holder) this.#options.tell(holder, this.words(questId, null, holder));
    this.#options.changed(questId);
    return made;
  }

  async list(projectId: string): Promise<OwnBranchList> {
    const rows = this.#db.prepare('SELECT * FROM quest_branches WHERE project_id = ? ORDER BY created_at').all(projectId) as unknown as Row[];
    return { items: await Promise.all(rows.map((row) => this.#present(row))) };
  }

  async #present(row: Row): Promise<OwnBranch> {
    const folder = this.#options.folderOf(row.project_id);
    const quest = this.#options.quest(row.quest_id);
    const common = { questId: row.quest_id, title: quest.title, ...(quest.droppedAt ? { dropped: true as const } : {}), branch: row.branch, base: row.base, folder: path.join(row.worktree, row.inside) };
    const count = await this.#read(folder, ['rev-list', '--count', `refs/heads/${row.base}..refs/heads/${row.branch}`]);
    const ahead = count.code === 0 ? Number(decode(count.stdout).trim()) || 0 : 0;
    const start = await this.#read(folder, ['merge-base', `refs/heads/${row.base}`, `refs/heads/${row.branch}`]);
    if (!existsSync(row.worktree) || start.code !== 0) return { ...common, missing: true, files: [], designFiles: [], ahead, uncommitted: 0 };
    const [against, untracked, dirty] = await Promise.all([
      this.#read(row.worktree, ['diff', '--name-only', '--no-renames', '-z', decode(start.stdout).trim()]),
      this.#read(row.worktree, ['ls-files', '--others', '--exclude-standard', '-z']),
      this.#read(row.worktree, ['status', '--porcelain', '--no-renames', '-z', '--untracked-files=all']),
    ]);
    const files = [...new Set([...names(against), ...names(untracked)])].sort();
    const design = this.#options.designFolder(row.project_id);
    const inDesign = design === null ? null : `${row.inside}${design.split(path.sep).join('/')}/`.toLowerCase();
    return { ...common, missing: false, files, designFiles: inDesign === null ? [] : files.filter((file) => file.toLowerCase().startsWith(inDesign)), ahead, uncommitted: names(dirty).length };
  }

  #require(questId: string): Row {
    const row = this.#row(questId);
    if (!row) throw notFound('quest_branch_not_found', 'This quest has no branch of its own.');
    return row;
  }

  /** "合回主線": into the branch it started from, which has to be the one the project is on. A conflict is the Git page's. */
  merge(questId: string): Promise<GitOutcome> {
    const row = this.#require(questId);
    return this.#options.inTurn(row.project_id, async (folder) => {
      const head = decode((await this.#read(folder, ['symbolic-ref', '--short', '-q', 'HEAD'])).stdout).trim();
      if (head !== row.base) throw conflict('git_not_on_base', `The project is on another branch; switch to ${row.base} first.`, { base: row.base });
      const coming = (await this.#origins?.beforeMerge(folder, row.base, row.branch)) ?? [];
      const result = await this.#git(folder, ['merge', '--no-ff', '--no-edit', `refs/heads/${row.branch}`], LIMIT.change);
      if (result.code === 0) await this.#origins?.merged(row.project_id, folder, row.quest_id, row.branch, coming).catch(() => {});
      return { ok: result.code === 0, output: said(result), ...(result.outputHeld ? { outputHeld: true as const } : {}) };
    });
  }

  /** Whether git still knows the folder as one of this repository's; null when it cannot be told. */
  async #registered(folder: string, worktree: string): Promise<boolean | null> {
    const list = await this.#read(folder, ['worktree', 'list', '--porcelain', '-z']);
    if (list.code !== 0) return null;
    const same = (one: string) => path.resolve(one).toLowerCase();
    return names(list).some((field) => field.startsWith('worktree ') && same(field.slice(9)) === same(worktree));
  }

  /**
   * Why this folder must not be deleted, or null when everything in it is safe in commits of its branch. Anything that
   * is not certain is a reason. The user's own git settings (status.showUntrackedFiles=no, say) do not count here.
   */
  async #notSafe(row: Row): Promise<ApiError | null> {
    const head = await this.#read(row.worktree, ['symbolic-ref', '-q', 'HEAD']);
    if (head.code !== 0 || decode(head.stdout).trim() !== `refs/heads/${row.branch}`) return conflict('quest_branch_moved', 'The folder is no longer on its own branch.', { branch: row.branch });
    const status = await this.#read(row.worktree, ['-c', 'core.fsmonitor=false', '-c', 'core.untrackedCache=false', 'status', '--porcelain', '-z', '--no-renames', '--untracked-files=all', '--ignore-submodules=none', '--ignored=matching']);
    if (status.code !== 0) return conflict('quest_folder_unsure', 'git could not say what is in the folder.', { output: said(status) });
    const entries = names(status);
    const ignored = entries.filter((entry) => entry.startsWith('!! ')).map((entry) => entry.slice(3));
    const work = entries.filter((entry) => !entry.startsWith('!! ')).map((entry) => entry.slice(3));
    if (work.length > 0) return conflict('quest_folder_not_committed', 'Some files in the folder are not committed.', { n: work.length, files: some(work) });
    if (ignored.length > 0) return conflict('quest_folder_ignored', 'The folder holds files git does not keep.', { n: ignored.length, files: some(ignored) });
    // Files git was told not to look at (assume-unchanged, skip-worktree): changes in them do not show above.
    const marked = await this.#read(row.worktree, ['ls-files', '-v', '-z']);
    if (marked.code !== 0) return conflict('quest_folder_unsure', 'git could not say what is in the folder.', { output: said(marked) });
    const hidden = names(marked).filter((entry) => /^[a-z]/.test(entry) || (entry.startsWith('S ') && existsSync(path.join(row.worktree, entry.slice(2))))).map((entry) => entry.slice(2));
    if (hidden.length > 0) return conflict('quest_folder_unsure', 'git was told not to look at some files.', { output: some(hidden) });
    return null;
  }

  /**
   * "收掉": the folder is deleted only when nothing in it could be lost; otherwise the reason is thrown and nothing changes.
   * The branch goes only when all of it is merged.
   */
  async remove(questId: string): Promise<GitOutcome> {
    const row = this.#require(questId);
    const done = await this.#options.inTurn(row.project_id, async (folder) => {
      if (this.#options.busy(questId)) throw conflict('quest_branch_busy', 'The member who has this quest is in the middle of a turn.');
      if (existsSync(row.worktree)) {
        const registered = await this.#registered(folder, row.worktree);
        // Left by a removal that stopped half-way (a file was in use): no longer git's, so not LUDYN's to delete either.
        if (registered !== true) throw conflict('quest_folder_left', 'git no longer knows this folder.', { folder: row.worktree });
        const reason = await this.#notSafe(row);
        if (reason) throw reason;
        const gone = await this.#git(folder, ['-c', 'status.showUntrackedFiles=all', 'worktree', 'remove', row.worktree], LIMIT.change);
        if (gone.code !== 0) return { ok: false, output: said(gone) };
      } else {
        // Only this one is forgotten by git: pruning would also forget those on a drive that is not plugged in.
        await this.#git(folder, ['worktree', 'remove', row.worktree]);
      }
      const merged = await this.#read(folder, ['merge-base', '--is-ancestor', `refs/heads/${row.branch}`, `refs/heads/${row.base}`]);
      const deleted = merged.code === 0 ? await this.#git(folder, ['branch', '-d', row.branch]) : null;
      this.#db.prepare('DELETE FROM quest_branches WHERE quest_id = ?').run(questId);
      return { ok: true, output: deleted ? said(deleted) : '' };
    });
    if (done.ok) this.#over(questId);
    return done;
  }

  /** Off LUDYN's list only: the folder and the branch stay where they are. */
  forget(questId: string): void {
    this.#require(questId);
    this.#db.prepare('DELETE FROM quest_branches WHERE quest_id = ?').run(questId);
    this.#over(questId);
  }

  #over(questId: string): void {
    const quest = this.#options.quest(questId);
    if (quest.holderMemberId && quest.acceptedAt === null) this.#options.tell(quest.holderMemberId, SAY[this.#options.languageOf(quest.holderMemberId)].over(quest.title));
    this.#options.changed(questId);
  }
}
