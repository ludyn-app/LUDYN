// Checks "ask crew to fold these together" in the window with the real mouse: box selecting on the lesson map, the
// fold basket shared with the lesson list, the proposal panel, "Dismiss" changing nothing, "Apply" making one new
// lesson, the folded lesson's page, "Undo this fold", and folding the same lessons again.
//
//   node scripts/smoke-fold.mjs
//   node scripts/smoke-fold.mjs --shots <folder>
//
// The stand-in Claude Code on the side seat only (tests/fixtures/fake-cli.mjs, activity lesson-fold): no real CLI.
// Replaced: the folder picker.

import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import os from 'node:os';
import path from 'node:path';
import { parseArgs } from 'node:util';
import { electron } from './lib/electron.mjs';
import { backToFirstScreen } from './lib/first-screen.mjs';
import { filterShelf } from './lib/new-look.mjs';
import { lessonOnScreen } from './lib/lesson-map.mjs';

const root = path.resolve(import.meta.dirname, '..');
const { values: options } = parseArgs({ options: { shots: { type: 'string' } } });
const shotsDir = path.resolve(root, options.shots ?? path.join(os.tmpdir(), 'ludyn-fold-shots'));
mkdirSync(shotsDir, { recursive: true });
const workDir = mkdtempSync(path.join(os.tmpdir(), 'ludyn-fold-smoke-'));
const profile = path.join(workDir, 'profile');
const projectDir = path.join(workDir, 'lantern-game');
mkdirSync(projectDir, { recursive: true });
mkdirSync(profile, { recursive: true });
execFileSync('git', ['init', '-q', '-b', 'main'], { cwd: projectDir });
const fakeCli = path.join(root, 'tests', 'fixtures', 'fake-cli.mjs');
const bin = path.join(workDir, 'bin');
mkdirSync(bin);
writeFileSync(path.join(bin, 'claude.cmd'), ['@echo off', 'set "FAKECLI_PERSONA=claude"', `"${process.execPath}" "${fakeCli}" %*`, ''].join('\r\n'));
writeFileSync(path.join(profile, 'settings.jsonc'), JSON.stringify({ 'cli.claudeCodePath': path.join(bin, 'claude.cmd'), 'sideSeat.cli': 'claude-code' }));
// FAKECLI_FOLD_JUNK: the stand-in adds two groups LUDYN must throw away, so the panel says so.
const env = { ...process.env, LOCALAPPDATA: path.join(workDir, 'localappdata'), FAKECLI_FOLD_JUNK: '1' };
mkdirSync(env.LOCALAPPDATA, { recursive: true });
delete env.ELECTRON_RENDERER_URL;

let step = 0;
const passed = (text) => console.log(`  ok ${String(++step).padStart(2)}  ${text}`);
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
async function until(read, accept, what, timeoutMs = 15_000) {
  const deadline = Date.now() + timeoutMs;
  let last;
  do {
    last = await read();
    if (accept(last)) return last;
    await sleep(100);
  } while (Date.now() < deadline);
  throw new Error(`Timed out waiting for ${what}. Last: ${JSON.stringify(last)?.slice(0, 400)}`);
}

let app;
let page;
let access;
const $ = (testId) => page.locator(`[data-testid="${testId}"]`);
const shot = (name) => page.screenshot({ path: path.join(shotsDir, `${name}.png`) });
async function api(method, route, body) {
  const response = await fetch(access.baseUrl + route, {
    method,
    headers: { Authorization: `Bearer ${access.token}`, ...(body === undefined ? {} : { 'Content-Type': 'application/json' }) },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const text = await response.text();
  if (!response.ok) throw new Error(`${method} ${route} -> ${response.status} ${text}`);
  return text ? JSON.parse(text) : undefined;
}

let exitCode = 0;
try {
  app = await electron.launch({ executablePath: createRequire(import.meta.url)('electron'), args: [root, `--profile=${profile}`], env });
  page = await app.firstWindow();
  await page.locator('[data-testid="connection"][data-state="live"][data-ready="true"]').waitFor({ timeout: 20_000 });
  await page.evaluate(() => document.fonts.ready);
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setBounds({ x: 20, y: 10, width: 1400, height: 1000 }));
  access = await page.evaluate(() => window.ludynShell.getApiAccess());
  await app.evaluate(({ dialog }, chosen) => {
    dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [chosen] });
  }, projectDir);
  await $('add-project').click();
  // The first screen seats a member by itself; it is removed so the first screen this smoke checks is back.
  await backToFirstScreen(page);
  const project = (await api('GET', '/projects')).items[0];
  await api('POST', `/projects/${project.id}/topics`, { nameZh: '存檔' });
  await api('POST', `/projects/${project.id}/topics`, { nameZh: '戰鬥' });
  const add = async (claim, topic, more = {}) => (await api('POST', `/projects/${project.id}/lessons`, { claim, detail: `${claim}。細節寫在這裡。`, anchors: [{ type: 'topic', value: topic }], sources: [{ kind: 'user_said', ref: claim }], ...more })).lessonId;
  const boss = await add('戰鬥：Boss 二階段要換招', '戰鬥');
  const saves = [];
  saves.push(await add('存檔要在背景執行緒寫入', '存檔'));
  saves.push(await add('存檔寫入不要卡住主執行緒', '存檔', { anchors: [{ type: 'topic', value: '存檔' }, { type: 'path', value: 'src/save/**' }] }));
  saves.push(await add('存檔用背景執行緒，避免畫面卡頓', '存檔', { relates_to: [boss] }));
  const lessonRows = async () => (await api('GET', `/projects/${project.id}/shelf`)).items.map((one) => [one.id, one.version, one.trust, one.state]).sort();

  await $('open-shelf').click();
  await $('shelf').waitFor();
  await $('shelf-tab-map').click();
  await page.locator('[data-testid="lesson-map-canvas"][data-houses="4"]').waitFor({ timeout: 20_000 });
  await sleep(300);
  /** Where a lesson's house is on the screen. */
  const houseOnScreen = async (lessonId) => lessonOnScreen(page, await api('GET', `/projects/${project.id}/lesson-map`), lessonId);
  const count = async () => Number(await $('lesson-map-canvas').getAttribute('data-picked'));

  // 1. Shift+drag a box round the three 存檔 houses.
  const points = await Promise.all(saves.map(houseOnScreen));
  const bossAt = await houseOnScreen(boss);
  const left = Math.min(...points.map((p) => p.x)) - 14;
  const right = Math.max(...points.map((p) => p.x)) + 14;
  const top = Math.min(...points.map((p) => p.y)) - 14;
  const bottom = Math.max(...points.map((p) => p.y)) + 14;
  assert.ok(!(bossAt.x >= left && bossAt.x <= right && bossAt.y >= top && bossAt.y <= bottom), 'the Boss house is outside the box');
  await page.keyboard.down('Shift');
  await page.mouse.move(left, top);
  await page.mouse.down();
  await page.mouse.move(right, bottom, { steps: 10 });
  await $('lesson-map-boxing').waitFor();
  await shot('01-box-selecting');
  await page.mouse.up();
  await page.keyboard.up('Shift');
  await until(count, (n) => n === 3, 'three houses picked');
  assert.equal(await $('lesson-map-count').innerText(), '整併籃：3 則');
  await shot('02-basket-on-map');
  passed('Shift+drag: a dashed box; the 3 houses in it go into the basket, the corner says 整併籃：3 則');

  // 2. Ctrl+click the Boss house: in; again: out. Esc empties; "Box select" on: a plain drag picks.
  await page.keyboard.down('Control');
  await page.mouse.click(bossAt.x, bossAt.y);
  await until(count, (n) => n === 4, 'Boss added');
  await page.mouse.click(bossAt.x, bossAt.y);
  await until(count, (n) => n === 3, 'Boss taken out');
  await page.keyboard.up('Control');
  await page.keyboard.press('Escape');
  await until(count, (n) => n === 0, 'Esc empties the basket');
  await $('lesson-map-box').click();
  assert.equal(await $('lesson-map-box').getAttribute('aria-pressed'), 'true');
  await page.mouse.move(left, top);
  await page.mouse.down();
  await page.mouse.move(right, bottom, { steps: 10 });
  await page.mouse.up();
  await until(count, (n) => n === 3, 'a plain drag picks with Box select on');
  await $('lesson-map-box').click();
  passed('Ctrl+click puts one in and takes it out; Esc empties the basket; with 框選 on a plain drag picks');

  // 3. The same basket on the lesson list: 加入整併 / 從整併籃拿出來.
  await $('shelf-tab-lessons').click();
  await until(() => $('fold-basket-count').innerText(), (text) => text === '整併籃：3 則', 'the list basket says 3');
  const bossRow = page.locator('[data-testid="lesson"]', { hasText: 'Boss 二階段' });
  await bossRow.locator('[data-testid="lesson-fold-toggle"]').click();
  await until(() => $('fold-basket-count').innerText(), (text) => text === '整併籃：4 則', '4 in the basket');
  assert.equal(await bossRow.locator('[data-testid="lesson-fold-toggle"]').innerText(), '從整併籃拿出來');
  await shot('03-basket-on-list');
  await bossRow.locator('[data-testid="lesson-fold-toggle"]').click();
  await until(() => $('fold-basket-count').innerText(), (text) => text === '整併籃：3 則', 'back to 3');
  passed('the list shows the same basket (整併籃：3 則); 加入整併 adds the Boss lesson, 從整併籃拿出來 takes it out');

  // 4. Ask from the map: dialog, then the proposal panel; Dismiss changes nothing.
  await $('shelf-tab-map').click();
  await page.locator('[data-testid="lesson-map-canvas"][data-houses="4"]').waitFor();
  const before = await lessonRows();
  await $('lesson-map-ask').click();
  await $('fold-dialog').waitFor();
  assert.ok((await $('fold-estimate').innerText()).includes('會開 1 次臨時席'));
  await $('fold-start').click();
  await page.locator('[data-testid="fold-panel"][data-state="ready"]').waitFor({ timeout: 30_000 });
  assert.equal(await $('fold-group').count(), 1);
  assert.equal(await $('fold-originals').locator('li').count(), 3);
  assert.ok((await $('fold-will-make').innerText()).includes('套用後會建立一則新的心得'));
  await sleep(300);
  assert.equal(await $('fold-dropped').innerText(), 'LUDYN 丟掉了 2 組（用到這次沒選的心得，或同一則出現在兩組）。');
  await shot('04-proposal-panel');
  assert.deepEqual(await lessonRows(), before);
  await $('fold-dismiss').click();
  await $('fold-panel').waitFor({ state: 'detached' });
  assert.deepEqual(await lessonRows(), before);
  passed('請隊員整併 → the proposal panel (1 group, 3 on the left); 不要: the panel closes and no lesson changed');

  // 5. Again; change a word; Apply: 2 houses (Boss and the new one), the originals retired.
  await $('lesson-map-ask').click();
  await $('fold-start').click();
  await page.locator('[data-testid="fold-panel"][data-state="ready"]').waitFor({ timeout: 30_000 });
  await $('fold-claim').click();
  await page.keyboard.press('End');
  await page.keyboard.type('（已確認）');
  const claim = await $('fold-claim').inputValue();
  await $('fold-apply').click();
  await page.locator('[data-testid="fold-panel"][data-state="applied"]').waitFor();
  await page.locator('[data-testid="lesson-map-canvas"][data-shown="2"]').waitFor({ timeout: 15_000 });
  await sleep(400);
  await shot('05-after-apply');
  const made = (await api('GET', `/projects/${project.id}/shelf`)).items.find((one) => one.claim === claim);
  assert.ok(made, 'the new lesson has the words from the panel');
  assert.equal(made.trust, 'confirmed');
  for (const id of saves) assert.equal((await api('GET', `/lessons/${id}`)).trust, 'retired');
  passed('套用 with one word changed: the map has 2 houses; the new lesson is confirmed with the panel\'s words; the 3 originals are retired');

  // 6. The new lesson's page: no list of originals; the author is you and the proposal, which opens it.
  await $('fold-close').click();
  const madeAt = await houseOnScreen(made.id);
  await page.mouse.click(madeAt.x, madeAt.y);
  await $('lesson-panel').waitFor();
  assert.equal(await $('lesson-folded-into').count(), 0);
  const panelText = await $('lesson-panel').innerText();
  // No originals as children: no link to another lesson, no original's id. (Its sources and detail do quote their words: the
  // stand-in writes the detail from the claims, and these test sources are the claims.)
  for (const id of saves) assert.ok(!panelText.includes(id), 'no original id on the new lesson');
  assert.equal(await $('lesson-panel').locator('[data-testid="lesson-open"]').count(), 0);
  // The proposal is named in words; which one it is stays on the button.
  assert.equal(await $('lesson-fold-proposal').first().innerText(), '整併提案');
  assert.match(await $('lesson-fold-proposal').first().getAttribute('data-proposal'), /^fld_/);
  await shot('06-new-lesson');
  passed('the new lesson\'s page lists no originals; its author reads 你（整併提案）');

  // 7. An original opened: stays on its page, one line at the top.
  await $('lesson-close').click();
  await filterShelf(page, 'shelf-filter-trust', 'retired');
  await page.locator('[data-testid="lesson"]', { hasText: '存檔要在背景執行緒寫入' }).locator('[data-testid="lesson-open"]').click();
  await $('lesson-folded-into').waitFor();
  assert.equal(await $('lesson-folded-into').innerText(), `這則已整併到「${claim}」`);
  assert.equal(await $('lesson-claim').inputValue(), '存檔要在背景執行緒寫入', 'still on the original');
  // Proposal A: no Confirm, no Restore on a folded original; promote, delete and comparing versions stay.
  assert.equal(await $('lesson-confirm').count(), 0);
  assert.equal(await $('lesson-restore').count(), 0);
  assert.equal(await $('lesson-promote').count(), 1);
  assert.equal(await $('lesson-delete').count(), 1);
  await shot('07-original-opened');
  passed('an original opened: still its own page, with 這則已整併到「…」 at the top; no 確認 or 還原成這版, 提升到共識簿 and 刪除 still there');

  // 8. Undo from the proposal (opened from the new lesson's author), then fold the same three again from the list.
  await $('lesson-close').click();
  await filterShelf(page, 'shelf-filter-trust', '');
  await page.locator('[data-testid="lesson"]', { hasText: claim }).locator('[data-testid="lesson-open"]').click();
  await $('lesson-fold-proposal').first().click();
  await page.locator('[data-testid="fold-panel"][data-state="applied"]').waitFor();
  await sleep(300);
  await shot('09-proposal-from-author');
  // One original is changed after the fold was applied (confirmed again by hand): undo leaves it alone and says so.
  await api('POST', `/lessons/${saves[0]}/trust`, { trust: 'confirmed' });
  await $('fold-undo').click();
  await page.locator('[data-testid="fold-panel"][data-state="undone"]').waitFor();
  await $('fold-undone').waitFor();
  assert.equal(await page.locator('[data-testid="fold-note"][data-code="original-changed"]').innerText(), '這則沒有復原：「存檔要在背景執行緒寫入」在套用後被改過');
  await sleep(300);
  await shot('10-undone-with-note');
  await page.locator('[data-testid="lesson-map-canvas"][data-shown="4"]').waitFor({ timeout: 15_000 });
  for (const id of saves) assert.notEqual((await api('GET', `/lessons/${id}`)).trust, 'retired');
  passed('the author link opens that proposal; 復原這次整併: the originals are back, the one changed by hand left alone with 這則沒有復原：…; the panel says it was undone');
  await $('fold-close').click();
  await $('shelf-tab-lessons').click();
  for (const text of ['存檔要在背景執行緒寫入', '存檔寫入不要卡住主執行緒', '存檔用背景執行緒，避免畫面卡頓']) await page.locator('[data-testid="lesson"]', { hasText: text }).locator('[data-testid="lesson-fold-toggle"]').click();
  await until(() => $('fold-basket-count').innerText(), (text) => text === '整併籃：3 則', '3 in the basket again');
  await $('fold-basket-ask').click();
  await $('fold-start').click();
  await page.locator('[data-testid="fold-panel"][data-state="ready"]').waitFor({ timeout: 30_000 });
  await $('fold-apply').click();
  await page.locator('[data-testid="fold-panel"][data-state="applied"]').waitFor();
  await $('fold-close').click();
  await $('shelf-tab-lessons').click();
  await filterShelf(page, 'shelf-filter-trust', 'retired');
  await until(() => page.locator('[data-testid="lesson"]').count(), (n) => n === 4, '4 retired lessons');
  assert.equal(await $('lesson-fold-undone').count(), 1);
  assert.ok((await $('lesson-fold-undone').innerText()).includes('的整併建立，之後已復原'));
  await shot('08-retired-after-refold');
  passed('fold → undo → fold again: 狀態：退役 lists the 3 originals and the first new lesson, marked 這則由…的整併建立，之後已復原');
} catch (error) {
  exitCode = 1;
  console.error(error);
  await page?.screenshot({ path: path.join(shotsDir, 'failure.png') }).catch(() => undefined);
} finally {
  await app?.close().catch(() => undefined);
}
console.log(exitCode === 0 ? `\n${step} checks passed. Screenshots: ${shotsDir}` : `\n${step} checks passed before the failure.\nFAILED`);
process.exit(exitCode);
