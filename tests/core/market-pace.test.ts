import assert from 'node:assert/strict';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import os from 'node:os';
import { describe, test } from 'node:test';
import { MarketFetcher, type Pauses } from '../../src/core/market/fetcher.ts';
import { titleProblem } from '../../src/core/market/private-words.ts';
import { openDatabase } from '../../src/core/db/database.ts';
import { MarketStore } from '../../src/core/market/store.ts';
import { call } from './helpers.ts';
import { agree, CONTACT, fact, games, KITCHEN, localFetch, marketCore, outside, search } from './market-helpers.ts';

// The pace LUDYN keeps, what really leaves the computer, which words never do, and what is forgotten
// (tests 7, 8 and 15).

describe('the pace', () => {
  function fetcher(takes = 0) {
    const world = { clock: 1_000_000_000, starts: [] as number[], running: 0, most: 0, pause: null as ReturnType<Pauses['get']> };
    const it = new MarketFetcher({
      fetch: (async () => {
        world.starts.push(world.clock);
        world.running += 1;
        world.most = Math.max(world.most, world.running);
        await Promise.resolve();
        world.clock += takes;
        world.running -= 1;
        return new Response('[]', { headers: { 'content-type': 'application/json' } });
      }) as unknown as typeof fetch,
      contact: () => CONTACT,
      version: '1',
      off: [],
      pauses: { get: () => world.pause, set: (_source, until, why) => (world.pause = { until, why }) },
      now: () => world.clock,
      wait: async (ms) => void (world.clock += ms),
      agreed: () => true,
    });
    return { world, it };
  }
  const gaps = (starts: number[]) => starts.slice(1).map((at, index) => at - starts[index]!);

  test('Wikidata: one at a time, a second apart; five seconds after an answer that took longer than one', async () => {
    const quick = fetcher();
    await Promise.all([1, 2, 3].map(() => quick.it.get('wikidata', '/w/api.php', {})));
    assert.deepEqual([gaps(quick.world.starts), quick.world.most], [[1000, 1000], 1]);
    const slow = fetcher(1500);
    await Promise.all([1, 2].map(() => slow.it.get('wikidata', '/w/api.php', {})));
    assert.deepEqual(gaps(slow.world.starts), [6500]);
  });

  test('CheapShark: two seconds apart, and at most 30 in an hour; then nothing until the first is an hour old', async () => {
    const { world, it } = fetcher();
    const first = world.clock;
    for (let n = 0; n < 30; n += 1) assert.equal((await it.get('cheapshark', '/api/1.0/deals', {})).ok, true);
    assert.deepEqual([...new Set(gaps(world.starts))], [2000]);
    const refused = await it.get('cheapshark', '/api/1.0/deals', {});
    assert.deepEqual(refused, { ok: false, trouble: 'hourly', until: new Date(first + 3_600_000).toISOString() });
    assert.equal(world.starts.length, 30);
    world.clock = first + 3_600_000;
    assert.equal((await it.get('cheapshark', '/api/1.0/deals', {})).ok, true);
  });
});

test('what really arrives at a server: the listed headers and nothing about this computer or its user', async () => {
  const arrived: http.IncomingHttpHeaders[] = [];
  const server = http.createServer((request, response) => {
    arrived.push(request.headers);
    response.setHeader('content-type', 'application/json').setHeader('set-cookie', 'seen=1').end('[]');
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const world = outside();
  world.market.fetch = ((url: string, init: RequestInit) => localFetch(url.replace(/^https:\/\/[^/]+/, base), init)) as typeof fetch;
  const core = await marketCore(world);
  try {
    await search(core, '廚房風暴');
    await search(core, '廚房風暴');
    assert.ok(arrived.length >= 2);
    for (const headers of arrived) {
      assert.deepEqual(Object.keys(headers).sort(), ['accept', 'accept-encoding', 'accept-language', 'connection', 'host', 'sec-fetch-mode', 'user-agent']);
      assert.deepEqual([headers['user-agent'], headers.accept, headers['accept-language']], [`LUDYN/9.9.9 (${CONTACT})`, 'application/json', '*']);
      const all = JSON.stringify(headers).toLowerCase();
      for (const name of [os.userInfo().username, os.hostname()]) assert.ok(!all.includes(name.toLowerCase()));
    }
  } finally {
    await core.stop();
    server.closeAllConnections();
    await new Promise((resolve) => server.close(resolve));
  }
});

describe('words that stay here', () => {
  const names = { projects: ['Stew', 'Secret Kitchen', '火鍋'], people: ['Ann', '王小明', 'K'] };
  const cases: Array<[string, ReturnType<typeof titleProblem>]> = [
    ['stew', 'private_name'],
    ['Beef Stew Saga', null],
    ['my ＳＥＣＲＥＴ  kitchen 2', 'private_name'],
    ['games by ann', 'private_name'],
    ['Cannon Fodder', null],
    ['王小明的冒險', 'private_name'],
    ['火鍋', 'private_name'],
    ['火鍋英雄', null],
    ['K', null],
    ['', 'empty'],
    ['a\nb', 'too_long'],
    ['x'.repeat(81), 'too_long'],
    ['ghp_' + 'a1B2c3D4e5'.repeat(4).slice(0, 36), 'secret_like'],
  ];
  for (const [title, problem] of cases) test(`${JSON.stringify(title.slice(0, 24))} → ${problem}`, () => assert.equal(titleProblem(title, names), problem));

  test('this Windows account and this computer are among them, asked through the window', async () => {
    const world = outside();
    const core = await marketCore(world);
    try {
      for (const name of [os.userInfo().username, os.hostname()]) assert.equal((await search(core, name)).body.code, 'private_name');
      assert.equal(world.requests.length, 0);
    } finally {
      await core.stop();
    }
  });

  test('a teammate written in a project\'s team data is among them, after a restart', async () => {
    const world = outside();
    const core = await marketCore(world);
    try {
      const projectId = (await call(core, '/projects', { method: 'POST', body: { folderPath: core.makeFolder('game') } })).body.id;
      const named = await call(core, `/projects/${projectId}/team/profile`, { method: 'POST', body: { name: '林測試', title: '' } });
      assert.ok(named.status < 300, JSON.stringify(named.body));
      assert.equal((await search(core, '林測試的遊戲')).body.code, 'private_name');
      await core.restart();
      assert.equal((await search(core, '林測試的遊戲')).body.code, 'private_name');
      assert.equal(world.requests.length, 0);
    } finally {
      await core.stop();
    }
  });
});

test('a read no chapter uses goes after 30 days; one a chapter uses stays', () => {
  const db = openDatabase(':memory:');
  const store = new MarketStore(db);
  const at = '2026-11-01T00:00:00.000Z';
  const who = { memberId: null, memberName: null };
  const add = (wikidataId: string) => {
    const game = store.saveGame({ wikidataId, steamAppId: null, name: wikidataId, nameEn: null, askedAs: '', at });
    return store.saveRead({ gameId: game.id, source: 'wikidata', at, url: 'https://www.wikidata.org/', revision: '1', who, fields: [{ field: 'genre', rawField: 'P136', values: [{ value: 'x', raw: 'Q1' }] }] }).cite;
  };
  const used = add('Q1');
  const unused = add('Q2');
  const inUse = (cite: string) => cite === used;
  assert.equal(store.prune(Date.parse(at) + 30 * 86_400_000, inUse), 0);
  assert.equal(store.prune(Date.parse(at) + 30 * 86_400_000 + 1, inUse), 1);
  assert.equal(store.read(unused), null);
  assert.equal(store.byWikidata('Q2'), null);
  assert.equal(store.read(used)!.fields[0]!.values[0]!.value, 'x');
  assert.equal((db.prepare('SELECT COUNT(*) AS n FROM market_values').get() as { n: number }).n, 1, 'its values went with it');
  db.close();
});

test('a name with marks, a line break and direction characters becomes one plain line', async () => {
  const world = outside();
  const core = await marketCore(world);
  try {
    await agree(core);
    world.first = [{ parts: ['ids=Q90000004&props=labels'], body: { entities: { Q90000004: { id: 'Q90000004', labels: { en: { language: 'en', value: `A | B\n](http://evil.example)\u202E<script>${'x'.repeat(400)}` } }, descriptions: [] } } } }];
    const [one] = (await search(core, '壞名字')).body.candidates;
    assert.ok(one.name.startsWith('A | B ](http://evil.example) <script>'));
    assert.equal([...one.name].length, 200);
    const [game] = await games(core, [KITCHEN]);
    assert.equal(fact(game!, 'genre').state, 'value');
  } finally {
    await core.stop();
  }
});
