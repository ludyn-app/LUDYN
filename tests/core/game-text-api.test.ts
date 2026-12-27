import assert from 'node:assert/strict';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';
import { call, openEvents, startTestCore, until } from './helpers.ts';

test('speed: the routes: make, write, list, one line; only the window changes anything; a change outside is announced within two seconds', async () => {
  const t = await startTestCore({ headCheckMs: 200 });
  try {
    const folder = t.makeFolder('game');
    const { body: project } = await call(t, '/projects', { method: 'POST', body: { name: 'game', folderPath: folder } });
    const base = `/projects/${project.id}/game-text`;
    assert.equal((await call(t, base)).body.exists, false);
    assert.equal((await call(t, `${base}/lines?language=en`)).body.code, 'no_game_text');
    const made = await call(t, base, { method: 'POST', body: { source: 'zh-TW', languages: ['en', 'ja'], inProject: true } });
    assert.deepEqual([made.status, made.body.languages.length], [200, 2]);

    const items = [{ key: 'a/b', language: 'zh-TW', text: '開始' }, { key: 'a/b', language: 'en', text: 'Start' }];
    const phone = await call(t, `${base}/lines`, { method: 'POST', body: { items }, headers: { 'LUDYN-Api-Revision': '1' } });
    assert.deepEqual([phone.status, phone.body.code], [403, 'window_only']);
    const wrote = await call(t, `${base}/lines`, { method: 'POST', body: { items } });
    assert.deepEqual(wrote.body.outcomes.map((one: { saved: boolean }) => one.saved), [true, true]);
    const list = await call(t, `${base}/lines?language=en&status=done`);
    assert.deepEqual([list.body.total, list.body.lines[0].text], [1, 'Start']);
    assert.equal((await call(t, `${base}/line?key=${encodeURIComponent('a/b')}`)).body.source, '開始');
    assert.equal((await call(t, `${base}/lines?language=en&status=old`)).body.code, 'bad_status');
    assert.equal((await call(t, `${base}/lines?language=fr`)).status, 404);

    const events = await openEvents(t);
    try {
      // What our own writes announced is over first.
      await new Promise((resolve) => setTimeout(resolve, 1000));
      const started = Date.now();
      const seen = events.received.length;
      writeFileSync(path.join(folder, 'game-text', 'zh-TW.json'), JSON.stringify({ 'a/b': '開始冒險' }));
      await until(async () => events.received.slice(seen).find((event) => event.topic === 'game_text.changed'), (event) => event !== undefined, 'the change outside to be told');
      assert.ok(Date.now() - started < 2000, `told after ${Date.now() - started} ms`);
      assert.equal((await call(t, base)).body.languages[0].outdated, 1);
    } finally {
      await events.close();
    }

    // A file in, the text out; looking changes nothing, and only the window may do either.
    const read = await call(t, `${base}/import?name=ja.csv`, { method: 'POST', rawBody: 'key,ja\na/b,始める\n', headers: { 'Content-Type': 'application/octet-stream' } });
    assert.deepEqual([read.status, read.body.state], [200, 'ok'], JSON.stringify(read.body));
    const choice = { token: read.body.token, roles: ['key', 'ja'], madeFrom: 'now' };
    const plan = await call(t, `${base}/import/plan`, { method: 'POST', body: choice });
    assert.deepEqual([plan.body.askSource, plan.body.languages[0].added], [true, 1]);
    assert.equal(JSON.parse(readFileSync(path.join(folder, 'game-text', 'ja.json'), 'utf8'))['a/b'], undefined);
    const took = await call(t, `${base}/import/take`, { method: 'POST', body: { ...choice, keep: {} } });
    assert.deepEqual([took.status, took.body.languages[1].done, took.body.canUndo], [200, 1, 'import']);
    const exports = [{ format: 'json', to: 'i18n/{lang}.json', nested: false, missing: 'source' }];
    assert.equal((await call(t, `${base}/export/preview`, { method: 'POST', body: { exports: [{ ...exports[0], to: '../{lang}.json' }] } })).body.targets[0].problem, 'place_outside');
    await call(t, `${base}/settings`, { method: 'PUT', body: { exports } });
    for (const route of ['/import', '/import/plan', '/import/take', '/export', '/export/preview']) assert.equal((await call(t, `${base}${route}`, { method: 'POST', body: {}, headers: { 'LUDYN-Api-Revision': '1' } })).body.code, 'window_only', route);
    const out = await call(t, `${base}/export`, { method: 'POST', body: { overwrite: [] } });
    assert.equal(out.body.written.length, 3);
    assert.deepEqual(JSON.parse(readFileSync(path.join(folder, 'i18n', 'ja.json'), 'utf8')), { 'a/b': '始める' });

    // A folder that appears later (git, another project's copy) is followed as well.
    const second = t.makeFolder('second');
    const { body: other } = await call(t, '/projects', { method: 'POST', body: { name: 'second', folderPath: second } });
    mkdirSync(path.join(second, 'game-text'));
    writeFileSync(path.join(second, 'game-text', 'game-text.json'), readFileSync(path.join(folder, 'game-text', 'game-text.json')));
    assert.equal((await call(t, `/projects/${other.id}/game-text`)).body.source, 'zh-TW');
  } finally {
    await t.stop();
  }
});
