// A quest on a branch of its own: from its ⋯ in the quest log, listed on the Git page, merged and put away only by the
// user. Real git in a temporary folder; the stand-in CLI only.
//   node scripts/smoke-own-branch.mjs [--shots <folder>]
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import os from 'node:os';
import path from 'node:path';
import { parseArgs } from 'node:util';
import { electron } from './lib/electron.mjs';
import { standInClis } from './lib/stand-ins.mjs';
import { toProject } from './lib/new-look.mjs';

const root = path.resolve(import.meta.dirname, '..');
const { values: options } = parseArgs({ options: { shots: { type: 'string' } } });
const work = mkdtempSync(path.join(os.tmpdir(), 'ludyn-own-branch-'));
const shotsDir = path.resolve(root, options.shots ?? path.join(work, 'shots'));
const profile = path.join(work, 'profile');
const game = path.join(work, 'game');
for (const folder of [shotsDir, profile, game, path.join(work, 'local')]) mkdirSync(folder, { recursive: true });
standInClis(work, profile);
const env = { ...process.env, LOCALAPPDATA: path.join(work, 'local') };
delete env.ELECTRON_RENDERER_URL;
let step = 0;
const passed = (text) => console.log(`  ok ${String(++step).padStart(2)}  ${text}`);
let exitCode = 0;
let app;
let win;
let api;
const $ = (id) => win.locator(`[data-testid="${id}"]`);
// Pictures never show the account name of whoever runs this (it is in the folders' paths).
const shot = async (name) => {
  await win.evaluate((user) => document.querySelectorAll('code, pre').forEach((one) => one.childElementCount === 0 && one.textContent.includes(user) && (one.firstChild.data = one.textContent.replaceAll(user, '<user>'))), os.userInfo().username);
  await win.screenshot({ path: path.join(shotsDir, `${name}.png`) });
};
const size = (width, height) => app.evaluate(({ BrowserWindow }, [w, h]) => BrowserWindow.getAllWindows()[0].setContentSize(w, h), [width, height]);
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
const git = (cwd, ...args) => execFileSync('git', args, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
try {
  git(game, 'init', '-q', '-b', 'main');
  git(game, 'config', 'user.name', 'Test Person');
  git(game, 'config', 'user.email', 'person@example.invalid');
  writeFileSync(path.join(game, 'a.txt'), 'a');
  git(game, 'add', '.');
  git(game, 'commit', '-q', '-m', 'start');
  writeFileSync(path.join(game, 'half.txt'), 'half');
  await launch();
  await api('PATCH', '/settings?scope=global', { values: { 'language.interface': 'zh-TW' } });
  const project = await api('POST', '/projects', { folderPath: game });
  await api('PATCH', `/projects/${project.id}`, { name: '星塵小鎮', isOpen: true });
  const member = await api('POST', `/projects/${project.id}/members`, { roleId: 'engineer', cli: 'claude-code', name: '阿澈' });
  const quest = await api('POST', `/members/${member.id}/quests`, { title: 'shop shovels 商店的三種鏟子', text: '' });
  await win.reload();
  await live();
  await toProject(win);

  // 1. From the quest's ⋯.
  await $('open-quests').click();
  await $('quest-actions').click();
  await $('quest-own-branch').waitFor();
  await shot('01-menu');
  await $('quest-own-branch').click();
  await $('quest-branch').waitFor({ timeout: 20_000 });
  const own = (await api('GET', `/quests/${quest.id}`)).ownBranch;
  assert.equal(await $('quest-branch').innerText(), `已經在自己的分支上：${own.branch}。這件差事的改動不會進主線，等你在 Git 頁合回去。` + String.fromCharCode(10) + '專案資料夾裡還沒 commit 的 1 個檔不會帶過去。');
  await $('quest-own-branch-tag').waitFor();
  assert.equal(path.dirname(own.folder), path.join(work, 'game-quests'));
  await $('quest-actions').click();
  assert.equal(await $('quest-own-branch').count(), 0, 'only once');
  await $('quest-rename').click();
  await $('quest-title-input').fill('商店的三種鏟子');
  await $('quest-title-save').click();
  await until(async () => (await $('quest-title').first().innerText()).includes('商店的三種鏟子') && !(await $('quest-title').first().innerText()).includes('shop'), 'the new title', 10_000);
  await shot('02-own-branch');
  await size(860, 540);
  await shot('02-own-branch-860');
  await size(1366, 768);
  passed('在自己的分支上做, from the quest: its branch and what stayed behind are said; 改標題');

  // 2. On the Git page.
  for (const name of ['shovels.txt', 'prices.txt']) writeFileSync(path.join(own.folder, name), name);
  git(own.folder, 'add', '.');
  git(own.folder, 'commit', '-q', '-m', 'shovels');
  writeFileSync(path.join(own.folder, 'loose.txt'), 'loose');
  await $('open-git').click();
  await $('own-branch').waitFor({ timeout: 15_000 });
  assert.match(await $('own-branch').innerText(), /商店的三種鏟子[^]*阿澈・進行中・改了 3 個檔[^]*那個資料夾裡還有 1 個檔沒 commit，合回去不會帶到。/);
  await $('own-branch-details').click();
  assert.match(await $('own-branch-inside').innerText(), /loose.txt[^]*prices.txt[^]*shovels.txt[^]*還沒合回去的 commit：1[^]*分支 quest/);
  await shot('03-git');
  await size(860, 540);
  await shot('03-git-860');
  await size(1366, 768);
  // Put away with work not committed: git refuses, nothing is lost.
  await $('own-branch-remove').click();
  await shot('04-remove');
  await $('own-branch-remove-yes').click();
  await win.locator('[data-testid="git-output"][data-ok="false"]').waitFor({ timeout: 15_000 });
  assert.ok(existsSync(path.join(own.folder, 'loose.txt')));
  assert.match(await $('git-output').innerText(), /1 個檔沒 commit，所以沒收：loose.txt/);
  await $('own-branch-forget').waitFor();
  git(own.folder, 'add', '.');
  git(own.folder, 'commit', '-q', '-m', 'loose');
  assert.equal(existsSync(path.join(game, 'shovels.txt')), false, 'the main line is untouched');
  await $('own-branch-merge').click();
  await win.locator('[data-testid="git-output"][data-ok="true"]').waitFor({ timeout: 15_000 });
  const below = await win.evaluate(() => document.querySelector('[data-testid="git-output"]').getBoundingClientRect().top - Math.max(...[...document.querySelectorAll('.git__changes > *, .git__diff')].map((el) => el.getBoundingClientRect().bottom)));
  assert.ok(await $('git-output').evaluate((el) => el.getBoundingClientRect().bottom <= innerHeight + 1), 'what came of it is in sight');
  assert.ok(below >= 0, 'what came of it is under the changes, not behind them: ' + below);
  assert.ok(existsSync(path.join(game, 'loose.txt')) && existsSync(path.join(game, 'half.txt')));
  await until(async () => $('own-branch-merge').isDisabled(), 'nothing left to merge', 10_000);
  await $('own-branch-remove').click();
  await $('own-branch-remove-yes').click();
  await $('own-branches').waitFor({ state: 'detached', timeout: 15_000 });
  assert.deepEqual([existsSync(own.folder), git(game, 'branch', '--list', 'quest/*')], [false, '']);
  await shot('05-done');
  passed('the Git page: what changed, 合回主線 and 收掉, only by the user; git keeps work not committed');
} catch (error) {
  exitCode = 1;
  console.error(error);
  await shot('zz-failure').catch(() => undefined);
} finally {
  await app?.close().catch(() => undefined);
}
console.log(exitCode === 0 ? `\n${step} checks passed. Pictures: ${shotsDir}` : `\n${step} checks passed before the failure (${shotsDir}).\nFAILED`);
process.exit(exitCode);
