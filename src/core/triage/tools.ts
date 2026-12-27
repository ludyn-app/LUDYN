import { BODY_LIMIT, NOTE_LIMIT, RULE_LIMIT, SCOPE_LIMIT, TITLE_LIMIT, TRIAGE_TOOL, type Triage } from './triage.ts';

// The resident assistant's tool for handing back what she made of a matter.
const note = (description: string) => ({ type: 'string', description: `${description} At most ${NOTE_LIMIT} characters.` });

export const triageTools = (triage: Triage) => [
  {
    name: TRIAGE_TOOL,
    description:
      'Hand back what you made of a matter LUDYN asked you to weigh (the message gives its matter_id). Weigh how much it touches on the four points. ' +
      'Small: a letter with one proposed working rule, and on a slip the option you would pick. Big: a suggested round table with its question and who should sit at it. ' +
      'Nothing takes effect until the user takes it: you cannot take it for them or answer the slip yourself. Then stop and wait.',
    inputSchema: {
      type: 'object',
      properties: {
        matter_id: { type: 'string', description: 'The matter_id from LUDYN\'s message.' },
        impact: { type: 'string', enum: ['small', 'big'], description: 'How much it touches, by the four points.' },
        title: { type: 'string', description: `The question, in a few words. At most ${TITLE_LIMIT} characters.` },
        body: { type: 'string', description: `Two or three sentences to the user. At most ${BODY_LIMIT} characters.` },
        points: {
          type: 'object',
          description: 'The four points you weighed it on.',
          properties: {
            files: { type: 'object', properties: { paths: { type: 'array', items: { type: 'string' }, description: 'Paths relative to the project folder.' }, note: note('Which files, where.') } },
            members: { type: 'object', properties: { names: { type: 'array', items: { type: 'string' }, description: 'Members of this project, by name.' }, note: note('Who, and how.') } },
            undo: { type: 'object', properties: { easy: { type: 'boolean', description: 'Whether it can be undone easily.' }, note: note('Why.') }, required: ['easy'] },
            cost: { type: 'object', properties: { note: note('Extra cost: quota, money or time.') }, required: ['note'] },
          },
          required: ['files', 'members', 'undo', 'cost'],
        },
        rule: { type: 'string', description: `Small only: the proposed working rule, one sentence. At most ${RULE_LIMIT} characters.` },
        scope: { type: 'string', description: `Small only: where the rule applies. At most ${SCOPE_LIMIT} characters.` },
        answers: { type: 'object', additionalProperties: { type: 'string' }, description: "Small, on a slip: the option you would pick, by the slip's question (words exactly as given)." },
        table_topic: { type: 'string', description: `Big only: the round table's question (the title when left out). At most ${TITLE_LIMIT} characters.` },
        table_members: { type: 'array', items: { type: 'string' }, description: 'Big only: who should sit at the table, by member name.' },
      },
      required: ['matter_id', 'impact', 'title', 'points'],
    },
    run: (memberId: string, args: Record<string, unknown>) => triage.handIn(memberId, args),
  },
];
