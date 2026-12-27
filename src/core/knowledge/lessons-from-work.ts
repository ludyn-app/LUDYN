import { randomBytes } from 'node:crypto';
import type { DatabaseSync } from 'node:sqlite';
import { conflict, notFound, unprocessable } from '../errors.ts';
import type { EventHub } from '../events.ts';
import type { Teamwork } from '../teamwork/teamwork.ts';
import type { Via } from '../../shared/api-types.ts';
import { MAX_CLAIM, MAX_DETAIL, type Shelf } from './shelf.ts';
import { StudioShelf } from './studio.ts';

// What the work itself teaches: the reason the boss sends work back, the problems a member found, a note from the
// boss's own play, and an estimate against what it really came to. Each can become a lesson; LUDYN assembles the words
// from what was said, it never rewrites them. The member who wrote or turned in the work fills in the rest with
// shape_lesson.

/** At most this many findings, estimates and measured values in one turn-in. */
export const PER_TURN_IN = 10;
/** A finding's one sentence, and its expected and actual, at most this many characters (what ≤ 200). */
export const FINDING_TEXT = MAX_CLAIM;
/** An estimate's what and unit, at most this many characters. */
export const ESTIMATE_WHAT = 40;
export const ESTIMATE_UNIT = 10;
/** An actual this far from its estimate, either way, asks the boss whether to keep it (25%). */
export const GAP = 0.25;
// A reason for sending back shorter than SHORT_REASON, kept as a lesson, gets a hint in the window (6).
export { SHORT_REASON } from '../../shared/lessons-from-work.ts';

/** What the member is told when LUDYN asks it to fill in a lesson kept from a send-back. */
export const shapeAskSentence = (lessonId: string) =>
  `⟦user⟧把這次的原因記成心得 lesson:${lessonId}，請用 \`shape_lesson\` 補上標題、情境、觸發。/ ⟦User⟧ kept this reason as lesson:${lessonId}; fill in its title, situation and trigger with \`shape_lesson\`.`;
/** The same for an estimate against the actual: its detail is the member's too. */
export const estimateShapeSentence = (lessonId: string) =>
  `LUDYN 把這次預估和實際的差距記成心得 lesson:${lessonId}，請用 \`shape_lesson\` 補上標題、情境、觸發和細節。/ LUDYN kept the gap between this estimate and the actual as lesson:${lessonId}; fill in its title, situation, trigger and detail with \`shape_lesson\`.`;
/** The same for a note from the boss's own play. */
export const playNoteShapeSentence = (lessonId: string) =>
  `⟦user⟧把試玩時的發現記成心得 lesson:${lessonId}，請用 \`shape_lesson\` 補上標題、情境、觸發。/ ⟦User⟧ kept something found in play as lesson:${lessonId}; fill in its title, situation and trigger with \`shape_lesson\`.`;

/** Where a lesson made from the work points: a stamp on a quest's trail. */
const stampRef = (questId: string, sequence: number) => `quest:${questId}#${sequence}`;

export interface Finding {
  what: string;
  steps: string;
  expected: string;
  actual: string;
}

export interface EstimateInput {
  what: string;
  value: number;
  unit: string;
  /** The goal it answers and the simulation it comes from, if any. */
  from?: { runId: string | null; outputKey: string | null; goalId: string; low: number | null; high: number | null };
}

/** What a turn-in carries besides the note, read before it is handed over: a bad one refuses the call, nothing changes. */
export interface TurnInExtras {
  findings: Finding[];
  estimates: EstimateInput[];
}

interface DeskRow {
  id: string;
  kind: string;
  quest_id: string | null;
  member_id: string | null;
  handled_at: string | null;
}

interface EstimateRow {
  id: string;
  project_id: string;
  quest_id: string;
  member_id: string;
  stamp_sequence: number;
  what: string;
  value: number;
  unit: string;
  at: string;
  decided_actual: number | null;
  decision: 'kept' | 'dismissed' | null;
  lesson_id: string | null;
  run_id: string | null;
  goal_id: string | null;
  low: number | null;
  high: number | null;
}

interface ActualRow {
  id: number;
  estimate_id: string;
  value: number;
  how: string;
  by_kind: 'member' | 'boss';
  by_id: string;
  quest_id: string | null;
  stamp_sequence: number | null;
  at: string;
}

export interface LessonsFromWorkOptions {
  db: DatabaseSync;
  shelf: Shelf;
  teamwork: Teamwork;
  events: EventHub;
  /** Whether a member is still on the team (one removed is asked nothing). */
  memberExists(memberId: string): boolean;
  now?: () => string;
}

const textOf = (value: unknown) => (typeof value === 'string' ? value.trim() : '');
const length = (text: string) => [...text].length;
const lessonIdOf = (ref: unknown) => {
  const text = textOf(ref);
  return text.startsWith('lesson:') ? text.slice(7) : text;
};

/** "+133%" or "-17%". */
const percent = (estimate: number, actual: number) => {
  const n = Math.round(((actual - estimate) / estimate) * 100);
  return `${n > 0 ? '+' : ''}${n}%`;
};

export class LessonsFromWork {
  readonly #db: DatabaseSync;
  readonly #o: LessonsFromWorkOptions;
  readonly #now: () => string;

  constructor(options: LessonsFromWorkOptions) {
    this.#db = options.db;
    this.#o = options;
    this.#now = options.now ?? (() => new Date().toISOString());
  }

  /**
   * A project removed: what this module kept for it goes too, none of it archived. Run before its lessons and quests
   * are deleted: the asks are found through its lessons. Findings, estimates and actuals would also go with the quests
   * (foreign keys); they are deleted here all the same.
   */
  forgetProject(projectId: string): void {
    this.#db.prepare('DELETE FROM lesson_shape_asks WHERE lesson_id IN (SELECT id FROM lessons WHERE project_id = ?)').run(projectId);
    this.#db.prepare('DELETE FROM estimate_actuals WHERE estimate_id IN (SELECT id FROM quest_estimates WHERE project_id = ?)').run(projectId);
    this.#db.prepare('DELETE FROM quest_estimates WHERE project_id = ?').run(projectId);
    this.#db.prepare('DELETE FROM quest_findings WHERE quest_id IN (SELECT id FROM quests WHERE project_id = ?)').run(projectId);
  }

  // ---- what a quest used ---------------------------------------------------------------------

  /**
   * The lessons used in a quest and its parts: those a member pulled in full or was given as a rule; one only seen in
   * the catalog or a search was not used. Each once, first use first.
   */
  usedLessons(questId: string): Array<{ lessonId: string; title: string; studio: boolean }> {
    const rows = this.#db
      .prepare(
        `SELECT lesson_id, MIN(id) AS first FROM lesson_uses
         WHERE way IN ('rule', 'pull') AND quest_id IN (SELECT id FROM quests WHERE id = ? OR parent_id = ?)
         GROUP BY lesson_id ORDER BY first`,
      )
      .all(questId, questId) as Array<{ lesson_id: string }>;
    const used: Array<{ lessonId: string; title: string; studio: boolean }> = [];
    for (const row of rows) {
      const title = this.#titleOf(row.lesson_id);
      if (title !== null) used.push({ lessonId: row.lesson_id, title, studio: StudioShelf.isStudioId(row.lesson_id) });
    }
    return used;
  }

  /** A lesson's title now; null when it is gone. */
  #titleOf(lessonId: string): string | null {
    try {
      if (StudioShelf.isStudioId(lessonId)) return this.#o.shelf.studio?.entry(lessonId).content.title ?? null;
      return this.#o.shelf.lesson(lessonId).title;
    } catch {
      return null;
    }
  }

  // ---- sending back ---------------------------------------------------------------------

  /**
   * The desk's 退回再做: sends the turn-in back as before, then, if asked, keeps the reason as a lesson (rule or
   * pitfall, the boss's words, confirmed) and records that the boss said which used lessons did it. What is asked is
   * checked first: a bad one sends nothing back.
   */
  async sendBack(itemId: string, input: Record<string, unknown>, via: Via = 'desktop') {
    const item = this.#item(itemId);
    const remember = input['remember'];
    if (remember !== undefined && remember !== null && remember !== 'rule' && remember !== 'pitfall') throw unprocessable('invalid_kind', 'remember is "rule" or "pitfall".');
    const blame = this.#blamed(item, input['blame']);
    const quest = this.#o.teamwork.sendBack(itemId, input, via);
    const projectId = quest.projectId;
    const text = textOf(input['text']);
    const sequence = this.#lastStamp(quest.id, 'sent-back');
    for (const lessonId of blame) {
      this.#o.shelf.doubtByBoss(projectId, lessonId, text);
      this.#o.shelf.record.blamed(projectId, lessonId, quest.id);
    }
    let keptLesson: string | null = null;
    let lessonRefused: string | null = null;
    if (remember === 'rule' || remember === 'pitfall') {
      // The claim is the reason word for word; past 200 characters, its start, and the whole of it in the detail.
      const claim = [...text].slice(0, MAX_CLAIM).join('');
      const detail = length(text) > MAX_CLAIM ? [...text].slice(0, MAX_DETAIL).join('') : '';
      try {
        const put = await this.#o.shelf.put(projectId, { claim, detail, kind: remember, sources: [{ kind: 'user_said', ref: stampRef(quest.id, sequence) }] }, { kind: 'user', id: '' });
        if ('lessonId' in put) {
          keptLesson = put.lessonId;
          if (item.member_id) {
            this.#o.shelf.askShape(put.lessonId, item.member_id, 'fields');
            this.#o.teamwork.notice(item.member_id, shapeAskSentence(put.lessonId));
          }
        }
      } catch (error) {
        // Sent back all the same; the window says why the reason was not kept.
        lessonRefused = error instanceof Error && 'code' in error ? String((error as { code: unknown }).code) : 'not_kept';
      }
    }
    return { ...quest, keptLesson, lessonRefused, blamed: blame };
  }

  /** The lessons the boss said did it: only lessons used in this quest; anything else refuses the send-back. */
  #blamed(item: DeskRow, raw: unknown): string[] {
    if (raw === undefined || raw === null) return [];
    if (!Array.isArray(raw)) throw unprocessable('invalid_blame', 'blame is a list of lesson ids.');
    const used = new Set(this.usedLessons(item.quest_id!).map((lesson) => lesson.lessonId));
    const ids = [...new Set(raw.map(lessonIdOf))];
    const stray = ids.filter((id) => !used.has(id));
    if (stray.length > 0) throw unprocessable('invalid_blame', `Not used in this quest: ${stray.map((id) => `lesson:${id}`).join(', ')}.`);
    return ids;
  }

  /** An open turn-in on the desk; anything else is left to Teamwork to refuse in its own words. */
  #item(itemId: string): DeskRow {
    const row = this.#db.prepare('SELECT id, kind, quest_id, member_id, handled_at FROM desk_items WHERE id = ?').get(itemId) as unknown as DeskRow | undefined;
    if (!row) throw notFound('desk_item_not_found', 'No such item on the desk.');
    if (row.handled_at !== null) throw conflict('already_handled', 'This has already been dealt with.');
    if (row.kind !== 'turned-in' || row.quest_id === null) throw conflict('wrong_kind', 'This cannot be done with this item.');
    return row;
  }

  #lastStamp(questId: string, ...kinds: string[]): number {
    return (this.#db.prepare(`SELECT MAX(sequence) AS n FROM stamps WHERE quest_id = ? AND kind IN (${kinds.map(() => '?').join(', ')})`).get(questId, ...kinds) as { n: number }).n;
  }

  // ---- turning in ----------------------------------------------------------------

  /** Reads findings and estimates of a turn-in (kind "done") before it is handed over; a bad one refuses the call. */
  readTurnIn(args: Record<string, unknown>): TurnInExtras {
    const list = (name: string) => {
      const raw = args[name];
      if (raw === undefined || raw === null) return [];
      if (!Array.isArray(raw)) throw unprocessable(`invalid_${name}`, `${name} is a list.`);
      if (raw.length > PER_TURN_IN) throw unprocessable(`invalid_${name}`, `At most ${PER_TURN_IN} ${name} in one turn-in.`);
      return raw.map((item) => (item && typeof item === 'object' ? (item as Record<string, unknown>) : {}));
    };
    const findings = list('findings').map((item, index) => {
      const finding = { what: textOf(item['what']), steps: textOf(item['steps']), expected: textOf(item['expected']), actual: textOf(item['actual']) };
      if (finding.what === '' || length(finding.what) > FINDING_TEXT) throw unprocessable('invalid_findings', `findings[${index}].what: one sentence of 1 to ${FINDING_TEXT} characters.`);
      if (length(finding.expected) > FINDING_TEXT || length(finding.actual) > FINDING_TEXT) throw unprocessable('invalid_findings', `findings[${index}]: expected and actual are at most ${FINDING_TEXT} characters each.`);
      if (length(finding.steps) > MAX_DETAIL) throw unprocessable('invalid_findings', `findings[${index}].steps: at most ${MAX_DETAIL} characters.`);
      return finding;
    });
    const estimates = list('estimates').map((item, index) => {
      const estimate = { what: textOf(item['what']), value: Number(item['value']), unit: textOf(item['unit']) };
      if (estimate.what === '' || length(estimate.what) > ESTIMATE_WHAT) throw unprocessable('invalid_estimates', `estimates[${index}].what: 1 to ${ESTIMATE_WHAT} characters.`);
      if (typeof item['value'] !== 'number' || !Number.isFinite(estimate.value)) throw unprocessable('invalid_estimates', `estimates[${index}].value is a number.`);
      if (estimate.unit === '' || length(estimate.unit) > ESTIMATE_UNIT) throw unprocessable('invalid_estimates', `estimates[${index}].unit: 1 to ${ESTIMATE_UNIT} characters.`);
      return estimate;
    });
    return { findings, estimates };
  }

  /**
   * Keeps what a turn-in carried, once it went through: its findings and estimates on the stamp it left, and each
   * measured value against an estimate of the same project. A measured value that does not fit is refused alone.
   */
  keepTurnIn(memberId: string, questId: string, extras: TurnInExtras, measuredRaw: unknown): { estimates: string[]; measuredRefused: Array<{ estimate: string; reason: string }> } {
    const quest = this.#o.teamwork.get(questId);
    const sequence = (this.#db.prepare("SELECT MAX(sequence) AS n FROM stamps WHERE quest_id = ? AND actor = ? AND kind IN ('turned-in', 'part-back')").get(questId, memberId) as { n: number | null }).n;
    if (sequence === null) return { estimates: [], measuredRefused: [] };
    const now = this.#now();
    extras.findings.forEach((finding, index) => {
      this.#db.prepare('INSERT INTO quest_findings (quest_id, member_id, stamp_sequence, number, what, steps, expected, actual) VALUES (?, ?, ?, ?, ?, ?, ?, ?)').run(questId, memberId, sequence, index + 1, finding.what, finding.steps, finding.expected, finding.actual);
    });
    const estimates = extras.estimates.map((estimate) => {
      const id = `est_${randomBytes(6).toString('hex')}`;
      this.#db.prepare('INSERT INTO quest_estimates (id, project_id, quest_id, member_id, stamp_sequence, what, value, unit, at, run_id, output_key, goal_id, low, high) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)').run(id, quest.projectId, questId, memberId, sequence, estimate.what, estimate.value, estimate.unit, now, estimate.from?.runId ?? null, estimate.from?.outputKey ?? null, estimate.from?.goalId ?? null, estimate.from?.low ?? null, estimate.from?.high ?? null);
      return id;
    });
    const measuredRefused: Array<{ estimate: string; reason: string }> = [];
    const measured = Array.isArray(measuredRaw) ? (measuredRaw as unknown[]).slice(0, PER_TURN_IN) : [];
    if (Array.isArray(measuredRaw) && measuredRaw.length > PER_TURN_IN) measuredRefused.push({ estimate: '', reason: `At most ${PER_TURN_IN} measured values in one turn-in; the rest were not kept.` });
    for (const raw of measured) {
      const item = raw && typeof raw === 'object' ? (raw as Record<string, unknown>) : {};
      const estimateId = textOf(item['estimate']);
      const estimate = this.#estimate(estimateId);
      const how = textOf(item['how']);
      if (!estimate || estimate.project_id !== quest.projectId) measuredRefused.push({ estimate: estimateId, reason: 'No estimate with this id in your project. quest_read shows a quest\'s estimates.' });
      else if (typeof item['value'] !== 'number' || !Number.isFinite(item['value'])) measuredRefused.push({ estimate: estimateId, reason: 'value is a number, in the unit of the estimate.' });
      else if (length(how) > FINDING_TEXT) measuredRefused.push({ estimate: estimateId, reason: `how is one sentence of at most ${FINDING_TEXT} characters.` });
      else this.#addActual(estimate, item['value'], how, { kind: 'member', id: memberId }, questId, sequence);
    }
    return { estimates, measuredRefused };
  }

  // ---- taking a turn-in ----------------------------------------------------------------

  /** The findings of a quest's latest turn-in, numbered as the member listed them. */
  findings(questId: string) {
    const rows = this.#db
      .prepare('SELECT * FROM quest_findings WHERE quest_id = ? AND stamp_sequence = (SELECT MAX(stamp_sequence) FROM quest_findings WHERE quest_id = ?) ORDER BY number')
      .all(questId, questId) as Array<{ member_id: string; stamp_sequence: number; number: number; what: string; steps: string; expected: string; actual: string; lesson_id: string | null }>;
    return rows.map((row) => ({ number: row.number, memberId: row.member_id, stamp: row.stamp_sequence, what: row.what, steps: row.steps, expected: row.expected, actual: row.actual, lessonId: row.lesson_id }));
  }

  /** The findings the boss ticked, checked: what accept() refuses, refused before an asset order's files are moved. */
  readKeep(itemId: string, input: Record<string, unknown>) {
    const item = this.#item(itemId);
    const raw = input['keep_findings'];
    if (raw !== undefined && raw !== null && !Array.isArray(raw)) throw unprocessable('invalid_findings', 'keep_findings is a list.');
    const listed = this.findings(item.quest_id!);
    return ((raw as unknown[] | undefined) ?? []).map((entry) => {
      const one = entry && typeof entry === 'object' ? (entry as Record<string, unknown>) : {};
      const kind: unknown = one['kind'] === undefined ? 'result' : one['kind'];
      if (kind !== 'result' && kind !== 'pitfall') throw unprocessable('invalid_kind', 'A finding is kept as a result or a pitfall, not a rule.');
      const finding = listed.find((candidate) => candidate.number === Number(one['number']));
      if (!finding) throw unprocessable('invalid_findings', `This turn-in has no finding ${String(one['number'])}.`);
      return { finding, kind: kind as 'result' | 'pitfall' };
    });
  }

  /**
   * The desk's 收下: takes the turn-in as before, then keeps the findings the boss ticked as lessons, written by the
   * member and confirmed. A finding becomes a result or a pitfall, never a rule: any other kind refuses the call before
   * anything is taken or kept.
   */
  async accept(itemId: string, input: Record<string, unknown>, via: Via = 'desktop', placed?: string[]) {
    const keep = this.readKeep(itemId, input);
    // With `to`, what a service member turned in is taken and given on: the quest goes on instead of being finished.
    const to = input['to'];
    if (to !== undefined && to !== null && typeof to !== 'string') throw unprocessable('invalid_target', 'to is the ID of a member or a service member.');
    // `placed`: an asset order's files, already in the project and looked at there (src/core/service/orders.ts).
    const quest = typeof to === 'string' ? this.#o.teamwork.acceptAndGive(itemId, to, via, placed) : this.#o.teamwork.accept(itemId, via, placed !== undefined, placed);
    const keptLessons: string[] = [];
    const notKept: Array<{ number: number; reason: string }> = [];
    for (const { finding, kind } of keep) {
      try {
        const put = await this.#o.shelf.put(
          quest.projectId,
          { ...findingWords(finding), kind, sources: [{ kind: 'test', ref: stampRef(quest.id, finding.stamp) }] },
          { kind: 'user', id: '' },
          { writer: { kind: 'member', id: finding.memberId } },
        );
        if ('lessonId' in put) {
          keptLessons.push(put.lessonId);
          this.#db.prepare('UPDATE quest_findings SET lesson_id = ? WHERE quest_id = ? AND stamp_sequence = ? AND number = ?').run(put.lessonId, quest.id, finding.stamp, finding.number);
        }
      } catch (error) {
        notKept.push({ number: finding.number, reason: error instanceof Error && 'code' in error ? String((error as { code: unknown }).code) : 'not_kept' });
      }
    }
    return { ...quest, keptLessons, notKept };
  }

  // ---- the boss's own play -------------------------------------------------------------

  /**
   * A note from the boss's own play (試玩筆記): a confirmed result. On a quest, its trail gets a lesson-noted stamp and
   * the member holding it is asked to fill it in; on none, nobody is, and the title is the note's start.
   */
  async playNote(projectId: string, input: Record<string, unknown>, via: Via = 'desktop') {
    const text = textOf(input['text']);
    if (text === '' || length(text) > MAX_CLAIM) throw unprocessable('invalid_claim', `A play note is one sentence of 1 to ${MAX_CLAIM} characters.`);
    const questId = textOf(input['questId']);
    const quest = questId === '' ? null : this.#o.teamwork.get(questId);
    if (quest && quest.projectId !== projectId) throw unprocessable('other_project', 'That quest is in another project.');
    const put = await this.#o.shelf.put(projectId, { claim: text, kind: 'result', sources: [{ kind: 'user_said', ref: quest ? `quest:${quest.id}` : 'play-note' }] }, { kind: 'user', id: '' });
    if (!('lessonId' in put)) throw conflict('not_kept', 'The note was not kept.');
    if (quest) {
      this.#o.teamwork.noteLesson(quest.id, put.lessonId, via);
      if (quest.holderMemberId) {
        this.#o.shelf.askShape(put.lessonId, quest.holderMemberId, 'fields');
        this.#o.teamwork.notice(quest.holderMemberId, playNoteShapeSentence(put.lessonId));
      }
    }
    return { lessonId: put.lessonId, questId: quest?.id ?? null };
  }

  // ---- estimates against the actual ------------------------------------------------------

  #estimate(id: string): EstimateRow | undefined {
    return this.#db.prepare('SELECT * FROM quest_estimates WHERE id = ?').get(id) as unknown as EstimateRow | undefined;
  }

  #actuals(estimateId: string): ActualRow[] {
    return this.#db.prepare('SELECT * FROM estimate_actuals WHERE estimate_id = ? ORDER BY id').all(estimateId) as unknown as ActualRow[];
  }

  #addActual(estimate: EstimateRow, value: number, how: string, by: { kind: 'member' | 'boss'; id: string }, questId: string | null, sequence: number | null): void {
    this.#db.prepare('INSERT INTO estimate_actuals (estimate_id, value, how, by_kind, by_id, quest_id, stamp_sequence, at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)').run(estimate.id, value, how, by.kind, by.id, questId, sequence, this.#now());
    this.#o.events.publish('desk.changed', estimate.id, {});
  }

  /** How far the latest actual is from the estimate (|actual − estimate| / estimate); null when there is none or it is 0. */
  static gapOf(estimate: number, actual: number | undefined): number | null {
    if (actual === undefined || estimate === 0) return null;
    return Math.abs(actual - estimate) / Math.abs(estimate);
  }

  #view(row: EstimateRow) {
    const actuals = this.#actuals(row.id);
    const latest = actuals.at(-1);
    const gap = LessonsFromWork.gapOf(row.value, latest?.value);
    return {
      id: row.id,
      questId: row.quest_id,
      memberId: row.member_id,
      what: row.what,
      value: row.value,
      unit: row.unit,
      at: row.at,
      actual: latest ? { value: latest.value, how: latest.how, by: latest.by_kind, at: latest.at } : null,
      actuals: actuals.length,
      gap,
      // The desk asks once for each actual far enough off; 記住 or 不用 answers it until another one comes.
      asks: gap !== null && gap > GAP && latest!.id !== row.decided_actual,
      decision: row.decision,
      lessonId: row.lesson_id,
      runId: row.run_id,
      goalId: row.goal_id,
      low: row.low,
      high: row.high,
    };
  }

  /** A quest's estimates with their latest actual (差事頁's 預估 and quest_read). */
  estimates(questId: string) {
    return (this.#db.prepare('SELECT * FROM quest_estimates WHERE quest_id = ? ORDER BY at, rowid').all(questId) as unknown as EstimateRow[]).map((row) => this.#view(row));
  }

  /** The boss types what an estimate came to (填實際值), in the estimate's unit. */
  addActualByBoss(estimateId: string, input: Record<string, unknown>) {
    const estimate = this.#estimate(estimateId);
    if (!estimate) throw notFound('estimate_not_found', 'No such estimate.');
    if (typeof input['value'] !== 'number' || !Number.isFinite(input['value'])) throw unprocessable('invalid_value', 'value is a number, in the unit of the estimate.');
    const how = textOf(input['how']);
    if (length(how) > FINDING_TEXT) throw unprocessable('text_too_long', `how is one sentence of at most ${FINDING_TEXT} characters.`);
    this.#addActual(estimate, input['value'], how, { kind: 'boss', id: 'boss' }, null, null);
    return this.#view(this.#estimate(estimateId)!);
  }

  /** The desk's lines: an estimate whose latest actual is more than GAP off and not yet answered. */
  deskLines() {
    const rows = this.#db.prepare('SELECT * FROM quest_estimates WHERE id IN (SELECT estimate_id FROM estimate_actuals) ORDER BY at, rowid').all() as unknown as EstimateRow[];
    return rows.map((row) => ({ projectId: row.project_id, ...this.#view(row) })).filter((line) => line.asks);
  }

  /**
   * 記住 on a desk line: a confirmed result in LUDYN's fixed words, its sources the turn-ins that gave the estimate and
   * the actual; the member who estimated is asked to fill it in, its detail too.
   */
  async keepGap(estimateId: string) {
    const estimate = this.#open(estimateId);
    const actual = this.#actuals(estimateId).at(-1)!;
    const claim = `${estimate.what}：預估 ${estimate.value} ${estimate.unit}，實際 ${actual.value} ${estimate.unit}（${percent(estimate.value, actual.value)}）`;
    const sources = [
      { kind: 'test', ref: stampRef(estimate.quest_id, estimate.stamp_sequence) },
      actual.quest_id !== null && actual.stamp_sequence !== null ? { kind: 'test', ref: stampRef(actual.quest_id, actual.stamp_sequence) } : { kind: 'user_said', ref: `quest:${estimate.quest_id}` },
    ];
    const put = await this.#o.shelf.put(estimate.project_id, { claim, kind: 'result', sources }, { kind: 'user', id: '' });
    if (!('lessonId' in put)) throw conflict('not_kept', 'Not kept.');
    this.#db.prepare("UPDATE quest_estimates SET decided_actual = ?, decision = 'kept', lesson_id = ? WHERE id = ?").run(actual.id, put.lessonId, estimateId);
    if (this.#o.memberExists(estimate.member_id)) {
      this.#o.shelf.askShape(put.lessonId, estimate.member_id, 'estimate');
      this.#o.teamwork.notice(estimate.member_id, estimateShapeSentence(put.lessonId));
    }
    this.#o.events.publish('desk.changed', estimateId, {});
    return { lessonId: put.lessonId, claim };
  }

  /** 不用 on a desk line: not asked again until another actual is far off. */
  dismissGap(estimateId: string): void {
    const estimate = this.#open(estimateId);
    const actual = this.#actuals(estimateId).at(-1)!;
    this.#db.prepare("UPDATE quest_estimates SET decided_actual = ?, decision = 'dismissed' WHERE id = ?").run(actual.id, estimate.id);
    this.#o.events.publish('desk.changed', estimateId, {});
  }

  #open(estimateId: string): EstimateRow {
    const estimate = this.#estimate(estimateId);
    if (!estimate) throw notFound('estimate_not_found', 'No such estimate.');
    if (!this.#view(estimate).asks) throw conflict('not_asked', 'This estimate has no gap waiting for an answer.');
    return estimate;
  }
}

/**
 * A finding in LUDYN's fixed words: "<what>（預期：<expected>；實際：<actual>）", the parts not given left out, and the steps
 * as the detail. Past 200 characters, the claim is the what alone and the rest goes to the detail.
 */
export function findingWords(finding: Pick<Finding, 'what' | 'steps' | 'expected' | 'actual'>): { claim: string; detail: string } {
  const parts = [finding.expected !== '' ? `預期：${finding.expected}` : '', finding.actual !== '' ? `實際：${finding.actual}` : ''].filter(Boolean);
  const whole = parts.length > 0 ? `${finding.what}（${parts.join('；')}）` : finding.what;
  if (length(whole) <= MAX_CLAIM) return { claim: whole, detail: finding.steps };
  return { claim: finding.what, detail: [parts.join('\n'), finding.steps].filter(Boolean).join('\n\n').slice(0, MAX_DETAIL) };
}
