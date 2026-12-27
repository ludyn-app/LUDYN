// Checks the Git page in the window (#29), against a bare repository in a temporary folder as the remote. No real
// git host and no credential helper are involved.
//
//   node scripts/smoke-git.mjs [--shots <folder>]

import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import os from 'node:os';
import path from 'node:path';
import { parseArgs } from 'node:util';
import { electron } from './lib/electron.mjs';

const root = path.resolve(import.meta.dirname, '..');
const { values: options } = parseArgs({ options: { shots: { type: 'string' } } });
const shotsDir = path.resolve(root, options.shots ?? path.join(os.tmpdir(), 'ludyn-git-shots'));
mkdirSync(shotsDir, { recursive: true });
const workDir = mkdtempSync(path.join(os.tmpdir(), 'git-smoke-'));
const profile = path.join(workDir, 'profile');
mkdirSync(profile, { recursive: true });
const gitIn = (cwd, ...args) => execFileSync('git', args, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
const bare = path.join(workDir, 'host.git');
gitIn(workDir, 'init', '-q', '--bare', '-b', 'main', bare);
const projectDir = path.join(workDir, 'castle-game');
gitIn(workDir, 'clone', '-q', bare, projectDir);
gitIn(projectDir, 'config', 'user.name', 'Test Person');
gitIn(projectDir, 'config', 'user.email', 'person@example.invalid');
writeFileSync(path.join(projectDir, 'README.md'), '# castle\n');
gitIn(projectDir, 'add', '.');
gitIn(projectDir, 'commit', '-q', '-m', 'start');
gitIn(projectDir, 'push', '-q', '-u', 'origin', 'main');
// A stand-in Claude Code for the member who writes the commit message (#30): no real CLI, no quota.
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
    await sleep(50);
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
  await page.evaluate(() => document.fonts.ready);
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setBounds({ x: 20, y: 10, width: 1400, height: 1000 }));
  await app.evaluate(({ dialog }, chosen) => {
    dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [chosen] });
  }, projectDir);
  await page.locator('[data-testid="add-project"]').click();
  // Since the first run without setup a new project seats a member by itself, so the first screen only flashes by
  // (waiting for it raced with that): the work area is what comes to stay.
  await page.locator('[data-testid="workspace"]').waitFor();
  const access = await page.evaluate(() => window.ludynShell.getApiAccess());
  const api = async (method, route, body) => {
    const response = await fetch(access.baseUrl + route, { method, headers: { Authorization: `Bearer ${access.token}`, ...(body ? { 'Content-Type': 'application/json' } : {}) }, body: body ? JSON.stringify(body) : undefined });
    return response.json();
  };
  const project = (await api('GET', '/projects')).items[0];
  await api('POST', `/projects/${project.id}/members`, { roleId: 'engineer', cli: 'claude-code', name: '栩行' });
  const $ = (testId) => page.locator(`[data-testid="${testId}"]`);
  await $('open-git').click();
  await $('git-page').waitFor();
  await until(() => $('git-branch').innerText().catch(() => ''), (text) => text.includes('main'), 'the branch');
  passed('git 8', `the Git page opens from the top bar: ${await $('git-branch').innerText()}`);

  console.log('Acceptance 1: a changed file shows within 2 s, with the right diff');
  const started = Date.now();
  writeFileSync(path.join(projectDir, 'README.md'), '# castle\n\nA new line about the gate.\n');
  // Since priority 2-2 the changes not staged yet are in groups by who changed them; README.md has no member's record,
  // so it is in "changes from before LUDYN was recording", which starts folded: unfold it first.
  const unrecorded = $('git-groups').locator('[data-testid="git-group"][data-kind="unrecorded"]');
  await unrecorded.waitFor({ timeout: 5000 });
  if ((await unrecorded.locator('.groups__fold').getAttribute('aria-expanded')) !== 'true') await unrecorded.locator('.groups__fold').click();
  const row = $('git-groups').locator('[data-testid="git-group-file"][data-path="README.md"]');
  await row.waitFor({ timeout: 5000 });
  const shownMs = Date.now() - started;
  assert.ok(shownMs < 2000, `${shownMs} ms`);
  await row.locator('.git__fileName').click();
  await until(() => $('git-diff-text').innerText().catch(() => ''), (text) => text.includes('+A new line about the gate.'), 'the diff');
  passed('git 1', `the changed file is on the page ${shownMs} ms after it was written, and its diff shows the new line`);
  await page.screenshot({ path: path.join(shotsDir, '01-changed-file-and-diff.png') });

  console.log('Acceptance 2: stage, write a message, commit');
  await row.locator('[data-testid="git-stage"]').click();
  await $('git-staged').locator('[data-testid="git-file"][data-path="README.md"]').waitFor();
  // #30: what goes to whom is on screen before the button is pressed; one press fills the box, nothing is committed.
  await until(() => $('git-ask-preview').innerText().catch(() => ''), (text) => text.includes('栩行') && text.includes('1 個檔'), 'the preview of what is sent');
  passed('git 5', `before asking, the page says: ${(await $('git-ask-preview').innerText()).split('\n')[0]}`);
  await page.screenshot({ path: path.join(shotsDir, '02-staged-with-preview.png') });
  const headBefore = gitIn(projectDir, 'rev-parse', 'HEAD');
  const askedAt = Date.now();
  await $('git-ask').click();
  const written = await until(() => $('git-message').inputValue(), (value) => value.trim() !== '', 'the message box to be filled', 30_000);
  const tookMs = Date.now() - askedAt;
  assert.match(written, /README\.md/, 'it fits the change: it names the changed file');
  assert.equal(gitIn(projectDir, 'rev-parse', 'HEAD'), headBefore, 'nothing was committed by asking');
  passed('git 1', `one press: the box has "${written.split('\n')[0]}" after ${tookMs} ms (stand-in CLI), naming the changed file; nothing was committed`);
  await page.screenshot({ path: path.join(shotsDir, '02b-message-written.png') });
  await $('git-commit').click();
  const outputOf = async (step) => ((await $('git-output').getAttribute('data-step').catch(() => null)) === step ? $('git-output').getAttribute('data-ok') : null);
  const committed = await until(() => outputOf('commit'), (value) => value !== null, 'the commit to finish', 30_000);
  assert.equal(committed, 'true', await $('git-output').innerText());
  assert.equal(gitIn(projectDir, 'log', '-1', '--format=%s|%an'), `${written.split('\n')[0]}|Test Person`);
  passed('git 2', `git log has the commit, by the user git knows: ${gitIn(projectDir, 'log', '-1', '--format=%s|%an')}`);
  await until(() => $('git-ahead-behind').innerText(), (text) => text.includes('領先 1'), 'one ahead');

  console.log('Acceptance 3: push');
  await $('git-push').click();
  await until(() => $('git-ahead-behind').innerText(), (text) => text.includes('領先 0'), 'the ahead count back to 0', 30_000);
  assert.equal(gitIn(bare, 'rev-parse', 'main'), gitIn(projectDir, 'rev-parse', 'HEAD'));
  passed('git 3', 'after the push the remote has the commit and the page says 領先 0');
  await page.screenshot({ path: path.join(shotsDir, '03-pushed.png') });

  console.log('Acceptance 4: a new branch');
  await $('git-new-branch').fill('feature/gate');
  await $('git-create-branch').click();
  await until(() => $('git-branch').innerText(), (text) => text.includes('feature/gate'), 'the new branch on the page');
  assert.equal(gitIn(projectDir, 'branch', '--show-current'), 'feature/gate');
  passed('git 4', 'create and switch: git branch shows feature/gate, and so does the page');
  assert.match(await $('git-push').innerText(), /origin\/feature\/gate/);
  passed('git 4', `without an upstream the push button says where it will go: ${await $('git-push').innerText()}`);
  await page.screenshot({ path: path.join(shotsDir, '04-new-branch.png') });

  // Minimised: no reads are scheduled; restored: one at once.
  const reads = [];
  page.on('request', (request) => {
    if (/\/projects\/[^/]+\/git$/.test(new URL(request.url()).pathname)) reads.push(Date.now());
  });
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].minimize());
  await sleep(1500); // a read already under way may still finish
  const whileHidden = reads.length;
  await sleep(3000);
  assert.equal(reads.length, whileHidden, `no reads while minimised (${reads.length - whileHidden} in 3 s)`);
  const restoredAt = Date.now();
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].restore());
  await until(() => reads.filter((at) => at >= restoredAt).length, (count) => count >= 1, 'a read as soon as the window is back', 3000);
  passed('git 29', `minimised: no reads for 3 s; restored: a read after ${reads.find((at) => at >= restoredAt) - restoredAt} ms`);

  // A refused step shows git's own words.
  await $('git-new-branch').fill('bad..name');
  await $('git-create-branch').click();
  await until(() => outputOf('branch'), (value) => value === 'false', 'the refusal');
  passed('git 13', `a branch name git does not accept is refused, with its reason on the page: ${(await $('git-output').innerText()).split('\n').slice(0, 2).join(' / ')}`);
  await page.screenshot({ path: path.join(shotsDir, '05-refused-name.png') });
} catch (error) {
  exitCode = 1;
  console.error(error);
  await page?.screenshot({ path: path.join(shotsDir, 'failed.png') }).catch(() => undefined);
} finally {
  await app?.close().catch(() => undefined);
}
console.log(exitCode === 0 ? `All ${step} checks passed. Screenshots: ${shotsDir}` : 'FAILED');
process.exit(exitCode);
