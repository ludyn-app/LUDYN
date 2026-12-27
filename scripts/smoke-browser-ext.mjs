// Art references, fourth version, part three: the browser extension's side in LUDYN.
//   - Settings › 瀏覽器插件: nobody paired (Pair the browser extension is the one main button), the install steps for
//     Chrome and Edge, the extension folder shipped with LUDYN, what the extension may do (the same as its manifest).
//   - Pairing through LUDYN's real entrance on 127.0.0.1: the code dialog, the code only while the dialog is open, the
//     dialog closing by itself when the extension pairs, the paired row.
//   - What the extension sends lands on the art page: the board used last, the mint ring, the line with 改放到…, 怎麼來的
//     in the details; a picture the extension could not read is a link only and LUDYN asks nothing of its site.
//   - Refused: no pairing, a cancelled pairing, reading data, telling a member, a wrong Origin, a wrong Host.
//
//   node scripts/smoke-browser-ext.mjs --shots <folder>
//
// The extension itself cannot run here: Electron's extension support has no right-click menu or windows API, and
// Playwright's Chromium is not downloaded. This smoke sends exactly what the extension sends (same Origin, same paths,
// same fields) over HTTP; the browser side is checked by smoke-ext-in-browser.mjs and by hand. The entrance runs on a
// free port here (LUDYN_TEST_BROWSER_GATE_PORT), so a LUDYN already open keeps its own. A formal build has no such
// switch: it uses 47852 when that is free and is skipped otherwise.

import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createHash, createHmac, randomBytes } from 'node:crypto';
import http from 'node:http';
import { createRequire } from 'node:module';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { parseArgs } from 'node:util';
import { isFormalBuild } from './lib/build-kind.mjs';
import { electron } from './lib/electron.mjs';

const root = path.resolve(import.meta.dirname, '..');
const { values: options } = parseArgs({ options: { shots: { type: 'string' } } });
const shotsDir = path.resolve(root, options.shots ?? path.join(os.tmpdir(), 'ludyn-browser-ext'));
mkdirSync(shotsDir, { recursive: true });
rmSync(path.join(shotsDir, 'zz-failure.png'), { force: true });
const work = mkdtempSync(path.join(os.tmpdir(), 'ludyn-browser-ext-'));
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
let step = 0;
const passed = (text) => console.log(`  ok ${String(++step).padStart(2)}  ${text}`);
const EXT_ORIGIN = 'chrome-extension://adflbpnlhilfbkejenfmhkjpfobhkcle';
const manifest = JSON.parse(readFileSync(path.join(root, 'resources', 'browser-extension', 'manifest.json'), 'utf8'));

const project = path.join(work, '星塵 小鎮');
mkdirSync(project, { recursive: true });
const profile = path.join(work, 'profile');
mkdirSync(profile, { recursive: true });
const fakeCli = path.join(root, 'tests', 'fixtures', 'fake-cli.mjs');
const bin = path.join(work, 'bin');
mkdirSync(bin);
for (const [file, persona] of [['claude', 'claude'], ['codex', 'codex'], ['agy', 'agy']]) writeFileSync(path.join(bin, `${file}.cmd`), ['@echo off', `set "FAKECLI_PERSONA=${persona}"`, `"${process.execPath}" "${fakeCli}" %*`, ''].join('\r\n'));
writeFileSync(path.join(profile, 'settings.jsonc'), JSON.stringify({ 'cli.claudeCodePath': path.join(bin, 'claude.cmd'), 'cli.codexPath': path.join(bin, 'codex.cmd'), 'cli.antigravityPath': path.join(bin, 'agy.cmd'), 'language.interface': 'zh-TW' }, null, 2));

/** A port nobody holds (0: any), or null when the one asked for is taken. */
const freePort = (wanted = 0) =>
  new Promise((resolve) => {
    const server = net.createServer();
    server.once('error', () => resolve(null));
    server.listen(wanted, '127.0.0.1', () => {
      const { port } = server.address();
      server.close(() => resolve(port));
    });
  });
// A development build takes any free port (LUDYN_TEST_BROWSER_GATE_PORT). A formal build has no such switch: it runs on
// 47852 itself when nobody holds it, and otherwise says so and does not run.
const formal = isFormalBuild();
const gatePort = formal ? await freePort(47852) : await freePort();
if (gatePort === null) {
  console.log('SKIPPED on the formal build: smoke-browser-ext needs port 47852 free (something on this computer holds it, perhaps an open LUDYN) or the development build (LUDYN_TEST_BROWSER_GATE_PORT). Run it after npm run compile.');
  process.exit(0);
}

let app;
let page;
let access;
let exitCode = 0;
async function api(method, route, body) {
  const response = await fetch(access.baseUrl + route, { method, headers: { Authorization: `Bearer ${access.token}`, ...(body === undefined ? {} : { 'Content-Type': 'application/json' }) }, body: body === undefined ? undefined : JSON.stringify(body) });
  const text = await response.text();
  if (!response.ok) throw new Error(`${method} ${route} -> ${response.status} ${text}`);
  return text ? JSON.parse(text) : undefined;
}
/** A request to the entrance as the extension makes it (or, when told, from somewhere else). */
const gate = (input) =>
  new Promise((resolve, reject) => {
    const payload = input.body === undefined ? undefined : JSON.stringify(input.body);
    const headers = { Host: input.host ?? `127.0.0.1:${gatePort}` };
    if (input.origin !== null) headers.Origin = input.origin ?? EXT_ORIGIN;
    if (input.key) headers.Authorization = `Bearer ${input.key}`;
    if (payload !== undefined) Object.assign(headers, { 'Content-Type': 'application/json', 'Content-Length': String(Buffer.byteLength(payload)) });
    const request = http.request({ host: '127.0.0.1', port: gatePort, path: input.path, method: input.method ?? 'POST', headers, setHost: false }, (response) => {
      let text = '';
      response.on('data', (chunk) => (text += chunk));
      response.on('end', () => resolve({ status: response.statusCode, body: text ? JSON.parse(text) : null, cors: response.headers['access-control-allow-origin'] }));
    });
    request.on('error', reject);
    if (payload !== undefined) request.write(payload);
    request.end();
  });
/** A small picture drawn here (a PNG), standing for what the extension read in the page. */
const picturePng = () =>
  page.evaluate(async () => {
    const canvas = document.createElement('canvas');
    canvas.width = 320;
    canvas.height = 200;
    const g = canvas.getContext('2d');
    g.fillStyle = '#20304f';
    g.fillRect(0, 0, 320, 200);
    g.fillStyle = '#f2c879';
    g.beginPath();
    g.arc(250, 50, 24, 0, Math.PI * 2);
    g.fill();
    g.fillStyle = '#7b8db3';
    for (const [x, h] of [[30, 70], [120, 95], [210, 60]]) g.fillRect(x, 170 - h, 70, h);
    g.fillStyle = '#26314a';
    g.fillRect(0, 170, 320, 30);
    return canvas.toDataURL('image/png').split(',')[1];
  });

async function launch() {
  const env = { ...process.env, LOCALAPPDATA: path.join(work, 'localappdata'), ...(formal ? {} : { LUDYN_TEST_BROWSER_GATE_PORT: String(gatePort) }) };
  for (const name of Object.keys(env)) if (name.toUpperCase() === 'PATH') env.PATH = `${bin};${env[name]}`;
  for (const name of Object.keys(env)) if (name.toUpperCase() === 'PATH' && name !== 'PATH') delete env[name];
  delete env.ELECTRON_RENDERER_URL;
  app = await electron.launch({ executablePath: createRequire(import.meta.url)('electron'), args: [root, `--profile=${profile}`], env, timeout: 60_000 });
  page = await app.firstWindow({ timeout: 30_000 });
  await page.locator('[data-testid="connection"][data-state="live"][data-ready="true"]').waitFor({ timeout: 20_000 });
  await page.evaluate(() => document.fonts.ready);
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setPosition(20, 10));
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setContentSize(1366, 768));
  access = await page.evaluate(() => window.ludynShell.getApiAccess());
  // The clipboard is never touched: what the page would copy is kept here instead.
  await page.evaluate(() => {
    window.__copied = [];
    navigator.clipboard.writeText = async (text) => void window.__copied.push(text);
  });
}
const $ = (testId) => page.locator(`[data-testid="${testId}"]`);
const shot = async (name, locator) => {
  const user = os.userInfo().username;
  await page.evaluate((user) => {
    const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
    for (let node = walker.nextNode(); node; node = walker.nextNode()) if (node.nodeValue.includes(user)) node.nodeValue = node.nodeValue.split(user).join('<user>');
  }, user);
  await (locator ?? page).screenshot({ path: path.join(shotsDir, `${name}.png`) });
};
const toSettingsTab = async () => {
  await $('open-settings').click();
  await $('settings-tab-browserExtension').click();
  await $('browser-extension').waitFor({ timeout: 10_000 });
};
const toArt = async () => {
  if ((await $('planning-head').count()) === 0) await $('open-planning').click();
  await $('planning-tab-art').click();
  if ((await $('sb-face-refs').count()) > 0 && (await $('sb-face-refs').getAttribute('aria-pressed')) !== 'true') await $('sb-face-refs').click();
  await $('art-board').waitFor({ timeout: 10_000 });
};

try {
  await launch();
  const projectId = (await api('POST', '/projects', { folderPath: project })).id;
  await api('PATCH', `/projects/${projectId}`, { isOpen: true });
  await api('PATCH', '/workspace', { activeProjectId: projectId });
  for (const one of (await api('GET', `/projects/${projectId}/members`)).items ?? []) await api('DELETE', `/members/${one.id}`);
  const scene = (await api('POST', `/projects/${projectId}/art-boards`, { name: '場景' })).id;
  const people = (await api('POST', `/projects/${projectId}/art-boards`, { name: '角色' })).id;
  await page.reload();
  await page.locator('[data-testid="connection"][data-state="live"][data-ready="true"]').waitFor({ timeout: 20_000 });
  await page.evaluate(() => {
    window.__copied = [];
    navigator.clipboard.writeText = async (text) => void window.__copied.push(text);
  });
  if ((await $('notice').count()) > 0) await $('notice').locator('.button--quiet').first().click();

  // 1. Settings › 瀏覽器插件 with nobody paired.
  await toSettingsTab();
  assert.equal(await $('settings-tab-browserExtension').innerText(), '瀏覽器插件');
  const tabs = await page.locator('.settings__tab').allInnerTexts();
  // The tabs are in groups since the sticker look (2026-12-19): it is the first of 資料, after the last of 隊員.
  assert.equal(tabs[tabs.indexOf('自備工具') + 1], '瀏覽器插件', 'the first of its group');
  assert.equal(await $('bext-none').innerText(), '還沒有配對的瀏覽器。');
  assert.equal(await page.locator('[data-testid="browser-extension"] .button--primary').count(), 1, 'one main button');
  assert.equal(await $('bext-pair').getAttribute('class'), 'button button--primary');
  const steps = await page.locator('.bext__steps li').allInnerTexts();
  assert.ok(steps[0].startsWith('在 Chrome 的網址列輸入 chrome://extensions，打開擴充功能頁。'), steps[0]);
  assert.equal(steps[1], '打開「開發人員模式」。');
  assert.equal(steps[2], '按「載入未封裝項目」，選下面這個資料夾。');
  const folder = await $('bext-folder').innerText();
  assert.equal(path.resolve(folder), path.join(root, 'resources', 'browser-extension'));
  assert.ok(existsSync(path.join(folder, 'manifest.json')));
  // A run from source says it is the development copy (the installed one: check-packaged-extension.mjs).
  assert.equal(await $('bext-folder-label').innerText(), '插件的資料夾（開發用：原始碼裡的那一份；安裝版會顯示跟著 LUDYN 一起裝好的資料夾）');
  await $('bext-copy-address').click();
  assert.deepEqual(await page.evaluate(() => window.__copied), ['chrome://extensions']);
  const permissions = await page.locator('[data-testid="bext-permission"]').evaluateAll((all) => all.map((one) => one.getAttribute('data-permission')));
  assert.deepEqual(permissions, [...manifest.permissions, 'host']);
  assert.deepEqual(manifest.host_permissions, [`http://127.0.0.1:47852/*`]);
  assert.equal(await $('bext-port-taken').count(), 0, 'the entrance is open');
  await shot('01-settings-none');
  await $('bext-browser-Edge').click();
  const edge = await page.locator('.bext__steps li').allInnerTexts();
  assert.ok(edge[0].includes('edge://extensions'));
  assert.equal(edge[2], '按「載入解壓縮」，選下面這個資料夾。');
  await shot('02-settings-edge', $('bext-install'));
  passed('Settings › 瀏覽器插件 right after 手機: nobody paired, Pair the browser extension the one main button, the four steps for Chrome and Edge (address copied, never opened), the shipped folder, the permissions the manifest asks for');

  // 2. Refused before any pairing: everything gets the same "pair first"; a wrong Origin or Host gets nothing more.
  const picture = await picturePng();
  const add = (extra = {}) => ({ kind: 'picture', page: 'https://www.example.org/works/7', picture: 'https://www.example.org/img/village.png', title: '<b>村莊夜景</b> | Example', take: '屋頂的顏色', robots: [], tdmReserved: false, image: { type: 'image/png', data: picture }, ...extra });
  for (const one of [{ path: '/v1/add', body: add() }, { method: 'GET', path: '/v1/version' }, { method: 'GET', path: '/' }]) assert.deepEqual([(await gate(one)).status, (await gate(one)).body], [401, { code: 'pair_first' }], one.path);
  assert.deepEqual((await gate({ path: '/v1/pair', body: { code: 'AAAAAAAA' }, origin: 'https://evil.example' })).body, { code: 'refused' });
  assert.deepEqual((await gate({ path: '/v1/pair', body: { code: 'AAAAAAAA' }, host: `localhost:${gatePort}` })).body, { code: 'refused' });
  assert.equal((await api('GET', `/art-boards/${people}`)).refs.length, 0);
  passed('before pairing every request is told the same "pair first"; a web page\'s Origin and a renamed Host are refused; nothing was added');

  // 3. The code dialog: 4-4, ten minutes, Copy; a code is taken only while its dialog is open.
  await $('bext-browser-Chrome').click();
  await $('bext-pair').click();
  await $('bext-code').waitFor();
  await page.waitForFunction(() => /^[A-Z2-9]{4}-[A-Z2-9]{4}$/.test(document.querySelector('[data-testid="bext-code-value"]')?.textContent ?? ''));
  const closedCode = await $('bext-code-value').innerText();
  assert.ok(!/[0O1IL]/.test(closedCode.replace('-', '')));
  assert.equal(await $('bext-code').locator('.dround__body p').nth(1).innerText(), '把這組碼貼進插件。一組碼只能用一次，10 分鐘內有效。');
  assert.match(await page.locator('.bext__left').innerText(), /^還剩 (9:5\d|10:00)$/);
  await shot('03-code', $('bext-code'));
  await $('bext-code-cancel').click();
  await $('bext-code').waitFor({ state: 'detached' });
  await sleep(300);
  assert.deepEqual((await gate({ path: '/v1/pair', body: { code: closedCode, browser: 'Chrome' } })).body, { code: 'bad_code' }, 'the dialog closed: its code no longer works');
  passed('配對碼 dialog: 4-4 code without 0 O 1 I L, 10 minutes, the time left; once the dialog is closed its code is refused');

  // 3b. The code does not outlive the dialog's window: reloaded, or crashed, it ends at once.
  const codeShown = async () => {
    await $('bext-pair').click();
    await page.waitForFunction(() => /^[A-Z2-9]{4}-[A-Z2-9]{4}$/.test(document.querySelector('[data-testid="bext-code-value"]')?.textContent ?? ''));
    return $('bext-code-value').innerText();
  };
  const backLive = async () => {
    await page.locator('[data-testid="connection"][data-state="live"][data-ready="true"]').waitFor({ timeout: 20_000 });
    await page.evaluate(() => {
      window.__copied = [];
      navigator.clipboard.writeText = async (text) => void window.__copied.push(text);
    });
    await toSettingsTab();
  };
  const reloadedCode = await codeShown();
  await page.reload();
  await backLive();
  assert.deepEqual((await gate({ path: '/v1/pair', body: { code: reloadedCode, browser: 'Chrome' } })).body, { code: 'bad_code' }, 'reloaded: the code ended');
  passed('with the code dialog open, reloading the window ends the code at once (a crash is the last step)');

  // 4. Pairing as the extension does: the dialog closes by itself, 配對好了：Chrome, the row.
  await $('bext-pair').click();
  await page.waitForFunction(() => /^[A-Z2-9]{4}-[A-Z2-9]{4}$/.test(document.querySelector('[data-testid="bext-code-value"]')?.textContent ?? ''));
  const code = await $('bext-code-value').innerText();
  const pairedReply = await gate({ path: '/v1/pair', body: { code: ` ${code.toLowerCase()} `, browser: 'Chrome' } });
  assert.equal(pairedReply.status, 200);
  assert.deepEqual(Object.keys(pairedReply.body).sort(), ['key', 'lang', 'pairing']);
  assert.equal(pairedReply.body.lang, 'zh-TW');
  assert.equal(pairedReply.cors, EXT_ORIGIN);
  const key = pairedReply.body.key;
  // The challenge, with no key: this LUDYN proves it knows the key.
  const value = randomBytes(32).toString('base64url');
  const proved = await gate({ path: '/v1/challenge', body: { pairing: pairedReply.body.pairing, challenge: value } });
  assert.deepEqual([proved.status, proved.body], [200, { proof: createHmac('sha256', createHash('sha256').update(key).digest()).update(value).digest('hex') }]);
  await $('bext-code').waitFor({ state: 'detached', timeout: 5000 });
  assert.equal(await $('bext-said').locator('span').innerText(), '配對好了：Chrome');
  await $('bext-row').waitFor();
  assert.match(await $('bext-row').innerText(), /Chrome\s+\d+\/\d+ 配對・還沒送過/);
  assert.equal(await $('bext-pair').getAttribute('class'), 'button', 'after pairing it is an ordinary button');
  await shot('04-settings-paired');
  passed('the extension pairs with the code (case and spaces do not matter): the dialog closes by itself, 配對好了：Chrome, the row, the reply is only the key, the pairing public ID and zh-TW; the challenge is answered with HMAC(SHA-256(key), value)');

  // 5. The entrance does two things only: reading data or telling a member is refused with the same "unsupported".
  for (const one of [{ method: 'GET', path: '/v1/boards' }, { method: 'GET', path: '/projects' }, { path: `/members/mbr_x/tools/play_open`, body: { url: 'https://example.org' } }, { method: 'PATCH', path: '/settings', body: { values: { 'language.interface': 'en' } } }]) {
    const reply = await gate({ ...one, key });
    assert.deepEqual([reply.status, reply.body], [404, { code: 'unsupported' }], one.path);
  }
  assert.deepEqual((await gate({ path: '/v1/add', key, body: add(), host: `127.0.0.1.evil.example:${gatePort}` })).body, { code: 'refused' }, 'DNS rebinding');
  passed('with a good key, reading data, a member tool and changing settings are all "unsupported"; a rebinding Host is refused');

  // 6. A picture from the extension: on the board used last (角色, opened on the art page), mint ring, the line.
  await toArt();
  await page.locator(`[data-testid="art-board-chip"][data-board="${people}"]`).click();
  await sleep(500);
  const sent = await gate({ path: '/v1/add', key, body: add() });
  assert.deepEqual(sent.body, { board: '角色', lang: 'zh-TW' });
  await $('art-arrival').waitFor({ timeout: 5000 });
  assert.equal(await $('art-arrival').locator('span').innerText(), '從 Chrome 加進來 1 張到「角色」。');
  const card = page.locator('[data-testid="art-card"]').first();
  await card.waitFor();
  assert.equal(await card.getAttribute('data-fresh'), 'true', 'mint ring');
  // The board on screen is the one the line names: its chip is the pressed one, and the card is on it, not on 場景.
  assert.equal(await page.locator(`[data-testid="art-board-chip"][data-board="${people}"]`).getAttribute('aria-pressed'), 'true');
  assert.equal(await page.locator(`[data-testid="art-board-chip"][data-board="${scene}"]`).getAttribute('aria-pressed'), 'false');
  assert.equal((await api('GET', `/art-boards/${scene}`)).refs.length, 0);
  await sleep(600);
  await shot('05-art-arrived');
  await page.mouse.move(5, 760);
  await shot('05b-board-chips', $('art-board-chips'));
  const refs = (await api('GET', `/art-boards/${people}`)).refs;
  assert.equal(refs.length, 1);
  assert.deepEqual([refs[0].url, refs[0].pictureUrl, refs[0].via, refs[0].viaBrowser, refs[0].take, refs[0].directionId], ['https://www.example.org/works/7', 'https://www.example.org/img/village.png', 'browser', 'Chrome', '屋頂的顏色', null]);
  passed('a picture from Chrome lands on 角色 (the board opened last), Not grouped, with the mint ring and 從 Chrome 加進來 1 張到「角色」。; page first, picture address apart, what to take');

  // 7. Its details: 怎麼來的 瀏覽器插件（Chrome）; the page title shown as text (its tags as they are).
  await card.click();
  await $('art-came-from').waitFor();
  assert.equal(await $('art-came-from').innerText(), '瀏覽器插件（Chrome）');
  assert.equal(await $('art-page-title').innerText(), '<b>村莊夜景</b> | Example');
  await shot('06-details');
  passed('the details say 怎麼來的：瀏覽器插件（Chrome）; the page title is shown as text, tags and all');

  // 8. 改放到… moves it to 場景.
  await sleep(1100);
  assert.deepEqual((await gate({ path: '/v1/add', key, body: add({ picture: 'https://www.example.org/img/hall.png', title: '大廳' }) })).body, { board: '角色', lang: 'zh-TW' });
  const right = await gate({ path: '/v1/add', key, body: add({ picture: 'https://www.example.org/img/hall.png', title: '大廳' }) });
  assert.deepEqual([right.status, right.body], [429, { code: 'too_fast' }], 'one a second');
  await page.waitForFunction(() => document.querySelectorAll('[data-testid="art-card"]').length === 2);
  await $('art-arrival-move').click();
  await $('art-arrival-move-to').selectOption({ label: '場景' });
  await page.waitForFunction(() => document.querySelectorAll('[data-testid="art-card"]').length === 1, null, { timeout: 5000 });
  assert.equal((await api('GET', `/art-boards/${scene}`)).refs.length, 1);
  await shot('07-moved');
  passed('one a second (the second right away is "too fast"); 改放到… 場景 moves the newest one there');

  // 9. A picture the extension could not read is a link only; LUDYN asks nothing of the picture's site.
  const hits = [];
  const site = http.createServer((request, response) => {
    hits.push(request.url);
    response.end();
  });
  await new Promise((resolve) => site.listen(0, '127.0.0.1', resolve));
  const sitePort = site.address().port;
  await sleep(1100);
  const linkOnly = await gate({ path: '/v1/add', key, body: add({ image: null, page: `http://127.0.0.1:${sitePort}/page`, picture: `http://127.0.0.1:${sitePort}/picture.png`, title: '拿不到的圖' }) });
  assert.deepEqual(linkOnly.body, { board: '角色', lang: 'zh-TW' });
  await sleep(1500);
  await new Promise((resolve) => site.close(resolve));
  assert.deepEqual(hits, [], 'nothing reached the picture\'s site');
  const link = (await api('GET', `/art-boards/${people}`)).refs.find((one) => one.pageTitle === '拿不到的圖');
  assert.deepEqual([link.kind, link.file, link.pictureUrl], ['link', null, `http://127.0.0.1:${sitePort}/picture.png`]);
  passed('a picture the extension could not read is saved as a link only with both addresses; LUDYN sent its site no request');

  // 9b. The window decodes each picture the extension sent before saying it was added. One whose
  //     header is fine but which does not decode is taken off, its file deleted, and the toast says why in the paste
  //     refusal line; with the art page open (the event) and when it opens later (sent while elsewhere).
  const broken = Buffer.from(picture, 'base64').subarray(0, 60).toString('base64');
  const artFolder = path.join(profile, 'projects', projectId, 'shared', 'art-reference');
  const countOn = async (id) => (await api('GET', `/art-boards/${id}`)).refs.length;
  const beforeBroken = await countOn(people);
  await sleep(1100);
  assert.deepEqual((await gate({ path: '/v1/add', key, body: add({ picture: 'https://www.example.org/img/broken.png', title: '壞掉的圖', image: { type: 'image/png', data: broken } }) })).body, { board: '角色', lang: 'zh-TW' }, 'core takes it on its header');
  await page.waitForFunction(() => document.querySelector('[data-testid="art-toast"]')?.textContent?.includes('broken.png'), null, { timeout: 10_000 });
  assert.equal(await $('art-toast').locator('span').innerText(), 'broken.png 打不開，不是能正常讀的圖片，沒有加進來。');
  assert.equal(await countOn(people), beforeBroken);
  assert.ok(!existsSync(path.join(artFolder, 'broken.png')), 'its file is deleted');
  assert.equal(await $('art-arrival').count(), 0, 'no "added" line beside it');
  await shot('10-broken-refused');
  await toSettingsTab();
  await sleep(1100);
  assert.deepEqual((await gate({ path: '/v1/add', key, body: add({ picture: 'https://www.example.org/img/later.png', title: '之後才檢查', image: { type: 'image/png', data: broken } }) })).body, { board: '角色', lang: 'zh-TW' });
  await sleep(500);
  assert.deepEqual((await api('GET', `/projects/${projectId}/art-unchecked`)).items.map((one) => one.file), ['later.png'], 'waiting, unchecked');
  assert.ok(existsSync(path.join(artFolder, 'later.png')), 'waiting for the art page');
  await toArt();
  await page.waitForFunction(() => document.querySelector('[data-testid="art-toast"]')?.textContent?.includes('later.png'), null, { timeout: 10_000 });
  assert.equal(await countOn(people), beforeBroken);
  assert.ok(!existsSync(path.join(artFolder, 'later.png')));
  passed('a picture that does not decode in the window is taken off and its file deleted, said with the paste line, both while the art page is open and when it opens later');

  // 10. LUDYN's language goes with every reply.
  await api('PATCH', '/settings?scope=global', { values: { 'language.interface': 'en' } });
  await sleep(1100);
  assert.deepEqual((await gate({ path: '/v1/add', key, body: add({ kind: 'link', image: null }) })).body, { board: '角色', lang: 'en' });
  await api('PATCH', '/settings?scope=global', { values: { 'language.interface': 'zh-TW' } });
  passed('after LUDYN switches to English the next reply says en');

  // 11. Unpairing asks first; afterwards the extension is told the pairing was cancelled and nothing is added.
  await toSettingsTab();
  await $('bext-row').waitFor();
  assert.match(await $('bext-row').innerText(), /最後一次送來 \d\d:\d\d/);
  await $('bext-unpair').click();
  await $('bext-unpair-ask').waitFor();
  assert.equal(await $('bext-unpair-ask').locator('p').innerText(), '取消和「Chrome」的配對？這個瀏覽器的插件就送不進來了，要再用得重新配對；已經加進來的參考不受影響。');
  await shot('08-unpair-asks', $('bext-unpair-ask'));
  await $('bext-unpair-yes').click();
  await $('bext-none').waitFor({ timeout: 5000 });
  const before = (await api('GET', `/art-boards/${people}`)).refs.length;
  await sleep(1100);
  const cancelled = await gate({ path: '/v1/add', key, body: add() });
  assert.deepEqual([cancelled.status, cancelled.body], [401, { code: 'pair_cancelled' }]);
  assert.equal((await api('GET', `/art-boards/${people}`)).refs.length, before);
  await shot('09-settings-unpaired');
  passed('取消配對 asks first (留著 / 取消配對); after it the extension is told the pairing was cancelled (no language) and nothing more is added');

  // 12. Last, because the page cannot be driven after its renderer crashes: with the code dialog open, the window's
  //     renderer crashes and the code ends at once.
  const crashedCode = await codeShown();
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].webContents.forcefullyCrashRenderer());
  await sleep(800);
  assert.deepEqual((await gate({ path: '/v1/pair', body: { code: crashedCode, browser: 'Chrome' } })).body, { code: 'bad_code' }, 'crashed: the code ended');
  passed('with the code dialog open, the window\'s renderer crashing ends the code at once');
} catch (error) {
  exitCode = 1;
  console.error(error);
  try {
    await shot('zz-failure');
  } catch {
    // no window
  }
} finally {
  await app?.close().catch(() => undefined);
  rmSync(work, { recursive: true, force: true, maxRetries: 5, retryDelay: 300 });
}
if (exitCode === 0) console.log(`browser extension: ${step} steps ok; pictures in ${shotsDir}`);
process.exit(exitCode);
