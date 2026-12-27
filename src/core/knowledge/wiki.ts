import { randomBytes } from 'node:crypto';
import { mkdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import type { DatabaseSync } from 'node:sqlite';
import { conflict, notFound, unprocessable } from '../errors.ts';
import type { EventHub } from '../events.ts';
import { findSecret } from '../people/secrets.ts';
import type { KnowledgeSearch } from './search.ts';
import { looksLikeInstruction } from './shelf.ts';
import { sourcesState, sourceText, verifySources, type Source } from './sources.ts';
import { blockToHtml, blockToMarkdown, escapeHtml, exportName } from '../../shared/wiki-format.ts';

// The project wiki on the Shelf (專案百科). A page is a list of blocks. Every block has its own
// versions, author and sources; the page's own versions record its title, its block order and which
// version of each block it showed, so that any page version can be put back together. Members never
// overwrite what a person wrote: such a change becomes a proposal the user settles in a three-way
// view.

export const MAX_BLOCK = 4000;
const MEMBER_BLOCKS_PER_HOUR = 20;
const EDITING_MS = 20_000;
export const BLOCK_KINDS = ['text', 'heading', 'list', 'table', 'embed'] as const;
export type BlockKind = (typeof BLOCK_KINDS)[number];

export interface BlockContent {
  kind: BlockKind;
  content: string;
  sources: Source[];
}

interface PageBody {
  titleZh: string;
  titleEn: string;
  topicId: string | null;
  blockIds: string[];
  /** The version of each block this page version shows. */
  blockVersions: Record<string, number>;
}

interface PageRow {
  id: string;
  project_id: string;
  position: number;
  version: number;
  author_kind: string;
  author_id: string;
  created_at: string;
  removed_at: string | null;
}

interface BlockRow {
  id: string;
  page_id: string;
  version: number;
  last_author_kind: string;
  last_author_id: string;
  created_by_kind: string;
  sources_state: 'ok' | 'changed' | 'missing' | 'none';
  created_at: string;
  removed_at: string | null;
}

export interface Author {
  kind: 'user' | 'member';
  id: string;
}

export interface WikiOptions {
  db: DatabaseSync;
  events: EventHub;
  search: KnowledgeSearch;
  projectExists(projectId: string): boolean;
  projectFolder(projectId: string): string | undefined;
  /** Where LUDYN keeps a file that is named as in the project (sources.ts). */
  keptFile?(projectId: string, file: string): string | undefined;
  member(memberId: string): { id: string; name: string; project_id: string } | undefined;
  commonGround(projectId: string): Array<{ entryId: string }>;
  assignQuest(memberId: string, title: string, text: string): { id: string };
  dropInDrawer(memberId: string, text: string): { id: string };
  /** Whether a round-table turn exists (a "roundtable" source). */
  /** A napkin an embed block points to (napkin:<id>). */
  napkin?(napkinId: string): { projectId: string; title: string; picture: string | null; removed: boolean } | undefined;
  roundTableTurn?(ref: string): boolean;
  now?: () => number;
}

const USER: Author = { kind: 'user', id: '' };
const id = (prefix: string) => `${prefix}_${randomBytes(8).toString('hex')}`;

export class Wiki {
  #o: WikiOptions;
  #db: DatabaseSync;
  /** Blocks someone is typing in, until when. */
  #editing = new Map<string, number>();

  constructor(options: WikiOptions) {
    this.#o = options;
    this.#db = options.db;
  }

  #now(): string {
    return new Date(this.#o.now ? this.#o.now() : Date.now()).toISOString();
  }

  #announce(projectId: string): void {
    this.#o.events.publish('shelf.changed', projectId, { projectId });
  }

  #page(pageId: string): PageRow {
    const row = this.#db.prepare('SELECT * FROM wiki_pages WHERE id = ? AND removed_at IS NULL').get(pageId) as PageRow | undefined;
    if (!row) throw notFound('page_not_found', 'No such wiki page.');
    return row;
  }

  #block(blockId: string): BlockRow {
    const row = this.#db.prepare('SELECT * FROM wiki_blocks WHERE id = ?').get(blockId) as BlockRow | undefined;
    if (!row || row.removed_at) throw notFound('block_not_found', 'That block is no longer there.');
    return row;
  }

  #pageBody(pageId: string, version: number): PageBody {
    const row = this.#db.prepare("SELECT body FROM revisions WHERE entity = 'wiki_page' AND entity_id = ? AND version = ?").get(pageId, version) as { body: string } | undefined;
    if (!row) throw notFound('version_not_found', 'No such page version.');
    return JSON.parse(row.body) as PageBody;
  }

  /** A block's words now and its page; null when either is gone. */
  blockNow(blockId: string): { pageId: string; text: string } | null {
    const row = this.#db.prepare('SELECT b.page_id, b.version FROM wiki_blocks b JOIN wiki_pages p ON p.id = b.page_id WHERE b.id = ? AND b.removed_at IS NULL AND p.removed_at IS NULL').get(blockId) as { page_id: string; version: number } | undefined;
    return row ? { pageId: row.page_id, text: this.blockContent(blockId, row.version).content } : null;
  }

  blockContent(blockId: string, version: number): BlockContent {
    const row = this.#db.prepare("SELECT body FROM revisions WHERE entity = 'wiki_block' AND entity_id = ? AND version = ?").get(blockId, version) as { body: string } | undefined;
    if (!row) throw notFound('version_not_found', 'No such block version.');
    return JSON.parse(row.body) as BlockContent;
  }

  #revise(entity: 'wiki_block' | 'wiki_page', entityId: string, version: number, body: unknown, author: Author, reason = ''): void {
    this.#db
      .prepare('INSERT INTO revisions (entity, entity_id, version, author_kind, author_id, body, reason, at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)')
      .run(entity, entityId, version, author.kind, author.id, JSON.stringify(body), reason, this.#now());
  }

  /** A new page version: the page as it is now (title, order, which block versions). */
  #pageVersion(pageId: string, author: Author, changes: Partial<Pick<PageBody, 'titleZh' | 'titleEn' | 'topicId' | 'blockIds'>>, reason = ''): number {
    const row = this.#page(pageId);
    const before = this.#pageBody(pageId, row.version);
    const blockIds = changes.blockIds ?? before.blockIds;
    const blockVersions: Record<string, number> = {};
    for (const blockId of blockIds) {
      const block = this.#db.prepare('SELECT version FROM wiki_blocks WHERE id = ?').get(blockId) as { version: number } | undefined;
      if (block) blockVersions[blockId] = block.version;
    }
    const version = row.version + 1;
    this.#revise('wiki_page', pageId, version, { ...before, ...changes, blockIds, blockVersions }, author, reason);
    this.#db.prepare('UPDATE wiki_pages SET version = ? WHERE id = ?').run(version, pageId);
    return version;
  }

  #index(projectId: string, blockId: string, content: BlockContent): void {
    this.#o.search.index('wiki_block', blockId, projectId, content.content);
  }

  /** Puts a block back into search as it is now (a project's archive brought back). */
  indexAgain(blockId: string): void {
    const row = this.#db.prepare('SELECT b.version, p.project_id FROM wiki_blocks b JOIN wiki_pages p ON p.id = b.page_id WHERE b.id = ?').get(blockId) as { version: number; project_id: string } | undefined;
    if (row) this.#index(row.project_id, blockId, this.blockContent(blockId, row.version));
  }

  #checkText(text: string): void {
    if ([...text].length > MAX_BLOCK) throw unprocessable('text_too_long', `A block can be at most ${MAX_BLOCK} characters.`);
    const kind = findSecret(text);
    if (kind) throw unprocessable('looks_like_secret', `Not kept: part of it is shaped like a credential (${kind}).`);
  }

  /** An embed block that points to a napkin points to one of this project's, still there. */
  #checkEmbed(projectId: string, kind: BlockKind, content: string): void {
    if (kind !== 'embed' || !content.startsWith('napkin:')) return;
    const napkin = this.#o.napkin?.(content.slice('napkin:'.length));
    if (!napkin || napkin.projectId !== projectId || napkin.removed) throw notFound('not_found', 'Nothing on the Shelf has that ref.');
  }

  /** What a member reads for an embedded napkin: its name and picture, never its scene (as look_at_napkin). */
  #embedded(kind: BlockKind, content: string): Record<string, unknown> {
    if (kind !== 'embed' || !content.startsWith('napkin:')) return {};
    const napkin = this.#o.napkin?.(content.slice('napkin:'.length));
    return { napkin: !napkin || napkin.removed ? { gone: true } : { title: napkin.title, picture: napkin.picture } };
  }

  #kind(raw: unknown, fallback: BlockKind = 'text'): BlockKind {
    if (raw === undefined) return fallback;
    const kind = String(raw) as BlockKind;
    if (!BLOCK_KINDS.includes(kind)) throw unprocessable('invalid_kind', `A block kind is one of ${BLOCK_KINDS.join(', ')}.`);
    return kind;
  }

  #sources(projectId: string, raw: unknown, required: boolean) {
    return verifySources({ folder: this.#o.projectFolder(projectId), kept: (file) => this.#o.keptFile?.(projectId, file), commonGround: () => this.#o.commonGround(projectId), ...(this.#o.roundTableTurn ? { roundTableTurn: this.#o.roundTableTurn } : {}) }, raw, required, 'A block a member writes');
  }

  #stateOf(projectId: string, sources: Source[]): BlockRow['sources_state'] {
    return sources.length === 0 ? 'none' : sourcesState(this.#o.projectFolder(projectId), sources, (file) => this.#o.keptFile?.(projectId, file));
  }

  // ---- pages -------------------------------------------------------------------------------------

  createPage(projectId: string, input: Record<string, unknown>, author: Author = USER): string {
    if (!this.#o.projectExists(projectId)) throw notFound('project_not_found', 'No such project.');
    const titleZh = String(input['title_zh'] ?? input['titleZh'] ?? '').trim();
    const titleEn = String(input['title_en'] ?? input['titleEn'] ?? '').trim();
    if ((titleZh === '' && titleEn === '') || [...titleZh].length > 80 || [...titleEn].length > 80) throw unprocessable('invalid_title', 'A page needs a title of at most 80 characters.');
    this.#checkText(`${titleZh}\n${titleEn}`);
    const pageId = id('wpg');
    const last = this.#db.prepare('SELECT MAX(position) AS p FROM wiki_pages WHERE project_id = ?').get(projectId) as { p: number | null };
    this.#db.prepare('INSERT INTO wiki_pages (id, project_id, position, version, author_kind, author_id, created_at) VALUES (?, ?, ?, 1, ?, ?, ?)').run(pageId, projectId, (last.p ?? 0) + 1, author.kind, author.id, this.#now());
    const topicId = typeof input['topic_id'] === 'string' ? input['topic_id'] : typeof input['topicId'] === 'string' ? input['topicId'] : null;
    this.#revise('wiki_page', pageId, 1, { titleZh, titleEn, topicId, blockIds: [], blockVersions: {} } satisfies PageBody, author);
    this.#announce(projectId);
    return pageId;
  }

  renamePage(pageId: string, input: Record<string, unknown>): void {
    const row = this.#page(pageId);
    const before = this.#pageBody(pageId, row.version);
    const titleZh = input['titleZh'] !== undefined ? String(input['titleZh']).trim() : before.titleZh;
    const titleEn = input['titleEn'] !== undefined ? String(input['titleEn']).trim() : before.titleEn;
    if (titleZh === '' && titleEn === '') throw unprocessable('invalid_title', 'A page needs a title.');
    const topicId = input['topicId'] !== undefined ? (input['topicId'] ? String(input['topicId']) : null) : before.topicId;
    this.#pageVersion(pageId, USER, { titleZh, titleEn, topicId });
    this.#announce(row.project_id);
  }

  removePage(pageId: string): void {
    const row = this.#page(pageId);
    this.#db.prepare('UPDATE wiki_pages SET removed_at = ? WHERE id = ?').run(this.#now(), pageId);
    for (const block of this.#db.prepare('SELECT id FROM wiki_blocks WHERE page_id = ?').all(pageId) as Array<{ id: string }>) this.#o.search.remove('wiki_block', block.id);
    this.#announce(row.project_id);
  }

  pages(projectId: string) {
    const rows = this.#db.prepare('SELECT * FROM wiki_pages WHERE project_id = ? AND removed_at IS NULL ORDER BY position').all(projectId) as unknown as PageRow[];
    return rows.map((row) => {
      const body = this.#pageBody(row.id, row.version);
      const blocks = body.blockIds.map((blockId) => this.#db.prepare('SELECT sources_state FROM wiki_blocks WHERE id = ?').get(blockId) as { sources_state: string } | undefined).filter(Boolean);
      return {
        id: row.id,
        titleZh: body.titleZh,
        titleEn: body.titleEn,
        topicId: body.topicId,
        version: row.version,
        blocks: blocks.length,
        sourcesChanged: blocks.filter((block) => block!.sources_state === 'changed' || block!.sources_state === 'missing').length,
        proposals: this.#openProposals(row.id).length,
      };
    });
  }

  page(pageId: string) {
    const row = this.#page(pageId);
    const body = this.#pageBody(pageId, row.version);
    const proposals = this.#openProposals(pageId);
    const blocks = body.blockIds.map((blockId) => {
      const block = this.#db.prepare('SELECT * FROM wiki_blocks WHERE id = ?').get(blockId) as unknown as BlockRow;
      const content = this.blockContent(blockId, block.version);
      const state = this.#stateOf(row.project_id, content.sources);
      if (state !== block.sources_state) this.#db.prepare('UPDATE wiki_blocks SET sources_state = ? WHERE id = ?').run(state, blockId);
      return {
        id: blockId,
        version: block.version,
        ...content,
        sourcesState: state,
        lastAuthorKind: block.last_author_kind,
        lastAuthorName: block.last_author_kind === 'member' ? (this.#o.member(block.last_author_id)?.name ?? '') : '',
        addedByMember: block.created_by_kind === 'member',
        proposals: proposals.filter((proposal) => proposal.entityId === blockId).map((proposal) => proposal.id),
      };
    });
    return {
      id: pageId,
      projectId: row.project_id,
      version: row.version,
      titleZh: body.titleZh,
      titleEn: body.titleEn,
      topicId: body.topicId,
      blocks,
      sourcesChanged: blocks.filter((block) => block.sourcesState === 'changed' || block.sourcesState === 'missing').length,
      // Proposals that add nothing to an existing block (a removal) are listed with the page too.
      proposals: proposals.map((proposal) => ({ id: proposal.id, blockId: proposal.entityId, kind: proposal.kind })),
    };
  }

  // ---- blocks: the user ----------------------------------------------------------------------------

  async addBlock(pageId: string, input: Record<string, unknown>, author: Author = USER): Promise<string> {
    const row = this.#page(pageId);
    const kind = this.#kind(input['kind']);
    const content = String(input['content'] ?? '');
    this.#checkText(content);
    this.#checkEmbed(row.project_id, kind, content);
    const sources = await this.#sources(row.project_id, input['sources'], author.kind === 'member');
    if (author.kind === 'member') this.#rateCheck(author.id);
    const blockId = id('wbk');
    this.#db
      .prepare('INSERT INTO wiki_blocks (id, page_id, version, last_author_kind, last_author_id, created_by_kind, sources_state, created_at) VALUES (?, ?, 1, ?, ?, ?, ?, ?)')
      .run(blockId, pageId, author.kind, author.id, author.kind, this.#stateOf(row.project_id, sources), this.#now());
    const block: BlockContent = { kind, content, sources };
    this.#revise('wiki_block', blockId, 1, block, author, String(input['why'] ?? ''));
    const body = this.#pageBody(pageId, row.version);
    const after = typeof input['after'] === 'string' ? body.blockIds.indexOf(input['after']) : -1;
    const blockIds = [...body.blockIds];
    blockIds.splice(after >= 0 ? after + 1 : blockIds.length, 0, blockId);
    this.#pageVersion(pageId, author, { blockIds });
    this.#index(row.project_id, blockId, block);
    this.#announce(row.project_id);
    return blockId;
  }

  /** The user's own edit. The base version guards against a member's change made meanwhile. */
  async editBlock(blockId: string, input: Record<string, unknown>): Promise<void> {
    const block = this.#block(blockId);
    const page = this.#page(block.page_id);
    const base = Number(input['baseVersion'] ?? block.version);
    if (base !== block.version) throw conflict('version_changed', `The block changed meanwhile (now version ${block.version}).`);
    const current = this.blockContent(blockId, block.version);
    const content = input['content'] !== undefined ? String(input['content']) : current.content;
    this.#checkText(content);
    const kind = this.#kind(input['kind'], current.kind);
    this.#checkEmbed(page.project_id, kind, content);
    const sources = input['sources'] !== undefined ? await this.#sources(page.project_id, input['sources'], false) : current.sources;
    this.#setBlock(page, block, { kind, content, sources }, USER, String(input['reason'] ?? ''));
  }

  #setBlock(page: PageRow, block: BlockRow, content: BlockContent, author: Author, reason = ''): void {
    const version = block.version + 1;
    this.#revise('wiki_block', block.id, version, content, author, reason);
    this.#db
      .prepare('UPDATE wiki_blocks SET version = ?, last_author_kind = ?, last_author_id = ?, sources_state = ? WHERE id = ?')
      .run(version, author.kind, author.id, this.#stateOf(page.project_id, content.sources), block.id);
    this.#pageVersion(page.id, author, {});
    this.#index(page.project_id, block.id, content);
    this.#announce(page.project_id);
  }

  moveBlock(blockId: string, direction: unknown): void {
    const block = this.#block(blockId);
    const page = this.#page(block.page_id);
    const blockIds = [...this.#pageBody(page.id, page.version).blockIds];
    const at = blockIds.indexOf(blockId);
    const to = direction === 'up' ? at - 1 : direction === 'down' ? at + 1 : -1;
    if (at < 0 || to < 0 || to >= blockIds.length) return;
    [blockIds[at], blockIds[to]] = [blockIds[to]!, blockIds[at]!];
    this.#pageVersion(page.id, USER, { blockIds });
    this.#announce(page.project_id);
  }

  removeBlock(blockId: string, author: Author = USER): void {
    const block = this.#block(blockId);
    const page = this.#page(block.page_id);
    const blockIds = this.#pageBody(page.id, page.version).blockIds.filter((candidate) => candidate !== blockId);
    this.#db.prepare('UPDATE wiki_blocks SET removed_at = ? WHERE id = ?').run(this.#now(), blockId);
    this.#pageVersion(page.id, author, { blockIds });
    this.#o.search.remove('wiki_block', blockId);
    this.#announce(page.project_id);
  }

  restoreBlock(blockId: string, versionInput: unknown): void {
    const block = this.#block(blockId);
    const page = this.#page(block.page_id);
    const version = Number(versionInput);
    const content = this.blockContent(blockId, version);
    this.#setBlock(page, block, content, USER, `restore v${version}`);
  }

  // ---- history ----------------------------------------------------------------------

  blockHistory(blockId: string) {
    const rows = this.#db.prepare("SELECT version, author_kind, author_id, reason, at, body FROM revisions WHERE entity = 'wiki_block' AND entity_id = ? ORDER BY version").all(blockId) as Array<{ version: number; author_kind: string; author_id: string; reason: string; at: string; body: string }>;
    return rows.map((row) => ({ version: row.version, authorKind: row.author_kind, authorName: this.#o.member(row.author_id)?.name ?? '', reason: row.reason, at: row.at, ...(JSON.parse(row.body) as BlockContent) }));
  }

  timeline(pageId: string) {
    this.#page(pageId);
    const rows = this.#db.prepare("SELECT version, author_kind, author_id, reason, at FROM revisions WHERE entity = 'wiki_page' AND entity_id = ? ORDER BY version").all(pageId) as Array<{ version: number; author_kind: string; author_id: string; reason: string; at: string }>;
    return rows.map((row) => ({ version: row.version, authorKind: row.author_kind, authorName: this.#o.member(row.author_id)?.name ?? '', reason: row.reason, at: row.at }));
  }

  /** The whole page as it was at one of its versions. */
  pageAt(pageId: string, versionInput: unknown) {
    const body = this.#pageBody(pageId, Number(versionInput));
    return {
      version: Number(versionInput),
      titleZh: body.titleZh,
      titleEn: body.titleEn,
      blocks: body.blockIds.map((blockId) => ({ id: blockId, version: body.blockVersions[blockId] ?? 1, ...this.blockContent(blockId, body.blockVersions[blockId] ?? 1) })),
    };
  }

  /** Puts the page back as it was at a version; that is a new version too. */
  restorePage(pageId: string, versionInput: unknown): void {
    const row = this.#page(pageId);
    const target = this.#pageBody(pageId, Number(versionInput));
    for (const blockId of target.blockIds) {
      const block = this.#db.prepare('SELECT * FROM wiki_blocks WHERE id = ?').get(blockId) as unknown as BlockRow;
      if (block.removed_at) this.#db.prepare('UPDATE wiki_blocks SET removed_at = NULL WHERE id = ?').run(blockId);
      const wanted = this.blockContent(blockId, target.blockVersions[blockId] ?? 1);
      const now = this.blockContent(blockId, block.version);
      if (JSON.stringify(wanted) !== JSON.stringify(now)) {
        const version = block.version + 1;
        this.#revise('wiki_block', blockId, version, wanted, USER, `restore page v${versionInput}`);
        this.#db.prepare("UPDATE wiki_blocks SET version = ?, last_author_kind = 'user', last_author_id = '', sources_state = ? WHERE id = ?").run(version, this.#stateOf(row.project_id, wanted.sources), blockId);
      }
      this.#index(row.project_id, blockId, wanted);
    }
    const current = this.#pageBody(pageId, row.version);
    for (const blockId of current.blockIds.filter((candidate) => !target.blockIds.includes(candidate))) {
      this.#db.prepare('UPDATE wiki_blocks SET removed_at = ? WHERE id = ?').run(this.#now(), blockId);
      this.#o.search.remove('wiki_block', blockId);
    }
    this.#pageVersion(pageId, USER, { titleZh: target.titleZh, titleEn: target.titleEn, topicId: target.topicId, blockIds: target.blockIds }, `restore page v${versionInput}`);
    this.#announce(row.project_id);
  }

  // ---- "someone is typing here" ------------------------------------------------------------

  editing(blockId: string): void {
    this.#block(blockId);
    this.#editing.set(blockId, Date.now() + EDITING_MS);
  }

  stoppedEditing(blockId: string): void {
    this.#editing.delete(blockId);
  }

  #isBeingEdited(blockId: string): boolean {
    const until = this.#editing.get(blockId);
    return until !== undefined && until > Date.now();
  }

  // ---- members (tool amend_on_shelf) ---------------------------------------

  #rateCheck(memberId: string): void {
    const since = new Date(Date.parse(this.#now()) - 3_600_000).toISOString();
    const written = (this.#db.prepare("SELECT COUNT(*) AS n FROM revisions WHERE entity = 'wiki_block' AND author_kind = 'member' AND author_id = ? AND at > ?").get(memberId, since) as { n: number }).n;
    const proposed = (this.#db.prepare("SELECT COUNT(*) AS n FROM proposals WHERE entity = 'wiki_block' AND author_id = ? AND created_at > ?").get(memberId, since) as { n: number }).n;
    if (written + proposed >= MEMBER_BLOCKS_PER_HOUR) throw unprocessable('too_many_changes', `At most ${MEMBER_BLOCKS_PER_HOUR} wiki blocks an hour; try again later.`);
  }

  /**
   * A member's change to the wiki. In force when the block was last written by a member, the
   * version matches and nobody is typing in it; otherwise a proposal. Adding is always in force.
   */
  async amend(memberId: string, ref: string, input: Record<string, unknown>): Promise<Record<string, unknown>> {
    const member = this.#o.member(memberId);
    if (!member) throw notFound('member_not_found', 'No such member.');
    const change = (input['change'] ?? {}) as Record<string, unknown>;
    const why = String(input['why'] ?? '').slice(0, 500);
    const author: Author = { kind: 'member', id: memberId };
    if (ref === 'wiki') {
      const pageId = this.createPage(member.project_id, (change['new_page'] ?? change) as Record<string, unknown>, author);
      return { result: 'in_force', ref: `wiki-page:${pageId}`, version: 1, note: 'The page is marked as added by a member.' };
    }
    if (ref.startsWith('wiki-page:')) {
      const page = this.#page(ref.slice(10));
      if (page.project_id !== member.project_id) throw notFound('not_found', 'Nothing on the Shelf has that ref.');
      const add = (change['add_block'] ?? change) as Record<string, unknown>;
      const blockId = await this.addBlock(page.id, { ...add, sources: input['sources'], why }, author);
      return { result: 'in_force', ref: `wiki-block:${blockId}`, version: 1, note: 'The block is marked as added by a member.' };
    }
    if (!ref.startsWith('wiki-block:')) throw unprocessable('invalid_ref', 'ref is "wiki", "wiki-page:<id>" or "wiki-block:<id>" (or a system map).');
    const blockId = ref.slice(11);
    const block = this.#db.prepare('SELECT * FROM wiki_blocks WHERE id = ?').get(blockId) as BlockRow | undefined;
    if (!block || block.removed_at) throw notFound('block_gone', 'That block is no longer there.');
    const page = this.#page(block.page_id);
    if (page.project_id !== member.project_id) throw notFound('not_found', 'Nothing on the Shelf has that ref.');
    if (input['base_version'] === undefined) throw unprocessable('base_version_needed', 'base_version is needed: the version you read.');
    const base = Number(input['base_version']);
    this.#rateCheck(memberId);
    if (change['remove'] === true) {
      const proposalId = this.#propose(page, blockId, base, { remove: true }, why, memberId);
      return { result: 'proposed', proposal: proposalId, note: 'Removing a block is always the user’s call.' };
    }
    const current = this.blockContent(blockId, block.version);
    const content = String(change['content'] ?? current.content);
    this.#checkText(content);
    const sources = await this.#sources(page.project_id, input['sources'], true);
    const next: BlockContent = { kind: this.#kind(change['kind'], current.kind), content, sources };
    this.#checkEmbed(page.project_id, next.kind, content);
    const reasons: string[] = [];
    if (block.last_author_kind === 'user') reasons.push('a person wrote this block last');
    if (base !== block.version) reasons.push(`the block is now version ${block.version}, not ${base}`);
    if (this.#isBeingEdited(blockId)) reasons.push('the user is editing this block right now');
    if (looksLikeInstruction(content)) reasons.push('it reads like an instruction to an AI, so the user looks first');
    if (reasons.length > 0) {
      const proposalId = this.#propose(page, blockId, base, next, why, memberId);
      return { result: 'proposed', proposal: proposalId, because: reasons, current: { version: block.version, ...current } };
    }
    this.#setBlock(page, block, next, author, why);
    return { result: 'in_force', ref, version: block.version + 1 };
  }

  /** raise_doubt on a block: shown with the block and on My Desk like a proposal; it changes nothing. */
  async doubt(memberId: string, ref: string, input: Record<string, unknown>): Promise<{ proposal: string }> {
    const member = this.#o.member(memberId);
    const block = this.#block(ref.replace(/^wiki-block:/, ''));
    const page = this.#page(block.page_id);
    if (!member || page.project_id !== member.project_id) throw notFound('not_found', 'Nothing on the Shelf has that ref.');
    const reason = String(input['reason'] ?? '').trim();
    if (reason === '' || [...reason].length > 500) throw unprocessable('invalid_reason', 'A reason of 1 to 500 characters is needed.');
    const sources = await this.#sources(page.project_id, input['sources'], false);
    return { proposal: this.#propose(page, block.id, block.version, { doubt: true, reason, sources }, reason, memberId) };
  }

  // ---- proposals ---------------------------------------------------------------

  #propose(page: PageRow, blockId: string, base: number, ops: unknown, why: string, memberId: string): string {
    const proposalId = id('prp');
    this.#db
      .prepare("INSERT INTO proposals (id, project_id, entity, entity_id, base_version, ops, rationale, author_id, state, created_at) VALUES (?, ?, 'wiki_block', ?, ?, ?, ?, ?, 'open', ?)")
      .run(proposalId, page.project_id, blockId, base, JSON.stringify(ops), why, memberId, this.#now());
    this.#o.events.publish('desk.changed', proposalId, {});
    this.#announce(page.project_id);
    return proposalId;
  }

  /**
   * A member's change written straight into the GDD folder (百科照它原本的提案流程): each changed or removed paragraph a proposal
   * on its block, on the version now, waiting on My Desk like one from amend_on_shelf; nothing is in force until the
   * user settles it. The block's sources stay as they are on a changed one. Their ids.
   */
  proposeFromGdd(memberId: string, ops: Array<{ blockId: string; remove: true } | { blockId: string; kind: string; content: string }>, why: string): string[] {
    const ids: string[] = [];
    for (const op of ops) {
      const block = this.#block(op.blockId);
      const page = this.#page(block.page_id);
      if ('remove' in op) {
        ids.push(this.#propose(page, block.id, block.version, { remove: true }, why, memberId));
        continue;
      }
      this.#checkText(op.content);
      const current = this.blockContent(block.id, block.version);
      ids.push(this.#propose(page, block.id, block.version, { kind: this.#kind(op.kind, current.kind), content: op.content, sources: current.sources } satisfies BlockContent, why, memberId));
    }
    return ids;
  }

  /** The proposal still waits for the user. */
  proposalOpen(proposalId: string): boolean {
    const row = this.#db.prepare("SELECT state FROM proposals WHERE id = ? AND entity = 'wiki_block'").get(proposalId) as { state: string } | undefined;
    return row?.state === 'open';
  }

  #openProposals(pageId: string): Array<{ id: string; entityId: string; kind: 'edit' | 'remove' | 'doubt' }> {
    const rows = this.#db
      .prepare("SELECT p.id, p.entity_id, p.ops FROM proposals p JOIN wiki_blocks b ON b.id = p.entity_id WHERE p.entity = 'wiki_block' AND p.state = 'open' AND b.page_id = ? ORDER BY p.created_at")
      .all(pageId) as Array<{ id: string; entity_id: string; ops: string }>;
    return rows.map((row) => {
      const ops = JSON.parse(row.ops) as { remove?: boolean; doubt?: boolean };
      return { id: row.id, entityId: row.entity_id, kind: ops.doubt ? 'doubt' : ops.remove ? 'remove' : 'edit' };
    });
  }

  /** The three-way view: the text the member read, the text now, the member's text. */
  proposal(proposalId: string) {
    const row = this.#db.prepare("SELECT * FROM proposals WHERE id = ? AND entity = 'wiki_block'").get(proposalId) as { id: string; project_id: string; entity_id: string; base_version: number; ops: string; rationale: string; author_id: string; state: string; created_at: string } | undefined;
    if (!row) throw notFound('proposal_not_found', 'No such proposal.');
    const block = this.#db.prepare('SELECT * FROM wiki_blocks WHERE id = ?').get(row.entity_id) as unknown as BlockRow;
    const ops = JSON.parse(row.ops) as BlockContent & { remove?: boolean; doubt?: boolean; reason?: string };
    const safeContent = (version: number) => {
      try {
        return this.blockContent(row.entity_id, version);
      } catch {
        return null;
      }
    };
    return {
      id: row.id,
      state: row.state,
      pageId: block.page_id,
      blockId: row.entity_id,
      memberName: this.#o.member(row.author_id)?.name ?? '',
      why: row.rationale,
      at: row.created_at,
      remove: ops.remove === true,
      doubt: ops.doubt ? { reason: ops.reason ?? '', sources: ops.sources ?? [] } : null,
      base: { version: row.base_version, ...(safeContent(row.base_version) ?? { kind: 'text', content: '', sources: [] }) },
      current: block.removed_at ? null : { version: block.version, ...this.blockContent(row.entity_id, block.version) },
      proposed: ops.remove || ops.doubt ? null : { kind: ops.kind, content: ops.content, sources: ops.sources },
    };
  }

  /** keep: the block stays; theirs: the member's text; merge: what the user wrote (author: user). */
  async settle(proposalId: string, input: Record<string, unknown>): Promise<void> {
    const view = this.proposal(proposalId);
    if (view.state !== 'open') throw conflict('proposal_settled', 'This proposal was already settled.');
    const choice = String(input['choice'] ?? '');
    const block = this.#db.prepare('SELECT * FROM wiki_blocks WHERE id = ?').get(view.blockId) as unknown as BlockRow;
    const page = this.#page(block.page_id);
    if (choice === 'theirs' && view.doubt) throw unprocessable('invalid_choice', 'A doubt has no text of its own: keep the block, or change it yourself (merge).');
    if (choice === 'theirs') {
      if (view.remove) this.removeBlock(view.blockId, USER);
      else if (!block.removed_at) this.#setBlock(page, block, view.proposed as BlockContent, { kind: 'member', id: (this.#db.prepare('SELECT author_id FROM proposals WHERE id = ?').get(proposalId) as { author_id: string }).author_id }, `proposal ${proposalId} accepted`);
    } else if (choice === 'merge') {
      if (block.removed_at) throw notFound('block_gone', 'That block is no longer there.');
      const content = String(input['content'] ?? '');
      this.#checkText(content);
      const sources = input['sources'] !== undefined ? await this.#sources(page.project_id, input['sources'], false) : (view.proposed?.sources ?? view.current?.sources ?? []);
      this.#setBlock(page, block, { kind: view.current?.kind ?? 'text', content, sources }, USER, `merged with proposal ${proposalId}`);
    } else if (choice !== 'keep') {
      throw unprocessable('invalid_choice', 'choice is keep, theirs or merge.');
    }
    this.#db.prepare('UPDATE proposals SET state = ? WHERE id = ?').run(choice === 'keep' ? 'declined' : 'applied', proposalId);
    this.#o.events.publish('desk.changed', proposalId, {});
    this.#announce(page.project_id);
  }

  /** My Desk: one line per project with open wiki proposals. */
  deskLines(): Array<{ projectId: string; count: number; proposalId: string; pageId: string }> {
    const rows = this.#db
      .prepare("SELECT p.project_id, COUNT(*) AS n, MIN(p.id) AS first FROM proposals p WHERE p.entity = 'wiki_block' AND p.state = 'open' GROUP BY p.project_id")
      .all() as Array<{ project_id: string; n: number; first: string }>;
    return rows.map((row) => {
      const block = this.#db.prepare('SELECT b.page_id FROM proposals p JOIN wiki_blocks b ON b.id = p.entity_id WHERE p.id = ?').get(row.first) as { page_id: string } | undefined;
      return { projectId: row.project_id, count: row.n, proposalId: row.first, pageId: block?.page_id ?? '' };
    });
  }

  // ---- sources that changed ---------------------------------------------------

  /** Re-checks every block with file sources in a project; true when something changed. */
  recheck(projectId: string): boolean {
    const rows = this.#db
      .prepare("SELECT b.* FROM wiki_blocks b JOIN wiki_pages p ON p.id = b.page_id WHERE p.project_id = ? AND p.removed_at IS NULL AND b.removed_at IS NULL AND b.sources_state <> 'none'")
      .all(projectId) as unknown as BlockRow[];
    let changed = false;
    for (const block of rows) {
      const state = this.#stateOf(projectId, this.blockContent(block.id, block.version).sources);
      if (state !== block.sources_state) {
        this.#db.prepare('UPDATE wiki_blocks SET sources_state = ? WHERE id = ?').run(state, block.id);
        changed = true;
      }
    }
    if (changed) this.#announce(projectId);
    return changed;
  }

  /** Projects whose wiki quotes files: the ones worth watching for a new HEAD. */
  projectsQuotingFiles(): string[] {
    return (this.#db.prepare("SELECT DISTINCT p.project_id FROM wiki_blocks b JOIN wiki_pages p ON p.id = b.page_id WHERE b.removed_at IS NULL AND p.removed_at IS NULL AND b.sources_state <> 'none'").all() as Array<{ project_id: string }>).map((row) => row.project_id);
  }

  /** "Ask a member to check again": a quest or a drawer note listing the changed blocks. */
  askToRecheck(pageId: string, input: Record<string, unknown>): { questId?: string; noteId?: string } {
    const page = this.page(pageId);
    const memberId = String(input['memberId'] ?? '');
    const member = this.#o.member(memberId);
    if (!member || member.project_id !== page.projectId) throw unprocessable('invalid_member', 'Pick a member of this project.');
    const changed = page.blocks.filter((block) => block.sourcesState === 'changed' || block.sourcesState === 'missing');
    if (changed.length === 0) throw unprocessable('nothing_changed', 'No block on this page has a changed source.');
    const title = `Check the wiki page “${page.titleZh || page.titleEn}” again`;
    const text = [
      `The sources of ${changed.length} block(s) on this wiki page changed. Read each block and its sources again; if the block is no longer right, change it with amend_on_shelf (with the new sources), or raise_doubt.`,
      ...changed.map((block) => `- wiki-block:${block.id} (version ${block.version}, ${block.sourcesState}): ${block.content.slice(0, 120)} — ${block.sources.map(sourceText).join('; ')}`),
    ].join('\n');
    return input['to'] === 'drawer' ? { noteId: this.#o.dropInDrawer(memberId, `${title}\n${text}`).id } : { questId: this.#o.assignQuest(memberId, title, text).id };
  }

  /** For ask_shelf: blocks that match, as results. */
  async findBlocks(projectId: string, question: string, alsoPhrasedAs: string[], limit: number) {
    return (await this.#o.search.searchHybrid(projectId, question, { entity: 'wiki_block', alsoPhrasedAs, limit }))
      .map((hit) => this.#db.prepare('SELECT b.*, p.project_id FROM wiki_blocks b JOIN wiki_pages p ON p.id = b.page_id WHERE b.id = ? AND b.removed_at IS NULL AND p.removed_at IS NULL').get(hit.entityId) as (BlockRow & { project_id: string }) | undefined)
      .filter((row): row is BlockRow & { project_id: string } => !!row)
      .map((row) => {
        const content = this.blockContent(row.id, row.version);
        return {
          ref: `wiki-block:${row.id}`,
          kind: 'wiki-block',
          trust: row.last_author_kind === 'user' ? 'written by a person' : 'written by a member',
          text: content.content.slice(0, 300),
          sources: content.sources.map(sourceText),
          sourcesState: row.sources_state,
          version: row.version,
        };
      });
  }

  /** For pull_from_shelf. */
  pull(projectId: string, ref: string) {
    if (ref.startsWith('wiki-page:')) {
      const page = this.page(ref.slice(10));
      if (page.projectId !== projectId) throw notFound('not_found', 'Nothing on the Shelf has that ref.');
      return { ref, kind: 'wiki-page', ...page, blocks: page.blocks.map((block) => ({ ...block, ...this.#embedded(block.kind, block.content) })) };
    }
    const block = this.#block(ref.slice(11));
    const page = this.#page(block.page_id);
    if (page.project_id !== projectId) throw notFound('not_found', 'Nothing on the Shelf has that ref.');
    const content = this.blockContent(block.id, block.version);
    return { ref, kind: 'wiki-block', blockKind: content.kind, content: content.content, ...this.#embedded(content.kind, content.content), sources: content.sources, pageId: page.id, version: block.version, lastAuthor: block.last_author_kind, sourcesState: block.sources_state };
  }

  /** What members wrote in the wiki, for knowledge activity and the turned-in quest's attachment. */
  activity(projectId: string, memberId = '') {
    const rows = this.#db
      .prepare(
        `SELECT r.entity_id, r.version, r.author_id, r.reason, r.at, r.body, b.page_id FROM revisions r JOIN wiki_blocks b ON b.id = r.entity_id JOIN wiki_pages p ON p.id = b.page_id
         WHERE r.entity = 'wiki_block' AND r.author_kind = 'member' AND p.project_id = ? ${memberId ? 'AND r.author_id = ?' : ''} ORDER BY r.at DESC LIMIT 200`,
      )
      .all(...([projectId, ...(memberId ? [memberId] : [])] as string[])) as Array<{ entity_id: string; version: number; author_id: string; reason: string; at: string; body: string; page_id: string }>;
    return rows.map((row) => ({ kind: 'wiki-block' as const, id: row.entity_id, pageId: row.page_id, version: row.version, memberName: this.#o.member(row.author_id)?.name ?? '', at: row.at, text: (JSON.parse(row.body) as BlockContent).content.slice(0, 200), why: row.reason }));
  }

  /**
   * Export: one file per page and a contents page, as Markdown or HTML, into a folder the user
   * picked. LUDYN never reads the files back.
   */
  exportTo(projectId: string, folder: string, format: 'markdown' | 'html'): { files: number } {
    if (!path.isAbsolute(folder)) throw unprocessable('invalid_folder', 'Pick a folder.');
    mkdirSync(folder, { recursive: true });
    const extension = format === 'html' ? 'html' : 'md';
    const pages = this.pages(projectId).map((summary) => this.page(summary.id));
    const sourcesLine = (block: { sources: Source[]; sourcesState: string }) => (block.sources.length > 0 ? `${format === 'html' ? '' : '> '}${block.sources.map(sourceText).join('; ')}${block.sourcesState === 'changed' ? ' (source changed)' : block.sourcesState === 'missing' ? ' (source missing)' : ''}` : '');
    const html = (title: string, body: string) => `<!doctype html>\n<html lang="zh-Hant"><head><meta charset="utf-8"><title>${escapeHtml(title)}</title></head><body>\n${body}\n</body></html>\n`;
    for (const page of pages) {
      const title = page.titleZh || page.titleEn;
      const text =
        format === 'html'
          ? html(title, [`<h1>${escapeHtml(title)}</h1>`, ...page.blocks.map((block) => `${blockToHtml(block.kind, block.content)}${block.sources.length ? `\n<p class="sources"><small>${escapeHtml(sourcesLine(block))}</small></p>` : ''}`)].join('\n'))
          : [`# ${title}`, '', ...page.blocks.flatMap((block) => [blockToMarkdown(block.kind, block.content), ...(block.sources.length ? ['', sourcesLine(block)] : []), ''])].join('\n');
      writeFileSync(path.join(folder, `${exportName(title, page.id)}.${extension}`), text, 'utf8');
    }
    const contents = pages.map((page) => ({ title: page.titleZh || page.titleEn, file: `${exportName(page.titleZh || page.titleEn, page.id)}.${extension}` }));
    writeFileSync(
      path.join(folder, `index.${extension}`),
      format === 'html' ? html('Wiki', `<ul>${contents.map((item) => `<li><a href="${encodeURI(item.file)}">${escapeHtml(item.title)}</a></li>`).join('')}</ul>`) : contents.map((item) => `- [${item.title}](${encodeURI(item.file)})`).join('\n') + '\n',
      'utf8',
    );
    return { files: pages.length + 1 };
  }

  writtenSince(memberId: string, since: string): number {
    return (this.#db.prepare("SELECT COUNT(*) AS n FROM revisions WHERE entity = 'wiki_block' AND author_kind = 'member' AND author_id = ? AND at >= ?").get(memberId, since) as { n: number }).n;
  }
}
