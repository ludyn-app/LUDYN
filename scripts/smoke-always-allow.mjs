// Checks the always-allow list in the real app. The list is off by default; this smoke turns it on in its own profile
// only, to see it work. CLIs are stand-ins only.
//
//   node scripts/smoke-always-allow.mjs [--shots <folder>]

import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, writeFileSync, existsSync, readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import os from 'node:os';
import path from 'node:path';
import { parseArgs } from 'node:util';
import { electron } from './lib/electron.mjs';
import { backToFirstScreen } from './lib/first-screen.mjs';
import { enterIn } from './lib/terminal-keys.mjs';

const root = path.resolve(import.meta.dirname, '..');
const { values: options } = parseArgs({ options: { shots: { type: 'string' } } });
const shotsDir = path.resolve(root, options.shots ?? path.join(os.tmpdir(), 'ludyn-allow-shots'));
mkdirSync(shotsDir, { recursive: true });
const workDir = mkdtempSync(path.join(os.tmpdir(), 'smoke-allow-'));
const profile = path.join(workDir, 'profile');
const projectDir = path.join(workDir, 'lantern-game');
mkdirSync(projectDir, { recursive: true });
spawnSync('git', ['init', '-q', '-b', 'main'], { cwd: projectDir });
writeFileSync(path.join(projectDir, 'package.json'), JSON.stringify({ scripts: { build: 'tsc' } }));
mkdirSync(profile, { recursive: true });
const fakeCli = path.join(root, 'tests', 'fixtures', 'fake-cli.mjs');
const bin = path.join(workDir, 'bin');
mkdirSync(bin);
writeFileSync(path.join(bin, 'claude.cmd'), ['@echo off', 'set "FAKECLI_PERSONA=claude"', `"${process.execPath}" "${fakeCli}" %*`, ''].join('\r\n'));
writeFileSync(path.join(profile, 'settings.jsonc'), JSON.stringify({ 'cli.claudeCodePath': path.join(bin, 'claude.cmd') }));
// LUDYN_LOG_INPUT: every write into a member's terminal, for the diagnostic below (docs/diagnostics.md; a throwaway profile).
const env = { ...process.env, LOCALAPPDATA: path.join(workDir, 'localappdata'), LUDYN_LOG_INPUT: '1' };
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
    await sleep(120);
  } while (Date.now() < deadline);
  throw new Error(`Timed out waiting for ${what}. Last: ${JSON.stringify(last)}`);
}

let app;
let page;
// The pictures go into the repo: the user's folder name in paths on screen is masked first (privacy).
const user = path.basename(os.homedir());
async function shot(name) {
  await page.evaluate((word) => {
    const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
    for (let node = walker.nextNode(); node; node = walker.nextNode()) if (node.nodeValue.includes(word)) node.nodeValue = node.nodeValue.split(word).join('<user>');
    for (const field of document.querySelectorAll('input, textarea')) if (field.value.includes(word)) field.value = field.value.split(word).join('<user>');
  }, user);
  await page.screenshot({ path: path.join(shotsDir, name) });
}
let exitCode = 0;
try {
  app = await electron.launch({ executablePath: createRequire(import.meta.url)('electron'), args: [root, `--profile=${profile}`], env, timeout: 60_000 });
  page = await app.firstWindow({ timeout: 30_000 });
  await page.locator('[data-testid="connection"][data-state="live"][data-ready="true"]').waitFor({ timeout: 20_000 });
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setBounds({ x: 20, y: 10, width: 1400, height: 1000 }));
  const access = await page.evaluate(() => window.ludynShell.getApiAccess());
  const api = async (method, route, body) => {
    const response = await fetch(access.baseUrl + route, { method, headers: { Authorization: `Bearer ${access.token}`, ...(body ? { 'Content-Type': 'application/json' } : {}) }, body: body ? JSON.stringify(body) : undefined });
    const text = await response.text();
    return text ? JSON.parse(text) : undefined;
  };
  await app.evaluate(({ dialog }, chosen) => {
    dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [chosen] });
  }, projectDir);
  await page.locator('[data-testid="add-project"]').click();
  await backToFirstScreen(page); // LUDYN seats a first member by itself: removed openly
// (scripts/lib/first-screen.mjs)
  const project = (await api('GET', '/projects')).items[0];
  const member = await api('POST', `/projects/${project.id}/members`, { roleId: 'engineer', cli: 'claude-code', name: '燈籠', start: true });
  const pane = page.locator(`[data-testid="pane"][data-member="${member.id}"]`);
  await pane.locator('.xterm-helper-textarea').waitFor({ state: 'attached', timeout: 20_000 });
  const terminalText = () =>
    pane.locator('[data-testid="terminal"]').evaluate((element) => {
      const buffer = element.terminal.buffer.active;
      const lines = [];
      for (let index = 0; index < buffer.length; index++) lines.push(buffer.getLine(index).translateToString(true));
      return lines.join('\n');
    });
  await until(terminalText, (text) => text.includes('READY'), 'the stand-in CLI', 20_000);
  const typeInTerminal = async (line) => {
    await enterIn(page, pane, line);
  };
  const allows = async () => (await terminalText()).split('permission -> allow').length - 1;
  const slip = pane.locator('[data-testid="clearance-slip"]');

  // ---- off by default -----------------------------------------------------------------------------------------------
  console.log('Off by default');
  assert.equal((await api('GET', '/settings?scope=global')).items.find((item) => item.key === 'worksheet.alwaysAllow').value, false);
  await typeInTerminal('start');
  await typeInTerminal('permission npm run build');
  await slip.waitFor({ timeout: 10_000 });
  assert.equal(await slip.locator('[data-testid="clearance-allow-kind"]').count(), 0, 'no "這類都准" while off');
  await slip.locator('[data-testid="clearance-allow"]').click();
  await until(allows, (count) => count === 1, 'the allow', 5000);
  await pane.locator('[data-testid="member-more"]').click(); // 編輯 is in ⋯
  await pane.locator('[data-testid="edit-member"]').click();
  await page.locator('[data-testid="member-dialog"]').waitFor();
  await sleep(500);
  assert.equal(await page.locator('[data-testid="allow-list"]').count(), 0, 'no list on the member while off');
  await page.keyboard.press('Escape');
  passed('always-allow 1', 'off by default: the setting is false, the slip has no "這類都准", the member has no list');

  // ---- on (this profile only) ---------------------------------------------------------------------------------------
  console.log('Switched on in this profile');
  await api('PATCH', '/settings?scope=global', { values: { 'worksheet.alwaysAllow': true } });
  // The settings page has no control for it, even now that it is on (not until the product owner agrees).
  await page.locator('[data-testid="open-settings"]').click();
  await page.locator('[data-testid="settings-tab-crew"]').click();
  await page.locator('[data-testid="settings-list"]').waitFor({ timeout: 5000 });
  const rows = page.locator('[data-testid="setting"][data-key^="worksheet.alwaysAllow"]');
  assert.equal(await rows.count(), 0, 'no control on the crew tab');
  await page.locator('[data-testid="settings-search"]').fill('常准');
  await sleep(400);
  assert.equal(await rows.count(), 0, 'not found by searching either');
  // Nothing matches: the page says so (that line repeats the searched word, which is the only place it appears).
  assert.equal(await page.locator('[data-testid="settings-empty"]').innerText(), '沒有和「常准」有關的設定。');
  await page.locator('[data-testid="settings-search"]').fill('');
  await page.locator('[data-testid="open-crew"]').click();
  passed('always-allow 1', 'the settings page has no control for the list, even while it is on: not on the crew tab, not by searching "常准"');
  await typeInTerminal('permission npm run build');
  const kind = slip.locator('[data-testid="clearance-allow-kind"]');
  await kind.waitFor({ timeout: 10_000 });
  assert.equal(await kind.innerText(), '這類都准');
  await kind.click();
  const dialog = page.locator('[data-testid="allow-dialog"]');
  await dialog.waitFor({ timeout: 5000 });
  await dialog.locator('[data-testid="allow-rule"][data-kind="command"]').waitFor({ timeout: 5000 });
  assert.match(await dialog.innerText(), /npm run build/);
  assert.match(await dialog.locator('[data-testid="allow-warning"]').innerText(), /等於讓這位隊員決定那條指令會跑什麼/);
  await shot('01-allow-dialog.png');
  assert.equal(await allows(), 1, 'nothing allowed before "加入"');
  passed('always-allow 7', '"這類都准" shows the rule first (the exact command and its folder) with the warning; nothing is allowed until "加入"');

  await dialog.locator('[data-testid="allow-add"]').click();
  await until(allows, (count) => count === 2, 'this slip allowed after the ink dried', 5000);
  passed('always-allow 7', '"加入" keeps the rule and allows this slip (after the wet ink)');

  const before = Date.now();
  await typeInTerminal('permission npm run build');
  await until(allows, (count) => count === 3, 'the same command allowed by the list', 5000);
  const tookMs = Date.now() - before;
  const strip = pane.locator('[data-testid="ruling-strip"][data-always="true"]').last();
  await strip.waitFor({ timeout: 5000 });
  assert.equal(await strip.locator('[data-testid="always-stamp"]').innerText(), '常准');
  assert.match(await strip.innerText(), /LUDYN 依常准規則准了（npm run build @ /);
  assert.deepEqual((await api('GET', '/sheet/waiting')).items, [], 'never in the waiting tray');
  await shot('02-always-stamp.png');
  passed('always-allow 1.4', `the same command again: allowed by LUDYN (${tookMs} ms, no wet ink), the strip says "常准" and which rule; not in the tray`);

  // A little different, and a heavy one: slips again; no "這類都准" for the heavy one.
  await typeInTerminal('permission npm run build -- --watch');
  await until(() => slip.count(), (count) => count === 1, 'a slip for the different command', 8000);
  await slip.locator('[data-testid="clearance-deny"]').click();
  await page.keyboard.press('Enter');
  const typedAt = new Date().toISOString();
  await typeInTerminal('permission rm -rf build');
  try {
    await pane.locator('[data-testid="clearance-slip"][data-heavy="true"]').waitFor({ timeout: 10_000 });
  } catch (error) {
    // Diagnostic: did the typed line reach the terminal, and what did the CLI print?
    const logFile = path.join(profile, 'state', 'input-log.txt');
    const writes = existsSync(logFile) ? readFileSync(logFile, 'utf8').split('\n').filter((line) => line && line.split(' ')[0] >= typedAt) : [];
    const focus = await page.evaluate(() => `${document.activeElement?.tagName.toLowerCase()} ${document.activeElement?.className ?? ''}`.slice(0, 80));
    const tail = (await terminalText()).split('\n').filter((line) => line.trim()).slice(-8);
    console.log(
      [
        '[diagnostic] no heavy slip for the typed command:',
        `  focus now: ${focus}`,
        `  writes into terminals since the typing (${writes.length}):`,
        ...writes.slice(0, 40).map((line) => `    ${line.split(' ').slice(2).join(' ').slice(0, 160)}`),
        "  the terminal's last lines:",
        ...tail.map((line) => `    ${line}`),
      ].join('\n'),
    );
    throw error;
  }
  assert.equal(await pane.locator('[data-testid="clearance-slip"][data-heavy="true"] [data-testid="clearance-allow-kind"]').count(), 0);
  await pane.locator('[data-testid="clearance-slip"][data-heavy="true"] [data-testid="clearance-deny"]').click();
  await page.keyboard.press('Enter');
  passed('always-allow 1.7', 'one more argument is a slip again; a heavy item is a slip with no "這類都准"');

  // The member's list.
  await sleep(800);
  await pane.locator('[data-testid="member-more"]').click(); // 編輯 is in ⋯
  await pane.locator('[data-testid="edit-member"]').click();
  const list = page.locator('[data-testid="allow-list"]');
  await list.waitFor({ timeout: 5000 });
  assert.equal(await list.locator('[data-testid="allow-item"]').count(), 1);
  assert.match(await list.locator('[data-testid="allow-item"]').innerText(), /npm run build/);
  assert.match(await list.locator('[data-testid="allow-today"]').innerText(), /今天常准了 1 次/);
  await shot('03-member-list.png');
  await list.locator('[data-testid="allow-pause"]').check();
  await until(async () => (await api('GET', `/members/${member.id}/allow-rules`)).paused, (paused) => paused === true, 'the member paused');
  await page.keyboard.press('Escape');
  await typeInTerminal('permission npm run build');
  await until(() => slip.count(), (count) => count === 1, 'a slip while paused', 8000);
  await slip.locator('[data-testid="clearance-deny"]').click();
  await page.keyboard.press('Enter');
  passed('always-allow 8', 'the member\'s list shows the rule and "今天常准了 1 次"; paused there, the same command is a slip again');
} catch (error) {
  exitCode = 1;
  console.error(error);
  await page?.screenshot({ path: path.join(shotsDir, 'failed.png') }).catch(() => undefined);
} finally {
  await app?.close().catch(() => undefined);
}
console.log(exitCode === 0 ? `All ${step} checks passed. Screenshots: ${shotsDir}` : 'FAILED');
process.exit(exitCode);
