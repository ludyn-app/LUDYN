import assert from 'node:assert/strict';
import { test } from 'node:test';
import { wallLists } from '../../src/renderer/office-model.ts';
import { PLAIN_LOOK, readLook } from '../../src/renderer/office/office-look.ts';
import { arrange, fits, footprint, MOST_DESKS, MOST_EXTRAS, nearest, PLAIN_WALLS, PLANS, readPieces, ROOMS, SIZES, slotsOf, spot, walkOf, within, type Piece } from '../../src/renderer/office/office-plan.ts';
import type { Member, Quest } from '../../src/shared/api-types.ts';

// The office's sizes, plans, furniture and boards (pin 21 of 2026-12-19). No drawing.

test('every size and plan: the desks it says, every piece with its own id, where it fits, before no board', () => {
  for (const size of SIZES) {
    for (const plan of PLANS) {
      const pieces = arrange(size, plan);
      const where = `${size}, ${plan}`;
      assert.equal(pieces.filter((one) => one.kind === 'desk').length, ROOMS[size].desks, where);
      assert.equal(new Set(pieces.map((one) => one.id)).size, pieces.length, where);
      for (const piece of pieces) assert.ok(fits(piece, pieces, { size, walls: PLAIN_WALLS }), `${where}: ${piece.id} at ${piece.x}, ${piece.z}`);
      assert.deepEqual(readPieces(JSON.parse(JSON.stringify(pieces)), size), pieces, `${where}: kept and read again`);
    }
  }
  assert.equal(Math.max(...SIZES.map((size) => ROOMS[size].desks)), MOST_DESKS);
});

test('every chair can be walked to from the tea corner, round the furniture', () => {
  for (const size of SIZES) {
    for (const plan of PLANS) {
      const pieces = arrange(size, plan);
      const walk = walkOf(size, pieces);
      const tea = pieces.find((one) => one.kind === 'tea')!;
      const start = walk.near(tea.x, tea.z, 1)[0]!;
      for (const desk of pieces.filter((one) => one.kind === 'desk')) {
        const path = walk.way(start, spot(desk, 0, 1.2));
        assert.ok(path.length > 0, `${size}, ${plan}: no way to ${desk.id}`);
        for (const corner of path) {
          for (const piece of pieces.filter((one) => one.kind !== 'rug')) {
            const foot = footprint(piece);
            assert.ok(Math.abs(corner.x - foot.x) >= foot.w || Math.abs(corner.z - foot.z) >= foot.d, `${size}, ${plan}: through ${piece.id}`);
          }
        }
      }
    }
  }
});

test('places to stand are apart from each other', () => {
  const spots = walkOf('huge', arrange('huge', 'rows')).near(0, 0, 12);
  assert.equal(spots.length, 12);
  spots.forEach((one, at) => spots.slice(at + 1).forEach((other) => assert.ok(Math.hypot(one.x - other.x, one.z - other.z) >= 0.7)));
});

test('moving: not onto another piece, not past a wall; a quarter turn turns the floor it takes', () => {
  const pieces = arrange('small', 'rows');
  const room = { size: 'small', walls: PLAIN_WALLS } as const;
  const sofa = pieces.find((one) => one.kind === 'sofa')!;
  const desk = pieces.find((one) => one.kind === 'desk')!;
  assert.equal(fits({ ...sofa, x: desk.x, z: desk.z }, pieces, room), false);
  const pulled = within({ ...sofa, x: 99, z: 99 }, 'small');
  const foot = footprint(pulled);
  assert.ok(foot.x + foot.w <= 5.01 && foot.z + foot.d <= 4.01, 'it stops at the wall');
  const [flat, turned] = [footprint({ ...sofa, turn: 0 }), footprint({ ...sofa, turn: 1 })];
  assert.deepEqual([turned.w, turned.d], [flat.d, flat.w]);
  // A tall thing does not hide a board; once nothing hangs there it may.
  const [board] = slotsOf('small');
  const shelf: Piece = { id: 'shelf1', kind: 'shelf', x: board!.x, z: -3.8, turn: 0 };
  assert.equal(fits(shelf, [], room), false);
  assert.equal(fits(shelf, [], { size: 'small', walls: { ...PLAIN_WALLS, back1: 'none' } }), true);
  const beside = nearest(shelf, pieces, room);
  assert.ok(beside && fits(beside, pieces, room), 'the nearest place it can stand');
});

test('a full office has no place left, and says so', () => {
  const room = { size: 'small', walls: PLAIN_WALLS } as const;
  const pieces: Piece[] = [];
  for (let n = 0; n < 200; n++) {
    const next = nearest({ id: `sofa${n}`, kind: 'sofa', x: 0, z: 0, turn: 0 }, pieces, room);
    if (!next) break;
    pieces.push(next);
  }
  assert.ok(pieces.length > 4 && pieces.length < 60);
  assert.equal(nearest({ id: 'one-more', kind: 'sofa', x: 0, z: 0, turn: 0 }, pieces, room), null);
});

test('kept furniture that cannot be used is not used', () => {
  const pieces = arrange('medium', 'ring');
  const plants = (count: number): Piece[] => Array.from({ length: count }, (_, at) => ({ id: `p${at}`, kind: 'plant', x: 0, z: 0, turn: 0 }));
  const desks = pieces.filter((one) => one.kind === 'desk');
  for (const [why, kept] of [
    ['not a list', { 0: 'x' }],
    ['a desk missing', pieces.slice(1)],
    ['another size', arrange('large', 'ring')],
    ['an unknown kind', [...pieces, { id: 'x', kind: 'piano', x: 0, z: 0, turn: 0 }]],
    ['outside', pieces.map((one, at) => (at === 0 ? { ...one, x: 40 } : one))],
    ['no number', pieces.map((one, at) => (at === 0 ? { ...one, x: null } : one))],
    ['turned halfway', pieces.map((one, at) => (at === 0 ? { ...one, turn: 0.5 } : one))],
    ['an empty place', [...pieces, null]],
    ['too many', [...desks, ...plants(MOST_EXTRAS + 1)]],
  ] as Array<[string, unknown]>) assert.equal(readPieces(kept, 'medium'), null, why);
  assert.ok(readPieces([...desks, ...plants(MOST_EXTRAS)], 'medium'));
});

test('the kept look: each part that is not known is as it was, the rest stays', () => {
  const kept = new Map<string, string>();
  (globalThis as Record<string, unknown>)['window'] = { localStorage: { getItem: (key: string) => kept.get(key) ?? null, setItem: (key: string, value: string) => void kept.set(key, value) } };
  try {
    assert.deepEqual(readLook(), PLAIN_LOOK, 'nothing kept');
    const put = (value: unknown) => kept.set('ludyn.office-look', typeof value === 'string' ? value : JSON.stringify(value));
    put('{ broken');
    assert.deepEqual(readLook(), PLAIN_LOOK);
    // What the gear of batch A kept, before there were sizes and walls.
    put({ draw: 'smooth', grain: 'coarse', time: 'night', shadow: false, glow: true, dust: false, grade: true });
    assert.deepEqual(readLook(), { ...PLAIN_LOOK, draw: 'smooth', grain: 'coarse', time: 'night', shadow: false, dust: false });
    put({ floor: 'lava', wall: 'brick', bright: 9, colour: 'much', size: 'huge', plan: 'ring', pieces: [], walls: { back1: 'clock', back2: 'secrets' }, note: 'x'.repeat(200) });
    const look = readLook();
    assert.deepEqual([look.floor, look.wall, look.bright, look.colour, look.size, look.plan, look.pieces, look.walls.back1, look.walls.back2, look.note.length], ['carpet', 'brick', 1.4, 1, 'huge', 'ring', null, 'clock', 'quests', 60]);
  } finally {
    delete (globalThis as Record<string, unknown>)['window'];
  }
});

test('the boards\' lists: only main quests, by state; the latest accepted first; the fullest context first', () => {
  const now = new Date('2026-12-19T15:00:00');
  const quest = (title: string, over: Partial<Quest> = {}): Quest => ({ id: title, projectId: 'p', title, about: '', origin: 'assigned', holder: { kind: 'member', id: 'm', name: '千螢' }, holderMemberId: 'm', upNext: false, heldSince: '', parentId: null, stamina: { limitMs: null, usedMs: 0 }, parts: { out: 0, back: 0 }, createdAt: '', acceptedAt: null, droppedAt: null, position: 0, ...over });
  const lists = wallLists(
    [
      quest('second', { position: 2 }),
      quest('first', { position: 1 }),
      quest('handed in', { holder: { kind: 'boss', id: null, name: 'boss' }, holderMemberId: null }),
      quest('today', { acceptedAt: '2026-12-19T09:05:00' }),
      quest('yesterday', { acceptedAt: '2026-12-18T09:05:00' }),
      quest('a part', { acceptedAt: '2026-12-19T10:00:00', parentId: 'today' }),
    ],
    [
      { name: 'half', usage: { context: { usedPercent: 50 } } },
      { name: 'full', usage: { context: { usedPercent: 97 } } },
      { name: 'silent', usage: null },
    ] as unknown as Member[],
    now,
    'zh-TW',
    '今天出第一版',
  );
  assert.deepEqual(lists.doing, [{ title: 'first', side: '千螢' }, { title: 'second', side: '千螢' }], 'in their order, with who holds it');
  assert.deepEqual(lists.waiting, [{ title: 'handed in', side: '' }]);
  assert.deepEqual(lists.accepted.map((one) => one.title), ['today', 'yesterday']);
  assert.equal(lists.accepted[0]!.side, '09:05', 'today: the time');
  assert.match(lists.accepted[1]!.side, /12.*18/, 'another day: the date');
  assert.deepEqual(lists.context, [{ name: 'full', percent: 97 }, { name: 'half', percent: 50 }]);
  assert.equal(lists.note, '今天出第一版');
  assert.equal(lists.clock.time, '15:00');
});
