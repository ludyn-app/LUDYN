import { notFound } from '../errors.ts';
import type { Dispatch } from '../dispatch/dispatch.ts';
import { PARTS_LIMIT, type WorkBoard } from './work-board.ts';

// What members have of the work board (names, texts and answers): reading it, and handing in a proposal they were
// asked for. Nothing here moves a card, deletes one or makes one wait.

type Language = 'zh-TW' | 'en';

/** What the member asked to split a card is told, in its terminal. */
const ASK: Record<Language, { open: string; about: string; parts: string; how: string }> = {
  'zh-TW': {
    open: '[LUDYN 工作看板] ⟦user⟧請你把這件拆成幾個小項：「{title}」（work_id：{id}）。',
    about: '說明：{about}',
    parts: '已經有的小項，不用再列：{parts}。',
    how: '請用 work_propose 交回提案：每一項一句標題、建議給哪位隊員、要等哪幾項。只要提案，不要開始做，也不要開差事或分頭做。⟦user⟧看過才會放進看板。',
  },
  en: {
    open: '[LUDYN work board] ⟦User⟧ asks you to split this into parts: "{title}" (work_id: {id}).',
    about: 'What it says: {about}',
    parts: 'Parts it has already, not to be listed again: {parts}.',
    how: 'Hand in a proposal with work_propose: a one-line title for each part, the member it suits, and which parts it waits for. Only the proposal: do not start the work, open quests or split anything up. ⟦User⟧ looks at it before it goes on the board.',
  },
};

export function askWords(language: Language, work: { id: string; title: string; about: string; parts: string[] }): string {
  const say = ASK[language];
  const about = work.about.trim();
  return [
    say.open.replace('{title}', () => work.title).replace('{id}', () => work.id),
    ...(about ? [say.about.replace('{about}', () => about)] : []),
    ...(work.parts.length > 0 ? [say.parts.replace('{parts}', () => work.parts.join(language === 'en' ? '; ' : '、'))] : []),
    say.how,
  ].join('\n');
}

/** Only testers have it: how a check that LUDYN gave by a plan ends. */
export const TEST_RESULT_TOOL = 'test_result';

export function workTools(deps: { board: WorkBoard; dispatch: Pick<Dispatch, 'fromTalk' | 'testResult'>; projectOf(memberId: string): string | undefined }) {
  const text = { type: 'string' };
  return [
    {
      name: 'work_list',
      description:
        'See the work board of this project: every piece of work ⟦user⟧ wrote down and every quest, which column it stands in (wanted, lined_up, under_way, boss_to_check, done), who has it, what it waits for and how much it holds up. At most 100 cards, the open ones first. Read only: ⟦user⟧ moves the cards, and what is wanted or lined up is not yours to start until it is given to you. If you find that your quest has to wait for another one, ask ⟦user⟧ with hand_over kind "ask".',
      inputSchema: { type: 'object', properties: {} },
      run: (memberId: string) => {
        const projectId = deps.projectOf(memberId);
        if (projectId === undefined) throw notFound('project_not_found', 'You are not in a project.');
        return deps.board.forMember(projectId);
      },
    },
    {
      name: 'work_propose',
      description:
        'Hand in your proposal for splitting a piece of work, only when ⟦user⟧ asked you for one. It changes nothing on the board and hands out nothing: ⟦user⟧ reads it, changes it, and puts it in or not. Each part has a title of one line, the name of the member it suits (leave it out when nobody does; LUDYN then suggests one or says what is missing) and waits_for, the numbers of the parts it waits for, the first part being 1. When LUDYN hands the work out by role (the request says so), each part names a role instead of a member, says in accept when it is done right, and lists in folders which folders of the project it changes. The producer may also bring in a big piece of work ⟦user⟧ gave in the conversation: then add title and about, and ⟦user⟧ says yes on the board before anything starts.',
      inputSchema: {
        type: 'object',
        properties: {
          work_id: { ...text, description: 'The card you were asked about' },
          title: { ...text, description: 'Producer only, for work ⟦user⟧ gave you in the conversation and that has no card yet: what it is called' },
          about: { ...text, description: 'With title: what ⟦user⟧ said' },
          parts: {
            type: 'array',
            minItems: 1,
            maxItems: PARTS_LIMIT,
            items: {
              type: 'object',
              properties: {
                title: text,
                member: text,
                role: { ...text, description: 'The role that does it, when LUDYN hands it out' },
                accept: { ...text, description: 'One sentence that shows whether it is done right' },
                folders: { type: 'array', items: text, description: 'Folders of the project it changes, such as "src/shop"; leave it out when it changes no files' },
                needs_test: { type: 'boolean', description: 'Whether a tester checks it first. Left out: engineering and art are tested, the rest is not' },
                waits_for: { type: 'array', items: { type: 'integer', minimum: 1 } },
              },
              required: ['title'],
            },
          },
        },
        required: ['parts'],
      },
      run: (memberId: string, args: Record<string, unknown>) => ({
        proposed: (args['title'] === undefined ? deps.board.propose(memberId, args) : deps.dispatch.fromTalk(memberId, args)).parts,
        next: 'Your part is over. Do not start any of it: ⟦user⟧, or LUDYN by the plan, gives it out.',
      }),
    },
    {
      name: 'test_result' satisfies typeof TEST_RESULT_TOOL,
      description:
        'End a check that LUDYN gave you by a plan: result is "passed" or "failed", and note says how you tested it and what you saw. When it failed, note has the steps to see it again, what you expected and what happened: it goes back word for word to whoever made it. Only for such a check; other results go out with hand_over.',
      inputSchema: {
        type: 'object',
        properties: { quest_id: { ...text, description: 'The quest of the check; may be left out when you have only one' }, result: { type: 'string', enum: ['passed', 'failed'] }, note: text },
        required: ['result', 'note'],
      },
      run: (memberId: string, args: Record<string, unknown>) => deps.dispatch.testResult(memberId, args),
    },
  ];
}
