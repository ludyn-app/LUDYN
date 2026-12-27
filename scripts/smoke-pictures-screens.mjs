// A turn-in's pictures, with the mouse: the turn-in card on My Desk with its pictures (measured: four to a row, two
// rows at most), the large view (Esc, a click beside it, the arrow keys, nothing else), the waiver in the quest log
// (behind "⋯" when never refused, open at once after a refusal for no picture) and the trail line "免附圖：{reason}"
// afterwards.
//
//   node scripts/smoke-pictures-screens.mjs
//   node scripts/smoke-pictures-screens.mjs --shots <folder>
//
// Members are added without starting a CLI and turn in through the member tool route; nothing real is started.

import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import os from 'node:os';
import path from 'node:path';
import { parseArgs } from 'node:util';
import { electron } from './lib/electron.mjs';
import { pngBytes } from '../tests/fixtures/picture.mjs';
import { pressDesk } from './lib/new-look.mjs';

const root = path.resolve(import.meta.dirname, '..');
const { values: options } = parseArgs({ options: { shots: { type: 'string' } } });
const shotsDir = path.resolve(root, options.shots ?? path.join(os.tmpdir(), 'ludyn-pictures-screens'));
mkdirSync(shotsDir, { recursive: true });
const work = mkdtempSync(path.join(os.tmpdir(), 'ludyn-pictures-screens-'));
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
let step = 0;
const passed = (text) => console.log(`  ok ${String(++step).padStart(2)}  ${text}`);

const project = path.join(work, '圖片 遊戲');
mkdirSync(path.join(project, 'shots'), { recursive: true });
// Eight pictures of different shapes (wide, tall, square, the 64×64 smallest), in a folder with a space and Chinese.
const sizes = [[320, 180], [64, 64], [120, 400], [800, 600], [200, 200], [640, 120], [96, 128], [300, 225]];
const files = sizes.map(([width, height], index) => {
  const name = `shots/第${index + 1}張 ${width}x${height}.png`;
  writeFileSync(path.join(project, name), pngBytes(width, height));
  return name;
});
const profile = path.join(work, 'profile');
mkdirSync(profile, { recursive: true });
// Every CLI LUDYN knows points at the stand-in, so nothing real can ever be picked.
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
async function launch() {
  const env = { ...process.env, LOCALAPPDATA: path.join(work, 'localappdata') };
  for (const name of Object.keys(env)) if (name.toUpperCase() === 'PATH') env.PATH = `${bin};${env[name]}`;
  for (const name of Object.keys(env)) if (name.toUpperCase() === 'PATH' && name !== 'PATH') delete env[name];
  delete env.ELECTRON_RENDERER_URL;
  app = await electron.launch({ executablePath: createRequire(import.meta.url)('electron'), args: [root, `--profile=${profile}`], env, timeout: 60_000 });
  page = await app.firstWindow({ timeout: 30_000 });
  await page.locator('[data-testid="connection"][data-state="live"][data-ready="true"]').waitFor({ timeout: 20_000 });
  await page.evaluate(() => document.fonts.ready);
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setBounds({ x: 20, y: 10, width: 1400, height: 900 }));
  access = await page.evaluate(() => window.ludynShell.getApiAccess());
}
const $ = (testId) => page.locator(`[data-testid="${testId}"]`);
/** A picture; the Windows user name is shown as <user>. */
const shot = async (name, locator) => {
  const user = os.userInfo().username;
  await page.evaluate((user) => {
    const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
    for (let node = walker.nextNode(); node; node = walker.nextNode()) if (node.nodeValue.includes(user)) node.nodeValue = node.nodeValue.split(user).join('<user>');
  }, user);
  await (locator ?? page).screenshot({ path: path.join(shotsDir, `${name}.png`) });
};
const tool = async (memberId, name, body) => {
  const answer = await api('POST', `/members/${memberId}/tools/${name}`, body);
  return answer;
};

let exitCode = 0;
try {
  await launch();
  const projectId = (await api('POST', '/projects', { folderPath: project })).id;
  const engineer = (await api('POST', `/projects/${projectId}/members`, { roleId: 'engineer', cli: 'claude-code', name: '程式' })).id;
  await page.reload();
  await page.locator('[data-testid="connection"][data-state="live"][data-ready="true"]').waitFor({ timeout: 20_000 });
  if ((await $('open-project').count()) > 0) await $('open-project').first().click();

  // 1. A turn-in with eight pictures: the card on My Desk, four to a row, two rows, the fixed line under them.
  const shop = (await api('POST', `/members/${engineer}/quests`, { title: '商店頁', text: '做商店頁' })).id;
  const turnedIn = await tool(engineer, 'hand_over', { quest_id: shop, kind: 'done', files, note: '商店頁做好了，附八張圖。' });
  assert.equal(turnedIn.ok, true, JSON.stringify(turnedIn));
  if ((await $('desk-panel').count()) === 0) await pressDesk(page);
  await $('desk-panel').waitFor();
  const strip = page.locator('[data-testid="desk-panel"] [data-testid="handover-pictures"]').first();
  await strip.waitFor({ timeout: 15_000 });
  const thumbs = strip.locator('[data-testid="handover-picture"]');
  assert.equal(await thumbs.count(), 8);
  await page.waitForFunction(() => [...document.querySelectorAll('[data-testid="desk-panel"] [data-testid="handover-picture"] img')].length === 8 && [...document.querySelectorAll('[data-testid="desk-panel"] [data-testid="handover-picture"] img')].every((img) => img.complete && img.naturalWidth > 0), null, { timeout: 15_000 });
  // The paper is put on the desk with a movement: measured once it lies still.
  await strip.evaluate((section) => { const all = []; for (let one = section; one; one = one.parentElement) all.push(...one.getAnimations().filter((moving) => moving.effect?.getComputedTiming().endTime !== Infinity).map((moving) => moving.finished.catch(() => {}))); return Promise.all(all).then(() => undefined); });
  const measured = await strip.evaluate((section) => {
    const boxes = [...section.querySelectorAll('[data-testid="handover-picture"]')].map((button) => button.getBoundingClientRect());
    const grid = section.querySelector('.handpics__grid').getBoundingClientRect();
    // The paper lies a little askew on the desk, so one row's pictures differ by a px or so: a new row starts half a
    // picture lower.
    const rows = [];
    for (const box of boxes) if (!rows.some((top) => Math.abs(top - box.top) < box.height / 2)) rows.push(box.top);
    return {
      gridWidth: Math.round(grid.width * 10) / 10,
      thumb: boxes.map((box) => ({ left: Math.round(box.left * 10) / 10, top: Math.round(box.top * 10) / 10, width: Math.round(box.width * 10) / 10, height: Math.round(box.height * 10) / 10 })),
      rows: rows.length,
      perRow: rows.map((top) => boxes.filter((box) => Math.abs(top - box.top) < box.height / 2).length),
      caption: section.querySelector('[data-testid="handover-pictures-caption"]').innerText,
      name: section.querySelector('.handpics__name').innerText,
    };
  });
  writeFileSync(path.join(shotsDir, 'measure-desk-strip.json'), JSON.stringify(measured, null, 2));
  assert.deepEqual(measured.perRow, [4, 4], JSON.stringify(measured));
  assert.equal(measured.caption, 'LUDYN 只確認這是讀得出來的圖，沒有看過內容；做得對不對要你看。');
  assert.equal(measured.name, '交件附圖');
  passed(`desk card: 8 pictures in ${measured.rows} rows of ${measured.perRow.join(' and ')}; grid ${measured.gridWidth}px, each about ${measured.thumb[0].width}x${measured.thumb[0].height}px`);
  await shot('01-desk-turn-in-pictures', page.locator('[data-testid="desk-panel"]'));

  // 2. The large view: over the whole window; arrows change picture, another key does nothing, Esc closes; a click
  //    beside the picture closes too; no button or text box inside it.
  await thumbs.nth(0).click();
  const viewer = $('handover-picture-viewer');
  await viewer.waitFor();
  const large = $('handover-picture-large');
  await large.waitFor();
  const cover = await viewer.evaluate((node) => {
    const box = node.getBoundingClientRect();
    return { left: box.left, top: box.top, width: box.width, height: box.height, viewW: innerWidth, viewH: innerHeight, controls: node.querySelectorAll('button, input, textarea, select, a').length };
  });
  assert.deepEqual([cover.left, cover.top, cover.width, cover.height, cover.controls], [0, 0, cover.viewW, cover.viewH, 0], JSON.stringify(cover));
  assert.equal(await large.getAttribute('data-number'), '1');
  // Filled to the window in its own proportions (2026-11-29): a small picture is enlarged, nothing cut or stretched.
  const fills = async (width, height) => {
    await page.waitForFunction(() => document.querySelector('[data-testid="handover-picture-large"]')?.style.width !== '', null, { timeout: 5000 });
    return large.evaluate((img, [width, height]) => {
      const box = img.getBoundingClientRect();
      const space = [innerWidth - 48, innerHeight - 48];
      const scale = Math.min(space[0] / width, space[1] / height);
      return { shown: [Math.round(box.width), Math.round(box.height)], ideal: [width * scale, height * scale], inside: box.left >= 0 && box.top >= 0 && box.right <= innerWidth && box.bottom <= innerHeight };
    }, [width, height]);
  };
  const sizes1 = await fills(320, 180);
  assert.ok(Math.abs(sizes1.shown[0] - sizes1.ideal[0]) <= 1 && Math.abs(sizes1.shown[1] - sizes1.ideal[1]) <= 1 && sizes1.inside, JSON.stringify(sizes1));
  await shot('02-large-view-first');
  await page.keyboard.press('ArrowRight');
  await page.keyboard.press('ArrowRight');
  await page.locator('[data-testid="handover-picture-large"][data-number="3"]').waitFor();
  const sizes3 = await fills(120, 400);
  assert.ok(Math.abs(sizes3.shown[0] - sizes3.ideal[0]) <= 1 && Math.abs(sizes3.shown[1] - sizes3.ideal[1]) <= 1 && sizes3.inside, JSON.stringify(sizes3));
  await shot('03-large-view-third-tall');
  await page.keyboard.press('ArrowLeft');
  await page.locator('[data-testid="handover-picture-large"][data-number="2"]').waitFor();
  const sizes2 = await fills(64, 64);
  assert.ok(Math.abs(sizes2.shown[0] - sizes2.ideal[0]) <= 1 && Math.abs(sizes2.shown[1] - sizes2.ideal[1]) <= 1 && sizes2.inside, JSON.stringify(sizes2));
  await shot('03b-large-view-smallest-64');
  writeFileSync(path.join(shotsDir, 'measure-large-view.json'), JSON.stringify({ '320x180': sizes1, '120x400': sizes3, '64x64': sizes2 }, null, 2));
  await page.keyboard.press('a');
  await page.keyboard.press('Enter');
  await sleep(200);
  assert.equal(await large.getAttribute('data-number'), '2', 'other keys do nothing');
  assert.equal(await viewer.count(), 1, 'and do not close it');
  await page.keyboard.press('Escape');
  await viewer.waitFor({ state: 'detached' });
  await thumbs.nth(7).click();
  await viewer.waitFor();
  await page.mouse.click(8, 8);
  await viewer.waitFor({ state: 'detached' });
  passed(`large view: whole window, no controls; filled in proportion (320x180 -> ${sizes1.shown.join('x')}, 120x400 -> ${sizes3.shown.join('x')}, 64x64 -> ${sizes2.shown.join('x')}); arrows move; a and Enter do nothing; Esc and a click beside close`);

  // 3. The waiver, never refused: behind "⋯" in the quest log, one item, then the reason; the trail says it.
  const save = (await api('POST', `/members/${engineer}/quests`, { title: '存檔系統', text: '做存檔' })).id;
  // My Desk is a side panel over the page: closed first, so the quest log is not under it.
  await $('desk-close').click();
  await $('desk-panel').waitFor({ state: 'detached' });
  await $('open-quests').click();
  await $('quest-log').waitFor();
  await page.locator(`[data-testid="quest-row"][data-quest="${save}"] [data-testid="quest-open"]`).click();
  await $('quest-detail').waitFor();
  assert.equal(await $('picture-waive').count(), 0, 'never refused: not open');
  const more = $('quest-more-button');
  assert.equal(await more.getAttribute('aria-label'), '其他動作');
  await more.click();
  assert.equal(await page.locator('[data-testid="quest-more"] [role="menuitem"]').count(), 1, 'one item only');
  await shot('04-quest-more-menu', $('quest-detail'));
  await $('quest-more-waive').click();
  await $('picture-waive-reason').fill('這件只改文字，沒有畫面可以截。');
  await shot('05-waive-reason', $('quest-detail'));
  await $('picture-waive-go').click();
  // Fixed on 2026-11-29: the open detail is read again at once after the waiver, without closing it.
  await page.locator('[data-testid="quest-detail"]', { hasText: '免附圖：這件只改文字，沒有畫面可以截。' }).waitFor({ timeout: 5000 });
  await $('picture-waive').waitFor({ state: 'detached', timeout: 5000 });
  assert.equal(await $('quest-more').count(), 0, 'and no "⋯" either');
  assert.equal((await api('GET', `/quests/${save}`)).picture.waived, true, 'core took the waiver');
  await shot('06-waived-trail', $('quest-detail'));
  const noPicture = await tool(engineer, 'hand_over', { quest_id: save, kind: 'done', note: '改好了，這件不附圖。' });
  assert.equal(noPicture.ok, true, JSON.stringify(noPicture));
  assert.notEqual(noPicture.result.result, 'refused', 'waived: taken without a picture');
  passed('waiver: behind "⋯" (其他動作, one item), the reason; the trail line at once, form and "⋯" gone, without closing the detail; then a turn-in without a picture is taken');

  // 4. Refused for having no picture: the waiver is open at once.
  const music = (await api('POST', `/members/${engineer}/quests`, { title: '配樂', text: '做配樂' })).id;
  const refused = await tool(engineer, 'hand_over', { quest_id: music, kind: 'done', note: '配樂好了。' });
  assert.equal(refused.result?.result ?? refused.result, 'refused', JSON.stringify(refused));
  await page.locator(`[data-testid="quest-row"][data-quest="${music}"] [data-testid="quest-open"]`).click();
  await page.locator('[data-testid="quest-detail-title"]', { hasText: '配樂' }).waitFor();
  await $('picture-waive').waitFor({ timeout: 10_000 });
  await shot('07-refused-waiver-open', $('quest-detail'));
  // A refusal naming a long file name with no spaces (Chinese and a long address-like name): it wraps, no sideways scroll.
  const longName = `shots/${'很長的檔名沒有空白'.repeat(8)}-https___example.com_${'a'.repeat(80)}.png`;
  writeFileSync(path.join(project, longName), pngBytes(40, 40));
  const tooSmall = await tool(engineer, 'hand_over', { quest_id: music, kind: 'done', files: [longName], note: '再交一次。' });
  assert.equal(tooSmall.result?.result ?? tooSmall.result, 'refused', JSON.stringify(tooSmall));
  // The open detail grows the new refusal on its own (fixed 2026-11-29): every change core announces reads it again.
  await page.locator('[data-testid="quest-detail"]', { hasText: '太小' }).waitFor({ timeout: 5000 });
  // No sideways scroll bar anywhere in the detail (no tolerance): an element shows one when it may scroll sideways
  // (overflow-x auto or scroll) and its content is wider; the text itself must wrap inside its box.
  const overflow = await $('quest-detail').evaluate((node) => {
    const scrollsSideways = (element) => ['auto', 'scroll'].includes(getComputedStyle(element).overflowX) && element.scrollWidth > element.clientWidth;
    const bars = [node, ...node.querySelectorAll('*')].filter(scrollsSideways).map((element) => element.className || element.tagName);
    // Each entry's body must fit the detail's width as laid out (offsetWidth: not changed by the tilt), and its text
    // must not run past its own box: a text that does not wrap would widen the entry, and the detail would cut it off.
    const texts = [...node.querySelectorAll('.trailentry__body')].filter((element) => element.offsetWidth > node.clientWidth || element.scrollWidth > element.clientWidth).map((element) => `${element.className} ${element.offsetWidth}/${node.clientWidth}`);
    return { detail: [node.scrollWidth, node.clientWidth], overflowX: getComputedStyle(node).overflowX, bars, textsWiderThanTheirBox: texts };
  });
  writeFileSync(path.join(shotsDir, 'measure-refusal-wrap.json'), JSON.stringify(overflow, null, 2));
  assert.ok(overflow.bars.length === 0 && overflow.textsWiderThanTheirBox.length === 0, JSON.stringify(overflow));
  const tilt = await page.evaluate(() => ({
    trail: [...document.querySelectorAll('[data-testid="quest-detail"] [data-testid="stamp"]')].map((entry) => [entry.className, getComputedStyle(entry).transform]),
  }));
  writeFileSync(path.join(shotsDir, 'measure-trail-tilt.json'), JSON.stringify(tilt, null, 2));
  assert.ok(tilt.trail.length >= 3 && tilt.trail.every(([name, transform]) => name === 'trailentry' && transform === 'none'), JSON.stringify(tilt.trail));
  // The rubber-stamp labels keep their tilt: checked in smoke-new-look.mjs, where a result is on the quest log (a quest
  // under way has no stamp since the ticket look, 2026-12-19).
  await shot('08-refused-long-name-wraps', $('quest-detail'));
  passed('refused for no picture: the waiver is open at once; a second refusal shows in the open detail; a long file name with no spaces wraps; no sideways scroll; trail entries straight, rubber-stamp labels still tilted');
} catch (error) {
  exitCode = 1;
  console.error(error);
  try {
    await shot('zz-failure');
  } catch {
    // no window to take a picture of
  }
} finally {
  await app?.close().catch(() => {});
}
console.log(exitCode === 0 ? `pictures screens: ${step} steps ok; pictures in ${shotsDir}` : 'pictures screens: FAILED');
process.exit(exitCode);
