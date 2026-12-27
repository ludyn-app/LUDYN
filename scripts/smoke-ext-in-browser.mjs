// The browser extension itself, in an installed Chrome and Edge, against a test LUDYN. It runs the steps
// that can run without a person.
//   - The browsers: what is installed on this computer, headless, each with its own temporary profile; the user's own
//     profiles and an open LUDYN are never touched. How the extension is loaded and its menu is chosen: lib/ext-browser.mjs.
//   - LUDYN: a test copy with its own profile and LOCALAPPDATA, on the extension's port 47852 (the extension knows no
//     other). When something already holds 47852 (an open LUDYN), or neither Chrome nor Edge is installed, it says
//     SKIPPED and does not run.
//   - The pages the extension is used on are served here on 127.0.0.1: one with a picture from the same site, one with a
//     picture from another site that does not allow reading it.
//
//   node scripts/smoke-ext-in-browser.mjs --shots <folder>

import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import http from 'node:http';
import { createRequire } from 'node:module';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { parseArgs } from 'node:util';
import { deflateSync, crc32 } from 'node:zlib';
import { waitForNoElectronTests } from './electron-busy.mjs';
import { electron } from './lib/electron.mjs';
import { EXT_ID, installedBrowsers, openBrowser } from './lib/ext-browser.mjs';

const root = path.resolve(import.meta.dirname, '..');
const extensionDir = path.join(root, 'resources', 'browser-extension');
const { values: options } = parseArgs({ options: { shots: { type: 'string' } } });
const shotsDir = path.resolve(root, options.shots ?? path.join(os.tmpdir(), 'ludyn-ext-in-browser'));
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
let step = 0;
const passed = (text) => console.log(`  ok ${String(++step).padStart(2)}  ${text}`);

const browsers = installedBrowsers();
const chrome = browsers.find((one) => one.name === 'Chrome');
const edge = browsers.find((one) => one.name === 'Edge');
if (!chrome && !edge) {
  console.log('SKIPPED: smoke-ext-in-browser needs Google Chrome or Microsoft Edge installed (nothing is downloaded).');
  process.exit(0);
}
const portFree = await new Promise((resolve) => {
  const server = net.createServer();
  server.once('error', () => resolve(false));
  server.listen(47852, '127.0.0.1', () => server.close(() => resolve(true)));
});
if (!portFree) {
  console.log('SKIPPED: smoke-ext-in-browser needs port 47852 free (the extension only knows that port; something holds it, perhaps an open LUDYN).');
  process.exit(0);
}
// Staggered: its Chrome and Edge are windows too, so nothing else from a LUDYN checkout may be running, and it waits
// until nothing is.
await waitForNoElectronTests();
mkdirSync(shotsDir, { recursive: true });
rmSync(path.join(shotsDir, 'zz-failure.png'), { force: true });

const work = mkdtempSync(path.join(os.tmpdir(), 'ludyn-ext-in-browser-'));
const project = path.join(work, '星塵 小鎮');
mkdirSync(project, { recursive: true });
const profile = path.join(work, 'profile');
mkdirSync(profile, { recursive: true });
const fakeCli = path.join(root, 'tests', 'fixtures', 'fake-cli.mjs');
const bin = path.join(work, 'bin');
mkdirSync(bin);
for (const [file, persona] of [['claude', 'claude'], ['codex', 'codex'], ['agy', 'agy']]) writeFileSync(path.join(bin, `${file}.cmd`), ['@echo off', `set "FAKECLI_PERSONA=${persona}"`, `"${process.execPath}" "${fakeCli}" %*`, ''].join('\r\n'));
writeFileSync(path.join(profile, 'settings.jsonc'), JSON.stringify({ 'cli.claudeCodePath': path.join(bin, 'claude.cmd'), 'cli.codexPath': path.join(bin, 'codex.cmd'), 'cli.antigravityPath': path.join(bin, 'agy.cmd'), 'language.interface': 'zh-TW' }, null, 2));

/** A small PNG (a night village in four colours), made here so the window can decode it. */
function villagePng(width = 160, height = 100) {
  const rows = [];
  for (let y = 0; y < height; y += 1) {
    const row = [0];
    for (let x = 0; x < width; x += 1) {
      let rgb = [0x20, 0x30, 0x4f];
      if ((x - 125) ** 2 + (y - 25) ** 2 < 144) rgb = [0xf2, 0xc8, 0x79];
      if (y > 85) rgb = [0x26, 0x31, 0x4a];
      else if ((x > 15 && x < 50 && y > 50) || (x > 60 && x < 95 && y > 38) || (x > 105 && x < 140 && y > 55)) rgb = [0x7b, 0x8d, 0xb3];
      row.push(...rgb);
    }
    rows.push(Buffer.from(row));
  }
  const chunk = (type, data) => {
    const body = Buffer.concat([Buffer.from(type, 'latin1'), data]);
    const out = Buffer.alloc(body.length + 8);
    out.writeUInt32BE(data.length, 0);
    body.copy(out, 4);
    out.writeUInt32BE(crc32(body), body.length + 4);
    return out;
  };
  const header = Buffer.alloc(13);
  header.writeUInt32BE(width, 0);
  header.writeUInt32BE(height, 4);
  header[8] = 8;
  header[9] = 2;
  return Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), chunk('IHDR', header), chunk('IDAT', deflateSync(Buffer.concat(rows))), chunk('IEND', Buffer.alloc(0))]);
}
const png = villagePng();

// The two sites: "home" serves the pages and a picture of its own; "other" serves a picture without allowing other
// sites to read it (no CORS header), so the extension can only keep its address.
const hits = { home: [], other: [] };
const serve = (name, handler) =>
  new Promise((resolve) => {
    const server = http.createServer((request, response) => {
      hits[name].push(request.url);
      handler(request, response);
    });
    server.listen(0, '127.0.0.1', () => resolve(server));
  });
const other = await serve('other', (request, response) => {
  response.setHeader('Content-Type', 'image/png');
  response.end(png);
});
const otherPort = other.address().port;
const home = await serve('home', (request, response) => {
  if (request.url.startsWith('/img/')) {
    response.setHeader('Content-Type', 'image/png');
    return response.end(png);
  }
  response.setHeader('Content-Type', 'text/html; charset=utf-8');
  const pictures = {
    '/works/7': ['村莊夜景', '/img/village.png'],
    '/works/8': ['別站的圖', `http://127.0.0.1:${otherPort}/cdn/hall.png`],
    '/works/9': ['大廳', '/img/hall.png'],
  };
  const [title, src] = pictures[request.url] ?? ['Probe', '/img/village.png'];
  response.end(`<!doctype html><title>${title}</title><body style="margin:20px;font-family:sans-serif"><h1>${title}</h1><img alt="" src="${src}" width="320" height="200"></body>`);
});
const homeUrl = (route) => `http://127.0.0.1:${home.address().port}${route}`;

let app;
let page;
let access;
let exitCode = 0;
let browser;
async function api(method, route, body) {
  const response = await fetch(access.baseUrl + route, { method, headers: { Authorization: `Bearer ${access.token}`, ...(body === undefined ? {} : { 'Content-Type': 'application/json' }) }, body: body === undefined ? undefined : JSON.stringify(body) });
  const text = await response.text();
  if (!response.ok) throw new Error(`${method} ${route} -> ${response.status} ${text}`);
  return text ? JSON.parse(text) : undefined;
}
async function launch() {
  const env = { ...process.env, LOCALAPPDATA: path.join(work, 'localappdata') };
  for (const name of Object.keys(env)) if (name.toUpperCase() === 'PATH') env.PATH = `${bin};${env[name]}`;
  for (const name of Object.keys(env)) if (name.toUpperCase() === 'PATH' && name !== 'PATH') delete env[name];
  delete env.ELECTRON_RENDERER_URL;
  delete env.LUDYN_TEST_BROWSER_GATE_PORT;
  app = await electron.launch({ executablePath: createRequire(import.meta.url)('electron'), args: [root, `--profile=${profile}`], env, timeout: 60_000 });
  page = await app.firstWindow({ timeout: 30_000 });
  await page.locator('[data-testid="connection"][data-state="live"][data-ready="true"]').waitFor({ timeout: 20_000 });
  await page.evaluate(() => document.fonts.ready);
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setPosition(20, 10));
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setContentSize(1366, 768));
  access = await page.evaluate(() => window.ludynShell.getApiAccess());
  // The clipboard is never touched.
  await page.evaluate(() => {
    navigator.clipboard.writeText = async () => undefined;
  });
}
const $ = (testId) => page.locator(`[data-testid="${testId}"]`);
const hideUser = (target) =>
  target.evaluate((user) => {
    const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
    for (let node = walker.nextNode(); node; node = walker.nextNode()) if (node.nodeValue.includes(user)) node.nodeValue = node.nodeValue.split(user).join('<user>');
  }, os.userInfo().username);
const shot = async (name, target = page, locator) => {
  await hideUser(target);
  await (locator ?? target).screenshot({ path: path.join(shotsDir, `${name}.png`) });
};
const toSettingsTab = async () => {
  if ((await $('browser-extension').count()) > 0) return;
  await $('open-settings').click();
  await $('settings-tab-browserExtension').click();
  await $('browser-extension').waitFor({ timeout: 10_000 });
};
const toArt = async (boardId) => {
  if ((await $('planning-head').count()) === 0) await $('open-planning').click();
  await $('planning-tab-art').click();
  if ((await $('sb-face-refs').count()) > 0 && (await $('sb-face-refs').getAttribute('aria-pressed')) !== 'true') await $('sb-face-refs').click();
  await $('art-board').waitFor({ timeout: 10_000 });
  if (boardId) await page.locator(`[data-testid="art-board-chip"][data-board="${boardId}"]`).click();
};
/** The text of the extension's window: its said lines and its buttons. A piece left out never shows as "null". */
const windowText = async (small) => {
  const all = await small.locator('#view').innerText();
  assert.ok(!/\b(null|undefined)\b/.test(all), `the window shows a left-out piece as text: ${JSON.stringify(all)}`);
  return { said: await small.locator('.say').allInnerTexts(), buttons: await small.locator('button').allInnerTexts() };
};
/** LUDYN's code dialog opened; its code. */
const freshCode = async () => {
  await toSettingsTab();
  await $('bext-pair').click();
  await page.waitForFunction(() => /^[A-Z2-9]{4}-[A-Z2-9]{4}$/.test(document.querySelector('[data-testid="bext-code-value"]')?.textContent ?? ''));
  return $('bext-code-value').innerText();
};
const refsOn = async (boardId) => (await api('GET', `/art-boards/${boardId}`)).refs;
/** One extension send a second (LUDYN's limit): waited out between sends. */
let lastSend = 0;
const paced = async () => {
  const wait = lastSend + 1200 - Date.now();
  if (wait > 0) await sleep(wait);
  lastSend = Date.now();
};

/** Steps 2-6 in one browser: load, check the ID, pair through the toolbar window, add a picture with a right-click. */
async function pairAndAddPicture(which, people, label) {
  browser = await openBrowser({ exe: which.exe, extensionDir });
  assert.equal(browser.id, EXT_ID, 'the manifest key gives the ID LUDYN expects');
  const status = await browser.context.newPage();
  await status.setViewportSize({ width: 400, height: 360 });
  await status.goto(`chrome-extension://${EXT_ID}/status.html`);
  await status.locator('input').waitFor();
  assert.deepEqual((await windowText(status)).said[0], '還沒和 LUDYN 配對。在 LUDYN 的「設定 → 瀏覽器插件」按「配對瀏覽器插件」，把配對碼貼在這裡。');
  await shot(`${label}-01-toolbar-not-paired`, status);
  const code = await freshCode();
  await status.locator('input').fill(code);
  await status.getByRole('button', { name: '配對', exact: true }).click();
  await status.getByText('配對好了。之後在圖上按右鍵就能加進 LUDYN。').waitFor({ timeout: 10_000 });
  await $('bext-code').waitFor({ state: 'detached', timeout: 5000 });
  assert.equal(await $('bext-said').locator('span').innerText(), `配對好了：${which.name}`);
  assert.ok((await page.locator('[data-testid="bext-row"]').allInnerTexts()).some((row) => row.startsWith(which.name)), `a row for ${which.name}`);
  assert.deepEqual(await browser.storedNames(), ['key', 'lang', 'pairing']);
  await shot(`${label}-02-toolbar-paired`, status);
  await shot(`${label}-03-ludyn-paired`);
  // The toolbar window opened again proves the LUDYN it talks to (the challenge) before saying it is paired.
  await status.reload();
  await status.getByText('已和 LUDYN 配對').waitFor({ timeout: 10_000 });
  await status.close();
  passed(`${which.name}: the extension loads from resources/browser-extension with ID ${EXT_ID}; its toolbar window pairs with LUDYN's code (the dialog closes, 配對好了：${which.name}, the row), and opened again it says 已和 LUDYN 配對 after LUDYN answers the challenge`);

  await toArt(people);
  const site = await browser.context.newPage();
  await site.goto(homeUrl('/works/7'));
  const before = (await refsOn(people)).length;
  const small = await browser.menuClick({ item: 'picture', pageUrl: homeUrl('/works/7'), srcUrl: homeUrl('/img/village.png') });
  await small.setViewportSize({ width: 400, height: 620 });
  await small.locator('textarea').waitFor();
  assert.equal(await small.locator('img.thumb').count(), 1, 'the picture it read is shown');
  assert.equal(await small.locator('.facts strong').innerText(), '村莊夜景');
  await small.locator('textarea').fill('屋頂的顏色');
  await windowText(small);
  await shot(`${label}-04-window-picture`, small);
  await paced();
  await small.getByRole('button', { name: '加進去', exact: true }).click();
  await small.getByText('加進去了：角色').waitFor({ timeout: 10_000 });
  await shot(`${label}-05-window-added`, small);
  await $('art-arrival').waitFor({ timeout: 10_000 });
  assert.equal(await $('art-arrival').locator('span').innerText(), `從 ${which.name} 加進來 1 張到「角色」。`);
  const refs = await refsOn(people);
  assert.equal(refs.length, before + 1);
  const added = refs.find((one) => one.pictureUrl === homeUrl('/img/village.png') && one.viaBrowser === which.name);
  assert.ok(added, 'the new reference');
  assert.deepEqual([added.url, added.via, added.take, added.kind, added.file !== null], [homeUrl('/works/7'), 'browser', '屋頂的顏色', 'image', true]);
  await sleep(500);
  await shot(`${label}-06-ludyn-arrived`);
  await site.close();
  passed(`${which.name}: right-click on a picture of the same site → the small window shows the picture and the page title, 加進去 says 加進去了：角色; LUDYN shows 從 ${which.name} 加進來 1 張到「角色」。 and keeps the picture file, both addresses, what to take`);
}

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
  if ((await $('notice').count()) > 0) await $('notice').locator('.button--quiet').first().click();
  await toArt(people);

  const first = chrome ?? edge;
  const label = first.name.toLowerCase();
  await pairAndAddPicture(first, people, label);

  // 7. A picture from another site that does not allow reading it: a link only, said in the window.
  const cdnPage = homeUrl('/works/8');
  const site = await browser.context.newPage();
  await site.goto(cdnPage);
  await site.locator('img').evaluate((img) => img.decode());
  const otherHitsBefore = hits.other.length;
  let small = await browser.menuClick({ item: 'picture', pageUrl: cdnPage, srcUrl: `http://127.0.0.1:${otherPort}/cdn/hall.png` });
  await small.setViewportSize({ width: 400, height: 620 });
  await small.locator('textarea').waitFor();
  assert.equal(await small.locator('img.thumb').count(), 0, 'nothing read, nothing shown');
  await paced();
  await small.getByRole('button', { name: '加進去', exact: true }).click();
  await small.getByText('連結存進去了：角色').waitFor({ timeout: 10_000 });
  assert.deepEqual((await windowText(small)).said, ['拿不到這張圖，只存了連結。', '連結存進去了：角色']);
  await shot(`${label}-07-window-link-only`, small);
  const link = (await refsOn(people)).find((one) => one.pageTitle === '別站的圖');
  assert.deepEqual([link.kind, link.file, link.pictureUrl], ['link', null, `http://127.0.0.1:${otherPort}/cdn/hall.png`]);
  assert.ok(hits.other.length - otherHitsBefore <= 1, 'only the extension\'s one try reached the other site; LUDYN asked nothing of it');
  passed('a picture on another site that does not allow reading it: the window says 拿不到這張圖，只存了連結。 and LUDYN keeps a link card with both addresses and no file');

  // 8. 把這一頁存成參考連結: a right-click on the page itself.
  small = await browser.menuClick({ item: 'page', pageUrl: cdnPage });
  await small.setViewportSize({ width: 400, height: 620 });
  await small.locator('textarea').waitFor();
  await paced();
  await small.getByRole('button', { name: '加進去', exact: true }).click();
  await small.getByText('連結存進去了：角色').waitFor({ timeout: 10_000 });
  const pageLinks = (await refsOn(people)).filter((one) => one.url === cdnPage && !one.pictureUrl);
  assert.equal(pageLinks.length, 1, 'a link to the page');
  await site.close();
  passed('the page item (right-click on the page): 連結存進去了：角色 and a link card to the page');

  // 9. 改放到… moves the newest one to 場景.
  await $('art-arrival-move').click();
  await $('art-arrival-move-to').selectOption({ label: '場景' });
  for (let i = 0; i < 50 && (await refsOn(scene)).length === 0; i += 1) await sleep(100);
  assert.equal((await refsOn(scene)).length, 1);
  await shot(`${label}-08-ludyn-moved`);
  passed('改放到… 場景 moves what the extension just added');

  // 10. LUDYN closed: the window says so and offers 再試一次; opened again, 再試一次 adds it.
  const hall = await browser.context.newPage();
  await hall.goto(homeUrl('/works/9'));
  await app.close();
  app = undefined;
  small = await browser.menuClick({ item: 'picture', pageUrl: homeUrl('/works/9'), srcUrl: homeUrl('/img/hall.png') });
  await small.setViewportSize({ width: 400, height: 620 });
  await small.locator('textarea').waitFor();
  await small.locator('textarea').fill('大廳的光');
  await small.getByRole('button', { name: '加進去', exact: true }).click();
  await small.getByText('LUDYN 沒開。打開 LUDYN 再按一次；這張沒有存起來，之後也不會自動送。').waitFor({ timeout: 10_000 });
  assert.deepEqual((await windowText(small)).buttons, ['關閉', '再試一次']);
  await shot(`${label}-09-window-not-open`, small);
  await launch();
  await toArt(people);
  await paced();
  await small.getByRole('button', { name: '再試一次', exact: true }).click();
  await small.getByText('加進去了：角色').waitFor({ timeout: 10_000 });
  const tried = (await refsOn(people)).find((one) => one.pageTitle === '大廳');
  assert.deepEqual([tried?.take, tried?.kind], ['大廳的光', 'image']);
  await hall.close();
  passed('with LUDYN closed the window says LUDYN 沒開 with 關閉 / 再試一次; after LUDYN opens, 再試一次 adds it with what was typed');

  // 11. LUDYN in English: the reply carries it, the window goes on in English.
  await api('PATCH', '/settings?scope=global', { values: { 'language.interface': 'en' } });
  const village = await browser.context.newPage();
  await village.goto(homeUrl('/works/7'));
  small = await browser.menuClick({ item: 'page', pageUrl: homeUrl('/works/7') });
  await small.locator('textarea').waitFor();
  await paced();
  await small.getByRole('button', { name: '加進去', exact: true }).click();
  await small.getByText(/^Link saved: /).waitFor({ timeout: 10_000 });
  small = await browser.menuClick({ item: 'page', pageUrl: homeUrl('/works/7') });
  await small.setViewportSize({ width: 400, height: 620 });
  await small.locator('textarea').waitFor();
  assert.deepEqual((await windowText(small)).buttons, ['Cancel', 'Add it']);
  assert.equal(await small.locator('label').first().evaluate((one) => one.firstChild.textContent), 'What to take from it (optional)');
  await shot(`${label}-10-window-english`, small);
  await small.close();
  await api('PATCH', '/settings?scope=global', { values: { 'language.interface': 'zh-TW' } });
  passed('after LUDYN switches to English, the reply says so and the next small window is in English (Cancel / Add it)');

  // 12. Unpaired in LUDYN: the extension says the pairing was cancelled and forgets its key.
  await toSettingsTab();
  await $('bext-unpair').first().click();
  await $('bext-unpair-ask').waitFor();
  await $('bext-unpair-yes').click();
  await $('bext-none').waitFor({ timeout: 5000 });
  const before = (await refsOn(people)).length;
  // The tab was granted in step 11; the toolbar is not pressed again (its window would find the pairing cancelled first).
  small = await browser.menuClick({ item: 'page', pageUrl: homeUrl('/works/7'), toolbar: false });
  await small.locator('textarea').waitFor();
  await paced();
  // The window keeps the language LUDYN said last (en, step 11); a cancelled pairing's reply names none.
  await small.getByRole('button', { name: 'Add it', exact: true }).click();
  await small.getByText('LUDYN cancelled the pairing, so nothing was sent. To use it again, pair again in LUDYN.').waitFor({ timeout: 10_000 });
  await shot(`${label}-11-window-cancelled`, small);
  assert.equal((await refsOn(people)).length, before, 'nothing added');
  assert.deepEqual(await browser.storedNames(), ['lang'], 'the key and the pairing are gone');
  await village.close();
  passed('after 取消配對 in LUDYN the window says the pairing was cancelled, nothing is added, and the extension forgets the key and the pairing');
  await browser.close();
  browser = undefined;

  // 13. Edge: steps 2-6 again.
  if (edge && first !== edge) {
    await pairAndAddPicture(edge, people, 'edge');
    await browser.close();
    browser = undefined;
  } else console.log('  --  Edge is not installed (or was the only browser): step 13 ran as the first browser');
} catch (error) {
  exitCode = 1;
  console.error(error);
  try {
    if (page && app) await shot('zz-failure');
  } catch {
    // no window
  }
} finally {
  await browser?.close().catch(() => undefined);
  await app?.close().catch(() => undefined);
  home.close();
  other.close();
  rmSync(work, { recursive: true, force: true, maxRetries: 5, retryDelay: 300 });
}
if (exitCode === 0) console.log(`extension in the browser: ${step} steps ok (${browsers.map((one) => one.name).join(', ')}); pictures in ${shotsDir}`);
process.exit(exitCode);
