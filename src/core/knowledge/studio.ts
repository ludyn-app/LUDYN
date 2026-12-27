import { randomBytes } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import type { DatabaseSync } from 'node:sqlite';
import { conflict, notFound, unprocessable } from '../errors.ts';
import type { EventHub } from '../events.ts';
import { runGit } from '../people/git.ts';
import type { KnowledgeSearch } from './search.ts';
import type { Anchor, LessonContent, LessonKind, Reach, TriggerMatch } from './shelf.ts';
import type { Source } from './sources.ts';

// The studio shelf: lessons the user carried beyond the project they were written in, kept by this user on this
// computer and in no project. Each is a snapshot of the original as the user saw it when placing it (3-A: every one
// goes through the user); the original stays on its own project's shelf, and a later change there is shown, never
// followed by itself.

/** The ref prefix of a studio lesson's id: `lesson:stl_…`. */
export const STUDIO_PREFIX = 'stl_';
/** Doubted in this many projects, the desk asks whether to take its reach back. */
export const DOUBTED_PROJECTS = 2;

/** A source as kept in a snapshot: file and commit sources say where they were, in the origin, and what they quoted. */
export interface SnapshotSource extends Source {
  /** "<origin project>: <path>@<commit>" for a file (the origin's commit when placed), "<origin project>: <commit>" for a commit. */
  origin?: string;
  /** The quoted lines as they were when placed (a file source with a range). */
  quote?: string;
}

export interface Snapshot {
  claim: string;
  detail: string;
  title: string;
  kind: LessonKind;
  situation: string;
  trigger: string;
  triggerMatch: TriggerMatch | null;
  anchors: Anchor[];
  sources: SnapshotSource[];
}

interface StudioRow {
  id: string;
  source_lesson_id: string;
  origin_project_id: string;
  origin_name: string;
  origin_removed: number;
  reach: 'engine' | 'all';
  engine: string;
  snapshot: string;
  snapshot_version: number;
  decided_version: number;
  state: 'active' | 'retired';
  placed_at: string;
}

/** What the studio needs of the project shelf and the projects. */
export interface StudioOptions {
  db: DatabaseSync;
  events: EventHub;
  search: KnowledgeSearch;
  /** The original lesson: its project, version, trust, state, read sites, and its content at that version; null when gone. */
  lesson(lessonId: string): { projectId: string; version: number; trust: string; state: string; readSites: string[]; content: LessonContent } | null;
  isStyleReference(lessonId: string): boolean;
  projectExists(projectId: string): boolean;
  projectName(projectId: string): string;
  projectFolder(projectId: string): string | undefined;
  /** The project's engine code (`unity-6`), '' when none is known. */
  projectEngine(projectId: string): string;
  member(memberId: string): { id: string; name: string; project_id: string } | undefined;
  now?: () => number;
}

/** A studio lesson as a project's brief and search use it. */
export interface StudioEntry {
  id: string;
  placedAt: string;
  originName: string;
  originRemoved: boolean;
  content: LessonContent;
}

export class StudioShelf {
  #o: StudioOptions;
  #db: DatabaseSync;

  constructor(options: StudioOptions) {
    this.#o = options;
    this.#db = options.db;
  }

  #now(): string {
    return new Date(this.#o.now?.() ?? Date.now()).toISOString();
  }

  static isStudioId(id: string): boolean {
    return id.startsWith(STUDIO_PREFIX);
  }

  #row(id: string): StudioRow {
    const row = this.#db.prepare('SELECT * FROM studio_lessons WHERE id = ?').get(id) as StudioRow | undefined;
    if (!row) throw notFound('studio_lesson_not_found', 'No lesson on the studio shelf has this ID.');
    return row;
  }

  #content(row: StudioRow): LessonContent {
    const snapshot = JSON.parse(row.snapshot) as Snapshot;
    return { ...snapshot, reach: row.reach, relatesTo: [], supersedes: null };
  }

  #announce(): void {
    this.#o.events.publish('studio.changed', 'studio', {});
    this.#o.events.publish('desk.changed', 'studio', {});
  }

  /** Why a lesson cannot be carried beyond its project now, or null. */
  #refusal(lessonId: string, reach: Reach): { code: string; message: string } | null {
    const lesson = this.#o.lesson(lessonId);
    if (!lesson) return { code: 'lesson_not_found', message: 'No such lesson.' };
    if (this.#o.isStyleReference(lessonId)) return { code: 'style_reference', message: "A style book's lesson is this game's style, not something for other projects." };
    if (lesson.trust !== 'confirmed' && lesson.readSites.length > 0) return { code: 'read_sites', message: 'Written in a turn that read external sites, and not confirmed: it cannot leave its project.' };
    if (lesson.trust !== 'confirmed' || lesson.state !== 'active') return { code: 'not_confirmed', message: 'Only a confirmed lesson in force can be carried beyond its project.' };
    if (reach === 'engine' && this.#o.projectEngine(lesson.projectId) === '') return { code: 'engine_unknown', message: "Its project's engine is not known; choose the engine in the project's settings, or carry it to every project." };
    if (this.#db.prepare("SELECT 1 FROM studio_lessons WHERE source_lesson_id = ? AND state = 'active'").get(lessonId)) return { code: 'already_in_studio', message: 'This lesson is on the studio shelf already.' };
    return null;
  }

  /**
   * The snapshot placing a lesson would keep (what the user reads before placing it): its claim, detail, fields and
   * anchors as they are, and its sources with where they were in the origin and the lines quoted.
   */
  async snapshotOf(lessonId: string): Promise<{ snapshot: Snapshot; version: number; originProjectId: string; originName: string; engine: string }> {
    const lesson = this.#o.lesson(lessonId);
    if (!lesson) throw notFound('lesson_not_found', 'No such lesson.');
    const folder = this.#o.projectFolder(lesson.projectId);
    const originName = this.#o.projectName(lesson.projectId);
    let head = '';
    if (folder && existsSync(path.join(folder, '.git'))) {
      const result = await runGit(folder, ['rev-parse', '--short=12', 'HEAD'], { profile: 'user' }).catch(() => null);
      if (result && result.code === 0) head = result.stdout.toString('utf8').trim();
    }
    const sources: SnapshotSource[] = lesson.content.sources.map((source) => {
      if (source.kind === 'file' || source.kind === 'doc') {
        let quote: string | undefined;
        if (folder && source.range) {
          const full = path.resolve(folder, source.ref);
          try {
            if (existsSync(full)) quote = readFileSync(full, 'utf8').split(/\r?\n/).slice(source.range.from - 1, source.range.to).join('\n');
          } catch {
            quote = undefined;
          }
        }
        const where = `${source.ref}${source.range ? `#L${source.range.from}-L${source.range.to}` : ''}${head ? `@${head}` : ''}`;
        return { ...source, origin: `${originName}: ${where}`, ...(quote !== undefined ? { quote } : {}) };
      }
      if (source.kind === 'commit') return { ...source, origin: `${originName}: ${source.ref}` };
      return { ...source };
    });
    const { claim, detail, title, kind, situation, trigger, triggerMatch, anchors } = lesson.content;
    return { snapshot: { claim, detail, title, kind, situation, trigger, triggerMatch, anchors, sources }, version: lesson.version, originProjectId: lesson.projectId, originName, engine: this.#o.projectEngine(lesson.projectId) };
  }

  /** Places a lesson on the studio shelf with this reach: the user's press. */
  async place(lessonId: string, reachInput: unknown): Promise<ReturnType<StudioShelf['view']>> {
    const reach = String(reachInput ?? '');
    if (reach !== 'engine' && reach !== 'all') throw unprocessable('invalid_reach', 'reach is engine or all.');
    const refused = this.#refusal(lessonId, reach);
    if (refused) throw refused.code === 'lesson_not_found' ? notFound(refused.code, refused.message) : conflict(refused.code, refused.message);
    const taken = await this.snapshotOf(lessonId);
    const id = `${STUDIO_PREFIX}${randomBytes(8).toString('hex')}`;
    this.#db
      .prepare('INSERT INTO studio_lessons (id, source_lesson_id, origin_project_id, origin_name, reach, engine, snapshot, snapshot_version, decided_version, placed_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)')
      .run(id, lessonId, taken.originProjectId, taken.originName, reach, reach === 'engine' ? taken.engine : '', JSON.stringify(taken.snapshot), taken.version, taken.version, this.#now());
    this.#index(this.#row(id));
    this.#announce();
    return this.view(id);
  }

  /** Confirmed lessons of a project whose writer proposed a reach beyond it, not placed yet: the digest's own section. */
  proposals(projectId: string): Array<{ lessonId: string; title: string; claim: string; reach: Reach; refused: string | null }> {
    const rows = this.#db.prepare("SELECT id FROM lessons WHERE project_id = ? AND trust = 'confirmed' AND state = 'active' ORDER BY created_at").all(projectId) as Array<{ id: string }>;
    return rows.flatMap(({ id }) => {
      const lesson = this.#o.lesson(id);
      if (!lesson || lesson.content.reach === 'project') return [];
      if (this.#db.prepare('SELECT 1 FROM studio_lessons WHERE source_lesson_id = ?').get(id)) return [];
      const refused = this.#refusal(id, lesson.content.reach);
      return [{ lessonId: id, title: lesson.content.title, claim: lesson.content.claim, reach: lesson.content.reach, refused: refused?.code ?? null }];
    });
  }

  /** The studio lesson placed from this lesson (any state), or null. */
  placedFrom(lessonId: string): { id: string; reach: 'engine' | 'all'; state: 'active' | 'retired' } | null {
    const row = this.#db.prepare('SELECT id, reach, state FROM studio_lessons WHERE source_lesson_id = ? ORDER BY placed_at DESC LIMIT 1').get(lessonId) as { id: string; reach: 'engine' | 'all'; state: 'active' | 'retired' } | undefined;
    return row ?? null;
  }

  #changed(row: StudioRow): boolean {
    if (row.source_lesson_id === '') return false;
    const lesson = this.#o.lesson(row.source_lesson_id);
    return lesson !== null && lesson.version > row.decided_version;
  }

  #doubts(id: string): Array<{ projectId: string; memberName: string; reason: string; at: string }> {
    const rows = this.#db.prepare('SELECT project_id, member_id, reason, at FROM studio_doubts WHERE studio_lesson_id = ? ORDER BY at').all(id) as Array<{ project_id: string; member_id: string; reason: string; at: string }>;
    return rows.map((row) => ({ projectId: row.project_id, memberName: this.#o.member(row.member_id)?.name ?? '', reason: row.reason, at: row.at }));
  }

  view(id: string) {
    const row = this.#row(id);
    const content = this.#content(row);
    const doubts = this.#doubts(id);
    return {
      id: row.id,
      engine: row.engine,
      state: row.state,
      placedAt: row.placed_at,
      origin: { projectId: row.origin_project_id, name: row.origin_name, removed: row.origin_removed === 1, lessonId: row.source_lesson_id || null },
      // The original changed since the user last decided (原專案改過了): its version now, else null.
      originChanged: this.#changed(row) ? (this.#o.lesson(row.source_lesson_id)?.version ?? null) : null,
      snapshotVersion: row.snapshot_version,
      doubts,
      doubtedIn: new Set(doubts.map((doubt) => doubt.projectId)).size,
      ...content,
    };
  }

  /** The studio shelf (設定 → 工作室書架): newest first; `forProject` only what reaches that project now. */
  list(filter: { forProject?: string; originProjectId?: string; kind?: string } = {}) {
    const rows = this.#db.prepare('SELECT * FROM studio_lessons ORDER BY placed_at DESC, id').all() as unknown as StudioRow[];
    return rows
      .filter((row) => (filter.originProjectId ? row.origin_project_id === filter.originProjectId : true))
      .filter((row) => (filter.forProject ? this.#reaches(row, filter.forProject) : true))
      .map((row) => this.view(row.id))
      .filter((view) => (filter.kind ? view.kind === filter.kind : true));
  }

  /** Changes the reach, retires or brings back, or decides on a change in the original: follow it (a new snapshot) or not. */
  async change(id: string, input: Record<string, unknown>): Promise<ReturnType<StudioShelf['view']>> {
    const row = this.#row(id);
    if (input['reach'] !== undefined) {
      const reach = String(input['reach']);
      if (reach !== 'engine' && reach !== 'all') throw unprocessable('invalid_reach', 'reach is engine or all.');
      let engine = row.engine;
      if (reach === 'engine' && engine === '') {
        engine = row.origin_removed === 0 && this.#o.projectExists(row.origin_project_id) ? this.#o.projectEngine(row.origin_project_id) : '';
        if (engine === '') throw conflict('engine_unknown', "The engine of the project it came from is not known; it can reach every project only.");
      }
      this.#db.prepare('UPDATE studio_lessons SET reach = ?, engine = ? WHERE id = ?').run(reach, reach === 'engine' ? engine : row.engine, id);
    }
    if (input['state'] !== undefined) {
      const state = String(input['state']);
      if (state !== 'active' && state !== 'retired') throw unprocessable('invalid_state', 'state is active or retired.');
      this.#db.prepare('UPDATE studio_lessons SET state = ? WHERE id = ?').run(state, id);
    }
    if (input['originChange'] !== undefined) {
      const answer = String(input['originChange']);
      if (answer !== 'follow' && answer !== 'keep') throw unprocessable('invalid_origin_change', 'originChange is follow or keep.');
      const lesson = row.source_lesson_id ? this.#o.lesson(row.source_lesson_id) : null;
      if (!lesson || lesson.version <= row.decided_version) throw conflict('origin_not_changed', 'The original has not changed since.');
      if (answer === 'follow') {
        const taken = await this.snapshotOf(row.source_lesson_id);
        this.#db.prepare('UPDATE studio_lessons SET snapshot = ?, snapshot_version = ?, decided_version = ? WHERE id = ?').run(JSON.stringify(taken.snapshot), taken.version, taken.version, id);
      } else {
        this.#db.prepare('UPDATE studio_lessons SET decided_version = ? WHERE id = ?').run(lesson.version, id);
      }
    }
    this.#index(this.#row(id));
    this.#announce();
    return this.view(id);
  }

  /** Whether a studio lesson reaches this project now: in force, its reach fits, not its own origin, not doubted there. */
  #reaches(row: StudioRow, projectId: string): boolean {
    if (row.state !== 'active') return false;
    if (row.origin_removed === 0 && row.origin_project_id === projectId) return false;
    if (row.reach === 'engine' && (row.engine === '' || this.#o.projectEngine(projectId) !== row.engine)) return false;
    return !this.#db.prepare('SELECT 1 FROM studio_doubts WHERE studio_lesson_id = ? AND project_id = ?').get(row.id, projectId);
  }

  reaches(id: string, projectId: string): boolean {
    const row = this.#db.prepare('SELECT * FROM studio_lessons WHERE id = ?').get(id) as StudioRow | undefined;
    return row !== undefined && this.#reaches(row, projectId);
  }

  /** The studio lessons that reach a project now, as the brief and search use them; oldest placed first. */
  reachingIn(projectId: string): StudioEntry[] {
    const rows = this.#db.prepare("SELECT * FROM studio_lessons WHERE state = 'active' ORDER BY placed_at, id").all() as unknown as StudioRow[];
    return rows.filter((row) => this.#reaches(row, projectId)).map((row) => ({ id: row.id, placedAt: row.placed_at, originName: row.origin_name, originRemoved: row.origin_removed === 1, content: this.#content(row) }));
  }

  entry(id: string): StudioEntry {
    const row = this.#row(id);
    return { id: row.id, placedAt: row.placed_at, originName: row.origin_name, originRemoved: row.origin_removed === 1, content: this.#content(row) };
  }

  /** Member tool `pull_from_shelf` for `lesson:stl_…`: the snapshot, said to be the studio's, with its origin. */
  pull(projectId: string, id: string) {
    if (!this.reaches(id, projectId)) throw notFound('not_found', 'Nothing on the Shelf has that ref.');
    const entry = this.entry(id);
    const { kind: lessonKind, ...rest } = entry.content;
    return { ref: `lesson:${id}`, kind: 'lesson', lessonKind, source: 'studio', origin: { project: entry.originName, removed: entry.originRemoved }, trust: 'confirmed', note: 'From the studio shelf: written in another project. Its file and commit sources are where they were there, not files of this project.', ...rest };
  }

  /** A member doubts a studio lesson (raise_doubt): it stops reaching the member's project; elsewhere it stays. */
  doubt(memberId: string, id: string, reasonInput: unknown): { lessonId: string; projects: number } {
    const member = this.#o.member(memberId);
    if (!member || !this.reaches(id, member.project_id)) throw unprocessable('invalid_ref', 'That lesson does not reach your project.');
    const reason = String(reasonInput ?? '').trim();
    if (reason === '' || [...reason].length > 200) throw unprocessable('invalid_reason', 'A reason of 1 to 200 characters is needed.');
    this.#db.prepare('INSERT INTO studio_doubts (id, studio_lesson_id, project_id, member_id, reason, at) VALUES (?, ?, ?, ?, ?, ?)').run(`sdb_${randomBytes(6).toString('hex')}`, id, member.project_id, memberId, reason, this.#now());
    this.#o.events.publish('shelf.changed', member.project_id, { projectId: member.project_id });
    this.#announce();
    return { lessonId: id, projects: this.#doubtedIn(id) };
  }

  /**
   * The boss said a studio lesson did it when sending a quest back here: like a member's doubt, it stops reaching this
   * project; the lesson in its own project is not touched.
   */
  doubtByBoss(projectId: string, id: string, reason: string): void {
    if (!this.reaches(id, projectId)) throw unprocessable('invalid_ref', 'That lesson does not reach this project.');
    this.#db.prepare('INSERT INTO studio_doubts (id, studio_lesson_id, project_id, member_id, reason, at) VALUES (?, ?, ?, ?, ?, ?)').run(`sdb_${randomBytes(6).toString('hex')}`, id, projectId, 'boss', reason === '' ? '-' : reason, this.#now());
    this.#o.events.publish('shelf.changed', projectId, { projectId });
    this.#announce();
  }

  #doubtedIn(id: string): number {
    return (this.#db.prepare('SELECT COUNT(DISTINCT project_id) AS n FROM studio_doubts WHERE studio_lesson_id = ?').get(id) as { n: number }).n;
  }

  /** The desk's lines: a studio lesson doubted in DOUBTED_PROJECTS or more projects, while it still reaches beyond. */
  deskLines(): Array<{ kind: 'studio_doubted'; lessonId: string; title: string; projects: number }> {
    const rows = this.#db.prepare("SELECT studio_lesson_id AS id, COUNT(DISTINCT project_id) AS n FROM studio_doubts JOIN studio_lessons s ON s.id = studio_lesson_id WHERE s.state = 'active' GROUP BY studio_lesson_id HAVING n >= ?").all(DOUBTED_PROJECTS) as Array<{ id: string; n: number }>;
    return rows.map((row) => ({ kind: 'studio_doubted' as const, lessonId: row.id, title: this.entry(row.id).content.title, projects: row.n }));
  }

  /** How many studio lessons reach a project now (the line at the top of its shelf). */
  countFor(projectId: string): number {
    return this.reachingIn(projectId).length;
  }

  /**
   * The line atop a project's shelf, and whether the user said 知道了 to it: kept with the project's marks in the database
   * (not the window's storage, which a new profile or a reinstall loses).
   */
  line(projectId: string): { count: number; seen: boolean } {
    const seen = this.#db.prepare("SELECT 1 FROM knowledge_marks WHERE project_id = ? AND name = 'studio-line-seen'").get(projectId) !== undefined;
    return { count: this.countFor(projectId), seen };
  }

  lineSeen(projectId: string): void {
    this.#db.prepare("INSERT INTO knowledge_marks (project_id, name, value) VALUES (?, 'studio-line-seen', ?) ON CONFLICT (project_id, name) DO UPDATE SET value = excluded.value").run(projectId, this.#now());
  }

  /**
   * Its origin project was removed: the studio's lessons stay, their origin marked removed. Deleted with what it
   * learned: the link to the original goes too. Archived: kept, for the archive may come back.
   */
  originRemoved(projectId: string, deleted: boolean): void {
    const changed = this.#db.prepare(`UPDATE studio_lessons SET origin_removed = 1${deleted ? ", source_lesson_id = ''" : ''} WHERE origin_project_id = ?`).run(projectId).changes;
    // Nothing of it on the studio shelf: nothing changed, nothing pushed.
    if (Number(changed) > 0) this.#announce();
  }

  /** An archive came back into a new project: the lessons placed from it point at their origin again. */
  originRestored(archivedProjectId: string, projectId: string): void {
    const changed = this.#db.prepare("UPDATE studio_lessons SET origin_project_id = ?, origin_name = ?, origin_removed = 0 WHERE origin_project_id = ? AND source_lesson_id <> ''").run(projectId, this.#o.projectName(projectId), archivedProjectId).changes;
    if (Number(changed) > 0) this.#announce();
  }

  /** Search: each studio lesson is indexed once, under no project (''); a project filters what reaches it. */
  #index(row: StudioRow): void {
    const content = this.#content(row);
    this.#o.search.index('studio_lesson', row.id, '', [content.title, content.claim, content.situation, content.trigger, content.detail, ...content.anchors.map((anchor) => anchor.value)].join('\n'));
  }

  /** The studio lessons reaching a project that a question finds, best first. */
  find(projectId: string, query: string, alsoPhrasedAs: string[], limit: number): string[] {
    return this.#o.search
      .search('', query, { entity: 'studio_lesson', alsoPhrasedAs, limit: limit * 4, top: limit * 4 })
      .map((hit) => hit.entityId)
      .filter((id) => this.reaches(id, projectId))
      .slice(0, limit);
  }
}
