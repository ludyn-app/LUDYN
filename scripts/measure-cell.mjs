// Measures, in the real window, what one member's cell is made of, so that the smallest size a
// cell may have (src/shared/crew-view.ts) comes from numbers and not from a guess.
//
//   npm run compile
//   node scripts/measure-cell.mjs
//
// It starts LUDYN on a throwaway profile with the stand-in CLI, puts two members side by side
// and prints the measurements as JSON. Nothing is asserted.

import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import os from 'node:os';
import path from 'node:path';
import { _electron as electron } from 'playwright-core';

const root = path.resolve(import.meta.dirname, '..');
const workDir = mkdtempSync(path.join(os.tmpdir(), 'ludyn-measure-'));
const project = path.join(workDir, 'project');
mkdirSync(project, { recursive: true });
const bin = path.join(workDir, 'bin');
mkdirSync(bin);
for (const name of ['claude', 'codex']) {
  writeFileSync(path.join(bin, `${name}.cmd`), ['@echo off', `set "FAKECLI_PERSONA=${name}"`, `"${process.execPath}" "${path.join(root, 'tests', 'fixtures', 'fake-cli.mjs')}" %*`, ''].join('\r\n'));
}
const env = { ...process.env };
for (const name of Object.keys(env)) if (name.toUpperCase() === 'PATH') delete env[name];
env.PATH = `${bin};${path.join(process.env.SystemRoot ?? 'C:\\Windows', 'System32')};${path.dirname(process.execPath)}`;
delete env.ELECTRON_RENDERER_URL;

const app = await electron.launch({ executablePath: createRequire(import.meta.url)('electron'), args: [root, `--profile=${path.join(workDir, 'home')}`], env });
try {
  const page = await app.firstWindow();
  await page.locator('[data-testid="connection"][data-state="live"][data-ready="true"]').waitFor({ timeout: 20_000 });
  await page.evaluate(() => document.fonts.ready);
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setBounds({ x: 40, y: 30, width: 1500, height: 900 }));
  await app.evaluate(({ dialog }, chosen) => {
    dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [chosen] });
  }, project);
  await page.locator('[data-testid="add-project"]').click();
  await page.locator('[data-testid="first-screen"] [data-cli="claude-code"] [data-testid="applicant-come-in"]').click();
  await page.locator('[data-testid="terminal"]').waitFor();
  await page.locator('[data-testid="invite"]').click();
  await page.locator('[data-testid="invite-panel"] [data-cli="claude-code"] [data-testid="applicant-come-in"]').click();
  await page.locator('[data-testid="invite-panel"]').waitFor({ state: 'detached' });
  for (const toggle of await page.locator('[data-testid="member-shown"][aria-checked="false"]').all()) await toggle.click();
  await page.locator('[data-testid="pane"]').nth(1).waitFor();
  // One member finishes a turn, so its header carries the longest sentence and the most buttons.
  await page.locator('[data-testid="pane"][data-focused="true"] .xterm-helper-textarea').focus();
  await page.keyboard.type('work 1');
  await page.keyboard.press('Enter');
  await page.locator('[data-testid="pane"][data-focused="true"] [data-testid="take-break"]').waitFor({ timeout: 10_000 });
  await page.waitForTimeout(500);

  const measured = await page.evaluate(() => {
    const round = (value) => Math.round(value * 100) / 100;
    const box = (element) => element.getBoundingClientRect();
    const paneOf = (focused) => document.querySelector(`[data-testid="pane"][data-focused="${focused}"]`);
    const parts = (pane) => {
      const terminalBox = pane.querySelector('[data-testid="terminal"]');
      const terminal = terminalBox.terminal;
      const screen = box(terminalBox.querySelector('.xterm-screen'));
      const header = pane.querySelector('[data-testid="terminal-header"]');
      // The width the header needs when nothing in it may be squeezed or wrapped.
      const copy = header.cloneNode(true);
      copy.style.cssText = 'position:absolute;visibility:hidden;width:max-content;flex-wrap:nowrap';
      header.parentElement.append(copy);
      const headerNeeds = box(copy).width;
      copy.remove();
      const composer = pane.querySelector('[data-testid="composer"], .composer');
      return {
        pane: { width: round(box(pane).width), height: round(box(pane).height) },
        terminal: { columns: terminal.cols, rows: terminal.rows, cellWidth: round(screen.width / terminal.cols), cellHeight: round(screen.height / terminal.rows) },
        // Everything in the pane's width that is not characters: borders, padding, the scrollbar.
        besideTheText: round(box(pane).width - screen.width),
        header: { height: round(box(header).height), widthItNeeds: round(headerNeeds), buttons: [...header.querySelectorAll('button')].map((button) => button.textContent.trim()) },
        messageBox: composer ? { height: round(box(composer).height), folded: composer.classList.contains('composer--folded') } : null,
        // Everything in the pane's height that is not the header, the text or the message box.
        aroundTheText: round(box(pane).height - box(header).height - screen.height - (composer ? box(composer).height : 0)),
      };
    };
    // How tall the fullest header (keyboard here, a finished turn: the most buttons) becomes at each cell width.
    const fullest = paneOf(true).querySelector('[data-testid="terminal-header"]');
    const headerHeightAt = {};
    for (let width = 300; width <= 700; width += 20) {
      const copy = fullest.cloneNode(true);
      copy.style.cssText = 'position:absolute;visibility:hidden;box-sizing:border-box;width:' + width + 'px';
      fullest.parentElement.append(copy);
      headerHeightAt[width] = round(box(copy).height);
      copy.remove();
    }
    return {
      headerHeightAt,
      fontSize: document.querySelector('[data-testid="terminal"]').terminal.options.fontSize,
      lineHeight: document.querySelector('[data-testid="terminal"]').terminal.options.lineHeight,
      devicePixelRatio: window.devicePixelRatio,
      withTheKeyboard: parts(paneOf(true)),
      withoutTheKeyboard: parts(paneOf(false)),
    };
  });
  // The same header in English, whose labels are longer.
  await page.evaluate(async () => {
    const access = await window.ludynShell.getApiAccess();
    await fetch(access.baseUrl + '/settings?scope=global', { method: 'PATCH', headers: { Authorization: 'Bearer ' + access.token, 'Content-Type': 'application/json' }, body: JSON.stringify({ values: { 'language.interface': 'en' } }) });
  });
  await page.locator('[data-testid="take-break"]', { hasText: 'Take a break' }).waitFor();
  measured.headerHeightAtInEnglish = await page.evaluate(() => {
    const header = document.querySelector('[data-testid="pane"][data-focused="true"] [data-testid="terminal-header"]');
    const heights = {};
    for (let width = 300; width <= 700; width += 20) {
      const copy = header.cloneNode(true);
      copy.style.cssText = 'position:absolute;visibility:hidden;box-sizing:border-box;width:' + width + 'px';
      header.parentElement.append(copy);
      heights[width] = Math.round(copy.getBoundingClientRect().height * 100) / 100;
      copy.remove();
    }
    return heights;
  });
  console.log(JSON.stringify(measured, null, 2));
} finally {
  await app.close().catch(() => {});
  rmSync(workDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
}
