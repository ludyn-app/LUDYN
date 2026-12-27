import type { Helpers } from './helpers.ts';

export const HELPER_TOOL = 'ask_for_helper';

export const helperTools = (helpers: Helpers) => [
  {
    name: HELPER_TOOL,
    description:
      'Ask ⟦user⟧ for a temporary helper to take one separate piece of your work. ⟦User⟧ decides; you are told in this conversation. ' +
      'The helper is a new member on the same CLI who hands the piece back to you and then leaves. One helper at a time; a helper cannot ask for helpers.',
    inputSchema: {
      type: 'object',
      properties: {
        task: { type: 'string', description: 'One line: what the helper will do. ⟦User⟧ reads this.' },
        note: { type: 'string', description: 'What the helper needs to start without asking you (at most 2000 characters).' },
      },
      required: ['task', 'note'],
    },
    run: (memberId: string, args: Record<string, unknown>) => helpers.ask(memberId, args),
  },
];
