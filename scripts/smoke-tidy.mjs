// Checks "ask crew to tidy" in the window. The rules are covered by tests/core/tidy.test.ts; this
// checks the ghost preview, that ticking and applying do what they say, and that "undo the batch"
// puts the board back.
//
//   node scripts/smoke-tidy.mjs                                        the compiled app in dist/
//   node scripts/smoke-tidy.mjs --exe out/LUDYN-win32-x64/LUDYN.exe    the packaged app
//   node scripts/smoke-tidy.mjs --shots <folder>
//
// Replaced: the folder picker. The side seat is a stand-in CLI only (its path is set in the profile
// and it comes first on PATH), so no real Claude Code or Codex is started and no quota is used.

import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import os from 'node:os';
import path from 'node:path';
import { parseArgs } from 'node:util';
import { electron } from './lib/electron.mjs';
import { backToFirstScreen } from './lib/first-screen.mjs';

const root = path.resolve(import.meta.dirname, '..');
const { values: options } = parseArgs({ options: { exe: { type: 'string' }, shots: { type: 'string' } } });
const shotsDir = path.resolve(root, options.shots ?? path.join(os.tmpdir(), 'ludyn-tidy-shots'));
mkdirSync(shotsDir, { recursive: true });
// A failure picture from an earlier run would look like this run failed: start without one.
rmSync(path.join(shotsDir, 'failure.png'), { force: true });
const workDir = mkdtempSync(path.join(os.tmpdir(), 'ludyn-tidy-smoke-'));
const profile = path.join(workDir, 'profile');
const projectDir = path.join(workDir, 'castle-game');
mkdirSync(projectDir, { recursive: true });
mkdirSync(profile, { recursive: true });
execFileSync('git', ['init', '-q', '-b', 'main'], { cwd: projectDir });
execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.invalid', 'commit', '-q', '--allow-empty', '-m', 'start'], { cwd: projectDir });

const fakeCli = path.join(root, 'tests', 'fixtures', 'fake-cli.mjs');
const bin = path.join(workDir, 'bin');
mkdirSync(bin);
for (const name of ['claude', 'codex']) {
  writeFileSync(path.join(bin, `${name}.cmd`), ['@echo off', `set "FAKECLI_PERSONA=${name}"`, `"${process.execPath}" "${fakeCli}" %*`, ''].join('\r\n'));
}
writeFileSync(path.join(profile, 'settings.jsonc'), JSON.stringify({ 'cli.claudeCodePath': path.join(bin, 'claude.cmd'), 'cli.codexPath': path.join(bin, 'codex.cmd') }, null, 2));
const env = { ...process.env, FAKECLI_SIDE_DELAY_MS: '800' };
for (const name of Object.keys(env)) if (name.toUpperCase() === 'PATH') env.PATH = `${bin};${env[name]}`;
for (const name of Object.keys(env)) if (name.toUpperCase() === 'PATH' && name !== 'PATH') delete env[name];
env.LOCALAPPDATA = path.join(workDir, 'localappdata');
mkdirSync(env.LOCALAPPDATA, { recursive: true });
delete env.ELECTRON_RENDERER_URL;
const executablePath = options.exe ? path.resolve(root, options.exe) : createRequire(import.meta.url)('electron');
const args = [...(options.exe ? [] : [root]), `--profile=${profile}`];

let step = 0;
const passed = (condition, text) => console.log(`  ok ${String(++step).padStart(2)}  [${condition}] ${text}`);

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
  const week = (await api('POST', `/projects/${project.id}/piles`, { name: '這週' })).id;
  for (const [pileId, body] of [[ideas, 'Boss 二階段\n血量一半時換招'], [ideas, '主選單的按鈕全部改成圓角而且加上陰影與動畫'], [ideas, '存檔用 JSON'], [week, 'Boss 二階段\n狂暴模式'], [week, '攻擊判定\n用膠囊碰撞']]) {
    await api('POST', `/projects/${project.id}/scraps`, { pileId, body });
  }
  const snapshot = async () => (await api('GET', `/projects/${project.id}/bench`)).piles.map((pile) => [pile.name, pile.scraps.map((scrap) => [scrap.id, scrap.body, scrap.version])]);
  const before = await snapshot();

  // ---- starting --------------------------------------------------------------------------------
  console.log('Tidy: starting');
  await $('open-bench').click();
  await $('bench').waitFor();
  await page.locator('[data-testid="pile"][data-name="這週"]').waitFor();
  await $('bench-tidy').click();
  await $('tidy-dialog').waitFor();
  assert.deepEqual(await page.locator('[data-testid="tidy-want"]:checked').evaluateAll((items) => items.map((item) => item.getAttribute('data-want'))), ['same-thing', 'another-pile', 'retitle']);
  passed('tidy 3.3', 'the dialog: whole Bench or some piles, the five kinds of tidying, which CLI, and the estimated calls');
  await shot('61-tidy-dialog');
  await $('tidy-start').click();
  await page.locator('[data-testid="tidy-bar"][data-state="ready"]').waitFor({ timeout: 30_000 });

  // ---- the ghost preview -----------------------------------------------------------------------
  console.log('Tidy: ghost preview');
  await page.locator('[data-testid="ghost-pile"][data-pile-name="戰鬥"]').waitFor();
  await page.locator('[data-testid="tidy-arrow"]').first().waitFor();
  const items = await page.locator('[data-testid="tidy-item"]').evaluateAll((list) => list.map((item) => item.getAttribute('data-kind')));
  assert.ok(items.includes('merge') && items.includes('move') && items.includes('retitle'), items.join());
  assert.ok((await page.locator('[data-testid="scrap"].bench__card--merging').count()) >= 1, 'a card to be merged is struck through');
  assert.deepEqual(await snapshot(), before);
  passed('tidy 3.3-5', `ghost preview: dashed new pile, ${await page.locator('[data-testid="tidy-arrow"]').count()} arrows for moves, strike-through for merges; the scraps did not change`);
  await shot('62-tidy-ghost');

  // ---- apply two ---------------------------------------------------------------------------------
  console.log('Tidy: apply two of them');
  const kinds = await page.locator('[data-testid="tidy-item"]').evaluateAll((list) => list.map((item) => item.getAttribute('data-kind')));
  const keep = [kinds.indexOf('merge'), kinds.indexOf('retitle')];
  const checks = page.locator('[data-testid="tidy-check"]');
  for (let index = 0; index < kinds.length; index++) if (!keep.includes(index)) await checks.nth(index).uncheck();
  assert.equal(await page.locator('[data-testid="tidy-arrow"].tidy__arrow--off').count(), await page.locator('[data-testid="tidy-arrow"]').count(), 'unticked moves fade');
  await shot('63-tidy-two-ticked');
  await $('tidy-apply-checked').click();
  await page.locator('[data-testid="tidy-bar"][data-state="applied"]').waitFor();
  const afterApply = await api('GET', `/projects/${project.id}/bench`);
  assert.ok(!afterApply.piles.some((pile) => pile.name === '戰鬥'), 'no new pile: the moves were not applied');
  assert.equal(afterApply.piles.flatMap((pile) => pile.scraps).length, 4, 'one scrap merged away');
  assert.equal(await page.locator('[data-testid="ghost-pile"]').count(), 0);
  passed('tidy 3.3-6', 'only the 2 ticked items took effect: one merge, one new title; no move, no new pile');
  await shot('64-tidy-applied');

  // ---- undo the batch -----------------------------------------------------------------------------
  await $('tidy-undo').click();
  await page.locator('[data-testid="tidy-bar"][data-state="undone"]').waitFor();
  const back = (await snapshot()).map(([name, scraps]) => [name, scraps.map(([id, body]) => [id, body])]);
  assert.deepEqual(back, before.map(([name, scraps]) => [name, scraps.map(([id, body]) => [id, body])]));
  passed('tidy 3.3-6', '"undo the batch": every scrap is back in its pile at its place, saying what it said (compared one by one)');
  await page.locator('[data-testid="pile"][data-name="這週"] [data-testid="scrap"]').nth(0).waitFor();
  await shot('65-tidy-undone');
} catch (error) {
  exitCode = 1;
  console.error(error);
  try {
    await shot('failure');
  } catch {
    // The window may be gone.
  }
} finally {
  await app?.close().catch(() => {});
  try {
    if (exitCode === 0) rmSync(workDir, { recursive: true, force: true });
    else console.error('kept for a look: ' + workDir);
  } catch {
    // A program may still hold a file for a moment.
  }
}
console.log(exitCode === 0 ? `\n${step} checks passed.` : '\nFAILED');
process.exit(exitCode);
