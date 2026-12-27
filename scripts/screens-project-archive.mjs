// Archived projects on screen at 1366 wide: the remove dialog, an archive that could not be written, the question when
// the folder is added again, the archived projects tab, and the engine setting. A temporary profile; the CLIs are
// stand-ins and no member is started.
//
//   node scripts/screens-project-archive.mjs [--shots <folder>]

import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import os from 'node:os';
import path from 'node:path';
import { parseArgs } from 'node:util';
import { electron } from './lib/electron.mjs';
import { setScope } from './lib/new-look.mjs';

const root = path.resolve(import.meta.dirname, '..');
const { values: options } = parseArgs({ options: { shots: { type: 'string' } } });
const shotsDir = path.resolve(root, options.shots ?? path.join('out', 'shots', 'project-archive'));
mkdirSync(shotsDir, { recursive: true });
const work = mkdtempSync(path.join(os.tmpdir(), 'ludyn-archive-screens-'));
let step = 0;
const passed = (text) => console.log(`  ok ${String(++step).padStart(2)}  ${text}`);

// Two game folders: 城堡遊戲 is a Unity 6 project (its version file), 太空射擊 is only removed, to stay in the archive tab.
const castle = path.join(work, 'projects', '城堡遊戲');
mkdirSync(path.join(castle, 'ProjectSettings'), { recursive: true });
writeFileSync(path.join(castle, 'ProjectSettings', 'ProjectVersion.txt'), 'm_EditorVersion: 6000.0.23f1\n');
const space = path.join(work, 'projects', '太空射擊');
mkdirSync(space, { recursive: true });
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
const shot = async (name) => {
  // The user's name never goes into a picture.
  const user = os.userInfo().username;
  await page.evaluate((user) => {
    const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
    for (let node = walker.nextNode(); node; node = walker.nextNode()) if (node.nodeValue.includes(user)) node.nodeValue = node.nodeValue.split(user).join('<user>');
  }, user);
  await page.mouse.move(0, 0);
  await page.screenshot({ path: path.join(shotsDir, `${name}.png`) });
};
const lesson = (projectId, claim) => api('POST', `/projects/${projectId}/lessons`, { claim, title: `${claim}的做法與原因`, kind: 'method', situation: '做存檔的時候', sources: [{ kind: 'user_said', ref: '老闆說的' }] });
const removeFromList = async (name) => {
  const card = page.locator('[data-testid="project-cards"] > li').filter({ hasText: name });
  await card.locator('[data-testid="project-more"]').click();
  await page.locator('[data-testid="remove-project"]').click();
  await $('remove-project-dialog').waitFor();
  await page.locator('[data-testid="remove-project-confirm"]:not([disabled])').waitFor({ timeout: 10_000 });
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

  // Test data through core's own routes: lessons and a wiki page in each project.
  const castleId = (await api('POST', '/projects', { folderPath: castle })).id;
  for (const claim of ['讀檔前先檢查存檔的版本', '存檔要分批寫進硬碟', 'Commit 前一定要先截圖給老闆看']) await lesson(castleId, claim);
  const page1 = await api('POST', `/projects/${castleId}/wiki`, { title_zh: '存檔格式' });
  await api('POST', `/wiki/${page1.id}/blocks`, { kind: 'text', content: '存檔是一個壓縮過的 JSON 檔，開頭有版本號。' });
  const spaceId = (await api('POST', '/projects', { folderPath: space })).id;
  for (const claim of ['子彈用物件池，不要每發都產生', '敵機的路徑用曲線表，不要寫死']) await lesson(spaceId, claim);
  await page.reload();
  await live();
  await $('project-list-page').waitFor();

  // 1. The remove dialog: the box to also delete is not ticked; what happens either way is said.
  await removeFromList('城堡遊戲');
  assert.equal(await $('remove-project-delete-knowledge').isChecked(), false);
  assert.match(await $('remove-project-knowledge-says').innerText(), /收進封存/);
  await shot('01-remove-dialog');
  passed('the remove dialog: 也刪掉這個專案的心得與百科, not ticked; 收進封存 said');

  // 1b. Ticked: the line turns into the red warning and the button says 移除並刪除; untick again before going on.
  await $('remove-project-delete-knowledge').check();
  assert.equal(await $('remove-project-knowledge-says').innerText(), '心得、百科與結構圖會永久刪除，無法找回。');
  assert.equal(await $('remove-project-knowledge-says').getAttribute('data-delete'), 'true');
  assert.equal(await $('remove-project-confirm').innerText(), '移除並刪除');
  await shot('01b-remove-dialog-delete');
  await $('remove-project-delete-knowledge').uncheck();
  assert.equal(await $('remove-project-confirm').innerText(), '移除');
  passed('ticked: 會永久刪除，無法找回 in red, the button 移除並刪除; unticked: back to 移除');

  // 2. The archive cannot be written (a file where its folder goes): nothing is removed, and the reason is shown.
  const archiveFolder = path.join(profile, 'state', 'archive');
  writeFileSync(archiveFolder, 'not a folder');
  await $('remove-project-confirm').click();
  await page.getByText('專案沒有移除：封存檔沒寫成功').waitFor({ timeout: 10_000 });
  assert.equal((await api('GET', '/projects')).items.length, 2);
  await shot('02-archive-failed');
  passed('archive could not be written: 專案沒有移除 with the reason, both projects still there');
  rmSync(archiveFolder, { force: true });

  // Removed for real now, both: 城堡遊戲 to bring back, 太空射擊 to stay in the archive tab.
  await removeFromList('城堡遊戲');
  await $('remove-project-confirm').click();
  await page.getByText('已移除「城堡遊戲」').waitFor({ timeout: 10_000 });
  await removeFromList('太空射擊');
  await $('remove-project-confirm').click();
  await page.getByText('已移除「太空射擊」').waitFor({ timeout: 10_000 });
  assert.equal((await api('GET', '/archived-projects')).items.length, 2);

  // 3. The same folder added again: asked whether to bring it back.
  await app.evaluate(({ dialog }, target) => {
    dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [target] });
  }, castle);
  await $('add-project').click();
  await $('restore-archive-dialog').waitFor({ timeout: 10_000 });
  assert.match(await $('restore-archive-what').innerText(), /3 則心得、1 頁百科/);
  assert.equal(await $('restore-archive-later').innerText(), '封存會留在 設定 → 封存的專案；這個專案還沒有心得、百科或結構圖之前，都可以從那裡找回。');
  await shot('03-restore-question');
  passed('added again: 這個資料夾以前加入過 with 3 則心得、1 頁百科, and where the archive stays');
  await $('restore-archive-yes').click();
  await page.getByText('已找回 3 則心得').waitFor({ timeout: 10_000 });
  const restoredId = (await api('GET', '/projects')).items[0].id;
  assert.equal((await api('GET', `/projects/${restoredId}/shelf`)).items.length, 3);

  // 4. Settings, archived projects: 太空射擊 is still there.
  await $('open-settings').click();
  await $('settings-tab-archive').click();
  await page.locator('[data-testid="archived-project"]').first().waitFor({ timeout: 10_000 });
  assert.equal(await page.locator('[data-testid="archived-project"]').count(), 1);
  assert.match(await page.locator('[data-testid="archived-project"]').innerText(), /太空射擊/);
  // 太空射擊 is not a project now: 找回 cannot be pressed, and the line says why.
  assert.equal(await $('archived-project-restore').isDisabled(), true);
  assert.equal(await $('archived-project-restore-why').innerText(), '這個資料夾現在不是專案；重新加入這個資料夾就能找回。');
  await shot('04-archived-projects-tab');
  passed('settings, 封存的專案: 太空射擊 with its date, 2 則心得; 找回 off with the reason, and 永久刪除');

  // 5. Settings, general, at the project's level: the engine read in the folder.
  await $('settings-tab-general').click();
  await setScope(page, `project:${restoredId}`);
  await $('project-engine').waitFor({ timeout: 10_000 });
  assert.match(await $('project-engine-now').innerText(), /Unity 6/);
  await $('project-engine').scrollIntoViewIfNeeded();
  await shot('05-engine-setting');
  passed('the engine at the project level: 從資料夾認出：Unity 6');
} catch (error) {
  exitCode = 1;
  console.error('screens-project-archive FAILED:', error);
  if (page) await page.screenshot({ path: path.join(shotsDir, 'failed.png') }).catch(() => undefined);
} finally {
  await app?.close().catch(() => undefined);
  rmSync(work, { recursive: true, force: true, maxRetries: 5, retryDelay: 500 });
}
console.log(exitCode === 0 ? `${step} checks passed. Pictures: ${shotsDir}` : 'FAILED');
process.exit(exitCode);
