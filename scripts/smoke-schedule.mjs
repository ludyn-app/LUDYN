// Scheduled things, in the window: one is scheduled for the next minute and runs by itself; what came round while LUDYN
// was closed is only listed when it opens, each started by the user or not at all. The stand-in CLI only. It waits for
// a real minute.
//   node scripts/smoke-schedule.mjs [--shots <folder>]
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { createRequire } from 'node:module';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { parseArgs } from 'node:util';
import { electron } from './lib/electron.mjs';
import { standInClis } from './lib/stand-ins.mjs';
import { toProject } from './lib/new-look.mjs';

const root = path.resolve(import.meta.dirname, '..');
const { values: options } = parseArgs({ options: { shots: { type: 'string' } } });
const work = mkdtempSync(path.join(os.tmpdir(), 'ludyn-schedule-'));
const shotsDir = path.resolve(root, options.shots ?? path.join(work, 'shots'));
const profile = path.join(work, 'profile');
const game = path.join(work, 'game');
for (const folder of [shotsDir, profile, game, path.join(work, 'local')]) mkdirSync(folder, { recursive: true });
standInClis(work, profile);
const ran = path.join(game, 'ran.txt');
const env = { ...process.env, LOCALAPPDATA: path.join(work, 'local') };
delete env.ELECTRON_RENDERER_URL;
let step = 0;
const passed = (text) => console.log(`  ok ${String(++step).padStart(2)}  ${text}`);
let exitCode = 0;
let app;
let win;
let api;
const $ = (id) => win.locator(`[data-testid="${id}"]`);
const shot = (name) => win.screenshot({ path: path.join(shotsDir, `${name}.png`) });
const until = async (read, what, ms) => {
  const end = Date.now() + ms;
  for (;;) {
    const got = await read();
    if (got) return got;
    if (Date.now() > end) throw new Error(`timed out: ${what}`);
    await new Promise((resolve) => setTimeout(resolve, 200));
  }
};
const live = () => win.locator('[data-testid="connection"][data-state="live"][data-ready="true"]').waitFor({ timeout: 30_000 });
async function launch() {
  app = await electron.launch({ executablePath: createRequire(import.meta.url)('electron'), args: [root, `--profile=${profile}`], env, timeout: 60_000 });
  win = await app.firstWindow({ timeout: 30_000 });
  await live();
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setContentSize(1366, 768));
  const access = await win.evaluate(() => window.ludynShell.getApiAccess());
  api = async (method, route, body) => {
    const response = await fetch(access.baseUrl + route, { method, headers: { Authorization: `Bearer ${access.token}`, 'Content-Type': 'application/json' }, body: body === undefined ? undefined : JSON.stringify(body) });
    const text = await response.text();
    if (!response.ok) throw new Error(`${method} ${route} -> ${response.status} ${text}`);
    return text ? JSON.parse(text) : null;
  };
}
try {
  await launch();
  await api('PATCH', '/settings?scope=global', { values: { 'language.interface': 'zh-TW' } });
  const project = await api('POST', '/projects', { folderPath: game });
  await api('PATCH', `/projects/${project.id}`, { name: '星塵小鎮', isOpen: true });
  await api('POST', `/projects/${project.id}/members`, { roleId: 'tester', cli: 'claude-code', name: '小柚' });
  await api('POST', `/projects/${project.id}/run-sheet`, { name: '記一筆', command: 'echo ran>ran.txt', folder: '' });
  await win.reload();
  await live();
  await toProject(win);
  await $('open-run-sheet').click();

  // 1. Scheduled in the dialog.
  await $('schedule-add').click();
  await $('schedule-title').fill('跑一次回歸測試，把失敗的列出來');
  assert.equal(await $('schedule-quota').innerText(), '每次會開一件差事給小柚，用 Claude Code 的額度。跑起來遇到要放行的事照樣進候批匣，LUDYN 不替你批。');
  assert.match(await $('schedule-dialog').innerText(), /LUDYN 關著的時候不跑；下次打開會列出錯過的，問你要不要補跑。/);
  await shot('01-new');
  await $('schedule-save').click();
  await $('schedule-row').waitFor({ timeout: 10_000 });
  assert.match((await $('schedule-row').innerText()).replace(/\s+/g, ' '), /跑一次回歸測試，把失敗的列出來 小柚・每天 23:00・下一次：(今天|明天) 23:00/);
  // The command, once, in the next minute (the minute after it, when this one is nearly over).
  const soon = new Date(Date.now() + (new Date().getSeconds() > 45 ? 120_000 : 60_000));
  const two = (number) => String(number).padStart(2, '0');
  await $('schedule-add').click();
  await $('schedule-kind-command').check();
  await $('schedule-rule').selectOption('once');
  await $('schedule-date').fill(`${soon.getFullYear()}-${two(soon.getMonth() + 1)}-${two(soon.getDate())}`);
  await $('schedule-time').fill(`${two(soon.getHours())}:${two(soon.getMinutes())}`);
  await $('schedule-save').click();
  await win.locator('[data-testid="schedule-row"]', { hasText: '記一筆' }).waitFor({ timeout: 10_000 });
  await shot('02-list');
  passed('scheduled: a quest every day at 23:00 (whose quota, nothing approved, not while closed), a command once');

  // 2. It runs by itself, on time, once.
  assert.equal(existsSync(ran), false);
  await until(async () => existsSync(ran), 'the command to run by itself', 150_000);
  await until(async () => /跑過了/.test(await win.locator('[data-testid="schedule-row"]', { hasText: '記一筆' }).innerText()), '跑過了', 15_000);
  assert.ok(Date.now() - new Date(soon.getFullYear(), soon.getMonth(), soon.getDate(), soon.getHours(), soon.getMinutes()).getTime() < 30_000, 'on time');
  passed('in its minute the command ran by itself, and the row says 跑過了');

  // 3. Missed while closed: both, in the database's own words.
  await app.close();
  rmSync(ran);
  const db = new DatabaseSync(path.join(profile, 'state', 'studio.sqlite'));
  const yesterday = new Date(Date.now() - 26 * 3_600_000).toISOString();
  db.prepare("UPDATE schedules SET next_at = ?, rule = CASE kind WHEN 'command' THEN '{\"rule\":\"daily\",\"time\":\"03:00\"}' ELSE rule END").run(yesterday);
  db.close();
  await launch();
  await $('missed-schedules').waitFor({ timeout: 15_000 });
  assert.equal(await $('missed-schedule').count(), 2);
  assert.equal(await win.evaluate(() => document.activeElement?.dataset.testid), 'missed-got-it', 'the keyboard is not on a button that starts something');
  assert.match(await $('missed-schedules').innerText(), /錯過了這些[\s\S]*該在 .+ 跑[\s\S]*不補跑的就等下一次。/);
  await shot('03-missed');
  await new Promise((resolve) => setTimeout(resolve, 7000));
  assert.deepEqual([existsSync(ran), (await api('GET', '/quests')).items.length], [false, 0], 'nothing is made up for by itself');
  await win.locator('[data-testid="missed-schedule"]', { hasText: '記一筆' }).locator('[data-testid="missed-start"]').click();
  await until(async () => existsSync(ran), 'the one started by hand', 15_000);
  await $('missed-got-it').click();
  await $('missed-schedules').waitFor({ state: 'detached' });
  assert.deepEqual((await api('GET', '/schedules/missed')).items, []);
  assert.equal((await api('GET', '/quests')).items.length, 0, 'the one not started waits for its next time');
  passed('missed while LUDYN was closed: both listed, neither made up for by itself; 現在補跑 started one, 知道了 left the other for its next time');
} catch (error) {
  exitCode = 1;
  console.error(error);
  await shot('zz-failure').catch(() => undefined);
} finally {
  await app?.close().catch(() => undefined);
}
console.log(exitCode === 0 ? `\n${step} checks passed. Pictures: ${shotsDir}` : `\n${step} checks passed before the failure (${shotsDir}).\nFAILED`);
process.exit(exitCode);
