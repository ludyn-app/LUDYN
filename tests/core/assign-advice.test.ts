import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { builtinRole, ROLE_CATALOGS } from '../../src/core/roles/role-store.ts';
import { advise, holderOf, LISTED_ROLES, near, plainlyOutside, questText, score, wordsShown } from '../../src/core/teamwork/assign-advice.ts';

// Who a quest looks like work for: the fixed sample quests.

const quests = JSON.parse(readFileSync(new URL('../fixtures/assign-quests.json', import.meta.url), 'utf8')) as Array<{ id: string; title: string; accept: string[] }>;
const holders = LISTED_ROLES.map((id) => holderOf(builtinRole(id, ROLE_CATALOGS['zh-TW'].roles[id]!)));
const adviceOn = (title: string) => advise(score(questText(title, ''), holders));
const got = (title: string) => adviceOn(title)?.best[0]!.holder.id ?? '-';

test('the sample quests: at least 95% of A to C with none wrong, vague ones left alone, nobody right is stopped', () => {
  const count = (sets: string) => {
    const clear = quests.filter((quest) => sets.includes(quest.id[0]!) && quest.accept[0] !== '-');
    const answers = clear.map((quest) => ({ quest, answer: got(quest.title) }));
    return [clear.length, answers.filter(({ quest, answer }) => quest.accept.includes(answer)).length, answers.filter(({ quest, answer }) => answer !== '-' && !quest.accept.includes(answer)).length];
  };
  const [clear, right, wrong] = count('ABC') as [number, number, number];
  assert.ok(right / clear >= 0.95, `${right} of ${clear}`);
  assert.equal(wrong, 0);
  const vague = quests.filter((quest) => 'ABC'.includes(quest.id[0]!) && quest.accept[0] === '-');
  assert.deepEqual(vague.filter((quest) => got(quest.title) !== '-').map((quest) => quest.id), []);
  // Giving it to a right role is never stopped: the role scores, is suggested, is a neighbour, or it is not that plain.
  const stopped = quests.flatMap((quest) => {
    const ranked = score(questText(quest.title, ''), holders);
    const advice = advise(ranked);
    if (!advice || quest.accept[0] === '-' || !plainlyOutside(advice)) return [];
    return quest.accept.filter((role) => !ranked.some((one) => one.holder.id === role) && !near(role, advice.best[0]!.holder.id)).map((role) => `${quest.id} ${role}`);
  });
  assert.deepEqual(stopped, []);
});

test('the two quests of the acceptance: the right role, plain enough to stop for, with the words the user wrote', () => {
  for (const [title, role, words] of [['算出第一關要玩幾分鐘', 'balancer', ['算出', '幾分鐘']], ['寫第一關的對白', 'writer', ['寫第一關的對白']]] as const) {
    const advice = adviceOn(title)!;
    assert.equal(advice.best[0]!.holder.id, role);
    assert.ok(plainlyOutside(advice));
    assert.deepEqual(wordsShown(advice.best[0]!, questText(title, '')), words);
  }
});
