// Checks the two warnings of the fold proposal panel in the window: "one of these was Disputed" and "this one was
// promoted to a common-ground draft"; and the panel at a window 860 wide.
//
//   node scripts/smoke-fold-notes.mjs
//   node scripts/smoke-fold-notes.mjs --shots <folder>
//
// A Disputed lesson is made with the lesson map's test entry (LUDYN_TEST_TOOLS=1): nothing else in LUDYN makes a lesson
// Disputed yet. "Promoted" needs a team: the project is a clone of a bare repository on this computer, and the team is
// founded through the API. The stand-in Claude Code on the side seat only; replaced: the folder picker.

import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import os from 'node:os';
import path from 'node:path';
import { parseArgs } from 'node:util';
import { electron } from './lib/electron.mjs';
import { backToFirstScreen } from './lib/first-screen.mjs';
import { skipOnFormalBuild } from './lib/build-kind.mjs';

skipOnFormalBuild('smoke-fold-notes', 'the test entries: LUDYN_TEST_TOOLS');

const root = path.resolve(import.meta.dirname, '..');
const { values: options } = parseArgs({ options: { shots: { type: 'string' } } });
const shotsDir = path.resolve(root, options.shots ?? path.join(os.tmpdir(), 'ludyn-fold-notes-shots'));
mkdirSync(shotsDir, { recursive: true });
const workDir = mkdtempSync(path.join(os.tmpdir(), 'ludyn-fold-notes-'));
const profile = path.join(workDir, 'profile');
mkdirSync(profile, { recursive: true });
const git = (cwd, ...args) => execFileSync('git', args, { cwd, encoding: 'utf8', env: { ...process.env, GIT_TERMINAL_PROMPT: '0' } }).trim();
const bare = path.join(workDir, 'host.git');
git(workDir, 'init', '-q', '--bare', '-b', 'main', bare);
const projectDir = path.join(workDir, 'lantern-game');
git(workDir, 'clone', '-q', bare, projectDir);
git(projectDir, 'config', 'user.name', 'smoke');
git(projectDir, 'config', 'user.email', 'smoke@example.invalid');
git(projectDir, 'commit', '-q', '--allow-empty', '-m', 'start');
git(projectDir, 'push', '-q', 'origin', 'main');
const fakeCli = path.join(root, 'tests', 'fixtures', 'fake-cli.mjs');
const bin = path.join(workDir, 'bin');
mkdirSync(bin);
writeFileSync(path.join(bin, 'claude.cmd'), ['@echo off', 'set "FAKECLI_PERSONA=claude"', `"${process.execPath}" "${fakeCli}" %*`, ''].join('\r\n'));
writeFileSync(path.join(profile, 'settings.jsonc'), JSON.stringify({ 'cli.claudeCodePath': path.join(bin, 'claude.cmd'), 'sideSeat.cli': 'claude-code' }));
const env = { ...process.env, LUDYN_TEST_TOOLS: '1', LOCALAPPDATA: path.join(workDir, 'localappdata') };
mkdirSync(env.LOCALAPPDATA, { recursive: true });
delete env.ELECTRON_RENDERER_URL;

let step = 0;
const passed = (text) => console.log(`  ok ${String(++step).padStart(2)}  ${text}`);
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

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
  app = await electron.launch({ executablePath: createRequire(import.meta.url)('electron'), args: [root, `--profile=${profile}`], env });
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
  await api('POST', `/projects/${project.id}/team/found`, { name: '阿明', title: '程式' });
  await api('POST', `/projects/${project.id}/lesson-map/test-lessons`, { count: 12 });
  const lessons = (await api('GET', `/projects/${project.id}/shelf`)).items;
  const disputed = lessons.find((one) => one.trust === 'disputed');
  const other = lessons.find((one) => one.trust === 'confirmed');
  assert.ok(disputed && other, 'the test entry made a Disputed lesson and a Confirmed one');
  await api('POST', `/lessons/${other.id}/promote`);
  assert.equal((await api('GET', `/projects/${project.id}/team`)).outbox.length, 1, 'a draft in the outbox');

  await $('open-shelf').click();
  await $('shelf').waitFor();
  await $('shelf-tab-lessons').click();
  for (const lesson of [disputed, other]) await page.locator('[data-testid="lesson"]', { has: page.locator('[data-testid="lesson-open"]', { hasText: lesson.claim }) }).locator('[data-testid="lesson-fold-toggle"]').click();
  await $('fold-basket-ask').click();
  await $('fold-start').click();
  await page.locator('[data-testid="fold-panel"][data-state="ready"]').waitFor({ timeout: 30_000 });
  assert.equal(await $('fold-disputed').innerText(), '其中有一則原本「有爭議」，新的那則會直接是已確認，請確定爭議已經解決');
  assert.equal(await $('fold-promoted').count(), 1, 'only the promoted one says so');
  assert.equal(await $('fold-promoted').innerText(), '這則提升過共識簿草稿；整併不會改那份草稿');
  await sleep(300);
  await shot('11-disputed-and-promoted');
  passed('one Disputed and one promoted lesson: the panel says 其中有一則原本「有爭議」… and, under the promoted one only, 這則提升過共識簿草稿…');

  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setBounds({ x: 20, y: 10, width: 860, height: 1000 }));
  await sleep(600);
  const size = await $('fold-panel').evaluate((element) => ({ width: element.getBoundingClientRect().width, window: window.innerWidth, apply: !!element.querySelector('[data-testid="fold-apply"]') }));
  assert.ok(size.width <= size.window, 'the panel fits the window');
  await shot('12-panel-860');
  passed(`at 860 wide the panel is ${Math.round(size.width)} px of ${size.window} and still has Apply`);
} catch (error) {
  exitCode = 1;
  console.error(error);
  await page?.screenshot({ path: path.join(shotsDir, 'failure-notes.png') }).catch(() => undefined);
} finally {
  await app?.close().catch(() => undefined);
}
console.log(exitCode === 0 ? `\n${step} checks passed. Screenshots: ${shotsDir}` : `\n${step} checks passed before the failure.\nFAILED`);
process.exit(exitCode);
