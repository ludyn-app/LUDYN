import type { DatabaseSync } from 'node:sqlite';
import { CLI_IDS, type CliId, type Language, type Member, type Session, type SessionUsage } from '../../shared/api-types.ts';
import { invalidCode, notFound, unprocessable } from '../errors.ts';
import type { EventHub } from '../events.ts';
import { newId } from '../ids.ts';
import type { RoleStore } from '../roles/role-store.ts';
import type { SessionStore } from '../sessions/session-store.ts';
import type { StatusTracker } from '../status/status-tracker.ts';

const LIMITS = { name: 60, model: 100, effort: 20, extraInstructions: 20_000 };

export interface MemberRow {
  id: string;
  project_id: string;
  role_id: string;
  cli: CliId;
  name: string;
  model: string;
  effort: string;
  fast_mode: number;
  extra_instructions: string;
  /** Which sign-in the CLI starts with; '' for the one it already uses. */
  sign_in: string;
  position: number;
  created_at: string;
  updated_at: string;
}

/**
 * A member that may be the one outside every project: hers is null. Only what runs a CLI for a member looks them up
 * this way; every other lookup in this file finds members of a project only, so nothing about projects (quests,
 * hand-overs, the Shelf, the Bench) can reach her by mistake.
 */
export type AnyMemberRow = Omit<MemberRow, 'project_id'> & { project_id: string | null };

const COLUMNS =
  'id, project_id, role_id, cli, name, model, effort, fast_mode, extra_instructions, sign_in, position, created_at, updated_at';

function text(input: unknown, field: keyof typeof LIMITS, required: boolean): string {
  if (typeof input !== 'string') throw unprocessable(invalidCode(field), `${field} must be a string.`);
  const value = input.trim();
  if (required && value === '') throw unprocessable(invalidCode(field), `${field} must not be empty.`);
  if (value.length > LIMITS[field]) {
    throw unprocessable(invalidCode(field), `${field} must be at most ${LIMITS[field]} characters.`);
  }
  return value;
}

/** Only Claude Code has a fast mode: for another CLI it is always off. */
function fastValue(cli: CliId, input: unknown): number {
  if (typeof input !== 'boolean') throw unprocessable('invalid_argument', 'fastMode must be true or false.');
  return cli === 'claude-code' && input ? 1 : 0;
}

/** Reasoning effort as a CLI spells it (lower-case letters), or '' for the CLI's own default. */
function effortValue(input: unknown): string {
  const value = text(input, 'effort', false);
  if (value !== '' && !/^[a-z]+$/.test(value)) throw unprocessable('invalid_effort', 'effort must be lower-case letters, like "high".');
  return value;
}

export class MemberStore {
  #db: DatabaseSync;
  #events: EventHub;
  #roles: RoleStore;
  #sessions: SessionStore;
  #status: StatusTracker;
  /** What the member's running CLI reported; set by core. */
  usageOf: (memberId: string) => SessionUsage | null = () => null;
  /** Its CLI is on its own list of conversations; set by core. */
  onList: (memberId: string) => boolean = () => false;
  /** A temporary helper; set by core. */
  isHelper: (memberId: string) => boolean = () => false;
  /** Whether a copy of what the member sends is kept (priority 8), or the CLI still writes after a stop; set by core. */
  keepingCopyOf: (memberId: string) => 'off' | 'next' | 'on' | 'restart' = () => 'off';
  /** Why the member cannot use LUDYN's tools now, or null when it can; set by core. */
  toolsMissingOf: (memberId: string) => Member['toolsMissing'] | null = () => null;
  /** Checks which sign-in is asked for and gives what is kept; set by core. */
  signInChoice: (cli: CliId, value: unknown) => string = () => '';
  /** A member was given another sign-in; set by core. */
  onSignInUse: () => void = () => {};
  /** The name of a member's sign-in, or null while its CLI has only one; set by core. */
  signInNameOf: (cli: CliId, signIn: string) => string | null = () => null;
  /** Called when a project's member count changed, so its card can be refreshed. */
  onProjectChanged: (projectId: string) => void = () => {};

  constructor(
    db: DatabaseSync,
    events: EventHub,
    roles: RoleStore,
    sessions: SessionStore,
    status: StatusTracker,
  ) {
    this.#db = db;
    this.#events = events;
    this.#roles = roles;
    this.#sessions = sessions;
    this.#status = status;
  }

  present(row: MemberRow): Member {
    const latest = this.#sessions.latestOf(row.id);
    return {
      id: row.id,
      projectId: row.project_id,
      roleId: row.role_id,
      cli: row.cli,
      name: row.name,
      model: row.model,
      effort: row.effort,
      fastMode: row.fast_mode === 1,
      extraInstructions: row.extra_instructions,
      signIn: row.sign_in,
      ...((name) => (name === null ? {} : { signInName: name }))(this.signInNameOf(row.cli, row.sign_in)),
      position: row.position,
      now: this.#status.get(row.id),
      usage: this.usageOf(row.id),
      ...(this.onList(row.id) ? { onList: true as const } : {}),
      ...(this.isHelper(row.id) ? { temporary: true as const } : {}),
      ...((keeping) => (keeping === 'off' ? {} : { keepingCopy: keeping }))(this.keepingCopyOf(row.id)),
      ...((missing) => (missing ? { toolsMissing: missing } : {}))(this.toolsMissingOf(row.id)),
      session: latest ? this.#sessions.present(latest) : null,
      createdAt: row.created_at,
      updatedAt: row.updated_at,
    };
  }

  find(id: string): MemberRow | undefined {
    return this.#db.prepare(`SELECT ${COLUMNS} FROM members WHERE id = ? AND project_id IS NOT NULL`).get(id) as
      | MemberRow
      | undefined;
  }

  findAny(id: string): AnyMemberRow | undefined {
    return this.#db.prepare(`SELECT ${COLUMNS} FROM members WHERE id = ?`).get(id) as AnyMemberRow | undefined;
  }

  requireAny(id: string): AnyMemberRow {
    const row = this.findAny(id);
    if (!row) throw notFound('member_not_found', 'No member has this ID.');
    return row;
  }

  /** The member outside every project; undefined until she is first needed. */
  outside(): AnyMemberRow | undefined {
    return this.#db.prepare(`SELECT ${COLUMNS} FROM members WHERE project_id IS NULL`).get() as AnyMemberRow | undefined;
  }

  createOutside(input: { roleId: string; cli: CliId; name: string }): AnyMemberRow {
    const now = new Date().toISOString();
    this.#db
      .prepare(`INSERT INTO members (${COLUMNS}) VALUES (?, NULL, ?, ?, ?, '', '', 0, '', ?, 0, ?, ?)`)
      .run(newId('mbr'), input.roleId, input.cli, input.name, this.signInChoice(input.cli, undefined), now, now);
    return this.outside()!;
  }

  /** A member's latest conversation, running or not. */
  sessionOf(id: string): Session | null {
    const latest = this.#sessions.latestOf(id);
    return latest ? this.#sessions.present(latest) : null;
  }

  /** What the CLI calls the conversation a member would go on with, or null when there is none to go on with. */
  conversationOf(id: string): string | null {
    return this.#sessions.lastConversationId(id);
  }

  /** Another role for her: her name follows. */
  setOutsideRole(roleId: string, name: string): void {
    this.#db.prepare('UPDATE members SET role_id = ?, name = ?, updated_at = ? WHERE project_id IS NULL').run(roleId, name, new Date().toISOString());
  }

  require(id: string): MemberRow {
    const row = this.find(id);
    if (!row) throw notFound('member_not_found', 'No member has this ID.');
    return row;
  }

  get(id: string): Member {
    return this.present(this.require(id));
  }

  /** Every member with this name, in any project (names are compared without case). */
  rowsNamed(name: string): MemberRow[] {
    return this.#db.prepare(`SELECT ${COLUMNS} FROM members WHERE lower(name) = lower(?) AND project_id IS NOT NULL`).all(name) as unknown as MemberRow[];
  }

  rowsOf(projectId: string): MemberRow[] {
    return this.#db
      .prepare(`SELECT ${COLUMNS} FROM members WHERE project_id = ? ORDER BY position, created_at`)
      .all(projectId) as unknown as MemberRow[];
  }

  listOf(projectId: string): Member[] {
    return this.rowsOf(projectId).map((row) => this.present(row));
  }

  create(projectId: string, input: Record<string, unknown>, language: Language): Member {
    const roleId = input['roleId'];
    if (typeof roleId !== 'string' || !this.#roles.exists(roleId)) {
      throw unprocessable('invalid_role', 'roleId must be the ID of an existing role.');
    }
    const cli = input['cli'];
    if (typeof cli !== 'string' || !CLI_IDS.includes(cli as CliId)) {
      throw unprocessable('invalid_cli', `cli must be one of: ${CLI_IDS.join(', ')}.`);
    }
    const role = this.#roles.get(roleId, language);
    const name =
      input['name'] === undefined || input['name'] === ''
        ? (role.memberName ?? role.title)
        : text(input['name'], 'name', true);

    const now = new Date().toISOString();
    const next = this.#db
      .prepare('SELECT COALESCE(MAX(position), -1) + 1 AS position FROM members WHERE project_id = ?')
      .get(projectId) as { position: number };
    const row: MemberRow = {
      id: newId('mbr'),
      project_id: projectId,
      role_id: roleId,
      cli: cli as CliId,
      name,
      model: text(input['model'] ?? '', 'model', false),
      effort: effortValue(input['effort'] ?? ''),
      fast_mode: fastValue(cli as CliId, input['fastMode'] ?? false),
      extra_instructions: text(input['extraInstructions'] ?? '', 'extraInstructions', false),
      sign_in: this.signInChoice(cli as CliId, input['signIn']),
      position: next.position,
      created_at: now,
      updated_at: now,
    };
    this.#db
      .prepare(`INSERT INTO members (${COLUMNS}) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`)
      .run(
        row.id,
        row.project_id,
        row.role_id,
        row.cli,
        row.name,
        row.model,
        row.effort,
        row.fast_mode,
        row.extra_instructions,
        row.sign_in,
        row.position,
        row.created_at,
        row.updated_at,
      );

    const member = this.present(row);
    this.#events.publish('member.created', member.id, member);
    this.onProjectChanged(projectId);
    return member;
  }

  /** Name, model, effort, extra instructions and sign-in can change. Role and CLI are fixed once chosen. */
  update(id: string, input: Record<string, unknown>): Member {
    const row = this.require(id);
    if ('name' in input) row.name = text(input['name'], 'name', true);
    if ('model' in input) row.model = text(input['model'], 'model', false);
    if ('effort' in input) row.effort = effortValue(input['effort']);
    if ('fastMode' in input) row.fast_mode = fastValue(row.cli, input['fastMode']);
    if ('extraInstructions' in input) {
      row.extra_instructions = text(input['extraInstructions'], 'extraInstructions', false);
    }
    if ('signIn' in input) row.sign_in = this.signInChoice(row.cli, input['signIn']);
    row.updated_at = new Date().toISOString();
    this.#db
      .prepare('UPDATE members SET name = ?, model = ?, effort = ?, fast_mode = ?, extra_instructions = ?, sign_in = ?, updated_at = ? WHERE id = ?')
      .run(row.name, row.model, row.effort, row.fast_mode, row.extra_instructions, row.sign_in, row.updated_at, id);
    if ('signIn' in input) this.onSignInUse();
    return this.announce(id)!;
  }

  /** Another job for the same member: its role and name; the CLI and the conversation stay. */
  setJob(id: string, input: { roleId: string; name: unknown }): Member {
    this.require(id);
    if (!this.#roles.exists(input.roleId)) throw unprocessable('invalid_role', 'roleId must be the ID of an existing role.');
    const name = text(input.name, 'name', true);
    this.#db.prepare('UPDATE members SET role_id = ?, name = ?, updated_at = ? WHERE id = ?').run(input.roleId, name, new Date().toISOString(), id);
    return this.announce(id)!;
  }

  /** The caller must have ended the member's session first. */
  remove(id: string): void {
    const row = this.require(id);
    this.#db.prepare('DELETE FROM members WHERE id = ?').run(id);
    this.#status.forget(id);
    this.#events.publish('member.removed', id, { id, projectId: row.project_id });
    this.onProjectChanged(row.project_id);
  }

  /** `memberIds` must be exactly the project's members, in the wanted order. */
  reorder(projectId: string, memberIds: unknown): Member[] {
    const current = this.rowsOf(projectId).map((row) => row.id);
    if (
      !Array.isArray(memberIds) ||
      memberIds.length !== current.length ||
      new Set(memberIds).size !== current.length ||
      !memberIds.every((id) => typeof id === 'string' && current.includes(id))
    ) {
      throw unprocessable('invalid_member_order', 'memberIds must list every member of the project exactly once.');
    }
    const update = this.#db.prepare('UPDATE members SET position = ? WHERE id = ?');
    this.#db.exec('BEGIN');
    try {
      (memberIds as string[]).forEach((id, position) => update.run(position, id));
      this.#db.exec('COMMIT');
    } catch (error) {
      this.#db.exec('ROLLBACK');
      throw error;
    }
    const members = this.listOf(projectId);
    this.#events.publish('member.reordered', projectId, { projectId, memberIds });
    return members;
  }

  /** Publishes the member's current shape (used after its status or session changed). */
  announce(id: string): Member | null {
    if (this.findAny(id)?.project_id === null) {
      this.#events.publish('outside.changed', id, null);
      return null;
    }
    const member = this.get(id);
    this.#events.publish('member.updated', member.id, member);
    return member;
  }
}
