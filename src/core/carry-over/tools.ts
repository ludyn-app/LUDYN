import { CARRY_OVER_TOOL, PART_LIMIT, type CarryOver } from './carry-over.ts';

// The member tool that hands a carry-over note in.
const part = (description: string) => ({ type: 'string', description: `${description} At most ${PART_LIMIT} characters.` });

export const carryOverTools = (carryOver: CarryOver) => [
  {
    name: CARRY_OVER_TOOL,
    description:
      'Hand in the carry-over note LUDYN asked for, before a new conversation: your next conversation begins with it and knows nothing else. ' +
      'Only when LUDYN asks. Write so you can carry on from it alone; then stop and wait.',
    inputSchema: {
      type: 'object',
      properties: {
        doing: part('What you are doing: the task and its aim.'),
        progress: part('How far you got: what is done, what is half done, which files.'),
        next: part('The next step, concretely.'),
        watch: part('What to watch out for: decisions made, traps, what not to redo.'),
      },
      required: ['doing', 'progress', 'next', 'watch'],
    },
    run: (memberId: string, args: Record<string, unknown>) => carryOver.handIn(memberId, args),
  },
];
