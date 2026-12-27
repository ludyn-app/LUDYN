import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { readFileSync, renameSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { after, before, describe, test } from 'node:test';
import { openDatabase } from '../../src/core/db/database.ts';
import { NextStepList, type NextStepsOptions } from '../../src/core/progress/next-steps.ts';
import { API_REVISION, REVISION_HEADER } from '../../src/shared/api-types.ts';
import { NEXT_RULES, type NextRule, type NextStep, type NextSteps, type ProjectProgress } from '../../src/shared/progress.ts';
import { makePicture, pngBytes } from '../fixtures/picture.mjs';
import { addMember, call, startTestCore, type TestCore } from './helpers.ts';

// What to do next: one project from nothing to done, through a real core. Every rule is seen when its step is open
// and is gone once the step is done; `seen` and `gone` are checked against the whole list of rules at the end.

let core: TestCore;
let folder: string;
let projectId: string;
let member: string;
let loop: string;
let feel: string;
let quest: string;
const seen = new Set<NextRule>();
const gone = new Set<NextRule>();

const api = async (pathname: string, method = 'GET', body?: unknown) => {
  const answer = await call(core, pathname, body === undefined ? { method } : { method, body });
  assert.ok(answer.status < 300, `${method} ${pathname}: ${answer.status} ${JSON.stringify(answer.body)}`);
  return answer.body;
};
const steps = async (): Promise<NextSteps> => await api(`/projects/${projectId}/next-steps`);
const rules = async () => (await steps()).items.map((step) => step.rule);
/** The steps of one rule, which must be there. */
const open = async (rule: NextRule): Promise<NextStep[]> => {
  const found = (await steps()).items.filter((step) => step.rule === rule);
  assert.ok(found.length > 0, `${rule} is listed`);
  seen.add(rule);
  return found;
};
const done = async (rule: NextRule) => {
  assert.ok(!(await rules()).includes(rule), `${rule} is no longer listed`);
  gone.add(rule);
};
const chapterUrl = (id: string) => `/projects/${projectId}/design-doc/chapters/${id}`;
const write = async (id: string, change: (text: string) => string) => {
  const file = (await api(`/projects/${projectId}/design-doc`)).chapters.find((one: { chapterId: string }) => one.chapterId === id).file;
  await api(`${chapterUrl(id)}/text`, 'PUT', { text: change(readFileSync(path.join(folder, 'design-doc', file), 'utf8')) });
};
const db = (work: (open: DatabaseSync) => void) => {
  const own = new DatabaseSync(path.join(core.dataDir, 'state', 'studio.sqlite'));
  try {
    work(own);
  } finally {
    own.close();
  }
};
const deskItem = async (questId: string) => (await api('/desk')).items.find((one: { questId: string }) => one.questId === questId).id as string;
const tool = async (memberId: string, name: string, args: Record<string, unknown>) => {
  const answer = await api(`/members/${memberId}/tools/${name}`, 'POST', args);
  assert.ok(answer.ok && answer.result.result !== 'refused', JSON.stringify(answer.result));
};
const turnIn = (questId: string) => tool(member, 'hand_over', { quest_id: questId, to: 'boss', kind: 'done', note: '做好了', files: [makePicture(folder)] });
const git = (...args: string[]) => execFileSync('git', ['-c', 'user.name=T', '-c', 'user.email=t@example.com', ...args], { cwd: folder });

before(async () => {
  core = await startTestCore();
  folder = core.makeFolder('castle');
  projectId = (await api('/projects', 'POST', { folderPath: folder })).id;
});
after(() => core.stop());

describe('what to do next, from an empty project on', () => {
  test('no doc, then a doc with nothing written', async () => {
    assert.equal((await rules())[0], 'open_design_doc');
    assert.deepEqual((await open('open_design_doc'))[0]!.target, { page: 'planning', tab: 'doc', chapterId: null });
    const doc = await api(`/projects/${projectId}/design-doc`, 'POST', { inProject: true, title: '城堡', chapters: [{ title: '核心循環' }, { title: '操作與手感' }] });
    [loop, feel] = doc.chapters.map((one: { chapterId: string }) => one.chapterId);
    await done('open_design_doc');
    assert.equal((await rules())[0], 'write_first_chapter');
    assert.deepEqual((await open('write_first_chapter'))[0]!.target, { page: 'planning', tab: 'doc', chapterId: loop });
  });

  test('only a design doc written and no art style yet: the first step is the art style', async () => {
    await write(loop, (text) => `${text}\n第一段要做的事。\n`);
    await done('write_first_chapter');
    const first = (await steps()).items[0]!;
    assert.deepEqual([first.rule, first.variant, first.target], ['set_art_style', 'open_board', { page: 'planning', tab: 'art', boardId: null }]);
  });

  test('put away and brought back; only the steps a game may do without, and only by the window', async () => {
    await api(`/projects/${projectId}/skipped-steps/set_art_style`, 'PUT', {});
    assert.deepEqual([(await rules()).includes('set_art_style'), (await steps()).skipped], [false, ['set_art_style']]);
    await api(`/projects/${projectId}/skipped-steps/set_art_style`, 'DELETE');
    assert.deepEqual([(await rules())[0], (await steps()).skipped], ['set_art_style', []]);
    const refused = await call(core, `/projects/${projectId}/skipped-steps/desk_item`, { method: 'PUT', body: {} });
    assert.deepEqual([refused.status, refused.body.code], [422, 'step_not_skippable']);
    const phone = await call(core, `/projects/${projectId}/skipped-steps/set_art_style`, { method: 'PUT', body: {}, headers: { [REVISION_HEADER]: String(API_REVISION) } });
    assert.deepEqual([phone.status, phone.body.code], [403, 'window_only']);
  });

  test('a first member', async () => {
    assert.deepEqual((await open('invite_member'))[0]!.target, { page: 'invite' });
    member = await addMember(core, projectId, { roleId: 'artist', name: '美術' });
    await done('invite_member');
  });

  test('the art style, one part after another, until its style book is taken in', async () => {
    const art = async () => (await open('set_art_style'))[0]!;
    const board = (await api(`/projects/${projectId}/art-boards`, 'POST', { name: '角色' })).id;
    assert.deepEqual([(await art()).variant, (await art()).target], ['choose', { page: 'planning', tab: 'art', boardId: board }]);
    const outside = core.makeFolder('downloads');
    writeFileSync(path.join(outside, 'light.png'), pngBytes(8, 8));
    const ref = (await api(`/art-boards/${board}/refs`, 'POST', { path: path.join(outside, 'light.png') })).id;
    const direction = (await api(`/art-boards/${board}`)).directions[0].id;
    await api(`/art-refs/${ref}`, 'PATCH', { directionId: direction, take: '取它的光' });
    await api(`/art-boards/${board}/choose`, 'POST', { directionId: direction });
    assert.equal((await art()).variant, 'style_book');
    const asked = await api(`/art-boards/${board}/style-book/ask`, 'POST', { memberId: member, colours: ['#e8a04b'] });
    assert.ok(!(await rules()).includes('set_art_style'), 'a member is writing it');
    await tool(member, 'style_book_draft', { colours: [{ hex: '#E8A04B', label: '暖橘' }], keywords: ['逆光'], do: [{ text: '逆光', ref }], dont: [{ text: '冷光' }], takes: [{ ref, text: '取它的光' }] });
    assert.deepEqual((await steps()).items.slice(0, 2).map((step) => step.rule).filter((rule) => rule !== 'chapter_not_ready'), ['desk_item'], 'the draft is on the desk: said once, not twice');
    await api(`/style-book-versions/${asked.id}/take`, 'POST', {});
    await done('set_art_style');
  });

  test('chapters: not ready yet, with a question, ready and nobody on it', async () => {
    assert.deepEqual((await open('chapter_not_ready')).map((step) => step.facts['chapter']), ['核心循環']);
    const asked = await api(`${chapterUrl(loop)}/questions`, 'POST', { question: '一次多久？' });
    const question = (await open('chapter_questions'))[0]!;
    assert.deepEqual([question.variant, question.facts, question.target], ['', { chapter: '核心循環', n: 1 }, { page: 'planning', tab: 'doc', chapterId: loop }]);
    await api(`/design-questions/${asked.questionId}/answer`, 'POST', { answer: '三分鐘' });
    await done('chapter_questions');
    db((own) => own.prepare("INSERT INTO design_redrafts (id, project_id, round_id, chapter_id, member_id, base_revision, changes, text, state, created_at) VALUES ('rdf_x', ?, 'r', ?, ?, 1, '[]', 'x', 'waiting', 't')").run(projectId, loop, member));
    assert.equal((await open('chapter_questions'))[0]!.variant, 'redraft');
    db((own) => own.prepare("UPDATE design_redrafts SET state = 'not_taken' WHERE id = 'rdf_x'").run());
    await done('chapter_questions');
    await api(`${chapterUrl(loop)}/flags`, 'PATCH', { ready: true });
    await done('chapter_not_ready');
    assert.deepEqual((await open('chapter_without_quest'))[0]!.facts, { chapter: '核心循環' });

    // This one chapter needs no quest: put away by itself, and brought back.
    const without = `/projects/${projectId}/chapters-without-work/${loop}`;
    await api(without, 'PUT', {});
    assert.deepEqual([(await rules()).includes('chapter_without_quest'), (await steps()).chaptersWithoutWork, (await steps()).skipped], [false, [{ chapterId: loop, title: '核心循環' }], []]);
    assert.equal((await api(`/projects/${projectId}/progress`)).chapters[0].noQuestNeeded, true);
    await api(without, 'DELETE');
    assert.deepEqual([(await open('chapter_without_quest'))[0]!.skippable, (await steps()).chaptersWithoutWork], [true, []]);
    assert.equal((await call(core, `/projects/${projectId}/chapters-without-work/nowhere`, { method: 'PUT', body: {} })).body.code, 'chapter_not_found');
    assert.equal((await call(core, without, { method: 'PUT', body: {}, headers: { [REVISION_HEADER]: String(API_REVISION) } })).body.code, 'window_only');

    const link = await api(`/projects/${projectId}/design-links`, 'POST', { chapterId: loop, passage: '第一段要做的事。' });
    const note = await api('/drawer', 'POST', { text: '揮劍', projectId });
    await api(`/design-links/${link.linkId}/attach`, 'POST', { drawerNoteId: note.id });
    assert.ok(!(await rules()).includes('chapter_without_quest'), 'a note from it is in the drawer: not asked for again');
    quest = (await api(`/drawer/${note.id}/give`, 'POST', { memberId: member })).id;
    await done('chapter_without_quest');
  });

  test('the passage changed after the start: told, or finished, and gone', async () => {
    const second = await api(`/projects/${projectId}/design-links`, 'POST', { chapterId: loop, passage: '第一段要做的事。' });
    await api(`/design-links/${second.linkId}/attach`, 'POST', { questId: quest });
    await write(loop, (text) => text.replace('第一段要做的事。', '第一段改成別的事。'));
    const step = (await open('doc_changed'))[0]!;
    assert.deepEqual([step.facts, step.target], [{ title: '揮劍', chapter: '核心循環', name: '美術' }, { page: 'quests', questId: quest }]);
    await api(`/design-links/${second.linkId}/tell-member`, 'POST', {});
    await done('doc_changed');
  });

  test('a member stopped on a question, and a turn-in: first in the list, gone once dealt with', async () => {
    db((own) => own.prepare("INSERT INTO desk_items (id, kind, project_id, quest_id, member_id, member_name, snapshot, reason, created_at) VALUES ('dsk_s', 'stopped', ?, ?, ?, '美術', '要用哪一個？', 'looks-like-question', '2026-12-19T00:00:00.000Z')").run(projectId, quest, member));
    const asks = (await open('member_asks'))[0]!;
    assert.deepEqual([asks.facts['name'], asks.target], ['美術', { page: 'desk', itemId: 'dsk_s' }]);
    await api('/desk/dsk_s/dismiss', 'POST', {});
    await done('member_asks');

    await turnIn(quest);
    const first = (await steps()).items[0]!;
    assert.deepEqual([first.rule, first.variant, first.facts['title'], first.target], ['desk_item', 'accept', '揮劍', { page: 'desk', itemId: await deskItem(quest) }]);
    seen.add('desk_item');
    await api(`/desk/${await deskItem(quest)}/accept`, 'POST', {});
    await done('desk_item');
  });

  test('a quest whose member left, and one in the user\'s own hands', async () => {
    const leaver = await addMember(core, projectId, { roleId: 'tester', name: '測試' });
    const left = (await api(`/members/${leaver}/quests`, 'POST', { title: '試第一關', text: '試第一關' })).id;
    await call(core, `/members/${leaver}`, { method: 'DELETE' });
    const step = (await open('unclaimed_quest'))[0]!;
    assert.deepEqual([step.variant, step.facts['name'], step.target], ['left', '測試', { page: 'desk', itemId: await deskItem(left) }]);
    assert.ok(!(await rules()).includes('desk_item'), 'nobody waits for an answer there: said once');
    await api(`/quests/${left}/move`, 'POST', { memberId: member });
    await done('unclaimed_quest');
    db((own) => own.prepare("INSERT INTO quests (id, project_id, title, origin, held_since, created_at) VALUES ('qst_own', ?, '想名字', 'opened', 't', 't')").run(projectId));
    const mine = (await open('unclaimed_quest'))[0]!;
    assert.deepEqual([mine.variant, mine.facts['title'], mine.target], ['', '想名字', { page: 'quests', questId: 'qst_own' }]);
    await api('/quests/qst_own/finish', 'POST', {});
    await done('unclaimed_quest');
    assert.ok(!(await rules()).includes('keep_lessons') && !(await rules()).includes('store_items'), 'not while something is still being made');
    await turnIn(left);
    await api(`/desk/${await deskItem(left)}/accept`, 'POST', {});
  });

  test('work that waited: what it waited for is done, so it can be handed out', async () => {
    const [first, second] = (await api(`/projects/${projectId}/work-items`, 'POST', { titles: ['做地圖', '擺寶箱'] })).ids as [string, string];
    await api(`/work-items/${second}/waits`, 'PUT', { on: [first] });
    assert.ok(!(await rules()).includes('work_freed'), 'not while the other is still to be done');
    await api(`/work-items/${first}`, 'PATCH', { mine: true });
    await api(`/work-items/${first}`, 'PATCH', { done: true });
    const step = (await open('work_freed'))[0]!;
    assert.deepEqual([step.facts['title'], step.facts['waited'], step.target], ['擺寶箱', '做地圖', { page: 'progress', workId: second }]);
    await api(`/work-items/${second}`, 'PATCH', { mine: true });
    await done('work_freed');
    for (const id of [second, first]) await api(`/work-items/${id}`, 'DELETE');
  });

  test('the last part: trying it, committing it, the shop, what was learned', async () => {
    // The play window is put away by default: nothing there to suggest, until it is turned on (from the next start).
    assert.ok(!(await rules()).includes('try_the_game'));
    await api('/settings', 'PATCH', { values: { 'playWindow.shown': true } });
    await core.restart();
    assert.deepEqual((await open('try_the_game'))[0]!.target, { page: 'play' });
    db((own) => own.prepare("INSERT INTO play_tabs (id, project_id, url, created_at) VALUES ('tab_x', ?, 'http://localhost/', 't')").run(projectId));
    await done('try_the_game');

    const build = async () => {
      const step = (await open('build_game'))[0]!;
      return [step.variant, step.facts['name'] ?? null, step.target];
    };
    assert.deepEqual(await build(), ['no_command', null, { page: 'runSheet', entryId: null }], 'no command is marked as the build');
    await api(`/projects/${projectId}/run-sheet`, 'POST', { name: '測試', command: 'npm test' });
    assert.equal((await build())[0], 'no_command', 'LUDYN does not guess');
    const command = (await api(`/projects/${projectId}/run-sheet`, 'POST', { name: '打包', command: 'npm run build', isBuild: true })).id;
    assert.deepEqual(await build(), ['', '打包', { page: 'runSheet', entryId: command }]);
    const state = (running: string | null, at: string | null, code: number | null) => db((own) => own.prepare('UPDATE run_sheet_entries SET running_since = ?1, last_ended_at = ?2, last_exit_code = ?3, last_success_at = CASE WHEN ?3 = 0 THEN ?2 ELSE last_success_at END WHERE id = ?4').run(running, at, code, command));
    state(null, '2026-12-19T06:00:00.000Z', 1);
    assert.deepEqual([(await build())[0], (await open('build_game'))[0]!.facts['code']], ['failed', 1]);
    state('2026-12-19T06:01:00.000Z', '2026-12-19T06:00:00.000Z', 1);
    assert.ok(!(await rules()).includes('build_game'), 'not while it is being built');
    state(null, '2026-12-19T06:02:00.000Z', 0);
    await done('build_game');

    assert.ok(!(await rules()).includes('commit_work'), 'no repository: the step is left out');
    git('init', '-q', '-b', 'main');
    const commit = (await open('commit_work'))[0]!;
    assert.deepEqual([commit.facts['n'], commit.target], [3, { page: 'git' }]);
    git('add', '-A');
    git('commit', '-q', '-m', 'first');
    await done('commit_work');
    writeFileSync(path.join(folder, 'later.txt'), 'x');
    assert.ok(!(await rules()).includes('commit_work'), 'changed files, but nothing taken in since the last commit');

    const shop = (await open('store_items'))[0]!;
    assert.deepEqual(shop.target, { page: 'planning', tab: 'store' });
    const list = (await api(`/projects/${projectId}/store`)).items as Array<{ id: string; state: string }>;
    for (const item of list.filter((one) => one.state !== 'tbc')) await api(`/projects/${projectId}/store/${item.id}/state`, 'POST', { state: 'done' });
    await done('store_items');

    assert.deepEqual((await open('keep_lessons'))[0]!.target, { page: 'shelf' }, 'the style book on the Shelf is not something learned');
    await api(`/projects/${projectId}/lessons`, 'POST', { claim: '落地的縮放要在 0.1 秒內結束', sources: [{ kind: 'user_said', ref: '2026-12-19 我說的' }] });
    await done('keep_lessons');
  });

  test('every rule was seen open and seen gone, and nothing is left to do but what is really open', async () => {
    assert.deepEqual([NEXT_RULES.filter((rule) => !seen.has(rule)), NEXT_RULES.filter((rule) => !gone.has(rule))], [[], []]);
    assert.deepEqual(await rules(), []);
  });

  test('the doc\'s folder cannot be read: its steps are left out, the page and the others stay', async () => {
    await write(feel, (text) => `${text}\n跳躍。\n`);
    const left = (await api(`/members/${member}/quests`, 'POST', { title: '跳躍', text: '跳躍' })).id;
    await turnIn(left);
    assert.deepEqual(await rules(), ['desk_item', 'chapter_not_ready']);
    renameSync(path.join(folder, 'design-doc'), path.join(folder, 'moved'));
    assert.deepEqual(await rules(), ['desk_item']);
    assert.equal((await api(`/projects/${projectId}/progress`)).docProblem, 'unreadable');
    renameSync(path.join(folder, 'moved'), path.join(folder, 'design-doc'));
    assert.deepEqual(await rules(), ['desk_item', 'chapter_not_ready']);
  });

  test('git is broken: only its step is left out', async () => {
    writeFileSync(path.join(folder, '.git', 'HEAD'), 'not a head');
    assert.deepEqual(await rules(), ['desk_item', 'chapter_not_ready']);
  });
});

describe('milestones in the list', () => {
  const chapter = (chapterId: string, title: string) => ({ chapterId, title, state: 'ready' as const, openItems: 0, redraftWaiting: false, quests: [], inDrawer: 0, onBoard: 0, dropped: 0, noQuestNeeded: false });
  const stone = { id: 'mst_a', name: '可玩', chapterIds: ['late'], questIds: [], reachedAt: null, questsLeft: [], chaptersLeft: ['late'] };
  const list = async (milestones: ProjectProgress['milestones'], accepted: number) => {
    const own = openDatabase(':memory:');
    try {
      const view: ProjectProgress = { counted: { total: 2, byStanding: { accepted, unclaimed: 0, waits_for_you: 0, sent_back: 0, in_progress: 2 - accepted }, percent: accepted * 50 }, preparing: 0, hasDoc: true, docProblem: null, chapters: [chapter('early', '前'), chapter('late', '後')], unlinked: [], stuck: [], milestones, membersAsking: 0, thisComputerOnly: false };
      return (await new NextStepList({ db: own, progress: () => view, asking: () => [], nameOf: () => '', freed: () => [], changed: () => [], store: () => ({ items: [{ id: 'name', state: 'none' }] }), git: async () => null, publish: () => {} }).of('prj_a')).items;
    } finally {
      own.close();
    }
  };
  test('of two chapters with nobody on them, the one the next milestone needs goes first', async () => {
    const chapters = (items: NextStep[]) => items.filter((step) => step.rule === 'chapter_without_quest').map((step) => [step.facts['chapter'], step.inNextMilestone]);
    assert.deepEqual(chapters(await list([], 0)), [['前', false], ['後', false]]);
    assert.deepEqual(chapters(await list([stone], 0)), [['後', true], ['前', false]]);
  });
  test('a milestone reached opens the build and the shop steps before everything is taken in', async () => {
    const shop = (items: NextStep[]) => items.filter((step) => step.rule === 'store_items').map((step) => step.variant);
    const build = (items: NextStep[]) => items.some((step) => step.rule === 'build_game');
    assert.deepEqual([build(await list([stone], 1)), build(await list([{ ...stone, reachedAt: 't', chaptersLeft: [] }], 1))], [false, true]);
    assert.deepEqual([shop(await list([stone], 1)), shop(await list([{ ...stone, reachedAt: 't', chaptersLeft: [] }], 1)), shop(await list([], 2))], [[], ['milestone'], ['']]);
  });
});

describe('a build for every milestone', () => {
  const stone = (id: string, reachedAt: string | null) => ({ id, name: id, chapterIds: [], questIds: ['q'], reachedAt, questsLeft: [], chaptersLeft: [] });
  const asked = async (milestones: ProjectProgress['milestones'], build: [endedAt: string, code: number, successAt: string | null]) => {
    const own = openDatabase(':memory:');
    try {
      own.prepare("INSERT INTO projects (id, name, folder_path, folder_key, created_at, updated_at) VALUES ('prj_a', 'a', 'C:/a', 'c:/a', 't', 't')").run();
      own.prepare("INSERT INTO run_sheet_entries (id, project_id, name, command, folder, position, created_at, updated_at, is_build, last_ended_at, last_exit_code, last_success_at) VALUES ('run_a', 'prj_a', '打包', 'x', '', 0, 't', 't', 1, ?, ?, ?)").run(...build);
      const view: ProjectProgress = { counted: { total: 2, byStanding: { accepted: 1, unclaimed: 0, waits_for_you: 0, sent_back: 0, in_progress: 1 }, percent: 50 }, preparing: 0, hasDoc: true, docProblem: null, chapters: [], unlinked: [], stuck: [], milestones, membersAsking: 0, thisComputerOnly: false };
      const { items } = await new NextStepList({ db: own, progress: () => view, asking: () => [], nameOf: () => '', freed: () => [], changed: () => [], store: () => ({ items: [] }), git: async () => null, publish: () => {} }).of('prj_a');
      const step = items.find((one) => one.rule === 'build_game');
      return step ? [step.variant, step.facts['milestone'] ?? null] : null;
    } finally {
      own.close();
    }
  };
  test('asked again when a milestone is reached after the last good build, and only then', async () => {
    const first = stone('第一個', '2026-12-10T00:00:00.000Z');
    const second = stone('第二個', '2026-12-18T00:00:00.000Z');
    const good = ['2026-12-11T00:00:00.000Z', 0, '2026-12-11T00:00:00.000Z'] as [string, number, string];
    assert.equal(await asked([first, stone('第二個', null)], good), null, 'built after the first one');
    assert.deepEqual(await asked([first, second], good), ['again', '第二個'], 'the second one was reached since');
    assert.deepEqual(await asked([first, second], ['2026-12-19T00:00:00.000Z', 1, good[2]]), ['failed', null], 'tried since, and it failed');
    assert.equal(await asked([first, second], ['2026-12-19T00:00:00.000Z', 0, '2026-12-19T00:00:00.000Z']), null, 'built after the second one');
    assert.equal(await asked([first, second], ['2026-12-20T00:00:00.000Z', 1, '2026-12-19T00:00:00.000Z']), null, 'a later run that fails does not undo it');
  });
});

describe('a source that fails costs only its own step', () => {
  const quiet = { questId: 'q', title: '甲', standing: 'accepted', holder: null, waitsFor: null, from: null, deskItemId: null, since: '2026-12-19T00:00:00.000Z', sentBackNote: null, parts: { out: 0, back: 0 }, partOf: null, preparing: false } as const;
  const view: ProjectProgress = {
    counted: { total: 1, byStanding: { accepted: 1, unclaimed: 0, waits_for_you: 0, sent_back: 0, in_progress: 0 }, percent: 100 },
    preparing: 0,
    hasDoc: true,
    docProblem: null,
    chapters: [{ chapterId: 'abc123', title: '章', state: 'ready', openItems: 0, redraftWaiting: false, quests: [], inDrawer: 0, onBoard: 0, dropped: 0, noQuestNeeded: false }],
    unlinked: [quiet],
    stuck: [],
    milestones: [],
    membersAsking: 0,
    thisComputerOnly: false,
  };
  const fine: Omit<NextStepsOptions, 'db'> = {
    progress: () => view,
    asking: () => [{ memberId: 'm', since: 't', deskItemId: null }],
    nameOf: () => '程式',
    freed: () => [], changed: () => [{ questId: 'q', questTitle: '甲', chapter: '章', memberId: 'm' }],
    store: () => ({ items: [{ id: 'name', state: 'none' }] }),
    git: async () => ({ changes: 1, lastCommitAt: null }),
    publish: () => {},
  };
  const fail = () => {
    throw new Error('cannot be read');
  };
  const all = ['member_asks', 'set_art_style', 'invite_member', 'doc_changed', 'chapter_without_quest', 'try_the_game', 'build_game', 'commit_work', 'store_items', 'keep_lessons'];
  const cases: Array<[string, Partial<NextStepsOptions>, string | null]> = [
    ['nothing fails', {}, null],
    ['the waiting cards', { asking: fail }, 'member_asks'],
    ['the links of the doc', { changed: fail }, 'doc_changed'],
    ['the shop list', { store: fail }, 'store_items'],
    ['git says no', { git: async () => fail() }, 'commit_work'],
    ['git never answers', { git: () => new Promise(() => {}), gitWaitMs: 20 }, 'commit_work'],
  ];
  for (const [name, broken, without] of cases) {
    test(name, async () => {
      const own = openDatabase(':memory:');
      try {
        const listed = (await new NextStepList({ db: own, ...fine, ...broken }).of('prj_a')).items.map((step) => step.rule);
        assert.deepEqual(listed, all.filter((rule) => rule !== without));
      } finally {
        own.close();
      }
    });
  }
});
