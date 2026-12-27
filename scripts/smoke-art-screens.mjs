// Art references, first version, with the mouse. A board on the bench beside 紙片; pictures and a 3D file added from this
// computer, an address pasted; every card with its source and licence; the opened card; directions, the stamp and its
// undo; a copy onto another board keeps its source; removing is undone; everything is still there after LUDYN is closed
// and opened again.
//
//   node scripts/smoke-art-screens.mjs --shots <folder>
//
// The CLIs are stand-ins; no member is started. The project is a temporary folder. Pictures are made by the test.

import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import os from 'node:os';
import path from 'node:path';
import { parseArgs } from 'node:util';
import { electron } from './lib/electron.mjs';
import { checkPanel } from './lib/panel-check.mjs';
import { pngBytes } from '../tests/fixtures/picture.mjs';

const root = path.resolve(import.meta.dirname, '..');
const { values: options } = parseArgs({ options: { shots: { type: 'string' } } });
const shotsDir = path.resolve(root, options.shots ?? path.join(os.tmpdir(), 'ludyn-art-screens'));
mkdirSync(shotsDir, { recursive: true });
rmSync(path.join(shotsDir, 'zz-failure.png'), { force: true });
const work = mkdtempSync(path.join(os.tmpdir(), 'ludyn-art-screens-'));
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
let step = 0;
const passed = (text) => console.log(`  ok ${String(++step).padStart(2)}  ${text}`);
const measures = {};

const project = path.join(work, '星塵 小鎮');
const downloads = path.join(work, 'downloads');
mkdirSync(project, { recursive: true });
mkdirSync(downloads, { recursive: true });
for (const [name, w, h] of [['光.png', 96, 96], ['配色.png', 80, 120], ['筆觸.png', 120, 80]]) writeFileSync(path.join(downloads, name), pngBytes(w, h));
writeFileSync(path.join(downloads, 'house.obj'), 'v 0 0 0\nv 1 0 0\nv 0 1 0\nv 0 0 1\nf 1 2 3\nf 1 2 4\nf 1 3 4\nf 2 3 4\n');

const savedDir = path.join(work, 'saved');
mkdirSync(savedDir, { recursive: true });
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
const size = (width, height) => app.evaluate(({ BrowserWindow }, [w, h]) => BrowserWindow.getAllWindows()[0].setContentSize(w, h), [width, height]);
async function launch() {
  const env = { ...process.env, LOCALAPPDATA: path.join(work, 'localappdata') };
  for (const name of Object.keys(env)) if (name.toUpperCase() === 'PATH') env.PATH = `${bin};${env[name]}`;
  for (const name of Object.keys(env)) if (name.toUpperCase() === 'PATH' && name !== 'PATH') delete env[name];
  delete env.ELECTRON_RENDERER_URL;
  app = await electron.launch({ executablePath: createRequire(import.meta.url)('electron'), args: [root, `--profile=${profile}`], env, timeout: 60_000 });
  page = await app.firstWindow({ timeout: 30_000 });
  await page.locator('[data-testid="connection"][data-state="live"][data-ready="true"]').waitFor({ timeout: 20_000 });
  await page.evaluate(() => document.fonts.ready);
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setPosition(20, 10));
  await size(1366, 768);
  access = await page.evaluate(() => window.ludynShell.getApiAccess());
  // The system's save dialog answers with this run's folder (the HTML export), as the open dialog does when a project
  // is added: the same on the formal and the development build (no development-only switch).
  await app.evaluate(({ dialog }, folder) => {
    dialog.showSaveDialog = async (_window, options) => ({ canceled: false, filePath: `${folder}/${options.defaultPath}` });
  }, savedDir);
}
const $ = (testId) => page.locator(`[data-testid="${testId}"]`);
const shot = async (name, locator) => {
  const user = os.userInfo().username;
  await page.evaluate((user) => {
    const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
    for (let node = walker.nextNode(); node; node = walker.nextNode()) if (node.nodeValue.includes(user)) node.nodeValue = node.nodeValue.split(user).join('<user>');
  }, user);
  await (locator ?? page).screenshot({ path: path.join(shotsDir, `${name}.png`) });
};
/** 企劃室's 美術參考 tab (option C; it was a layout on the bench). */
const toBench = async () => {
  if ((await $('planning-head').count()) === 0) await $('open-planning').click();
  await $('planning-tab-art').click();
  await page.locator('[data-testid="art-none"], [data-testid="art-board"]').first().waitFor();
};
const vermilion = () => page.locator('.button--primary').evaluateAll((buttons) => buttons.filter((button) => button.offsetParent !== null).map((button) => button.dataset.testid));
const cardsOf = (directionId) => page.locator(`[data-testid="art-direction"][data-direction="${directionId}"] [data-testid="art-card"]`);

let exitCode = 0;
try {
  await launch();
  const projectId = (await api('POST', '/projects', { folderPath: project })).id;
  await api('PATCH', `/projects/${projectId}`, { isOpen: true });
  await api('PATCH', '/workspace', { activeProjectId: projectId });
  await page.reload();
  await page.locator('[data-testid="connection"][data-state="live"][data-ready="true"]').waitFor({ timeout: 20_000 });
  await toBench();

  // 1. No board yet (option C, the 美術參考 tab's card): its title, two lines, the name with 例如：角色, 新增一張美術參考 the one
  //    vermilion; pressed without a name it makes nothing and the keyboard goes to the name. Named: the new board, its
  //    chip pressed, empty.
  assert.equal(await $('art-board-chips').count(), 0, 'no chips without a board');
  assert.match(await $('art-none').innerText(), /這個專案還沒有美術參考/);
  assert.deepEqual(await vermilion(), ['art-empty-new'], 'one vermilion: 新增一張美術參考');
  assert.equal(await $('art-empty-name').getAttribute('placeholder'), '例如：角色');
  await shot('00-art-none');
  await $('art-empty-new').click();
  assert.equal(await page.evaluate(() => document.activeElement?.getAttribute('data-testid')), 'art-empty-name', 'no name: the keyboard goes to the name');
  assert.equal((await api('GET', `/projects/${projectId}/art-boards`)).boards.length, 0, 'nothing made without a name');
  await $('art-empty-name').fill('角色');
  await $('art-empty-new').click();
  // The page has the same name while it still reads the board, without the board's id.
  await page.locator('[data-testid="art-board"][data-board]').waitFor({ timeout: 10_000 });
  const boardId = await $('art-board').getAttribute('data-board');
  assert.equal(await $('art-board-chips').getAttribute('aria-label'), '美術參考');
  assert.equal(await page.locator('[data-testid="art-board-chip"][aria-pressed="true"]').innerText(), '角色');
  assert.equal(await $('art-board-new').innerText(), '新增一張美術參考');
  assert.deepEqual(await $('art-empty').locator('p').allInnerTexts(), ['這張美術參考還是空的。把圖片、3D 檔拖進來，或貼上網址。', '參考圖存在專案的 art-reference 資料夾，預設不會進遊戲的建置。']);
  assert.equal(await $('art-stamp').isDisabled(), true);
  assert.deepEqual(await vermilion(), [], 'nothing to stamp: no vermilion');
  await shot('01-art-empty');
  passed('no board: the card with its two lines, 例如：角色, 新增一張美術參考 the one vermilion (no name: nothing made, the keyboard to the name); named 角色: its chip pressed, the board empty; 蓋章 off, no vermilion');

  // 2. Three pictures and a 3D file from this computer (as a drop gives their paths), an address pasted: every card with
  //    its source and licence; the address is 只有連結 with its site; nothing grouped yet.
  for (const name of ['光.png', '配色.png', '筆觸.png', 'house.obj']) await api('POST', `/art-boards/${boardId}/refs`, { path: path.join(downloads, name) });
  assert.equal(await $('art-add').locator('.artink').innerText(), '把圖片或 3D 檔拖進來、按 Ctrl+V 貼上，或貼上網址：');
  await $('art-url').fill('https://portfolio.example.com/item/42');
  await $('art-add-url').click();
  await page.waitForFunction(() => document.querySelectorAll('[data-testid="art-card"]').length === 5, null, { timeout: 10_000 });
  const cards = await page.locator('[data-testid="art-card"]').evaluateAll((all) => all.map((one) => ({ kind: one.dataset.kind, take: one.querySelector('[data-testid="art-card-take"]').textContent, source: one.querySelector('[data-testid="art-card-source"]').textContent, license: one.querySelector('[data-testid="art-card-license"]').textContent })));
  measures.cardsAdded = cards;
  assert.ok(cards.every((one) => one.source.trim() !== '' && one.license.trim() !== ''), 'every card shows a source and a licence');
  assert.deepEqual(cards.map((one) => one.kind), ['image', 'image', 'image', 'model', 'link']);
  assert.deepEqual(cards.map((one) => one.source), ['從你的電腦', '從你的電腦', '從你的電腦', '從你的電腦', 'portfolio.example.com']);
  assert.ok(cards.every((one) => one.license === '授權：不知道' && one.take === '還沒寫取它的哪一點'));
  assert.equal(await page.locator('[data-testid="art-card"][data-kind="link"] .artcard__thumb').innerText(), '只有連結');
  const view = await api('GET', `/art-boards/${boardId}`);
  assert.ok(view.refs.every((one) => one.directionId === null), 'nothing grouped yet');
  assert.ok(existsSync(path.join(profile, 'projects', projectId, 'shared', 'art-reference', '光.png')) && existsSync(path.join(profile, 'projects', projectId, 'shared', 'art-reference', 'house.obj')), 'copied into the project\'s art-reference folder');
  await page.waitForFunction(() => [...document.querySelectorAll('.artcard__thumb')].filter((one) => one.style.backgroundImage.startsWith('url(')).length === 3, null, { timeout: 10_000 });
  await shot('02-art-added');
  passed('three pictures and a 3D file from this computer and a pasted address: every card with its source and licence (從你的電腦, the site), 只有連結 for the address, nothing grouped, the files in art-reference');

  // 3. The opened card (360 px): what to take before the licence; an unknown licence cannot be marked usable; what to
  //    take and a known licence show on the card; usable after that.
  const [light, palette, stroke, house, link] = view.refs;
  await page.locator(`[data-testid="art-card"][data-ref="${light.id}"]`).click();
  await $('art-opened').waitFor();
  measures.opened = { width: Math.round((await $('art-opened').boundingBox()).width) };
  assert.equal(measures.opened.width, 360);
  const order = await $('art-opened').evaluate((node) => [node.querySelector('#art-take'), node.querySelector('[data-testid="art-license-box"]')].map((one) => one.getBoundingClientRect().top));
  assert.ok(order[0] < order[1], 'what to take comes before the licence');
  assert.equal(await $('art-take').getAttribute('placeholder'), '例如：取它的光，不取它的造型');
  assert.equal(await $('art-usable').isDisabled(), true);
  assert.equal(await $('art-usable-why').innerText(), '授權不知道的參考只能拿來學風格，不能當遊戲素材。');
  assert.ok((await $('art-license-box').innerText()).includes('LUDYN 只記下你知道的授權，不判斷能不能商用。'));
  assert.ok((await $('art-facts').innerText()).includes('從你的電腦（光.png）'));
  assert.ok(!(await $('art-facts').innerText()).includes(downloads), 'the path on this computer is not shown');
  assert.equal(await $('art-author').getAttribute('placeholder'), '不知道');
  await shot('03-art-opened-unknown');
  passed(`resizable: ${await checkPanel(page, { panel: 'art.open', box: '[data-testid="art-opened"]', side: 'right', def: 360 })}`);
  await $('art-take').fill('取它的光：逆光加暖色描邊；不取造型');
  await $('art-author').click();
  await page.locator(`[data-testid="art-card"][data-ref="${light.id}"] [data-testid="art-card-take"]`, { hasText: '取它的光' }).waitFor({ timeout: 5000 });
  await $('art-license').selectOption('own');
  await page.locator(`[data-testid="art-card"][data-ref="${light.id}"] [data-testid="art-card-license"]`, { hasText: '授權：自己做的' }).waitFor({ timeout: 5000 });
  assert.equal(await $('art-usable').isDisabled(), false);
  await $('art-usable').click();
  await page.locator(`[data-testid="art-card"][data-ref="${light.id}"] [data-testid="art-card-license"]`, { hasText: '可以用' }).waitFor({ timeout: 5000 });
  await shot('04-art-opened-known');
  passed('the opened card 360 px: 取它的哪一點 before the licence; unknown cannot be usable; the path is not shown; written and 自己做的 show on the card, then 可以用');

  // 4. Directions: two pictures into A, a picture and the address into B; A's main colours worked out here; pick A: 蓋章
  //    is the one vermilion; stamped: 選定 on A, 改選, and 復原 for 6 s; undone, stamped again.
  const directions = view.directions;
  const moveTo = async (refId, directionId) => {
    // A card that is open already closes on a click: pressed only when it is not the one open.
    const target = page.locator(`[data-testid="art-card"][data-ref="${refId}"]`);
    if ((await target.getAttribute('aria-pressed')) !== 'true') await target.click();
    await $('art-opened').waitFor();
    await $('art-move').selectOption(directionId);
    await page.locator(`[data-testid="art-direction"][data-direction="${directionId}"] [data-testid="art-card"][data-ref="${refId}"]`).waitFor({ timeout: 5000 });
  };
  await moveTo(light.id, directions[0].id);
  await moveTo(palette.id, directions[0].id);
  await moveTo(stroke.id, directions[1].id);
  await moveTo(link.id, directions[1].id);
  await $('art-close').click();
  await page.locator(`[data-testid="art-direction"][data-direction="${directions[0].id}"] [data-testid="art-colours"] i`).first().waitFor({ timeout: 10_000 });
  measures.colours = await page.locator(`[data-testid="art-direction"][data-direction="${directions[0].id}"] [data-testid="art-colours"] i`).evaluateAll((all) => all.map((one) => one.style.background));
  assert.ok(measures.colours.length >= 1 && measures.colours.length <= 6, JSON.stringify(measures.colours));
  assert.equal(await page.locator(`[data-testid="art-direction"][data-direction="${directions[0].id}"] [data-testid="art-colours"]`).getAttribute('title'), '從這一組的圖算出來的主色（在這台電腦上算）');
  assert.equal(await $('art-stamp').isDisabled(), true, 'nothing picked yet');
  await page.locator(`[data-testid="art-direction"][data-direction="${directions[0].id}"] [data-testid="art-pick"]`).click();
  assert.deepEqual(await vermilion(), ['art-stamp'], '蓋章 is the one vermilion');
  await shot('05-art-picked');
  await $('art-stamp').click();
  await $('art-chosen').waitFor({ timeout: 5000 });
  assert.equal(await $('art-chosen').innerText(), '選定');
  assert.equal(await $('art-choose-again').innerText(), '改選');
  assert.equal(await page.locator('[data-testid="art-toast"] span').innerText(), '選定：方向 A');
  await shot('06-art-chosen');
  await $('art-undo').click();
  await $('art-chosen').waitFor({ state: 'detached', timeout: 5000 });
  assert.equal((await api('GET', `/art-boards/${boardId}`)).board.chosen, null, 'undone');
  assert.equal(await page.locator(`[data-testid="art-direction"][data-direction="${directions[0].id}"] [data-testid="art-pick"]`).getAttribute('aria-pressed'), 'true', 'back to before the stamp: A still picked');
  await $('art-stamp').click();
  await $('art-chosen').waitFor({ timeout: 5000 });
  passed('two directions: A\'s main colours worked out here; pick A, 蓋章 the one vermilion; stamped: 選定, 改選, 選定：方向 A with 復原; undone; stamped again');

  // 5. A second board; a card copied there keeps its source, licence and what to take; removing a card asks nothing and
  //    復原 brings it back; the file stays.
  await $('art-board-new').click();
  assert.equal(await $('art-board-name').getAttribute('aria-label'), '美術參考的名字');
  await $('art-board-name').fill('場景');
  await $('art-board-name').press('Enter');
  await page.locator('[data-testid="art-board-chip"][aria-pressed="true"]', { hasText: '場景' }).waitFor({ timeout: 10_000 });
  const sceneId = await $('art-board').getAttribute('data-board');
  await page.locator(`[data-testid="art-board-chip"][data-board="${boardId}"]`).click();
  await page.locator(`[data-testid="art-board"][data-board="${boardId}"]`).waitFor();
  await page.locator(`[data-testid="art-card"][data-ref="${light.id}"]`).click();
  assert.equal(await $('art-copy').innerText(), '複製到「場景」');
  await $('art-copy').click();
  await page.locator('[data-testid="art-toast"]', { hasText: '已複製到「場景」。' }).waitFor({ timeout: 5000 });
  const copied = (await api('GET', `/art-boards/${sceneId}`)).refs[0];
  const original = (await api('GET', `/art-boards/${boardId}`)).refs.find((one) => one.id === light.id);
  const provenance = (one) => [one.origin, one.url, one.site, one.author, one.license, one.usable, one.take, one.addedAt, one.file];
  assert.deepEqual(provenance(copied), provenance(original), 'the copy keeps its source, licence and what to take');
  await page.locator(`[data-testid="art-card"][data-ref="${stroke.id}"]`).click();
  await $('art-remove').click();
  // Fourth version, choice 4: removing asks first; 取消 keeps it.
  await $('art-remove-ask').waitFor();
  await $('art-remove-cancel').click();
  assert.equal(await page.locator(`[data-testid="art-card"][data-ref="${stroke.id}"]`).count(), 1, '取消 keeps it');
  await $('art-remove').click();
  await $('art-remove-confirm').click();
  await page.locator('[data-testid="art-toast"]', { hasText: '拿掉了這張參考。' }).waitFor({ timeout: 5000 });
  assert.equal(await page.locator(`[data-testid="art-card"][data-ref="${stroke.id}"]`).count(), 0);
  assert.ok(existsSync(path.join(profile, 'projects', projectId, 'shared', 'art-reference', '筆觸.png')), 'the file stays');
  await $('art-undo').click();
  await page.locator(`[data-testid="art-card"][data-ref="${stroke.id}"]`).waitFor({ timeout: 5000 });
  passed('a second board 場景; 複製到「場景」 keeps the source, licence and what to take; 拿掉這張 asks first (取消 keeps it), the file stays, 復原 brings it back');

  // 6. LUDYN closed and opened again: the board, its cards, directions and the choice are all there; the art-reference
  //    folder has the files and sources.md with each source.
  await app.close();
  await launch();
  // 企劃室 remembers its tab and board across a restart: opened, it is the 美術參考 tab at the board last looked at, before
  // anything is pressed.
  if ((await $('planning-head').count()) === 0) await $('open-planning').click();
  await $('planning-head').waitFor();
  assert.equal(await $('planning-tab-art').getAttribute('aria-selected'), 'true', 'the 美術參考 tab remembered');
  await page.locator('[data-testid="art-board-chip"][aria-pressed="true"]').waitFor({ timeout: 10_000 });
  assert.equal(await page.locator('[data-testid="art-board-chip"][aria-pressed="true"]').getAttribute('data-board'), await page.evaluate((id) => JSON.parse(window.localStorage.getItem(`ludyn.planning:${id}`) ?? '{}').board ?? null, (await api('GET', `/art-boards/${boardId}`)).board.projectId));
  await toBench();
  await page.locator(`[data-testid="art-board-chip"][data-board="${boardId}"]`).click();
  await page.locator(`[data-testid="art-board"][data-board="${boardId}"] [data-testid="art-chosen"]`).waitFor({ timeout: 10_000 });
  assert.equal(await page.locator('[data-testid="art-card"]').count(), 5);
  assert.equal(await cardsOf(directions[0].id).count(), 2);
  assert.equal(await cardsOf(directions[1].id).count(), 2);
  assert.equal(await page.locator(`[data-testid="art-direction"][data-direction="${directions[0].id}"] [data-testid="art-chosen"]`).count(), 1);
  const sources = readFileSync(path.join(profile, 'projects', projectId, 'shared', 'art-reference', 'sources.md'), 'utf8');
  for (const part of ['## 角色', '## 場景', '光.png', 'from this computer (光.png) / 從你的電腦', 'https://portfolio.example.com/item/42', 'license / 授權: own; usable itself / 可以用', '取它的光：逆光加暖色描邊；不取造型', 'direction / 方向: A (chosen / 選定)']) assert.ok(sources.includes(part), `${part} in sources.md`);
  assert.ok(!sources.includes(downloads), 'no path on this computer in sources.md');
  await shot('07-art-reopened');
  passed('closed and opened again: 5 cards, A 2 and B 2, A still 選定; art-reference has the files and sources.md with every source, no path on this computer');

  // 7. Under 1100 px: one direction at a time with a row to switch; the opened card fills the middle.
  await size(860, 540);
  await $('art-direction-tabs').waitFor({ timeout: 5000 });
  assert.equal(await $('art-direction-tabs').getAttribute('aria-label'), '方向');
  assert.equal(await page.locator('[data-testid="art-direction"]').count(), 1);
  await shot('08-art-860');
  await page.locator('[data-testid="art-card"]').first().click();
  await $('art-opened').waitFor();
  assert.equal(await page.locator('[data-testid="art-direction"]').count(), 0, 'the opened card fills the middle');
  await shot('09-art-860-opened');
  await size(1366, 768);
  passed('860 px: one direction at a time with the 方向 row; the opened card fills the middle');

  // 8. Part 2, the 3D file: the opened card draws it (WebGL, LUDYN's own OBJ reader); dragging turns it; 存這個角度
  //    saves what is drawn as a PNG next to the model, and the card shows that angle.
  await page.locator(`[data-testid="art-card"][data-ref="${house.id}"]`).click();
  await page.locator('[data-testid="art-model"][data-ready="true"]').waitFor({ timeout: 10_000 });
  assert.ok((await $('art-opened').innerText()).includes('拖曳可以轉動。'));
  const pixels = () => $('art-model').evaluate((canvas) => canvas.toDataURL('image/png'));
  const before3d = await pixels();
  const box3d = await $('art-model').boundingBox();
  await page.mouse.move(box3d.x + box3d.width / 2, box3d.y + box3d.height / 2);
  await page.mouse.down();
  await page.mouse.move(box3d.x + box3d.width / 2 + 90, box3d.y + box3d.height / 2 + 30, { steps: 6 });
  await page.mouse.up();
  const after3d = await pixels();
  assert.notEqual(after3d, before3d, 'dragging turned the model');
  await shot('10-art-3d');
  await $('art-save-angle').click();
  await page.locator(`[data-testid="art-card"][data-ref="${house.id}"] [data-testid="art-card-angle"]`).waitFor({ timeout: 10_000 });
  const angleFile = path.join(profile, 'projects', projectId, 'shared', 'art-reference', 'house angle.png');
  assert.ok(existsSync(angleFile), 'the angle is a PNG next to the model');
  assert.equal(readFileSync(angleFile).subarray(0, 8).toString('hex'), '89504e470d0a1a0a');
  assert.ok(readFileSync(path.join(profile, 'projects', projectId, 'shared', 'art-reference', 'sources.md'), 'utf8').includes('saved angle / 存下的角度: house angle.png'));
  await shot('11-art-angle-saved');
  passed('the 3D file drawn in the opened card (拖曳可以轉動。); dragging turns it; 存這個角度 saves a PNG next to it and the card shows that angle');

  // 9. An ArtStation address is kept, and the card and the opened card say the site is taken as not agreeing to AI use;
  //    another site has no mark.
  await $('art-close').click();
  await $('art-url').fill('https://www.artstation.com/artwork/abc123');
  await $('art-add-url').click();
  const marked = page.locator('[data-testid="art-card"]', { has: page.locator('[data-testid="art-card-no-ai"]') });
  await marked.waitFor({ timeout: 10_000 });
  assert.equal(await marked.locator('[data-testid="art-card-no-ai"]').innerText(), '這個網站預設不同意 AI 使用');
  assert.equal(await marked.count(), 1, 'only the ArtStation card; portfolio.example.com has no mark');
  await marked.click();
  assert.equal(await $('art-opened-no-ai').innerText(), '這個網站預設不同意 AI 使用');
  await shot('12-art-no-ai');
  passed('an ArtStation address is kept with 這個網站預設不同意 AI 使用 on its card and in the opened card; other sites have no mark');

  // 10. Kept outside the project, a reference cannot be packed into the game: no hint, and no ignore file made.
  await $('art-close').click();
  await sleep(500);
  assert.equal(await $('art-ignore-hint').count(), 0);
  assert.deepEqual(readdirSync(project).filter((name) => name === 'art-reference' || name === '.gitignore'), []);
  passed('art references are kept outside the project: no hint about packing them, nothing in the project');

  // 11. 改名 in place: Enter saves.
  await $('art-more').click();
  assert.deepEqual(await page.locator('[data-testid="art-menu"] [role="menuitem"]').allInnerTexts(), ['改名', '在檔案總管打開資料夾', '匯出（帶出處）', '刪掉這張美術參考']);
  await $('art-rename').click();
  await $('art-board-rename').waitFor();
  assert.equal(await $('art-board-rename').inputValue(), '角色');
  await $('art-board-rename').fill('主角');
  await $('art-board-rename').press('Enter');
  await page.locator(`[data-testid="art-board-chip"][data-board="${boardId}"]`, { hasText: '主角' }).waitFor({ timeout: 5000 });
  assert.ok(readFileSync(path.join(profile, 'projects', projectId, 'shared', 'art-reference', 'sources.md'), 'utf8').includes('## 主角'));
  // Found by this smoke: the board's own view kept the old name (the export dialog said 角色); read again on a rename.
  await page.locator('[data-testid="art-board"] .board__head').waitFor();
  passed('the "⋯": 改名, 在檔案總管打開資料夾, 匯出（帶出處）, 刪掉這張美術參考; 改名 in place, Enter saves: the chip reads 主角');

  // 12. 匯出（帶出處）: HTML with the pictures inside, every reference with its source; only the chosen.
  await $('art-more').click();
  await $('art-export-open').click();
  await $('art-export').waitFor();
  assert.equal(Math.round((await $('art-export').boundingBox()).width), 520);
  assert.ok((await $('art-export').innerText()).startsWith('匯出「美術參考：主角」'));
  assert.ok((await $('art-export').innerText()).includes('每張參考都帶著出處、授權與「取它的哪一點」；授權不知道的照樣寫「不知道」。'));
  assert.deepEqual(await vermilion(), ['art-export-go'], 'one vermilion: 匯出');
  await shot('14-art-export');
  await $('art-export-go').click();
  const htmlFile = path.join(savedDir, '主角.html');
  for (let i = 0; i < 100 && !existsSync(htmlFile); i += 1) await sleep(100);
  await $('art-export').waitFor({ state: 'detached', timeout: 10_000 });
  const exported = readFileSync(htmlFile, 'utf8');
  for (const part of ['<h1>主角</h1>', 'from this computer (光.png) / 從你的電腦', '取它的光：逆光加暖色描邊；不取造型', 'https://portfolio.example.com/item/42', 'not known / 不知道', '這個網站預設不同意 AI 使用', 'data:image/png;base64,']) assert.ok(exported.includes(part), `${part} in the export`);
  assert.ok(!exported.includes(downloads), 'no path on this computer in the export');
  passed('匯出（帶出處）: the 520 px dialog, 匯出 the one vermilion; the HTML has the pictures inside and every source, licence (not known too) and what to take');

  // 13. 刪掉這張美術參考: no confirmation; the line says the pictures stay; 復原 brings the board back.
  await $('art-more').click();
  await $('art-delete-board').click();
  await $('art-board-deleted').waitFor({ timeout: 5000 });
  assert.equal(await page.locator('[data-testid="art-board-deleted"] span').innerText(), '已刪掉「美術參考：主角」；圖檔還在 art-reference 資料夾');
  assert.equal(await page.locator(`[data-testid="art-board-chip"][data-board="${boardId}"]`).count(), 0);
  assert.ok(existsSync(path.join(profile, 'projects', projectId, 'shared', 'art-reference', '光.png')), 'the pictures stay');
  await shot('15-art-board-deleted');
  await $('art-board-undo').click();
  await page.locator(`[data-testid="art-board"][data-board="${boardId}"]`).waitFor({ timeout: 5000 });
  assert.equal(await page.locator('[data-testid="art-card"]').count(), 6, 'back with its cards (the five and the ArtStation address)');
  passed('刪掉這張美術參考 asks nothing; 已刪掉「美術參考：主角」；圖檔還在 art-reference 資料夾 with 復原; the pictures stay; 復原 brings the board back with its cards');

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
console.log(exitCode === 0 ? `art screens: ${step} steps ok; pictures in ${shotsDir}` : 'art screens: FAILED');
process.exit(exitCode);
