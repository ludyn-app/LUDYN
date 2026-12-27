// The studio shelf on screen at 1366 wide: the digest's own section 要帶到之後的專案, a lesson's reach beside 確認, 帶到之後的專案
// with the snapshot in full, the line atop another project's Shelf, and settings → 工作室書架 with one lesson 原專案改過了.
// And settings → 封存的專案 (04) with its new layout, into the project-archive pictures. A temporary profile; the CLIs
// are stand-ins.
//
//   node scripts/screens-studio-shelf.mjs [--shots <folder>]

import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import os from 'node:os';
import path from 'node:path';
import { parseArgs } from 'node:util';
import { electron } from './lib/electron.mjs';
import { pressDesk, toProjects } from './lib/new-look.mjs';

const root = path.resolve(import.meta.dirname, '..');
const { values: options } = parseArgs({ options: { shots: { type: 'string' }, archiveShots: { type: 'string' } } });
const shotsDir = path.resolve(root, options.shots ?? path.join('out', 'shots', 'studio-shelf'));
const archiveDir = path.resolve(root, options.archiveShots ?? path.join('out', 'shots', 'project-archive'));
mkdirSync(shotsDir, { recursive: true });
const work = mkdtempSync(path.join(os.tmpdir(), 'ludyn-studio-screens-'));
let step = 0;
const passed = (text) => console.log(`  ok ${String(++step).padStart(2)}  ${text}`);

// Three Unity 6 game folders: 城堡遊戲 (where the lessons are written, a git repository with one script), 太空射擊 (a
// later project they reach), and 舊專案 (removed, for the archived projects tab).
const unity = (folder) => {
  mkdirSync(path.join(folder, 'ProjectSettings'), { recursive: true });
  writeFileSync(path.join(folder, 'ProjectSettings', 'ProjectVersion.txt'), 'm_EditorVersion: 6000.0.23f1\n');
};
const castle = path.join(work, 'projects', '城堡遊戲');
unity(castle);
mkdirSync(path.join(castle, 'Assets', 'Scripts'), { recursive: true });
writeFileSync(path.join(castle, 'Assets', 'Scripts', 'PlayerInput.cs'), ['using UnityEngine.InputSystem;', 'void Awake() {', '  input = new PlayerInputActions();', '}', ''].join('\n'));
const gitEnv = { ...process.env, GIT_AUTHOR_NAME: 'screens', GIT_AUTHOR_EMAIL: 'screens@example.com', GIT_COMMITTER_NAME: 'screens', GIT_COMMITTER_EMAIL: 'screens@example.com' };
for (const args of [['init', '-q'], ['add', '.'], ['commit', '-q', '-m', 'first']]) execFileSync('git', args, { cwd: castle, env: gitEnv, stdio: 'ignore' });
const head = execFileSync('git', ['rev-parse', '--short=12', 'HEAD'], { cwd: castle, encoding: 'utf8' }).trim();
const space = path.join(work, 'projects', '太空射擊');
unity(space);
const old = path.join(work, 'projects', '舊專案');
mkdirSync(old, { recursive: true });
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
const shot = async (name, dir = shotsDir) => {
  // The user's name never goes into a picture.
  const user = os.userInfo().username;
  await page.evaluate((user) => {
    const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
    for (let node = walker.nextNode(); node; node = walker.nextNode()) if (node.nodeValue.includes(user)) node.nodeValue = node.nodeValue.split(user).join('<user>');
  }, user);
  await page.mouse.move(0, 0);
  await page.screenshot({ path: path.join(dir, `${name}.png`) });
};
const openProject = async (name) => {
  if (!(await $('project-list-page').isVisible())) await toProjects(page);
  await $('project-list-page').waitFor();
  await page.locator('[data-testid="project-cards"] > li').filter({ hasText: name }).locator('[data-testid="open-project"]').click();
  await page.locator('[data-testid="workspace"]').waitFor({ timeout: 20_000 });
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

  // Test data through core's own routes. In 城堡遊戲, lessons the user put (confirmed at once): two proposed beyond the
  // project, one staying in it; and two a member put (new), proposed beyond it, for the digest.
  const castleId = (await api('POST', '/projects', { folderPath: castle })).id;
  const put = (claim, more) => api('POST', `/projects/${castleId}/lessons`, { claim, title: `${claim}的原因與做法`, kind: 'pitfall', situation: '做輸入系統的時候', sources: [{ kind: 'user_said', ref: '老闆說的' }], ...more });
  const inputLesson = (
    await put('新的 Input System 要在 Awake 裡建立才讀得到，不能放在 Start', {
      title: 'Input System 要在 Awake 裡建立才讀得到',
      reach: 'engine',
      detail: '放在 Start 的話，第一個影格就讀不到按鍵，而且場景重新載入時會多建一份，兩份一起收到輸入。\n改法：在 Awake 裡 new 一份，OnDestroy 時 Dispose。',
      sources: [{ kind: 'file', ref: 'Assets/Scripts/PlayerInput.cs', range: { from: 2, to: 3 } }, { kind: 'user_said', ref: '老闆說：Input 每款都這樣' }],
    })
  ).lessonId;
  const shotLesson = (await put('Commit 前一定要先截圖給老闆看', { title: 'Commit 前先截圖給老闆看過才可以', kind: 'method', situation: '要 commit 的時候', reach: 'all' })).lessonId;
  await put('城堡的城門動畫要等音效載入完才播', { title: '城門動畫要等音效載入完才播放', situation: '做城門的時候' });
  const member = (await api('POST', `/projects/${castleId}/members`, { roleId: 'assistant', cli: 'claude-code', name: '小橘' })).id;
  for (const [claim, title, reach] of [
    ['匯出 WebGL 前先關掉 Development Build，不然檔案大三倍', '匯出 WebGL 前要先關掉 Development Build', 'engine'],
    ['美術資源一律用小寫英文檔名，避免換電腦後找不到', '美術資源一律用小寫英文檔名', 'all'],
  ])
    await api('POST', `/members/${member}/tools/put_on_shelf`, { claim, title, kind: 'pitfall', situation: '匯出或整理資源的時候', trigger: '要匯出或加新資源的時候', reach, sources: [{ kind: 'user_said', ref: '老闆說的' }] });
  const spaceId = (await api('POST', '/projects', { folderPath: space })).id;
  const oldId = (await api('POST', '/projects', { folderPath: old })).id;
  await api('POST', `/projects/${oldId}/lessons`, { claim: '舊專案的存檔放在使用者資料夾', title: '舊專案的存檔放在使用者資料夾', kind: 'method', situation: '做存檔的時候', sources: [{ kind: 'user_said', ref: '老闆說的' }] });
  await api('DELETE', `/projects/${oldId}`);
  await page.reload();
  await live();

  // 1. The digest (My Desk → the Shelf's new lessons): 要帶到之後的專案 is a section of its own, with its own buttons;
  //    the two new lessons are under it with 全部確認.
  await openProject('城堡遊戲');
  await pressDesk(page);
  await page.locator('[data-testid="desk-shelf"][data-kind="digest"]').locator('[data-testid="desk-shelf-open"]').click();
  await $('shelf').waitFor();
  await page.locator('[data-testid="studio-proposal"]').nth(1).waitFor({ timeout: 10_000 });
  assert.deepEqual(await page.locator('[data-testid="studio-proposal"] strong').allInnerTexts(), ['Input System 要在 Awake 裡建立才讀得到', 'Commit 前先截圖給老闆看過才可以']);
  assert.deepEqual(await page.locator('[data-testid="studio-proposal-reach"]').allInnerTexts(), ['Unity 6', '所有專案']);
  await $('shelf-confirm-new').waitFor();
  assert.equal(await page.locator('[data-testid="lesson"][data-trust="new"]').count(), 2);
  await shot('01-digest-section');
  passed('the digest: 要帶到之後的專案 with 2 lessons (Unity 6, 所有專案) and 帶到之後的專案… each; 全部確認 for the 2 new ones');

  // 2. A new lesson's panel: its reach beside 確認, and that confirming does not carry it.
  await page.locator('[data-testid="lesson"][data-trust="new"]').first().locator('[data-testid="lesson-open"]').click();
  await $('lesson-panel').waitFor();
  assert.match(await $('lesson-reach-chip').innerText(), /^範圍：(Unity 6|所有專案)$/);
  assert.equal(await $('lesson-reach-confirm-note').innerText(), '確認只讓它在這個專案生效，不會帶到之後的專案；確認後再另外按「帶到之後的專案…」。');
  await $('lesson-confirm').waitFor();
  await shot('02-lesson-reach-confirm');
  passed('a new lesson: 範圍 beside 確認, and 確認只讓它在這個專案生效');
  await $('lesson-close').click();

  // 全部確認: the two are confirmed and join the section; nothing is carried.
  await $('shelf-confirm-new').click();
  await page.locator('[data-testid="studio-proposal"]').nth(3).waitFor({ timeout: 10_000 });
  assert.equal((await api('GET', '/studio-lessons')).items.length, 0);
  passed('全部確認: 4 in 要帶到之後的專案, 0 on the studio shelf');

  // 3. 帶到之後的專案 from the section: the snapshot in full (claim, detail, every source with path@commit and the lines).
  await page.locator('[data-testid="studio-proposal"]').filter({ hasText: 'Input System 要在 Awake 裡建立才讀得到' }).locator('[data-testid="studio-proposal-carry"]').click();
  await $('studio-carry').waitFor();
  await $('studio-snapshot').waitFor({ timeout: 10_000 });
  assert.equal(await $('studio-snapshot-claim').innerText(), '新的 Input System 要在 Awake 裡建立才讀得到，不能放在 Start');
  assert.match(await $('studio-snapshot-detail').innerText(), /OnDestroy 時 Dispose/);
  const sources = await page.locator('[data-testid="studio-snapshot-source"]').allInnerTexts();
  assert.equal(sources.length, 2);
  assert.match(sources[0], new RegExp(`^城堡遊戲: Assets/Scripts/PlayerInput\\.cs#L2-L3@${head}\\s+void Awake\\(\\) \\{\\s+input = new PlayerInputActions\\(\\);`));
  assert.match(sources[1], /user_said: 老闆說：Input 每款都這樣/);
  assert.equal(await $('studio-carry-engine').isChecked(), true);
  await shot('03-carry-dialog');
  passed(`帶到之後的專案: 同一種引擎（Unity 6）picked; the claim, the detail and both sources, PlayerInput.cs#L2-L3@${head} with its lines`);
  await $('studio-carry-place').click();
  await $('studio-carry').waitFor({ state: 'detached' });
  await page.locator('[data-testid="studio-proposal"]').nth(2).waitFor();
  assert.equal(await page.locator('[data-testid="studio-proposal"]').count(), 3);
  // The second one carried through the API, so the settings tab has two.
  await api('POST', `/lessons/${shotLesson}/studio`, { reach: 'all' });
  assert.equal((await api('GET', '/studio-lessons')).items.length, 2);
  passed('carried: off the section, on the studio shelf (2 with the second)');

  // 4. 太空射擊's Shelf: the line atop it, its list open.
  await openProject('太空射擊');
  await $('open-shelf').click().catch(async () => {
    await page.locator('[data-testid="rail-more"]').click();
    await page.locator('[data-testid="rail-more-menu"] [data-testid="open-shelf"]').click();
  });
  await $('studio-line').waitFor({ timeout: 10_000 });
  assert.match(await $('studio-line').innerText(), /工作室書架有 2 則適用這個專案的心得，隊員開工時會看到。/);
  await $('studio-line-list').click();
  await $('studio-line-items').waitFor();
  assert.match(await $('studio-line-items').innerText(), /Input System 要在 Awake 裡建立才讀得到 來源：城堡遊戲/);
  await shot('04-studio-line');
  passed('太空射擊: 工作室書架有 2 則適用這個專案的心得, the list with 來源：城堡遊戲');
  // 知道了: gone, and still gone after a reload, kept in the database.
  await $('studio-line-dismiss').click();
  await $('studio-line').waitFor({ state: 'detached' });
  assert.equal((await api('GET', `/projects/${spaceId}/studio-line`)).seen, true);
  await page.reload();
  await live();
  await $('shelf').waitFor({ timeout: 20_000 }).catch(async () => {
    await $('open-shelf').click();
    await $('shelf').waitFor();
  });
  await page.waitForTimeout(1000);
  assert.equal(await $('studio-line').count(), 0);
  passed('知道了: the line goes, and stays gone after a reload (seen kept in the database)');

  // 5. Settings → 工作室書架: the original edited in 城堡遊戲, the studio lesson says 原專案改過了 and is as it was.
  await api('PATCH', `/lessons/${inputLesson}`, { claim: '新的 Input System 要在 Awake 裡建立才讀得到；這款另外要在 OnEnable 打開' });
  await page.locator('[data-testid="open-settings"]').click().catch(async () => {
    await page.locator('[data-testid="rail-more"]').click();
    await page.locator('[data-testid="rail-more-menu"] [data-testid="open-settings"]').click();
  });
  await $('settings-tab-studio').click();
  await page.locator('[data-testid="studio-lesson"]').nth(1).waitFor({ timeout: 10_000 });
  const changed = page.locator('[data-testid="studio-lesson"][data-changed="true"]');
  assert.equal(await changed.count(), 1);
  assert.match(await changed.innerText(), /新的 Input System 要在 Awake 裡建立才讀得到，不能放在 Start/);
  assert.match(await changed.locator('[data-testid="studio-origin-changed"]').innerText(), /^原專案改過了 原專案裡的那一則已經改到第 2 版，這裡還是帶出來時的內容。/);
  assert.deepEqual(await page.locator('[data-testid="settings-tab-studio"] ~ [data-testid="settings-tab-archive"]').count(), 1);
  await shot('05-settings-studio-shelf');
  passed('settings, 工作室書架: 2 lessons; one 原專案改過了 (第 2 版) with 跟著改 and 不跟, its words as carried');

  // 6. Settings → 封存的專案 (04) with its new layout: the words under the title at full width, the buttons on the right.
  await $('settings-tab-archive').click();
  await page.locator('[data-testid="archived-project"]').first().waitFor({ timeout: 10_000 });
  const row = await page.locator('[data-testid="archived-project"]').boundingBox();
  const buttons = await page.locator('[data-testid="archived-project"] .archived-projects__actions').boundingBox();
  const section = await $('archived-projects').boundingBox();
  assert.ok(row.width > section.width - 40, `the row is at full width: ${row.width} of ${section.width}`);
  assert.ok(buttons.x + buttons.width > row.x + row.width - 4, 'the buttons are on the right');
  mkdirSync(archiveDir, { recursive: true });
  await shot('04-archived-projects-tab', archiveDir);
  passed('settings, 封存的專案: 舊專案 at full width, 找回 and 永久刪除 on the right');
} catch (error) {
  exitCode = 1;
  console.error('screens-studio-shelf FAILED:', error);
  if (page) await page.screenshot({ path: path.join(shotsDir, 'failed.png') }).catch(() => undefined);
} finally {
  await app?.close().catch(() => undefined);
  rmSync(work, { recursive: true, force: true, maxRetries: 5, retryDelay: 500 });
}
console.log(exitCode === 0 ? `${step} checks passed. Pictures: ${shotsDir}` : 'FAILED');
process.exit(exitCode);
