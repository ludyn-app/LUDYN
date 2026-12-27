import { meetsMatch, type Action } from '../knowledge/before-acting.ts';
import type { Who } from '../knowledge/lesson-guard.ts';
import type { Engines } from './engines.ts';
import { say } from './say.ts';
import type { EngineTurns } from './turns.ts';

// Going around LUDYN's line to Unity: asked by the check before acting, the same hook as the pitfalls
// (core/knowledge/lesson-guard.ts). A reminder, not a lock: another spelling of the same command gets past it, and a
// CLI without the hook only has the opening brief.

const COMMANDS = { commands: ['unity command', 'unity mcp', 'unity run', 'unity close'], paths: [] };
const FILES = { commands: [], paths: ['**/*.unity', '**/*.prefab', '**/*.asset'] };

export function goesAroundEngine(engines: Engines, turns: EngineTurns, who: Who, action: Action, cwd: string): string | null {
  if (!engines.linkOf(who.projectId)) return null;
  const place = { projectFolder: who.projectFolder, cwd };
  if (action.kind === 'command') return meetsMatch(action, COMMANDS, place) ? say('guardCommand', who.language) : null;
  return turns.holder(who.projectId) && meetsMatch(action, FILES, place) ? say('guardFile', who.language) : null;
}
