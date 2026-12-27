import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';
import { blockStarts, citeNumbers, piecesOf, segmentsOf } from '../../src/renderer/design/chapter-text.ts';
import { blocksOf } from '../../src/renderer/design/layout.ts';
import { troubleLines } from '../../src/renderer/design/market-troubles.ts';
import { figuresOf, footnotesOf, FIELD_NAMES, TO_CHECK } from '../../src/shared/market-cite.ts';

// How read mode draws a market chapter, without a window.

const TEXT = '# 市場\n\n前言 5 套。\n\n## 表\n\n| 遊戲 | 定價 |\n|---|---|\n| 甲 | 9.99[^m4t8x2cd] |\n| 乙 | 8 |\n\n[^m4t8x2cd]: x\n\n重複。\n\n重複。\n';

test('each block knows the line it starts on, also when two are alike', () => {
  const blocks = blocksOf(TEXT);
  const lines = TEXT.split('\n');
  const starts = blockStarts(TEXT, blocks);
  blocks.forEach((block, index) => assert.ok(lines[starts[index]!]!.includes(block.text.split('\n')[0]!), block.text));
  assert.equal(new Set(starts).size, blocks.length);
});

test('a paragraph splits into prose, tables and footnotes; code and half tables stay as written', () => {
  assert.deepEqual(segmentsOf('字\n| a |\n|---|\n| 1 |\n[^1]: n').map((one) => [one.kind, one.line]), [['prose', 0], ['table', 1], ['footnotes', 4]]);
  assert.deepEqual(segmentsOf('```\n| a |\n|---|\n```').map((one) => one.kind), ['prose']);
  assert.deepEqual(segmentsOf('| a |\n| b |').map((one) => one.kind), ['prose']);
});

test('text cut at quotes, footnote marks and numbers without a source keeps every character', () => {
  const raw = '賣 24.99 美元[^m4t8x2cd]，前 3 天打折。[^nope]';
  const bare = figuresOf(raw).filter((one) => one.text === '3');
  const pieces = piecesOf(raw, { quotes: [{ quote: '美元[^m4t8x2cd]，前 3 天', n: 2 }], cites: (cite) => cite === 'm4t8x2cd', bare });
  assert.equal(pieces.map((one) => (one.cite ? `[^${one.cite}]` : one.text)).join(''), raw);
  assert.deepEqual(pieces.filter((one) => one.quote).map((one) => one.cite ?? one.text), ['美元', 'm4t8x2cd', '，前 ', '3', ' 天']);
  assert.deepEqual(pieces.filter((one) => one.ends).map((one) => one.text), [' 天']);
  assert.equal(pieces.find((one) => one.bare)!.text, '3');
});

test('looked-up sources are numbered as they first come, the same everywhere; the user\'s own numbers are left alone', () => {
  const text = '賣 9.99[^m4t8x2cd]，又 5[^1]，標籤[^h4t8x2cd]，再 8[^m5t8x2cd]，同上[^m4t8x2cd]。\n\n[^m5t8x2cd]: b\n[^m4t8x2cd]: a\n[^1]: 我的\n[^h4t8x2cd]: 手動\n[^m6t8x2cd]: 沒有人用';
  assert.deepEqual([...citeNumbers(text, footnotesOf(text))], [['m4t8x2cd', 2], ['m5t8x2cd', 3], ['m6t8x2cd', 4]]);
});

test('no connection is one line; one source out of reach names it', () => {
  const off = (source: 'wikidata' | 'cheapshark', trouble: 'offline' | 'blocked' | 'off' = 'offline') => ({ source, trouble });
  const short = (all: ReturnType<typeof troubleLines>) => all.map((one) => [one.source, one.trouble, one.before]);
  assert.deepEqual(short(troubleLines([off('wikidata'), off('cheapshark')], true)), [['all', 'offline', true]]);
  assert.deepEqual(short(troubleLines([off('wikidata'), off('cheapshark')], false)), [['all', 'offline', false]]);
  assert.deepEqual(short(troubleLines([off('cheapshark')], true)), [['cheapshark', 'offline', false]], 'the other one answered: what is below may be from now');
  assert.deepEqual(short(troubleLines([off('wikidata'), off('cheapshark', 'off')], true)), [['wikidata', 'offline', true], ['cheapshark', 'off', false]], 'the only one that may be asked');
  assert.deepEqual(short(troubleLines([off('wikidata'), off('cheapshark', 'blocked')], true)), [['wikidata', 'offline', false], ['cheapshark', 'blocked', false]]);
  assert.deepEqual(troubleLines([], true), []);
});

test('every code the screens put into words has its words, in both languages', () => {
  for (const name of ['zh-TW', 'en']) {
    const words = JSON.parse(readFileSync(path.join(import.meta.dirname, '../../src/renderer/locales', `${name}.json`), 'utf8')) as Record<string, string>;
    for (const field of Object.keys(FIELD_NAMES)) assert.ok(words[`name.market.field.${field}`], field);
    for (const trouble of ['offline', 'timeout', 'blocked', 'slow_down', 'busy', 'format_changed', 'off', 'no_contact', 'not_agreed', 'hourly', 'quest_limit']) assert.ok(words[`say.market.trouble.${trouble}`], trouble);
  }
  assert.equal(TO_CHECK['zh-TW'], '待查');
});

test('a price is read without the backslash of its escape, also next to a quote, a mark and a number without a source; code keeps its own', () => {
  const raw = 'It sells for US\\$9.99[^m4t8x2cd], later US\\$12; run `a\\$b`.';
  const bare = figuresOf(raw).filter((one) => one.text === '12');
  assert.equal(bare.length, 1);
  const shown = (as?: 'prose' | 'cell' | 'code') => piecesOf(raw, { as, quotes: [{ quote: 'US\\$9.99', n: 1 }], cites: () => true, bare });
  assert.equal(shown().map((one) => one.text).join(''), 'It sells for US$9.99, later US$12; run `a\\$b`.');
  assert.deepEqual(shown().filter((one) => one.quote).map((one) => one.text), ['US$9.99'], 'the quote is found in the file and shown as read');
  assert.equal(shown().find((one) => one.cite)!.at, raw.indexOf('[^'), 'a mark is still counted in the file');
  assert.equal(shown().find((one) => one.bare)!.text, '12');
  assert.equal(shown('code').map((one) => one.text).join(''), raw.replace('[^m4t8x2cd]', ''));
  assert.equal(piecesOf('a\\|b `c\\|d`', { as: 'cell', quotes: [], cites: () => false, bare: [] }).map((one) => one.text).join(''), 'a|b `c|d`');
});
