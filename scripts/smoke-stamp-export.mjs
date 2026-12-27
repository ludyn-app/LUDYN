// Removing a project asks first, says how many stamps go with it and offers to export them. The save dialog is the
// test save folder (development build only).
//   node scripts/smoke-stamp-export.mjs [--shots <folder>]
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import os from 'node:os';
import path from 'node:path';
import { parseArgs } from 'node:util';
import { skipOnFormalBuild } from './lib/build-kind.mjs';
import { electron } from './lib/electron.mjs';

// The export is answered by the development build's test save folder; the formal build asks in the system's own dialog,
// which a smoke cannot answer (and the formal build gets no test switch back).
skipOnFormalBuild('smoke-stamp-export', 'the test save folder: LUDYN_TEST_SAVE_DIR');

const root = path.resolve(import.meta.dirname, '..');
const { values: options } = parseArgs({ options: { shots: { type: 'string' } } });
const work = mkdtempSync(path.join(os.tmpdir(), 'ludyn-stamp-export-'));
const shotsDir = path.resolve(root, options.shots ?? path.join(work, 'shots'));
const profile = path.join(work, 'profile');
const game = path.join(work, 'game');
const bin = path.join(work, 'bin');
const saveDir = path.join(work, 'saved');
for (const folder of [shotsDir, profile, game, bin, saveDir, path.join(work, 'local')]) mkdirSync(folder, { recursive: true });
writeFileSync(path.join(bin, 'claude.cmd'), ['@echo off', 'set "FAKECLI_PERSONA=claude"', `"${process.execPath}" "${path.join(root, 'tests', 'fixtures', 'fake-cli.mjs')}" %*`, ''].join(os.EOL));
writeFileSync(path.join(profile, 'settings.jsonc'), JSON.stringify({ 'cli.claudeCodePath': path.join(bin, 'claude.cmd'), 'language.interface': 'zh-TW' }));
const env = { ...process.env, LOCALAPPDATA: path.join(work, 'local'), LUDYN_TEST_SAVE_DIR: saveDir };
delete env.ELECTRON_RENDERER_URL;
let step = 0;
const passed = (text) => console.log(`  ok ${String(++step).padStart(2)}  ${text}`);
let exitCode = 0;
const app = await electron.launch({ executablePath: createRequire(import.meta.url)('electron'), args: [root, `--profile=${profile}`], env, timeout: 60_000 });
let win;
const $ = (id) => win.locator(`[data-testid="${id}"]`);
const shot = (name) => win.screenshot({ path: path.join(shotsDir, `${name}.png`) });
try {
  win = await app.firstWindow({ timeout: 30_000 });
  const live = () => win.locator('[data-testid="connection"][data-state="live"][data-ready="true"]').waitFor({ timeout: 30_000 });
  await live();
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setContentSize(1366, 768));
  const access = await win.evaluate(() => window.ludynShell.getApiAccess());
  const api = async (method, route, body) => {
    const response = await fetch(access.baseUrl + route, { method, headers: { Authorization: `Bearer ${access.token}`, 'Content-Type': 'application/json' }, body: body === undefined ? undefined : JSON.stringify(body) });
    const text = await response.text();
    if (!response.ok) throw new Error(`${method} ${route} -> ${response.status} ${text}`);
    return text ? JSON.parse(text) : null;
  };
  const project = await api('POST', '/projects', { folderPath: game });
  await api('PATCH', `/projects/${project.id}`, { name: '星塵小鎮' });
  const member = await api('POST', `/projects/${project.id}/members`, { roleId: 'engineer', cli: 'claude-code', name: '阿澈' });
  await api('POST', `/members/${member.id}/quests`, { title: '存檔系統', text: '做存檔。' });
  await api('POST', `/members/${member.id}/quests`, { title: '商店', text: '' });
  const stamps = (await api('GET', `/projects/${project.id}/stamps`)).items.length;
  await win.reload();
  await live();
  const card = win.locator('[data-testid="project"]', { hasText: '星塵小鎮' });
  await card.waitFor();

  // 1. The dialog: the question, how many stamps go with it,
  //    and the offer to export them.
  await card.locator('[data-testid="project-more"]').click();
  await card.locator('[data-testid="remove-project"]').click();
  await $('remove-project-dialog').waitFor();
  const words = await $('remove-project-dialog').innerText();
  assert.match(words, /要把「星塵小鎮」從 LUDYN 移除嗎？/);
  assert.match(words, /資料夾裡的檔案不會被刪除。/);
  const n = Number((await $('remove-project-stamps').innerText()).match(/（(\d+) 個章）/)?.[1]);
  assert.equal(n, stamps, 'the count is the project\'s stamps');
  assert.ok(n >= 2, 'at least one stamp per quest');
  assert.match(await $('remove-project-stamps').innerText(), /這個專案的足跡（\d+ 個章）會一起刪掉。[^]*先匯出足跡…/);
  await shot('01-remove-dialog');
  passed(`the delete confirmation: 這個專案的足跡（${n} 個章）會一起刪掉。 and 先匯出足跡…`);

  // 2. Export: one JSON file, a stamp per entry, the table's columns and the quest's title; then where it was
  //    saved.
  await $('export-stamps').click();
  await $('stamps-exported').waitFor();
  const file = path.join(saveDir, '星塵小鎮-stamps.json');
  assert.ok(existsSync(file));
  assert.equal(await $('stamps-exported').innerText(), `足跡已經匯出到 ${file}。`);
  const saved = JSON.parse(readFileSync(file, 'utf8'));
  assert.equal(saved.project, '星塵小鎮');
  assert.equal(saved.stamps.length, n);
  assert.deepEqual([...new Set(saved.stamps.map((stamp) => stamp.quest_title))].sort(), ['商店', '存檔系統']);
  assert.ok(saved.stamps.every((stamp) => 'sequence' in stamp && 'kind' in stamp && 'actor_name' in stamp && Array.isArray(stamp.files)));
  assert.equal(existsSync(path.join(game, '星塵小鎮-stamps.json')), false, 'not put in the project');
  // The picture goes into the repo: the account name in the path is masked on the page, after the check above.
  await $('stamps-exported').evaluate((element, user) => (element.textContent = element.textContent.split(user).join('<user>')), os.userInfo().username);
  await shot('02-exported');
  passed('先匯出足跡… writes one JSON file where the user chose (not in the project), a stamp per entry; 足跡已經匯出到 {path}。');

  // 3. Cancel keeps it; 移除 removes it.
  await $('remove-project-cancel').click();
  await $('remove-project-dialog').waitFor({ state: 'detached' });
  assert.equal(await card.count(), 1);
  // 移除 waits while the stamps are counted; a count that could not be read is said and removing is allowed.
  let release;
  const held = new Promise((resolve) => (release = resolve));
  await win.route('**/stamps', async (route) => {
    await held;
    await route.continue();
  });
  await card.locator('[data-testid="project-more"]').click();
  await card.locator('[data-testid="remove-project"]').click();
  await $('remove-project-dialog').waitFor();
  await new Promise((resolve) => setTimeout(resolve, 800));
  assert.equal(await $('remove-project-confirm').isDisabled(), true, '移除 waits for the count');
  release();
  await $('remove-project-stamps').waitFor();
  assert.equal(await $('remove-project-confirm').isDisabled(), false);
  await win.unroute('**/stamps');
  await $('remove-project-cancel').click();
  await $('remove-project-dialog').waitFor({ state: 'detached' });
  await win.route('**/stamps', (route) => route.fulfill({ status: 500, contentType: 'application/json', body: JSON.stringify({ code: 'internal', message: 'x' }) }));
  await card.locator('[data-testid="project-more"]').click();
  await card.locator('[data-testid="remove-project"]').click();
  await $('remove-project-dialog').locator('[role="alert"]').waitFor();
  assert.equal(await $('remove-project-confirm').isDisabled(), false, 'a count that failed does not hold removing');
  await win.unroute('**/stamps');
  await $('remove-project-cancel').click();
  await $('remove-project-dialog').waitFor({ state: 'detached' });
  passed('移除 stays off while the stamps are counted, and comes on once they are; when counting fails, the error is said and removing is allowed');
  await card.locator('[data-testid="project-more"]').click();
  await card.locator('[data-testid="remove-project"]').click();
  await $('remove-project-confirm').click();
  await card.waitFor({ state: 'detached', timeout: 10_000 });
  assert.ok(existsSync(file), 'the export stays');
  passed('取消 keeps the project; 移除 removes it, and the exported file stays');
} catch (error) {
  exitCode = 1;
  console.error(error);
  await win?.screenshot({ path: path.join(shotsDir, 'zz-failure.png') }).catch(() => undefined);
} finally {
  await app.close().catch(() => undefined);
}
console.log(exitCode === 0 ? `\n${step} checks passed. Pictures: ${shotsDir}` : `\n${step} checks passed before the failure (${shotsDir}).\nFAILED`);
process.exit(exitCode);
