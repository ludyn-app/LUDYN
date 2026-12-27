import assert from 'node:assert/strict';
import { test } from 'node:test';
import { STARTING_CHAPTERS } from '../../src/core/design/starting.ts';
import { reviewedRows } from './reviewed-wording.ts';

// The starting chapters and their English hints are the reviewed ones, word for word: tests/fixtures/reviewed-wording.md.

test('16 chapters, the reviewed table row by row: title, English, default tick, numbers chapter, hint', () => {
  const rows = reviewedRows('starting chapters');
  assert.equal(rows.length, 16);
  assert.equal(STARTING_CHAPTERS.length, 16);
  rows.forEach((row, index) => {
    const one = STARTING_CHAPTERS[index]!;
    assert.deepEqual(
      [one.title['zh-TW'], one.title.en, one.ticked, one.numbers, one.hint['zh-TW']],
      [row[1]!, row[2]!, row[3] === '✓', row[4] === '✓', row[5]!],
      `row ${row[0]}`,
    );
  });
  assert.equal(STARTING_CHAPTERS.filter((one) => one.ticked).length, 11, '11 ticked by default');
  assert.deepEqual(STARTING_CHAPTERS.filter((one) => one.numbers).map((one) => one.title['zh-TW']), ['進度與數值', '經濟']);
});

test('the English hints are the reviewed ones, word for word', () => {
  assert.deepEqual(STARTING_CHAPTERS.map((one, index) => [String(index + 1), one.title['zh-TW'], one.hint.en]), reviewedRows('starting chapters, English hints'));
});
