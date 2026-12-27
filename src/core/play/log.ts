import { createHash } from 'node:crypto';
import { mkdirSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import type { DatabaseSync } from 'node:sqlite';
import { unprocessable } from '../errors.ts';
import { newId } from '../ids.ts';
import { ownPlaceOf } from '../../shared/play-places.ts';
import { classify, NOTHING_AROUND } from './fence.ts';

// The play window's operation log, screenshots and taint marks. Every member action is one row, blocked, refused,
// taken over and stopped ones too; a navigation the page started by itself and LUDYN blocked is a row with no member
// ("the page"). The boss's own use of the window is not logged one by one, only the three switches take-over,
// hand-back and stop. Everything stays in this profile's database: not synced, not uploaded. Addresses are kept
// without their query string and fragment; targets are cut to 200 characters.

export const PLAY_ACTIONS = [
  'open', 'read', 'click', 'type', 'key', 'scroll', 'screenshot', 'console', 'network', 'viewport', 'script',
  'page-navigate', 'take-over', 'hand-back', 'stop',
] as const;
export type PlayAction = (typeof PLAY_ACTIONS)[number];
export const PLAY_RESULTS = ['ok', 'blocked', 'refused', 'taken_over', 'stopped', 'failed'] as const;
export type PlayResult = (typeof PLAY_RESULTS)[number];

/** The reading tools: aimed at an external site, each marks this turn as "read: <site>". */
const READING: ReadonlySet<PlayAction> = new Set(['read', 'console', 'network', 'screenshot']);
/** How many sites a taint line names before "and N more". */
export const TAINT_SHOWN = 3;
const TARGET_MAX = 200;

export interface PlayActionInput {
  projectId: string;
  tabId?: string | null;
  /** null: the page itself (a navigation LUDYN blocked), or the boss's take-over / hand-back / stop. */
  memberId: string | null;
  questId?: string | null;
  turnId?: string | null;
  action: PlayAction;
  target?: string;
  url?: string;
  result: PlayResult;
  reason?: string | null;
  shotId?: string | null;
  /** play_type: how many characters went in (the side column says so). */
  amount?: number | null;
}

export interface PlayActionRow {
  id: string;
  projectId: string;
  tabId: string | null;
  memberId: string | null;
  questId: string | null;
  turnId: string | null;
  at: string;
  action: PlayAction;
  target: string;
  url: string;
  result: PlayResult;
  reason: string | null;
  shotId: string | null;
  amount: number | null;
}

export interface PlayShot {
  id: string;
  projectId: string;
  tabId: string | null;
  memberId: string | null;
  file: string;
  sha256: string;
  width: number;
  height: number;
  url: string;
  at: string;
}

/** An address as the log keeps it: no query string, no fragment (either can carry a token). Not a URL: kept as is, cut. */
export function withoutQuery(address: string): string {
  try {
    const url = new URL(address);
    url.search = '';
    url.hash = '';
    return url.href;
  } catch {
    return address.split(/[?#]/, 1)[0]!.slice(0, TARGET_MAX);
  }
}

/** A taint line's parts: the first three sites (in the order they were first read) and how many more. */
export function taintSummary(origins: readonly string[]): { sites: string[]; more: number } {
  return { sites: origins.slice(0, TAINT_SHOWN), more: Math.max(0, origins.length - TAINT_SHOWN) };
}

const cut = (text: string, max: number) => (text.length > max ? `${text.slice(0, max - 1)}…` : text);

export class PlayLog {
  #db: DatabaseSync;
  #clock: () => number;
  #shotsDir: string;

  /** `shotsDir` is the profile's play-shots folder; each project's pictures go in a folder of its own under it. */
  constructor(db: DatabaseSync, shotsDir: string, clock: () => number = Date.now) {
    this.#db = db;
    this.#shotsDir = shotsDir;
    this.#clock = clock;
  }

  #now(): string {
    return new Date(this.#clock()).toISOString();
  }

  /**
   * Writes one row. A reading action on an external site that went through (`ok`) also marks the member's turn (or,
   * without a turn, nothing: the caller passes the conversation as the turn then).
   */
  record(input: PlayActionInput): PlayActionRow {
    if (!(PLAY_ACTIONS as readonly string[]).includes(input.action)) throw unprocessable('invalid_action', `Unknown play action: ${input.action}`);
    if (!(PLAY_RESULTS as readonly string[]).includes(input.result)) throw unprocessable('invalid_result', `Unknown play result: ${input.result}`);
    const row: PlayActionRow = {
      id: newId('pla'),
      projectId: input.projectId,
      tabId: input.tabId ?? null,
      memberId: input.memberId,
      questId: input.questId ?? null,
      turnId: input.turnId ?? null,
      at: this.#now(),
      action: input.action,
      target: cut(input.target ?? '', TARGET_MAX),
      url: input.url ? withoutQuery(input.url) : '',
      result: input.result,
      reason: input.reason ?? null,
      shotId: input.shotId ?? null,
      amount: input.amount ?? null,
    };
    this.#db
      .prepare('INSERT INTO play_actions (id, project_id, tab_id, member_id, quest_id, turn_id, at, action, target, url, result, reason, shot_id, amount) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)')
      .run(row.id, row.projectId, row.tabId, row.memberId, row.questId, row.turnId, row.at, row.action, row.target, row.url, row.result, row.reason, row.shotId, row.amount);
    if (row.result === 'ok' && row.memberId && row.turnId && READING.has(row.action) && input.url) this.#taint(row.projectId, row.memberId, row.turnId, input.url, row.at);
    return row;
  }

  #taint(projectId: string, memberId: string, turnId: string, address: string, at: string): void {
    // Local addresses and the project folder are the user's own build: never a taint. classify is given no
    // folder, so a page of the project comes back blocked, which is not external either.
    const place = classify(address, NOTHING_AROUND);
    if (place.kind !== 'external') return;
    this.#db.prepare('INSERT OR IGNORE INTO play_taints (project_id, member_id, turn_id, origin, first_at) VALUES (?, ?, ?, ?, ?)').run(projectId, memberId, turnId, place.origin, at);
  }

  /** The external sites this member read in this turn, in the order first read. */
  taints(memberId: string, turnId: string): string[] {
    return (this.#db.prepare('SELECT origin FROM play_taints WHERE member_id = ? AND turn_id = ? ORDER BY first_at, rowid').all(memberId, turnId) as { origin: string }[]).map((row) => row.origin);
  }

  /** The same, only the sites first read at or before a time: what a card made at that time carries. */
  taintsBefore(memberId: string, turnId: string, at: string): string[] {
    return (this.#db.prepare('SELECT origin FROM play_taints WHERE member_id = ? AND turn_id = ? AND first_at <= ? ORDER BY first_at, rowid').all(memberId, turnId, at) as { origin: string }[]).map((row) => row.origin);
  }

  /** The log of a tab (or of the whole project), oldest first, at most `limit` of the newest rows. */
  list(projectId: string, options: { tabId?: string; limit?: number } = {}): PlayActionRow[] {
    const limit = Math.max(1, Math.min(options.limit ?? 200, 1000));
    const rows = options.tabId
      ? this.#db.prepare('SELECT * FROM play_actions WHERE project_id = ? AND tab_id = ? ORDER BY at DESC, rowid DESC LIMIT ?').all(projectId, options.tabId, limit)
      : this.#db.prepare('SELECT * FROM play_actions WHERE project_id = ? ORDER BY at DESC, rowid DESC LIMIT ?').all(projectId, limit);
    return (rows as Record<string, unknown>[]).map(rowOf).reverse();
  }

  /**
   * The ticket's "sites visited" row: every origin this member opened or was blocked from in this turn, with "opened"
   * when any open of it went through, else "blocked". Local and project-folder pages are included (they are visits
   * too); addresses that are not URLs are left out.
   */
  sitesTouched(memberId: string, turnId: string): { origin: string; result: 'opened' | 'blocked' }[] {
    const rows = this.#db
      .prepare("SELECT url, result FROM play_actions WHERE member_id = ? AND turn_id = ? AND action = 'open' AND result IN ('ok', 'blocked', 'refused') ORDER BY at, rowid")
      .all(memberId, turnId) as { url: string; result: PlayResult }[];
    const seen = new Map<string, 'opened' | 'blocked'>();
    for (const row of rows) {
      let origin: string;
      try {
        const url = new URL(row.url);
        // Rows from before the project's pages had an address of their own say file:.
        origin = url.protocol === 'file:' || ownPlaceOf(row.url) !== null ? 'file:project' : url.origin;
      } catch {
        continue;
      }
      if (row.result === 'ok') seen.set(origin, 'opened');
      else if (!seen.has(origin)) seen.set(origin, 'blocked');
    }
    return [...seen].map(([origin, result]) => ({ origin, result }));
  }

  /** A project was removed: its screenshots go with it. The rows go with the project (cascade). */
  forgetProject(projectId: string): void {
    if (!/^[A-Za-z0-9_-]+$/.test(projectId)) return;
    rmSync(path.join(this.#shotsDir, projectId), { recursive: true, force: true });
  }

  /**
   * Keeps a screenshot LUDYN took (PNG bytes from the window): written to <shotsDir>/<project>/<id>.png with its sha256,
   * one row in play_shots. The window part that takes the picture is not here.
   */
  storeShot(input: { projectId: string; tabId?: string | null; memberId: string | null; png: Uint8Array; width: number; height: number; url?: string }): PlayShot {
    const isPng = input.png.length > 8 && Buffer.from(input.png.subarray(0, 8)).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]));
    if (!isPng) throw unprocessable('not_png', 'A play window screenshot must be a PNG.');
    if (!Number.isInteger(input.width) || !Number.isInteger(input.height) || input.width < 1 || input.height < 1) throw unprocessable('invalid_size', 'A screenshot needs a positive width and height.');
    if (!/^[A-Za-z0-9_-]+$/.test(input.projectId)) throw unprocessable('invalid_project', 'Unexpected project id.');
    const id = newId('shot');
    const folder = path.join(this.#shotsDir, input.projectId);
    mkdirSync(folder, { recursive: true });
    const file = path.join(folder, `${id}.png`);
    writeFileSync(file, input.png, { flag: 'wx' });
    const shot: PlayShot = {
      id,
      projectId: input.projectId,
      tabId: input.tabId ?? null,
      memberId: input.memberId,
      file,
      sha256: createHash('sha256').update(input.png).digest('hex'),
      width: input.width,
      height: input.height,
      url: input.url ? withoutQuery(input.url) : '',
      at: this.#now(),
    };
    this.#db
      .prepare('INSERT INTO play_shots (id, project_id, tab_id, member_id, file, sha256, width, height, url, at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)')
      .run(shot.id, shot.projectId, shot.tabId, shot.memberId, shot.file, shot.sha256, shot.width, shot.height, shot.url, shot.at);
    return shot;
  }

  shot(id: string): PlayShot | undefined {
    const row = this.#db.prepare('SELECT * FROM play_shots WHERE id = ?').get(id) as Record<string, unknown> | undefined;
    if (!row) return undefined;
    return {
      id: row['id'] as string,
      projectId: row['project_id'] as string,
      tabId: row['tab_id'] as string | null,
      memberId: row['member_id'] as string | null,
      file: row['file'] as string,
      sha256: row['sha256'] as string,
      width: Number(row['width']),
      height: Number(row['height']),
      url: row['url'] as string,
      at: row['at'] as string,
    };
  }
}

function rowOf(row: Record<string, unknown>): PlayActionRow {
  return {
    id: row['id'] as string,
    projectId: row['project_id'] as string,
    tabId: row['tab_id'] as string | null,
    memberId: row['member_id'] as string | null,
    questId: row['quest_id'] as string | null,
    turnId: row['turn_id'] as string | null,
    at: row['at'] as string,
    action: row['action'] as PlayAction,
    target: row['target'] as string,
    url: row['url'] as string,
    result: row['result'] as PlayResult,
    reason: row['reason'] as string | null,
    shotId: row['shot_id'] as string | null,
    amount: (row['amount'] as number | null) ?? null,
  };
}

/** The "read this round" sites kept on a row (a JSON array), as an optional field: absent when there are none. */
export function taintField(stored: string | undefined): { taint?: string[] } {
  if (!stored) return {};
  try {
    const sites = JSON.parse(stored) as unknown;
    return Array.isArray(sites) && sites.length > 0 && sites.every((site) => typeof site === 'string') ? { taint: sites as string[] } : {};
  } catch {
    return {};
  }
}
