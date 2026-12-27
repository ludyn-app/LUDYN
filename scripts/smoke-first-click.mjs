// Checks that a first click in a pane without the keyboard works: the press gives the pane the keyboard, and nothing
// under the pointer may move before the release. Mouse events are sent one by one (move, down, up), so the browser
// decides by itself whether a click happened, as with a real mouse.
//
//   node scripts/smoke-first-click.mjs [--shots <folder>]
//
// CLIs are stand-ins only, so no real Claude Code is started.

import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import os from 'node:os';
import path from 'node:path';
import { parseArgs } from 'node:util';
import { electron } from './lib/electron.mjs';
import { backToFirstScreen } from './lib/first-screen.mjs';
import { enterIn, keysIn } from './lib/terminal-keys.mjs';

const root = path.resolve(import.meta.dirname, '..');
const { values: options } = parseArgs({ options: { shots: { type: 'string' } } });
const shotsDir = path.resolve(root, options.shots ?? path.join(os.tmpdir(), 'ludyn-first-click-shots'));
mkdirSync(shotsDir, { recursive: true });
const workDir = mkdtempSync(path.join(os.tmpdir(), 'first-click-'));
const profile = path.join(workDir, 'profile');
const projectDir = path.join(workDir, 'castle-game');
mkdirSync(projectDir, { recursive: true });
spawnSync('git', ['init', '-q', '-b', 'main'], { cwd: projectDir });
// The project's own scripts, so that "npm run build" on the worksheet is its build, not a heavy item.
writeFileSync(path.join(projectDir, 'package.json'), JSON.stringify({ scripts: { build: 'tsc' } }));
mkdirSync(profile, { recursive: true });
const fakeCli = path.join(root, 'tests', 'fixtures', 'fake-cli.mjs');
const bin = path.join(workDir, 'bin');
mkdirSync(bin);
writeFileSync(path.join(bin, 'claude.cmd'), ['@echo off', 'set "FAKECLI_PERSONA=claude"', `"${process.execPath}" "${fakeCli}" %*`, ''].join('\r\n'));
writeFileSync(path.join(profile, 'settings.jsonc'), JSON.stringify({ 'cli.claudeCodePath': path.join(bin, 'claude.cmd') }));
const env = { ...process.env, LOCALAPPDATA: path.join(workDir, 'localappdata') };
mkdirSync(env.LOCALAPPDATA, { recursive: true });
delete env.ELECTRON_RENDERER_URL;

let step = 0;
const passed = (condition, text) => console.log(`  ok ${String(++step).padStart(2)}  [${condition}] ${text}`);
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
async function until(read, accept, what, timeoutMs = 10_000) {
  const deadline = Date.now() + timeoutMs;
  let last;
  do {
    last = await read();
    if (accept(last)) return last;
    await sleep(100);
  } while (Date.now() < deadline);
  throw new Error(`Timed out waiting for ${what}. Last: ${JSON.stringify(last)}`);
}

let app;
let page;
let exitCode = 0;
try {
  app = await electron.launch({ executablePath: createRequire(import.meta.url)('electron'), args: [root, `--profile=${profile}`], env });
  page = await app.firstWindow();
  await page.locator('[data-testid="connection"][data-state="live"][data-ready="true"]').waitFor({ timeout: 20_000 });
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setBounds({ x: 20, y: 10, width: 1400, height: 1000 }));
  const access = await page.evaluate(() => window.ludynShell.getApiAccess());
  const api = async (method, route, body) => {
    const response = await fetch(access.baseUrl + route, { method, headers: { Authorization: `Bearer ${access.token}`, ...(body ? { 'Content-Type': 'application/json' } : {}) }, body: body ? JSON.stringify(body) : undefined });
    const text = await response.text();
    if (!response.ok) throw new Error(`${method} ${route} -> ${response.status} ${text}`);
    return text ? JSON.parse(text) : undefined;
  };
  await app.evaluate(({ dialog }, chosen) => {
    dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [chosen] });
  }, projectDir);
  await page.locator('[data-testid="add-project"]').click();
  await backToFirstScreen(page); // LUDYN seats a first member by itself: removed openly
// (scripts/lib/first-screen.mjs)
  const project = (await api('GET', '/projects')).items[0];
  const a = await api('POST', `/projects/${project.id}/members`, { roleId: 'engineer', cli: 'claude-code', name: 'A' });
  const b = await api('POST', `/projects/${project.id}/members`, { roleId: 'designer', cli: 'claude-code', name: 'B' });
  // Started here, unless the window already started one (a member shown on screen starts by itself).
  for (const member of [a, b]) await api('POST', `/members/${member.id}/sessions`, {}).catch((error) => { if (!/session_already_running/.test(String(error))) throw error; });
  for (const name of ['A', 'B']) {
    const toggle = page.locator('[data-testid="member"]', { hasText: name }).locator('[data-testid="member-shown"]');
    await toggle.waitFor();
    if ((await toggle.getAttribute('aria-checked')) !== 'true') await toggle.click();
  }
  const pane = (member) => page.locator(`[data-testid="pane"][data-member="${member.id}"]`);
  await pane(b).waitFor();
  await pane(a).locator('.xterm-helper-textarea').waitFor({ state: 'attached', timeout: 15_000 });
  await pane(b).locator('.xterm-helper-textarea').waitFor({ state: 'attached', timeout: 15_000 });
  await until(() => api('GET', `/members/${b.id}`), (member) => member.now.running, 'B to run');

  const focusedId = () => page.evaluate(() => document.querySelector('[data-testid="pane"][data-focused="true"]')?.getAttribute('data-member'));
  /** Gives A the keyboard without the mouse (the roll call would do too): typing into A's terminal. */
  const keyboardToA = async () => {
    await keysIn(pane(a));
    await until(focusedId, (id) => id === a.id, 'A to have the keyboard');
    await sleep(300);
  };
  /** One press and release at the middle of `locator`, as separate events, with a pause between them like a hand. */
  const pressAndRelease = async (locator, whilePressed = async () => {}) => {
    const box = await locator.boundingBox();
    assert.ok(box, 'the control is on screen');
    await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
    await page.mouse.down();
    await sleep(120);
    await whilePressed();
    await page.mouse.up();
    return box;
  };

  console.log('A first click in the pane without the keyboard');
  await keyboardToA();
  const drawer = pane(b).locator('[data-testid="terminal-drawer"]');
  assert.equal(await drawer.getAttribute('data-lifted'), 'false');
  // Since the crew frame the panes side by side share one message box under them; it writes to the member with the
  // keyboard. While the button is held the box does not move.
  const sharedBox = page.locator('[data-testid="crew-composer"]');
  const writesTo = () => sharedBox.locator('[data-testid="composer-box"]').getAttribute('aria-label').catch(() => '');
  const boxBefore = await sharedBox.boundingBox();
  let boxWhilePressed = null;
  await pressAndRelease(pane(b).locator('[data-testid="terminal-drawer-toggle"]'), async () => {
    boxWhilePressed = await sharedBox.boundingBox();
  });
  await until(focusedId, (id) => id === b.id, 'B to have the keyboard');
  await until(() => drawer.getAttribute('data-lifted'), (value) => value === 'true', "B's drawer to be lifted by the first click", 3000);
  passed('first-click', '"掀開終端機" in the pane without the keyboard works on the first click');
  assert.deepEqual(boxWhilePressed, boxBefore, 'while the button is held, the shared message box does not move');
  await page.screenshot({ path: path.join(shotsDir, '01-drawer-lifted.png') });
  await until(writesTo, (label) => label.includes(b.name), "the shared message box to write to B after the release");
  passed('first-click', 'the shared message box stays where it is while the button is held, and writes to B after the release');
  await pane(b).locator('[data-testid="terminal-drawer-toggle"]').click(); // lowered again

  // A clearance slip on B's worksheet.
  for (const line of ['start', 'permission npm run build']) await enterIn(page, pane(b), line);
  const allow = pane(b).locator('[data-testid="clearance-allow"]');
  await allow.waitFor();
  await keyboardToA();
  await pressAndRelease(allow);
  await until(() => pane(b).locator('[data-testid="ruling-strip"][data-kind="permission"]').count(), (count) => count === 1, 'the slip to be answered by the first click', 3000);
  passed('first-click', '"准這次" on the worksheet of the pane without the keyboard works on the first click');

  // A header button.
  await keyboardToA();
  // 編輯 is in the head's ⋯ since the crew frame: the first press opens ⋯.
  await pressAndRelease(pane(b).locator('[data-testid="member-more"]'));
  await pressAndRelease(pane(b).locator('[data-testid="edit-member"]'));
  await page.locator('[data-testid="member-dialog"]').waitFor({ timeout: 3000 });
  passed('first-click', '"編輯" in the header of the pane without the keyboard works on the first click');
  await page.keyboard.press('Escape');

  // Pressed in B, dragged out, released elsewhere: the message box still unfolds.
  await keyboardToA();
  const box = await pane(b).locator('[data-testid="terminal-header"]').boundingBox();
  await page.mouse.move(box.x + 20, box.y + box.height / 2);
  await page.mouse.down();
  await page.mouse.move(box.x - 300, box.y + 200, { steps: 5 });
  await page.mouse.up();
  await until(focusedId, (id) => id === b.id, 'B to have the keyboard');
  await until(writesTo, (label) => label.includes(b.name), 'the shared message box to write to B after a release elsewhere');
  passed('first-click 3', 'pressed in the pane and released outside it: the shared message box writes to B all the same');

  // The keyboard alone: the message box unfolds at once.
  await keyboardToA();
  await page.keyboard.down('Control');
  await page.keyboard.press('Tab');
  await page.locator('[data-testid="roll-call"]').waitFor();
  const label = await page.locator(`[data-testid="roll-call-member"][data-member="${b.id}"] [data-testid="roll-call-key"]`).innerText();
  await page.keyboard.press(label);
  await page.keyboard.up('Control');
  await until(focusedId, (id) => id === b.id, 'B to have the keyboard');
  assert.ok((await writesTo()).includes(b.name), await writesTo());
  passed('first-click 2', 'with the roll call (no mouse) the shared message box writes to B at once');
} catch (error) {
  exitCode = 1;
  console.error(error);
  await page?.screenshot({ path: path.join(shotsDir, 'failed.png') }).catch(() => undefined);
} finally {
  await app?.close().catch(() => undefined);
}
console.log(exitCode === 0 ? `All ${step} checks passed. Screenshots: ${shotsDir}` : 'FAILED');
process.exit(exitCode);
