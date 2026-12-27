import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, test } from 'node:test';
import { openDatabase } from '../../src/core/db/database.ts';
import { DesignDocs } from '../../src/core/design/docs.ts';
import { DesignRedrafts } from '../../src/core/design/redrafts.ts';
import { DesignRounds, type RoundTeamwork } from '../../src/core/design/rounds.ts';
import { TERMINAL } from '../../src/core/design/say.ts';
import { DesignStore } from '../../src/core/design/store.ts';

// Redo on the new version, reopen, the three-way texts, the user's own question, and offering an answer as the target
// play time. Core only, with stand-ins; an unclean chapter file.

const UNCLEAN = '---\r\nchapter: loop01\r\nready : no\r\nnumbers:no\r\nowner: 小華\r\n---\r\n前言：每天出門三次。\r\n\r\n# 核心循環\n\n## 採集\r\n\r\n採集木頭，\r\n合成工具。\r\n\r\n## 販賣\n\n賣給商人。\n';
const USER = { kind: 'user' as const, id: '' };

let dir: string;
let project: string;
let db: ReturnType<typeof openDatabase>;
let store: DesignStore;
let redrafts: DesignRedrafts;
let rounds: DesignRounds;
let target: string | null;
const notices: string[] = [];
const quest = { holderMemberId: 'mbr_x' as string | null, acceptedAt: null as string | null };
const teamwork: RoundTeamwork = { assign: () => ({ id: 'qst_1' }), get: () => quest, handOver: () => ({ result: 'on_boss_desk', reason: '' }), desk: () => [], reply: () => ({}) };

beforeEach(() => {
  dir = mkdtempSync(path.join(os.tmpdir(), 'ludyn-design-s5-'));
  project = path.join(dir, 'game');
  mkdirSync(path.join(project, 'design-doc'), { recursive: true });
  db = openDatabase(path.join(dir, 'studio.sqlite'));
  const at = '2026-11-28T00:00:00.000Z';
  db.prepare('INSERT INTO workspace (singleton, updated_at) VALUES (1, ?) ON CONFLICT DO NOTHING').run(at);
  db.prepare('INSERT INTO projects (id, name, folder_path, folder_key, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)').run('prj_a', 'game', project, 'k', at, at);
  store = new DesignStore(db, () => project);
  writeFileSync(path.join(project, 'design-doc', 'README.md'), '# 書\n\n1. [核心循環](核心循環.md)\n');
  writeFileSync(path.join(project, 'design-doc', '核心循環.md'), UNCLEAN);
  new DesignDocs(store, path.join(dir, 'trash')).confirmExisting('prj_a');
  db.prepare("INSERT INTO design_rounds (id, project_id, kind, member_id, quest_id, chapters, created_at) VALUES ('rnd_1', 'prj_a', 'question', 'mbr_x', 'qst_1', ?, ?)").run(JSON.stringify([{ chapter: 'loop01', revision: 1 }]), at);
  notices.length = 0;
  target = null;
  redrafts = new DesignRedrafts(db, store, { languageOf: () => 'zh-TW', questOf: () => quest, notice: (memberId, text) => notices.push(`${memberId} ${text}`) });
  rounds = new DesignRounds(db, store, { teamwork, languageOf: () => 'zh-TW', nameOf: () => '阿明', targetOf: () => target });
});
afterEach(() => {
  db.close();
  rmSync(dir, { recursive: true, force: true });
});

const propose = () => redrafts.propose('mbr_x', { round_id: 'rnd_1', chapter: 'loop01', base_revision: store.accepted('prj_a', 'loop01')!.revision, changes: [{ find: '賣給商人。', replace: '賣給商人或玩家。' }], why: '依回答改' }).proposal_id;
const edit = (from: string, to: string) => {
  const accepted = store.accepted('prj_a', 'loop01')!;
  store.write('prj_a', 'loop01', accepted.file, accepted.text.replace(from, to), 'user', USER);
};
const code = (expected: string) => (error: unknown) => (error as { code?: string }).code === expected;

describe('5.6: redo on the new version', () => {
  test('only when the base moved: the reviewed line with the chapter and its revision goes to the member; the redraft stays waiting', () => {
    const id = propose();
    assert.throws(() => redrafts.redoOnNew(id), code('base_not_moved'));
    assert.deepEqual(notices, []);
    edit('採集木頭', '採集木頭與石頭');
    redrafts.redoOnNew(id);
    const revision = store.accepted('prj_a', 'loop01')!.revision;
    assert.deepEqual(notices, [`mbr_x ${TERMINAL.redoOnNew['zh-TW'].replace('{chapter}', '核心循環').replace('{revision}', String(revision))}`]);
    assert.equal((db.prepare('SELECT state FROM design_redrafts WHERE id = ?').get(id) as { state: string }).state, 'waiting');
    redrafts.notTaken(id);
    assert.throws(() => redrafts.redoOnNew(id), code('redraft_decided'));
  });

  test('once per new version: pressing again sends nothing; after the chapter moves on, it can be sent again', () => {
    const id = propose();
    edit('採集木頭', '採集木頭與石頭');
    redrafts.redoOnNew(id);
    assert.throws(() => redrafts.redoOnNew(id), code('already_sent'));
    assert.throws(() => redrafts.redoOnNew(id), code('already_sent'));
    assert.equal(notices.length, 1, 'one line only');
    edit('賣給商人。', '賣給商人與旅人。');
    redrafts.redoOnNew(id);
    assert.equal(notices.length, 2);
    assert.ok(notices[1]!.includes(`第 ${store.accepted('prj_a', 'loop01')!.revision} 版`));
  });

  test('the three-way texts: null while the base has not moved; then base, now and redraft', () => {
    const id = propose();
    assert.equal(redrafts.threeWay(id), null);
    const base = store.accepted('prj_a', 'loop01')!;
    edit('採集木頭', '採集木頭與石頭');
    const three = redrafts.threeWay(id)!;
    assert.equal(three.base, base.text);
    assert.equal(three.current, store.accepted('prj_a', 'loop01')!.text);
    assert.equal(three.redraft, base.text.replace('賣給商人。', '賣給商人或玩家。'));
    assert.deepEqual([three.baseRevision, three.currentRevision], [base.revision, base.revision + 1]);
  });
});

describe('5.6: reopening a redraft not taken', () => {
  test('back to waiting while the chapter has not changed since; it can then be used', () => {
    const id = propose();
    redrafts.notTaken(id);
    redrafts.reopen(id);
    assert.equal((db.prepare('SELECT state, decided_at FROM design_redrafts WHERE id = ?').get(id) as { state: string }).state, 'waiting');
    assert.ok('revision' in redrafts.accept(id));
    assert.ok(readFileSync(path.join(project, 'design-doc', '核心循環.md'), 'utf8').includes('賣給商人或玩家。'));
  });

  test('refused after the chapter changed, while another redraft waits, and for a redraft that was not "not taken"', () => {
    const first = propose();
    assert.throws(() => redrafts.reopen(first), code('not_reopenable'));
    redrafts.notTaken(first);
    const second = propose();
    assert.throws(() => redrafts.reopen(first), code('another_redraft_waiting'));
    redrafts.notTaken(second);
    edit('採集木頭', '採集木頭與石頭');
    assert.throws(() => redrafts.reopen(first), code('chapter_changed_since'));
    assert.throws(() => redrafts.reopen(second), code('chapter_changed_since'));
  });

  test('what the redraft page reads says the same as the actions (reopenBlocked, redoSentForCurrent)', () => {
    const first = propose();
    assert.deepEqual([redrafts.reopenBlocked(first), redrafts.redoSentForCurrent(first)], ['not_reopenable', false], 'waiting');
    edit('採集木頭', '採集木頭與石頭');
    redrafts.redoOnNew(first);
    assert.equal(redrafts.redoSentForCurrent(first), true, 'sent on this version');
    edit('採集木頭與石頭', '採集木頭、石頭');
    assert.equal(redrafts.redoSentForCurrent(first), false, 'the chapter moved on: it can be sent again');
    redrafts.notTaken(first);
    assert.equal(redrafts.reopenBlocked(first), null);
    const second = propose();
    assert.equal(redrafts.reopenBlocked(first), 'another_redraft_waiting');
    assert.throws(() => redrafts.reopen(first), code('another_redraft_waiting'));
    redrafts.notTaken(second);
    assert.equal(redrafts.reopenBlocked(first), null);
    edit('採集木頭、石頭', '採集石頭');
    assert.equal(redrafts.reopenBlocked(first), 'chapter_changed_since');
    assert.throws(() => redrafts.reopen(first), code('chapter_changed_since'));
  });
});

describe('5.3 point 7: the user\'s own question on a passage', () => {
  test('an open item with no options, by the user; the quote must be in the chapter (white space ignored); text before the title counts', () => {
    const id = rounds.addUserQuestion('prj_a', 'loop01', { quote: '採集木頭， 合成工具。', question: '工具壞了怎麼辦？' });
    assert.deepEqual(rounds.openQuestions('prj_a', 'loop01').map((one) => [one.id, one.kind, one.quote, one.question, one.askedBy]), [[id, 'user', '採集木頭， 合成工具。', '工具壞了怎麼辦？', 'user']]);
    assert.equal(rounds.openItems('prj_a', 'loop01'), 1);
    rounds.addUserQuestion('prj_a', 'loop01', { quote: '每天出門三次', question: '為什麼是三次？' });
    rounds.addUserQuestion('prj_a', 'loop01', { question: '整章都看不懂。' });
    assert.equal(rounds.openItems('prj_a', 'loop01'), 3);
  });

  test('refused: no question, a quote not in the chapter, too long, an unknown chapter; the user answers it like any question', () => {
    assert.throws(() => rounds.addUserQuestion('prj_a', 'loop01', { question: '   ' }), code('no_question'));
    assert.throws(() => rounds.addUserQuestion('prj_a', 'loop01', { quote: '沒有這段', question: '？' }), code('quote_not_found'));
    assert.throws(() => rounds.addUserQuestion('prj_a', 'loop01', { question: '問'.repeat(201) }), code('too_long'));
    assert.throws(() => rounds.addUserQuestion('prj_a', 'nope00', { question: '？' }), code('chapter_not_found'));
    const id = rounds.addUserQuestion('prj_a', 'loop01', { question: '工具壞了怎麼辦？' });
    rounds.answer(id, { answer: '修理要花木頭。' });
    assert.equal(rounds.openItems('prj_a', 'loop01'), 0);
  });
});

describe('5.5: offering an answer as the target play time', () => {
  const asked = (question: string) => ({ chapter: 'loop01', quote: '採集木頭，合成工具。', kind: 'missing', player_moment: '開始玩之前', question, answer_type: 'free' });
  /** Starts a round (through the real start, so asks_target is decided there) and has the member send a batch. */
  const roundWith = (batches: string[][]) => {
    db.prepare("DELETE FROM design_rounds WHERE id = 'rnd_1'").run(); // the redraft tests' stand-in round would block a new one
    const { roundId } = rounds.start('prj_a', { memberId: 'mbr_x', chapters: ['loop01'] });
    for (const batch of batches) rounds.submit('mbr_x', { round_id: roundId, questions: batch.map(asked) });
    return (db.prepare('SELECT id FROM design_questions WHERE round_id = ? ORDER BY created_at, rowid').all(roundId) as Array<{ id: string }>).map((row) => row.id);
  };

  test('started without a target: only the question LUDYN asked for (first of the first batch) is offered; not the others, not "not yet", not once filled in', () => {
    const [first, second, later] = roundWith([['目標遊玩時長是多少？', '一天出門幾次？'], ['商店幾點開？']]);
    rounds.answer(second!, { answer: '三次' });
    assert.equal(rounds.targetOffer(second!), null, 'not the question asked for the target');
    rounds.answer(later!, { answer: '九點' });
    assert.equal(rounds.targetOffer(later!), null, 'first of a later batch: no');
    rounds.answer(first!, { leftOpen: true });
    assert.equal(rounds.targetOffer(first!), null, 'not answered');
    rounds.answer(first!, { answer: '一局 15 分鐘，全破 10 小時' });
    assert.equal(rounds.targetOffer(first!), '一局 15 分鐘，全破 10 小時');
    target = '一局 15 分鐘';
    assert.equal(rounds.targetOffer(first!), null, 'already filled in');
  });

  test('the first batch\'s question 0 refused: no question is the target one, also not the first of a later batch', () => {
    db.prepare("DELETE FROM design_rounds WHERE id = 'rnd_1'").run();
    const { roundId } = rounds.start('prj_a', { memberId: 'mbr_x', chapters: ['loop01'] });
    rounds.submit('mbr_x', { round_id: roundId, questions: [{ ...asked('目標遊玩時長是多少？'), quote: '沒有這段' }, asked('一天出門幾次？')] });
    rounds.submit('mbr_x', { round_id: roundId, questions: [asked('商店幾點開？')] });
    const ids = (db.prepare('SELECT id FROM design_questions WHERE round_id = ? ORDER BY created_at, rowid').all(roundId) as Array<{ id: string }>).map((row) => row.id);
    for (const id of ids) {
      rounds.answer(id, { answer: '某個回答' });
      assert.equal(rounds.targetOffer(id), null, id);
    }
  });

  test('the round\'s first answer is "nothing to ask": no later question is the target one', () => {
    db.prepare("DELETE FROM design_rounds WHERE id = 'rnd_1'").run();
    const { roundId } = rounds.start('prj_a', { memberId: 'mbr_x', chapters: ['loop01'] });
    rounds.submit('mbr_x', { round_id: roundId, questions: [], none_because: '讀完了，沒有要問的。' });
    rounds.submit('mbr_x', { round_id: roundId, questions: [asked('目標遊玩時長是多少？'), asked('一天出門幾次？')] });
    const ids = (db.prepare('SELECT id FROM design_questions WHERE round_id = ? ORDER BY created_at, rowid').all(roundId) as Array<{ id: string }>).map((row) => row.id);
    assert.equal(ids.length, 2);
    for (const id of ids) {
      rounds.answer(id, { answer: '一局 15 分鐘' });
      assert.equal(rounds.targetOffer(id), null, id);
    }
  });

  test('"nothing to ask" after the target question came in does not take it away', () => {
    const [first] = roundWith([['目標遊玩時長是多少？']]);
    const roundId = (db.prepare('SELECT round_id FROM design_questions WHERE id = ?').get(first!) as { round_id: string }).round_id;
    rounds.submit('mbr_x', { round_id: roundId, questions: [], none_because: '其他的都清楚了。' });
    rounds.answer(first!, { answer: '一局 15 分鐘' });
    assert.equal(rounds.targetOffer(first!), '一局 15 分鐘');
  });

  test('started with a target that was cleared afterwards: the first question asks something else, so nothing is offered', () => {
    target = '一局 15 分鐘';
    const [first] = roundWith([['商店幾點開？']]);
    target = null;
    rounds.answer(first!, { answer: '九點' });
    assert.equal(rounds.targetOffer(first!), null);
  });

  test('a user\'s own question (no round) is never offered', () => {
    const id = rounds.addUserQuestion('prj_a', 'loop01', { question: '目標遊玩時長多久？' });
    rounds.answer(id, { answer: '10 小時' });
    assert.equal(rounds.targetOffer(id), null);
  });
});
