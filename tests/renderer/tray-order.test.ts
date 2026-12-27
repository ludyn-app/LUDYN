import assert from 'node:assert/strict';
import { test } from 'node:test';
import { trayOrder } from '../../src/renderer/tray-order.ts';
import type { Quest, WaitingCard } from '../../src/shared/api-types.ts';

// The waiting tray follows the quest order, not how long anyone waited.

const quest = (id: string, projectId: string, position: number, acceptedAt: string | null = null) => ({ id, projectId, position, acceptedAt }) as Quest;
const slip = (id: string, questId: string | null, createdAt: string) => ({ card: { memberId: 'm', questId, soFar: [], item: { id, createdAt } } as unknown as WaitingCard });
const ids = (list: Array<{ card: WaitingCard }>) => list.map((entry) => entry.card.item.id);

test('slips that came in the order 3, 2, 1 are shown 1, 2, 3: the quest order, not the waiting time', () => {
  const quests = [quest('q1', 'p', 1), quest('q2', 'p', 2), quest('q3', 'p', 3)];
  const slips = [slip('s3', 'q3', '2026-11-22T10:00:00Z'), slip('s2', 'q2', '2026-11-22T10:01:00Z'), slip('s1', 'q1', '2026-11-22T10:02:00Z')];
  assert.deepEqual(ids(trayOrder(slips, quests, ['p'])), ['s1', 's2', 's3']);
});

test('changing the quest order changes the tray', () => {
  const slips = [slip('s1', 'q1', '2026-11-22T10:00:00Z'), slip('s2', 'q2', '2026-11-22T10:01:00Z')];
  assert.deepEqual(ids(trayOrder(slips, [quest('q1', 'p', 1), quest('q2', 'p', 2)], ['p'])), ['s1', 's2']);
  assert.deepEqual(ids(trayOrder(slips, [quest('q1', 'p', 2), quest('q2', 'p', 1)], ['p'])), ['s2', 's1']);
});

test('several slips of one quest by the time they came; slips with no quest last, by time', () => {
  const quests = [quest('q1', 'p', 1), quest('q2', 'p', 2)];
  const slips = [
    slip('none-late', null, '2026-11-22T10:05:00Z'),
    slip('q2-a', 'q2', '2026-11-22T10:00:00Z'),
    slip('none-early', null, '2026-11-22T09:00:00Z'),
    slip('q1-late', 'q1', '2026-11-22T10:04:00Z'),
    slip('q1-early', 'q1', '2026-11-22T10:03:00Z'),
  ];
  assert.deepEqual(ids(trayOrder(slips, quests, ['p'])), ['q1-early', 'q1-late', 'q2-a', 'none-early', 'none-late']);
});

test('projects in the lineup order; a quest that is gone or finished counts as no quest', () => {
  const quests = [quest('a1', 'pa', 1), quest('b1', 'pb', 1), quest('done', 'pa', 0, '2026-11-22T09:00:00Z')];
  const slips = [
    slip('a', 'a1', '2026-11-22T10:00:00Z'),
    slip('b', 'b1', '2026-11-22T10:01:00Z'),
    slip('finished', 'done', '2026-11-22T08:00:00Z'),
    slip('gone', 'nope', '2026-11-22T08:30:00Z'),
  ];
  assert.deepEqual(ids(trayOrder(slips, quests, ['pb', 'pa'])), ['b', 'a', 'finished', 'gone']);
});
