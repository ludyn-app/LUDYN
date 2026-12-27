import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { afterEach, beforeEach, describe, test } from 'node:test';
import { openDatabase } from '../../src/core/db/database.ts';
import { EventHub } from '../../src/core/events.ts';
import { PlayLog } from '../../src/core/play/log.ts';
import { WindowPasses } from '../../src/core/play/passes.ts';
import { RemotePlayWindow } from '../../src/core/play/remote-window.ts';
import { PlaySignIns } from '../../src/core/play/sign-ins.ts';
import { PlayWindowError } from '../../src/core/play/tools.ts';
import { playWindowCore } from '../../src/core/play/window-core.ts';
import type { MessageFromCore } from '../../src/core/process-protocol.ts';

// Core's handle on main's pages (the request and answer over the process channel) and the play window put together
// on core's side: the member tools through it, main's events, the second navigation check.

describe("core's handle on main's pages", () => {
  test('a request names the tab\'s project; an answer resolves it; a window code becomes PlayWindowError; another error stays an error; an unknown answer is dropped', async () => {
    const sent: MessageFromCore[] = [];
    const window = new RemotePlayWindow((message) => sent.push(message), (tabId) => (tabId === 'tab_a' ? 'prj_a' : undefined));
    const opening = window.open('tab_a', 'http://localhost:1/');
    const request = sent[0] as Extract<MessageFromCore, { type: 'play.request' }>;
    assert.deepEqual([request.type, request.projectId, request.tabId, request.op, request.args], ['play.request', 'prj_a', 'tab_a', 'open', { url: 'http://localhost:1/' }]);
    window.reply({ requestId: 'nope', ok: true, value: 1 });
    window.reply({ requestId: request.requestId, ok: true, value: { url: 'http://localhost:1/', title: 'T' } });
    assert.deepEqual(await opening, { url: 'http://localhost:1/', title: 'T' });

    const clicking = window.click('tab_a', { selector: '#x' }, { button: 'left', double: false });
    window.reply({ requestId: (sent[1] as { requestId: string }).requestId, ok: false, code: 'play_target_covered', target: '#x' });
    await assert.rejects(clicking, (error: unknown) => error instanceof PlayWindowError && error.code === 'play_target_covered' && error.target === '#x');
    const reading = window.read('tab_a');
    window.reply({ requestId: (sent[2] as { requestId: string }).requestId, ok: false, code: 'not_a_window_code', error: 'boom' });
    await assert.rejects(reading, (error: unknown) => !(error instanceof PlayWindowError) && (error as Error).message === 'boom');
  });

  test('a tab no project has is play_page_gone without asking main; a picture comes back as bytes', async () => {
    const sent: MessageFromCore[] = [];
    const window = new RemotePlayWindow((message) => sent.push(message), () => undefined);
    await assert.rejects(window.read('tab_x'), (error: unknown) => error instanceof PlayWindowError && error.code === 'play_page_gone');
    assert.equal(sent.length, 0);
    const known = new RemotePlayWindow((message) => sent.push(message), () => 'prj_a');
    const taking = known.screenshot('tab_a');
    known.reply({ requestId: (sent[0] as { requestId: string }).requestId, ok: true, value: { png: Buffer.from([137, 80, 78, 71]).toString('base64'), seen: null, width: 2, height: 3, url: 'u' } });
    const shot = await taking;
    assert.deepEqual([[...shot.png], shot.width, shot.height], [[137, 80, 78, 71], 2, 3]);
    assert.equal(shot.seen, shot.png, 'small enough: the member sees the same one');
    const large = known.screenshot('tab_a');
    known.reply({ requestId: (sent[1] as { requestId: string }).requestId, ok: true, value: { png: 'AQ==', seen: 'Ag==', width: 4000, height: 3000, url: 'u' } });
    assert.deepEqual([...(await large).seen], [2]);
  });
});

describe('the play window on core\'s side', () => {
  let dir: string;
  let folder: string;
  let db: ReturnType<typeof openDatabase>;
  let sent: MessageFromCore[];
  let events: EventHub;
  let heard: string[];
  let core: ReturnType<typeof playWindowCore>;
  let passes: WindowPasses;
  let log: PlayLog;

  beforeEach(() => {
    dir = mkdtempSync(path.join(os.tmpdir(), 'ludyn-play-window-core-'));
    folder = path.join(dir, 'game');
    mkdirSync(folder);
    writeFileSync(path.join(folder, 'index.html'), '<p>遊戲</p>');
    db = openDatabase(path.join(dir, 'studio.sqlite'));
    db.prepare('INSERT INTO workspace (singleton, updated_at) VALUES (1, ?) ON CONFLICT DO NOTHING').run('x');
    db.prepare('INSERT INTO projects (id, name, folder_path, folder_key, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)').run('prj_a', 'game', folder, 'k', 'x', 'x');
    sent = [];
    heard = [];
    events = new EventHub();
    events.subscribe((event) => heard.push(event.topic));
    passes = new WindowPasses(db);
    log = new PlayLog(db, path.join(dir, 'shots'));
    core = playWindowCore({
      db,
      events,
      passes,
      log,
      signIns: new PlaySignIns(db, events),
      send: (message) => sent.push(message),
      memberProject: (memberId) => (memberId === 'mbr_a' ? 'prj_a' : undefined),
      projectFolder: (projectId) => (projectId === 'prj_a' ? folder : undefined),
      ownPorts: () => [50_123],
      questOf: () => null,
      turnOf: () => null,
      languageOf: () => 'zh-TW',
      nameOf: (memberId) => (memberId === 'mbr_a' ? '阿澈' : memberId),
    });
  });
  afterEach(() => {
    db.close();
    rmSync(dir, { recursive: true, force: true });
  });

  /** Answers every page request the way a page at `url` would. */
  const answerAll = (url: string) => {
    for (const message of sent.splice(0)) {
      if (message.type !== 'play.request') continue;
      const value = message.op === 'open' ? { url: String(message.args['url']), title: 'Game' } : message.op === 'read' ? { url, title: 'Game', text: '你好', hiddenSkipped: 0, controls: [] } : null;
      core.handle({ type: 'play.reply', requestId: message.requestId, ok: true, value });
    }
  };
  const run = async (name: string, input: Record<string, unknown>, url: string) => {
    const tool = core.tools.find((one) => one.name === name)!;
    const running = tool.run('mbr_a', input);
    // A refusal can come before anyone awaits it: held here so it is not an unhandled rejection.
    running.catch(() => {});
    for (let tries = 0; tries < 20; tries += 1) {
      await new Promise((resolve) => setTimeout(resolve, 5));
      answerAll(url);
    }
    return running;
  };

  test('twelve tools; play_open on a local address reaches main once and the tab moves there', async () => {
    assert.equal(core.tools.length, 12);
    const opened = (await run('play_open', { url: 'http://localhost:5173/' }, 'http://localhost:5173/')) as { tab: string; url: string; level: string };
    assert.deepEqual([opened.url, opened.level], ['http://localhost:5173/', 'operate']);
    const read = (await run('play_read', {}, 'http://localhost:5173/')) as { text: string };
    assert.ok(read.text.includes('你好'));
  });

  test("main's events: the page moved, the boss's input takes the tab over, a blocked move is logged by the page; unknown tabs are ignored", async () => {
    const opened = (await run('play_open', { url: 'http://localhost:5173/' }, 'http://localhost:5173/')) as { tab: string };
    core.handle({ type: 'play.event', event: { kind: 'page', projectId: 'prj_a', tabId: opened.tab, url: 'http://localhost:5173/next', title: '下一頁' } });
    core.handle({ type: 'play.event', event: { kind: 'blocked', projectId: 'prj_a', tabId: opened.tab, url: 'https://far.example/', why: 'navigation' } });
    core.handle({ type: 'play.event', event: { kind: 'boss-input', projectId: 'prj_a', tabId: opened.tab } });
    core.handle({ type: 'play.event', event: { kind: 'boss-input', projectId: 'prj_a', tabId: 'tab_nope' } });
    const rows = log.list('prj_a', { tabId: opened.tab, limit: 10 });
    assert.ok(rows.some((row) => row.result === 'blocked' && row.memberId === null && row.url === 'https://far.example/' && row.reason === 'page_navigation'));
    assert.ok(rows.some((row) => row.action === 'take-over'));
    await assert.rejects(run('play_read', {}, 'http://localhost:5173/next'), (error: unknown) => (error as { code?: string }).code === 'play_taken_over');
  });

  test('the second navigation check: local and project-folder pages yes; an external site only with a granted pass of this project; blocked schemes never', async () => {
    const opened = (await run('play_open', { url: 'http://localhost:5173/' }, 'http://localhost:5173/')) as { tab: string };
    let asked = 0;
    const ask = (url: string) => {
      const requestId = `nav-${++asked}`;
      core.handle({ type: 'play.navcheck', requestId, projectId: 'prj_a', tabId: opened.tab, url });
      const answer = sent.find((message) => message.type === 'play.navanswer' && message.requestId === requestId) as { allowed: boolean } | undefined;
      return answer?.allowed;
    };
    assert.equal(ask('http://127.0.0.1:9000/x'), true);
    assert.equal(ask('ludyn-play://prj_a/index.html'), true);
    assert.equal(ask(`file:///${folder.replace(/\\/g, '/')}/index.html`), false, 'by its own address only');
    assert.equal(ask('http://localhost:50123/'), false, 'LUDYN itself');
    assert.equal(ask('https://far.example/'), false);
    assert.equal(ask('javascript:alert(1)'), false);
    const pass = passes.ask({ projectId: 'prj_a', memberId: 'mbr_b', questId: null, sites: ['https://far.example'], level: 'view' });
    passes.grant(pass.id);
    assert.equal(ask('https://far.example/'), true, "another member's pass of the same project covers the page's own move");
    core.handle({ type: 'play.navcheck', requestId: 'other', projectId: 'prj_other', tabId: opened.tab, url: 'http://localhost:1/' });
    assert.equal((sent.find((message) => message.type === 'play.navanswer' && message.requestId === 'other') as { allowed: boolean }).allowed, false, 'a tab of another project');
  });

  test('which file a page of the project is: main asks, the folder decides; the member\'s path means their own branch folder while they work there', async () => {
    const branch = path.join(dir, 'branch');
    mkdirSync(branch);
    writeFileSync(path.join(branch, 'index.html'), '<p>分支</p>');
    writeFileSync(path.join(folder, '.env'), 'no');
    let onBranch: string | null = null;
    core = playWindowCore({ db, events, passes, log, signIns: new PlaySignIns(db, events), send: (message) => sent.push(message), memberProject: () => 'prj_a', projectFolder: () => folder, branchFolders: () => [{ questId: 'qst_1', folder: branch }], branchOf: () => onBranch, ownPorts: () => [], questOf: () => null, turnOf: () => null, languageOf: () => 'zh-TW', nameOf: (id) => id });
    const fileOf = (url: string) => {
      core.handle({ type: 'play.filecheck', requestId: url, projectId: 'prj_a', url });
      return (sent.find((message) => message.type === 'play.fileanswer' && message.requestId === url) as { file: string | null }).file;
    };
    assert.equal(readFileSync(fileOf('ludyn-play://prj_a/index.html')!, 'utf8'), '<p>遊戲</p>');
    assert.equal(readFileSync(fileOf('ludyn-play://prj_a--qst_1/')!, 'utf8'), '<p>分支</p>');
    for (const url of ['ludyn-play://prj_a/nothing.html', 'ludyn-play://prj_a/.env', 'ludyn-play://prj_b/index.html', 'http://localhost:1/']) assert.equal(fileOf(url), null, url);
    const opened = (await run('play_open', { url: 'index.html' }, '')) as { url: string };
    assert.equal(opened.url, 'ludyn-play://prj_a/index.html');
    onBranch = 'qst_1';
    assert.equal(((await run('play_open', { url: 'index.html' }, '')) as { url: string }).url, 'ludyn-play://prj_a--qst_1/index.html');
    await assert.rejects(run('play_open', { url: 'nothing.html' }, ''), /There is no page at this path/);
  });

  test('a tab an earlier version left on a file: address of the project is the same page at its own address', () => {
    db.prepare('INSERT INTO play_tabs (id, project_id, url, title, created_at) VALUES (?, ?, ?, ?, ?)').run('tab_old', 'prj_a', pathToFileURL(path.join(folder, 'index.html')).href, 'old', 'x');
    playWindowCore({ db, events, passes, log, signIns: new PlaySignIns(db, events), send: () => {}, memberProject: () => 'prj_a', projectFolder: () => folder, ownPorts: () => [], questOf: () => null, turnOf: () => null, languageOf: () => 'zh-TW', nameOf: (id) => id });
    assert.equal((db.prepare('SELECT url FROM play_tabs WHERE id = ?').get('tab_old') as { url: string }).url, 'ludyn-play://prj_a/index.html');
  });

  test('the stop key stops every tab a member operates and tells main to drop what it still sends there', async () => {
    const opened = (await run('play_open', { url: 'http://localhost:5173/' }, 'http://localhost:5173/')) as { tab: string };
    sent.length = 0;
    core.handle({ type: 'play.event', event: { kind: 'stop-key' } });
    assert.ok(sent.some((message) => message.type === 'play.abort' && message.tabId === opened.tab));
    await assert.rejects(run('play_read', {}, 'http://localhost:5173/'), (error: unknown) => (error as { code?: string }).code === 'play_stopped');
  });

  test("a hidden tab: main's play_tab_hidden puts the member on the waiting list (window only); the tab's next action that goes through takes them off", async () => {
    const handlers = new Map<string, (request: unknown) => unknown>();
    core.registerRoutes({ add: (method: string, pattern: string, handler: (request: unknown) => unknown) => handlers.set(`${method} ${pattern}`, handler) } as never, (id) => id);
    const waiting = (fromOwnWindow = true) => handlers.get('GET /play/waiting')!({ params: {}, fromOwnWindow, query: new URLSearchParams() }) as { body: { items: Array<{ memberId: string; memberName: string; tabId: string }> } };
    const opened = (await run('play_open', { url: 'http://localhost:5173/' }, 'http://localhost:5173/')) as { tab: string };
    // A click main refuses because the tab is not on screen.
    const tool = core.tools.find((one) => one.name === 'play_click')!;
    const clicking = tool.run('mbr_a', { target: { selector: '#go' } });
    clicking.catch(() => {});
    // Core asks main to scan the page for payment fields first; none.
    for (let tries = 0; tries < 20 && !sent.some((message) => message.type === 'play.request' && message.op === 'fields'); tries += 1) await new Promise((resolve) => setTimeout(resolve, 5));
    const scan = sent.find((message) => message.type === 'play.request' && message.op === 'fields') as { requestId: string };
    core.handle({ type: 'play.reply', requestId: scan.requestId, ok: true, value: { sensitive: false } });
    for (let tries = 0; tries < 20 && !sent.some((message) => message.type === 'play.request' && message.op === 'click'); tries += 1) await new Promise((resolve) => setTimeout(resolve, 5));
    const click = sent.find((message) => message.type === 'play.request' && message.op === 'click') as { requestId: string };
    core.handle({ type: 'play.reply', requestId: click.requestId, ok: false, code: 'play_tab_hidden' });
    await assert.rejects(clicking, (error: unknown) => (error as { code?: string }).code === 'play_tab_hidden');
    assert.deepEqual(waiting().body.items.map((one) => [one.memberId, one.memberName, one.tabId]), [['mbr_a', '阿澈', opened.tab]]);
    assert.ok(heard.includes('play.waiting'));
    assert.throws(() => waiting(false), (error: unknown) => (error as { code?: string }).code === 'window_only');
    sent.length = 0;
    await run('play_read', {}, 'http://localhost:5173/');
    assert.deepEqual(waiting().body.items, [], 'gone after an action there went through');
  });

  test('round 45: main is told whether the boss holds a tab (take-over, the boss\'s own input, hand-back; a stop keeps it)', async () => {
    const handlers = new Map<string, (request: unknown) => unknown>();
    core.registerRoutes({ add: (method: string, pattern: string, handler: (request: unknown) => unknown) => handlers.set(`${method} ${pattern}`, handler) } as never, (id) => id);
    const opened = (await run('play_open', { url: 'http://localhost:5173/' }, 'http://localhost:5173/')) as { tab: string };
    const call = (route: string) => handlers.get(`POST /projects/:projectId/play/tabs/:tabId/${route}`)!({ params: { projectId: 'prj_a', tabId: opened.tab }, fromOwnWindow: true, query: new URLSearchParams() });
    const held = () => sent.filter((message) => message.type === 'play.held').map((message) => (message as { held: boolean; tabId: string }).held);
    sent.length = 0;
    await call('take-over');
    await call('hand-back');
    core.handle({ type: 'play.event', event: { kind: 'boss-input', projectId: 'prj_a', tabId: opened.tab } });
    await call('stop');
    assert.deepEqual(held(), [true, false, true], 'take-over, hand-back, the boss\'s own input; nothing for the stop');
    assert.ok(sent.filter((message) => message.type === 'play.held').every((message) => (message as { tabId: string }).tabId === opened.tab));
  });

  test('round 46: a page asking for HTTP sign-in on a tab no member acted on says so on the tab (no one\'s line); another address, the boss taking it, or a member\'s tab do not', async () => {
    const handlers = new Map<string, (request: unknown) => unknown>();
    core.registerRoutes({ add: (method: string, pattern: string, handler: (request: unknown) => unknown) => handlers.set(`${method} ${pattern}`, handler) } as never, (id) => id);
    const request = (tabId?: string) => ({ params: { projectId: 'prj_a', ...(tabId ? { tabId } : {}) }, fromOwnWindow: true, query: new URLSearchParams(), readJsonObject: async () => ({}) });
    const tabsNow = async () => ((await handlers.get('GET /projects/:projectId/play/tabs')!(request())) as { body: { tabs: Array<{ id: string; siteSignIn: boolean }> } }).body.tabs;
    const fresh = ((await handlers.get('POST /projects/:projectId/play/tabs')!(request())) as { body: { id: string } }).body.id;
    const signInsBefore = db.prepare('SELECT COUNT(*) AS n FROM play_sign_ins').get() as { n: number };
    core.handle({ type: 'play.event', event: { kind: 'http-auth', projectId: 'prj_a', tabId: fresh, url: 'https://secret.example/area?x=1' } });
    assert.equal((await tabsNow()).find((one) => one.id === fresh)!.siteSignIn, true, 'the tab says the site wants a sign-in');
    assert.equal((db.prepare('SELECT COUNT(*) AS n FROM play_sign_ins').get() as { n: number }).n, signInsBefore.n, 'no member line: nobody acted on the tab');
    core.handle({ type: 'play.event', event: { kind: 'page', projectId: 'prj_a', tabId: fresh, url: 'https://other.example/', title: '新標題' } });
    assert.equal((await tabsNow()).find((one) => one.id === fresh)!.siteSignIn, false, 'another address: gone');
    core.handle({ type: 'play.event', event: { kind: 'http-auth', projectId: 'prj_a', tabId: fresh, url: 'https://secret.example/' } });
    core.handle({ type: 'play.event', event: { kind: 'page', projectId: 'prj_a', tabId: fresh, url: 'https://other.example/', title: '只改標題' } });
    assert.equal((await tabsNow()).find((one) => one.id === fresh)!.siteSignIn, true, 'the same address with another title: kept');
    core.handle({ type: 'play.event', event: { kind: 'boss-input', projectId: 'prj_a', tabId: fresh } });
    assert.equal((await tabsNow()).find((one) => one.id === fresh)!.siteSignIn, false, 'the boss took the tab: gone');
    const opened = (await run('play_open', { url: 'http://localhost:5173/' }, 'http://localhost:5173/')) as { tab: string };
    core.handle({ type: 'play.event', event: { kind: 'http-auth', projectId: 'prj_a', tabId: opened.tab, url: 'http://localhost:5173/' } });
    assert.equal((await tabsNow()).find((one) => one.id === opened.tab)!.siteSignIn, false, 'a member acted on it: the member\'s line instead');
  });

  test('a project removed: its tabs are gone from core, its screenshots deleted, and main is told to forget it (another project untouched)', async () => {
    const opened = (await run('play_open', { url: 'http://localhost:5173/' }, 'http://localhost:5173/')) as { tab: string };
    const png = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3]);
    db.prepare('INSERT INTO projects (id, name, folder_path, folder_key, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)').run('prj_b', 'other', path.join(dir, 'other'), 'k2', 'x', 'x');
    const mine = log.storeShot({ projectId: 'prj_a', tabId: opened.tab, memberId: 'mbr_a', png, width: 1, height: 1 });
    const other = log.storeShot({ projectId: 'prj_b', memberId: null, png, width: 1, height: 1 });
    sent.length = 0;
    events.publish('project.removed', 'prj_a', { id: 'prj_a' });
    assert.ok(sent.some((message) => message.type === 'play.forget' && message.projectId === 'prj_a'), JSON.stringify(sent));
    assert.equal(existsSync(path.dirname(mine.file)), false, 'the project\'s screenshots are deleted');
    assert.equal(existsSync(other.file), true, 'another project\'s screenshot stays');
    assert.deepEqual(((await run('play_tabs', {}, 'http://localhost:5173/')) as { tabs: unknown[] }).tabs, []);
    // Not this project: nothing happens.
    sent.length = 0;
    events.publish('project.changed', 'prj_a', {});
    assert.equal(sent.length, 0);
  });

  test('messages that are not the play window\'s are left alone', () => {
    assert.equal(core.handle({ type: 'stop' }), false);
  });
});
