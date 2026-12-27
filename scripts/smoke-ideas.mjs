// 點子 entry, option A:
//   1. the rail item says 點子, with the bulb scrap; in English it says Bench;
//   2. the page title is 點子 {project};
//   3. the write and search boxes say 寫下一個點子（第一行是標題） and 搜尋點子;
//   4. a new project with no scrap: the empty state, one vermilion on the page (一口氣說);
//   5. 放上去 with nothing written moves the keyboard into the box and puts nothing; with words, a pile 第一堆 holds it;
//   6. no 構思 / 構思板 / 還沒分堆 on screen; no idea / ideas (any case) and no Not sorted yet in the English interface;
//   7. at 860x540 the rail folds the same two items into 更多 (指令單, 試玩窗).
//
//   node scripts/smoke-ideas.mjs --shots <folder>
//
// The CLIs are stand-ins; no member is started. Works on the formal and the development build.

import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import os from 'node:os';
import path from 'node:path';
import { parseArgs } from 'node:util';
import { electron } from './lib/electron.mjs';

const root = path.resolve(import.meta.dirname, '..');
const { values: options } = parseArgs({ options: { shots: { type: 'string' } } });
const shotsDir = path.resolve(root, options.shots ?? path.join(os.tmpdir(), 'ludyn-ideas'));
mkdirSync(shotsDir, { recursive: true });
rmSync(path.join(shotsDir, 'zz-failure.png'), { force: true });
const work = mkdtempSync(path.join(os.tmpdir(), 'ludyn-ideas-'));
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
let step = 0;
const passed = (text) => console.log(`  ok ${String(++step).padStart(2)}  ${text}`);
const measures = {};

const project = path.join(work, '城堡遊戲');
mkdirSync(project, { recursive: true });
const second = path.join(work, '星塵小鎮');
mkdirSync(second, { recursive: true });
const profile = path.join(work, 'profile');
mkdirSync(profile, { recursive: true });
const fakeCli = path.join(root, 'tests', 'fixtures', 'fake-cli.mjs');
const bin = path.join(work, 'bin');
mkdirSync(bin);
for (const [file, persona] of [['claude', 'claude'], ['codex', 'codex'], ['agy', 'agy']]) writeFileSync(path.join(bin, `${file}.cmd`), ['@echo off', `set "FAKECLI_PERSONA=${persona}"`, `"${process.execPath}" "${fakeCli}" %*`, ''].join('\r\n'));
writeFileSync(path.join(profile, 'settings.jsonc'), JSON.stringify({ 'cli.claudeCodePath': path.join(bin, 'claude.cmd'), 'cli.codexPath': path.join(bin, 'codex.cmd'), 'cli.antigravityPath': path.join(bin, 'agy.cmd') }, null, 2));

let app;
let win;
let access;
async function api(method, route, body) {
  const response = await fetch(access.baseUrl + route, { method, headers: { Authorization: `Bearer ${access.token}`, ...(body === undefined ? {} : { 'Content-Type': 'application/json' }) }, body: body === undefined ? undefined : JSON.stringify(body) });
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
  await win.screenshot({ path: path.join(shotsDir, `${name}.png`) });
};
const size = (width, height) => app.evaluate(({ BrowserWindow }, [w, h]) => BrowserWindow.getAllWindows()[0].setContentSize(w, h), [width, height]);
const live = () => win.locator('[data-testid="connection"][data-state="live"][data-ready="true"]').waitFor({ timeout: 20_000 });
const railWords = () => win.evaluate(() => [...document.querySelectorAll('[data-testid="rail"] .rail__item:not(.rail__item--more)')].map((item) => [item.dataset.testid, item.querySelector('.rail__label')?.textContent ?? '']));
const screenText = () => win.evaluate(() => document.body.innerText);
const openProject = async (projectId) => {
  await api('PATCH', `/projects/${projectId}`, { isOpen: true });
  await api('PATCH', '/workspace', { activeProjectId: projectId });
  await win.reload();
  await live();
  if ((await $('notice').count()) > 0) await $('notice').locator('.button--quiet').click();
};

let exitCode = 0;
try {
  const env = { ...process.env, LOCALAPPDATA: path.join(work, 'localappdata') };
  for (const name of Object.keys(env)) if (name.toUpperCase() === 'PATH') env.PATH = `${bin};${env[name]}`;
  for (const name of Object.keys(env)) if (name.toUpperCase() === 'PATH' && name !== 'PATH') delete env[name];
  delete env.ELECTRON_RENDERER_URL;
  app = await electron.launch({ executablePath: createRequire(import.meta.url)('electron'), args: [root, `--profile=${profile}`], env, timeout: 60_000 });
  win = await app.firstWindow({ timeout: 30_000 });
  await live();
  await win.evaluate(() => document.fonts.ready);
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setPosition(20, 10));
  await size(1366, 768);
  access = await win.evaluate(() => window.ludynShell.getApiAccess());
  await sleep(800);
  const projectId = (await api('POST', '/projects', { folderPath: project })).body.id;
  const secondId = (await api('POST', '/projects', { folderPath: second })).body.id;
  await openProject(projectId);

  // 1-4. The rail item 點子 with the bulb; the page 點子 城堡遊戲; the empty state; one vermilion.
  await $('open-bench').click();
  await $('bench-empty').waitFor({ timeout: 10_000 });
  const words = await railWords();
  measures.rail1366 = words;
  assert.deepEqual(words.find(([id]) => id === 'open-bench'), ['open-bench', '點子']);
  assert.equal(await $('open-bench').getAttribute('aria-current'), 'page');
  assert.equal(await win.locator('[data-testid="open-bench"] path').count() > 3, true, 'the bulb is drawn on the sticker');
  const title = (await win.locator('[data-testid="bench"] .board__head h2').innerText()).replace(/\s+/g, ' ').trim();
  assert.equal(title, '點子 城堡遊戲');
  const empty = await $('bench-empty').innerText();
  for (const line of ['這個專案還沒有點子', '想到什麼就寫下來：玩法、畫面、一句台詞都行，不用寫完整。一張紙片寫一個點子。', '點子可以分堆、擱著；想清楚了，挑幾張開工交給隊員做。', '第一張會放進「第一堆」，之後可以改名或搬到別堆。']) assert.ok(empty.includes(line), line);
  assert.equal(await $('bench-empty-box').getAttribute('placeholder'), '寫下一個點子（第一行是標題）');
  assert.equal(await $('bench-search').getAttribute('placeholder'), '搜尋點子');
  const vermilions = await win.locator('[data-testid="bench"] .button--primary').allInnerTexts();
  measures.vermilions = vermilions;
  assert.equal(vermilions.length, 1, `one vermilion: ${vermilions.join(', ')}`);
  assert.equal(await $('bench-empty-put').getAttribute('class'), 'button', '放上去 is plain');
  await shot('01-empty-1366');
  passed(`the rail item 點子 (bulb scrap, in front); the title 「${title}」; the empty state; the words in the boxes; one vermilion (${vermilions[0]})`);

  // 5. 放上去 with nothing: the keyboard in the box, nothing put; with words: a pile 第一堆 holds the scrap.
  await $('bench-empty-put').click();
  assert.equal(await win.evaluate(() => document.activeElement?.getAttribute('data-testid')), 'bench-empty-box');
  assert.equal((await api('GET', `/projects/${projectId}/bench`)).body.piles.length, 0, 'nothing put, no pile made');
  await $('bench-empty-box').fill('鏟子要分等級\n木鏟、鐵鏟、金鏟');
  await $('bench-empty-put').click();
  await $('bench-piles').waitFor({ timeout: 10_000 });
  const board = (await api('GET', `/projects/${projectId}/bench`)).body;
  assert.deepEqual(board.piles.map((pile) => [pile.name, pile.scraps.length]), [['第一堆', 1]]);
  assert.equal(await $('bench-empty').count(), 0);
  await shot('02-first-pile-1366');
  passed('放上去 with nothing: the keyboard moves into the box, nothing is put; with words: a pile 第一堆 holds the scrap, the usual page');

  // 6. Nothing old on screen; the English interface has Bench and no idea / ideas, no Not sorted yet.
  const zhText = await screenText();
  assert.ok(!/構思|還沒分堆/.test(zhText), 'no 構思 / 構思板 / 還沒分堆');
  await api('PATCH', '/settings?scope=global', { values: { 'language.interface': 'en' } });
  await win.reload();
  await live();
  await $('open-bench').click();
  await $('bench-piles').waitFor({ timeout: 10_000 });
  const enWords = await railWords();
  assert.deepEqual(enWords.find(([id]) => id === 'open-bench'), ['open-bench', 'Bench']);
  const enText = await screenText();
  measures.enHasIdea = /idea/i.test(enText);
  assert.ok(!/idea/i.test(enText) && !/not sorted yet/i.test(enText), 'no idea / ideas, no Not sorted yet');
  await openProject(secondId);
  await $('open-bench').click();
  await $('bench-empty').waitFor({ timeout: 10_000 });
  const enEmpty = await $('bench-empty').innerText();
  assert.ok(enEmpty.includes('Nothing on the Bench in this project yet') && enEmpty.includes('One thing per scrap.') && enEmpty.includes('First pile'));
  assert.ok(!/idea/i.test(await screenText()));
  await shot('03-empty-en');
  await api('PATCH', '/settings?scope=global', { values: { 'language.interface': 'zh-TW' } });
  await win.reload();
  await live();
  // A notice after the reload (for example another LUDYN on this computer already holds a global shortcut) takes height
  // from the rail; it is closed as after every other reload here, so the rail is measured as the user sees it then.
  if ((await $('notice').count()) > 0) await $('notice').locator('.button--quiet').click();
  passed('nothing old on screen; English: the rail says Bench, the empty state in English, no idea / ideas anywhere, no Not sorted yet');

  // 7. 860x540: the rail folds 指令單 and 試玩窗 into 更多, as before; the empty state fits.
  await size(860, 540);
  await sleep(600);
  await $('open-bench').click();
  await $('bench-empty').waitFor({ timeout: 10_000 });
  const folded = await win.evaluate(() => document.querySelector('[data-testid="rail"]').dataset.folded);
  const low = await railWords();
  measures.rail860 = { folded, low };
  // Three since the member outside every project joined the rail (Git, 指令單, 試玩窗), and the board too since 進度.
  assert.equal(folded, '3');
  assert.ok(!low.some(([id]) => id === 'open-run-sheet'), JSON.stringify(low));
  assert.equal(await win.evaluate(() => document.documentElement.scrollWidth > innerWidth), false);
  await shot('04-empty-860');
  await openProject(projectId);
  await $('open-bench').click();
  await $('bench-piles').waitFor({ timeout: 10_000 });
  await shot('05-first-pile-860');
  passed(`860x540: the rail folds two items into 更多 (指令單, 試玩窗), as before; the empty state and the page fit, no sideways scroll`);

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
}
console.log(exitCode === 0 ? `ideas: ${step} steps ok; pictures in ${shotsDir}` : 'ideas: FAILED');
process.exit(exitCode);
