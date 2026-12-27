import { readFileSync } from 'node:fs';
import path from 'node:path';
import type { DatabaseSync } from 'node:sqlite';
import type { DeskItem, EnginePicture, GateReason, HandKind, HandoverPicture, HandResult, Language, Line, Quest, QuestCost, QuestHolder, QuestWithTrail, Stamp, Via } from '../../shared/api-types.ts';
import { conflict, notFound, unprocessable } from '../errors.ts';
import type { EventHub } from '../events.ts';
import { newId } from '../ids.ts';
import { changesTheGame, type CheckedPicture, checkPictures, PICTURE_STILL, pictureRefusal, pictureRule, storePictures } from './pictures.ts';
import { USER } from '../../shared/user-name.ts';

// Teamwork. One rule carries everything else: a quest is in exactly one pair of hands at a
// time (a member's or the user's), and it only moves by itself along a line the user opened.
// Whatever else happens lands on the user's desk. Every change leaves a stamp.
//
// A service member can hold a quest too, in its own column: it is with the user only when both holder columns are empty
// (#holderOf; never test holder_member_id alone for that). A service member has no terminal: nothing is delivered to
// it, it needs no line because the user presses the next step anyway, and it never uses stamina. What it made always
// comes to the user first.

export const NOTE_LIMIT = 2000;
const TITLE_LIMIT = 120;
/** Accepted quests stay listed this long ("recently accepted"). */
export const RECENT_DAYS = 30;
export const BOSS = 'boss';
/** Whom a hand-over goes to, as the member wrote it: members are told "user"; "boss", the word they learned before, goes on working. */
const handedTo = (to: unknown): string => { const said = typeof to === 'string' ? to.trim() : ''; return said.toLowerCase() === 'user' ? BOSS : said; };

/** Something that waits to go into a member's terminal: a quest, or a line about one (or about nothing). */
interface Delivery {
  sequence: number;
  quest_id: string | null;
  kind: string;
  text: string;
}

interface QuestRow {
  id: string;
  project_id: string;
  title: string;
  about: string;
  origin: Quest['origin'];
  holder_member_id: string | null;
  holder_service_id: string | null;
  parent_id: string | null;
  stamina_ms: number | null;
  stamina_used_ms: number;
  delivered_at: string | null;
  held_since: string;
  created_at: string;
  /** When it was over. Taken in only when `dropped_at` is empty: 「不做了」 fills both. */
  accepted_at: string | null;
  dropped_at: string | null;
  position: number;
}

interface DeskRow {
  id: string;
  kind: DeskItem['kind'];
  project_id: string | null;
  quest_id: string | null;
  member_id: string | null;
  service_id: string | null;
  member_name: string;
  snapshot: string;
  files: string;
  target_member_id: string | null;
  target_service_id: string | null;
  hand_kind: HandKind | null;
  reason: string | null;
  restated: number;
  created_at: string;
  handled_at: string | null;
}

export interface TeamMember {
  id: string;
  project_id: string;
  name: string;
  role_id: string;
}

/** A service member as teamwork sees it: someone of a project who can hold a quest and has no terminal. */
export interface TeamService {
  service: true;
  id: string;
  project_id: string;
  name: string;
  role: string;
}

/** Whoever can hold a quest besides the user. */
type Hands = TeamMember | TeamService;
const isService = (one: Hands): one is TeamService => 'service' in one;

/** SQL: whether a quest (its whole quest's ID) was made to prepare something, each of which has a page waiting for it. */
export const preparingSql = (id: string): string =>
  `(EXISTS (SELECT 1 FROM design_rounds r WHERE r.quest_id = ${id})
    OR EXISTS (SELECT 1 FROM style_book_versions v WHERE v.quest_id = ${id})
    OR EXISTS (SELECT 1 FROM store_drafts d WHERE d.quest_id = ${id}))`;

/** What the member holding a quest is told when the user decides not to do it. */
const DROPPED_WORDS: Record<Language, (id: string, title: string, reason: string) => string> = {
  'zh-TW': (id, title, reason) => `[LUDYN 差事 ${id}「${title}」] ⟦user⟧決定這件不做了，請停下來，不用交。${reason}`,
  en: (id, title, reason) => `[LUDYN quest ${id} "${title}"] ⟦User⟧ decided not to do this one. Stop working on it; there is nothing to hand in. ${reason}`.trim(),
};

/** Why a member can do nothing more with a quest that is over. */
const overText = (quest: { dropped_at: string | null }) => (quest.dropped_at === null ? 'This quest is finished.' : '⟦User⟧ decided not to do this quest. Stop working on it; there is nothing to hand in.');

/** What a member is told about handing a quest to a service member. */
export const SERVICE_STARTS = 'No terminal: after you hand a quest to it, ⟦user⟧ starts it. No line is needed.';

export interface TeamworkOptions {
  db: DatabaseSync;
  events: EventHub;
  member(memberId: string): TeamMember | undefined;
  membersOf(projectId: string): TeamMember[];
  /** Every member whose name is `name`, in any project. */
  membersNamed(name: string): TeamMember[];
  roleTitle(roleId: string): string;
  /** A role that reports to the boss and hands nothing to other members: the producer. */
  onlyReports?(roleId: string): boolean;
  /** Text may be put into this member's terminal right now (StatusTracker.canReceive). */
  canReceive(memberId: string): boolean;
  /** Starts a CLI that has begun nothing again with everything that waits for it; false: it is not one of those. */
  openWith?(memberId: string): boolean;
  /** Puts text into the member's terminal as one message and submits it. */
  deliver(memberId: string, text: string): void;
  /** The stamina a new quest starts with, in milliseconds; null: no limit. */
  defaultStaminaMs(): number | null;
  /**
   * A quest turned in must carry a picture. There is no way to leave this out: every turn-in is checked against the
   * member's project folder, and the copies are kept in the profile folder.
   */
  pictures: {
    profileFolder: string;
    projectFolder(projectId: string): string | undefined;
    /** The language the member replies in, for the refusal. */
    languageOf(memberId: string): Language;
    /** The files the member's CLI said it changed since then. */
    changedSince?(memberId: string, since: string): string[];
  };
  /** The branch of its own a quest is worked on, and what its receiver is told about it. */
  ownBranch?(questId: string, parentId: string | null): { branch: string; folder: string } | undefined;
  branchWords?(questId: string, parentId: string | null, memberId: string): string;
  /** A quest (or a part) was accepted: what lasts "until the quest ends" ends now (window passes). */
  questEnded?(questId: string): void;
  /** What a quest cost so far; empty when nothing was recorded. */
  costsOf?(questId: string): QuestCost[];
  clock?(): number;
}

const parseFiles = (text: string): string[] => {
  try {
    const parsed: unknown = JSON.parse(text);
    return Array.isArray(parsed) ? parsed.filter((item): item is string => typeof item === 'string') : [];
  } catch {
    return [];
  }
};

function cleanFiles(input: unknown): string[] {
  if (input === undefined || input === null) return [];
  if (!Array.isArray(input) || input.some((item) => typeof item !== 'string')) throw unprocessable('invalid_files', 'files must be a list of file paths.');
  return (input as string[]).map((item) => item.trim()).filter((item) => item !== '').slice(0, 50);
}

/** How a turn-in left the desk that a plan goes on with, and why LUDYN stamped a quest itself. */
export const BY_PLAN = 'plan';

/** Why a test in a plan is not turned in like other work. */
const TEST_RESULT_FIRST: Record<Language, string> = {
  'zh-TW': '這是一件驗收，不用 `hand_over` 交件。請用 `test_result` 交回過或沒過。',
  en: 'This is a check, not a turn-in. Give your result with `test_result`: passed or failed.',
};

const WAITS_TEXT = 'This quest waits for ⟦user⟧ to decide something. Leave it until you are told, or hand it to "user" with kind "ask".';

/** Why the producer's hand-over to a teammate, or its split, is refused. */
const ONLY_REPORTS: Record<Language, string> = {
  'zh-TW': '製作只回報給⟦user⟧。把 `to` 填 "user"，寫明建議找哪個職位。',
  en: 'The producer reports to ⟦user⟧ only. Set `to` to "user" and say which role you suggest.',
};

const aboutOf = (engine: EnginePicture | undefined) => (engine ? { engine } : {});
/** Said to a member that holds several quests and did not say which one it hands over. */
const WHICH_QUEST: Record<Language, (quests: Array<{ id: string; title: string }>) => string> = {
  'zh-TW': (quests) => `你手上有 ${quests.length} 件差事，請在 quest_id 寫明是哪一件，再交一次。什麼都還沒交出去：\n${quests.map((one) => `- ${one.id} ${one.title}`).join('\n')}`,
  en: (quests) => `You hold ${quests.length} quests. Say which one in quest_id and hand it over again. Nothing was handed over:\n${quests.map((one) => `- ${one.id} ${one.title}`).join('\n')}`,
};

const refused = (reason: string, questId?: string): HandResult => ({ result: 'refused', reason, ...(questId ? { quest_id: questId } : {}) });

export class Teamwork {
  #options: TeamworkOptions;
  #db: DatabaseSync;
  #clock: () => number;

  constructor(options: TeamworkOptions) {
    this.#options = options;
    this.#db = options.db;
    this.#clock = options.clock ?? Date.now;
  }

  #now(): string {
    return new Date(this.#clock()).toISOString();
  }

  // ---- reading ------------------------------------------------------------------------------

  #row(questId: string): QuestRow | undefined {
    return this.#db.prepare('SELECT * FROM quests WHERE id = ?').get(questId) as unknown as QuestRow | undefined;
  }

  #require(questId: string): QuestRow {
    const row = this.#row(questId);
    if (!row) throw notFound('quest_not_found', 'No such quest.');
    return row;
  }

  #service(serviceId: string): TeamService | undefined {
    const row = this.#db.prepare('SELECT id, project_id, name, role FROM service_members WHERE id = ?').get(serviceId) as Omit<TeamService, 'service'> | undefined;
    return row ? { ...row, service: true } : undefined;
  }

  #servicesOf(projectId: string): TeamService[] {
    const rows = this.#db.prepare('SELECT id, project_id, name, role FROM service_members WHERE project_id = ? ORDER BY position').all(projectId) as unknown as Array<Omit<TeamService, 'service'>>;
    return rows.map((row) => ({ ...row, service: true }));
  }

  /** A member or a service member, by ID. */
  #hands(id: string): Hands | undefined {
    return this.#options.member(id) ?? this.#service(id);
  }

  /** The ID of whoever has the quest; null, and only then: the user. */
  #holderOf(row: QuestRow): string | null {
    return row.holder_member_id ?? row.holder_service_id;
  }

  #holder(row: QuestRow): QuestHolder {
    if (row.holder_member_id !== null) return { kind: 'member', id: row.holder_member_id, name: this.#name(row.holder_member_id) };
    if (row.holder_service_id !== null) return { kind: 'service', id: row.holder_service_id, name: this.#name(row.holder_service_id) };
    return { kind: 'boss', id: null, name: BOSS };
  }

  /** The quest whose stamina a quest uses: itself, or the main quest it is a part of. */
  #root(row: QuestRow): QuestRow {
    return row.parent_id ? (this.#row(row.parent_id) ?? row) : row;
  }

  #present(row: QuestRow): Quest {
    const root = this.#root(row);
    const parts = this.#db.prepare('SELECT COUNT(*) AS out, COALESCE(SUM(accepted_at IS NOT NULL), 0) AS back FROM quests WHERE parent_id = ? AND dropped_at IS NULL').get(row.id) as {
      out: number;
      back: number;
    };
    const waiting = this.#db.prepare("SELECT 1 FROM deliveries WHERE quest_id = ? AND kind = 'quest' LIMIT 1").get(row.id) !== undefined;
    const returned = row.holder_member_id ? this.#returned(row.id) : undefined;
    const ownBranch = this.#options.ownBranch?.(row.id, row.parent_id);
    const preparing = this.#preparing(row);
    const costs = this.#options.costsOf?.(row.id) ?? [];
    return {
      id: row.id,
      projectId: row.project_id,
      title: row.title,
      about: row.about,
      origin: row.origin,
      holder: this.#holder(row),
      holderMemberId: row.holder_member_id,
      upNext: row.holder_member_id !== null && waiting,
      ...(returned === undefined ? {} : { returned }),
      heldSince: row.held_since,
      parentId: row.parent_id,
      stamina: { limitMs: root.stamina_ms, usedMs: root.stamina_used_ms },
      parts: { out: parts.out, back: parts.back },
      createdAt: row.created_at,
      acceptedAt: row.accepted_at,
      droppedAt: row.dropped_at,
      ...(preparing ? { preparing } : {}),
      position: row.position,
      ...(ownBranch ? { ownBranch } : {}),
      ...(costs.length > 0 ? { costs } : {}),
    };
  }

  /** Why it was sent back, while nothing was turned in since. */
  #returned(questId: string): string | undefined {
    const last = this.#db.prepare("SELECT kind, note FROM stamps WHERE quest_id = ? AND kind IN ('sent-back', 'turned-in') ORDER BY sequence DESC LIMIT 1").get(questId) as { kind: string; note: string } | undefined;
    return last?.kind === 'sent-back' ? last.note : undefined;
  }

  #preparing(row: QuestRow): boolean {
    return (this.#db.prepare(`SELECT ${preparingSql('?1')} AS yes`).get(row.parent_id ?? row.id) as { yes: number }).yes === 1;
  }

  /** Something of a quest that is kept elsewhere changed (its branch, what it cost). */
  changedElsewhere(questId: string): void {
    this.#announce(questId);
  }

  /** The user gives a quest another title. */
  rename(questId: string, input: Record<string, unknown>): Quest {
    this.#require(questId);
    this.#db.prepare('UPDATE quests SET title = ? WHERE id = ?').run(this.#title(input['title']), questId);
    this.#announce(questId);
    return this.get(questId);
  }

  get(questId: string): Quest {
    return this.#present(this.#require(questId));
  }

  /** Every quest that is not finished, and the ones accepted in the last 30 days. */
  list(projectId?: string): Quest[] {
    const since = new Date(this.#clock() - RECENT_DAYS * 86_400_000).toISOString();
    const rows = (
      projectId
        ? this.#db.prepare('SELECT * FROM quests WHERE project_id = ? AND (accepted_at IS NULL OR accepted_at >= ?) ORDER BY position, sequence').all(projectId, since)
        : this.#db.prepare('SELECT * FROM quests WHERE accepted_at IS NULL OR accepted_at >= ? ORDER BY project_id, position, sequence').all(since)
    ) as unknown as QuestRow[];
    return rows.map((row) => this.#present(row));
  }

  /**
   * Every stamp of one project, oldest first, for the export before a project is deleted (evidence-gap.md: the stamps
   * table's columns as stored, plus the quest's title; `files` read as the list it holds).
   */
  projectStamps(projectId: string): Array<Record<string, unknown>> {
    const rows = this.#db
      .prepare('SELECT stamps.*, quests.title AS quest_title FROM stamps JOIN quests ON quests.id = stamps.quest_id WHERE quests.project_id = ? ORDER BY stamps.sequence')
      .all(projectId) as Array<Record<string, unknown>>;
    return rows.map((row) => {
      let files: unknown = row['files'];
      try {
        files = JSON.parse(String(row['files']));
      } catch {
        // kept as stored
      }
      return { ...row, files };
    });
  }

  trail(questId: string): Stamp[] {
    const rows = this.#db.prepare('SELECT * FROM stamps WHERE quest_id = ? ORDER BY sequence').all(questId) as Array<Record<string, unknown>>;
    return rows.map((row) => this.#stampOf(row));
  }

  #stampOf(row: Record<string, unknown>): Stamp {
    return {
      number: row['sequence'] as number,
      questId: row['quest_id'] as string,
      at: row['at'] as string,
      kind: row['kind'] as Stamp['kind'],
      actor: row['actor'] as string,
      actorName: row['actor_name'] as string,
      from: row['from_holder'] as string | null,
      fromName: row['from_name'] as string | null,
      to: row['to_holder'] as string | null,
      toName: row['to_name'] as string | null,
      note: row['note'] as string,
      files: parseFiles(row['files'] as string),
      route: row['route'] as Stamp['route'],
      reason: row['reason'] as string | null,
      via: row['via'] as Via,
    };
  }

  withTrail(questId: string): QuestWithTrail {
    return { ...this.get(questId), trail: this.trail(questId), pictures: this.pictures(questId), picture: this.pictureState(questId) };
  }

  /**
   * Where the quest stands on the picture rule, as facts: whether it was ever refused for a missing picture
   * (recorded when it happened, never read back from a sentence) and whether the user or LUDYN waived it for the whole quest.
   */
  pictureState(questId: string): QuestWithTrail['picture'] {
    const refused = this.#db.prepare('SELECT 1 FROM picture_refusals WHERE quest_id = ? LIMIT 1').get(questId) !== undefined;
    return { refusedForPicture: refused, waived: this.#waived(questId) };
  }

  /** The copies kept when the quest was turned in, oldest first; each names the stamp it came with. */
  pictures(questId: string): HandoverPicture[] {
    const rows = this.#db.prepare('SELECT * FROM handover_pictures WHERE quest_id = ? ORDER BY number').all(questId) as Array<Record<string, unknown>>;
    return rows.map((row) => ({
      id: row['id'] as string,
      questId: row['quest_id'] as string,
      stampNumber: row['stamp_sequence'] as number,
      number: row['number'] as number,
      source: row['source'] as string,
      format: row['format'] as HandoverPicture['format'],
      width: row['width'] as number,
      height: row['height'] as number,
      bytes: row['bytes'] as number,
      sha256: row['sha256'] as string,
      stored: row['stored'] as string,
      ...aboutOf(this.enginePicture(questId, row['sha256'] as string)),
    }));
  }

  /** What LUDYN knows about a picture of a quest that used the game engine; undefined for every other quest. Set by core. */
  enginePicture: (questId: string, sha256: string) => EnginePicture | undefined = () => undefined;

  /** A turn-in LUDYN refused before it came here (unsaved changes in the game engine): the trail shows it like any other refusal. */
  refuseTurnIn(callerId: string, questId: string, note: string, reason: string): HandResult {
    const quest = this.#row(questId);
    if (!quest || quest.holder_member_id !== callerId || quest.accepted_at !== null) return refused(reason, questId);
    this.#stamp(quest, { kind: 'refused', actor: callerId, note: note.slice(0, NOTE_LIMIT), reason, via: 'tool' });
    this.#announce(questId);
    return refused(reason, questId);
  }

  /** One kept copy, by its ID (for showing it); undefined when there is none. */
  picture(pictureId: string): HandoverPicture | undefined {
    const row = this.#db.prepare('SELECT quest_id FROM handover_pictures WHERE id = ?').get(pictureId) as { quest_id: string } | undefined;
    return row ? this.pictures(row.quest_id).find((picture) => picture.id === pictureId) : undefined;
  }

  /** The bytes of a kept copy, for the window to show. Only the copy in the profile is read, never the member's file. */
  readPicture(pictureId: string): { contentType: string; bytes: Buffer } {
    const picture = this.picture(pictureId);
    if (!picture) throw notFound('picture_not_found', 'No such picture.');
    try {
      return { contentType: `image/${picture.format}`, bytes: readFileSync(path.join(this.#options.pictures.profileFolder, picture.stored)) };
    } catch {
      throw notFound('picture_not_found', 'The copy of this picture is gone.');
    }
  }

  /** Every stamp of one local day, oldest first (the journal). `from`/`until` are ISO times. */
  stampsBetween(from: string, until: string): Array<Stamp & { questTitle: string; projectId: string }> {
    const rows = this.#db
      .prepare(
        `SELECT stamps.*, quests.title AS quest_title, quests.project_id AS project_id
         FROM stamps JOIN quests ON quests.id = stamps.quest_id
         WHERE stamps.at >= ? AND stamps.at < ? ORDER BY stamps.sequence`,
      )
      .all(from, until) as Array<Record<string, unknown>>;
    return rows.map((row) => ({ ...this.#stampOf(row), questTitle: row['quest_title'] as string, projectId: row['project_id'] as string }));
  }

  /**
   * The journal of a stretch of time (the interface asks for one local day): every stamp in
   * order, and three plain counts: how often a hand-over went along a line by itself, how often
   * the user let one through, and how many milliseconds each member worked.
   */
  journal(from: unknown, until: unknown): {
    items: Array<Stamp & { questTitle: string; projectId: string }>;
    stats: { direct: number; letThrough: number; worked: Array<{ memberId: string; memberName: string; projectId: string; ms: number }> };
  } {
    const start = typeof from === 'string' ? Date.parse(from) : Number.NaN;
    const end = typeof until === 'string' ? Date.parse(until) : Number.NaN;
    if (Number.isNaN(start) || Number.isNaN(end) || end <= start) throw unprocessable('invalid_range', 'from and until must be times, until after from.');
    const items = this.stampsBetween(new Date(start).toISOString(), new Date(end).toISOString());
    const worked = this.#db
      .prepare('SELECT member_id, member_name, project_id, SUM(duration_ms) AS ms FROM turns WHERE ended_at >= ? AND ended_at < ? GROUP BY member_id ORDER BY MIN(sequence)')
      .all(new Date(start).toISOString(), new Date(end).toISOString()) as Array<{ member_id: string; member_name: string; project_id: string; ms: number }>;
    return {
      items,
      stats: {
        direct: items.filter((stamp) => stamp.route === 'direct').length,
        letThrough: items.filter((stamp) => stamp.kind === 'let-through').length,
        worked: worked.map((row) => ({ memberId: row.member_id, memberName: row.member_name, projectId: row.project_id, ms: row.ms })),
      },
    };
  }

  // ---- small pieces -------------------------------------------------------------------------

  #name(holder: string | null): string {
    if (holder === null || holder === BOSS) return BOSS;
    return this.#hands(holder)?.name ?? '';
  }

  #stamp(
    quest: QuestRow,
    stamp: {
      kind: Stamp['kind'];
      actor: string;
      from?: string | null;
      to?: string | null;
      note?: string;
      files?: string[];
      route?: Stamp['route'];
      reason?: string | null;
      via: Via;
    },
  ): number {
    const done = this.#db
      .prepare(
        `INSERT INTO stamps (quest_id, at, kind, actor, actor_name, from_holder, from_name, to_holder, to_name, note, files, route, reason, via)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        quest.id,
        this.#now(),
        stamp.kind,
        stamp.actor,
        stamp.actor === 'system' ? 'LUDYN' : this.#name(stamp.actor),
        stamp.from ?? null,
        stamp.from === undefined || stamp.from === null ? null : this.#name(stamp.from),
        stamp.to ?? null,
        stamp.to === undefined || stamp.to === null ? null : this.#name(stamp.to),
        stamp.note ?? '',
        JSON.stringify(stamp.files ?? []),
        stamp.route ?? null,
        stamp.reason ?? null,
        stamp.via,
      );
    // What the boss says to a member, kept for a while so a rule the member writes can be matched to it. Not what is
    // said to a service member: it writes no rules.
    if (stamp.actor === BOSS && stamp.to && stamp.to !== BOSS && !this.#service(stamp.to) && stamp.note && (stamp.kind === 'assigned' || stamp.kind === 'replied' || stamp.kind === 'sent-back')) {
      this.onBossWords(quest.project_id, stamp.to, stamp.kind, stamp.note);
    }
    return Number(done.lastInsertRowid);
  }

  /** Told when the boss assigns, answers or sends back with words for a member. Set by core. */
  onBossWords: (projectId: string, memberId: string, source: 'assigned' | 'replied' | 'sent-back', text: string) => void = () => {};

  #announce(questId: string): void {
    const row = this.#row(questId);
    if (!row) return;
    this.#options.events.publish('quest.changed', questId, this.#present(row));
    if (row.parent_id) this.#announce(row.parent_id);
  }

  #deskChanged(): void {
    this.#options.events.publish('desk.changed', 'desk', { open: this.desk().length });
  }

  #setHolder(quest: QuestRow, holder: Hands | null): void {
    const member = holder !== null && !isService(holder) ? holder.id : null;
    const service = holder !== null && isService(holder) ? holder.id : null;
    this.#db.prepare('UPDATE quests SET holder_member_id = ?, holder_service_id = ?, delivered_at = NULL, held_since = ? WHERE id = ?').run(member, service, this.#now(), quest.id);
    this.#db.prepare("DELETE FROM deliveries WHERE quest_id = ? AND kind = 'quest'").run(quest.id);
  }

  #exhausted(quest: QuestRow): boolean {
    const root = this.#root(quest);
    return root.stamina_ms !== null && root.stamina_used_ms >= root.stamina_ms;
  }

  /** What is put into the receiver's terminal: a header that names the quest, then the note as written. */
  #message(quest: QuestRow, fromName: string, what: string, note: string, files: string[]): string {
    return [`[LUDYN quest ${quest.id} "${quest.title}" · ${what} · from ${fromName === BOSS ? USER : fromName}]`, note, ...files].filter((line) => line !== '').join('\n');
  }

  #enqueue(memberId: string, questId: string | null, kind: 'quest' | 'notice', text: string): void {
    this.#db.prepare('INSERT INTO deliveries (member_id, quest_id, kind, text, created_at) VALUES (?, ?, ?, ?, ?)').run(memberId, questId, kind, text, this.#now());
  }

  /**
   * What may go into a member's terminal now, in its order. Quests stand in line: the first one, in the order of the
   * quest log, goes only while the member has none in hand, so there is one thing being done at a time (waiting for its
   * parts counts as doing it). Everything else (a part that came back, a line LUDYN says) does not stand in line. What is
   * about a quest that waits for the user's decision waits with it.
   */
  #mayGo(memberId: string): Delivery[] {
    const waiting = this.#db
      .prepare('SELECT d.sequence, d.quest_id, d.kind, d.text FROM deliveries d LEFT JOIN quests q ON q.id = d.quest_id WHERE d.member_id = ? ORDER BY q.position, q.sequence, d.sequence')
      .all(memberId) as unknown as Delivery[];
    const quest = this.#hasInHand(memberId) ? undefined : waiting.find((one) => one.kind === 'quest' && !this.#waits(one.quest_id!));
    return waiting.filter((one) => one === quest || (one.kind !== 'quest' && (!one.quest_id || !this.#waits(one.quest_id)))).sort((a, b) => a.sequence - b.sequence);
  }

  /** Has it been given a quest that it did not hand on yet? */
  #hasInHand(memberId: string): boolean {
    return this.#db.prepare('SELECT 1 FROM quests WHERE holder_member_id = ? AND accepted_at IS NULL AND delivered_at IS NOT NULL LIMIT 1').get(memberId) !== undefined;
  }

  /**
   * Puts the next waiting text into a member's terminal if they can take it now. One at a
   * time: the next one goes when the terminal has been still again. Returns whether one went.
   */
  pump(memberId: string): boolean {
    const [next] = this.#mayGo(memberId);
    if (!next) return false;
    if (this.#options.openWith?.(memberId)) return true;
    if (!this.#options.canReceive(memberId)) return false;
    try {
      this.#options.deliver(memberId, next.text);
    } catch {
      return false;
    }
    this.#wentIn(next);
    return true;
  }

  /** The next text for a member whose CLI is being started (`all`: everything that waits), to go along on its command line; `given` once it did. */
  waitingWords(memberId: string, all = false): { text: string; given(): void } | null {
    const may = this.#mayGo(memberId);
    const those = all ? may : may.slice(0, 1);
    return those.length === 0 ? null : { text: those.map((one) => one.text).join('\n\n'), given: () => those.forEach((one) => this.#wentIn(one)) };
  }

  #wentIn(next: { sequence: number; quest_id: string | null; kind: string }): void {
    this.#db.prepare('DELETE FROM deliveries WHERE sequence = ?').run(next.sequence);
    if (next.quest_id && next.kind === 'quest') {
      this.#db.prepare('UPDATE quests SET delivered_at = ? WHERE id = ?').run(this.#now(), next.quest_id);
    }
    if (next.quest_id) this.#announce(next.quest_id);
  }

  /** Called a few times a second: whoever has become free gets what was waiting for them. */
  pumpAll(): void {
    const waiting = this.#db.prepare('SELECT DISTINCT member_id FROM deliveries').all() as Array<{ member_id: string }>;
    for (const { member_id } of waiting) this.pump(member_id);
  }

  /**
   * A short line for a member's terminal that hands nothing over (a redraft not taken, with the user's reason). It
   * waits its turn like any delivery and changes no quest.
   */
  notice(memberId: string, text: string): void {
    this.#enqueue(memberId, null, 'notice', text);
    this.pump(memberId);
  }

  /**
   * Gives a quest to a member: they hold it from now, and its text goes in when they can take it. A service member just
   * holds it: there is no terminal to put the text into, and the user starts the work.
   */
  #send(quest: QuestRow, target: Hands, text: string, place: 'first' | 'last' = 'last'): 'delivered' | 'queued' {
    this.#setHolder(quest, target);
    if (isService(target)) {
      this.#announce(quest.id);
      return 'delivered';
    }
    this.#lineUp(quest, target.id, place);
    const branch = this.#options.branchWords?.(quest.id, quest.parent_id, target.id) ?? '';
    this.#enqueue(target.id, quest.id, 'quest', [text, ...this.decidedFor(quest.id, quest.parent_id), ...(branch === '' ? [] : [branch])].join('\n'));
    const went = this.pump(target.id);
    this.#announce(quest.id);
    return went ? 'delivered' : 'queued';
  }

  /** Puts a quest before or behind the others that wait for this member; the quest log shows the same order. */
  #lineUp(quest: QuestRow, memberId: string, place: 'first' | 'last'): void {
    const others = this.#db
      .prepare("SELECT q.id, q.position FROM quests q WHERE q.holder_member_id = ? AND q.id <> ? AND q.accepted_at IS NULL AND EXISTS (SELECT 1 FROM deliveries d WHERE d.quest_id = q.id AND d.kind = 'quest') ORDER BY q.position, q.sequence")
      .all(memberId, quest.id) as Array<{ id: string; position: number }>;
    const now = this.#require(quest.id).position;
    if (place === 'first' && others.length > 0 && others[0]!.position <= now) this.#putBeside(quest, others[0]!.id, false);
    if (place === 'last' && others.length > 0 && others.at(-1)!.position >= now) this.#putBeside(quest, others.at(-1)!.id, true);
  }

  #toDesk(
    quest: QuestRow,
    item: { kind: DeskItem['kind']; from: Hands | null; snapshot: string; files?: string[]; target?: Hands | null; handKind?: HandKind | null; reason?: string | null },
    /** Kept, but not for the user to deal with: a plan goes on with it (toUser() puts it on the desk after all). */
    byPlan = false,
  ): void {
    this.#setHolder(quest, null);
    const { from, target = null } = item;
    this.#db
      .prepare(
        `INSERT INTO desk_items (id, kind, project_id, quest_id, member_id, service_id, member_name, snapshot, files, target_member_id, target_service_id, hand_kind, reason, created_at, handled_at, handled_how, handled_via)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        newId('dsk'),
        item.kind,
        quest.project_id,
        quest.id,
        from && !isService(from) ? from.id : null,
        from && isService(from) ? from.id : null,
        from?.name ?? '',
        item.snapshot,
        JSON.stringify(item.files ?? []),
        target && !isService(target) ? target.id : null,
        target && isService(target) ? target.id : null,
        item.handKind ?? null,
        item.reason ?? null,
        this.#now(),
        byPlan ? this.#now() : null,
        byPlan ? BY_PLAN : null,
        byPlan ? 'system' : null,
      );
    this.#announce(quest.id);
    this.#deskChanged();
  }

  // ---- lines and "hold all" -----------------------------------------------------------------

  lines(projectId: string): Line[] {
    const rows = this.#db
      .prepare(
        `SELECT lines.* FROM lines JOIN members ON members.id = lines.from_member_id
         WHERE members.project_id = ? ORDER BY lines.opened_at`,
      )
      .all(projectId) as Array<Record<string, unknown>>;
    return rows.map((row) => ({
      fromMemberId: row['from_member_id'] as string,
      toMemberId: row['to_member_id'] as string,
      mode: row['mode'] as Line['mode'],
      openedAt: row['opened_at'] as string,
      lastUsedAt: row['last_used_at'] as string | null,
    }));
  }

  #lineMode(from: string, to: string): Line['mode'] | null {
    const row = this.#db.prepare('SELECT mode FROM lines WHERE from_member_id = ? AND to_member_id = ?').get(from, to) as { mode: Line['mode'] } | undefined;
    return row?.mode ?? null;
  }

  /** Opens, changes or (mode null) closes the line from one member to another of the same project. */
  setLine(fromMemberId: string, toMemberId: string, mode: unknown): Line[] {
    const from = this.#options.member(fromMemberId);
    const to = this.#options.member(toMemberId);
    if (!from || !to) throw notFound('member_not_found', 'No such member.');
    if (from.id === to.id || from.project_id !== to.project_id) throw unprocessable('invalid_line', 'A line joins two different members of the same project.');
    if (mode === null) {
      this.#db.prepare('DELETE FROM lines WHERE from_member_id = ? AND to_member_id = ?').run(from.id, to.id);
    } else if (mode === 'direct' || mode === 'via-me') {
      this.#db
        .prepare(
          `INSERT INTO lines (from_member_id, to_member_id, mode, opened_at) VALUES (?, ?, ?, ?)
           ON CONFLICT (from_member_id, to_member_id) DO UPDATE SET mode = excluded.mode`,
        )
        .run(from.id, to.id, mode, this.#now());
    } else {
      throw unprocessable('invalid_line', 'mode must be "direct", "via-me" or null.');
    }
    this.#options.events.publish('line.changed', from.project_id, { projectId: from.project_id });
    return this.lines(from.project_id);
  }

  holdAll(): boolean {
    return (this.#db.prepare('SELECT hold_all FROM workspace WHERE singleton = 1').get() as { hold_all: number } | undefined)?.hold_all === 1;
  }

  setHoldAll(on: unknown): boolean {
    if (typeof on !== 'boolean') throw unprocessable('invalid_hold', 'on must be true or false.');
    this.#db.prepare('UPDATE workspace SET hold_all = ? WHERE singleton = 1').run(on ? 1 : 0);
    this.#options.events.publish('hold.changed', 'hold', { on });
    return on;
  }

  // ---- starting a quest ---------------------------------------------------------------------

  #create(projectId: string, title: string, about: string, origin: Quest['origin'], holder: string | null, parentId: string | null): QuestRow {
    const id = newId('qst');
    const now = this.#now();
    this.#db
      .prepare(
        `INSERT INTO quests (id, project_id, title, about, origin, holder_member_id, parent_id, stamina_ms, delivered_at, held_since, created_at, position)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, (SELECT COALESCE(MAX(position), 0) + 1 FROM quests WHERE project_id = ?))`,
      )
      .run(id, projectId, title, about, origin, holder, parentId, parentId ? null : this.#options.defaultStaminaMs(), null, now, now, projectId);
    return this.#require(id);
  }

  #title(input: unknown, fallback = ''): string {
    const text = (typeof input === 'string' ? input : fallback).replace(/\s+/g, ' ').trim();
    if (text === '') throw unprocessable('invalid_title', 'A quest needs a title.');
    return text.slice(0, TITLE_LIMIT);
  }

  /** The user assigns something to a member: a quest in their hands, its text in their terminal. */
  assign(memberId: string, input: Record<string, unknown>, origin: 'assigned' | 'drawer' = 'assigned', via: Via = 'desktop', byPlan = false): Quest {
    const member = this.#options.member(memberId);
    if (!member) throw notFound('member_not_found', 'No such member.');
    const given = typeof input['text'] === 'string' ? input['text'].trim() : '';
    const title = this.#title(input['title'], given.split('\n')[0]);
    const quest = this.#create(member.project_id, title, given, origin, member.id, null);
    // Lines LUDYN adds to what the member is given (an art quest: the style book version it follows).
    const added = [...this.onAssign({ questId: quest.id, memberId: member.id, projectId: member.project_id, ...(typeof input['artRelated'] === 'boolean' ? { artRelated: input['artRelated'] } : {}) })];
    // LUDYN's dialogs say whether the user saw the reminder about scope (assign-advisor.ts); every other caller leaves it out.
    if (typeof input['scopeConfirmed'] === 'boolean') {
      added.push(...this.scopeNote({ projectId: member.project_id, memberId: member.id, title, text: typeof input['scopeText'] === 'string' ? input['scopeText'] : given, confirmed: input['scopeConfirmed'] }));
    }
    const text = added.length > 0 ? [given, '', ...added].join('\n').trim() : given;
    if (text !== given) this.#db.prepare('UPDATE quests SET about = ? WHERE id = ?').run(text, quest.id);
    // By a plan the user agreed to: the trail says LUDYN gave it, never that the user did.
    this.#stamp(quest, { kind: 'assigned', actor: byPlan ? 'system' : BOSS, from: BOSS, to: member.id, note: text, route: byPlan ? 'direct' : 'desk', ...(byPlan ? { reason: BY_PLAN } : {}), via });
    this.#send(quest, member, this.#message(quest, byPlan ? 'LUDYN' : BOSS, 'assigned to you', text === '' ? title : text, []), input['first'] === true ? 'first' : 'last');
    return this.get(quest.id);
  }

  /** The user gives something to a service member: a quest in its hands. Nothing starts and nothing is sent by this. */
  assignService(serviceId: string, input: Record<string, unknown>, via: Via = 'desktop'): Quest {
    const service = this.#service(serviceId);
    if (!service) throw notFound('service_not_found', 'There is no such service member.');
    const given = typeof input['text'] === 'string' ? input['text'].trim() : '';
    const quest = this.#create(service.project_id, this.#title(input['title'], given.split('\n')[0]), given, 'assigned', null, null);
    this.#stamp(quest, { kind: 'assigned', actor: BOSS, from: BOSS, to: service.id, note: given, route: 'desk', via });
    this.#send(quest, service, '');
    return this.get(quest.id);
  }

  /** A member records what it is working on (tool: quest_open). */
  open(memberId: string, input: Record<string, unknown>): Quest {
    const member = this.#options.member(memberId);
    if (!member) throw notFound('member_not_found', 'No such member.');
    const about = typeof input['about'] === 'string' ? input['about'].trim().slice(0, NOTE_LIMIT) : '';
    const quest = this.#create(member.project_id, this.#title(input['title']), about, 'opened', member.id, null);
    // It is already in the terminal of the one who opened it: nothing to deliver.
    this.#db.prepare('UPDATE quests SET delivered_at = ? WHERE id = ?').run(this.#now(), quest.id);
    this.#stamp(quest, { kind: 'opened', actor: member.id, to: member.id, note: about, via: 'tool' });
    this.#announce(quest.id);
    return this.get(quest.id);
  }

  // ---- what a member can see (tools: whats_in_my_hands, quest_read, team_list) ----------------------

  mine(memberId: string): Array<{ quest_id: string; title: string; place: 'in_hand' | 'up_next'; is_part: boolean; latest_note: string }> {
    const rows = this.#db.prepare('SELECT * FROM quests WHERE holder_member_id = ? AND accepted_at IS NULL ORDER BY sequence').all(memberId) as unknown as QuestRow[];
    return rows.map((row) => {
      const latest = this.#db.prepare("SELECT note FROM stamps WHERE quest_id = ? AND note <> '' ORDER BY sequence DESC LIMIT 1").get(row.id) as { note: string } | undefined;
      return { quest_id: row.id, title: row.title, place: row.delivered_at === null ? 'up_next' : 'in_hand', is_part: row.parent_id !== null, latest_note: latest?.note ?? row.about };
    });
  }

  read(memberId: string, questId: unknown): QuestWithTrail {
    const member = this.#options.member(memberId);
    const quest = typeof questId === 'string' ? this.#row(questId) : undefined;
    if (!member || !quest || quest.project_id !== member.project_id) throw notFound('quest_not_found', 'No such quest in this project.');
    return this.withTrail(quest.id);
  }

  /** The members of a member's project, then its service members, which need no line (`line` is absent) and say so in `how`. */
  team(memberId: string): Array<{ name: string; role: string; line?: 'direct' | 'via-me' | 'none'; has_quest_in_hand: boolean; is_you: boolean; service?: true; how?: string }> {
    const member = this.#options.member(memberId);
    if (!member) throw notFound('member_not_found', 'No such member.');
    const services = this.#servicesOf(member.project_id).map((service) => ({
      name: service.name,
      role: service.role,
      has_quest_in_hand: this.#db.prepare('SELECT 1 FROM quests WHERE holder_service_id = ? AND accepted_at IS NULL LIMIT 1').get(service.id) !== undefined,
      is_you: false,
      service: true as const,
      how: SERVICE_STARTS,
    }));
    const members = this.#options.membersOf(member.project_id).map((other) => ({
      name: other.name,
      role: this.#options.roleTitle(other.role_id),
      line: other.id === member.id ? ('none' as const) : (this.#lineMode(member.id, other.id) ?? ('none' as const)),
      has_quest_in_hand: this.#db.prepare('SELECT 1 FROM quests WHERE holder_member_id = ? AND accepted_at IS NULL LIMIT 1').get(other.id) !== undefined,
      is_you: other.id === member.id,
    }));
    return [...members, ...services];
  }

  // ---- handing over (tool: hand_over) -------------------------------------------------------

  #findTarget(caller: TeamMember, to: string): { member: Hands; crossProject: boolean } | null {
    const wanted = to.trim().toLowerCase();
    const named = (one: Hands) => one.name.trim().toLowerCase() === wanted;
    const here = this.#options.membersOf(caller.project_id).find(named) ?? this.#servicesOf(caller.project_id).find(named);
    if (here) return { member: here, crossProject: false };
    const elsewhere = this.#options.membersNamed(to.trim()).find((member) => member.project_id !== caller.project_id);
    return elsewhere ? { member: elsewhere, crossProject: true } : null;
  }

  /** Why a hand-over from one member to another may not go through by itself, or null when it may. */
  #gate(quest: QuestRow, from: TeamMember, to: Hands, crossProject: boolean, needsLine: boolean): GateReason | null {
    if (this.holdAll()) return 'hold-all';
    // To a service member nothing can run on by itself: the next step is the user's press. So no line, and no stamina.
    if (isService(to)) return null;
    if (crossProject) return 'cross-project';
    if (needsLine) {
      const mode = this.#lineMode(from.id, to.id);
      if (mode === null) return 'no-line';
      if (mode === 'via-me') return 'via-me';
    }
    if (this.#exhausted(quest)) return 'stamina';
    return null;
  }

  /** The sentence refusing a member who may only report to the boss, in its language; null for everyone else. */
  #onlyReports(caller: TeamMember): string | null {
    return this.#options.onlyReports?.(caller.role_id) ? ONLY_REPORTS[this.#options.pictures.languageOf(caller.id)] : null;
  }

  handOver(callerId: string, input: Record<string, unknown>, via: Via = 'tool'): HandResult {
    const caller = this.#options.member(callerId);
    if (!caller) throw notFound('member_not_found', 'No such member.');
    const kind = input['kind'];
    if (kind !== 'pass' && kind !== 'return' && kind !== 'ask' && kind !== 'done') return refused('kind must be "pass", "return", "ask" or "done".');
    const note = typeof input['note'] === 'string' ? input['note'].trim() : '';
    const files = cleanFiles(input['files']);
    const to = handedTo(input['to']);
    // "done" and "ask" never go to a teammate of the caller's choosing: a part goes back where it came from, the rest to the boss.
    const onlyReports = (kind === 'pass' || kind === 'return') && to.toLowerCase() !== BOSS ? this.#onlyReports(caller) : null;

    let quest: QuestRow | undefined;
    if (input['quest_id'] !== undefined && input['quest_id'] !== null && input['quest_id'] !== '') {
      quest = typeof input['quest_id'] === 'string' ? this.#row(input['quest_id']) : undefined;
      if (!quest || quest.project_id !== caller.project_id) return refused('No quest with this quest_id in your project. Call whats_in_my_hands to see yours.');
      const refuse = (reason: string): HandResult => {
        this.#stamp(quest!, { kind: 'refused', actor: caller.id, note, reason, via });
        this.#announce(quest!.id);
        return refused(reason, quest!.id);
      };
      if (quest.accepted_at !== null) return refuse(overText(quest));
      if (quest.holder_member_id !== caller.id) return refuse(`This quest is not in your hands: ${this.#holder(quest).name} holds it.`);
      if (note.length > NOTE_LIMIT) return refuse(`The note is longer than ${NOTE_LIMIT} characters. Write it to a file and put the path in "files".`);
      if (kind !== 'ask' && this.#waits(quest.id)) return refuse(WAITS_TEXT);
      if (onlyReports !== null) return refuse(onlyReports);
      // Nothing on the screen to picture (a summary, a document, an analysis): the member says so, and what it changed
      // agrees. It counts for this turn-in alone and goes on the trail with it, so the user reads the reason.
      let excused: string | undefined;
      const noPicture = pictureRule.exceptions && kind === 'done' && typeof input['no_picture'] === 'string' ? input['no_picture'].trim() : '';
      if (noPicture !== '' && !this.#waived(quest.id) && 'problem' in this.#picturesIn(quest, files)) {
        const changed = changesTheGame([...files, ...(this.#options.pictures.changedSince?.(caller.id, quest.delivered_at ?? quest.held_since) ?? [])]);
        if (changed !== undefined) return refuse(PICTURE_STILL[this.#options.pictures.languageOf(caller.id)](changed));
        excused = [...noPicture].slice(0, 200).join('');
      }
      return this.#route(quest, caller, kind, to, note, files, via, refuse, excused);
    }

    // Without an id: the one quest in the caller's hands. A new quest beside it would leave that one waiting for ever.
    const inHands = this.#db.prepare('SELECT id, title FROM quests WHERE holder_member_id = ? AND accepted_at IS NULL AND delivered_at IS NOT NULL ORDER BY sequence').all(caller.id) as Array<{ id: string; title: string }>;
    if (inHands.length === 1) return this.handOver(callerId, { ...input, quest_id: inHands[0]!.id }, via);
    if (inHands.length > 1) return refused(WHICH_QUEST[this.#options.pictures.languageOf(caller.id)](inHands));

    if (note.length > NOTE_LIMIT) return refused(`The note is longer than ${NOTE_LIMIT} characters. Write it to a file and put the path in "files".`);
    if (note === '') return refused('A hand-over needs a note: what was done and what the next person should do.');
    if (onlyReports !== null) return refused(onlyReports);
    // Handed on without ever having been recorded: the quest is made now, in the caller's hands.
    quest = this.#create(caller.project_id, this.#title(note.split('\n')[0]), '', 'handover', caller.id, null);
    this.#db.prepare('UPDATE quests SET delivered_at = ? WHERE id = ?').run(this.#now(), quest.id);
    const made = quest;
    return this.#route(made, caller, kind, to, note, files, via, (reason) => {
      this.#stamp(made, { kind: 'refused', actor: caller.id, note, reason, via });
      this.#announce(made.id);
      return refused(reason, made.id);
    });
  }

  /**
   * Turning in (kind "done", a part coming back included) goes through here and nowhere else: without a readable
   * picture it is refused and the quest stays where it is. The ways past are a waiver for that one quest, given by the
   * user in LUDYN's window or by LUDYN itself, and `excused`: the member's own reason, for this one turn-in.
   */
  #route(quest: QuestRow, caller: TeamMember, kind: HandKind, to: string, note: string, files: string[], via: Via, refuse: (reason: string) => HandResult, excused?: string): HandResult {
    let pictures: CheckedPicture[] = [];
    if (kind === 'done' && excused === undefined && !this.#waived(quest.id)) {
      const checked = this.#picturesIn(quest, files);
      if ('problem' in checked) {
        const refused = refuse(pictureRefusal(checked.problem, this.#options.pictures.languageOf(caller.id)));
        // The refusal is a fact of its own (the waiver and the screen read this, not the sentence).
        const stamp = (this.#db.prepare("SELECT MAX(sequence) AS n FROM stamps WHERE quest_id = ? AND kind = 'refused'").get(quest.id) as { n: number }).n;
        this.#db.prepare('INSERT INTO picture_refusals (stamp_sequence, quest_id, why) VALUES (?, ?, ?)').run(stamp, quest.id, checked.problem.why);
        this.#announce(quest.id);
        return refused;
      }
      pictures = checked.pictures;
    }
    const result = this.#routeChecked(quest, caller, kind, to, note, files, via, refuse);
    if (pictures.length > 0 && result.result !== 'refused') this.#keepPictures(quest, pictures);
    // Written down only once the turn-in went through: a refused one leaves nothing that could excuse the next.
    if (excused !== undefined && result.result !== 'refused') {
      this.#stamp(quest, { kind: 'picture-waived', actor: caller.id, note: excused, via });
      this.#announce(quest.id);
    }
    if (kind === 'done' && result.result !== 'refused' && this.planOf(quest.id) === 'takes') this.onPlanTurnIn(quest.id);
    return result;
  }

  #picturesIn(quest: QuestRow, files: string[]): ReturnType<typeof checkPictures> {
    return checkPictures(files, this.#options.pictures.projectFolder(quest.project_id), this.#options.pictures.profileFolder, this.#options.ownBranch?.(quest.id, quest.parent_id)?.folder);
  }

  /** Waived for the whole quest: by the user, or by LUDYN itself. What a member wrote counted for its one turn-in. */
  #waived(questId: string): boolean {
    return this.#db.prepare("SELECT 1 FROM stamps WHERE quest_id = ? AND kind = 'picture-waived' AND actor IN ('boss', 'system') LIMIT 1").get(questId) !== undefined;
  }

  /** Copies the pictures into the profile and ties them to the stamp the turn-in just left. */
  #keepPictures(quest: QuestRow, pictures: CheckedPicture[]): void {
    const stamp = (this.#db.prepare('SELECT MAX(sequence) AS n FROM stamps WHERE quest_id = ?').get(quest.id) as { n: number }).n;
    const first = (this.#db.prepare('SELECT COALESCE(MAX(number), 0) AS n FROM handover_pictures WHERE quest_id = ?').get(quest.id) as { n: number }).n + 1;
    const stored = storePictures(this.#options.pictures.profileFolder, quest.id, first, pictures);
    const insert = this.#db.prepare(
      'INSERT INTO handover_pictures (id, quest_id, stamp_sequence, number, source, format, width, height, bytes, sha256, stored, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)',
    );
    pictures.forEach((picture, index) => {
      insert.run(newId('pic'), quest.id, stamp, first + index, picture.source, picture.format, picture.width, picture.height, picture.bytes.length, picture.sha256, stored[index]!, this.#now());
    });
    this.#announce(quest.id);
  }

  /**
   * The user lets one quest be turned in without a picture: any open quest, before or after a refusal, only with a
   * reason, only from LUDYN's window, once. It holds for this quest alone, not for its parts or for the member.
   */
  waivePicture(questId: string, input: Record<string, unknown>, via: Via = 'desktop'): QuestWithTrail {
    return this.#waive(questId, input, BOSS, via);
  }

  /** LUDYN gives a quest that can only end in words (a plan's report, game text, store text, a style book): the trail says LUDYN waived its picture, not the user. */
  waiveByLudyn(questId: string, input: { reason: string }): QuestWithTrail {
    return this.#waive(questId, input, 'system', 'system');
  }

  #waive(questId: string, input: Record<string, unknown>, actor: typeof BOSS | 'system', via: Via): QuestWithTrail {
    const quest = this.#require(questId);
    if (quest.accepted_at !== null) throw conflict('quest_finished', 'This quest is finished.');
    const reason = typeof input['reason'] === 'string' ? input['reason'].trim() : '';
    if (reason === '') throw unprocessable('reason_required', 'Say why this quest needs no picture.');
    if (reason.length > NOTE_LIMIT) throw unprocessable('reason_too_long', `The reason is longer than ${NOTE_LIMIT} characters.`);
    if (this.#waived(questId)) throw conflict('already_waived', 'This quest already needs no picture.');
    this.#stamp(quest, { kind: 'picture-waived', actor, note: reason, via });
    this.#announce(questId);
    return this.withTrail(questId);
  }

  #routeChecked(quest: QuestRow, caller: TeamMember, kind: HandKind, to: string, note: string, files: string[], via: Via, refuse: (reason: string) => HandResult): HandResult {
    const stampKind = kind === 'pass' ? 'handed' : kind === 'return' ? 'returned' : kind === 'ask' ? 'asked' : 'turned-in';
    const openParts = (this.#db.prepare('SELECT COUNT(*) AS n FROM quests WHERE parent_id = ? AND accepted_at IS NULL').get(quest.id) as { n: number }).n;

    // A part goes back where it came from, or to the user; nowhere else.
    if (quest.parent_id !== null) {
      if (kind === 'done') return this.#partBack(quest, caller, note, files, via);
      if (kind !== 'ask' && to.toLowerCase() !== BOSS) {
        return refuse('This is a part of a larger quest. It can only go back with kind "done", or to "user".');
      }
    }
    if (kind === 'done' && openParts > 0) return refuse(`${openParts} part(s) of this quest have not come back yet. Wait for them, or hand the quest to "user" with kind "ask".`);

    if (kind === 'done' || kind === 'ask' || to.toLowerCase() === BOSS) {
      const plan = kind === 'done' ? this.planOf(quest.id) : null;
      if (plan === 'test_result') return refuse(TEST_RESULT_FIRST[this.#options.pictures.languageOf(caller.id)]);
      this.#stamp(quest, { kind: stampKind, actor: caller.id, from: caller.id, to: BOSS, note, files, via });
      this.#toDesk(quest, { kind: kind === 'done' ? 'turned-in' : 'reply', from: caller, snapshot: note, files, handKind: kind }, plan === 'takes');
      if (plan === 'takes') return { result: 'delivered', reason: 'Turned in. LUDYN goes on by the plan.', quest_id: quest.id };
      return { result: 'on_boss_desk', reason: kind === 'done' ? 'Turned in. ⟦User⟧ will look at it.' : 'On ⟦user⟧\'s desk. You will get the answer in this terminal.', quest_id: quest.id };
    }

    if (to === '') return refuse('Say who it goes to: a teammate\'s name (see team_list) or "user".');
    const target = this.#findTarget(caller, to);
    if (!target) {
      const names = [...this.#options.membersOf(caller.project_id).filter((member) => member.id !== caller.id), ...this.#servicesOf(caller.project_id)].map((one) => one.name);
      return refuse(`Nobody here is called "${to}". Your teammates: ${names.join(', ') || '(none)'}. Or hand it to "user".`);
    }
    if (target.member.id === caller.id) return refuse('You cannot hand a quest to yourself.');

    const reason = this.#gate(quest, caller, target.member, target.crossProject, true);
    if (reason !== null) {
      this.#stamp(quest, { kind: stampKind, actor: caller.id, from: caller.id, to: target.member.id, note, files, reason, via });
      this.#toDesk(quest, { kind: 'gate', from: caller, snapshot: note, files, target: target.member, handKind: kind, reason });
      return { result: 'on_boss_desk', reason: GATE_TEXT[reason], quest_id: quest.id };
    }

    this.#stamp(quest, { kind: stampKind, actor: caller.id, from: caller.id, to: target.member.id, note, files, route: 'direct', via });
    this.#db.prepare('UPDATE lines SET last_used_at = ? WHERE from_member_id = ? AND to_member_id = ?').run(this.#now(), caller.id, target.member.id);
    const result = this.#send(quest, target.member, this.#message(quest, caller.name, kind === 'return' ? 'returned to you' : 'handed to you', note, files));
    if (isService(target.member)) return { result, reason: withService(target.member.name), quest_id: quest.id };
    return { result, reason: result === 'delivered' ? `${target.member.name} has it now.` : `${target.member.name} has something else in hand; it stands in line.`, quest_id: quest.id };
  }

  // ---- splitting (tool: split_up) and parts coming back ---------------------------------------

  splitUp(callerId: string, input: Record<string, unknown>, via: Via = 'tool'): { parts: Array<{ part_id: string | null; to: string; result: HandResult['result']; reason: string }> } | HandResult {
    const caller = this.#options.member(callerId);
    if (!caller) throw notFound('member_not_found', 'No such member.');
    const quest = typeof input['quest_id'] === 'string' ? this.#row(input['quest_id']) : undefined;
    if (!quest || quest.project_id !== caller.project_id) return refused('No quest with this quest_id in your project.');
    const refuse = (reason: string): HandResult => {
      this.#stamp(quest, { kind: 'refused', actor: caller.id, reason, via });
      this.#announce(quest.id);
      return refused(reason, quest.id);
    };
    if (quest.accepted_at !== null) return refuse(overText(quest));
    if (quest.holder_member_id !== caller.id) return refuse(`This quest is not in your hands: ${this.#holder(quest).name} holds it.`);
    const onlyReports = this.#onlyReports(caller);
    if (onlyReports !== null) return refuse(onlyReports);
    if (quest.parent_id !== null) return refuse('A part cannot be split again.');
    if (this.#waits(quest.id)) return refuse(WAITS_TEXT);
    const parts = input['parts'];
    if (!Array.isArray(parts) || parts.length === 0 || parts.length > 20) return refuse('parts must be a list of 1 to 20 items: {to, title, note, files}.');

    const results: Array<{ part_id: string | null; to: string; result: HandResult['result']; reason: string }> = [];
    const given: string[] = [];
    for (const raw of parts as Array<Record<string, unknown>>) {
      const to = handedTo(raw?.['to']);
      const note = typeof raw?.['note'] === 'string' ? raw['note'].trim() : '';
      const target = to === '' ? null : this.#findTarget(caller, to);
      let problem: string | null = null;
      if (!target || target.crossProject) problem = `Nobody in this project is called "${to}". A part can only go to a teammate who is already here.`;
      else if (target.member.id === caller.id) problem = 'You cannot give a part to yourself.';
      else if (note === '') problem = 'Each part needs a note the receiver can start from.';
      else if (note.length > NOTE_LIMIT) problem = `The note is longer than ${NOTE_LIMIT} characters. Write it to a file and put the path in "files".`;
      let files: string[] = [];
      try {
        files = cleanFiles(raw?.['files']);
      } catch {
        problem = 'files must be a list of file paths.';
      }
      if (problem !== null || !target) {
        results.push({ part_id: null, to, result: 'refused', reason: problem ?? '' });
        continue;
      }
      const part = this.#create(quest.project_id, this.#title(raw['title'], note.split('\n')[0]), '', 'part', caller.id, quest.id);
      const reason = this.#gate(part, caller, target.member, false, true);
      given.push(target.member.name);
      if (reason !== null) {
        this.#stamp(part, { kind: 'handed', actor: caller.id, from: caller.id, to: target.member.id, note, files, reason, via });
        this.#toDesk(part, { kind: 'gate', from: caller, snapshot: note, files, target: target.member, handKind: 'pass', reason });
        results.push({ part_id: part.id, to, result: 'on_boss_desk', reason: GATE_TEXT[reason] });
        continue;
      }
      this.#stamp(part, { kind: 'handed', actor: caller.id, from: caller.id, to: target.member.id, note, files, route: 'direct', via });
      this.#db.prepare('UPDATE lines SET last_used_at = ? WHERE from_member_id = ? AND to_member_id = ?').run(this.#now(), caller.id, target.member.id);
      const result = this.#send(part, target.member, this.#message(part, caller.name, `a part of "${quest.title}" for you; hand it back with kind "done"`, note, files));
      results.push({ part_id: part.id, to, result, reason: isService(target.member) ? withService(target.member.name) : result === 'delivered' ? `${target.member.name} has it now.` : `${target.member.name} has something else in hand; it stands in line.` });
    }
    if (given.length > 0) {
      const keep = typeof input['keep_note'] === 'string' ? input['keep_note'].trim().slice(0, NOTE_LIMIT) : '';
      this.#stamp(quest, { kind: 'split', actor: caller.id, note: keep, reason: given.join(', '), via });
      this.#options.events.publish('quest.split', quest.id, { questId: quest.id, title: quest.title, by: caller.name, to: given, projectId: quest.project_id });
      this.#announce(quest.id);
    }
    return { parts: results };
  }

  /**
   * A part for a temporary helper, allowed by the user, so no line is needed: of the quest the member is on, or of a
   * new one when there is none (or that one is itself a part).
   */
  helperPart(callerId: string, helperId: string, title: string, note: string): string {
    const caller = this.#options.member(callerId);
    const helper = this.#options.member(helperId);
    if (!caller || !helper) throw notFound('member_not_found', 'No such member.');
    const current = this.currentQuestOf(callerId);
    const now = current ? this.#require(current.id) : undefined;
    const quest = now && now.parent_id === null ? now : this.#require(this.open(callerId, { title }).id);
    const part = this.#create(quest.project_id, this.#title(title), '', 'part', caller.id, quest.id);
    this.#stamp(part, { kind: 'handed', actor: caller.id, from: caller.id, to: helper.id, note, route: 'desk', via: 'desktop' });
    this.#stamp(quest, { kind: 'split', actor: caller.id, reason: helper.name, via: 'desktop' });
    this.#send(part, helper, this.#message(part, caller.name, `a part of "${quest.title}" for you; hand it back with kind "done"`, note, []));
    this.#announce(quest.id);
    return part.id;
  }

  /** A part is handed back with "done": it is finished, and whoever holds the main quest is told. */
  #partBack(part: QuestRow, caller: TeamMember, note: string, files: string[], via: Via): HandResult {
    const parent = this.#row(part.parent_id!);
    const parentHolder = parent && parent.accepted_at === null && parent.holder_member_id ? this.#options.member(parent.holder_member_id) : undefined;
    // The main quest is with the user (or gone), or with a service member, which has no terminal to take it: the part
    // comes to the user's desk to look at.
    if (!parent || !parentHolder) {
      this.#stamp(part, { kind: 'turned-in', actor: caller.id, from: caller.id, to: BOSS, note, files, via });
      this.#toDesk(part, { kind: 'turned-in', from: caller, snapshot: note, files, handKind: 'done' });
      const withOne = parent && parent.accepted_at === null && parent.holder_service_id ? this.#name(parent.holder_service_id) : null;
      const reason = withOne === null ? 'The main quest is with ⟦user⟧, so this part went to ⟦user⟧.' : `The main quest is with ${withOne}, who has no terminal, so this part went to ⟦user⟧.`;
      return { result: 'on_boss_desk', reason, quest_id: part.id };
    }
    // Coming back needs no line, but "hold all" and an empty stamina still stop it.
    const reason = this.#gate(part, caller, parentHolder, false, false);
    if (reason !== null) {
      this.#stamp(part, { kind: 'turned-in', actor: caller.id, from: caller.id, to: parentHolder.id, note, files, reason, via });
      this.#toDesk(part, { kind: 'gate', from: caller, snapshot: note, files, target: parentHolder, handKind: 'done', reason });
      return { result: 'on_boss_desk', reason: GATE_TEXT[reason], quest_id: part.id };
    }
    this.#stamp(part, { kind: 'part-back', actor: caller.id, from: caller.id, to: parentHolder.id, note, files, route: 'direct', via });
    return this.#finishPart(part, parent, parentHolder, caller.name, note, files);
  }

  #finishPart(part: QuestRow, parent: QuestRow, parentHolder: TeamMember, fromName: string, note: string, files: string[]): HandResult {
    this.#db.prepare('UPDATE quests SET accepted_at = ?, delivered_at = NULL WHERE id = ?').run(this.#now(), part.id);
    this.#db.prepare("DELETE FROM deliveries WHERE quest_id = ? AND kind = 'quest'").run(part.id);
    this.#options.questEnded?.(part.id);
    const went = this.#partIsBack(part, parent, parentHolder, fromName, note, files);
    this.#announce(part.id);
    return { result: went ? 'delivered' : 'queued', reason: went ? `${parentHolder.name} has it back.` : `${parentHolder.name} is busy; they get it when they are free.`, quest_id: part.id };
  }

  /** Tells whoever holds the main quest that a part is back (and, with the last one, that all are). Whether it went in now. */
  #partIsBack(part: QuestRow, parent: QuestRow, parentHolder: TeamMember, fromName: string, note: string, files: string[]): boolean {
    this.#enqueue(parentHolder.id, parent.id, 'notice', this.#message(parent, fromName, `the part "${part.title}" is back`, note, files));
    const left = (this.#db.prepare('SELECT COUNT(*) AS n FROM quests WHERE parent_id = ? AND accepted_at IS NULL').get(parent.id) as { n: number }).n;
    if (left === 0) this.#enqueue(parentHolder.id, parent.id, 'notice', `[LUDYN quest ${parent.id} "${parent.title}"] All parts are back.`);
    return this.pump(parentHolder.id);
  }

  // ---- a service member's side: what it made goes to the user, never on by itself ----------

  #heldBy(questId: string, serviceId: string): { quest: QuestRow; service: TeamService } {
    const quest = this.#require(questId);
    const service = this.#service(serviceId);
    if (!service) throw notFound('service_not_found', 'There is no such service member.');
    if (quest.accepted_at !== null) throw conflict('quest_finished', 'This quest is finished.');
    if (quest.holder_service_id !== serviceId) throw conflict('not_held_by_service', 'This quest is not in the hands of this service member.');
    return { quest, service };
  }

  /**
   * What a service member made is ready to be looked at: the quest goes to the user's desk as a turn-in, with a picture
   * like any other unless the user let this one through without. LUDYN calls this; no member or tool can. `pictures`:
   * where the pictures are, when they are not among the files (LUDYN's own copies), and the names to show.
   */
  serviceTurnIn(questId: string, serviceId: string, input: { note: string; files: string[]; pictures?: Array<{ file: string; name: string }> }, via: Via = 'system'): Quest {
    const { quest, service } = this.#heldBy(questId, serviceId);
    const openParts = (this.#db.prepare('SELECT COUNT(*) AS n FROM quests WHERE parent_id = ? AND accepted_at IS NULL').get(quest.id) as { n: number }).n;
    if (openParts > 0) throw conflict('parts_out', 'Parts of this quest have not come back yet.');
    let pictures: CheckedPicture[] = [];
    if (!this.#waived(quest.id)) {
      const checked = checkPictures(input.pictures?.map((one) => one.file) ?? input.files, this.#options.pictures.projectFolder(quest.project_id), this.#options.pictures.profileFolder);
      if ('problem' in checked) throw conflict('picture_missing', 'A picture is needed before this can be turned in.');
      pictures = checked.pictures.map((picture) => ({ ...picture, source: input.pictures?.find((one) => one.file === picture.source)?.name ?? picture.source }));
    }
    this.#stamp(quest, { kind: 'turned-in', actor: service.id, from: service.id, to: BOSS, note: input.note, files: input.files, via });
    this.#toDesk(quest, { kind: 'turned-in', from: service, snapshot: input.note, files: input.files, handKind: 'done' });
    if (pictures.length > 0) this.#keepPictures(quest, pictures);
    return this.get(quest.id);
  }

  /** The user pressed "start" for a quest a service member holds: a stamp on its trail, and nothing else. */
  serviceStarts(questId: string, serviceId: string, via: Via = 'desktop'): void {
    const { quest, service } = this.#heldBy(questId, serviceId);
    this.#stamp(quest, { kind: 'started', actor: BOSS, to: service.id, via });
    this.#announce(quest.id);
  }

  /** The turn-in of a quest that waits on the user's desk, if there is one. */
  turnInOf(questId: string): string | null {
    return (this.#db.prepare("SELECT id FROM desk_items WHERE quest_id = ? AND kind = 'turned-in' AND handled_at IS NULL").get(questId) as { id: string } | undefined)?.id ?? null;
  }

  /**
   * The user accepted a service member's work somewhere else than the desk (its send card): the quest it held is turned in
   * and accepted in one go.
   */
  finishForService(questId: string, serviceId: string, input: { note: string; files: string[] }, via: Via = 'desktop'): Quest {
    const { quest, service } = this.#heldBy(questId, serviceId);
    this.#stamp(quest, { kind: 'turned-in', actor: service.id, from: service.id, to: BOSS, note: input.note, files: input.files, via });
    this.#setHolder(quest, null);
    this.#finish(quest, via);
    this.#afterServicePart(quest, service.name, input.note, input.files);
    return this.get(quest.id);
  }

  /** A part a service member made was accepted by the user: whoever holds the main quest is told it is back, as for any part. */
  #afterServicePart(part: QuestRow, serviceName: string, note: string, files: string[]): void {
    const parent = part.parent_id === null ? undefined : this.#row(part.parent_id);
    const parentHolder = parent && parent.accepted_at === null && parent.holder_member_id ? this.#options.member(parent.holder_member_id) : undefined;
    if (parent && parentHolder) this.#partIsBack(part, parent, parentHolder, serviceName, note, files);
  }

  // ---- the user's desk ----------------------------------------------------------------------

  #deskOf(row: DeskRow): DeskItem {
    return {
      id: row.id,
      kind: row.kind,
      projectId: row.project_id,
      questId: row.quest_id,
      questTitle: row.quest_id ? (this.#row(row.quest_id)?.title ?? null) : null,
      memberId: row.member_id,
      serviceId: row.service_id,
      memberName: row.member_name,
      snapshot: row.snapshot,
      files: parseFiles(row.files),
      targetMemberId: row.target_member_id,
      targetServiceId: row.target_service_id,
      handKind: row.hand_kind,
      reason: row.reason,
      restated: row.restated === 1,
      createdAt: row.created_at,
    };
  }

  /** Everything that waits for the user, oldest first. The interface orders it by the user's own lineup. */
  desk(): DeskItem[] {
    const rows = this.#db.prepare('SELECT * FROM desk_items WHERE handled_at IS NULL ORDER BY sequence').all() as unknown as DeskRow[];
    return rows.map((row) => this.#deskOf(row));
  }

  #openItem(itemId: string, ...kinds: Array<DeskItem['kind']>): DeskRow {
    const row = this.#db.prepare('SELECT * FROM desk_items WHERE id = ?').get(itemId) as unknown as DeskRow | undefined;
    if (!row) throw notFound('desk_item_not_found', 'No such item on the desk.');
    // Two places (computer and phone) may act on the same item: the first one counts.
    if (row.handled_at !== null) throw conflict('already_handled', 'This has already been dealt with.');
    if (!kinds.includes(row.kind)) throw conflict('wrong_kind', 'This cannot be done with this item.');
    return row;
  }

  #handled(item: DeskRow, how: string, via: Via): void {
    this.#db.prepare('UPDATE desk_items SET handled_at = ?, handled_how = ?, handled_via = ? WHERE id = ?').run(this.#now(), how, via, item.id);
    this.#deskChanged();
  }

  /** Closes whatever is open on the desk about a quest (it has moved on by other means). */
  #closeItemsOf(questId: string, how: string, via: Via): void {
    const open = this.#db.prepare('SELECT * FROM desk_items WHERE quest_id = ? AND handled_at IS NULL').all(questId) as unknown as DeskRow[];
    for (const item of open) this.#handled(item, how, via);
  }

  /**
   * Lets a held hand-over through: this once, to someone else (`to`), with the line opened for
   * good (`openLine`), or after refilling the stamina (`refill`).
   */
  letThrough(itemId: string, input: Record<string, unknown>, via: Via = 'desktop'): Quest {
    const item = this.#openItem(itemId, 'gate');
    const quest = this.#require(item.quest_id!);
    const meantFor = item.target_member_id ?? item.target_service_id;
    const targetId = typeof input['to'] === 'string' ? input['to'] : meantFor;
    const target = targetId ? this.#hands(targetId) : undefined;
    if (!target) throw conflict('target_gone', 'The member this was going to is no longer there. Give it to someone else.');
    if (isService(target) && target.project_id !== quest.project_id) throw unprocessable('other_project', 'A quest stays in its project.');
    const redirected = target.id !== meantFor;
    const from = item.member_id ? this.#options.member(item.member_id) : undefined;

    if (input['refill'] === true) {
      const root = this.#root(quest);
      this.#db.prepare('UPDATE quests SET stamina_used_ms = 0 WHERE id = ?').run(root.id);
      this.#stamp(quest, { kind: 'refilled', actor: BOSS, via });
    }
    if (input['openLine'] === true && from && !redirected && !isService(target) && from.project_id === target.project_id) this.setLine(from.id, target.id, 'direct');
    this.#handled(item, redirected ? 'redirected' : input['refill'] === true ? 'refilled' : input['openLine'] === true ? 'let-through-and-opened' : 'let-through', via);

    const files = parseFiles(item.files);
    this.#stamp(quest, { kind: 'let-through', actor: BOSS, from: item.member_id ?? this.#serviceOfItem(item)?.id ?? BOSS, to: target.id, note: item.snapshot, files, route: 'desk', via });
    // A part on its way back: it is finished now, and the holder of the main quest is told.
    if (quest.parent_id !== null && item.hand_kind === 'done' && !redirected && !isService(target)) {
      const parent = this.#row(quest.parent_id);
      if (parent) {
        this.#finishPart(quest, parent, target, item.member_name || BOSS, item.snapshot, files);
        return this.get(quest.id);
      }
    }
    const what = item.hand_kind === 'return' ? 'returned to you' : quest.parent_id !== null ? 'a part for you; hand it back with kind "done"' : 'handed to you';
    this.#send(quest, target, this.#message(quest, item.member_name || BOSS, what, item.snapshot, files));
    return this.get(quest.id);
  }

  /** The service member a desk item came from, while it is still there. */
  #serviceOfItem(item: DeskRow): TeamService | undefined {
    return item.service_id ? this.#service(item.service_id) : undefined;
  }

  /** The user keeps a held hand-over: it stays in the user's hands, off the desk. */
  keep(itemId: string, via: Via = 'desktop'): Quest {
    const item = this.#openItem(itemId, 'gate');
    const quest = this.#require(item.quest_id!);
    this.#handled(item, 'kept', via);
    this.#stamp(quest, { kind: 'kept', actor: BOSS, via });
    this.#announce(quest.id);
    return this.get(quest.id);
  }

  /** The user answers a member who handed a quest over to ask something: it goes back with the answer. */
  reply(itemId: string, input: Record<string, unknown>, via: Via = 'desktop'): Quest {
    const item = this.#openItem(itemId, 'reply');
    const quest = this.#require(item.quest_id!);
    const text = typeof input['text'] === 'string' ? input['text'].trim() : '';
    if (text === '') throw unprocessable('empty_message', 'There is nothing to send.');
    const member = item.member_id ? this.#options.member(item.member_id) : undefined;
    if (!member) throw conflict('target_gone', 'The member who asked is no longer there.');
    this.#handled(item, 'replied', via);
    this.#stamp(quest, { kind: 'replied', actor: BOSS, from: BOSS, to: member.id, note: text, route: 'desk', via });
    this.#send(quest, member, this.#message(quest, BOSS, '⟦user⟧ answered; it is yours again', text, []), 'first');
    return this.get(quest.id);
  }

  /**
   * Asked before a turn-in is accepted from the desk; it throws when that quest may not be accepted there (a style book
   * draft is taken only where its difference is seen). Set by core.
   */
  acceptGuard: (questId: string) => void = () => {};
  /**
   * Asked when the user assigns a quest: lines to add to what the member is given (an art quest: which style book
   * version it follows). Set by core.
   */
  onAssign: (quest: { questId: string; memberId: string; projectId: string; artRelated?: boolean }) => string[] = () => [];
  /** Asked when one of LUDYN's dialogs assigns a quest: the line saying the user knows it is outside the member's scope. Set by core. */
  scopeNote: (quest: { projectId: string; memberId: string; title: string; text: string; confirmed: boolean }) => string[] = () => [];
  /** Told when the user accepts what a member turned in. Set by core. */
  onAccepted: (questId: string, memberId: string | null) => void = () => {};
  /** A decision the user has not stamped holds this quest, or the one it is a part of (a round table's). Set by core. */
  slipHolds: (questId: string, parentId: string | null) => boolean = () => false;
  /** What was decided for a quest, for whoever is given it. Set by core. */
  decidedFor: (questId: string, parentId: string | null) => string[] = () => [];

  #waits(questId: string): boolean {
    return this.slipHolds(questId, this.#row(questId)?.parent_id ?? null);
  }

  /** Something for the user to do themself: a quest in their own hands. */
  keepForUser(projectId: string, title: string, text: string, via: Via = 'desktop'): Quest {
    const quest = this.#create(projectId, this.#title(title), text, 'opened', null, null);
    this.#stamp(quest, { kind: 'opened', actor: BOSS, to: BOSS, note: text, via });
    this.#announce(quest.id);
    return this.get(quest.id);
  }

  /** The user did a quest in their own hands. One that was turned in to them is accepted or sent back, not this. */
  finishOwn(questId: string, via: Via = 'desktop'): Quest {
    const quest = this.#require(questId);
    if (quest.accepted_at !== null) throw conflict('quest_finished', 'This quest is finished.');
    if (this.#holderOf(quest) !== null || this.#db.prepare('SELECT 1 FROM desk_items WHERE quest_id = ? AND handled_at IS NULL').get(questId)) throw conflict('not_in_your_hands', 'This quest is not in your own hands.');
    this.#finish(quest, via);
    return this.get(questId);
  }

  /**
   * 「不做了」: the user decides a quest will not be done. It is over like one taken in, without counting as that: nothing
   * waits for it any more, whoever has it is told to stop, and its parts still out go with it. No file is touched, and
   * its own branch stays. One that prepares something is not dropped here: its page waits for what it brings.
   */
  drop(questId: string, input: Record<string, unknown>, via: Via = 'desktop'): Quest {
    const quest = this.#require(questId);
    if (quest.accepted_at !== null) throw conflict('quest_finished', 'This quest is finished.');
    if (quest.parent_id !== null || this.#preparing(quest)) throw conflict('not_droppable', 'Only a whole quest that prepares nothing for LUDYN can be dropped.');
    const reason = typeof input['reason'] === 'string' ? input['reason'].trim() : '';
    if (reason.length > NOTE_LIMIT) throw unprocessable('reason_too_long', `The reason is longer than ${NOTE_LIMIT} characters.`);
    const parts = this.#db.prepare('SELECT * FROM quests WHERE parent_id = ? AND accepted_at IS NULL ORDER BY sequence').all(quest.id) as unknown as QuestRow[];
    const told: Array<{ memberId: string; quest: QuestRow }> = [];
    this.#db.exec('BEGIN');
    try {
      for (const one of [quest, ...parts]) {
        const working = one.holder_member_id !== null && one.delivered_at !== null ? [one.holder_member_id] : [];
        // A member that asked something and waits for the answer is told too.
        const asking = (this.#db.prepare("SELECT member_id FROM desk_items WHERE quest_id = ? AND kind = 'reply' AND handled_at IS NULL AND member_id IS NOT NULL").all(one.id) as Array<{ member_id: string }>).map((row) => row.member_id);
        for (const memberId of new Set([...working, ...asking])) told.push({ memberId, quest: one });
        this.#stamp(one, { kind: 'dropped', actor: BOSS, from: this.#holderOf(one) ?? BOSS, note: reason, via });
        this.#setHolder(one, null);
        this.#db.prepare('DELETE FROM deliveries WHERE quest_id = ?').run(one.id);
        // A member stopped on a question in its terminal still is: that stays on the desk.
        this.#db.prepare("UPDATE desk_items SET handled_at = ?, handled_how = 'dropped', handled_via = ? WHERE quest_id = ? AND handled_at IS NULL AND kind <> 'stopped'").run(this.#now(), via, one.id);
        this.#db.prepare('UPDATE quests SET accepted_at = ?1, dropped_at = ?1 WHERE id = ?2').run(this.#now(), one.id);
      }
      this.#db.exec('COMMIT');
    } catch (error) {
      this.#db.exec('ROLLBACK');
      throw error;
    }
    this.#deskChanged();
    for (const one of [...parts, quest]) {
      this.#options.questEnded?.(one.id);
      this.#announce(one.id);
    }
    for (const { memberId, quest: one } of told) if (this.#options.member(memberId)) this.notice(memberId, DROPPED_WORDS[this.#options.pictures.languageOf(memberId)](one.id, one.title, reason));
    return this.get(quest.id);
  }

  /** Told when a turn-in is sent back, wherever from (a style book draft is then void). Set by core. */
  onSentBack: (questId: string) => void = () => {};

  /**
   * The user accepts something that was turned in: the quest is finished. `seen` is the style book's own page, where
   * the difference was shown; the desk passes nothing and goes through the guard. `files`: where a service member's files
   * lie in the project now that they were taken in; they go on the stamp and to whoever is told.
   */
  accept(itemId: string, via: Via = 'desktop', seen = false, files?: string[]): Quest {
    const item = this.#openItem(itemId, 'turned-in');
    const quest = this.#require(item.quest_id!);
    if (!seen) this.acceptGuard(quest.id);
    this.#handled(item, 'accepted', via);
    this.#finish(quest, via, files);
    this.onAccepted(quest.id, item.member_id);
    if (item.service_id !== null) this.#afterServicePart(quest, item.member_name, item.snapshot, files ?? parseFiles(item.files));
    return this.get(quest.id);
  }

  /**
   * 「收下，再交給…」: the user takes what a service member made and gives the same quest, with its note and files, to
   * whoever goes on with it (the model to the programmer). The quest is not finished by this.
   */
  acceptAndGive(itemId: string, to: string, via: Via = 'desktop', placed?: string[]): Quest {
    const { item, quest, target } = this.#giveOn(itemId, to);
    if (placed === undefined) this.acceptGuard(quest.id);
    this.#handled(item, 'accepted-and-given', via);
    const files = placed ?? parseFiles(item.files);
    this.#stamp(quest, { kind: 'moved', actor: BOSS, from: BOSS, to: target.id, note: item.snapshot, files, route: 'desk', reason: 'taken-and-given', via });
    const what = quest.parent_id !== null ? 'a part for you; hand it back with kind "done"' : '⟦user⟧ took this in and gave it to you';
    this.#send(quest, target, this.#message(quest, item.member_name || BOSS, what, item.snapshot, files));
    return this.get(quest.id);
  }

  #giveOn(itemId: string, to: string): { item: DeskRow; quest: QuestRow; target: Hands } {
    const item = this.#openItem(itemId, 'turned-in');
    if (item.service_id === null) throw conflict('wrong_kind', 'Only what a service member turned in can be taken and given on.');
    const quest = this.#require(item.quest_id!);
    const target = this.#hands(to);
    if (!target) throw notFound('member_not_found', 'No such member.');
    if (target.project_id !== quest.project_id) throw unprocessable('other_project', 'A quest stays in its project.');
    if (target.id === item.service_id) throw unprocessable('same_holder', 'To have it done again, send it back.');
    return { item, quest, target };
  }

  /** Throws when acceptAndGive() would: asked before files are moved for it. */
  checkGiveOn(itemId: string, to: string): void {
    this.#giveOn(itemId, to);
  }

  // ---- what a plan does with a quest (dispatch.ts) -----------------------------------------------------------------

  /** What a plan does with a turn-in of this quest: it goes on with it, it wants a test result instead, or nothing. Set by core. */
  planOf: (questId: string) => 'takes' | 'test_result' | null = () => null;
  /** Told when a plan has a turn-in to go on with, its pictures kept. Set by core. */
  onPlanTurnIn: (questId: string) => void = () => {};

  /** The last turn-in of a quest: who made it, its words and its files. */
  lastTurnIn(questId: string): { memberId: string; note: string; files: string[] } | null {
    const row = this.#db.prepare("SELECT from_holder, note, files FROM stamps WHERE quest_id = ? AND kind = 'turned-in' ORDER BY sequence DESC LIMIT 1").get(questId) as { from_holder: string; note: string; files: string } | undefined;
    return row ? { memberId: row.from_holder, note: row.note, files: parseFiles(row.files) } : null;
  }

  /** Taken in by a plan. False: only a page of its own may take this one in, so it is put on the user's desk. */
  planTakes(questId: string, note: string): boolean {
    const quest = this.#require(questId);
    try {
      this.acceptGuard(questId);
    } catch {
      this.toUser(questId);
      return false;
    }
    this.#setHolder(quest, null);
    this.#finish(quest, 'system', [], note);
    return true;
  }

  /** Back to a member by a plan, with why; a test that is to be made again goes the same way. */
  planReturns(questId: string, memberId: string, text: string, what: 'mend' | 'testAgain'): void {
    const quest = this.#require(questId);
    const member = this.#options.member(memberId);
    if (!member) throw notFound('member_not_found', 'No such member.');
    this.#stamp(quest, { kind: what === 'mend' ? 'sent-back' : 'assigned', actor: 'system', from: BOSS, to: member.id, note: text, route: 'direct', reason: BY_PLAN, via: 'system' });
    this.#send(quest, member, this.#message(quest, 'LUDYN', what === 'mend' ? 'sent back to be done again' : 'assigned to you', text, []), what === 'mend' ? 'first' : 'last');
    if (what === 'mend') this.onSentBack(quest.id);
  }

  /** Nobody has it for now: a test, until what it tests was mended. */
  planParks(questId: string): void {
    const quest = this.#require(questId);
    this.#setHolder(quest, null);
    this.#announce(questId);
  }

  /** A turn-in a plan was going on with comes to the user's desk after all, as any turn-in does. */
  toUser(questId: string): void {
    const row = this.#db.prepare("SELECT id FROM desk_items WHERE quest_id = ? AND kind = 'turned-in' ORDER BY sequence DESC LIMIT 1").get(questId) as { id: string } | undefined;
    if (!row || this.#require(questId).accepted_at !== null) return;
    this.#db.prepare('UPDATE desk_items SET handled_at = NULL, handled_how = NULL, handled_via = NULL WHERE id = ? AND handled_how = ?').run(row.id, BY_PLAN);
    this.#announce(questId);
    this.#deskChanged();
  }

  #finish(quest: QuestRow, via: Via, files: string[] = [], byPlan: string | null = null): void {
    this.#db.prepare('UPDATE quests SET accepted_at = ? WHERE id = ?').run(this.#now(), quest.id);
    this.#stamp(quest, { kind: 'accepted', actor: byPlan === null ? BOSS : 'system', files, ...(byPlan === null ? {} : { note: byPlan, reason: BY_PLAN }), via });
    this.#options.questEnded?.(quest.id);
    // Parts still out have nowhere to come back to: they come to the user's desk.
    const out = this.#db.prepare('SELECT * FROM quests WHERE parent_id = ? AND accepted_at IS NULL').all(quest.id) as unknown as QuestRow[];
    for (const part of out) {
      const heldBy = this.#holderOf(part);
      if (heldBy === null) continue;
      this.#stamp(part, { kind: 'came-back', actor: 'system', from: heldBy, to: BOSS, reason: 'main-quest-finished', via: 'system' });
      this.#toDesk(part, { kind: 'gate', from: this.#hands(heldBy) ?? null, snapshot: '', reason: 'member-gone' });
    }
    this.#announce(quest.id);
  }

  /** The user sends something that was turned in back to be done again, with a line saying why. */
  sendBack(itemId: string, input: Record<string, unknown>, via: Via = 'desktop'): Quest {
    const item = this.#openItem(itemId, 'turned-in');
    const quest = this.#require(item.quest_id!);
    const text = typeof input['text'] === 'string' ? input['text'].trim() : '';
    if (text === '') throw unprocessable('empty_message', 'Say what should be done again.');
    const member = item.member_id ? this.#options.member(item.member_id) : this.#serviceOfItem(item);
    if (!member) throw conflict('target_gone', 'The member who turned it in is no longer there.');
    this.#handled(item, 'sent-back', via);
    this.#stamp(quest, { kind: 'sent-back', actor: BOSS, from: BOSS, to: member.id, note: text, route: 'desk', via });
    this.#send(quest, member, this.#message(quest, BOSS, 'sent back to be done again', text, []), 'first');
    this.onSentBack(quest.id);
    return this.get(quest.id);
  }

  /**
   * The user kept a note from their own play as a lesson on this quest: a stamp on its trail that links to the lesson.
   * Returns the stamp's sequence.
   */
  noteLesson(questId: string, lessonId: string, via: Via = 'desktop'): number {
    const quest = this.#require(questId);
    const sequence = this.#stamp(quest, { kind: 'lesson-noted', actor: BOSS, note: `lesson:${lessonId}`, via });
    this.#announce(questId);
    return sequence;
  }

  /**
   * The user puts a quest into a member's hands themself (a drag in the quest log), or a service member's (`serviceId`).
   * Lines do not matter. `text`: what the user wrote for who gets it, instead of the latest note.
   */
  move(questId: string, input: Record<string, unknown>, via: Via = 'desktop'): Quest {
    const quest = this.#require(questId);
    if (quest.accepted_at !== null) throw conflict('quest_finished', 'This quest is finished.');
    const target: Hands | undefined = typeof input['serviceId'] === 'string' ? this.#service(input['serviceId']) : typeof input['memberId'] === 'string' ? this.#options.member(input['memberId']) : undefined;
    if (!target) throw notFound('member_not_found', 'No such member.');
    if (target.project_id !== quest.project_id) throw unprocessable('other_project', 'A quest stays in its project.');
    if (this.#holderOf(quest) === target.id) return this.get(quest.id);
    const latest = this.#db.prepare("SELECT note, files FROM stamps WHERE quest_id = ? AND note <> '' ORDER BY sequence DESC LIMIT 1").get(quest.id) as
      | { note: string; files: string }
      | undefined;
    const said = typeof input['text'] === 'string' ? input['text'].trim() : '';
    this.#closeItemsOf(quest.id, 'moved', via);
    this.#stamp(quest, { kind: 'moved', actor: BOSS, from: this.#holderOf(quest) ?? BOSS, to: target.id, ...(said ? { note: said } : {}), route: 'desk', via });
    this.#send(quest, target, this.#message(quest, BOSS, '⟦user⟧ gave this to you', said || (latest?.note ?? quest.about), latest ? parseFiles(latest.files) : []), input['first'] === true ? 'first' : 'last');
    return this.get(quest.id);
  }

  /**
   * Puts a quest just before or just after another quest of the same project, in the quest order (quest order): what
   * waits for a member goes into its terminal in this order. Only the user does this, from LUDYN's window: members have
   * no tool for it. Finished quests are not ordered.
   */
  place(questId: string, input: Record<string, unknown>): Quest {
    const quest = this.#require(questId);
    if (quest.accepted_at !== null) throw conflict('quest_finished', 'This quest is finished.');
    const before = typeof input['before'] === 'string' ? input['before'] : null;
    const after = typeof input['after'] === 'string' ? input['after'] : null;
    if ((before === null) === (after === null)) throw unprocessable('place_needs_one', 'Give either before or after.');
    const other = this.#row((before ?? after)!);
    if (!other) throw notFound('quest_not_found', 'No such quest.');
    if (other.project_id !== quest.project_id) throw unprocessable('other_project', 'A quest stays in its project.');
    if (other.accepted_at !== null) throw conflict('quest_finished', 'That quest is finished.');
    if (other.id === quest.id) return this.get(quest.id);
    this.#putBeside(quest, other.id, after !== null);
    return this.get(quest.id);
  }

  #putBeside(quest: QuestRow, otherId: string, behind: boolean): void {
    const order = (this.#db.prepare('SELECT id FROM quests WHERE project_id = ? AND accepted_at IS NULL AND id <> ? ORDER BY position, sequence').all(quest.project_id, quest.id) as Array<{ id: string }>).map((row) => row.id);
    const at = order.indexOf(otherId) + (behind ? 1 : 0);
    order.splice(at, 0, quest.id);
    const set = this.#db.prepare('UPDATE quests SET position = ? WHERE id = ?');
    // A savepoint: this may be called inside a transaction (several cards handed out at once).
    this.#db.exec('SAVEPOINT quest_order');
    try {
      order.forEach((id, index) => set.run(index + 1, id));
    } catch (error) {
      this.#db.exec('ROLLBACK TO quest_order');
      throw error;
    } finally {
      this.#db.exec('RELEASE quest_order');
    }
    for (const id of order) this.#announce(id);
  }

  /** The quest a member is working on now: the newest one delivered to them that is still in their hands. */
  currentQuestOf(memberId: string): { id: string; projectId: string; position: number } | null {
    const row = this.#db
      .prepare('SELECT id, project_id, position FROM quests WHERE holder_member_id = ? AND accepted_at IS NULL AND delivered_at IS NOT NULL ORDER BY delivered_at DESC, sequence DESC LIMIT 1')
      .get(memberId) as { id: string; project_id: string; position: number } | undefined;
    return row ? { id: row.id, projectId: row.project_id, position: row.position } : null;
  }

  /** Changes how much stamina a quest has (minutes of members' work); null: no limit. Used stamina can be reset. */
  setStamina(questId: string, input: Record<string, unknown>, via: Via = 'desktop'): Quest {
    const root = this.#root(this.#require(questId));
    if (input['limitMs'] !== undefined) {
      const limit = input['limitMs'];
      if (limit !== null && (typeof limit !== 'number' || !Number.isFinite(limit) || limit <= 0)) throw unprocessable('invalid_stamina', 'limitMs must be a positive number or null.');
      this.#db.prepare('UPDATE quests SET stamina_ms = ? WHERE id = ?').run(limit === null ? null : Math.round(limit as number), root.id);
    }
    if (input['refill'] === true) {
      this.#db.prepare('UPDATE quests SET stamina_used_ms = 0 WHERE id = ?').run(root.id);
      this.#stamp(root, { kind: 'refilled', actor: BOSS, via });
    }
    this.#announce(root.id);
    const parts = this.#db.prepare('SELECT id FROM quests WHERE parent_id = ?').all(root.id) as Array<{ id: string }>;
    for (const { id } of parts) this.#announce(id);
    return this.get(questId);
  }

  // ---- a member that stopped (see stops.ts) ----------------------------------------------------

  /** Puts "this member has stopped" on the desk, with what its terminal shows. One open item per member and kind. */
  putStopped(memberId: string, snapshot: string, reason: 'confirm' | 'looks-like-question'): void {
    const member = this.#options.member(memberId);
    if (!member) return;
    const open = this.#db.prepare("SELECT id FROM desk_items WHERE kind = 'stopped' AND member_id = ? AND handled_at IS NULL AND reason = ?").get(memberId, reason) as { id: string } | undefined;
    if (open) {
      this.#db.prepare('UPDATE desk_items SET snapshot = ? WHERE id = ?').run(snapshot, open.id);
      this.#deskChanged();
      return;
    }
    const inHand = this.#db
      .prepare('SELECT id FROM quests WHERE holder_member_id = ? AND accepted_at IS NULL AND delivered_at IS NOT NULL ORDER BY delivered_at DESC LIMIT 1')
      .get(memberId) as { id: string } | undefined;
    this.#db
      .prepare('INSERT INTO desk_items (id, kind, project_id, quest_id, member_id, member_name, snapshot, reason, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)')
      .run(newId('dsk'), 'stopped', member.project_id, inHand?.id ?? null, member.id, member.name, snapshot, reason, this.#now());
    this.#deskChanged();
  }

  stoppedItem(itemId: string): DeskItem {
    return this.#deskOf(this.#openItem(itemId, 'stopped'));
  }

  /** The member said it again: the item shows the new last lines and says so. */
  restated(itemId: string, snapshot: string): void {
    this.#db.prepare("UPDATE desk_items SET snapshot = ?, restated = 1 WHERE id = ? AND handled_at IS NULL").run(snapshot, itemId);
    this.#deskChanged();
  }

  closeItem(itemId: string, how: string, via: Via): void {
    const row = this.#db.prepare('SELECT * FROM desk_items WHERE id = ? AND handled_at IS NULL').get(itemId) as unknown as DeskRow | undefined;
    if (row) this.#handled(row, how, via);
  }

  /** As LUDYN opens no CLI runs, so nobody stands at a question that is answered with keys. */
  closeOldStops(): void {
    for (const { member_id } of this.#db.prepare("SELECT DISTINCT member_id FROM desk_items WHERE kind = 'stopped' AND reason = 'confirm' AND handled_at IS NULL AND member_id IS NOT NULL").all() as Array<{ member_id: string }>) this.closeStopped(member_id, 'in-terminal', 'system', null, 'confirm');
  }

  /** Closes a member's open "stopped" items (of one kind, or all), except one that is being restated. */
  closeStopped(memberId: string, how: string, via: Via, except: string | null, reason: 'confirm' | 'looks-like-question' | null): void {
    const open = this.#db.prepare("SELECT * FROM desk_items WHERE kind = 'stopped' AND member_id = ? AND handled_at IS NULL").all(memberId) as unknown as DeskRow[];
    for (const item of open) {
      if (item.id === except || (reason !== null && item.reason !== reason)) continue;
      this.#handled(item, how, via);
    }
  }

  // ---- what happens around quests -----------------------------------------------------------

  /** A member's turn ended: the time it took is counted against the quest they had in hand. */
  turnEnded(memberId: string, durationMs: number): void {
    if (!(durationMs > 0)) return;
    const member = this.#options.member(memberId);
    if (member) {
      this.#db
        .prepare('INSERT INTO turns (member_id, member_name, project_id, ended_at, duration_ms) VALUES (?, ?, ?, ?, ?)')
        .run(member.id, member.name, member.project_id, this.#now(), Math.round(durationMs));
    }
    const inHand = this.#db
      .prepare('SELECT * FROM quests WHERE holder_member_id = ? AND accepted_at IS NULL AND delivered_at IS NOT NULL ORDER BY delivered_at DESC, sequence DESC LIMIT 1')
      .get(memberId) as unknown as QuestRow | undefined;
    if (!inHand) return;
    const root = this.#root(inHand);
    this.#db.prepare('UPDATE quests SET stamina_used_ms = stamina_used_ms + ? WHERE id = ?').run(Math.round(durationMs), root.id);
    this.#announce(inHand.id);
    if (root.id !== inHand.id) this.#announce(root.id);
  }

  /** A member is about to be removed: everything in their hands comes to the user's desk. */
  memberLeaving(memberId: string): void {
    const member = this.#options.member(memberId) ?? null;
    const held = this.#db.prepare('SELECT * FROM quests WHERE holder_member_id = ? AND accepted_at IS NULL').all(memberId) as unknown as QuestRow[];
    for (const quest of held) {
      this.#stamp(quest, { kind: 'came-back', actor: 'system', from: memberId, to: BOSS, reason: 'member-gone', via: 'system' });
      this.#toDesk(quest, { kind: 'gate', from: member, snapshot: '', reason: 'member-gone' });
    }
    this.#db.prepare('DELETE FROM deliveries WHERE member_id = ?').run(memberId);
  }

  /** A service member is about to be removed: what is in its hands comes to the user's desk, as when a member goes. */
  serviceLeaving(serviceId: string): void {
    const service = this.#service(serviceId) ?? null;
    const held = this.#db.prepare('SELECT * FROM quests WHERE holder_service_id = ? AND accepted_at IS NULL').all(serviceId) as unknown as QuestRow[];
    for (const quest of held) {
      this.#stamp(quest, { kind: 'came-back', actor: 'system', from: serviceId, to: BOSS, reason: 'member-gone', via: 'system' });
      this.#toDesk(quest, { kind: 'gate', from: service, snapshot: '', reason: 'member-gone' });
    }
  }

  /** How many quests wait in a member's "up next", for the lineup. */
  counts(memberId: string): { inHand: number; upNext: number } {
    const row = this.#db
      .prepare(
        `SELECT COALESCE(SUM(delivered_at IS NOT NULL), 0) AS in_hand, COALESCE(SUM(delivered_at IS NULL), 0) AS up_next
         FROM quests WHERE holder_member_id = ? AND accepted_at IS NULL`,
      )
      .get(memberId) as { in_hand: number; up_next: number };
    return { inHand: row.in_hand, upNext: row.up_next };
  }
}

/** What a member is told when a service member has the quest now. */
const withService = (name: string) => `${name} has it now. It has no terminal: ⟦user⟧ starts it, and looks at what it made first.`;

/** What a member is told when its hand-over stops on the user's desk. */
const GATE_TEXT: Record<GateReason, string> = {
  'hold-all': '⟦User⟧ has put everything on hold. It is on ⟦user⟧\'s desk until they let it through.',
  'no-line': '⟦User⟧ has not opened a line between you two yet. It is on ⟦user⟧\'s desk; they decide whether it goes on.',
  'via-me': '⟦User⟧ wants to see what goes along this line first. It is on ⟦user⟧\'s desk.',
  stamina: 'This quest has used up its stamina. It is on ⟦user⟧\'s desk; they decide whether it goes on.',
  'cross-project': 'That member is in another project. It is on ⟦user⟧\'s desk.',
  'member-gone': 'It is on ⟦user⟧\'s desk.',
};
