import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { after, before, describe, test } from 'node:test';
import { API_REVISION, REVISION_HEADER } from '../../src/shared/api-types.ts';
import { addMember, call, startTestCore, type TestCore } from './helpers.ts';
import { reviewedRows } from './reviewed-wording.ts';

// The design doc's routes through a real core (docs/api/design-doc.md).

let core: TestCore;
let projectId: string;
let folder: string;
const LABELS = { targetPlayTime: '目標遊玩時長', notSet: '還沒填', openQuestions: '（還沒回答的問題）', sources: '資料出處', states: { not_written: '還沒寫', draft: '草稿', questions_open: '有待答', ready: '可以做了' } };
const api = (pathname: string, method = 'GET', body?: unknown) => call(core, pathname, body === undefined ? { method } : { method, body });
const phone = (pathname: string, method: string, body: unknown) => call(core, pathname, { method, body, headers: { [REVISION_HEADER]: String(API_REVISION) } });

before(async () => {
  core = await startTestCore();
  folder = core.makeFolder('game');
  projectId = (await api('/projects', 'POST', { folderPath: folder })).body.id;
});
after(() => core.stop());

describe('making and keeping the doc', () => {
  test('no doc yet; the phone cannot make one; the window can, with the reviewed README line', async () => {
    assert.deepEqual((await api(`/projects/${projectId}/design-doc`)).body, { exists: false });
    const refused = await phone(`/projects/${projectId}/design-doc`, 'POST', { inProject: true, title: '書', chapters: [] });
    assert.equal(refused.status, 403);
    assert.equal(refused.body.code, 'window_only');
    const made = await api(`/projects/${projectId}/design-doc`, 'POST', { inProject: true, title: '星塵小鎮', chapters: [{ title: '核心循環' }, { title: '經濟', numbers: true }] });
    assert.equal(made.status, 201);
    assert.equal(made.body.confirmed, true);
    assert.deepEqual(made.body.chapters.map((c: { title: string; state: string }) => [c.title, c.state]), [['核心循環', 'not_written'], ['經濟', 'not_written']]);
    const readme = readFileSync(path.join(folder, 'design-doc', 'README.md'), 'utf8');
    assert.ok(readme.includes('章節照這張清單的順序讀。') || readme.includes('Read the chapters in the order of this list.'));
  });

  test('saving text, a change made outside, adopting it, renaming, flags, delete and restore', async () => {
    const overview = (await api(`/projects/${projectId}/design-doc`)).body;
    const loop = overview.chapters[0].chapterId as string;
    const chapterUrl = `/projects/${projectId}/design-doc/chapters/${loop}`;
    const before = (await api(chapterUrl)).body;
    const raw = readFileSync(path.join(folder, 'design-doc', '核心循環.md'), 'utf8');
    const saved = await api(`${chapterUrl}/text`, 'PUT', { text: `${raw}\n採集、合成、賣。\n` });
    assert.deepEqual(saved.body, { written: true, revision: before.revision + 1 });
    assert.ok((await api(chapterUrl)).body.text.includes('採集、合成、賣。'));

    writeFileSync(path.join(folder, 'design-doc', '核心循環.md'), `${readFileSync(path.join(folder, 'design-doc', '核心循環.md'), 'utf8')}外面加的。\n`);
    const changed = (await api(chapterUrl)).body;
    assert.equal(changed.disk, 'changed');
    assert.ok(changed.outsideDiff.some((d: { op: string; line: string }) => d.op === 'add' && d.line === '外面加的。'));
    // Screens step 5: the hash settle-conflict asks for, the same core checks (LF, no BOM); none while the disk is the same.
    const onDisk = readFileSync(path.join(folder, 'design-doc', '核心循環.md'), 'utf8');
    assert.equal(changed.diskHash, createHash('sha256').update(onDisk.replace(/^﻿/, '').replace(/\r\n/g, '\n')).digest('hex'));
    assert.equal(before.diskHash, undefined);
    // A save with the right chapter id, while the chapter changed outside: nothing is written.
    const validText = readFileSync(path.join(folder, 'design-doc', '核心循環.md'), 'utf8').replace('外面加的。', '我打的。');
    assert.deepEqual((await api(`${chapterUrl}/text`, 'PUT', { text: validText })).body, { written: false, disk: 'changed' });
    assert.equal((await phone(`${chapterUrl}/adopt-outside`, 'POST', {})).status, 403);
    assert.equal((await api(`${chapterUrl}/adopt-outside`, 'POST', {})).body.revision, before.revision + 2);

    assert.deepEqual((await api(`${chapterUrl}/rename`, 'POST', { title: '主循環' })).body, { file: '主循環.md' });
    assert.deepEqual((await api(`${chapterUrl}/flags`, 'PATCH', { ready: true })).body, { written: true });
    assert.equal((await api(chapterUrl, 'DELETE')).status, 204);
    assert.equal((await api(chapterUrl)).body.code, 'chapter_not_found');
    // 刪掉的章節: listed while deleted, gone from the list once back.
    assert.deepEqual((await api(`/projects/${projectId}/design-doc/deleted`)).body.chapters.map((c: { chapterId: string; title: string; quests: number }) => [c.chapterId, c.title, c.quests]), [[loop, '主循環', 0]]);
    assert.deepEqual((await api(`${chapterUrl}/restore`, 'POST', {})).body, { file: '主循環.md' });
    assert.deepEqual((await api(`/projects/${projectId}/design-doc/deleted`)).body.chapters, []);
    assert.equal((await api(`/projects/${projectId}/design-doc`)).body.chapters.find((c: { chapterId: string }) => c.chapterId === loop).state, 'ready');
  });

  test('export: markdown and html from the accepted versions, with the window\'s labels; labels are required', async () => {
    const md = (await api(`/projects/${projectId}/design-doc/export`, 'POST', { format: 'markdown', labels: LABELS })).body;
    assert.ok(md.text.startsWith('# 星塵小鎮\n\n目標遊玩時長：還沒填\n'));
    assert.ok(md.text.includes('## 主循環') && md.text.includes('外面加的。'), 'the adopted outside change is in it');
    const html = (await api(`/projects/${projectId}/design-doc/export`, 'POST', { format: 'html', labels: LABELS })).body;
    assert.ok(html.text.startsWith('<!doctype html>'));
    assert.equal((await api(`/projects/${projectId}/design-doc/export`, 'POST', { format: 'markdown' })).body.code, 'invalid_labels');
  });

  test('a round started from the window reaches the member as a quest; its view and answers are routes too', async () => {
    const member = await addMember(core, projectId, { roleId: 'designer', name: '企劃' });
    const overview = (await api(`/projects/${projectId}/design-doc`)).body;
    const chapter = overview.chapters.find((c: { title: string }) => c.title === '經濟').chapterId;
    const started = await api(`/projects/${projectId}/design-rounds`, 'POST', { memberId: member, chapters: [chapter] });
    assert.equal(started.status, 201);
    const round = (await api(`/design-rounds/${started.body.roundId}`)).body;
    assert.deepEqual(round.chapters.map((c: { chapter: string }) => c.chapter), [chapter]);
    assert.equal((await phone(`/projects/${projectId}/design-rounds`, 'POST', { memberId: member, chapters: [chapter] })).status, 403);
  });
});

describe('chapters through the core', () => {
  test('a save that changes or removes the chapter id line is refused; ready, numbers and own keys may change', async () => {
    const overview = (await api(`/projects/${projectId}/design-doc`)).body;
    const chapter = overview.chapters.find((c: { title: string }) => c.title === '經濟');
    const url = `/projects/${projectId}/design-doc/chapters/${chapter.chapterId}/text`;
    const file = path.join(folder, 'design-doc', chapter.file);
    const raw = readFileSync(file, 'utf8');
    const changedId = raw.replace(`chapter: ${chapter.chapterId}`, 'chapter: zzzzzz');
    const removedId = raw.replace(`chapter: ${chapter.chapterId}\n`, '');
    for (const text of [changedId, removedId, '# 經濟\n\n沒有開頭幾行。\n']) {
      const refused = await api(url, 'PUT', { text });
      assert.equal(refused.status, 422);
      assert.equal(refused.body.code, 'invalid_text');
    }
    assert.equal(readFileSync(file, 'utf8'), raw, 'nothing was written');
    const fine = raw.replace('ready: no', 'ready: yes').replace('numbers: yes', 'numbers: no').replace('---\n#', 'owner: 小華\n---\n#');
    assert.equal((await api(url, 'PUT', { text: fine })).body.written, true);
  });

  test('export through the phone token gives only accepted versions: no outside change, no waiting redraft', async () => {
    const overview = (await api(`/projects/${projectId}/design-doc`)).body;
    const chapter = overview.chapters.find((c: { title: string }) => c.title === '經濟');
    const file = path.join(folder, 'design-doc', chapter.file);
    writeFileSync(file, `${readFileSync(file, 'utf8')}\n手機不該看到的外面改動。\n`);
    const phoned = await phone(`/projects/${projectId}/design-doc/export`, 'POST', { format: 'markdown', labels: LABELS });
    assert.equal(phoned.status, 200, 'export is read-only, so the phone may call it');
    assert.ok(!phoned.body.text.includes('手機不該看到'));
    assert.deepEqual(phoned.body.unaccepted.map((u: { title: string }) => u.title), ['經濟']);
  });
});

describe('rounds and redrafts through the core', () => {
  const chapterOf = async (title: string) => (await api(`/projects/${projectId}/design-doc`)).body.chapters.find((c: { title: string }) => c.title === title);

  test('the chapter id: another chapter\'s id is refused too; adopting an outside file whose id was changed is refused, nothing moves', async () => {
    const econ = await chapterOf('經濟');
    const loop = await chapterOf('主循環');
    const file = path.join(folder, 'design-doc', econ.file);
    const raw = readFileSync(file, 'utf8');
    const other = await api(`/projects/${projectId}/design-doc/chapters/${econ.chapterId}/text`, 'PUT', { text: raw.replace(`chapter: ${econ.chapterId}`, `chapter: ${loop.chapterId}`) });
    assert.deepEqual([other.status, other.body.code], [422, 'invalid_text']);
    assert.equal(readFileSync(file, 'utf8'), raw);
    // Outside, someone changes the id; adopting it is refused (keepsChapterId in the store).
    writeFileSync(file, raw.replace(`chapter: ${econ.chapterId}`, 'chapter: nosuch'));
    const before = (await api(`/projects/${projectId}/design-doc/chapters/${econ.chapterId}`)).body.revision;
    const adopted = await api(`/projects/${projectId}/design-doc/chapters/${econ.chapterId}/adopt-outside`, 'POST', {});
    assert.deepEqual([adopted.status, adopted.body.code], [422, 'invalid_text']);
    assert.equal((await api(`/projects/${projectId}/design-doc/chapters/${econ.chapterId}`)).body.revision, before);
    await api(`/projects/${projectId}/design-doc/chapters/${econ.chapterId}/revert-outside`, 'POST', {});
    assert.equal((await api(`/projects/${projectId}/design-doc/chapters/${econ.chapterId}`)).body.disk, 'same', 'going back still works');
  });

  test('git conflict markers are refused in a save and in adopting an outside change (corrected); the disk conflict is shown', async () => {
    const econ = await chapterOf('經濟');
    const file = path.join(folder, 'design-doc', econ.file);
    const raw = readFileSync(file, 'utf8');
    const conflicted = `${raw}<<<<<<< HEAD\n我這邊\n=======\n合併進來的\n>>>>>>> branch\n`;
    const saved = await api(`/projects/${projectId}/design-doc/chapters/${econ.chapterId}/text`, 'PUT', { text: conflicted });
    assert.deepEqual([saved.status, saved.body.code], [422, 'conflict_markers'], 'the code alone until a sentence is chosen');
    assert.equal(readFileSync(file, 'utf8'), raw, 'nothing written');
    // The same content arriving from outside (a git merge): shown as a conflict, not adoptable, going back works.
    writeFileSync(file, conflicted);
    assert.equal((await chapterOf('經濟')).conflict, true);
    assert.equal((await api(`/projects/${projectId}/design-doc/chapters/${econ.chapterId}`)).body.conflict, true);
    const adopted = await api(`/projects/${projectId}/design-doc/chapters/${econ.chapterId}/adopt-outside`, 'POST', {});
    assert.deepEqual([adopted.status, adopted.body.code], [422, 'conflict_markers']);
    await api(`/projects/${projectId}/design-doc/chapters/${econ.chapterId}/revert-outside`, 'POST', {});
    assert.equal((await chapterOf('經濟')).conflict, false);
    // The chapter key twice in the front matter is refused, not one of them taken.
    const twice = raw.replace(`chapter: ${econ.chapterId}\n`, `chapter: ${econ.chapterId}\nchapter: ${econ.chapterId}\n`);
    const dup = await api(`/projects/${projectId}/design-doc/chapters/${econ.chapterId}/text`, 'PUT', { text: twice });
    assert.deepEqual([dup.status, dup.body.code], [422, 'invalid_text']);
  });

  test('a round\'s member must be of this project; a redraft named in a save must be this chapter\'s; the author of an accepted redraft is the record\'s', async () => {
    const elsewhere = (await api('/projects', 'POST', { folderPath: core.makeFolder('other-game') })).body.id;
    const stranger = await addMember(core, elsewhere, { roleId: 'designer', name: '外人' });
    const econ = await chapterOf('經濟');
    const loop = await chapterOf('主循環');
    const refused = await api(`/projects/${projectId}/design-rounds`, 'POST', { memberId: stranger, chapters: [loop.chapterId] });
    assert.deepEqual([refused.status, refused.body.code], [404, 'member_not_found']);

    const writer = await addMember(core, projectId, { roleId: 'designer', name: '寫手' });
    const { roundId } = (await api(`/projects/${projectId}/design-rounds`, 'POST', { memberId: writer, chapters: [loop.chapterId] })).body;
    const loopNow = (await api(`/projects/${projectId}/design-doc/chapters/${loop.chapterId}`)).body;
    const proposed = await api(`/members/${writer}/tools/propose_design_edit`, 'POST', { round_id: roundId, chapter: loop.chapterId, base_revision: loopNow.revision, changes: [{ find: '外面加的。', replace: '改稿改的。' }], why: 'w' });
    assert.equal(proposed.body.ok, true, JSON.stringify(proposed.body));
    const redraftId = proposed.body.result.proposal_id as string;

    const read = (await api(`/design-redrafts/${redraftId}`)).body;
    assert.deepEqual([read.redoSentForCurrent, read.reopenBlocked], [false, 'not_reopenable'], 'the two fields the redraft page needs');

    const econRaw = readFileSync(path.join(folder, 'design-doc', econ.file), 'utf8');
    const wrongChapter = await api(`/projects/${projectId}/design-doc/chapters/${econ.chapterId}/text`, 'PUT', { text: econRaw, redraftId });
    assert.deepEqual([wrongChapter.status, wrongChapter.body.code], [404, 'redraft_not_found']);

    const accepted = await api(`/design-redrafts/${redraftId}/accept`, 'POST', { memberId: stranger });
    assert.equal(typeof accepted.body.revision, 'number');
    const history = (await api(`/projects/${projectId}/design-doc/chapters/${loop.chapterId}`)).body.history;
    assert.deepEqual([history.at(-1).authorKind, history.at(-1).authorId], ['member', writer], 'the redraft record\'s member, not the request\'s');
  });
});

describe('the first confirmation through the route', () => {
  test('refused with the list of files and their problems; nothing confirmed', async () => {
    const other = core.makeFolder('confirm-game');
    const otherId = (await api('/projects', 'POST', { folderPath: other })).body.id;
    const { mkdirSync } = await import('node:fs');
    mkdirSync(path.join(other, 'design-doc'));
    writeFileSync(path.join(other, 'design-doc', 'README.md'), '# 書\n\n1. [甲](甲.md)\n');
    writeFileSync(path.join(other, 'design-doc', '甲.md'), '# 甲\n\n<<<<<<< a\nx\n=======\ny\n>>>>>>> b\n');
    const refused = await api(`/projects/${otherId}/design-doc/confirm`, 'POST', {});
    assert.equal(refused.status, 422);
    assert.deepEqual(refused.body, { code: 'conflict_markers', confirmed: false, problems: [{ file: '甲.md', code: 'conflict_markers' }] });
    assert.equal((await api(`/projects/${otherId}/design-doc`)).body.confirmed, false);
  });
});

describe('the overview shows files with conflict markers before they are taken in', () => {
  test('a doc waiting for its first confirmation, and an unlisted file of a confirmed doc, each with conflict', async () => {
    const waiting = core.makeFolder('waiting-game');
    const waitingId = (await api('/projects', 'POST', { folderPath: waiting })).body.id;
    const { mkdirSync } = await import('node:fs');
    mkdirSync(path.join(waiting, 'design-doc'));
    writeFileSync(path.join(waiting, 'design-doc', '甲.md'), '# 甲\n\n<<<<<<< a\nx\n=======\ny\n>>>>>>> b\n');
    writeFileSync(path.join(waiting, 'design-doc', '乙.md'), '# 乙\n');
    const before = (await api(`/projects/${waitingId}/design-doc`)).body;
    assert.deepEqual([before.exists, before.confirmed], [true, false], 'a doc in the default folder waits for its first confirmation');
    assert.deepEqual(before.files, [{ file: '乙.md', conflict: false }, { file: '甲.md', conflict: true }].sort((a, b) => (a.file < b.file ? -1 : 1)));
    assert.equal((await api(`/projects/${waitingId}/design-doc/confirm`, 'POST', {})).status, 422);
    assert.deepEqual((await api(`/projects/${waitingId}/design-doc`)).body.confirmed, false, 'still waiting, nothing recorded');

    writeFileSync(path.join(folder, 'design-doc', '衝突的筆記.md'), '# 筆記\n\n<<<<<<< a\nx\n=======\ny\n>>>>>>> b\n');
    const confirmed = (await api(`/projects/${projectId}/design-doc`)).body;
    assert.deepEqual(confirmed.files.find((f: { file: string }) => f.file === '衝突的筆記.md'), { file: '衝突的筆記.md', conflict: true });
    assert.equal((await api(`/projects/${projectId}/design-doc/contents`, 'POST', { file: '衝突的筆記.md' })).body.code, 'conflict_markers');
  });
});

describe('a design-doc folder that leads out of the project', () => {
  test('not recorded yet, a junction out of the project: the overview and the first confirmation refuse it; nothing outside changes', async () => {
    const { mkdirSync, symlinkSync, readdirSync } = await import('node:fs');
    const game = core.makeFolder('junction-game');
    const gameId = (await api('/projects', 'POST', { folderPath: game })).body.id;
    const elsewhere = core.makeFolder('someone-elses-notes');
    mkdirSync(elsewhere, { recursive: true });
    writeFileSync(path.join(elsewhere, '筆記.md'), '# 筆記\n');
    symlinkSync(elsewhere, path.join(game, 'design-doc'), 'junction');
    const overview = await api(`/projects/${gameId}/design-doc`);
    assert.equal(overview.status, 422);
    assert.equal(overview.body.code, 'invalid_folder');
    assert.equal((await api(`/projects/${gameId}/design-doc/confirm`, 'POST', {})).body.code, 'invalid_folder');
    assert.equal(readFileSync(path.join(elsewhere, '筆記.md'), 'utf8'), '# 筆記\n', 'no front matter written outside');
    assert.deepEqual(readdirSync(elsewhere), ['筆記.md']);
  });
});

describe('switching folders after a first confirmation stopped half-way', () => {
  test('the answer has earlierFolder with the files LUDYN gave front matter; a read-only file stops the first run', async () => {
    const { mkdirSync, chmodSync } = await import('node:fs');
    const game = core.makeFolder('switch-game');
    const gameId = (await api('/projects', 'POST', { folderPath: game })).body.id;
    mkdirSync(path.join(game, 'design-a'));
    mkdirSync(path.join(game, 'design-b'));
    writeFileSync(path.join(game, 'design-a', '一.md'), '# 一\n');
    writeFileSync(path.join(game, 'design-a', '二.md'), '# 二\n');
    writeFileSync(path.join(game, 'design-b', '甲.md'), '# 甲\n');
    chmodSync(path.join(game, 'design-a', '二.md'), 0o444);
    try {
      const stopped = await api(`/projects/${gameId}/design-doc/confirm`, 'POST', { folder: 'design-a' });
      assert.equal(stopped.status, 500);
      assert.deepEqual([stopped.body.code, stopped.body.written, stopped.body.notWritten], ['confirm_incomplete', ['一.md'], ['二.md']]);
      assert.equal('earlierFolder' in stopped.body, false);
      const switched = await api(`/projects/${gameId}/design-doc/confirm`, 'POST', { folder: 'design-b' });
      assert.equal(switched.status, 200);
      assert.deepEqual(switched.body.earlierFolder, { folder: 'design-a', frontMatterAdded: ['一.md'] });
      assert.deepEqual(switched.body.chapters.map((c: { file: string }) => c.file), ['甲.md']);
      assert.equal(readFileSync(path.join(game, 'design-a', '二.md'), 'utf8'), '# 二\n');
      // Kept until dismissed: the overview still has it; the phone cannot dismiss it; the window can.
      const kept = (await api(`/projects/${gameId}/design-doc`)).body;
      assert.deepEqual(kept.earlierFolders, [{ folder: 'design-a', frontMatterAdded: ['一.md'] }]);
      assert.equal((await api(`/projects/${gameId}/design-doc`)).body.earlierFolders.length, 1, 'read again: still there');
      const fromPhone = await phone(`/projects/${gameId}/design-doc/earlier-folders`, 'DELETE', undefined);
      assert.deepEqual([fromPhone.status, fromPhone.body.code], [403, 'window_only']);
      assert.equal((await api(`/projects/${gameId}/design-doc`)).body.earlierFolders.length, 1);
      assert.equal((await api(`/projects/${gameId}/design-doc/earlier-folders`, 'DELETE')).status, 204);
      assert.equal('earlierFolders' in (await api(`/projects/${gameId}/design-doc`)).body, false, 'dismissed: gone');
    } finally {
      chmodSync(path.join(game, 'design-a', '二.md'), 0o666);
    }
  });
});

describe('start-link routes are wired', () => {
  test('an unknown link; the changed list of a project; window only for noting and closing; outcome checked', async () => {
    assert.equal((await api('/design-links/dl_nope')).body.code, 'link_not_found');
    assert.deepEqual((await api(`/projects/${projectId}/design-links/changed`)).body, { links: [] });
    assert.equal((await phone('/design-links/dl_nope/built-differently', 'POST', { note: 'x' })).body.code, 'window_only');
    assert.equal((await api('/design-links/dl_nope/built-differently', 'POST', { note: 'x' })).body.code, 'link_not_found');
    assert.equal((await api('/design-questions/dq_nope/close', 'POST', { outcome: 'maybe' })).body.code, 'invalid_outcome');
    assert.equal((await api('/design-questions/dq_nope/close', 'POST', { outcome: 'doc_fixed' })).body.code, 'question_not_found');
  });
});

describe('the routes after an answer are wired', () => {
  test('the user adds a question (window only); answering it gives no target offer; redraft routes refuse unknown ids', async () => {
    const overview = (await api(`/projects/${projectId}/design-doc`)).body;
    const chapter = overview.chapters[0].chapterId as string;
    const url = `/projects/${projectId}/design-doc/chapters/${chapter}/questions`;
    assert.equal((await phone(url, 'POST', { question: '這段要怎麼做？' })).body.code, 'window_only');
    assert.equal((await api(url, 'POST', { question: ' ' })).body.code, 'no_question');
    const made = await api(url, 'POST', { question: '這段要怎麼做？' });
    assert.equal(made.status, 201);
    const answered = await api(`/design-questions/${made.body.questionId}/answer`, 'POST', { answer: '照原本的。' });
    assert.equal(answered.status, 204, 'not a round question: nothing to offer');
    // Screens step 3: the chapter carries its cards; the answered one stays until sent, and { open: true } takes it back.
    const cardsOf = async () => (await api(`/projects/${projectId}/design-doc/chapters/${chapter}`)).body.cards as Array<{ id: string; state: string; answer: string | null; askedByName: string }>;
    assert.deepEqual((await cardsOf()).map((card) => [card.id, card.state, card.answer, card.askedByName]), [[made.body.questionId, 'answered', '照原本的。', '']]);
    assert.equal((await api(`/design-questions/${made.body.questionId}/answer`, 'POST', { open: 'yes' })).body.code, 'invalid_answer', 'only open: true');
    assert.equal((await phone(`/design-questions/${made.body.questionId}/answer`, 'POST', { open: true })).body.code, 'window_only');
    assert.equal((await api(`/design-questions/${made.body.questionId}/answer`, 'POST', { open: true })).status, 204);
    assert.deepEqual((await cardsOf()).map((card) => [card.state, card.answer]), [['open', null]]);
    // Screens step 4: no redraft waits yet, said in the chapter and on the list.
    assert.equal((await api(`/projects/${projectId}/design-doc/chapters/${chapter}`)).body.redraft, null);
    assert.equal((await api(`/projects/${projectId}/design-doc`)).body.chapters[0].redraftWaiting, false);
    assert.equal((await api('/design-redrafts/rd_nope/reopen', 'POST', {})).body.code, 'redraft_not_found');
    assert.equal((await api('/design-redrafts/rd_nope/redo-on-new', 'POST', {})).body.code, 'redraft_not_found');
    assert.equal((await phone('/design-redrafts/rd_nope/reopen', 'POST', {})).body.code, 'window_only');
  });
});

describe('tell-member route is wired', () => {
  test('window only; an unknown link is not found', async () => {
    assert.equal((await phone('/design-links/dl_nope/tell-member', 'POST', {})).body.code, 'window_only');
    assert.equal((await api('/design-links/dl_nope/tell-member', 'POST', {})).body.code, 'link_not_found');
  });
});

describe('templates through the core', () => {
  test('the menu has the 16 starting chapters and the one for market data; saving is window only; rename, delete and restore name the template by its id', async () => {
    const menu = (await api('/design-templates')).body;
    // 市場 is the 17th, after 參考作品; its row is not in the reviewed list yet.
    assert.equal(menu.starting.length, 17);
    const reviewed = menu.starting.filter((one: { market?: boolean }) => one.market !== true);
    // The English hints the menu gives are the 16 reviewed ones, word for word.
    const finals = reviewedRows('starting chapters, English hints').map((row) => row[2]!);
    assert.equal(finals.length, 16);
    assert.deepEqual(reviewed.map((one: { hint: { en?: string } }) => one.hint.en), finals);
    assert.deepEqual(menu.mine, []);
    assert.equal((await phone(`/projects/${projectId}/design-templates`, 'POST', { name: '我的格式' })).body.code, 'window_only');
    const saved = await api(`/projects/${projectId}/design-templates`, 'POST', { name: '我的格式', withHints: true });
    assert.equal(saved.status, 201);
    assert.ok(saved.body.chapters.length > 0);
    const id = saved.body.id as string;
    assert.match(id, /^tpl_/);
    assert.equal((await api(`/design-templates/${id}`, 'PATCH', { name: '新格式' })).body.name, '新格式');
    assert.equal((await api(`/design-templates/${id}`, 'DELETE')).status, 204);
    assert.deepEqual((await api('/design-templates')).body.mine, []);
    assert.equal((await api(`/design-templates/${id}/restore`, 'POST', {})).body.name, '新格式');
    assert.equal((await api('/design-templates')).body.mine[0].id, id);
    assert.equal((await phone(`/design-templates/${id}`, 'DELETE', undefined)).body.code, 'window_only');
  });
});

describe('where a change came from', () => {
  test('a project folder that is not a git repository: unknown; adopting the outside version still works', async () => {
    const overview = (await api(`/projects/${projectId}/design-doc`)).body;
    const chapter = overview.chapters[0];
    const file = path.join(folder, 'design-doc', chapter.file);
    writeFileSync(file, `${readFileSync(file, 'utf8')}外面又加了一行。\n`);
    const source = await api(`/projects/${projectId}/design-doc/chapters/${chapter.chapterId}/change-source`);
    assert.deepEqual(source.body, { source: { kind: 'unknown' } });
    const adopted = await api(`/projects/${projectId}/design-doc/chapters/${chapter.chapterId}/adopt-outside`, 'POST', {});
    assert.equal(adopted.status, 200);
  });
});

describe('settling a git conflict through the core', () => {
  test('no conflict: no_conflict; a conflict: both sides and diskHash; settling is window only and writes the chosen side', async () => {
    const chapter = (await api(`/projects/${projectId}/design-doc`)).body.chapters[0];
    const url = `/projects/${projectId}/design-doc/chapters/${chapter.chapterId}`;
    const file = path.join(folder, 'design-doc', chapter.file);
    const accepted = readFileSync(file, 'utf8'); // the whole file, front matter included (the chapter route gives the body)
    assert.equal((await api(`${url}/conflict`)).body.code, 'no_conflict');
    writeFileSync(file, `${accepted}\n<<<<<<< HEAD\n我這邊。\n=======\n合併進來的。\n>>>>>>> branch\n`);
    const sides = (await api(`${url}/conflict`)).body;
    assert.equal(sides.count, 1);
    assert.deepEqual(sides.cannotUse, { ours: null, theirs: null, both: null }, 'each side marked: all usable here');
    assert.ok(sides.ours.includes('我這邊。') && !sides.ours.includes('合併進來的。'));
    assert.equal((await phone(`${url}/settle-conflict`, 'POST', { diskHash: sides.diskHash, text: sides.ours })).body.code, 'window_only');
    const settled = await api(`${url}/settle-conflict`, 'POST', { diskHash: sides.diskHash, text: sides.ours });
    assert.equal(settled.status, 200);
    assert.equal(readFileSync(file, 'utf8'), sides.ours);
    assert.equal((await api(`${url}/settle-conflict`, 'POST', { diskHash: sides.diskHash, text: sides.ours })).body.code, 'disk_moved', 'the file is no longer the conflicted one');
  });
});

describe('the page-open signal', () => {
  test('window only; open must be true or false', async () => {
    const url = `/projects/${projectId}/design-doc/viewing`;
    assert.equal((await phone(url, 'POST', { open: true })).body.code, 'window_only');
    assert.equal((await api(url, 'POST', { open: 'yes' })).body.code, 'invalid_viewing');
    assert.equal((await api(url, 'POST', { open: true })).status, 204);
    assert.equal((await api(url, 'POST', { open: false })).status, 204);
  });
});

describe('making links and sending scraps through the core', () => {
  test('a link from a passage (window only), then attached; a passage not in the chapter refused; scraps: unknown not found, sending window only', async () => {
    const chapter = (await api(`/projects/${projectId}/design-doc`)).body.chapters[0];
    // A line of the accepted version's text (the chapter route gives it), not a heading.
    const accepted = (await api(`/projects/${projectId}/design-doc/chapters/${chapter.chapterId}`)).body.text as string;
    const passage = accepted.split('\n').find((line) => line.trim() !== '' && !line.startsWith('#'))!;
    assert.equal((await phone(`/projects/${projectId}/design-links`, 'POST', { chapterId: chapter.chapterId, passage })).body.code, 'window_only');
    const made = await api(`/projects/${projectId}/design-links`, 'POST', { chapterId: chapter.chapterId, passage });
    assert.equal(made.status, 201);
    assert.deepEqual([made.body.state, made.body.questId], ['unchanged', null]);
    assert.equal((await api(`/projects/${projectId}/design-links`, 'POST', { chapterId: chapter.chapterId, passage: '沒有這段' })).body.code, 'quote_not_found');
    assert.equal((await api(`/design-links/${made.body.linkId}/attach`, 'POST', { questId: 'qst_nope' })).body.code, 'quest_not_found');
    assert.equal((await phone(`/design-links/${made.body.linkId}/attach`, 'POST', { questId: 'qst_nope' })).body.code, 'window_only');
    assert.equal((await api(`/projects/${projectId}/design-doc/scraps/scr_nope/prefill`)).body.code, 'scrap_not_found');
    assert.equal((await phone(`/projects/${projectId}/design-doc/chapters/${chapter.chapterId}/scraps`, 'POST', { scrapId: 'scr_nope', text: 'x' })).body.code, 'window_only');
    assert.deepEqual((await api(`/projects/${projectId}/design-doc/chapters/${chapter.chapterId}/scrap-sources`)).body, { sources: [] });
  });
});

describe('the round dialog through the core', () => {
  test('the whole doc without ?chapters; one chapter with it; an unknown chapter is not found; members come with role, CLI and usable', async () => {
    const overview = (await api(`/projects/${projectId}/design-doc`)).body;
    const whole = (await api(`/projects/${projectId}/design-rounds/dialog`)).body;
    assert.equal(whole.chapters.length, overview.chapters.length);
    const one = (await api(`/projects/${projectId}/design-rounds/dialog?chapters=${overview.chapters[0].chapterId}`)).body;
    assert.equal(one.chapters.length, 1);
    assert.ok(Array.isArray(one.members) && one.members.every((member: { cli: string; usable: boolean }) => member.usable === (member.cli !== 'antigravity')));
    assert.equal((await api(`/projects/${projectId}/design-rounds/dialog?chapters=nope00`)).body.code, 'chapter_not_found');
  });
});

describe('scraps through the core', () => {
  test('under of the wrong type is an argument error; a link made through the route comes with the reviewed quest note', async () => {
    const chapter = (await api(`/projects/${projectId}/design-doc`)).body.chapters[0];
    const url = `/projects/${projectId}/design-doc/chapters/${chapter.chapterId}/scraps`;
    for (const under of ['核心循環', [], [1, 2], { a: 1 }]) assert.equal((await api(url, 'POST', { scrapId: 'scr_nope', text: 'x', under })).body.code, 'invalid_argument', JSON.stringify(under));
    const accepted = (await api(`/projects/${projectId}/design-doc/chapters/${chapter.chapterId}`)).body.text as string;
    const passage = accepted.split('\n').find((line) => line.trim() !== '' && !line.startsWith('#'))!;
    const made = (await api(`/projects/${projectId}/design-links`, 'POST', { chapterId: chapter.chapterId, passage })).body;
    assert.ok(made.questNote.includes(made.linkId) && made.questNote.includes(chapter.file));
    assert.ok(made.questNote.startsWith('（企劃書檔案：') || made.questNote.startsWith('(Design doc file: '));
    assert.ok(!/[〈〉]/.test(made.questNote), 'no 〈〉 around the path (settled on 16b9f94)');
  });
});

describe('this chapter\'s history (page 10)', () => {
  test('a version with its difference from the one in use; brought back as a new version, the first lines kept; the phone cannot', async () => {
    const overview = (await api(`/projects/${projectId}/design-doc`)).body;
    const econ = overview.chapters.find((c: { title: string }) => c.title === '經濟').chapterId as string;
    const chapterUrl = `/projects/${projectId}/design-doc/chapters/${econ}`;
    const save = async (body: string) => {
      const now = (await api(chapterUrl)).body;
      return (await api(`${chapterUrl}/text`, 'PUT', { text: `${now.frontMatter}# 經濟\n\n${body}\n` })).body;
    };
    const first = await save('金幣從任務來。');
    await save('金幣從礦坑來。');
    await api(`${chapterUrl}/flags`, 'PATCH', { ready: true });
    const version = (await api(`${chapterUrl}/history/${first.revision}`)).body;
    assert.equal(version.text, '# 經濟\n\n金幣從任務來。\n');
    assert.deepEqual(version.diff.filter((line: { op: string }) => line.op !== 'same').map((line: { op: string; line: string }) => [line.op, line.line]), [['del', '金幣從礦坑來。'], ['add', '金幣從任務來。']]);
    assert.equal((await api(`${chapterUrl}/history/999`)).body.code, 'revision_not_found');
    const refused = await phone(`${chapterUrl}/history/${first.revision}/bring-back`, 'POST', {});
    assert.equal(refused.body.code, 'window_only');
    const before = (await api(chapterUrl)).body;
    const back = (await api(`${chapterUrl}/history/${first.revision}/bring-back`, 'POST', {})).body;
    assert.deepEqual(back, { written: true, revision: before.revision + 1 });
    const after = (await api(chapterUrl)).body;
    assert.ok(after.text.includes('金幣從任務來。') && !after.text.includes('礦坑'));
    assert.ok(after.frontMatter.includes('ready: yes'), 'the first lines as they were now (ready kept)');
    assert.ok(after.history.some((one: { revision: number }) => one.revision === before.revision), 'the one in use before stays in the history');
  });
});

describe('newer on the remote (page 10)', () => {
  test('nothing is compared before Fetch on the Git page; after it, the chapter the upstream changed with what changed', async () => {
    const { execFileSync } = await import('node:child_process');
    const git = (cwd: string, ...args: string[]) => execFileSync('git', ['-c', 'user.name=小禾', '-c', 'user.email=he@example.invalid', '-c', 'core.autocrlf=false', ...args], { cwd, windowsHide: true });
    const remote = path.join(path.dirname(folder), 'remote.git');
    git(folder, 'init', '-q');
    git(folder, 'add', '-A');
    git(folder, 'commit', '-q', '-m', 'the doc');
    git(path.dirname(folder), 'init', '-q', '--bare', remote);
    git(folder, 'remote', 'add', 'origin', remote);
    git(folder, 'push', '-q', '-u', 'origin', 'HEAD');
    const other = path.join(path.dirname(folder), 'other');
    git(path.dirname(folder), 'clone', '-q', remote, other);
    const econFile = path.join(other, 'design-doc', '經濟.md');
    writeFileSync(econFile, readFileSync(econFile, 'utf8').replace('金幣從任務來。', '金幣從市集來。'));
    git(other, 'commit', '-q', '-am', 'market');
    git(other, 'push', '-q');
    assert.deepEqual((await api(`/projects/${projectId}/design-doc/remote`)).body, { fetched: false, chapters: [] }, 'not before Fetch');
    assert.equal((await api(`/projects/${projectId}/git/fetch`, 'POST', {})).body.ok, true);
    const econ = (await api(`/projects/${projectId}/design-doc`)).body.chapters.find((c: { title: string }) => c.title === '經濟').chapterId;
    // Saved here after the commit (not committed): told by localChanged, never drawn as the remote's change.
    const econUrl = `/projects/${projectId}/design-doc/chapters/${econ}`;
    const econNow = (await api(econUrl)).body;
    assert.equal((await api(`${econUrl}/text`, 'PUT', { text: `${econNow.frontMatter}${econNow.text.replace(/\n*$/, '')}\n\n這邊加的一句。\n` })).body.written, true);
    const read = (await api(`/projects/${projectId}/design-doc/remote`)).body;
    assert.equal(read.fetched, true);
    assert.deepEqual(read.chapters.map((c: { chapterId: string; author: string; localChanged: boolean }) => [c.chapterId, c.author, c.localChanged]), [[econ, '小禾', true]]);
    assert.deepEqual(read.chapters[0].diff.filter((line: { op: string }) => line.op !== 'same').map((line: { op: string; line: string }) => [line.op, line.line]), [['del', '金幣從任務來。'], ['add', '金幣從市集來。']]);
  });
});
