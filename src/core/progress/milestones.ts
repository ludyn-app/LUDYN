import type { DatabaseSync } from 'node:sqlite';
import { randomUUID } from 'node:crypto';
import type { ProgressChapter, ProgressQuest, ProjectMilestone } from '../../shared/progress.ts';
import { notFound, unprocessable } from '../errors.ts';

// Milestones. The user decides the name and the scope; everything else is worked out: a chapter stands for every quest
// opened from it, now and later.

const NAME_MOST = 40;

export interface MilestoneInput {
  name?: unknown;
  chapterIds?: unknown;
  questIds?: unknown;
  /** Where it goes in the project's list, from 0. */
  position?: unknown;
}

/** Each milestone of the project in its order, with what is left of it. */
export function milestonesOf(db: DatabaseSync, projectId: string, chapters: readonly ProgressChapter[], counted: readonly ProgressQuest[]): ProjectMilestone[] {
  const rows = db.prepare('SELECT id, name FROM milestones WHERE project_id = ? ORDER BY position, created_at, id').all(projectId) as Array<{ id: string; name: string }>;
  const itemsOf = db.prepare('SELECT chapter_id, quest_id FROM milestone_items WHERE milestone_id = ?');
  return rows.map(({ id, name }) => {
    const items = itemsOf.all(id) as Array<{ chapter_id: string | null; quest_id: string | null }>;
    const questIds = items.flatMap((item) => item.quest_id ?? []);
    const picked = items.flatMap((item) => item.chapter_id ?? []);
    const within = chapters.filter((chapter) => picked.includes(chapter.chapterId));
    const scope = new Set([...questIds, ...within.flatMap((chapter) => chapter.quests.map((quest) => quest.questId))]);
    const quests = counted.filter((quest) => scope.has(quest.questId));
    const left = quests.filter((quest) => quest.standing !== 'accepted');
    const chaptersLeft = within.filter((chapter) => chapter.state !== 'deleted' && chapter.quests.length === 0 && chapter.dropped === 0 && !chapter.noQuestNeeded);
    // Dropped quests are out of the scope; when nothing else is in it, nothing was reached.
    const reached = quests.length > 0 && left.length === 0 && chaptersLeft.length === 0;
    return {
      id,
      name,
      chapterIds: picked,
      questIds,
      reachedAt: reached ? quests.map((quest) => quest.since).sort().at(-1)! : null,
      questsLeft: left.map((quest) => quest.questId),
      chaptersLeft: chaptersLeft.map((chapter) => chapter.chapterId),
    };
  });
}

export class Milestones {
  #db: DatabaseSync;
  #publish: (projectId: string) => void;
  #chapters: (projectId: string) => string[];

  constructor(options: { db: DatabaseSync; publish(projectId: string): void; chapters(projectId: string): string[] }) {
    this.#db = options.db;
    this.#publish = options.publish;
    this.#chapters = options.chapters;
  }

  create(projectId: string, input: MilestoneInput): { id: string } {
    const name = this.#name(input.name);
    const items = this.#items(projectId, input, []);
    const id = `mst_${randomUUID()}`;
    this.#all(() => {
      const { next } = this.#db.prepare('SELECT COALESCE(MAX(position) + 1, 0) AS next FROM milestones WHERE project_id = ?').get(projectId) as { next: number };
      this.#db.prepare('INSERT INTO milestones (id, project_id, name, position, created_at) VALUES (?, ?, ?, ?, ?)').run(id, projectId, name, next, new Date().toISOString());
      this.#keep(id, items);
    });
    this.#publish(projectId);
    return { id };
  }

  change(id: string, input: MilestoneInput): void {
    const projectId = this.#projectOf(id);
    const name = input.name === undefined ? null : this.#name(input.name);
    const now = this.#db.prepare('SELECT chapter_id FROM milestone_items WHERE milestone_id = ? AND chapter_id IS NOT NULL').all(id) as Array<{ chapter_id: string }>;
    // Both lists go together: the scope is one decision.
    const items = input.chapterIds === undefined && input.questIds === undefined ? null : this.#items(projectId, input, now.map((row) => row.chapter_id));
    const position = input.position;
    if (position !== undefined && (!Number.isInteger(position) || (position as number) < 0)) throw unprocessable('invalid_milestone', 'position is a whole number from 0.');
    this.#all(() => {
      if (name !== null) this.#db.prepare('UPDATE milestones SET name = ? WHERE id = ?').run(name, id);
      if (items !== null) {
        this.#db.prepare('DELETE FROM milestone_items WHERE milestone_id = ?').run(id);
        this.#keep(id, items);
      }
      if (position !== undefined) {
        const order = (this.#db.prepare('SELECT id FROM milestones WHERE project_id = ? ORDER BY position, created_at, id').all(projectId) as Array<{ id: string }>).map((row) => row.id).filter((one) => one !== id);
        order.splice(position as number, 0, id);
        for (const [at, one] of order.entries()) this.#db.prepare('UPDATE milestones SET position = ? WHERE id = ?').run(at, one);
      }
    });
    this.#publish(projectId);
  }

  remove(id: string): void {
    const projectId = this.#projectOf(id);
    this.#db.prepare('DELETE FROM milestones WHERE id = ?').run(id);
    this.#publish(projectId);
  }

  #projectOf(id: string): string {
    const row = this.#db.prepare('SELECT project_id FROM milestones WHERE id = ?').get(id) as { project_id: string } | undefined;
    if (!row) throw notFound('milestone_not_found', 'No such milestone.');
    return row.project_id;
  }

  #name(value: unknown): string {
    const name = typeof value === 'string' ? value.trim() : '';
    if (name === '' || [...name].length > NAME_MOST) throw unprocessable('invalid_milestone', `A milestone needs a name of 1 to ${NAME_MOST} characters.`);
    return name;
  }

  /** The scope: chapters of this project's doc (or ones it already had, deleted since) and quests of their own in it. */
  #items(projectId: string, input: MilestoneInput, had: string[]): { chapterIds: string[]; questIds: string[] } {
    const list = (value: unknown): string[] => {
      if (value === undefined) return [];
      if (!Array.isArray(value) || value.some((one) => typeof one !== 'string')) throw unprocessable('invalid_milestone', 'chapterIds and questIds are lists of ids.');
      return [...new Set(value as string[])];
    };
    const chapterIds = list(input.chapterIds);
    const questIds = list(input.questIds);
    if (chapterIds.length + questIds.length === 0) throw unprocessable('invalid_milestone', 'Pick at least one chapter or quest.');
    const known = new Set([...this.#chapters(projectId), ...had]);
    const isQuest = this.#db.prepare('SELECT 1 FROM quests WHERE id = ? AND project_id = ? AND parent_id IS NULL');
    if (chapterIds.some((id) => !known.has(id)) || questIds.some((id) => !isQuest.get(id, projectId))) throw unprocessable('invalid_milestone', 'A chapter or quest is not in this project.');
    return { chapterIds, questIds };
  }

  #keep(id: string, items: { chapterIds: string[]; questIds: string[] }): void {
    const insert = this.#db.prepare('INSERT INTO milestone_items (milestone_id, chapter_id, quest_id) VALUES (?, ?, ?)');
    for (const chapterId of items.chapterIds) insert.run(id, chapterId, null);
    for (const questId of items.questIds) insert.run(id, null, questId);
  }

  #all(work: () => void): void {
    this.#db.exec('BEGIN');
    try {
      work();
      this.#db.exec('COMMIT');
    } catch (error) {
      this.#db.exec('ROLLBACK');
      throw error;
    }
  }
}
