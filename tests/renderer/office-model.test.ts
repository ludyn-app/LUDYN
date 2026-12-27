import assert from 'node:assert/strict';
import { test } from 'node:test';
import { actOf, membersBoard, petProject, questBoard, seats, usageBoard, type OfficeMember, type Situation } from '../../src/renderer/office-model.ts';
import type { CliQuota, Project, Quest } from '../../src/shared/api-types.ts';

// The office's data.

const member = (id: string, situation: Situation, position: number): OfficeMember => ({ id, name: id, situation, position });

test('each situation is acted out as the design table says; the ones waiting for the user are marked', () => {
  assert.deepEqual(
    (['working', 'asking', 'finished', 'crashed', 'break', 'fresh', 'away'] as Situation[]).map((one) => {
      const act = actOf(one);
      return [one, act.clip, act.sign, act.needsYou, act.tea, act.faded, act.absent];
    }),
    [
      ['working', 'SitType', 'busy', false, false, false, false],
      ['asking', 'SitWait', 'ask', true, false, false, false],
      ['finished', 'SitWait', 'done', true, false, false, false],
      ['crashed', 'SitBlock', 'crash', true, false, false, false],
      ['break', 'Walk', null, false, true, false, false],
      ['fresh', 'SitWait', null, false, false, true, false],
      ['away', null, null, false, false, false, true],
    ],
  );
});

test('four desks; those waiting for the user, then those working, are seated first; away is never seated; lineup order kept', () => {
  const crew = [member('a', 'fresh', 0), member('b', 'working', 1), member('c', 'away', 2), member('d', 'asking', 3), member('e', 'fresh', 4), member('f', 'crashed', 5)];
  assert.deepEqual(seats(crew).map((one) => one?.id ?? null), ['a', 'b', 'd', 'f']);
  assert.deepEqual(seats([member('x', 'away', 0), member('y', 'working', 1)]).map((one) => one?.id ?? null), ['y', null, null, null]);
});

test('the boards count from the quest log, the members and the quotas', () => {
  const now = new Date('2026-12-05T10:00:00');
  const quest = (over: Partial<Quest>): Quest => ({ id: 'q', projectId: 'p', title: '', about: '', origin: 'assigned', holder: { kind: 'member', id: 'm', name: 'm' }, holderMemberId: 'm', upNext: false, heldSince: '', parentId: null, stamina: { limitMs: null, usedMs: 0 }, parts: { out: 0, back: 0 }, createdAt: '', acceptedAt: null, droppedAt: null, position: 0, ...over });
  const quests = [quest({}), quest({ holder: { kind: 'boss', id: null, name: 'boss' }, holderMemberId: null }), quest({ acceptedAt: new Date('2026-12-05T08:00:00').toISOString() }), quest({ acceptedAt: '2026-12-01T08:00:00Z' }), quest({ acceptedAt: new Date('2026-12-05T08:00:00').toISOString(), droppedAt: new Date('2026-12-05T08:00:00').toISOString() }), quest({ parentId: 'q' })];
  const crew = [member('a', 'asking', 0), member('b', 'away', 1), member('c', 'working', 2), member('d', 'finished', 3), member('e', 'fresh', 4)];
  assert.deepEqual(questBoard(quests, crew, now), { working: 1, needsYou: 2, toAccept: 1, away: 1, acceptedToday: 1 });
  const board = membersBoard(crew);
  assert.equal(board.total, 5);
  assert.deepEqual(board.lines.map((line) => [line.id, line.needsYou]), [['a', true], ['b', false], ['c', false], ['d', true]]);
  assert.equal(board.more, 1);
  const quotas: CliQuota[] = [
    { cli: 'codex', signIn: '', signInName: null, fiveHour: { usedPercent: 71 } as never, sevenDay: { usedPercent: 40 } as never, noQuota: false, at: '' },
    { cli: 'antigravity', signIn: '', signInName: null, fiveHour: null, sevenDay: null, noQuota: true, at: '' },
  ];
  assert.deepEqual(usageBoard(quotas), [{ cli: 'claude-code', usedPercent: null }, { cli: 'codex', usedPercent: 71 }, { cli: 'antigravity', usedPercent: null }]);
});

test('the desk pet shows the project in front; with none in front, the one most waiting for the user', () => {
  const project = (id: string, isOpen = true) => ({ id, isOpen }) as Project;
  const projects = [project('p1'), project('p2'), project('p3', false), project('p4')];
  const waiting = (id: string) => ({ p1: 0, p2: 2, p3: 5, p4: 2 })[id] ?? 0;
  assert.equal(petProject(projects, waiting, 'p4')?.id, 'p4');
  assert.equal(petProject(projects, waiting, null)?.id, 'p2', 'most waiting among the open ones; the list order breaks the tie');
  assert.equal(petProject(projects, waiting, 'p3')?.id, 'p2', 'a closed project in front does not count');
  assert.equal(petProject(projects, () => 0, null)?.id, 'p1');
  assert.equal(petProject([project('x', false)], waiting, null), null);
});
