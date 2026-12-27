import type { EngineShots } from './shots.ts';
import type { EngineTurns } from './turns.ts';

// The four tools LUDYN adds beside the engine's own. Only members who were given the engine see them (core sets that in
// ToolServer.allows).

export const ENGINE_TOOLS: readonly string[] = ['engine_status', 'engine_take', 'engine_give_back', 'engine_shot'];

export function engineTools(turns: EngineTurns, shots: EngineShots) {
  const nothing = { type: 'object', properties: {} };
  return [
    {
      name: 'engine_status',
      description: "How the project's game engine is right now: whether it can be used, who has the editor, whether the game is running, and which open scenes are unsaved.",
      inputSchema: nothing,
      run: (memberId: string) => turns.status(memberId),
    },
    {
      name: 'engine_take',
      description:
        'Take the editor, so that the tools that change things work for you. One member at a time, and only with a quest in your hands. Refused while someone else has it, while the game is running, or while there are unsaved changes: those are not yours to save or discard.',
      inputSchema: nothing,
      run: (memberId: string) => turns.take(memberId),
    },
    {
      name: 'engine_give_back',
      description: 'Give the editor back when you are done with it. Save your scene and stop the game first. Handing the quest over gives it back too.',
      inputSchema: nothing,
      run: (memberId: string) => turns.giveBack(memberId),
    },
    {
      name: 'engine_shot',
      description:
        'Have LUDYN take two pictures of the running game, one second apart. Start the game first. Nothing is kept if the game is not running, is frozen, or the picture is one single colour. Put the returned paths in files when you turn the quest in: they are marked as taken by LUDYN.',
      inputSchema: nothing,
      run: (memberId: string) => shots.take(memberId),
    },
  ];
}
