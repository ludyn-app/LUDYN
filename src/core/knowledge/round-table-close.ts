import type { DatabaseSync } from 'node:sqlite';
import type { WaitingCard } from '../../shared/api-types.ts';
import type { RoundTable } from '../../shared/round-table.ts';
import { conflict, notFound, unprocessable } from '../errors.ts';
import type { EventHub } from '../events.ts';
import { newId } from '../ids.ts';

// Closing a round table. What the user pinned as decided becomes request slips (a decision is a request slip, and one
// tied to a quest holds that quest until it is stamped); what is to do becomes quests, in the user's hands or a
// member's; the record becomes a wiki page. Nothing of it exists until the user says so.

const TEXT_LIMIT = 500;
const BLOCK = 3800;

type Language = 'zh-TW' | 'en';

interface Row {
  id: string;
  table_id: string;
  project_id: string;
  text: string;
  quest_id: string | null;
  state: 'waiting' | 'taken' | 'dropped';
  block_id: string | null;
  block_text: string;
  language: Language;
  asked_at: string;
}

export interface RoundTableCloseOptions {
  db: DatabaseSync;
  events: EventHub;
  table(tableId: string): RoundTable;
  quest(questId: string): { title: string; projectId: string; parentId: string | null; acceptedAt: string | null; holderMemberId: string | null } | undefined;
  memberIn(memberId: string, projectId: string): boolean;
  languageOf(memberId: string): Language;
  /** A quest in the user's own hands. */
  keepForUser(projectId: string, title: string, text: string): string;
  /** The user gives a quest of theirs to a member. */
  give(questId: string, memberId: string): void;
  /** The parts of a quest. */
  partsOf(questId: string): Array<{ id: string; title: string; acceptedAt: string | null; holderMemberId: string | null }>;
  /** A line in the member's terminal. */
  tell(memberId: string, text: string): void;
  questChanged(questId: string): void;
  wiki: {
    createPage(projectId: string, title: string, language: Language): string;
    hasPage(pageId: string): boolean;
    removePage(pageId: string): void;
    addBlock(pageId: string, content: string, kind: 'text' | 'heading', turnRef: string | null, after?: string): Promise<string>;
    /** The block as it is now, or null when it is gone. */
    blockText(blockId: string): { pageId: string; text: string } | null;
    editBlock(blockId: string, content: string): Promise<void>;
  };
}

const WORDS = {
  'zh-TW': {
    title: (topic: string) => `圓桌：${topic}`,
    decided: '決定',
    waiting: (text: string) => `等你蓋章：${text}`,
    taken: (text: string) => `決定：${text}`,
    dropped: (text: string) => `沒有採用：${text}`,
    todos: '要做的',
    verdict: '結論',
    recommendation: '建議',
    consensus: '共識',
    disagreements: '分歧',
    open: '未解問題',
    steps: { draft: '盲寫', critique: '挑毛病', rebuttal: '回應', swap: '對調', failure: '先想會怎麼失敗', outside: '別家來挑一次' } as Record<string, string>,
    view: '意見',
    hold: (quest: string, text: string) => `（LUDYN）差事「${quest}」先停住，等⟦user⟧決定：「${text}」。決定了會在這裡告訴你。`,
    tellTaken: (text: string) => `（LUDYN）⟦user⟧決定了：「${text}」。`,
    tellDropped: (text: string) => `（LUDYN）⟦user⟧決定不採用：「${text}」。`,
    goOn: (quest: string) => `差事「${quest}」可以繼續。`,
    still: (quest: string) => `差事「${quest}」還有別的決定在等，先別繼續。`,
  },
  en: {
    title: (topic: string) => `Round table: ${topic}`,
    decided: 'Decided',
    waiting: (text: string) => `Waiting for your stamp: ${text}`,
    taken: (text: string) => `Decided: ${text}`,
    dropped: (text: string) => `Not adopted: ${text}`,
    todos: 'To do',
    verdict: 'Verdict',
    recommendation: 'Recommendation',
    consensus: 'Agreed',
    disagreements: 'Not agreed',
    open: 'Open questions',
    steps: { draft: 'Blind draft', critique: 'Critique', rebuttal: 'Answer', swap: 'Swap sides', failure: 'Picture it failing', outside: 'A CLI from outside' } as Record<string, string>,
    view: 'just a view',
    hold: (quest: string, text: string) => `(LUDYN) The quest "${quest}" stops here until ⟦user⟧ decides: "${text}". You are told here.`,
    tellTaken: (text: string) => `(LUDYN) ⟦User⟧ decided: "${text}".`,
    tellDropped: (text: string) => `(LUDYN) ⟦User⟧ dropped this: "${text}".`,
    goOn: (quest: string) => `The quest "${quest}" can go on.`,
    still: (quest: string) => `The quest "${quest}" still waits for something else.`,
  },
};

/** Text cut into pieces a wiki block can hold, at line ends where there are any. */
export function pieces(text: string, most = BLOCK): string[] {
  const found: string[] = [];
  let left = [...text];
  while (left.length > most) {
    const line = left.lastIndexOf('\n', most - 1);
    const at = line > 0 ? line : most;
    found.push(left.slice(0, at).join(''));
    left = left.slice(line > 0 ? at + 1 : at);
  }
  return [...found, left.join('')].filter((piece) => piece.trim() !== '');
}

export class RoundTableClose {
  #o: RoundTableCloseOptions;
  #db: DatabaseSync;
  #closing = new Set<string>();

  constructor(options: RoundTableCloseOptions) {
    this.#o = options;
    this.#db = options.db;
  }

  #now(): string {
    return new Date().toISOString();
  }

  #text(input: unknown): string {
    const text = typeof input === 'string' ? input.trim() : '';
    if (text === '' || [...text].length > TEXT_LIMIT) throw unprocessable('invalid_text', `Each needs 1 to ${TEXT_LIMIT} characters.`);
    return text;
  }

  // ---- a quest that waits ------------------------------------------------------------------------

  /** A slip of a closed round table was stamped (the decision wall). Set by the core. */
  onDecided: ((slip: { slipId: string; tableId: string; projectId: string; text: string; questId: string | null; take: boolean }) => void) | null = null;

  /** Whether a decision the user has not stamped holds this quest, or the one it is a part of. */
  holds(questId: string, parentId: string | null): boolean {
    return this.#db.prepare("SELECT 1 FROM round_table_slips WHERE state = 'waiting' AND quest_id IN (?, ?)").get(questId, parentId ?? questId) !== undefined;
  }

  /** What was decided for a quest: whoever is given it later is told too. */
  decidedFor(questId: string, parentId: string | null): string[] {
    const rows = this.#db.prepare("SELECT text, state FROM round_table_slips WHERE state <> 'waiting' AND quest_id IN (?, ?) ORDER BY answered_at").all(questId, parentId ?? questId) as Array<{ text: string; state: string }>;
    return rows.map((row) => (row.state === 'taken' ? `Decided by ⟦user⟧: ${row.text}` : `Not adopted by ⟦user⟧: ${row.text}`));
  }

  /** The request slips, for the waiting tray. Nobody asks: they are the user's own. */
  waitingCards(): WaitingCard[] {
    const rows = this.#db.prepare("SELECT d.*, t.topic FROM round_table_slips d JOIN round_tables t ON t.id = d.table_id WHERE d.state = 'waiting' ORDER BY d.asked_at, d.rowid").all() as unknown as Array<Row & { topic: string }>;
    return rows.map((row) => ({
      memberId: '',
      item: { id: row.id, turnId: '', kind: 'question', source: 'hook', createdAt: row.asked_at, summary: row.text, state: 'waiting' },
      soFar: [],
      questId: row.quest_id,
      tableSlip: { id: row.id, projectId: row.project_id, topic: row.topic, text: row.text },
    }));
  }

  // ---- closing -----------------------------------------------------------------------------------

  async close(tableId: string, input: Record<string, unknown>): Promise<{ slips: number; quests: number; wikiPageId: string | null }> {
    const table = this.#o.table(tableId);
    if (table.closedAt !== null || this.#closing.has(tableId)) throw conflict('round_table_closed', 'This round table was closed.');
    if (table.state === 'running') throw conflict('round_table_running', 'This round table is still under way.');
    const language: Language = input['language'] === 'en' ? 'en' : 'zh-TW';
    const list = (value: unknown) => (Array.isArray(value) ? (value as Array<Record<string, unknown>>).slice(0, 50) : []);
    // All of it is looked at before any of it is made.
    const slips = list(input['slips']).map((one) => {
      const text = this.#text(one['text']);
      const questId = typeof one['questId'] === 'string' && one['questId'] !== '' ? one['questId'] : null;
      return { id: newId('rtd'), text, questId, blockId: null as string | null, blockText: '' };
    });
    const todos = list(input['todos']).map((one) => {
      const memberId = typeof one['memberId'] === 'string' && one['memberId'] !== '' ? one['memberId'] : null;
      return { text: this.#text(one['text']), memberId };
    });
    const check = () => {
      for (const { questId } of slips) {
        const quest = questId === null ? null : this.#o.quest(questId);
        if (quest === null) continue;
        if (!quest || quest.projectId !== table.projectId) throw notFound('quest_not_found', 'No such quest.');
        if (quest.acceptedAt !== null) throw conflict('quest_finished', 'This quest is finished.');
      }
      for (const { memberId } of todos) if (memberId !== null && !this.#o.memberIn(memberId, table.projectId)) throw notFound('member_not_found', 'No such member.');
    };
    check();
    this.#closing.add(tableId);
    try {
      // The page first: what it cannot hold (something shaped like a password) is said before anything else is made. One left by
      // a try that never came to its end goes first.
      if (table.wikiPageId !== null) {
        if (this.#o.wiki.hasPage(table.wikiPageId)) this.#o.wiki.removePage(table.wikiPageId);
        this.#page(tableId, null);
      }
      const pageId = input['wiki'] === true ? await this.#write(table, slips, todos, language) : null;
      // Writing took a moment: what was looked at may be another now.
      try {
        check();
        if (this.#o.table(tableId).closedAt !== null) throw conflict('round_table_closed', 'This round table was closed.');
      } catch (error) {
        if (pageId !== null) this.#o.wiki.removePage(pageId);
        this.#page(tableId, null);
        throw error;
      }
      // All of it or none of it; members are told only once it is all there.
      const given: Array<{ questId: string; memberId: string }> = [];
      this.#db.exec('BEGIN');
      try {
        this.#db.prepare('UPDATE round_tables SET closed_at = ?, seen = 1 WHERE id = ?').run(this.#now(), tableId);
        const insert = this.#db.prepare("INSERT INTO round_table_slips (id, table_id, project_id, text, quest_id, state, block_id, block_text, language, asked_at) VALUES (?, ?, ?, ?, ?, 'waiting', ?, ?, ?, ?)");
        for (const one of slips) insert.run(one.id, tableId, table.projectId, one.text, one.questId, one.blockId, one.blockText, language, this.#now());
        for (const one of todos) {
          const questId = this.#o.keepForUser(table.projectId, [...one.text.split('\n')[0]!].slice(0, 120).join(''), one.text);
          if (one.memberId) given.push({ questId, memberId: one.memberId });
        }
        this.#db.exec('COMMIT');
      } catch (error) {
        this.#db.exec('ROLLBACK');
        throw error;
      }
      for (const one of slips) if (one.questId) this.#tell(one.questId, (words, title) => words.hold(title, one.text));
      // One that cannot be given any more stays in the user's hands.
      for (const one of given) {
        try {
          this.#o.give(one.questId, one.memberId);
        } catch {
          continue;
        }
      }
      this.#changed(table);
      return { slips: slips.length, quests: todos.length, wikiPageId: pageId };
    } finally {
      this.#closing.delete(tableId);
    }
  }

  #page(tableId: string, pageId: string | null): void {
    this.#db.prepare('UPDATE round_tables SET wiki_page_id = ? WHERE id = ?').run(pageId, tableId);
  }

  /** Every member who works on a quest: who holds it, and who holds a part of it that is not back. Not a service member: no terminal. */
  #tell(questId: string, say: (words: (typeof WORDS)[Language], title: string) => string): void {
    const quest = this.#o.quest(questId);
    if (!quest) return;
    for (const one of [{ id: questId, ...quest }, ...this.#o.partsOf(questId)]) {
      this.#o.questChanged(one.id);
      if (one.holderMemberId && one.acceptedAt === null) this.#o.tell(one.holderMemberId, say(WORDS[this.#o.languageOf(one.holderMemberId)], one.title));
    }
  }

  #changed(table: { id: string; projectId: string }): void {
    this.#o.events.publish('roundtable.changed', table.id, { projectId: table.projectId, tableId: table.id });
    this.#o.events.publish('sheet.changed', table.id, {});
    this.#o.events.publish('desk.changed', table.id, {});
  }

  async #write(table: RoundTable, slips: Array<{ text: string; blockId: string | null; blockText: string }>, todos: Array<{ text: string }>, language: Language): Promise<string> {
    const words = WORDS[language];
    const pageId = this.#o.wiki.createPage(table.projectId, [...words.title(table.topic)].slice(0, 80).join(''), language);
    // Known at once: shut down in the middle of it, the next try takes this one away.
    this.#page(table.id, pageId);
    try {
      const add = async (text: string, turnId: string | null = null) => {
        let last = '';
        for (const piece of pieces(text)) last = await this.#o.wiki.addBlock(pageId, piece, 'text', turnId === null ? null : `${table.id}#${turnId}`);
        return last;
      };
      const head = (text: string) => this.#o.wiki.addBlock(pageId, text, 'heading', null);
      if ([...words.title(table.topic)].length > 80) await add(table.topic);
      if (slips.length > 0) await head(words.decided);
      for (const one of slips) {
        one.blockText = words.waiting(one.text);
        one.blockId = await add(one.blockText);
      }
      if (todos.length > 0) {
        await head(words.todos);
        await add(todos.map((one) => `- ${one.text}`).join('\n'));
      }
      const verdict = table.verdict;
      if (verdict) {
        await head(words.verdict);
        const turnId = table.turns.findLast((turn) => turn.seatId === null)?.id ?? null;
        const part = (name: string, lines: string[]) => (lines.filter(Boolean).length > 0 ? `${name}\n${lines.filter(Boolean).map((line) => `- ${line}`).join('\n')}` : '');
        await add(
          [
            part(words.recommendation, [verdict.recommendation.text]),
            part(words.consensus, verdict.consensus.map((item) => item.point)),
            part(words.disagreements, verdict.disagreements.map((item) => `${item.issue}：${item.positions.map((position) => `${position.who}「${position.stance}」`).join('；')}`)),
            part(words.open, verdict.open_questions.map((item) => item.text)),
          ]
            .filter(Boolean)
            .join('\n\n'),
          turnId,
        );
      }
      for (const step of table.steps) {
        const turns = table.turns.filter((turn) => turn.seatId !== null && ROUND_STEP[turn.round] === step);
        if (turns.length === 0) continue;
        await head(words.steps[step] ?? step);
        for (const turn of turns) {
          const points = table.points.filter((point) => point.turnId === turn.id);
          const lines = points.map((point) => `- ${point.text}（${point.source ? point.source.title : words.view}）`);
          await add(`${table.seats.find((seat) => seat.id === turn.seatId)?.name ?? ''}\n${lines.length > 0 ? lines.join('\n') : turn.text}`, turn.id);
        }
      }
      return pageId;
    } catch (error) {
      this.#o.wiki.removePage(pageId);
      this.#page(table.id, null);
      throw error;
    }
  }

  // ---- the user's stamp --------------------------------------------------------------------------

  async answer(slipId: string, take: boolean): Promise<void> {
    const row = this.#db.prepare('SELECT * FROM round_table_slips WHERE id = ?').get(slipId) as unknown as Row | undefined;
    if (!row) throw notFound('slip_not_found', 'No such slip.');
    const done = this.#db.prepare("UPDATE round_table_slips SET state = ?, answered_at = ? WHERE id = ? AND state = 'waiting'").run(take ? 'taken' : 'dropped', this.#now(), slipId);
    if (done.changes === 0) throw conflict('slip_answered', 'This has already been decided.');
    if (row.quest_id) {
      const still = this.holds(row.quest_id, this.#o.quest(row.quest_id)?.parentId ?? null);
      this.#tell(row.quest_id, (words, title) => `${take ? words.tellTaken(row.text) : words.tellDropped(row.text)}${still ? words.still(title) : words.goOn(title)}`);
    }
    this.#changed({ id: row.table_id, projectId: row.project_id });
    try {
      this.onDecided?.({ slipId: row.id, tableId: row.table_id, projectId: row.project_id, text: row.text, questId: row.quest_id, take });
    } catch (error) {
      console.error('[core] the decision wall could not record a slip', error);
    }
    await this.#record(row, take).catch(() => undefined);
  }

  /** The wiki page says what came of it: in place, or under it when the user has changed those words since. */
  async #record(row: Row, take: boolean): Promise<void> {
    const block = row.block_id ? this.#o.wiki.blockText(row.block_id) : null;
    if (!block) return;
    const words = WORDS[row.language];
    const text = take ? words.taken(row.text) : words.dropped(row.text);
    if (block.text === row.block_text) await this.#o.wiki.editBlock(row.block_id!, text);
    else await this.#o.wiki.addBlock(block.pageId, text, 'text', null, row.block_id!);
  }
}

const ROUND_STEP: Record<number, string> = { 1: 'draft', 2: 'critique', 3: 'rebuttal', 5: 'swap', 6: 'failure', 7: 'outside' };
