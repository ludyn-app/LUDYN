import type { HandoverPicture, HandResult } from '../../shared/api-types.ts';
import { say, type Language } from './say.ts';
import type { EngineTurns } from './turns.ts';

// Turning in a quest that used the game engine. Put around hand_over, so that hand_over itself stays as it is: a member
// who does not have the editor, and every project without an engine, goes straight through and gets the very same
// answer.

export interface TurnInDeps {
  turns: EngineTurns;
  languageOf(memberId: string): Language;
  refuse(memberId: string, questId: string, note: string, reason: string): HandResult;
  pictures(questId: string): HandoverPicture[];
}

interface Tool {
  name: string;
  description: string;
  inputSchema: Record<string, unknown>;
  run(memberId: string, args: Record<string, unknown>): unknown;
}

export function withEngineTurnIn(tools: Tool[], deps: () => TurnInDeps): Tool[] {
  return tools.map((tool) => (tool.name === 'hand_over' ? { ...tool, run: (memberId, args) => turnIn(tool, deps(), memberId, args) } : tool));
}

async function turnIn(tool: Tool, deps: TurnInDeps, memberId: string, args: Record<string, unknown>): Promise<unknown> {
  const questId = args['quest_id'];
  if (args['kind'] !== 'done' || typeof questId !== 'string') return tool.run(memberId, args);
  const before = await deps.turns.beforeTurnIn(memberId, questId);
  if (before && 'refuse' in before) return deps.refuse(memberId, questId, typeof args['note'] === 'string' ? args['note'].trim() : '', before.refuse);
  const result = await tool.run(memberId, args);
  if ((result as Partial<HandResult>).result === 'refused' || !deps.turns.changedFor(questId)) return result;
  // Only the pictures that came with this turn-in count.
  const pictures = deps.pictures(questId);
  const last = Math.max(...pictures.map((picture) => picture.stampNumber));
  const shown = pictures.some((picture) => picture.stampNumber === last && picture.engine?.by === 'ludyn');
  return {
    ...(result as object),
    ...(before ? { engine_note: before.note } : {}),
    ...(shown ? {} : { engine_reminder: say('noShot', deps.languageOf(memberId)) }),
  };
}
