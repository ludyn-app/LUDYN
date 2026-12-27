// Fix notes 回報 in the real app.
//
//   node scripts/smoke-fix-notes.mjs [--shots <folder>]
//
// CLIs are stand-ins; the clipboard is stood in for in the page; the folder is never opened for real. Everything is in a
// temporary folder. The pictures are read back from the notes' own files, pixel by pixel, in the page.

import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import http from 'node:http';
import { createRequire } from 'node:module';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { parseArgs } from 'node:util';
import { electron } from './lib/electron.mjs';

const root = path.resolve(import.meta.dirname, '..');
const { values: options } = parseArgs({ options: { shots: { type: 'string' } } });
const shotsDir = path.resolve(root, options.shots ?? path.join(os.tmpdir(), 'ludyn-fix-notes-shots'));
const work = mkdtempSync(path.join(os.tmpdir(), 'ludyn-fix-notes-smoke-'));
const [profile, bin, game, local, home] = ['profile', 'bin', 'castle-game', 'local', 'home'].map((name) => path.join(work, name));
for (const folder of [shotsDir, profile, bin, game, local, path.join(home, 'Documents')]) mkdirSync(folder, { recursive: true });
writeFileSync(path.join(game, 'package.json'), '{}');
writeFileSync(path.join(bin, 'fake-cli-claude.mjs'), `Object.assign(process.env, { FAKECLI_PERSONA: 'claude', FAKECLI_TRANSCRIPT: '1' });\nawait import(${JSON.stringify(pathToFileURL(path.join(root, 'tests', 'fixtures', 'fake-cli.mjs')).href)});\n`);
writeFileSync(path.join(bin, 'claude.cmd'), ['@echo off', '"%~dp0\\node.exe" "%~dp0\\fake-cli-claude.mjs" %*', ''].join('\r\n'));
writeFileSync(path.join(profile, 'settings.jsonc'), JSON.stringify({ 'cli.claudeCodePath': path.join(bin, 'claude.cmd'), 'language.interface': 'zh-TW', 'appearance.splash': false, 'appearance.theme': 'light' }));
const env = { ...process.env, LOCALAPPDATA: local, USERPROFILE: home, CLAUDE_CONFIG_DIR: path.join(home, '.claude') };
delete env.ELECTRON_RENDERER_URL;
const notesDir = path.join(profile, 'fix-notes');

let step = 0;
const passed = (text) => console.log(`  ok ${String(++step).padStart(2)}  ${text}`);
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
async function until(read, accept, what, timeoutMs = 15_000) {
  const deadline = Date.now() + timeoutMs;
  let last;
  do {
    last = await read();
    if (accept(last)) return last;
    await sleep(120);
  } while (Date.now() < deadline);
  throw new Error(`Timed out waiting for ${what}. Last: ${JSON.stringify(last)?.slice(0, 1500)}`);
}

// The game of the play window: one plain colour, so that it can be found in the picture.
const server = http.createServer((_request, response) => response.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' }).end('<!doctype html><title>我的遊戲</title><body style="margin:0;background:#12ab34">'));
await new Promise((done) => server.listen(0, '127.0.0.1', done));
const gameUrl = `http://127.0.0.1:${server.address().port}/`;

let app;
let page;
let access;
let exitCode = 0;
const $ = (id) => page.locator(`[data-testid="${id}"]`);
const open = async (args = []) => {
  app = await electron.launch({ playShown: true, executablePath: createRequire(import.meta.url)('electron'), args: [root, `--profile=${profile}`, ...args], env, timeout: 60_000, colorScheme: null });
  page = await app.firstWindow({ timeout: 30_000 });
  await page.locator('[data-testid="connection"][data-state="live"][data-ready="true"]').waitFor({ timeout: 30_000 });
  access = await page.evaluate(() => window.ludynShell.getApiAccess());
};
const size = async (width, height) => {
  await app.evaluate(({ BrowserWindow }, [w, h]) => BrowserWindow.getAllWindows()[0].setBounds({ x: 10, y: 10, width: w, height: h }), [width, height]);
  await sleep(500);
};
const api = async (method, route, body) => {
  const response = await fetch(access.baseUrl + route, { method, headers: { Authorization: `Bearer ${access.token}`, 'Content-Type': 'application/json' }, body: body === undefined ? undefined : JSON.stringify(body) });
  const text = await response.text();
  if (!response.ok) throw new Error(`${method} ${route} -> ${response.status} ${text}`);
  return text ? JSON.parse(text) : null;
};
const shot = (name) => page.screenshot({ path: path.join(shotsDir, `${name}.png`) });
const standClipboard = () =>
  page.evaluate(() => {
    window.copied = [];
    Object.defineProperty(navigator, 'clipboard', { value: { writeText: async (text) => void window.copied.push(text) }, configurable: true });
  });
/** Colours of a note's picture at shares of its width and height, and its size. */
const colours = (n, which, at) =>
  page.evaluate(
    async ([base64, points]) => {
      const image = new Image();
      image.src = `data:image/png;base64,${base64}`;
      await image.decode();
      const canvas = document.createElement('canvas');
      [canvas.width, canvas.height] = [image.naturalWidth, image.naturalHeight];
      const pen = canvas.getContext('2d');
      pen.drawImage(image, 0, 0);
      return { width: canvas.width, height: canvas.height, at: points.map(([x, y]) => [...pen.getImageData(Math.round(x * canvas.width), Math.round(y * canvas.height), 1, 1).data].slice(0, 3)) };
    },
    [readFileSync(path.join(notesDir, String(n), `${which}.png`)).toString('base64'), at],
  );
/** One picture's pixels inside a box (shares) that are not the colour most of the box has. */
const oddOnes = (n, which, box) =>
  page.evaluate(
    async ([base64, [x, y, w, h]]) => {
      const image = new Image();
      image.src = `data:image/png;base64,${base64}`;
      await image.decode();
      const canvas = document.createElement('canvas');
      [canvas.width, canvas.height] = [image.naturalWidth, image.naturalHeight];
      const pen = canvas.getContext('2d');
      pen.drawImage(image, 0, 0);
      const data = pen.getImageData(Math.ceil(x * canvas.width) + 1, Math.ceil(y * canvas.height) + 1, Math.floor(w * canvas.width) - 2, Math.floor(h * canvas.height) - 2).data;
      let odd = 0;
      for (let i = 4; i < data.length; i += 4) if (data[i] !== data[0] || data[i + 1] !== data[1] || data[i + 2] !== data[2]) odd++;
      return odd;
    },
    [readFileSync(path.join(notesDir, String(n), `${which}.png`)).toString('base64'), box],
  );
const layerBox = async () => {
  await $('fix-note-layer').waitFor({ timeout: 10_000 });
  await sleep(150);
  return $('fix-note-layer').boundingBox();
};
/** Drags on the picture between two points given as shares of it. */
const drag = async (from, to) => {
  const box = await layerBox();
  await page.mouse.move(box.x + from[0] * box.width, box.y + from[1] * box.height);
  await page.mouse.down();
  await page.mouse.move(box.x + ((from[0] + to[0]) / 2) * box.width, box.y + ((from[1] + to[1]) / 2) * box.height, { steps: 4 });
  await page.mouse.move(box.x + to[0] * box.width, box.y + to[1] * box.height, { steps: 4 });
  await page.mouse.up();
};
/** Where something on LUDYN's screen is, in shares of the window. */
const placeOf = async (locator) => {
  const box = await locator.boundingBox();
  const window_ = await page.evaluate(() => [innerWidth, innerHeight]);
  return { x: box.x / window_[0], y: box.y / window_[1], w: box.width / window_[0], h: box.height / window_[1] };
};
const around = async (locator, by = 0.006) => {
  const { x, y, w, h } = await placeOf(locator);
  return [[Math.max(0.001, x - by), Math.max(0.001, y - by)], [Math.min(0.999, x + w + by), Math.min(0.999, y + h + by)]];
};
const numbers = () => (existsSync(notesDir) ? readdirSync(notesDir).filter((name) => /^\d+$/.test(name)).map(Number).sort((a, b) => a - b) : []);

try {
  console.log('Before there is a project');
  await open();
  await size(860, 700);
  await standClipboard();
  await page.keyboard.press('F9');
  await $('fix-note-view').waitFor({ timeout: 10_000 });
  const inside = await page.evaluate(() => {
    const area = navigator.windowControlsOverlay?.getTitlebarAreaRect?.();
    const ends = [...document.querySelectorAll('.fixnote__head > *')].map((one) => one.getBoundingClientRect()).filter((one) => one.width > 0);
    return { right: Math.max(...ends.map((one) => one.right)), room: area && area.width ? area.x + area.width : innerWidth, wide: document.querySelector('.fixnote').scrollWidth <= innerWidth };
  });
  assert.ok(inside.right <= inside.room + 1 && inside.wide, `the top of the marking screen is clear of the window's own buttons at 860: ${JSON.stringify(inside)}`);
  await shot('01-no-project-860');
  // The keyboard alone: a box with the arrows and Enter, the words, Ctrl+Enter.
  await $('fix-note-layer').focus();
  for (const key of ['ArrowLeft', 'ArrowUp', 'Enter', 'ArrowRight', 'ArrowRight', 'ArrowRight', 'ArrowDown', 'ArrowDown', 'ArrowDown', 'Enter']) await page.keyboard.press(key);
  await $('fix-note-mark-words').waitFor({ timeout: 5000 });
  await page.keyboard.type('keyboard only');
  await page.keyboard.press('F9');
  assert.equal(await $('fix-note-view').count(), 1, 'F9 again takes no second picture');
  await page.keyboard.press('Control+Enter');
  await $('fix-note-said').waitFor({ timeout: 10_000 });
  assert.equal(await $('fix-note-said').innerText(), '存在這台電腦了，回報 1');
  assert.deepEqual(readdirSync(path.join(notesDir, '1')).sort(), ['clean.png', 'note.json', 'note.md', 'picture.png']);
  passed('860x700, no project yet, the keyboard alone: a note is kept, its four files are there');

  // ---- a member with a terminal ------------------------------------------------------------------------------------------------
  const project = await api('POST', '/projects', { folderPath: game });
  await api('PATCH', `/projects/${project.id}`, { name: '秘密城堡', isOpen: true });
  for (const one of (await api('GET', `/projects/${project.id}/members`)).items) await api('DELETE', `/members/${one.id}`);
  const member = (await api('POST', `/projects/${project.id}/members`, { roleId: 'engineer', cli: 'claude-code', name: '小明明' })).id;
  await api('POST', `/members/${member}/sessions`, { mode: 'fresh' });
  await until(() => api('GET', `/members/${member}`), (one) => one.now?.running === true, 'the member to start', 20_000);
  await size(1366, 768);
  await page.reload();
  await page.locator('[data-testid="connection"][data-state="live"][data-ready="true"]').waitFor({ timeout: 30_000 });
  await standClipboard();

  console.log('An open menu');
  if ((await page.locator('[data-testid="pane"]').count()) === 0) await page.evaluate(() => document.querySelector('[data-testid="tab-project-menu"]')?.click());
  const menu = $('tab-project-menu-items');
  if (!(await menu.isVisible().catch(() => false))) await $('tab-project-menu').click();
  await menu.waitFor({ timeout: 5000 });
  const menuAt = await placeOf(menu);
  await page.mouse.move(700, 600);
  const pressed = Date.now();
  await page.keyboard.press('F9');
  await $('fix-note-layer').waitFor({ timeout: 10_000 });
  const tookMs = Date.now() - pressed;
  assert.ok(await menu.isVisible(), 'the menu is still open under the marking screen');
  await drag([menuAt.x - 0.004, menuAt.y - 0.004], [menuAt.x + menuAt.w + 0.004, menuAt.y + menuAt.h + 0.004]);
  await $('fix-note-mark-words').waitFor({ timeout: 5000 });
  await page.keyboard.type('menu too wide');
  await shot('02-marking-a-menu');
  await $('fix-note-keep').click();
  await $('fix-note-said').waitFor({ timeout: 10_000 });
  assert.equal(await $('fix-note-view').count(), 0);
  assert.ok(await menu.isVisible(), 'and after it is kept');
  // The same window taken by the test, with the menu open: the menu's place is the same in both, so it is in the picture.
  const live = await page.evaluate(async ([x, y, w, h]) => {
    const image = new Image();
    image.src = await window.ludynShell.captureRegion({ x: 0, y: 0, width: innerWidth, height: innerHeight });
    await image.decode();
    const canvas = document.createElement('canvas');
    [canvas.width, canvas.height] = [image.naturalWidth, image.naturalHeight];
    const pen = canvas.getContext('2d');
    pen.drawImage(image, 0, 0);
    const points = [];
    for (let i = 1; i < 8; i++) for (let j = 1; j < 8; j++) points.push([x + (w * i) / 8, y + (h * j) / 8]);
    return { points, at: points.map(([px, py]) => [...pen.getImageData(Math.round(px * canvas.width), Math.round(py * canvas.height), 1, 1).data].slice(0, 3)) };
  }, [menuAt.x, menuAt.y, menuAt.w, menuAt.h]);
  const kept = await colours(2, 'clean', live.points);
  const same = kept.at.filter((one, index) => one.every((value, channel) => Math.abs(value - live.at[index][channel]) <= 6)).length;
  assert.ok(same >= 46, `the menu is in the picture: ${same} of 49 points the same`);
  passed(`an open menu is in the picture and still open after it is kept (the marking screen was there ${tookMs} ms after F9)`);
  await page.keyboard.press('Escape');

  console.log('Half a line in the terminal');
  const row = page.locator(`[data-testid="member"][data-member="${member}"], .member[data-member="${member}"]`).first();
  if (await row.count()) await row.click();
  const pane = page.locator(`[data-testid="pane"][data-member="${member}"]`);
  await pane.waitFor({ timeout: 10_000 });
  const drawer = pane.locator('[data-testid="terminal-drawer-toggle"]');
  if ((await drawer.getAttribute('aria-expanded')) !== 'true') await drawer.click();
  await pane.locator('.xterm-helper-textarea').focus();
  const before = await page.evaluate(() => window.__sent ?? null);
  assert.equal(before, null);
  await page.keyboard.type('half a li');
  await sleep(400);
  const textNow = () => pane.locator('.xterm-rows').innerText();
  const shown = await textNow();
  assert.match(shown.replace(/\u00a0/g, ' '), /half a li/);
  await page.keyboard.press('F9');
  await drag([0.4, 0.3], [0.6, 0.5]);
  await $('fix-note-mark-words').waitFor({ timeout: 5000 });
  await page.keyboard.type('first note');
  await page.keyboard.press('Escape');
  await page.locator('[data-testid="fix-note-tool"][data-tool="arrow"]').click();
  await drag([0.75, 0.75], [0.65, 0.65]);
  await $('fix-note-mark-words').waitFor({ timeout: 5000 });
  await page.keyboard.type('second note');
  await $('fix-note-facts').click();
  const facts = await $('fix-note-facts-list').innerText();
  assert.ok(!/秘密城堡|小明明|castle-game|half a li/.test(facts), facts);
  await shot('03-two-marks-and-what-goes');
  await page.keyboard.press('Control+Enter');
  await $('fix-note-said').waitFor({ timeout: 10_000 });
  await page.keyboard.type('ne');
  await sleep(400);
  assert.match((await textNow()).replace(/\u00a0/g, ' '), /half a line(?! *\S*(first|second))/, 'the line goes on where it was, with nothing more in it');
  const record = readFileSync(path.join(notesDir, '3', 'note.md'), 'utf8');
  assert.match(record, /標記 1（框[^\n]*：first note/);
  assert.match(record, /標記 2（箭頭[^\n]*：second note/);
  const all3 = record + readFileSync(path.join(notesDir, '3', 'note.json'), 'utf8');
  assert.ok(!/秘密城堡|小明明|castle-game|half a li|Users|_[0-9a-z]{20}/.test(all3), all3);
  passed('half a line in the terminal is still there and can be gone on with; two marks, the same numbers in note.md; no project, member, path or typed word in the record');

  // ---- covering ----------------------------------------------------------------------------------------------------------------
  console.log('Covering');
  await page.keyboard.press('F9');
  const crew = await placeOf(row);
  await drag(...(await around(row, 0.004)));
  await $('fix-note-mark-words').fill('這一格');
  await page.keyboard.press('Escape');
  await page.locator('[data-testid="fix-note-tool"][data-tool="cover"]').click();
  await drag([crew.x + 0.002, crew.y + 0.002], [crew.x + crew.w - 0.002, crew.y + crew.h - 0.002]);
  await $('fix-note-cover').waitFor({ timeout: 5000 });
  await shot('04-covered');
  await $('fix-note-keep').click();
  await $('fix-note-said').waitFor({ timeout: 10_000 });
  const covered = JSON.parse(readFileSync(path.join(notesDir, '4', 'note.json'), 'utf8'));
  const area = covered.covers[0];
  assert.equal(await oddOnes(4, 'clean', [area.x, area.y, area.w, area.h]), 0, 'one colour where it is covered');
  assert.deepEqual(covered.marks[0].parts, [], 'and no code of what lies there');
  assert.deepEqual(readdirSync(path.join(notesDir, '4')).sort(), ['clean.png', 'note.json', 'note.md', 'picture.png'], 'and no third picture');
  passed('a covered part is one colour in the picture kept, with no code of what was under it');

  // ---- the list --------------------------------------------------------------------------------------------------------------------
  console.log('The list');
  await $('fix-note-list-open').click();
  await page.locator('[data-testid="fix-note-row"]').nth(3).waitFor({ timeout: 10_000 });
  writeFileSync(path.join(notesDir, '2', 'reply.md'), '選單改窄了');
  await page.locator('[data-testid="fix-note-row"][data-n="1"] [data-testid="fix-note-state"]').click();
  await page.locator('[data-testid="fix-note-row"][data-n="1"][data-state="done"]').waitFor({ timeout: 5000 });
  await page.locator('[data-testid="fix-note-row"][data-n="2"] [data-testid="fix-note-reply"]').waitFor({ timeout: 5000 });
  assert.equal(await page.locator('[data-testid="fix-note-row"][data-n="2"]').getAttribute('data-state'), 'open', 'a reply does not make it done');
  await $('fix-note-pick-open').check();
  await until(() => page.locator('.fixcard__thumb img').count(), (count) => count === 4, 'the four small pictures');
  await shot('05-list');
  await $('fix-note-copy').click();
  const copied = await until(() => page.evaluate(() => window.copied.at(-1) ?? ''), (text) => text !== '', 'the copied text');
  const paths = copied.split('\n').filter((line) => /note\.md$/.test(line));
  assert.equal(paths.length, 3);
  for (const one of paths) assert.ok(existsSync(one) && existsSync(path.join(path.dirname(one), 'picture.png')), one);
  assert.ok(/- 標記 1: menu too wide/.test(copied), copied);
  passed('done and to do, a reply shown, the ones to do copied with paths that exist');

  // Opened again: a word changed, one more covered; then deleted.
  await page.locator('[data-testid="fix-note-row"][data-n="3"] [data-testid="fix-note-edit"]').click();
  await page.locator('[data-testid="fix-note-tool"][data-tool="cover"]').click();
  await drag([0.42, 0.32], [0.58, 0.48]);
  await $('fix-note-words-open').click();
  await $('fix-note-words').fill('整體再鬆一點');
  await page.keyboard.press('Control+Enter');
  await until(() => Promise.resolve(JSON.parse(readFileSync(path.join(notesDir, '3', 'note.json'), 'utf8'))), (note) => note.revision === 2, 'the change to be written');
  assert.equal(await oddOnes(3, 'clean', [0.42, 0.32, 0.16, 0.16]), 0);
  assert.match(readFileSync(path.join(notesDir, '3', 'note.md'), 'utf8'), /整體的意見：整體再鬆一點/);
  await page.locator('[data-testid="fix-note-row"][data-n="3"] [data-testid="fix-note-row-delete"]').click();
  await $('fix-note-row-delete-yes').click();
  await page.locator('[data-testid="fix-note-row"][data-n="3"]').waitFor({ state: 'detached', timeout: 5000 });
  assert.deepEqual(numbers(), [1, 2, 4]);
  passed('opened again: a word and one more covered, written over; deleted after asking');

  // ---- it cannot be written ---------------------------------------------------------------------------------------------------------
  console.log('A folder that cannot be written to');
  renameSync(notesDir, `${notesDir}-aside`);
  writeFileSync(notesDir, 'in the way');
  await page.keyboard.press('F9');
  await drag([0.3, 0.3], [0.5, 0.5]);
  await $('fix-note-mark-words').fill('這句不能不見');
  await page.keyboard.press('Control+Enter');
  await $('fix-note-problem').waitFor({ timeout: 10_000 });
  assert.match(await $('fix-note-problem').innerText(), /寫不進資料夾/);
  assert.equal(await $('fix-note-mark-words').inputValue(), '這句不能不見');
  await shot('06-cannot-be-written');
  rmSync(notesDir);
  renameSync(`${notesDir}-aside`, notesDir);
  await page.keyboard.press('Control+Enter');
  await $('fix-note-said').waitFor({ timeout: 10_000 });
  assert.deepEqual(numbers(), [1, 2, 4, 5]);
  passed('it says so, the mark and the words stay, and pressed again it is kept');

  // Esc: asked only when there is something to lose.
  await page.keyboard.press('F9');
  await layerBox();
  await page.keyboard.press('Escape');
  await $('fix-note-view').waitFor({ state: 'detached', timeout: 5000 });
  await page.keyboard.press('F9');
  await drag([0.3, 0.3], [0.5, 0.5]);
  await page.keyboard.press('Escape');
  await page.keyboard.press('Escape');
  await $('fix-note-go').click();
  await $('fix-note-view').waitFor({ state: 'detached', timeout: 5000 });
  assert.deepEqual(numbers(), [1, 2, 4, 5]);
  passed('Esc closes it at once, or asks when something is drawn; nothing is kept');

  // Windows draws a button's name in a window of its own: the picture has it all the same, and the page does not keep it.
  await page.evaluate(() => {
    window.tips = [];
    new MutationObserver((changes) => changes.forEach((change) => change.addedNodes.forEach((node) => node.className === 'fixnote-tip' && window.tips.push({ text: node.textContent, node })))).observe(document.body, { childList: true });
  });
  await $('hold-all').hover();
  await sleep(900);
  await page.keyboard.press('F9');
  await layerBox();
  const tips = await page.evaluate(() => window.tips.map((one) => ({ text: one.text, left: one.node.isConnected })));
  assert.deepEqual(tips, [{ text: await $('hold-all').getAttribute('title'), left: false }]);
  await shot('10-name-in-the-picture');
  await page.keyboard.press('Escape');
  await $('fix-note-view').waitFor({ state: 'detached', timeout: 5000 });
  passed('the name shown under a resting pointer is in the picture, and gone from the page');

  // ---- the play window -------------------------------------------------------------------------------------------------------------
  console.log('The play window');
  await $('open-play').click();
  await $('play-new-tab').first().click();
  await $('play-new-boss-tab').click();
  await $('play-address').fill(gameUrl);
  await page.keyboard.press('Enter');
  await page.locator('[data-testid="play-tab"]').filter({ hasText: '我的遊戲' }).waitFor({ timeout: 10_000 });
  await sleep(800);
  const web = await placeOf($('play-web'));
  await page.mouse.move(40, 400);
  await $('fix-note-take').click();
  await drag([web.x + web.w * 0.3, web.y + web.h * 0.3], [web.x + web.w * 0.6, web.y + web.h * 0.6]);
  await $('fix-note-mark-words').fill('遊戲太綠');
  await shot('07-play-window');
  await page.keyboard.press('Control+Enter');
  await $('fix-note-said').waitFor({ timeout: 10_000 });
  const game6 = await colours(6, 'clean', [[0.02, 0.02], [0.5, 0.5], [0.98, 0.5], [0.5, 0.98], [0.98, 0.98]].map(([x, y]) => [web.x + web.w * x, web.y + web.h * y]));
  for (const one of game6.at) assert.ok(Math.abs(one[0] - 0x12) < 4 && Math.abs(one[1] - 0xab) < 4 && Math.abs(one[2] - 0x34) < 4, JSON.stringify(game6));
  // The view gives no picture: the place says so instead of looking empty.
  await app.evaluate(({ BrowserWindow }) => {
    for (const view of BrowserWindow.getAllWindows()[0].contentView.children) if (view.webContents?.getURL().startsWith('http://127.0.0.1')) view.webContents.capturePage = () => Promise.reject(new Error('no'));
  });
  await sleep(500);
  await $('fix-note-take').click();
  await layerBox();
  await shot('08-play-window-not-seen');
  await page.locator('[data-testid="fix-note-words-open"]').click();
  await $('fix-note-words').fill('拍不到');
  await page.keyboard.press('Control+Enter');
  await $('fix-note-said').waitFor({ timeout: 10_000 });
  // The line is there to be read: dark on the light place, across its middle.
  const line = [...Array(400).keys()].map((at) => [web.x + web.w * (0.4 + at / 2000), web.y + web.h * 0.5]);
  const read = (await colours(7, 'clean', line)).at.filter((one) => Math.max(...one) < 110).length;
  assert.ok(read > 8, `the line on the place not seen can be read: ${read} dark points`);
  passed('the game is in the picture, corner to corner; without one its place says, readably, that it cannot be captured');
  await app.close();

  // ---- other scalings ----------------------------------------------------------------------------------------------------------------
  console.log('125% and 150%');
  for (const scale of [1.25, 1.5]) {
    await open([`--force-device-scale-factor=${scale}`]);
    await size(1100, 700);
    const target = $('hold-all');
    await target.waitFor({ timeout: 10_000 });
    const at = await placeOf(target);
    await page.mouse.move(400, 400);
    await page.keyboard.press('F9');
    await drag(...(await around(target, 0.004)));
    await $('fix-note-mark-words').fill('這個鈕');
    if (scale === 1.5) await shot('09-at-150');
    await page.keyboard.press('Control+Enter');
    await $('fix-note-said').waitFor({ timeout: 10_000 });
    const n = numbers().at(-1);
    const note = JSON.parse(readFileSync(path.join(notesDir, String(n), 'note.json'), 'utf8'));
    const [mark] = note.marks;
    assert.ok(Math.abs(note.facts.scale - scale) < 0.02, String(note.facts.scale));
    assert.ok(mark.parts.some((part) => /hold-all/.test(part.code)), JSON.stringify(mark.parts));
    for (const [a, b] of [[mark.x + mark.w / 2, at.x + at.w / 2], [mark.y + mark.h / 2, at.y + at.h / 2]]) assert.ok(Math.abs(a - b) < 0.006, `${a} ${b}`);
    // In the marked picture the line runs where the mark says: the middle of the top edge is the mark's red.
    const drawn = await colours(n, 'picture', [[mark.x + mark.w * 0.6, mark.y + mark.h]]);
    const [red, green] = drawn.at[0];
    assert.ok(red > 180 && green < 130, `${scale}: ${JSON.stringify(drawn)}`);
    // 1102 x 1.25 is 1377.5: a pixel either way is rounding.
    assert.ok(Math.abs(drawn.width - note.facts.window.width * scale) <= scale, `${drawn.width} ${note.facts.window.width}`);
    passed(`${scale * 100}%: the mark is where the button is, in the record and in the picture`);
    await app.close();
  }
  console.log(`\n${step} passed. Shots: ${shotsDir}`);
} catch (error) {
  exitCode = 1;
  console.error(`\nFAILED after step ${step}:`, error);
  await shot('failed').catch(() => {});
} finally {
  await app?.close().catch(() => {});
  server.close();
  await sleep(500);
  rmSync(work, { recursive: true, force: true, maxRetries: 5, retryDelay: 300 });
  process.exit(exitCode);
}
