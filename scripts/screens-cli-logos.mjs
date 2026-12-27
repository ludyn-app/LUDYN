// The makers' logos at 1366 wide: the top bar's three usage tags show the Claude, OpenAI and Antigravity logos instead of
// CC / CX / AG, each logo loaded, its name kept as the image's alt and in the tag's tooltip; so do the members' cards
// and head, 請人進來's cards and CLI choice, and settings → 隊員與 CLI. A temporary profile; the CLIs are stand-ins.
//
//   node scripts/screens-cli-logos.mjs [--shots <folder>]

import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import os from 'node:os';
import path from 'node:path';
import { parseArgs } from 'node:util';
import { electron } from './lib/electron.mjs';
import { toProjects } from './lib/new-look.mjs';

const root = path.resolve(import.meta.dirname, '..');
const { values: options } = parseArgs({ options: { shots: { type: 'string' } } });
const shotsDir = path.resolve(root, options.shots ?? path.join('out', 'shots', 'cli-logos'));
mkdirSync(shotsDir, { recursive: true });
const work = mkdtempSync(path.join(os.tmpdir(), 'ludyn-logo-screens-'));
let step = 0;
const passed = (text) => console.log(`  ok ${String(++step).padStart(2)}  ${text}`);

const game = path.join(work, 'projects', '城堡遊戲');
mkdirSync(path.join(game, 'ProjectSettings'), { recursive: true });
writeFileSync(path.join(game, 'ProjectSettings', 'ProjectVersion.txt'), 'm_EditorVersion: 6000.0.23f1\n');
const profile = path.join(work, 'profile');
mkdirSync(profile, { recursive: true });
const fakeCli = path.join(root, 'tests', 'fixtures', 'fake-cli.mjs');
const bin = path.join(work, 'bin');
mkdirSync(bin);
for (const [file, persona] of [['claude', 'claude'], ['codex', 'codex'], ['agy', 'agy']]) writeFileSync(path.join(bin, `${file}.cmd`), ['@echo off', `set "FAKECLI_PERSONA=${persona}"`, `"${process.execPath}" "${fakeCli}" %*`, ''].join('\r\n'));
writeFileSync(path.join(profile, 'settings.jsonc'), JSON.stringify({ 'cli.claudeCodePath': path.join(bin, 'claude.cmd'), 'cli.codexPath': path.join(bin, 'codex.cmd'), 'cli.antigravityPath': path.join(bin, 'agy.cmd') }, null, 2));

let app;
let page;
let access;
async function api(method, route, body) {
  const response = await fetch(access.baseUrl + route, { method, headers: { Authorization: `Bearer ${access.token}`, ...(body === undefined ? {} : { 'Content-Type': 'application/json' }) }, body: body === undefined ? undefined : JSON.stringify(body) });
  const text = await response.text();
  if (!response.ok) throw new Error(`${method} ${route} -> ${response.status} ${text}`);
  return text ? JSON.parse(text) : undefined;
}
const $ = (testId) => page.locator(`[data-testid="${testId}"]`);
const live = () => page.locator('[data-testid="connection"][data-state="live"][data-ready="true"]').waitFor({ timeout: 20_000 });
const hideUser = async () => {
  // The user's name never goes into a picture.
  const user = os.userInfo().username;
  await page.evaluate((user) => {
    const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
    for (let node = walker.nextNode(); node; node = walker.nextNode()) if (node.nodeValue.includes(user)) node.nodeValue = node.nodeValue.split(user).join('<user>');
  }, user);
  await page.mouse.move(0, 0);
};

let exitCode = 0;
try {
  const env = { ...process.env, LOCALAPPDATA: path.join(work, 'localappdata') };
  for (const name of Object.keys(env)) if (name.toUpperCase() === 'PATH') env.PATH = `${bin};${env[name]}`;
  for (const name of Object.keys(env)) if (name.toUpperCase() === 'PATH' && name !== 'PATH') delete env[name];
  delete env.ELECTRON_RENDERER_URL;
  app = await electron.launch({ executablePath: createRequire(import.meta.url)('electron'), args: [root, `--profile=${profile}`], env, timeout: 60_000 });
  page = await app.firstWindow({ timeout: 30_000 });
  await live();
  await page.evaluate(() => document.fonts.ready);
  await app.evaluate(({ BrowserWindow }) => {
    const window = BrowserWindow.getAllWindows()[0];
    window.setPosition(20, 10);
    window.setContentSize(1366, 768);
  });
  access = await page.evaluate(() => window.ludynShell.getApiAccess());

  // One project with one member on each CLI, so the bar sits over a real workspace.
  const projectId = (await api('POST', '/projects', { folderPath: game })).id;
  for (const [roleId, cli, name] of [['assistant', 'claude-code', '小橘'], ['engineer', 'codex', '阿碼'], ['artist', 'antigravity', '彩芽']]) await api('POST', `/projects/${projectId}/members`, { roleId, cli, name });
  await page.reload();
  await live();
  if (!(await $('project-list-page').isVisible())) await toProjects(page);
  await $('project-list-page').waitFor();
  await page.locator('[data-testid="project-cards"] > li').filter({ hasText: '城堡遊戲' }).locator('[data-testid="open-project"]').click();
  await page.locator('[data-testid="workspace"]').waitFor({ timeout: 20_000 });
  await page.evaluate(() => document.fonts.ready);

  const bars = $('quota-bars');
  await bars.waitFor();
  const tags = bars.locator('.usage-quota__tag');
  assert.equal(await tags.count(), 3, 'three usage tags');
  const seen = await tags.evaluateAll((all) =>
    all.map((tag) => {
      const img = tag.querySelector('img.cli-logo');
      const gauge = tag.closest('.usage-quota');
      return { cli: tag.dataset.cli, text: tag.textContent.trim(), loaded: !!img && img.complete && img.naturalWidth > 0, alt: img?.alt ?? null, box: img ? img.getBoundingClientRect().width : 0, tooltip: gauge?.title || gauge?.getAttribute('aria-label') || '' };
    }),
  );
  assert.deepEqual(seen.map((one) => one.cli), ['claude-code', 'codex', 'antigravity']);
  assert.ok(seen.every((one) => one.text === ''), `no CC / CX / AG text left: ${JSON.stringify(seen)}`);
  passed('the three tags hold no CC / CX / AG text');
  assert.ok(seen.every((one) => one.loaded && one.box >= 12), `every logo loaded and on screen: ${JSON.stringify(seen)}`);
  passed('the three logos are loaded and drawn');
  assert.deepEqual(seen.map((one) => one.alt), ['Claude Code', 'Codex', 'Antigravity CLI']);
  assert.ok(seen.every((one, index) => one.tooltip.startsWith(['Claude Code', 'Codex', 'Antigravity CLI'][index])), `each tooltip starts with the CLI's name: ${JSON.stringify(seen)}`);
  passed("each logo's alt is the CLI's name, and the gauge's tooltip still names it");

  await hideUser();
  await page.screenshot({ path: path.join(shotsDir, '01-topbar-1366.png') });
  const box = await bars.boundingBox();
  await page.screenshot({ path: path.join(shotsDir, '02-topbar-logos-closeup.png'), clip: { x: Math.max(0, box.x - 12), y: Math.max(0, box.y - 8), width: box.width + 24, height: box.height + 16 } });
  passed('pictures: the whole window at 1366, and the gauges close up');

  // Step 2: everywhere else a CLI's maker is shown. The cards and the head (in picture 01): each mark holds the logo.
  const marks = await page.locator('[data-testid="member-tool"], [data-testid="head-tool"]').evaluateAll((all) => all.map((mark) => ({ cli: mark.dataset.cli, text: mark.textContent.trim(), alt: mark.querySelector('img.cli-logo')?.alt ?? null, loaded: !!mark.querySelector('img.cli-logo')?.naturalWidth })));
  assert.ok(marks.length >= 4, `the three cards' marks and the head's: ${JSON.stringify(marks)}`);
  assert.ok(marks.every((one) => one.text === '' && one.loaded && one.alt), `every mark is a loaded logo with its name, no CC / CX / AG: ${JSON.stringify(marks)}`);
  passed(`the members' marks (${marks.length}) are logos, no CC / CX / AG`);

  // 辦公室: the usage board's rows hold the logos. The whole office, then the board zoomed in by hovering it.
  await $('show-office').click();
  const board = $('office-board-usage');
  await board.waitFor({ timeout: 20_000 });
  await page.waitForFunction(() => {
    const logos = [...document.querySelectorAll('[data-testid="office-board-usage"] img.office-board__logo')];
    return logos.length === 3 && logos.every((one) => one.complete && one.naturalWidth > 0);
  }, undefined, { timeout: 20_000 });
  const rows = await board.locator('.office-board__usage').evaluateAll((all) => all.map((row) => ({ cli: row.dataset.cli, alt: row.querySelector('img.office-board__logo')?.alt ?? null, bold: row.querySelector('b')?.textContent ?? null })));
  assert.deepEqual(rows.map((one) => one.alt), ['Claude Code', 'Codex', 'Antigravity CLI'], `the board's logos: ${JSON.stringify(rows)}`);
  assert.ok(rows.every((one) => one.bold === null), `no CC / CX / AG left on the board: ${JSON.stringify(rows)}`);
  await page.waitForTimeout(1500);
  await hideUser();
  await page.screenshot({ path: path.join(shotsDir, '06-office.png') });
  const boardBox = await board.boundingBox();
  await page.mouse.move(boardBox.x + boardBox.width / 2, boardBox.y + boardBox.height / 2);
  await page.waitForTimeout(800);
  await page.screenshot({ path: path.join(shotsDir, '07-office-usage-board.png') });
  passed("辦公室: the usage board shows the three logos, named in their alt");
  await page.mouse.move(0, 0);
  await $('show-roster').click();

  // 請人進來: the cards' badges, then 調整 with the CLI choice.
  await $('invite').click();
  await $('cast').waitFor();
  await page.mouse.move(0, 0);
  await hideUser();
  await page.screenshot({ path: path.join(shotsDir, '03-cast-cards.png') });
  await $('cast-card-engineer').click();
  await $('cast-adjust').click();
  await $('cast-adjust-form').waitFor();
  const choice = page.locator('[data-testid^="cast-cli-"]').first();
  await choice.scrollIntoViewIfNeeded();
  const choices = await page.locator('[data-testid^="cast-cli-"]').evaluateAll((all) => all.map((one) => ({ text: one.textContent.trim(), loaded: !!one.querySelector('img.cli-logo')?.naturalWidth })));
  assert.ok(choices.length === 3 && choices.every((one) => one.loaded && one.text.length > 0), `each CLI choice has its logo and its name: ${JSON.stringify(choices)}`);
  await hideUser();
  await page.screenshot({ path: path.join(shotsDir, '04-cast-cli-choice.png') });
  passed('請人進來: the cards and the CLI choice show the logos, the choice keeps the names');
  await page.keyboard.press('Escape');
  await $('cast').waitFor({ state: 'detached' });

  // Settings → 隊員與 CLI: each CLI found, with its logo.
  if ((await $('settings-page').count()) === 0) await $('open-settings').click();
  await $('settings-page').waitFor();
  await $('settings-tab-crew').click();
  const found = await $('cli-found').locator('li').evaluateAll((all) => all.map((one) => ({ text: one.textContent.trim(), loaded: !!one.querySelector('img.cli-logo')?.naturalWidth })));
  assert.ok(found.length === 3 && found.every((one) => one.loaded && one.text.length > 0), `each CLI found has its logo: ${JSON.stringify(found)}`);
  await $('cli-found').evaluate((list) => list.scrollIntoView({ block: 'center' }));
  await page.waitForTimeout(300);
  await hideUser();
  await page.screenshot({ path: path.join(shotsDir, '05-settings-crew.png') });
  passed('settings, 隊員與 CLI: each CLI with its logo and its line');
} catch (error) {
  exitCode = 1;
  console.error('screens-cli-logos FAILED:', error);
  if (page) await page.screenshot({ path: path.join(shotsDir, 'failed.png') }).catch(() => undefined);
} finally {
  await app?.close().catch(() => undefined);
  rmSync(work, { recursive: true, force: true, maxRetries: 5, retryDelay: 500 });
}
console.log(exitCode === 0 ? `${step} checks passed. Pictures: ${shotsDir}` : 'FAILED');
process.exit(exitCode);
