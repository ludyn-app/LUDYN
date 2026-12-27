import { createHash, createPublicKey, verify, type KeyObject } from 'node:crypto';
import { createWriteStream, existsSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { pipeline } from 'node:stream/promises';
import { Readable } from 'node:stream';
import type { DatabaseSync } from 'node:sqlite';
import { conflict } from '../errors.ts';
import { copyDatabase } from '../db/database.ts';
import type { EventHub } from '../events.ts';
import type { FailedApplyReason, NewVersion, UpdateCheck, UpdateNotes, UpdateProblem, UpdateState } from '../../shared/updates.ts';
import { UpdateMemory } from './memory.ts';

// Updating LUDYN itself (its additions and the "do not" list).
// - New versions are the Releases of LUDYN's public repo on GitHub, read as anybody reads them: no account, nothing
//   about this computer. The two addresses are GitHub's own way of saying "the newest release's file of this name"
//   (docs.github.com, Linking to releases).
// - A signed manifest (Ed25519, the update key built in) is one of the files of the newest Release. It says the version,
//   which file of that Release it is, its SHA-256 and size, the oldest Electron it runs on and what it changes. The
//   signature is over its whole text, so nothing in it can be changed or added. One that does not verify is not used.
// - Checked a minute after start and every 6 hours after that (the setting can turn it off), and when the user asks. A
//   newer version is only told of: one line on My Desk with what it changes and, once for each version, a Windows
//   notification. Nothing of it is downloaded before the user says yes.
// - After the yes the file is downloaded into the profile with Range, so an interrupted download goes on next time, then
//   checked against size and SHA-256; a file that does not check out is thrown away and downloaded again at a later check,
//   and nothing is installed.
// - Ready: only "Restart and update" applies it, and with members running it first asks. No status bar, no percentage, no
//   "blocked" mark, no automatic install of any kind.
// - Before applying, the database is copied into state/backups (the newest 3 kept); main swaps the files once LUDYN has
//   closed as it always does.

export const FIRST_CHECK_MS = 60_000;
export const CHECK_EVERY_MS = 6 * 3_600_000;
const BACKUPS_KEPT = 3;
/** The signed manifest's name among the files of a Release (scripts/lib/update-file.mjs writes it). */
export const MANIFEST_FILE = 'ludyn-update.json';
const MANIFEST_MAX = 256 * 1024;
const ASK_LIMIT_MS = 30_000;
const DOWNLOAD_LIMIT_MS = 30 * 60_000;
/** What of a fix note is shown beside the notes of a version. */
const YOURS_WORDS = 160;

export interface UpdateManifest {
  version: string;
  /** The update's name among the files of the same Release. */
  file: string;
  sha256: string;
  size: number;
  minElectron: string;
  publishedAt: string;
  /** What this version changes, for the user: plain text. */
  notes: UpdateNotes | null;
}

export interface UpdateConfig {
  /** The update key (Base64 of its 32 bytes): built in; empty until the real one exists. Empty: never checks. */
  publicKey: string;
  /** The address of the repo's Releases, without a slash at the end. https, or this computer for tests. */
  releases: string;
  appVersion: string;
  electronVersion: string;
  /** Whether this LUDYN can swap its files (a packaged one); a development run only downloads and checks. */
  canApply: boolean;
  /** Development runs and tests only: other check times. */
  devFirstCheckMs?: number;
  devCheckEveryMs?: number;
}

/** Outcomes after which that version is never offered again: a newer one is. */
const FAILED: ReadonlySet<string> = new Set(['rolled-back', 'no-app', 'stuck']);

export interface UpdateOptions {
  db: DatabaseSync;
  events: EventHub;
  home: string;
  config: UpdateConfig;
  /** Whether "check for updates automatically" is on. */
  autoCheck(): boolean;
  /** The user's own fix notes the developer marked as done, and in which version. */
  fixed(): Array<{ n: number; words: string; fixedIn: string }>;
  /** How many members' CLIs are running (asked before restarting). */
  runningCount(): number;
  /** Main swaps the files after LUDYN has closed (the process message). */
  apply(info: { version: string; zip: string }): void;
  log?(line: string): void;
}

/** -1, 0 or 1, comparing dotted numbers ("0.10.2" > "0.9.9"). */
export function compareVersions(a: string, b: string): number {
  const left = a.split('.').map((part) => Number.parseInt(part, 10) || 0);
  const right = b.split('.').map((part) => Number.parseInt(part, 10) || 0);
  for (let index = 0; index < Math.max(left.length, right.length); index++) {
    const difference = (left[index] ?? 0) - (right[index] ?? 0);
    if (difference !== 0) return Math.sign(difference);
  }
  return 0;
}

/** DER prefix that wraps a raw 32-byte Ed25519 key (SPKI). */
const SPKI_PREFIX = Buffer.from('302a300506032b6570032100', 'hex');

/** A public key given as Base64 of its 32 raw bytes. */
function publicKeyFrom(raw: string): KeyObject | null {
  const bytes = Buffer.from(raw.trim(), 'base64');
  if (bytes.length !== 32) return null;
  return createPublicKey({ key: Buffer.concat([SPKI_PREFIX, bytes]), format: 'der', type: 'spki' });
}

/**
 * The manifest in a Release's file `{ "text": "...", "signature": "..." }`, if the signature over the whole text is right
 * under this key; null otherwise. Read only once it verified. A field this LUDYN does not know changes nothing.
 */
export function readManifest(file: string, publicKeyBase64: string): UpdateManifest | null {
  const key = publicKeyFrom(publicKeyBase64);
  if (!key) return null;
  try {
    const { text, signature } = JSON.parse(file) as { text?: unknown; signature?: unknown };
    if (typeof text !== 'string' || typeof signature !== 'string' || !verify(null, Buffer.from(text, 'utf8'), key, Buffer.from(signature, 'base64'))) return null;
    const raw = JSON.parse(text) as Record<string, unknown>;
    const { version, file: name, sha256, size, minElectron, publishedAt } = raw;
    // The version names a folder, so it is numbers and dots only.
    if (typeof version !== 'string' || !/^\d{1,6}(\.\d{1,6}){1,3}$/.test(version) || typeof name !== 'string' || typeof sha256 !== 'string' || !/^[0-9a-f]{64}$/i.test(sha256)) return null;
    if (typeof size !== 'number' || !Number.isSafeInteger(size) || size <= 0 || typeof minElectron !== 'string' || typeof publishedAt !== 'string') return null;
    return { version, file: name, sha256, size, minElectron, publishedAt, notes: notesIn(raw['notes']) };
  } catch {
    return null;
  }
}

function notesIn(raw: unknown): UpdateNotes | null {
  if (typeof raw !== 'object' || raw === null) return null;
  const { 'zh-TW': zh, en } = raw as Record<string, unknown>;
  const notes: UpdateNotes = { ...(typeof zh === 'string' && zh.trim() ? { 'zh-TW': zh.trim() } : {}), ...(typeof en === 'string' && en.trim() ? { en: en.trim() } : {}) };
  return Object.keys(notes).length > 0 ? notes : null;
}

/** The notes kept beside a checked download. */
function notesOnDisk(file: string): UpdateNotes | null {
  try {
    return notesIn((JSON.parse(readFileSync(file, 'utf8')) as { notes?: unknown }).notes);
  } catch {
    return null;
  }
}

/** GitHub could not be asked. */
class NoAnswer extends Error {}

/** What the last check came to. All empty: nothing to say beside what is offered or ready. */
type Found = Pick<UpdateCheck, 'newest' | 'newer'> & { problem: UpdateProblem | null };
const NOTHING: Found = { problem: null, newest: false, newer: null };

/** A short answer, read whole; '' when it is longer than a manifest can be. */
async function textOf(response: Response): Promise<string> {
  const parts: Buffer[] = [];
  let size = 0;
  try {
    for await (const part of response.body ?? []) {
      parts.push(Buffer.from(part));
      size += part.length;
      if (size > MANIFEST_MAX) return '';
    }
  } catch {
    throw new NoAnswer();
  }
  return Buffer.concat(parts).toString('utf8');
}

export class Updater {
  #o: UpdateOptions;
  #dir: string;
  #first: ReturnType<typeof setTimeout> | null = null;
  #every: ReturnType<typeof setInterval> | null = null;
  #checking: Promise<void> | null = null;
  /** A check that really asks is under way. */
  #asking = false;
  #found: Found = NOTHING;
  #memory: UpdateMemory;
  /** False without a key: no version could be trusted, so nobody is asked and nothing about it is shown. */
  #on: boolean;
  #closed = new AbortController();
  /** The newest version, when it is newer, this LUDYN can take it, and it is not downloaded. */
  #offer: UpdateManifest | null = null;
  #ready: { version: string; zip: string; notes: UpdateNotes | null } | null = null;
  #reinstall: { version: string; page: string } | null = null;
  /** Versions whose apply failed: not offered again. */
  #failed = new Set<string>();
  #failedApply: { version: string; reason: FailedApplyReason; file: string } | null = null;

  constructor(options: UpdateOptions) {
    this.#o = options;
    this.#dir = path.join(options.home, 'state', 'updates');
    this.#readResults();
    this.#ready = this.#readyOnDisk();
    this.#memory = new UpdateMemory(options.home);
    this.#on = options.config.publicKey !== '';
    const { protocol, hostname } = new URL(options.config.releases);
    if (protocol !== 'https:' && hostname !== '127.0.0.1') throw new Error('New versions are only asked for over https.');
  }

  /**
   * What the update program wrote last time (state/updates/result-<version>.txt; ".seen" once dismissed). A version
   * that failed is remembered and its file removed; a result not yet dismissed is said on My Desk.
   */
  #readResults(): void {
    if (!existsSync(this.#dir)) return;
    for (const name of readdirSync(this.#dir)) {
      const match = /^result-(.+?)(\.seen)?\.txt$/.exec(name);
      if (!match) continue;
      const [, version = '', seen] = match;
      const file = path.join(this.#dir, name);
      const outcome = readFileSync(file, 'utf8').trim();
      if (outcome === 'started') {
        rmSync(file, { force: true });
        continue;
      }
      if (FAILED.has(outcome)) {
        this.#failed.add(version);
        rmSync(path.join(this.#dir, version), { recursive: true, force: true });
      }
      if (!seen && (FAILED.has(outcome) || outcome === 'in-use')) {
        this.#log(`the update to ${version} was not applied last time (${outcome})`);
        this.#failedApply = { version, reason: outcome as FailedApplyReason, file };
      }
    }
  }

  /** 知道了 on the "not applied" line: it goes, and stays gone after a restart. */
  dismiss(): UpdateState {
    const shown = this.#failedApply;
    if (shown) {
      renameSync(shown.file, shown.file.replace(/\.txt$/, '.seen.txt'));
      this.#failedApply = null;
      this.#announce();
    }
    return this.state();
  }

  #log(line: string): void {
    (this.#o.log ?? ((text: string) => console.log(`[update] ${text}`)))(line);
  }

  /** An update downloaded and checked before (LUDYN restarted without applying it): still ready. */
  #readyOnDisk(): { version: string; zip: string; notes: UpdateNotes | null } | null {
    if (!existsSync(this.#dir)) return null;
    for (const version of readdirSync(this.#dir).filter((name) => /^\d/.test(name)).sort(compareVersions).reverse()) {
      const folder = path.join(this.#dir, version);
      const zip = path.join(folder, 'update.zip');
      if (compareVersions(version, this.#o.config.appVersion) <= 0) {
        // This version or an older one: its file has done its work, and is the size of LUDYN.
        rmSync(folder, { recursive: true, force: true });
      } else if (!this.#failed.has(version) && existsSync(zip) && existsSync(path.join(folder, 'checked'))) {
        return { version, zip, notes: notesOnDisk(path.join(folder, 'checked')) };
      }
    }
    return null;
  }

  /** Starts the checks: a minute after start, then every 6 hours; only with a key and the setting on. */
  start(): void {
    if (!this.#on) return;
    this.#first = setTimeout(() => void this.check(), this.#o.config.devFirstCheckMs ?? FIRST_CHECK_MS);
    this.#every = setInterval(() => void this.check(), this.#o.config.devCheckEveryMs ?? CHECK_EVERY_MS);
  }

  stop(): void {
    if (this.#first) clearTimeout(this.#first);
    if (this.#every) clearInterval(this.#every);
    this.#closed.abort();
  }

  state(): UpdateState {
    const { later } = this.#memory.now;
    const offer = this.#asked();
    const ready = this.#ready;
    return {
      offer: offer && { ...this.#told(offer), later: later === offer.version },
      // One question at a time: an older one that is ready waits while a newer one is asked about.
      ready: ready && !(offer && later !== offer.version) ? this.#told(ready) : null,
      reinstall: this.#reinstall,
      failedApply: this.#failedApply ? { version: this.#failedApply.version, reason: this.#failedApply.reason } : null,
      tell: this.#tell(),
      check: this.#on ? { checking: this.#asking, problem: this.#found.problem, at: this.#memory.now.at, newest: this.#found.newest, newer: this.#found.newer, auto: this.#o.autoCheck() } : null,
    };
  }

  /** The version the user is asked about: found, and not said yes to. */
  #asked(): UpdateManifest | null {
    return this.#offer && this.#memory.now.wanted !== this.#offer.version ? this.#offer : null;
  }

  #told({ version, notes }: { version: string; notes: UpdateNotes | null }): NewVersion {
    return { version, notes, yours: this.#yours(version) };
  }

  /** The user's own fix notes that are done in this version, and were not in the one that is running. */
  #yours(version: string): Array<{ n: number; words: string }> {
    return this.#o
      .fixed()
      .filter(({ fixedIn }) => compareVersions(fixedIn, this.#o.config.appVersion) > 0 && compareVersions(fixedIn, version) <= 0)
      .map(({ n, words }) => ({ n, words: words.length > YOURS_WORDS ? `${words.slice(0, YOURS_WORDS)}…` : words }));
  }

  /** The newest version there is to tell of, if it was not told of before. */
  #tell(): string | null {
    const version = [this.#asked()?.version, this.#ready?.version, this.#reinstall?.version].filter((one) => one !== undefined).sort(compareVersions).at(-1);
    if (version === undefined || !this.#o.autoCheck()) return null;
    const { told } = this.#memory.now;
    return told !== null && compareVersions(version, told) <= 0 ? null : version;
  }
  /** Told: not again, also after a restart. False when it was told already (another window was first). */
  told(version: unknown): boolean {
    if (version !== this.#tell() || typeof version !== 'string') return false;
    this.#memory.set({ told: version });
    this.#changed();
    return true;
  }

  // ---- the user's answer --------------------------------------------------------------------------------------------------------

  /** 更新: this version is downloaded now, and goes on by itself if that is interrupted. */
  download(version: unknown): void {
    const offer = this.#needOffer(version);
    this.#memory.set({ wanted: offer.version, later: null });
    this.#found = { ...NOTHING, newer: { version: offer.version, why: 'downloading' } };
    this.#announce();
    // Asked again first: the newest may be a newer one by now. A check still under way ends before.
    void Promise.resolve(this.#checking).then(() => this.check(true));
  }

  /** 先不要: My Desk does not ask about this version again; 關於 still has it. */
  later(version: unknown): void {
    this.#memory.set({ later: this.#needOffer(version).version });
    this.#announce();
  }

  #needOffer(version: unknown): UpdateManifest {
    const offer = this.#asked();
    if (!offer || offer.version !== version) throw conflict('update_not_offered', 'This version is not waiting for an answer.');
    return offer;
  }

  // ---- checking ----------------------------------------------------------------------------------------------------------------

  /** One check: the manifest, then the file if the user said yes to it. `byUser`: also with the setting off. */
  check(byUser = false): Promise<void> {
    this.#checking ??= this.#check(byUser)
      .catch((error: unknown) => this.#log(`the check stopped: ${error instanceof Error ? error.message : 'unknown'}`))
      .finally(() => {
        this.#checking = null;
        if (!this.#asking) return;
        this.#asking = false;
        this.#changed();
      });
    return this.#checking;
  }

  async #check(byUser: boolean): Promise<void> {
    if (!this.#on || (!byUser && !this.#o.autoCheck())) return;
    this.#asking = true;
    this.#changed();
    try {
      this.#found = await this.#look();
    } catch (error) {
      if (!(error instanceof NoAnswer)) throw error;
      this.#found = { ...NOTHING, problem: 'offline' };
    }
  }

  /** A file of the newest Release, as anybody can get it. The address of the file itself comes from GitHub (a redirect). */
  async #get(name: string, headers: Record<string, string>, limitMs: number): Promise<Response> {
    try {
      return await fetch(`${this.#o.config.releases}/latest/download/${encodeURIComponent(name)}`, { headers: { 'User-Agent': 'LUDYN', ...headers }, signal: AbortSignal.any([this.#closed.signal, AbortSignal.timeout(limitMs)]) });
    } catch {
      throw new NoAnswer();
    }
  }

  async #look(): Promise<Found> {
    const { publicKey, appVersion, electronVersion, releases } = this.#o.config;
    const response = await this.#get(MANIFEST_FILE, {}, ASK_LIMIT_MS);
    if (!response.ok) {
      await response.body?.cancel();
      this.#log(`no answer about the newest version (${response.status})`);
      return { ...NOTHING, problem: response.status === 404 ? 'not_there' : 'offline' };
    }
    const manifest = readManifest(await textOf(response), publicKey);
    if (!manifest) {
      this.#log('the manifest did not verify; not used');
      return { ...NOTHING, problem: 'not_usable' };
    }
    const { version } = manifest;
    this.#memory.set({ at: new Date().toISOString() });
    if (this.#reinstall && this.#reinstall.version !== version) this.#reinstall = null;
    if (this.#offer && this.#offer.version !== version) this.#offer = null;
    if (compareVersions(version, appVersion) <= 0) return { ...NOTHING, newest: true };
    if (this.#ready?.version === version) return NOTHING;
    if (this.#failed.has(version)) {
      // Failed to apply once: never offered again; the next version is.
      this.#log(`version ${version} failed to apply before; waiting for a newer one`);
      return { ...NOTHING, newer: { version, why: 'failed_before' } };
    }
    if (compareVersions(electronVersion, manifest.minElectron) < 0) {
      // Only the files inside LUDYN are swapped; another Electron needs the whole of it again.
      this.#log(`version ${version} needs Electron ${manifest.minElectron} (this is ${electronVersion}); not taken`);
      this.#reinstall = { version, page: `${releases}/latest` };
      this.#announce();
      return NOTHING;
    }
    this.#offer = manifest;
    if (this.#memory.now.wanted !== version) {
      this.#announce();
      return NOTHING;
    }
    this.#found = { ...NOTHING, newer: { version, why: 'downloading' } };
    this.#changed();
    const got = await this.#download(manifest);
    return got === 'ready' ? NOTHING : got === 'wrong' ? { ...NOTHING, problem: 'not_usable' } : { ...NOTHING, newer: { version, why: 'stopped' } };
  }

  async #download(manifest: UpdateManifest): Promise<'ready' | 'stopped' | 'wrong'> {
    const folder = path.join(this.#dir, manifest.version);
    mkdirSync(folder, { recursive: true });
    const part = path.join(folder, 'update.zip.part');
    const zip = path.join(folder, 'update.zip');
    const have = existsSync(part) ? statSync(part).size : 0;
    if (have < manifest.size) {
      try {
        const response = await this.#get(manifest.file, have > 0 ? { Range: `bytes=${have}-` } : {}, DOWNLOAD_LIMIT_MS);
        if (!response.ok || !response.body) {
          await response.body?.cancel();
          this.#log(`the download of ${manifest.version} was not given (${response.status}); asked again at the next check`);
          // The Release names a file it does not have: waiting does not mend that.
          return response.status === 404 ? 'wrong' : 'stopped';
        }
        // A server that ignored the range sends everything again: start the file over.
        const append = have > 0 && response.status === 206;
        await pipeline(Readable.fromWeb(response.body as import('node:stream/web').ReadableStream), createWriteStream(part, { flags: append ? 'a' : 'w' }));
      } catch {
        // Interrupted: what came is kept; the next check goes on from there.
        this.#log(`the download of ${manifest.version} stopped at ${existsSync(part) ? statSync(part).size : 0} of ${manifest.size} bytes; it goes on at the next check`);
        return 'stopped';
      }
    }
    const size = existsSync(part) ? statSync(part).size : 0;
    const sha256 = size > 0 ? createHash('sha256').update(readFileSync(part)).digest('hex') : '';
    if (size !== manifest.size || sha256 !== manifest.sha256.toLowerCase()) {
      // Not what was signed for: thrown away, never installed, downloaded again at a later check.
      rmSync(folder, { recursive: true, force: true });
      this.#log(`the downloaded update ${manifest.version} did not verify (size ${size}, SHA-256 ${sha256 || 'none'}); not installed, tried again later`);
      return 'wrong';
    }
    renameSync(part, zip);
    writeFileSync(path.join(folder, 'checked'), JSON.stringify(manifest));
    this.#ready = { version: manifest.version, zip, notes: manifest.notes };
    this.#offer = null;
    this.#log(`version ${manifest.version} is ready`);
    this.#announce();
    return 'ready';
  }

  #changed(): void {
    this.#o.events.publish('update.changed', 'update', {});
  }
  #announce(): void {
    this.#changed();
    this.#o.events.publish('desk.changed', 'update', {});
  }

  /**
   * "Restart and update". With members running and not confirmed: says how many, changes nothing. Otherwise the
   * database is copied into state/backups and main is told to swap the files once LUDYN has closed.
   */
  apply(confirmed: boolean): { needsConfirm: true; running: number } | { applying: true } {
    const ready = this.#ready;
    if (!ready) throw conflict('update_not_ready', 'No update is ready.');
    if (!this.#o.config.canApply) throw conflict('update_needs_package', 'Only an installed LUDYN can update itself; this is a development run.');
    const running = this.#o.runningCount();
    if (running > 0 && !confirmed) return { needsConfirm: true, running };
    this.#backup();
    this.#o.apply({ version: ready.version, zip: ready.zip });
    return { applying: true };
  }

  /** A copy of the database, consistent (VACUUM INTO), before the files change; the newest 3 are kept. */
  #backup(): void {
    const folder = path.join(this.#o.home, 'state', 'backups');
    mkdirSync(folder, { recursive: true });
    const file = path.join(folder, `studio-${new Date().toISOString().replace(/[:.]/g, '-')}.sqlite`);
    // Without the tables no copy carries (the browsers' key hashes).
    copyDatabase(this.#o.db, file);
    const old = readdirSync(folder).filter((name) => /^studio-.*\.sqlite$/.test(name)).sort().reverse().slice(BACKUPS_KEPT);
    for (const name of old) rmSync(path.join(folder, name), { force: true });
  }
}
