// Checks the brain dump's second half in the window: a split by a side seat, stickers, dashed suggestions applied
// by a click, a choice question answered, put away, and the hand-over slip on the scrap. The rules and the answer
// checks are in tests/core/intake.test.ts; this checks what the page shows and that its buttons do it.
//
//   node scripts/smoke-intake.mjs                                     the compiled app in dist/
//   node scripts/smoke-intake.mjs --shots <folder>
//
// Replaced: the folder picker. CLIs are stand-ins only (the side seat is the stand-in's fixed answer), so no real
// Claude Code or Codex is started and no quota is used.

import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import os from 'node:os';
import path from 'node:path';
import { parseArgs } from 'node:util';
import { electron } from './lib/electron.mjs';
import { backToFirstScreen } from './lib/first-screen.mjs';

const root = path.resolve(import.meta.dirname, '..');
const { values: options } = parseArgs({ options: { exe: { type: 'string' }, shots: { type: 'string' } } });
const shotsDir = path.resolve(root, options.shots ?? path.join(os.tmpdir(), 'ludyn-intake-shots'));
mkdirSync(shotsDir, { recursive: true });
const workDir = mkdtempSync(path.join(os.tmpdir(), 'ludyn-intake-smoke-'));
const profile = path.join(workDir, 'profile');
const projectDir = path.join(workDir, 'castle-game');
mkdirSync(projectDir, { recursive: true });
mkdirSync(profile, { recursive: true });
spawnSync('git', ['init', '-q', '-b', 'main'], { cwd: projectDir });

const fakeCli = path.join(root, 'tests', 'fixtures', 'fake-cli.mjs');
const bin = path.join(workDir, 'bin');
mkdirSync(bin);
for (const name of ['claude', 'codex']) {
  writeFileSync(path.join(bin, `${name}.cmd`), ['@echo off', `set "FAKECLI_PERSONA=${name}"`, `"${process.execPath}" "${fakeCli}" %*`, ''].join('\r\n'));
}
writeFileSync(path.join(profile, 'settings.jsonc'), JSON.stringify({ 'cli.claudeCodePath': path.join(bin, 'claude.cmd'), 'cli.codexPath': path.join(bin, 'codex.cmd') }, null, 2));
const env = { ...process.env };
for (const name of Object.keys(env)) if (name.toUpperCase() === 'PATH') env.PATH = `${bin};${env[name]}`;
for (const name of Object.keys(env)) if (name.toUpperCase() === 'PATH' && name !== 'PATH') delete env[name];
env.LOCALAPPDATA = path.join(workDir, 'localappdata');
mkdirSync(env.LOCALAPPDATA, { recursive: true });
delete env.ELECTRON_RENDERER_URL;
const executablePath = options.exe ? path.resolve(root, options.exe) : createRequire(import.meta.url)('electron');
const args = [...(options.exe ? [] : [root]), `--profile=${profile}`];

let step = 0;
const passed = (condition, text) => console.log(`  ok ${String(++step).padStart(2)}  [${condition}] ${text}`);
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
async function until(read, accept, what, timeoutMs = 15_000) {
  const deadline = Date.now() + timeoutMs;
  let last;
  do {
    last = await read();
    if (accept(last)) return last;
    await sleep(100);
  } while (Date.now() < deadline);
  throw new Error(`Timed out waiting for ${what}. Last: ${JSON.stringify(last)?.slice(0, 400)}`);
}

let app;
let page;
let access;
const $ = (testId) => page.locator(`[data-testid="${testId}"]`);
const shot = (name) => page.screenshot({ path: path.join(shotsDir, `${name}.png`) });
async function api(method, route, body) {
  const response = await fetch(access.baseUrl + route, {
    method,
    headers: { Authorization: `Bearer ${access.token}`, ...(body === undefined ? {} : { 'Content-Type': 'application/json' }) },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const text = await response.text();
  if (!response.ok) throw new Error(`${method} ${route} -> ${response.status} ${text}`);
  return text ? JSON.parse(text) : undefined;
}
const card = (index) => page.locator('[data-testid="intake-item"]').nth(index);

let exitCode = 0;
try {
  app = await electron.launch({ executablePath, args, env });
  page = await app.firstWindow();
  await page.locator('[data-testid="connection"][data-state="live"][data-ready="true"]').waitFor({ timeout: 20_000 });
  await page.evaluate(() => document.fonts.ready);
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setBounds({ x: 20, y: 10, width: 1400, height: 1000 }));
  access = await page.evaluate(() => window.ludynShell.getApiAccess());
  await app.evaluate(({ dialog }, chosen) => {
    dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [chosen] });
  }, projectDir);
  await $('add-project').click();
  // The first screen seats a member by itself; it is removed so the first screen this smoke checks is back.
  await backToFirstScreen(page);
  const project = (await api('GET', '/projects')).items[0];
  const ideas = (await api('POST', `/projects/${project.id}/piles`, { name: '點子' })).id;
  const existing = (await api('POST', `/projects/${project.id}/scraps`, { pileId: ideas, body: '背包上限 30 格' })).id;

  console.log('A split by a side seat');
  await $('open-bench').click();
  await $('bench').waitFor();
  await $('bench-dump-open').click();
  const text = '可能要做幾個 Boss 之類的\n背包上限 30 格好像太少\n主角要能二段跳，且要有落地音效\n把主選單按鈕改成圓角';
  await $('intake-text').fill(text);
  assert.match(await page.locator('.intake__seat').innerText(), /用量算在你自己的 Claude Code 訂閱/);
  passed('intake 2.4', 'before it starts, the page says it opens one side seat and whose subscription it counts against');
  await shot('01-before-split');
  await $('intake-split-seat').click();
  await page.locator('[data-testid="intake"][data-mode="seat"]').waitFor({ timeout: 30_000 });
  assert.equal(await $('intake-item').count(), 5);
  assert.equal(await card(2).locator('[data-testid="intake-item-title"]').inputValue(), '主角要能二段跳', 'the comma before 「且…」 stays in the text, not on the card');
  passed('intake 1', 'four lines, one with 「，且…」, make five cards');

  const kinds = await page.locator('[data-testid="intake-kind"]').evaluateAll((selects) => selects.map((select) => select.value));
  assert.deepEqual(kinds, ['request', 'request', 'request', 'request', 'change']);
  passed('intake 3', 'each card has a kind sticker by the rules: 「改成」 is 修改, the others 需求');

  const choice = card(0).locator('[data-testid="intake-question"][data-type="choice"]');
  assert.match(await choice.innerText(), /要做幾個？[\s\S]*為什麼要問：數量決定要花多少時間/);
  assert.deepEqual(await choice.locator('[data-testid="intake-option"]').allInnerTexts(), ['一個', '三個', '五個']);
  assert.equal(await choice.locator('text=推薦').count(), 0, 'no option is marked as recommended');
  assert.equal(await card(4).locator('[data-testid="intake-question"]').count(), 0, 'the clear card has no question');
  passed('intake 3', 'the vague card asks a choice with why it matters and three suggested answers, none marked; the clear card asks nothing');

  const alike = card(1).locator('[data-testid="intake-suggest"][data-kind="alike"]');
  assert.equal(await alike.getAttribute('data-state'), 'open');
  assert.match(await alike.innerText(), /和紙片「背包上限 30 格」很像/);
  const border = await alike.evaluate((element) => getComputedStyle(element).borderTopStyle);
  assert.equal(border, 'dashed');
  passed('intake 7', 'the card much like a scrap says which one, in a dashed box, until it is applied');
  await shot('02-cards-with-suggestions');

  // Answer, apply, tear off.
  await choice.locator('[data-testid="intake-option"]', { hasText: '三個' }).click();
  assert.equal(await choice.locator('[data-testid="intake-option"][aria-pressed="true"]').innerText(), '三個');
  await alike.locator('[data-testid="intake-suggest-apply"]').click();
  assert.equal(await alike.getAttribute('data-state'), 'applied');
  assert.equal(await alike.evaluate((element) => getComputedStyle(element).borderTopStyle), 'solid');
  const pileSuggestion = card(0).locator('[data-testid="intake-suggest"][data-kind="pile"]');
  assert.match(await pileSuggestion.innerText(), /放到新的一堆「戰鬥」/);
  await pileSuggestion.locator('[data-testid="intake-suggest-apply"]').click();
  assert.equal(await card(0).locator('[data-testid="intake-destination"]').inputValue(), 'new-pile:戰鬥');
  await card(2).locator('[data-testid="intake-kind"]').selectOption('');
  await card(3).locator('[data-testid="intake-question"]').count().then((count) => assert.equal(count, 0));
  passed('intake 2', 'a click answers, a click applies (the box turns solid), the pile suggestion sets the place; a kind sticker can be torn off');
  await shot('03-applied-and-answered');

  await $('intake-put-away').click();
  await $('intake-done').waitFor();
  assert.match(await $('intake-done').innerText(), /5/);
  assert.match(await page.locator('[data-testid="intake"] li').nth(1).innerText(), /併進了既有的紙片/);
  passed('put away', 'five put away; the second says it was merged into the scrap that was there');
  await shot('04-done');

  const board = await api('GET', `/projects/${project.id}/bench`);
  const fight = board.piles.find((one) => one.name === '戰鬥');
  assert.ok(fight, 'the new pile was made when put away');
  const boss = fight.scraps[0];
  assert.equal(boss.handovers[0].words, '可能要做幾個 Boss 之類的');
  assert.deepEqual(boss.handovers[0].answers.map((answer) => answer.answer), ['三個']);
  assert.equal(boss.kind, undefined, 'no kind on the scrap');
  assert.match((await api('GET', `/scraps/${existing}`)).body, /好像太少/);
  passed('intake 2', 'the scrap carries the hand-over slip (the words as said, the answer), and no kind field; the alike card is in the old scrap');

  // The slip on the scrap, folded; opened by a click.
  await $('intake-back').click();
  await page.locator('[data-testid="scrap"]', { hasText: '可能要做幾個 Boss' }).locator('[data-testid="scrap-open"]').click();
  const slip = $('scrap-handover');
  await slip.waitFor();
  await slip.locator('summary').click();
  assert.match(await slip.innerText(), /轉交單[\s\S]*照抄：[\s\S]*可能要做幾個 Boss 之類的[\s\S]*Q：要做幾個？[\s\S]*A：三個/);
  passed('intake 6', 'the scrap shows the hand-over slip, folded; opened it reads the words, the question and the answer');
  await shot('05-handover-slip');
  await $('scrap-close').click();
  console.log(`\n${step} checks passed.`);
} catch (error) {
  exitCode = 1;
  console.error(error);
  await shot('failure').catch(() => undefined);
  console.log('\nFAILED');
} finally {
  console.log(`\nNot checked here:\n  - With a real Claude Code or Codex: none of this (the side seat is the stand-in's fixed answer); how good the questions are needs a person (hands-on list)\n  - A conflict with the common ground in the window (needs a team; checked in tests/core/intake.test.ts)`);
  await app?.close().catch(() => undefined);
}
process.exit(exitCode);
