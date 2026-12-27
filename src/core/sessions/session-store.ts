import type { DatabaseSync } from 'node:sqlite';
import type { Session, SessionState } from '../../shared/api-types.ts';
import { notFound } from '../errors.ts';

export interface SessionRow {
  id: string;
  member_id: string;
  state: SessionState;
  launch_mode: 'fresh' | 'resume';
  conversation_id: string | null;
  columns: number;
  rows: number;
  exit_code: number | null;
  started_at: string;
  ended_at: string | null;
  /** Digest of the opening brief the CLI conversation holds; '' = not known. */
  brief_digest: string;
  /** 1 when LUDYN would now give a different brief. */
  brief_stale: number;
  /** The LUDYN tool the member's own CLI settings blocked, or ''. */
  tools_blocked?: string;
  /** The member's model and effort setting as it started ('' = the default); null: from before this was kept. */
  started_model?: string | null;
  started_effort?: string | null;
  started_fast?: number | null;
  /** The sign-in the CLI was started with; its conversation is kept there and nowhere else. */
  sign_in?: string;
  /** 1: a new conversation because the CLI did not have the one it was to go on with. */
  conversation_lost?: number;
  /** 1: LUDYN started the CLI again, before it had begun anything, to give it its first words. */
  begun_again?: number;
}

/**
 * The sign-in whose conversations count for a member: the running session's, else the one it starts with next. A CLI
 * cannot go on with a conversation that is kept under another sign-in.
 */
const CURRENT_SIGN_IN = "COALESCE((SELECT sign_in FROM sessions WHERE member_id = ?1 AND state = 'running' LIMIT 1), (SELECT sign_in FROM members WHERE id = ?1), '')";

const COLUMNS =
  'id, member_id, state, launch_mode, conversation_id, columns, rows, exit_code, started_at, ended_at, brief_digest, brief_stale, tools_blocked, started_model, started_effort, started_fast, sign_in, conversation_lost, begun_again';

/** The database side of sessions. What is running right now is session-manager.ts. */
export class SessionStore {
  #db: DatabaseSync;

  constructor(db: DatabaseSync) {
    this.#db = db;
  }

  present(row: SessionRow): Session {
    return {
      id: row.id,
      memberId: row.member_id,
      state: row.state,
      launchMode: row.launch_mode,
      // A CLI can always be asked to continue "the latest conversation in this folder",
      // so any session that got as far as starting can be resumed.
      resumable: row.state !== 'running',
      // Started again while it runs: only what has an ID of its own and something said in it is sure to be picked up.
      continues: row.state === 'running' && row.conversation_id !== null && this.conversationWithTurns(row.member_id) === row.conversation_id && !this.changesSignIn(row.member_id),
      columns: row.columns,
      rows: row.rows,
      exitCode: row.exit_code,
      startedAt: row.started_at,
      endedAt: row.ended_at,
      briefStale: row.brief_stale === 1,
      toolsBlocked: row.tools_blocked ?? '',
      startedWith: row.started_model == null || row.started_effort == null ? null : { model: row.started_model, effort: row.started_effort, fastMode: row.started_fast === 1 },
      conversationLost: row.conversation_lost === 1,
      begunAgain: row.begun_again === 1,
    };
  }

  setToolsBlocked(sessionId: string, tool: string): void {
    this.#db.prepare('UPDATE sessions SET tools_blocked = ? WHERE id = ?').run(tool, sessionId);
  }

  setBriefStale(sessionId: string, stale: boolean): void {
    this.#db.prepare('UPDATE sessions SET brief_stale = ? WHERE id = ?').run(stale ? 1 : 0, sessionId);
  }

  insert(row: SessionRow): void {
    this.#db
      .prepare(`INSERT INTO sessions (${COLUMNS}) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`)
      .run(
        row.id,
        row.member_id,
        row.state,
        row.launch_mode,
        row.conversation_id,
        row.columns,
        row.rows,
        row.exit_code,
        row.started_at,
        row.ended_at,
        row.brief_digest,
        row.brief_stale,
        row.tools_blocked ?? '',
        row.started_model ?? null,
        row.started_effort ?? null,
        row.started_fast ?? null,
        row.sign_in ?? '',
        row.conversation_lost ?? 0,
        row.begun_again ?? 0,
      );
  }

  find(id: string): SessionRow | undefined {
    return this.#db.prepare(`SELECT ${COLUMNS} FROM sessions WHERE id = ?`).get(id) as
      | SessionRow
      | undefined;
  }

  require(id: string): SessionRow {
    const row = this.find(id);
    if (!row) throw notFound('session_not_found', 'No session has this ID.');
    return row;
  }

  latestOf(memberId: string): SessionRow | undefined {
    return this.#db
      .prepare(`SELECT ${COLUMNS} FROM sessions WHERE member_id = ? ORDER BY sequence DESC LIMIT 1`)
      .get(memberId) as SessionRow | undefined;
  }

  /** Newest first. */
  listOf(memberId: string): SessionRow[] {
    return this.#db
      .prepare(`SELECT ${COLUMNS} FROM sessions WHERE member_id = ? ORDER BY sequence DESC`)
      .all(memberId) as unknown as SessionRow[];
  }

  /** Whether the member's next start uses another sign-in than its newest session. */
  changesSignIn(memberId: string): boolean {
    const latest = this.latestOf(memberId);
    const member = this.#db.prepare('SELECT sign_in FROM members WHERE id = ?').get(memberId) as { sign_in: string } | undefined;
    return latest !== undefined && member !== undefined && (latest.sign_in ?? '') !== member.sign_in;
  }

  /** The sign-in a conversation is kept under. */
  signInOf(memberId: string, conversationId: string): string {
    const row = this.#db.prepare('SELECT sign_in FROM sessions WHERE member_id = ? AND conversation_id = ? ORDER BY sequence DESC LIMIT 1').get(memberId, conversationId) as { sign_in: string } | undefined;
    return row?.sign_in ?? '';
  }

  /** The newest conversation identifier recorded for the member under its sign-in, if any. */
  lastConversationId(memberId: string): string | null {
    const row = this.#db
      .prepare(
        `SELECT conversation_id FROM sessions
         WHERE member_id = ?1 AND conversation_id IS NOT NULL AND sign_in = ${CURRENT_SIGN_IN} ORDER BY sequence DESC LIMIT 1`,
      )
      .get(memberId) as { conversation_id: string } | undefined;
    return row?.conversation_id ?? null;
  }

  /** The newest conversation of the member, when at least one turn was taken in it; otherwise null. */
  conversationWithTurns(memberId: string): string | null {
    const id = this.lastConversationId(memberId);
    if (id === null) return null;
    return this.#db.prepare('SELECT 1 FROM sheet_turns t JOIN sessions s ON s.id = t.session_id WHERE s.member_id = ? AND s.conversation_id = ? LIMIT 1').get(memberId, id) ? id : null;
  }

  setConversationId(id: string, conversationId: string): void {
    this.#db.prepare('UPDATE sessions SET conversation_id = ? WHERE id = ?').run(conversationId, id);
  }

  setSize(id: string, columns: number, rows: number): void {
    this.#db.prepare('UPDATE sessions SET columns = ?, rows = ? WHERE id = ?').run(columns, rows, id);
  }

  finish(id: string, state: 'exited' | 'interrupted', exitCode: number | null): void {
    this.#db
      .prepare('UPDATE sessions SET state = ?, exit_code = ?, ended_at = ? WHERE id = ?')
      .run(state, exitCode, new Date().toISOString(), id);
  }

  /**
   * Sessions still marked running when core starts were cut off (LUDYN was killed or the
   * computer lost power). Returns how many were found.
   */
  markInterrupted(): number {
    const result = this.#db
      .prepare(`UPDATE sessions SET state = 'interrupted', ended_at = ? WHERE state = 'running'`)
      .run(new Date().toISOString());
    return Number(result.changes);
  }

  /** IDs of the member's sessions other than its newest. */
  olderThanLatest(memberId: string): string[] {
    const rows = this.#db
      .prepare('SELECT id FROM sessions WHERE member_id = ? ORDER BY sequence DESC LIMIT -1 OFFSET 1')
      .all(memberId) as Array<{ id: string }>;
    return rows.map((row) => row.id);
  }
}
