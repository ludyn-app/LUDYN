// A line's origin on the Git page (自研點子 2.6): the 來歷 tab, each line with its commit, quest and member and what
// each rests on; 不確定 where it cannot be told; 分給誰… changes LUDYN's record only; the Changes tab's way in; the
// narrow window's turns. Real git in a temporary folder; the stand-in CLI only.
//   node scripts/smoke-origin.mjs [--shots <folder>]
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import os from 'node:os';
import path from 'node:path';
import { parseArgs } from 'node:util';
import { electron } from './lib/electron.mjs';
import { standInClis } from './lib/stand-ins.mjs';
import { toProject } from './lib/new-look.mjs';

const root = path.resolve(import.meta.dirname, '..');
const { values: options } = parseArgs({ options: { shots: { type: 'string' } } });
const work = mkdtempSync(path.join(os.tmpdir(), 'ludyn-origin-'));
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
const git = (cwd, ...args) => execFileSync('git', args, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
const OLD = { ...process.env, GIT_COMMITTER_DATE: '2026-11-02T10:00:00', GIT_AUTHOR_DATE: '2026-11-02T10:00:00' };
const commitAll = (message, extra = []) => {
  git(game, 'add', '.');
  execFileSync('git', ['commit', '-q', '-m', message, ...extra], { cwd: game, stdio: 'ignore', env: OLD });
};
const line = (n) => win.locator(`[data-testid="origin-line"][data-n="${n}"]`);
const card = () => $('origin-card').innerText();
const openFile = async (file) => {
  await win.locator(`[data-testid="origin-file"][data-path="${file}"]`).click();
  await until(async () => (await $('origin-code').getAttribute('data-path')) === file && (await $('origin-code').innerText()).includes('1'), file, 10_000);
};

try {
  git(game, 'init', '-q', '-b', 'main');
  git(game, 'config', 'user.name', 'Test Person');
  git(game, 'config', 'user.email', 'person@example.invalid');
  const save = ['using System.IO;', '', 'public static class SaveSystem', '{', '    const string FileName = "save.json";'];
  writeFileSync(path.join(game, 'SaveSystem.cs'), `${save.join('\n')}\n}\n`);
  commitAll('first save prototype');
  // A commit whose last line names 阿澈 (what "commit this group" writes).
  const withWrite = [...save, '    public static void Write(SaveData data)', '    {', '        File.WriteAllText(PathFor(FileName), JsonUtility.ToJson(data));', '    }'];
  writeFileSync(path.join(game, 'SaveSystem.cs'), `${withWrite.join('\n')}\n}\n`);
  commitAll('write the save through a temporary file', ['--trailer', 'LUDYN-Member: 阿澈']);

  app = await electron.launch({ executablePath: createRequire(import.meta.url)('electron'), args: [root, `--profile=${profile}`], env, timeout: 60_000 });
  win = await app.firstWindow({ timeout: 30_000 });
  await live();
  await size(1366, 768);
  const access = await win.evaluate(() => window.ludynShell.getApiAccess());
  api = async (method, route, body) => {
    const response = await fetch(access.baseUrl + route, { method, headers: { Authorization: `Bearer ${access.token}`, 'Content-Type': 'application/json' }, body: body === undefined ? undefined : JSON.stringify(body) });
    const text = await response.text();
    if (!response.ok) throw new Error(`${method} ${route} -> ${response.status} ${text}`);
    return text ? JSON.parse(text) : null;
  };
  await api('PATCH', '/settings?scope=global', { values: { 'language.interface': 'zh-TW' } });
  const project = await api('POST', '/projects', { folderPath: game });
  await api('PATCH', `/projects/${project.id}`, { name: '星塵小鎮', isOpen: true });
  const engineer = await api('POST', `/projects/${project.id}/members`, { roleId: 'engineer', cli: 'claude-code', name: '阿澈' });
  const artist = await api('POST', `/projects/${project.id}/members`, { roleId: 'artist', cli: 'claude-code', name: '小薰' });
  const quest = await api('POST', `/members/${engineer.id}/quests`, { title: '存檔系統', text: '' });
  // The quest on its own branch, merged back from LUDYN: its commits belong to the quest.
  const own = (await api('POST', `/quests/${quest.id}/branch`, {})).folder;
  writeFileSync(path.join(own, 'SaveSlots.cs'), 'public static class SaveSlots\n{\n    public const int MaxSlots = 8;\n}\n');
  git(own, 'add', '.');
  execFileSync('git', ['commit', '-q', '-m', 'Add save slot limit'], { cwd: own, stdio: 'ignore', env: OLD });
  assert.equal((await api('POST', `/quests/${quest.id}/branch/merge`, {})).ok, true);
  // A plain commit from the Git page: nobody chosen.
  writeFileSync(path.join(game, 'README.md'), '# 星塵小鎮\n');
  await api('POST', `/projects/${project.id}/git/stage`, { paths: ['README.md'] });
  assert.equal((await api('POST', `/projects/${project.id}/git/commit`, { message: 'readme' })).ok, true);
  // A line not committed yet.
  writeFileSync(path.join(game, 'SaveSystem.cs'), `${withWrite.join('\n')}\n    public const string ThumbDir = "thumbs";\n}\n`);
  const logBefore = git(game, 'log', '--format=%H %s');

  await win.reload();
  await live();
  await toProject(win);
  await $('open-git').click();
  await $('git-view-origin').click();
  await $('git-origin').waitFor();
  await until(async () => (await $('origin-file').count()) >= 3, 'changed lately', 15_000);
  await openFile('SaveSystem.cs');
  await line(7).waitFor({ timeout: 15_000 });

  // 1. A line with a trailer.
  await line(7).click();
  let text = await card();
  assert.match(text, /第 7 行的來歷/);
  assert.match(text, /write the save through a temporary file/);
  assert.match(text, /作者 Test Person（照 git 設定，不一定是哪位隊員）/);
  assert.match(text, /commit 最後一行寫了「LUDYN-Member: 阿澈」。/);
  // The trailer is git's; LUDYN itself recorded nothing about this commit, so the quest says so.
  assert.match(text, /差事\n不確定\nLUDYN 沒有這個 commit 的紀錄/);
  assert.equal(await win.locator('[data-testid="origin-row-member"][data-known="true"]').count(), 1);
  assert.match(await $('origin-only').first().innerText(), /\d/);
  await shot('01-trailer');
  passed('來歷: a line with a trailer names 阿澈 and why; the quest is 不確定 with why');

  // 2. Only one member's lines.
  await win.locator('[data-testid="origin-only"][data-owner="m:阿澈"]').click();
  assert.ok((await win.locator('[data-testid="origin-line"][data-dim="true"]').count()) > 0);
  assert.equal(await win.locator('[data-testid="origin-line"][data-owner="m:阿澈"][data-dim="true"]').count(), 0);
  await shot('02-only');
  await win.locator('[data-testid="origin-only"][data-owner="m:阿澈"]').click();
  passed('the legend buttons, with names and counts, light one member\'s lines only');

  // 3. A commit from before LUDYN kept records: both 不確定; 分給誰… changes LUDYN's record only.
  await line(1).click();
  text = await card();
  assert.equal((text.match(/不確定/g) ?? []).length >= 2, true);
  assert.match(text, /LUDYN 沒有這個 commit 的紀錄：可能是開始記錄之前做的，或在 LUDYN 外面做的。/);
  assert.equal(await $('origin-older').isDisabled(), true);
  await $('origin-assign-member').click();
  await $('origin-pick-member').waitFor();
  assert.match(await $('origin-pick-member').innerText(), /只改 LUDYN 的紀錄，標成「你分的」；不改 git、不改 commit。/);
  await shot('03-assign');
  await win.locator(`[data-testid="origin-pick-option"][data-id="${artist.id}"]`).click();
  await until(async () => /你分的/.test(await card()), 'set by you', 10_000);
  assert.equal(git(game, 'log', '--format=%H %s'), logBefore, 'git log did not change');
  await shot('04-yours');
  passed('記錄之前: 不確定 for both; 分給誰… → 小薰, 你分的; git log is the same');

  // 4. A line not committed yet.
  const last = await win.locator('[data-testid="origin-line"][data-owner="wip"]').first();
  await last.click();
  text = await card();
  assert.match(text, /還沒 commit。commit 之後才記差事。/);
  await $('origin-to-changes').waitFor();
  await shot('05-uncommitted');
  passed('還沒 commit: the quest is recorded at commit; 到「變更」');

  // 5. The quest branch's file, and the change before.
  await openFile('SaveSlots.cs');
  await line(3).waitFor({ timeout: 10_000 });
  await line(3).click();
  text = await card();
  assert.match(text, /「存檔系統」/);
  assert.match(text, /在這件差事自己的分支上做的（quest\/[^）]+），合併時記下。/);
  assert.match(text, /LUDYN 沒有記到這個 commit 是哪位隊員做的。/);
  await $('origin-open-quest').waitFor();
  await shot('06-quest-branch');
  await openFile('README.md');
  await line(1).waitFor({ timeout: 10_000 });
  await line(1).click();
  assert.match(await card(), /從 Git 頁 commit，沒有分給哪位隊員。/);
  await openFile('SaveSystem.cs');
  await line(7).waitFor({ timeout: 10_000 });
  await line(7).click();
  await $('origin-older').click();
  await until(async () => (await win.locator('[data-testid="origin-code"]').innerText()).includes('@'), 'the earlier commit', 10_000);
  passed('the quest branch: 「存檔系統」 and the branch; a Git page commit says so; 更早改這一行的 opens the earlier commit');

  // 6. From the Changes tab.
  await $('git-view-changes').click();
  const fold = win.locator('[data-testid="git-group"] .groups__fold[aria-expanded="false"]').first();
  if (await fold.count()) await fold.click();
  await win.locator('[data-testid="git-group-file"][data-path="SaveSystem.cs"] button').first().click();
  await $('git-origin-of-file').click();
  await until(async () => (await $('origin-code').getAttribute('data-path')) === 'SaveSystem.cs' && !(await $('origin-code').innerText()).includes('@'), 'the same file', 10_000);
  passed('變更 → 看這個檔的來歷 opens the same file on 來歷');

  // 7. Narrow: the file and the card take turns; 回到檔案 brings the focus back to the line.
  await size(860, 540);
  await $('origin-file-select').waitFor();
  await line(7).click();
  await $('origin-back').waitFor();
  await shot('07-narrow-card');
  await $('origin-back').click();
  await line(7).waitFor();
  // The focus comes back on the next frame.
  await until(async () => (await win.evaluate(() => document.activeElement?.getAttribute('data-n'))) === '7', 'the focus on line 7', 5_000);
  await shot('08-narrow-file');
  await size(1366, 768);
  passed('860×540: a line opens the card, 回到檔案 goes back with the focus on that line');

  // 8. No button that edits git or a commit on this tab.
  const labels = await win.locator('[data-testid="git-origin"] button').allInnerTexts();
  assert.equal(labels.some((one) => /^(commit|revert|amend|改寫)/i.test(one.trim())), false);
  passed('nothing on 來歷 edits git');
} catch (error) {
  exitCode = 1;
  console.error(error);
  if (win) await shot('failure').catch(() => {});
} finally {
  await app?.close().catch(() => {});
}
process.exit(exitCode);
