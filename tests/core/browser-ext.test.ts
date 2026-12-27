import assert from 'node:assert/strict';
import { createHash, createHmac, randomBytes } from 'node:crypto';
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import os from 'node:os';
import path from 'node:path';
import vm from 'node:vm';
import { afterEach, beforeEach, describe, test } from 'node:test';
import { openDatabase } from '../../src/core/db/database.ts';
import { ART_FOLDER, ArtReferences } from '../../src/core/art/art.ts';
import { BrowserPairings } from '../../src/core/browser-ext/pairings.ts';
import { createBrowserGate, type BrowserGate } from '../../src/core/browser-ext/gate.ts';
import { addFromBrowser } from '../../src/core/browser-ext/routes.ts';
import { BROWSER_EXT_ID, BROWSER_EXT_ORIGIN, BROWSER_GATE_PORT, PAIR_CODE_ALPHABET, gateLanguage, normalizeCode, type GateBrowser, type GateLanguage } from '../../src/shared/browser-ext.ts';
import { pngBytes } from '../fixtures/picture.mjs';

// Art references, fourth version, part three: the browser extension's local entrance. Every request here goes over
// real HTTP to the entrance on 127.0.0.1.

const root = path.resolve(import.meta.dirname, '../..');
let dir: string;
let project: string;
let db: ReturnType<typeof openDatabase>;
let art: ArtReferences;
let pairings: BrowserPairings;
let gate: BrowserGate;
let port: number;
let language: GateLanguage;
let openProjects: string[];
let added: Array<{ boardId: string; browser: GateBrowser; board: string; linkOnly: boolean }>;
let now = 0;
const clock = () => new Date(2026, 11, 13, 15, 0, 0).getTime() + now;

interface Reply {
  status: number;
  headers: http.IncomingHttpHeaders;
  body: Record<string, unknown> | null;
}

/** One request to the entrance. Host and Origin are the extension's unless the test says otherwise. */
function ask(input: { method?: string; path: string; key?: string; body?: unknown; raw?: string; host?: string | null; origin?: string | null; headers?: Record<string, string> }): Promise<Reply> {
  return new Promise((resolve, reject) => {
    const payload = input.raw ?? (input.body === undefined ? undefined : JSON.stringify(input.body));
    const headers: Record<string, string> = { ...(input.headers ?? {}) };
    headers['Host'] = input.host === undefined ? `127.0.0.1:${port}` : (input.host ?? '');
    if (input.origin !== null) headers['Origin'] = input.origin ?? BROWSER_EXT_ORIGIN;
    if (input.key) headers['Authorization'] = `Bearer ${input.key}`;
    if (payload !== undefined) {
      headers['Content-Type'] = 'application/json';
      headers['Content-Length'] = String(Buffer.byteLength(payload));
    }
    const request = http.request({ host: '127.0.0.1', port, path: input.path, method: input.method ?? 'POST', headers, setHost: false }, (response) => {
      const chunks: Buffer[] = [];
      response.on('data', (chunk: Buffer) => chunks.push(chunk));
      response.on('end', () => {
        const text = Buffer.concat(chunks).toString('utf8');
        resolve({ status: response.statusCode ?? 0, headers: response.headers, body: text ? (JSON.parse(text) as Record<string, unknown>) : null });
      });
    });
    request.on('error', reject);
    if (payload !== undefined) request.write(payload);
    request.end();
  });
}

async function paired(browser: GateBrowser = 'Chrome'): Promise<string> {
  const { code } = pairings.openCode();
  const reply = await ask({ path: '/v1/pair', body: { code, browser } });
  assert.equal(reply.status, 200, JSON.stringify(reply.body));
  return reply.body!['key'] as string;
}

const picture = (extra: Record<string, unknown> = {}) => ({
  kind: 'picture',
  page: 'https://www.example.org/works/7',
  picture: 'https://www.example.org/img/village.png',
  title: '村莊夜景 | Example',
  take: '屋頂的顏色',
  robots: [],
  tdmReserved: false,
  image: { type: 'image/png', data: pngBytes(48, 32).toString('base64') },
  ...extra,
});

beforeEach(async () => {
  now = 0;
  language = 'zh-TW';
  added = [];
  dir = mkdtempSync(path.join(os.tmpdir(), 'ludyn-ext-'));
  project = path.join(dir, 'game');
  mkdirSync(project);
  db = openDatabase(path.join(dir, 'studio.sqlite'));
  const at = '2026-12-13T00:00:00.000Z';
  db.prepare('INSERT INTO workspace (singleton, updated_at) VALUES (1, ?) ON CONFLICT DO NOTHING').run(at);
  db.prepare('INSERT INTO projects (id, name, folder_path, folder_key, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)').run('prj_a', 'game', project, 'k', at, at);
  art = new ArtReferences(db, { projectFolder: (id) => (id === 'prj_a' ? project : undefined), clock });
  pairings = new BrowserPairings(db, { clock });
  openProjects = ['prj_a'];
  gate = createBrowserGate({
    port: 0,
    pairings,
    language: () => language,
    add: (input, browser) => addFromBrowser({ art, openProjectIds: () => openProjects, added: (info) => added.push(info) }, input, browser),
  });
  port = await gate.listen();
});
afterEach(async () => {
  await gate.close();
  db.close();
  rmSync(dir, { recursive: true, force: true });
});

describe('pairing', () => {
  test('without a pairing, and after the pairing is cancelled, nothing is taken', async () => {
    const board = art.createBoard('prj_a', '角色');
    const before = art.view(board.id).refs.length;
    const none = await ask({ path: '/v1/add', body: picture() });
    assert.deepEqual([none.status, none.body], [401, { code: 'pair_first' }]);
    const made = await ask({ path: '/v1/add', key: 'a-key-that-was-never-given', body: picture() });
    assert.deepEqual([made.status, made.body], [401, { code: 'pair_first' }]);
    const key = await paired();
    const ok = await ask({ path: '/v1/add', key, body: picture() });
    assert.deepEqual([ok.status, ok.body], [200, { board: '角色', lang: 'zh-TW' }]);
    pairings.unpair(pairings.list()[0]!.id);
    now += 5000;
    const after = await ask({ path: '/v1/add', key, body: picture() });
    assert.deepEqual([after.status, after.body], [401, { code: 'pair_cancelled' }], 'the cancelled key is told so, with no language');
    assert.equal(art.view(board.id).refs.length, before + 1, 'only the one sent while paired');
  });

  test('a code works once, within 10 minutes, only while the dialog is open; 5 wrong tries end it; case, dash and spaces do not matter', async () => {
    const first = pairings.openCode();
    assert.equal(first.code.length, 8);
    assert.ok([...first.code].every((one) => PAIR_CODE_ALPHABET.includes(one)) && !/[0O1IL]/.test(first.code));
    const typed = ` ${first.code.slice(0, 4).toLowerCase()}-${first.code.slice(4)} `;
    assert.equal(normalizeCode(typed), first.code);
    const one = await ask({ path: '/v1/pair', body: { code: typed, browser: 'Edge' } });
    assert.equal(one.status, 200);
    assert.deepEqual(Object.keys(one.body!).sort(), ['key', 'lang', 'pairing']);
    assert.equal(one.body!['pairing'], pairings.list()[0]!.id, 'the public ID of this pairing');
    assert.equal(pairings.list()[0]!.browser, 'Edge');
    const again = await ask({ path: '/v1/pair', body: { code: first.code, browser: 'Chrome' } });
    assert.deepEqual([again.status, again.body], [403, { code: 'bad_code' }], 'once only');

    const late = pairings.openCode();
    now += 10 * 60_000;
    assert.equal((await ask({ path: '/v1/pair', body: { code: late.code } })).status, 403, 'expired');

    const closed = pairings.openCode();
    pairings.closeCode();
    assert.equal((await ask({ path: '/v1/pair', body: { code: closed.code } })).status, 403, 'the dialog closed');

    const tried = pairings.openCode();
    for (let i = 0; i < 5; i++) await ask({ path: '/v1/pair', body: { code: 'WRONGWRG' } });
    assert.equal((await ask({ path: '/v1/pair', body: { code: tried.code } })).status, 403, 'five wrong tries end it');

    const newer = pairings.openCode();
    const older = pairings.openCode();
    assert.equal((await ask({ path: '/v1/pair', body: { code: newer.code } })).status, 403, 'a new code ends the one before');
    assert.equal((await ask({ path: '/v1/pair', body: { code: older.code } })).status, 200);
  });

  test('only a hash of the key is kept, never the key', async () => {
    const key = await paired();
    const rows = db.prepare('SELECT * FROM browser_pairings').all() as Array<Record<string, unknown>>;
    assert.equal(rows.length, 1);
    assert.ok(!JSON.stringify(rows).includes(key));
    assert.equal(rows[0]!['key_hash'], createHash('sha256').update(key).digest('hex'));
  });
});

describe('the entrance does two things only', () => {
  test('reading data or telling a member to do something is refused, the same "unsupported" for each', async () => {
    const key = await paired();
    const asks = [
      { method: 'GET', path: '/v1/boards' },
      { method: 'GET', path: '/projects' },
      { method: 'POST', path: '/members/mbr_1/tools/play_open', body: { url: 'https://example.org' } },
      { method: 'POST', path: '/v1/members/mbr_1/say', body: { text: '去做這件事' } },
      { method: 'PUT', path: '/settings', body: { 'language.interface': 'en' } },
      { method: 'GET', path: '/v1/add' },
      { method: 'POST', path: '/v1/add/../../projects', body: {} },
    ];
    for (const one of asks) {
      const reply = await ask({ ...one, key });
      assert.deepEqual([reply.status, reply.body], [404, { code: 'unsupported' }], `${one.method} ${one.path}`);
    }
  });

  test('without a pairing every request gets the same answer: no endpoint names the app, its version or an install id', async () => {
    const answers = new Set<string>();
    for (const one of [
      { method: 'GET', path: '/' },
      { method: 'GET', path: '/health' },
      { method: 'GET', path: '/v1/version' },
      { method: 'GET', path: '/v1/whoami' },
      { method: 'POST', path: '/v1/add', body: picture() },
      { method: 'POST', path: '/members/mbr_1/tools/play_open', body: {} },
    ]) {
      const reply = await ask(one);
      answers.add(JSON.stringify([reply.status, reply.body]));
      assert.ok(!JSON.stringify(reply.body).match(/LUDYN|version|zh-TW|"en"/i));
    }
    assert.deepEqual([...answers], [JSON.stringify([401, { code: 'pair_first' }])]);
  });

  test('a success says only the board name and the language, which is only zh-TW or en ("system" turned into one of them)', async () => {
    art.createBoard('prj_a', '角色');
    const key = await paired();
    language = 'en';
    const reply = await ask({ path: '/v1/add', key, body: picture() });
    assert.deepEqual(reply.body, { board: '角色', lang: 'en' });
    assert.equal(gateLanguage('system', 'zh-Hant-TW'), 'zh-TW');
    assert.equal(gateLanguage('system', 'ja-JP'), 'en');
    assert.equal(gateLanguage('zh-TW', 'en-US'), 'zh-TW');
    assert.equal(gateLanguage('fr', 'fr-FR'), 'en');
  });
});

describe('who may ask', () => {
  test('a wrong Origin is refused, and its pairing tries do not use up the code', async () => {
    const { code } = pairings.openCode();
    for (const origin of ['https://evil.example', 'chrome-extension://abcdefghijklmnopabcdefghijklmnop', `${BROWSER_EXT_ORIGIN}/`, 'null', null]) {
      for (let i = 0; i < 6; i++) {
        const reply = await ask({ path: '/v1/pair', body: { code: 'WRONGWRG' }, origin });
        assert.deepEqual([reply.status, reply.body], [403, { code: 'refused' }], String(origin));
        assert.equal(reply.headers['access-control-allow-origin'], undefined, 'no CORS answer to anyone else');
      }
    }
    assert.equal((await ask({ path: '/v1/pair', body: { code } })).status, 200, 'the right code still works');
    assert.equal(pairings.list().length, 1);
  });

  test('a wrong Host is refused (DNS rebinding), even with a good key', async () => {
    const key = await paired();
    for (const host of ['localhost:' + port, `127.0.0.1:${port + 1}`, 'evil.example', `127.0.0.1.evil.example:${port}`, '127.0.0.1', '']) {
      const reply = await ask({ path: '/v1/add', key, body: picture(), host });
      assert.deepEqual([reply.status, reply.body], [403, { code: 'refused' }], host);
    }
  });

  test('CORS answers only the extension\'s exact origin and never allows private network access', async () => {
    const key = await paired();
    const preflight = await ask({ method: 'OPTIONS', path: '/v1/add', headers: { 'Access-Control-Request-Method': 'POST', 'Access-Control-Request-Headers': 'authorization,content-type', 'Access-Control-Request-Private-Network': 'true' } });
    assert.equal(preflight.status, 204);
    assert.equal(preflight.headers['access-control-allow-origin'], BROWSER_EXT_ORIGIN);
    assert.equal(preflight.headers['access-control-allow-private-network'], undefined);
    const reply = await ask({ path: '/v1/add', key, body: picture({ kind: 'link', image: null }) });
    assert.equal(reply.headers['access-control-allow-origin'], BROWSER_EXT_ORIGIN);
    assert.equal(reply.headers['access-control-allow-private-network'], undefined);
    assert.notEqual(reply.headers['access-control-allow-origin'], '*');
  });

  test('the key is checked before the body is read: an unpaired request is answered while its body never ends', async () => {
    const reply = await new Promise<{ status: number; body: string }>((resolve, reject) => {
      const request = http.request({ host: '127.0.0.1', port, path: '/v1/add', method: 'POST', setHost: false, headers: { Host: `127.0.0.1:${port}`, Origin: BROWSER_EXT_ORIGIN, 'Content-Type': 'application/json', 'Content-Length': String(20 * 1024 * 1024) } }, (response) => {
        let text = '';
        response.on('data', (chunk: Buffer) => (text += chunk.toString('utf8')));
        response.on('end', () => resolve({ status: response.statusCode ?? 0, body: text }));
      });
      request.on('error', reject);
      request.write('{"kind":"picture","image":{"data":"'); // and nothing more: the rest never comes
    });
    assert.deepEqual([reply.status, JSON.parse(reply.body)], [401, { code: 'pair_first' }]);
  });
});

describe('limits and fields as data', () => {
  test('one a second and 30 a minute; a body over 28 MB is refused before it is read; only http(s) addresses', async () => {
    art.createBoard('prj_a', '角色');
    const key = await paired();
    assert.equal((await ask({ path: '/v1/add', key, body: picture() })).status, 200);
    assert.deepEqual((await ask({ path: '/v1/add', key, body: picture() })).body, { code: 'too_fast' });
    for (let i = 0; i < 29; i++) {
      now += 1000;
      assert.equal((await ask({ path: '/v1/add', key, body: picture({ kind: 'link', image: null }) })).status, 200, `add ${i + 2}`);
    }
    now += 1000;
    assert.deepEqual((await ask({ path: '/v1/add', key, body: picture() })).body, { code: 'too_fast' }, 'the 31st in a minute');
    now += 61_000;
    assert.deepEqual((await ask({ path: '/v1/add', key, raw: 'not json' })).body, { code: 'invalid' });
    now += 2000;
    for (const page of ['javascript:alert(1)', 'file:///C:/Windows/win.ini', 'ftp://example.org/a', `https://example.org/${'a'.repeat(2048)}`]) {
      now += 2000;
      assert.deepEqual((await ask({ path: '/v1/add', key, body: picture({ page }) })).body, { code: 'invalid' }, page.slice(0, 30));
    }
    now += 2000;
    assert.deepEqual((await ask({ path: '/v1/add', key, body: picture({ take: '字'.repeat(501) }) })).body, { code: 'invalid' });
  });

  test('a declared body over 28 MB is refused as too big without reading it', async () => {
    art.createBoard('prj_a', '角色');
    const key = await paired();
    const reply = await new Promise<number>((resolve, reject) => {
      const request = http.request({ host: '127.0.0.1', port, path: '/v1/add', method: 'POST', setHost: false, headers: { Host: `127.0.0.1:${port}`, Origin: BROWSER_EXT_ORIGIN, Authorization: `Bearer ${key}`, 'Content-Type': 'application/json', 'Content-Length': String(29 * 1024 * 1024) } }, (response) => {
        response.resume();
        resolve(response.statusCode ?? 0);
      });
      request.on('error', reject);
      request.write('{');
    });
    assert.equal(reply, 413);
  });

  test('a picture is checked like a pasted one: not a picture, or over the limits, is refused and nothing is written', async () => {
    const board = art.createBoard('prj_a', '角色');
    const key = await paired();
    const bad = await ask({ path: '/v1/add', key, body: picture({ image: { type: 'image/png', data: Buffer.from('not a picture at all').toString('base64') } }) });
    assert.deepEqual(bad.body, { code: 'unreadable' });
    now += 2000;
    const svg = await ask({ path: '/v1/add', key, body: picture({ image: { type: 'image/svg+xml', data: Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"/>').toString('base64') } }) });
    assert.deepEqual(svg.body, { code: 'unreadable' });
    assert.equal(art.view(board.id).refs.length, 0);
  });

  test('a picture is taken unchecked until LUDYN\'s window decodes it; refused, it goes and its file is deleted', async () => {
    const board = art.createBoard('prj_a', '角色');
    const key = await paired();
    assert.deepEqual((await ask({ path: '/v1/add', key, body: picture({ picture: 'https://example.org/a.png' }) })).body, { board: '角色', lang: 'zh-TW' });
    now += 2000;
    assert.deepEqual((await ask({ path: '/v1/add', key, body: picture({ picture: 'https://example.org/b.png' }) })).body, { board: '角色', lang: 'zh-TW' });
    now += 2000;
    assert.deepEqual((await ask({ path: '/v1/add', key, body: picture({ kind: 'link', image: null }) })).body, { board: '角色', lang: 'zh-TW' });
    // Both pictures wait for the window (with no window open they wait for the art page); a link needs no decoding.
    const waiting = art.uncheckedPictures('prj_a');
    assert.deepEqual(waiting.map((one) => [one.boardId, one.file]), [[board.id, 'a.png'], [board.id, 'b.png']]);
    // The window found the first within the limits.
    art.checkedPicture(waiting[0]!.id);
    assert.deepEqual(art.uncheckedPictures('prj_a').map((one) => one.file), ['b.png']);
    // The second did not decode, or decoded past the limits: it is taken off and its file deleted; nothing to undo.
    art.refusePicture(waiting[1]!.id);
    assert.deepEqual(art.uncheckedPictures('prj_a'), []);
    assert.deepEqual(art.view(board.id).refs.map((one) => one.file).sort(), [null, 'a.png'].sort());
    assert.deepEqual(readdirSync(path.join(project, ART_FOLDER)).filter((name) => name.endsWith('.png')), ['a.png']);
    // One already checked cannot be refused afterwards.
    assert.throws(() => art.refusePicture(waiting[0]!.id), /already_checked|Only a picture not yet checked/);
  });

  test('what came in lands as a reference: page first, the picture address apart, title, what to take, browser; titles over 300 cut with …', async () => {
    const board = art.createBoard('prj_a', '角色');
    const key = await paired('Edge');
    await ask({ path: '/v1/add', key, body: picture({ title: `<b>標題</b> ${'長'.repeat(400)}` }) });
    const ref = art.view(board.id).refs[0]!;
    assert.equal(ref.kind, 'image');
    assert.equal(ref.url, 'https://www.example.org/works/7');
    assert.equal(ref.pictureUrl, 'https://www.example.org/img/village.png');
    assert.equal(ref.take, '屋頂的顏色');
    assert.equal(ref.via, 'browser');
    assert.equal(ref.viaBrowser, 'Edge');
    assert.equal(ref.directionId, null, 'Not grouped');
    assert.ok(ref.pageTitle.startsWith('<b>標題</b>'), 'kept as text');
    assert.equal(ref.pageTitle.length, 301);
    assert.ok(ref.pageTitle.endsWith('…'));
    assert.ok(readdirSync(path.join(project, ART_FOLDER)).includes('village.png'));
    assert.deepEqual(added.map((one) => [one.board, one.browser, one.linkOnly]), [['角色', 'Edge', false]]);
  });

  test('the page saying no AI use is kept from what it carried (robots noai, TDMRep) and the site defaults', async () => {
    const board = art.createBoard('prj_a', '角色');
    const key = await paired();
    await ask({ path: '/v1/add', key, body: picture({ robots: ['index, noimageai'] }) });
    now += 2000;
    await ask({ path: '/v1/add', key, body: picture({ kind: 'link', image: null, page: 'https://example.net/a', tdmReserved: true }) });
    now += 2000;
    await ask({ path: '/v1/add', key, body: picture({ kind: 'link', image: null, page: 'https://example.net/b' }) });
    const refs = art.view(board.id).refs;
    assert.deepEqual(refs.map((one) => one.noAiPage), [true, true, false]);
  });
});

describe('a picture the extension could not read', () => {
  test('is kept as a link only with both addresses, and LUDYN sends no request at all', async () => {
    const board = art.createBoard('prj_a', '角色');
    const key = await paired();
    // A host standing for the picture's site: any request LUDYN made to the addresses would arrive here.
    const hits: string[] = [];
    const site = http.createServer((request, response) => {
      hits.push(request.url ?? '');
      response.end();
    });
    await new Promise<void>((resolve) => site.listen(0, '127.0.0.1', () => resolve()));
    const sitePort = (site.address() as AddressInfo).port;
    const realFetch = globalThis.fetch;
    let fetched = 0;
    globalThis.fetch = (async (...args: Parameters<typeof fetch>) => {
      fetched += 1;
      return realFetch(...args);
    }) as typeof fetch;
    try {
      const reply = await ask({ path: '/v1/add', key, body: picture({ image: null, page: `http://127.0.0.1:${sitePort}/page`, picture: `http://127.0.0.1:${sitePort}/picture.png` }) });
      assert.deepEqual(reply.body, { board: '角色', lang: 'zh-TW' });
      await new Promise((resolve) => setTimeout(resolve, 300));
    } finally {
      globalThis.fetch = realFetch;
      await new Promise((resolve) => site.close(() => resolve(undefined)));
    }
    assert.deepEqual(hits, [], 'nothing reached the picture\'s site');
    assert.equal(fetched, 0);
    const ref = art.view(board.id).refs[0]!;
    assert.equal(ref.kind, 'link');
    assert.equal(ref.file, null);
    assert.equal(ref.url, `http://127.0.0.1:${sitePort}/page`);
    assert.equal(ref.pictureUrl, `http://127.0.0.1:${sitePort}/picture.png`);
    assert.equal(added[0]!.linkOnly, true);
  });
});

describe('where it lands (notes 2)', () => {
  test('the board used last if its project is open; else the first board of an open project; else no project', async () => {
    const first = art.createBoard('prj_a', '場景');
    const second = art.createBoard('prj_a', '角色');
    const key = await paired();
    art.opened(first.id);
    assert.deepEqual((await ask({ path: '/v1/add', key, body: picture({ kind: 'link', image: null }) })).body, { board: '場景', lang: 'zh-TW' });
    art.addLink(second.id, 'https://example.org/x');
    now += 2000;
    assert.deepEqual((await ask({ path: '/v1/add', key, body: picture({ kind: 'link', image: null }) })).body, { board: '角色', lang: 'zh-TW' }, 'adding counts as using');
    art.deleteBoard(second.id);
    now += 2000;
    assert.deepEqual((await ask({ path: '/v1/add', key, body: picture({ kind: 'link', image: null }) })).body, { board: '場景', lang: 'zh-TW' }, 'a deleted board: the first one');
    openProjects = [];
    now += 2000;
    assert.deepEqual((await ask({ path: '/v1/add', key, body: picture({ kind: 'link', image: null }) })).body, { code: 'no_project' });
  });

  test('改放到… moves a reference to another board of the same project, out of its direction', () => {
    const one = art.createBoard('prj_a', '場景');
    const two = art.createBoard('prj_a', '角色');
    const ref = art.addLink(one.id, 'https://example.org/x');
    const moved = art.move(ref.id, two.id);
    assert.equal(moved.boardId, two.id);
    assert.equal(art.view(one.id).refs.length, 0);
    assert.equal(art.view(two.id).refs.length, 1);
  });
});

/** One request as an impostor on the port saw it. */
interface Seen {
  method: string;
  url: string;
  headers: http.IncomingHttpHeaders;
  body: string;
}

/**
 * The extension's own shared.js (resources/browser-extension), run as it is, with the browser's crypto. Its fetch adds
 * the extension's Origin, as Chrome does; every request it makes is kept.
 */
function extension(): { proveLudyn(key: string, pairing: string, gate: string): Promise<string>; sendToLudyn(route: string, key: string, pairing: string, body: unknown, gate: string): Promise<{ who: string; response?: Response }>; made: Array<{ url: string; init: RequestInit }> } {
  const made: Array<{ url: string; init: RequestInit }> = [];
  const context = vm.createContext({
    crypto: globalThis.crypto,
    TextEncoder,
    btoa,
    URL,
    chrome: {},
    navigator: {},
    fetch: (url: string, init: RequestInit) => {
      made.push({ url, init });
      return fetch(url, { ...init, headers: { ...(init.headers as Record<string, string>), Origin: BROWSER_EXT_ORIGIN } });
    },
  });
  vm.runInContext(readFileSync(path.join(root, 'resources', 'browser-extension', 'shared.js'), 'utf8'), context);
  return Object.assign(context as unknown as ReturnType<typeof extension>, { made });
}

/** Something else on the port: answers every request with `answer` and keeps what it was sent. */
async function impostor(answer: (seen: Seen) => { status: number; body: string }): Promise<{ address: string; seen: Seen[]; close(): Promise<void> }> {
  const seen: Seen[] = [];
  const server = http.createServer((request, response) => {
    const chunks: Buffer[] = [];
    request.on('data', (chunk: Buffer) => chunks.push(chunk));
    request.on('end', () => {
      const one = { method: request.method ?? '', url: request.url ?? '', headers: request.headers, body: Buffer.concat(chunks).toString('utf8') };
      seen.push(one);
      const reply = answer(one);
      response.writeHead(reply.status, { 'Content-Type': 'application/json', 'Access-Control-Allow-Origin': '*' });
      response.end(reply.body);
    });
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  return { address: `http://127.0.0.1:${(server.address() as AddressInfo).port}`, seen, close: () => new Promise((resolve) => server.close(() => resolve())) };
}

async function pairedWithId(): Promise<{ key: string; pairing: string }> {
  const { code } = pairings.openCode();
  const reply = await ask({ path: '/v1/pair', body: { code, browser: 'Chrome' } });
  assert.equal(reply.status, 200);
  return { key: reply.body!['key'] as string, pairing: reply.body!['pairing'] as string };
}

describe('the extension asks LUDYN to prove itself before anything is sent', () => {
  test('LUDYN answers HMAC-SHA256(SHA-256(key), challenge); no key goes either way; then the picture is added as before', async () => {
    const board = art.createBoard('prj_a', '角色');
    const { key, pairing } = await pairedWithId();
    const ext = extension();
    assert.equal(await ext.proveLudyn(key, pairing, `http://127.0.0.1:${port}`), 'ludyn');
    const sent = await ext.sendToLudyn('/v1/add', key, pairing, picture(), `http://127.0.0.1:${port}`);
    assert.equal(sent.who, 'ludyn');
    assert.deepEqual([sent.response!.status, await sent.response!.json()], [200, { board: '角色', lang: 'zh-TW' }]);
    assert.equal(art.view(board.id).refs.length, 1, 'LUDYN works as before');
    // The challenges: no Authorization, only the public ID and a random value.
    const challenges = ext.made.filter((one) => one.url.endsWith('/v1/challenge'));
    assert.equal(challenges.length, 2);
    for (const one of challenges) {
      assert.equal((one.init.headers as Record<string, string>)['Authorization'], undefined);
      const body = JSON.parse(one.init.body as string) as Record<string, string>;
      assert.deepEqual(Object.keys(body).sort(), ['challenge', 'pairing']);
      assert.equal(body['pairing'], pairing);
      assert.match(body['challenge']!, /^[A-Za-z0-9_-]{43}$/);
      assert.ok(!(one.init.body as string).includes(key));
    }
    assert.notEqual(JSON.parse(challenges[0]!.init.body as string).challenge, JSON.parse(challenges[1]!.init.body as string).challenge, 'a new value each time');
    // LUDYN's answer: the proof only, made from the hash it keeps.
    const value = randomBytes(32).toString('base64url');
    const answer = await ask({ path: '/v1/challenge', body: { pairing, challenge: value } });
    const hash = createHash('sha256').update(key).digest();
    assert.deepEqual([answer.status, answer.body], [200, { proof: createHmac('sha256', hash).update(value).digest('hex') }]);
    assert.ok(!JSON.stringify(answer.body).includes(key) && !JSON.stringify(answer.body).includes(hash.toString('hex')));
    assert.equal(answer.headers['access-control-allow-origin'], BROWSER_EXT_ORIGIN);
  });

  test('an impostor on the port gets neither the key nor the content, whatever it answers', async () => {
    const { key, pairing } = await pairedWithId();
    // A proof the real LUDYN gave for another value: replaying it does not help.
    const old = randomBytes(32).toString('base64url');
    const replayed = (await ask({ path: '/v1/challenge', body: { pairing, challenge: old } })).body!['proof'] as string;
    const valueOf = (seen: Seen) => {
      try {
        return (JSON.parse(seen.body) as { challenge?: string }).challenge ?? '';
      } catch {
        return '';
      }
    };
    const answers: Record<string, (seen: Seen) => { status: number; body: string }> = {
      'a made-up proof': () => ({ status: 200, body: JSON.stringify({ proof: randomBytes(32).toString('hex') }) }),
      'SHA-256 of the value': (seen) => ({ status: 200, body: JSON.stringify({ proof: createHash('sha256').update(valueOf(seen)).digest('hex') }) }),
      'HMAC keyed with the public ID': (seen) => ({ status: 200, body: JSON.stringify({ proof: createHmac('sha256', pairing).update(valueOf(seen)).digest('hex') }) }),
      'a replayed proof': () => ({ status: 200, body: JSON.stringify({ proof: replayed }) }),
      'says it took it': () => ({ status: 200, body: JSON.stringify({ board: '角色', lang: 'zh-TW' }) }),
      'an error': () => ({ status: 500, body: 'oops' }),
    };
    for (const [name, answer] of Object.entries(answers)) {
      const fake = await impostor(answer);
      try {
        const ext = extension();
        const sent = await ext.sendToLudyn('/v1/add', key, pairing, picture(), fake.address);
        assert.deepEqual([sent.who, Object.keys(sent)], ['not_ludyn', ['who']], name); // another realm's object: compared by value
        assert.equal(await ext.proveLudyn(key, pairing, fake.address), 'not_ludyn', name);
        assert.equal(fake.seen.length, 2, `${name}: only the two challenges reached it`);
        for (const seen of fake.seen) {
          assert.equal(seen.url, '/v1/challenge', name);
          assert.equal(seen.headers.authorization, undefined, name);
          assert.ok(!seen.body.includes(key), `${name}: no key`);
          assert.ok(!seen.body.includes(picture().image.data.slice(0, 40)) && !seen.body.includes('village.png') && !seen.body.includes('屋頂'), `${name}: no content`);
          assert.deepEqual(Object.keys(JSON.parse(seen.body) as object).sort(), ['challenge', 'pairing'], name);
        }
      } finally {
        await fake.close();
      }
    }
  });

  test('nothing open on the port: not_open; a cancelled or unknown pairing says so; a malformed challenge is invalid; a web page is refused', async () => {
    const { key, pairing } = await pairedWithId();
    const closed = await impostor(() => ({ status: 200, body: '{}' }));
    await closed.close();
    assert.equal(await extension().proveLudyn(key, pairing, closed.address), 'not_open');
    assert.equal(await extension().proveLudyn(key, 'bpr_nobody', `http://127.0.0.1:${port}`), 'pair_first');
    pairings.unpair(pairing);
    assert.equal(await extension().proveLudyn(key, pairing, `http://127.0.0.1:${port}`), 'pair_cancelled');
    for (const body of [{ pairing, challenge: 'short' }, { pairing: 'not-an-id', challenge: randomBytes(32).toString('base64url') }, { pairing }]) {
      assert.deepEqual((await ask({ path: '/v1/challenge', body })).body, { code: 'invalid' }, JSON.stringify(body));
    }
    assert.deepEqual((await ask({ path: '/v1/challenge', body: { pairing, challenge: randomBytes(32).toString('base64url') }, origin: 'https://evil.example' })).body, { code: 'refused' });
  });
});

describe('the extension folder (resources/browser-extension)', () => {
  const folder = path.join(root, 'resources', 'browser-extension');
  const manifest = JSON.parse(readFileSync(path.join(folder, 'manifest.json'), 'utf8')) as Record<string, unknown>;

  test('its key gives the id the entrance checks (the same on every computer)', () => {
    const der = Buffer.from(manifest['key'] as string, 'base64');
    const hex = createHash('sha256').update(der).digest('hex').slice(0, 32);
    const id = [...hex].map((one) => String.fromCharCode(97 + Number.parseInt(one, 16))).join('');
    assert.equal(id, BROWSER_EXT_ID);
  });

  test('its signs are LUDYN\'s own three books, byte for byte from the brand kit; the small window shows the same', () => {
    const icons = manifest['icons'] as Record<string, string>;
    assert.deepEqual(Object.keys(icons), ['16', '32', '48', '128']);
    for (const [size, file] of Object.entries({ ...icons, ...(manifest['action'] as { default_icon: Record<string, string> }).default_icon }))
      assert.ok(readFileSync(path.join(folder, file)).equals(readFileSync(path.join(root, 'assets', 'branding', 'kit', 'app', `icon-${size}.png`))), file);
    assert.match(readFileSync(path.join(folder, 'view.js'), 'utf8'), /class: 'head' \}, el\('img', \{ src: 'icons\/32\.png'/);
  });

  test('it asks only for the permissions it was allowed; the host permission is this one port on 127.0.0.1', () => {
    assert.equal(manifest['manifest_version'], 3);
    assert.deepEqual([...(manifest['permissions'] as string[])].sort(), ['activeTab', 'contextMenus', 'scripting', 'storage']);
    assert.deepEqual(manifest['host_permissions'], [`http://127.0.0.1:${BROWSER_GATE_PORT}/*`]);
    assert.equal(manifest['optional_permissions'], undefined);
    assert.equal(manifest['optional_host_permissions'], undefined);
    assert.equal(manifest['content_scripts'], undefined, 'nothing runs on pages by itself');
  });

  test('its own values agree with LUDYN\'s; it stores only in storage.local or storage.session, never sync; it builds no HTML from text', () => {
    const scripts = readdirSync(folder).filter((name) => name.endsWith('.js'));
    const all = scripts.map((name) => readFileSync(path.join(folder, name), 'utf8')).join('\n');
    assert.ok(all.includes(`const GATE = 'http://127.0.0.1:${BROWSER_GATE_PORT}'`));
    assert.ok(!all.includes('storage.sync'));
    assert.ok(!/\.innerHTML\s*=|insertAdjacentHTML|outerHTML\s*=|document\.write/.test(all), 'text is set as text');
    assert.ok(!/\beval\(|new Function\(/.test(all));
    // scripting injects only the fixed function written in the extension, never a string or files built at run time.
    assert.ok(!/executeScript\(\{[^}]*\bfiles\b/.test(all));
    const calls = all.match(/executeScript\(\{[\s\S]*?\}\)/g) ?? [];
    assert.ok(calls.length >= 1 && calls.every((call) => /func: readThePage\b/.test(call)), calls.join('\n'));
    // It reaches nothing but LUDYN: every address it fetches is the entrance (GATE, or `gate`, a parameter whose only
    // default is GATE and which only the tests set).
    const fetches = all.match(/fetch\(([^,)]+)/g) ?? [];
    assert.ok(fetches.length >= 1 && fetches.every((call) => /fetch\(`\$\{(GATE|gate)\}|fetch\(source\b/.test(call)), fetches.join('\n'));
    for (const call of all.matchAll(/\(([^)]*\bgate\b[^)]*)\)\s*\{/g)) assert.match(call[1]!, /gate = GATE/, call[0]);
    for (const name of ['add.js', 'status.js']) {
      const calls = readFileSync(path.join(folder, name), 'utf8').match(/(proveLudyn|sendToLudyn)\([^)]*\)/g) ?? [];
      assert.ok(calls.length >= 1 && calls.every((call) => call === 'proveLudyn(key, pairing)' || call === "sendToLudyn('/v1/add', key, pairing, body)"), `${name}: ${calls.join(' ')}`);
    }
  });

  test('the key is dropped only on pair_first or pair_cancelled; any other refusal keeps it and is said as it is', () => {
    for (const name of readdirSync(folder).filter((one) => one.endsWith('.js'))) {
      const source = readFileSync(path.join(folder, name), 'utf8');
      // A key paired before the challenge existed has no public ID and pairs once more.
      const removals = [...source.matchAll(/storage\.local\.remove\((\[)?'key'/g)].map((match) => match.index);
      for (const at of removals) {
        const before = source.slice(Math.max(0, at - 260), at);
        assert.ok(/pair_first|pair_cancelled|if \(!pairing\)/.test(before), `${name}: a removal of the key not tied to pair_first, pair_cancelled or a missing pairing ID`);
      }
    }
    const words = readFileSync(path.join(folder, 'words.js'), 'utf8');
    for (const word of ['refused:', 'invalid:', 'other:', 'notLudyn:', 'pairAgain:']) assert.equal(words.split(word).length - 1, 2, `${word} in both languages`);
    const add = readFileSync(path.join(folder, 'add.js'), 'utf8');
    assert.match(add, /refused: words\.refused, invalid: words\.invalid \}\[code\] \|\| fill\(words\.other, \{ code \}\)/);
  });
});
