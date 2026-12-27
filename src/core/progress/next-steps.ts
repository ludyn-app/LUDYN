import type { DatabaseSync } from 'node:sqlite';
import { NEXT_RULES, SKIPPABLE_RULES, type NextRule, type NextStep, type NextSteps, type NextTarget, type ProgressQuest, type ProjectProgress } from '../../shared/progress.ts';
import { notFound, unprocessable } from '../errors.ts';

// What to do next. Plain rules, no AI: each is a condition that holds while something is not done yet, so a step that
// was done is gone by itself. The order of the rules is the order of the list.

/** How long git may take before its step is left out this time. */
const GIT_WAIT_MS = 3000;

export interface NextStepsOptions {
  db: DatabaseSync;
  progress(projectId: string): ProjectProgress;
  asking(projectId: string): Array<{ memberId: string; since: string; deskItemId: string | null }>;
  nameOf(memberId: string): string;
  /** Quests whose passage changed since the start and whose member was not told about it yet. */
  changed(projectId: string): Array<{ questId: string; questTitle: string; chapter: string; memberId: string }>;
  /** The user's own items on the work board that waited for something and may start now. */
  freed(projectId: string): Array<{ id: string; title: string; waitsOn: Array<{ title: string }> }>;
  store(projectId: string): { items: Array<{ id: string; state: string }> };
  /** Files not committed and when the last commit was made; null when the project has no repository. */
  git(projectId: string): Promise<{ changes: number; lastCommitAt: string | null } | null>;
  publish(projectId: string): void;
  /** The play window is on the user's screen: only then is playing there something to suggest. */
  playShown?(): boolean;
  clock?(): number;
  gitWaitMs?: number;
}

/** `of`: the quest or chapter it is about, to see whether the next milestone needs it. */
type Found = Omit<NextStep, 'rule' | 'skippable' | 'inNextMilestone'> & { of?: string };
/** Somebody stands still until these are dealt with: the longest first, milestone or not. */
const OLDEST_FIRST: readonly NextRule[] = ['desk_item', 'member_asks'];

export class NextStepList {
  #o: NextStepsOptions;

  constructor(options: NextStepsOptions) {
    this.#o = options;
  }

  async of(projectId: string): Promise<NextSteps> {
    const view = this.#o.progress(projectId);
    const skipped = this.#skipped(projectId);
    const git = await this.#git(projectId);
    const milestone = view.milestones.find((one) => one.reachedAt === null);
    const needed = new Set(milestone ? [...milestone.chapterIds, ...milestone.questsLeft] : []);
    const items = NEXT_RULES.filter((rule) => !skipped.includes(rule)).flatMap((rule) => {
      const found = this.#found(rule, projectId, view, git).map(({ of, ...one }): NextStep => ({ rule, ...one, inNextMilestone: of !== undefined && needed.has(of), skippable: SKIPPABLE_RULES.includes(rule) || rule === 'chapter_without_quest' }));
      return OLDEST_FIRST.includes(rule) ? found : [...found.filter((one) => one.inNextMilestone), ...found.filter((one) => !one.inNextMilestone)];
    });
    const chaptersWithoutWork = view.chapters.filter((chapter) => chapter.noQuestNeeded && chapter.quests.length === 0).map(({ chapterId, title }) => ({ chapterId, title }));
    return { items, skipped, chaptersWithoutWork, inProgress: view.counted.byStanding.in_progress };
  }

  /** A rule whose records cannot be read now (a broken file, git) lists nothing this time; the others still do. */
  #found(rule: NextRule, projectId: string, view: ProjectProgress, git: { changes: number; lastCommitAt: string | null } | null): Found[] {
    try {
      return this.#rule(rule, projectId, view, git);
    } catch {
      return [];
    }
  }

  #rule(rule: NextRule, projectId: string, view: ProjectProgress, git: { changes: number; lastCommitAt: string | null } | null): Found[] {
    const { db } = this.#o;
    const chapters = view.chapters.filter((chapter) => chapter.state !== 'deleted');
    const counted = [...new Map([...view.chapters.flatMap((chapter) => chapter.quests), ...view.unlinked].map((quest) => [quest.questId, quest])).values()];
    const allTaken = view.counted.total > 0 && view.counted.byStanding.accepted === view.counted.total;
    // A milestone was reached, or everything counted is taken in: time to build and to get the shop page ready.
    const afterwards = allTaken || view.milestones.some((one) => one.reachedAt !== null);
    // Nothing is said about a doc that cannot be read: what LUDYN kept of it may be behind.
    const docReads = view.docProblem === null;
    const any = (sql: string) => db.prepare(`SELECT 1 FROM ${sql} LIMIT 1`).get(projectId) !== undefined;
    const toDesk = (quest: ProgressQuest): NextTarget => ({ page: 'desk', itemId: quest.deskItemId });
    const toChapter = (chapterId: string | null): NextTarget => ({ page: 'planning', tab: 'doc', chapterId });

    switch (rule) {
      case 'desk_item':
        return view.stuck
          .filter((quest) => quest.standing === 'waits_for_you')
          .map((quest) => ({ variant: quest.waitsFor!, facts: { title: quest.title, name: quest.from?.name ?? '', at: quest.since }, target: toDesk(quest), of: quest.questId }));
      case 'member_asks': {
        const first = new Map<string, { since: string; deskItemId: string | null }>();
        for (const one of [...this.#o.asking(projectId)].sort((a, b) => a.since.localeCompare(b.since))) if (!first.has(one.memberId)) first.set(one.memberId, one);
        return [...first].map(([memberId, one]) => ({ variant: '', facts: { name: this.#o.nameOf(memberId), at: one.since }, target: { page: 'desk', itemId: one.deskItemId } }));
      }
      case 'open_design_doc':
        return view.hasDoc ? [] : [{ variant: '', facts: {}, target: toChapter(null) }];
      case 'write_first_chapter':
        return view.hasDoc && docReads && chapters.every((chapter) => chapter.state === 'not_written') ? [{ variant: '', facts: { title: chapters[0]?.title ?? '' }, target: toChapter(chapters[0]?.chapterId ?? null) }] : [];
      case 'set_art_style': {
        const written = chapters.filter((chapter) => chapter.state !== 'not_written').length;
        return written > 0 && docReads ? this.#artStyle(projectId, written) : [];
      }
      case 'invite_member':
        return any('members WHERE project_id = ?') ? [] : [{ variant: '', facts: {}, target: { page: 'invite' } }];
      case 'doc_changed':
        return docReads
          ? [...new Map(this.#o.changed(projectId).map((one) => [one.questId, one])).values()].map((one) => ({ variant: '', facts: { title: one.questTitle, chapter: one.chapter, name: this.#o.nameOf(one.memberId) }, target: { page: 'quests', questId: one.questId }, of: one.questId }))
          : [];
      case 'unclaimed_quest':
        return view.stuck
          .filter((quest) => quest.standing === 'unclaimed')
          .map((quest) => ({
            variant: quest.deskItemId ? 'left' : '',
            facts: { title: quest.title, name: quest.from?.name ?? '' },
            target: quest.deskItemId ? toDesk(quest) : { page: 'quests', questId: quest.questId },
            of: quest.questId,
          }));
      case 'work_freed':
        return this.#o.freed(projectId).map((one) => ({ variant: '', facts: { title: one.title, waited: one.waitsOn.map((each) => each.title).join(' / ') }, target: { page: 'progress', workId: one.id } }));
      case 'chapter_without_quest':
        return docReads ? this.#without(view).map((chapter) => ({ variant: '', facts: { chapter: chapter.title }, target: toChapter(chapter.chapterId), of: chapter.chapterId })) : [];
      case 'chapter_questions':
        return docReads
          ? this.#unsettled(view).map((chapter) => ({ variant: chapter.redraftWaiting ? 'redraft' : '', facts: { chapter: chapter.title, n: chapter.openItems }, target: toChapter(chapter.chapterId), of: chapter.chapterId }))
          : [];
      case 'chapter_not_ready':
        return docReads && this.#without(view).length === 0 && this.#unsettled(view).length === 0
          ? chapters.filter((chapter) => chapter.state === 'draft').map((chapter) => ({ variant: '', facts: { chapter: chapter.title }, target: toChapter(chapter.chapterId), of: chapter.chapterId }))
          : [];
      case 'try_the_game':
        return this.#o.playShown?.() !== false && view.counted.byStanding.accepted > 0 && !any('play_tabs WHERE project_id = ?') && !any('proof_slips WHERE project_id = ?')
          ? [{ variant: '', facts: { n: view.counted.byStanding.accepted }, target: { page: 'play' } }]
          : [];
      case 'build_game': {
        if (!afterwards) return [];
        const builds = db.prepare('SELECT id, name, running_since, last_ended_at, last_exit_code, last_success_at FROM run_sheet_entries WHERE project_id = ? AND is_build = 1 ORDER BY position').all(projectId) as Array<{ id: string; name: string; running_since: string | null; last_ended_at: string | null; last_exit_code: number | null; last_success_at: string | null }>;
        if (builds.length === 0) return [{ variant: 'no_command', facts: {}, target: { page: 'runSheet', entryId: null } }];
        if (builds.some((one) => one.running_since !== null)) return [];
        // Each milestone asks once: a build that ended well before the last one was reached was not of it.
        const reached = view.milestones.filter((one) => one.reachedAt !== null).sort((a, b) => b.reachedAt!.localeCompare(a.reachedAt!))[0];
        const good = builds.filter((one) => one.last_success_at !== null).sort((a, b) => b.last_success_at!.localeCompare(a.last_success_at!))[0];
        if (good && (!reached || good.last_success_at! >= reached.reachedAt!)) return [];
        // The one that ended last, with how; the first on the sheet when none was run yet.
        const last = builds.filter((one) => one.last_ended_at !== null).sort((a, b) => b.last_ended_at!.localeCompare(a.last_ended_at!))[0];
        const target = (entryId: string): NextTarget => ({ page: 'runSheet', entryId });
        if (last && last.last_exit_code === 0) return [{ variant: 'again', facts: { name: last.name, milestone: reached!.name, at: last.last_success_at! }, target: target(last.id) }];
        return last ? [{ variant: 'failed', facts: { name: last.name, code: last.last_exit_code!, at: last.last_ended_at! }, target: target(last.id) }] : [{ variant: '', facts: { name: builds[0]!.name }, target: target(builds[0]!.id) }];
      }
      case 'commit_work': {
        if (!git || git.changes === 0) return [];
        // Git keeps whole seconds: what was taken in within the commit's own second came before it.
        const since = git.lastCommitAt === null ? 0 : Date.parse(git.lastCommitAt) + 999;
        const taken = counted.filter((quest) => quest.standing === 'accepted' && Date.parse(quest.since) > since).length;
        return taken > 0 ? [{ variant: '', facts: { n: taken, files: git.changes }, target: { page: 'git' } }] : [];
      }
      case 'store_items': {
        if (!afterwards) return [];
        const asked = new Set((db.prepare("SELECT item_id FROM store_drafts WHERE project_id = ? AND state = 'asked'").all(projectId) as Array<{ item_id: string }>).map((row) => row.item_id));
        const left = this.#o.store(projectId).items.filter((item) => item.state !== 'done' && item.state !== 'tbc' && !asked.has(item.id)).length;
        return left > 0 ? [{ variant: allTaken ? '' : 'milestone', facts: { n: left }, target: { page: 'planning', tab: 'store' } }] : [];
      }
      case 'keep_lessons':
        // A style book taken in is on the Shelf too, and is not something learned.
        return allTaken && !any('lessons WHERE project_id = ? AND id NOT IN (SELECT lesson_id FROM style_books WHERE lesson_id IS NOT NULL)') ? [{ variant: '', facts: { n: view.counted.total }, target: { page: 'shelf' } }] : [];
    }
  }

  /** Chapters the user marked ready to build that no quest, and no note in a drawer, came from. */
  #without(view: ProjectProgress) {
    return view.chapters.filter((chapter) => chapter.state === 'ready' && chapter.quests.length === 0 && chapter.inDrawer === 0 && chapter.onBoard === 0 && chapter.dropped === 0 && !chapter.noQuestNeeded);
  }

  /** Chapters with questions not settled, or a redraft the user has not looked at. */
  #unsettled(view: ProjectProgress) {
    return view.chapters.filter((chapter) => chapter.state !== 'deleted' && (chapter.openItems > 0 || chapter.redraftWaiting));
  }

  /** The next part of setting the art style; nothing while a member is writing the style book. */
  #artStyle(projectId: string, chapters: number): Found[] {
    const { db } = this.#o;
    const boards = db.prepare('SELECT id, chosen FROM art_boards WHERE project_id = ? AND deleted_at IS NULL ORDER BY position').all(projectId) as Array<{ id: string; chosen: string | null }>;
    const versions = db
      .prepare(
        `SELECT v.state, b.board_id AS board, EXISTS (SELECT 1 FROM desk_items d WHERE d.quest_id = v.quest_id AND d.handled_at IS NULL) AS on_desk
         FROM style_book_versions v JOIN style_books b ON b.id = v.book_id JOIN art_boards a ON a.id = b.board_id WHERE a.project_id = ? AND a.deleted_at IS NULL`,
      )
      .all(projectId) as Array<{ state: string; board: string; on_desk: number }>;
    if (versions.some((one) => one.state === 'live')) return [];
    const step = (variant: string, boardId: string | null): Found[] => [{ variant, facts: { n: chapters }, target: { page: 'planning', tab: 'art', boardId } }];
    const draft = versions.find((one) => one.state === 'draft');
    // A draft on the desk is listed there already (desk_item).
    if (draft) return draft.on_desk === 1 ? [] : step('read_draft', draft.board);
    if (versions.some((one) => one.state === 'drafting' || one.state === 'sent_back')) return [];
    const chosen = boards.find((board) => board.chosen !== null);
    if (chosen) return step('style_book', chosen.id);
    return boards.length > 0 ? step('choose', boards[0]!.id) : step('open_board', null);
  }

  async #git(projectId: string): Promise<{ changes: number; lastCommitAt: string | null } | null> {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const late = new Promise<null>((resolve) => {
      timer = setTimeout(() => resolve(null), this.#o.gitWaitMs ?? GIT_WAIT_MS);
    });
    try {
      return await Promise.race([this.#o.git(projectId), late]);
    } catch {
      return null;
    } finally {
      clearTimeout(timer);
    }
  }

  // ---- "this game does not need it" ----------------------------------------------------------

  #skipped(projectId: string): NextRule[] {
    const rows = this.#o.db.prepare('SELECT rule FROM skipped_steps WHERE project_id = ? ORDER BY at, rule').all(projectId) as Array<{ rule: NextRule }>;
    return rows.map((row) => row.rule).filter((rule) => SKIPPABLE_RULES.includes(rule));
  }

  skip(projectId: string, rule: string): void {
    if (!(SKIPPABLE_RULES as readonly string[]).includes(rule)) throw unprocessable('step_not_skippable', 'This step cannot be put away.');
    this.#o.db.prepare('INSERT INTO skipped_steps (project_id, rule, at) VALUES (?, ?, ?) ON CONFLICT DO NOTHING').run(projectId, rule, new Date((this.#o.clock ?? Date.now)()).toISOString());
    this.#o.publish(projectId);
  }

  /** One chapter that needs no quest of its own, or needs one after all. */
  chapterWithoutWork(projectId: string, chapterId: string, without: boolean): void {
    const { db } = this.#o;
    if (!without) db.prepare('DELETE FROM chapters_without_work WHERE project_id = ? AND chapter_id = ?').run(projectId, chapterId);
    else {
      if (!this.#o.progress(projectId).chapters.some((chapter) => chapter.chapterId === chapterId && chapter.state !== 'deleted')) throw notFound('chapter_not_found', 'No such chapter.');
      db.prepare('INSERT INTO chapters_without_work (project_id, chapter_id, at) VALUES (?, ?, ?) ON CONFLICT DO NOTHING').run(projectId, chapterId, new Date((this.#o.clock ?? Date.now)()).toISOString());
    }
    this.#o.publish(projectId);
  }

  bringBack(projectId: string, rule: string): void {
    this.#o.db.prepare('DELETE FROM skipped_steps WHERE project_id = ? AND rule = ?').run(projectId, rule);
    this.#o.publish(projectId);
  }
}

