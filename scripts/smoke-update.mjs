// Checks the update in the window with the mouse: 「有新版 X，要更新嗎？」 on My Desk, 更新 downloads it, and then it is one
// line with 重開並更新; pressed while a member is running it first says how many and that this turn is cut off
// (仍然重開並更新 / 先不要); 先不要 changes nothing; 仍然重開並更新 backs the database up and LUDYN closes. Swapping the files of an
// installed LUDYN: scripts/smoke-update-swap.mjs.
//
//   node scripts/smoke-update.mjs
//   node scripts/smoke-update.mjs --shots <folder>
//
// A stand-in for GitHub on 127.0.0.1 with a key made for this run (tests/fixtures/fake-github.mjs); it reaches LUDYN
// through the environment of this unpackaged development run, which a formal build cannot do. The reasons no
// version comes, 先不要 and the notification: scripts/smoke-update-about.mjs. The stand-in Claude Code only. Everything is in a
// temporary folder.

import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import os from 'node:os';
import path from 'node:path';
import { parseArgs } from 'node:util';
import { startFakeGithub } from '../tests/fixtures/fake-github.mjs';
import { electron } from './lib/electron.mjs';
import { skipOnFormalBuild } from './lib/build-kind.mjs';

// Every step here needs a development-only switch: on the formal build this says so and does not run.
skipOnFormalBuild('smoke-update', 'a stand-in for GitHub, a test key and a shortened first check: LUDYN_TEST_UPDATE_*');
import { backToFirstScreen } from './lib/first-screen.mjs';
import { pressDesk } from './lib/new-look.mjs';

const root = path.resolve(import.meta.dirname, '..');
const { values: options } = parseArgs({ options: { shots: { type: 'string' } } });
const shotsDir = path.resolve(root, options.shots ?? path.join(os.tmpdir(), 'ludyn-update-shots'));
mkdirSync(shotsDir, { recursive: true });
const workDir = mkdtempSync(path.join(os.tmpdir(), 'ludyn-update-'));
const fakeCli = path.join(root, 'tests', 'fixtures', 'fake-cli.mjs');
const bin = path.join(workDir, 'bin');
mkdirSync(bin);
writeFileSync(path.join(bin, 'claude.cmd'), ['@echo off', 'set "FAKECLI_PERSONA=claude"', `"${process.execPath}" "${fakeCli}" %*`, ''].join('\r\n'));

const appVersion = JSON.parse(readFileSync(path.join(root, 'package.json'), 'utf8')).version;
const next = appVersion.replace(/\d+$/, (last) => String(Number(last) + 1));
const server = await startFakeGithub();
server.publish({ version: next, file: randomBytes(80_000) });
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
let step = 0;
const passed = (text) => console.log(`  ok ${String(++step).padStart(2)}  ${text}`);

const profile = path.join(workDir, 'profile');
mkdirSync(profile, { recursive: true });
writeFileSync(path.join(profile, 'settings.jsonc'), JSON.stringify({ 'cli.claudeCodePath': path.join(bin, 'claude.cmd') }));
const project = path.join(workDir, 'update-game');
mkdirSync(project, { recursive: true });
spawnSync('git', ['init', '-q', '-b', 'main'], { cwd: project });

let app;
let page;
async function launch() {
  const env = {
    ...process.env,
    LOCALAPPDATA: path.join(workDir, 'localappdata'),
    LUDYN_TEST_UPDATE_PUBLIC_KEY: server.publicKey,
    LUDYN_TEST_UPDATE_GITHUB: server.url,
    LUDYN_TEST_UPDATE_FIRST_MS: '1500',
    LUDYN_TEST_UPDATE_CAN_APPLY: '1',
  };
  mkdirSync(env.LOCALAPPDATA, { recursive: true });
  delete env.ELECTRON_RENDERER_URL;
  app = await electron.launch({ executablePath: createRequire(import.meta.url)('electron'), args: [root, `--profile=${profile}`], env, timeout: 60_000 });
  page = await app.firstWindow({ timeout: 30_000 });
  await page.locator('[data-testid="connection"][data-state="live"][data-ready="true"]').waitFor({ timeout: 20_000 });
  await page.evaluate(() => document.fonts.ready);
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setBounds({ x: 20, y: 10, width: 1300, height: 860 }));
}
const $ = (testId) => page.locator(`[data-testid="${testId}"]`);
/** A picture of the window; the Windows user name in any text on screen (a folder path) is shown as <user> first. */
const shot = async (name) => {
  await page.evaluate((user) => {
    const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
    for (let node = walker.nextNode(); node; node = walker.nextNode()) if (node.nodeValue.includes(user)) node.nodeValue = node.nodeValue.split(user).join('<user>');
  }, os.userInfo().username);
  await page.screenshot({ path: path.join(shotsDir, `${name}.png`) });
};
const backups = path.join(profile, 'state', 'backups');

let exitCode = 0;
try {
  await launch();
  // A project with the stand-in Claude Code running in it.
  await app.evaluate(({ dialog }, chosen) => {
    dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [chosen] });
  }, project);
  await $('add-project').click();
  // The first screen seats a member by itself; it is removed so the first screen this smoke checks is back.
  await backToFirstScreen(page);
  await page.locator('[data-testid="first-screen"] [data-cli="claude-code"] [data-testid="applicant-come-in"]').click();
  await page.locator('[data-testid="lineup"] [data-testid="member"]').first().waitFor({ timeout: 15_000 });
  // Coming in starts no CLI; the member is started with its pane's own 啟動, as the user would without a message.
  await page.locator('[data-testid="pane"] [data-testid="start-session"]').first().click();
  await sleep(2500);

  // 1. The new version is asked about by itself; 更新 pressed, it becomes ready: one line on My Desk each time.
  await page.locator('[data-testid="open-desk"]').waitFor();
  for (let waited = 0; waited < 20_000; waited += 250) {
    if ((await $('desk-panel').count()) === 0) await pressDesk(page);
    if ((await $('desk-update-offer').count()) > 0) break;
    await sleep(250);
  }
  assert.equal(await page.locator('[data-testid="desk-update-offer"] .board__grow').innerText(), `有新版 ${next}，要更新嗎？`);
  assert.deepEqual(server.ranges, [], 'nothing downloaded before the answer');
  await shot('00-asked-first');
  await $('update-download').click();
  await $('desk-update').waitFor({ timeout: 10_000 });
  assert.equal(await page.locator('[data-testid="desk-update"] .board__grow').innerText(), `新版 ${next} 已準備好，重開 LUDYN 就會更新`);
  assert.equal(await $('update-restart').innerText(), '重開並更新');
  // Nothing about the update anywhere else: no status bar, no percentage, no "blocked" mark (the "do not" list 1).
  const outside = await page.evaluate(() => [...document.querySelectorAll('[data-testid^="update"], [data-testid^="desk-update"]')].filter((element) => !element.closest('[data-testid="desk-panel"]')).length);
  assert.equal(outside, 0, 'no update element outside My Desk');
  assert.ok(!(await page.locator('body').innerText()).includes('%'), 'no percentage on screen');
  await shot('01-desk-update-line');
  passed(`asked first, and after 更新 the signed ${next} downloaded and checked: one line on My Desk, 新版 ${next} 已準備好，重開 LUDYN 就會更新 with 重開並更新; nothing else on screen`);

  // 2. Pressed with a member running: it asks first.
  await $('update-restart').click();
  await $('update-confirm').waitFor();
  assert.equal(await $('update-confirm-text').innerText(), '1 位隊員的 CLI 還在跑。重開會結束它們，正在做的這一輪會中斷。');
  assert.equal(await $('update-restart-anyway').innerText(), '仍然重開並更新');
  assert.equal(await $('update-not-now').innerText(), '先不要');
  await shot('02-confirm-members-running');
  passed('補寫 4: with a member running: 1 位隊員的 CLI 還在跑。重開會結束它們，正在做的這一輪會中斷。 with 仍然重開並更新 / 先不要');

  // 3. 先不要: nothing changes.
  await $('update-not-now').click();
  await $('update-confirm').waitFor({ state: 'detached' });
  await sleep(1000);
  assert.equal(app.process().exitCode, null, 'LUDYN still open');
  assert.equal(await $('desk-update').count(), 1, 'the line is still there');
  assert.ok(!existsSync(backups), 'no backup made');
  assert.equal(await page.locator('[data-testid="lineup"] [data-testid="member"]').count(), 1, 'the member is still there');
  passed('先不要: the dialog closes; LUDYN, the member and the line stay; no backup');

  // 4. 仍然重開並更新: the database is backed up and LUDYN closes (a development run has no files to swap).
  await $('update-restart').click();
  await $('update-confirm').waitFor();
  const closed = new Promise((resolve) => app.process().once('exit', resolve));
  await $('update-restart-anyway').click();
  await Promise.race([closed, sleep(30_000).then(() => Promise.reject(new Error('LUDYN did not close')))]);
  const copies = existsSync(backups) ? readdirSync(backups).filter((name) => name.endsWith('.sqlite')) : [];
  assert.equal(copies.length, 1, copies.join(', '));
  assert.equal(readFileSync(path.join(backups, copies[0])).subarray(0, 15).toString(), 'SQLite format 3');
  app = undefined;
  passed(`仍然重開並更新: the database copied to state/backups (${copies[0]}) and LUDYN closed as it always does`);

  // 5. Started again (as the update program would): the project is there; the update is still ready (not applied here).
  //    A development run has no files to swap, so the update program's result is put here by this smoke (a stand-in):
  //    "in-use", as when the old files stayed in use and nothing changed.
  writeFileSync(path.join(profile, 'state', 'updates', `result-${next}.txt`), 'in-use\r\n');
  await launch();
  await page.locator('[data-testid="lineup"] [data-testid="member"]').first().waitFor({ timeout: 15_000 });
  if ((await $('desk-panel').count()) === 0) await pressDesk(page);
  await $('desk-update').waitFor({ timeout: 10_000 });
  passed('started again: the project and its member are there; the update is still ready');

  // 6. The line for an update that was not applied (files in use), with 知道了; the ready line stays for another press.
  await $('desk-update-failed').waitFor({ timeout: 10_000 });
  assert.equal(await $('desk-update-failed').getAttribute('data-reason'), 'in-use');
  assert.equal(await page.locator('[data-testid="desk-update-failed"] .board__grow').innerText(), '這次更新沒有套用：原本的檔案還在使用中。可以再按一次「重開並更新」');
  assert.equal(await $('update-failed-dismiss').innerText(), '知道了');
  await shot('03-failed-in-use');
  await $('update-failed-dismiss').click();
  await $('desk-update-failed').waitFor({ state: 'detached', timeout: 10_000 });
  assert.equal(await $('desk-update').count(), 1, 'still ready, for another press');
  passed('files in use (the result placed by this smoke): 這次更新沒有套用：原本的檔案還在使用中。可以再按一次「重開並更新」 with 知道了; after 知道了 it is gone and the update is still ready');
} catch (error) {
  exitCode = 1;
  console.error(error);
  await shot('failure').catch(() => undefined);
} finally {
  await app?.close().catch(() => undefined);
  await server.close();
}
console.log(exitCode === 0 ? `\n${step} checks passed. Screenshots: ${shotsDir}` : `\n${step} checks passed before the failure.\nFAILED`);
process.exit(exitCode);
