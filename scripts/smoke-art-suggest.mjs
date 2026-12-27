// Art references, second version, batch 2:
//   - a window pass reads each site's robots.txt once: read and clear, it can be granted; a group naming the member's
//     CLI, a group for everyone, a 5xx or a timeout: the pass says so and cannot be granted; a 404 is "no robots.txt"
//     (RFC 9309), not blocked;
//   - a member's play tools do not read or picture a page that says noai (play_no_ai);
//   - a member suggests a reference (art_suggest, with its own play_screenshot): it waits beside the board; 收下 puts it
//     in 還沒分組, 不收 never does; only LUDYN's own window can take one.
//
//   node scripts/smoke-art-suggest.mjs --shots <folder>
//
// The CLIs are stand-ins (the member's session is the fake CLI; its tool calls are made by this script through core's
// member tool route). The sites are a local server reached through Chromium's host mapping, and their robots.txt is a
// stand-in file core reads (LUDYN_ROBOTS_FIXTURE): nothing goes outside.

import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import os from 'node:os';
import path from 'node:path';
import { parseArgs } from 'node:util';
import { electron } from './lib/electron.mjs';
import { checkPanel } from './lib/panel-check.mjs';
import { pngBytes } from '../tests/fixtures/picture.mjs';
import { pressDesk } from './lib/new-look.mjs';

const root = path.resolve(import.meta.dirname, '..');
const { values: options } = parseArgs({ options: { shots: { type: 'string' } } });
const shotsDir = path.resolve(root, options.shots ?? path.join(os.tmpdir(), 'ludyn-art-suggest'));
mkdirSync(shotsDir, { recursive: true });
rmSync(path.join(shotsDir, 'zz-failure.png'), { force: true });
const work = mkdtempSync(path.join(os.tmpdir(), 'ludyn-art-suggest-'));
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
let step = 0;
const passed = (text) => console.log(`  ok ${String(++step).padStart(2)}  ${text}`);
const measures = {};

const project = path.join(work, '星塵 小鎮');
mkdirSync(project, { recursive: true });
const profile = path.join(work, 'profile');
mkdirSync(profile, { recursive: true });
const fakeCli = path.join(root, 'tests', 'fixtures', 'fake-cli.mjs');
const bin = path.join(work, 'bin');
mkdirSync(bin);
for (const [file, persona] of [['claude', 'claude'], ['codex', 'codex'], ['agy', 'agy']]) writeFileSync(path.join(bin, `${file}.cmd`), ['@echo off', `set "FAKECLI_PERSONA=${persona}"`, `"${process.execPath}" "${fakeCli}" %*`, ''].join('\r\n'));
writeFileSync(path.join(profile, 'settings.jsonc'), JSON.stringify({ 'cli.claudeCodePath': path.join(bin, 'claude.cmd'), 'cli.codexPath': path.join(bin, 'codex.cmd'), 'cli.antigravityPath': path.join(bin, 'agy.cmd') }, null, 2));

// The sites: an art page that says its author (gallery.test), one that says noai (noai.test); the others only need to
// exist, as their robots.txt is what this test looks at.
const keeper = pngBytes(300, 300);
const page = (head, body) => `<!doctype html><html><head><meta charset="utf-8">${head}</head><body style="margin:0;background:#fff;font:16px sans-serif">${body}</body></html>`;
const art = '<img src="/keeper.png" width="300" height="300" style="position:absolute;left:20px;top:20px" alt="Forest Keeper">';
const server = createServer((request, response) => {
  const host = String(request.headers.host ?? '');
  if (request.url === '/keeper.png') return response.writeHead(200, { 'Content-Type': 'image/png' }).end(keeper);
  if (host.startsWith('noai.test')) return response.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' }).end(page('<title>No AI</title><meta name="robots" content="noai, noimageai">', art));
  return response.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' }).end(page('<title>Forest Keeper</title><meta property="og:site_name" content="ArtShelf"><meta name="author" content="Mira Lane">', `${art}<p style="position:absolute;left:340px;top:20px">by Mira Lane</p>`));
});
await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
const port = server.address().port;
const site = (name) => `http://${name}.test:${port}`;

// The stand-in robots.txt of each site (core reads this file instead of the network).
const robotsFile = path.join(work, 'robots.json');
writeFileSync(
  robotsFile,
  JSON.stringify({
    [site('gallery')]: ['User-agent: GPTBot', 'Disallow: /', '', 'User-agent: *', 'Disallow: /private'].join('\n'),
    [site('noai')]: ['User-agent: *', 'Disallow:'].join('\n'),
    [site('blocked')]: ['User-agent: ClaudeBot', 'Disallow: /'].join('\n'),
    [site('everyone')]: ['User-agent: *', 'Disallow: /'].join('\n'),
    [site('gone')]: 503,
    [site('missing')]: 404,
    [site('slow')]: 'timeout',
  }),
);

let app;
let win;
let access;
let member;
async function api(method, route, body, headers = {}) {
  const response = await fetch(access.baseUrl + route, { method, headers: { Authorization: `Bearer ${access.token}`, ...headers, ...(body === undefined ? {} : { 'Content-Type': 'application/json' }) }, body: body === undefined ? undefined : JSON.stringify(body) });
  const text = await response.text();
  return { status: response.status, body: text ? JSON.parse(text) : undefined };
}
const tool = async (name, input) => (await api('POST', `/members/${member}/tools/${name}`, input)).body;
const $ = (testId) => win.locator(`[data-testid="${testId}"]`);
const shot = async (name, locator) => {
  const user = os.userInfo().username;
  await win.evaluate((user) => {
    const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
    for (let node = walker.nextNode(); node; node = walker.nextNode()) if (node.nodeValue.includes(user)) node.nodeValue = node.nodeValue.split(user).join('<user>');
  }, user);
  await (locator ?? win).screenshot({ path: path.join(shotsDir, `${name}.png`) });
};
const size = (width, height) => app.evaluate(({ BrowserWindow }, [w, h]) => BrowserWindow.getAllWindows()[0].setContentSize(w, h), [width, height]);
const live = () => win.locator('[data-testid="connection"][data-state="live"][data-ready="true"]').waitFor({ timeout: 20_000 });
/** The member's waiting pass for these sites, once every robots.txt line has an answer. */
const passFor = async (projectId, first) => {
  for (let waited = 0; waited < 10_000; waited += 100) {
    const found = (await api('GET', `/projects/${projectId}/window-passes`)).body.items.find((one) => one.state === 'waiting' && one.sites[0] === first && one.robots.every((line) => line.state !== 'checking'));
    if (found) return found;
    await sleep(100);
  }
  throw new Error(`no answered pass for ${first}`);
};

let exitCode = 0;
try {
  const env = { ...process.env, LOCALAPPDATA: path.join(work, 'localappdata'), LUDYN_ROBOTS_FIXTURE: robotsFile };
  for (const name of Object.keys(env)) if (name.toUpperCase() === 'PATH') env.PATH = `${bin};${env[name]}`;
  for (const name of Object.keys(env)) if (name.toUpperCase() === 'PATH' && name !== 'PATH') delete env[name];
  delete env.ELECTRON_RENDERER_URL;
  app = await electron.launch({ playShown: true, executablePath: createRequire(import.meta.url)('electron'), args: [root, `--profile=${profile}`, '--host-resolver-rules=MAP *.test 127.0.0.1'], env, timeout: 60_000 });
  win = await app.firstWindow({ timeout: 30_000 });
  await live();
  await win.evaluate(() => document.fonts.ready);
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setPosition(20, 10));
  await size(1366, 768);
  access = await win.evaluate(() => window.ludynShell.getApiAccess());
  // Under the formal build (npm run build) the test licence of the development build is not there: a new profile shows
  // the welcome, as a new user's would, and this test starts the trial there, as that user would. Under the development
  // build (npm run compile) the trial is already started and the welcome never shows.
  await sleep(800);
  const projectId = (await api('POST', '/projects', { folderPath: project })).body.id;
  for (const one of (await api('GET', `/projects/${projectId}/members`)).body.items ?? []) await api('DELETE', `/members/${one.id}`);
  member = (await api('POST', `/projects/${projectId}/members`, { roleId: 'designer', cli: 'claude-code', name: '阿澈' })).body.id;
  await api('PATCH', `/projects/${projectId}`, { isOpen: true });
  await api('PATCH', '/workspace', { activeProjectId: projectId });
  const board = (await api('POST', `/projects/${projectId}/art-boards`, { name: '角色' })).body;
  await api('POST', `/members/${member}/sessions`, { mode: 'fresh' });
  await win.reload();
  await live();
  if ((await $('notice').count()) > 0) await $('notice').locator('.button--quiet').click();

  // 1. play_open on gallery.test: a pass waits; its robots.txt was read once (a group for GPTBot does not name Claude
  //    Code; the group for everyone keeps only /private out): read, not blocked, with the time. missing.test answers
  //    404: no robots.txt, not blocked, and said so. Granted, it opens.
  const opening = tool('play_open', { url: `${site('gallery')}/art/forest-keeper`, sites: [site('missing')] });
  const clear = await passFor(projectId, site('gallery'));
  assert.deepEqual(clear.robots.map((line) => [line.state, line.none ?? false]), [['clear', false], ['clear', true]]);
  assert.ok(clear.robots[0].at, 'the time it was read');
  if ((await $('desk-panel').count()) === 0) await pressDesk(win);
  const clearSlip = win.locator(`[data-testid="tray-card"] [data-testid="pass-slip"][data-pass="${clear.id}"]`);
  await clearSlip.waitFor({ timeout: 10_000 });
  const [clearLine, noneLine] = await clearSlip.locator('[data-testid="pass-robots-line"]').allInnerTexts();
  assert.match(clearLine, new RegExp(`^${site('gallery')}robots\\.txt 讀過，沒有擋（\\d\\d:\\d\\d）$`));
  assert.match(noneLine, new RegExp(`^${site('missing')}robots\\.txt 讀過，沒有擋（\\d\\d:\\d\\d）：網站沒有 robots\\.txt$`));
  await shot('01-pass-robots-clear', clearSlip);
  assert.equal((await api('POST', `/window-passes/${clear.id}/grant`, { heldMs: 900 })).status, 200);
  await api('POST', `/window-passes/${clear.id}/send-now`);
  const opened = await opening;
  assert.equal(opened.ok, true, JSON.stringify(opened));
  passed(`gallery.test and missing.test (404): 「${clearLine}」「${noneLine}」; granted, play_open opened it`);

  // 2. One pass for four sites: one names Claude Code (ClaudeBot), one keeps every program out, one answers 503, one
  //    does not answer in time. Each says so; the pass cannot be granted (core refuses, 准 cannot be held); 不准 works.
  const asking = tool('play_open', { url: `${site('blocked')}/art/1`, new_tab: true, sites: [site('everyone'), site('gone'), site('slow')] });
  const blocked = await passFor(projectId, site('blocked'));
  assert.deepEqual(
    blocked.robots.map((line) => [line.site, line.state, line.agent ?? line.why ?? null]),
    [[site('blocked'), 'named', 'ClaudeBot'], [site('everyone'), 'everyone', null], [site('gone'), 'unknown', '503'], [site('slow'), 'unknown', 'timeout']],
  );
  const blockedSlip = win.locator(`[data-testid="tray-card"] [data-testid="pass-slip"][data-pass="${blocked.id}"]`);
  await blockedSlip.waitFor({ timeout: 10_000 });
  const lines = await blockedSlip.locator('[data-testid="pass-robots-line"]').allInnerTexts();
  measures.blockedLines = lines;
  assert.deepEqual(lines, [
    `${site('blocked')}這個網站的 robots.txt 不讓 Claude Code 進來，所以不能批准。`,
    `${site('everyone')}這個網站的 robots.txt 不讓任何程式進這一頁，所以不能批准。`,
    `${site('gone')}robots.txt 待查（503），所以不能批准。`,
    `${site('slow')}robots.txt 待查（逾時），所以不能批准。`,
  ]);
  await blockedSlip.evaluate((node) => node.scrollIntoView({ block: 'start' }));
  await shot('02-pass-robots-blocked', blockedSlip);
  const refusedGrant = await api('POST', `/window-passes/${blocked.id}/grant`, { heldMs: 900 });
  assert.equal(refusedGrant.status, 409);
  assert.equal(refusedGrant.body.error?.code ?? refusedGrant.body.code, 'robots_disallowed');
  // In the work area 准 cannot be held.
  await blockedSlip.locator('[data-testid="pass-to-work"]').click();
  const workSlip = win.locator(`[data-testid="worksheet"] [data-testid="pass-slip"][data-pass="${blocked.id}"]`);
  await workSlip.waitFor({ timeout: 10_000 });
  await workSlip.scrollIntoViewIfNeeded();
  assert.equal(await workSlip.locator('[data-testid="pass-allow"]').isDisabled(), true, '准 cannot be held');
  await workSlip.locator('[data-testid="pass-hold-line"]').evaluate((node) => node.scrollIntoView({ block: 'end' }));
  await shot('03-pass-robots-work-area');
  await workSlip.locator('[data-testid="pass-refuse"]').click();
  await api('POST', `/window-passes/${blocked.id}/send-now`);
  const refusedOpen = await asking;
  assert.equal(refusedOpen.ok, false);
  assert.equal(refusedOpen.result.code, 'play_pass_refused');
  passed('one pass, four sites: named (ClaudeBot), everyone, 503, timeout each say so; grant is 409 robots_disallowed; 准 disabled in the work area; 不准 refuses it');

  // 3. A page that says noai: the member's play_read and play_screenshot are refused (play_no_ai); the page is open.
  const noaiOpening = tool('play_open', { url: `${site('noai')}/art`, new_tab: true });
  const noaiPass = await passFor(projectId, site('noai'));
  await api('POST', `/window-passes/${noaiPass.id}/grant`, { heldMs: 900 });
  await api('POST', `/window-passes/${noaiPass.id}/send-now`);
  const noaiOpened = await noaiOpening;
  assert.equal(noaiOpened.ok, true, JSON.stringify(noaiOpened));
  await sleep(400);
  const noaiShot = await tool('play_screenshot', { tab: noaiOpened.result.tab });
  const noaiRead = await tool('play_read', { tab: noaiOpened.result.tab });
  measures.noAi = { screenshot: noaiShot, read: noaiRead };
  assert.equal(noaiShot.ok, false);
  assert.equal(noaiShot.result.code, 'play_no_ai');
  assert.equal(noaiRead.result.code, 'play_no_ai');
  assert.equal(noaiShot.result.error, '這一頁（或這個網站預設）標明不同意作品被 AI 使用，LUDYN 不替隊員讀它或拍它。');
  passed(`noai.test: play_screenshot and play_read refused with play_no_ai (「${noaiShot.result.error}」)`);

  // 4. The member suggests two pictures it took of gallery.test (play_screenshot on the open page).
  const shotA = await tool('play_screenshot', { tab: opened.result.tab });
  assert.equal(shotA.ok, true, JSON.stringify(shotA));
  const shotB = await tool('play_screenshot', { tab: opened.result.tab });
  const suggestA = await tool('art_suggest', { shot_id: shotA.result.shot_id, why: '森林守衛的輪廓和配色，正好是角色板缺的那種厚重感。', board: '角色', site: 'ArtShelf', author: 'Mira Lane' });
  assert.equal(suggestA.ok, true, JSON.stringify(suggestA));
  const suggestB = await tool('art_suggest', { shot_id: shotB.result.shot_id, why: '背景的光可以參考。' });
  assert.equal(suggestB.ok, true, JSON.stringify(suggestB));
  assert.equal((await api('GET', `/art-boards/${board.id}`)).body.refs.length, 0, 'suggested: nothing on the board yet');
  passed('art_suggest twice with the member\'s own play_screenshot: two suggestions, the board still empty');

  // 5. 企劃室, 美術參考: the column of suggestions beside the board (320 px), each with who, the picture, the source, why.
  await $('open-planning').click();
  await $('planning-tab-art').click();
  await $('art-suggestions').waitFor({ timeout: 10_000 });
  await win.locator('[data-testid="art-suggestion-picture"]').nth(1).waitFor({ timeout: 10_000 });
  const column = await win.evaluate(() => {
    const box = document.querySelector('[data-testid="art-suggestions"]').getBoundingClientRect();
    return { width: Math.round(box.width), cards: document.querySelectorAll('[data-testid="art-suggestion"]').length, sideways: document.documentElement.scrollWidth > innerWidth };
  });
  measures.column1366 = column;
  assert.equal(column.width, 320);
  assert.equal(column.cards, 2);
  assert.equal(column.sideways, false);
  const firstCard = win.locator(`[data-testid="art-suggestion"][data-suggestion="${suggestA.result.suggestion_id}"]`);
  assert.match(await firstCard.innerText(), /阿澈/);
  assert.match(await firstCard.locator('[data-testid="art-suggestion-why"]').innerText(), /厚重感/);
  await shot('04-suggestions-1366');
  passed(`resizable: ${await checkPanel(win, { panel: 'art.suggest', box: '[data-testid="art-suggestions"]', side: 'right', def: 320 })}`);
  // At 1100 px, the column dragged to its widest still leaves the board 360 px.
  await size(1100, 700);
  await sleep(600);
  const suggestHit = win.locator('[data-testid="splitter"][data-panel="art.suggest"] [data-testid="splitter-hit"]');
  await suggestHit.focus();
  await win.keyboard.press('End');
  await sleep(600);
  const at1100 = await win.evaluate(() => ({ board: Math.round(document.querySelector('[data-testid="art-board"]').getBoundingClientRect().width), column: Math.round(document.querySelector('[data-testid="art-suggestions"]').getBoundingClientRect().width), said: Number(document.querySelector('[data-testid="splitter"][data-panel="art.suggest"] [data-testid="splitter-hit"]').getAttribute('aria-valuenow')) }));
  measures.at1100 = at1100;
  await shot('04b-suggestions-1100');
  assert.ok(at1100.board >= 360, `1100: the board keeps 360 px (${JSON.stringify(at1100)})`);
  assert.equal(at1100.said, at1100.column);
  await suggestHit.dblclick();
  await size(1366, 768);
  await sleep(600);
  passed(`1100 px, the column pressed to its widest: the column ${at1100.column}, the board ${at1100.board}`);
  passed('企劃室 美術參考: the 320 px column beside the board, two cards with 阿澈, the picture, the source and why; no sideways scroll');

  // 6. 收下 the first: it is on the board, in 還沒分組, its picture the member's; 不收 the second: never on the board.
  await firstCard.locator('[data-testid="art-suggestion-take"]').click();
  await $('art-suggestion-said').waitFor({ timeout: 10_000 });
  assert.equal(await $('art-suggestion-said').getAttribute('data-taken'), 'true');
  const afterTake = (await api('GET', `/art-boards/${board.id}`)).body.refs;
  assert.equal(afterTake.length, 1, 'taken: on the board');
  assert.deepEqual([afterTake[0].groupId ?? null, afterTake[0].url, afterTake[0].site, afterTake[0].author], [null, `${site('gallery')}/art/forest-keeper`, 'ArtShelf', 'Mira Lane']);
  await win.locator('[data-testid="art-card"]').first().waitFor({ timeout: 10_000 });
  await shot('05-taken');
  await win.locator(`[data-testid="art-suggestion"][data-suggestion="${suggestB.result.suggestion_id}"] [data-testid="art-suggestion-refuse"]`).click();
  await win.locator(`[data-testid="art-suggestion"][data-suggestion="${suggestB.result.suggestion_id}"]`).waitFor({ state: 'detached', timeout: 10_000 });
  assert.equal(await $('art-suggestion-said').getAttribute('data-taken'), 'false');
  assert.equal((await api('GET', `/art-boards/${board.id}`)).body.refs.length, 1, 'not taken: never on the board');
  assert.equal((await api('GET', `/art-boards/${board.id}/suggestions`)).body.suggestions.length, 0, 'nothing waits');
  await shot('06-not-taken');
  passed('收下: on the board in 還沒分組 with its source; 不收: gone from the column, never on the board');

  // 7. Only LUDYN's window takes a suggestion: a member's call (with the revision header) is refused.
  const suggestC = await tool('art_suggest', { shot_id: shotB.result.shot_id, why: '再看一次。' });
  const asMember = await api('POST', `/art-suggestions/${suggestC.result.suggestion_id}/take`, undefined, { 'ludyn-api-revision': '1' });
  assert.equal(asMember.status, 403);
  assert.equal(asMember.body.error?.code ?? asMember.body.code, 'window_only');
  assert.equal((await api('GET', `/art-boards/${board.id}`)).body.refs.length, 1, 'still one');
  passed('taking a suggestion as a member: 403 window_only; the board unchanged');

  // 8. 860x540: the column goes under the board, no sideways scroll.
  await size(860, 540);
  await sleep(600);
  await win.locator('[data-testid="art-suggestion"]').first().waitFor({ timeout: 10_000 });
  const narrow = await win.evaluate(() => {
    const column = document.querySelector('[data-testid="art-suggestions"]').getBoundingClientRect();
    const board = document.querySelector('[data-testid="planning-art"]').firstElementChild.getBoundingClientRect();
    return { columnTop: Math.round(column.top), boardTop: Math.round(board.top), columnWidth: Math.round(column.width), sideways: document.documentElement.scrollWidth > innerWidth };
  });
  measures.column860 = narrow;
  assert.equal(narrow.sideways, false);
  assert.ok(narrow.columnTop > narrow.boardTop, `under the board (${narrow.columnTop} > ${narrow.boardTop})`);
  await $('art-suggestions').scrollIntoViewIfNeeded();
  await shot('07-suggestions-860');
  passed(`860x540: the column under the board (top ${narrow.columnTop} > ${narrow.boardTop}), no sideways scroll`);

  writeFileSync(path.join(shotsDir, 'measures.json'), JSON.stringify(measures, null, 2));
} catch (error) {
  exitCode = 1;
  console.error(error);
  try {
    await shot('zz-failure');
  } catch {
    // no window
  }
} finally {
  await app?.close().catch(() => {});
  server.close();
}
console.log(exitCode === 0 ? `art suggest: ${step} steps ok; pictures in ${shotsDir}` : 'art suggest: FAILED');
process.exit(exitCode);
