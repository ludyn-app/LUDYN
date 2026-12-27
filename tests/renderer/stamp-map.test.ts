import assert from 'node:assert/strict';
import { test } from 'node:test';
import { BOSS, placesOf, tiesOf } from '../../src/renderer/stamp-map-data.ts';
import type { JournalStamp } from '../../src/shared/api-types.ts';

// The stamp map's data (#34): a line is the stamps between two people, its arrow the newest one's direction; you in
// the middle, members around you in lineup order.

let number = 0;
const stamp = (from: string | null, to: string | null, at: string, kind: JournalStamp['kind'] = 'handed') =>
  ({ number: ++number, questId: 'q', at, kind, actor: from ?? 'system', actorName: '', from, fromName: '', to, toName: '', note: '', files: [], route: null, reason: null, via: 'tool', questTitle: 'Q', projectId: 'p' }) as JournalStamp;

test('A hands to B → one line A→B; the newest stamp decides the arrow; stamps of the pair are kept together', () => {
  const people = new Set([BOSS, 'a', 'b', 'c']);
  const ties = tiesOf([stamp('a', 'b', '2026-11-22T10:00:00Z')], people);
  assert.deepEqual(ties.map((tie) => [tie.from, tie.to, tie.stamps.length]), [['a', 'b', 1]]);
  const back = tiesOf([stamp('a', 'b', '2026-11-22T10:00:00Z'), stamp('b', 'a', '2026-11-22T11:00:00Z', 'returned')], people);
  assert.deepEqual(back.map((tie) => [tie.from, tie.to, tie.stamps.length]), [['b', 'a', 2]], 'one line, pointing the newest way');
});

test('a split to two members draws two lines from the one who split', () => {
  const ties = tiesOf([stamp('a', 'b', '2026-11-22T10:00:00Z', 'split'), stamp('a', 'c', '2026-11-22T10:00:01Z', 'split')], new Set([BOSS, 'a', 'b', 'c']));
  assert.deepEqual(ties.map((tie) => `${tie.from}>${tie.to}`).sort(), ['a>b', 'a>c']);
});

test('stamps to and from you are lines to the middle; stamps with nobody on one side, or to oneself, or with someone not here, are not lines', () => {
  const ties = tiesOf(
    [stamp('a', BOSS, '2026-11-22T10:00:00Z', 'asked'), stamp(null, 'a', '2026-11-22T10:01:00Z', 'opened'), stamp('a', 'a', '2026-11-22T10:02:00Z'), stamp('a', 'gone', '2026-11-22T10:03:00Z')],
    new Set([BOSS, 'a', 'b']),
  );
  assert.deepEqual(ties.map((tie) => `${tie.from}>${tie.to}`), [`a>${BOSS}`]);
});

test('you in the middle, the members on a circle from the top, clockwise, the same places for the same list', () => {
  const places = placesOf(['a', 'b', 'c', 'd']);
  assert.deepEqual(places.get(BOSS), { x: 0, y: 0 });
  assert.deepEqual(places.get('a'), { x: 0, y: -280 }, 'the first member at the top');
  assert.ok(places.get('b')!.x > 0, 'the second to the right (clockwise)');
  assert.deepEqual(placesOf(['a', 'b', 'c', 'd']), places, 'same list, same places');
  const radius = (id: string, map: Map<string, { x: number; y: number }>) => Math.round(Math.hypot(map.get(id)!.x, map.get(id)!.y));
  assert.equal(radius('c', places), 280);
  const many = placesOf(Array.from({ length: 10 }, (_, index) => `m${index}`));
  assert.equal(radius('m0', many), 700, 'a bigger circle for more members');
});
