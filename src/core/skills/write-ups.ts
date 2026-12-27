import type { DatabaseSync } from 'node:sqlite';
import type { WaitingCard } from '../../shared/api-types.ts';
import { conflict, notFound } from '../errors.ts';
import { newId } from '../ids.ts';

// Writing up how a quest was done. A quest sent back at least once and then accepted: the user is asked, once,
// whether its member should write a draft skill card. What is written goes the cabinet's own way (a proposal the user
// stamps); until then nobody else sees it.

interface Row {
  id: string;
  project_id: string;
  quest_id: string;
  member_id: string;
  times: number;
  asked_at: string;
}

export interface WriteUpsOptions {
  db: DatabaseSync;
  on(): boolean;
  member(memberId: string): { id: string; name: string; project_id: string } | undefined;
  quest(questId: string): { title: string } | undefined;
  languageOf(memberId: string): 'zh-TW' | 'en';
  tell(memberId: string, text: string): void;
  changed(memberId: string): void;
}

const SAY = {
  'zh-TW': (quest: string) => `（LUDYN）⟦user⟧請你把「${quest}」的做法寫成一張技能卡的草稿：哪裡被退回、後來怎麼做才收下、下次照著做的步驟。寫好用 propose_skill_card 提案，⟦user⟧收下才生效。`,
  en: (quest: string) => `(LUDYN) ⟦User⟧ asks you to write up how "${quest}" was done, as a draft skill card: what was sent back, what was then accepted, and the steps for next time. Propose it with propose_skill_card; it counts once ⟦user⟧ takes it.`,
};

export class WriteUps {
  #o: WriteUpsOptions;
  #db: DatabaseSync;

  constructor(options: WriteUpsOptions) {
    this.#o = options;
    this.#db = options.db;
  }

  /** The user accepted what a member turned in. */
  accepted(questId: string, memberId: string | null): void {
    const member = memberId ? this.#o.member(memberId) : undefined;
    if (!member || !this.#o.on()) return;
    const times = (this.#db.prepare("SELECT COUNT(*) AS n FROM stamps WHERE quest_id = ? AND kind = 'sent-back'").get(questId) as { n: number }).n;
    if (times === 0) return;
    const asked = this.#db
      .prepare("INSERT INTO write_ups (id, project_id, quest_id, member_id, times, state, asked_at) VALUES (?, ?, ?, ?, ?, 'waiting', ?) ON CONFLICT (quest_id) DO NOTHING")
      .run(newId('wup'), member.project_id, questId, member.id, times, new Date().toISOString());
    if (asked.changes > 0) this.#o.changed(member.id);
  }

  /** A skill card request was answered (the decision wall). Set by the core. */
  onDecided: ((slip: { id: string; projectId: string; memberId: string; questId: string; questTitle: string; times: number; write: boolean }) => void) | null = null;

  /** The request slips, for the waiting tray. None for a member who is gone, and none while it is turned off. */
  waitingCards(): WaitingCard[] {
    if (!this.#o.on()) return [];
    return (this.#db.prepare("SELECT * FROM write_ups WHERE state = 'waiting' ORDER BY asked_at, rowid").all() as unknown as Row[]).flatMap((row): WaitingCard[] => {
      const quest = this.#o.quest(row.quest_id);
      if (!quest || !this.#o.member(row.member_id)) return [];
      return [
        {
          memberId: row.member_id,
          item: { id: row.id, turnId: '', kind: 'permission', source: 'hook', createdAt: row.asked_at, summary: quest.title, state: 'waiting' },
          soFar: [],
          questId: null,
          writeUp: { id: row.id, quest: quest.title, times: row.times },
        },
      ];
    });
  }

  answer(id: string, write: boolean): void {
    const row = this.#db.prepare('SELECT * FROM write_ups WHERE id = ?').get(id) as unknown as Row | undefined;
    const quest = row && this.#o.quest(row.quest_id);
    if (!row || !quest) throw notFound('write_up_not_found', 'No such request.');
    const done = this.#db.prepare("UPDATE write_ups SET state = ? WHERE id = ? AND state = 'waiting'").run(write ? 'asked' : 'left', id);
    if (done.changes === 0) throw conflict('write_up_answered', 'This has already been answered.');
    if (write && this.#o.member(row.member_id)) this.#o.tell(row.member_id, SAY[this.#o.languageOf(row.member_id)](quest.title));
    this.#o.changed(row.member_id);
    try {
      this.onDecided?.({ id, projectId: row.project_id, memberId: row.member_id, questId: row.quest_id, questTitle: quest.title, times: row.times, write });
    } catch (error) {
      console.error('[core] the decision wall could not record a slip', error);
    }
  }
}
