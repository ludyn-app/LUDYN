import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, test } from 'node:test';
import { openDatabase } from '../../src/core/db/database.ts';
import { WindowPasses } from '../../src/core/play/passes.ts';
import { checkRobots, judgeRobots, ROBOTS_USER_AGENT, type RobotsVerdict } from '../../src/core/play/robots.ts';

// robots.txt on a window pass: read once per site when a member asks; a group for this member's CLI or for everyone
// that disallows the page blocks the pass, and so does a robots.txt that could not be read (to be checked). Neither
// can be granted.

const at = () => '2026-12-06T08:00:00.000Z';

describe('judging a robots.txt', () => {
  const text = ['# a comment', 'User-agent: GPTBot', 'Disallow: /', '', 'User-agent: ClaudeBot', 'User-agent: anthropic-ai', 'Disallow: /art/', 'Allow: /art/public/', '', 'User-agent: *', 'Disallow: /private'].join('\n');

  test('a group naming the CLI that disallows the path blocks it, with the name it used', () => {
    assert.deepEqual(judgeRobots(text, 'codex', '/'), { state: 'named', agent: 'GPTBot', cli: 'codex' });
    assert.deepEqual(judgeRobots(text, 'claude-code', '/art/dragon'), { state: 'named', agent: 'ClaudeBot', cli: 'claude-code' });
  });
  test('the longest rule wins: an Allow under a Disallow lets that path through', () => {
    assert.deepEqual(judgeRobots(text, 'claude-code', '/art/public/one'), { state: 'clear' });
  });
  test('the longest matching rule wins either way: a longer Allow lets a page through a shorter Disallow, a longer Disallow keeps it out', () => {
    const rules = ['User-agent: *', 'Disallow: /art', 'Allow: /art/open', 'Disallow: /art/open/secret'].join('\n');
    assert.deepEqual(judgeRobots(rules, 'codex', '/art/open/one'), { state: 'clear' }, 'Allow /art/open (9) beats Disallow /art (4)');
    assert.deepEqual(judgeRobots(rules, 'codex', '/art/open/secret/two'), { state: 'everyone' }, 'Disallow /art/open/secret (16) beats Allow /art/open (9)');
    assert.deepEqual(judgeRobots(rules, 'codex', '/art/other'), { state: 'everyone' }, 'only Disallow /art matches');
  });
  test('stricter than RFC 9309: a named group that lets the page in does not cancel the group for everyone keeping it out', () => {
    const rules = ['User-agent: ClaudeBot', 'Allow: /', '', 'User-agent: *', 'Disallow: /art/'].join('\n');
    assert.deepEqual(judgeRobots(rules, 'claude-code', '/art/1'), { state: 'everyone' });
    assert.deepEqual(judgeRobots(rules, 'claude-code', '/news'), { state: 'clear' });
  });
  test('the group for everyone counts for every CLI', () => {
    assert.deepEqual(judgeRobots(text, 'antigravity', '/private/x'), { state: 'everyone' });
    assert.deepEqual(judgeRobots(text, 'antigravity', '/open'), { state: 'clear' });
  });
  test('an empty Disallow keeps nothing out; * and $ in a rule', () => {
    assert.deepEqual(judgeRobots('User-agent: *\nDisallow:', 'codex', '/'), { state: 'clear' });
    assert.deepEqual(judgeRobots('User-agent: *\nDisallow: /*.png$', 'codex', '/a/b.png'), { state: 'everyone' });
    assert.deepEqual(judgeRobots('User-agent: *\nDisallow: /*.png$', 'codex', '/a/b.png?x=1'), { state: 'clear' });
  });
});

describe('reading a robots.txt', () => {
  test('one request: /robots.txt of the site, LUDYN\'s own User-Agent, no cookie', async () => {
    const seen: Array<{ url: string; init: RequestInit | undefined }> = [];
    const fetcher = (async (url: string, init?: RequestInit) => {
      seen.push({ url, init });
      return new Response('User-agent: *\nDisallow:', { status: 200 });
    }) as unknown as typeof fetch;
    const verdict = await checkRobots('https://art.example', 'claude-code', '/a', at, fetcher);
    assert.deepEqual(verdict, { site: 'https://art.example', state: 'clear', at: at() });
    assert.equal(seen.length, 1);
    assert.equal(seen[0]!.url, 'https://art.example/robots.txt');
    assert.deepEqual(seen[0]!.init?.headers, { 'User-Agent': ROBOTS_USER_AGENT });
    assert.equal(seen[0]!.init?.credentials, 'omit');
  });
  test('a 4xx (404, 403, 410) is "no robots.txt": nothing kept out, and said so', async () => {
    const status = (code: number) => (async () => new Response('', { status: code })) as unknown as typeof fetch;
    for (const code of [404, 403, 410]) assert.deepEqual(await checkRobots('https://a.example', 'codex', '/', at, status(code)), { site: 'https://a.example', state: 'clear', at: at(), none: true }, String(code));
  });
  test('a 5xx, an answer that is not text, a timeout, no such site or no answer: to be checked, with why', async () => {
    const status = (code: number) => (async () => new Response('', { status: code })) as unknown as typeof fetch;
    assert.deepEqual(await checkRobots('https://a.example', 'codex', '/', at, status(500)), { site: 'https://a.example', state: 'unknown', at: at(), why: '500' });
    assert.deepEqual(await checkRobots('https://a.example', 'codex', '/', at, status(503)), { site: 'https://a.example', state: 'unknown', at: at(), why: '503' });
    const picture = (async () => new Response('User-agent: *\nDisallow:', { status: 200, headers: { 'Content-Type': 'image/png' } })) as unknown as typeof fetch;
    assert.deepEqual(await checkRobots('https://a.example', 'codex', '/', at, picture), { site: 'https://a.example', state: 'unknown', at: at(), why: 'not_text' });
    const noSuchSite = (async () => {
      throw Object.assign(new TypeError('fetch failed'), { cause: { code: 'ENOTFOUND' } });
    }) as unknown as typeof fetch;
    assert.deepEqual(await checkRobots('https://a.example', 'codex', '/', at, noSuchSite), { site: 'https://a.example', state: 'unknown', at: at(), why: 'dns' });
    const late = (async () => {
      throw Object.assign(new Error('late'), { name: 'TimeoutError' });
    }) as unknown as typeof fetch;
    assert.deepEqual(await checkRobots('https://a.example', 'codex', '/', at, late), { site: 'https://a.example', state: 'unknown', at: at(), why: 'timeout' });
    const gone = (async () => {
      throw new TypeError('fetch failed');
    }) as unknown as typeof fetch;
    assert.deepEqual(await checkRobots('https://a.example', 'codex', '/', at, gone), { site: 'https://a.example', state: 'unknown', at: at(), why: 'unreachable' });
  });
});

describe('a window pass and its robots.txt', () => {
  let dir: string;
  let db: ReturnType<typeof openDatabase>;
  let passes: WindowPasses;
  /** Each site's answer, held until the test lets it go. */
  let answers: Map<string, (verdict: RobotsVerdict) => void>;

  beforeEach(() => {
    dir = mkdtempSync(path.join(os.tmpdir(), 'ludyn-robots-'));
    db = openDatabase(path.join(dir, 'studio.sqlite'));
    db.prepare('INSERT INTO workspace (singleton, updated_at) VALUES (1, ?) ON CONFLICT DO NOTHING').run('x');
    db.prepare('INSERT INTO projects (id, name, folder_path, folder_key, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)').run('prj_a', 'game', dir, 'k', 'x', 'x');
    passes = new WindowPasses(db);
    answers = new Map();
    passes.checkRobots = (_member, site) => new Promise((resolve) => answers.set(site, resolve));
  });
  afterEach(() => {
    db.close();
    rmSync(dir, { recursive: true, force: true });
  });

  const settle = () => new Promise((resolve) => setImmediate(resolve));
  const ask = (sites: string[]) => passes.ask({ projectId: 'prj_a', memberId: 'mbr_x', questId: null, sites, level: 'view', path: '/art/1' });

  test('while it is being read the pass cannot be granted; all clear, it can', async () => {
    const pass = ask(['https://a.example', 'https://b.example']);
    assert.deepEqual(passes.get(pass.id).robots.map((one) => one.state), ['checking', 'checking']);
    assert.throws(() => passes.grant(pass.id), { code: 'robots_checking' });
    answers.get('https://a.example')!({ site: 'https://a.example', state: 'clear', at: at() });
    await settle();
    assert.throws(() => passes.grant(pass.id), { code: 'robots_checking' }, 'one site still being read');
    answers.get('https://b.example')!({ site: 'https://b.example', state: 'clear', at: at() });
    await settle();
    assert.deepEqual(passes.get(pass.id).robots, [
      { site: 'https://a.example', state: 'clear', at: at() },
      { site: 'https://b.example', state: 'clear', at: at() },
    ]);
    assert.equal(passes.grant(pass.id).state, 'granted');
  });

  test('a site that keeps this CLI out, or keeps everyone out: never granted, held or not', async () => {
    for (const verdict of [
      { state: 'named', agent: 'ClaudeBot', cli: 'claude-code' },
      { state: 'everyone' },
    ] as const) {
      const pass = ask(['https://a.example']);
      answers.get('https://a.example')!({ site: 'https://a.example', at: at(), ...verdict });
      await settle();
      assert.throws(() => passes.grant(pass.id), { code: 'robots_disallowed' });
      assert.throws(() => passes.stampGrant(pass.id, { heldMs: 5000 }), { code: 'robots_disallowed' });
      assert.equal(passes.get(pass.id).state, 'waiting', 'the user can still refuse it');
      assert.equal(passes.refuse(pass.id).state, 'refused');
    }
  });

  test('not read (403, timeout): to be checked, and never granted', async () => {
    const pass = ask(['https://a.example']);
    answers.get('https://a.example')!({ site: 'https://a.example', state: 'unknown', at: at(), why: '403' });
    await settle();
    assert.deepEqual(passes.get(pass.id).robots, [{ site: 'https://a.example', state: 'unknown', at: at(), why: '403' }]);
    assert.throws(() => passes.grant(pass.id), { code: 'robots_unknown' });
    assert.throws(() => passes.stampGrant(pass.id, { heldMs: 5000 }), { code: 'robots_unknown' });
  });

  test('the path asked for goes to the first site; the others are read for /', async () => {
    const paths: string[] = [];
    passes.checkRobots = async (_member, site, sitePath) => {
      paths.push(`${site}${sitePath}`);
      return { site, state: 'clear', at: at() };
    };
    ask(['https://a.example', 'https://b.example']);
    await settle();
    assert.deepEqual(paths, ['https://a.example/art/1', 'https://b.example/']);
  });

  test('with no reader (checking off), a pass carries no robots line and is granted as before', () => {
    passes.checkRobots = null;
    const pass = ask(['https://a.example']);
    assert.deepEqual(pass.robots, []);
    assert.equal(passes.grant(pass.id).state, 'granted');
  });
});
