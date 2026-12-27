// Diagnostic (waiting list, smoke-design 2.5): a member's terminal shows lines; the user goes to a member of another
// project and comes back. Are the same lines on screen? Prints a1's key lines before and after, whether its pane was
// mounted again, and the input log for a1 in between (nothing should have been written).
//   node scripts/diagnostics/replay-after-switch.mjs
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { _electron as electron } from 'playwright-core';

const root = path.resolve(import.meta.dirname, '..', '..');
const workDir = mkdtempSync(path.join(os.tmpdir(), 'replay-switch-'));
const profile = path.join(workDir, 'profile');
mkdirSync(profile, { recursive: true });
const fakeCli = path.join(root, 'tests', 'fixtures', 'fake-cli.mjs');
const bin = path.join(workDir, 'bin');
mkdirSync(bin);
writeFileSync(path.join(bin, 'claude.cmd'), ['@echo off', 'set "FAKECLI_PERSONA=claude"', `"${process.execPath}" "${fakeCli}" %*`, ''].join('\r\n'));
writeFileSync(path.join(profile, 'settings.jsonc'), JSON.stringify({ 'cli.claudeCodePath': path.join(bin, 'claude.cmd') }));
const projects = ['alpha-game', 'beta-game'].map((name) => {
  const dir = path.join(workDir, name);
  mkdirSync(dir, { recursive: true });
  spawnSync('git', ['init', '-q', '-b', 'main'], { cwd: dir });
  return dir;
});
const env = { ...process.env, LOCALAPPDATA: path.join(workDir, 'localappdata'), LUDYN_LOG_INPUT: '1' };
mkdirSync(env.LOCALAPPDATA, { recursive: true });
delete env.ELECTRON_RENDERER_URL;
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

const app = await electron.launch({ executablePath: createRequire(import.meta.url)('electron'), args: [root, `--profile=${profile}`], env });
try {
  const page = await app.firstWindow();
  await page.locator('[data-testid="connection"][data-state="live"][data-ready="true"]').waitFor({ timeout: 20_000 });
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setBounds({ x: 20, y: 10, width: 1400, height: 1000 }));
  const access = await page.evaluate(() => window.ludynShell.getApiAccess());
  const api = async (method, route, body) => (await fetch(access.baseUrl + route, { method, headers: { Authorization: `Bearer ${access.token}`, 'Content-Type': 'application/json' }, body: body ? JSON.stringify(body) : undefined })).json();
  const ids = [];
  for (const dir of projects) {
    await app.evaluate(({ dialog }, chosen) => {
      dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [chosen] });
    }, dir);
    await page.locator('[data-testid="tab-projects"]').click();
    await page.locator('[data-testid="add-project"]').click();
    await sleep(800);
  }
  for (const project of (await api('GET', '/projects')).items) ids.push((await api('POST', `/projects/${project.id}/members`, { roleId: 'engineer', cli: 'claude-code' })).id);
  const [a1, b1] = ids;
  const pane = (id) => page.locator(`[data-testid="pane"][data-member="${id}"]`);
  const keyLines = (id) =>
    page.evaluate((member) => {
      const element = document.querySelector(`[data-testid="pane"][data-member="${member}"] [data-testid="terminal"]`);
      const terminal = element?.terminal;
      if (!terminal) return { mounted: false, lines: null, marker: null };
      const buffer = terminal.buffer.active;
      let lines = 0;
      for (let index = 0; index < buffer.length; index++) if (buffer.getLine(index).translateToString(true).startsWith('key:')) lines++;
      // A marker on the element tells a remount apart from the same terminal.
      element.dataset.marker ??= String(Math.random());
      return { mounted: true, lines, marker: element.dataset.marker };
    }, id);
  const goTo = (id) => page.locator(`[data-testid="lineup"] [data-member="${id}"] [data-testid="member-select"]`).click();
  await goTo(a1);
  await pane(a1).locator('.xterm-helper-textarea').waitFor({ state: 'attached', timeout: 20_000 });
  await sleep(2500);
  await pane(a1).locator('.xterm-helper-textarea').focus();
  await page.keyboard.type('keys');
  await page.keyboard.press('Enter');
  await sleep(800);
  for (const key of ['Control+c', 'Control+r', 'Shift+Tab', 'Escape', 'ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight']) {
    await page.keyboard.press(key);
    await sleep(150);
  }
  await sleep(500);
  const before = await keyLines(a1);
  const session = (await api('GET', `/members/${a1}`)).session.id;
  const logFile = path.join(profile, 'state', 'input-log.txt');
  const logLength = readFileSync(logFile, 'utf8').split('\n').filter(Boolean).length;
  await goTo(b1);
  await sleep(1500);
  const away = await keyLines(a1);
  await goTo(a1);
  // Counted every 20 ms from the moment of going back: how soon are the replayed lines there?
  const timeline = [];
  const startedAt = Date.now();
  while (Date.now() - startedAt < 2000) {
    const now = await keyLines(a1);
    timeline.push(`${Date.now() - startedAt}ms:${now.mounted ? now.lines : '-'}`);
    await sleep(20);
  }
  const after = await keyLines(a1);
  console.log('key lines in a1 after going back:', timeline.join(' '));
  const writes = readFileSync(logFile, 'utf8').split('\n').filter(Boolean).slice(logLength).filter((line) => line.split(' ')[1] === session);
  console.log(JSON.stringify({ before, whileAway: away, after, remounted: before.marker !== after.marker }, null, 1));
  console.log(`writes into a1 in between (${writes.length}):`);
  for (const line of writes) console.log(`  ${line}`);
} finally {
  await app.close().catch(() => undefined);
}
process.exit(0);
