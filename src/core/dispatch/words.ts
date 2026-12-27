import type { WorkRunNote } from '../../shared/work-list.ts';
import { pictureRule } from '../teamwork/pictures.ts';

// What members read when LUDYN hands work out by role: the producer who makes the plan and writes the report, whoever gets
// a part, and whoever tests one.

export type Language = 'zh-TW' | 'en';

/** How much of what was said when an earlier part was turned in goes along with the next one. */
const NOTE_KEPT = 600;
const cut = (text: string) => ([...text].length > NOTE_KEPT ? `${[...text].slice(0, NOTE_KEPT).join('')}…` : text);

/** What came before a part: who did it, and what they said when they turned it in. */
export interface Before {
  title: string;
  name: string;
  note: string;
  files: string[];
}

const SAY = {
  'zh-TW': {
    open: (title: string, id: string) => `[LUDYN 自動派工] ⟦user⟧請你把這件大事拆成幾項：「${title}」（work_id：${id}）。`,
    about: (text: string) => `說明：${text}`,
    parts: (titles: string) => `已經有的小項，不用再列：${titles}。`,
    roles: (roles: string) => `可以用的職位：${roles}。`,
    how: '請用 `work_propose` 交回計畫。每一項寫：一句標題、`role`（職位，不是人名）、`waits_for`（要等哪幾項）、`accept`（驗收條件，寫成看得出過不過的一句話）、`folders`（會改專案裡的哪些資料夾；不改檔案就不寫）。派給誰由 LUDYN 照職位決定，收下和退回也由 LUDYN 處理。只交計畫，不要開始做。',
    part: (big: string, role: string) => `（LUDYN 依計畫交辦：這是「${big}」的一項，職位：${role}。）`,
    accept: (text: string) => `驗收條件：${text}`,
    folders: (list: string) => `只改這些資料夾：${list}。要改別的地方時，先用 \`hand_over\`（\`kind\` 填 \`ask\`）問⟦user⟧。`,
    before: '前面做好的：',
    did: (one: Before) => `- 「${one.title}」（${one.name}）：${cut(one.note)}${one.files.length > 0 ? `\n  檔案：${one.files.join('、')}` : ''}`,
    tested: '做完用 `hand_over` 交件（`kind` 填 `done`）。交件後會先由測試驗收，沒過會退回給你。',
    plain: '做完用 `hand_over` 交件（`kind` 填 `done`）。',
    test: (title: string, name: string) => `（LUDYN 依計畫交辦）請驗收「${title}」，${name} 剛交件。`,
    testHow: '請實際操作，逐條對照驗收條件，然後用 `test_result` 交回：`result` 填 `passed` 或 `failed`，`note` 寫你怎麼測、看到什麼。沒過要寫重現步驟、預期結果和實際結果。只測，不改檔案。',
    again: (title: string, round: number) => `「${title}」改好了，請再驗收一次（第 ${round} 次）。`,
    failed: (name: string, round: number, note: string) => `測試沒過（第 ${round} 次），請照下面改好再交件。${name} 的紀錄：\n${note}`,
    testTitle: (title: string) => `驗收：${title}`,
    reportTitle: (title: string) => `總結：${title}`,
    report: (title: string) => `（LUDYN 依計畫交辦）「${title}」的每一項都收下了。請寫一份給⟦user⟧看的總結：做了什麼、每一項是怎麼收下的、有沒有退回過、還有什麼要⟦user⟧自己看。只寫紀錄裡有的事。寫好用 \`hand_over\` 交給 \`user\`（\`kind\` 填 \`done\`）${pictureRule.exceptions ? '，這份不用附圖（總結是文字，沒有圖）' : ''}。`,
    record: '紀錄：',
    took: { tested: '測試通過後由 LUDYN 收下', handedIn: '有交件和圖，由 LUDYN 收下', user: '⟦user⟧自己收下' },
    back: (count: number) => (count > 0 ? `，退回過 ${count} 次` : ''),
    line: (title: string, name: string, took: string, back: string) => `- 「${title}」（${name}）：${took}${back}`,
    list: '、',
    whole: '整個專案',
  },
  en: {
    open: (title: string, id: string) => `[LUDYN hands out by role] ⟦User⟧ asks you to split this into parts: "${title}" (work_id: ${id}).`,
    about: (text: string) => `What it says: ${text}`,
    parts: (titles: string) => `Parts it has already, not to be listed again: ${titles}.`,
    roles: (roles: string) => `Roles you can use: ${roles}.`,
    how: 'Hand in the plan with `work_propose`. For each part: a one-line title, `role` (the job, not a name), `waits_for` (the parts it waits for), `accept` (one sentence that shows whether it is done right) and `folders` (the folders of the project it changes; leave it out when it changes no files). LUDYN decides who gets it by the role, and takes parts in or sends them back. Only the plan: do not start the work.',
    part: (big: string, role: string) => `(Handed out by LUDYN by the plan: a part of "${big}". Role: ${role}.)`,
    accept: (text: string) => `Done right when: ${text}`,
    folders: (list: string) => `Change only these folders: ${list}. To change anything else, ask ⟦user⟧ first with \`hand_over\` (\`kind\` "ask").`,
    before: 'What was done before this:',
    did: (one: Before) => `- "${one.title}" (${one.name}): ${cut(one.note)}${one.files.length > 0 ? `\n  Files: ${one.files.join(', ')}` : ''}`,
    tested: 'When it is done, turn it in with `hand_over` (`kind` "done"). A tester checks it first; it comes back to you if it does not pass.',
    plain: 'When it is done, turn it in with `hand_over` (`kind` "done").',
    test: (title: string, name: string) => `(Handed out by LUDYN by the plan) Please check "${title}", which ${name} has just turned in.`,
    testHow: 'Really use it, go through what it has to do point by point, then answer with `test_result`: `result` is "passed" or "failed", and `note` says how you tested it and what you saw. When it failed, write the steps to see it again, what you expected and what happened. Only test: change no files.',
    again: (title: string, round: number) => `"${title}" was mended. Please check it again (time ${round}).`,
    failed: (name: string, round: number, note: string) => `It did not pass the test (time ${round}). Please mend it and turn it in again. What ${name} wrote:\n${note}`,
    testTitle: (title: string) => `Check: ${title}`,
    reportTitle: (title: string) => `Report: ${title}`,
    report: (title: string) => `(Handed out by LUDYN by the plan) Every part of "${title}" was taken in. Please write a report for ⟦user⟧: what was done, how each part was taken in, whether any was sent back, and what ⟦user⟧ should look at themself. Only what the record says. Turn it in to \`user\` with \`hand_over\` (\`kind\` "done")${pictureRule.exceptions ? '; it needs no picture (a report is words, there is nothing to picture)' : ''}.`,
    record: 'The record:',
    took: { tested: 'taken in by LUDYN after the test passed', handedIn: 'taken in by LUDYN: turned in with a picture', user: 'taken in by ⟦user⟧' },
    back: (count: number) => (count > 0 ? `, sent back ${count === 1 ? 'once' : `${count} times`}` : ''),
    line: (title: string, name: string, took: string, back: string) => `- "${title}" (${name}): ${took}${back}`,
    list: ', ',
    whole: 'the whole project',
  },
} as const;

const lines = (...all: Array<string | false | null | undefined>) => all.filter((one): one is string => typeof one === 'string' && one !== '').join('\n');

export function askPlan(language: Language, work: { id: string; title: string; about: string; parts: string[] }, roles: string[]): string {
  const say = SAY[language];
  return lines(say.open(work.title, work.id), work.about.trim() && say.about(work.about.trim()), work.parts.length > 0 && say.parts(work.parts.join(say.list)), say.roles(roles.join(say.list)), say.how);
}

export function partText(language: Language, part: { about: string; big: string; role: string; accept: string; folders: string[]; before: Before[]; tested: boolean }): string {
  const say = SAY[language];
  return lines(
    say.part(part.big, part.role),
    part.about.trim(),
    part.accept && say.accept(part.accept),
    part.folders.length > 0 && !part.folders.includes('') && say.folders(part.folders.join(say.list)),
    part.before.length > 0 && [say.before, ...part.before.map(say.did)].join('\n'),
    part.tested ? say.tested : say.plain,
  );
}

export function testText(language: Language, test: { accept: string; turnedIn: Before }): string {
  const say = SAY[language];
  return lines(say.test(test.turnedIn.title, test.turnedIn.name), test.accept && say.accept(test.accept), say.did(test.turnedIn), say.testHow);
}

/** The whole of it again: another tester, or a fresh conversation, may be the one who reads it. */
export const testAgain = (language: Language, test: { accept: string; turnedIn: Before }, round: number): string =>
  lines(SAY[language].again(test.turnedIn.title, round), test.accept && SAY[language].accept(test.accept), SAY[language].did(test.turnedIn), SAY[language].testHow);
export const failedText = (language: Language, name: string, round: number, note: string): string => SAY[language].failed(name, round, note);
export const testTitle = (language: Language, title: string): string => SAY[language].testTitle(title);
export const reportTitle = (language: Language, title: string): string => SAY[language].reportTitle(title);
/** What stands on the trail of a quest LUDYN took in itself. */
export const tookText = (language: Language, how: NonNullable<WorkRunNote['why']['by']>): string => SAY[language].took[how];

export function reportText(language: Language, title: string, done: Array<{ title: string; name: string; how: NonNullable<WorkRunNote['why']['by']>; returns: number }>): string {
  const say = SAY[language];
  return [say.report(title), say.record, ...done.map((one) => say.line(one.title, one.name, say.took[one.how], say.back(one.returns)))].join('\n');
}
