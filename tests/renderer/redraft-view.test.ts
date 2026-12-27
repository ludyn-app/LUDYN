import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import { redraftBlocks, shortAnswer } from '../../src/renderer/design/redraft-view.ts';

// How the redraft page lays out a diff.

const same = (line: string) => ({ op: 'same' as const, line });
const add = (line: string) => ({ op: 'add' as const, line });
const del = (line: string) => ({ op: 'del' as const, line });

describe('redraft blocks', () => {
  test('unchanged lines stay as headings and paragraphs; each run of changed lines is one numbered change, in the order of the chapter', () => {
    const blocks = redraftBlocks([same('# 核心循環'), same(''), same('## 採集'), same(''), del('採集木頭，'), add('採集木頭與石頭，'), same('合成工具。'), same(''), same('## 販賣'), same(''), same('賣給商人。'), add(''), add('價格看季節。')], ['販賣']);
    assert.deepEqual(blocks, [
      { kind: 'heading', text: '核心循環', level: 1 },
      { kind: 'heading', text: '採集', level: 2 },
      { kind: 'change', n: 1, gone: ['採集木頭，'], added: ['採集木頭與石頭，'], under: null },
      { kind: 'text', text: '合成工具。' },
      { kind: 'heading', text: '販賣', level: 2 },
      { kind: 'text', text: '賣給商人。' },
      { kind: 'change', n: 2, gone: [], added: ['價格看季節。'], under: '販賣' },
    ]);
  });

  test('"added under" only for a change that only adds, under a heading the member named (written with or without #); a deletion is never "added under"', () => {
    assert.equal((redraftBlocks([same('## 販賣'), add('x')], ['## 販賣'])[1] as { under: string | null }).under, '販賣');
    assert.equal((redraftBlocks([same('## 販賣'), add('x')], ['採集'])[1] as { under: string | null }).under, null);
    assert.equal((redraftBlocks([same('## 販賣'), del('y'), add('x')], ['販賣'])[1] as { under: string | null }).under, null);
    assert.equal((redraftBlocks([add('x')], [''])[0] as { under: string | null }).under, null, 'no heading above');
  });

  test('a paragraph of several lines stays one paragraph; an empty diff is no blocks; # inside a line is not a heading', () => {
    assert.deepEqual(redraftBlocks([same('一'), same('二'), same(''), same('三 # 不是小標')], []), [
      { kind: 'text', text: '一\n二' },
      { kind: 'text', text: '三 # 不是小標' },
    ]);
    assert.deepEqual(redraftBlocks([], []), []);
  });
});

describe('the answer in a basis line', () => {
  test('at most 40 characters with an ellipsis, counted by character (not UTF-16 unit); spaces and newlines folded', () => {
    assert.equal(shortAnswer('先'), '先');
    const long = '石'.repeat(41);
    assert.equal(shortAnswer(long), `${'石'.repeat(40)}…`);
    assert.equal(shortAnswer('😀'.repeat(40)), '😀'.repeat(40), '40 emoji are 40 characters');
    assert.equal(shortAnswer(' 一\n二  三 '), '一 二 三');
  });
});

describe('blank lines in a change', () => {
  test('blank lines at the start and end are not shown; between paragraphs they stay; a change of blank lines only stays as it is', () => {
    const [change] = redraftBlocks([add(''), add('一'), add(''), add('二'), add('')], []);
    assert.deepEqual((change as { added: string[] }).added, ['一', '', '二']);
    const [blank] = redraftBlocks([add(''), add('')], []);
    assert.deepEqual((blank as { added: string[] }).added, ['', '']);
  });
});
