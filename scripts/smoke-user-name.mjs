// What members call the user, in the real window: settings › 一般 has the field, the default stands in it, a name that will
// not do is said to be not saved, and a new name is in what a member is started with and in what the window shows of
// LUDYN's words. The pages that used to say 老闆 say 你.
//
//   node scripts/smoke-user-name.mjs [--shots <folder>]
//
// The CLI is a stand-in that LUDYN really starts.

import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import os from 'node:os';
import path from 'node:path';
import { parseArgs } from 'node:util';
import { electron } from './lib/electron.mjs';

const root = path.resolve(import.meta.dirname, '..');
const { values: options } = parseArgs({ options: { shots: { type: 'string' } } });
const shotsDir = path.resolve(root, options.shots ?? path.join(os.tmpdir(), 'ludyn-user-name'));
mkdirSync(shotsDir, { recursive: true });
rmSync(path.join(shotsDir, 'zz-failure.png'), { force: true });
const work = mkdtempSync(path.join(os.tmpdir(), 'ludyn-user-name-'));
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
let step = 0;
const passed = (text) => console.log(`  ok ${String(++step).padStart(2)}  ${text}`);
const folder = path.join(work, '城堡遊戲');
mkdirSync(folder);
const profile = path.join(work, 'profile');
mkdirSync(profile);
const bin = path.join(work, 'bin');
mkdirSync(bin);
const started = path.join(work, 'started');
writeFileSync(path.join(bin, 'claude.cmd'), ['@echo off', 'set "FAKECLI_PERSONA=claude"', `set "FAKECLI_RECORD=${started}"`, `"${process.execPath}" "${path.join(root, 'tests', 'fixtures', 'fake-cli.mjs')}" %*`, ''].join('\r\n'));
writeFileSync(path.join(profile, 'settings.jsonc'), JSON.stringify({ 'language.interface': 'zh-TW', 'appearance.splash': false, 'cli.claudeCodePath': path.join(bin, 'claude.cmd') }, null, 2));

let app;
let page;
let access;
const $ = (testId, within = page) => within.locator(`[data-testid="${testId}"]`);
async function api(method, route, body) {
  const response = await fetch(access.baseUrl + route, { method, headers: { Authorization: `Bearer ${access.token}`, ...(body === undefined ? {} : { 'Content-Type': 'application/json' }) }, body: body === undefined ? undefined : JSON.stringify(body) });
  const text = await response.text();
  if (!response.ok) throw new Error(`${method} ${route} -> ${response.status} ${text}`);
  return text ? JSON.parse(text) : undefined;
}
const until = async (read, what, ms = 15_000) => {
  for (const end = Date.now() + ms; ; await sleep(80)) {
    const got = await read();
    if (got) return got;
    if (Date.now() > end) throw new Error(`timed out: ${what}`);
  }
};
const shot = async (name) => {
  await sleep(400);
  await page.screenshot({ path: path.join(shotsDir, `${name}.png`) });
};
const saved = async () => (await api('GET', '/settings?scope=global')).items.find((one) => one.key === 'general.userName').value;

let exitCode = 0;
try {
  const env = { ...process.env, LOCALAPPDATA: path.join(work, 'localappdata') };
  delete env.ELECTRON_RENDERER_URL;
  // As the user has it: the play window put away. It is shown only for its own page, at the end.
  const start = async (more = {}) => {
  app = await electron.launch({ ...more, executablePath: createRequire(import.meta.url)('electron'), args: [root, `--profile=${profile}`], env, timeout: 60_000 });
  page = await app.firstWindow({ timeout: 30_000 });
  };
  await start();
  const live = () => page.locator('[data-testid="connection"][data-state="live"][data-ready="true"]').waitFor({ timeout: 20_000 });
  await live();
  await app.evaluate(({ BrowserWindow }) => (BrowserWindow.getAllWindows()[0].setPosition(20, 10), BrowserWindow.getAllWindows()[0].setContentSize(1366, 768)));
  access = await page.evaluate(() => window.ludynShell.getApiAccess());
  const projectId = (await api('POST', '/projects', { folderPath: folder })).id;
  const member = (await api('POST', `/projects/${projectId}/members`, { roleId: 'producer', cli: 'claude-code', name: '朔真' })).id;
  await api('PATCH', `/projects/${projectId}`, { isOpen: true });
  await api('PATCH', '/workspace', { activeProjectId: projectId });
  await page.reload();
  await live();

  // 1. The field, first on the page, with the default standing in it; light, dark, English.
  const row = page.locator('[data-testid="setting"][data-key="general.userName"]');
  const field = row.locator('input');
  await $('open-settings').click();
  await row.waitFor();
  assert.equal(await page.locator('[data-testid="setting"]').first().getAttribute('data-key'), 'general.userName');
  assert.match(await row.innerText(), /怎麼稱呼你[\s\S]*隊員對你說話、提到你的時候用這個名字/);
  assert.deepEqual([await field.inputValue(), await field.getAttribute('placeholder')], ['', '使用者']);
  await shot('01-settings-light');
  await api('PATCH', '/settings', { values: { 'appearance.theme': 'dark' } });
  await shot('02-settings-dark');
  await api('PATCH', '/settings', { values: { 'appearance.theme': 'light', 'language.interface': 'en' } });
  await until(async () => (await field.getAttribute('placeholder')) === 'the user', 'the English default');
  await shot('03-settings-english');
  await api('PATCH', '/settings', { values: { 'language.interface': 'zh-TW' } });
  await until(async () => (await field.getAttribute('placeholder')) === '使用者', 'back in Chinese');
  passed('settings › 一般 begins with 怎麼稱呼你; the default is 使用者, in English "the user"');

  // 2. What will not do is said and not kept.
  for (const wrong of ['`小明`', '<小明>', '{小明}', '一二三四五六七八九十一二三四五六七八九十一']) {
    await field.fill(wrong);
    await field.press('Enter');
    await row.getByText('還沒存。最多 20 個字，不能有換行、反引號、角括號和大括號。').waitFor({ timeout: 5000 });
    assert.equal(await saved(), '', wrong);
  }
  await shot('04-not-saved');
  await field.fill('  小明 ');
  await field.press('Enter');
  await until(async () => (await saved()) === '小明', 'the name is kept without the spaces round it');
  passed('a name with backquotes, brackets or 21 characters is said to be not saved; 小明 is kept');

  // 3. A member is started with it, and told with it; nothing says 老闆, no mark is left.
  await api('POST', `/members/${member}/sessions`, { mode: 'fresh' });
  const record = await until(() => readdirSync(work).filter((name) => name.startsWith('started.') && name.endsWith('.json')).map((name) => JSON.parse(readFileSync(path.join(work, name), 'utf8')))[0], 'the stand-in to start');
  const instructions = readFileSync(record.args[record.args.indexOf('--append-system-prompt-file') + 1], 'utf8');
  assert.ok(instructions.includes('小明同時帶好幾位隊員'), instructions.slice(0, 200));
  assert.ok(!/老闆|⟦/.test(instructions));
  await $('open-crew').click();
  await $('member-select').filter({ hasText: '朔真' }).first().click();
  const terminal = async () => {
    if (!(await page.locator('.xterm').first().isVisible().catch(() => false))) await $('terminal-drawer-toggle').first().click();
    return (await page.locator('.xterm-accessibility-tree, .xterm-rows').first().innerText()).replaceAll('\u00a0', ' ');
  };
  const quest = (await api('POST', `/members/${member}/quests`, { title: '寫總結', text: '寫一份' })).id;
  await until(async () => (await terminal()).includes('寫總結'), 'the quest went in', 25_000);
  await api('POST', `/quests/${quest}/drop`, {});
  await until(async () => (await terminal()).replace(/\s+/g, '').includes('小明決定這件不做了'), 'told with the name', 30_000);
  assert.ok(!/老闆|⟦/.test(await terminal()));
  await shot('05-told-with-the-name');
  passed("the member's instructions and LUDYN's message in its terminal say 小明");

  assert.ok(!/\bboss\b/i.test(await terminal()), 'nor boss, in the line a quest begins with');
  assert.equal(await $('open-play').count(), 0, 'the play window is put away');
  await api('DELETE', `/sessions/${(await api('GET', `/members/${member}`)).session.id}`);
  await app.close();
  await start({ playShown: true });
  await live();
  access = await page.evaluate(() => window.ludynShell.getApiAccess());

  // 4. The window: 你 where it said 老闆, and no mark on any main page.
  await $('open-play').click();
  await $('play-empty-open-boss').waitFor();
  assert.match(await $('play-page').innerText(), /你的分頁用你自己的登入/);
  await shot('06-play-page');
  await $('play-empty-open-boss').click();
  await page.locator('[data-testid="play-tab"] .play__id[data-k="boss"]').waitFor({ timeout: 5000 });
  await shot('07-your-own-tab');
  for (const id of ['open-crew', 'open-progress', 'open-bench', 'open-planning', 'open-shelf', 'open-team-board', 'open-git', 'open-run-sheet', 'open-play', 'open-quests', 'open-desk', 'open-settings']) {
    await $(id).first().click();
    await sleep(700);
    const words = await page.locator('body').innerText();
    assert.ok(!/老闆|⟦/.test(words), `${id}: ${/.{0,30}(?:老闆|⟦).{0,20}/.exec(words)?.[0]}`);
  }
  await $('open-crew').click();
  await $('invite').first().click();
  await $('cast').waitFor();
  const cast = await $('cast').innerText();
  assert.ok(!/老闆|⟦/.test(cast), 'the cast screen');
  assert.ok(cast.includes('小明'), 'a role described in the window has the name');
  await shot('08-cast');
  passed('no page says 老闆 and none shows a mark; the play page says 你的分頁; a role speaks of 小明');
} catch (error) {
  exitCode = 1;
  console.error(error);
  await page?.screenshot({ path: path.join(shotsDir, 'zz-failure.png'), timeout: 5000 }).catch(() => {});
} finally {
  await app?.close().catch(() => {});
  rmSync(work, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
}
console.log(exitCode === 0 ? `user name: ${step} steps ok; pictures in ${shotsDir}` : 'user name: FAILED');
process.exit(exitCode);
