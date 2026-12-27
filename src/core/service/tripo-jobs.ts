import { mkdirSync, rmSync } from 'node:fs';
import path from 'node:path';
import type { DatabaseSync } from 'node:sqlite';
import { tripoKeyName } from '../../shared/vault-names.ts';
import { conflict, notFound, unprocessable } from '../errors.ts';
import type { SecretVault } from '../own-tools/own-tools.ts';
import { checkPictures } from '../teamwork/pictures.ts';
import { serviceKeysDoor } from '../vault-doors.ts';
import type { Costs } from './costs.ts';
import { endingOf } from './inbox-files.ts';
import { FILE_BYTES_LIMIT } from './inbox.ts';
import { estimateTripo, type TripoEstimate } from './tripo-prices.ts';
import { isTaskId, Tripo, TRIPO_LOW_POLY, TRIPO_PICTURE_BYTES, TRIPO_PICTURE_TYPES, TRIPO_PROMPT_LIMIT, tripoKey, TripoRefused, TripoUnsure, type TripoOrder, type TripoTask, type TripoUsage, type TripoWhy } from './tripo.ts';

// One press of Send, from the estimate to the files in LUDYN's own folder.
// - One press is one job. The estimate is put down against the user's limits first; a job is never sent again by itself.
// - Where a job stands is written down before and after each step that cannot be taken back: closed in the middle, LUDYN
//   asks about the job it knows, and says "not sure" about one whose answer it never got.
// - Keys are typed by the user in LUDYN's own field, kept by the vault, and never handed to a member.

const LOOK_MS = 3_000;
const LOOK_SLOWEST_MS = 60_000;
/** How long closing LUDYN waits for the answer to an order just sent. */
const CLOSING_MS = 3_000;
/** Finished files that fail to come this often are left until the user presses "ask again". */
const SAVE_TRIES = 5;
/** A job that says nothing final for this long is no longer asked about until the user presses "ask again". */
export const GIVE_UP_MS = 2 * 60 * 60 * 1000;

export type TripoJobState = 'preparing' | 'sending' | 'unsure' | 'waiting' | 'saving' | 'done' | 'failed';

/** 'stopped': LUDYN closed before anything was sent. 'said_no': the user said it never arrived. 'slow': GIVE_UP_MS. */
export type TripoJobWhy = TripoWhy | 'cancelled' | 'stopped' | 'said_no' | 'slow' | 'no_key';

export interface TripoJob {
  workId: string;
  serviceId: string;
  state: TripoJobState;
  taskId: string | null;
  /** Why it failed; on one still open, what is in the way now. */
  why: TripoJobWhy | null;
  progress: number | null;
  /** Until when Tripo keeps the finished files. */
  expiresAt: string | null;
  createdAt: string;
  sentAt: string | null;
}

interface Row {
  work_id: string;
  service_id: string;
  quest_id: string | null;
  state: TripoJobState;
  task_id: string | null;
  why: TripoJobWhy | null;
  progress: number | null;
  expires_at: string | null;
  created_at: string;
  sent_at: string | null;
}

export interface TripoJobsOptions {
  db: DatabaseSync;
  costs: Costs;
  vault: SecretVault;
  /** Where a job's files go: a folder of LUDYN's own, outside the project. */
  folderOf(workId: string): string;
  changed(workId: string): void;
  /**
   * The files are there: the names in folderOf(), and which one is the picture for the turn-in, if any. Told twice when
   * LUDYN closes right after the first time, so the second must change nothing.
   */
  arrived(workId: string, files: { model: string; preview: string | null }): void | Promise<void>;
  now?(): number;
  /** A stand-in on this computer, for tests. */
  testBase?: string;
  /** Tests look more often. */
  lookMs?: number;
}

export class TripoJobs {
  #o: TripoJobsOptions;
  #db: DatabaseSync;
  #tripo: Tripo;
  #stop = new AbortController();
  #cut = new AbortController();
  /** Jobs being worked on now, so one is never followed twice. */
  #running = new Map<string, Promise<void>>();
  /** Keys this computer cannot keep: typed again each time LUDYN opens. */
  #forNow = new Map<string, string>();

  constructor(options: TripoJobsOptions) {
    this.#o = { ...options, vault: serviceKeysDoor(options.vault) };
    this.#db = options.db;
    this.#tripo = new Tripo(options.testBase);
    // What LUDYN was doing when it closed.
    for (const row of this.#db.prepare("SELECT work_id, state FROM tripo_jobs WHERE state IN ('preparing', 'sending')").all() as Array<{ work_id: string; state: string }>) {
      if (row.state === 'sending') this.#set(row.work_id, { state: 'unsure' });
      else this.#fail(row.work_id, 'stopped');
    }
  }

  /** Goes on with the jobs that were under way; called once the rest of LUDYN is there to be told. */
  resume(): void {
    for (const row of this.#db.prepare("SELECT work_id FROM tripo_jobs WHERE state IN ('waiting', 'saving') AND why IS NOT 'slow'").all() as Array<{ work_id: string }>) this.#follow(row.work_id);
  }

  async dispose(): Promise<void> {
    this.#stop.abort();
    const cut = setTimeout(() => this.#cut.abort(), CLOSING_MS);
    await Promise.allSettled([...this.#running.values()]);
    clearTimeout(cut);
  }

  #now(): number {
    return this.#o.now?.() ?? Date.now();
  }
  #row(workId: string): Row {
    const row = this.#db.prepare('SELECT * FROM tripo_jobs WHERE work_id = ?').get(workId) as Row | undefined;
    if (!row) throw notFound('tripo_job_not_found', 'There is no such job.');
    return row;
  }
  #set(workId: string, fields: Partial<Record<'state' | 'task_id' | 'why' | 'expires_at' | 'sent_at', string | null> & { progress: number | null }>): void {
    const keys = Object.keys(fields) as Array<keyof typeof fields>;
    const changed = this.#db.prepare(`UPDATE tripo_jobs SET ${keys.map((key) => `${key} = ?`).join(', ')} WHERE work_id = ? AND (${keys.map((key) => `${key} IS NOT ?`).join(' OR ')})`).run(...keys.map((key) => fields[key] ?? null), workId, ...keys.map((key) => fields[key] ?? null));
    if (changed.changes > 0) this.#o.changed(workId);
  }
  /** Nothing was charged: the estimate is taken back with it. */
  #fail(workId: string, why: TripoJobWhy): void {
    this.#o.costs.free(workId);
    this.#set(workId, { state: 'failed', why });
  }

  // ---- the key -----------------------------------------------------------------------------------------------------

  /** Keeps the key the user typed. `kept` false: this computer cannot keep secrets, so only until LUDYN closes. */
  async setKey(serviceId: string, given: unknown): Promise<{ lastFour: string; kept: boolean }> {
    const key = tripoKey(given);
    if (!key) throw unprocessable('tripo_key_invalid', 'This cannot be a key: look for spaces or other characters in it.');
    const kept = await this.#o.vault.available();
    if (kept) {
      // Noted first: a key the vault has is always one sweepKeys() can find.
      this.#db.prepare('INSERT OR IGNORE INTO tripo_keys (service_id) VALUES (?)').run(serviceId);
      await this.#o.vault.put(tripoKeyName(serviceId), key);
      this.#forNow.delete(serviceId);
    } else this.#forNow.set(serviceId, key);
    for (const row of this.#db.prepare("SELECT work_id FROM tripo_jobs WHERE service_id = ? AND state IN ('waiting', 'saving') AND why IN ('key', 'no_key')").all(serviceId) as Array<{ work_id: string }>) this.#follow(row.work_id);
    return { lastFour: key.slice(-4), kept };
  }

  async removeKey(serviceId: string): Promise<void> {
    this.#forNow.delete(serviceId);
    if (!this.#db.prepare('SELECT 1 FROM tripo_keys WHERE service_id = ?').get(serviceId)) return;
    await this.#o.vault.remove(tripoKeyName(serviceId));
    this.#db.prepare('DELETE FROM tripo_keys WHERE service_id = ?').run(serviceId);
  }

  /** Removes the keys of service members who are gone: removed, or with their project. */
  async sweepKeys(): Promise<void> {
    for (const { service_id } of this.#db.prepare('SELECT service_id FROM tripo_keys WHERE service_id NOT IN (SELECT id FROM service_members)').all() as Array<{ service_id: string }>) await this.removeKey(service_id);
  }

  async #key(serviceId: string): Promise<string | null> {
    const now = this.#forNow.get(serviceId);
    if (now) return now;
    try {
      return (await this.#o.vault.get(tripoKeyName(serviceId))) ?? null;
    } catch {
      return null;
    }
  }

  async lastFour(serviceId: string): Promise<{ lastFour: string | null; kept: boolean }> {
    return { lastFour: (await this.#key(serviceId))?.slice(-4) ?? null, kept: !this.#forNow.has(serviceId) };
  }

  /** Runs a free request with the key, with errors the window has sentences for. */
  async #free<T>(serviceId: string, ask: (key: string) => Promise<T>): Promise<T> {
    const key = await this.#key(serviceId);
    if (!key) throw conflict('tripo_no_key', 'Enter the key first.');
    try {
      return await ask(key);
    } catch (error) {
      throw conflict(`tripo_${error instanceof TripoRefused ? error.why : 'answer'}`, 'Tripo did not answer this.');
    }
  }

  /** What is left on the account; also tries a new key. Costs nothing. */
  balance(serviceId: string): Promise<number | null> {
    return this.#free(serviceId, (key) => this.#tripo.balance(key));
  }

  // ---- sending -----------------------------------------------------------------------------------------------------

  /** Throws when Tripo could not take this order; `size`: the picture's, in bytes. */
  check(order: TripoOrder, size: number | null): void {
    if (order.picture === null) {
      if (order.prompt.trim() === '') throw unprocessable('tripo_prompt_required', 'Write what to make, or choose a picture.');
      if (order.prompt.length > TRIPO_PROMPT_LIMIT) throw unprocessable('tripo_prompt_too_long', `At most ${TRIPO_PROMPT_LIMIT} characters.`);
    } else {
      if (!TRIPO_PICTURE_TYPES.includes(order.picture.type)) throw unprocessable('tripo_picture_type', 'Tripo takes PNG, JPEG and WebP pictures.');
      if (!size || size > TRIPO_PICTURE_BYTES) throw unprocessable('tripo_picture_size', 'The picture is missing, empty or over 20 MB.');
    }
    if (order.faces !== null && (!Number.isInteger(order.faces) || order.faces < TRIPO_LOW_POLY.min || (order.lowPoly && order.faces > TRIPO_LOW_POLY.max) || order.faces > 1_500_000)) throw unprocessable('tripo_faces', 'That many triangles cannot be asked for.');
  }

  /** What an order would cost, and whether the user's limits let it go. */
  estimate(serviceId: string, order: TripoOrder): TripoEstimate & { over: ReturnType<Costs['over']> } {
    const estimate = estimateTripo(order, this.#now());
    return { ...estimate, over: this.#o.costs.over(serviceId, estimate) };
  }

  /**
   * The user pressed "send (about US$…)". `seen` is the amount on the button: another one now (other options, a new price
   * list) is not sent. Everything that can be checked is checked, and the key read, before this answers with what sends it:
   * that part waits for nothing, so the caller can put it in one step with its own. It answers once the job is written down;
   * the rest goes on by itself.
   */
  async prepare(serviceId: string, order: TripoOrder, picture: Buffer | null, seen: unknown): Promise<(work: { workId: string; questId: string | null }) => TripoJob> {
    this.check(order, picture?.length ?? null);
    const key = await this.#key(serviceId);
    if (!key) throw conflict('tripo_no_key', 'Enter the key first.');
    const estimate = estimateTripo(order, this.#now());
    if (estimate.amount !== seen) throw conflict('tripo_estimate_changed', 'The estimate changed. Look at it again.');
    this.#o.costs.mustFit(serviceId, estimate);
    return (given) => this.#start({ ...given, serviceId }, key, order, picture, estimate);
  }

  #start(work: { workId: string; serviceId: string; questId: string | null }, key: string, order: TripoOrder, picture: Buffer | null, estimate: TripoEstimate): TripoJob {
    if (this.#db.prepare('SELECT 1 FROM tripo_jobs WHERE work_id = ?').get(work.workId)) throw conflict('tripo_already_sent', 'This order was already sent.');
    this.#o.costs.reserve(work, estimate);
    this.#db.prepare("INSERT INTO tripo_jobs (work_id, service_id, quest_id, state, created_at) VALUES (?, ?, ?, 'preparing', ?)").run(work.workId, work.serviceId, work.questId, new Date(this.#now()).toISOString());
    this.#o.changed(work.workId);
    this.#run(work.workId, () => this.#send(work.workId, key, order, picture));
    return this.get(work.workId);
  }

  async #send(workId: string, key: string, order: TripoOrder, picture: Buffer | null): Promise<void> {
    const { signal } = this.#stop;
    let token: string | null = null;
    let started = false;
    try {
      if (order.picture && picture) token = await this.#tripo.upload(key, { ...order.picture, bytes: picture }, signal);
      // Closing: the job is found 'preparing' at the next start, and was not sent.
      if (signal.aborted) return;
      this.#set(workId, { state: 'sending', sent_at: new Date(this.#now()).toISOString() });
      started = true;
      // Closing LUDYN leaves it a moment: an answer that still comes saves the user from "not sure".
      const taskId = await this.#tripo.create(key, order, token, this.#cut.signal);
      this.#set(workId, { state: 'waiting', task_id: taskId });
    } catch (error) {
      if (signal.aborted && !started) return;
      if (error instanceof TripoRefused) this.#fail(workId, error.why);
      else this.#set(workId, { state: 'unsure' });
      return;
    }
    await this.#watch(workId);
  }

  // ---- following ---------------------------------------------------------------------------------------------------

  #run(workId: string, work: () => Promise<void>): void {
    if (this.#running.has(workId) || this.#stop.signal.aborted) return;
    const running = work()
      .catch(() => {
        // Only LUDYN's own faults (its disk, its database) come here; the job stays as it was written down.
      })
      .finally(() => this.#running.delete(workId));
    this.#running.set(workId, running);
  }
  #follow(workId: string): void {
    this.#run(workId, () => this.#watch(workId));
  }

  async #watch(workId: string): Promise<void> {
    const { signal } = this.#stop;
    const pace = this.#o.lookMs ?? LOOK_MS;
    let wait = pace;
    let saves = 0;
    const from = this.#now();
    while (!signal.aborted) {
      const row = this.#row(workId);
      const key = await this.#key(row.service_id);
      if (!key) {
        this.#set(workId, { why: 'no_key' });
        return;
      }
      let pause: number;
      try {
        const task = await this.#tripo.task(key, row.task_id!, signal);
        if (await this.#settle(row, task)) return;
        wait = pace;
        pause = pace;
      } catch (error) {
        if (signal.aborted) return;
        const why = error instanceof TripoRefused ? error.why : 'answer';
        // Gone for good: whether it was charged is not known, so the estimate stays.
        if (why === 'not_found' || why === 'expired') {
          this.#set(workId, { state: 'failed', why });
          return;
        }
        this.#set(workId, { why });
        if (why === 'key') return; // a new key goes on with it
        if (this.#row(workId).state === 'saving' && ++saves >= SAVE_TRIES) return;
        wait = Math.min(wait * 2, LOOK_SLOWEST_MS);
        pause = Math.max(wait, Math.min((error as Partial<TripoRefused>).waitMs ?? 0, 10 * LOOK_SLOWEST_MS));
      }
      if (this.#now() - from > GIVE_UP_MS) {
        this.#set(workId, { why: 'slow' });
        return;
      }
      await sleep(pause, signal);
    }
  }

  /** True when there is nothing more to ask about. */
  async #settle(row: Row, task: TripoTask): Promise<boolean> {
    const work = { workId: row.work_id, questId: row.quest_id, serviceId: row.service_id };
    if (task.state === 'failed' || task.state === 'cancelled') {
      this.#fail(row.work_id, task.state === 'cancelled' ? 'cancelled' : task.errorCode === 2008 ? 'content' : 'server');
      return true;
    }
    if (task.state !== 'success') {
      this.#set(row.work_id, { why: null, progress: task.progress });
      return false;
    }
    // The cost first: it was charged, whatever becomes of the download.
    if (task.cost) this.#o.costs.reported(work, task.cost);
    this.#set(row.work_id, { state: 'saving', progress: 100, expires_at: task.expiresAt });
    if (task.expired || !task.model) {
      this.#set(row.work_id, { state: 'failed', why: task.expired ? 'expired' : 'answer' });
      return true;
    }
    const folder = this.#o.folderOf(row.work_id);
    mkdirSync(folder, { recursive: true });
    const model = path.join(folder, 'model.glb');
    // Each look gives new addresses, so a download that fails is simply tried at the next one.
    await this.#tripo.download(task.model, model, FILE_BYTES_LIMIT, this.#stop.signal);
    if ((await endingOf(model, 'model.glb')) !== 'whole') throw new TripoRefused('answer');
    let preview: string | null = null;
    if (task.preview) {
      try {
        await this.#tripo.download(task.preview, path.join(folder, 'preview'), TRIPO_PICTURE_BYTES, this.#stop.signal);
        if ('pictures' in checkPictures(['preview'], folder, folder)) preview = 'preview';
      } catch {
        // Without it the order waits for a picture, like one made by hand.
      }
    }
    if (this.#stop.signal.aborted) return true;
    await this.#o.arrived(row.work_id, { model: 'model.glb', preview });
    this.#set(row.work_id, { state: 'done', why: null });
    rmSync(folder, { recursive: true, force: true });
    return true;
  }

  // ---- what the user sees and presses ------------------------------------------------------------------------------

  find(workId: string): TripoJob | null {
    return this.#db.prepare('SELECT 1 FROM tripo_jobs WHERE work_id = ?').get(workId) ? this.get(workId) : null;
  }

  /** Whether something of this service member is on its way and goes on by itself: not one in doubt, or one that waits for the user. */
  busy(serviceId: string): boolean {
    return this.#db.prepare("SELECT 1 FROM tripo_jobs WHERE service_id = ? AND (state IN ('preparing', 'sending') OR (state IN ('waiting', 'saving') AND why IS NULL) OR (state = 'waiting' AND why NOT IN ('key', 'no_key', 'slow')))").get(serviceId) !== undefined;
  }

  get(workId: string): TripoJob {
    const row = this.#row(workId);
    return { workId: row.work_id, serviceId: row.service_id, state: row.state, taskId: row.task_id, why: row.why, progress: row.progress, expiresAt: row.expires_at, createdAt: row.created_at, sentAt: row.sent_at };
  }

  /** "Ask again": for a job that was given up on, or whose files did not come. Sends nothing. */
  askAgain(workId: string): void {
    const row = this.#row(workId);
    if (row.state !== 'waiting' && row.state !== 'saving') throw conflict('tripo_not_open', 'There is nothing to ask about.');
    this.#set(workId, { why: null });
    this.#follow(workId);
  }

  #unsure(workId: string): Row {
    const row = this.#row(workId);
    if (row.state !== 'unsure') throw conflict('tripo_not_unsure', 'This order is not in doubt.');
    return row;
  }

  /** For an order in doubt: the account's charges since shortly before it was sent, for the user to look for it. */
  async chargesSince(workId: string): Promise<TripoUsage[]> {
    const row = this.#unsure(workId);
    const from = Date.parse(row.sent_at ?? row.created_at) - 5 * 60_000;
    const known = new Set((this.#db.prepare('SELECT task_id FROM tripo_jobs WHERE task_id IS NOT NULL').all() as Array<{ task_id: string }>).map((one) => one.task_id));
    return (await this.#free(row.service_id, (key) => this.#tripo.usage(key))).filter((one) => !known.has(one.taskId) && !(Date.parse(one.at) < from));
  }

  /** The user found it: LUDYN follows that job. */
  itArrived(workId: string, taskId: string): TripoJob {
    this.#unsure(workId);
    if (!isTaskId(taskId)) throw unprocessable('tripo_task_id', "This is not one of Tripo's job IDs.");
    if (this.#db.prepare('SELECT 1 FROM tripo_jobs WHERE task_id = ?').get(taskId)) throw conflict('tripo_task_taken', 'That job belongs to another order.');
    this.#set(workId, { state: 'waiting', task_id: taskId });
    this.#follow(workId);
    return this.get(workId);
  }

  /** The user says it never arrived: the estimate is taken back. Sending again is a new order, with a new press. */
  itDidNot(workId: string): TripoJob {
    this.#unsure(workId);
    this.#fail(workId, 'said_no');
    return this.get(workId);
  }
}

/** Ends at once, without an error, when `signal` does. */
function sleep(ms: number, signal: AbortSignal): Promise<void> {
  if (signal.aborted) return Promise.resolve();
  return new Promise((resolve) => {
    const end = () => {
      clearTimeout(timer);
      signal.removeEventListener('abort', end);
      resolve();
    };
    const timer = setTimeout(end, ms);
    timer.unref?.();
    signal.addEventListener('abort', end);
  });
}
