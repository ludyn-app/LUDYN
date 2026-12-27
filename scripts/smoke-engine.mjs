// The game engine's screens with the stand-in Unity: connecting and what is said before it, giving the tools to roles,
// the tag on the member's card, taking the editor back, My Desk's line for unsaved changes, and the labels beside the
// pictures. No real Unity and no real CLI is started.
//   node scripts/smoke-engine.mjs [--shots <folder>]
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import os from 'node:os';
import path from 'node:path';
import { parseArgs } from 'node:util';
import { pngBytes } from '../tests/fixtures/picture.mjs';
import { electron } from './lib/electron.mjs';
import { pressDesk, setScope } from './lib/new-look.mjs';
import { skipOnFormalBuild } from './lib/build-kind.mjs';

skipOnFormalBuild('smoke-engine', 'the test entries: LUDYN_TEST_TOOLS');

const root = path.resolve(import.meta.dirname, '..');
const { values: options } = parseArgs({ options: { shots: { type: 'string' } } });
const work = mkdtempSync(path.join(os.tmpdir(), 'ludyn-engine-'));
const shotsDir = path.resolve(root, options.shots ?? path.join(work, 'shots'));
const profile = path.join(work, 'profile');
const game = path.join(work, 'game');
for (const folder of [shotsDir, profile, path.join(game, 'ProjectSettings'), path.join(game, 'Packages'), path.join(work, 'local')]) mkdirSync(folder, { recursive: true });
// The CLIs are stand-ins too: a member is never started here, but LUDYN looks for them on its own.
const bin = path.join(work, 'bin');
mkdirSync(bin);
const fakeCli = path.join(root, 'tests', 'fixtures', 'fake-cli.mjs');
for (const persona of ['claude', 'codex', 'agy']) writeFileSync(path.join(bin, `${persona}.cmd`), ['@echo off', `set "FAKECLI_PERSONA=${persona}"`, `"${process.execPath}" "${fakeCli}" %*`, ''].join('\r\n'));
writeFileSync(path.join(profile, 'settings.jsonc'), JSON.stringify({ 'language.interface': 'zh-TW', 'cli.claudeCodePath': path.join(bin, 'claude.cmd'), 'cli.codexPath': path.join(bin, 'codex.cmd'), 'cli.antigravityPath': path.join(bin, 'agy.cmd') }));
writeFileSync(path.join(game, 'ProjectSettings', 'ProjectVersion.txt'), 'm_EditorVersion: 6000.3.24f1\n');
const manifest = (dependencies) => writeFileSync(path.join(game, 'Packages', 'manifest.json'), JSON.stringify({ dependencies }));
manifest({});
const stateFile = path.join(work, 'unity.json');
const unity = (change) => {
  let now = {};
  try {
    now = JSON.parse(readFileSync(stateFile, 'utf8'));
  } catch {
    // Nothing yet: the stand-in's own beginning.
  }
  writeFileSync(stateFile, JSON.stringify({ ...now, ...change }));
};
const env = {
  ...process.env,
  LOCALAPPDATA: path.join(work, 'local'),
  LUDYN_TEST_TOOLS: '1',
  LUDYN_UNITY_FIXTURE: JSON.stringify({ command: process.execPath, prefix: [path.join(root, 'tests', 'fixtures', 'fake-unity-mcp.mjs'), '--state', stateFile] }),
};
delete env.ELECTRON_RENDERER_URL;

let step = 0;
const passed = (text) => console.log(`  ok ${String(++step).padStart(2)}  ${text}`);
let exitCode = 0;
const app = await electron.launch({ executablePath: createRequire(import.meta.url)('electron'), args: [root, `--profile=${profile}`], env, timeout: 60_000 });
let win;
const $ = (id) => win.locator(`[data-testid="${id}"]`);
const shot = async (name, locator) => (locator ?? win).screenshot({ path: path.join(shotsDir, `${name}.png`) });
const stateIs = (state) => win.locator(`[data-testid="engine-panel"][data-state="${state}"]`).waitFor({ timeout: 20_000 });
try {
  win = await app.firstWindow({ timeout: 30_000 });
  const live = () => win.locator('[data-testid="connection"][data-state="live"][data-ready="true"]').waitFor({ timeout: 30_000 });
  await live();
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setContentSize(1366, 900));
  const access = await win.evaluate(() => window.ludynShell.getApiAccess());
  const api = async (method, route, body) => {
    const response = await fetch(access.baseUrl + route, { method, headers: { Authorization: `Bearer ${access.token}`, 'Content-Type': 'application/json' }, body: body === undefined ? undefined : JSON.stringify(body) });
    const text = await response.text();
    if (!response.ok) throw new Error(`${method} ${route} -> ${response.status} ${text}`);
    return text ? JSON.parse(text) : null;
  };
  const tool = async (memberId, name, args = {}) => (await api('POST', `/members/${memberId}/tools/${name}`, args)).result;
  const project = await api('POST', '/projects', { folderPath: game });
  await api('PATCH', `/projects/${project.id}`, { name: '方塊遊戲', isOpen: true });
  const mist = (await api('POST', `/projects/${project.id}/members`, { roleId: 'engineer', cli: 'claude-code', name: '霧荊' })).id;
  const reed = (await api('POST', `/projects/${project.id}/members`, { roleId: 'tech-artist', cli: 'claude-code', name: '蘆葦' })).id;
  await win.reload();
  await live();
  const toPanel = async () => {
    await $('open-settings').click();
    await $('settings-tab-general').click();
    await setScope(win, `project:${project.id}`);
    await $('engine-panel').waitFor();
    await $('engine-panel').scrollIntoViewIfNeeded();
  };

  await toPanel();
  await stateIs('no_package');
  assert.match(await $('engine-install-command').innerText(), /unity pipeline install --project-path/);
  assert.equal(await $('engine-connect').isDisabled(), true);
  await shot('01-no-package', $('engine-panel'));
  passed('without the package: what to run, and nothing to connect yet');

  manifest({ 'com.unity.pipeline': '1.0.1' });
  await win.reload();
  await live();
  await toPanel();
  await stateIs('not_connected');
  assert.match(await $('engine-before').innerText(), /擋不住程式碼裡寫的事/);
  assert.match(await $('engine-command').innerText(), /mcp --project-path/);
  await shot('02-before-connecting', $('engine-panel'));
  await $('engine-connect').click();
  await stateIs('ready');
  await $('engine-roles-none').waitFor();
  assert.deepEqual((await api('GET', `/projects/${project.id}/engine`)).roles, [], 'nobody has it until the user says so');
  const ticked = await win.locator('[data-testid="engine-role"]').evaluateAll((boxes) => boxes.filter((box) => box.checked).map((box) => box.dataset.role));
  assert.deepEqual(ticked.sort(), ['engineer', 'tech-artist']);
  await shot('03-connected', $('engine-panel'));
  await $('engine-roles-give').click();
  await $('engine-roles-none').waitFor({ state: 'detached' });
  assert.deepEqual((await api('GET', `/projects/${project.id}/engine`)).roles.sort(), ['engineer', 'tech-artist']);
  passed('connected after the three points; the roles are given only on the button');

  const quest = (await tool(mist, 'quest_open', { title: '會動的方塊' })).quest_id;
  assert.equal((await tool(mist, 'engine_take')).result, 'yours');
  await $('engine-holder').waitFor();
  assert.match(await $('engine-holder').innerText(), /霧荊正在動你的 Unity/);
  await shot('04-holder', $('engine-panel'));
  await win.reload();
  await live();
  const tag = win.locator(`[data-testid="lineup"] [data-member="${mist}"] [data-testid="member-engine"]`);
  await tag.waitFor();
  assert.equal(await win.locator(`[data-testid="lineup"] [data-member="${reed}"] [data-testid="member-engine"]`).count(), 0);
  await shot('05-card');
  passed("the card of the member who has the editor says so, nobody else's");

  const code = (await api('GET', `/own-tools/${(await api('GET', `/projects/${project.id}/engine`)).serverId}`)).code;
  await tool(mist, `own_${code}_gameobject_create`, { name: 'Cube' });
  await tool(mist, `own_${code}_scene_save`);
  await tool(mist, `own_${code}_editor_playmode_start`);
  const picture = await tool(mist, 'engine_shot');
  assert.equal(picture.result, 'kept', picture.reason);
  await tool(mist, `own_${code}_editor_playmode_stop`);
  writeFileSync(path.join(game, 'mine.png'), pngBytes(80, 64));
  const turnedIn = await tool(mist, 'hand_over', { quest_id: quest, kind: 'done', files: [...picture.files, 'mine.png'], note: '方塊會左右移動了。', learned: '沒有' });
  assert.equal(turnedIn.result, 'on_boss_desk', JSON.stringify(turnedIn));
  await tag.waitFor({ state: 'detached' });
  if ((await $('desk-panel').count()) === 0) await pressDesk(win);
  await $('desk-panel').waitFor();
  const origins = win.locator('[data-testid="desk-panel"] [data-testid="picture-origin"]');
  await origins.nth(2).waitFor();
  assert.deepEqual(await origins.evaluateAll((all) => all.map((one) => one.dataset.by)), ['ludyn', 'ludyn', 'member']);
  assert.match(await origins.first().innerText(), /LUDYN 截的．執行中．第 \d+ → \d+ 格[^]*不代表畫面是對的/);
  assert.equal(await origins.nth(2).innerText(), '隊員附的');
  const listed = win.locator('[data-testid="desk-panel"] [data-testid="handed-files"] li');
  assert.deepEqual((await listed.allInnerTexts()).map((one) => one.trim()), ['LUDYN 截圖 1', 'LUDYN 截圖 2', 'mine.png'], 'LUDYN\'s own pictures by name, not by their path');
  assert.equal(await listed.first().locator('span').getAttribute('title'), picture.files[0], 'the path is there on hover');
  await shot('06-pictures', $('desk-panel'));
  passed("turned in: LUDYN's own pictures and the member's are told apart");

  await tool(reed, 'quest_open', { title: '換材質' });
  unity({ scenes: [{ name: 'Main', path: 'Assets/Scenes/Main.unity', isLoaded: true, isDirty: true, isActive: true, rootCount: 2 }] });
  assert.equal((await tool(reed, 'engine_take')).result, 'refused');
  const line = win.locator('[data-testid="desk-engine"][data-why="unsaved"]');
  await line.waitFor();
  assert.match(await line.innerText(), /蘆葦在等，請到 Unity 存檔或放棄/);
  await shot('07-desk-unsaved', $('desk-panel'));
  passed('unsaved changes of the user: one line on My Desk');

  unity({ scenes: [{ name: 'Main', path: 'Assets/Scenes/Main.unity', isLoaded: true, isDirty: false, isActive: true, rootCount: 2 }] });
  assert.equal((await tool(reed, 'engine_take')).result, 'yours');
  await line.waitFor({ state: 'detached' });
  await toPanel();
  await $('engine-take-back').click();
  // Nothing is lost by this one: the keyboard starts on the yes, and Enter is enough.
  await $('ask').waitFor();
  assert.equal(await win.evaluate(() => document.activeElement?.getAttribute('data-ask')), 'yes');
  await shot('ask-take-back-light');
  await api('PATCH', '/settings', { values: { 'appearance.theme': 'dark' } });
  await shot('ask-take-back-dark');
  await api('PATCH', '/settings', { values: { 'appearance.theme': 'light', 'language.interface': 'en' } });
  await win.waitForTimeout(600);
  await $('ask-no').click();
  await $('engine-take-back').click();
  await $('ask').waitFor();
  await win.waitForTimeout(400);
  await shot('ask-take-back-english');
  await $('ask-no').click();
  await $('engine-disconnect').click();
  await win.waitForTimeout(400);
  await shot('ask-disconnect-english');
  assert.equal(await win.evaluate(() => document.activeElement?.getAttribute('data-ask')), 'no', 'this one takes something away');
  await win.keyboard.press('Escape');
  await api('PATCH', '/settings', { values: { 'language.interface': 'zh-TW' } });
  await $('engine-take-back').click();
  await $('ask').waitFor();
  await win.keyboard.press('Enter');
  await $('engine-holder').waitFor({ state: 'detached' });
  assert.equal((await api('GET', `/projects/${project.id}/engine`)).holder, null);
  passed('the user takes the editor back');

  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setContentSize(1024, 700));
  const wide = await $('engine-panel').evaluate((panel) => panel.scrollWidth - panel.clientWidth);
  assert.ok(wide <= 1, `the panel does not run out of its box in a narrow window (${wide}px)`);
  await shot('08-narrow');
  await win.evaluate(() => undefined);
  await api('PATCH', '/settings?scope=global', { values: { 'language.interface': 'en' } });
  await win.locator('[data-testid="engine-panel"] h3', { hasText: 'Game engine' }).waitFor();
  await shot('09-english', $('engine-panel'));
  passed('a narrow window, and English');
} catch (error) {
  exitCode = 1;
  console.error(error);
  await win?.screenshot({ path: path.join(shotsDir, 'failed.png') }).catch(() => undefined);
} finally {
  await app.close().catch(() => undefined);
  console.log(`Pictures: ${shotsDir}`);
}
process.exit(exitCode);
