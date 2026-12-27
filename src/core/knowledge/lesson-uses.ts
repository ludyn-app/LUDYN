import type { DatabaseSync } from 'node:sqlite';
import type { LessonUses } from '../../shared/lesson-map-layout.ts';

// What came of the quests a lesson was used in. Used: a member looked it up while doing the quest; what LUDYN hands
// over at the start is not. A quest counts once, by how it stands: accepted, or sent back and not accepted since. One
// with neither does not count, nor one the user decided not to do. Nothing is retired or marked because of it.

/** The most a lesson's place in a search moves by what came of it. */
export const SEARCH_SHARE = 0.1;

export function lessonUses(db: DatabaseSync, projectId: string): Map<string, LessonUses> {
  const rows = db
    .prepare(
      // A part is what its whole quest came to: a part that came back was not looked at by the user.
      `SELECT DISTINCT u.entity_id AS id, whole.id AS quest, whole.accepted_at IS NOT NULL AS accepted
       FROM knowledge_uses u JOIN quests q ON q.id = u.quest_id JOIN quests whole ON whole.id = COALESCE(q.parent_id, q.id)
       WHERE u.project_id = ? AND u.entity = 'lesson' AND whole.dropped_at IS NULL AND (whole.accepted_at IS NOT NULL OR EXISTS (SELECT 1 FROM stamps s WHERE s.quest_id = whole.id AND s.kind = 'sent-back'))`,
    )
    .all(projectId) as Array<{ id: string; accepted: number }>;
  const uses = new Map<string, LessonUses>();
  for (const row of rows) {
    const one = uses.get(row.id) ?? { used: 0, accepted: 0 };
    uses.set(row.id, { used: one.used + 1, accepted: one.accepted + row.accepted });
  }
  return uses;
}

/** What a search score is multiplied by: a lesson not used yet is left as it is. A few uses move it little. */
export function searchWeight(uses: LessonUses | undefined): number {
  if (!uses) return 1;
  const score = (uses.accepted + 1) / (uses.used + 2);
  return 1 + (score - 0.5) * 2 * SEARCH_SHARE;
}
