// Checks that a wet-ink slip does not take the keyboard from where the user went, and that it still takes Esc and
// Enter when the keyboard stayed on it. Not left to timing: the answer to the slip is held back in the window (the
// request waits 1.5 s), so the slip turns to wet ink only after the user has gone to the terminal.
//
//   node scripts/smoke-ink-focus.mjs
//
// The stand-in Claude Code only; LUDYN_LOG_INPUT is on in a throwaway profile (docs/diagnostics.md) to see what reached
// the terminal.
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import os from 'node:os';
import path from 'node:path';
import { electron } from './lib/electron.mjs';
import { backToFirstScreen } from './lib/first-screen.mjs';
import { enterIn, keysIn } from './lib/terminal-keys.mjs';

const root = path.resolve(import.meta.dirname, '..');
const workDir = mkdtempSync(path.join(os.tmpdir(), 'smoke-ink-focus-'));
const profile = path.join(workDir, 'profile');
const projectDir = path.join(workDir, 'lantern-game');
mkdirSync(projectDir, { recursive: true });
spawnSync('git', ['init', '-q', '-b', 'main'], { cwd: projectDir });
writeFileSync(path.join(projectDir, 'package.json'), JSON.stringify({ scripts: { build: 'tsc', lint: 'eslint .' } }));
mkdirSync(profile, { recursive: true });
const fakeCli = path.join(root, 'tests', 'fixtures', 'fake-cli.mjs');
const bin = path.join(workDir, 'bin');
mkdirSync(bin);
writeFileSync(path.join(bin, 'claude.cmd'), ['@echo off', 'set "FAKECLI_PERSONA=claude"', `"${process.execPath}" "${fakeCli}" %*`, ''].join('\r\n'));
writeFileSync(path.join(profile, 'settings.jsonc'), JSON.stringify({ 'cli.claudeCodePath': path.join(bin, 'claude.cmd') }));
const env = { ...process.env, LOCALAPPDATA: path.join(workDir, 'localappdata'), LUDYN_LOG_INPUT: '1' };
mkdirSync(env.LOCALAPPDATA, { recursive: true });
delete env.ELECTRON_RENDERER_URL;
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

const results = [];
const record = (label, ok, detail) => {
  results.push(ok);
  console.log(`  ${ok ? 'ok' : '!!'}  ${label}: ${detail}`);
};

let app;
let exitCode = 0;
try {
  app = await electron.launch({ executablePath: createRequire(import.meta.url)('electron'), args: [root, `--profile=${profile}`], env, timeout: 60_000 });
  const page = await app.firstWindow({ timeout: 30_000 });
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
  // The first screen seats a member by itself; it is removed so the first screen this smoke checks is back.
  await backToFirstScreen(page);
  const project = (await api('GET', '/projects')).items[0];
  const member = await api('POST', `/projects/${project.id}/members`, { roleId: 'engineer', cli: 'claude-code', name: '燈籠', start: true });
  const pane = page.locator(`[data-testid="pane"][data-member="${member.id}"]`);
  const terminalInput = pane.locator('.xterm-helper-textarea');
  await terminalInput.waitFor({ state: 'attached', timeout: 20_000 });
  const terminalText = () =>
    pane.locator('[data-testid="terminal"]').evaluate((element) => {
      const buffer = element.terminal.buffer.active;
      const lines = [];
      for (let index = 0; index < buffer.length; index++) lines.push(buffer.getLine(index).translateToString(true));
      return lines.join('\n');
    });
  await until(terminalText, (text) => text.includes('READY'), 'the stand-in CLI', 20_000);
  const typeInTerminal = (line) => enterIn(page, pane, line);
  const slip = pane.locator('[data-testid="clearance-slip"]');
  const ink = pane.locator('[data-testid="ink-slip"]');
  const focusIs = () =>
    page.evaluate(() => {
      const active = document.activeElement;
      if (!active || active === document.body) return 'body';
      if (active.classList.contains('xterm-helper-textarea')) return 'terminal';
      if (active.closest('[data-testid="ink-slip"]')) return 'ink-slip';
      return `${active.tagName.toLowerCase()} ${active.getAttribute('data-testid') ?? ''}`.trim();
    });
  const logFile = path.join(profile, 'state', 'input-log.txt');
  const keysSince = (since) =>
    (existsSync(logFile) ? readFileSync(logFile, 'utf8').split('\n') : [])
      .filter((line) => line && line.split(' ')[0] >= since && line.includes(member.id) && line.includes('window:key'))
      .map((line) => line.split(' ').slice(4).join(' '));

  // 1. The keyboard went to the terminal before the slip turned to wet ink: it stays in the terminal, and what is typed
  // reaches the terminal.
  await typeInTerminal('permission npm run build');
  await slip.waitFor({ timeout: 10_000 });
  await page.route('**/sheet-items/*/answer', async (route) => {
    await sleep(1500);
    await route.continue();
  });
  await slip.locator('[data-testid="clearance-deny"]').click();
  await keysIn(pane);
  const wentAt = new Date().toISOString();
  await ink.waitFor({ state: 'attached', timeout: 10_000 }); // under the lifted terminal
  await sleep(150);
  const focusAfterInk = await focusIs();
  await page.keyboard.type('xy');
  await sleep(300);
  const keys = keysSince(wentAt);
  record('keyboard stays in the terminal', focusAfterInk === 'terminal', `after the wet-ink slip appeared, the keyboard is on: ${focusAfterInk}`);
  record('typing reaches the terminal', keys.length >= 2 && keys.join(' ').includes('78') && keys.join(' ').includes('79'), `keys written into the terminal after going there: ${keys.length ? keys.join(' | ') : 'none'}`);
  await page.unroute('**/sheet-items/*/answer');
  // Let the ink dry and the stand-in take the answer; clear the two typed letters from its input line.
  await until(() => ink.count(), (count) => count === 0, 'the ink to dry', 10_000);
  await keysIn(pane);
  await page.keyboard.press('Backspace');
  await page.keyboard.press('Backspace');
  // Folded again: the slip of the next part stands above the message box.
  await pane.locator('[data-testid="terminal-drawer-toggle"]').click();

  // 2. The keyboard stayed on the slip: the wet-ink slip takes it, Esc takes the answer back.
  await typeInTerminal('permission npm run lint');
  await slip.waitFor({ timeout: 10_000 });
  await slip.locator('[data-testid="clearance-deny"]').click();
  await ink.waitFor({ timeout: 10_000 });
  await sleep(150);
  const focusOnInk = await focusIs();
  await page.keyboard.press('Escape');
  await until(() => slip.count(), (count) => count === 1, 'the slip back after Esc', 5000).catch(() => undefined);
  const backAfterEsc = (await slip.count()) === 1 && (await ink.count()) === 0;
  record('Esc on the wet-ink slip', focusOnInk === 'ink-slip' && backAfterEsc, `the keyboard on: ${focusOnInk}; after Esc the answer is taken back and the slip is open again: ${backAfterEsc}`);

  // 3. Same again, Enter sends it at once (before the ink would dry).
  await slip.locator('[data-testid="clearance-deny"]').click();
  await ink.waitFor({ timeout: 10_000 });
  await sleep(150);
  const focusOnInkAgain = await focusIs();
  const pressedAt = Date.now();
  await page.keyboard.press('Enter');
  await until(() => ink.count(), (count) => count === 0, 'the slip sent', 5000).catch(() => undefined);
  const sentIn = Date.now() - pressedAt;
  record('Enter on the wet-ink slip', focusOnInkAgain === 'ink-slip' && sentIn < 1200, `the keyboard on: ${focusOnInkAgain}; sent ${sentIn} ms after Enter (the ink alone takes 1500 ms)`);
  // Observed, not checked (follow-up, a proposal only): once the slip is gone, where the keyboard is, and whether a key
  // typed then reaches the terminal.
  await sleep(300);
  const afterGone = await focusIs();
  const goneAt = new Date().toISOString();
  await page.keyboard.type('z');
  await sleep(300);
  console.log(`  --  observed: after the slip is gone the keyboard is on: ${afterGone}; a key typed then reached the terminal: ${keysSince(goneAt).length > 0}`);
} catch (error) {
  results.push(false);
  console.error(error);
} finally {
  await app?.close().catch(() => undefined);
}
const passedCount = results.filter(Boolean).length;
if (results.length > 0 && passedCount === results.length) console.log(`\n${passedCount} checks passed.`);
else {
  exitCode = 1;
  console.log(`\n${passedCount} of ${results.length} checks passed.\nFAILED`);
}
process.exit(exitCode);
