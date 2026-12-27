import assert from 'node:assert/strict';
import { test } from 'node:test';
import { agree, CONTACT, fact, games, KITCHEN, marketCore, outside, search, set, STAND_IN_FILE, TRUCK } from './market-helpers.ts';
import { call, startTestCore } from './helpers.ts';

// Looking up released games, against the stand-in (tests 2 to 9).

test('a game is found and read: values, the source\'s own fields, its address; only the two hosts and the listed headers', async () => {
  const world = outside();
  const core = await marketCore(world);
  try {
    const found = (await search(core, '廚房風暴')).body;
    assert.deepEqual(found.candidates.map((one: any) => one.key), [KITCHEN, 'Q90000002']);
    const [game] = await games(core, [KITCHEN]);
    assert.deepEqual(fact(game!, 'genre').values, ['合作遊戲', '模擬遊戲']);
    assert.deepEqual(fact(game!, 'released').values, ['2018-08-07']);
    assert.equal(fact(game!, 'publisher').state, 'missing');
    assert.deepEqual(fact(game!, 'price').raw, { field: 'normalPrice', value: '24.99' });
    assert.deepEqual(fact(game!, 'reviews').values, ['12345']);
    assert.equal(fact(game!, 'tags').state, 'to_check');
    assert.deepEqual(game!.reads.map((read) => read.url), ['https://www.wikidata.org/w/index.php?title=Q90000001&oldid=1234567', 'https://www.cheapshark.com/redirect?dealID=abc%2Bdef%3D']);
    for (const { url, init } of world.requests) {
      assert.ok(['www.wikidata.org', 'www.cheapshark.com'].includes(new URL(url).host));
      assert.deepEqual(init.headers, { 'User-Agent': `LUDYN/9.9.9 (${CONTACT})`, Accept: 'application/json' });
      assert.equal(init.redirect, 'error');
    }
  } finally {
    await core.stop();
  }
});

test('without a connection three days later, also after a restart: the old values with their old date, nothing new kept', async () => {
  const world = outside();
  const core = await marketCore(world);
  try {
    const [before] = await games(core, [KITCHEN]);
    world.clock += 3 * 86_400_000;
    world.offline = true;
    for (const restart of [false, true]) {
      if (restart) await core.restart();
      const [after] = await games(core, [KITCHEN]);
      assert.deepEqual(fact(after!, 'price'), fact(before!, 'price'));
      assert.deepEqual(after!.troubles, [{ source: 'cheapshark', trouble: 'offline' }]);
      assert.deepEqual(after!.reads.map((read) => read.cite), before!.reads.map((read) => read.cite));
    }
  } finally {
    await core.stop();
  }
});

test('every way a source can fail has its own name, and none touches what was read before', async () => {
  const world = outside();
  const core = await marketCore(world);
  try {
    const [before] = await games(core, [KITCHEN]);
    const deals = ['www.cheapshark.com/api/1.0/deals'];
    const cases: Array<[string, () => void]> = [
      ['timeout', () => (world.failing = Object.assign(new Error('late'), { name: 'TimeoutError' }))],
      ['busy', () => (world.first = [{ parts: deals, status: 503, body: {} }])],
      ['format_changed', () => (world.first = [{ parts: deals, body: 'not json' }])],
      ['format_changed', () => (world.first = [{ parts: deals, body: [{ storeID: '1', steamAppID: '990001', normalPrice: 24.99, dealID: 'a' }] }])],
      ['blocked', () => (world.first = [{ parts: deals, headers: { 'content-type': 'text/html' }, body: '<html>' }])],
    ];
    for (const [trouble, set] of cases) {
      world.clock += 2 * 86_400_000;
      world.first = [];
      world.failing = null;
      set();
      const [after] = await games(core, [KITCHEN]);
      assert.equal(after!.troubles[0]?.trouble, trouble);
      assert.deepEqual(fact(after!, 'price'), fact(before!, 'price'));
    }
  } finally {
    await core.stop();
  }
});

test('403: not asked again until the user tries again; 429: left alone for the time given, a restart included', async () => {
  const world = outside();
  const core = await marketCore(world);
  try {
    world.first = [{ parts: ['www.wikidata.org'], status: 403, body: {} }];
    await games(core, [KITCHEN]);
    await games(core, [KITCHEN]);
    assert.equal(world.requests.length, 1);
    world.first = [{ parts: ['www.wikidata.org'], status: 429, headers: { 'retry-after': '600' }, body: {} }];
    await games(core, [KITCHEN], { retry: true });
    assert.equal(world.requests.length, 2);
    world.first = [];
    await core.restart();
    world.clock += 500_000;
    assert.equal((await games(core, [KITCHEN], { retry: true }))[0]!.troubles[0]!.trouble, 'slow_down');
    assert.equal(world.requests.length, 2);
    world.clock += 200_000;
    assert.equal(fact((await games(core, [KITCHEN]))[0]!, 'genre').state, 'value');
  } finally {
    await core.stop();
  }
});

test('the stand-in for the sources comes from whoever starts core (a development build), never from the environment', async () => {
  const before = process.env['LUDYN_MARKET_FIXTURE'];
  process.env['LUDYN_MARKET_FIXTURE'] = STAND_IN_FILE;
  const trouble = async (options: Parameters<typeof startTestCore>[0]) => {
    const core = await startTestCore(options);
    try {
      await set(core, { 'market.lookupsAgreed': true, 'market.contact': CONTACT });
      return (await search(core, '廚房風暴')).body.troubles.map((one: { trouble: string }) => one.trouble);
    } finally {
      await core.stop();
    }
  };
  try {
    assert.deepEqual(await trouble({}), ['offline', 'off'], 'the (refusing) network was asked, not the file');
    assert.deepEqual(await trouble({ marketStandIn: STAND_IN_FILE }), []);
  } finally {
    if (before === undefined) delete process.env['LUDYN_MARKET_FIXTURE'];
    else process.env['LUDYN_MARKET_FIXTURE'] = before;
  }
});

test('nothing is sent: a project\'s name, CheapShark off, before the user agreed, or just time passing', async () => {
  const world = outside({ cheapshark: false });
  const core = await marketCore(world, {}, false);
  try {
    assert.equal((await search(core, '廚房風暴')).body.troubles[0].trouble, 'not_agreed');
    await call(core, '/settings?scope=global', { method: 'PATCH', body: { values: { 'market.lookupsAgreed': true } } });
    await call(core, '/projects', { method: 'POST', body: { folderPath: core.makeFolder('SecretStew') } });
    const refused = await search(core, 'secretstew 2');
    assert.deepEqual([refused.status, refused.body.code], [422, 'private_name']);
    world.clock += 40 * 86_400_000;
    await call(core, '/market');
    assert.equal(world.requests.length, 0);
    const [game] = await games(core, [KITCHEN]);
    assert.deepEqual([fact(game!, 'price').state, game!.troubles], ['to_check', [{ source: 'cheapshark', trouble: 'off' }]]);
    assert.ok(world.asked.every((one) => one.includes('www.wikidata.org')));
  } finally {
    await core.stop();
  }
});

test('the contact is the user\'s own: none to begin with and nothing goes out; filled in it goes with the next lookup, changed or emptied at once', async () => {
  const world = outside();
  const core = await startTestCore({ market: world.market, appVersion: '9.9.9' });
  try {
    await agree(core);
    const states = async () => (await call(core, '/market')).body.sources.map((one: { state: string }) => one.state);
    assert.deepEqual(await states(), ['no_contact', 'no_contact']);
    assert.deepEqual((await search(core, '廚房風暴')).body.troubles.map((one: { trouble: string }) => one.trouble), ['no_contact', 'no_contact']);
    assert.deepEqual([...new Set((await games(core, [KITCHEN]))[0]!.troubles.map((one) => one.trouble))], ['no_contact']);
    assert.equal(world.requests.length, 0);

    const agents = async (title: string) => {
      const from = world.requests.length;
      await search(core, title, { outside: true });
      return [...new Set(world.requests.slice(from).map(({ init }) => (init.headers as Record<string, string>)['User-Agent']))];
    };
    for (const contact of ['me@example.invalid', 'https://example.invalid/me?a=1']) {
      assert.equal((await set(core, { 'market.contact': contact })).status, 200);
      assert.deepEqual(await states(), ['on', 'on']);
      assert.deepEqual(await agents('廚房風暴'), [`LUDYN/9.9.9 (${contact})`]);
    }
    await set(core, { 'market.contact': null });
    assert.deepEqual(await agents('餐車日記'), []);
  } finally {
    await core.stop();
  }
});

test('the contact stays in this computer\'s settings: not in a project, not in an exported file, not changed by a member or an imported file', async () => {
  const core = await marketCore(outside());
  try {
    const project = (await call(core, '/projects', { method: 'POST', body: { folderPath: core.makeFolder('game') } })).body;
    assert.equal((await call(core, `/settings?scope=project:${project.id}`, { method: 'PATCH', body: { values: { 'market.contact': 'me@example.invalid' } } })).body.code, 'setting_not_in_scope');
    const contact = async () => (await call(core, '/settings?scope=global')).body.items.find((one: { key: string }) => one.key === 'market.contact').value;
    const text = (await call(core, '/settings/export')).body.text as string;
    assert.ok(text.includes('market.lookupsAgreed') && !text.includes('market.contact') && !text.includes(CONTACT), text);
    await call(core, '/settings/import', { method: 'POST', body: { text: '{ "market.contact": "somebody@else.invalid", "call.volume": 10 }' } });
    assert.equal(await contact(), CONTACT);
    // A member holds its own session's token, never the app's: the settings do not answer it.
    const asMember = await call(core, '/settings?scope=global', { method: 'PATCH', token: 'a-member-session-token', body: { values: { 'market.contact': 'member@example.invalid' } } });
    assert.equal(asMember.status, 401);
    assert.equal(await contact(), CONTACT);
  } finally {
    await core.stop();
  }
});

test('a game without a Steam number is not guessed: the user chooses, and is not asked again; a zero is no value', async () => {
  const world = outside();
  const core = await marketCore(world);
  try {
    const [first] = await games(core, [TRUCK]);
    assert.deepEqual(first!.steamChoices, [{ steamAppId: '990003', name: 'Food Truck Diary' }]);
    await call(core, '/market/match', { method: 'POST', body: { game: TRUCK, steamAppId: '990003' } });
    const [second] = await games(core, [TRUCK]);
    assert.equal(second!.steamChoices, null);
    assert.deepEqual(fact(second!, 'price').values, ['14.99']);
    assert.equal(fact(second!, 'reviews').state, 'missing');
  } finally {
    await core.stop();
  }
});
