import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, test } from 'node:test';
import { openDatabase } from '../../src/core/db/database.ts';
import { DesignDocs } from '../../src/core/design/docs.ts';
import { DesignRounds, QUEST_TITLE, type RoundTeamwork } from '../../src/core/design/rounds.ts';
import { DesignStore } from '../../src/core/design/store.ts';
import { reviewed } from './reviewed-wording.ts';

// Rounds of questions, with a stand-in for teamwork. Core only.

let dir: string;
let project: string;
let db: ReturnType<typeof openDatabase>;
let store: DesignStore;
let docs: DesignDocs;
let rounds: DesignRounds;
let language: 'zh-TW' | 'en';
const calls: string[] = [];
const quests = new Map<string, { holderMemberId: string | null; acceptedAt: string | null; title: string; text: string }>();
const desk: Array<{ id: string; kind: string; questId: string | null }> = [];

const teamwork: RoundTeamwork = {
  assign(memberId, input) {
    const id = `qst_${quests.size + 1}`;
    quests.set(id, { holderMemberId: memberId, acceptedAt: null, ...input });
    calls.push(`assign ${memberId}`);
    return { id };
  },
  get(questId) {
    return quests.get(questId)!;
  },
  handOver(callerId, input) {
    calls.push(`handOver ${callerId} ${input['kind']} ${input['note']}`);
    const quest = quests.get(input['quest_id'] as string)!;
    quest.holderMemberId = null;
    desk.push({ id: `dsk_${desk.length + 1}`, kind: 'reply', questId: input['quest_id'] as string });
    return { result: 'on_boss_desk', reason: '' };
  },
  desk: () => desk,
  reply(itemId, input) {
    calls.push(`reply ${itemId} ${input.text}`);
    return {};
  },
};

let loop: string;
let nums: string;
beforeEach(() => {
  dir = mkdtempSync(path.join(os.tmpdir(), 'ludyn-design-rounds-'));
  project = path.join(dir, 'game');
  mkdirSync(project);
  db = openDatabase(path.join(dir, 'studio.sqlite'));
  const at = '2026-11-28T00:00:00.000Z';
  db.prepare('INSERT INTO workspace (singleton, updated_at) VALUES (1, ?) ON CONFLICT DO NOTHING').run(at);
  db.prepare('INSERT INTO projects (id, name, folder_path, folder_key, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)').run('prj_a', 'game', project, 'k', at, at);
  store = new DesignStore(db, () => project);
  docs = new DesignDocs(store, path.join(dir, 'trash'));
  const made = docs.create('prj_a', { title: '星塵小鎮', targetPlayTime: null, chapters: [{ title: '核心循環', numbers: false }, { title: '進度與數值', numbers: true }], readingLine: '（一句）' });
  loop = made.chapters[0]!.chapterId;
  nums = made.chapters[1]!.chapterId;
  // Text before the title line counts as the chapter's text too.
  const file = path.join(project, 'design-doc', '核心循環.md');
  const withText = readFileSync(file, 'utf8').replace('# 核心循環\n', '前言：玩家每天只能出門三次。\n\n# 核心循環\n\n採集木頭，合成工具，再賣掉。\n');
  store.write('prj_a', loop, '核心循環.md', withText, 'user', { kind: 'user', id: '' });
  language = 'zh-TW';
  calls.length = 0;
  quests.clear();
  desk.length = 0;
  rounds = new DesignRounds(db, store, { teamwork, languageOf: () => language, nameOf: () => '阿明', targetOf: () => null });
});
afterEach(() => {
  db.close();
  rmSync(dir, { recursive: true, force: true });
});

const good = (quote = '採集木頭，合成工具') => ({ chapter: loop, quote, kind: 'unclear', player_moment: '第一次打開背包時', question: '工具要幾種材料？', answer_type: 'free' });

describe('starting a round', () => {
  test('a quest with the reviewed title and the fixed text, and a round with each chapter\'s version at the start', () => {
    const { roundId, questId } = rounds.start('prj_a', { memberId: 'mbr_x', chapters: [loop] });
    const quest = quests.get(questId)!;
    assert.equal(quest.title, '追問企劃書：〈核心循環〉');
    assert.ok(quest.text.includes(`用 \`open_design_doc\` 帶 \`round_id\`（${roundId}）讀。`));
    assert.ok(quest.text.includes('目標遊玩時長還沒填'), 'no target: the "not filled in" line');
    assert.ok(quest.text.includes('不要直接改 `design-doc` 資料夾裡的檔。'));
    const row = db.prepare('SELECT chapters FROM design_rounds WHERE id = ?').get(roundId) as { chapters: string };
    assert.deepEqual(JSON.parse(row.chapters), [{ chapter: loop, revision: 2 }]);
  });

  test('the whole doc has its own title; English members get English', () => {
    language = 'en';
    const { questId } = rounds.start('prj_a', { memberId: 'mbr_x', chapters: [loop, nums], whole: true });
    assert.equal(quests.get(questId)!.title, 'Question the design doc: whole doc');
  });

  test('a chapter already in an open round, or changed outside, cannot start another', () => {
    rounds.start('prj_a', { memberId: 'mbr_x', chapters: [loop] });
    assert.throws(() => rounds.start('prj_a', { memberId: 'mbr_y', chapters: [loop] }), (error: unknown) => (error as { code?: string }).code === 'chapter_in_round');
    writeFileSync(path.join(project, 'design-doc', '進度與數值.md'), 'changed outside');
    assert.throws(() => rounds.start('prj_a', { memberId: 'mbr_y', chapters: [nums] }), (error: unknown) => (error as { code?: string }).code === 'changed_outside');
  });

  test('the quest title is word for word the reviewed one', () => {
    assert.ok(reviewed('quest title').includes(`| one chapter; the whole doc | ${QUEST_TITLE['zh-TW'].one}；${QUEST_TITLE['zh-TW'].whole} | ${QUEST_TITLE.en.one}; ${QUEST_TITLE.en.whole} |`));
  });
});

describe('sending questions', () => {
  test('taken questions hand the quest to the boss with the reviewed desk line; refusals come in the member\'s language', () => {
    const { roundId } = rounds.start('prj_a', { memberId: 'mbr_x', chapters: [loop] });
    const sent = rounds.submit('mbr_x', { round_id: roundId, questions: [good(), good('不在章裡的句子')] });
    assert.deepEqual(sent, { taken: 1, refused: [{ index: 1, reason: '引用找不到：這段原文不在那一章使用者採用過的版本裡。' }], result: 'on_boss_desk' });
    assert.equal(calls.at(-1), 'handOver mbr_x ask 1題在企劃書〈核心循環〉');
    assert.equal(rounds.openItems('prj_a', loop), 1);
  });

  test('a quote from the text before the title line is found (members read the whole text)', () => {
    const { roundId } = rounds.start('prj_a', { memberId: 'mbr_x', chapters: [loop] });
    assert.equal(rounds.submit('mbr_x', { round_id: roundId, questions: [good('玩家每天只能出門三次')] }).taken, 1);
  });

  test('none taken: the quest stays with the member; no questions needs a reason, then goes to the desk', () => {
    const { roundId } = rounds.start('prj_a', { memberId: 'mbr_x', chapters: [loop] });
    assert.deepEqual(rounds.submit('mbr_x', { round_id: roundId, questions: [good('沒有這句')] }).result, 'refused');
    assert.equal(calls.filter((call) => call.startsWith('handOver')).length, 0);
    assert.throws(() => rounds.submit('mbr_x', { round_id: roundId, questions: [] }), (error: unknown) => (error as { message?: string }).message === '一題都沒有時，要在 `none_because` 寫原因。');
    assert.equal(rounds.submit('mbr_x', { round_id: roundId, questions: [], none_because: '寫得很清楚' }).result, 'on_boss_desk');
    assert.equal(calls.at(-1), 'handOver mbr_x ask 阿明讀完〈核心循環〉，沒有要問的：寫得很清楚');
  });

  test('only the member holding the round\'s quest; an unknown round is said so', () => {
    const { roundId } = rounds.start('prj_a', { memberId: 'mbr_x', chapters: [loop] });
    assert.throws(() => rounds.submit('mbr_y', { round_id: roundId, questions: [good()] }), (error: unknown) => (error as { code?: string; message?: string }).code === 'not_holder' && (error as { message: string }).message === '你不是這一輪差事的持有者，這批問題沒有送出。');
    language = 'en';
    assert.throws(() => rounds.submit('mbr_x', { round_id: 'rnd_none', questions: [good()] }), (error: unknown) => (error as { message?: string }).message === 'There is no such design-doc round: rnd_none.');
  });
});

describe('answers go back', () => {
  test('answering, then sending: a reply on the desk item with the one reviewed line; the answer is not in it', () => {
    const { roundId } = rounds.start('prj_a', { memberId: 'mbr_x', chapters: [loop] });
    rounds.submit('mbr_x', { round_id: roundId, questions: [good(), good()] });
    const [first, second] = rounds.questions(roundId);
    assert.throws(() => rounds.sendAnswers(roundId), (error: unknown) => (error as { code?: string }).code === 'nothing_answered');
    rounds.answer(first!.id, { answer: '三種材料：木頭、石頭、藤蔓' });
    rounds.answer(second!.id, { leftOpen: true });
    assert.deepEqual(rounds.sendAnswers(roundId), { answered: 1 });
    const replied = calls.at(-1)!;
    assert.equal(replied, 'reply dsk_1 企劃書〈核心循環〉的 1 題回答好了。用 `open_design_doc` 帶 `round_id` 讀，再用 `propose_design_edit` 交改稿。不要直接改 `design-doc` 資料夾裡的檔。');
    assert.ok(!replied.includes('藤蔓'), 'the answer itself is not put into the terminal');
    assert.equal(rounds.openItems('prj_a', loop), 1, 'the question left open stays on the chapter');
  });
});

describe('the number in the answers line counts only this send', () => {
  test('a round sent back twice: the second line counts only the second send; a changed answer is sent again', () => {
    const { roundId, questId } = rounds.start('prj_a', { memberId: 'mbr_x', chapters: [loop] });
    rounds.submit('mbr_x', { round_id: roundId, questions: [good(), good()] });
    const [first, second] = rounds.questions(roundId);
    rounds.answer(first!.id, { answer: '三種' });
    assert.deepEqual(rounds.sendAnswers(roundId), { answered: 1 });
    // The member asks again in the same round; the user answers the second question and sends again.
    quests.get(questId)!.holderMemberId = 'mbr_x';
    rounds.submit('mbr_x', { round_id: roundId, questions: [good()] });
    rounds.answer(second!.id, { skip: true, reason: '不重要' });
    assert.deepEqual(rounds.sendAnswers(roundId), { answered: 1 });
    assert.ok(calls.at(-1)!.includes('的 1 題回答好了'), 'not 2');
    assert.throws(() => rounds.sendAnswers(roundId), (error: unknown) => (error as { code?: string }).code === 'nothing_answered');
    rounds.answer(first!.id, { answer: '改成四種' });
    assert.deepEqual(rounds.sendAnswers(roundId), { answered: 1 }, 'a changed answer goes back again');
  });
});
