// Store preparation, batch 1:
//   - 企劃室's third tab 上架準備 (the bag), remembered like the other two;
//   - the line under the tabs: Steam・23 項・0 項好了・2 項待查, and 打開 Steamworks (the user's browser; stubbed here);
//   - the list in five groups, each item with its state and required / optional; the item beside it with "Steam 要的：" in
//     LUDYN's own words, the official page and the day read (no official sentence on screen);
//   - only the user marks an item done or back to draft; an item still to look up says so and has no button;
//   - the footer: signing in, review and the fee are the user's, on the Steam site;
//   - 1366: list and item side by side (list 380 px); 860x540: they take turns (← back to the list);
//   - batch 2, 螢幕擷圖: pictures picked from the play window's shots and from handed-in pictures, shown as they are
//     (never cropped) with what each lacks; the counts; the all-ages ticks; 可以標成好了 only as a hint;
//   - batch 3, 第三方素材的出處: the project's asset files, the ones without a source striped, 補出處 with the four fields, and
//     the line that LUDYN only lists; 交給隊員 and drafts: a text item given to a member (a quest, picture waived), the
//     member's store_draft (called by hand here as that member, the same code a CLI reaches), the desk's 到上架準備看改稿
//     instead of 收下, 看改稿 with the differences, 用這份, and the state staying 草稿.
// The play window shots and the handed-in picture are test data written into this run's own temporary profile (members
// would leave them with play_screenshot and a turn-in); everything after that goes through the window.
//
//   node scripts/smoke-store.mjs --shots <folder>
//
// The CLIs are stand-ins; no member is started. Nothing goes outside: opening Steamworks is caught before the user's
// browser. Works on the formal and the development build.

import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, unlinkSync, writeFileSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { pngBytes } from '../tests/fixtures/picture.mjs';
import { createRequire } from 'node:module';
import os from 'node:os';
import path from 'node:path';
import { parseArgs } from 'node:util';
import { electron } from './lib/electron.mjs';
import { pressDesk } from './lib/new-look.mjs';

const root = path.resolve(import.meta.dirname, '..');
const { values: options } = parseArgs({ options: { shots: { type: 'string' } } });
const shotsDir = path.resolve(root, options.shots ?? path.join(os.tmpdir(), 'ludyn-store'));
mkdirSync(shotsDir, { recursive: true });
rmSync(path.join(shotsDir, 'zz-failure.png'), { force: true });
const work = mkdtempSync(path.join(os.tmpdir(), 'ludyn-store-'));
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
const item = (id) => win.locator(`[data-testid="store-item"][data-item="${id}"]`);

let exitCode = 0;
try {
  const env = { ...process.env, LOCALAPPDATA: path.join(work, 'localappdata') };
  for (const name of Object.keys(env)) if (name.toUpperCase() === 'PATH') env.PATH = `${bin};${env[name]}`;
  for (const name of Object.keys(env)) if (name.toUpperCase() === 'PATH' && name !== 'PATH') delete env[name];
  delete env.ELECTRON_RENDERER_URL;
  app = await electron.launch({ playShown: true, executablePath: createRequire(import.meta.url)('electron'), args: [root, `--profile=${profile}`], env, timeout: 60_000 });
  win = await app.firstWindow({ timeout: 30_000 });
  await live();
  await win.evaluate(() => document.fonts.ready);
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setPosition(20, 10));
  await size(1366, 768);
  access = await win.evaluate(() => window.ludynShell.getApiAccess());
  // Opening an address in the user's browser is caught and kept here, so nothing goes outside.
  await app.evaluate(({ shell }) => {
    globalThis.__opened = [];
    shell.openExternal = async (url) => void globalThis.__opened.push(url);
  });
  await sleep(800);
  const projectId = (await api('POST', '/projects', { folderPath: project })).body.id;
  await api('PATCH', `/projects/${projectId}`, { isOpen: true });
  await api('PATCH', '/workspace', { activeProjectId: projectId });
  await win.reload();
  await live();
  if ((await $('notice').count()) > 0) await $('notice').locator('.button--quiet').click();

  // 1. 企劃室's third tab; the line under the tabs; the list and the item side by side at 1366.
  await $('open-planning').click();
  await $('planning-tab-store').click();
  await $('store-page').waitFor({ timeout: 10_000 });
  const tabs = await win.locator('[data-testid="planning-head"] [role="tab"]').allInnerTexts();
  assert.deepEqual(tabs.map((one) => one.replace(/\s+/g, '').replace(/[0-9，,].*$/, '')), ['企劃書', '數值', '美術參考', '遊戲文字', '上架準備', 'GDD']);
  assert.equal(await $('planning-tab-store').getAttribute('aria-selected'), 'true');
  assert.equal(await $('store-head').innerText(), 'Steam・23 項・0 項好了・2 項待查');
  const groups = await win.locator('.storelist__head').allInnerTexts();
  assert.deepEqual(groups, ['商店頁的文字', '圖與影片', '問卷與設定', '建置', '上架前確認']);
  assert.equal(await win.locator('[data-testid="store-item"]').count(), 23);
  const layout = await win.evaluate(() => ({ turns: document.querySelector('[data-testid="store-page"]').dataset.turns, list: Math.round(document.querySelector('[data-testid="store-list"]').getBoundingClientRect().width), detail: !!document.querySelector('[data-testid="store-detail"]') }));
  measures.layout1366 = layout;
  assert.deepEqual(layout, { turns: 'false', list: 380, detail: true });
  passed('企劃室 has three tabs, 上架準備 selected; Steam・23 項・0 項好了・2 項待查; five groups, 23 items; at 1366 the list (380 px) and the item side by side');

  // 2. An item: Steam 要的 in LUDYN's own words, the official page, the day read; no official sentence on screen.
  await item('shots').click();
  const needs = await $('store-needs').innerText();
  measures.needsShots = needs;
  assert.match(needs, /Steam 要的：\s*至少 5 張，1920×1080 以上，16:9；其中至少 4 張標成適合全年齡。\s*官方頁：https:\/\/partner\.steamgames\.com\/doc\/store\/assets\/standard\s+查閱：2026-12-06/);
  const page = await win.evaluate(() => document.body.innerText);
  for (const official of ['You must provide at least 5 screenshots', '必須至少提供 5 張產品的螢幕擷圖', 'Please provide', '請提供']) assert.ok(!page.includes(official), `no official sentence: ${official}`);
  await item('name').click();
  await shot('01-store-1366');
  passed('an item: Steam 要的 in LUDYN\'s own words with the official page and the day read; no official sentence anywhere on screen');

  // 3. Only the user marks: 標成好了 → 好了 (the head counts it), 改回草稿 → 草稿.
  assert.equal(await $('store-mark').innerText(), '標成好了');
  await $('store-mark').click();
  await win.locator('[data-testid="store-detail"] [data-testid="store-state"][data-s="done"]').waitFor({ timeout: 10_000 });
  assert.equal(await $('store-head').innerText(), 'Steam・23 項・1 項好了・2 項待查');
  assert.equal(await item('name').getAttribute('data-state'), 'done');
  assert.equal(await $('store-mark').innerText(), '改回草稿');
  await shot('02-store-done');
  await $('store-mark').click();
  await win.locator('[data-testid="store-detail"] [data-testid="store-state"][data-s="draft"]').waitFor({ timeout: 10_000 });
  assert.equal(await $('store-head').innerText(), 'Steam・23 項・0 項好了・2 項待查');
  passed('標成好了: 好了, the head says 1 項好了; 改回草稿: 草稿, back to 0');

  // 4. An item still to look up: said so, no button; the footer; 打開 Steamworks goes to the user's
  //    browser.
  await item('sysreq').click();
  assert.equal(await $('store-tbc').innerText(), '待查：這一項 Steam 要填什麼，還沒有讀到官方文件。讀到之前這裡不列欄位，也不猜。');
  assert.equal(await $('store-mark').count(), 0);
  assert.equal(await $('store-needs').count(), 0);
  assert.equal(await $('store-foot').innerText(), '登入 Steamworks、按「標記為待審查」、付上架費，都由你自己在 Steam 網站上做。');
  await $('store-open-steamworks').click();
  await sleep(500);
  const opened = await app.evaluate(() => globalThis.__opened);
  assert.deepEqual(opened, ['https://partner.steamgames.com/']);
  await shot('03-store-tbc');
  passed('系統需求 (to look up): said so, no 標成好了, no Steam 要的; the footer; 打開 Steamworks hands the address to the user\'s browser (caught here)');

  // 5. Remembered: back to 企劃書, reload, 企劃室 opens on 上架準備 again.
  await win.reload();
  await live();
  if ((await $('notice').count()) > 0) await $('notice').locator('.button--quiet').click();
  await $('open-planning').click();
  await $('store-page').waitFor({ timeout: 10_000 });
  assert.equal(await $('planning-tab-store').getAttribute('aria-selected'), 'true');
  passed('remembered: after a reload 企劃室 opens on 上架準備');

  // 6. 860x540: the list and the item take turns; ← back; no sideways scroll.
  await size(860, 540);
  await sleep(600);
  assert.equal(await $('store-page').getAttribute('data-turns'), 'true');
  assert.equal(await $('store-detail').count(), 0, 'the list alone');
  assert.equal(await win.evaluate(() => document.documentElement.scrollWidth > innerWidth), false);
  await shot('04-store-860-list');
  await item('header').click();
  await $('store-detail').waitFor({ timeout: 10_000 });
  assert.equal(await $('store-list').count(), 0, 'the item alone');
  await shot('05-store-860-item');
  await $('store-back').click();
  await $('store-list').waitFor({ timeout: 10_000 });
  passed('860x540: the list alone; an item opens alone with ←; back to the list; no sideways scroll');

  // 7. Batch 2: 螢幕擷圖. Test pictures: six play window shots and one handed-in picture of this project.
  await size(1366, 768);
  await sleep(500);
  const member = (await api('POST', `/projects/${projectId}/members`, { roleId: 'artist', cli: 'claude-code', name: '美術' })).body.id;
  const quest = (await api('POST', `/members/${member}/quests`, { title: '截圖', text: '截圖。' })).body.id;
  const pics = path.join(work, 'pics');
  mkdirSync(pics, { recursive: true });
  const sizes = [[1920, 1080], [2560, 1440], [1920, 1080], [1280, 720], [1920, 1200], [3840, 2160]];
  const db = new DatabaseSync(path.join(profile, 'state', 'studio.sqlite'));
  db.exec('PRAGMA busy_timeout = 5000;');
  sizes.forEach(([w, h], index) => {
    const file = path.join(pics, `play-${index}.png`);
    writeFileSync(file, pngBytes(w, h));
    db.prepare('INSERT INTO play_shots (id, project_id, tab_id, member_id, file, sha256, width, height, url, at) VALUES (?, ?, NULL, ?, ?, ?, ?, ?, ?, ?)').run(`psh_${index}`, projectId, member, file, 'x', w, h, '', `2026-12-06T10:0${index}:00.000Z`);
  });
  mkdirSync(path.join(profile, 'handover-test'), { recursive: true });
  writeFileSync(path.join(profile, 'handover-test', 'turnin.png'), pngBytes(1920, 1080));
  db.prepare('INSERT INTO handover_pictures (id, quest_id, stamp_sequence, number, source, format, width, height, bytes, sha256, stored, created_at) VALUES (?, ?, 1, 1, ?, ?, 1920, 1080, 1, ?, ?, ?)').run('pic_t1', quest, 'turnin.png', 'png', 'x', 'handover-test/turnin.png', '2026-12-06T11:00:00.000Z');
  db.close();
  await item('shots').click();
  await $('store-shots').waitFor({ timeout: 10_000 });
  assert.deepEqual([await $('store-usable').innerText(), await $('store-all-ages').innerText()], ['0／5 張合格', '0／4 張標成適合全年齡']);
  assert.equal(await win.locator('[data-testid="store-shot-empty"]').count(), 5);
  await $('store-pick-play').click();
  await win.locator('[data-testid="store-candidate"]').nth(5).waitFor({ timeout: 10_000 });
  for (const id of ['psh_0', 'psh_1', 'psh_2', 'psh_3', 'psh_4']) {
    await win.locator(`[data-testid="store-candidate"][data-source-id="${id}"]`).click();
    await win.locator(`[data-testid="store-candidate"][data-source-id="${id}"]:disabled`).waitFor({ timeout: 10_000 });
  }
  const problems = await win.locator('[data-testid="store-shot-problem"]').allInnerTexts();
  measures.problems = problems;
  assert.deepEqual(problems, ['要 1920×1080 以上；這張是 1280×720', '要 16:9；這張是 1920×1200']);
  assert.equal(await $('store-usable').innerText(), '3／5 張合格');
  // Not cropped: the picked picture is the picture itself (its own width and height).
  const natural = await win.locator('[data-testid="store-shot"][data-problem="small"] img').evaluate((img) => [img.naturalWidth, img.naturalHeight]);
  assert.deepEqual(natural, [1280, 720], 'shown as it is, not cropped');
  await $('store-pick-turnin').click();
  await win.locator('[data-testid="store-candidate"][data-source-id="pic_t1"]').click();
  await $('store-pick-play').click();
  await win.locator('[data-testid="store-candidate"][data-source-id="psh_5"]').click();
  await win.waitForFunction(() => document.querySelector('[data-testid="store-usable"]')?.textContent === '5／5 張合格', null, { timeout: 10_000 });
  const ticks = win.locator('[data-testid="store-shot"][data-problem=""] [data-testid="store-shot-all-ages"]');
  for (let index = 0; index < 4; index += 1) {
    await ticks.nth(index).click();
    await win.waitForFunction((n) => document.querySelector('[data-testid="store-all-ages"]')?.textContent === `${n}／4 張標成適合全年齡`, index + 1, { timeout: 10_000 });
  }
  await $('store-ready').waitFor({ timeout: 10_000 });
  assert.equal(await $('store-ready').innerText(), '可以標成好了');
  assert.equal(await win.locator('[data-testid="store-detail"] [data-testid="store-state"]').getAttribute('data-s'), 'draft', 'the hint does not change the state');
  assert.equal(await win.locator('[data-testid="store-item"][data-item="shots"] [data-testid="store-item-usable"]').innerText(), '5／5 張合格');
  await $('store-pick-play').click();
  await shot('06-store-shots');
  await $('store-mark').click();
  await $('store-ready').waitFor({ state: 'detached', timeout: 10_000 });
  passed('螢幕擷圖: picked from the play window and a handed-in picture; 1280×720 and 1920×1200 say what they lack, shown uncropped; 5／5 合格, 4／4 全年齡 ticked; 可以標成好了 only as a hint (state stays 草稿 until 標成好了)');

  // 8. Batch 3: 第三方素材的出處. Two files in the project folder (as a game project has them), no source yet.
  mkdirSync(path.join(project, 'assets', 'sprites'), { recursive: true });
  mkdirSync(path.join(project, 'assets', 'music'), { recursive: true });
  writeFileSync(path.join(project, 'assets', 'sprites', 'hero.png'), pngBytes(16, 16));
  writeFileSync(path.join(project, 'assets', 'music', 'town.ogg'), Buffer.from('OggS test'));
  await item('assets').click();
  await $('store-assets').waitFor({ timeout: 10_000 });
  const rows = await win.locator('[data-testid="store-asset"]').evaluateAll((all) => all.map((one) => [one.dataset.path, one.dataset.missing]));
  measures.assets = rows;
  assert.deepEqual(rows, [['assets/music/town.ogg', 'true'], ['assets/sprites/hero.png', 'true']]);
  assert.equal(await $('store-assets-judge').innerText(), 'LUDYN 只列出來，不判斷能不能商用。');
  assert.match(await $('store-assets-scanned').innerText(), /^掃描時間：.*\d/);
  const town = win.locator('[data-testid="store-asset"][data-path="assets/music/town.ogg"]');
  await town.locator('[data-testid="store-asset-add"]').click();
  await $('store-asset-url').fill('https://example.org/town');
  await $('store-asset-site').fill('Example Music');
  await $('store-asset-author').fill('Rin');
  await $('store-asset-license').fill('CC BY 4.0');
  await shot('07-store-assets-add');
  await $('store-asset-save').click();
  await win.locator('[data-testid="store-asset"][data-path="assets/music/town.ogg"][data-missing="false"]').waitFor({ timeout: 10_000 });
  assert.equal(await town.locator('span').first().innerText(), 'Example Music・Rin・CC BY 4.0');
  assert.equal(await win.locator('[data-testid="store-asset"][data-missing="true"]').count(), 1);
  // Scanned only when opened or on 重新掃描: a file added now shows up after 重新掃描.
  writeFileSync(path.join(project, 'assets', 'sprites', 'shop.png'), pngBytes(8, 8));
  assert.equal(await win.locator('[data-testid="store-asset"]').count(), 2, 'no scan in the background');
  await $('store-assets-rescan').click();
  await win.locator('[data-testid="store-asset"][data-path="assets/sprites/shop.png"]').waitFor({ timeout: 10_000 });
  assert.equal(await win.locator('[data-testid="store-asset"][data-missing="true"]').count(), 2);
  await shot('08-store-assets');
  passed('第三方素材的出處: two asset files listed, both 沒有出處紀錄 (striped); 補出處 with the four fields fills one; LUDYN 只列出來，不判斷能不能商用。; a file added later shows only after 重新掃描');

  // 9. Batch 3: 交給隊員 a text item; the member's draft; the desk sends the user to store prep; 看改稿, 用這份.
  await item('short').click();
  assert.equal(await $('store-text-none').innerText(), '還沒有內容');
  await $('store-give').click();
  await $('store-give-who').selectOption(member);
  await $('store-give-send').click();
  await $('store-given').waitFor({ timeout: 10_000 });
  assert.match(await $('store-given').innerText(), /已經開了差事給 美術。/);
  const asked = (await api('GET', `/projects/${projectId}/store/drafts/short`)).body.asked;
  assert.equal(asked.memberName, '美術');
  const given = (await api('GET', `/quests/${asked.questId}`)).body;
  assert.equal(given.title, '上架準備：短介紹');
  assert.ok(given.trail.some((stamp) => stamp.kind === 'picture-waived' && stamp.note === '上架文字是文字，沒有圖'), 'the picture waived in the same act');
  await $('store-text-asked').waitFor({ timeout: 10_000 });
  assert.equal(await $('store-text-asked').innerText(), '美術 正在寫');
  const drafted = await api('POST', `/members/${member}/tools/store_draft`, { item: 'short', text: '在星塵小鎮開一間小店。\n每天收集星塵，換成新家具。' });
  assert.equal(drafted.body.ok, true, JSON.stringify(drafted.body));
  await win.locator('[data-testid="store-item"][data-item="short"] [data-testid="store-item-waiting"]').waitFor({ timeout: 10_000 });
  assert.equal(await win.locator('[data-testid="store-item"][data-item="short"] [data-testid="store-item-waiting"]').innerText(), '美術 寫了草稿，等你看');
  const deskItem = (await api('GET', '/desk')).body.items.find((one) => one.kind === 'turned-in' && one.questId === asked.questId);
  const refusedDesk = await api('POST', `/desk/${deskItem.id}/accept`);
  assert.deepEqual([refusedDesk.status, refusedDesk.body.code ?? refusedDesk.body.error?.code], [409, 'store_draft_use_in_store']);
  await $('planning-tab-doc').click();
  await pressDesk(win);
  await $('desk-item-see-store-draft').waitFor({ timeout: 10_000 });
  assert.equal(await $('desk-item-see-store-draft').innerText(), '到上架準備看改稿');
  await shot('09-desk-store-draft');
  await $('desk-item-see-store-draft').click();
  await $('store-draft').waitFor({ timeout: 10_000 });
  assert.equal(await $('planning-tab-store').getAttribute('aria-selected'), 'true');
  assert.equal(await $('store-detail').getAttribute('data-item'), 'short', 'opened at the item');
  assert.match(await $('store-draft').innerText(), /美術 的草稿：短介紹\s*隊員寫的字要你看過差異才會生效。/);
  await $('store-draft-see').click();
  await $('store-draft-diff').waitFor({ timeout: 10_000 });
  assert.match(await $('store-draft-diff').innerText(), /在星塵小鎮開一間小店。/);
  assert.ok((await win.locator('[data-testid="store-draft-change"]').count()) >= 1, 'the differences drawn');
  await shot('10-store-draft-diff');
  await $('store-draft-use').click();
  await $('store-draft-used').waitFor({ timeout: 10_000 });
  assert.equal(await $('store-draft-used').innerText(), '草稿已經用了；要不要標成好了，由你決定。');
  assert.equal(await $('store-text-now').innerText(), '在星塵小鎮開一間小店。\n每天收集星塵，換成新家具。');
  assert.equal(await win.locator('[data-testid="store-detail"] [data-testid="store-state"]').getAttribute('data-s'), 'draft', 'T36: stays 草稿');
  assert.equal(await win.locator('[data-testid="store-item"][data-item="short"] [data-testid="store-item-waiting"]').count(), 0);
  assert.notEqual((await api('GET', `/quests/${asked.questId}`)).body.acceptedAt, null, 'the quest accepted');
  await shot('11-store-draft-used');
  passed('交給隊員: 短介紹 to 美術 (a quest, picture waived); store_draft turns it in; 美術 寫了草稿，等你看 in the list; the desk says 到上架準備看改稿 (core refuses its accept) and opens the item; 看改稿 shows the differences; 用這份 puts the text in use and the state stays 草稿');

  // 10. A picked play window shot whose file was deleted since: the picture says so.
  unlinkSync(path.join(pics, 'play-5.png'));
  await item('name').click();
  await item('shots').click();
  await $('store-picture-gone').waitFor({ timeout: 10_000 });
  assert.equal(await win.locator('[data-testid="store-picture-gone"]').count(), 1);
  assert.equal(await $('store-picture-gone').innerText(), '這張圖的檔案不見了');
  await $('store-picture-gone').evaluate((element) => element.scrollIntoView({ block: 'center' }));
  await shot('12-store-picture-gone');
  passed('a picked play window shot whose file was deleted: 這張圖的檔案不見了 in its place (core answers picture_not_found), the others still shown');

  // 11. Over 2000 asset files: the scan stops and says so.
  mkdirSync(path.join(project, 'assets', 'many'), { recursive: true });
  for (let index = 0; index < 2001; index += 1) writeFileSync(path.join(project, 'assets', 'many', `tile-${String(index).padStart(4, '0')}.png`), 'x');
  await item('assets').click();
  await $('store-assets').waitFor({ timeout: 20_000 });
  await win.locator('.storeassets .dsay', { hasText: '只列了前 2000 個檔案。' }).waitFor({ timeout: 20_000 });
  assert.equal(await win.locator('[data-testid="store-asset"]').count(), 2000);
  await win.locator('.storeassets .dsay', { hasText: '只列了前 2000 個檔案。' }).scrollIntoViewIfNeeded();
  await shot('13-store-assets-2000');
  passed('over 2000 asset files: 2000 rows and 只列了前 2000 個檔案。');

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
console.log(exitCode === 0 ? `store: ${step} steps ok; pictures in ${shotsDir}` : 'store: FAILED');
process.exit(exitCode);
