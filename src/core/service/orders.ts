import { readFileSync } from 'node:fs';
import path from 'node:path';
import type { DatabaseSync } from 'node:sqlite';
import type { Quest, ServiceMember } from '../../shared/api-types.ts';
import { ASSET_KINDS, jobNeedsUser, type AssetCharge, type AssetDefaults, type AssetKind, type AssetOrder, type AssetOrderPicture, type AssetSpec, type InboxStray, type InboxView, type OriginPicture, type ServiceAccount, type TypedCost } from '../../shared/asset-orders.ts';
import type { SentBack, TakenIn } from '../../shared/lessons-from-work.ts';
import { ApiError, conflict, notFound, unprocessable } from '../errors.ts';
import type { LessonsFromWork } from '../knowledge/lessons-from-work.ts';
import type { EventHub } from '../events.ts';
import { newId } from '../ids.ts';
import { readPictureHeader } from '../teamwork/pictures.ts';
import type { Teamwork } from '../teamwork/teamwork.ts';
import { Costs } from './costs.ts';
import type { SecretVault } from '../own-tools/own-tools.ts';
import { partName } from './inbox-files.ts';
import { Inbox } from './inbox.ts';
import type { AssetOrigins } from './origins.ts';
import { PICTURE_TYPES, PICTURES_LIMIT, TEXT_LIMIT, type ByHand, type Services } from './service.ts';
import { TripoJobs } from './tripo-jobs.ts';
import { TRIPO_PRICES_ON } from './tripo-prices.ts';
import { TRIPO_MODEL, type TripoOrder } from './tripo.ts';

// Asset orders: the work of a service member who works by hand, from the draft to the files in the project. It joins
// four things that know nothing of each other: the folder (inbox.ts), the quest (teamwork.ts), what it cost (costs.ts)
// and where the files came from (origins.ts).
// - A quest in the service member's hands has one open order. The user starts it; nothing starts by itself.
// - When everything came and there is a picture, the quest is turned in to the user's desk. It is accepted only through
//   its order, so that moving the files, writing down where they came from and finishing the quest happen together.
// - Accepting can stop half way (a crash, a full disk): each step is kept, and pressing again goes on from there.
// - Whatever moves the quest elsewhere (a drag in the quest log, a send-back on the desk, removing the service member)
//   settles the order: see #follow().

const KIND_LIMITS = { title: 80, doneWhen: 1000, format: 40, other: 1000 } as const;
const TRIANGLES_LIMIT = 10_000_000;

interface Row {
  id: string;
  service_id: string;
  quest_id: string | null;
  title: string;
  kind: AssetKind;
  text: string;
  spec: string;
  done_when: string;
  pictures: string;
  out_folder: string;
  state: AssetOrder['state'] | 'dropped';
  written_by: string | null;
  sent_back_note: string;
  placed: string;
  created_at: string;
  started_at: string | null;
  settled_at: string | null;
}

/** What the user, a member or the quest says is to be made. */
interface Content {
  title: string;
  kind: AssetKind;
  text: string;
  spec: AssetSpec;
  doneWhen: string;
  pictures: string[];
  outFolder: string;
}

/** What LUDYN writes as the turn-in's note. */
const RECEIVED = { 'zh-TW': (n: number) => `從資料夾收到 ${n} 個檔，LUDYN 不知道是誰放的。`, en: (n: number) => `${n === 1 ? '1 file' : `${n} files`} came through the folder. LUDYN does not know who put ${n === 1 ? 'it' : 'them'} there.` } as const;

const MADE = { 'zh-TW': (n: number) => `Tripo 做好了，收到 ${n} 個檔。`, en: (n: number) => (n === 1 ? 'Tripo finished it: 1 file.' : `Tripo finished it: ${n} files.`) } as const;

export interface AssetOrdersOptions {
  db: DatabaseSync;
  events: EventHub;
  home: string;
  services: Services;
  teamwork: Pick<Teamwork, 'withTrail' | 'list' | 'assignService' | 'serviceStarts' | 'serviceTurnIn' | 'turnInOf' | 'checkGiveOn' | 'move' | 'changedElsewhere'>;
  /** Accepting and sending back, with the lessons the user keeps from it. */
  fromWork: Pick<LessonsFromWork, 'readKeep' | 'accept' | 'sendBack'>;
  costs: Costs;
  origins: AssetOrigins;
  folderOfProject(projectId: string): string | undefined;
  /** Inbox: the folder it is in (places.ts). */
  inboxBase?(projectId: string): string | undefined;
  memberName(memberId: string): string | undefined;
  /** The art board's record of a picture of the project, if it has one. */
  onBoard(projectId: string, file: string): (OriginPicture & { usable: boolean }) | null;
  /** The language of the window: the folder's names and the turn-in's note are for the user. */
  language(): 'zh-TW' | 'en';
  now?(): number;
  /** Tests look by hand. */
  lookEveryMs?: number | null;
  /** Where the keys of services' APIs are kept; LUDYN's own code never writes one anywhere else. */
  vault: SecretVault;
  /** Tests: a stand-in for Tripo on this computer, and how often it is asked. */
  tripoTestBase?: string;
  tripoLookMs?: number;
}

const str = (value: unknown, limit: number): string => (typeof value === 'string' ? value.trim().slice(0, limit) : '');

export class AssetOrders implements ByHand {
  #o: AssetOrdersOptions;
  #db: DatabaseSync;
  #inbox: Inbox;
  #tripo: TripoJobs;
  /** Quests this class is moving itself: #follow leaves them alone. */
  #busy = new Set<string>();
  /** A quest is being made for an order that has none yet: it must not get a draft of its own. */
  #starting = false;
  #unsubscribe: () => void;

  constructor(options: AssetOrdersOptions) {
    this.#o = options;
    this.#db = options.db;
    this.#inbox = new Inbox({ home: options.home, folderOfProject: options.folderOfProject, ...(options.inboxBase ? { inboxBase: options.inboxBase } : {}), changed: (id) => this.#came(id), now: options.now, lookEveryMs: options.lookEveryMs });
    this.#tripo = new TripoJobs({
      db: options.db,
      costs: options.costs,
      vault: options.vault,
      folderOf: (id) => this.#jobFolder(id),
      changed: (id) => this.#jobChanged(id),
      arrived: (id, files) => this.#arrived(id, files),
      ...(options.now ? { now: options.now } : {}),
      ...(options.tripoTestBase === undefined ? {} : { testBase: options.tripoTestBase }),
      ...(options.tripoLookMs === undefined ? {} : { lookMs: options.tripoLookMs }),
    });
    options.services.byHand = this;
    this.#unsubscribe = options.events.subscribe((event) => {
      if (event.topic === 'quest.changed') this.#follow(event.id);
      else if (event.topic === 'project.removed') {
        this.#clearOrphans();
        this.#sweepLater();
      }
    });
    this.#clearOrphans();
    // LUDYN's own folder was lost or moved: a new one in the project; what is in the old one is still there.
    for (const row of this.#db.prepare("SELECT * FROM asset_orders WHERE state = 'making'").all() as unknown as Row[]) {
      // One sent to a service's API has no folder in the project; its files come when the job is asked about.
      if (this.#inbox.has(row.id) || options.services.get(row.service_id).way !== 'by_hand') continue;
      try {
        this.#inbox.open({ id: row.id, projectId: options.services.get(row.service_id).projectId, title: row.title, language: options.language() });
      } catch (error) {
        console.error('[core] an asset order folder could not be made again', error);
      }
    }
    // What LUDYN was doing when it closed, and what moved meanwhile.
    for (const row of this.#db.prepare("SELECT quest_id FROM asset_orders WHERE state IN ('draft', 'making', 'handed_in') AND quest_id IS NOT NULL").all() as Array<{ quest_id: string }>) this.#follow(row.quest_id);
    this.#sweepLater();
    this.#tripo.resume();
  }

  /** Nobody waits for this one; a key that could not be removed is tried again when LUDYN opens. */
  #sweepLater(): void {
    // The error says nothing of the key, but nothing of it is written down either.
    void this.#tripo.sweepKeys().catch(() => console.error('[core] a key of a removed service member could not be removed yet'));
  }

  async dispose(): Promise<void> {
    this.#unsubscribe();
    await this.#tripo.dispose();
    await this.#inbox.dispose();
  }

  /** One look at the folders now (tests, and the window's "look again"). */
  look(): Promise<void> {
    return this.#inbox.look();
  }

  #iso(): string {
    return new Date(this.#o.now?.() ?? Date.now()).toISOString();
  }
  #row(id: string): Row {
    const row = this.#db.prepare('SELECT * FROM asset_orders WHERE id = ?').get(id) as Row | undefined;
    if (!row) throw notFound('asset_order_not_found', 'There is no such asset order.');
    return row;
  }
  #openOf(questId: string): Row | undefined {
    return this.#db.prepare("SELECT * FROM asset_orders WHERE quest_id = ? AND state IN ('draft', 'making', 'handed_in')").get(questId) as Row | undefined;
  }
  #quest(questId: string): Quest | null {
    try {
      return this.#o.teamwork.withTrail(questId);
    } catch {
      return null;
    }
  }
  #announce(service: Pick<ServiceMember, 'projectId'>): void {
    this.#o.events.publish('service.changed', service.projectId, { projectId: service.projectId });
  }
  #work(row: Row) {
    return { workId: row.id, questId: row.quest_id, serviceId: row.service_id };
  }
  #state(id: string, state: Row['state'], settled = state !== 'draft' && state !== 'making' && state !== 'handed_in'): void {
    this.#db.prepare('UPDATE asset_orders SET state = ?, settled_at = ? WHERE id = ?').run(state, settled ? this.#iso() : null, id);
  }
  /** Runs something of teamwork that moves this quest, without #follow taking it for someone else's move. */
  #moving<T>(questId: string, work: () => T): T {
    this.#busy.add(questId);
    try {
      return work();
    } finally {
      this.#busy.delete(questId);
    }
  }
  #forget(orderId: string): void {
    if (this.#inbox.has(orderId)) void this.#inbox.close(orderId).catch((error) => console.error('[core] an asset order folder could not be closed', error));
  }

  /** Folders whose order is gone or settled without being accepted. Accepted ones stay, to notice a file exported again. */
  #clearOrphans(): void {
    for (const id of this.#inbox.ids()) {
      const row = this.#db.prepare('SELECT state FROM asset_orders WHERE id = ?').get(id) as { state: Row['state'] } | undefined;
      if (!row || row.state === 'dropped' || row.state === 'returned' || row.state === 'draft') this.#forget(id);
    }
  }

  // ---- the quest moved ---------------------------------------------------------------------------------------------

  /** Something about a quest changed, by whomever: its open order goes along, or ends. */
  #follow(questId: string): void {
    if (this.#busy.has(questId) || this.#starting) return;
    const row = this.#openOf(questId);
    if (row) this.#followOrder(row, questId);
    // Newly in the hands of one who works by hand: its draft is there at once, so the lists and counts show it.
    const quest = this.#openOf(questId) ? null : this.#quest(questId);
    if (!quest || quest.acceptedAt !== null || quest.holder.kind !== 'service') return;
    const holder = this.#o.services.get(quest.holder.id!);
    if (holder.way === 'own_tool') return;
    this.#draftsFor(holder);
    this.#announce(holder);
  }

  #followOrder(row: Row, questId: string): void {
    const quest = this.#quest(questId);
    const service = this.#o.services.get(row.service_id);
    const withService = quest !== null && quest.acceptedAt === null && quest.holder.id === row.service_id;
    if (row.state === 'handed_in') {
      if (quest && quest.acceptedAt === null && quest.holder.kind === 'boss') return;
      // LUDYN closed between finishing the quest and writing it down here.
      if (this.#inbox.has(row.id) && this.#inbox.placedFiles(row.id)) return this.#accepted(row, service);
      // Back with the service member (sent back on the desk, or dragged there), or on to someone else untaken.
      this.#cameBack(row, withService ? 'returned' : 'dropped');
    } else if (!withService && row.state === 'making' && (this.#tripo.find(row.id)?.state ?? 'failed') !== 'failed') {
      // Sent to Tripo, which costs money: the job goes on without the quest; see #handIn().
      this.#db.prepare('UPDATE asset_orders SET quest_id = NULL WHERE id = ?').run(row.id);
    } else if (!withService) {
      this.#state(row.id, 'dropped');
      this.#forget(row.id);
    } else if (row.state === 'making') this.#handIn(row);
    this.#announce(service);
  }

  /** Work that was made and not taken: it still cost what it cost. */
  #cameBack(row: Row, state: 'returned' | 'dropped'): void {
    if (!this.#o.costs.ofWork(row.id)) this.#o.costs.typed(this.#work(row), 'unknown');
    this.#state(row.id, state);
    this.#forget(row.id);
  }

  // ---- drafts ------------------------------------------------------------------------------------------------------

  #content(input: Record<string, unknown>, service: ServiceMember, before: Row | null): Content {
    const has = (key: string) => input[key] !== undefined;
    const text = has('text') ? (typeof input['text'] === 'string' ? input['text'].trim() : '') : (before?.text ?? '');
    if (text.length > TEXT_LIMIT) throw unprocessable('service_text_too_long', `At most ${TEXT_LIMIT} characters.`);
    const kind = has('kind') ? input['kind'] : (before?.kind ?? this.#lastKind(service.id));
    if (!(ASSET_KINDS as readonly unknown[]).includes(kind)) throw unprocessable('asset_kind_unknown', `kind is one of ${ASSET_KINDS.join(', ')}.`);
    const given = (has('spec') && typeof input['spec'] === 'object' && input['spec'] !== null ? input['spec'] : before ? JSON.parse(before.spec) : service.way === 'api' ? { textures: true } : {}) as Record<string, unknown>;
    const triangles = given['triangles'] ?? null;
    if (triangles !== null && (typeof triangles !== 'number' || !Number.isInteger(triangles) || triangles < 1 || triangles > TRIANGLES_LIMIT)) throw unprocessable('asset_triangles_invalid', 'The most triangles must be a whole number, 1 or more.');
    const spec: AssetSpec = { format: str(given['format'], KIND_LIMITS.format), triangles: triangles as number | null, rig: given['rig'] === true, textures: given['textures'] === true, lowPoly: given['lowPoly'] === true, other: str(given['other'], KIND_LIMITS.other) };
    const pictures = has('pictures')
      ? (Array.isArray(input['pictures']) ? input['pictures'] : []).filter((one): one is string => typeof one === 'string' && one.trim() !== '').map((one) => one.trim().replace(/\\/g, '/'))
      : before
        ? (JSON.parse(before.pictures) as string[])
        : [];
    if (pictures.length > PICTURES_LIMIT) throw unprocessable('service_too_many_pictures', `At most ${PICTURES_LIMIT} pictures.`);
    const title = (has('title') ? str(input['title'], KIND_LIMITS.title) : (before?.title ?? '')) || (text.split('\n')[0] ?? '').slice(0, KIND_LIMITS.title) || service.role;
    const outFolder = has('outFolder') ? this.#o.services.checkFolder(service.projectId, str(input['outFolder'], 500) || service.outFolder) : (before?.out_folder ?? service.outFolder);
    return { title, kind: kind as AssetKind, text, spec, doneWhen: has('doneWhen') ? str(input['doneWhen'], KIND_LIMITS.doneWhen) : (before?.done_when ?? ''), pictures, outFolder };
  }
  #lastKind(serviceId: string): AssetKind {
    return (this.#db.prepare('SELECT kind FROM asset_orders WHERE service_id = ? ORDER BY created_at DESC, rowid DESC LIMIT 1').get(serviceId) as { kind: AssetKind } | undefined)?.kind ?? 'model';
  }
  #insert(service: ServiceMember, content: Content, more: { questId: string | null; writtenBy: string | null; sentBackNote?: string }): string {
    const id = newId('aord');
    this.#db
      .prepare("INSERT INTO asset_orders (id, service_id, quest_id, title, kind, text, spec, done_when, pictures, out_folder, state, written_by, sent_back_note, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'draft', ?, ?, ?)")
      .run(id, service.id, more.questId, content.title, content.kind, content.text, JSON.stringify(content.spec), content.doneWhen, JSON.stringify(content.pictures), content.outFolder, more.writtenBy, more.sentBackNote ?? '', this.#iso());
    return id;
  }

  /** A draft for each quest in the service member's hands that has none: what the quest says, or what was sent back. */
  #draftsFor(service: ServiceMember): void {
    for (const held of this.#o.teamwork.list(service.projectId)) {
      if (held.acceptedAt !== null || held.holder.id !== service.id || this.#openOf(held.id)) continue;
      const quest = this.#o.teamwork.withTrail(held.id);
      const given = quest.trail.filter((stamp) => stamp.to === service.id && stamp.kind !== 'started').at(-1);
      const before = (this.#db.prepare("SELECT * FROM asset_orders WHERE quest_id = ? AND service_id = ? AND state = 'returned' ORDER BY created_at DESC, rowid DESC LIMIT 1").get(held.id, service.id) as Row | undefined) ?? null;
      if (before) {
        this.#insert(service, this.#content({}, service, before), { questId: held.id, writtenBy: null, sentBackNote: given?.kind === 'sent-back' ? given.note : '' });
        continue;
      }
      const text = [quest.about, given && given.note !== quest.about ? given.note : ''].filter((part) => part !== '').join('\n\n').slice(0, TEXT_LIMIT);
      const pictures = (given?.files ?? []).filter((file) => this.#o.services.checkPicture(service.projectId, file).problem === null).slice(0, PICTURES_LIMIT);
      this.#insert(service, this.#content({ title: quest.title, text, pictures }, service, null), { questId: held.id, writtenBy: null });
    }
  }

  #service(serviceId: string): ServiceMember {
    const service = this.#o.services.get(serviceId);
    if (service.way === 'own_tool') throw conflict('service_not_by_hand', 'This service member does not work from asset orders.');
    return service;
  }

  #api(serviceId: string): ServiceMember {
    const service = this.#o.services.get(serviceId);
    if (service.way !== 'api') throw conflict('service_not_api', 'LUDYN sends nothing for this service member.');
    return service;
  }
  /** Only for one whose files the user puts in a folder. */
  #byHandOnly(service: ServiceMember): void {
    if (service.way !== 'by_hand') throw conflict('service_not_by_hand', 'This service member does not work by hand.');
  }

  /** The user writes an order without a quest; starting it makes one. */
  write(serviceId: string, input: Record<string, unknown>): AssetOrder {
    const service = this.#service(serviceId);
    const id = this.#insert(service, this.#content(input, service, null), { questId: null, writtenBy: null });
    this.#announce(service);
    return this.get(id);
  }

  drafted(serviceId: string, writer: { memberId: string }, content: { title: string; text: string; pictures: string[] }): { id: string } {
    const service = this.#service(serviceId);
    const id = this.#insert(service, this.#content(content, service, null), { questId: null, writtenBy: writer.memberId });
    this.#announce(service);
    return { id };
  }

  #draft(orderId: string): Row {
    const row = this.#row(orderId);
    if (row.state !== 'draft') throw conflict('asset_order_started', 'This order was already started.');
    return row;
  }

  change(orderId: string, input: Record<string, unknown>): AssetOrder {
    const row = this.#draft(orderId);
    const service = this.#o.services.get(row.service_id);
    const next = this.#content(input, service, row);
    this.#db
      .prepare('UPDATE asset_orders SET title = ?, kind = ?, text = ?, spec = ?, done_when = ?, pictures = ?, out_folder = ? WHERE id = ?')
      .run(next.title, next.kind, next.text, JSON.stringify(next.spec), next.doneWhen, JSON.stringify(next.pictures), next.outFolder, orderId);
    this.#announce(service);
    return this.get(orderId);
  }

  /** A draft without a quest goes away. One of a quest goes with the quest: give that to someone else. */
  drop(orderId: string): void {
    const row = this.#draft(orderId);
    if (row.quest_id !== null) throw conflict('asset_order_has_quest', 'This order is for a quest; move the quest instead.');
    this.#state(orderId, 'dropped');
    this.#announce(this.#o.services.get(row.service_id));
  }

  // ---- making it ---------------------------------------------------------------------------------------------------

  /** 開始做: makes the folder, with copies of the reference pictures. Nothing is sent anywhere. */
  start(orderId: string): AssetOrder {
    const row = this.#draft(orderId);
    const service = this.#o.services.get(row.service_id);
    this.#byHandOnly(service);
    if (row.text === '' && row.title === '') throw unprocessable('service_text_required', 'Write what is to be made.');
    const references = (JSON.parse(row.pictures) as string[]).map((given) => {
      const checked = this.#o.services.checkPicture(service.projectId, given);
      if (checked.file === null) throw conflict('service_picture', 'One of the pictures cannot go with it.');
      return { name: path.basename(checked.file), file: checked.file };
    });
    this.#inbox.open({ id: row.id, projectId: service.projectId, title: row.title, language: this.#o.language(), references });
    this.#making(row, service, row.quest_id ?? this.#questFor(row, service));
    return this.get(orderId);
  }

  /** A quest of its own for an order that has none. */
  #questFor(row: Row, service: ServiceMember): string {
    this.#starting = true;
    try {
      const questId = this.#o.teamwork.assignService(service.id, { title: row.title, text: row.text }).id;
      this.#db.prepare('UPDATE asset_orders SET quest_id = ? WHERE id = ?').run(questId, row.id);
      return questId;
    } finally {
      this.#starting = false;
    }
  }
  #making(row: Row, service: ServiceMember, questId: string): void {
    this.#db.prepare("UPDATE asset_orders SET state = 'making', started_at = ? WHERE id = ?").run(this.#iso(), row.id);
    this.#o.teamwork.serviceStarts(questId, service.id);
    this.#announce(service);
  }

  // ---- through a service's API -------------------------------------------------------------------------------------

  /** What goes to Tripo for this order: its first picture alone, or its words alone. Throws when it cannot go. */
  #tripoOrder(row: Row, service: ServiceMember): { order: TripoOrder; file: string | null } {
    if (row.kind !== 'model') throw unprocessable('tripo_model_only', 'Tripo makes 3D models only.');
    const pictures = JSON.parse(row.pictures) as string[];
    if (pictures.length > 1) throw unprocessable('tripo_one_picture', 'Tripo takes one picture.');
    const spec = JSON.parse(row.spec) as AssetSpec;
    const order: TripoOrder = { prompt: row.text || row.title, picture: null, texture: spec.textures, lowPoly: spec.lowPoly === true, faces: spec.triangles };
    let file: string | null = null;
    let size: number | null = null;
    if (pictures[0] !== undefined) {
      const checked = this.#o.services.checkPicture(service.projectId, pictures[0]);
      if (checked.file === null) throw conflict('service_picture', 'One of the pictures cannot go with it.');
      ({ file, size } = checked);
      order.picture = { name: path.basename(checked.file), type: PICTURE_TYPES[path.extname(checked.file).toLowerCase()] ?? '' };
    }
    this.#tripo.check(order, size);
    return { order, file };
  }

  /** 送出: one press, one job at Tripo. `seen`: the amount on the button. */
  async send(orderId: string, input: Record<string, unknown>): Promise<AssetOrder> {
    const before = this.#draft(orderId);
    const service = this.#api(before.service_id);
    const { order, file } = this.#tripoOrder(before, service);
    const picture = file === null ? null : readFileSync(file);
    // By what is in it, not by its name.
    if (order.picture && picture) order.picture.type = `image/${readPictureHeader(picture)?.format ?? 'unknown'}`;
    const go = await this.#tripo.prepare(service.id, order, picture, input['seen']);
    // From here on nothing waits. What is sent is what the user saw.
    const row = this.#draft(orderId);
    if (JSON.stringify(row) !== JSON.stringify(before)) throw conflict('asset_order_changed', 'The order changed meanwhile. Look at it again.');
    this.#inbox.openFetched({ id: row.id, projectId: service.projectId, title: row.title });
    const questId = row.quest_id ?? this.#questFor(row, service);
    go({ workId: row.id, questId });
    this.#making(row, service, questId);
    return this.get(orderId);
  }

  /** Tripo's files are in LUDYN's folder: on to the same review as files made by hand. */
  async #arrived(orderId: string, files: { model: string; preview: string | null }): Promise<void> {
    const row = this.#db.prepare('SELECT * FROM asset_orders WHERE id = ?').get(orderId) as Row | undefined;
    if (!row || row.state !== 'making') return;
    const folder = this.#jobFolder(orderId);
    this.#inbox.openFetched({ id: row.id, projectId: this.#o.services.get(row.service_id).projectId, title: row.title });
    await this.#inbox.receive(orderId, [{ file: path.join(folder, files.model), name: `${partName(row.title, 'model')}.glb` }, ...(files.preview ? [{ file: path.join(folder, files.preview), name: 'preview', proof: true }] : [])]);
  }
  #jobFolder(orderId: string): string {
    return path.join(this.#o.home, 'tripo-jobs', orderId);
  }

  #apiOrder(orderId: string): Row {
    const row = this.#row(orderId);
    this.#api(row.service_id);
    return row;
  }
  askAgain(orderId: string): AssetOrder {
    this.#tripo.askAgain(this.#apiOrder(orderId).id);
    return this.get(orderId);
  }
  charges(orderId: string): Promise<AssetCharge[]> {
    return this.#tripo.chargesSince(this.#apiOrder(orderId).id);
  }
  itArrived(orderId: string, taskId: unknown): AssetOrder {
    this.#tripo.itArrived(this.#apiOrder(orderId).id, typeof taskId === 'string' ? taskId.trim() : '');
    return this.get(orderId);
  }
  itDidNot(orderId: string): AssetOrder {
    this.#tripo.itDidNot(this.#apiOrder(orderId).id);
    return this.get(orderId);
  }

  /** After a job that failed: a new draft with the same words, for the user to look at and send. Sends nothing. */
  again(orderId: string): AssetOrder {
    const row = this.#apiOrder(orderId);
    if (row.state !== 'making' || this.#tripo.find(orderId)?.state !== 'failed') throw conflict('asset_order_not_failed', 'Only an order that failed is written again.');
    const service = this.#o.services.get(row.service_id);
    this.#state(row.id, 'dropped');
    this.#forget(row.id);
    const id = this.#insert(service, this.#content({}, service, row), { questId: row.quest_id, writtenBy: row.written_by, sentBackNote: row.sent_back_note });
    this.#announce(service);
    return this.get(id);
  }

  async account(serviceId: string): Promise<ServiceAccount> {
    const service = this.#api(serviceId);
    const limits = this.#o.costs.limits(service.id);
    return { ...(await this.#tripo.lastFour(service.id)), limits, month: this.#o.costs.spentThisMonth(service.id, limits?.unit ?? 'USD'), pricesOn: TRIPO_PRICES_ON };
  }
  async setKey(serviceId: string, key: unknown): Promise<ServiceAccount> {
    const service = this.#api(serviceId);
    await this.#tripo.setKey(service.id, key);
    this.#announce(service);
    return this.account(serviceId);
  }
  async removeKey(serviceId: string): Promise<ServiceAccount> {
    const service = this.#api(serviceId);
    await this.#tripo.removeKey(service.id);
    this.#announce(service);
    return this.account(serviceId);
  }
  /** Asks Tripo what is left on the account; costs nothing, and is how a new key is tried. */
  async balance(serviceId: string): Promise<{ amount: number | null; unit: string }> {
    return { amount: await this.#tripo.balance(this.#api(serviceId).id), unit: 'USD' };
  }
  setLimits(serviceId: string, input: Record<string, unknown>): Promise<ServiceAccount> {
    const service = this.#api(serviceId);
    const read = (key: 'each' | 'month'): number | null => {
      const value = input[key];
      if (value !== null && typeof value !== 'number') throw unprocessable('spend_limits_required', 'Give both limits; null is no limit.');
      return value;
    };
    this.#o.costs.setLimits(service.id, { unit: 'USD', each: read('each'), month: read('month') });
    this.#announce(service);
    return this.account(serviceId);
  }
  /** Keys of service members who are gone. */
  sweepKeys(): Promise<void> {
    return this.#tripo.sweepKeys();
  }

  #jobChanged(orderId: string): void {
    const row = this.#db.prepare('SELECT service_id FROM asset_orders WHERE id = ?').get(orderId) as Pick<Row, 'service_id'> | undefined;
    if (row) this.#announce(this.#o.services.get(row.service_id));
  }

  /** The folder has news (called by the inbox). */
  #came(orderId: string): void {
    const row = this.#db.prepare('SELECT * FROM asset_orders WHERE id = ?').get(orderId) as Row | undefined;
    if (!row) return;
    if (row.state === 'making') this.#handIn(row);
    this.#announce(this.#o.services.get(row.service_id));
  }

  #waived = (quest: Quest): boolean => this.#o.teamwork.withTrail(quest.id).picture.waived;
  /** Everything is here, with a picture or the user's word that none is needed. */
  #ready(view: InboxView, quest: Quest): boolean {
    return view.phase === 'review' || (view.phase === 'needs_picture' && this.#waived(quest));
  }

  /** Turns the quest in when everything came. Parts still out: it waits, and the next change of the quest tries again. */
  #handIn(row: Row): void {
    if (!this.#inbox.has(row.id)) return;
    const view = this.#inbox.view(row.id);
    const service = this.#o.services.get(row.service_id);
    if (row.quest_id === null) {
      // Its quest went elsewhere while Tripo worked: what was paid for still comes to the desk, as a quest of its own.
      if (view.phase !== 'review') return;
      row.quest_id = this.#questFor(row, service);
      this.#o.teamwork.serviceStarts(row.quest_id, service.id);
    }
    const quest = this.#quest(row.quest_id);
    if (!quest || quest.acceptedAt !== null || quest.holder.id !== row.service_id || !this.#ready(view, quest) || quest.parts.out > quest.parts.back) return;
    const files = view.files.filter((file) => !file.proof).map((file) => file.shown);
    this.#state(row.id, 'handed_in');
    try {
      this.#moving(quest.id, () => this.#o.teamwork.serviceTurnIn(quest.id, row.service_id, { note: (service.way === 'api' ? MADE : RECEIVED)[this.#o.language()](files.length), files, pictures: this.#inbox.pictureFiles(row.id) }));
    } catch (error) {
      this.#state(row.id, 'making');
      if (!(error instanceof ApiError)) throw error;
    }
  }

  /** An order whose folder is being looked at. */
  #underWay(orderId: string): { row: Row; service: ServiceMember } {
    const row = this.#row(orderId);
    if (row.state !== 'making' && row.state !== 'handed_in') throw conflict('asset_order_settled', 'This order is not being worked on.');
    return { row, service: this.#o.services.get(row.service_id) };
  }

  thatIsAll(orderId: string): AssetOrder {
    this.#byHandOnly(this.#underWay(orderId).service);
    this.#inbox.thatIsAll(orderId);
    return this.get(orderId);
  }

  /** 還沒好，繼續等: what was turned in goes back into the service member's hands, and the folder is watched on. */
  notYet(orderId: string): AssetOrder {
    const { row, service } = this.#underWay(orderId);
    this.#byHandOnly(service);
    if (row.state === 'handed_in') {
      this.#state(row.id, 'making');
      this.#inbox.notYet(orderId);
      this.#moving(row.quest_id!, () => this.#o.teamwork.move(row.quest_id!, { serviceId: service.id }));
    } else this.#inbox.notYet(orderId);
    this.#announce(service);
    return this.get(orderId);
  }

  allowMore(orderId: string): AssetOrder {
    this.#underWay(orderId);
    this.#inbox.allow(orderId);
    return this.get(orderId);
  }

  addPicture(orderId: string, bytes: Buffer): AssetOrder {
    this.#underWay(orderId);
    this.#inbox.addPicture(orderId, bytes);
    return this.get(orderId);
  }

  pictureBytes(orderId: string, fileId: string): { contentType: string; bytes: Buffer } {
    this.#underWay(orderId);
    const bytes = this.#inbox.pictureBytes(orderId, fileId);
    // By what is in it: the name is whatever the outside program, or the user, gave it.
    const kind = readPictureHeader(bytes)?.format;
    return { contentType: kind ? `image/${kind}` : 'application/octet-stream', bytes };
  }

  modelBytes(orderId: string, fileId: string): { contentType: string; bytes: Buffer } {
    this.#underWay(orderId);
    return { contentType: 'model/gltf-binary', bytes: this.#inbox.modelBytes(orderId, fileId) };
  }

  /** A reference picture of an order, for its thumbnail. */
  referenceBytes(orderId: string, index: number): { contentType: string; bytes: Buffer } {
    const row = this.#row(orderId);
    const given = (JSON.parse(row.pictures) as string[])[index];
    const file = given === undefined ? null : this.#o.services.checkPicture(this.#o.services.get(row.service_id).projectId, given).file;
    if (file === null) throw notFound('picture_not_found', 'There is no such picture.');
    return { contentType: PICTURE_TYPES[path.extname(file).toLowerCase()] ?? 'application/octet-stream', bytes: readFileSync(file) };
  }

  strays(projectId: string): InboxStray[] {
    return this.#inbox.strays(projectId);
  }
  giveStray(projectId: string, key: unknown, orderId: unknown): void {
    if (typeof key !== 'string' || typeof orderId !== 'string') throw unprocessable('asset_stray_invalid', 'Say which file, and which order it is for.');
    this.#byHandOnly(this.#underWay(orderId).service);
    this.#inbox.give(projectId, key, orderId);
    this.#o.events.publish('service.changed', projectId, { projectId });
  }

  // ---- accepting ---------------------------------------------------------------------------------------------------

  /** Asked before the desk accepts a turn-in: one with an asset order is accepted on the order. */
  guardAccept(questId: string): void {
    if (!this.#busy.has(questId) && this.#openOf(questId)?.state === 'handed_in') throw conflict('asset_order_review', 'Accept this on its asset order, where its files, cost and rights are.');
  }

  #handedIn(orderId: string): { row: Row; service: ServiceMember; questId: string; itemId: string } {
    const row = this.#row(orderId);
    const itemId = row.state === 'handed_in' && row.quest_id !== null ? this.#o.teamwork.turnInOf(row.quest_id) : null;
    if (itemId === null) throw conflict('service_call_not_handed_in', 'Nothing waits to be accepted on this order.');
    return { row, service: this.#o.services.get(row.service_id), questId: row.quest_id!, itemId };
  }

  /**
   * 收下: the ticked files go into the project, then what they cost and where they came from is written down, then the
   * quest is finished, or given on (`to`). Everything the user filled in is checked before a file is moved.
   */
  async accept(orderId: string, input: Record<string, unknown>): Promise<AssetOrder & Pick<TakenIn, 'keptLessons' | 'notKept'>> {
    const { service, questId, itemId } = this.#handedIn(orderId);
    // Through an API the cost is already known, at least as an estimate: the user need not say it again.
    const cost = service.way === 'api' && (input['cost'] ?? null) === null ? null : Costs.read(input['cost']);
    const facts = (typeof input['facts'] === 'object' && input['facts'] !== null ? input['facts'] : {}) as Record<string, unknown>;
    this.#o.origins.check(facts);
    const to = typeof input['to'] === 'string' && input['to'] !== '' ? input['to'] : null;
    if (to !== null) this.#o.teamwork.checkGiveOn(itemId, to);
    const keep = { keep_findings: input['keep_findings'] };
    this.#o.fromWork.readKeep(itemId, keep);
    const picks = (Array.isArray(input['files']) ? input['files'] : []).map((one) => ({ id: String((one as { id?: unknown })?.id ?? ''), sha256: String((one as { sha256?: unknown })?.sha256 ?? '') }));
    const folder = str(input['folder'], 500) || this.#row(orderId).out_folder;
    const placed = this.#inbox.placedFiles(orderId) ?? (await this.#inbox.place(orderId, { files: picks, folder, replace: input['replace'] === true }));
    // Moving files takes a while: the quest may have been moved by hand meanwhile.
    const still = this.#handedIn(orderId);
    const paths = placed.map((file) => file.path);
    this.#typed(still.row, cost);
    const written = this.#o.origins.ofWork(orderId);
    if (written) this.#o.origins.change(written.id, facts);
    else {
      this.#o.origins.add(
        { projectId: service.projectId, workId: orderId, questId, questTitle: still.row.title, serviceName: service.name, received: service.way === 'api' ? 'service' : 'folder', jobId: this.#tripo.find(orderId)?.taskId ?? '', pictures: this.#originPictures(still.row, service.projectId), files: placed.map(({ path: where, sha256, size }) => ({ path: where, sha256, size })) },
        facts,
      );
    }
    const taken = this.#moving(questId, () => this.#o.fromWork.accept(still.itemId, { ...keep, ...(to === null ? {} : { to }) }, 'desktop', paths));
    this.#unlessRefused(questId, () => {
      this.#accepted(still.row, service);
      // Given on, perhaps to another who works by hand.
      if (to !== null) this.#follow(questId);
    });
    const { keptLessons, notKept } = await taken;
    return { ...this.get(orderId), keptLessons, notKept };
  }

  /**
   * The quest itself moved before the first wait of LessonsFromWork (keeping a lesson takes a while); when it did not, the
   * turn-in is still on the desk and the promise says why. The order is settled in the same step, so nothing comes between.
   */
  #unlessRefused(questId: string, settle: () => void): void {
    if (this.#o.teamwork.turnInOf(questId) === null) settle();
  }

  /** What the user says it cost; what the service itself reported is not written over. */
  #typed(row: Row, cost: TypedCost | null): void {
    const known = this.#o.costs.ofWork(row.id);
    if (known?.source === 'reported' || (cost === null && known)) return;
    this.#o.costs.typed(this.#work(row), cost ?? 'unknown');
  }

  #accepted(row: Row, service: ServiceMember): void {
    const placed = this.#inbox.placedFiles(row.id) ?? [];
    this.#db.prepare('UPDATE asset_orders SET placed = ? WHERE id = ?').run(JSON.stringify(placed.map((file) => file.path)), row.id);
    this.#state(row.id, 'accepted');
    this.#inbox.settle(row.id);
    this.#announce(service);
  }

  #originPictures(row: Row, projectId: string): OriginPicture[] {
    return (JSON.parse(row.pictures) as string[]).map((file) => {
      const board = this.#o.onBoard(projectId, file);
      return board ? { name: board.name, license: board.license, licenseNote: board.licenseNote, author: board.author, url: board.url } : { name: file, license: 'unknown', licenseNote: '', author: '', url: '' };
    });
  }

  /** 退回: the quest goes back with the reason; the next order is written from this one. */
  async sendBack(orderId: string, input: Record<string, unknown>): Promise<AssetOrder & Pick<SentBack, 'keptLesson' | 'lessonRefused'>> {
    const { row, service, questId, itemId } = this.#handedIn(orderId);
    const text = str(input['text'], TEXT_LIMIT);
    if (text === '') throw unprocessable('empty_message', 'Say what should be done again.');
    const cost = input['cost'] === undefined ? (service.way === 'api' ? null : 'unknown') : Costs.read(input['cost']);
    // 記住 and the lessons the user names, as on the desk.
    const sent = this.#moving(questId, () => this.#o.fromWork.sendBack(itemId, { text, remember: input['remember'], blame: input['blame'] }));
    this.#unlessRefused(questId, () => {
      this.#typed(row, cost);
      this.#cameBack(row, 'returned');
      this.#draftsFor(service);
      this.#announce(service);
    });
    const { keptLesson, lessonRefused } = await sent;
    return { ...this.get(orderId), keptLesson, lessonRefused };
  }

  /** The user corrects what settled work cost. */
  setCost(orderId: string, input: Record<string, unknown>): AssetOrder {
    const row = this.#row(orderId);
    if (row.state !== 'accepted' && row.state !== 'returned') throw conflict('asset_order_not_settled', 'Enter the cost when you accept it or send it back.');
    if (this.#o.costs.ofWork(orderId)?.source === 'reported') throw conflict('asset_cost_reported', 'The service reported this cost itself.');
    this.#o.costs.typed(this.#work(row), Costs.read(input['cost']));
    if (row.quest_id !== null) this.#o.teamwork.changedElsewhere(row.quest_id);
    this.#announce(this.#o.services.get(row.service_id));
    return this.get(orderId);
  }

  defaults(serviceId: string): AssetDefaults {
    const service = this.#o.services.get(serviceId);
    const last = this.#o.origins.lastOf(service.projectId, service.name);
    const facts = service.way === 'api'
      ? { tool: service.tool, modelVersion: TRIPO_MODEL, plan: service.plan, license: last?.license ?? ('terms' as const), licenseNote: last?.licenseNote ?? '', termsUrl: last?.termsUrl ?? service.termsUrl, byAi: 'yes' as const }
      : last
      ?{ tool: last.tool, modelVersion: last.modelVersion, plan: last.plan, license: last.license, licenseNote: last.licenseNote, termsUrl: last.termsUrl, byAi: last.byAi }
      : { tool: service.tool, modelVersion: '', plan: service.plan, license: 'unknown' as const, licenseNote: '', termsUrl: '', byAi: 'unknown' as const };
    return { facts, unit: this.#o.costs.lastUnit(serviceId) ?? '' };
  }

  // ---- reading -----------------------------------------------------------------------------------------------------

  #present(row: Row): AssetOrder {
    const service = this.#o.services.get(row.service_id);
    const open = row.state === 'making' || row.state === 'handed_in';
    const inbox = open && this.#inbox.has(row.id) ? this.#inbox.view(row.id) : null;
    const quest = row.quest_id && row.state === 'making' && inbox ? this.#quest(row.quest_id) : null;
    return {
      id: row.id,
      serviceId: service.id,
      serviceName: service.name,
      projectId: service.projectId,
      questId: row.quest_id,
      title: row.title,
      kind: row.kind,
      text: row.text,
      // An order written before there was one has no lowPoly.
      spec: { lowPoly: false, ...(JSON.parse(row.spec) as Omit<AssetSpec, 'lowPoly'>) },
      doneWhen: row.done_when,
      pictures: (JSON.parse(row.pictures) as string[]).map((file): AssetOrderPicture => {
        const { path: where, size, problem } = this.#o.services.checkPicture(service.projectId, file);
        const board = this.#o.onBoard(service.projectId, file);
        return { path: where, size, problem, board: board ? { license: board.license, author: board.author, usable: board.usable } : null };
      }),
      outFolder: row.out_folder,
      state: row.state as AssetOrder['state'],
      writtenByName: row.written_by === null ? null : (this.#o.memberName(row.written_by) ?? null),
      sentBackNote: row.sent_back_note,
      inbox,
      stuck: inbox && quest && this.#ready(inbox, quest) && quest.parts.out > quest.parts.back ? 'parts_out' : null,
      cost: this.#o.costs.ofWork(row.id),
      api: service.way === 'api' ? this.#apiPart(row, service) : null,
      placed: JSON.parse(row.placed) as string[],
      changedSince: row.state === 'accepted' && this.#inbox.has(row.id) ? this.#inbox.changedSince(row.id) : [],
      createdAt: row.created_at,
      startedAt: row.started_at,
      settledAt: row.settled_at,
    };
  }

  #apiPart(row: Row, service: ServiceMember): AssetOrder['api'] {
    const job = this.#tripo.find(row.id);
    const shown = job && { state: job.state, taskId: job.taskId, why: job.why, progress: job.progress, expiresAt: job.expiresAt, sentAt: job.sentAt };
    if (row.state !== 'draft') return { estimate: null, problem: null, job: shown };
    try {
      return { estimate: this.#tripo.estimate(service.id, this.#tripoOrder(row, service).order), problem: null, job: shown };
    } catch (error) {
      if (!(error instanceof ApiError)) throw error;
      return { estimate: null, problem: error.code, job: shown };
    }
  }

  get(orderId: string): AssetOrder {
    return this.#present(this.#row(orderId));
  }

  /** A service member's orders, newest first. */
  list(serviceId: string): AssetOrder[] {
    const service = this.#service(serviceId);
    this.#draftsFor(service);
    return (this.#db.prepare("SELECT * FROM asset_orders WHERE service_id = ? AND state != 'dropped' ORDER BY created_at DESC, rowid DESC").all(serviceId) as unknown as Row[]).map((row) => this.#present(row));
  }

  /** The open order of a quest, for the desk. */
  ofQuest(questId: string): AssetOrder | null {
    const row = this.#openOf(questId);
    return row ? this.#present(row) : null;
  }

  /** What waits for the user and is not on the desk: orders to start, and those a picture is missing for. */
  waiting(): AssetOrder[] {
    for (const service of this.#o.services.list()) if (service.way !== 'own_tool') this.#draftsFor(service);
    return (this.#db.prepare("SELECT * FROM asset_orders WHERE state IN ('draft', 'making') ORDER BY created_at, rowid").all() as unknown as Row[])
      .map((row) => this.#present(row))
      .filter((order) => order.state === 'draft' || order.inbox?.phase === 'needs_picture' || (order.api?.job && jobNeedsUser(order.api.job)));
  }

  // ---- what service.ts asks ----------------------------------------------------------------------------------------

  status(serviceId: string, way: ServiceMember['way']): ServiceMember['status'] {
    const open = this.#db.prepare("SELECT id, state FROM asset_orders WHERE service_id = ? AND state IN ('draft', 'making', 'handed_in')").all(serviceId) as Array<Pick<Row, 'id' | 'state'>>;
    if (open.some((row) => row.state === 'handed_in')) return 'handedIn';
    const views = open.filter((row) => row.state === 'making' && this.#inbox.has(row.id)).map((row) => this.#inbox.view(row.id));
    if (views.some((view) => view.phase === 'needs_picture')) return 'needPicture';
    if (way === 'api') {
      const jobs = open.filter((row) => row.state === 'making').map((row) => this.#tripo.find(row.id));
      if (jobs.some((job) => job && jobNeedsUser(job))) return 'needsLook';
      return open.some((row) => row.state === 'draft') ? 'ready' : jobs.length > 0 ? 'working' : null;
    }
    if (open.some((row) => row.state === 'draft')) return 'toStart';
    if (views.some((view) => view.files.length > 0 || view.waiting.length > 0)) return 'working';
    return views.length > 0 ? 'putFiles' : null;
  }

  mayLeave(serviceId: string): void {
    if (this.#db.prepare("SELECT 1 FROM asset_orders WHERE service_id = ? AND state = 'handed_in'").get(serviceId)) throw conflict('service_has_hand_in', 'Accept what it handed in, or send it back, first.');
    if (this.#tripo.busy(serviceId)) throw conflict('service_working', 'Wait until the service answers.');
    // Paid for, and only here until it is accepted: not one to lose with the service member.
    const made = this.#db.prepare("SELECT o.id FROM asset_orders o JOIN tripo_jobs j ON j.work_id = o.id WHERE o.service_id = ? AND o.state = 'making' AND j.state = 'done'").get(serviceId);
    if (made) throw conflict('service_has_hand_in', 'Accept what it handed in, or send it back, first.');
  }

  roster(): void {
    this.#clearOrphans();
  }
}
