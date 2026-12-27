import assert from 'node:assert/strict';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { after, before, describe, test } from 'node:test';
import english from '../../src/renderer/locales/en.json' with { type: 'json' };
import chinese from '../../src/renderer/locales/zh-TW.json' with { type: 'json' };
import { PRODUCER_TOOLS, stepView } from '../../src/core/progress/tools.ts';
import { STEP_WORDS } from '../../src/shared/next-words.ts';
import { NEXT_RULES, type NextStep } from '../../src/shared/progress.ts';
import { makePicture } from '../fixtures/picture.mjs';
import { addMember, call, startTestCore, type TestCore } from './helpers.ts';

// The producer's two tools. Who has them: members whose role is the producer, or a custom role adjusted from it.
// The first member here has the built-in role.

let core: TestCore;
let folder: string;
let projectId: string;
let producer: string;
let coder: string;

const api = async (pathname: string, method = 'GET', body?: unknown) => {
  const answer = await call(core, pathname, body === undefined ? { method } : { method, body });
  assert.ok(answer.status < 300, `${method} ${pathname}: ${answer.status} ${JSON.stringify(answer.body)}`);
  return answer.body;
};
const use = (memberId: string, name: string) => api(`/members/${memberId}/tools/${name}`, 'POST', {});

before(async () => {
  core = await startTestCore();
  folder = core.makeFolder('castle');
  projectId = (await api('/projects', 'POST', { folderPath: folder })).id;
  producer = await addMember(core, projectId, { roleId: 'producer', name: '製作' });
  coder = await addMember(core, projectId, { roleId: 'engineer', name: '程式' });
});
after(() => core.stop());

describe('the producer\'s tools', () => {
  test('only the producer has them: everybody else is told there is no such tool', async () => {
    const everybody = (await api('/tools')).items as string[];
    const fromNothing = await addMember(core, projectId, { roleId: (await api('/roles', 'POST', { title: '自己寫的' })).id, name: '自訂' });
    const role = (await api('/roles', 'POST', { title: '我的製作' })).id;
    const own = new DatabaseSync(path.join(core.dataDir, 'state', 'studio.sqlite'));
    own.prepare("UPDATE custom_roles SET based_on = 'producer' WHERE id = ?").run(role);
    own.close();
    const adjusted = await addMember(core, projectId, { roleId: role, name: '我的製作' });
    for (const name of PRODUCER_TOOLS) {
      for (const one of [producer, adjusted]) assert.equal((await use(one, name)).ok, true, name);
      for (const other of [coder, fromNothing]) assert.deepEqual(await use(other, name), { ok: false, result: { error: `There is no tool called "${name}".` } });
      assert.ok(!everybody.includes(name), `${name} is not among the tools every member has`);
    }
  });

  test('project_progress: the page\'s numbers; quests taken in are a number, without their titles', async () => {
    const taken = (await api(`/members/${coder}/quests`, 'POST', { title: '移動與跳躍', text: '移動與跳躍' })).id;
    await api(`/members/${coder}/quests`, 'POST', { title: '三種敵人', text: '三種敵人' });
    const handed = await api(`/members/${coder}/tools/hand_over`, 'POST', { quest_id: taken, to: 'boss', kind: 'done', note: '做好了', files: [makePicture(folder)] });
    assert.ok(handed.ok, JSON.stringify(handed));
    const item = (await api('/desk')).items.find((one: { questId: string }) => one.questId === taken).id;

    const waiting = (await use(producer, 'project_progress')).result;
    assert.deepEqual(waiting.stuck.map((one: Record<string, unknown>) => [one['title'], one['standing'], one['waits_for']]), [['移動與跳躍', 'waits_for_you', 'accept']]);
    await api(`/desk/${item}/accept`, 'POST', {});

    const { result } = await use(producer, 'project_progress');
    const page = await api(`/projects/${projectId}/progress`);
    assert.deepEqual(result.counted, { total: page.counted.total, by_standing: page.counted.byStanding, percent: page.counted.percent });
    assert.deepEqual([result.counted.total, result.counted.percent, result.without_chapter.accepted], [2, 50, 1]);
    assert.deepEqual(result.without_chapter.open.map((one: Record<string, unknown>) => [one['title'], one['holder']]), [['三種敵人', '程式']]);
    assert.ok(!JSON.stringify(result).includes('移動與跳躍'), 'the title of a quest taken in is left out');
  });

  test('next_steps: the page\'s list in its order, with the page\'s sentences', async () => {
    const { result } = await use(producer, 'next_steps');
    const page = await api(`/projects/${projectId}/next-steps`);
    assert.deepEqual(result.steps.map((one: { rule: string }) => one.rule), page.items.map((one: NextStep) => one.rule));
    assert.deepEqual([result.steps[0].text, result.steps[0].why], [chinese['do.next.openDoc'], chinese['say.next.openDoc']]);
    assert.equal(result.in_progress, 1);
  });

  test('only the member\'s own project', async () => {
    const other = (await api('/projects', 'POST', { folderPath: core.makeFolder('other') })).id;
    await api(`/members/${await addMember(core, other, { roleId: 'engineer', name: '別人' })}/quests`, 'POST', { title: '別的專案的事', text: 'x' });
    assert.ok(!JSON.stringify((await use(producer, 'project_progress')).result).includes('別的專案的事'));
  });
});

describe('the sentences', () => {
  test('every rule has its sentences, in both languages, with nothing left unfilled', () => {
    const keys = Object.keys(STEP_WORDS);
    for (const rule of NEXT_RULES) assert.ok(keys.some((key) => key === rule || key.startsWith(`${rule}.`)), rule);
    const facts = { title: 'T', name: 'N', chapter: 'C', n: 2, files: 3, code: 1, milestone: 'M', waited: 'W', at: '2026-12-18T06:20:00.000Z' };
    for (const key of keys) {
      for (const words of STEP_WORDS[key as keyof typeof STEP_WORDS]) assert.ok(words in chinese && words in english, words);
      const [rule, variant = ''] = key.split('.') as [NextStep['rule'], string?];
      for (const language of ['zh-TW', 'en'] as const) {
        const view = stepView({ rule, variant, facts, target: { page: 'git' }, inNextMilestone: false, skippable: false }, language, Date.parse('2026-12-19T06:20:00.000Z'));
        assert.doesNotMatch(view.text + view.why, /[{}]|\.next\./, `${language} ${key}`);
      }
    }
  });
  test('a time is said the way the page says it, in the member\'s language', () => {
    const now = new Date(2026, 11, 19, 15, 0);
    const step: NextStep = { rule: 'desk_item', variant: 'accept', facts: { title: '跳躍', name: '程式', at: new Date(2026, 11, 18, 14, 20).toISOString() }, target: { page: 'git' }, inNextMilestone: true, skippable: false };
    assert.match(stepView(step, 'zh-TW', now.getTime()).why, /昨天 14:20/);
    assert.match(stepView(step, 'en', now.getTime()).why, /yesterday 14:20/);
  });
});
