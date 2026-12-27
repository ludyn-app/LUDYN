import { RAISE_TOOL, TOPIC_LIMIT, type Away } from './away.ts';

// The member tool for asking for a round table while the user is away. LUDYN opens it only while the user is away,
// one at a time, up to the total the user set.
export const awayTools = (away: Away) => [
  {
    name: RAISE_TOOL,
    description:
      'Only while the user is away (LUDYN told you so): ask for a round table on one question that came up in your work, with members of this project. ' +
      'LUDYN opens it only if no other round table is under way, the total the user allowed is not reached and quota is not running low; otherwise it says it did not open one. ' +
      'Whatever the table decides waits for the user. When the user is here, ask them instead (team_propose).',
    inputSchema: {
      type: 'object',
      properties: {
        topic: { type: 'string', description: `The one question for the table. At most ${TOPIC_LIMIT} characters.` },
        members: { type: 'array', items: { type: 'string' }, description: '1 to 4 other members of this project to sit with you, by name.' },
      },
      required: ['topic', 'members'],
    },
    run: (memberId: string, args: Record<string, unknown>) => away.raise(memberId, args),
  },
];
