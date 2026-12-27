import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { SkillOpenView } from '../../src/renderer/api.ts';
import { opensOfRound } from '../../src/renderer/ticket-skill-cards.ts';

// The worksheet ticket's 技能卡 row: the cards opened during the round, each once, keeping its latest opening (where
// the self-report is kept).
const open = (code: string, at: string, outcome: SkillOpenView['outcome'] = null): SkillOpenView => ({ code, name: code, version: 'abcdef0123456789', at, outcome, note: null });

test('a round lists the cards opened between its start and end, each once with its latest opening', () => {
  const opens = [open('before', '2026-11-24T09:59:59.000Z'), open('a', '2026-11-24T10:00:01.000Z'), open('b', '2026-11-24T10:00:02.000Z'), open('a', '2026-11-24T10:00:03.000Z', 'deviated'), open('after', '2026-11-24T10:00:06.000Z')];
  const round = opensOfRound(opens, { startedAt: '2026-11-24T10:00:00.000Z', endedAt: '2026-11-24T10:00:05.000Z' });
  assert.deepEqual(
    round.map((entry) => [entry.code, entry.outcome]),
    [
      ['b', null],
      ['a', 'deviated'],
    ],
  );
});

test('an open round runs to now', () => {
  const round = opensOfRound([open('a', '2099-01-01T00:00:00.000Z')], { startedAt: '2026-11-24T10:00:00.000Z', endedAt: null });
  assert.deepEqual(round.map((entry) => entry.code), ['a']);
});
