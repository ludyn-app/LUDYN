// Diagnostic (smoke.mjs p2 "a click to move it back"): two members on screen; the keyboard is with the first; a click on
// the second's header must give the second the keyboard. Prints what happens at each step.
//   node scripts/diagnostics/header-click-focus.mjs [appRoot]
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import os from 'node:os';
import path from 'node:path';
import { _electron as electron } from 'playwright-core';

const root = path.resolve(process.argv[2] ?? path.join(import.meta.dirname, '..', '..'));
const here = path.resolve(import.meta.dirname, '..', '..');
const workDir = mkdtempSync(path.join(os.tmpdir(), 'header-focus-'));
const profile = path.join(workDir, 'profile');
const projectDir = path.join(workDir, 'game');
mkdirSync(projectDir, { recursive: true });
mkdirSync(profile, { recursive: true });
const fakeCli = path.join(here, 'tests', 'fixtures', 'fake-cli.mjs');
const bin = path.join(workDir, 'bin');
mkdirSync(bin);
for (const name of ['claude', 'codex']) writeFileSync(path.join(bin, `${name}.cmd`), ['@echo off', `set "FAKECLI_PERSONA=${name}"`, `"${process.execPath}" "${fakeCli}" %*`, ''].join('\r\n'));
writeFileSync(path.join(profile, 'settings.jsonc'), JSON.stringify({ 'cli.claudeCodePath': path.join(bin, 'claude.cmd'), 'cli.codexPath': path.join(bin, 'codex.cmd') }));
const env = { ...process.env, LOCALAPPDATA: path.join(workDir, 'lad') };
mkdirSync(env.LOCALAPPDATA, { recursive: true });
delete env.ELECTRON_RENDERER_URL;
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

const app = await electron.launch({ executablePath: createRequire(import.meta.url)('electron'), args: [root, `--profile=${profile}`], env });
try {
  const page = await app.firstWindow();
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
  await page.locator('[data-testid="first-screen"]').waitFor();
  const project = (await api('GET', '/projects')).items[0];
  const a = await api('POST', `/projects/${project.id}/members`, { roleId: 'engineer', cli: 'codex', name: 'A' });
  const b = await api('POST', `/projects/${project.id}/members`, { roleId: 'designer', cli: 'claude-code', name: 'B' });
  for (const member of [a, b]) await api('POST', `/members/${member.id}/sessions`, {});
  await sleep(1500);
  await api('PATCH', `/projects/${project.id}`, { view: { shownMemberIds: [a.id, b.id], columns: null }, focusedMemberId: a.id }).catch(() => undefined);
  for (const name of ['A', 'B']) {
    const toggle = page.locator('[data-testid="member"]', { hasText: name }).locator('[data-testid="member-shown"]');
    if ((await toggle.getAttribute('aria-checked')) !== 'true') await toggle.click();
  }
  await page.locator('[data-testid="pane"]').nth(1).waitFor();
  const report = async (label) => {
    const state = await page.evaluate(() => ({
      focusedPane: document.querySelector('[data-testid="pane"][data-focused="true"] [data-testid="terminal-title"]')?.textContent,
      active: document.activeElement ? `${document.activeElement.tagName}.${document.activeElement.className} in pane ${document.activeElement.closest('[data-testid="pane"]')?.querySelector('[data-testid="terminal-title"]')?.textContent}` : null,
      drawers: [...document.querySelectorAll('[data-testid="pane"]')].map((pane) => `${pane.querySelector('[data-testid="terminal-title"]')?.textContent}: drawer ${pane.querySelector('[data-testid="terminal-drawer"]')?.getAttribute('data-lifted') ?? 'none'}`),
    }));
    console.log(`${label}: ${JSON.stringify(state)}`);
  };
  const pane = (name) => page.locator('[data-testid="pane"]', { has: page.locator('[data-testid="terminal-title"]', { hasText: name }) });
  await report('both on screen');
  await pane('B').locator('.xterm-helper-textarea').focus();
  await page.keyboard.type('hi');
  await sleep(500);
  await report('after typing in B’s terminal');
  // As smoke.mjs: the roll call moves the keyboard to A.
  await page.keyboard.down('Control');
  await page.keyboard.press('Tab');
  await page.locator('[data-testid="roll-call"]').waitFor();
  const label = await page.locator('[data-testid="roll-call-member"]', { hasText: 'A' }).first().locator('[data-testid="roll-call-key"]').innerText();
  await page.keyboard.press(label);
  await page.keyboard.up('Control');
  await sleep(800);
  await report('after the roll call to A');
  await pane('B').locator('[data-testid="terminal-header"]').click();
  await sleep(1000);
  await report('after clicking B’s header');
  await page.screenshot({ path: path.join(workDir, 'after-click.png') });
  console.log(`screenshot: ${path.join(workDir, 'after-click.png')}`);
} finally {
  await app.close();
}
