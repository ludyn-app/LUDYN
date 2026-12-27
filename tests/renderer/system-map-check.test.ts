import assert from 'node:assert/strict';
import { test } from 'node:test';
import { gapCount, mapGaps, withNeighbours } from '../../src/shared/system-map-check.ts';

const node = (id: string, kind: 'node' | 'sticky' | 'text' = 'node') => ({ id, kind });

test('a flow start → play → end: one start and one end are shown, and there are no gaps', () => {
  const gaps = mapGaps([node('start'), node('play'), node('end')], [
    { from: 'start', to: 'play', kind: 'flow' },
    { from: 'play', to: 'end', kind: 'flow' },
  ]);
  assert.deepEqual(gaps, { start: ['start'], end: ['end'], manyStarts: [], manyEnds: [], alone: [] });
  assert.equal(gapCount(gaps), 0);
});

test('two starts or two ends are gaps, listed together', () => {
  const gaps = mapGaps([node('a'), node('b'), node('c'), node('d')], [
    { from: 'a', to: 'c', kind: 'flow' },
    { from: 'b', to: 'c', kind: 'flow' },
    { from: 'c', to: 'd', kind: 'flow' },
  ]);
  assert.deepEqual(gaps, { start: [], end: ['d'], manyStarts: ['a', 'b'], manyEnds: [], alone: [] });
  assert.equal(gapCount(gaps), 2);
});

test('a loop has no gaps; a node with no line is alone, not listed twice', () => {
  const gaps = mapGaps([node('a'), node('b'), node('lone')], [
    { from: 'a', to: 'b', kind: 'flow' },
    { from: 'b', to: 'a', kind: 'flow' },
  ]);
  assert.deepEqual(gaps, { start: [], end: [], manyStarts: [], manyEnds: [], alone: ['lone'] });
  assert.equal(gapCount(gaps), 1);
});

test('influence lines are not a way out or in, but a node with only them is not alone', () => {
  const gaps = mapGaps([node('a'), node('b')], [{ from: 'a', to: 'b', kind: 'influence' }]);
  assert.deepEqual(gaps, { start: [], end: [], manyStarts: ['a', 'b'], manyEnds: ['a', 'b'], alone: [] });
});

test('sticky notes and texts are never listed; fewer than two nodes, nothing is', () => {
  assert.deepEqual(mapGaps([node('a'), node('note', 'sticky'), node('words', 'text')], []), { start: [], end: [], manyStarts: [], manyEnds: [], alone: [] });
  assert.deepEqual(mapGaps([node('a'), node('b'), node('note', 'sticky')], []).alone, ['a', 'b']);
});

test('a node lights up with those one line away, either way', () => {
  const edges = [
    { from: 'a', to: 'b' },
    { from: 'c', to: 'a' },
    { from: 'b', to: 'd' },
  ];
  assert.deepEqual([...withNeighbours('a', edges)].sort(), ['a', 'b', 'c']);
  assert.deepEqual([...withNeighbours('d', edges)].sort(), ['b', 'd']);
});
