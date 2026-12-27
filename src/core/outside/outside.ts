import type { DatabaseSync } from 'node:sqlite';
import type { CliId, Language, MemberNow } from '../../shared/api-types.ts';
import { ApiError, conflict, notFound, unprocessable } from '../errors.ts';
import { newId } from '../ids.ts';
import type { FolderProblem } from './folder.ts';
import { listProjectFiles, notAllowed, readProjectFile, ReadConsent } from './reading.ts';

// The member outside every project. Only one. She jots scraps, says how the projects stand, hands a project a quest
// draft and asks to read a project's folder; she never makes a quest, accepts, approves, or answers a member. What she
// did is kept as cards, shown in the conversation.

/** The most drafts of hers that may wait in one project. */
export const WAITING_DRAFTS = 20;
/** How long her request to read waits for the user before it is given up. */
const ASK_WAIT_MS = 10 * 60_000;
/** The only CLI LUDYN can keep out of the projects' files. */
export const OUTSIDE_CLIS: readonly CliId[] = ['claude-code'];

export interface OutsideMemberRow {
  id: string;
  role_id: string;
  cli: CliId;
  name: string;
}

export interface OutsideProject {
  id: string;
  name: string;
  folderPath: string;
}

export interface OutsideDeps {
  db: DatabaseSync;
  /** Her row, or undefined before she has one. */
  row(): OutsideMemberRow | undefined;
  create(input: { roleId: string; cli: CliId; name: string }): OutsideMemberRow;
  setRole(roleId: string, name: string): void;
  roleName(roleId: string, language: Language): string;
  projects(): OutsideProject[];
  membersOf(projectId: string): Array<{ id: string; name: string; roleId: string }>;
  now(memberId: string): MemberNow;
  /** Her running conversation, or null. */
  sessionId(): string | null;
  openTurn(memberId: string): string | null;
  /** Her turn stopped on something only the user can settle. */
  asking(memberId: string): void;
  /** Her turn goes on. */
  goingOn(memberId: string): void;
  endSession(): void;
  jot(projectId: string, pileName: string, text: string, memberId: string): string;
  takeBackJot(scrapId: string): void;
  assign(memberId: string, input: { title: string; text: string; scopeConfirmed?: boolean }): { id: string };
  language(): Language;
  folder(): string;
  setFolder(folder: string): void;
  folderProblem(folder: string): FolderProblem | null;
  /** The folder her CLI really works in now. */
  workingIn(): string;
  /** Ends her conversation and deletes what LUDYN keeps of it (turns, screens). */
  forget(memberId: string): void;
  changed(): void;
  draftsChanged(projectId: string): void;
  clock?: () => number;
}

interface DraftRow {
  id: string;
  project_id: string;
  member_name: string;
  assignee_id: string | null;
  title: string;
  text: string;
  state: 'waiting' | 'made' | 'dropped';
  quest_id: string | null;
  created_at: string;
}

interface CardRow {
  id: string;
  turn_id: string | null;
  kind: 'jotted' | 'projects' | 'draft' | 'read';
  project_id: string | null;
  ref: string | null;
  data: string;
  state: string;
  created_at: string;
}

const PILE = { 'zh-TW': (name: string) => `${name}記的`, en: (name: string) => `${name}'s pile` } as const;
const DEFAULT_ROLE = 'assistant';

export class Outside {
  #o: OutsideDeps;
  #clock: () => number;
  readonly consent: ReadConsent;
  #asking: { cardId: string; settle: (allowed: boolean) => void } | null = null;

  constructor(options: OutsideDeps) {
    this.#o = options;
    this.#clock = options.clock ?? Date.now;
    this.consent = new ReadConsent(this.#clock);
    // A request left open when LUDYN closed is answered by nobody.
    options.db.prepare("UPDATE outside_cards SET state = 'closed' WHERE kind = 'read' AND state = 'waiting'").run();
  }

  #now(): string {
    return new Date(this.#clock()).toISOString();
  }

  isOutside(memberId: string): boolean {
    return this.#o.row()?.id === memberId;
  }

  /** Her row; made the first time it is needed (making it starts nothing). */
  ensure(language: Language, pick: { roleId?: string } = {}): OutsideMemberRow {
    const row = this.#o.row();
    if (row) return row;
    const roleId = pick.roleId ?? DEFAULT_ROLE;
    return this.#o.create({ roleId, cli: OUTSIDE_CLIS[0]!, name: this.#o.roleName(roleId, language) });
  }

  who(language: Language): { id: string | null; name: string; roleId: string; cli: CliId } {
    const row = this.#o.row();
    return row ? { id: row.id, name: row.name, roleId: row.role_id, cli: row.cli } : { id: null, name: this.#o.roleName(DEFAULT_ROLE, language), roleId: DEFAULT_ROLE, cli: OUTSIDE_CLIS[0]! };
  }

  setRole(roleId: string, language: Language): void {
    const name = this.#o.roleName(roleId, language);
    if (this.#o.row()) this.#o.setRole(roleId, name);
    else this.ensure(language, { roleId });
    this.#o.changed();
  }

  setFolder(folder: string): void {
    const problem = this.#o.folderProblem(folder);
    if (problem) throw new ApiError(422, 'outside_folder_not_allowed', 'She cannot work in this folder.', { problem });
    this.close();
    this.#o.endSession();
    this.#o.setFolder(folder);
    this.#o.changed();
  }

  /** What she was allowed is over, and her CLI ends. */
  stop(): void {
    this.close();
    this.#o.endSession();
    this.#o.changed();
  }

  /** A project was added or moved: a conversation in a folder that now meets a project's is ended at once. */
  projectsChanged(): void {
    // Nobody there yet: nothing of hers depends on the projects.
    if (!this.#o.row()) return;
    const granted = this.consent.projectFor(this.#o.sessionId());
    if (granted && !this.#o.projects().some((project) => project.id === granted)) this.close();
    if (this.#o.sessionId() !== null && this.#o.folderProblem(this.#o.workingIn())) {
      this.close();
      this.#o.endSession();
    }
    this.#o.changed();
  }

  /** Her turn started or ended, or her conversation ended: what the user allowed for that turn is over. */
  close(): void {
    this.consent.close();
    this.#settle(false, 'closed');
  }

  clear(): void {
    const row = this.#o.row();
    if (!row) return;
    this.close();
    this.#o.forget(row.id);
    this.#o.db.prepare('DELETE FROM outside_cards').run();
    this.#o.changed();
  }

  // ---- cards ----------------------------------------------------------------------------------------

  #card(kind: CardRow['kind'], card: { memberId: string; projectId?: string; ref?: string; data?: unknown; state?: string }): string {
    const id = newId('ocd');
    this.#o.db
      .prepare('INSERT INTO outside_cards (id, turn_id, kind, project_id, ref, data, state, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)')
      .run(id, this.#o.openTurn(card.memberId), kind, card.projectId ?? null, card.ref ?? null, JSON.stringify(card.data ?? {}), card.state ?? '', this.#now());
    this.#o.changed();
    return id;
  }

  #cardRow(id: string, kind: CardRow['kind']): CardRow {
    const row = this.#o.db.prepare('SELECT * FROM outside_cards WHERE id = ? AND kind = ?').get(id, kind) as CardRow | undefined;
    if (!row) throw notFound('card_not_found', 'There is no such card.');
    return row;
  }

  cards() {
    const projects = new Map(this.#o.projects().map((project) => [project.id, project.name]));
    return (this.#o.db.prepare('SELECT * FROM outside_cards ORDER BY sequence').all() as unknown as CardRow[]).map((row) => ({
      id: row.id,
      turnId: row.turn_id,
      kind: row.kind,
      projectId: row.project_id,
      projectName: row.project_id ? (projects.get(row.project_id) ?? null) : null,
      ref: row.ref,
      data: JSON.parse(row.data) as Record<string, unknown>,
      state: row.kind === 'draft' && row.ref ? (this.#draft(row.ref)?.state ?? 'dropped') : row.state,
      at: row.created_at,
    }));
  }

  // ---- what she can do ------------------------------------------------------------------------------

  #me(memberId: string): OutsideMemberRow {
    const row = this.#o.row();
    if (!row || row.id !== memberId) throw notFound('member_not_found', 'No such member.');
    return row;
  }

  /** A project by its name (or ID), as she calls it. */
  #project(input: unknown): OutsideProject {
    const wanted = String(input ?? '').trim();
    const all = this.#o.projects();
    const found = all.filter((project) => project.id === wanted || project.name.toLowerCase() === wanted.toLowerCase());
    if (found.length === 1) return found[0]!;
    if (found.length > 1) throw unprocessable('project_not_clear', `More than one project is called "${wanted}". Use its ID: ${found.map((project) => project.id).join(', ')}.`);
    throw notFound('project_not_found', `There is no project called "${wanted}". Projects: ${all.map((project) => project.name).join(', ') || 'none'}.`);
  }

  jot(memberId: string, input: Record<string, unknown>): { project: string } {
    const me = this.#me(memberId);
    const project = this.#project(input['project']);
    // In a turn in which she may read a project, what she writes down goes to that project only.
    const reading = this.consent.projectFor(this.#o.sessionId());
    if (reading && reading !== project.id) throw conflict('reading_another_project', 'In this turn you may read another project, so a scrap can only go to that one.');
    const text = String(input['text'] ?? '').trim();
    if (text === '') throw unprocessable('empty_scrap', 'text is needed.');
    const pile = PILE[this.#o.language()](me.name);
    const scrapId = this.#o.jot(project.id, pile, text, me.id);
    this.#card('jotted', { memberId, projectId: project.id, ref: scrapId, data: { title: text.split('\n')[0]!.slice(0, 120), by: me.name }, state: 'kept' });
    return { project: project.name };
  }

  takeBack(cardId: string): void {
    const card = this.#cardRow(cardId, 'jotted');
    if (card.state !== 'kept') return;
    this.#o.takeBackJot(card.ref!);
    this.#o.db.prepare("UPDATE outside_cards SET state = 'taken_back' WHERE id = ?").run(card.id);
    this.#o.changed();
  }

  projectsNow(memberId: string): unknown {
    this.#me(memberId);
    const projects = this.#o.projects().map((project) => {
      const people = this.#o.membersOf(project.id).map((member) => ({ ...member, now: this.#o.now(member.id) }));
      // The same three as the office's 需要你: stopped on a question, a round finished, ended badly.
      const waiting = people.filter(({ now }) => (now.running ? !now.onBreak && (now.question !== null || (now.turn === null && now.finished !== null)) : now.crashedAt !== null));
      const asking = waiting.filter(({ now }) => now.running && now.question !== null);
      const working = people.filter(({ now }) => now.running && !now.onBreak && now.question === null && now.turn !== null);
      return {
        id: project.id,
        name: project.name,
        needsYou: waiting.length,
        working: working.length,
        asking: asking.map(({ id, name, roleId, now }) => ({ id, name, roleId, since: now.question!.since })),
      };
    });
    this.#card('projects', { memberId, data: { projects } });
    return {
      as_of: this.#now(),
      projects: projects.map((project) => ({ project: project.name, needs_the_user: project.needsYou, working: project.working, stopped_on_a_question: project.asking.map((one) => one.name) })),
    };
  }

  askToRead(memberId: string, input: Record<string, unknown>): Promise<{ allowed: boolean; project: string }> {
    this.#me(memberId);
    const project = this.#project(input['project']);
    const why = String(input['why'] ?? '').trim().slice(0, 300);
    if (why === '') throw unprocessable('no_reason', 'why is needed: the user reads it before deciding.');
    const sessionId = this.#o.sessionId();
    if (sessionId === null) throw conflict('member_not_running', 'This session is not running.');
    if (this.consent.projectFor(sessionId) === project.id) return Promise.resolve({ allowed: true, project: project.name });
    this.#settle(false, 'closed');
    const cardId = this.#card('read', { memberId, projectId: project.id, ref: sessionId, data: { why }, state: 'waiting' });
    this.#o.asking(memberId);
    return new Promise((resolve) => {
      const timer = setTimeout(() => this.#settle(false, 'closed'), ASK_WAIT_MS);
      timer.unref();
      this.#asking = {
        cardId,
        settle: (allowed) => {
          clearTimeout(timer);
          resolve({ allowed, project: project.name });
        },
      };
    });
  }

  #settle(allowed: boolean, state: 'allowed' | 'refused' | 'closed'): void {
    const asking = this.#asking;
    if (!asking) return;
    this.#asking = null;
    this.#o.db.prepare("UPDATE outside_cards SET state = ? WHERE id = ? AND state = 'waiting'").run(state, asking.cardId);
    asking.settle(allowed);
    this.#o.changed();
  }

  /** The user's answer to a request to read. Only the request that is open now can be answered. */
  answerRead(cardId: string, allow: boolean): void {
    const card = this.#cardRow(cardId, 'read');
    const sessionId = this.#o.sessionId();
    if (card.state !== 'waiting' || this.#asking?.cardId !== card.id || card.ref !== sessionId || sessionId === null) throw conflict('request_over', 'This request is over.');
    if (allow && card.project_id) this.consent.grant(sessionId, card.project_id);
    this.#settle(allow, allow ? 'allowed' : 'refused');
    const me = this.#o.row();
    if (me) this.#o.goingOn(me.id);
  }

  #readable(memberId: string, input: unknown): OutsideProject {
    this.#me(memberId);
    const project = this.#project(input);
    if (this.consent.projectFor(this.#o.sessionId()) !== project.id) throw notAllowed();
    return project;
  }

  listFiles(memberId: string, input: Record<string, unknown>): unknown {
    const project = this.#readable(memberId, input['project']);
    return listProjectFiles(project.folderPath, typeof input['folder'] === 'string' ? input['folder'] : '');
  }

  readFile(memberId: string, input: Record<string, unknown>): unknown {
    const project = this.#readable(memberId, input['project']);
    return readProjectFile(project.folderPath, String(input['path'] ?? ''), Number(input['from'] ?? 0));
  }

  // ---- quest drafts ---------------------------------------------------------------------------------

  #draft(id: string): DraftRow | undefined {
    return this.#o.db.prepare('SELECT * FROM quest_drafts WHERE id = ?').get(id) as DraftRow | undefined;
  }

  sendDraft(memberId: string, input: Record<string, unknown>): { project: string; said: string } {
    const me = this.#me(memberId);
    const project = this.#project(input['project']);
    const title = String(input['title'] ?? '').trim().slice(0, 120);
    const text = String(input['text'] ?? '').trim().slice(0, 8000);
    if (title === '') throw unprocessable('invalid_title', 'A quest needs a title.');
    const people = this.#o.membersOf(project.id);
    const wanted = String(input['to'] ?? '').trim();
    const assignee = wanted === '' ? null : people.find((member) => member.name.toLowerCase() === wanted.toLowerCase());
    if (assignee === undefined) throw notFound('member_not_found', `Nobody in this project is called "${wanted}". Members: ${people.map((member) => member.name).join(', ') || 'none'}.`);
    const waiting = (this.#o.db.prepare("SELECT COUNT(*) AS n FROM quest_drafts WHERE project_id = ? AND state = 'waiting'").get(project.id) as { n: number }).n;
    if (waiting >= WAITING_DRAFTS) throw conflict('too_many_drafts', `${WAITING_DRAFTS} drafts already wait in this project.`);
    const id = newId('qdr');
    this.#o.db
      .prepare("INSERT INTO quest_drafts (id, project_id, member_id, member_name, assignee_id, title, text, state, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, 'waiting', ?)")
      .run(id, project.id, me.id, me.name, assignee?.id ?? null, title, text, this.#now());
    this.#card('draft', { memberId, projectId: project.id, ref: id, data: { title } });
    this.#o.draftsChanged(project.id);
    return { project: project.name, said: "It waits in that project's quest log. It is not a quest until the user makes it one there." };
  }

  drafts(projectId: string) {
    return (this.#o.db.prepare("SELECT * FROM quest_drafts WHERE project_id = ? AND state = 'waiting' ORDER BY created_at").all(projectId) as unknown as DraftRow[]).map((row) => ({
      id: row.id,
      projectId: row.project_id,
      from: row.member_name,
      assigneeId: row.assignee_id,
      title: row.title,
      text: row.text,
      at: row.created_at,
    }));
  }

  /** The user makes a draft a quest (in the quest log): once, and the quest with it or neither. */
  makeDraft(id: string, memberId: string | null, scopeConfirmed?: boolean): { questId: string } {
    const draft = this.#draft(id);
    if (!draft) throw notFound('draft_not_found', 'There is no such draft.');
    const assignee = this.#o.membersOf(draft.project_id).find((member) => member.id === (memberId ?? draft.assignee_id));
    if (!assignee) throw unprocessable('invalid_member', 'Choose a member of this project.');
    this.#o.db.exec('SAVEPOINT make_draft');
    let questId: string;
    try {
      const won = this.#o.db.prepare("UPDATE quest_drafts SET state = 'made', settled_at = ? WHERE id = ? AND state = 'waiting'").run(this.#now(), id);
      if (won.changes !== 1) throw conflict('draft_settled', 'This draft was already settled.');
      questId = this.#o.assign(assignee.id, { title: draft.title, text: draft.text, ...(scopeConfirmed === undefined ? {} : { scopeConfirmed }) }).id;
      this.#o.db.prepare('UPDATE quest_drafts SET quest_id = ? WHERE id = ?').run(questId, id);
      this.#o.db.exec('RELEASE make_draft');
    } catch (error) {
      this.#o.db.exec('ROLLBACK TO make_draft');
      this.#o.db.exec('RELEASE make_draft');
      throw error;
    }
    this.#o.draftsChanged(draft.project_id);
    this.#o.changed();
    return { questId };
  }

  dropDraft(id: string): void {
    const draft = this.#draft(id);
    if (!draft) throw notFound('draft_not_found', 'There is no such draft.');
    const won = this.#o.db.prepare("UPDATE quest_drafts SET state = 'dropped', settled_at = ? WHERE id = ? AND state = 'waiting'").run(this.#now(), id);
    if (won.changes !== 1) throw conflict('draft_settled', 'This draft was already settled.');
    this.#o.draftsChanged(draft.project_id);
    this.#o.changed();
  }
}
