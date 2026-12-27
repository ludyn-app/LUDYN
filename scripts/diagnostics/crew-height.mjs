// Diagnostic (stamp map, full smoke #8 regression): with four members at 1500x1000, how tall is the terminals' area,
// how much does the view switch take, and is that enough for two rows of panes (2 x MIN_CELL_HEIGHT)?
//   node scripts/diagnostics/crew-height.mjs
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import os from 'node:os';
import path from 'node:path';
import { _electron as electron } from 'playwright-core';
import { MIN_CELL_HEIGHT } from '../../src/shared/crew-view.ts';

const root = path.resolve(import.meta.dirname, '..', '..');
const workDir = mkdtempSync(path.join(os.tmpdir(), 'crew-height-'));
const profile = path.join(workDir, 'profile');
const projectDir = path.join(workDir, 'game');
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
const app = await electron.launch({ executablePath: createRequire(import.meta.url)('electron'), args: [root, `--profile=${profile}`], env });
try {
  const page = await app.firstWindow();
  await page.locator('[data-testid="connection"][data-state="live"][data-ready="true"]').waitFor({ timeout: 20_000 });
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setBounds({ x: 40, y: 10, width: 1500, height: 1000 }));
  const access = await page.evaluate(() => window.ludynShell.getApiAccess());
  const api = async (method, route, body) => (await fetch(access.baseUrl + route, { method, headers: { Authorization: `Bearer ${access.token}`, 'Content-Type': 'application/json' }, body: body ? JSON.stringify(body) : undefined })).json();
  await app.evaluate(({ dialog }, chosen) => {
    dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [chosen] });
  }, projectDir);
  await page.locator('[data-testid="add-project"]').click();
  await page.locator('[data-testid="first-screen"]').waitFor();
  const project = (await api('GET', '/projects')).items[0];
  for (const roleId of ['engineer', 'tester', 'designer', 'artist']) await api('POST', `/projects/${project.id}/members`, { roleId, cli: 'claude-code' });
  await page.locator('[data-testid="crew"]').waitFor({ timeout: 20_000 });
  await new Promise((resolve) => setTimeout(resolve, 1500));
  const measure = () =>
    page.evaluate(() => ({
      inside: window.innerHeight,
      crew: document.querySelector('[data-testid="crew"]')?.clientHeight ?? null,
      viewSwitch: document.querySelector('.viewbar--switch')?.getBoundingClientRect().height ?? 0,
      bars: [...document.querySelectorAll('.stage > .viewbar')].map((bar) => `${bar.getAttribute('data-testid')}:${Math.round(bar.getBoundingClientRect().height)}`),
    }));
  const withSwitch = await measure();
  await page.evaluate(() => document.querySelector('.viewbar--switch')?.style.setProperty('display', 'none'));
  await new Promise((resolve) => setTimeout(resolve, 300));
  const withoutSwitch = await measure();
  console.log(JSON.stringify({ neededForTwoRows: 2 * MIN_CELL_HEIGHT, withSwitch, withoutSwitch }, null, 1));
} finally {
  await app.close().catch(() => undefined);
}
process.exit(0);
