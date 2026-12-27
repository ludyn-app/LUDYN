import type { DatabaseSync } from 'node:sqlite';
import { conflict, notFound, unprocessable } from '../errors.ts';
import { newId } from '../ids.ts';
import { classify, NOTHING_AROUND, type GrantedPass, type PlayLevel, lowerOf } from './fence.ts';
import { HEAVY_INK_MS, HOLD_TO_ALLOW_MS } from '../worksheet/worksheet.ts';
import type { RobotsVerdict } from './robots.ts';

// Window passes and the allowed list. A pass is asked for by a member's play_open on an address it may not touch; only
// the user grants it, may only lower its level, picks when it ends; an unanswered pass counts as refused after 10
// minutes. Stop, the quest ending, the time running out or the user take it back. Only local addresses and the project
// folder can be on the allowed list (no standing external sites in the first version).

/** How long a member's tool call waits for an answer before the pass counts as refused (as for heavy items). */
export const PASS_WAIT_MS = 10 * 60_000;
const DURATION_MS = { '30m': 30 * 60_000, '2h': 2 * 60 * 60_000 } as const;
export type PassExpiry = 'quest_end' | keyof typeof DURATION_MS;

export interface WindowPass {
  id: string;
  projectId: string;
  memberId: string;
  questId: string | null;
  sites: string[];
  levelAsked: 'view' | 'operate';
  levelGranted: 'view' | 'operate' | null;
  expires: PassExpiry | null;
  expiresAt: string | null;
  state: 'waiting' | 'granted' | 'refused' | 'expired' | 'revoked';
  endedWhy: string | null;
  askedAt: string;
  answeredAt: string | null;
  taint: string[];
  /**
   * What each site's robots.txt said for the asking member's CLI, and when it was read (src/core/play/robots.ts); empty
   * when LUDYN did not check (an older pass, or checking turned off for tests). Only all clear can be granted.
   */
  robots: RobotsVerdict[];
  /** The user's answer in wet ink, not yet counted; absent when none. */
  ink?: { answer: 'grant' | 'refuse'; until: string };
}

/** A window pass as a waiting tray card's item (the worksheet's card shape). */
export interface WindowPassItem {
  id: string;
  turnId: string;
  kind: 'permission';
  source: 'hook';
  createdAt: string;
  tool: 'window_pass';
  summary: string;
  state: 'waiting';
}

const ORIGIN =/^https?:\/\/(\*\.)?[^/\s*]+$/i;

export class WindowPasses {
  #db: DatabaseSync;
  #clock: () => number;
  /** Waiting tool calls, told whenever a pass may have been answered. */
  #listeners = new Set<() => void>();
  /**
   * Tells the window a member's passes changed (screens: the waiting tray and the work area read them again). Set by
   * core to publish sheet.changed: passes are cards of the same tray (event reused).
   */
  onChanged: (memberId: string) => void = () => {};
  /**
   * Reads one site's robots.txt for a member. Set by core; null leaves passes unchecked (tests, and the smokes that do
   * not hand LUDYN a stand-in robots.txt).
   */
  checkRobots: ((memberId: string, site: string, path: string) => Promise<RobotsVerdict>) | null = null;

  constructor(db: DatabaseSync, clock: () => number = Date.now) {
    this.#db = db;
    this.#clock = clock;
  }

  #now(): string {
    return new Date(this.#clock()).toISOString();
  }

  #of(row: Record<string, unknown>): WindowPass {
    return {
      id: row['id'] as string,
      projectId: row['project_id'] as string,
      memberId: row['member_id'] as string,
      questId: row['quest_id'] as string | null,
      sites: JSON.parse(row['sites'] as string) as string[],
      levelAsked: row['level_asked'] as WindowPass['levelAsked'],
      levelGranted: row['level_granted'] as WindowPass['levelGranted'],
      expires: row['expires'] as PassExpiry | null,
      expiresAt: row['expires_at'] as string | null,
      state: row['state'] as WindowPass['state'],
      endedWhy: row['ended_why'] as string | null,
      askedAt: row['asked_at'] as string,
      answeredAt: row['answered_at'] as string | null,
      taint: JSON.parse(row['taint'] as string) as string[],
      robots: JSON.parse((row['robots'] as string | undefined) ?? '[]') as RobotsVerdict[],
      ...(this.#ink.has(row['id'] as string) ? { ink: this.inkOf(row['id'] as string)! } : {}),
    };
  }

  get(id: string): WindowPass {
    this.sweep();
    const row = this.#db.prepare('SELECT * FROM window_passes WHERE id = ?').get(id) as Record<string, unknown> | undefined;
    if (!row) throw notFound('window_pass_not_found', 'No such window pass.');
    return this.#of(row);
  }

  // ---- the user's answer as a heavy item --------------------------------------------------------------------------
  // The same split as the worksheet's heavy cards: core checks that "准" was held long enough (the window says how
  // long) and holds every answer in wet ink for HEAVY_INK_MS before it counts, when it can still be taken back or
  // sent at once. Answering only from the work area, not in the tray, is the window's (core does not check it for the
  // worksheet either). The ink is kept in memory: if LUDYN closes while it is wet, the pass is still waiting.

  #ink = new Map<string, { answer: 'grant' | 'refuse'; input: { level?: PlayLevel; expires?: PassExpiry }; until: string; timer: ReturnType<typeof setTimeout> }>();

  /** The answer in wet ink on a pass, if any (the window shows it with "收回"). */
  inkOf(id: string): { answer: 'grant' | 'refuse'; until: string } | null {
    const ink = this.#ink.get(id);
    return ink ? { answer: ink.answer, until: ink.until } : null;
  }

  #stamp(id: string, answer: 'grant' | 'refuse', input: { level?: PlayLevel; expires?: PassExpiry }): WindowPass {
    const pass = this.get(id);
    if (pass.state !== 'waiting' || this.#ink.has(id)) throw conflict('window_pass_answered', `This window pass is already ${this.#ink.has(id) ? 'answered' : pass.state}.`);
    const timer = setTimeout(() => this.#dry(id), HEAVY_INK_MS);
    timer.unref?.();
    this.#ink.set(id, { answer, input, until: new Date(this.#clock() + HEAVY_INK_MS).toISOString(), timer });
    this.onChanged(pass.memberId);
    return this.get(id);
  }

  /** "准", held for HOLD_TO_ALLOW_MS: stamped in wet ink, granted when it dries. */
  stampGrant(id: string, input: { level?: PlayLevel; expires?: PassExpiry; heldMs?: unknown }): WindowPass {
    if (!(typeof input.heldMs === 'number' && input.heldMs >= HOLD_TO_ALLOW_MS)) throw unprocessable('hold_to_allow', `A window pass is granted by holding the button for ${HOLD_TO_ALLOW_MS / 1000} s.`);
    this.#robotsClear(this.get(id));
    return this.#stamp(id, 'grant', { ...(input.level ? { level: input.level } : {}), ...(input.expires ? { expires: input.expires } : {}) });
  }

  /** "不准": stamped in wet ink as well (a heavy item's answers all are), refused when it dries. */
  stampRefuse(id: string): WindowPass {
    return this.#stamp(id, 'refuse', {});
  }

  /** "收回" while the ink is wet: nothing happened; the pass waits again. */
  withdraw(id: string): WindowPass {
    this.get(id);
    const ink = this.#ink.get(id);
    if (!ink) throw conflict('window_pass_not_stamped', 'This answer has already gone, or was never given.');
    clearTimeout(ink.timer);
    this.#ink.delete(id);
    const pass = this.get(id);
    this.onChanged(pass.memberId);
    return pass;
  }

  /** Sent at once, before the ink is dry. */
  sendNow(id: string): WindowPass {
    this.get(id);
    if (!this.#ink.has(id)) throw conflict('window_pass_not_stamped', 'This answer has already gone, or was never given.');
    this.#dry(id);
    return this.get(id);
  }

  #dry(id: string): void {
    const ink = this.#ink.get(id);
    if (!ink) return;
    clearTimeout(ink.timer);
    // Answered while still marked as in wet ink, so the sweep inside grant/refuse does not take it for "no answer" first.
    try {
      if (ink.answer === 'grant') this.grant(id, ink.input);
      else this.refuse(id);
    } finally {
      this.#ink.delete(id);
      this.onChanged(this.get(id).memberId);
    }
  }

  /** A member asks: external origins only (local ones go by the allowed list), "view" or "operate" (no scripts outside). */
  ask(input: { projectId: string; memberId: string; questId: string | null; turnId?: string | null; sites: string[]; level: PlayLevel; taint?: string[]; path?: string }): WindowPass {
    if (input.sites.length === 0 || input.sites.length > 10) throw unprocessable('invalid_sites', 'A window pass names 1 to 10 sites.');
    for (const site of input.sites) {
      if (!ORIGIN.test(site)) throw unprocessable('invalid_site', `"${site}" is not an origin (scheme and host, no path).`);
      const place = classify(site.replace('*.', 'x.'), NOTHING_AROUND);
      if (place.kind !== 'external') throw unprocessable('not_external', `"${site}" is a local address; local addresses go by the allowed list.`);
    }
    const level = lowerOf(input.level, 'operate') as 'view' | 'operate';
    const id = newId('wps');
    this.#db
      .prepare('INSERT INTO window_passes (id, project_id, member_id, quest_id, turn_id, sites, level_asked, state, asked_at, taint, robots) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)')
      .run(id, input.projectId, input.memberId, input.questId, input.turnId ?? null, JSON.stringify(input.sites), level, 'waiting', this.#now(), JSON.stringify(input.taint ?? []), JSON.stringify(this.checkRobots ? input.sites.map((site) => ({ site, state: 'checking' })) : []));
    this.onChanged(input.memberId);
    this.#readRobots(id, input.memberId, input.sites, input.path ?? '/');
    return this.get(id);
  }

  /** Only the user grants; the level can only go down; the end is the quest's end (default), 30 minutes or 2 hours. */
  grant(id: string, input: { level?: PlayLevel; expires?: PassExpiry } = {}): WindowPass {
    const pass = this.get(id);
    if (pass.state !== 'waiting') throw conflict('window_pass_answered', `This window pass is already ${pass.state}.`);
    this.#robotsClear(pass);
    const level = input.level ? (lowerOf(input.level, pass.levelAsked) as 'view' | 'operate') : pass.levelAsked;
    const expires = input.expires ?? 'quest_end';
    if (!(expires === 'quest_end' || expires in DURATION_MS)) throw unprocessable('invalid_expires', 'expires is "quest_end", "30m" or "2h".');
    const expiresAt = expires === 'quest_end' ? null : new Date(this.#clock() + DURATION_MS[expires]).toISOString();
    this.#db.prepare("UPDATE window_passes SET state = 'granted', level_granted = ?, expires = ?, expires_at = ?, answered_at = ? WHERE id = ?").run(level, expires, expiresAt, this.#now(), id);
    this.#tell();
    return this.get(id);
  }

  /** A pass whose robots.txt kept a site out, or could not be read (or is still being read), cannot be granted. */
  #robotsClear(pass: WindowPass): void {
    const notClear = pass.robots.find((one) => one.state !== 'clear');
    if (!notClear) return;
    if (notClear.state === 'checking') throw conflict('robots_checking', `LUDYN is still reading ${notClear.site}/robots.txt.`);
    if (notClear.state === 'unknown') throw conflict('robots_unknown', `${notClear.site}/robots.txt could not be read (${notClear.why}); this pass cannot be granted.`);
    throw conflict('robots_disallowed', `${notClear.site}/robots.txt does not let this member's program read the page; this pass cannot be granted.`);
  }

  /** Reads each site's robots.txt once and writes each answer on the pass as it comes. */
  #readRobots(id: string, memberId: string, sites: string[], path: string): void {
    const check = this.checkRobots;
    if (!check) return;
    sites.forEach((site, index) => {
      void check(memberId, site, index === 0 ? path : '/')
        .catch((): RobotsVerdict => ({ site, state: 'unknown', at: this.#now(), why: 'unreachable' }))
        .then((verdict) => {
          const row = this.#db.prepare('SELECT robots FROM window_passes WHERE id = ?').get(id) as { robots: string } | undefined;
          if (!row) return;
          const robots = (JSON.parse(row.robots) as RobotsVerdict[]).map((one) => (one.site === site ? verdict : one));
          this.#db.prepare('UPDATE window_passes SET robots = ? WHERE id = ?').run(JSON.stringify(robots), id);
          this.onChanged(memberId);
        });
    });
  }

  refuse(id: string): WindowPass {
    const pass = this.get(id);
    if (pass.state !== 'waiting') throw conflict('window_pass_answered', `This window pass is already ${pass.state}.`);
    this.#db.prepare("UPDATE window_passes SET state = 'refused', ended_why = 'user', answered_at = ? WHERE id = ?").run(this.#now(), id);
    this.#tell();
    return this.get(id);
  }

  #tell(): void {
    for (const listener of [...this.#listeners]) listener();
  }

  /**
   * Waits for a waiting pass to be answered: granted, refused by the user, refused by a stop, or, after `waitMs` with
   * no answer, refused for no answer. Resolves with the pass as it ended.
   */
  whenAnswered(id: string, waitMs: number = PASS_WAIT_MS): Promise<WindowPass> {
    return new Promise((resolve) => {
      const check = (): boolean => {
        const pass = this.get(id);
        if (pass.state === 'waiting') return false;
        this.#listeners.delete(listener);
        clearTimeout(timer);
        resolve(pass);
        return true;
      };
      const listener = () => void check();
      const timer = setTimeout(() => {
        // An answer in wet ink is an answer: it counts when it dries (which tells this listener), not as "no answer".
        if (!this.#ink.has(id)) this.#db.prepare("UPDATE window_passes SET state = 'refused', ended_why = 'no_answer', answered_at = ? WHERE id = ? AND state = 'waiting'").run(this.#now(), id);
        check();
      }, Math.max(0, waitMs));
      this.#listeners.add(listener);
      check();
    });
  }

  /** The user takes one pass back. */
  revoke(id: string): WindowPass {
    const pass = this.get(id);
    if (pass.state !== 'granted') throw conflict('window_pass_not_granted', 'Only a granted window pass can be taken back.');
    this.#db.prepare("UPDATE window_passes SET state = 'revoked', ended_why = 'user' WHERE id = ?").run(id);
    this.onChanged(pass.memberId);
    return this.get(id);
  }

  /** 停手: every pass of this quest (or, without a quest, of this member) is taken back, waiting ones refused. */
  revokeOnStop(memberId: string, questId: string | null): number {
    const where = questId ? 'quest_id = ?' : 'member_id = ? AND quest_id IS NULL';
    const key = questId ?? memberId;
    const granted = this.#db.prepare(`UPDATE window_passes SET state = 'revoked', ended_why = 'stop' WHERE state = 'granted' AND ${where}`).run(key).changes;
    const waiting = this.#db.prepare(`UPDATE window_passes SET state = 'refused', ended_why = 'stop', answered_at = ? WHERE state = 'waiting' AND ${where}`).run(this.#now(), key).changes;
    if (Number(waiting) > 0) this.#tell();
    if (Number(granted) + Number(waiting) > 0) this.onChanged(memberId);
    return Number(granted) + Number(waiting);
  }

  /**
   * The quest was accepted: its passes granted "until the quest ends" end too. Passes granted for 30 minutes or 2 hours
   * keep their own time (they end when it runs out, or on stop or take-back).
   */
  endWithQuest(questId: string): number {
    const members = this.#db.prepare("SELECT DISTINCT member_id FROM window_passes WHERE state = 'granted' AND expires = 'quest_end' AND quest_id = ?").all(questId) as Array<{ member_id: string }>;
    const ended = Number(this.#db.prepare("UPDATE window_passes SET state = 'revoked', ended_why = 'quest_end' WHERE state = 'granted' AND expires = 'quest_end' AND quest_id = ?").run(questId).changes);
    for (const one of members) this.onChanged(one.member_id);
    return ended;
  }

  /** Ends what ran out: unanswered after 10 minutes (refused, no answer) and granted ones past their time (expired). */
  sweep(): void {
    const now = this.#clock();
    // A pass with an answer in wet ink is not "no answer".
    const inked = JSON.stringify([...this.#ink.keys()]);
    this.#db.prepare("UPDATE window_passes SET state = 'refused', ended_why = 'no_answer', answered_at = ? WHERE state = 'waiting' AND asked_at <= ? AND id NOT IN (SELECT value FROM json_each(?))").run(new Date(now).toISOString(), new Date(now - PASS_WAIT_MS).toISOString(), inked);
    this.#db.prepare("UPDATE window_passes SET state = 'expired' WHERE state = 'granted' AND expires_at IS NOT NULL AND expires_at <= ?").run(new Date(now).toISOString());
  }

  /** The member's passes that count right now, for the fence. */
  grantedFor(memberId: string): GrantedPass[] {
    this.sweep();
    const rows = this.#db.prepare("SELECT * FROM window_passes WHERE member_id = ? AND state = 'granted'").all(memberId) as Array<Record<string, unknown>>;
    return rows.map((row) => this.#of(row)).map((pass) => ({ sites: pass.sites, level: pass.levelGranted ?? 'view' }));
  }

  /** Every granted pass of the project that counts now, whoever it was granted to (a page's own navigation). */
  grantedIn(projectId: string): GrantedPass[] {
    this.sweep();
    const rows = this.#db.prepare("SELECT * FROM window_passes WHERE project_id = ? AND state = 'granted'").all(projectId) as Array<Record<string, unknown>>;
    return rows.map((row) => this.#of(row)).map((pass) => ({ sites: pass.sites, level: pass.levelGranted ?? 'view' }));
  }

  waitingFor(projectId: string): WindowPass[] {
    this.sweep();
    return (this.#db.prepare("SELECT * FROM window_passes WHERE project_id = ? AND state = 'waiting' ORDER BY asked_at, rowid").all(projectId) as Array<Record<string, unknown>>).map((row) => this.#of(row));
  }

  /**
   * Every waiting pass, as a card of the waiting tray: the same list as the worksheet's cards, so the window
   * orders them all by the quest order in one go. The card's item is a "permission" with tool "window_pass" (its
   * id the pass id, its time the asking), and `windowPass` is the pass.
   */
  waitingCards(): Array<{ memberId: string; item: WindowPassItem; soFar: string[]; questId: string | null; windowPass: WindowPass }> {
    this.sweep();
    const rows = this.#db.prepare("SELECT * FROM window_passes WHERE state = 'waiting' ORDER BY asked_at, rowid").all() as Array<Record<string, unknown>>;
    return rows.map((row) => {
      const pass = this.#of(row);
      const item: WindowPassItem = { id: pass.id, turnId: (row['turn_id'] as string | null) ?? '', kind: 'permission', source: 'hook', createdAt: pass.askedAt, tool: 'window_pass', summary: pass.sites.join(' '), state: 'waiting' };
      return { memberId: pass.memberId, item, soFar: [], questId: pass.questId, windowPass: pass };
    });
  }

  /** Every pass a member asked for in one turn, whatever became of it, oldest first (the turn's ticket). */
  ofTurn(memberId: string, turnId: string): WindowPass[] {
    this.sweep();
    return (this.#db.prepare('SELECT * FROM window_passes WHERE member_id = ? AND turn_id = ? ORDER BY asked_at, rowid').all(memberId, turnId) as Array<Record<string, unknown>>).map((row) => this.#of(row));
  }

  /** The project's passes that still matter (waiting, or granted and not ended), oldest first. */
  current(projectId: string): WindowPass[] {
    this.sweep();
    return (this.#db.prepare("SELECT * FROM window_passes WHERE project_id = ? AND state IN ('waiting', 'granted') ORDER BY asked_at, rowid").all(projectId) as Array<Record<string, unknown>>).map((row) => this.#of(row));
  }

  // ---- the allowed list (local addresses and the project folder only) ----

  allowed(projectId: string): Array<{ id: string; origin: string; level: PlayLevel; heavy: boolean }> {
    return (this.#db.prepare('SELECT * FROM play_allowed_sites WHERE project_id = ? ORDER BY added_at, rowid').all(projectId) as Array<Record<string, unknown>>).map((row) => ({
      id: row['id'] as string,
      origin: row['origin'] as string,
      level: row['level'] as PlayLevel,
      heavy: row['heavy'] === 1,
    }));
  }

  allow(projectId: string, input: { origin: string; level: PlayLevel; heavy?: boolean }): void {
    const origin = input.origin === 'file:project' ? 'file:project' : (() => {
      const place = classify(input.origin, NOTHING_AROUND);
      if (place.kind !== 'local' || place.origin !== input.origin.replace(/\/$/, '')) throw unprocessable('not_local', 'Only local addresses and the project folder can be on the allowed list.');
      return place.origin;
    })();
    this.#db
      .prepare('INSERT INTO play_allowed_sites (id, project_id, origin, level, heavy, added_at) VALUES (?, ?, ?, ?, ?, ?) ON CONFLICT (project_id, origin) DO UPDATE SET level = excluded.level, heavy = excluded.heavy')
      .run(newId('pas'), projectId, origin, input.level, input.heavy ? 1 : 0, this.#now());
  }

  disallow(projectId: string, origin: string): void {
    this.#db.prepare('DELETE FROM play_allowed_sites WHERE project_id = ? AND origin = ?').run(projectId, origin);
  }
}
