// The sticker look in the real window: the parts the older smokes only pass by on their way. The dark look and what it
// follows, the projects' menu, the lesson writer without a source, the Quest Log's numbers and tickets, the settings in
// groups and frames, My Desk as a desk, and the office's gear. It also takes the pictures of the main pages in both
// languages, light and dark, at 1366.
//
//   node scripts/smoke-new-look.mjs [--shots <folder>]
//
// Only stand-in CLIs are started; nothing outside the temporary folder is written.

import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import os from 'node:os';
import path from 'node:path';
import { parseArgs } from 'node:util';
import { makePicture } from '../tests/fixtures/picture.mjs';
import { electron } from './lib/electron.mjs';
import { choose, openProjectMenu, openProjectsNow, projectInFront, toProject } from './lib/new-look.mjs';

const root = path.resolve(import.meta.dirname, '..');
const { values: options } = parseArgs({ options: { shots: { type: 'string' } } });
const shotsDir = path.resolve(root, options.shots ?? path.join(os.tmpdir(), 'ludyn-new-look-shots'));
const work = mkdtempSync(path.join(os.tmpdir(), 'ludyn-new-look-'));
const [profile, bin, castle, tower] = ['home', 'bin', 'castle-game', 'tower-demo'].map((name) => path.join(work, name));
for (const folder of [shotsDir, profile, bin, castle, tower, path.join(work, 'local')]) mkdirSync(folder, { recursive: true });
const picture = makePicture(castle);
for (const name of ['claude', 'codex']) writeFileSync(path.join(bin, `${name}.cmd`), ['@echo off', `set "FAKECLI_PERSONA=${name}"`, `"${process.execPath}" "${path.join(root, 'tests', 'fixtures', 'fake-cli.mjs')}" %*`, ''].join(os.EOL));
writeFileSync(path.join(profile, 'settings.jsonc'), JSON.stringify({ 'cli.claudeCodePath': path.join(bin, 'claude.cmd'), 'cli.codexPath': path.join(bin, 'codex.cmd'), 'language.interface': 'zh-TW', 'appearance.splash': false }));
const env = { ...process.env, LOCALAPPDATA: path.join(work, 'local') };
delete env.ELECTRON_RENDERER_URL;

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
async function until(read, accept, what, timeoutMs = 10_000) {
  const deadline = Date.now() + timeoutMs;
  let last;
  do {
    last = await read();
    if (accept(last)) return last;
    await sleep(80);
  } while (Date.now() < deadline);
  throw new Error(`Timed out waiting for ${what}. Last: ${JSON.stringify(last)?.slice(0, 400)}`);
}
let count = 0;
const passed = (text) => console.log(`  ok ${String(++count).padStart(2)}  ${text}`);
let exitCode = 0;
let page;
const app = await electron.launch({ executablePath: createRequire(import.meta.url)('electron'), args: [root, `--profile=${profile}`], env, timeout: 60_000, colorScheme: null }); // null: the window hears Windows, not Playwright
try {
  page = await app.firstWindow({ timeout: 30_000 });
  const $ = (id) => page.locator(`[data-testid="${id}"]`);
  const shot = async (name) => {
    await sleep(700);
    await page.screenshot({ path: path.join(shotsDir, `${name}.png`) });
  };
  await page.locator('[data-testid="connection"][data-state="live"][data-ready="true"]').waitFor({ timeout: 30_000 });
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setBounds({ x: 10, y: 10, width: 1366, height: 768 }));
  const access = await page.evaluate(() => window.ludynShell.getApiAccess());
  const api = async (method, route, body) => {
    const response = await fetch(access.baseUrl + route, { method, headers: { Authorization: `Bearer ${access.token}`, 'Content-Type': 'application/json' }, body: body === undefined ? undefined : JSON.stringify(body) });
    const text = await response.text();
    if (!response.ok) throw new Error(`${method} ${route} -> ${response.status} ${text}`);
    return text ? JSON.parse(text) : null;
  };
  const tool = async (member, name, body) => (await api('POST', `/members/${member.id}/tools/${name}`, body)).result;
  const setting = (key, value) => api('PATCH', '/settings?scope=global', { values: { [key]: value } });

  // ---- the scene: two projects, three members, quests in four places --------------------------------------------------
  const game = await api('POST', '/projects', { folderPath: castle });
  await api('PATCH', `/projects/${game.id}`, { name: '城堡遊戲' });
  const demo = await api('POST', '/projects', { folderPath: tower });
  await api('PATCH', `/projects/${demo.id}`, { name: '塔防 Demo' });
  for (const project of [game, demo]) await api('PATCH', `/projects/${project.id}`, { isOpen: true });
  for (const one of (await api('GET', `/projects/${game.id}/members`)).items) await api('DELETE', `/members/${one.id}`);
  const hire = (roleId, cli, name) => api('POST', `/projects/${game.id}/members`, { roleId, cli, name });
  const coder = await hire('engineer', 'codex', '程式');
  const planner = await hire('designer', 'claude-code', '企劃');
  const tester = await hire('tester', 'claude-code', '測試');
  for (const one of [coder, planner]) {
    await api('POST', `/members/${one.id}/sessions`, { mode: 'fresh' });
    await until(() => api('GET', `/members/${one.id}`), (member) => member.now?.running === true, `${one.name} running`, 20_000);
  }
  const giveQuest = async (member, title, text) => {
    await api('POST', `/members/${member.id}/quests`, { title, text });
    return (await api('GET', `/quests?projectId=${game.id}`)).items.find((quest) => quest.title === title).id;
  };
  const done = await giveQuest(coder, '存檔不要寫到一半就壞掉', '存檔改成先寫暫存檔，再換名字。');
  const asked = await giveQuest(planner, '決定主選單的音樂', '要 8-bit 還是管弦？');
  await giveQuest(coder, '跳躍手感', '落地前 0.1 秒也收得到跳躍鍵。');
  await sleep(1500);
  assert.equal((await tool(coder, 'hand_over', { quest_id: done, kind: 'done', files: [picture], note: '存檔做完了：先寫暫存檔，寫完才換名字。' })).result, 'on_boss_desk');
  assert.equal((await tool(planner, 'hand_over', { quest_id: asked, to: 'boss', kind: 'ask', note: '音效要 8-bit 還是管弦？' })).result, 'on_boss_desk');
  await api('POST', `/projects/${game.id}/lessons`, { claim: '存檔要在主執行緒外序列化', kind: 'pitfall', sources: [{ kind: 'user_said', ref: '外觀檢查' }] });
  const pile = await api('POST', `/projects/${game.id}/piles`, { name: '戰鬥' });
  for (const body of ['頭目二階段換招', '破防時慢動作 0.2 秒']) await api('POST', `/projects/${game.id}/scraps`, { pileId: pile.id, body });

  // The members and the quests came by the API: read afresh, as the other smokes do.
  await page.reload();
  await page.locator('[data-testid="connection"][data-state="live"][data-ready="true"]').waitFor({ timeout: 30_000 });

  // ---- 1. the projects' menu --------------------------------------------------------------------------------------------
  await toProject(page, '城堡遊戲');
  assert.equal(await projectInFront(page), '城堡遊戲');
  assert.deepEqual(await openProjectsNow(page), [{ name: '城堡遊戲', current: true }, { name: '塔防 Demo', current: false }]);
  await openProjectMenu(page);
  await $('project-menu-search').fill('塔防');
  assert.deepEqual(await page.locator('[data-testid="tab-project"] strong').allInnerTexts(), ['塔防 Demo'], 'the search narrows the list');
  await $('project-menu-search').fill('沒有的');
  assert.equal(await $('tab-project').count(), 0);
  await $('project-menu-search').fill('');
  await shot('zh-light-project-menu');
  await page.keyboard.press('Escape');
  await $('tab-project-menu-items').waitFor({ state: 'detached' });
  assert.equal(await page.evaluate(() => document.activeElement?.dataset.testid), 'tab-project-menu', 'Escape gives the keyboard back to the button');
  passed("the projects' menu: the one in front marked, the search, Escape back to the button");

  // ---- 2. My Desk as a desk -----------------------------------------------------------------------------------------------
  await $('open-desk').click();
  const desk = page.locator('[data-testid="desk-panel"][data-view="desk"]');
  await desk.waitFor();
  await page.locator('[data-testid="desk-at"]', { hasText: '2' }).waitFor();
  await page.locator('[data-testid="desk-glass"][data-ready="true"]').waitFor({ timeout: 30_000 });
  const front = () => page.evaluate(() => [...document.querySelectorAll('[data-testid="desk-panel"] [data-spot="front"]')].map((one) => one.dataset.item));
  const first = await until(front, (items) => items.length === 1, 'one paper in front');
  await shot('zh-light-desk');
  await $('desk-next').click();
  const second = await until(front, (items) => items.length === 1 && items[0] !== first[0], 'the next paper in front');
  await page.keyboard.press('ArrowLeft');
  await until(front, (items) => items[0] === first[0], '← turns back');
  assert.notEqual(second[0], first[0]);
  // Settled: the paper leaves, the next one comes to the front.
  const turnedIn = page.locator('[data-testid="desk-item"][data-kind="turned-in"]');
  while (!(await turnedIn.evaluate((one) => one.dataset.spot === 'front'))) await $('desk-next').click();
  await turnedIn.locator('[data-testid="desk-item-accept"]').first().click();
  await until(async () => ((one) => one.acceptedAt ?? one.quest?.acceptedAt)(await api('GET', `/quests/${done}`)), (at) => at !== null && at !== undefined, 'the quest accepted');
  await until(front, (items) => items.length === 1, 'the paper left is in front');
  passed('My Desk: one paper in front, turned with the buttons and ← →, accepted from there');
  await $('desk-view-list').click();
  await page.locator('[data-testid="desk-panel"][data-view="list"]').waitFor();
  await shot('zh-light-desk-list');
  await $('desk-view-desk').click();
  await desk.waitFor();
  await page.keyboard.press('Escape');
  await $('desk-panel').waitFor({ state: 'detached' });
  passed('My Desk: the list, the desk again, Escape leaves it');

  // ---- 3. the Quest Log -------------------------------------------------------------------------------------------------
  await $('open-quests').click();
  await $('quest-numbers').waitFor();
  const number = (kind) => page.locator(`[data-testid="quest-numbers"] [data-kind="${kind}"] b`).innerText().then(Number);
  assert.deepEqual([await number('desk'), await number('crew'), await number('drawer'), await number('accepted')], [1, 1, 0, 1]);
  const stub = (title) => page.locator('[data-testid="quest-row"]', { hasText: title }).locator('[data-testid="quest-go"]');
  assert.equal(await stub('決定主選單的音樂').innerText(), '去看');
  assert.equal(await stub('跳躍手感').innerText(), '看他做');
  assert.equal(await stub('存檔不要寫到一半就壞掉').count(), 0, 'a result has a stamp and no button');
  const labels = await page.locator('[data-testid="quest-log"] .stamp').evaluateAll((all) => all.map((one) => getComputedStyle(one).transform));
  assert.ok(labels.length > 0 && labels.every((transform) => transform !== 'none'), `the rubber-stamp labels keep their tilt: ${JSON.stringify(labels)}`);
  await shot('zh-light-quests');
  await stub('決定主選單的音樂').click();
  await $('desk-panel').waitFor();
  await $('desk-close').click();
  await $('open-quests').click();
  await stub('跳躍手感').click();
  await page.locator(`[data-testid="pane"][data-member="${coder.id}"]`).waitFor();
  passed('the Quest Log: the four numbers, one button a ticket (去看 to My Desk, 看他做 to the member), a stamp on a result');

  // ---- 4. the lesson writer, with no source ------------------------------------------------------------------------------
  await $('open-shelf').click();
  await $('shelf').waitFor();
  await shot('zh-light-shelf');
  await $('shelf-add-open').click();
  await $('shelf-add').waitFor();
  await $('shelf-add-claim').fill('刪除存檔前先備份');
  await page.locator('[data-testid="lesson-kind"][data-kind="pitfall"]').click();
  await $('lesson-match-commands').fill('rm、Remove-Item');
  assert.match(await $('lesson-preview').innerText(), /正要執行\s*rm\s*等一下：刪除存檔前先備份/);
  await shot('zh-light-writer');
  await $('shelf-add-send').click();
  const row = page.locator('[data-testid="lesson"]', { hasText: '刪除存檔前先備份' });
  await row.waitFor();
  const kept = await until(async () => (await api('GET', `/projects/${game.id}/shelf`)).items.find((one) => one.claim === '刪除存檔前先備份'), Boolean, 'the lesson kept');
  const whole = await api('GET', `/lessons/${kept.id}`);
  assert.deepEqual([whole.kind, whole.triggerMatch, whole.sources.map((one) => [one.kind, one.ref])], ['pitfall', { commands: ['rm', 'Remove-Item'], paths: [] }, [['user_said', '刪除存檔前先備份']]]);
  passed("the lesson writer: one sentence, its kind, when to say it; with no source given it is the user's own words");

  // ---- 5. the settings and the dark look ---------------------------------------------------------------------------------
  const theme = () => page.evaluate(() => document.documentElement.dataset.theme);
  const paper = () => page.evaluate(() => getComputedStyle(document.documentElement).getPropertyValue('--paper').trim());
  assert.equal(await theme(), 'light', 'light unless the user says otherwise');
  const lightPaper = await paper();
  await $('open-settings').click();
  await $('settings-page').waitFor();
  assert.deepEqual(await page.locator('.settings__group').evaluateAll((groups) => groups.map((one) => one.querySelectorAll('[data-testid^="settings-tab-"]').length)), [3, 7, 3, 2], 'the fifteen tabs in four groups');
  assert.equal(await $('settings-tab-phone').count(), 0, 'no phone in a LUDYN made without a mailbox');
  await shot('zh-light-settings');
  await $('settings-tab-appearance').click();
  const control = $('setting-control-appearance.theme');
  await choose(control, 'dark');
  await until(theme, (now) => now === 'dark', 'the dark look');
  assert.notEqual(await paper(), lightPaper, 'the colours change with it');
  await shot('zh-dark-settings');
  // As Windows: the window follows, also while it is open.
  await choose(control, 'system');
  for (const source of ['light', 'dark']) {
    await app.evaluate(({ nativeTheme }, value) => void (nativeTheme.themeSource = value), source);
    await until(theme, (now) => now === source, `with Windows ${source}`);
  }
  await app.evaluate(({ nativeTheme }) => void (nativeTheme.themeSource = 'system'));
  passed('the settings in four groups; light at first, dark when chosen, and as Windows while LUDYN is open');

  // ---- 6. the office's gear ------------------------------------------------------------------------------------------------
  await setting('appearance.theme', 'light');
  await until(theme, (now) => now === 'light', 'light again');
  await $('open-crew').click();
  await $('show-office').click();
  await page.locator('[data-testid="office"] canvas, [data-testid="office-view"] canvas, canvas').first().waitFor({ timeout: 30_000 });
  await $('office-gear').waitFor({ timeout: 30_000 });
  await $('office-gear').click();
  await $('office-set').waitFor();
  await $('office-time-night').click();
  assert.equal(await $('office-time-night').getAttribute('aria-pressed'), 'true');
  await shot('zh-light-office-night');
  await $('office-plain').click();
  assert.equal(await $('office-time-night').getAttribute('aria-pressed'), 'false', '恢復原樣');
  passed("the office's gear: night, and back to the original");

  // ---- 6b. the office's layout and walls (pin 21)
  // ------------------------------------------------------------------------
  const look = () => page.evaluate(() => JSON.parse(localStorage.getItem('ludyn.office-look') ?? '{}'));
  await $('office-page-layout').click();
  await $('office-size-medium').click();
  await $('office-plan-faces').click();
  await $('office-page-walls').click();
  await $('office-slot-back1').click();
  await $('office-show-clock').click();
  await until(look, (now) => now.size === 'medium' && now.plan === 'faces' && now.walls?.back1 === 'clock', 'the size, the plan and the board kept');
  await shot('zh-light-office-walls');
  await $('office-page-layout').click();
  await $('office-arrange').click();
  await $('office-bar').waitFor();
  assert.equal(await $('office-undo').isDisabled(), true, 'nothing to take back yet');
  await $('office-add').click();
  await $('office-add-plant').click();
  const added = await until(look, (now) => Array.isArray(now.pieces), 'a plant more');
  assert.equal(added.pieces.filter((one) => one.kind === 'desk').length, 6, 'six desks in the middle size');
  await shot('zh-light-office-arrange');
  await $('office-undo').click();
  await until(look, (now) => now.pieces === null, 'taken back');
  await $('office-add').click();
  await $('office-add-shelf').click();
  await until(look, (now) => now.pieces?.some((one) => one.kind === 'shelf'), 'a bookcase');
  await $('office-arranged').click();
  await $('office-bar').waitFor({ state: 'detached' });
  await page.reload();
  await $('office-gear').waitFor({ timeout: 30_000 }).catch(async () => { await $('open-crew').click(); await $('show-office').click(); await $('office-gear').waitFor({ timeout: 30_000 }); });
  const keptLook = await look();
  assert.ok(keptLook.size === 'medium' && keptLook.walls.back1 === 'clock' && keptLook.pieces.some((one) => one.kind === 'shelf'), 'the same after LUDYN\'s window is loaded again');
  passed('the office: another size and plan, a clock on the wall, a plant taken back, a bookcase kept');

  // ---- 7. the pictures: both languages, light and dark ---------------------------------------------------------------------
  const pages = [
    ['crew', async () => { await $('open-crew').click(); await $('show-roster').click(); }],
    ['desk', async () => { await $('open-desk').click(); await page.locator('[data-testid="desk-glass"][data-ready="true"]').waitFor({ timeout: 30_000 }); }],
    ['quests', () => $('open-quests').click()],
    ['bench', () => $('open-bench').click()],
    ['shelf', () => $('open-shelf').click()],
    ['settings', async () => { await $('open-settings').click(); await $('settings-tab-general').click(); }],
  ];
  for (const [code, language] of [['zh', 'zh-TW'], ['en', 'en']])
    for (const look of ['light', 'dark']) {
      await setting('language.interface', language);
      await setting('appearance.theme', look);
      await until(theme, (now) => now === look, look);
      for (const [name, open] of pages) {
        await open();
        await shot(`${code}-${look}-${name}`);
        assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth), true, `${code} ${look} ${name}: no sideways scroll`);
        if (name === 'shelf') assert.deepEqual(await page.evaluate(() => { const board = document.querySelector('.books'); return [board.scrollHeight <= board.clientHeight, [...board.querySelectorAll('.books__book')].filter((one) => one.scrollHeight > one.clientHeight + 1).length]; }), [true, 0], `${code} ${look}: every book whole, the board not scrolling`);
      }
    }
  passed(`pictures of ${pages.length} pages in two languages, light and dark, at 1366: no page scrolls sideways`);
  void tester;
  console.log(`smoke-new-look: ${count} passed (shots in ${shotsDir})`);
} catch (error) {
  exitCode = 1;
  await page?.screenshot({ path: path.join(shotsDir, 'failed.png') }).catch(() => undefined);
  console.error(error);
} finally {
  await app.close().catch(() => undefined);
}
process.exit(exitCode);
