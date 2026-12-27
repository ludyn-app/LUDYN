// Checks where the keyboard goes when the member's CLI stops: the "call in" button may take the keyboard only from the
// member's terminal or from nothing, never from the message box. Not left to timing: the CLI is ended through the API
// while the keyboard is where the check put it.
//
//   node scripts/smoke-call-in-focus.mjs
//
// The stand-in Claude Code only.
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import os from 'node:os';
import path from 'node:path';
import { electron } from './lib/electron.mjs';
import { backToFirstScreen } from './lib/first-screen.mjs';
import { keysIn } from './lib/terminal-keys.mjs';

const root = path.resolve(import.meta.dirname, '..');
const workDir = mkdtempSync(path.join(os.tmpdir(), 'smoke-call-in-'));
const profile = path.join(workDir, 'profile');
const projectDir = path.join(workDir, 'lantern-game');
mkdirSync(projectDir, { recursive: true });
spawnSync('git', ['init', '-q', '-b', 'main'], { cwd: projectDir });
mkdirSync(profile, { recursive: true });
const fakeCli = path.join(root, 'tests', 'fixtures', 'fake-cli.mjs');
const bin = path.join(workDir, 'bin');
mkdirSync(bin);
writeFileSync(path.join(bin, 'claude.cmd'), ['@echo off', 'set "FAKECLI_PERSONA=claude"', `"${process.execPath}" "${fakeCli}" %*`, ''].join('\r\n'));
writeFileSync(path.join(profile, 'settings.jsonc'), JSON.stringify({ 'cli.claudeCodePath': path.join(bin, 'claude.cmd') }));
const env = { ...process.env, LOCALAPPDATA: path.join(workDir, 'localappdata') };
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
  const running = async () => (await api('GET', `/members/${member.id}`)).session?.state === 'running';
  await until(running, (on) => on, 'the stand-in CLI to run', 20_000);
  const focusIs = () =>
    page.evaluate(() => {
      const active = document.activeElement;
      if (!active || active === document.body) return 'body';
      if (active.classList.contains('xterm-helper-textarea')) return 'terminal';
      return active.getAttribute('data-testid') ?? active.tagName.toLowerCase();
    });
  const endCli = async () => {
    const session = (await api('GET', `/members/${member.id}`)).session;
    await api('DELETE', `/sessions/${session.id}`);
    await until(running, (on) => !on, 'the CLI to stop', 10_000);
    // Let the pane draw the "call in" state.
    await pane.locator('[data-testid="bring-in"], [data-testid="restart-member"]').first().waitFor({ timeout: 10_000 });
    await sleep(300);
  };
  const startAgain = async () => {
    await api('POST', `/members/${member.id}/sessions`, { mode: 'fresh' });
    await until(running, (on) => on, 'the CLI to run again', 20_000);
    await terminalInput.waitFor({ state: 'attached', timeout: 20_000 });
    await sleep(500);
  };

  // 1. The keyboard in the message box when the CLI stops: it stays there, and Enter does not call the CLI back.
  const box = pane.locator('[data-testid="composer-box"]');
  if ((await box.count()) === 0) await pane.locator('[data-testid="composer-toggle"]').click();
  await box.click();
  await page.keyboard.type('寫到一半');
  await endCli();
  const focusAfterStop = await focusIs();
  await page.keyboard.press('Enter');
  await sleep(1500);
  const calledBack = await running();
  record('message box keeps the keyboard', focusAfterStop === 'composer-box', `when the CLI stopped, the keyboard was on: ${focusAfterStop}`);
  record('Enter does not call the CLI back', !calledBack, `after Enter, the CLI is ${calledBack ? 'running again (called back)' : 'still stopped'}`);

  // 2. The keyboard in the terminal when the CLI stops: it goes to the "call in" button, as before.
  if (calledBack) await api('DELETE', `/sessions/${(await api('GET', `/members/${member.id}`)).session.id}`).catch(() => undefined);
  await startAgain();
  await keysIn(pane);
  await endCli();
  const focusFromTerminal = await focusIs();
  record('from the terminal to "call in"', focusFromTerminal === 'bring-in' || focusFromTerminal === 'restart-member', `when the CLI stopped, the keyboard went to: ${focusFromTerminal}`);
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
