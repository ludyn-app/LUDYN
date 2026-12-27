import assert from 'node:assert/strict';
import { test } from 'node:test';
import { stampCard, stepLines } from '../../src/renderer/progress/view.ts';
import type { NextRule, NextStep } from '../../src/shared/progress.ts';

const step = (rule: NextRule): NextStep => ({ rule, variant: '', facts: {}, target: { page: 'git' }, inNextMilestone: false, skippable: false });
const many = (rule: NextRule, n: number) => Array.from({ length: n }, () => step(rule));

test('steps: the first by itself, more than three of one rule in one line, things on the desk never', () => {
  assert.deepEqual(stepLines([]), { first: null, rest: [] });
  const { first, rest } = stepLines([...many('desk_item', 6), ...many('chapter_without_quest', 4), ...many('chapter_questions', 3)]);
  assert.equal(first?.rule, 'desk_item');
  assert.deepEqual(rest.map((line) => [line.rule, line.steps.length]), [...Array(5).fill(['desk_item', 1]), ['chapter_without_quest', 4], ...Array(3).fill(['chapter_questions', 1])]);
});

test('the stamp card: large up to 12, small up to 120, then only the numbers', () => {
  const card = (accepted: number) => stampCard({ total: accepted + 1, percent: 0, byStanding: { accepted, unclaimed: 0, waits_for_you: 1, sent_back: 0, in_progress: 0 } });
  assert.deepEqual([card(11)?.size, card(12)?.size, card(119)?.cells.length, card(120)], ['large', 'small', 120, null]);
  assert.equal(card(11)?.cells.at(-1), 'waits_for_you');
});
