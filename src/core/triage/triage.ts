import { realpathSync } from 'node:fs';
import path from 'node:path';
import type { DatabaseSync } from 'node:sqlite';
import type { CliId, TriageMatter, TriagePoints, TriageReady, WaitingCard } from '../../shared/api-types.ts';
import type { DecidedInput } from '../decisions/decision-wall.ts';
import { conflict, notFound, unprocessable } from '../errors.ts';
import type { EventHub } from '../events.ts';
import { newId } from '../ids.ts';

// The assistant's triage. The user hands a request slip or a scrap to the project's resident assistant; she weighs how
// much it touches on four points and hands back a letter with one proposed working rule (small) or a suggested round
// table (big). Nothing takes effect until the user takes it: she can neither take a rule nor answer a member's slip.

/** The member tool she hands it back with. */
export const TRIAGE_TOOL = 'hand_in_triage';
/** Limits on what she writes. */
export const TITLE_LIMIT = 100;
export const BODY_LIMIT = 1000;
export const RULE_LIMIT = 200;
export const SCOPE_LIMIT = 300;
export const NOTE_LIMIT = 300;
export const PATHS_LIMIT = 20;
export const WHY_LIMIT = 500;
/** The role of the project's resident assistant. */
export const ASSISTANT_ROLE = 'assistant';

/** What LUDYN says to her, and how the matter is put. */
const SAY = {
  'zh-TW': {
    ask: (matter: string, tool: string) =>
      `［LUDYN］有一件事要決定：${matter}。請先判斷影響大小，寫出四項依據（會動到的檔、會碰到的隊員、能不能還原、額外花費）。影響小，就寫一封信，附一條方針提案；影響大，就建議開一場圓桌，寫題目和該在桌上的人。用 ${tool} 工具交回來。你不能替⟦user⟧採用，也不能回答隊員的請示單。`,
    rejudged: (table: boolean, why: string) => `［LUDYN］⟦user⟧改判了：這件事${table ? '改成開圓桌' : '改成寫信'}。${why}`.trimEnd(),
    slip: (name: string, questions: string) => `${name}的請示單：${questions}`,
    question: (question: string, options: string[]) => `「${question}」（選項：${options.join('／')}）`,
    scrap: (title: string, body: string) => `紙片「${title}」${body ? `：${body}` : ''}`,
    join: '；',
  },
  en: {
    ask: (matter: string, tool: string) =>
      `[LUDYN] Something needs deciding: ${matter}. First weigh how much it touches and write the four points (files it changes, members it touches, can it be undone, extra cost). If it is small, write a letter with one proposed working rule; if it is big, suggest a round table with the question and who should sit at it. Hand it in with the ${tool} tool. You can't take a proposal for ⟦user⟧, and you can't answer a member's slip.`,
    rejudged: (table: boolean, why: string) => `[LUDYN] ⟦User⟧ weighed it the other way: ${table ? 'make it a round table' : 'make it a letter'}. ${why}`.trimEnd(),
    slip: (name: string, questions: string) => `${name}'s slip: ${questions}`,
    question: (question: string, options: string[]) => `"${question}" (options: ${options.join(' / ')})`,
    scrap: (title: string, body: string) => `the scrap "${title}"${body ? `: ${body}` : ''}`,
    join: '; ',
  },
};

interface Row {
  id: string;
  project_id: string;
  assistant_id: string;
  assistant_name: string;
  source: 'slip' | 'scrap';
  source_ref: string;
  raised_by: string;
  raised_name: string;
  quest_id: string | null;
  quest_title: string | null;
  matter: string;
  state: TriageMatter['state'];
  sent_at: string | null;
  impact: 'small' | 'big' | null;
  title: string;
  body: string;
  points: string;
  rule: string;
  scope: string;
  answers: string;
  rule_edited: string | null;
  table_topic: string;
  table_seats: string;
  rejudged: number;
  why: string;
  lesson_id: string | null;
  lesson_title: string | null;
  table_id: string | null;
  asked_at: string;
  written_at: string | null;
  settled_at: string | null;
}

interface Person {
  id: string;
  name: string;
  projectId: string;
  roleId: string;
  cli: CliId;
}

export interface TriageOptions {
  db: DatabaseSync;
  events: EventHub;
  member(memberId: string): Person | undefined;
  membersOf(projectId: string): Person[];
  projectFolder(projectId: string): string | undefined;
  /** The member's CLI is running. */
  running(memberId: string): boolean;
  /** The member's CLI can use LUDYN's member tools. */
  canHandIn(memberId: string): boolean;
  languageOf(memberId: string): 'zh-TW' | 'en';
  /** A request slip: whose, its questions, and whether it still waits for an answer. */
  slip(itemId: string): { memberId: string; questions: Array<{ question: string; options: string[] }>; waiting: boolean } | null;
  /** The user's answer to a slip, as if clicked: her picks by question, and the rule as the user's own words. */
  answerSlip(itemId: string, answers: Record<string, string>, note: string): void;
  scrap(scrapId: string): { projectId: string; title: string; body: string } | null;
  questOf(memberId: string): { id: string; title: string } | null;
  /** Puts the taken rule on the shelf as a lesson whose source is "a working rule you took". */
  putLesson(projectId: string, claim: string, detail: string, matterId: string): Promise<string>;
  record(input: DecidedInput): void;
  /** Puts a line into the member's terminal when they can take it. */
  tell(memberId: string, text: string): void;
  now?(): string;
}

const OPEN: ReadonlyArray<TriageMatter['state']> = ['asking', 'letter', 'table'];

const text = (value: unknown, name: string, limit: number, required: boolean): string => {
  if (value === undefined || value === null) {
    if (required) throw unprocessable('invalid_input', `${name} is required.`);
    return '';
  }
  if (typeof value !== 'string') throw unprocessable('invalid_input', `${name} must be text.`);
  const trimmed = value.trim();
  if (required && trimmed === '') throw unprocessable('invalid_input', `${name} is required.`);
  if ([...trimmed].length > limit) throw unprocessable('invalid_input', `${name} takes at most ${limit} characters.`);
  return trimmed;
};
const object = (value: unknown): Record<string, unknown> | null => (value !== null && typeof value === 'object' && !Array.isArray(value) ? (value as Record<string, unknown>) : null);
const strings = (value: unknown, name: string, limit: number): string[] => {
  if (value === undefined || value === null) return [];
  if (!Array.isArray(value) || value.some((entry) => typeof entry !== 'string')) throw unprocessable('invalid_input', `${name} must be a list of text.`);
  const list = (value as string[]).map((entry) => entry.trim()).filter(Boolean);
  if (list.length > limit) throw unprocessable('invalid_input', `${name} takes at most ${limit} entries.`);
  return list;
};

export class Triage {
  #o: TriageOptions;
  #db: DatabaseSync;

  constructor(options: TriageOptions) {
    this.#o = options;
    this.#db = options.db;
  }

  #now(): string {
    return this.#o.now?.() ?? new Date().toISOString();
  }

  #changed(projectId: string): void {
    this.#o.events.publish('triage.changed', projectId, { projectId });
    this.#o.events.publish('sheet.changed', projectId, {});
    this.#o.events.publish('desk.changed', projectId, {});
  }

  #row(id: string): Row {
    const row = this.#db.prepare('SELECT * FROM triage_matters WHERE id = ?').get(id) as Row | undefined;
    if (!row) throw notFound('triage_not_found', 'No such matter.');
    return row;
  }

  #present(row: Row): TriageMatter {
    const points = JSON.parse(row.points) as Partial<TriagePoints>;
    return {
      id: row.id,
      projectId: row.project_id,
      assistantId: row.assistant_id,
      assistantName: row.assistant_name,
      source: row.source,
      sourceRef: row.source_ref,
      raisedBy: row.raised_by,
      raisedName: row.raised_name,
      questId: row.quest_id,
      questTitle: row.quest_title,
      matter: JSON.parse(row.matter) as TriageMatter['matter'],
      state: row.state,
      impact: row.impact,
      title: row.title,
      body: row.body,
      points: points.files ? (points as TriagePoints) : null,
      rule: row.rule,
      scope: row.scope,
      answers: JSON.parse(row.answers) as Record<string, string>,
      ruleEdited: row.rule_edited,
      tableTopic: row.table_topic,
      tableSeats: JSON.parse(row.table_seats) as TriageMatter['tableSeats'],
      rejudged: row.rejudged === 1,
      why: row.why,
      lessonId: row.lesson_id,
      lessonTitle: row.lesson_title,
      tableId: row.table_id,
      askedAt: row.asked_at,
      writtenAt: row.written_at,
      settledAt: row.settled_at,
    };
  }

  /** The project's resident assistant: the first member in the assistant's role. */
  #assistantOf(projectId: string): Person | undefined {
    return this.#o.membersOf(projectId).find((member) => member.roleId === ASSISTANT_ROLE);
  }

  /** Whether she can be asked in this project, and what is open (for the buttons and the slips). */
  ready(projectId: string): TriageReady {
    const assistant = this.#assistantOf(projectId);
    const why: TriageReady['why'] = !assistant ? 'no_assistant' : !this.#o.running(assistant.id) ? 'not_running' : !this.#o.canHandIn(assistant.id) ? 'no_tools' : null;
    const open = (this.#db.prepare(`SELECT id, source, source_ref, state FROM triage_matters WHERE project_id = ? AND state IN ('asking', 'letter', 'table') ORDER BY asked_at`).all(projectId) as Array<Pick<Row, 'id' | 'source' | 'source_ref' | 'state'>>).map((row) => ({ id: row.id, source: row.source, sourceRef: row.source_ref, state: row.state }));
    return { projectId, assistant: assistant ? { id: assistant.id, name: assistant.name } : null, why, slipsFirst: this.slipsFirst(projectId), open };
  }

  slipsFirst(projectId: string): boolean {
    return (this.#db.prepare('SELECT slips_first FROM triage_projects WHERE project_id = ?').get(projectId) as { slips_first: number } | undefined)?.slips_first === 1;
  }

  setSlipsFirst(projectId: string, input: Record<string, unknown>): TriageReady {
    if (typeof input['slipsFirst'] !== 'boolean') throw unprocessable('invalid_input', 'slipsFirst must be true or false.');
    this.#db.prepare('INSERT INTO triage_projects (project_id, slips_first) VALUES (?, ?) ON CONFLICT (project_id) DO UPDATE SET slips_first = excluded.slips_first').run(projectId, input['slipsFirst'] ? 1 : 0);
    this.#changed(projectId);
    return this.ready(projectId);
  }

  /** "Ask {name} first" on a request slip or a scrap: the matter goes to her. */
  ask(input: Record<string, unknown>): TriageMatter {
    const source = input['source'];
    const ref = typeof input['ref'] === 'string' ? input['ref'] : '';
    if (source !== 'slip' && source !== 'scrap') throw unprocessable('invalid_input', 'source must be "slip" or "scrap".');
    let projectId: string;
    let raisedBy = '';
    let raisedName = '';
    let quest: { id: string; title: string } | null = null;
    let matter: TriageMatter['matter'];
    if (source === 'slip') {
      const slip = this.#o.slip(ref);
      if (!slip) throw notFound('slip_not_found', 'No such request slip.');
      if (!slip.waiting) throw conflict('slip_answered', 'This slip was answered already.');
      const member = this.#o.member(slip.memberId);
      if (!member) throw notFound('member_not_found', 'The member who asked it is gone.');
      if (member.roleId === ASSISTANT_ROLE) throw conflict('triage_own_slip', "The assistant's own slip cannot go to her.");
      projectId = member.projectId;
      raisedBy = member.id;
      raisedName = member.name;
      quest = this.#o.questOf(member.id);
      matter = { questions: slip.questions };
    } else {
      const scrap = this.#o.scrap(ref);
      if (!scrap) throw notFound('scrap_not_found', 'No such scrap.');
      projectId = scrap.projectId;
      matter = { title: scrap.title, body: scrap.body };
    }
    const ready = this.ready(projectId);
    if (ready.why !== null) throw conflict(`assistant_${ready.why}`, ready.why === 'no_assistant' ? 'This project has no resident assistant.' : ready.why === 'not_running' ? 'The resident assistant is not running.' : "The resident assistant's CLI cannot use LUDYN's tools.");
    if (ready.open.some((one) => one.source === source && one.sourceRef === ref)) throw conflict('triage_open', 'This is with the assistant already.');
    const assistant = this.#assistantOf(projectId)!;
    const id = newId('tri');
    const at = this.#now();
    this.#db
      .prepare(
        `INSERT INTO triage_matters (id, project_id, assistant_id, assistant_name, source, source_ref, raised_by, raised_name, quest_id, quest_title, matter, state, sent_at, asked_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'asking', ?, ?)`,
      )
      .run(id, projectId, assistant.id, assistant.name, source, ref, raisedBy, raisedName, quest?.id ?? null, quest?.title ?? null, JSON.stringify(matter), at, at);
    this.#o.tell(assistant.id, this.#askWords(this.#row(id)));
    this.#changed(projectId);
    return this.#present(this.#row(id));
  }

  /** The line that tells her of a new matter, put in her language, with its ID on a line of
   * its own for the tool. */
  #askWords(row: Row): string {
    const say = SAY[this.#o.languageOf(row.assistant_id)];
    const matter = JSON.parse(row.matter) as TriageMatter['matter'];
    const what = row.source === 'slip' ? say.slip(row.raised_name, (matter.questions ?? []).map((one) => say.question(one.question, one.options)).join(say.join)) : say.scrap(matter.title ?? '', (matter.body ?? '').replace(/\s+/g, ' ').trim());
    return `${say.ask(what, TRIAGE_TOOL)}\nmatter_id: ${row.id}`;
  }

  /** "Send members' slips to {name} first": a new slip in such a project goes to her at once. */
  slipAsked(itemId: string, memberId: string): void {
    const member = this.#o.member(memberId);
    if (!member || member.roleId === ASSISTANT_ROLE || !this.slipsFirst(member.projectId) || this.ready(member.projectId).why !== null) return;
    try {
      this.ask({ source: 'slip', ref: itemId });
    } catch (error) {
      console.error('[triage] could not send a slip to the assistant first', error);
    }
  }

  /** A slip was settled some other way (the user answered it, or it went to the terminal): what was open on it is put away. */
  slipSettled(itemId: string): void {
    const rows = this.#db.prepare(`SELECT * FROM triage_matters WHERE source = 'slip' AND source_ref = ? AND state IN ('asking', 'letter', 'table')`).all(itemId) as unknown as Row[];
    for (const row of rows) {
      this.#db.prepare("UPDATE triage_matters SET state = 'answered', settled_at = ? WHERE id = ?").run(this.#now(), row.id);
      this.#changed(row.project_id);
    }
  }

  /** Paths relative to the project folder that resolve inside it; the others, as written, are missing. */
  #missing(projectId: string, paths: string[]): string[] {
    const folder = this.#o.projectFolder(projectId);
    let top: string | null = null;
    try {
      top = folder ? realpathSync(folder) : null;
    } catch {
      top = null;
    }
    return paths.filter((written) => {
      if (!top || path.isAbsolute(written) || /^[a-zA-Z]:/.test(written) || written.split(/[\\/]/).includes('..')) return true;
      try {
        const real = realpathSync(path.resolve(top, written));
        const inside = path.relative(top, real);
        // Outside: ".." as the first segment only; a file of the project named "..x" is inside.
        return inside === '' || inside === '..' || inside.startsWith(`..${path.sep}`) || path.isAbsolute(inside);
      } catch {
        return true;
      }
    });
  }

  /** The member tool: what she made of it. Taken only from her, while LUDYN is asking her about it. */
  handIn(memberId: string, input: Record<string, unknown>): { result: 'handed-in'; next: string } {
    const id = typeof input['matter_id'] === 'string' ? input['matter_id'] : '';
    const row = this.#db.prepare('SELECT * FROM triage_matters WHERE id = ?').get(id) as Row | undefined;
    if (!row || row.assistant_id !== memberId || row.state !== 'asking') throw conflict('triage_not_asked', 'LUDYN is not asking you about this matter.');
    const impact = input['impact'];
    if (impact !== 'small' && impact !== 'big') throw unprocessable('invalid_input', 'impact must be "small" or "big".');
    const title = text(input['title'], 'title', TITLE_LIMIT, true);
    const body = text(input['body'], 'body', BODY_LIMIT, false);
    const given = object(input['points']);
    if (!given) throw unprocessable('invalid_input', 'points needs files, members, undo and cost.');
    const files = object(given['files']) ?? {};
    const members = object(given['members']) ?? {};
    const undo = object(given['undo']) ?? {};
    const cost = object(given['cost']) ?? {};
    if (typeof undo['easy'] !== 'boolean') throw unprocessable('invalid_input', 'points.undo.easy must be true or false.');
    const paths = strings(files['paths'], 'points.files.paths', PATHS_LIMIT);
    const people = this.#o.membersOf(row.project_id);
    const named = strings(members['names'], 'points.members.names', 20);
    const points: TriagePoints = {
      files: { paths, note: text(files['note'], 'points.files.note', NOTE_LIMIT, false), missing: this.#missing(row.project_id, paths) },
      members: { names: named, note: text(members['note'], 'points.members.note', NOTE_LIMIT, false) },
      undo: { easy: undo['easy'], note: text(undo['note'], 'points.undo.note', NOTE_LIMIT, false) },
      cost: { note: text(cost['note'], 'points.cost.note', NOTE_LIMIT, true) },
    };
    let rule = '';
    let scope = '';
    const answers: Record<string, string> = {};
    let tableTopic = '';
    let seats: TriageMatter['tableSeats'] = [];
    if (impact === 'small') {
      rule = text(input['rule'], 'rule', RULE_LIMIT, true);
      scope = text(input['scope'], 'scope', SCOPE_LIMIT, false);
      // A scrap has no slip to answer: what she picks there is left out.
      const picks = row.source === 'slip' ? (object(input['answers']) ?? {}) : {};
      const questions = (JSON.parse(row.matter) as TriageMatter['matter']).questions ?? [];
      for (const [question, label] of Object.entries(picks)) {
        const asked = questions.find((one) => one.question === question);
        if (!asked || typeof label !== 'string' || !asked.options.includes(label)) throw unprocessable('invalid_answer', `answers: "${question}" must be one of its options.`);
        answers[question] = label;
      }
    } else {
      tableTopic = text(input['table_topic'], 'table_topic', TITLE_LIMIT, false) || title;
      const names = strings(input['table_members'], 'table_members', 12);
      const unknown = names.filter((name) => !people.some((person) => person.name === name));
      if (unknown.length > 0) throw unprocessable('invalid_input', `table_members: no member named ${unknown.join(', ')} in this project.`);
      seats = names.map((name) => people.find((person) => person.name === name)!).map((person) => ({ memberId: person.id, name: person.name, roleId: person.roleId, cli: person.cli }));
    }
    this.#db
      .prepare(
        `UPDATE triage_matters SET state = ?, impact = ?, title = ?, body = ?, points = ?, rule = ?, scope = ?, answers = ?, rule_edited = NULL, table_topic = ?, table_seats = ?, written_at = ? WHERE id = ?`,
      )
      .run(impact === 'small' ? 'letter' : 'table', impact, title, body, JSON.stringify(points), rule, scope, JSON.stringify(answers), tableTopic, JSON.stringify(seats), this.#now(), row.id);
    this.#changed(row.project_id);
    return { result: 'handed-in', next: 'Stop here. The user decides; nothing takes effect until they do.' };
  }

  #open(id: string, state: 'letter' | 'table'): Row {
    const row = this.#row(id);
    if (row.state !== state) throw conflict('triage_not_waiting', 'This is not waiting for your answer.');
    return row;
  }

  /** The decision wall's entry: what she proposed, and whether the user took it. */
  #wall(row: Row, rule: string, take: boolean, at: string): void {
    this.#o.record({
      projectId: row.project_id,
      source: 'rule',
      kind: 'rule',
      ref: row.id,
      question: { text: row.title },
      options: [{ text: rule, by: row.assistant_name }],
      chosen: take ? 0 : -1,
      chosenText: take ? rule : '',
      raisedBy: row.assistant_id,
      raisedName: row.assistant_name,
      questId: row.quest_id,
      questTitle: row.quest_title,
      at,
    });
  }

  /**
   * "Take it", after the wet ink in the window: the slip it started from is answered with her picks and the rule as the
   * user's words, the rule becomes a lesson on the shelf, and the wall gets it. A slip answered first: put away.
   */
  async take(id: string, input: Record<string, unknown>): Promise<TriageMatter> {
    const row = this.#open(id, 'letter');
    const edited = input['rule'] === undefined ? null : text(input['rule'], 'rule', RULE_LIMIT, true);
    const rule = edited ?? row.rule;
    const at = this.#now();
    if (row.source === 'slip') {
      const slip = this.#o.slip(row.source_ref);
      if (!slip || !slip.waiting) {
        this.#db.prepare("UPDATE triage_matters SET state = 'answered', settled_at = ? WHERE id = ?").run(at, row.id);
        this.#changed(row.project_id);
        throw conflict('triage_slip_answered', 'The slip was answered, so this letter is put away.');
      }
      this.#o.answerSlip(row.source_ref, JSON.parse(row.answers) as Record<string, string>, rule);
    }
    // Taken now: a second click while the lesson is written finds it settled.
    this.#db.prepare("UPDATE triage_matters SET state = 'taken', rule_edited = ?, settled_at = ? WHERE id = ?").run(edited !== null && edited !== row.rule ? edited : null, at, row.id);
    this.#wall(row, rule, true, at);
    try {
      const lessonId = await this.#o.putLesson(row.project_id, rule, row.scope, row.id);
      this.#db.prepare('UPDATE triage_matters SET lesson_id = ?, lesson_title = ? WHERE id = ?').run(lessonId, rule, row.id);
    } catch (error) {
      console.error('[triage] the taken rule could not be put on the shelf', error);
    }
    this.#changed(row.project_id);
    return this.#present(this.#row(row.id));
  }

  /** "Leave it": nothing takes effect; the letter stays on the wall, stamped Left. */
  leave(id: string): TriageMatter {
    const row = this.#open(id, 'letter');
    const at = this.#now();
    this.#db.prepare("UPDATE triage_matters SET state = 'left', settled_at = ? WHERE id = ?").run(at, row.id);
    this.#wall(row, row.rule, false, at);
    this.#changed(row.project_id);
    return this.#present(this.#row(row.id));
  }

  /**
   * "Change the call". A letter becomes a round-table suggestion with the letter's question and the members she
   * named, and the rule is withdrawn; a suggestion goes back to her to be written as a letter (one more round).
   * Either way she is told, with the user's reason.
   */
  rejudge(id: string, input: Record<string, unknown>): TriageMatter {
    const row = this.#row(id);
    if (row.state !== 'letter' && row.state !== 'table') throw conflict('triage_not_waiting', 'This is not waiting for your answer.');
    const why = text(input['why'], 'why', WHY_LIMIT, false);
    const toTable = row.state === 'letter';
    if (toTable) {
      const people = this.#o.membersOf(row.project_id);
      const names = (JSON.parse(row.points) as Partial<TriagePoints>).members?.names ?? [];
      const seats = names.map((name) => people.find((person) => person.name === name)).filter((person): person is Person => person !== undefined).map((person) => ({ memberId: person.id, name: person.name, roleId: person.roleId, cli: person.cli }));
      this.#db.prepare("UPDATE triage_matters SET state = 'table', impact = 'big', table_topic = title, table_seats = ?, rejudged = 1, why = ? WHERE id = ?").run(JSON.stringify(seats), why, row.id);
      this.#o.tell(row.assistant_id, SAY[this.#o.languageOf(row.assistant_id)].rejudged(true, why));
    } else {
      // Back to her only when she can take it now.
      if (this.ready(row.project_id).why !== null) throw conflict('triage_not_ready', 'The assistant cannot take it now: she is not in the project, not running, or her CLI cannot use the tools.');
      this.#db.prepare("UPDATE triage_matters SET state = 'asking', rejudged = 1, why = ?, sent_at = ? WHERE id = ?").run(why, this.#now(), row.id);
      this.#o.tell(row.assistant_id, `${SAY[this.#o.languageOf(row.assistant_id)].rejudged(false, why)}\n${TRIAGE_TOOL}: matter_id: ${row.id}`);
    }
    this.#changed(row.project_id);
    return this.#present(this.#row(row.id));
  }

  /**
   * "Take it back": a matter she has not handed in yet comes back to where it was; nothing takes effect and a hand-in
   * for it afterwards is refused. Also done by itself when her conversation ends.
   */
  withdraw(id: string): TriageMatter {
    const row = this.#row(id);
    if (row.state !== 'asking') throw conflict('triage_not_asking', 'She is not looking at this any more.');
    this.#db.prepare("UPDATE triage_matters SET state = 'withdrawn', settled_at = ? WHERE id = ?").run(this.#now(), row.id);
    this.#changed(row.project_id);
    return this.#present(this.#row(row.id));
  }

  /** Her conversation ended: what she was still asked about is taken back. */
  assistantEnded(memberId: string): void {
    const rows = this.#db.prepare("SELECT id FROM triage_matters WHERE assistant_id = ? AND state = 'asking'").all(memberId) as Array<{ id: string }>;
    for (const { id } of rows) this.withdraw(id);
  }

  /** A round table was opened from the suggestion: it is settled; the table decides the rest. */
  opened(id: string, input: Record<string, unknown>): TriageMatter {
    const row = this.#open(id, 'table');
    const tableId = typeof input['tableId'] === 'string' ? input['tableId'] : null;
    this.#db.prepare("UPDATE triage_matters SET state = 'opened', table_id = ?, settled_at = ? WHERE id = ?").run(tableId, this.#now(), row.id);
    this.#changed(row.project_id);
    return this.#present(this.#row(row.id));
  }

  get(id: string): TriageMatter {
    return this.#present(this.#row(id));
  }

  /** Her letters and suggestions, for the waiting tray; while she rewrites one as a letter, that too. */
  waitingCards(): WaitingCard[] {
    const rows = this.#db.prepare("SELECT * FROM triage_matters WHERE state IN ('letter', 'table') OR (state = 'asking' AND rejudged = 1) ORDER BY COALESCE(written_at, asked_at), rowid").all() as unknown as Row[];
    // A slip that stopped waiting without an answer LUDYN saw (the CLI went on): what was open on it is put away.
    const live = rows.filter((row) => {
      if (row.source !== 'slip' || this.#o.slip(row.source_ref)?.waiting === true) return true;
      this.slipSettled(row.source_ref);
      return false;
    });
    return live.map((row) => ({
      memberId: row.assistant_id,
      item: { id: row.id, turnId: '', kind: 'question', source: 'hook', createdAt: row.written_at ?? row.asked_at, summary: row.title || (JSON.parse(row.matter) as TriageMatter['matter']).title || '', state: 'waiting' },
      soFar: [],
      questId: row.quest_id,
      triage: this.#present(row),
    }));
  }

  /** What is open, for checks. */
  openOf(projectId: string): TriageMatter[] {
    return (this.#db.prepare(`SELECT * FROM triage_matters WHERE project_id = ? AND state IN (${OPEN.map(() => '?').join(', ')}) ORDER BY asked_at`).all(projectId, ...OPEN) as unknown as Row[]).map((row) => this.#present(row));
  }
}
