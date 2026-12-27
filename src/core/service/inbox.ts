import { createHash, randomUUID } from 'node:crypto';
import { copyFileSync, createReadStream, existsSync, lstatSync, mkdirSync, readdirSync, readFileSync, renameSync, rmdirSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { copyFile, lstat, readdir, rm, stat } from 'node:fs/promises';
import path from 'node:path';
import { PREVIEW_BYTES, type InboxFile, type InboxPhase, type InboxStray, type InboxView } from '../../shared/asset-orders.ts';
import { ApiError, conflict, notFound, unprocessable } from '../errors.ts';
import { checkPictures, PICTURE_MAX_BYTES } from '../teamwork/pictures.ts';
import { changesRules, insideProject, realPath, suspiciousPath } from '../worksheet/heavy.ts';
import { canRun, endingOf, INBOX_FOLDER, partName, passingFile, shownName } from './inbox-files.ts';

// Taking in what the user made by hand in an outside tool: each asset order has a folder in the project; finished files
// put there are found, copied into LUDYN's own folder and shown for review.
// - Only copies are made. The files in the folder stay as the user left them, also after they are accepted.
// - A file is whole when its size and date stood still for a while, a known kind reaches its own end, and neither
//   changed while it was copied. Whether it can be opened alone says nothing: Node opens files shared.
// - Nothing is run, unpacked or decoded. In LUDYN's folder the copies have LUDYN's own names, without an extension.
// - What is taken in is written down beside the copies, so a file that came while LUDYN was closed is found later, and
//   an order waiting for review still waits.
// This file knows nothing of quests, money or rights: service.ts does.

export const LOOK_EVERY_MS = 2_000;
export const STILL_MS = 5_000;
export const QUIET_MS = 20_000;
export const FILE_BYTES_LIMIT = 2 * 1024 * 1024 * 1024;
export const FILES_LIMIT = 200;

export type { InboxFile, InboxPhase, InboxView };

export interface PlacedFile {
  id: string;
  /** In the project, with forward slashes. */
  path: string;
  size: number;
  sha256: string;
}

interface KeptFile extends Omit<InboxFile, 'shown'> {
  /** Relative to the folder, as the disk says it; null for a pasted picture. */
  source: string | null;
  mtimeMs: number;
  /** The copy's name in LUDYN's folder, and the copies it took the place of. */
  copy: string;
  older: string[];
  late: boolean;
}

interface Order {
  id: string;
  projectId: string;
  title: string;
  /** Its files come from a service's own answer (receive()): it has no folder in the project, and none is looked at. */
  fetched?: true;
  /** The order's folder in the project, and the part of it files are put in; both '' when fetched. */
  folder: string;
  hand: string;
  phase: InboxPhase;
  /** The user said yes to more files, or bigger ones, than the limits. */
  allowed: boolean;
  next: number;
  files: KeptFile[];
  /** Where the accepted files went, once phase is "placed". */
  placed?: PlacedFile[];
}

/** What one look at the folder found for a file, kept only while LUDYN runs. */
interface Sighting {
  size: number;
  mtimeMs: number;
  since: number;
}

interface Watched {
  order: Order;
  seen: Map<string, Sighting>;
  waiting: InboxView['waiting'];
  tooMany: boolean;
  problem: InboxView['problem'];
  /** What the folder held at the last look, and since when. */
  holds: string;
  holdsSince: number;
  /** "Not ready yet": do not go to review on its own until the folder holds something else than this. */
  notUntil: string | null;
}

export interface InboxOptions {
  /** LUDYN's own folder; the copies wait in its asset-inbox folder. */
  home: string;
  /** The project's own folder: where accepted files go. */
  folderOfProject(projectId: string): string | undefined;
  /** The folder the inbox is in: the profile's for this project; the project's own where an earlier LUDYN put it. */
  inboxBase?(projectId: string): string | undefined;
  /** Something a person can see changed. */
  changed(orderId: string): void;
  now?(): number;
  /** Tests look by hand. */
  lookEveryMs?: number | null;
}

const WORDS = { 'zh-TW': { hand: '交件', reference: '參考' }, en: { hand: 'finished', reference: 'reference' } } as const;

async function sha256Of(file: string): Promise<string> {
  const hash = createHash('sha256');
  for await (const chunk of createReadStream(file)) hash.update(chunk as Buffer);
  return hash.digest('hex');
}

export class Inbox {
  #o: InboxOptions;
  #watched = new Map<string, Watched>();
  #timer: ReturnType<typeof setInterval> | null = null;
  /** Looks and moves go one after another: both wait on the disk while they change an order. */
  #line: Promise<unknown> = Promise.resolve();
  #looking = false;
  #closed = false;

  constructor(options: InboxOptions) {
    this.#o = options;
    const root = this.#root();
    if (existsSync(root)) {
      for (const id of readdirSync(root)) {
        try {
          const order = JSON.parse(readFileSync(path.join(root, id, 'order.json'), 'utf8')) as Order;
          if (order.id === id) this.#watched.set(id, this.#watch(order));
        } catch {
          // Not an order of ours, or one that could not be read: left as it is; the files are still in the project.
        }
      }
    }
    const every = options.lookEveryMs === undefined ? LOOK_EVERY_MS : options.lookEveryMs;
    if (every !== null) {
      this.#timer = setInterval(() => {
        if (!this.#looking) void this.look();
      }, every);
      this.#timer.unref?.();
    }
  }

  /** Ends the looking; resolves once nothing is being copied any more. */
  async dispose(): Promise<void> {
    this.#closed = true;
    if (this.#timer) clearInterval(this.#timer);
    this.#timer = null;
    await this.#line;
  }

  #now(): number {
    return this.#o.now?.() ?? Date.now();
  }
  #root(): string {
    return path.join(this.#o.home, 'asset-inbox');
  }
  #own(orderId: string, ...rest: string[]): string {
    return path.join(this.#root(), orderId, ...rest);
  }
  #watch(order: Order): Watched {
    return { order, seen: new Map(), waiting: [], tooMany: false, problem: null, holds: '', holdsSince: this.#now(), notUntil: null };
  }
  #of(orderId: string): Watched {
    const watched = this.#watched.get(orderId);
    if (!watched) throw notFound('asset_order_not_found', 'There is no such asset order.');
    return watched;
  }
  #inLine<T>(work: () => Promise<T>): Promise<T> {
    const result = this.#line.then(work);
    this.#line = result.catch(() => {});
    return result;
  }

  /** Written beside, then put in place, so a crash leaves the old one or the new one. */
  #save(order: Order): void {
    const file = this.#own(order.id, 'order.json');
    writeFileSync(`${file}.new`, JSON.stringify(order), 'utf8');
    renameSync(`${file}.new`, file);
  }

  // ---- an order's folder -------------------------------------------------------------------------------------------

  /** Makes the order's folder in the project, with copies of its reference pictures (the caller checked those). */
  open(order: { id: string; projectId: string; title: string; language?: 'zh-TW' | 'en'; references?: Array<{ name: string; file: string }> }): InboxView {
    if (this.#watched.has(order.id)) return this.view(order.id);
    if (!/^[\w-]+$/.test(order.id)) throw unprocessable('asset_order_invalid', 'An order ID has letters, digits, - and _ only.');
    const project = this.#o.folderOfProject(order.projectId);
    if (!project || !existsSync(project)) throw conflict('project_missing', "The project's folder is not there.");
    const base = this.#base(order.projectId)!;
    const root = path.join(base, INBOX_FOLDER);
    this.#checkOwnFolder(base, root);
    mkdirSync(root, { recursive: true });
    const words = WORDS[order.language ?? 'zh-TW'];
    const short = partName(order.title.trim().replace(/\s+/g, '-'), 'order').slice(0, 40).replace(/[\ud800-\udbff]$/, '').replace(/[-. ]+$/, '') || 'order';
    const taken = [...readdirSync(root), ...[...this.#watched.values()].filter((one) => one.order.projectId === order.projectId).map((one) => one.order.folder)];
    const number = Math.max(0, ...taken.map((name) => Number(/^(\d{4,9})-/.exec(name)?.[1] ?? 0))) + 1;
    const folder = `${String(number).padStart(4, '0')}-${short}`;
    mkdirSync(path.join(root, folder, words.hand), { recursive: true });
    const references = order.references ?? [];
    if (references.length > 0) mkdirSync(path.join(root, folder, words.reference));
    references.forEach((reference, index) => {
      const name = partName(reference.name, `reference-${index + 1}`);
      writeFileSync(path.join(root, folder, words.reference, references.slice(0, index).some((other) => other.name === reference.name) ? `${index + 1}-${name}` : name), readFileSync(reference.file));
    });
    const kept: Order = { id: order.id, projectId: order.projectId, title: order.title, folder, hand: words.hand, phase: 'collecting', allowed: false, next: 1, files: [] };
    mkdirSync(this.#own(order.id), { recursive: true });
    this.#save(kept);
    this.#watched.set(order.id, this.#watch(kept));
    return this.view(order.id);
  }

  /** An order whose files LUDYN downloads itself: nothing is made in the project until they are accepted. */
  openFetched(order: { id: string; projectId: string; title: string }): void {
    if (this.#watched.has(order.id)) return;
    if (!/^[\w-]+$/.test(order.id)) throw unprocessable('asset_order_invalid', 'An order ID has letters, digits, - and _ only.');
    const kept: Order = { id: order.id, projectId: order.projectId, title: order.title, fetched: true, folder: '', hand: '', phase: 'collecting', allowed: true, next: 1, files: [] };
    mkdirSync(this.#own(order.id), { recursive: true });
    this.#save(kept);
    this.#watched.set(order.id, this.#watch(kept));
  }

  /** What a service made is here, whole: it goes to review. A second time, nothing changes. `proof`: only to look at. */
  receive(orderId: string, files: Array<{ file: string; name: string; proof?: boolean }>): Promise<void> {
    return this.#inLine(async () => {
      const watched = this.#watched.get(orderId);
      if (!watched || watched.order.files.length > 0) return;
      const { order } = watched;
      const taken: KeptFile[] = [];
      for (const given of files) {
        const copy = `f${order.next++}`;
        const to = this.#own(orderId, copy);
        await copyFile(given.file, to);
        const { size } = await stat(to);
        const { name } = this.#nameFor(order, given.name);
        taken.push({ id: copy, source: null, name, renamed: false, size, mtimeMs: 0, sha256: await sha256Of(to), version: 1, checked: given.proof !== true, runs: canRun(name), picture: this.#isPicture(orderId, copy, size), proof: given.proof === true, copy, older: [], late: false });
      }
      order.files.push(...taken);
      this.#settlePhase(order);
      this.#done(watched);
    });
  }

  /** The inbox must be a folder of the project itself, not a link to somewhere else. */
  #checkOwnFolder(project: string, folder: string): void {
    if (realPath(folder).toLowerCase() !== path.join(realPath(project), path.relative(project, folder)).toLowerCase()) throw unprocessable('folder_outside', 'The folder must be inside the project.');
  }

  #handFolder(order: Order): string | null {
    const base = order.fetched ? undefined : this.#base(order.projectId);
    return base ? path.join(base, INBOX_FOLDER, order.folder, order.hand) : null;
  }

  #base(projectId: string): string | undefined {
    return this.#o.inboxBase ? this.#o.inboxBase(projectId) : this.#o.folderOfProject(projectId);
  }

  /** Forgets an order and clears LUDYN's copies. The folder in the project goes only when the user put nothing there. */
  close(orderId: string): Promise<void> {
    this.#of(orderId);
    return this.#inLine(async () => {
      const watched = this.#watched.get(orderId);
      if (!watched) return;
      this.#watched.delete(orderId);
      const hand = this.#handFolder(watched.order);
      if (hand && existsSync(hand) && readdirSync(hand).length === 0) rmSync(path.dirname(hand), { recursive: true, force: true });
      rmSync(this.#own(orderId), { recursive: true, force: true });
    });
  }

  // ---- looking -----------------------------------------------------------------------------------------------------

  /** Looks at every open order's folder once. */
  look(): Promise<void> {
    return this.#inLine(async () => {
      this.#looking = true;
      try {
        for (const watched of [...this.#watched.values()]) {
          if (this.#closed) return;
          if (watched.order.phase === 'placed' || watched.order.fetched) continue;
          const before = JSON.stringify(this.#view(watched));
          await this.#lookAt(watched);
          if (!this.#closed && JSON.stringify(this.#view(watched)) !== before) this.#o.changed(watched.order.id);
        }
      } finally {
        this.#looking = false;
      }
    });
  }

  async #lookAt(watched: Watched): Promise<void> {
    const { order } = watched;
    const project = this.#o.folderOfProject(order.projectId);
    const hand = this.#handFolder(order);
    watched.problem = null;
    if (!project || !hand || !existsSync(project)) {
      watched.problem = 'project_missing';
      return;
    }
    try {
      this.#checkOwnFolder(project, hand);
      mkdirSync(hand, { recursive: true });
    } catch {
      watched.problem = 'folder_outside';
      return;
    }
    const now = this.#now();
    const limit = order.allowed ? Infinity : FILES_LIMIT;
    const found = await this.#filesIn(hand, limit);
    const holds = JSON.stringify([...found.files, ...found.passing].map((file) => [file.relative, file.size, file.mtimeMs]));
    if (holds !== watched.holds) {
      watched.holds = holds;
      watched.holdsSince = now;
    }
    const waiting: InboxView['waiting'] = found.links.map((relative) => ({ shown: shownName(relative), why: 'link' }));
    watched.tooMany = found.files.length > limit;
    const seen = new Map<string, Sighting>();
    for (const file of watched.tooMany ? [] : found.files) {
      const wait = (why: InboxView['waiting'][number]['why']) => waiting.push({ shown: shownName(file.relative), why });
      const earlier = watched.seen.get(file.relative);
      const since = earlier && earlier.size === file.size && earlier.mtimeMs === file.mtimeMs ? earlier.since : now;
      seen.set(file.relative, { size: file.size, mtimeMs: file.mtimeMs, since });
      const kept = order.files.find((one) => one.source === file.relative);
      if (kept && kept.size === file.size && kept.mtimeMs === file.mtimeMs) continue;
      if (now - since < STILL_MS) wait('writing');
      else if (file.size === 0) wait('empty');
      else if (file.size > FILE_BYTES_LIMIT && !order.allowed) wait('too_big');
      else {
        const result = await this.#take(watched, path.join(hand, file.relative), file, kept);
        if (result !== 'taken') wait(result);
        if (result === 'writing') seen.set(file.relative, { size: -1, mtimeMs: -1, since: now });
      }
      if (this.#closed) return;
    }
    watched.seen = seen;
    watched.waiting = waiting;
    // Taken out of the folder again before review: a wrong file. (For a moment only: a program saving it anew.)
    if (order.phase === 'collecting' && found.whole && !watched.tooMany && now - watched.holdsSince >= STILL_MS) {
      const gone = order.files.filter((file) => file.source !== null && !seen.has(file.source));
      if (gone.length > 0) {
        order.files = order.files.filter((file) => !gone.includes(file));
        this.#save(order);
        for (const file of gone) for (const copy of [file.copy, ...file.older]) rmSync(this.#own(order.id, copy), { force: true });
      }
    }
    const settled = watched.waiting.every((one) => one.why === 'link') && !watched.tooMany;
    if (order.phase === 'collecting' && order.files.length > 0 && settled && now - watched.holdsSince >= QUIET_MS && watched.notUntil !== watched.holds) {
      this.#arrived(watched);
      this.#save(order);
    }
  }

  /** `whole`: every folder could be read. */
  async #filesIn(hand: string, limit: number): Promise<{ files: Array<{ relative: string; size: number; mtimeMs: number }>; passing: Array<{ relative: string; size: number; mtimeMs: number }>; links: string[]; whole: boolean }> {
    let whole = true;
    const files: Array<{ relative: string; size: number; mtimeMs: number }> = [];
    const passing: typeof files = [];
    const links: string[] = [];
    const folders = [''];
    while (folders.length > 0 && files.length <= limit) {
      const folder = folders.shift()!;
      let names: string[];
      try {
        names = (await readdir(path.join(hand, folder))).sort();
      } catch {
        whole = false; // went away meanwhile, or a disk that does not answer
        continue;
      }
      for (const name of names) {
        const relative = folder === '' ? name : `${folder}/${name}`;
        try {
          const info = await lstat(path.join(hand, relative));
          // A junction is a link here too; neither is followed.
          if (info.isSymbolicLink()) links.push(relative);
          else if (info.isDirectory()) folders.push(relative);
          else if (info.isFile()) (passingFile(name) ? passing : files).push({ relative, size: info.size, mtimeMs: info.mtimeMs });
        } catch {
          // Went away meanwhile.
        }
        if (files.length > limit) break;
      }
    }
    return { files, passing, links, whole };
  }

  /** Copies one file that stood still into LUDYN's folder. */
  async #take(watched: Watched, from: string, file: { relative: string; size: number; mtimeMs: number }, kept: KeptFile | undefined): Promise<'taken' | 'writing' | 'incomplete' | 'unreadable'> {
    const { order } = watched;
    const copy = `f${order.next++}`;
    const to = this.#own(order.id, copy);
    // Where the file really is, right before and right after: a folder on the way may have become a link since the look.
    const inPlace = () => this.#checkOwnFolder(this.#base(order.projectId)!, from);
    try {
      inPlace();
      const ending = await endingOf(from, file.relative);
      if (ending === 'incomplete') return 'incomplete';
      await copyFile(from, to);
      const [after, copied] = [await stat(from), await stat(to)];
      inPlace();
      if (after.size !== file.size || after.mtimeMs !== file.mtimeMs || copied.size !== file.size) {
        await rm(to, { force: true });
        return 'writing';
      }
      const sha256 = await sha256Of(to);
      const picture = this.#isPicture(order.id, copy, file.size);
      const fields = { size: file.size, mtimeMs: file.mtimeMs, sha256, picture, copy, checked: ending === 'whole' };
      if (kept && kept.sha256 === sha256) {
        // Saved again without a change: not another version.
        kept.mtimeMs = file.mtimeMs;
        await rm(to, { force: true });
      } else if (kept) {
        kept.older.push(kept.copy);
        Object.assign(kept, fields, { version: kept.version + 1 });
        if (order.phase === 'review' || order.phase === 'needs_picture') this.#settlePhase(order);
      } else {
        const { name, renamed } = this.#nameFor(order, file.relative);
        order.files.push({ id: copy, source: file.relative, name, renamed, version: 1, runs: canRun(file.relative), proof: false, older: [], late: order.phase !== 'collecting', ...fields });
      }
      this.#save(order);
      return 'taken';
    } catch {
      // In use by a program that does not share it, no right to read it, or no room: tried again at the next look.
      rmSync(to, { force: true });
      return 'unreadable';
    }
  }

  #isPicture(orderId: string, copy: string, size: number): boolean {
    return size <= PICTURE_MAX_BYTES && 'pictures' in checkPictures([copy], this.#own(orderId), this.#own(orderId));
  }

  #nameFor(order: Order, relative: string): { name: string; renamed: boolean } {
    const parts = relative.split('/').map((part, index, all) => partName(part, index === all.length - 1 ? `file-${order.files.length + 1}${/^\.\w{1,10}$/.exec(path.extname(part))?.[0] ?? ''}` : 'folder'));
    const wanted = parts.join('/');
    const taken = (name: string) => order.files.some((file) => !file.proof && file.name.toLowerCase() === name.toLowerCase());
    const extension = path.posix.extname(wanted);
    let name = wanted;
    for (let n = 2; taken(name); n++) name = `${wanted.slice(0, wanted.length - extension.length)}-${n}${extension}`;
    return { name, renamed: name !== relative };
  }

  #arrived(watched: Watched): void {
    for (const file of watched.order.files) file.late = false;
    watched.order.phase = 'review';
    this.#settlePhase(watched.order);
  }
  #settlePhase(order: Order): void {
    order.phase = order.files.some((file) => file.picture && !file.late) ? 'review' : 'needs_picture';
  }

  // ---- what the user presses ---------------------------------------------------------------------------------------

  #view(watched: Watched): InboxView {
    const { order } = watched;
    const present = ({ source, mtimeMs: _m, copy: _c, older: _o, late: _l, ...file }: KeptFile): InboxFile => ({ ...file, shown: shownName(source ?? file.name) });
    return {
      id: order.id,
      projectId: order.projectId,
      title: order.title,
      folder: this.#handFolder(order) ?? '',
      phase: order.phase,
      files: order.files.filter((file) => !file.late).map(present),
      late: order.files.filter((file) => file.late).map(present),
      waiting: watched.waiting,
      tooMany: watched.tooMany,
      problem: watched.problem,
    };
  }

  view(orderId: string): InboxView {
    return this.#view(this.#of(orderId));
  }

  list(projectId: string): InboxView[] {
    return [...this.#watched.values()].filter((one) => one.order.projectId === projectId).map((one) => this.#view(one));
  }

  /** An order still open for a press. */
  #openOrder(orderId: string): Watched {
    const watched = this.#of(orderId);
    if (watched.order.phase === 'placed') throw conflict('asset_order_settled', 'This order was already accepted.');
    return watched;
  }
  #done(watched: Watched): InboxView {
    this.#save(watched.order);
    this.#o.changed(watched.order.id);
    return this.#view(watched);
  }

  /** 就是這些: to review with what is here, without waiting for the quiet. Also adds what came late. */
  thatIsAll(orderId: string): InboxView {
    const watched = this.#openOrder(orderId);
    if (watched.order.files.every((file) => file.proof)) throw conflict('nothing_received', 'No finished file has come yet.');
    this.#arrived(watched);
    return this.#done(watched);
  }

  /** 還沒好，繼續等: back to collecting, until the folder changes again. */
  notYet(orderId: string): InboxView {
    const watched = this.#openOrder(orderId);
    for (const file of watched.order.files) file.late = false;
    watched.order.phase = 'collecting';
    watched.notUntil = watched.holds;
    return this.#done(watched);
  }

  /** Yes to more files, or bigger ones, than the limits, for this order. */
  allow(orderId: string): InboxView {
    const watched = this.#openOrder(orderId);
    watched.order.allowed = true;
    return this.#done(watched);
  }

  /** The missing picture, pasted or dragged in: a proof for the turn-in, not a file for the project. */
  addPicture(orderId: string, bytes: Buffer): InboxView {
    const watched = this.#openOrder(orderId);
    const { order } = watched;
    if (bytes.length === 0 || bytes.length > PICTURE_MAX_BYTES) throw unprocessable('picture_too_big', 'A picture of at most 16 MB is needed.');
    const copy = `f${order.next++}`;
    writeFileSync(this.#own(orderId, copy), bytes);
    if (!this.#isPicture(orderId, copy, bytes.length)) {
      rmSync(this.#own(orderId, copy), { force: true });
      throw unprocessable('not_picture', 'This is not a PNG, JPEG, GIF or WebP picture of at least 64×64.');
    }
    const name = `picture-${order.files.filter((file) => file.proof).length + 1}`;
    order.files.push({ id: copy, source: null, name, renamed: false, size: bytes.length, mtimeMs: 0, sha256: createHash('sha256').update(bytes).digest('hex'), version: 1, checked: false, runs: false, picture: true, proof: true, copy, older: [], late: false });
    if (order.phase === 'needs_picture') order.phase = 'review';
    return this.#done(watched);
  }

  /** The bytes of one of the order's pictures, for the window. */
  pictureBytes(orderId: string, fileId: string): Buffer {
    const file = this.#of(orderId).order.files.find((one) => one.id === fileId && one.picture);
    if (!file || !existsSync(this.#own(orderId, file.copy))) throw notFound('picture_not_found', 'There is no such picture.');
    return readFileSync(this.#own(orderId, file.copy));
  }

  /** The bytes of a whole GLB among the order's files, for the window to draw. */
  modelBytes(orderId: string, fileId: string): Buffer {
    const file = this.#of(orderId).order.files.find((one) => one.id === fileId && one.checked && path.extname(one.name).toLowerCase() === '.glb' && one.size <= PREVIEW_BYTES);
    if (!file || !existsSync(this.#own(orderId, file.copy))) throw notFound('asset_file_not_found', 'There is no such model, or it is too big to draw.');
    return readFileSync(this.#own(orderId, file.copy));
  }

  /** The copies that are pictures, and the names they came with, for the turn-in (teamwork/pictures.ts checks them again). */
  pictureFiles(orderId: string): Array<{ file: string; name: string }> {
    return this.#of(orderId).order.files.filter((file) => file.picture && !file.late).map((file) => ({ file: this.#own(orderId, file.copy), name: shownName(file.source ?? file.name) }));
  }

  // ---- into the project --------------------------------------------------------------------------------------------

  /**
   * 收下: the ticked files go into a folder of the project. All of them or none: they are first copied beside their
   * place, then renamed into it, and put back when one cannot be. A ticked file that changed since the user looked (by
   * its sha256) is not taken; one that would take the place of another is asked about (`replace`).
   */
  place(orderId: string, input: { files: Array<{ id: string; sha256: string }>; folder: string; replace?: boolean }): Promise<PlacedFile[]> {
    return this.#inLine(async () => {
      const watched = this.#openOrder(orderId);
      const { order } = watched;
      if (order.phase === 'collecting') throw conflict('asset_order_not_ready', 'The files are still coming in.');
      const project = this.#o.folderOfProject(order.projectId);
      if (!project || !existsSync(project)) throw conflict('project_missing', "The project's folder is not there.");
      const folder = this.#target(project, input.folder);
      const picked = [...new Map(input.files.map((one) => [one.id, one])).values()].map((one) => {
        const file = order.files.find((kept) => kept.id === one.id && !kept.proof && !kept.late);
        if (!file) throw notFound('asset_file_not_found', 'There is no such file on this order.');
        if (file.sha256 !== one.sha256) throw conflict('asset_file_changed', 'A file changed after you looked at it.');
        return file;
      });
      if (picked.length === 0) throw unprocessable('asset_files_required', 'Tick at least one file.');
      const target = (file: KeptFile) => path.join(project, folder, ...file.name.split('/'));
      for (const file of picked) this.#checkTarget(project, target(file));
      const there = picked.filter((file) => existsSync(target(file)));
      if (there.length > 0 && input.replace !== true) throw new ApiError(409, 'file_exists', 'A file by that name is already there.', { names: there.map((file) => file.name).join(', ') });
      if (there.some((file) => !lstatSync(target(file)).isFile())) throw conflict('file_exists_folder', 'A folder by that name is already there.');

      // Not in an engine's folder, which would take the files in half copied.
      // A new one each time: one left by a crash may hold a file that was in the project, and is never cleared.
      const base = this.#base(order.projectId)!;
      const stage = path.join(base, INBOX_FOLDER, order.folder, `.placing-${randomUUID().slice(0, 8)}`);
      // For a fetched one, the inbox was made only for this, and goes when nothing else is in it.
      const clear = () => {
        rmSync(stage, { recursive: true, force: true });
        try {
          if (order.fetched) rmdirSync(path.join(base, INBOX_FOLDER));
        } catch {
          // Others' orders are in it.
        }
      };
      const undo: Array<() => void> = [];
      try {
        this.#checkOwnFolder(base, stage);
        mkdirSync(stage, { recursive: true });
        for (const file of picked) {
          await copyFile(this.#own(orderId, file.copy), path.join(stage, file.id));
          if ((await sha256Of(path.join(stage, file.id))) !== file.sha256) throw conflict('asset_copy_failed', 'A file could not be copied whole.');
        }
        for (const file of picked) {
          const destination = target(file);
          mkdirSync(path.dirname(destination), { recursive: true });
          // Looked at again right before: a folder on the way may be a link by now.
          this.#checkTarget(project, destination);
          if (existsSync(destination)) {
            if (input.replace !== true) throw new ApiError(409, 'file_exists', 'A file by that name is already there.', { names: file.name });
            putAt(destination, path.join(stage, `${file.id}.old`));
            undo.push(() => putAt(path.join(stage, `${file.id}.old`), destination));
          }
          putAt(path.join(stage, file.id), destination);
          undo.push(() => rmSync(destination, { force: true }));
        }
      } catch (error) {
        let back = true;
        for (const step of undo.reverse()) {
          try {
            step();
          } catch {
            back = false;
          }
        }
        // An old file that could not go back stays where it can be found, and the user is told where.
        if (!back) throw new ApiError(409, 'asset_old_file_kept', 'A file that was in the project could not be put back; it is in the folder named here.', { folder: stage });
        clear();
        if (error instanceof ApiError) throw error;
        throw conflict('asset_place_failed', 'The files could not be put in the project; a program may have one of them open.');
      }
      clear();
      const placed = picked.map((file) => ({ id: file.id, path: path.posix.join(folder, file.name), size: file.size, sha256: file.sha256 }));
      order.phase = 'placed';
      order.placed = placed;
      this.#save(order);
      this.#o.changed(orderId);
      return placed;
    });
  }

  has(orderId: string): boolean {
    return this.#watched.has(orderId);
  }
  ids(): string[] {
    return [...this.#watched.keys()];
  }

  /** Where an order's files went; null while they were not accepted. Accepting can go on from here after a crash. */
  placedFiles(orderId: string): PlacedFile[] | null {
    const { order } = this.#of(orderId);
    return order.phase === 'placed' ? (order.placed ?? null) : null;
  }

  /** An accepted order is done with: its copies go, what it was stays, so changedSince() can answer. */
  settle(orderId: string): void {
    const { order } = this.#of(orderId);
    if (order.phase !== 'placed') return;
    for (const file of order.files) for (const copy of [file.copy, ...file.older.splice(0)]) rmSync(this.#own(orderId, copy), { force: true });
    this.#save(order);
  }

  #target(project: string, given: string): string {
    const folder = given.trim().replace(/\\/g, '/').replace(/^(\.\/+)+/, '').replace(/\/+$/, '');
    const outside = folder === '' || path.isAbsolute(folder) || /^[a-zA-Z]:/.test(folder) || folder.split('/').some((part) => part === '' || part === '.' || part === '..') || suspiciousPath(folder);
    if (outside || folder.split('/')[0]!.toLowerCase() === INBOX_FOLDER) throw unprocessable('folder_outside', 'The folder must be inside the project.');
    this.#checkTarget(project, path.join(project, folder));
    return folder;
  }
  #checkTarget(project: string, target: string): void {
    if (!insideProject(project, target) || changesRules(project, target)) throw unprocessable('folder_outside', 'The folder must be inside the project.');
  }

  /** Files of an accepted order that the user exported again since: shown as a reminder, nothing is done with them. */
  changedSince(orderId: string): string[] {
    const { order } = this.#of(orderId);
    const hand = this.#handFolder(order);
    if (order.phase !== 'placed' || !hand) return [];
    return order.files
      .filter((file) => {
        if (file.source === null) return false;
        try {
          const now = statSync(path.join(hand, file.source));
          return now.size !== file.size || now.mtimeMs !== file.mtimeMs;
        } catch {
          return false;
        }
      })
      .map((file) => shownName(file.source!));
  }

  // ---- files put beside the folders --------------------------------------------------------------------------------

  /** Files lying directly in the inbox: LUDYN cannot tell which order they are for. `key` names one for give(). */
  strays(projectId: string): InboxStray[] {
    const base = this.#base(projectId);
    if (!base) return [];
    const root = path.join(base, INBOX_FOLDER);
    try {
      this.#checkOwnFolder(base, root);
      return readdirSync(root, { withFileTypes: true })
        .filter((entry) => entry.isFile() && !passingFile(entry.name))
        .map((entry) => ({ key: entry.name, shown: shownName(entry.name), size: statSync(path.join(root, entry.name)).size }));
    } catch {
      return [];
    }
  }

  /** The user says which order a stray is for: it is moved into that order's folder, and taken in like any other. */
  give(projectId: string, key: string, orderId: string): void {
    const { order } = this.#openOrder(orderId);
    const hand = this.#handFolder(order);
    if (order.projectId !== projectId || !hand) throw notFound('asset_order_not_found', 'There is no such asset order.');
    if (!this.strays(projectId).some((stray) => stray.key === key)) throw notFound('asset_file_not_found', 'There is no such file.');
    this.#checkOwnFolder(this.#base(projectId)!, hand);
    mkdirSync(hand, { recursive: true });
    if (existsSync(path.join(hand, key))) throw conflict('file_exists', 'A file by that name is already there.');
    renameSync(path.join(path.dirname(path.dirname(hand)), key), path.join(hand, key));
  }
}

/** A file put in another place: renamed, or, from the profile's disk to the project's, copied and then removed. */
function putAt(from: string, to: string): void {
  try {
    renameSync(from, to);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'EXDEV') throw error;
    copyFileSync(from, to);
    rmSync(from, { force: true });
  }
}
