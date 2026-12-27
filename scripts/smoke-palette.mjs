// The command palette, with the keyboard and the mouse: Ctrl+K and 找 open it, names are found (never contents), arrows
// and Enter go, Esc gives the keyboard back, and it is not taken in a terminal or a message box. The stand-in CLI only.
//   node scripts/smoke-palette.mjs [--shots <folder>]
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import os from 'node:os';
import path from 'node:path';
import { parseArgs } from 'node:util';
import { electron } from './lib/electron.mjs';
import { toProject } from './lib/new-look.mjs';

const root = path.resolve(import.meta.dirname, '..');
const { values: options } = parseArgs({ options: { shots: { type: 'string' } } });
const work = mkdtempSync(path.join(os.tmpdir(), 'ludyn-palette-'));
const shotsDir = path.resolve(root, options.shots ?? path.join(work, 'shots'));
const profile = path.join(work, 'profile');
const game = path.join(work, 'game');
const bin = path.join(work, 'bin');
for (const folder of [shotsDir, profile, game, bin, path.join(work, 'local')]) mkdirSync(folder, { recursive: true });
writeFileSync(path.join(bin, 'claude.cmd'), ['@echo off', 'set "FAKECLI_PERSONA=claude"', `"${process.execPath}" "${path.join(root, 'tests', 'fixtures', 'fake-cli.mjs')}" %*`, ''].join(os.EOL));
writeFileSync(path.join(profile, 'settings.jsonc'), JSON.stringify({ 'cli.claudeCodePath': path.join(bin, 'claude.cmd'), 'language.interface': 'zh-TW' }));
const env = { ...process.env, LOCALAPPDATA: path.join(work, 'local') };
delete env.ELECTRON_RENDERER_URL;
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
let step = 0;
const passed = (text) => console.log(`  ok ${String(++step).padStart(2)}  ${text}`);
let exitCode = 0;
const app = await electron.launch({ executablePath: createRequire(import.meta.url)('electron'), args: [root, `--profile=${profile}`], env, timeout: 60_000 });
let win;
const $ = (id) => win.locator(`[data-testid="${id}"]`);
const shot = (name) => win.screenshot({ path: path.join(shotsDir, `${name}.png`) });
const size = async (width, height) => {
  await app.evaluate(({ BrowserWindow }, [w, h]) => BrowserWindow.getAllWindows()[0].setContentSize(w, h), [width, height]);
  await sleep(400);
};
try {
  win = await app.firstWindow({ timeout: 30_000 });
  const live = () => win.locator('[data-testid="connection"][data-state="live"][data-ready="true"]').waitFor({ timeout: 30_000 });
  await live();
  const access = await win.evaluate(() => window.ludynShell.getApiAccess());
  const api = async (method, route, body) => {
    const response = await fetch(access.baseUrl + route, { method, headers: { Authorization: `Bearer ${access.token}`, 'Content-Type': 'application/json' }, body: body === undefined ? undefined : JSON.stringify(body) });
    const text = await response.text();
    if (!response.ok) throw new Error(`${method} ${route} -> ${response.status} ${text}`);
    return text ? JSON.parse(text) : null;
  };
  const project = await api('POST', '/projects', { folderPath: game });
  await api('PATCH', `/projects/${project.id}`, { name: '星塵小鎮', isOpen: true });
  await win.reload();
  await live();
  await size(1366, 768);
  await toProject(win);
  await $('pane').first().waitFor({ timeout: 20_000 });
  const member = (await api('GET', `/projects/${project.id}/members`)).items[0];
  await api('POST', `/members/${member.id}/sessions`, { mode: 'fresh' }).catch(() => undefined);
  await api('POST', `/members/${member.id}/quests`, { title: '升級要的星塵改成 150', text: '內文裡有暗號阿里巴巴' });
  const entries = () => win.locator('[data-testid="palette-entry"]').evaluateAll((all) => all.map((one) => [one.dataset.kind, one.querySelector('.palette__text').textContent, one.getAttribute('aria-selected')]));

  // 1. From a page: the key; names only.
  await $('open-quests').click();
  await $('quest-log').waitFor();
  await win.evaluate(() => document.activeElement.blur());
  await win.keyboard.press('Control+k');
  await $('palette').waitFor({ timeout: 5000 });
  assert.equal(await win.evaluate(() => document.activeElement?.dataset.testid), 'palette-box');
  const first = await entries();
  assert.ok(first.filter(([kind]) => kind !== 'action').length <= 8 && first.filter(([kind]) => kind === 'action').length <= 8);
  await $('palette-box').fill('星塵');
  assert.deepEqual(await entries(), [['quest', '升級要的星塵改成 150', 'true']]);
  await $('palette-box').fill('阿里巴巴');
  assert.deepEqual(await entries(), [], 'contents are not looked in');
  await $('palette-box').fill('企');
  await shot('01-palette');
  passed(`Ctrl+K on a page: ${first.length} places and actions; 「星塵」 finds the quest by its title, 「阿里巴巴」 (only in its text) finds nothing`);

  // 2. Arrows, Enter, Esc.
  await $('palette-box').fill('');
  await win.keyboard.press('ArrowDown');
  assert.equal((await entries()).findIndex((one) => one[2] === 'true'), 1);
  await win.keyboard.press('ArrowUp');
  await win.keyboard.press('ArrowUp');
  assert.equal((await entries()).findIndex((one) => one[2] === 'true'), 0, 'the first is the end of the way up');
  await $('palette-box').fill('書架');
  await win.keyboard.press('Enter');
  await $('palette').waitFor({ state: 'detached' });
  await $('shelf').or($('shelf-page')).or(win.locator('[data-testid="shelf-tab-lessons"]')).first().waitFor({ timeout: 10_000 });
  await $('open-palette').click();
  await $('palette').waitFor();
  await win.keyboard.press('Escape');
  await $('palette').waitFor({ state: 'detached' });
  assert.equal(await win.evaluate(() => document.activeElement?.dataset.testid), 'open-palette', 'the keyboard goes back');
  passed('arrows choose, Enter goes (書架), Esc closes and the keyboard goes back to 找');

  // 3. Going to a member, a quest; an action.
  await $('open-palette').click();
  await $('palette-box').fill(member.name);
  await win.locator('[data-testid="palette-entry"][data-kind="member"]').click();
  await win.locator(`[data-testid="pane"][data-member="${member.id}"]`).waitFor({ timeout: 10_000 });
  await $('open-palette').click();
  await $('palette-box').fill('升級');
  await win.keyboard.press('Enter');
  await win.locator('.questlog__detail').waitFor({ timeout: 10_000 });
  await $('open-palette').click();
  await $('palette-box').fill('請人');
  await win.keyboard.press('Enter');
  await win.locator('[role="dialog"]').waitFor({ timeout: 10_000 });
  await win.keyboard.press('Escape');
  passed('a member by the mouse, a quest opened, 請人進來');

  // 4. Not taken where the user writes to a member.
  await $('open-crew').click();
  await $('composer-box').first().click();
  await win.keyboard.press('Control+k');
  await sleep(300);
  assert.equal(await $('palette').count(), 0, 'not in a message box');
  await $('terminal-drawer-toggle').first().click();
  await win.locator('.xterm-helper-textarea').first().focus();
  await win.keyboard.press('Control+k');
  await sleep(300);
  assert.equal(await $('palette').count(), 0, 'not in a terminal');
  passed('in a message box and in a terminal Ctrl+K stays theirs');

  // Holding everything is only to hold: while it is on it is not in the list. Nothing found says so.
  await $('open-palette').click();
  await $('palette-box').fill('全場喊停');
  await win.keyboard.press('Enter');
  await win.locator('.holdall[data-on="true"]').waitFor({ timeout: 10_000 });
  await $('open-palette').click();
  await $('palette-box').fill('全場喊停');
  assert.equal(await $('palette-none').innerText(), '沒有符合的');
  await win.keyboard.press('Escape');
  await win.locator('.holdall').click();
  passed('全場喊停 from the list; once it is on, the list does not have it');

  // 5. Narrow.
  await size(860, 540);
  await $('open-palette').click();
  await $('palette').waitFor();
  assert.equal(await win.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth), true);
  const box = await win.locator('.palette').boundingBox();
  assert.ok(box.y >= 0 && box.y + box.height <= 540 && box.width <= 620, JSON.stringify(box));
  await shot('02-palette-860');
  await win.mouse.click(5, 530);
  await $('palette').waitFor({ state: 'detached' });
  passed('860x540: inside the window; a click outside closes it');

  // The top bar at every width, with projects enough to crowd it: it settles (it once went back and forth for ever at some).
  const crashed = [];
  win.on('pageerror', (error) => crashed.push(String(error).slice(0, 200)));
  for (const name of ['城堡遊戲', 'A rather long project name', '太空農場', '第四個專案']) {
    const folder = path.join(work, name);
    mkdirSync(folder, { recursive: true });
    const { id } = await api('POST', '/projects', { folderPath: folder });
    await api('PATCH', `/projects/${id}`, { isOpen: true });
  }
  await win.reload();
  await live();
  for (let width = 860; width <= 1500; width += 2) {
    await app.evaluate(({ BrowserWindow }, w) => BrowserWindow.getAllWindows()[0].setContentSize(w, 600), width);
    await sleep(25);
    if (crashed.length > 0 || (await $('masthead').count()) === 0) throw new Error(`the window ended at ${width}: ${crashed[0] ?? ''}`);
  }
  passed('the top bar settles at every width from 860 to 1500, with five projects open');
} catch (error) {
  exitCode = 1;
  console.error(error);
  await shot('zz-failure').catch(() => undefined);
} finally {
  await app.close().catch(() => undefined);
}
console.log(exitCode === 0 ? `\n${step} checks passed. Pictures: ${shotsDir}` : `\n${step} checks passed before the failure (${shotsDir}).\nFAILED`);
process.exit(exitCode);
