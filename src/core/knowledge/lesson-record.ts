import type { DatabaseSync } from 'node:sqlite';

// The record of each time a lesson was put in front of a member, and what came of it. What came of a quest is read
// from the quest as it stands: its whole quest accepted, or sent back and not accepted since; neither is "not over
// yet".

// 'blame': the boss, sending a quest back, said this lesson did it. A row of its own, member 'boss', so it is kept with
// the lesson's other rows when the project is archived.
export type UseWay = 'rule' | 'catalog' | 'search' | 'warning' | 'pull' | 'report' | 'blame';
export type UseReport = 'followed' | 'deviated' | 'unused' | 'none';
/**
 * A warning before a command (way 'warning'): 'held' while LUDYN waits to see what the member does after the hold, then
 * what it did: sent the same command again, sent another, or nothing within HOLD_MINUTES. A note (not held) has none.
 */
export type WarningReport = 'held' | 'resent' | 'changed' | 'dropped';
export const USE_WAYS: readonly UseWay[] = ['rule', 'catalog', 'search', 'warning', 'pull', 'report', 'blame'];
/** A quest the boss said a lesson did it in counts this many times among those it was followed in (twice). */
export const BLAME_WEIGHT = 2;

/** How much the result score moves a lesson's place in the catalog and the rules (30%). */
export const CATALOG_SHARE = 0.3;
/** Followed this many times, accepted never: the desk asks the user to look. */
export const FLOPPED_AFTER = 4;

export interface LessonResult {
  /** Quests that are over in which a member said it followed the lesson. */
  followed: number;
  /** Of those, the ones accepted. */
  accepted: number;
  /** (accepted + 1) / (followed + 2): 0.5 when never followed. */
  score: number;
}

export interface UseRow {
  id: number;
  memberId: string;
  questId: string | null;
  questTitle: string;
  way: UseWay;
  report: UseReport | WarningReport | null;
  reason: string;
  at: string;
  /** What came of the quest: accepted, sent back (with the boss's reason), or not over yet. */
  outcome: 'accepted' | 'sent-back' | 'open' | null;
  outcomeReason: string;
}

// The whole quest a row's quest belongs to, and how it stands. One the user decided not to do says nothing of a lesson. A row brought back with an archived project keeps how
// its quest stood when the project was archived (kept_*; the quest itself is gone): that is read instead.
const OUTCOME = `
  CASE WHEN u.kept_outcome IS NOT NULL THEN u.kept_outcome
       WHEN whole.id IS NULL THEN NULL
       WHEN whole.dropped_at IS NOT NULL THEN NULL
       WHEN whole.accepted_at IS NOT NULL THEN 'accepted'
       WHEN EXISTS (SELECT 1 FROM stamps s WHERE s.quest_id = whole.id AND s.kind = 'sent-back') THEN 'sent-back'
       ELSE 'open' END`;
const WHOLE = 'LEFT JOIN quests q ON q.id = u.quest_id LEFT JOIN quests whole ON whole.id = COALESCE(q.parent_id, q.id)';

export class LessonRecord {
  #db: DatabaseSync;
  #now: () => string;

  constructor(db: DatabaseSync, now: () => string = () => new Date().toISOString()) {
    this.#db = db;
    this.#now = now;
  }

  /**
   * A lesson was put in front of a member (every way but report). Kept once per member, quest and way: a member started
   * again on the same quest is shown the same lessons, and that is not another time.
   */
  seen(projectId: string, memberId: string, questId: string | null, way: Exclude<UseWay, 'report' | 'blame'>, lessonIds: readonly string[]): void {
    const exists = this.#db.prepare('SELECT 1 FROM lesson_uses WHERE lesson_id = ? AND member_id = ? AND quest_id IS ? AND way = ? LIMIT 1');
    const add = this.#db.prepare('INSERT INTO lesson_uses (project_id, lesson_id, member_id, quest_id, way, at) VALUES (?, ?, ?, ?, ?, ?)');
    const at = this.#now();
    for (const lessonId of new Set(lessonIds)) if (!exists.get(lessonId, memberId, questId, way)) add.run(projectId, lessonId, memberId, questId, way, at);
  }

  /**
   * What a member said about lessons when turning a quest in. Every lesson it pulled in full in this quest, and every
   * rule it was given in full, is expected; one it said nothing about gets a row of its own saying so. Returns the refs
   * of those, for the reminder. A lesson reported that was not pulled or ruled in this quest, or that the member wrote
   * itself, is skipped; `isLesson` says whether a lesson is one that may be scored by this member.
   */
  report(projectId: string, memberId: string, questId: string, entries: unknown, isLesson: (lessonId: string) => boolean): string[] {
    // Only lessons put in front of this member in full in this quest (pulled, or in the rules at start) are taken, and
    // never one the member wrote: anything else said about is dropped, so no score is made up.
    const expected = (this.#db.prepare("SELECT DISTINCT lesson_id FROM lesson_uses WHERE member_id = ? AND quest_id = ? AND way IN ('pull', 'rule') ORDER BY lesson_id").all(memberId, questId) as Array<{ lesson_id: string }>)
      .map((row) => row.lesson_id)
      .filter((lessonId) => isLesson(lessonId));
    const said = new Map<string, { report: Exclude<UseReport, 'none'>; reason: string }>();
    for (const entry of Array.isArray(entries) ? (entries as Array<Record<string, unknown>>) : []) {
      if (!entry || typeof entry !== 'object') continue;
      const ref = typeof entry['ref'] === 'string' ? entry['ref'].trim() : '';
      const id = ref.startsWith('lesson:') ? ref.slice(7) : ref;
      const outcome = entry['outcome'];
      if (id === '' || (outcome !== 'followed' && outcome !== 'deviated' && outcome !== 'unused') || !expected.includes(id)) continue;
      said.set(id, { report: outcome, reason: outcome === 'deviated' && typeof entry['note'] === 'string' ? entry['note'].slice(0, 2000) : '' });
    }
    const add = this.#db.prepare("INSERT INTO lesson_uses (project_id, lesson_id, member_id, quest_id, way, report, reason, at) VALUES (?, ?, ?, ?, 'report', ?, ?, ?)");
    const at = this.#now();
    for (const [lessonId, one] of said) add.run(projectId, lessonId, memberId, questId, one.report, one.reason, at);
    const missing = expected.filter((lessonId) => !said.has(lessonId));
    for (const lessonId of missing) add.run(projectId, lessonId, memberId, questId, 'none', '', at);
    return missing.map((lessonId) => `lesson:${lessonId}`);
  }

  /**
   * A warning before a command: one row each time, not once per quest (every hold or note is its own time). `held`
   * rows wait for what the member did next (warningThen). Returns the row ids.
   */
  warned(projectId: string, memberId: string, questId: string | null, lessonIds: readonly string[], held: boolean): number[] {
    const add = this.#db.prepare("INSERT INTO lesson_uses (project_id, lesson_id, member_id, quest_id, way, report, at) VALUES (?, ?, ?, ?, 'warning', ?, ?)");
    const at = this.#now();
    return [...new Set(lessonIds)].map((lessonId) => Number(add.run(projectId, lessonId, memberId, questId, held ? 'held' : null, at).lastInsertRowid));
  }

  /** What the member did after a hold: only a row still 'held' changes. */
  warningThen(rowIds: readonly number[], report: Exclude<WarningReport, 'held'>): void {
    const set = this.#db.prepare("UPDATE lesson_uses SET report = ? WHERE id = ? AND way = 'warning' AND report = 'held'");
    for (const id of rowIds) set.run(report, id);
  }

  /**
   * The boss said a lesson did it when sending a quest back: one row, member 'boss', way 'blame', on the quest it was
   * used in. Kept once per lesson and quest: saying it again on the same quest is not another time.
   */
  blamed(projectId: string, lessonId: string, questId: string): void {
    if (this.#db.prepare("SELECT 1 FROM lesson_uses WHERE lesson_id = ? AND quest_id = ? AND way = 'blame' LIMIT 1").get(lessonId, questId)) return;
    this.#db.prepare("INSERT INTO lesson_uses (project_id, lesson_id, member_id, quest_id, way, at) VALUES (?, ?, 'boss', ?, 'blame', ?)").run(projectId, lessonId, questId, this.#now());
  }

  /**
   * Each lesson's result: only quests in which a member said it followed the lesson, and only once they are over, each
   * whole quest once. Followed and then not reported, unused, deviated or only seen: none of them count. A quest the
   * boss said the lesson did it in (way 'blame') counts BLAME_WEIGHT times, whether or not it was reported followed.
   */
  results(projectId: string): Map<string, LessonResult> {
    const rows = this.#db
      .prepare(
        `SELECT DISTINCT u.lesson_id AS id, COALESCE(u.kept_quest, whole.id) AS quest, ${OUTCOME} AS outcome, MAX(u.way = 'blame') OVER (PARTITION BY u.lesson_id, COALESCE(u.kept_quest, whole.id)) AS blamed
         FROM lesson_uses u ${WHOLE}
         WHERE u.project_id = ? AND ((u.way = 'report' AND u.report = 'followed') OR u.way = 'blame')`,
      )
      .all(projectId) as Array<{ id: string; quest: string | null; outcome: string | null; blamed: number }>;
    const results = new Map<string, LessonResult>();
    const counted = new Set<string>();
    for (const row of rows) {
      if (row.outcome !== 'accepted' && row.outcome !== 'sent-back') continue;
      // Each whole quest once per lesson (a blamed quest may have a followed row and a blame row).
      const key = `${row.id}\n${row.quest}`;
      if (counted.has(key)) continue;
      counted.add(key);
      const one = results.get(row.id) ?? { followed: 0, accepted: 0, score: 0.5 };
      one.followed += row.blamed ? BLAME_WEIGHT : 1;
      if (row.outcome === 'accepted') one.accepted++;
      one.score = (one.accepted + 1) / (one.followed + 2);
      results.set(row.id, one);
    }
    return results;
  }

  /**
   * How each row's quest stands now, for a project about to be archived: the whole quest, its title, the outcome and
   * the boss's reason when sent back. A row already kept keeps what it had.
   */
  standing(projectId: string): Map<number, { quest: string | null; title: string; outcome: string | null; reason: string }> {
    const rows = this.#db
      .prepare(
        `SELECT u.id, COALESCE(u.kept_quest, whole.id) AS quest, COALESCE(q.title, u.kept_title, '') AS title, ${OUTCOME} AS outcome,
           COALESCE(u.kept_reason, (SELECT s.note FROM stamps s WHERE s.quest_id = whole.id AND s.kind = 'sent-back' ORDER BY s.sequence DESC LIMIT 1), '') AS reason
         FROM lesson_uses u ${WHOLE} WHERE u.project_id = ?`,
      )
      .all(projectId) as Array<{ id: number; quest: string | null; title: string; outcome: string | null; reason: string }>;
    return new Map(rows.map((row) => [row.id, { quest: row.quest, title: row.title, outcome: row.outcome, reason: row.outcome === 'sent-back' ? row.reason : '' }]));
  }

  /** Every time this lesson was put in front of a member, newest first (the lesson's 用過的紀錄). */
  uses(lessonId: string): UseRow[] {
    const rows = this.#db
      .prepare(
        `SELECT u.id, u.member_id, u.quest_id, COALESCE(q.title, u.kept_title, '') AS quest_title, u.way, u.report, u.reason, u.at, ${OUTCOME} AS outcome,
           COALESCE(u.kept_reason, (SELECT s.note FROM stamps s WHERE s.quest_id = whole.id AND s.kind = 'sent-back' ORDER BY s.sequence DESC LIMIT 1), '') AS outcome_reason
         FROM lesson_uses u ${WHOLE}
         WHERE u.lesson_id = ? ORDER BY u.at DESC, u.id DESC`,
      )
      .all(lessonId) as Array<{ id: number; member_id: string; quest_id: string | null; quest_title: string; way: UseWay; report: UseReport | null; reason: string; at: string; outcome: UseRow['outcome']; outcome_reason: string }>;
    return rows.map((row) => ({
      id: row.id,
      memberId: row.member_id,
      questId: row.quest_id,
      questTitle: row.quest_title,
      way: row.way,
      report: row.report,
      reason: row.reason,
      at: row.at,
      outcome: row.outcome,
      outcomeReason: row.outcome === 'sent-back' ? row.outcome_reason : '',
    }));
  }
}

/** What a result score multiplies a place in the catalog or the rules by: 1 for a lesson never followed. */
export function catalogWeight(result: LessonResult | undefined): number {
  return 1 + ((result?.score ?? 0.5) - 0.5) * 2 * CATALOG_SHARE;
}

/** Followed in FLOPPED_AFTER quests or more that are over, accepted in none. */
export function flopped(result: LessonResult | undefined): boolean {
  return result !== undefined && result.followed >= FLOPPED_AFTER && result.accepted === 0;
}
