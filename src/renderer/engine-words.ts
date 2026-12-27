import type { EngineWait } from '../shared/api-types.ts';

// Which sentence the window says about the engine, apart from the drawing so that it can be tested.

/** Ticked to begin with when nobody was given the engine yet. */
export const STARTING_ROLES = ['engineer', 'tech-artist'];

/** The states with a next step for the user. */
export const HINTED = ['unsupported', 'no_cli', 'no_package', 'package_old', 'not_open', 'busy', 'safe_mode', 'dialog', 'other_project', 'disconnected'] as const;

/** What the user can settle in Unity, so that a waiting member gets the editor. */
const SETTLED_BY_USER = ['unsaved', 'playing', 'not_open', 'safe_mode', 'dialog', 'other_project', 'no_package', 'package_old', 'no_cli', 'unknown_scenes'] as const;

/** The desk's sentence for a wait, or null when there is nothing for the user to do (compiling; a lost line has its own slip). */
export function engineWaitKey(why: EngineWait['why']): `say.engineWait.${(typeof SETTLED_BY_USER)[number]}` | null {
  const known = SETTLED_BY_USER.find((one) => one === why);
  return known ? `say.engineWait.${known}` : null;
}
