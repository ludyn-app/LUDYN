import assert from 'node:assert/strict';
import { copyFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { describe, test } from 'node:test';
import { fill, RUN_NOT_FOUND } from '../../src/core/design/say.ts';
import { checkDefinition, plainText } from '../../src/core/simulation/definition.ts';
import { EXAMPLE } from '../../src/core/simulation/example.ts';
import { KEPT_RUNS, SIMULATION_REMINDER } from '../../src/core/simulation/numbers.ts';
import type { RoomAnswer, RoomJob } from '../../src/core/simulation/room-code.ts';
import { resultHash, summarize } from '../../src/core/simulation/summary.ts';
import { chartSvg, ruler, ticks } from '../../src/shared/number-ruler.ts';
import { offBy, percentText, tidyNumber, typedNumber, verdictOf } from '../../src/shared/simulation.ts';
import { makePicture } from '../fixtures/picture.mjs';
import { fakeRoom } from '../fixtures/simulation/fake-room.ts';
import { addMember, call, startTestCore, type TestCore } from './helpers.ts';

// Number simulation: the numbered comments are what is asked of it. No CLI; the sealed room is stood in for
// (tests/fixtures/simulation/fake-room.ts).

type Body = Record<string, any>;
const FIXTURE = path.join(import.meta.dirname, '..', 'fixtures', 'simulation', 'level-1.js');
const SEED = 20261219;

const ok = async (core: TestCore, pathname: string, options: { method?: string; body?: unknown } = {}): Promise<Body> => {
  const response = await call(core, pathname, options);
  assert.ok(response.status < 300, `${options.method ?? 'GET'} ${pathname} -> ${response.status} ${JSON.stringify(response.body)}`);
  return response.body as Body;
};
const tool = async (core: TestCore, member: string, name: string, body: Record<string, unknown>) => (await call(core, `/members/${member}/tools/${name}`, { method: 'POST', body })).body as Body;

interface Setting {
  core: TestCore;
  project: string;
  folder: string;
  balancer: string;
  coder: string;
}

/** Stands in for main's drawing: keeps the SVG it was given, and puts a real small PNG at the target. */
const drawn: string[] = [];
const drawSvg = async (svg: string, target: string) => {
  drawn.push(svg);
  mkdirSync(path.dirname(target), { recursive: true });
  copyFileSync(path.resolve(path.dirname(target), makePicture(path.dirname(target))), target);
  return true;
};

async function setting(body: (s: Setting) => Promise<void>, runInRoom: (job: RoomJob) => Promise<RoomAnswer> = fakeRoom) {
  const core = await startTestCore({ runInRoom, drawSvg });
  try {
    const folder = core.makeFolder('castle');
    const project = (await ok(core, '/projects', { method: 'POST', body: { folderPath: folder } })).id as string;
    const balancer = await addMember(core, project, { name: '數值', roleId: 'balancer' });
    const coder = await addMember(core, project, { name: '程式', roleId: 'engineer' });
    mkdirSync(path.join(folder, 'sim'));
    writeFileSync(path.join(folder, 'sim', 'level-1.js'), readFileSync(FIXTURE, 'utf8'));
    await body({ core, project, folder, balancer, coder });
  } finally {
    await core.stop();
  }
}

const addGoal = (s: Setting, more: Record<string, unknown> = {}) => ok(s.core, `/projects/${s.project}/number-goals`, { method: 'POST', body: { title: '第一關通關時間', value: 5, unit: '分鐘', ...more } });
const run = async (s: Setting, args: Record<string, unknown>, member = s.balancer) => (await tool(s.core, member, 'run_simulation', args)).result as Body;
const quest = async (s: Setting, member: string, title = '調第一關') => (await ok(s.core, `/members/${member}/quests`, { method: 'POST', body: { title, text: title } })).id as string;
const turnIn = async (s: Setting, member: string, questId: string, extra: Record<string, unknown> = {}) => (await tool(s.core, member, 'hand_over', { quest_id: questId, kind: 'done', files: [makePicture(s.folder)], note: '好了', learned: '沒有', ...extra })).result as Body;
const accept = async (s: Setting, questId: string) => {
  const item = ((await ok(s.core, '/desk')).items as Body[]).find((one) => one['questId'] === questId)!;
  await ok(s.core, `/desk/${item['id']}/accept`, { method: 'POST' });
};
const page = (s: Setting) => ok(s.core, `/projects/${s.project}/numbers`);
const near = (value: number, wanted: number) => assert.ok(Math.abs(value - wanted) < 1e-9, `${value} is not ${wanted}`);

describe('the sums', () => {
  test('summary, verdict, percentages, tidy numbers and typed time', () => {
    const list = Array.from({ length: 101 }, (_, index) => index);
    const sum = summarize(list, { low: 20, high: null });
    assert.deepEqual([sum.median, sum.p10, sum.p90, sum.min, sum.max], [50, 10, 90, 0, 100]);
    near(sum.mean, 50);
    near(sum.inGoal!, 81 / 101);
    assert.equal(sum.bins.reduce((a, b) => a + b, 0), 101);
    assert.equal(summarize([3, 3], null).varies, false);
    assert.equal(summarize([3, 3], { low: null, high: null }).inGoal, null);
    assert.deepEqual([verdictOf(3, { low: 4, high: 6 }), verdictOf(4, { low: 4, high: 6 }), verdictOf(7, { low: 4, high: 6 }), verdictOf(7, { low: null, high: null })], ['low', 'within', 'high', 'none']);
    // An example: goal 5, estimate 4.86, actual 6.5.
    assert.deepEqual([percentText(offBy(6.5, 4.86)!), percentText(offBy(6.5, 5)!), percentText(offBy(4.86, 5)!)], ['+34%', '+30%', '−3%']);
    assert.equal(offBy(1, 0), null);
    assert.deepEqual([tidyNumber(4.514442730851014), tidyNumber(1234.6), tidyNumber(0.012345)], [4.51, 1235, 0.0123]);
    assert.deepEqual([typedNumber('6:30', '分鐘'), typedNumber('6:30', '次'), typedNumber(' 6.5 ', '分鐘'), typedNumber('6:75', '分鐘'), typedNumber('', '分鐘')], [6.5, null, 6.5, null, null]);
    assert.equal(resultHash({ a: [0.1 + 0.2] }), resultHash({ a: [0.3] }), 'the last digits do not count');
    assert.notEqual(resultHash({ a: [0.3] }), resultHash({ a: [0.300001] }));
  });

  test('what a member wrote becomes one plain, short line; names every object has are refused', () => {
    assert.equal(plainText('a\u0000b\u202ec\n\td\u200b', 40), 'abc d');
    assert.equal([...plainText('字'.repeat(300), 40)].length, 40);
    assert.equal(plainText({ toString: () => 'x' }, 40), '');
    const base = { name: 'x', inputs: { a: { label: 'a', unit: '', value: 1 } }, assumptions: { b: { label: 'b', unit: '', value: null, why: '猜的' } }, outputs: { c: { label: 'c', unit: '次' } } };
    assert.equal(checkDefinition(base).assumptions[0]!.value, null);
    assert.throws(() => checkDefinition({ ...base, inputs: { constructor: { label: 'a', value: 1 } } }), /plain name/);
  });

  test("LUDYN's own example is the one the numbers below were worked out from", () => {
    assert.equal(EXAMPLE, readFileSync(FIXTURE, 'utf8').replaceAll('\r\n', '\n'));
  });
});

describe('the ruler', () => {
  const spread = (median: number, p10: number, p90: number) => ({ median, p10, p90, varies: true });
  test('every row is named and numbered, its marks on one scale; shapes tell the rows apart without colour', () => {
    const { marks, width, height } = ruler(
      [
        { kind: 'goal', label: '目標', text: '5', goal: { value: 5, low: 4, high: 6 } },
        { kind: 'before', label: '改之前', text: '4.51', result: spread(4.51, 3.81, 5.4) },
        { kind: 'now', label: '這次', text: '4.86', result: spread(4.86, 4.17, 5.82) },
        { kind: 'actual', label: '實際', text: '6.5', values: [6, 6.5] },
      ],
      '分鐘',
      600,
    );
    const rects = marks.filter((mark) => mark.is === 'rect');
    assert.deepEqual(rects.map((one) => [one.tone, one.hollow ?? false]), [['band', false], ['before', true], ['now', false]]);
    assert.deepEqual(marks.filter((mark) => mark.is === 'dot').map((one) => one.r), [4, 7]);
    const words = marks.filter((mark) => mark.is === 'text').map((one) => one.text);
    for (const word of ['目標', '改之前', '這次', '實際', '4.51', '4.86', '6.5']) assert.ok(words.includes(word), word);
    // One scale: the band from 4 to 6 is as wide as twice one unit of it.
    const tick = (text: string) => marks.find((mark) => mark.is === 'text' && mark.text === text && mark.size === 12) as { x: number };
    near(rects[0]!.width, tick('6').x - tick('4').x);
    for (const mark of marks) if (mark.is === 'rect') assert.ok(mark.x >= 0 && mark.x + mark.width <= width && mark.y + mark.height <= height);
  });

  test('a range open on one side, one value only, and words that look like markup', () => {
    assert.ok(ruler([{ kind: 'goal', label: 'a', text: '20', goal: { value: 20, low: 20, high: null } }, { kind: 'now', label: 'b', text: '20', result: { median: 20, p10: 20, p90: 20, varies: false } }], '次', 400).marks.every((mark) => !JSON.stringify(mark).includes('null')));
    assert.ok(ruler([{ kind: 'now', label: 'b', text: '0', result: { median: 0, p10: 0, p90: 0, varies: false } }], '次', 400).marks.length > 3);
    assert.deepEqual(ticks(3, 7, 4), [3, 4, 5, 6, 7]);
    const { svg } = chartSvg('<script>"x"', [], []);
    assert.ok(!svg.includes('<script') && svg.includes('&#60;script'));
  });
});

describe('goals', () => {
  test('1: the range fills itself in; changed, one side left out, removed and brought back; a second of the same name is refused', async () => {
    await setting(async (s) => {
      const goal = await addGoal(s);
      assert.deepEqual([goal['value'], goal['low'], goal['high'], goal['unit']], [5, 4, 6, '分鐘']);
      assert.equal((await call(s.core, `/projects/${s.project}/number-goals`, { method: 'POST', body: { title: '第一關通關時間', value: 9, unit: '分鐘' } })).body.code, 'goal_exists');
      const atLeast = await addGoal(s, { title: '抽幾次', value: 20, unit: '次', low: 20, high: null });
      assert.deepEqual([atLeast['low'], atLeast['high']], [20, null]);
      assert.equal((await call(s.core, `/number-goals/${goal['id']}`, { method: 'PATCH', body: { low: 7 } })).body.code, 'invalid_goal_range');
      assert.equal((await ok(s.core, `/number-goals/${goal['id']}`, { method: 'PATCH', body: { value: 5.5 } }))['low'], 4, 'the range stays as it was');
      await ok(s.core, `/number-goals/${goal['id']}`, { method: 'DELETE' });
      assert.deepEqual((await page(s))['goals'].map((one: Body) => one['title']), ['抽幾次']);
      await ok(s.core, `/number-goals/${goal['id']}/restore`, { method: 'POST' });
      assert.equal((await page(s))['goals'].length, 2);
      assert.equal((await call(s.core, `/number-goals/${goal['id']}/actuals`, { method: 'POST', body: { value: 6 } })).body.code, 'goal_without_estimate');
    });
  });
});

describe('from a goal to the actual time', () => {
  test('2 to 8: run, change one number, turn in, the user tries another, accept, fill in the actual, start again', async () => {
    await setting(async (s) => {
      const goal = await addGoal(s);
      const help = await run(s, {});
      assert.equal(help['example'], EXAMPLE);
      assert.equal(help['goals'][0].id, goal['id']);

      // 2
      const first = await run(s, { script: 'sim/level-1.js', seed: SEED, goals: { minutes: goal['id'] } });
      assert.equal(first['outputs']?.[0].median, 4.51, JSON.stringify(first));
      assert.deepEqual([first['outputs'][0].eight_in_ten_from, first['outputs'][0].eight_in_ten_to, first['outputs'][0].against_goal], [3.81, 5.4, 'within range']);
      assert.match(first['outputs'][0].share_within_goal, /^Under these assumptions, 63%/);
      assert.equal(first['assumptions'].length, 5);

      // 3: the same seed and goal without saying so again.
      const second = await run(s, { base: first['run'], change: { enemyHp: 72 } });
      assert.deepEqual([second['outputs'][0].median, second['seed'], second['outputs'][0].goal.id], [4.86, SEED, goal['id']]);
      assert.match(second['outputs'][0].share_within_goal, /94%/);
      assert.deepEqual(second['changed'], [{ name: 'enemyHp', label: '小怪血量', from: 60, to: 72 }]);
      assert.equal(second['file_changed_too'], undefined);

      // 4
      const q = await quest(s, s.balancer);
      const done = await turnIn(s, s.balancer, q, { simulations: [second['run']], files: [second['chart']] });
      // The picture LUDYN drew is the picture the turn-in needs.
      assert.equal(done['result'], 'on_boss_desk', JSON.stringify(done));
      for (const words of ['目標', '改之前', '這次', '4.51', '4.86', '5 (4 到 6)', '✓ 在範圍內', '依照這些假設，94% 落在目標範圍內', '小怪血量 60 → 72', '命中率 0.7']) assert.ok(drawn.at(-1)!.includes(words), words);
      assert.deepEqual([done['simulations'], done['estimates'].length, done['simulation_reminder'], done['simulations_refused']], [[second['run']], 1, undefined, undefined]);
      const carried = await ok(s.core, `/quests/${q}/simulations`);
      assert.equal(carried['missing'], false);
      // 5
      near(carried['runs'][0].run.results.minutes.median, 4.860856848227964);
      near(carried['runs'][0].compare.outputs[0].before.median, 4.514442730851014);
      assert.deepEqual(carried['runs'][0].compare.changed.map((one: Body) => [one['label'], one['before'], one['after']]), [['小怪血量', 60, 72]]);

      // 6
      const before = readFileSync(path.join(s.folder, 'sim', 'level-1.js'), 'utf8');
      const tried = await ok(s.core, `/projects/${s.project}/simulation-runs`, { method: 'POST', body: { base: second['run'], change: { enemyHp: 84 } } });
      assert.equal(tidyNumber(tried['run'].results.minutes.median), 5.26);
      assert.equal(tried['run'].by.kind, 'boss');
      assert.equal(readFileSync(path.join(s.folder, 'sim', 'level-1.js'), 'utf8'), before);

      // 7
      assert.deepEqual([(await page(s))['goals'][0].estimate.accepted, (await page(s))['goals'][0].estimate.value], [false, 4.86]);
      await accept(s, q);
      const view = await ok(s.core, `/number-goals/${goal['id']}/actuals`, { method: 'POST', body: { value: typedNumber('6:30', '分鐘'), how: '自己玩一輪' } });
      assert.equal(percentText(view['gap']), '+34%');
      assert.deepEqual((await ok(s.core, '/estimate-gaps'))['items'].map((one: Body) => [one['what'], one['value']]), [['第一關通關時間', 4.86]]);

      // 8
      const shown = await page(s);
      await s.core.restart();
      const again = await page(s);
      assert.deepEqual(again, shown);
      const estimate = again['goals'][0].estimate;
      assert.deepEqual([estimate.value, estimate.low, estimate.high, estimate.accepted, estimate.runId, estimate.actuals.map((one: Body) => [one['value'], one['how']])], [4.86, 4.17, 5.82, true, second['run'], [[6.5, '自己玩一輪']]]);
    });
  });

  test('14: an actual stays with the estimate it was played against', async () => {
    await setting(async (s) => {
      const goal = await addGoal(s);
      const first = await run(s, { script: 'sim/level-1.js', seed: SEED, goals: { minutes: goal['id'] } });
      const q1 = await quest(s, s.balancer);
      await turnIn(s, s.balancer, q1, { simulations: [first['run']] });
      await accept(s, q1);
      await ok(s.core, `/number-goals/${goal['id']}/actuals`, { method: 'POST', body: { value: 6.5 } });
      const second = await run(s, { base: first['run'], change: { enemyHp: 72 } });
      const q2 = await quest(s, s.balancer, '再調一次');
      await turnIn(s, s.balancer, q2, { simulations: [second['run']] });
      assert.equal((await page(s))['goals'][0].estimate.value, 4.51, 'not accepted yet: the accepted one still counts');
      await accept(s, q2);
      const now = (await page(s))['goals'][0].estimate;
      assert.deepEqual([now.value, now.actuals], [4.86, []]);
      assert.equal((await ok(s.core, `/quests/${q1}/estimates`))['items'][0].actual.value, 6.5);
    });
  });

  test('the estimate of a quest the user dropped is never the accepted one', async () => {
    await setting(async (s) => {
      const goal = await addGoal(s);
      const first = await run(s, { script: 'sim/level-1.js', seed: SEED, goals: { minutes: goal['id'] } });
      const q1 = await quest(s, s.balancer);
      await turnIn(s, s.balancer, q1, { simulations: [first['run']] });
      const second = await run(s, { base: first['run'], change: { enemyHp: 72 } });
      const q2 = await quest(s, s.balancer, '再調一次');
      await turnIn(s, s.balancer, q2, { simulations: [second['run']] });
      const shown = async () => { const one = (await page(s))['goals'][0].estimate; return [one.questId, one.accepted]; };
      assert.deepEqual(await shown(), [q2, false]);
      await ok(s.core, `/quests/${q2}/drop`, { method: 'POST', body: {} });
      assert.deepEqual(await shown(), [q1, false], 'the one still open counts');
      await ok(s.core, `/quests/${q1}/drop`, { method: 'POST', body: {} });
      assert.equal((await shown())[1], false, 'dropped: shown as not accepted');
    });
  });

  test('15: a run keeps the goal it was held against', async () => {
    await setting(async (s) => {
      const goal = await addGoal(s);
      const first = await run(s, { script: 'sim/level-1.js', seed: SEED, goals: { minutes: goal['id'] } });
      await ok(s.core, `/number-goals/${goal['id']}`, { method: 'PATCH', body: { value: 7, low: 6, high: 8 } });
      const shown = await page(s);
      const kept = shown['simulations'][0].runs[0];
      assert.deepEqual([kept.goals.minutes.low, kept.goals.minutes.high, shown['goals'][0].low], [4, 6, 6]);
      assert.equal(verdictOf(kept.results.minutes.median, shown['goals'][0]), 'low');
      const rerun = await run(s, { base: first['run'] });
      assert.match(rerun['outputs'][0].share_within_goal, / \d%/);
    });
  });
});

describe('the same every time (10)', () => {
  test('checked by playing the kept copy, whatever happened to the file; a file changed in between is said', async () => {
    await setting(async (s) => {
      const file = path.join(s.folder, 'sim', 'level-1.js');
      const first = await run(s, { script: 'sim/level-1.js', seed: SEED });
      writeFileSync(file, readFileSync(file, 'utf8').replace('value: 0.7,', 'value: 0.5,'));
      assert.deepEqual(await ok(s.core, `/simulation-runs/${first['run']}/recheck`, { method: 'POST' }), { same: true });
      const second = await run(s, { script: 'sim/level-1.js', base: first['run'] });
      assert.ok(second['file_changed_too']);
      assert.deepEqual(second['changed'], [{ name: 'hitRate', label: '命中率', from: 0.7, to: 0.5, assumption: true }]);
      const diff = (await ok(s.core, `/simulation-runs/${second['run']}/source-diff?from=${first['run']}`))['items'] as Body[];
      assert.deepEqual(diff.filter((line) => line['op'] !== 'same').map((line) => line['op']), ['del', 'add']);
      assert.match((await ok(s.core, `/simulation-runs/${first['run']}/source`))['text'], /value: 0\.7,/);
    });
  });

  test('a result that is not the same is said, with how much', async () => {
    let other = false;
    const room = async (job: RoomJob) => fakeRoom(other ? { ...job, seed: job.seed + 1 } : job);
    await setting(async (s) => {
      const first = await run(s, { script: 'sim/level-1.js', seed: SEED });
      other = true;
      const check = await ok(s.core, `/simulation-runs/${first['run']}/recheck`, { method: 'POST' });
      assert.deepEqual([check['same'], check['engineChanged'], check['outputs'].length], [false, false, 1]);
    }, room);
  });

  test('the newest runs are kept, and every one a turn-in points at with what it was changed from', async () => {
    await setting(async (s) => {
      const goal = await addGoal(s);
      const first = await run(s, { script: 'sim/level-1.js', seed: SEED, runs: 5, goals: { minutes: goal['id'] } });
      const second = await run(s, { base: first['run'], change: { enemyHp: 72 } });
      const trial = await run(s, { base: second['run'], change: { enemyHp: 73 } });
      const q = await quest(s, s.balancer);
      await turnIn(s, s.balancer, q, { simulations: [second['run']] });
      for (let n = 0; n < KEPT_RUNS; n += 1) await run(s, { script: 'sim/level-1.js', runs: 5 });
      assert.equal((await call(s.core, `/simulation-runs/${trial['run']}`)).status, 404);
      assert.equal((await page(s))['simulations'][0].runs.length, KEPT_RUNS + 2);
      assert.ok((await ok(s.core, `/quests/${q}/simulations`))['runs'][0].compare);
    });
  });
});

describe('turning in without one, or with a wrong one (11, 12)', () => {
  test('11: the numbers role is reminded and the desk says so; a programmer is not, unless the number is a goal', async () => {
    await setting(async (s) => {
      const q = await quest(s, s.balancer);
      const done = await turnIn(s, s.balancer, q);
      assert.deepEqual([done['result'], done['simulation_reminder']], ['on_boss_desk', SIMULATION_REMINDER]);
      assert.deepEqual(await ok(s.core, `/quests/${q}/simulations`), { runs: [], missing: true, goalsNow: {} });
      const other = await quest(s, s.coder, '修存檔');
      const plain = await turnIn(s, s.coder, other, { estimates: [{ what: '存檔時間', value: 2, unit: '秒' }] });
      assert.equal(plain['simulation_reminder'], undefined);
      assert.deepEqual(await ok(s.core, `/quests/${other}/simulations`), { runs: [], missing: false, goalsNow: {} });
      // A number under a goal's name: expected, and the goal goes by it although no run stands behind it.
      const goal = await addGoal(s);
      const third = await quest(s, s.coder, '改關卡');
      assert.equal((await turnIn(s, s.coder, third, { estimates: [{ what: '第一關通關時間', value: 5, unit: '分鐘' }] }))['simulation_reminder'], SIMULATION_REMINDER);
      const estimate = (await page(s))['goals'].find((one: Body) => one['id'] === goal['id']).estimate;
      assert.deepEqual([estimate.value, estimate.runId], [5, null]);
    });
  });

  test('11: a quest from a chapter with a goal, or of numbers, expects one, and is shown that chapter\'s goals', async () => {
    await setting(async (s) => {
      const doc = await ok(s.core, `/projects/${s.project}/design-doc`, { method: 'POST', body: { inProject: true, title: '書', chapters: [{ title: '關卡' }, { title: '數值', numbers: true }, { title: '故事' }] } });
      const [level, numbers, story] = (doc['chapters'] as Body[]).map((one) => one['chapterId'] ?? one['id']) as [string, string, string];
      const goal = await addGoal(s, { chapterId: level });
      assert.equal(goal['chapterTitle'], '關卡');
      await addGoal(s, { title: '抽幾次', value: 20, unit: '次' });
      const link = (questId: string, chapterId: string) => {
        const db = new DatabaseSync(path.join(s.core.dataDir, 'state', 'studio.sqlite'));
        db.prepare("INSERT INTO design_links (id, project_id, chapter_id, revision, passage, passage_hash, quest_id, created_at) VALUES (?, ?, ?, 1, '', '', ?, 'x')").run(`dl_${questId}`, s.project, chapterId, questId);
        db.close();
      };
      const expected: Array<[string, boolean, number]> = [[level, true, 1], [numbers, true, 2], [story, false, 2]];
      for (const [chapterId, reminded, goals] of expected) {
        const q = await quest(s, s.coder, '做一段');
        link(q, chapterId);
        assert.equal(((await tool(s.core, s.coder, 'quest_read', { quest_id: q })).result as Body)['goals'].length, goals);
        assert.equal((await turnIn(s, s.coder, q))['simulation_reminder'] !== undefined, reminded, chapterId);
      }
    });
  });

  test('step 4: goals in the design doc tool and the export; a run id as the math of a question, in LUDYN\'s own words', async () => {
    await setting(async (s) => {
      await ok(s.core, `/projects/${s.project}/design-doc`, { method: 'POST', body: { inProject: true, title: '城堡', chapters: [{ title: '數值', numbers: true }, { title: '故事', numbers: false }] } });
      const [numbers] = ((await ok(s.core, `/projects/${s.project}/design-doc`))['chapters'] as Body[]).map((one) => one['chapterId'] as string) as [string];
      assert.equal('goals' in ((await tool(s.core, s.balancer, 'open_design_doc', {})).result as Body), false, 'no goal: the answer is as it was');
      const goal = await addGoal(s, { chapterId: numbers });
      await addGoal(s, { title: '抽幾次', value: 20, unit: '次' });
      assert.deepEqual(((await tool(s.core, s.balancer, 'open_design_doc', { chapter: numbers })).result as Body)['goals'].map((one: Body) => one['id']), [goal['id']]);
      assert.equal(((await tool(s.core, s.balancer, 'open_design_doc', {})).result as Body)['goals'].length, 2);

      const labels = { targetPlayTime: '目標遊玩時長', notSet: '還沒填', openQuestions: '還沒回答的問題', sources: '資料出處', states: { not_written: 'a', draft: 'b', questions_open: 'c', ready: 'd' } };
      const exported = async (more: Body) => (await ok(s.core, `/projects/${s.project}/design-doc/export`, { method: 'POST', body: { format: 'markdown', labels: { ...labels, ...more } } }))['text'] as string;
      assert.match(await exported({ goals: '這一章的目標' }), /### 這一章的目標\n\n- 第一關通關時間 5 分鐘 \(4–6\)\n/);
      assert.doesNotMatch(await exported({}), /第一關通關時間/);

      const made = await run(s, { script: 'sim/level-1.js', seed: SEED });
      const otherFolder = s.core.makeFolder('space');
      const other = (await ok(s.core, '/projects', { method: 'POST', body: { folderPath: otherFolder } })).id as string;
      const foreign = await ok(s.core, `/projects/${other}/simulation-runs`, { method: 'POST', body: { example: true, runs: 5 } });
      const failed = await ok(s.core, `/projects/${s.project}/simulation-runs`, { method: 'POST', body: { example: true, change: { nothing: 1 } } });
      // The whole way: the user starts a round, the member sends questions whose math is a run id.
      const { text, frontMatter } = await ok(s.core, `/projects/${s.project}/design-doc/chapters/${numbers}`);
      await ok(s.core, `/projects/${s.project}/design-doc/chapters/${numbers}/text`, { method: 'PUT', body: { text: `${frontMatter}${text}\n\n小怪要打幾下還沒決定。\n` } });
      const { roundId } = await ok(s.core, `/projects/${s.project}/design-rounds`, { method: 'POST', body: { memberId: s.balancer, chapters: [numbers] } });
      const question = (runId: string) => ({ chapter: numbers, quote: '小怪要打幾下還沒決定。', kind: 'unclear', player_moment: '第一次遇到小怪', question: '小怪血量要 60 還是 72？', answer_type: 'choice', options: [{ answer: '60', for_the_player: '快一點' }, { answer: '72', for_the_player: '剛好' }], view: '', math: { target: '第一關 5 分鐘', simulation: { run: runId, command: '我自己跑的', result: '3 分鐘' } } });
      const sent = (await tool(s.core, s.balancer, 'question_design_doc', { round_id: roundId, questions: [question(made['run']), question('run_nothing'), question(foreign['run'].id), question(failed['run'].id)] })).result as Body;
      assert.equal(sent['taken'].length ?? sent['taken'], 1, JSON.stringify(sent));
      const notFound = (id: string) => [fill(RUN_NOT_FOUND['zh-TW'], { run: id }), fill(RUN_NOT_FOUND.en, { run: id })];
      const refused = sent['refused'] as Body[];
      assert.deepEqual(refused.map((one) => one['index']), [1, 2, 3]);
      for (const [at, id] of ['run_nothing', foreign['run'].id, failed['run'].id].entries()) assert.ok(notFound(id).includes(refused[at]!['reason']), `says the id is wrong, not that the math is missing: ${refused[at]!['reason']}`);
      assert.equal(refused.some((one) => /\{\w+\}/.test(one['reason'])), false, 'every blank is filled');
      const card = (await ok(s.core, `/projects/${s.project}/design-doc/chapters/${numbers}`))['cards'][0] as Body;
      assert.equal(card['math'].simulation.run, made['run']);
      assert.match(card['math'].simulation.result, /^第一關通關時間 4\.51 分鐘 \(/, 'the member\'s own words are not kept beside a run of LUDYN\'s');
    });
  });

  test('12: an unknown, foreign or failed run is refused alone; the rest and the turn-in go through', async () => {
    await setting(async (s) => {
      const goal = await addGoal(s);
      const otherFolder = s.core.makeFolder('space');
      const other = (await ok(s.core, '/projects', { method: 'POST', body: { folderPath: otherFolder } })).id as string;
      const foreign = await ok(s.core, `/projects/${other}/simulation-runs`, { method: 'POST', body: { example: true, runs: 5 } });
      const failed = await ok(s.core, `/projects/${s.project}/simulation-runs`, { method: 'POST', body: { example: true, change: { nothing: 1 } } });
      assert.equal(failed['run'].problem.code, 'unknown_change');
      const good = await run(s, { script: 'sim/level-1.js', seed: SEED, goals: { minutes: goal['id'] } });
      const q = await quest(s, s.balancer);
      const done = await turnIn(s, s.balancer, q, { simulations: ['run_nothere', foreign['run'].id, failed['run'].id, good['run']], estimates: [{ what: '第一關通關時間', value: 9, unit: '分鐘' }, { what: '金幣', value: 120, unit: '枚' }] });
      assert.equal(done['result'], 'on_boss_desk');
      assert.deepEqual(done['simulations_refused'].map((one: Body) => one['simulation']), ['run_nothere', foreign['run'].id, failed['run'].id]);
      assert.deepEqual(done['simulations'], [good['run']]);
      // The run's number counts, not the one typed under the same name.
      assert.deepEqual(done['estimates_from_simulation'], ['第一關通關時間']);
      assert.deepEqual((await ok(s.core, `/quests/${q}/estimates`))['items'].map((one: Body) => [one['what'], one['value'], one['runId'] !== null]), [['第一關通關時間', 4.51, true], ['金幣', 120, false]]);
    });
  });

  test('12: a broken room, a wrong shape of simulations or broken simulation data never stops a turn-in', async () => {
    await setting(async (s) => {
      const failed = await tool(s.core, s.balancer, 'run_simulation', { script: 'sim/level-1.js' });
      assert.match(JSON.stringify(failed), /simulation_failed/);
      assert.equal((await turnIn(s, s.balancer, await quest(s, s.balancer)))['result'], 'on_boss_desk');
      assert.equal((await turnIn(s, s.balancer, await quest(s, s.balancer, '二'), { simulations: 'run_x' }))['result'], 'on_boss_desk');
      const db = new DatabaseSync(path.join(s.core.dataDir, 'state', 'studio.sqlite'));
      db.exec('DROP TABLE quest_simulations');
      db.close();
      const q = await quest(s, s.balancer, '三');
      const done = await turnIn(s, s.balancer, q, { estimates: [{ what: '金幣', value: 120, unit: '枚' }] });
      assert.deepEqual([done['result'], done['estimates'].length], ['on_boss_desk', 1]);
      await accept(s, q);
    }, async () => Promise.reject(new Error('gone')));
  });
});

describe('what is refused (13)', () => {
  test('no assumptions, an assumption without why, an outside file, a unit that differs; each says which', async () => {
    await setting(async (s) => {
      const goal = await addGoal(s, { unit: '秒' });
      const text = readFileSync(FIXTURE, 'utf8');
      const put = (name: string, body: string) => writeFileSync(path.join(s.folder, name), body);
      const said = async (args: Record<string, unknown>) => JSON.stringify(await tool(s.core, s.balancer, 'run_simulation', args));
      put('none.js', text.replace(/assumptions: \{[\s\S]*?\n {2}\},/, 'assumptions: {},').replace(/assume\.\w+/g, '1'));
      assert.match(await said({ script: 'none.js' }), /assumptions is empty/);
      put('why.js', text.replace(", why: '動畫長度'", ''));
      assert.match(await said({ script: 'why.js' }), /assumptions\.attackEvery has no why/);
      put('nan.js', text.replace('seconds / 60 }', 'undefined }'));
      assert.match(await said({ script: 'nan.js' }), /Play 1.*minutes/);
      put('twice.js', `${text}\n${text}`);
      assert.match(await said({ script: 'twice.js' }), /exactly once/);
      writeFileSync(path.join(s.folder, '..', 'outside.js'), text);
      assert.match(await said({ script: '../outside.js' }), /script_outside/);
      assert.match(await said({ script: 'nothere.js' }), /script_not_found/);
      put('big.js', ' '.repeat(256 * 1024 + 1));
      assert.match(await said({ script: 'big.js' }), /script_too_big/);
      assert.match(await said({ script: 'sim/level-1.js', runs: 10_001 }), /invalid_runs/);
      assert.match(await said({ script: 'sim/level-1.js', change: { enemyHp: 'x' } }), /invalid_change/);
      const unit = await run(s, { script: 'sim/level-1.js', goals: { minutes: goal['id'] } });
      assert.match(unit['goals_refused'][0].reason, /units differ/);
      assert.equal(unit['outputs'][0].goal, undefined);
      // The failed ones are listed for the user too.
      assert.ok((await page(s))['simulations'].some((one: Body) => one['runs'][0].problem?.code === 'invalid'));
    });
  });

  test('a run started beside a goal answers it with the first output in its unit', async () => {
    await setting(async (s) => {
      const goal = await addGoal(s);
      const made = await ok(s.core, `/projects/${s.project}/simulation-runs`, { method: 'POST', body: { example: true, forGoal: goal['id'] } });
      assert.equal(made['run'].goals.minutes.id, goal['id']);
      assert.equal((await page(s))['goals'][0].latestRunId, made['run'].id);
      const coins = await addGoal(s, { title: '金幣', unit: '枚' });
      const none = await ok(s.core, `/projects/${s.project}/simulation-runs`, { method: 'POST', body: { example: true, forGoal: coins['id'] } });
      assert.deepEqual(Object.values(none['run'].goals).map((one) => (one as Body)['title']), ['第一關通關時間']);
    });
  });

  test('a removed project takes all of it along', async () => {
    await setting(async (s) => {
      const goal = await addGoal(s);
      const made = await run(s, { script: 'sim/level-1.js', goals: { minutes: goal['id'] } });
      await turnIn(s, s.balancer, await quest(s, s.balancer), { simulations: [made['run']] });
      await ok(s.core, `/projects/${s.project}`, { method: 'DELETE' });
      const db = new DatabaseSync(path.join(s.core.dataDir, 'state', 'studio.sqlite'), { readOnly: true });
      for (const table of ['number_goals', 'simulations', 'simulation_runs', 'simulation_sources', 'quest_simulations']) assert.equal((db.prepare(`SELECT COUNT(*) AS n FROM ${table}`).get() as { n: number }).n, 0, table);
      db.close();
      assert.ok(made['chart'] && !existsSync(made['chart']), 'the picture too');
      assert.ok(existsSync(path.join(s.folder, 'sim', 'level-1.js')), "the user's own files stay");
    });
  });
});
