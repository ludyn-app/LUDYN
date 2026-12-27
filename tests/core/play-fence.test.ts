import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { afterEach, beforeEach, describe, test } from 'node:test';
import { openDatabase } from '../../src/core/db/database.ts';
import { classify, levelAt, mayUse, NOTHING_AROUND, sensitivePath, siteCovers, type PlaceKind } from '../../src/core/play/fence.ts';
import { isLocalHost } from '../../src/shared/play-places.ts';
import { PASS_WAIT_MS, WindowPasses } from '../../src/core/play/passes.ts';

// The play window's fence and window passes. Core only, no window.

describe('where the fence stands', () => {
  test('local is localhost, *.localhost, 127.0.0.0/8 and [::1]; a LAN address is not', () => {
    for (const host of ['localhost', 'game.localhost', '127.0.0.1', '127.8.9.10', '[::1]']) assert.equal(isLocalHost(host), true, host);
    for (const host of ['192.168.1.20', '10.0.0.5', '172.16.0.1', 'example.com', '127.0.0.1.example.com', '128.0.0.1']) assert.equal(isLocalHost(host), false, host);
  });

  test('only http, https, the pages of the project and about:blank; every other scheme is blocked', () => {
    assert.deepEqual(classify('http://localhost:5173/index.html', NOTHING_AROUND), { kind: 'local', origin: 'http://localhost:5173' });
    assert.deepEqual(classify('https://example.com/a?b=1', NOTHING_AROUND), { kind: 'external', origin: 'https://example.com' });
    assert.deepEqual(classify('http://192.168.1.20:8080/', NOTHING_AROUND), { kind: 'external', origin: 'http://192.168.1.20:8080' });
    assert.deepEqual(classify('about:blank', NOTHING_AROUND), { kind: 'blank', origin: 'about:blank' });
    for (const address of ['javascript:alert(1)', 'data:text/html,<p>x', 'chrome://settings', 'devtools://devtools/x', 'view-source:https://example.com', 'ludyn-ui://app/index.html', 'ftp://example.com/', 'not a url']) {
      assert.equal(classify(address, NOTHING_AROUND).kind, 'blocked', address);
    }
  });

  test('a page of the project counts only inside its folder, its real place resolved (a junction out does not count); file: never', () => {
    const dir = mkdtempSync(path.join(os.tmpdir(), 'ludyn-play-'));
    try {
      const project = path.join(dir, 'game');
      const outside = path.join(dir, 'elsewhere');
      mkdirSync(project);
      mkdirSync(outside);
      writeFileSync(path.join(project, 'index.html'), '<p>game</p>');
      writeFileSync(path.join(outside, 'secret.html'), '<p>no</p>');
      symlinkSync(outside, path.join(project, 'linked'), 'junction');
      const around = { folders: [{ place: 'prj_a', folder: project }], ownPorts: [50_123] };
      const page = (rest: string) => classify(`ludyn-play://prj_a/${rest}`, around);
      assert.equal(page('index.html').kind, 'project-file');
      assert.equal(page('').kind, 'project-file', 'the folder is its index.html');
      assert.deepEqual(page('linked/secret.html'), { kind: 'blocked', reason: 'file_outside' }, 'through a junction');
      assert.deepEqual(classify('ludyn-play://prj_b/index.html', around), { kind: 'blocked', reason: 'file_outside' }, 'another project');
      assert.deepEqual(classify(pathToFileURL(path.join(project, 'index.html')).href, around), { kind: 'blocked', reason: 'scheme' }, 'file: is not opened as it is');
      for (const address of ['http://127.0.0.1:50123/', 'http://localhost:50123/x', 'http://game.example:50123/']) assert.deepEqual(classify(address, around), { kind: 'blocked', reason: 'own_service' }, address);
      assert.equal(classify('http://127.0.0.1:50124/', around).kind, 'local');
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test('a site covers its own origin; *.domain covers sub-domains only, same scheme and port', () => {
    assert.equal(siteCovers('https://example.com', 'https://example.com'), true);
    assert.equal(siteCovers('https://example.com', 'https://sub.example.com'), false, 'no wildcard, no sub-domain');
    assert.equal(siteCovers('https://*.example.com', 'https://sub.example.com'), true);
    assert.equal(siteCovers('https://*.example.com', 'https://a.b.example.com'), true);
    assert.equal(siteCovers('https://*.example.com', 'http://sub.example.com'), false, 'another scheme');
    assert.equal(siteCovers('https://*.example.com', 'https://sub.example.com:8443'), false, 'another port');
    assert.equal(siteCovers('https://*.example.com', 'https://notexample.com'), false);
  });
});

describe('levels', () => {
  const local = classify('http://localhost:5173/', NOTHING_AROUND);
  const external = classify('https://example.com/', NOTHING_AROUND);
  const none = { allowed: [], localByDefault: null, passes: [] };

  test('local addresses: on by default at "operate"; "script" only when the boss lists it', () => {
    assert.deepEqual(levelAt({ ...none, place: local, localByDefault: 'operate' }), { level: 'operate' });
    assert.deepEqual(mayUse('play_script', { ...none, place: local, localByDefault: 'operate' }), { ok: false, reason: 'level_too_low' });
    assert.deepEqual(mayUse('play_script', { ...none, place: local, localByDefault: 'operate', allowed: [{ origin: 'http://localhost:5173', level: 'script' }] }), { ok: true });
    assert.deepEqual(mayUse('play_open', { ...none, place: local }), { ok: false, reason: 'pass_needed' }, 'default turned off, not listed');
  });

  test("the project's own pages take scripts by default, whatever lower level is listed; not when the default is turned off", () => {
    const own: PlaceKind = { kind: 'project-file', origin: 'file:project', file: 'C:\\game\\index.html' };
    assert.deepEqual(mayUse('play_script', { ...none, place: own, localByDefault: 'operate' }), { ok: true });
    assert.deepEqual(mayUse('play_script', { ...none, place: own, localByDefault: 'operate', allowed: [{ origin: 'file:project', level: 'view' }] }), { ok: true });
    assert.deepEqual(mayUse('play_script', { ...none, place: own }), { ok: false, reason: 'pass_needed' });
  });

  test('with the play window put away an outside site is blocked, pass or no pass; local addresses are as before', () => {
    const away = { ...NOTHING_AROUND, noOutside: true };
    const outside = classify('https://example.com/', away);
    assert.deepEqual(outside, { kind: 'blocked', reason: 'no_outside' });
    assert.deepEqual(mayUse('play_open', { ...none, place: outside, passes: [{ sites: ['https://example.com'], level: 'operate' }] }), { ok: false, reason: 'blocked' });
    assert.deepEqual(classify('http://localhost:5173/', away), classify('http://localhost:5173/', NOTHING_AROUND));
  });

  test('external sites: nothing without a pass; a pass never gives more than "operate"', () => {
    assert.deepEqual(mayUse('play_open', { ...none, place: external }), { ok: false, reason: 'pass_needed' });
    assert.deepEqual(mayUse('play_open', { ...none, place: external, localByDefault: 'operate' }), { ok: false, reason: 'pass_needed' }, 'the local default does not reach outside');
    assert.deepEqual(mayUse('play_read', { ...none, place: external, passes: [{ sites: ['https://example.com'], level: 'view' }] }), { ok: true });
    assert.deepEqual(mayUse('play_click', { ...none, place: external, passes: [{ sites: ['https://example.com'], level: 'view' }] }), { ok: false, reason: 'level_too_low' });
    assert.deepEqual(mayUse('play_click', { ...none, place: external, passes: [{ sites: ['https://example.com'], level: 'operate' }] }), { ok: true });
    assert.deepEqual(mayUse('play_script', { ...none, place: external, passes: [{ sites: ['https://example.com'], level: 'script' }] }), { ok: false, reason: 'level_too_low' }, 'no scripts outside');
    assert.deepEqual(mayUse('play_open', { ...none, place: external, passes: [{ sites: ['https://other.com'], level: 'operate' }] }), { ok: false, reason: 'pass_needed' }, 'a pass for another site');
  });

  test('blocked places stay blocked whatever is granted', () => {
    assert.deepEqual(mayUse('play_open', { place: classify('javascript:alert(1)', NOTHING_AROUND), allowed: [], localByDefault: 'script', passes: [{ sites: ['https://example.com'], level: 'operate' }] }), { ok: false, reason: 'blocked' });
  });
});

describe('window passes', () => {
  let dir: string;
  let db: ReturnType<typeof openDatabase>;
  let now: number;
  let passes: WindowPasses;
  beforeEach(() => {
    dir = mkdtempSync(path.join(os.tmpdir(), 'ludyn-passes-'));
    db = openDatabase(path.join(dir, 'studio.sqlite'));
    const at = '2026-11-28T00:00:00.000Z';
    db.prepare('INSERT INTO workspace (singleton, updated_at) VALUES (1, ?) ON CONFLICT DO NOTHING').run(at);
    db.prepare('INSERT INTO projects (id, name, folder_path, folder_key, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)').run('prj_a', 'game', 'C:\\game', 'c:\\game', at, at);
    now = Date.parse('2026-11-28T08:00:00.000Z');
    passes = new WindowPasses(db, () => now);
  });
  afterEach(() => {
    db.close();
    rmSync(dir, { recursive: true, force: true });
  });
  const ask = (level: 'view' | 'operate' | 'script' = 'operate', questId: string | null = 'qst_1') => passes.ask({ projectId: 'prj_a', memberId: 'm_1', questId, sites: ['https://example.com'], level });

  test('asked, then granted by the user: it counts for the fence; the level can only go down; "script" is asked as "operate"', () => {
    assert.equal(ask('script').levelAsked, 'operate');
    const pass = ask('view');
    assert.deepEqual(passes.grantedFor('m_1'), [], 'waiting does not count');
    assert.equal(passes.grant(pass.id, { level: 'operate' }).levelGranted, 'view', 'cannot be raised');
    assert.deepEqual(passes.grantedFor('m_1'), [{ sites: ['https://example.com'], level: 'view' }]);
  });

  test('only external origins can be asked for; local ones go by the allowed list', () => {
    assert.throws(() => passes.ask({ projectId: 'prj_a', memberId: 'm_1', questId: null, sites: ['http://localhost:5173'], level: 'view' }), /local address/);
    assert.throws(() => passes.ask({ projectId: 'prj_a', memberId: 'm_1', questId: null, sites: ['https://example.com/path'], level: 'view' }), /not an origin/);
    assert.equal(passes.ask({ projectId: 'prj_a', memberId: 'm_1', questId: null, sites: ['https://*.example.com'], level: 'view' }).state, 'waiting');
  });

  test('unanswered for 10 minutes counts as refused; 30 minutes and 2 hours run out; the default lasts until the quest ends', () => {
    const late = ask();
    now += PASS_WAIT_MS - 1;
    assert.equal(passes.get(late.id).state, 'waiting');
    now += 1;
    assert.deepEqual([passes.get(late.id).state, passes.get(late.id).endedWhy], ['refused', 'no_answer']);
    const short = passes.grant(ask().id, { expires: '30m' });
    const untilEnd = passes.grant(ask('view', 'qst_2').id);
    now += 30 * 60_000;
    assert.equal(passes.get(short.id).state, 'expired');
    assert.equal(passes.get(untilEnd.id).state, 'granted', 'no time limit');
    assert.equal(passes.endWithQuest('qst_2'), 1);
    assert.deepEqual([passes.get(untilEnd.id).state, passes.get(untilEnd.id).endedWhy], ['revoked', 'quest_end']);
  });

  test('停手 takes back every pass of the quest and refuses the waiting ones; another quest\'s pass stays', () => {
    const granted = passes.grant(ask().id);
    const waiting = ask();
    const other = passes.grant(ask('view', 'qst_other').id);
    assert.equal(passes.revokeOnStop('m_1', 'qst_1'), 2);
    assert.deepEqual([passes.get(granted.id).state, passes.get(granted.id).endedWhy], ['revoked', 'stop']);
    assert.deepEqual([passes.get(waiting.id).state, passes.get(waiting.id).endedWhy], ['refused', 'stop']);
    assert.equal(passes.get(other.id).state, 'granted');
  });

  test('a pass is answered once; only a granted one can be taken back', () => {
    const pass = ask();
    passes.refuse(pass.id);
    assert.throws(() => passes.grant(pass.id), /already refused/);
    assert.throws(() => passes.revoke(pass.id), /Only a granted/);
  });

  test('the allowed list takes local addresses and the project folder only (no standing external sites)', () => {
    passes.allow('prj_a', { origin: 'http://localhost:5173', level: 'script' });
    passes.allow('prj_a', { origin: 'file:project', level: 'operate' });
    assert.throws(() => passes.allow('prj_a', { origin: 'https://example.com', level: 'view' }), /Only local addresses/);
    assert.throws(() => passes.allow('prj_a', { origin: 'http://192.168.1.20:8080', level: 'view' }), /Only local addresses/, 'a LAN address is not local');
    assert.deepEqual(passes.allowed('prj_a').map((entry) => [entry.origin, entry.level]), [['http://localhost:5173', 'script'], ['file:project', 'operate']]);
    passes.disallow('prj_a', 'http://localhost:5173');
    assert.deepEqual(passes.allowed('prj_a').map((entry) => entry.origin), ['file:project']);
  });
});

describe('payment and account pages by address (widened on the the safe side is heavier)', () => {
  test('the path, as before: decoded, any case; the query string does not count', () => {
    assert.equal(sensitivePath('https://shop.example/Account/profile'), true);
    assert.equal(sensitivePath('https://shop.example/%E7%B5%90%E5%B8%B3'), true);
    assert.equal(sensitivePath('https://shop.example/game?next=/checkout&page=billing'), false, 'query string');
    assert.equal(sensitivePath('not a url'), false);
  });

  test('the path after "#" (a page that routes there), up to a "?" in it; other fragments do not count', () => {
    assert.equal(sensitivePath('http://localhost:5173/#/checkout'), true);
    assert.equal(sensitivePath('http://localhost:5173/index.html#/user/Password-Reset'), true);
    assert.equal(sensitivePath('http://localhost:5173/#/%E5%AF%86%E7%A2%BC'), true, 'escaped Chinese after #');
    assert.equal(sensitivePath('http://localhost:5173/#/game?next=checkout'), false, 'a query inside the fragment');
    assert.equal(sensitivePath('http://localhost:5173/#top'), false);
  });

  test('the first label of the host name; not the second or later ones; not a host with no dots', () => {
    for (const address of ['https://pay.example.com/', 'https://payments.example.com/x', 'https://PayPal.example/', 'https://checkout.example.com/', 'https://my-account.example.com/', 'https://設定.example.tw/'])
      assert.equal(sensitivePath(address), true, address);
    for (const address of ['https://shop.checkout-example.com/', 'https://shop.example.pay/', 'https://game.paystation.example/', 'https://repay.example.com/', 'http://localhost:5173/', 'http://127.0.0.1:8080/'])
      assert.equal(sensitivePath(address), false, address);
  });

  test('the simplified Chinese words count like the traditional ones, in the path, after "#" and in the host name', () => {
    for (const word of ['结账', '结帐', '账单', '帐单', '账号', '帐号', '账户', '帐户', '设置', '设定', '密码', '订阅']) {
      assert.equal(sensitivePath(`https://shop.example/${encodeURIComponent(word)}`), true, `path ${word}`);
      assert.equal(sensitivePath(`http://localhost:5173/#/${word}`), true, `after # ${word}`);
    }
    assert.equal(sensitivePath('https://设置.example.cn/'), true, 'host name');
    assert.equal(sensitivePath('https://shop.example/?q=密码'), false, 'query string');
  });
});
