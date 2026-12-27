import type { DatabaseSync } from 'node:sqlite';
import { preparingSql } from '../teamwork/teamwork.ts';
import { milestonesOf } from './milestones.ts';
import type { ProgressChapter, ProgressQuest, ProjectProgress, QuestStanding } from '../../shared/progress.ts';

// How far a project is. Everything is worked out from the records when asked: quests, their stamps, the user's desk,
// and the design doc's links. Nothing worked out is kept, so there is nothing to go stale, and closing LUDYN changes
// no number.

/** A chapter as the design doc has it now, in the doc's own order. */
export interface DocChapter {
  chapterId: string;
  title: string;
  state: 'not_written' | 'draft' | 'questions_open' | 'ready';
  openItems: number;
  redraftWaiting: boolean;
}

export interface DocNow {
  hasDoc: boolean;
  problem: 'unreadable' | null;
  chapters: DocChapter[];
}

export interface ProgressOptions {
  db: DatabaseSync;
  doc(projectId: string): DocNow;
  /** The title of a deleted chapter. */
  deletedTitle(projectId: string, chapterId: string): string | undefined;
  /** Members of the project stopped on a question that is waiting in LUDYN now, with when it came. */
  asking(projectId: string): Array<{ memberId: string; since: string }>;
  /** Whether the project is connected to teammates on other computers. */
  connected(projectId: string): boolean;
}

interface QuestRow {
  id: string;
  title: string;
  holder_member_id: string | null;
  holder_service_id: string | null;
  /** The name of who has it, a member or a service member; null when it is with the user. */
  holder_name: string | null;
  parent_id: string | null;
  parent_title: string | null;
  held_since: string;
  accepted_at: string | null;
  sent_back: number | null;
  delivered_at: string | null;
  turned_in: number | null;
  parts_all: number;
  parts_back: number;
  preparing: number;
  in_plan: number | null;
}

interface DeskRow {
  id: string;
  kind: 'turned-in' | 'gate' | 'reply';
  quest_id: string;
  member_id: string | null;
  member_name: string;
  reason: string | null;
  created_at: string;
}

const WAITS_FOR = { 'turned-in': 'accept', gate: 'let_through', reply: 'reply' } as const;

export class Progress {
  #o: ProgressOptions;

  constructor(options: ProgressOptions) {
    this.#o = options;
  }

  of(projectId: string): ProjectProgress {
    const { db } = this.#o;
    const quests = this.quests(projectId);
    const main = quests.filter((one) => one.partOf === null);
    const counted = main.filter((one) => !one.preparing);
    const byStanding: Record<QuestStanding, number> = { accepted: 0, unclaimed: 0, waits_for_you: 0, sent_back: 0, in_progress: 0 };
    for (const quest of counted) byStanding[quest.standing] += 1;

    // Which quests and drawer notes came from which chapter. A note given to a member became a quest, but its link was
    // made before that quest existed: it is followed through the note.
    const links = db
      .prepare(
        `SELECT DISTINCT l.chapter_id AS chapter, COALESCE(l.quest_id, n.quest_id) AS quest,
                CASE WHEN l.quest_id IS NULL AND n.quest_id IS NULL AND n.tossed_at IS NULL THEN n.id END AS note,
                CASE WHEN l.quest_id IS NULL AND n.quest_id IS NULL THEN w.id END AS work
         FROM design_links l LEFT JOIN drawer_notes n ON n.id = l.drawer_note_id
              LEFT JOIN work_items w ON w.note_id = n.id AND w.quest_id IS NULL
         WHERE l.project_id = ?`,
      )
      .all(projectId) as Array<{ chapter: string; quest: string | null; note: string | null; work: string | null }>;
    const onBoard = new Map<string, number>();
    const droppedIds = new Set((db.prepare('SELECT id FROM quests WHERE project_id = ? AND dropped_at IS NOT NULL').all(projectId) as Array<{ id: string }>).map((row) => row.id));
    const droppedOf = new Map<string, number>();
    const byId = new Map(counted.map((quest) => [quest.questId, quest]));
    const questsOf = new Map<string, Set<string>>();
    const notesOf = new Map<string, Set<string>>();
    const linked = new Set<string>();
    for (const link of links) {
      if (link.quest !== null && byId.has(link.quest)) {
        linked.add(link.quest);
        questsOf.set(link.chapter, (questsOf.get(link.chapter) ?? new Set()).add(link.quest));
      } else if (link.quest !== null && droppedIds.has(link.quest)) droppedOf.set(link.chapter, (droppedOf.get(link.chapter) ?? 0) + 1);
      else if (link.note !== null) notesOf.set(link.chapter, (notesOf.get(link.chapter) ?? new Set()).add(link.note));
      else if (link.work !== null) onBoard.set(link.chapter, (onBoard.get(link.chapter) ?? 0) + 1);
    }
    const listed = (chapterId: string) => counted.filter((quest) => questsOf.get(chapterId)?.has(quest.questId));

    const without = new Set((db.prepare('SELECT chapter_id FROM chapters_without_work WHERE project_id = ?').all(projectId) as Array<{ chapter_id: string }>).map((row) => row.chapter_id));
    const doc = this.#o.doc(projectId);
    const chapters: ProgressChapter[] = doc.chapters.map((chapter) => ({ ...chapter, quests: listed(chapter.chapterId), inDrawer: notesOf.get(chapter.chapterId)?.size ?? 0, onBoard: onBoard.get(chapter.chapterId) ?? 0, dropped: droppedOf.get(chapter.chapterId) ?? 0, noQuestNeeded: without.has(chapter.chapterId) }));
    const here = new Set(doc.chapters.map((chapter) => chapter.chapterId));
    // A chapter that is no longer in the doc keeps its quests, after the ones that are.
    for (const chapterId of questsOf.keys()) {
      if (here.has(chapterId)) continue;
      chapters.push({ chapterId, title: this.#o.deletedTitle(projectId, chapterId) ?? chapterId, state: 'deleted', openItems: 0, redraftWaiting: false, quests: listed(chapterId), inDrawer: 0, onBoard: onBoard.get(chapterId) ?? 0, dropped: droppedOf.get(chapterId) ?? 0, noQuestNeeded: false });
    }

    return {
      counted: { total: counted.length, byStanding, percent: counted.length === 0 ? null : Math.floor((byStanding.accepted * 100) / counted.length) },
      preparing: main.length - counted.length,
      hasDoc: doc.hasDoc,
      docProblem: doc.problem,
      chapters,
      unlinked: counted.filter((quest) => !linked.has(quest.questId)),
      stuck: this.#stuck(quests),
      milestones: milestonesOf(db, projectId, chapters, counted),
      membersAsking: this.#asking(projectId),
      thisComputerOnly: this.#o.connected(projectId),
    };
  }

  /** Only a note under the list: when it cannot be read, the page goes on without it. */
  #asking(projectId: string): number {
    try {
      return new Set(this.#o.asking(projectId).map((one) => one.memberId)).size;
    } catch {
      return 0;
    }
  }

  /** What waits for the user first, then what nobody has, then what was sent back; the longest first. */
  #stuck(quests: ProgressQuest[]): ProgressQuest[] {
    const order: QuestStanding[] = ['waits_for_you', 'unclaimed', 'sent_back'];
    return quests
      .filter((quest) => order.includes(quest.standing))
      .sort((a, b) => order.indexOf(a.standing) - order.indexOf(b.standing) || a.since.localeCompare(b.since));
  }

  /** Every quest of the project, parts too, in the order they were opened, with how each stands; not the dropped ones. */
  quests(projectId: string): ProgressQuest[] {
    const { db } = this.#o;
    const rows = db
      .prepare(
        `SELECT q.id, q.title, q.holder_member_id, q.holder_service_id, q.delivered_at, COALESCE(m.name, sm.name) AS holder_name, q.parent_id, p.title AS parent_title, q.held_since, q.accepted_at,
                (SELECT MAX(s.sequence) FROM stamps s WHERE s.quest_id = q.id AND s.kind = 'sent-back') AS sent_back,
                (SELECT MAX(s.sequence) FROM stamps s WHERE s.quest_id = q.id AND s.kind = 'turned-in') AS turned_in,
                (SELECT COUNT(*) FROM quests c WHERE c.parent_id = q.id AND c.dropped_at IS NULL) AS parts_all,
                (SELECT COUNT(*) FROM quests c WHERE c.parent_id = q.id AND c.accepted_at IS NOT NULL AND c.dropped_at IS NULL) AS parts_back,
                ${preparingSql('COALESCE(q.parent_id, q.id)')} AS preparing,
                (SELECT r.state IN ('testing', 'parked') FROM work_items w JOIN work_run_items r ON r.work_id = w.id WHERE w.quest_id = q.id) AS in_plan
         FROM quests q LEFT JOIN members m ON m.id = q.holder_member_id LEFT JOIN service_members sm ON sm.id = q.holder_service_id LEFT JOIN quests p ON p.id = q.parent_id
         WHERE q.project_id = ? AND q.dropped_at IS NULL ORDER BY q.sequence`,
      )
      .all(projectId) as unknown as QuestRow[];
    const desk = new Map<string, DeskRow>();
    const items = db
      .prepare(
        `SELECT d.id, d.kind, d.quest_id, d.member_id, d.member_name, d.reason, d.created_at FROM desk_items d JOIN quests q ON q.id = d.quest_id
         WHERE q.project_id = ? AND d.handled_at IS NULL AND d.kind IN ('turned-in', 'gate', 'reply') ORDER BY d.sequence`,
      )
      .all(projectId) as unknown as DeskRow[];
    for (const item of items) {
      const kept = desk.get(item.quest_id);
      // One that really waits for the user's answer goes before one that only says its member left.
      if (!kept || (kept.reason === 'member-gone' && item.reason !== 'member-gone')) desk.set(item.quest_id, item);
    }
    const stampAt = db.prepare('SELECT at, note FROM stamps WHERE sequence = ?');
    return rows.map((row) => {
      // Between two hands in a plan (being tested, or a test that waits): on its way, not without anybody.
      const nobody = (row.holder_member_id ?? row.holder_service_id) === null;
      const withUser = nobody && row.in_plan !== 1;
      const item = row.accepted_at === null ? desk.get(row.id) : undefined;
      const waits = item !== undefined && item.reason !== 'member-gone';
      const sentBack = row.sent_back !== null && (row.turned_in === null || row.turned_in < row.sent_back);
      // Sent back is what nobody has taken up again yet: once it is in the member's hands it is being worked on, like any other.
      const standing: QuestStanding =
        row.accepted_at !== null ? 'accepted' : waits ? 'waits_for_you' : item !== undefined || withUser ? 'unclaimed' : sentBack && row.delivered_at === null ? 'sent_back' : 'in_progress';
      const back = sentBack && (standing === 'sent_back' || standing === 'in_progress') ? (stampAt.get(row.sent_back) as { at: string; note: string }) : null;
      return {
        questId: row.id,
        title: row.title,
        standing,
        holder: row.accepted_at === null && !nobody ? { memberId: row.holder_member_id, name: row.holder_name ?? '' } : null,
        waitsFor: waits ? WAITS_FOR[item.kind] : null,
        from: item ? { memberId: item.member_id, name: item.member_name } : null,
        deskItemId: item?.id ?? null,
        since: row.accepted_at ?? item?.created_at ?? (standing === 'sent_back' ? back?.at : undefined) ?? row.held_since,
        sentBackNote: back?.note ?? null,
        parts: { out: row.parts_all - row.parts_back, back: row.parts_back },
        partOf: row.parent_id === null ? null : (row.parent_title ?? ''),
        preparing: row.preparing === 1,
      };
    });
  }
}
