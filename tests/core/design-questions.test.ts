import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, before, describe, test } from 'node:test';
import { checkBatch, hasFigure, quoteFound, type RoundContext } from '../../src/core/design/questions.ts';

// One batch of a member's questions. Core only.

let dir: string;
let round: RoundContext;
before(() => {
  dir = mkdtempSync(path.join(os.tmpdir(), 'ludyn-design-q-'));
  const project = path.join(dir, 'game');
  mkdirSync(path.join(project, 'sim'), { recursive: true });
  writeFileSync(path.join(project, 'sim', 'run.py'), 'print(1)');
  mkdirSync(path.join(dir, 'outside'));
  writeFileSync(path.join(dir, 'outside', 'x.py'), 'x');
  symlinkSync(path.join(dir, 'outside'), path.join(project, 'linked'), 'junction');
  round = {
    chapters: new Map([
      ['loop01', { text: '# 核心循環\n\n玩家採集木頭，\n合成工具，再賣掉。', numbers: false }],
      ['nums01', { text: '# 進度與數值\n\n每通過一關拿到 1 顆星。', numbers: true }],
    ]),
    alreadyAsked: new Map(),
    projectFolder: project,
  };
});
after(() => rmSync(dir, { recursive: true, force: true }));

const base = { chapter: 'loop01', quote: '玩家採集木頭，合成工具', kind: 'unclear', player_moment: '玩家第一次打開背包時', question: '工具要幾種材料？', answer_type: 'free' };

describe('each question on its own', () => {
  test('a good question is taken; the quote is found ignoring white space and line breaks', () => {
    const { taken, refused } = checkBatch([base], round);
    assert.deepEqual(refused, []);
    assert.equal(taken[0]!.quote, '玩家採集木頭，合成工具');
    assert.equal(quoteFound('a b\nc', 'abc'), true);
    assert.equal(quoteFound('abc', ''), false);
  });

  test('each reviewed reason refuses that question only, with its code', () => {
    const batch = [
      { ...base, chapter: 'elsewhere' },
      { ...base, quote: '不在裡面的句子' },
      { ...base, quote: '字'.repeat(301) },
      { ...base, player_moment: ' ' },
      { ...base, question: '' },
      { ...base, question: '問'.repeat(201) },
      { ...base, answer_type: 'choice', options: [{ answer: '兩種', for_the_player: '比較快' }] },
      { ...base, answer_type: 'choice', options: [{ answer: '兩種', for_the_player: '快' }, { answer: '三種' }] },
      { ...base, kind: 'conflict' },
      { ...base, kind: 'conflict', other_quote: { chapter: 'nums01', quote: '每通過一關拿到 1 顆星' } },
      base,
    ];
    const { taken, refused } = checkBatch(batch, round);
    assert.deepEqual(refused.map((r) => [r.index, r.code]), [
      [0, 'not_in_round'], [1, 'quote_not_found'], [2, 'too_long'], [3, 'no_player_moment'], [4, 'no_question'], [5, 'too_long'],
      [6, 'too_few_options'], [7, 'no_for_the_player'], [8, 'no_other_quote'],
    ]);
    assert.equal(taken.length, 2);
    assert.deepEqual(taken[0]!.otherQuote, { chapter: 'nums01', quote: '每通過一關拿到 1 顆星' });
  });

  test('options keep the member\'s order and carry no mark; the view stays a separate paragraph (rules 1 and 2)', () => {
    const { taken } = checkBatch([{ ...base, answer_type: 'choice', options: [{ answer: 'A', for_the_player: '玩家會比較慢' }, { answer: 'B', for_the_player: '玩家會比較快', recommended: true }], view: '我會選 B，因為節奏比較好。' }], round);
    assert.deepEqual(taken[0]!.options, [{ answer: 'A', forThePlayer: '玩家會比較慢' }, { answer: 'B', forThePlayer: '玩家會比較快' }]);
    assert.equal(taken[0]!.view, '我會選 B，因為節奏比較好。');
  });

  test('shape errors the schema forbids are a 422 for the whole call', () => {
    assert.throws(() => checkBatch([{ ...base, kind: 'vague' }], round), (error: unknown) => (error as { code?: string }).code === 'invalid_argument');
    assert.throws(() => checkBatch('nope', round), (error: unknown) => (error as { code?: string }).code === 'invalid_argument');
  });
});

describe('numbers chapters need the math', () => {
  const nums = { ...base, chapter: 'nums01', quote: '每通過一關拿到 1 顆星' };
  test('a figure in an option or the view needs a target and a formula or a simulation', () => {
    const choice = { ...nums, answer_type: 'choice', options: [{ answer: '2 顆', for_the_player: '玩家約 6 小時破關' }, { answer: '1 顆', for_the_player: '比較久' }] };
    assert.deepEqual(checkBatch([choice], round).refused.map((r) => r.code), ['needs_math']);
    assert.deepEqual(checkBatch([{ ...choice, math: { formula: '30 關 × 12 分' } }], round).refused.map((r) => r.code), ['needs_math'], 'no target');
    assert.deepEqual(checkBatch([{ ...choice, math: { target: '主線 6 小時', formula: '30 關 × 12 分 = 6 小時' } }], round).refused, []);
    assert.deepEqual(checkBatch([{ ...nums, view: '我覺得三關一次比較好' }], round).refused.map((r) => r.code), ['needs_math'], 'Chinese numeral with a measure word');
    assert.deepEqual(checkBatch([{ ...nums, view: '我覺得節奏要快一點' }], round).refused, [], 'no figure, no math needed');
  });

  test('simulation files must be inside the project (real place) and exist; the result is at most 2,000 characters', () => {
    const sim = (files: string[], result = '平均 5.8 小時') => ({ ...nums, view: '跑了 1000 次', math: { target: '主線 6 小時', simulation: { command: 'python sim/run.py', result, files } } });
    assert.deepEqual(checkBatch([sim(['sim/run.py'])], round).refused, []);
    assert.deepEqual(checkBatch([sim(['sim/missing.py'])], round).refused, [{ index: 0, code: 'file_outside', path: 'sim/missing.py' }]);
    assert.deepEqual(checkBatch([sim(['../outside/x.py'])], round).refused.map((r) => r.code), ['file_outside']);
    assert.deepEqual(checkBatch([sim(['linked/x.py'])], round).refused.map((r) => r.code), ['file_outside'], 'through a junction');
    assert.deepEqual(checkBatch([sim(['C:\\Windows\\win.ini'])], round).refused.map((r) => r.code), ['file_outside']);
    assert.deepEqual(checkBatch([sim(['sim/run.py'], '字'.repeat(2001))], round).refused.map((r) => r.code), ['too_long']);
  });

  test('figures: Arabic digits, full-width digits, Chinese numerals with a measure word', () => {
    for (const yes of ['3 次', '３倍', '十二關', '兩小時', '十分鐘', '百分之五十 %']) assert.equal(hasFigure(yes), true, yes);
    for (const no of ['一定要', '十分好玩', '快一點', '一成不變', '節奏快']) assert.equal(hasFigure(no), false, no);
  });
});

describe('limits (6 per chapter, 15 per round)', () => {
  test('the first questions in order are kept, the rest refused with over_limit; what the round holds counts', () => {
    const seven = Array.from({ length: 7 }, () => base);
    const { taken, refused } = checkBatch(seven, round);
    assert.equal(taken.length, 6);
    assert.deepEqual(refused, [{ index: 6, code: 'over_limit' }]);
    const busy: RoundContext = { ...round, alreadyAsked: new Map([['loop01', 5], ['nums01', 9]]) };
    const second = checkBatch([base, base], busy);
    assert.equal(second.taken.length, 1);
    assert.deepEqual(second.refused, [{ index: 1, code: 'over_limit' }]);
  });
});
