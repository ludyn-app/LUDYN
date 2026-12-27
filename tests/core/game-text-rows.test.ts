import assert from 'node:assert/strict';
import { test } from 'node:test';
import { differing, pagesOf, rowsInSight, scrollTo, ROW_HEIGHT } from '../../src/renderer/game-text/rows.ts';

test('only the rows in sight and ten around are drawn, whatever the list is long', () => {
  assert.deepEqual(rowsInSight(0, 600, 5000), { from: 0, to: 20 });
  assert.deepEqual(rowsInSight(100 * ROW_HEIGHT, 600, 5000), { from: 90, to: 120 });
  assert.deepEqual(rowsInSight(9_999_999, 600, 5), { from: 5, to: 5 });
  assert.deepEqual([pagesOf({ from: 190, to: 210 }), pagesOf({ from: 0, to: 200 }), pagesOf({ from: 5, to: 5 })], [[0, 1], [0], []]);
  assert.deepEqual([scrollTo(0, 500, 600), scrollTo(10, 0, 600), scrollTo(5, 0, 600)], [0, 60, 0]);
});

test('what differs between two sources', () => {
  assert.deepEqual(differing('開始遊戲', '開始冒險'), { start: '開始', before: '遊戲', after: '冒險', end: '' });
  assert.deepEqual(differing('aa', 'aaa'), { start: 'aa', before: '', after: 'a', end: '' });
  assert.deepEqual(differing('門。', '大門。'), { start: '', before: '', after: '大', end: '門。' });
});
