// Resizable and collapsible panels, batch 1. Measured by keyboard, not by mouse coordinates, except one drag to see
// the label:
//   - the defaults: the crew column 240, store prep's list 380, the Shelf's lesson panel 440;
//   - → adds 16, Shift+→ 64 (focus stays on the splitter); a drag shows "{name} {n}px";
//   - restart: the widths are kept (LUDYN's own settings, one record with a version, per page);
//   - 860x540 and back to 1366x768: the wishes come back; the automatic steps never write the record;
//   - a double click: back to the default, and the wish is gone from the record;
//   - Enter on the crew column's splitter folds it to the 44px strip (focus on »), » brings it back (focus on «);
//     the strip has the faces and one red dot for a member who needs you; folded is kept across a restart;
//   - each page its own: the crew column's width asked for on 企劃室 is not the one on 隊員;
//   - the Shelf and its lesson panel: at 1024 they take turns (nothing squeezed or covered); at 1366 side by side, the
//     panel widening from its left edge;
//   - batch 2: each page's panel (settings, My Desk, Bench piles, 一口氣說, run sheet, quest log, wiki, Git) drawn at its
//     default, +16 with the key in the way it grows, back to the default with a double click;
//   - reduced motion: no width transition (LUDYN's 動態 off, or Windows' reduced motion), 160 ms otherwise.
//
//   node scripts/smoke-panels.mjs --shots <folder>
//
// Stand-in CLIs only (one stand-in is started, for the red dot). Works on the formal and the development build.

import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import os from 'node:os';
import path from 'node:path';
import { parseArgs } from 'node:util';
import { electron } from './lib/electron.mjs';
import { checkPanel } from './lib/panel-check.mjs';
import { pressDesk } from './lib/new-look.mjs';

const root = path.resolve(import.meta.dirname, '..');
const { values: options } = parseArgs({ options: { shots: { type: 'string' } } });
const shotsDir = path.resolve(root, options.shots ?? path.join(os.tmpdir(), 'ludyn-panels'));
mkdirSync(shotsDir, { recursive: true });
rmSync(path.join(shotsDir, 'zz-failure.png'), { force: true });
const work = mkdtempSync(path.join(os.tmpdir(), 'ludyn-panels-'));
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
let step = 0;
const passed = (text) => console.log(`  ok ${String(++step).padStart(2)}  ${text}`);
const measures = {};

const project = path.join(work, '星塵小鎮');
mkdirSync(project, { recursive: true });
const profile = path.join(work, 'profile');
mkdirSync(profile, { recursive: true });
const fakeCli = path.join(root, 'tests', 'fixtures', 'fake-cli.mjs');
const bin = path.join(work, 'bin');
mkdirSync(bin);
for (const [file, persona] of [['claude', 'claude'], ['codex', 'codex'], ['agy', 'agy']]) writeFileSync(path.join(bin, `${file}.cmd`), ['@echo off', `set "FAKECLI_PERSONA=${persona}"`, `"${process.execPath}" "${fakeCli}" %*`, ''].join('\r\n'));
writeFileSync(path.join(profile, 'settings.jsonc'), JSON.stringify({ 'cli.claudeCodePath': path.join(bin, 'claude.cmd'), 'cli.codexPath': path.join(bin, 'codex.cmd'), 'cli.antigravityPath': path.join(bin, 'agy.cmd') }, null, 2));

let app;
let win;
let access;
async function api(method, route, body) {
  const response = await fetch(access.baseUrl + route, { method, headers: { Authorization: `Bearer ${access.token}`, ...(body === undefined ? {} : { 'Content-Type': 'application/json' }) }, body: body === undefined ? undefined : JSON.stringify(body) });
  const text = await response.text();
  return { status: response.status, body: text ? JSON.parse(text) : undefined };
}
const $ = (testId) => win.locator(`[data-testid="${testId}"]`);
const shot = async (name) => {
  const user = os.userInfo().username;
  await win.evaluate((user) => {
    const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
    for (let node = walker.nextNode(); node; node = walker.nextNode()) if (node.nodeValue.includes(user)) node.nodeValue = node.nodeValue.split(user).join('<user>');
  }, user);
  await win.screenshot({ path: path.join(shotsDir, `${name}.png`) });
};
const size = (width, height) => app.evaluate(({ BrowserWindow }, [w, h]) => BrowserWindow.getAllWindows()[0].setContentSize(w, h), [width, height]);
const live = () => win.locator('[data-testid="connection"][data-state="live"][data-ready="true"]').waitFor({ timeout: 20_000 });
const splitter = (panel) => win.locator(`[data-testid="splitter"][data-panel="${panel}"] [data-testid="splitter-hit"]`);
const crewWidth = () => win.evaluate(() => Math.round(document.querySelector('[data-testid="crew-frame"]')?.getBoundingClientRect().width ?? -1));
const listWidth = () => win.evaluate(() => Math.round(document.querySelector('[data-testid="store-list"]')?.getBoundingClientRect().width ?? -1));
const record = async () => {
  const entry = (await api('GET', '/settings?scope=global')).body.items.find((one) => one.key === 'layout.panelWidths');
  return entry?.value ? JSON.parse(entry.value) : null;
};
const settled = async (check, what) => {
  for (let i = 0; i < 40; i += 1) {
    if (await check()) return;
    await sleep(100);
  }
  throw new Error(`waited for ${what}`);
};
const closeNotice = async () => {
  if ((await $('notice').count()) > 0) await $('notice').locator('.button--quiet').click();
};

async function launch() {
  const env = { ...process.env, LOCALAPPDATA: path.join(work, 'localappdata') };
  for (const name of Object.keys(env)) if (name.toUpperCase() === 'PATH') env.PATH = `${bin};${env[name]}`;
  for (const name of Object.keys(env)) if (name.toUpperCase() === 'PATH' && name !== 'PATH') delete env[name];
  delete env.ELECTRON_RENDERER_URL;
  app = await electron.launch({ executablePath: createRequire(import.meta.url)('electron'), args: [root, `--profile=${profile}`], env, timeout: 60_000 });
  win = await app.firstWindow({ timeout: 30_000 });
  await live();
  await win.evaluate(() => document.fonts.ready);
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setPosition(20, 10));
  await size(1366, 768);
  access = await win.evaluate(() => window.ludynShell.getApiAccess());
  await sleep(500);
  await closeNotice();
}
const openStore = async () => {
  await $('open-planning').click();
  await $('planning-tab-store').click();
  await $('store-page').waitFor({ timeout: 10_000 });
};

let exitCode = 0;
try {
  await launch();
  const projectId = (await api('POST', '/projects', { folderPath: project })).body.id;
  await api('PATCH', `/projects/${projectId}`, { isOpen: true });
  await api('PATCH', '/workspace', { activeProjectId: projectId });
  await win.reload();
  await live();
  await closeNotice();
  const members = (await api('GET', `/projects/${projectId}/members`)).body.items ?? [];
  if (members.length === 0) await api('POST', `/projects/${projectId}/members`, { roleId: 'artist', cli: 'claude-code', name: '美術' });

  // 1. The defaults.
  await openStore();
  measures.defaults = { crew: await crewWidth(), list: await listWidth() };
  assert.deepEqual(measures.defaults, { crew: 240, list: 380 });
  assert.equal(await record(), null, 'nothing written by opening pages');
  passed('defaults at 1366: the crew column 240, store prep\'s list 380; nothing in the record');

  // 2. The keyboard: → 16, Shift+→ 64; focus stays; the label shows the width.
  await splitter('crew').focus();
  await win.keyboard.press('ArrowRight');
  await settled(async () => (await crewWidth()) === 256, 'crew 256');
  await win.keyboard.press('Shift+ArrowRight');
  await settled(async () => (await crewWidth()) === 320, 'crew 320');
  assert.equal(await win.evaluate(() => document.activeElement?.dataset.testid), 'splitter-hit', 'focus stays on the splitter');
  assert.equal(await win.locator('[data-testid="splitter"][data-panel="crew"] [data-testid="splitter-tip"]').innerText(), '隊員欄 320px');
  assert.equal(await splitter('crew').getAttribute('aria-valuenow'), '320');
  assert.equal(await splitter('crew').getAttribute('aria-label'), '調整「隊員欄」的寬度');
  // At the column's right edge, facing the page (it was drawn at the left edge, beside the rail).
  const crewEdge = await win.evaluate(() => ({ splitter: document.querySelector('[data-testid="splitter"][data-panel="crew"]').getBoundingClientRect().left, column: document.querySelector('[data-testid="crew-frame"]').getBoundingClientRect().right }));
  measures.crewEdge = crewEdge;
  assert.ok(Math.abs(crewEdge.splitter - crewEdge.column) <= 4, `the crew column's splitter at its right edge (${JSON.stringify(crewEdge)})`);
  await shot('01-crew-keyboard-320');
  await splitter('store.list').focus();
  await win.keyboard.press('End');
  await settled(async () => (await listWidth()) === 520, 'list at its maximum 520');
  await win.keyboard.press('Home');
  await settled(async () => (await listWidth()) === 280, 'list at its minimum 280');
  assert.equal(await win.locator('[data-testid="splitter"][data-panel="store.list"]').getAttribute('data-stop'), 'true', 'red at the minimum');
  passed('keyboard: → +16, Shift+→ +64 (crew 320), focus stays, the label 隊員欄 320px; End 520 and Home 280 on the list (red at the minimum)');

  // 3. A drag (the label while dragging), then the record.
  const box = await splitter('store.list').boundingBox();
  await win.mouse.move(box.x + box.width / 2, box.y + 200);
  await win.mouse.down();
  await win.mouse.move(box.x + box.width / 2 + 60, box.y + 200, { steps: 6 });
  assert.equal(await win.locator('[data-testid="splitter"][data-panel="store.list"]').getAttribute('data-drag'), 'true');
  assert.match(await win.locator('[data-testid="splitter"][data-panel="store.list"] [data-testid="splitter-tip"]').innerText(), /^上架清單 340px/);
  await shot('02-store-list-drag');
  await win.mouse.move(box.x + box.width / 2 + 160, box.y + 200, { steps: 6 });
  await win.mouse.up();
  await settled(async () => (await listWidth()) === 440, 'list 440 after the drag');
  await settled(async () => (await record())?.pages?.planning?.['store.list']?.w === 440, 'the record to have the list');
  const kept = await record();
  measures.record = kept;
  assert.deepEqual(kept, { v: 1, pages: { planning: { crew: { w: 320 }, 'store.list': { w: 440 } } } });
  passed('a drag shows 上架清單 340px while moving; let go at 440; the record: one entry with a version, per page (planning: crew 320, list 440)');

  // 4. 860x540 and back: the automatic steps write nothing; the wishes come back.
  await size(860, 540);
  await sleep(600);
  measures.at860 = { crew: await crewWidth(), turns: await $('store-page').getAttribute('data-turns') };
  assert.equal(measures.at860.turns, 'true', 'the list and the item take turns');
  assert.ok(measures.at860.crew >= 180, `the crew column not under its minimum (${measures.at860.crew})`);
  await shot('03-store-860');
  await size(1366, 768);
  await sleep(600);
  assert.deepEqual({ crew: await crewWidth(), list: await listWidth() }, { crew: 320, list: 440 });
  assert.deepEqual(await record(), kept, 'nothing written by the window size');
  passed(`860x540: the list and the item take turns, the crew column ${measures.at860.crew}; back at 1366 both wishes are back (320, 440); the record untouched`);

  // 5. Each page its own: the crew column on 隊員 is still the default.
  await $('open-crew').click();
  await sleep(400);
  assert.equal(await crewWidth(), 240, 'on 隊員 the crew column is its default');
  await openStore();
  assert.equal(await crewWidth(), 320);
  passed('each page its own: 隊員 240, 企劃室 320');

  // 6. Restart: kept.
  await app.close();
  await launch();
  await openStore();
  assert.deepEqual({ crew: await crewWidth(), list: await listWidth() }, { crew: 320, list: 440 });
  const file = readFileSync(path.join(profile, 'settings.jsonc'), 'utf8');
  assert.ok(file.includes('layout.panelWidths'), 'kept in LUDYN\'s own settings file');
  passed('after closing and starting LUDYN again: 320 and 440, from layout.panelWidths in the settings file');

  // 7. Double click: back to the default, nothing kept for it.
  await splitter('crew').dblclick();
  await settled(async () => (await crewWidth()) === 240, 'crew back to 240');
  await settled(async () => (await record())?.pages?.planning?.crew === undefined, 'the crew wish gone');
  assert.equal(await splitter('crew').getAttribute('title'), '回到預設寬度：雙擊');
  passed('a double click: the crew column back to 240 and its wish gone from the record (the title says 回到預設寬度：雙擊)');

  // 8. Fold and unfold with the keyboard; the strip.
  await api('PATCH', `/members/${(await api('GET', `/projects/${projectId}/members`)).body.items[0].id}`, {});
  await splitter('crew').focus();
  await win.keyboard.press('Enter');
  await $('crew-strip').waitFor({ timeout: 5000 });
  assert.equal(await win.evaluate(() => Math.round(document.querySelector('[data-testid="crew-strip"]').getBoundingClientRect().width)), 44);
  assert.equal(await win.evaluate(() => document.activeElement?.dataset.testid), 'crew-unfold', 'focus moved to »');
  assert.equal(await $('crew-unfold').getAttribute('aria-label'), '展開隊員欄');
  assert.ok((await win.locator('[data-testid="crew-strip-member"]').count()) >= 1, 'the faces');
  const small = await win.evaluate(() => [...document.querySelectorAll('[data-testid="crew-strip"] button')].filter((one) => one.getBoundingClientRect().width < 24 || one.getBoundingClientRect().height < 24).length);
  assert.equal(small, 0, 'no button under 24px');
  await settled(async () => (await record())?.pages?.planning?.crew?.folded === true, 'folded in the record');
  await shot('04-crew-strip');
  await app.close();
  await launch();
  await openStore();
  await $('crew-strip').waitFor({ timeout: 5000 });
  await $('crew-unfold').focus();
  await win.keyboard.press('Enter');
  await $('crew-frame').waitFor({ timeout: 5000 });
  assert.equal(await win.evaluate(() => document.activeElement?.dataset.testid), 'crew-fold', 'focus back on «');
  assert.equal(await $('crew-fold').getAttribute('aria-label'), '收起隊員欄');
  passed('Enter on the splitter folds the crew column to a 44px strip (focus on »; faces; no button under 24px); folded after a restart; » unfolds (focus on «)');

  // 9. The Shelf and its lesson panel (a side column; the Shelf fills the rest). At 1024 the Shelf would be left under
  //    360 px, so the two take turns (the lesson takes the content area): nothing squeezed, nothing covered. At 1366
  //    they sit side by side; the panel widens from its left edge.
  await api('POST', `/projects/${projectId}/lessons`, { claim: '存檔要在主執行緒外序列化', sources: [{ kind: 'user_said', ref: '外觀檢查' }] });
  await size(1024, 700);
  await sleep(500);
  await $('open-shelf').click();
  await $('shelf-tab-lessons').click();
  await $('lesson-open').first().click();
  await $('lesson-panel').waitFor();
  const narrow = await win.evaluate(() => {
    const shelf = document.querySelector('[data-testid="shelf"]');
    const panel = document.querySelector('[data-testid="lesson-panel"]').getBoundingClientRect();
    return { turns: shelf.dataset.panelTurns, head: getComputedStyle(shelf.querySelector('.board__head')).visibility, panelLeft: Math.round(panel.left), shelfLeft: Math.round(shelf.getBoundingClientRect().left) };
  });
  measures.shelf1024 = narrow;
  assert.equal(narrow.turns, 'true', 'at 1024 the Shelf and the lesson take turns');
  assert.equal(narrow.head, 'hidden', 'the Shelf waits behind the lesson (nothing of it covered or squeezed)');
  assert.equal(narrow.panelLeft, narrow.shelfLeft, 'the lesson takes the content area');
  await shot('05-shelf-1024-turns');
  await size(1366, 768);
  await sleep(600);
  const wide = await win.evaluate(() => {
    const shelf = document.querySelector('[data-testid="shelf"]');
    const panel = document.querySelector('[data-testid="lesson-panel"]').getBoundingClientRect();
    return { turns: shelf.dataset.panelTurns, panel: Math.round(panel.width), room: Math.round(shelf.getBoundingClientRect().width - parseFloat(getComputedStyle(shelf).paddingRight)), padding: getComputedStyle(shelf).paddingRight };
  });
  measures.shelf1366 = wide;
  assert.equal(wide.turns, 'false');
  assert.equal(wide.panel, 440);
  assert.equal(wide.padding, '456px', 'the Shelf keeps out from under the panel by its drawn width');
  assert.ok(wide.room >= 360, `the Shelf keeps at least 360 px beside the panel (${wide.room})`);
  await splitter('shelf.lesson').focus();
  await win.keyboard.press('ArrowLeft');
  await settled(async () => (await win.evaluate(() => Math.round(document.querySelector('[data-testid="lesson-panel"]').getBoundingClientRect().width))) === 456, 'the lesson panel 456 (← widens a panel on the right)');
  assert.equal(await win.evaluate(() => getComputedStyle(document.querySelector('[data-testid="shelf"]')).paddingRight), '472px');
  await shot('06-shelf-1366-lesson');
  passed(`the Shelf and its lesson: at 1024 they take turns (the lesson takes the content area; nothing squeezed or covered); at 1366 side by side, the Shelf keeps ${wide.room}px and steps aside by the panel's width; ← widens the panel to 456 and the Shelf follows`);

  // 10. Batch 2: each page's panel, measured on the page itself: the default, +16 by keyboard, a double click back.
  await size(1366, 768);
  await sleep(400);
  if ((await $('lesson-panel').count()) > 0) await $('lesson-close').click();
  spawnSync('git', ['init', '-q', '-b', 'main'], { cwd: project });
  writeFileSync(path.join(project, 'readme.md'), 'x');
  spawnSync('git', ['-c', 'user.name=smoke', '-c', 'user.email=smoke@example.invalid', 'commit', '-q', '--allow-empty', '-m', 'first'], { cwd: project });
  const pile = (await api('POST', `/projects/${projectId}/piles`, { name: '第一堆' })).body;
  measures.pile = pile?.id ?? null;
  await api('POST', `/members/${(await api('GET', `/projects/${projectId}/members`)).body.items[0].id}/quests`, { title: '試寬度', text: '試寬度。' });
  const pages = [
    { panel: 'settings.nav', def: 180, grow: 'ArrowRight', open: async () => $('open-settings').click(), measure: '.settings__body > :not(.panelcol__split)' },
    // My Desk is a page since the sticker look (2026-12-19): it has no width of its own to drag.
    { panel: 'bench.pile', def: 280, grow: 'ArrowRight', open: async () => { await $('open-bench').click(); await win.locator('[data-testid="pile"]').first().waitFor(); }, measure: '[data-testid="pile"]' },
    { panel: 'intake.left', def: null, grow: 'ArrowRight', open: async () => { await $('open-bench').click(); await $('bench-dump-open').click(); await $('intake').waitFor(); await $('intake-text').fill('戰鬥要更快。地圖太大。'); await $('intake-split').click(); await win.locator('.intake__columns').waitFor(); }, measure: '.intake__columns > :not(.panelcol__split)', close: async () => { await $('intake-cancel').first().click(); } },
    { panel: 'runsheet.list', def: 400, grow: 'ArrowRight', open: async () => $('open-run-sheet').click(), measure: '.runsheet__body > :not(.panelcol__split)' },
    { panel: 'quests.detail', def: 360, grow: 'ArrowLeft', open: async () => { await $('open-quests').click(); await win.locator('[data-testid="quest-row"] [data-testid="quest-open"]').first().click(); await win.locator('.questlog__detail').waitFor(); }, measure: '.questlog__detail' },
    { panel: 'wiki.pages', def: 240, grow: 'ArrowRight', open: async () => { await $('open-shelf').click(); await $('shelf-tab-wiki').click(); await $('wiki').waitFor(); }, measure: '.wiki[data-panelcol] > :not(.panelcol__split)' },
    { panel: 'git.list', def: 380, grow: 'ArrowRight', open: async () => { await $('open-git').click(); await win.locator('.git__body').waitFor(); }, measure: '.git__body > :not(.panelcol__split)' },
    { panel: 'tree.branches', def: 320, grow: 'ArrowLeft', open: async () => { await $('open-git').click(); await $('git-view-tree').click(); await win.locator('.tree__body').waitFor(); }, measure: '.tree__body > :not(.panelcol__split):last-of-type' },
  ];
  measures.batch2 = {};
  for (const one of pages) {
    await one.open();
    await sleep(500);
    await splitter(one.panel).waitFor({ timeout: 10_000 });
    const width = () => win.evaluate((sel) => Math.round(document.querySelector(sel)?.getBoundingClientRect().width ?? -1), one.measure);
    const before = await width();
    if (one.def !== null) assert.equal(before, one.def, `${one.panel}: its default`);
    await splitter(one.panel).focus();
    await win.keyboard.press(one.grow);
    await settled(async () => (await width()) === before + 16, `${one.panel} +16`);
    await splitter(one.panel).dblclick();
    await settled(async () => (await width()) === before, `${one.panel} back to its default`);
    measures.batch2[one.panel] = { default: before };
    if (one.close) await one.close();
  }
  await $('open-git').click();
  await sleep(300);
  if ((await $('git-view-tree').getAttribute('aria-selected')) === 'true') await win.locator('[role="tab"]', { hasText: '變更' }).first().click();
  await sleep(300);
  await shot('07-git-list');
  passed(`batch 2, each on its page: ${Object.entries(measures.batch2).map(([panel, m]) =>`${panel} ${m.default}`).join(', ')}; each +16 with the key in the way it grows, and back to its default with a double click`);

  // 11. The panels that need something chosen: the system map's side column, the knowledge graph's details (the design
  //     doc's, art references' and the play window's are dragged in their own smokes, with the same checkPanel).
  const sysmap = (await api('POST', `/projects/${projectId}/system-maps`, { name: '遊戲系統' })).body;
  await api('POST', `/system-maps/${sysmap.id}/changes`, { ops: [{ op: 'add_node', ref: 'a', label: '存檔', x: 0, y: 0 }, { op: 'add_node', ref: 'b', label: '戰鬥', x: 160, y: 0 }] });
  await $('open-shelf').click();
  await $('shelf-tab-system-map').click();
  await $('system-map-link').first().click();
  await $('map-node').nth(1).waitFor();
  await $('map-node').first().click();
  // The whiteboard page's side column is not dragged: it is 300 px.
  const sideWidth = Math.round((await win.locator('.sysmap__side').boundingBox()).width);
  assert.equal(sideWidth, 300);
  assert.equal(await win.locator('[data-testid="splitter"][data-panel="sysmap.side"]').count(), 0);
  const mapLine = `the whiteboard page's side column ${sideWidth} px, not dragged`;
  await $('system-map-back').click();
  await $('shelf-tab-graph').click();
  await $('graph-canvas').waitFor();
  await $('graph-search').fill('存檔要在主執行緒外序列化');
  await $('graph-result').first().click();
  await $('graph-detail').waitFor();
  const graphLine = await checkPanel(win, { panel: 'graph.detail', box: '[data-testid="graph-detail"]', side: 'right', def: 300 });
  await openStore();
  const crewLine = await checkPanel(win, { panel: 'crew', box: '[data-testid="crew-frame"]', side: 'left', def: 240 });
  passed(`dragged: ${mapLine}; ${graphLine}; ${crewLine}`);

  // 12. Red at the minimum, 放開就收起, a member who needs you on the strip.
  const crewX = await win.evaluate(() => document.querySelector('[data-testid="splitter"][data-panel="crew"]').getBoundingClientRect().left);
  const crewSplit = win.locator('[data-testid="splitter"][data-panel="crew"]');
  await win.mouse.move(crewX, 400);
  await win.mouse.down();
  await win.mouse.move(crewX - 80, 400, { steps: 6 });
  assert.equal(await crewSplit.getAttribute('data-stop'), 'true', 'red at the minimum');
  const whileDragging = await win.evaluate(() => ({ ease: getComputedStyle(document.querySelector('[data-testid="crew-frame"]')).transitionDuration, width: Math.round(document.querySelector('[data-testid="crew-frame"]').getBoundingClientRect().width) }));
  assert.deepEqual(whileDragging, { ease: '0s', width: 180 }, 'no easing while dragging: the column is where the pointer put it');
  await shot('08-crew-minimum-red');
  await win.mouse.move(crewX - 140, 400, { steps: 6 });
  const letGo = await crewSplit.locator('[data-testid="splitter-tip"]').innerText();
  await shot('09-crew-let-go-folds');
  await win.mouse.up();
  await $('crew-strip').waitFor({ timeout: 5000 });
  const someone = (await api('GET', `/projects/${projectId}/members`)).body.items[0].id;
  await api('POST', `/members/${someone}/sessions`, { mode: 'fresh' });
  // Its CLI takes words once it is at its prompt.
  let told;
  for (let tries = 0; tries < 130 && !(told?.status < 300); tries++, await new Promise((next) => setTimeout(next, 150))) told = await api('POST', `/members/${someone}/messages`, { text: 'stuck', images: [] });
  assert.ok(told.status < 300, JSON.stringify(told));
  await win.locator('[data-testid="crew-strip-member"][data-needs="true"] i').waitFor({ timeout: 20_000 });
  await shot('10-crew-strip-needs-you');
  await $('crew-unfold').click();
  await $('crew-frame').waitFor();
  passed(`red at the minimum; past it 「${letGo}」, let go: the strip; a member stopped on a question has the red dot on it`);

  // 13. Reduced motion: the crew column's width eases 160 ms only with motion on; none with LUDYN's 動態 off or Windows'
  //     reduced motion (read from the frame's computed transition).
  await openStore();
  const easing = () => win.evaluate(() => getComputedStyle(document.querySelector('[data-testid="crew-frame"]')).transitionDuration);
  const motionOn = await easing();
  await win.emulateMedia({ reducedMotion: 'reduce' });
  const systemReduced = await easing();
  await win.emulateMedia({ reducedMotion: 'no-preference' });
  await api('PATCH', '/settings?scope=global', { values: { 'appearance.motion': false } });
  await settled(async () => (await win.evaluate(() => document.documentElement.dataset.motion)) === 'off', 'motion off');
  const ludynOff = await easing();
  await api('PATCH', '/settings?scope=global', { values: { 'appearance.motion': true } });
  measures.motion = { motionOn, systemReduced, ludynOff };
  assert.match(motionOn, /^0\.16s/, 'with motion: 160 ms');
  assert.match(systemReduced, /^0s/, "Windows' reduced motion: none");
  assert.match(ludynOff, /^0s/, "LUDYN's 動態 off: none");
  passed(`reduced motion: the crew column eases ${motionOn} with motion on, ${systemReduced} with Windows' reduced motion, ${ludynOff} with LUDYN's 動態 off`);

  writeFileSync(path.join(shotsDir, 'measures.json'), JSON.stringify(measures, null, 2));
} catch (error) {
  exitCode = 1;
  console.error(error);
  try {
    await shot('zz-failure');
  } catch {
    // no window
  }
} finally {
  await app?.close().catch(() => {});
}
console.log(exitCode === 0 ? `panels: ${step} steps ok; pictures in ${shotsDir}` : 'panels: FAILED');
process.exit(exitCode);
