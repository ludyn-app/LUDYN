// Checks commissions and shift notes in the window, with two LUDYNs running at the same time
// on one computer, as in smoke-people.mjs. The rules are covered by
// tests/core/people-p5.test.ts; this checks what the board shows and that its buttons do what
// they say. Nothing here talks to GitHub.
//
//   node scripts/smoke-handover.mjs                                     the compiled app in dist/
//   node scripts/smoke-handover.mjs --exe out/LUDYN-win32-x64/LUDYN.exe     the packaged app
//   node scripts/smoke-handover.mjs --shots <folder>
//
// Replaced: the folder picker. Members are stand-ins and are never started.

import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import os from 'node:os';
import path from 'node:path';
import { parseArgs } from 'node:util';
import { electron } from './lib/electron.mjs';
import { backToFirstScreen } from './lib/first-screen.mjs';

const root = path.resolve(import.meta.dirname, '..');
const { values: options } = parseArgs({ options: { exe: { type: 'string' }, shots: { type: 'string' } } });
const shotsDir = path.resolve(root, options.shots ?? path.join(os.tmpdir(), 'ludyn-handover-shots'));
mkdirSync(shotsDir, { recursive: true });
const workDir = mkdtempSync(path.join(os.tmpdir(), 'ludyn-handover-smoke-'));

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
// LUDYN_LOG_CLOSING (a development build only): the details of closing are written to state/closing-log.txt, printed if
// 4-4 fails.
const env = { ...process.env, LUDYN_LOG_CLOSING: '1' };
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
/** Every "sync now" press, printed when a step fails. */
const syncLog = [];

async function start(name, x, settings = {}, { reuse = false } = {}) {
  const folder = path.join(workDir, `clone-${name}`);
  if (!reuse) {
    gitIn(workDir, 'clone', '-q', bare, folder);
    gitIn(folder, 'config', 'user.name', `person ${name}`);
    gitIn(folder, 'config', 'user.email', `${name}@example.invalid`);
  }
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
  if (!reuse) {
    await page.locator('[data-testid="add-project"]').click();
    await backToFirstScreen(page); // LUDYN seats a member by itself: removed openly (scripts/lib/first-screen.mjs)
  }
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
      // A sync already running started before whatever was just written, and may not carry it (found with the log
      // below): let it finish, then press, so the sync waited for is one that started after the press.
      await until(async () => (await who.board()).sync.state, (state) => state !== 'syncing', `${name}'s running sync to finish`, 30_000);
      const was = (await who.board()).sync;
      const before = was.at;
      const clickedAt = new Date().toISOString();
      await $('team-sync').click();
      const after = await until(async () => (await who.board()).sync, (sync) => sync.at !== before && (sync.state === 'ok' || sync.state === 'failed'), `${name} to finish syncing`, 30_000);
      // Logging (before guessing a fix): was a sync already running when the button was pressed? Then the one
      // that finished may have started before the click.
      syncLog.push(`${name} sync now: clicked ${clickedAt}; before: ${was.state} at ${was.at}; finished: ${after.state} at ${after.at}`);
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
  const team = (who, route, body = {}) => who.api('POST', `/projects/${who.project.id}/team/${route}`, body);
  const hostFiles = () => gitIn(bare, 'ls-tree', '-r', '--name-only', 'refs/ludyn/records');

  // The team itself is set up through the API (the window part is checked by smoke-people.mjs).
  await team(A, 'found', { name: '阿明', title: '企劃' });
  // B already looked once at start, before A founded the team; by itself the board looks again only 60 s after B's last
  // sync (people.ts view()), longer than the wait below. So B presses "sync now", as a person would. The 60 s rule
  // itself is tested with a moved clock in tests/core/people-board-recheck.test.ts.
  await B.syncNow();
  await until(async () => (await B.board()).team.exists, Boolean, 'B to find the team', 30_000);
  await team(B, 'knock', { name: '小華', title: '美術' });
  await until(hostFiles, (files) => files.includes('knock/'), 'the knock to reach the host', 30_000);
  const knocking = await team(A, 'sync');
  await team(A, 'vouch', { keyId: knocking.team.knocks[0].keyId, standing: 'member' });
  await team(A, 'sync');
  await team(B, 'sync');
  const artist = await B.api('POST', `/projects/${B.project.id}/members`, { roleId: 'artist', cli: 'claude-code', name: '美術隊員' });
  passed('setup', 'A and B are on the team; B has a member 美術隊員');

  // ---- capability 3: commissions ------------------------------------------------------------
  console.log('Capability 3: commissions');
  await A.openBoard();
  await A.$('team-commission-open').click();
  await A.$('team-commission-title').fill('畫主角立繪');
  await A.$('team-commission-text').fill('三視圖，參考 Docs/plan.md');
  await A.$('team-commission-send').click();
  await A.page.locator('[data-testid="team-sent"] [data-testid="team-commission"]', { hasText: '畫主角立繪' }).waitFor();
  passed('3', 'A writes a commission to B from the form; it is in A\'s sent list');
  await A.syncNow();
  await B.syncNow();
  const envelope = B.page.locator('[data-testid="team-inbox"] [data-testid="team-commission"]', { hasText: '畫主角立繪' });
  await envelope.waitFor();
  assert.equal((await B.api('GET', '/quests')).items.length, 0);
  passed('3-1', "B's inbox has the envelope; none of B's members has been given anything");
  await envelope.scrollIntoViewIfNeeded();
  await B.shot('21-commission-envelope');

  await envelope.locator('[data-testid="team-accept-member"]').selectOption(artist.id);
  await envelope.locator('[data-testid="team-accept"]').click();
  await B.page.locator('[data-testid="team-commission"][data-state="accepted"]', { hasText: '畫主角立繪' }).waitFor();
  const quests = (await B.api('GET', '/quests')).items;
  assert.equal(quests.length, 1);
  assert.equal(quests[0].holderMemberId, artist.id);
  const quest = await B.api('GET', `/quests/${quests[0].id}`);
  assert.match(quest.about, /from 阿明, a human teammate/);
  passed('3-2', 'B accepts and gives it to 美術隊員: that member has it as a quest, marked as A\'s request');

  // B finishes it with a pushed commit.
  mkdirSync(path.join(B.folder, 'Art'), { recursive: true });
  writeFileSync(path.join(B.folder, 'Art', 'hero.txt'), 'hero\n');
  gitIn(B.folder, 'add', '.');
  gitIn(B.folder, 'commit', '-q', '-m', 'hero');
  const heroCommit = gitIn(B.folder, 'rev-parse', 'HEAD');
  gitIn(B.folder, 'push', '-q', 'origin', 'HEAD:refs/heads/art/hero');
  const accepted = B.page.locator('[data-testid="team-commission"][data-state="accepted"]', { hasText: '畫主角立繪' });
  await accepted.locator('[data-testid="team-finish-open"]').click();
  await accepted.locator('[data-testid="team-finish-commit"]').fill(heroCommit);
  await accepted.locator('[data-testid="team-finish-branch"]').fill('art/hero');
  await accepted.locator('[data-testid="team-finish-note"]').fill('三視圖完成');
  await accepted.locator('[data-testid="team-finish"]').click();
  await B.syncNow();
  await A.syncNow();
  await A.page.locator('summary', { hasText: /已結束的單子|closed commission/ }).click();
  const done = A.page.locator('[data-testid="team-commission"][data-state="done"]', { hasText: '畫主角立繪' });
  await done.waitFor();
  if ((await done.locator('[data-testid="team-commit-files"]').count()) === 0) await done.locator('[data-testid="team-recheck"]').click();
  await done.locator('[data-testid="team-commit-files"]', { hasText: 'Art/hero.txt' }).waitFor({ timeout: 30_000 });
  // The note given with "done" shows once, with who wrote it.
  assert.equal(((await done.innerText()).match(/三視圖完成/g) ?? []).length, 1);
  assert.equal(await done.locator('[data-testid="team-done-note"]').innerText(), '小華：「三視圖完成」');
  passed('3-4', 'B marks it done with a pushed commit; A sees the files it changed, and the note once');
  await done.scrollIntoViewIfNeeded();
  await A.shot('22-commission-done');

  // Withdrawn and accepted without seeing each other: the acceptance stands.
  await team(A, 'commissions', { title: '同時撤回', text: '', to: (await B.board()).me.keyId });
  await team(A, 'sync');
  const both = (await team(B, 'sync')).commissions.find((candidate) => candidate.title === '同時撤回');
  await team(A, `commissions/${both.id}/withdraw`);
  await team(B, `commissions/${both.id}/accept`);
  await team(A, 'sync');
  await team(B, 'sync');
  await A.syncNow();
  const voided = A.page.locator('[data-testid="team-commission"]', { hasText: '同時撤回' });
  await voided.locator('[data-testid="team-withdraw-void"]').waitFor();
  passed('3-6', 'withdrawn and accepted at the same time: both see it accepted, and A is told the withdrawal did not take');
  await voided.scrollIntoViewIfNeeded();
  await A.shot('23-withdraw-void');

  // ---- capability 4: shift notes --------------------------------------------------------------
  console.log('Capability 4: shift notes');
  gitIn(A.folder, 'checkout', '-q', '-b', 'level/boss');
  writeFileSync(path.join(A.folder, 'boss.txt'), 'boss\n');
  gitIn(A.folder, 'add', '.');
  gitIn(A.folder, 'commit', '-q', '-m', 'boss');
  gitIn(A.folder, 'push', '-q', 'origin', 'level/boss');
  await A.$('team-note-open').click();
  await A.$('team-note-form').waitFor();
  const firstItem = A.page.locator('[data-testid="team-note-item"]').first();
  assert.equal(await firstItem.locator('[data-testid="team-note-item-branch"]').inputValue(), 'level/boss', 'the form starts from the current branch');
  await firstItem.locator('[data-testid="team-note-item-status"]').fill('魔王 AI 做一半');
  await firstItem.locator('[data-testid="team-note-item-mark"]').selectOption('up-for-grabs');
  await A.$('team-note-add-item').click();
  const secondItem = A.page.locator('[data-testid="team-note-item"]').nth(1);
  await secondItem.locator('[data-testid="team-note-item-status"]').fill('商店還在試');
  await secondItem.locator('[data-testid="team-note-item-branch"]').fill('level/boss');
  await secondItem.locator('[data-testid="team-note-item-mark"]').selectOption('hands-off');
  await A.$('team-note-done').fill('魔王關卡的地形');
  await A.$('team-note-back').fill('明天下午');
  await A.$('team-note-send').click();
  await A.page.locator('[data-testid="team-note"][data-author="阿明"]').waitFor();
  await A.syncNow();
  await B.syncNow();
  const note = B.page.locator('[data-testid="team-note"][data-author="阿明"]');
  await note.waitFor();
  await B.page.locator('[data-testid="team-seat-note"]').first().waitFor();
  assert.equal(await note.locator('[data-testid="team-pickup"]').count(), 1, 'only the first item can be picked up');
  passed('4-1', "B sees A's note with two items; only the pushed up-for-grabs one has 我來接; A's card says when the note was written");
  await note.scrollIntoViewIfNeeded();
  await B.shot('24-shift-note');

  await note.locator('[data-testid="team-pickup-member"]').selectOption(artist.id);
  await note.locator('[data-testid="team-pickup"]').click();
  await note.locator('[data-testid="team-claims"]').waitFor();
  const picked = (await B.api('GET', '/quests')).items.filter((candidate) => candidate.holderMemberId === artist.id);
  assert.equal(picked.length, 2);
  const pickedQuest = await B.api('GET', `/quests/${picked.at(-1).id}`);
  assert.match(pickedQuest.about, /魔王 AI 做一半/);
  assert.match(pickedQuest.about, /Branch: level\/boss/);
  assert.ok(!pickedQuest.about.includes('魔王關卡的地形'));
  passed('4-2', 'B picks it up for 美術隊員: the quest has only the item, its branch and commit');
  await B.shot('25-picked-up');

  // No presence anywhere: only the times of notes and notices.
  for (const who of [A, B]) {
    const text = await who.$('team-board').innerText();
    assert.ok(!/在線|離線|上線中|online|offline/i.test(text), `${who.name}'s board says nothing about who is online`);
  }
  passed('4-7', 'neither board shows anything about who is online or offline');

  // A closes LUDYN without leaving another note this time? A did leave one: start a fresh A run first.
  await A.app.close();
  A = await start('A', 10, {}, { reuse: true });
  await A.app.close();
  // What happened while A closed: its closing log, this last close only.
  const logFile = path.join(workDir, 'profile-A', 'state', 'closing-log.txt');
  const wholeLog = existsSync(logFile) ? readFileSync(logFile, 'utf8') : '';
  const lastClose = wholeLog.slice(wholeLog.lastIndexOf('core: close started'));
  // Writing the note on A's computer always finishes; only the push may be left to the next sync. A formal build writes
  // the steps' names only: then A always syncs once more, and what B sees below decides.
  const stepsOnly = options.exe !== undefined && /core: server and database closed/.test(lastClose) && !/core: project /.test(lastClose);
  if (!stepsOnly) assert.match(lastClose, /automatic note written on this computer/, 'A wrote its automatic note while closing:\n' + lastClose);
  const leftUnpushed = stepsOnly || /automatic note written on this computer/.test(lastClose) && !/synced \(pushed; the host has the note\)/.test(lastClose);
  let route = 'pushed while closing';
  if (leftUnpushed) {
    // A note not pushed while closing goes out with the next sync. Start A again, without closing it
    // afterwards (that would leave another note), and check that its board says the note went out.
    route = 'pushed by the next sync';
    A = await start('A', 10, {}, { reuse: true });
    await A.syncNow();
    if (!stepsOnly) await A.$('team-warning-closing-note-sent').waitFor({ timeout: 10_000 });
    await A.shot('26a-closing-note-sent');
  }
  await until(hostFiles, (files) => files.split('\n').filter((file) => file.startsWith('rec/')).length > 0, 'the host to have records');
  await B.syncNow();
  try {
    await B.page.locator('[data-testid="team-note"][data-author="阿明"][data-auto="true"]').waitFor({ timeout: 30_000 });
    // Once: the next sync does not send it twice.
    assert.equal(await B.page.locator('[data-testid="team-note"][data-author="阿明"][data-auto="true"]').count(), 1);
    console.log(`    (A's automatic note was ${route}; A's last close:)`);
    console.log(lastClose.trimEnd().split('\n').map((line) => '      ' + line).join('\n'));
  } catch (error) {
    console.log('A\'s closing log:');
    console.log(existsSync(logFile) ? readFileSync(logFile, 'utf8') : '  (no log written)');
    console.log('Records on the host now:');
    console.log(hostFiles().split('\n').filter((file) => file.startsWith('rec/')).map((file) => '  ' + file).join('\n'));
    throw error;
  }
  passed('4-4', 'A closes LUDYN without a note in that run: B sees one automatic note, pushed while closing or by A\'s next sync');
  await B.page.locator('[data-testid="team-note"][data-author="阿明"]').scrollIntoViewIfNeeded();
  await B.shot('26-auto-note');
  if (leftUnpushed) await A.app.close();
  A = null;
} catch (error) {
  exitCode = 1;
  console.error(error);
  console.log('Sync-now presses:\n' + syncLog.map((line) => '  ' + line).join('\n'));
  for (const who of [A, B]) {
    if (!who) continue;
    try {
      const view = await who.board();
      console.log(`${who.name}'s board now: sync ${view.sync.state} at ${view.sync.at}; commissions: ${JSON.stringify((view.commissions ?? []).map((c) => [c.title, c.state]))}`);
    } catch (inner) {
      console.log(`${who.name}'s board could not be read: ${String(inner).split('\n')[0]}`);
    }
  }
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
