import type { DatabaseSync } from 'node:sqlite';
import { notFound, unprocessable } from '../errors.ts';
import type { EventHub } from '../events.ts';
import { newId } from '../ids.ts';
import { withoutQuery } from './log.ts';

// "請你登入" lines on the user's desk. LUDYN never types a password and keeps none: a member who meets a password or
// payment field, or a site's HTTP sign-in, is refused, and the user is asked to sign in themself in that tab. One open
// line per member and tab: asking again moves it to the newest address.

export type SignInWhy = 'password_field' | 'http_auth';

export interface PlaySignIn {
  id: string;
  projectId: string;
  memberId: string;
  tabId: string;
  /** The tab's address when it was asked, without the query string or fragment. */
  url: string;
  why: SignInWhy;
  createdAt: string;
  askedAt: string;
}

interface Row {
  id: string;
  project_id: string;
  member_id: string;
  tab_id: string;
  url: string;
  why: SignInWhy;
  created_at: string;
  asked_at: string;
  handled_at: string | null;
}

const present = (row: Row): PlaySignIn => ({ id: row.id, projectId: row.project_id, memberId: row.member_id, tabId: row.tab_id, url: row.url, why: row.why, createdAt: row.created_at, askedAt: row.asked_at });

export class PlaySignIns {
  #db: DatabaseSync;
  #events: EventHub;
  #clock: () => number;

  constructor(db: DatabaseSync, events: EventHub, clock: () => number = Date.now) {
    this.#db = db;
    this.#events = events;
    this.#clock = clock;
  }

  #now(): string {
    return new Date(this.#clock()).toISOString();
  }

  /** Puts the line on the desk, or (an open one for this member and tab) moves it to this address and time. */
  ask(input: { projectId: string; memberId: string; tabId: string; url: string; why: SignInWhy }): PlaySignIn {
    if (input.why !== 'password_field' && input.why !== 'http_auth') throw unprocessable('invalid_argument', 'why is "password_field" or "http_auth".');
    const url = withoutQuery(input.url);
    const now = this.#now();
    const open = this.#db.prepare('SELECT * FROM play_sign_ins WHERE member_id = ? AND tab_id = ? AND handled_at IS NULL').get(input.memberId, input.tabId) as Row | undefined;
    if (open) {
      this.#db.prepare('UPDATE play_sign_ins SET url = ?, why = ?, asked_at = ? WHERE id = ?').run(url, input.why, now, open.id);
    } else {
      this.#db
        .prepare('INSERT INTO play_sign_ins (id, project_id, member_id, tab_id, url, why, created_at, asked_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)')
        .run(newId('psi'), input.projectId, input.memberId, input.tabId, url, input.why, now, now);
    }
    this.#events.publish('desk.changed', input.tabId, {});
    return present(this.#db.prepare('SELECT * FROM play_sign_ins WHERE member_id = ? AND tab_id = ? AND handled_at IS NULL').get(input.memberId, input.tabId) as unknown as Row);
  }

  /** The open lines, oldest first; of one project when given. */
  open(projectId?: string): PlaySignIn[] {
    const rows = projectId
      ? this.#db.prepare('SELECT * FROM play_sign_ins WHERE handled_at IS NULL AND project_id = ? ORDER BY created_at, rowid').all(projectId)
      : this.#db.prepare('SELECT * FROM play_sign_ins WHERE handled_at IS NULL ORDER BY created_at, rowid').all();
    return (rows as unknown as Row[]).map(present);
  }

  /** The user dealt with it (signed in, or let it be): the line leaves the desk. Done twice is fine. */
  done(id: string): void {
    const row = this.#db.prepare('SELECT * FROM play_sign_ins WHERE id = ?').get(id) as Row | undefined;
    if (!row) throw notFound('sign_in_not_found', 'No such sign-in request.');
    if (row.handled_at !== null) return;
    this.#db.prepare('UPDATE play_sign_ins SET handled_at = ? WHERE id = ?').run(this.#now(), id);
    this.#events.publish('desk.changed', row.tab_id, {});
  }
}
