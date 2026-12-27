import type { DatabaseSync } from 'node:sqlite';
import type { CliId, Member, QuestHolder, WaitingCard } from '../../shared/api-types.ts';
import { conflict, notFound, unprocessable } from '../errors.ts';
import { newId } from '../ids.ts';

// Temporary helpers. A member asks; the user sees a request slip in the waiting tray; allowed, LUDYN starts a member
// like the one who asked, with a part of their quest; when the part is back, the helper leaves by itself. A helper
// cannot ask for helpers, and a member has one helper (or one request) at a time.

const TASK_LIMIT = 120;
const NOTE_LIMIT = 2000;

interface Asker {
  id: string;
  project_id: string;
  role_id: string;
  cli: CliId;
  name: string;
  model: string;
  effort: string;
  fast_mode: number;
  extra_instructions: string;
  sign_in: string;
}

interface Row {
  id: string;
  project_id: string;
  member_id: string;
  task: string;
  note: string;
  state: 'waiting' | 'refused' | 'working' | 'gone';
  helper_id: string | null;
  part_id: string | null;
  asked_at: string;
}

export interface HelpersOptions {
  db: DatabaseSync;
  member(memberId: string): Asker | undefined;
  namesIn(projectId: string): string[];
  languageOf(memberId: string): 'zh-TW' | 'en';
  /** The quest the member is on, for the tray's order. */
  questOf(memberId: string): string | null;
  /** A member like the one who asked, under this name. */
  create(asker: Asker, name: string): Member;
  /** Its CLI, asking as the asker's does. */
  start(memberId: string, askerId: string): void;
  /** The part of the asker's quest the helper works on. */
  givePart(askerId: string, helperId: string, title: string, note: string): string;
  part(partId: string): { acceptedAt: string | null; holder: QuestHolder } | undefined;
  /** In the middle of a turn. */
  busy(memberId: string): boolean;
  leave(memberId: string): void;
  tell(memberId: string, text: string): void;
  /** The waiting tray shows something new. */
  changed(memberId: string): void;
}

const SAY = {
  'zh-TW': {
    name: (name: string) => `${name}的幫手`,
    allowed: (helper: string, task: string) => `（LUDYN）⟦user⟧准了：${helper}在做「${task}」，做完會交回給你。`,
    refused: (task: string) => `（LUDYN）⟦user⟧沒有准找幫手：「${task}」。`,
  },
  en: {
    name: (name: string) => `${name}'s helper`,
    allowed: (helper: string, task: string) => `(LUDYN) ⟦User⟧ allowed it: ${helper} is on "${task}" and hands it back to you when done.`,
    refused: (task: string) => `(LUDYN) ⟦User⟧ did not allow a helper for "${task}".`,
  },
};

export class Helpers {
  #options: HelpersOptions;
  #db: DatabaseSync;

  constructor(options: HelpersOptions) {
    this.#options = options;
    this.#db = options.db;
  }

  #row(id: string): Row {
    const row = this.#db.prepare('SELECT * FROM helpers WHERE id = ?').get(id) as Row | undefined;
    if (!row) throw notFound('helper_not_found', 'No such request for a helper.');
    return row;
  }

  #rows(state: Row['state']): Row[] {
    return this.#db.prepare('SELECT * FROM helpers WHERE state = ? ORDER BY asked_at, rowid').all(state) as unknown as Row[];
  }

  /** A helper now working. */
  isHelper(memberId: string): boolean {
    return this.#db.prepare("SELECT 1 FROM helpers WHERE helper_id = ? AND state = 'working'").get(memberId) !== undefined;
  }

  /** The tool: a member asks. */
  ask(memberId: string, input: Record<string, unknown>): { result: 'waiting'; reason: string } {
    const asker = this.#options.member(memberId);
    if (!asker) throw notFound('member_not_found', 'No such member.');
    if (this.isHelper(memberId)) throw conflict('helpers_have_no_helpers', 'You are a temporary helper: you cannot ask for a helper.');
    const task = (typeof input['task'] === 'string' ? input['task'] : '').replace(/\s+/g, ' ').trim();
    const note = typeof input['note'] === 'string' ? input['note'].trim() : '';
    if (task === '' || task.length > TASK_LIMIT) throw unprocessable('invalid_task', `task must be one line of at most ${TASK_LIMIT} characters.`);
    if (note === '' || note.length > NOTE_LIMIT) throw unprocessable('invalid_note', `note must be what the helper needs to start, at most ${NOTE_LIMIT} characters.`);
    if (this.#db.prepare("SELECT 1 FROM helpers WHERE member_id = ? AND state IN ('waiting', 'working')").get(memberId)) {
      throw conflict('helper_already', 'You already have a helper, or a request for one that waits for ⟦user⟧. One at a time.');
    }
    this.#db
      .prepare("INSERT INTO helpers (id, project_id, member_id, task, note, state, asked_at) VALUES (?, ?, ?, ?, ?, 'waiting', ?)")
      .run(newId('hlp'), asker.project_id, memberId, task, note, new Date().toISOString());
    this.#options.changed(memberId);
    return { result: 'waiting', reason: '⟦User⟧ decides and you are told here. Go on with what you can do meanwhile.' };
  }

  /** A request for a helper was answered (the decision wall). Set by the core. */
  onDecided: ((slip: { id: string; member: { id: string; name: string; projectId: string }; task: string; allow: boolean }) => void) | null = null;

  /** The request slips, for the waiting tray. */
  waitingCards(): WaitingCard[] {
    return this.#rows('waiting').flatMap((row) => {
      const asker = this.#options.member(row.member_id);
      if (!asker) return [];
      return [
        {
          memberId: row.member_id,
          item: { id: row.id, turnId: '', kind: 'permission', source: 'hook', createdAt: row.asked_at, tool: 'ask_for_helper', summary: row.task, state: 'waiting' },
          soFar: [],
          questId: this.#options.questOf(row.member_id),
          helper: { id: row.id, task: row.task, note: row.note, cli: asker.cli },
        } satisfies WaitingCard,
      ];
    });
  }

  answer(id: string, allow: boolean): { helperId: string | null } {
    const row = this.#row(id);
    const asker = this.#options.member(row.member_id);
    if (row.state !== 'waiting' || !asker) throw conflict('helper_answered', 'This request is no longer waiting for an answer.');
    const say = SAY[this.#options.languageOf(asker.id)];
    let helperId: string | null = null;
    if (allow) {
      const taken = new Set(this.#options.namesIn(asker.project_id).map((name) => name.toLowerCase()));
      let name = say.name(asker.name).slice(0, 56);
      for (let n = 2; taken.has(name.toLowerCase()); n++) name = `${say.name(asker.name).slice(0, 56)} ${n}`;
      const helper = this.#options.create(asker, name);
      helperId = helper.id;
      try {
        this.#options.start(helper.id, asker.id);
        this.#settle(id, 'working', helper.id, this.#options.givePart(asker.id, helper.id, row.task, row.note));
      } catch (error) {
        // It could not start, or could not be given the work: nobody came, and the slip still waits.
        this.#options.leave(helper.id);
        throw error;
      }
      this.#options.tell(asker.id, say.allowed(helper.name, row.task));
    } else {
      this.#settle(id, 'refused', null, null);
      this.#options.tell(asker.id, say.refused(row.task));
    }
    this.#options.changed(asker.id);
    try {
      this.onDecided?.({ id, member: { id: asker.id, name: asker.name, projectId: asker.project_id }, task: row.task, allow });
    } catch (error) {
      console.error('[core] the decision wall could not record a slip', error);
    }
    return { helperId };
  }

  #settle(id: string, state: Row['state'], helperId: string | null, partId: string | null): void {
    this.#db.prepare('UPDATE helpers SET state = ?, helper_id = ?, part_id = ?, answered_at = ? WHERE id = ?').run(state, helperId, partId, new Date().toISOString(), id);
  }

  /**
   * Helpers whose part is done (back with the one who asked, or given by the user to someone else) leave, once their turn is
   * over. A part on the user's desk is not done: it may be sent back. Asked every few seconds.
   */
  tick(): void {
    for (const row of this.#rows('working')) {
      const helper = this.#options.member(row.helper_id!);
      if (helper) {
        const part = this.#options.part(row.part_id!);
        // Someone else: another member or a service member. Only with the user it may still come back to the helper.
        const done = !part || part.acceptedAt !== null || (part.holder.kind !== 'boss' && part.holder.id !== helper.id);
        if (!done || this.#options.busy(helper.id)) continue;
        this.#options.leave(helper.id);
      }
      this.#db.prepare("UPDATE helpers SET state = 'gone' WHERE id = ?").run(row.id);
    }
  }
}
