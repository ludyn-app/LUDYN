import assert from 'node:assert/strict';
import { readFileSync, renameSync } from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { after, before, describe, mock, test } from 'node:test';
import type { ProgressQuest, ProjectProgress } from '../../src/shared/progress.ts';
import { API_REVISION, REVISION_HEADER } from '../../src/shared/api-types.ts';
import { makePicture } from '../fixtures/picture.mjs';
import { addMember, call, startTestCore, type TestCore } from './helpers.ts';

// How far a project is, through a real core, in order: a doc, two quests from each of three chapters, three of
// them taken in.

const DAY = 86_400_000;
let core: TestCore;
let folder: string;
let projectId: string;
let member: string;
const chapters: string[] = [];
const quests: string[] = [];

const api = async (pathname: string, method = 'GET', body?: unknown) => {
  const answer = await call(core, pathname, body === undefined ? { method } : { method, body });
  assert.ok(answer.status < 300, `${method} ${pathname}: ${answer.status} ${JSON.stringify(answer.body)}`);
  return answer.body;
};
const progress = async (): Promise<ProjectProgress> => await api(`/projects/${projectId}/progress`);
const counts = (view: ProjectProgress) => [view.counted.byStanding.accepted, view.counted.total, view.counted.percent];
const perChapter = (view: ProjectProgress) => view.chapters.map((one) => [one.quests.filter((quest) => quest.standing === 'accepted').length, one.quests.length]);
const stuck = (view: ProjectProgress) => view.stuck.map((one) => [one.title, one.standing]);
const find = (view: ProjectProgress, questId: string): ProgressQuest => [...view.chapters.flatMap((one) => one.quests), ...view.unlinked, ...view.stuck].find((one) => one.questId === questId)!;

/** "Start the work" on a passage of a chapter, the way the window does it: link, quest, attach. */
async function startFrom(chapterId: string, passage: string, title: string): Promise<string> {
  const link = await api(`/projects/${projectId}/design-links`, 'POST', { chapterId, passage });
  const quest = await api(`/members/${member}/quests`, 'POST', { title, text: title });
  await api(`/design-links/${link.linkId}/attach`, 'POST', { questId: quest.id });
  return quest.id;
}
const tool = async (memberId: string, name: string, args: Record<string, unknown>) => {
  const answer = await api(`/members/${memberId}/tools/${name}`, 'POST', args);
  assert.ok(answer.ok && answer.result.result !== 'refused', JSON.stringify(answer.result));
};
const turnIn = (questId: string) => tool(member, 'hand_over', { quest_id: questId, to: 'boss', kind: 'done', note: '做好了', files: [makePicture(folder)] });
const deskItem = async (questId: string) => (await api('/desk')).items.find((one: { questId: string }) => one.questId === questId).id as string;
const accept = async (questId: string) => await api(`/desk/${await deskItem(questId)}/accept`, 'POST', {});
const sendBack = async (questId: string, note: string) => await api(`/desk/${await deskItem(questId)}/send-back`, 'POST', { note, text: note });

before(async () => {
  core = await startTestCore();
  folder = core.makeFolder('castle');
  projectId = (await api('/projects', 'POST', { folderPath: folder })).id;
});
after(async () => {
  mock.timers.reset();
  await core.stop();
});

describe('how far a project is', () => {
  test('an empty project says nothing is there, not 0 percent', async () => {
    const view = await progress();
    assert.deepEqual([view.hasDoc, view.docProblem, view.chapters, view.unlinked, view.stuck, counts(view)], [false, null, [], [], [], [0, 0, null]]);
    assert.equal((await call(core, '/projects/prj_none/progress')).status, 404);
  });

  test('two quests from each of three chapters', async () => {
    const doc = await api(`/projects/${projectId}/design-doc`, 'POST', { inProject: true, title: '城堡', chapters: [{ title: '核心循環' }, { title: '操作與手感' }, { title: '關卡與內容' }] });
    for (const chapter of doc.chapters) {
      chapters.push(chapter.chapterId);
      const url = `/projects/${projectId}/design-doc/chapters/${chapter.chapterId}`;
      const text = readFileSync(path.join(folder, 'design-doc', chapter.file), 'utf8');
      await api(`${url}/text`, 'PUT', { text: `${text}\n第一段要做的事。\n\n第二段要做的事。\n` });
    }
    member = await addMember(core, projectId, { roleId: 'engineer', name: '程式' });
    for (const [index, chapter] of chapters.entries()) {
      quests.push(await startFrom(chapter, '第一段要做的事。', `章${index + 1}甲`));
      quests.push(await startFrom(chapter, '第二段要做的事。', `章${index + 1}乙`));
    }
    const view = await progress();
    assert.deepEqual(counts(view), [0, 6, 0]);
    assert.deepEqual(view.chapters.map((one) => one.title), ['核心循環', '操作與手感', '關卡與內容']);
    assert.deepEqual(perChapter(view), [[0, 2], [0, 2], [0, 2]]);
    assert.deepEqual([view.unlinked, view.stuck], [[], []]);
    assert.deepEqual(find(view, quests[0]!).holder, { memberId: member, name: '程式' });
  });

  test('three taken in, one waiting: 3 of 6, and each chapter its own number', async () => {
    for (const index of [0, 1, 2, 3]) await turnIn(quests[index]!);
    for (const index of [0, 1, 2]) await accept(quests[index]!);
    const view = await progress();
    assert.deepEqual(counts(view), [3, 6, 50]);
    assert.deepEqual(perChapter(view), [[2, 2], [1, 2], [0, 2]]);
    assert.deepEqual(stuck(view), [['章2乙', 'waits_for_you']]);
    const waiting = find(view, quests[3]!);
    assert.deepEqual([waiting.waitsFor, waiting.holder, waiting.from?.name], ['accept', null, '程式']);
    assert.equal(waiting.deskItemId, await deskItem(quests[3]!));
  });

  test('sent back, it is stuck with the reason, and the count stays', async () => {
    await sendBack(quests[3]!, '落地太慢，縮短到 0.1 秒');
    const view = await progress();
    assert.deepEqual(counts(view), [3, 6, 50]);
    assert.deepEqual(stuck(view), [['章2乙', 'sent_back']]);
    const back = find(view, quests[3]!);
    assert.deepEqual([back.sentBackNote, back.holder?.name, back.waitsFor], ['落地太慢，縮短到 0.1 秒', '程式', null]);
  });

  test('closed and opened on the same database, now and 40 days later: every number is the same', async () => {
    const was = await progress();
    await core.restart();
    assert.deepEqual(await progress(), was);
    await core.core.close();
    mock.timers.enable({ apis: ['Date'], now: Date.now() + 40 * DAY });
    await core.reopen();
    assert.equal((await api(`/quests?projectId=${projectId}`)).items.length, 3, 'the quest log itself has let go of what was taken in over 30 days ago');
    assert.deepEqual(await progress(), was);
    await core.core.close();
    mock.timers.reset();
    await core.reopen();
    assert.deepEqual(await progress(), was);
  });

  test('handed in again it waits, taken in it is done', async () => {
    await turnIn(quests[3]!);
    assert.deepEqual(stuck(await progress()), [['章2乙', 'waits_for_you']]);
    await accept(quests[3]!);
    const view = await progress();
    assert.deepEqual([counts(view), view.stuck], [[4, 6, 66], []]);
  });

  test('one quest from two chapters is in both and counted once', async () => {
    const quest = await startFrom(chapters[0]!, '第一段要做的事。', '跨兩章');
    const second = await api(`/projects/${projectId}/design-links`, 'POST', { chapterId: chapters[2], passage: '第一段要做的事。' });
    await api(`/design-links/${second.linkId}/attach`, 'POST', { questId: quest });
    const view = await progress();
    assert.equal(view.counted.total, 7);
    assert.deepEqual(perChapter(view), [[2, 3], [2, 2], [0, 3]]);
  });

  test('a note in the drawer is not a quest; given to a member it counts in its chapter', async () => {
    const link = await api(`/projects/${projectId}/design-links`, 'POST', { chapterId: chapters[1], passage: '第一段要做的事。' });
    const note = await api('/drawer', 'POST', { text: '之後做的', projectId });
    await api(`/design-links/${link.linkId}/attach`, 'POST', { drawerNoteId: note.id });
    let view = await progress();
    assert.deepEqual([view.counted.total, view.chapters[1]!.inDrawer, perChapter(view)[1]], [7, 1, [2, 2]]);
    await api(`/drawer/${note.id}/give`, 'POST', { memberId: member });
    view = await progress();
    assert.deepEqual([view.counted.total, view.chapters[1]!.inDrawer, perChapter(view)[1], view.unlinked], [8, 0, [2, 3], []]);
    const tossed = await api(`/projects/${projectId}/design-links`, 'POST', { chapterId: chapters[1], passage: '第一段要做的事。' });
    const other = await api('/drawer', 'POST', { text: '不要了', projectId });
    await api(`/design-links/${tossed.linkId}/attach`, 'POST', { drawerNoteId: other.id });
    await api(`/drawer/${other.id}/toss`, 'POST', {});
    assert.equal((await progress()).chapters[1]!.inDrawer, 0);
  });

  test('a chapter renamed, deleted and restored keeps its quests', async () => {
    const url = `/projects/${projectId}/design-doc/chapters/${chapters[0]}`;
    await api(`${url}/rename`, 'POST', { title: '主循環' });
    let view = await progress();
    assert.deepEqual([view.chapters[0]!.title, perChapter(view)[0], view.counted.total], ['主循環', [2, 3], 8]);
    await api(url, 'DELETE');
    view = await progress();
    assert.deepEqual(view.chapters.map((one) => [one.title, one.state === 'deleted']), [['操作與手感', false], ['關卡與內容', false], ['主循環', true]]);
    assert.deepEqual([perChapter(view)[2], view.counted.total, view.unlinked], [[2, 3], 8, []]);
    await api(`${url}/restore`, 'POST', {});
    view = await progress();
    assert.deepEqual([view.chapters[0]!.title, view.chapters[0]!.state, perChapter(view)[0]], ['主循環', 'draft', [2, 3]]);
  });

  test('parts are not quests of their own in the count; a quest with no chapter is listed apart', async () => {
    const quest = (await api(`/members/${member}/quests`, 'POST', { title: '成就', text: '成就' })).id;
    const helper = await addMember(core, projectId, { roleId: 'tester', name: '測試' });
    for (const [from, to] of [[member, helper], [helper, member]]) await api('/lines', 'PUT', { fromMemberId: from, toMemberId: to, mode: 'direct' });
    await tool(member, 'split_up', { quest_id: quest, parts: [{ to: '測試', title: '一半', note: '前半' }, { to: '測試', title: '另一半', note: '後半' }] });
    let view = await progress();
    assert.deepEqual([view.counted.total, view.unlinked.map((one) => [one.title, one.parts])], [9, [['成就', { out: 2, back: 0 }]]]);
    const part = (await api(`/quests?projectId=${projectId}`)).items.find((one: { title: string }) => one.title === '一半').id;
    await tool(helper, 'hand_over', { quest_id: part, to: '程式', kind: 'done', note: '前半好了', files: [makePicture(folder)] });
    view = await progress();
    assert.deepEqual([view.counted.total, view.unlinked[0]!.parts], [9, { out: 1, back: 1 }]);
  });

  test('a member leaves: what they had is with nobody, and stuck', async () => {
    const leaver = await addMember(core, projectId, { roleId: 'artist', name: '美術' });
    const quest = (await api(`/members/${leaver}/quests`, 'POST', { title: '開場動畫', text: '開場動畫' })).id;
    assert.equal((await call(core, `/members/${leaver}`, { method: 'DELETE' })).status, 204);
    const view = await progress();
    const left = find(view, quest);
    assert.deepEqual([left.standing, left.waitsFor, left.from?.name], ['unclaimed', null, '美術']);
    assert.ok(view.stuck.some((one) => one.questId === quest));
  });

  test('quests that only get the work ready are said, not counted', async () => {
    const was = (await progress()).counted.total;
    const ready: string[] = [];
    for (const title of ['追問', '風格書', '商店文字']) ready.push((await api(`/members/${member}/quests`, 'POST', { title, text: title })).id);
    const db = new DatabaseSync(path.join(core.dataDir, 'state', 'studio.sqlite'));
    try {
      const at = '2026-12-19T00:00:00.000Z';
      db.prepare("INSERT INTO design_rounds (id, project_id, kind, member_id, quest_id, chapters, created_at) VALUES ('rnd_x', ?, 'question', ?, ?, '[]', ?)").run(projectId, member, ready[0]!, at);
      db.prepare("INSERT INTO art_boards (id, project_id, name, position, created_at, updated_at) VALUES ('brd_x', ?, '板', 0, ?, ?)").run(projectId, at, at);
      db.prepare("INSERT INTO style_books (id, board_id, created_at) VALUES ('sbk_x', 'brd_x', ?)").run(at);
      db.prepare("INSERT INTO style_book_versions (id, book_id, number, state, member_id, quest_id, created_at) VALUES ('sbv_x', 'sbk_x', 1, 'drafting', ?, ?, ?)").run(member, ready[1]!, at);
      db.prepare("INSERT INTO store_drafts (id, project_id, item_id, member_id, member_name, quest_id, state, created_at) VALUES ('sdr_x', ?, 'short', ?, '程式', ?, 'asked', ?)").run(projectId, member, ready[2]!, at);
    } finally {
      db.close();
    }
    let view = await progress();
    assert.deepEqual([view.counted.total, view.preparing], [was, 3]);
    await turnIn(ready[2]!);
    view = await progress();
    assert.deepEqual(view.stuck.filter((one) => one.preparing).map((one) => one.title), ['商店文字'], 'still shown when it is stuck');
  });

  test('a milestone of two chapters: what is left, reached on the day of the last one, and open again', async () => {
    const addChapter = async (title: string) => {
      await api(`/projects/${projectId}/design-doc/chapters`, 'POST', { title });
      const { chapterId, file } = (await api(`/projects/${projectId}/design-doc`)).chapters.find((one: { title: string }) => one.title === title);
      await api(`/projects/${projectId}/design-doc/chapters/${chapterId}/text`, 'PUT', { text: `${readFileSync(path.join(folder, 'design-doc', file), 'utf8')}\n教跳躍。\n` });
      return chapterId as string;
    };
    const full = await addChapter('存檔');
    const saved = await startFrom(full, '教跳躍。', '存檔');
    await turnIn(saved);
    await accept(saved);
    const added = await addChapter('新手引導');
    for (const body of [{ name: '', chapterIds: [added] }, { name: '可玩' }, { name: '可玩', chapterIds: ['nowhere'] }, { name: '字'.repeat(41), chapterIds: [added] }]) assert.equal((await call(core, `/projects/${projectId}/milestones`, { method: 'POST', body })).body.code, 'invalid_milestone');
    const id = (await api(`/projects/${projectId}/milestones`, 'POST', { name: '可玩', chapterIds: [full, added] })).id;
    const stone = async () => (await progress()).milestones.find((one) => one.id === id)!;
    assert.deepEqual([(await stone()).reachedAt, (await stone()).questsLeft, (await stone()).chaptersLeft], [null, [], [added]]);
    await api(`/projects/${projectId}/chapters-without-work/${added}`, 'PUT', {});
    assert.notEqual((await stone()).reachedAt, null, 'a chapter that needs no quest does not hold it back');
    await api(`/projects/${projectId}/chapters-without-work/${added}`, 'DELETE');
    const quest = await startFrom(added, '教跳躍。', '教跳躍');
    assert.deepEqual([(await stone()).questsLeft, (await stone()).chaptersLeft], [[quest], []]);
    await turnIn(quest);
    await accept(quest);
    assert.equal((await stone()).reachedAt, (await api(`/quests/${quest}`)).acceptedAt);
    const more = await startFrom(added, '教跳躍。', '再教一次');
    assert.deepEqual([(await stone()).reachedAt, (await stone()).questsLeft], [null, [more]]);
    const second = (await api(`/projects/${projectId}/milestones`, 'POST', { name: '第二個', questIds: [more] })).id;
    await api(`/milestones/${second}`, 'PATCH', { position: 0, name: '先做' });
    assert.deepEqual((await progress()).milestones.map((one) => one.name), ['先做', '可玩']);
    assert.equal((await call(core, `/milestones/${second}`, { method: 'DELETE', headers: { [REVISION_HEADER]: String(API_REVISION) } })).status, 403);
    for (const one of [second, id]) await api(`/milestones/${one}`, 'DELETE');
    assert.deepEqual((await progress()).milestones, []);
  });

  test('the doc\'s folder is gone: said, and everything else still there', async () => {
    const was = await progress();
    renameSync(path.join(folder, 'design-doc'), path.join(folder, 'moved'));
    const view = await progress();
    assert.equal(view.docProblem, 'unreadable');
    assert.deepEqual([view.counted, view.stuck, view.chapters.length], [was.counted, was.stuck, was.chapters.length]);
    renameSync(path.join(folder, 'moved'), path.join(folder, 'design-doc'));
    assert.equal((await progress()).docProblem, null);
  });
});
