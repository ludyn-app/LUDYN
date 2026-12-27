// Art references, second version, with the mouse: pinning from the play window. The title bar's 釘到美術參考 pins what the
// page shows; the picture's right-click 把這張圖釘到美術參考 pins that picture; the source comes filled in from what the page
// says (meta author, og:site_name, rel=license); a page that says noai (a meta, or an X-Robots-Tag header) is marked;
// 打開這張美術參考 opens 企劃室 at that board. Only LUDYN's own window can pin: a call made as a member is refused.
//
//   node scripts/smoke-art-pin.mjs --shots <folder>
//
// The CLIs are stand-ins; no member is started. The pages come from a local server made by this test (nothing outside).

import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import os from 'node:os';
import path from 'node:path';
import { parseArgs } from 'node:util';
import { electron } from './lib/electron.mjs';
import { checkPanel } from './lib/panel-check.mjs';
import { pngBytes } from '../tests/fixtures/picture.mjs';

const root = path.resolve(import.meta.dirname, '..');
const { values: options } = parseArgs({ options: { shots: { type: 'string' } } });
const shotsDir = path.resolve(root, options.shots ?? path.join(os.tmpdir(), 'ludyn-art-pin'));
mkdirSync(shotsDir, { recursive: true });
rmSync(path.join(shotsDir, 'zz-failure.png'), { force: true });
const work = mkdtempSync(path.join(os.tmpdir(), 'ludyn-art-pin-'));
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
let step = 0;
const passed = (text) => console.log(`  ok ${String(++step).padStart(2)}  ${text}`);

const project = path.join(work, '星塵 小鎮');
mkdirSync(project, { recursive: true });
const profile = path.join(work, 'profile');
mkdirSync(profile, { recursive: true });
const fakeCli = path.join(root, 'tests', 'fixtures', 'fake-cli.mjs');
const bin = path.join(work, 'bin');
mkdirSync(bin);
for (const [file, persona] of [['claude', 'claude'], ['codex', 'codex'], ['agy', 'agy']]) writeFileSync(path.join(bin, `${file}.cmd`), ['@echo off', `set "FAKECLI_PERSONA=${persona}"`, `"${process.execPath}" "${fakeCli}" %*`, ''].join('\r\n'));
writeFileSync(path.join(profile, 'settings.jsonc'), JSON.stringify({ 'cli.claudeCodePath': path.join(bin, 'claude.cmd'), 'cli.codexPath': path.join(bin, 'codex.cmd'), 'cli.antigravityPath': path.join(bin, 'agy.cmd') }, null, 2));

// The pages: an art page that states its author and licence, a page with a noai meta, a page whose header says noimageai.
const keeper = pngBytes(300, 300);
const page = (head, body) => `<!doctype html><html><head><meta charset="utf-8">${head}</head><body style="margin:0;background:#fff">${body}</body></html>`;
const art = '<img src="/keeper.png" width="300" height="300" style="position:absolute;left:20px;top:20px" alt="Forest Keeper">';
const server = createServer((request, response) => {
  if (request.url === '/keeper.png') return response.writeHead(200, { 'Content-Type': 'image/png' }).end(keeper);
  if (request.url === '/art/forest-keeper') {
    return response
      .writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' })
      .end(page('<title>Forest Keeper</title><meta property="og:site_name" content="ArtShelf"><meta name="author" content="Mira Lane">', `${art}<p style="position:absolute;left:340px;top:20px">by Mira Lane · <a rel="license" href="https://creativecommons.org/licenses/by/4.0/">CC BY 4.0</a></p>`));
  }
  if (request.url === '/art/no-ai') return response.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' }).end(page('<title>No AI</title><meta name="robots" content="noai, noimageai">', art));
  if (request.url === '/art/header') return response.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', 'X-Robots-Tag': 'noimageai' }).end(page('<title>Header</title>', art));
  response.writeHead(404).end();
});
await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
const origin = `http://127.0.0.1:${server.address().port}`;

let app;
let win;
let access;
async function api(method, route, body, headers = {}) {
  const response = await fetch(access.baseUrl + route, { method, headers: { Authorization: `Bearer ${access.token}`, ...headers, ...(body === undefined ? {} : { 'Content-Type': 'application/json' }) }, body: body === undefined ? undefined : JSON.stringify(body) });
  const text = await response.text();
  return { status: response.status, body: text ? JSON.parse(text) : undefined };
}
const $ = (testId) => win.locator(`[data-testid="${testId}"]`);
const shot = async (name) => {
  const user = os.userInfo().username;
  await win.evaluate((user) => {
    const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
    for (let node = walker.nextNode(); node; node = walker.nextNode()) if (node.nodeValue.includes(user)) node.nodeValue = node.nodeValue.split(user).join('<user>');
  }, user);
  // The page itself is a native view over the window: LUDYN's screen and each visible view are captured and laid
  // together (as smoke-play-window does).
  const parts = await app.evaluate(async ({ BrowserWindow }) => {
    const window = BrowserWindow.getAllWindows()[0];
    const base = await window.webContents.capturePage();
    const views = [];
    for (const view of window.contentView.children) {
      if (!view.getVisible || !view.getVisible() || !view.webContents) continue;
      const bounds = view.getBounds();
      if (bounds.width < 2 || bounds.height < 2) continue;
      const image = await Promise.race([view.webContents.capturePage(), new Promise((resolve) => setTimeout(() => resolve(null), 3000))]);
      if (image) views.push({ bounds, png: image.toDataURL() });
    }
    return { base: base.toDataURL(), size: base.getSize(), views };
  });
  const png = await win.evaluate(async (parts) => {
    const load = (src) => new Promise((resolve) => { const image = new Image(); image.onload = () => resolve(image); image.src = src; });
    const canvas = document.createElement('canvas');
    canvas.width = parts.size.width;
    canvas.height = parts.size.height;
    const context = canvas.getContext('2d');
    context.drawImage(await load(parts.base), 0, 0, parts.size.width, parts.size.height);
    for (const view of parts.views) context.drawImage(await load(view.png), view.bounds.x, view.bounds.y, view.bounds.width, view.bounds.height);
    return canvas.toDataURL('image/png').slice('data:image/png;base64,'.length);
  }, parts);
  writeFileSync(path.join(shotsDir, `${name}.png`), Buffer.from(png, 'base64'));
};
const size = (width, height) => app.evaluate(({ BrowserWindow }, [w, h]) => BrowserWindow.getAllWindows()[0].setContentSize(w, h), [width, height]);
/** Goes to an address in the boss tab in front, and waits for the page to be there. */
const goTo = async (url) => {
  await $('play-address').fill(url);
  // Diagnostic: the address box and the tabs as Enter is pressed (only more is recorded).
  const before = await win.evaluate(() => ({ value: document.querySelector('[data-testid="play-address"]')?.value, disabled: document.querySelector('[data-testid="play-address"]')?.disabled, tabs: [...document.querySelectorAll('[data-testid="play-tab"]')].map((one) => `${one.dataset.tab}:${one.getAttribute('aria-selected')}`) }));
  await $('play-address').press('Enter');
  await app.evaluate(
    async ({ BrowserWindow }, wanted) => {
      for (let waited = 0; waited < 10_000; waited += 100) {
        const view = BrowserWindow.getAllWindows()[0].contentView.children.find((one) => one.webContents && one.webContents.getURL() === wanted && !one.webContents.isLoading());
        if (view) return;
        await new Promise((resolve) => setTimeout(resolve, 100));
      }
      // Diagnostic: what each view held when it gave up (only more is recorded).
      const views = BrowserWindow.getAllWindows()[0].contentView.children.filter((one) => one.webContents).map((one) => `${one.webContents.getURL() || '(empty)'}${one.webContents.isLoading() ? ' (loading)' : ''}`);
      throw new Error(`the page did not load: ${wanted}; views: ${views.join(' | ') || 'none'}`);
    },
    url,
  ).catch((error) => {
    throw new Error(`${error.message}; before Enter: ${JSON.stringify(before)}`);
  });
  await sleep(400);
};

let exitCode = 0;
try {
  const env = { ...process.env, LOCALAPPDATA: path.join(work, 'localappdata') };
  for (const name of Object.keys(env)) if (name.toUpperCase() === 'PATH') env.PATH = `${bin};${env[name]}`;
  for (const name of Object.keys(env)) if (name.toUpperCase() === 'PATH' && name !== 'PATH') delete env[name];
  delete env.ELECTRON_RENDERER_URL;
  app = await electron.launch({ playShown: true, executablePath: createRequire(import.meta.url)('electron'), args: [root, `--profile=${profile}`], env, timeout: 60_000 });
  win = await app.firstWindow({ timeout: 30_000 });
  await win.locator('[data-testid="connection"][data-state="live"][data-ready="true"]').waitFor({ timeout: 20_000 });
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setPosition(20, 10));
  await size(1366, 768);
  access = await win.evaluate(() => window.ludynShell.getApiAccess());
  if ((await $('notice').count()) > 0) await $('notice').locator('.button--quiet').click();
  const projectId = (await api('POST', '/projects', { folderPath: project })).body.id;
  await api('PATCH', `/projects/${projectId}`, { isOpen: true });
  await api('PATCH', '/workspace', { activeProjectId: projectId });
  await win.reload();
  await win.locator('[data-testid="connection"][data-state="live"][data-ready="true"]').waitFor({ timeout: 20_000 });
  // A notice over the page (the quick note's key taken by another LUDYN on this computer) is not part of the frame.
  if ((await $('notice').count()) > 0) await $('notice').locator('.button--quiet').click();
  for (const member of (await api('GET', `/projects/${projectId}/members`)).body.items ?? []) await api('DELETE', `/members/${member.id}`);
  await $('open-play').click();
  await $('play-page').waitFor();
  await $('play-empty-open-boss').click();
  await win.locator('[data-testid="play-tab"]').first().waitFor({ timeout: 10_000 });
  await goTo(`${origin}/art/forest-keeper`);

  // 1. The title bar's 釘到美術參考: the pane beside the page (the page keeps at least 360 px), what the page shows, the
  //    source filled in from what it says; no board yet: a name for one.
  await $('play-pin').click();
  await $('pin-pane').waitFor({ timeout: 10_000 });
  const pane = await win.evaluate(() => ({
    pane: Math.round(document.querySelector('[data-testid="pin-pane"]').getBoundingClientRect().width),
    web: Math.round(document.querySelector('[data-testid="play-web"]').getBoundingClientRect().width),
  }));
  assert.equal(pane.pane, 340, 'the pane is 340 px');
  assert.ok(pane.web >= 360, `the page keeps at least 360 px (${pane.web})`);
  assert.equal(await $('pin-what-picture').count(), 0, 'from the title bar: what the page shows (no picture was chosen)');
  assert.equal(await $('pin-what-page').isChecked(), true);
  assert.deepEqual(
    [await $('pin-url').inputValue(), await $('pin-site').inputValue(), await $('pin-author').inputValue(), await $('pin-license').inputValue()],
    [`${origin}/art/forest-keeper`, 'ArtShelf', 'Mira Lane', 'ccby'],
    'the source as the page says it',
  );
  assert.equal(await $('pin-no-ai').count(), 0, 'nothing said about AI: no block');
  assert.equal(await win.locator('[data-testid="pin-pane"] .button--primary').innerText(), '釘上去');
  await shot('01-pin-page');
  passed(`resizable: ${await checkPanel(win, { panel: 'play.pin', box: '[data-testid="pin-pane"]', side: 'right', def: 340 })}`);
  await $('pin-new-board').fill('角色');
  await $('pin-take').fill('取它的光');
  await $('pin-it').click();
  await $('pin-done').waitFor({ timeout: 10_000 });
  assert.match(await $('pin-done').innerText(), /釘到「角色」的還沒分組/);
  const board = (await api('GET', `/projects/${projectId}/art-boards`)).body.boards[0];
  const first = (await api('GET', `/art-boards/${board.id}`)).body.refs[0];
  assert.deepEqual([first.kind, first.origin, first.url, first.site, first.author, first.license, first.take, first.noAi, first.directionId], ['image', 'web', `${origin}/art/forest-keeper`, 'ArtShelf', 'Mira Lane', 'ccby', '取它的光', false, null]);
  assert.ok(existsSync(path.join(profile, 'projects', projectId, 'shared', 'art-reference', first.file)), 'the picture is in art-reference');
  assert.equal(readFileSync(path.join(profile, 'projects', projectId, 'shared', 'art-reference', first.file)).subarray(1, 4).toString(), 'PNG', 'what the page showed, as a PNG');
  await shot('02-pinned');
  passed(`釘到美術參考: the 340 px pane beside the page (page ${pane.web} px), the source filled in from the page (ArtShelf, Mira Lane, CC BY 4.0); 釘上去 made 角色 and pinned what the page shows with its source`);
  await $('pin-close').click();

  // 2. The picture's right click: 把這張圖釘到美術參考 is the only item; it opens the pane with that picture.
  await app.evaluate(({ Menu }) => {
    const original = Menu.buildFromTemplate.bind(Menu);
    Menu.buildFromTemplate = (template) => {
      globalThis.__pinMenu = template;
      const menu = original(template);
      menu.popup = () => {};
      return menu;
    };
  });
  await app.evaluate(({ BrowserWindow }, wanted) => {
    const view = BrowserWindow.getAllWindows()[0].contentView.children.find((one) => one.webContents && one.webContents.getURL() === wanted);
    view.webContents.sendInputEvent({ type: 'mouseDown', x: 120, y: 120, button: 'right', clickCount: 1 });
    view.webContents.sendInputEvent({ type: 'mouseUp', x: 120, y: 120, button: 'right', clickCount: 1 });
  }, `${origin}/art/forest-keeper`);
  const labels = await app.evaluate(async () => {
    for (let waited = 0; waited < 5000 && !globalThis.__pinMenu; waited += 100) await new Promise((resolve) => setTimeout(resolve, 100));
    return (globalThis.__pinMenu ?? []).map((item) => item.label);
  });
  assert.deepEqual(labels, ['把這張圖釘到美術參考'], 'one item, no comment, no place on the page');
  await app.evaluate(() => globalThis.__pinMenu[0].click());
  await $('pin-pane').waitFor({ timeout: 10_000 });
  assert.equal(await $('pin-what-picture').isChecked(), true, 'the picture chosen');
  assert.equal(await $('pin-board').inputValue(), board.id);
  await shot('03-pin-picture');
  await $('pin-it').click();
  await $('pin-done').waitFor({ timeout: 10_000 });
  const second = (await api('GET', `/art-boards/${board.id}`)).body.refs[1];
  assert.equal(second.file, 'keeper.png', 'named after the picture');
  assert.ok(readFileSync(path.join(profile, 'projects', projectId, 'shared', 'art-reference', 'keeper.png')).equals(keeper), 'the picture itself, byte for byte');
  assert.equal(second.url, `${origin}/art/forest-keeper`, 'its source is the page it was on');
  passed('the right click on the picture: 把這張圖釘到美術參考 (the only item); the pane with 這張圖 chosen; the picture itself kept (byte for byte), its source the page');
  await $('pin-close').click();

  // 3. A page that says noai (a meta) and one whose header says noimageai: the block says so; the card is marked 不同意 AI 使用.
  for (const [address, how] of [[`${origin}/art/no-ai`, 'meta'], [`${origin}/art/header`, 'X-Robots-Tag']]) {
    await goTo(address);
    await $('play-pin').click();
    await $('pin-pane').waitFor({ timeout: 10_000 });
    assert.equal(await $('pin-no-ai').getAttribute('data-why'), 'page', `${how}: the page's own mark`);
    assert.equal(await $('pin-no-ai').innerText(), '這一頁標明不同意作品被 AI 使用。你可以照樣釘；卡片會標出來，隊員不讀、不分析這張。');
    assert.equal(await $('pin-license').inputValue(), 'unknown', 'nothing said about the licence: not known');
    if (how === 'meta') await shot('04-pin-no-ai');
    await $('pin-it').click();
    await $('pin-done').waitFor({ timeout: 10_000 });
    await $('pin-close').click();
  }
  const refs = (await api('GET', `/art-boards/${board.id}`)).body.refs;
  assert.deepEqual(refs.map((one) => [one.noAi, one.noAiPage]), [[false, false], [false, false], [true, true], [true, true]]);
  passed('a page with a noai meta and one with an X-Robots-Tag noimageai: the pane says the page does not agree; pinned all the same, marked');

  // 4. 打開這張美術參考: 企劃室's 美術參考 tab at that board; the marked cards say 不同意 AI 使用.
  await $('play-pin').click();
  await $('pin-pane').waitFor({ timeout: 10_000 });
  await $('pin-cancel').click();
  await $('pin-pane').waitFor({ state: 'detached' });
  await goTo(`${origin}/art/forest-keeper`);
  await $('play-pin').click();
  await $('pin-it').click();
  await $('pin-open-board').click();
  await $('planning-head').waitFor({ timeout: 10_000 });
  assert.equal(await $('planning-tab-art').getAttribute('aria-selected'), 'true');
  assert.equal(await win.locator(`[data-testid="art-board-chip"][data-board="${board.id}"]`).getAttribute('aria-pressed'), 'true');
  await win.locator('[data-testid="art-card"]').nth(4).waitFor({ timeout: 10_000 });
  assert.deepEqual(await win.locator('[data-testid="art-card-no-ai"]').allInnerTexts(), ['不同意 AI 使用', '不同意 AI 使用']);
  await shot('05-board-after-pins');
  passed('打開這張美術參考: 企劃室, 美術參考 tab, that board; five cards; the two from marked pages say 不同意 AI 使用');

  // 5. Only LUDYN's own window pins: the same call made as a member's client (with the revision header) is refused.
  const asMember = await api('POST', `/art-boards/${board.id}/pins`, { picture: keeper.toString('base64'), fileName: 'x.png', url: `${origin}/art/forest-keeper` }, { 'ludyn-api-revision': '1' });
  assert.equal(asMember.status, 403);
  assert.equal(asMember.body.error?.code ?? asMember.body.code, 'window_only');
  assert.equal((await api('GET', `/art-boards/${board.id}`)).body.refs.length, 5, 'nothing pinned');
  passed('a pin made as a member is refused (403 window_only); the board unchanged');

  // 6. 860x540: the pane and 釘上去 seen without scrolling the page; the page keeps at least 360 px.
  await $('open-play').click().catch(async () => {
    await $('rail-more').click();
    await win.locator('[data-testid="rail-more-menu"] [data-testid="open-play"]').click();
  });
  await $('play-page').waitFor();
  await size(860, 540);
  await sleep(600);
  if ((await $('open-play').count()) === 0 && (await $('play-page').count()) === 0) throw new Error('the play page went away');
  // Under 1100 px 釘到美術參考 is in the head's ⋯ (with 用外部瀏覽器開), so the head has no sideways scroll.
  assert.equal(await $('play-pin').isVisible(), false, 'not in the head at 860');
  await $('play-more').click();
  await $('play-more-pin').click();
  await $('pin-pane').waitFor({ timeout: 10_000 });
  const narrow = await win.evaluate(() => {
    const box = (selector) => document.querySelector(selector).getBoundingClientRect();
    return { web: Math.round(box('[data-testid="play-web"]').width), button: box('[data-testid="pin-it"]').bottom, view: innerHeight };
  });
  assert.ok(narrow.web >= 360, `860: the page keeps at least 360 px (${narrow.web})`);
  assert.ok(narrow.button <= narrow.view, `860: 釘上去 in sight (${Math.round(narrow.button)} of ${narrow.view})`);
  await shot('06-pin-860');
  passed(`860x540: the page ${narrow.web} px, 釘上去 in sight without scrolling`);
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
console.log(exitCode === 0 ? `art pin: ${step} steps ok; pictures in ${shotsDir}` : 'art pin: FAILED');
process.exit(exitCode);
