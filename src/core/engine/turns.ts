import type { DatabaseSync } from 'node:sqlite';
import type { EngineHolder, EngineScene, EngineWait } from '../../shared/api-types.ts';
import { newId } from '../ids.ts';
import type { Clearance, EngineCall } from '../own-tools/own-tools.ts';
import type { EngineLook, Engines } from './engines.ts';
import { say, whyWords, type Language, type Trouble } from './say.ts';
import { gradeOfCall, KEEPS_CONTENT, leavesScene, PLAY } from './unity-grades.ts';

// Who may change things in the editor. One member at a time, with a quest in hand; everybody may look. LUDYN saves
// nothing and discards nothing for anyone: unsaved changes stop a turn from being taken, given back or turned in, and
// the one whose they are deals with them.

/** A turn nobody used for this long ends, if nothing is unsaved or running. */
export const IDLE_MS = 15 * 60_000;
/** How often the editor is asked while a turn, or a member's wait, stands. */
export const WATCH_MS = 15_000;

export interface TurnRow {
  id: string;
  project_id: string;
  member_id: string;
  session_id: string | null;
  quest_id: string;
  taken_at: string;
  last_at: string;
  started_play: number;
  ticking: number;
  changed: number;
  ended_at: string | null;
  ended_why: EndedWhy | null;
}
type EndedWhy = 'given_back' | 'handed_over' | 'session_ended' | 'recalled' | 'idle' | 'disconnected' | 'restarted';

export interface TurnsDeps {
  db: DatabaseSync;
  engines: Engines;
  projectOf(memberId: string): string | undefined;
  currentQuestOf(memberId: string): { id: string; projectId: string } | null;
  /** Whether the quest is in this member's hands and not finished. */
  holdsQuest(memberId: string, questId: string): boolean;
  /** Whether the quest's files are in a folder of its own. */
  onOwnBranch(questId: string): boolean;
  runningSessionOf(memberId: string): string | undefined;
  nameOf(memberId: string): string;
  languageOf(memberId: string): Language;
  askClearance(memberId: string, tool: string, args: Record<string, unknown>): Promise<Clearance>;
  idleMs?: number;
  watchMs?: number;
}

const dirtyNames = (scenes: EngineScene[] | null): string[] => (scenes ?? []).filter((scene) => scene.isDirty).map((scene) => scene.path || scene.name || '?');
/** What a clearance was given for: the open scenes and whether each is saved. */
const picture = (look: EngineLook): string => JSON.stringify([look.scenes, look.playing]);

export class EngineTurns {
  readonly #deps: TurnsDeps;
  readonly #waits = new Map<string, EngineWait & { questId: string }>();
  /** Calls under way for a project, the wait for a clearance included: such a turn is not idle. */
  readonly #busy = new Map<string, number>();
  readonly #timer: ReturnType<typeof setInterval>;

  constructor(deps: TurnsDeps) {
    this.#deps = deps;
    // A turn does not outlive LUDYN: the sessions it belonged to are gone.
    deps.db.prepare("UPDATE engine_turns SET ended_at = ?, ended_why = 'restarted' WHERE ended_at IS NULL").run(new Date().toISOString());
    this.#timer = setInterval(() => void this.watch().catch(() => undefined), deps.watchMs ?? WATCH_MS);
    this.#timer.unref();
  }

  close(): void {
    clearInterval(this.#timer);
  }

  // ---- who has it -------------------------------------------------------------------------------------------------

  /** The turn that stands, or undefined. One whose quest was handed on, or whose session ended, ends here. */
  holder(projectId: string): TurnRow | undefined {
    const row = this.#deps.db.prepare('SELECT * FROM engine_turns WHERE project_id = ? AND ended_at IS NULL').get(projectId) as TurnRow | undefined;
    if (!row) return undefined;
    if (!this.#deps.engines.linkOf(projectId)) this.#end(row, 'disconnected');
    else if (!this.#deps.holdsQuest(row.member_id, row.quest_id)) this.#end(row, 'handed_over');
    else if (row.session_id !== null && this.#deps.runningSessionOf(row.member_id) !== row.session_id) this.#end(row, 'session_ended');
    else return row;
    return undefined;
  }

  #mine(memberId: string, projectId: string): TurnRow | undefined {
    const row = this.holder(projectId);
    return row?.member_id === memberId ? row : undefined;
  }

  #end(row: TurnRow, why: EndedWhy): void {
    this.#deps.db.prepare('UPDATE engine_turns SET ended_at = ?, ended_why = ? WHERE id = ?').run(new Date().toISOString(), why, row.id);
    if (row.ticking) void this.#tick(row, false);
    this.#deps.engines.changed(row.project_id);
  }

  /** The editor keeps going without focus while a member's run lasts (official: editor set_auto_tick; an editor setting, not the project's). */
  async #tick(row: TurnRow, on: boolean): Promise<void> {
    this.#deps.db.prepare('UPDATE engine_turns SET ticking = ? WHERE id = ?').run(on ? 1 : 0, row.id);
    // Not possible: the picture's own check of the frames says so later.
    await this.#deps.engines.ask(row.project_id, 'editor_set_auto_tick', { enabled: on, persist: false }).catch(() => undefined);
  }

  /** The user takes it back. Nothing is done in the editor; nothing more is relayed. */
  recall(projectId: string): void {
    const row = this.holder(projectId);
    if (row) this.#end(row, 'recalled');
  }

  view(projectId: string): { holder: EngineHolder | null; wait: EngineWait | null } {
    const row = this.holder(projectId);
    const wait = this.#wait(projectId);
    return {
      holder: row ? { memberId: row.member_id, name: this.#deps.nameOf(row.member_id), questId: row.quest_id, takenAt: row.taken_at } : null,
      wait: wait ? { memberId: wait.memberId, name: wait.name, why: wait.why, at: wait.at } : null,
    };
  }

  // ---- a member's tools -------------------------------------------------------------------------------------------

  async status(memberId: string): Promise<Record<string, unknown>> {
    const projectId = this.#deps.projectOf(memberId) ?? '';
    const language = this.#deps.languageOf(memberId);
    const look = await this.#deps.engines.look(projectId);
    const row = this.holder(projectId);
    return {
      state: look.state,
      means: whyWords(look.state, language),
      editor: row ? (row.member_id === memberId ? 'yours' : this.#deps.nameOf(row.member_id)) : 'free',
      running: look.playing,
      unsaved: look.scenes === null ? null : dirtyNames(look.scenes),
    };
  }

  async take(memberId: string): Promise<{ result: 'yours' | 'refused'; reason: string }> {
    const language = this.#deps.languageOf(memberId);
    const projectId = this.#deps.projectOf(memberId) ?? '';
    const refused = (reason: string) => ({ result: 'refused' as const, reason });
    if (!this.#deps.engines.linkOf(projectId)) return refused(say('notNow', language, whyWords('not_connected', language)));
    const quest = this.#deps.currentQuestOf(memberId);
    if (!quest || quest.projectId !== projectId) return refused(say('needQuest', language));
    if (this.#deps.onOwnBranch(quest.id)) return refused(say('ownBranch', language));
    /** Someone else's turn stands in the way; a member's own turn for an earlier quest does not. */
    const other = () => {
      const row = this.holder(projectId);
      return row && row.member_id !== memberId ? row : undefined;
    };
    if (this.#mine(memberId, projectId)?.quest_id === quest.id) return { result: 'yours', reason: say('youHaveIt', language) };
    const inTheWay = other();
    if (inTheWay) return refused(say('taken', language, this.#deps.nameOf(inTheWay.member_id)));
    const look = await this.#deps.engines.lookNow(projectId);
    const trouble = troubleOf(look);
    if (trouble) {
      this.#waits.set(projectId, { memberId, name: this.#deps.nameOf(memberId), why: trouble, at: new Date().toISOString(), questId: quest.id });
      this.#deps.engines.changed(projectId);
      return refused(say('notNow', language, whyWords(trouble, language)));
    }
    // Nothing below waits: two members asking at once cannot both get here with it free.
    const meanwhile = other();
    if (meanwhile) return refused(say('taken', language, this.#deps.nameOf(meanwhile.member_id)));
    if (!this.#deps.engines.linkOf(projectId)) return refused(say('notNow', language, whyWords('not_connected', language)));
    if (!this.#deps.holdsQuest(memberId, quest.id)) return refused(say('needQuest', language));
    const earlier = this.#mine(memberId, projectId);
    if (earlier) this.#end(earlier, 'given_back');
    const now = new Date().toISOString();
    this.#deps.db
      .prepare('INSERT INTO engine_turns (id, project_id, member_id, session_id, quest_id, taken_at, last_at) VALUES (?, ?, ?, ?, ?, ?, ?)')
      .run(newId('egt'), projectId, memberId, this.#deps.runningSessionOf(memberId) ?? null, quest.id, now, now);
    this.#waits.delete(projectId);
    this.#deps.engines.changed(projectId);
    return { result: 'yours', reason: say('youHaveIt', language) };
  }

  async giveBack(memberId: string): Promise<{ result: 'given_back' | 'refused'; reason: string }> {
    const language = this.#deps.languageOf(memberId);
    const projectId = this.#deps.projectOf(memberId) ?? '';
    const row = this.#mine(memberId, projectId);
    if (!row) return { result: 'refused', reason: say('notYours', language) };
    const look = await this.#deps.engines.lookNow(projectId);
    const left = this.#left(row, look);
    if (left === 'playing') return { result: 'refused', reason: say('stopFirst', language) };
    if (left !== null) return { result: 'refused', reason: say('saveFirst', language, left.join(', ')) };
    if (this.#mine(memberId, projectId)?.id === row.id) this.#end(row, 'given_back');
    return { result: 'given_back', reason: say('givenBack', language) };
  }

  /** What the member would leave behind: its own run, or the unsaved scenes. An editor that cannot be asked: nothing known. */
  #left(row: TurnRow, look: EngineLook): 'playing' | string[] | null {
    if (look.state !== 'ready') return null;
    if (look.playing && this.#started(row)) return 'playing';
    const dirty = dirtyNames(look.scenes);
    return dirty.length > 0 ? dirty : null;
  }

  #started(row: TurnRow): boolean {
    return (this.#deps.db.prepare('SELECT started_play FROM engine_turns WHERE id = ?').get(row.id) as { started_play: number } | undefined)?.started_play === 1;
  }

  // ---- turning in -------------------------------------------------------------------------------------------------

  /**
   * Before a quest is turned in: only for the member who has the editor now, for that very quest. `refuse`: why not;
   * `note`: the editor could not be asked. Null for everyone and everything else, without asking anything.
   */
  async beforeTurnIn(memberId: string, questId: string): Promise<{ refuse: string } | { note: string } | null> {
    const projectId = this.#deps.projectOf(memberId);
    const row = projectId ? this.#mine(memberId, projectId) : undefined;
    if (!row || row.quest_id !== questId) return null;
    const language = this.#deps.languageOf(memberId);
    const look = await this.#deps.engines.lookNow(row.project_id);
    if (look.state !== 'ready' || look.scenes === null) return { note: say('turnInUnchecked', language) };
    const left = this.#left(row, look);
    if (left === 'playing') return { refuse: say('turnInPlaying', language) };
    return left === null ? null : { refuse: say('turnInUnsaved', language, left.join(', ')) };
  }

  /** Whether anything was changed in the engine for this quest. */
  changedFor(questId: string): boolean {
    return this.#deps.db.prepare('SELECT 1 FROM engine_turns WHERE quest_id = ? AND changed = 1 LIMIT 1').get(questId) !== undefined;
  }

  // ---- a relayed call ---------------------------------------------------------------------------------------------

  /**
   * Whether a member's call goes on to the editor: null when it does, else what the member reads. Every check is made
   * again after the user's clearance, which may take minutes. With null, `after` must follow.
   */
  async gate(call: EngineCall): Promise<string | null> {
    const language = this.#deps.languageOf(call.memberId);
    const { projectId } = call;
    if (this.#deps.projectOf(call.memberId) !== projectId) return say('takeFirst', language);
    this.#busy.set(projectId, (this.#busy.get(projectId) ?? 0) + 1);
    let goes = false;
    try {
      const no = await this.#gate(call, language);
      goes = no === null;
      return no;
    } finally {
      if (!goes) this.#done(projectId);
    }
  }

  async #gate(call: EngineCall, language: Language): Promise<string | null> {
    const grade = gradeOfCall(call.mark, call.args);
    const { projectId, memberId } = call;
    if (grade !== 'read_only' && !this.#mine(memberId, projectId)) return say('takeFirst', language);
    const look = await this.#deps.engines.lookNow(projectId);
    if (grade === 'read_only') return look.state === 'ready' || look.state === 'busy' ? null : say('notNow', language, whyWords(look.state, language));
    const no = this.#stands(call, look, language);
    if (no !== null) return no;
    if (grade === 'heavy') {
      const slip = await this.#deps.askClearance(memberId, call.tool, call.args);
      if (slip.allowed !== true) return say('notCleared', language);
      call.slip = slip;
      const now = await this.#deps.engines.lookNow(projectId);
      const still = this.#stands(call, now, language);
      // The slip was for the scenes as they were then: other ones now, and the card says so.
      if (now.scenes !== null && JSON.stringify(now.scenes) !== JSON.stringify(look.scenes)) slip.voided('scene');
      if (still !== null) return still;
      if (picture(now) !== picture(look)) return say('changedMeanwhile', language);
    }
    const row = this.#mine(memberId, projectId);
    if (!row) return say('takeFirst', language);
    if (call.tool === PLAY.start) {
      await this.#tick(row, true);
      if (!this.#mine(memberId, projectId)) return say('takeFirst', language);
    }
    return null;
  }

  #stands(call: EngineCall, look: EngineLook, language: Language): string | null {
    const row = this.#mine(call.memberId, call.projectId);
    if (!row) return say('takeFirst', language);
    if (look.state !== 'ready') return say('notNow', language, whyWords(look.state, language));
    // Stopped by the user in the editor: the next run is not this member's until it starts one.
    if (!look.playing && row.started_play) this.#deps.db.prepare('UPDATE engine_turns SET started_play = 0 WHERE id = ?').run(row.id);
    if (look.playing) {
      if (call.tool !== PLAY.stop && call.tool !== PLAY.pause) return say('stopFirst', language);
      if (!row.started_play) return say('notYourRun', language);
    }
    if (leavesScene(call.tool, call.args)) {
      if (look.scenes === null) return say('notNow', language, whyWords('unknown_scenes', language));
      const dirty = dirtyNames(look.scenes);
      if (dirty.length > 0) return say('saveFirst', language, dirty.join(', '));
    }
    return null;
  }

  /** The call came back (or did not). */
  after(call: EngineCall, ok: boolean): void {
    this.#done(call.projectId);
    const row = this.holder(call.projectId);
    if (row?.member_id !== call.memberId) return;
    const { db } = this.#deps;
    db.prepare('UPDATE engine_turns SET last_at = ? WHERE id = ?').run(new Date().toISOString(), row.id);
    if (call.tool === PLAY.start) {
      if (ok) db.prepare('UPDATE engine_turns SET started_play = 1 WHERE id = ?').run(row.id);
      else void this.#tick(row, false);
    } else if (call.tool === PLAY.stop && ok) {
      db.prepare('UPDATE engine_turns SET started_play = 0 WHERE id = ?').run(row.id);
      void this.#tick(row, false);
    } else if (!KEEPS_CONTENT.includes(call.tool)) {
      // Counted even when it did not come back well: it may have been done all the same.
      db.prepare('UPDATE engine_turns SET changed = 1 WHERE id = ?').run(row.id);
      db.prepare('UPDATE engine_shots SET changed_after = 1 WHERE quest_id = ?').run(row.quest_id);
    }
  }

  #done(projectId: string): void {
    const left = (this.#busy.get(projectId) ?? 1) - 1;
    if (left > 0) this.#busy.set(projectId, left);
    else this.#busy.delete(projectId);
  }

  // ---- watching ---------------------------------------------------------------------------------------------------

  #wait(projectId: string): (EngineWait & { questId: string }) | undefined {
    const wait = this.#waits.get(projectId);
    if (wait && (!this.#deps.holdsQuest(wait.memberId, wait.questId) || !this.#deps.engines.linkOf(projectId))) this.#waits.delete(projectId);
    return this.#waits.get(projectId);
  }

  /** What members are waiting for the user to do in the editor, for My Desk: one for a project. */
  waits(): Array<EngineWait & { projectId: string }> {
    return [...this.#waits.keys()].flatMap((projectId) => {
      const wait = this.#wait(projectId);
      return wait ? [{ projectId, memberId: wait.memberId, name: wait.name, why: wait.why, at: wait.at }] : [];
    });
  }

  /** Every project whose editor a member has now. */
  holders(): Array<{ projectId: string; memberId: string }> {
    return this.#deps.engines.links().flatMap(({ project_id: projectId }) => {
      const row = this.holder(projectId);
      return row ? [{ projectId, memberId: row.member_id }] : [];
    });
  }

  /** While someone has the editor, or waits for the user: how it is now. Nobody: it is not asked. */
  async watch(): Promise<void> {
    for (const { project_id: projectId } of this.#deps.engines.links()) {
      const row = this.holder(projectId);
      const wait = this.#wait(projectId);
      if (!row && !wait) continue;
      const look = await this.#deps.engines.look(projectId);
      const trouble = troubleOf(look);
      if (wait && this.#waits.get(projectId) === wait && trouble !== wait.why) {
        if (trouble) this.#waits.set(projectId, { ...wait, why: trouble });
        else this.#waits.delete(projectId);
        this.#deps.engines.changed(projectId);
      }
      if (!row) continue;
      const now = this.holder(projectId);
      if (now?.id !== row.id || Date.now() - Date.parse(now.last_at) < (this.#deps.idleMs ?? IDLE_MS) || this.#busy.has(projectId)) continue;
      if (trouble === null) this.#end(now, 'idle');
    }
  }
}

/** What keeps the editor from being taken; null when nothing does. */
function troubleOf(look: EngineLook): Trouble | null {
  if (look.state !== 'ready') return look.state;
  if (look.playing) return 'playing';
  if (look.scenes === null) return 'unknown_scenes';
  return look.scenes.some((scene) => scene.isDirty) ? 'unsaved' : null;
}
