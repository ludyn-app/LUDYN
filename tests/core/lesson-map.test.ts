import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { after, before, describe, test } from 'node:test';
import { ISLAND_ROOM, islandRadius, layout } from '../../src/shared/lesson-map-layout.ts';
import { addMember, call, startTestCore, type TestCore } from './helpers.ts';

// The lesson map: layout, kept places, fog from local git history, bridges, and the test entry.
// Drawing is checked in smoke-shelf.

describe('lesson map layout', () => {
  const topics = [
    { id: 'a', count: 40 },
    { id: 'b', count: 5 },
    { id: 'c', count: 0 },
  ];
  const lessons = Array.from({ length: 45 }, (_, index) => ({ id: `l${index}`, topicId: index < 40 ? 'a' : 'b', createdAt: new Date(Date.UTC(2026, 0, 1, 0, index)).toISOString() }));

  test('the same input gives the same places; islands do not overlap', () => {
    const first = layout({ topics, lessons, places: { islands: {}, houses: {} } });
    const second = layout({ topics, lessons, places: { islands: {}, houses: {} } });
    assert.deepEqual(first, second);
    const ids = Object.keys(first.islands);
    for (const a of ids) for (const b of ids) {
      if (a >= b) continue;
      const distance = Math.hypot(first.islands[a]!.x - first.islands[b]!.x, first.islands[a]!.y - first.islands[b]!.y);
      assert.ok(distance > islandRadius(topics.find((t) => t.id === a)!.count) + islandRadius(topics.find((t) => t.id === b)!.count), `${a}–${b}`);
    }
    assert.equal(Object.keys(first.houses).length, 45);
  });

  test('one more lesson, everything else stays where it was', () => {
    const first = layout({ topics, lessons, places: { islands: {}, houses: {} } });
    const more = [...lessons, { id: 'new', topicId: 'a', createdAt: new Date(Date.UTC(2026, 0, 2)).toISOString() }];
    const second = layout({ topics: [{ id: 'a', count: 41 }, ...topics.slice(1)], lessons: more, places: first });
    assert.deepEqual(Object.keys(second.islands), []);
    assert.deepEqual(Object.keys(second.houses), ['new']);
    for (const point of Object.values(first.houses)) assert.ok(Math.hypot(point.x - second.houses['new']!.x, point.y - second.houses['new']!.y) > 5);
  });

  test('islands placed while empty still do not overlap after growing to 300 lessons each', () => {
    const empty = layout({ topics: Array.from({ length: 8 }, (_, index) => ({ id: `t${index}`, count: 0 })), lessons: [], places: { islands: {}, houses: {} } });
    const centres = Object.values(empty.islands);
    for (const [index, a] of centres.entries()) for (const b of centres.slice(index + 1)) assert.ok(Math.hypot(a.x - b.x, a.y - b.y) > 2 * islandRadius(300), JSON.stringify([a, b]));
    assert.equal(ISLAND_ROOM, islandRadius(300));
  });

  test('island size follows the number of lessons', () => {
    assert.ok(islandRadius(40) > islandRadius(5) && islandRadius(5) > islandRadius(0));
  });
});

describe('lesson map over HTTP', () => {
  let core: TestCore;
  let project: string;
  let folder: string;
  const git = (...args: string[]) => execFileSync('git', args, { cwd: folder, encoding: 'utf8' }).trim();
  const api = async (method: string, route: string, body?: unknown) => {
    const response = await call(core, route, { method, body });
    assert.ok(response.status < 400, `${method} ${route}: ${response.status} ${JSON.stringify(response.body)}`);
    return response.body;
  };

  before(async () => {
    core = await startTestCore({ env: { ...process.env, LUDYN_TEST_TOOLS: '1' } });
    folder = core.makeFolder('castle');
    git('init', '-q', '-b', 'main');
    git('config', 'user.name', 'test');
    git('config', 'user.email', 'test@example.invalid');
    mkdirSync(path.join(folder, 'Assets', 'Combat'), { recursive: true });
    writeFileSync(path.join(folder, 'Assets', 'Combat', 'Damage.cs'), Array.from({ length: 600 }, (_, index) => `// ${index}`).join('\n'));
    git('add', '.');
    git('commit', '-q', '-m', 'combat');
    project = (await call(core, '/projects', { method: 'POST', body: { folderPath: folder } })).body.id;
    await addMember(core, project, { roleId: 'engineer', name: '程式' });
  });
  after(() => core.stop());

  test('600 lines changed in a topic’s paths this month and no lessons → fog; two lessons → no fog', async () => {
    await api('POST', `/projects/${project}/topics`, { nameZh: '戰鬥', nameEn: 'Combat', paths: ['Assets/Combat/**'] });
    await api('POST', `/projects/${project}/topics`, { nameZh: '存檔', nameEn: 'Saving', paths: ['Assets/Save/**'] });
    let map = await api('GET', `/projects/${project}/lesson-map`);
    const combat = map.topics.find((topic: { name: string }) => topic.name === '戰鬥');
    assert.ok(combat.changedLines >= 500, String(combat.changedLines));
    assert.equal(combat.fog, true);
    assert.equal(map.topics.find((topic: { name: string }) => topic.name === '存檔').fog, false);
    for (const claim of ['傷害公式在 Damage.cs', '暴擊倍率 1.5']) {
      await api('POST', `/projects/${project}/lessons`, { claim, sources: [{ kind: 'user_said', ref: 'x' }], anchors: [{ type: 'topic', value: '戰鬥' }] });
    }
    map = await api('GET', `/projects/${project}/lesson-map`);
    assert.equal(map.topics.find((topic: { name: string }) => topic.name === '戰鬥').fog, false);
  });

  test('places are kept; a kept place is never changed', async () => {
    const map = await api('GET', `/projects/${project}/lesson-map`);
    const places = layout({ topics: map.topics, lessons: map.lessons, places: map.places });
    await api('POST', `/projects/${project}/lesson-map/places`, places);
    const again = await api('GET', `/projects/${project}/lesson-map`);
    assert.deepEqual(again.places.islands, places.islands);
    const moved = Object.fromEntries(Object.keys(places.islands).map((key) => [key, { x: 9999, y: 9999 }]));
    assert.equal((await api('POST', `/projects/${project}/lesson-map/places`, { islands: moved })).kept, 0);
    assert.deepEqual((await api('GET', `/projects/${project}/lesson-map`)).places.islands, places.islands);
  });

  test('the test entry makes 300 lessons (only with LUDYN_TEST_TOOLS=1); related ones make bridges', async () => {
    assert.equal((await api('GET', '/test-tools')).enabled, true);
    assert.equal((await api('POST', `/projects/${project}/lesson-map/test-lessons`, { count: 300 })).added, 300);
    const map = await api('GET', `/projects/${project}/lesson-map`);
    assert.ok(map.lessons.length >= 300);
    assert.ok(map.bridges.length > 0);
  });

  test('without LUDYN_TEST_TOOLS the test entry is not there', async () => {
    const plain = await startTestCore();
    const folder2 = plain.makeFolder('plain');
    const id = (await call(plain, '/projects', { method: 'POST', body: { folderPath: folder2 } })).body.id;
    assert.equal((await call(plain, '/test-tools', {})).body.enabled, false);
    assert.equal((await call(plain, `/projects/${id}/lesson-map/test-lessons`, { method: 'POST', body: { count: 3 } })).status, 404);
    await plain.stop();
  });
});
