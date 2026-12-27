import { randomBytes } from 'node:crypto';
import type { Handover } from '../../shared/intake.ts';
import type { DatabaseSync } from 'node:sqlite';
import { conflict, notFound, unprocessable } from '../errors.ts';
import type { EventHub } from '../events.ts';
import { ScrapTags } from './scrap-tags.ts';
import type { ScrapPictures } from './scrap-pictures.ts';
import type { KnowledgeSearch } from './search.ts';

// The Bench (工作台): scraps on piles the user names. A scrap is the only kind of thing; piles
// mean nothing to LUDYN. Starting work leaves the scrap where it is and stamps it; setting it
// aside folds it at the bottom of its own pile.

export const MAX_SCRAP_TEXT = 3000;
const MAX_CHECKLIST = 50;
const MAX_CHECK_TEXT = 200;
const MAX_PILE_NAME = 40;
const JOTS_PER_DAY = 10;
const PICKED_UP = 'picked-up';
/** LUDYN's pile for napkins made on the whiteboard page. */
const FROM_WHITEBOARD = 'whiteboard';

export interface ScrapContent {
  body: string;
  checklist: Array<{ text: string; done: boolean }>;
  topics: string[];
  openQuestions: string[];
  /** Hand-over slips from the brain dump; versions written before #25 have none. */
  handovers: Handover[];
}

const MAX_HANDOVERS = 10;
/** A hand-over slip as given (from the brain dump's put-away): only its known fields, cut to sane lengths. */
function cleanHandover(raw: unknown): Handover | null {
  if (typeof raw !== 'object' || raw === null) return null;
  const value = raw as Record<string, unknown>;
  const words = String(value['words'] ?? '').slice(0, 4000);
  const answers = (Array.isArray(value['answers']) ? (value['answers'] as Array<Record<string, unknown>>) : []).slice(0, 12).map((answer) => ({
    question: String(answer['question'] ?? '').slice(0, 500),
    why: String(answer['why'] ?? '').slice(0, 500),
    answer: answer['answer'] === null || answer['answer'] === undefined ? null : String(answer['answer']).slice(0, 2000),
  }));
  const conflictRaw = value['conflict'] as Record<string, unknown> | null | undefined;
  const conflict = conflictRaw && typeof conflictRaw === 'object' ? { entryId: String(conflictRaw['entryId'] ?? ''), title: String(conflictRaw['title'] ?? '').slice(0, 200) } : null;
  if (words.trim() === '' && answers.length === 0 && !conflict) return null;
  return { words, answers, conflict, at: String(value['at'] ?? '') };
}

export interface BenchOptions {
  /** The name of the napkin a scrap stands for (the scrap shows it, renamed with it). */
  napkinTitle?(napkinId: string): string | undefined;
  db: DatabaseSync;
  events: EventHub;
  search: KnowledgeSearch;
  /** The pictures on scraps (priority 4-1). */
  pictures: ScrapPictures;
  projectExists(projectId: string): boolean;
  member(memberId: string): { id: string; name: string; project_id: string } | undefined;
  /** The name of the member outside every project, when that is who this is. */
  outsideName?(memberId: string): string | undefined;
  /** Give a member a quest. */
  assignQuest(memberId: string, title: string, text: string, more: { artRelated?: boolean; scopeConfirmed?: boolean; scopeText?: string }): { id: string };
  /** A service member, and a quest given to one: it can be started from scraps too, but has no drawer. */
  service(serviceId: string): { id: string; name: string; projectId: string } | undefined;
  assignToService(serviceId: string, title: string, text: string): { id: string };
  /** A drawer note for a member. */
  dropInDrawer(memberId: string, text: string): { id: string };
  /** What a quest is doing now, or undefined when it was removed. */
  quest(questId: string): { holderName: string; finished: boolean; dropped?: boolean } | undefined;
  /** The quest a drawer note became, if it did; undefined when the note was removed. */
  drawerNote(noteId: string): { questId: string | null } | undefined;
  now?: () => number;
}

interface ScrapRow {
  id: string;
  project_id: string;
  pile_id: string;
  position: number;
  version: number;
  origin_kind: string;
  origin_ref: string;
  created_at: string;
  aside_at: string | null;
  aside_reason: string;
  wake_at: string | null;
  woke_at: string | null;
  merged_into: string | null;
  napkin_id: string | null;
}

interface PileRow {
  id: string;
  project_id: string;
  name: string;
  color: string;
  position: number;
  system: string | null;
}

const newId = (prefix: string) => `${prefix}_${randomBytes(8).toString('hex')}`;
/** The first line of a scrap is its title on the card. */
export const titleOf = (body: string) => body.split('\n').find((line) => line.trim() !== '')?.trim().slice(0, 80) ?? '';

export class Bench {
  #o: BenchOptions;
  #db: DatabaseSync;
  #tags: ScrapTags;

  constructor(options: BenchOptions) {
    this.#o = options;
    this.#db = options.db;
    this.#tags = new ScrapTags(options.db);
  }

  #now(): string {
    return new Date(this.#o.now?.() ?? Date.now()).toISOString();
  }

  #announce(projectId: string): void {
    this.#o.events.publish('bench.changed', projectId, { projectId });
  }

  #project(projectId: string): void {
    if (!this.#o.projectExists(projectId)) throw notFound('project_not_found', 'No such project.');
  }

  // ---- piles -----------------------------------------------------------------------------------

  #pile(pileId: string): PileRow {
    const row = this.#db.prepare('SELECT * FROM piles WHERE id = ?').get(pileId) as PileRow | undefined;
    if (!row) throw notFound('pile_not_found', 'No such pile.');
    return row;
  }

  #piles(projectId: string): PileRow[] {
    return this.#db.prepare('SELECT * FROM piles WHERE project_id = ? ORDER BY position').all(projectId) as unknown as PileRow[];
  }

  #pileName(input: unknown): string {
    const name = String(input ?? '').trim();
    if (name === '' || [...name].length > MAX_PILE_NAME) throw unprocessable('invalid_pile_name', `A pile name of 1 to ${MAX_PILE_NAME} characters is needed.`);
    return name;
  }

  createPile(projectId: string, input: Record<string, unknown>, system: string | null = null): PileRow {
    this.#project(projectId);
    const position = (this.#db.prepare('SELECT COALESCE(MAX(position), -1) + 1 AS next FROM piles WHERE project_id = ?').get(projectId) as { next: number }).next;
    const row: PileRow = { id: newId('pil'), project_id: projectId, name: this.#pileName(input['name']), color: String(input['color'] ?? ''), position, system };
    this.#db.prepare('INSERT INTO piles (id, project_id, name, color, position, system, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)').run(row.id, projectId, row.name, row.color, position, system, this.#now());
    this.#announce(projectId);
    return row;
  }

  renamePile(pileId: string, input: Record<string, unknown>): void {
    const pile = this.#pile(pileId);
    this.#db.prepare('UPDATE piles SET name = ? WHERE id = ?').run(this.#pileName(input['name']), pileId);
    this.#announce(pile.project_id);
  }

  movePile(pileId: string, positionInput: unknown): void {
    const pile = this.#pile(pileId);
    const others = this.#piles(pile.project_id).filter((row) => row.id !== pileId);
    const position = Math.max(0, Math.min(others.length, Number(positionInput) || 0));
    others.splice(position, 0, pile);
    others.forEach((row, index) => this.#db.prepare('UPDATE piles SET position = ? WHERE id = ?').run(index, row.id));
    this.#announce(pile.project_id);
  }

  /** Only an empty pile the user made can be removed; the crew's pile can be renamed, not removed. */
  removePile(pileId: string): void {
    const pile = this.#pile(pileId);
    if (pile.system) throw conflict('system_pile', 'This pile can be renamed but not removed.');
    const count = (this.#db.prepare('SELECT COUNT(*) AS n FROM scraps WHERE pile_id = ?').get(pileId) as { n: number }).n;
    if (count > 0) throw conflict('pile_not_empty', 'Move the scraps or set them aside first; a pile with scraps cannot be removed.');
    this.#db.prepare('DELETE FROM piles WHERE id = ?').run(pileId);
    this.#announce(pile.project_id);
  }

  // ---- scraps ----------------------------------------------------------------------------------

  #row(scrapId: string): ScrapRow {
    const row = this.#db.prepare('SELECT * FROM scraps WHERE id = ?').get(scrapId) as ScrapRow | undefined;
    if (!row) throw notFound('scrap_not_found', 'No such scrap.');
    return row;
  }

  /**
   * What a whiteboard node's scrap link reads of a scrap: its project and title, or undefined when there is no such
   * scrap. A merged scrap is kept for its history only, so a link may not be made to it.
   */
  brief(scrapId: string): { projectId: string; title: string; merged: boolean } | undefined {
    const row = this.#db.prepare('SELECT * FROM scraps WHERE id = ?').get(scrapId) as ScrapRow | undefined;
    if (!row) return undefined;
    const title = (row.napkin_id ? this.#o.napkinTitle?.(row.napkin_id) : undefined) || titleOf(this.versionOf(row.id, row.version).body);
    return { projectId: row.project_id, title, merged: row.merged_into !== null };
  }

  /** A scrap merged into another is kept for its history but cannot be changed. */
  #live(scrapId: string): ScrapRow {
    const row = this.#row(scrapId);
    if (row.merged_into) throw conflict('scrap_merged', 'This scrap was merged into another one.');
    return row;
  }

  #content(input: Record<string, unknown>, base?: ScrapContent): ScrapContent {
    const body = input['body'] !== undefined ? String(input['body']) : (base?.body ?? '');
    if ([...body].length > MAX_SCRAP_TEXT) throw unprocessable('text_too_long', `A scrap can be at most ${MAX_SCRAP_TEXT} characters.`);
    const rawChecklist = input['checklist'] !== undefined ? input['checklist'] : base?.checklist ?? [];
    if (!Array.isArray(rawChecklist) || rawChecklist.length > MAX_CHECKLIST) throw unprocessable('invalid_checklist', `A checklist has at most ${MAX_CHECKLIST} items.`);
    const checklist = (rawChecklist as Array<Record<string, unknown>>).map((item) => ({ text: String(item['text'] ?? '').trim().slice(0, MAX_CHECK_TEXT), done: item['done'] === true })).filter((item) => item.text !== '');
    const list = (value: unknown, fallback: string[]) => (Array.isArray(value) ? value.map((item) => String(item).trim()).filter(Boolean).slice(0, 20) : fallback);
    const content: ScrapContent = {
      body,
      checklist,
      topics: list(input['topics'], base?.topics ?? []),
      openQuestions: list(input['openQuestions'], base?.openQuestions ?? []),
      handovers: Array.isArray(input['handovers'])
        ? (input['handovers'] as unknown[]).map(cleanHandover).filter((handover): handover is Handover => handover !== null).slice(0, MAX_HANDOVERS)
        : (base?.handovers ?? []),
    };
    if (content.body.trim() === '' && content.checklist.length === 0) throw unprocessable('empty_scrap', 'A scrap needs some text or a checklist item.');
    return content;
  }

  #revision(scrapId: string, version: number, content: ScrapContent, author: { kind: string; id: string }, reason = ''): void {
    this.#db
      .prepare('INSERT INTO revisions (entity, entity_id, version, author_kind, author_id, body, reason, at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)')
      .run('scrap', scrapId, version, author.kind, author.id, JSON.stringify(content), reason, this.#now());
  }

  versionOf(scrapId: string, version: number): ScrapContent {
    const row = this.#db.prepare("SELECT body FROM revisions WHERE entity = 'scrap' AND entity_id = ? AND version = ?").get(scrapId, version) as { body: string } | undefined;
    if (!row) throw notFound('version_not_found', 'No such version.');
    const content = JSON.parse(row.body) as ScrapContent;
    return { ...content, handovers: content.handovers ?? [] };
  }

  #index(row: ScrapRow, content: ScrapContent): void {
    this.#o.search.index('scrap', row.id, row.project_id, [content.body, ...content.checklist.map((item) => item.text), ...content.topics, ...content.openQuestions].join('\n'));
  }

  createScrap(projectId: string, input: Record<string, unknown>, author: { kind: string; id: string } = { kind: 'user', id: '' }, origin: { kind: string; ref: string } = { kind: 'user', ref: '' }): string {
    this.#project(projectId);
    const pile = this.#pile(String(input['pileId'] ?? ''));
    if (pile.project_id !== projectId) throw unprocessable('invalid_pile', 'That pile is in another project.');
    const content = this.#content(input);
    const id = newId('scr');
    const position = (this.#db.prepare('SELECT COALESCE(MAX(position), -1) + 1 AS next FROM scraps WHERE pile_id = ?').get(pile.id) as { next: number }).next;
    this.#db
      .prepare('INSERT INTO scraps (id, project_id, pile_id, position, version, origin_kind, origin_ref, created_at) VALUES (?, ?, ?, ?, 1, ?, ?, ?)')
      .run(id, projectId, pile.id, position, origin.kind, origin.ref, this.#now());
    this.#revision(id, 1, content, author);
    this.#index(this.#row(id), content);
    this.#announce(projectId);
    return id;
  }

  /** A napkin was renamed: the piles holding a scrap that stands for it show the new name. */
  napkinRenamed(napkinId: string): void {
    const rows = this.#db.prepare('SELECT DISTINCT project_id FROM scraps WHERE napkin_id = ?').all(napkinId) as Array<{ project_id: string }>;
    for (const row of rows) this.#announce(row.project_id);
  }

  /** The scrap that stands for a napkin in its pile (made with it). */
  attachNapkin(scrapId: string, napkinId: string): void {
    const row = this.#live(scrapId);
    this.#db.prepare('UPDATE scraps SET napkin_id = ? WHERE id = ?').run(napkinId, scrapId);
    this.#announce(row.project_id);
  }

  editScrap(scrapId: string, input: Record<string, unknown>): number {
    const row = this.#live(scrapId);
    if (input['baseVersion'] !== undefined && Number(input['baseVersion']) !== row.version) {
      throw conflict('version_changed', 'The scrap changed since it was opened; open it again.');
    }
    const content = this.#content(input, this.versionOf(scrapId, row.version));
    const version = row.version + 1;
    this.#revision(scrapId, version, content, { kind: 'user', id: '' }, String(input['reason'] ?? ''));
    this.#db.prepare('UPDATE scraps SET version = ? WHERE id = ?').run(version, scrapId);
    this.#index({ ...row, version }, content);
    this.#announce(row.project_id);
    return version;
  }

  /** Moves a scrap to a place in a pile (the same pile or another one of the project). */
  moveScrap(scrapId: string, input: Record<string, unknown>): void {
    const row = this.#live(scrapId);
    const pile = this.#pile(String(input['pileId'] ?? row.pile_id));
    if (pile.project_id !== row.project_id) throw unprocessable('invalid_pile', 'That pile is in another project.');
    const others = (this.#db.prepare('SELECT id FROM scraps WHERE pile_id = ? AND id <> ? AND merged_into IS NULL ORDER BY position').all(pile.id, scrapId) as Array<{ id: string }>).map((other) => other.id);
    const position = Math.max(0, Math.min(others.length, input['position'] === undefined ? others.length : Number(input['position']) || 0));
    others.splice(position, 0, scrapId);
    this.#db.prepare('UPDATE scraps SET pile_id = ? WHERE id = ?').run(pile.id, scrapId);
    others.forEach((id, index) => this.#db.prepare('UPDATE scraps SET position = ? WHERE id = ?').run(index, id));
    this.#announce(row.project_id);
  }

  // ---- setting aside (appendix 2) --------------------------------------------------------------------

  setAside(scrapId: string, input: Record<string, unknown>): void {
    const row = this.#live(scrapId);
    const reason = String(input['reason'] ?? '').trim().slice(0, 200);
    let wakeAt: string | null = null;
    if (input['wakeAt'] !== undefined && input['wakeAt'] !== null && input['wakeAt'] !== '') {
      const time = Date.parse(String(input['wakeAt']));
      if (Number.isNaN(time)) throw unprocessable('invalid_wake_at', 'wakeAt must be a date and time.');
      wakeAt = new Date(time).toISOString();
    }
    this.#db.prepare('UPDATE scraps SET aside_at = ?, aside_reason = ?, wake_at = ?, woke_at = NULL WHERE id = ?').run(this.#now(), reason, wakeAt, scrapId);
    this.#announce(row.project_id);
  }

  takeBack(scrapId: string): void {
    const row = this.#row(scrapId);
    this.#db.prepare("UPDATE scraps SET aside_at = NULL, aside_reason = '', wake_at = NULL, woke_at = NULL WHERE id = ?").run(scrapId);
    this.#announce(row.project_id);
  }

  /** Scraps set aside whose wake date has come: marked once, for a line on My Desk. */
  wakeDue(): ScrapRow[] {
    const due = this.#db.prepare('SELECT * FROM scraps WHERE aside_at IS NOT NULL AND wake_at IS NOT NULL AND woke_at IS NULL AND wake_at <= ?').all(this.#now()) as unknown as ScrapRow[];
    for (const row of due) {
      this.#db.prepare('UPDATE scraps SET woke_at = ? WHERE id = ?').run(this.#now(), row.id);
      this.#announce(row.project_id);
      this.#o.events.publish('desk.changed', row.id, {});
    }
    return due;
  }

  /** The lines for My Desk: scraps set aside that woke up. */
  woke(): Array<{ scrapId: string; projectId: string; title: string; wokeAt: string }> {
    const rows = this.#db.prepare('SELECT * FROM scraps WHERE aside_at IS NOT NULL AND woke_at IS NOT NULL ORDER BY woke_at').all() as unknown as ScrapRow[];
    return rows.map((row) => ({ scrapId: row.id, projectId: row.project_id, title: titleOf(this.versionOf(row.id, row.version).body) || '…', wokeAt: row.woke_at! }));
  }

  /** The desk line was opened: the scrap is back in its pile's main view. */
  wakeSeen(scrapId: string): void {
    this.takeBack(scrapId);
    this.#o.events.publish('desk.changed', scrapId, {});
  }

  // ---- starting work (appendix 1) --------------------------------------------------------------

  /** One or more scraps become one quest (or a drawer note); each scrap keeps the version it was at. */
  launch(projectId: string, input: Record<string, unknown>): { launchId: string; questId: string | null; drawerNoteId: string | null } {
    this.#project(projectId);
    const scrapIds = Array.isArray(input['scrapIds']) ? [...new Set((input['scrapIds'] as unknown[]).map(String))] : [];
    if (scrapIds.length === 0) throw unprocessable('no_scraps', 'Choose at least one scrap.');
    const rows = scrapIds.map((id) => this.#live(id));
    if (rows.some((row) => row.project_id !== projectId)) throw unprocessable('invalid_scrap', 'All scraps must be in this project.');
    const service = typeof input['serviceId'] === 'string' ? this.#o.service(input['serviceId']) : undefined;
    const member = service ? { id: service.id, project_id: service.projectId } : this.#o.member(String(input['memberId'] ?? ''));
    if (!member || member.project_id !== projectId) throw unprocessable('invalid_member', 'Choose a member of this project.');
    if (service && input['toDrawer'] === true) throw unprocessable('service_no_drawer', 'A service member has no drawer.');
    const title = String(input['title'] ?? '').trim();
    const given = String(input['text'] ?? '').trim();
    if (title === '') throw unprocessable('invalid_title', 'The quest needs a title.');
    const launchId = newId('lch');
    // The quest's own copies of the scraps' pictures: their paths at the end of what the member is given.
    const pictures = this.#o.pictures.copyFor(launchId, rows.flatMap((row) => this.#withMerged(row.id)));
    const text = [given, ...pictures].filter((part) => part !== '').join('\n');
    let questId: string | null = null;
    let drawerNoteId: string | null = null;
    if (input['toDrawer'] === true) drawerNoteId = this.#o.dropInDrawer(member.id, text === '' ? title : `${title}\n\n${text}`).id;
    else if (service) questId = this.#o.assignToService(service.id, title, text).id;
    else {
      questId = this.#o.assignQuest(member.id, title, text, {
        ...(typeof input['artRelated'] === 'boolean' ? { artRelated: input['artRelated'] } : {}),
        // The pictures' paths are no words of the user's.
        ...(typeof input['scopeConfirmed'] === 'boolean' ? { scopeConfirmed: input['scopeConfirmed'], scopeText: given } : {}),
      }).id;
    }
    this.#db.prepare('INSERT INTO launches (id, project_id, quest_id, drawer_note_id, member_id, created_at) VALUES (?, ?, ?, ?, ?, ?)').run(launchId, projectId, questId, drawerNoteId, member.id, this.#now());
    for (const row of rows) {
      this.#db.prepare('INSERT INTO launch_scraps (launch_id, scrap_id, scrap_version) VALUES (?, ?, ?)').run(launchId, row.id, row.version);
      // A scrap set aside that is started comes back onto the board (appendix 2).
      if (row.aside_at) this.#db.prepare("UPDATE scraps SET aside_at = NULL, aside_reason = '', wake_at = NULL, woke_at = NULL WHERE id = ?").run(row.id);
    }
    this.#announce(projectId);
    return { launchId, questId, drawerNoteId };
  }

  /**
   * The stamps on a scrap: one per launch, its state read from the quest each time; then those of the
   * scraps merged into it, marked as theirs. A launch is never rewritten: it stays the fact of which
   * scrap and version went to which quest; it only shows up here as well.
   */
  #stamps(row: ScrapRow): Array<ReturnType<Bench['ownStamps']>[number] & { fromMerged: { scrapId: string; title: string } | null }> {
    const own = this.ownStamps(row).map((stamp) => ({ ...stamp, fromMerged: null }));
    const merged = this.#db.prepare('SELECT * FROM scraps WHERE merged_into = ? ORDER BY created_at').all(row.id) as unknown as ScrapRow[];
    const theirs = merged.flatMap((child) => {
      const title = titleOf(this.versionOf(child.id, child.version).body);
      return this.#stamps(child).map((stamp) => ({ ...stamp, fromMerged: stamp.fromMerged ?? { scrapId: child.id, title } }));
    });
    return [...own, ...theirs];
  }

  ownStamps(row: ScrapRow) {
    const launches = this.#db
      .prepare('SELECT l.*, s.scrap_version FROM launch_scraps s JOIN launches l ON l.id = s.launch_id WHERE s.scrap_id = ? ORDER BY l.created_at')
      .all(row.id) as Array<{ id: string; quest_id: string | null; drawer_note_id: string | null; member_id: string; created_at: string; scrap_version: number }>;
    return launches.map((launch) => {
      let questId = launch.quest_id;
      let state: 'working' | 'finished' | 'dropped' | 'in-drawer' | 'removed' = 'working';
      if (launch.drawer_note_id) {
        const note = this.#o.drawerNote(launch.drawer_note_id);
        if (!note) state = 'removed';
        else if (note.questId === null) state = 'in-drawer';
        else questId = note.questId;
      }
      let holderName = '';
      if (questId && state !== 'removed') {
        const quest = this.#o.quest(questId);
        if (!quest) state = 'removed';
        else {
          state = quest.dropped ? 'dropped' : quest.finished ? 'finished' : 'working';
          holderName = quest.holderName;
        }
      }
      return {
        launchId: launch.id,
        questId,
        drawerNoteId: launch.drawer_note_id,
        memberName: (this.#o.member(launch.member_id) ?? this.#o.service(launch.member_id))?.name ?? '',
        holderName,
        state,
        launchedVersion: launch.scrap_version,
        editedSince: launch.scrap_version < row.version,
        at: launch.created_at,
      };
    });
  }

  /** A scrap and the ones merged into it. */
  #withMerged(scrapId: string): string[] {
    const merged = this.#db.prepare('SELECT id FROM scraps WHERE merged_into = ? ORDER BY created_at').all(scrapId) as Array<{ id: string }>;
    return [scrapId, ...merged.flatMap((child) => this.#withMerged(child.id))];
  }

  /** Its pictures, then those of the scraps merged into it; one cover in all. */
  #pictures(scrapId: string) {
    const all = this.#withMerged(scrapId).flatMap((id) => this.#o.pictures.of(id));
    const cover = all.find((picture) => picture.chosen) ?? all[0];
    return all.map((picture) => ({ ...picture, cover: picture === cover }));
  }

  /** Tags (priority 4-1): put on (or a suggested one kept), taken off. */
  tag(scrapId: string, input: Record<string, unknown>): void {
    const row = this.#live(scrapId);
    if (input['on'] === false) this.#tags.remove(this.#withMerged(scrapId), String(input['name'] ?? ''));
    else this.#tags.add(row.project_id, scrapId, input['name']);
    this.#announce(row.project_id);
  }

  suggestTag(scrapId: string, name: unknown): boolean {
    return this.#tags.suggest(scrapId, name);
  }

  settleTags(projectId: string, keep: boolean): void {
    this.#project(projectId);
    this.#tags.settleAll(projectId, keep);
    this.#announce(projectId);
  }

  addPicture(scrapId: string, input: Record<string, unknown>) {
    const row = this.#live(scrapId);
    const picture = this.#o.pictures.add(scrapId, input);
    this.#announce(row.project_id);
    return picture;
  }

  changePicture(pictureId: string, what: 'cover' | 'remove'): void {
    const row = this.#row(this.#o.pictures.scrapOf(pictureId));
    if (what === 'cover') this.#o.pictures.cover(pictureId, this.#withMerged((this.mergedHome(row.id) ?? row).id));
    else this.#o.pictures.remove(pictureId);
    this.#announce(row.project_id);
  }

  /** A scrap made by pasting, taken back by the user at once. */
  undoPaste(scrapId: string): void {
    const row = this.#live(scrapId);
    // Only what the paste made: anything put on it, or done with it, since would go too.
    const { tags } = this.#tags.of(row.project_id, [scrapId]);
    if (row.origin_kind !== 'paste' || row.origin_ref !== row.pile_id || row.aside_at !== null || this.#o.pictures.of(scrapId).length > 1 || tags.length > 0 || this.#withMerged(scrapId).length > 1) {
      throw conflict('scrap_in_use', 'This scrap was not pasted, or something was done with it since.');
    }
    this.withdraw(scrapId);
  }

  #view(row: ScrapRow) {
    const content = this.versionOf(row.id, row.version);
    return {
      id: row.id,
      pileId: row.pile_id,
      position: row.position,
      version: row.version,
      title: (row.napkin_id ? this.#o.napkinTitle?.(row.napkin_id) : undefined) || titleOf(content.body),
      ...content,
      origin: { kind: row.origin_kind, ref: row.origin_ref, outside: row.origin_kind === 'member' ? (this.#o.outsideName?.(row.origin_ref) ?? null) : null },
      mergedInto: row.merged_into,
      aside: row.aside_at ? { at: row.aside_at, reason: row.aside_reason, wakeAt: row.wake_at, woke: row.woke_at !== null } : null,
      stamps: this.#stamps(row),
      pictures: this.#pictures(row.id),
      /** A napkin made from the pile's "+": the scrap shows its picture and opens it. */
      napkinId: row.napkin_id ?? null,
      ...this.#tags.of(row.project_id, this.#withMerged(row.id)),
      createdAt: row.created_at,
    };
  }

  board(projectId: string) {
    this.#project(projectId);
    const scraps = (this.#db.prepare('SELECT * FROM scraps WHERE project_id = ? AND merged_into IS NULL ORDER BY position').all(projectId) as unknown as ScrapRow[]).map((row) => this.#view(row));
    return {
      projectId,
      meaningSearch: this.#o.search.meaningSearch,
      /** Every tag on some scrap here. */
      tags: this.#tags.inUse(projectId),
      piles: this.#piles(projectId).map((pile) => ({
        id: pile.id,
        name: pile.name,
        color: pile.color,
        system: pile.system,
        scraps: scraps.filter((scrap) => scrap.pileId === pile.id && !scrap.aside),
        aside: scraps.filter((scrap) => scrap.pileId === pile.id && scrap.aside),
      })),
    };
  }

  /** One scrap with its versions and everything started from it. */
  scrap(scrapId: string) {
    const row = this.#row(scrapId);
    const versions = this.#db.prepare("SELECT version, author_kind, author_id, reason, at FROM revisions WHERE entity = 'scrap' AND entity_id = ? ORDER BY version").all(scrapId) as Array<{ version: number; author_kind: string; author_id: string; reason: string; at: string }>;
    return { ...this.#view(row), versions: versions.map((version) => ({ version: version.version, authorKind: version.author_kind, authorName: this.#o.member(version.author_id)?.name ?? '', reason: version.reason, at: version.at })) };
  }

  /** Where a quest came from: each scrap at the version it was started at, and its version now. */
  originsOfQuest(questId: string) {
    // Started straight as this quest, or as a drawer note that later became this quest.
    const fromDrawer = (this.#db.prepare('SELECT l.drawer_note_id, s.scrap_id, s.scrap_version FROM launches l JOIN launch_scraps s ON s.launch_id = l.id WHERE l.drawer_note_id IS NOT NULL').all() as Array<{ drawer_note_id: string; scrap_id: string; scrap_version: number }>).filter(
      (row) => this.#o.drawerNote(row.drawer_note_id)?.questId === questId,
    );
    const direct = (this.#db.prepare('SELECT s.scrap_id, s.scrap_version FROM launches l JOIN launch_scraps s ON s.launch_id = l.id WHERE l.quest_id = ?').all(questId) as Array<{ scrap_id: string; scrap_version: number }>);
    return [...direct, ...fromDrawer].map((origin) => {
      const now = this.#db.prepare('SELECT version FROM scraps WHERE id = ?').get(origin.scrap_id) as { version: number } | undefined;
      const into = this.mergedHome(origin.scrap_id);
      return {
        scrapId: origin.scrap_id,
        // Merged since: where its text is now.
        mergedInto: into ? { scrapId: into.id, version: into.version, title: titleOf(this.versionOf(into.id, into.version).body) } : null,
        launchedVersion: origin.scrap_version,
        currentVersion: now?.version ?? null,
        launched: this.versionOf(origin.scrap_id, origin.scrap_version),
        current: now ? this.versionOf(origin.scrap_id, now.version) : null,
      };
    });
  }

  // ---- members (`jot_on_bench`) ------------------------------------------------------------------

  /**
   * Where a napkin made on the whiteboard page sits as a scrap (it has one home, and 點子 finds it too): a pile LUDYN
   * makes for them when first needed, like the members' one.
   */
  whiteboardPile(projectId: string): string {
    const found = this.#piles(projectId).find((pile) => pile.system === FROM_WHITEBOARD);
    return (found ?? this.createPile(projectId, { name: '白板上的手繪紙' }, FROM_WHITEBOARD)).id;
  }

  /** The one pile LUDYN makes, for what members pick up while working; made when first needed. */
  #pickedUpPile(projectId: string): PileRow {
    const found = this.#piles(projectId).find((pile) => pile.system === PICKED_UP);
    return found ?? this.createPile(projectId, { name: '隊員撿到的' }, PICKED_UP);
  }

  jot(memberId: string, input: Record<string, unknown>): { scrapId: string } {
    const member = this.#o.member(memberId);
    if (!member) throw notFound('member_not_found', 'No such member.');
    const text = String(input['text'] ?? '').trim();
    if (text === '') throw unprocessable('empty_scrap', 'text is needed.');
    const since = new Date(Date.parse(this.#now()) - 24 * 3_600_000).toISOString();
    const today = (this.#db.prepare("SELECT COUNT(*) AS n FROM scraps WHERE origin_kind = 'member' AND origin_ref = ? AND created_at > ?").get(memberId, since) as { n: number }).n;
    if (today >= JOTS_PER_DAY) throw conflict('too_many_jots', `At most ${JOTS_PER_DAY} scraps a day from one member.`);
    const related = Array.isArray(input['related_refs']) ? (input['related_refs'] as unknown[]).map(String).slice(0, 10) : [];
    const body = related.length ? `${text}\n\n(${related.join(', ')})` : text;
    const pile = this.#pickedUpPile(member.project_id);
    return { scrapId: this.createScrap(member.project_id, { pileId: pile.id, body }, { kind: 'member', id: memberId }, { kind: 'member', ref: memberId }) };
  }

  /**
   * A scrap the member outside every project put there, taken back by the user: gone, as if it had not been put there.
   * Only while nothing came of it (not changed, not started, not merged).
   */
  withdraw(scrapId: string): void {
    const row = this.#live(scrapId);
    const launched = this.#db.prepare('SELECT 1 FROM launch_scraps WHERE scrap_id = ?').get(scrapId) !== undefined;
    if ((row.origin_kind !== 'member' && row.origin_kind !== 'paste') || row.version !== 1 || launched) throw conflict('scrap_in_use', 'This scrap was changed or started since.');
    this.#o.search.remove('scrap', scrapId);
    this.#o.pictures.removeAll(scrapId);
    this.#db.prepare("DELETE FROM revisions WHERE entity = 'scrap' AND entity_id = ?").run(scrapId);
    this.#db.prepare('DELETE FROM scraps WHERE id = ?').run(scrapId);
    this.#announce(row.project_id);
  }

  // ---- tidying ---------------------------------------------------------------

  /** The scrap a merged scrap ended up in (following merges of merges), or null when it was not merged. */
  mergedHome(scrapId: string): ScrapRow | null {
    let row = this.#db.prepare('SELECT * FROM scraps WHERE id = ?').get(scrapId) as ScrapRow | undefined;
    if (!row?.merged_into) return null;
    for (let hops = 0; row?.merged_into && hops < 20; hops++) row = this.#db.prepare('SELECT * FROM scraps WHERE id = ?').get(row.merged_into) as ScrapRow | undefined;
    return row ?? null;
  }

  /** Where a scrap is and which version it is at, so that a change can be put back. */
  placeOf(scrapId: string): { projectId: string; pileId: string; position: number; version: number; aside: boolean; merged: boolean } {
    const row = this.#row(scrapId);
    return { projectId: row.project_id, pileId: row.pile_id, position: row.position, version: row.version, aside: row.aside_at !== null, merged: row.merged_into !== null };
  }

  /** The first scrap keeps a new version: its text, then each merged one's; the others leave the board but keep their history. */
  merge(keepId: string, goneIds: string[], author: { kind: string; id: string }, reason: string): { version: number } {
    const keep = this.#live(keepId);
    const gone = goneIds.filter((id) => id !== keepId).map((id) => this.#live(id));
    if (gone.length === 0) throw unprocessable('nothing_to_merge', 'Two or more scraps are needed.');
    if (gone.some((row) => row.project_id !== keep.project_id)) throw unprocessable('invalid_scrap', 'All scraps must be in this project.');
    const base = this.versionOf(keep.id, keep.version);
    const texts = gone.map((row) => this.versionOf(row.id, row.version));
    let body = [base.body, ...texts.map((content) => content.body)].filter((text) => text.trim() !== '').join('\n\n');
    let note = reason;
    if ([...body].length > MAX_SCRAP_TEXT) {
      body = [...body].slice(0, MAX_SCRAP_TEXT).join('');
      note += ` (text cut at ${MAX_SCRAP_TEXT} characters; the whole texts are in the merged scraps' versions)`;
    }
    const checklist = [...base.checklist, ...texts.flatMap((content) => content.checklist)];
    if (checklist.length > MAX_CHECKLIST) note += ` (${checklist.length - MAX_CHECKLIST} checklist items left in the merged scraps' versions)`;
    const content: ScrapContent = {
      body,
      checklist: checklist.slice(0, MAX_CHECKLIST),
      topics: [...new Set([...base.topics, ...texts.flatMap((item) => item.topics)])].slice(0, 20),
      openQuestions: [...new Set([...base.openQuestions, ...texts.flatMap((item) => item.openQuestions)])].slice(0, 20),
      handovers: [...base.handovers, ...texts.flatMap((item) => item.handovers)].slice(0, MAX_HANDOVERS),
    };
    const version = keep.version + 1;
    this.#revision(keep.id, version, content, author, note);
    this.#db.prepare('UPDATE scraps SET version = ? WHERE id = ?').run(version, keep.id);
    this.#index({ ...keep, version }, content);
    for (const row of gone) this.#db.prepare('UPDATE scraps SET merged_into = ? WHERE id = ?').run(keep.id, row.id);
    this.#announce(keep.project_id);
    return { version };
  }

  /** Undoes a merge for one scrap: back on the board, in its pile at its place. */
  unmerge(scrapId: string, pileId: string, position: number): void {
    this.#row(scrapId);
    this.#db.prepare('UPDATE scraps SET merged_into = NULL WHERE id = ?').run(scrapId);
    try {
      this.moveScrap(scrapId, { pileId, position });
    } catch {
      this.moveScrap(scrapId, {});
    }
  }

  /** A new title is a new first line (the title of a scrap is its first line). */
  retitle(scrapId: string, title: string, author: { kind: string; id: string }, reason: string): number {
    const row = this.#live(scrapId);
    const base = this.versionOf(scrapId, row.version);
    const lines = base.body.split('\n');
    const first = lines.findIndex((line) => line.trim() !== '');
    if (first < 0) lines.unshift(title);
    else lines[first] = title;
    const content = { ...base, body: lines.join('\n') };
    const version = row.version + 1;
    this.#revision(scrapId, version, content, author, reason);
    this.#db.prepare('UPDATE scraps SET version = ? WHERE id = ?').run(version, scrapId);
    this.#index({ ...row, version }, content);
    this.#announce(row.project_id);
    return version;
  }

  /** Puts back what a scrap said at an earlier version, as a new version (history is never rewritten). */
  restore(scrapId: string, version: number, author: { kind: string; id: string }, reason: string): number {
    const row = this.#row(scrapId);
    const content = this.versionOf(scrapId, version);
    const next = row.version + 1;
    this.#revision(scrapId, next, content, author, reason);
    this.#db.prepare('UPDATE scraps SET version = ? WHERE id = ?').run(next, scrapId);
    this.#index({ ...row, version: next }, content);
    this.#announce(row.project_id);
    return next;
  }

  /** Removes a pile if it is empty and the user's; says whether it did. */
  removeIfEmpty(pileId: string): boolean {
    try {
      this.removePile(pileId);
      return true;
    } catch {
      return false;
    }
  }

  /** Piles of a project by name, for the tidy proposal. */
  pileNamed(projectId: string, name: string): { id: string } | undefined {
    return this.#piles(projectId).find((pile) => pile.name === name);
  }

  // ---- search ----------------------------------------------------------------------------------

  async search(projectId: string, query: string) {
    this.#project(projectId);
    return (await this.#o.search.searchHybrid(projectId, query, { entity: 'scrap' }))
      .map((hit) => {
        const row = this.#db.prepare('SELECT * FROM scraps WHERE id = ?').get(hit.entityId) as ScrapRow | undefined;
        if (!row || row.merged_into) return null;
        const view = this.#view(row);
        return { ...view, pileName: this.#pile(row.pile_id).name };
      })
      .filter((hit): hit is NonNullable<typeof hit> => hit !== null);
  }
}
