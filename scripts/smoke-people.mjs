// Checks the human team (first version) in the window, with two LUDYNs running at the same
// time on one computer: profile A and profile B, each working in its own clone of a local
// bare repository that stands in for the git host. The rules themselves are covered by
// tests/core/people.test.ts; this script checks what the board shows and that its buttons do
// what they say. Nothing here talks to GitHub.
//
//   node scripts/smoke-people.mjs                                     the compiled app in dist/
//   node scripts/smoke-people.mjs --exe out/LUDYN-win32-x64/LUDYN.exe     the packaged app
//   node scripts/smoke-people.mjs --shots <folder>
//
// Replaced: the folder picker. The "test member" is the development route
// POST /members/{id}/tools/{name}, the same code the tool server runs.

import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import os from 'node:os';
import path from 'node:path';
import { parseArgs } from 'node:util';
import { electron } from './lib/electron.mjs';
import { backToFirstScreen } from './lib/first-screen.mjs';

const root = path.resolve(import.meta.dirname, '..');
const { values: options } = parseArgs({ options: { exe: { type: 'string' }, shots: { type: 'string' } } });
const shotsDir = path.resolve(root, options.shots ?? path.join(os.tmpdir(), 'ludyn-people-shots'));
mkdirSync(shotsDir, { recursive: true });
const workDir = mkdtempSync(path.join(os.tmpdir(), 'ludyn-people-smoke-'));

const gitIn = (cwd, ...args) => execFileSync('git', args, { cwd, encoding: 'utf8', env: { ...process.env, GIT_TERMINAL_PROMPT: '0' } }).trim();
const bare = path.join(workDir, 'host.git');
gitIn(workDir, 'init', '--bare', '-b', 'main', bare);
const seed = path.join(workDir, 'seed');
gitIn(workDir, 'clone', '-q', bare, seed);
gitIn(seed, 'config', 'user.name', 'seed');
gitIn(seed, 'config', 'user.email', 'seed@example.invalid');
mkdirSync(path.join(seed, 'Assets', 'Scenes'), { recursive: true });
mkdirSync(path.join(seed, 'Docs'), { recursive: true });
writeFileSync(path.join(seed, 'Assets', 'Scenes', 'Level1.unity'), 'scene v1\n');
writeFileSync(path.join(seed, 'Docs', 'plan.md'), '# plan\n');
gitIn(seed, 'add', '.');
gitIn(seed, 'commit', '-q', '-m', 'start');
gitIn(seed, 'push', '-q', 'origin', 'main');

// Stand-in CLIs only: a member must never start the real Claude Code or Codex that may be
// installed on this computer. Their paths are set in every profile, and they come first on PATH.
const fakeCli = path.join(root, 'tests', 'fixtures', 'fake-cli.mjs');
const bin = path.join(workDir, 'bin');
mkdirSync(bin, { recursive: true });
for (const name of ['claude', 'codex']) {
  writeFileSync(path.join(bin, `${name}.cmd`), ['@echo off', `set "FAKECLI_PERSONA=${name}"`, `"${process.execPath}" "${fakeCli}" %*`, ''].join('\r\n'));
}
const STAND_INS = { 'cli.claudeCodePath': path.join(bin, 'claude.cmd'), 'cli.codexPath': path.join(bin, 'codex.cmd') };
const env = { ...process.env };
for (const name of Object.keys(env)) if (name.toUpperCase() === 'PATH') env.PATH = `${bin};${env[name]}`;
for (const name of Object.keys(env)) if (name.toUpperCase() === 'PATH' && name !== 'PATH') delete env[name];
env.LOCALAPPDATA = path.join(workDir, 'localappdata');
mkdirSync(env.LOCALAPPDATA, { recursive: true });
delete env.ELECTRON_RENDERER_URL;
const executablePath = options.exe ? path.resolve(root, options.exe) : createRequire(import.meta.url)('electron');

let step = 0;
const passed = (condition, text) => console.log(`  ok ${String(++step).padStart(2)}  [${condition}] ${text}`);
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
async function until(read, accept, what, timeoutMs = 15_000) {
  const deadline = Date.now() + timeoutMs;
  let last;
  do {
    last = await read();
    if (accept(last)) return last;
    await sleep(100);
  } while (Date.now() < deadline);
  throw new Error(`Timed out waiting for ${what}. Last: ${JSON.stringify(last)?.slice(0, 600)}`);
}

/** One running LUDYN with its own profile and its own clone. */
async function start(name, x, settings = {}) {
  const folder = path.join(workDir, `clone-${name}`);
  gitIn(workDir, 'clone', '-q', bare, folder);
  gitIn(folder, 'config', 'user.name', `person ${name}`);
  gitIn(folder, 'config', 'user.email', `${name}@example.invalid`);
  const profile = path.join(workDir, `profile-${name}`);
  // Settings written before the first start (an empty profile otherwise).
  mkdirSync(profile, { recursive: true });
  writeFileSync(path.join(profile, 'settings.jsonc'), JSON.stringify({ ...STAND_INS, ...settings }, null, 2));
  const args = [...(options.exe ? [] : [root]), `--profile=${profile}`];
  const app = await electron.launch({ executablePath, args, env });
  const page = await app.firstWindow();
  await page.locator('[data-testid="connection"][data-state="live"][data-ready="true"]').waitFor({ timeout: 20_000 });
  await page.evaluate(() => document.fonts.ready);
  await app.evaluate(({ BrowserWindow }, left) => BrowserWindow.getAllWindows()[0].setBounds({ x: left, y: 10, width: 1280, height: 1000 }), x);
  const access = await page.evaluate(() => window.ludynShell.getApiAccess());
  await app.evaluate(({ dialog }, chosen) => {
    dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [chosen] });
  }, folder);
  await page.locator('[data-testid="add-project"]').click();
  // The first screen seats a member by itself; it is removed so the first screen this smoke checks is back.
  await backToFirstScreen(page);
  const api = async (method, route, body) => {
    const response = await fetch(access.baseUrl + route, {
      method,
      headers: { Authorization: `Bearer ${access.token}`, ...(body === undefined ? {} : { 'Content-Type': 'application/json' }) },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    const text = await response.text();
    if (!response.ok) throw new Error(`${method} ${route} -> ${response.status} ${text}`);
    return text ? JSON.parse(text) : undefined;
  };
  const project = (await api('GET', '/projects')).items[0];
  const $ = (testId) => page.locator(`[data-testid="${testId}"]`);
  const who = {
    name,
    app,
    page,
    folder,
    profile,
    project,
    api,
    $,
    board: () => api('GET', `/projects/${project.id}/team`),
    shot: (file) => page.screenshot({ path: path.join(shotsDir, `${file}.png`) }),
    async openBoard() {
      if ((await $('team-board').count()) === 0) await $('open-team-board').click();
      await $('team-board').waitFor();
    },
    async syncNow() {
      await who.openBoard();
      const before = (await who.board()).sync.at;
      await $('team-sync').click();
      const after = await until(async () => (await who.board()).sync, (sync) => sync.at !== before && (sync.state === 'ok' || sync.state === 'failed'), `${name} to finish syncing`, 30_000);
      assert.equal(after.state, 'ok', after.message);
      await page.locator('[data-testid="team-sync-state"][data-state="ok"]').waitFor({ timeout: 10_000 });
    },
  };
  return who;
}

let A;
let B;
let exitCode = 0;
try {
  A = await start('A', 10);
  // Only one program can own a system-wide shortcut; B does not need the drawer key.
  B = await start('B', 640, { 'drawer.key': '' });
  passed('people 3', 'two LUDYNs with different profiles run at the same time');

  // A second launch with A's profile hands over to the running one and leaves (one per profile).
  const second = spawn(executablePath, [...(options.exe ? [] : [root]), `--profile=${A.profile}`], { env, stdio: 'ignore' });
  const exitedIn = await new Promise((resolve) => {
    const began = Date.now();
    const timer = setTimeout(() => resolve(null), 15_000);
    second.once('exit', () => {
      clearTimeout(timer);
      resolve(Date.now() - began);
    });
  });
  assert.ok(exitedIn !== null, 'a second LUDYN with the same profile should leave');
  passed('people 3', `a second launch with the same profile leaves at once (${exitedIn} ms)`);

  // ---- capability 0: the team list ---------------------------------------------------------
  console.log('Capability 0: the team list');
  await A.openBoard();
  await A.$('team-found').waitFor();
  await A.$('team-my-name').fill('阿明');
  await A.$('team-my-title').fill('程式');
  await A.$('team-found-button').click();
  await A.$('team-list').waitFor({ timeout: 30_000 });
  await A.page.locator('[data-testid="team-person"]', { hasText: '阿明' }).waitFor();
  passed('0', 'A starts a team; the team photo shows A');
  await A.shot('01-team-founded');

  // A posts up a rule before B joins.
  await A.$('team-post-open').click();
  await A.$('team-post-form').locator('[data-testid="team-entry-title"]').fill('貼圖命名');
  await A.$('team-post-form').locator('[data-testid="team-entry-text"]').fill('貼圖檔名一律 T_ 開頭');
  await A.$('team-post-form').locator('[data-testid="team-entry-send"]').click();
  await A.page.locator('[data-testid="team-entry"]', { hasText: '貼圖命名' }).waitFor();
  passed('2-1', 'A posts up a rule from the form');

  await B.openBoard();
  await until(async () => (await B.board()).team.exists, Boolean, 'B to find the team on the remote', 30_000);
  // One full member, and this computer is not known: asked whether that is them first.
  await B.$('team-not-me').click();
  await B.$('team-knock').waitFor();
  await B.$('team-my-name').fill('小華');
  await B.$('team-my-title').fill('美術');
  await B.$('team-knock-button').click();
  await B.$('team-my-phrase').waitFor({ timeout: 30_000 });
  const bPhrase = (await B.$('team-my-phrase').locator('strong').textContent()).trim();
  passed('0', `B knocks and sees the check phrase 「${bPhrase}」`);
  await B.shot('02-knocked');
  // The phrase shows as soon as the knock is written on B's computer; wait until it reached the host.
  await until(() => gitIn(bare, 'ls-tree', '-r', '--name-only', 'refs/ludyn/records'), (files) => files.includes('knock/'), 'the knock to reach the host', 30_000);

  await A.syncNow();
  await A.$('team-knock-row').waitFor();
  const aPhrase = (await A.$('team-knock-phrase').locator('strong').textContent()).trim();
  assert.equal(aPhrase, bPhrase);
  passed('0-1', 'A sees the same four words as B');
  await A.shot('03-knock-on-a');
  await A.$('team-vouch').click();
  await A.page.locator('[data-testid="team-knock-row"]').waitFor({ state: 'detached', timeout: 30_000 });
  await A.syncNow();

  await B.syncNow();
  await B.$('team-list').waitFor({ timeout: 30_000 });
  await B.page.locator('[data-testid="team-entry"]', { hasText: '貼圖命名' }).waitFor();
  passed('0-1', "after A vouches and both sync, B reads the rule A posted before B joined");
  await B.$('team-common-ground').scrollIntoViewIfNeeded();
  await B.shot('04-joined-common-ground');

  // ---- capability 1: work notices ------------------------------------------------------------
  console.log('Capability 1: work notices');
  writeFileSync(path.join(A.folder, 'Assets', 'Scenes', 'Level1.unity'), 'scene v2\n');
  await A.syncNow();
  await B.syncNow();
  const spot = B.page.locator('[data-testid="team-spot"][data-path="Assets/Scenes"]');
  await spot.waitFor();
  await spot.locator('[data-testid="team-exclusive"]').waitFor();
  await spot.locator('.board__spot').click();
  await spot.locator('[data-testid="team-notice"]').waitFor();
  assert.ok(!(await B.$('team-board').textContent()).includes('Level1'));
  passed('1-1', "B's site map has A's exclusive notice on Assets/Scenes/, without the file name");
  await B.shot('05-site-map-exclusive');

  await B.api('POST', `/projects/${B.project.id}/team/dev/clock`, { offsetMs: 25 * 3_600_000 });
  await spot.locator('[data-testid="team-notice-state"][data-state="set-aside"]').waitFor();
  passed('1-4', 'with the clock 25 hours ahead (test button), the notice shows as set aside');
  await B.shot('06-set-aside');
  await B.api('POST', `/projects/${B.project.id}/team/dev/clock`, { offsetMs: 0 });

  await A.$('team-notice-open').click();
  await A.$('team-notice-paths').fill('Docs');
  await A.$('team-notice-intent').fill('換金鑰 sk-' + 'proj-abcdefghijklmnopqrstuv123456');
  await A.$('team-notice-send').click();
  await A.$('team-problem').waitFor();
  assert.match(await A.$('team-problem').textContent(), /登入憑證|credential/);
  passed('1-7', 'an intent with something shaped like a credential is stopped, with the reason');
  await A.$('team-problem').scrollIntoViewIfNeeded();
  await A.shot('07-secret-stopped');
  await A.$('team-notice-intent').fill('整理企劃文件');
  await A.$('team-notice-send').click();
  await A.page.locator('[data-testid="team-spot"][data-path="Docs"]').waitFor();
  passed('1', 'a hand-written notice shows on the site map');

  // ---- capability 2: common ground -------------------------------------------------------------
  console.log('Capability 2: common ground');
  const entryOf = async (who, title) => (await who.board()).entries.find((entry) => entry.current.some((version) => version.title === title));
  const entry = await entryOf(A, '貼圖命名');
  await A.api('POST', `/projects/${A.project.id}/team/entries`, { entryId: entry.entryId, kind: 'rule', title: '貼圖命名', text: '貼圖檔名一律 T_ 開頭，後接資產名稱' });
  await B.api('POST', `/projects/${B.project.id}/team/entries`, { entryId: entry.entryId, kind: 'rule', title: '貼圖命名', text: '貼圖檔名一律 T_ 開頭，全小寫' });
  await A.syncNow();
  await B.syncNow();
  await A.syncNow();
  const split = A.page.locator('[data-testid="team-entry"][data-state="split"]');
  await split.waitFor();
  assert.equal(await split.locator('[data-testid="team-version"]').count(), 2);
  passed('2-4', 'both rewrote the same version: A sees the split, two versions side by side');
  await split.scrollIntoViewIfNeeded();
  await A.shot('08-split');
  await split.locator('[data-testid="team-version"]', { hasText: '全小寫' }).locator('[data-testid="team-adopt"]').click();
  await A.page.locator('[data-testid="team-entry"][data-state="valid"]', { hasText: '全小寫' }).waitFor();
  await A.syncNow();
  await B.syncNow();
  await B.page.locator('[data-testid="team-entry"][data-state="valid"]', { hasText: '全小寫' }).waitFor();
  passed('2-4', 'A adopts one; both see a single valid version');

  const valid = B.page.locator('[data-testid="team-entry"]', { hasText: '全小寫' });
  await valid.locator('[data-testid="team-object"]').click();
  await valid.locator('[data-testid="team-object-reason"]').fill('舊檔名要全部改');
  await valid.locator('[data-testid="team-object-send"]').click();
  await valid.locator('[data-testid="team-objections"]', { hasText: '舊檔名要全部改' }).waitFor();
  await valid.locator('[data-testid="team-object"]').click();
  await valid.locator('[data-testid="team-object-reason"]').fill('可以，但要寫轉換腳本');
  await valid.locator('[data-testid="team-object-send"]').click();
  await valid.locator('[data-testid="team-objections"]', { hasText: '可以，但要寫轉換腳本' }).waitFor();
  assert.ok(!(await valid.locator('[data-testid="team-objections"]').textContent()).includes('舊檔名要全部改'));
  passed('2-6', 'a second objection replaces the first');

  const member = await B.api('POST', `/projects/${B.project.id}/members`, { roleId: 'designer', cli: 'claude-code', name: '企劃' });
  const proposed = await B.api('POST', `/members/${member.id}/tools/team_propose`, { kind: 'dead-end', title: '不要用即時光照烘焙', text: '試過，掉到 30 fps' });
  assert.equal(proposed.ok, true);
  await B.$('team-draft').waitFor();
  passed('2-5', "a member's proposal sits in B's outbox, not in the common ground");
  await B.$('team-outbox').scrollIntoViewIfNeeded();
  await B.shot('09-outbox');
  await B.$('team-draft-send').click();
  await B.page.locator('[data-testid="team-draft"]').waitFor({ state: 'detached' });
  await B.$('team-kind-dead-end').click();
  await B.page.locator('[data-testid="team-entry"]', { hasText: '不要用即時光照烘焙' }).waitFor();
  passed('2-5', 'sent from the outbox, it is in the common ground');

  // ---- removal ---------------------------------------------------------------------------------
  console.log('Capability 0: removal');
  await A.syncNow();
  const bRow = A.page.locator('[data-testid="team-person"]', { hasText: '小華' });
  await bRow.locator('[data-testid="team-remove"]').click();
  assert.ok(await bRow.locator('[data-testid="team-remove-confirm"]').isDisabled());
  await bRow.locator('[data-testid="team-remove-name"]').fill('小華');
  await bRow.locator('[data-testid="team-remove-confirm"]').click();
  await A.$('team-removed-reminder').waitFor();
  assert.match(await A.$('team-removed-reminder').textContent(), /放 repo 的網站|website that holds the repo/);
  passed('0-3', 'A removes B after typing the name; A is reminded to remove the repository access too');
  await A.shot('10-removed-reminder');
  await A.syncNow();
  await B.syncNow();
  await B.$('team-warning-removed-from-team').waitFor();
  await B.$('team-former').waitFor();
  passed('0-3', 'B is told it was removed');
  await B.shot('11-removed-on-b');

  // B knocks again and comes back as a guest: no vouch or remove buttons.
  const knocksOnHost = () => gitIn(bare, 'ls-tree', '-r', '--name-only', 'refs/ludyn/records').split('\n').filter((file) => file.startsWith('knock/')).length;
  const knocksBefore = knocksOnHost();
  await B.$('team-knock-button').click();
  await until(knocksOnHost, (count) => count > knocksBefore, 'the second knock to reach the host', 30_000);
  await A.syncNow();
  assert.equal(await A.$('team-knock-row').count(), 1);
  await A.$('team-vouch-guest').check();
  await A.$('team-vouch-until').fill('2026-12-31');
  await A.$('team-vouch').click();
  await A.page.locator('[data-testid="team-knock-row"]').waitFor({ state: 'detached', timeout: 30_000 });
  await A.syncNow();
  await B.syncNow();
  await B.page.locator('[data-testid="team-person"][data-standing="guest"]', { hasText: '小華' }).waitFor({ timeout: 30_000 });
  assert.equal(await B.$('team-remove').count(), 0);
  assert.equal(await B.$('team-post-open').count(), 0);
  passed('0-5', 'B knocks again and is vouched for as a guest: B has no remove button and cannot post up');
  await B.shot('13-guest');

  await A.$('team-risks').locator('summary').click();
  await A.$('team-risks').evaluate((element) => element.scrollIntoView({ block: 'end' }));
  passed('決定 4', 'the board lists the remaining security risks');
  await A.shot('12-risks');
} catch (error) {
  exitCode = 1;
  console.error(error);
  try {
    await A?.shot('failure-a');
    await B?.shot('failure-b');
  } catch {
    // The window may be gone.
  }
} finally {
  await A?.app.close().catch(() => {});
  await B?.app.close().catch(() => {});
  try {
    if (exitCode === 0) rmSync(workDir, { recursive: true, force: true });
    else console.error('kept for a look: ' + workDir);
  } catch {
    // A program may still hold a file for a moment.
  }
}
console.log(exitCode === 0 ? `\n${step} checks passed.` : '\nFAILED');
process.exit(exitCode);
