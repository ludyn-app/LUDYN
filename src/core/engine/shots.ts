import { createHash } from 'node:crypto';
import { mkdirSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import type { DatabaseSync } from 'node:sqlite';
import type { EnginePicture } from '../../shared/api-types.ts';
import { newId } from '../ids.ts';
import { PICTURE_MAX_BYTES, readPictureHeader } from '../teamwork/pictures.ts';
import type { EngineLook, Engines } from './engines.ts';
import { isFlat } from './png.ts';
import { say, whyWords, type Language } from './say.ts';
import type { EngineTurns } from './turns.ts';
import { objectWith, pictureIn, textOf } from './unity-reply.ts';

// Pictures of the running game that LUDYN takes itself: two, a moment apart, with the editor's status asked before and
// after. Kept only when frames passed, the code was not loaded again and the game ran all along. That shows the game
// was running; it does not show that the picture is right.

export const SHOTS_FOLDER = 'engine-shots';
/** Between the two pictures. */
export const APART_MS = 1000;

export interface ShotsDeps {
  db: DatabaseSync;
  home: string;
  engines: Engines;
  turns: EngineTurns;
  projectOf(memberId: string): string | undefined;
  languageOf(memberId: string): Language;
  apartMs?: number;
}

type Outcome = { result: 'refused'; reason: string } | { result: 'kept'; files: string[]; frames: [number, number]; scene: string; unsaved: boolean | null; console_errors: number | null; reason: string };

const sceneOf = (look: EngineLook): string => (look.scenes ?? []).find((scene) => scene.isActive)?.path ?? look.scenes?.[0]?.path ?? '';

export class EngineShots {
  readonly #deps: ShotsDeps;

  constructor(deps: ShotsDeps) {
    this.#deps = deps;
    this.#sweep();
  }

  /** Folders of quests that are gone (removed with their project). */
  #sweep(): void {
    const folder = path.join(this.#deps.home, SHOTS_FOLDER);
    let names: string[];
    try {
      names = readdirSync(folder);
    } catch {
      return;
    }
    for (const name of names) {
      if (!/^qst_[0-9a-z]+$/.test(name) || this.#deps.db.prepare('SELECT 1 FROM quests WHERE id = ?').get(name)) continue;
      try {
        rmSync(path.join(folder, name), { recursive: true, force: true });
      } catch {
        // Open somewhere: tried again at the next start.
      }
    }
  }

  async take(memberId: string): Promise<Outcome> {
    const language = this.#deps.languageOf(memberId);
    const projectId = this.#deps.projectOf(memberId) ?? '';
    const refused = (reason: string): Outcome => ({ result: 'refused', reason });
    const turn = this.#deps.turns.holder(projectId);
    if (turn?.member_id !== memberId) return refused(say('takeFirst', language));
    const { engines } = this.#deps;
    const before = await engines.lookNow(projectId);
    if (before.state !== 'ready') return refused(say('notNow', language, whyWords(before.state, language)));
    if (!before.playing || before.paused) return refused(say('shotNotRunning', language));
    const counted = await engines.ask(projectId, 'console_status', {}).then((result) => objectWith(result, 'errorCount')?.['errorCount'], () => undefined);
    const pictures: Buffer[] = [];
    for (let number = 0; number < 2; number++) {
      if (number > 0) await new Promise((resolve) => setTimeout(resolve, this.#deps.apartMs ?? APART_MS));
      let why = '';
      const bytes = await engines.ask(projectId, 'capture_game_view', { width: 1280, height: 720, source: 'screen', 'include-inline-image': true }).then(
        (result) => {
          if (result.isError) why = textOf(result).slice(0, 300);
          return result.isError ? null : pictureIn(result);
        },
        (error: unknown) => {
          why = error instanceof Error ? error.message : String(error);
          return null;
        },
      );
      if (!bytes || bytes.length > PICTURE_MAX_BYTES || readPictureHeader(bytes)?.format !== 'png') return refused(say('shotFailed', language, why || 'no PNG came back'));
      pictures.push(bytes);
    }
    const after = await engines.lookNow(projectId);
    // Loading the code again also stops the game: the reason that says more goes first.
    if (after.codeLoads !== before.codeLoads || after.state === 'busy') return refused(say('shotReloaded', language));
    if (after.state !== 'ready') return refused(say('notNow', language, whyWords(after.state, language)));
    if (!after.playing || after.paused) return refused(say('shotStopped', language));
    if (before.frame === null || after.frame === null || after.frame <= before.frame) return refused(say('shotFrozen', language));
    if (pictures.some((bytes) => isFlat(bytes) === true)) return refused(say('shotFlat', language));
    if (this.#deps.turns.holder(projectId)?.id !== turn.id) return refused(say('takeFirst', language));

    const folder = path.join(this.#deps.home, SHOTS_FOLDER, turn.quest_id);
    mkdirSync(folder, { recursive: true });
    const unsaved = after.scenes === null ? null : after.scenes.some((scene) => scene.isDirty);
    const errors = typeof counted === 'number' ? counted : null;
    const at = new Date().toISOString();
    const files = pictures.map((bytes) => {
      const id = newId('egs');
      const file = path.join(folder, `${id}.png`);
      writeFileSync(file, bytes);
      this.#deps.db
        .prepare('INSERT INTO engine_shots (id, project_id, quest_id, member_id, sha256, frame_from, frame_to, scene, unsaved, errors, taken_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)')
        .run(id, projectId, turn.quest_id, memberId, createHash('sha256').update(bytes).digest('hex'), before.frame, after.frame, sceneOf(after), unsaved === null ? null : unsaved ? 1 : 0, errors, at);
      return file;
    });
    return { result: 'kept', files, frames: [before.frame, after.frame], scene: sceneOf(after), unsaved, console_errors: errors, reason: say('shotKept', language) };
  }

  /**
   * What LUDYN knows about a picture turned in with a quest: taken by LUDYN in that quest, byte for byte; attached by the
   * member in a quest that used the engine; or nothing to say (undefined), as for every quest without an engine.
   */
  about(questId: string, sha256: string): EnginePicture | undefined {
    const row = this.#deps.db.prepare('SELECT * FROM engine_shots WHERE quest_id = ? AND sha256 = ? ORDER BY taken_at DESC LIMIT 1').get(questId, sha256) as
      | { frame_from: number; frame_to: number; scene: string; unsaved: number | null; errors: number | null; changed_after: number }
      | undefined;
    if (row) return { by: 'ludyn', frames: [row.frame_from, row.frame_to], scene: row.scene, unsaved: row.unsaved === 1, errors: row.errors, changedAfter: row.changed_after === 1 };
    return this.#deps.db.prepare('SELECT 1 FROM engine_turns WHERE quest_id = ? LIMIT 1').get(questId) ? { by: 'member' } : undefined;
  }
}
