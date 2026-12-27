// The ideas page: writing one scrap after another, and pictures. A paste is a paste event made in the page, so the
// clipboard of whoever runs this is not touched. Stand-in CLIs only.
//   node scripts/smoke-ideas-feel.mjs [--shots <folder>]
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync } from 'node:fs';
import { createRequire } from 'node:module';
import os from 'node:os';
import path from 'node:path';
import { parseArgs } from 'node:util';
import { electron } from './lib/electron.mjs';
import { pngBytes } from '../tests/fixtures/picture.mjs';
import { standInClis } from './lib/stand-ins.mjs';
import { pressDesk, toProject } from './lib/new-look.mjs';

const root = path.resolve(import.meta.dirname, '..');
const { values: options } = parseArgs({ options: { shots: { type: 'string' } } });
const work = mkdtempSync(path.join(os.tmpdir(), 'ludyn-ideas-feel-'));
const shotsDir = path.resolve(root, options.shots ?? path.join(work, 'shots'));
const profile = path.join(work, 'profile');
const game = path.join(work, 'game');
for (const folder of [shotsDir, profile, game, path.join(work, 'local')]) mkdirSync(folder, { recursive: true });
standInClis(work, profile);
const env = { ...process.env, LOCALAPPDATA: path.join(work, 'local') };
delete env.ELECTRON_RENDERER_URL;
let step = 0;
const passed = (text) => console.log(`  ok ${String(++step).padStart(2)}  ${text}`);
let exitCode = 0;
let app;
let win;
let api;
const $ = (id) => win.locator(`[data-testid="${id}"]`);
const shot = (name) => win.screenshot({ path: path.join(shotsDir, `${name}.png`) });
const until = async (read, what, ms) => {
  const end = Date.now() + ms;
  for (;;) {
    const got = await read();
    if (got) return got;
    if (Date.now() > end) throw new Error(`timed out: ${what}`);
    await new Promise((resolve) => setTimeout(resolve, 200));
  }
};
const live = () => win.locator('[data-testid="connection"][data-state="live"][data-ready="true"]').waitFor({ timeout: 30_000 });
async function launch() {
  app = await electron.launch({ executablePath: createRequire(import.meta.url)('electron'), args: [root, `--profile=${profile}`], env, timeout: 60_000 });
  win = await app.firstWindow({ timeout: 30_000 });
  await live();
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setContentSize(1366, 768));
  const access = await win.evaluate(() => window.ludynShell.getApiAccess());
  api = async (method, route, body) => {
    const response = await fetch(access.baseUrl + route, { method, headers: { Authorization: `Bearer ${access.token}`, 'Content-Type': 'application/json' }, body: body === undefined ? undefined : JSON.stringify(body) });
    const text = await response.text();
    if (!response.ok) throw new Error(`${method} ${route} -> ${response.status} ${text}`);
    return text ? JSON.parse(text) : null;
  };
}
const pile = (name) => win.locator(`[data-testid="pile"][data-name="${name}"]`);
const card = (title) => win.locator('[data-testid="scrap"]', { hasText: title });
const png = (width = 240, height = 160) => Buffer.from(pngBytes(width, height)).toString('base64');
/** A picture pasted into whatever has the keyboard; with text, as a spreadsheet's copy has. */
const paste = (data, type = 'image/png', text = '') =>
  win.evaluate(
    ({ data, type, text }) => {
      const transfer = new DataTransfer();
      if (text) transfer.setData('text/plain', text);
      transfer.items.add(new File([Uint8Array.from(atob(data), (c) => c.charCodeAt(0))], 'a', { type }));
      (document.activeElement ?? document.body).dispatchEvent(new ClipboardEvent('paste', { clipboardData: transfer, bubbles: true, cancelable: true }));
    },
    { data, type, text },
  );
const size = async (width, height) => {
  await app.evaluate(({ BrowserWindow }, [w, h]) => BrowserWindow.getAllWindows()[0].setContentSize(w, h), [width, height]);
  await new Promise((resolve) => setTimeout(resolve, 400));
};
try {
  await launch();
  await api('PATCH', '/settings?scope=global', { values: { 'language.interface': 'zh-TW' } });
  const project = await api('POST', '/projects', { folderPath: game });
  await api('PATCH', `/projects/${project.id}`, { name: '星塵小鎮', isOpen: true });
  await api('POST', `/projects/${project.id}/members`, { roleId: 'engineer', cli: 'claude-code', name: '阿澈' });
  for (const name of ['戰鬥', '也許']) await api('POST', `/projects/${project.id}/piles`, { name });
  const board = () => api('GET', `/projects/${project.id}/bench`);
  const scraps = async (name) => (await board()).piles.find((one) => one.name === name).scraps;
  await win.reload();
  await live();
  await toProject(win);
  await $('open-bench').click();
  await pile('戰鬥').waitFor();

  // 1. Writing on.
  await pile('戰鬥').locator('[data-testid="pile-new-open"]').click();
  const box = pile('戰鬥').locator('[data-testid="pile-new-scrap"]');
  await box.pressSequentially('一種鏟子');
  // An Enter that chooses a word in an input method puts nothing on the pile.
  await box.evaluate((element) => element.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', isComposing: true, bubbles: true, cancelable: true })));
  await new Promise((resolve) => setTimeout(resolve, 400));
  assert.equal((await scraps('戰鬥')).length, 0);
  await box.press('Shift+Enter');
  await box.pressSequentially('第二行');
  await box.press('Enter');
  await card('一種鏟子').waitFor();
  assert.equal(await box.inputValue(), '', 'the box is empty and still there');
  await box.pressSequentially('兩種鏟子');
  await box.press('Enter');
  await card('兩種鏟子').waitFor();
  assert.deepEqual((await scraps('戰鬥')).map((one) => one.body.split(String.fromCharCode(10))), [['一種鏟子', '第二行'], ['兩種鏟子']]);
  // Core slow: two presses make one scrap, and what is typed meanwhile stays.
  await win.evaluate(() => {
    const real = window.fetch;
    window.fetch = async (...args) => {
      if (String(args[0]).endsWith('/scraps') && args[1]?.method === 'POST') await new Promise((resolve) => setTimeout(resolve, 500));
      return real(...args);
    };
  });
  await box.pressSequentially('三種鏟子');
  await box.press('Enter');
  await box.press('Enter');
  await box.pressSequentially('還在寫');
  await card('三種鏟子').waitFor();
  await new Promise((resolve) => setTimeout(resolve, 800));
  assert.equal((await scraps('戰鬥')).filter((one) => one.title === '三種鏟子').length, 1);
  assert.equal(await box.inputValue(), '還在寫');
  // An Esc that only leaves the choosing of a word.
  await box.evaluate((element) => element.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', isComposing: true, bubbles: true, cancelable: true })));
  assert.equal(await box.inputValue(), '還在寫');
  await box.fill('');
  await size(860, 540);
  await box.scrollIntoViewIfNeeded();
  await shot('06-write-860');
  await size(1366, 768);
  passed('writing on: Enter puts it on the pile and starts the next, Shift+Enter breaks the line, an input method keeps its Enter');

  // 2. Pasted while one is being written: it goes on that one.
  await paste(png());
  await $('pile-new-pictures').waitFor();
  assert.equal((await scraps('戰鬥')).length, 3, 'nothing yet');
  await box.pressSequentially('有圖的');
  await box.press('Enter');
  await card('有圖的').locator('[data-testid="scrap-cover"] img').waitFor({ timeout: 10_000 });
  await box.press('Escape');

  // 3. Pasted over a pile: a new scrap there, in view, which can be taken back.
  await pile('也許').hover();
  await paste(png(300, 200), 'image/png', 'some text');
  await new Promise((resolve) => setTimeout(resolve, 400));
  assert.equal((await scraps('也許')).length, 0, 'text on the clipboard is pasted as usual');
  await paste(png(300, 200));
  await pile('也許').locator('[data-testid="scrap-cover"] img').waitFor({ timeout: 10_000 });
  assert.equal((await scraps('也許'))[0].title, '貼上的圖');
  await shot('01-pasted');
  await $('bench-paste-undo').click();
  await until(async () => (await scraps('也許')).length === 0, 'taken back', 5000);
  await paste(png(300, 200));
  await pile('也許').locator('[data-testid="scrap-cover"] img').waitFor({ timeout: 10_000 });
  // Pasted in 霧莉's column, or with My Desk open, it is not this page's.
  await $('open-outside').click();
  await $('outside-box').click();
  await paste(png(300, 200));
  await $('open-outside').click();
  await pressDesk(win);
  await $('desk-panel').waitFor();
  await win.evaluate(() => document.activeElement?.blur());
  await paste(png(300, 200));
  await $('desk-close').click();
  await new Promise((resolve) => setTimeout(resolve, 600));
  assert.equal((await scraps('也許')).length, 1);
  // What cannot be taken says why.
  await paste(Buffer.from('%PDF').toString('base64'), 'application/pdf');
  await $('bench-problem').waitFor();
  assert.equal(await $('bench-problem').innerText(), '這種檔案不能貼');
  passed('a picture pasted over a pile is a new scrap there with it as the cover, which can be taken back; text is left alone');

  // 4. On an open scrap; another cover; behind a dialog nothing.
  await card('貼上的圖').locator('[data-testid="scrap-open"]').click();
  await $('scrap-panel').waitFor();
  await paste(png(200, 200));
  await until(async () => (await scraps('也許'))[0].pictures.length === 2, 'two pictures', 8000);
  await $('scrap-picture-cover').nth(1).click();
  await until(async () => (await scraps('也許'))[0].pictures[1].cover, 'the other cover', 8000);
  assert.equal(await $('bench-pasted').count(), 0, 'something was added: no longer only a paste to take back');
  await $('scrap-pictures').scrollIntoViewIfNeeded();
  // Beside the piles when there is room, in turns when there is not.
  const beside = await win.evaluate(() => ({ panel: document.querySelector('[data-testid="scrap-panel"]').getBoundingClientRect().left, piles: document.querySelector('[data-testid="bench-piles"]').getBoundingClientRect().right }));
  assert.ok(beside.piles <= beside.panel, JSON.stringify(beside));
  await shot('02-panel');
  await size(860, 540);
  assert.equal(await $('bench-piles').isVisible(), false);
  await shot('07-panel-860');
  await size(1366, 768);
  await $('scrap-close').click();
  await $('bench-tidy').click();
  await win.locator('[role="dialog"]').waitFor();
  await paste(png());
  await new Promise((resolve) => setTimeout(resolve, 600));
  assert.equal((await scraps('也許')).length, 1);
  await win.keyboard.press('Escape');
  passed('on an open scrap it is added to it; a click makes it the cover; behind a dialog nothing is pasted');

  // 5. Tags.
  await card('一種鏟子').locator('[data-testid="scrap-open"]').click();
  const tagBox = $('scrap-tag-new');
  await tagBox.fill('戰鬥');
  await tagBox.evaluate((element) => element.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', isComposing: true, bubbles: true, cancelable: true })));
  await new Promise((resolve) => setTimeout(resolve, 300));
  assert.equal(await card('一種鏟子').locator('[data-testid="scrap-tag"]').count(), 0);
  await tagBox.press('Enter');
  await card('一種鏟子').locator('[data-testid="scrap-tag"]').waitFor({ timeout: 5000 });
  await tagBox.fill('美術');
  await tagBox.press('Enter');
  await until(async () => (await card('一種鏟子').locator('[data-testid="scrap-tag"]').count()) === 2, 'two tags', 5000);
  const colours = await card('一種鏟子').locator('[data-testid="scrap-tag"]').evaluateAll((list) => list.map((one) => getComputedStyle(one).backgroundColor));
  assert.equal(new Set(colours).size, 2, 'a new tag has a colour of its own');
  await $('scrap-close').click();
  await $('bench-tag-filter').selectOption('美術');
  assert.equal(await $('scrap').count(), 1);
  await $('bench-tag-filter').selectOption('');
  // Suggested ones: dashed; one kept by a click, the rest refused together.
  await $('bench-tidy').click();
  for (const want of ['same-thing', 'another-pile', 'retitle']) await win.locator(`[data-testid="tidy-want"][data-want="${want}"]`).uncheck();
  await win.locator('[data-testid="tidy-want"][data-want="tags"]').check();
  await $('tidy-start').click();
  await $('bench-suggested-tags').waitFor({ timeout: 30_000 });
  assert.match(await $('bench-suggested-tags').innerText(), /建議了 5 個標籤/);
  const maybe = card('兩種鏟子').locator('[data-testid="scrap-tag-suggested"]');
  assert.equal(await maybe.evaluate((one) => getComputedStyle(one).borderTopStyle), 'dashed');
  await shot('03-suggested');
  await maybe.click();
  await card('兩種鏟子').locator('[data-testid="scrap-tag"]', { hasText: '鏟子' }).waitFor();
  await $('bench-tags-none').click();
  await $('bench-suggested-tags').waitFor({ state: 'detached', timeout: 5000 });
  assert.equal(await $('scrap-tag-suggested').count(), 0);
  passed('tags: named with Enter, each new one its own colour, a list to show only one; suggested ones are dashed until kept');

  // 6. Dragging.
  const ids = async (name) => (await scraps(name)).map((one) => one.title);
  const middle = async (locator) => {
    const box = await locator.boundingBox();
    return { x: box.x + box.width / 2, y: box.y + box.height / 2, top: box.y, height: box.height };
  };
  const from = await middle(card('一種鏟子').locator('[data-testid="scrap-open"]'));
  // Less than 6 px is a click.
  await win.mouse.move(from.x, from.y);
  await win.mouse.down();
  await win.mouse.move(from.x + 4, from.y);
  assert.equal(await win.locator('.bench__lift').count(), 0);
  await win.mouse.up();
  await $('scrap-panel').waitFor();
  await $('scrap-close').click();
  await win.mouse.move(from.x, from.y);
  await win.mouse.down();
  await win.mouse.move(from.x + 20, from.y + 5, { steps: 4 });
  const to = await middle(card('貼上的圖'));
  await win.mouse.move(to.x, to.top + to.height - 6, { steps: 8 });
  await pile('也許').locator('[data-testid="scrap-hole"]').waitFor();
  const lift = await win.locator('.bench__lift').evaluate((one) => new DOMMatrix(getComputedStyle(one).transform));
  assert.ok(Math.abs((Math.atan2(lift.b, lift.a) * 180) / Math.PI - 4) < 0.5 && Math.abs(Math.hypot(lift.a, lift.b) - 1.04) < 0.01, JSON.stringify(lift));
  await shot('04-dragging');
  await size(860, 540);
  await shot('08-dragging-860');
  await size(1366, 768);
  await win.mouse.move(to.x, to.top + to.height - 6, { steps: 4 });
  await win.mouse.up();
  await until(async () => (await ids('也許')).join() === '貼上的圖,一種鏟子', 'dropped after it', 5000);
  await until(async () => (await win.locator('.bench__lift').count()) === 0 && (await $('scrap-hole').count()) === 0, 'nothing left over', 3000);
  assert.equal(await $('scrap-panel').count(), 0, 'letting go opens nothing');
  // Esc puts it back.
  const again = await middle(card('一種鏟子').locator('[data-testid="scrap-open"]'));
  await win.mouse.move(again.x, again.y);
  await win.mouse.down();
  await win.mouse.move(again.x - 200, again.y, { steps: 6 });
  await win.keyboard.press('Escape');
  await win.mouse.up();
  await new Promise((resolve) => setTimeout(resolve, 300));
  assert.deepEqual([await ids('也許'), await win.locator('.bench__lift').count()], [['貼上的圖', '一種鏟子'], 0]);
  passed('dragged: past 6 px it is lifted, tilted 4° and larger, with a hole where it would go; let go it is there; Esc puts it back');

  // 7. Work begins: the shadow flies, the scrap stays with its stamp, the quest log's count goes up.
  const launchOne = async () => {
    await card('兩種鏟子').locator('[data-testid="scrap-select"]').check();
    await $('bench-launch-open').click();
    await $('launch-send').click();
  };
  await launchOne();
  await win.locator('.bench__fly').first().waitFor({ state: 'attached', timeout: 5000 });
  await until(async () => (await win.locator('.bench__fly').count()) === 0, 'flown', 5000);
  await card('兩種鏟子').locator('[data-testid="scrap-stamp"]').waitFor();
  assert.equal(await $('open-quests-count').innerText(), '1');
  await shot('05-started');
  // Motion off: nothing flies or tilts.
  await api('PATCH', '/settings?scope=global', { values: { 'appearance.motion': false } });
  await until(() => win.evaluate(() => document.documentElement.dataset.motion === 'off'), 'motion off', 5000);
  let flew = 0;
  await win.exposeFunction('flew', () => flew++);
  await win.evaluate(() => new MutationObserver((list) => list.forEach((one) => one.addedNodes.forEach((node) => node.classList?.contains('bench__fly') && window.flew()))).observe(document.body, { childList: true, subtree: true }));
  await launchOne();
  await until(async () => (await $('open-quests-count').innerText()) === '2', 'the second', 8000);
  await new Promise((resolve) => setTimeout(resolve, 300));
  assert.equal(flew, 0);
  passed('work begins: the shadow flies into the quest log and its count goes up, the scrap stays; with motion off nothing flies');
} catch (error) {
  exitCode = 1;
  console.error(error);
  await shot('zz-failure').catch(() => undefined);
} finally {
  await app?.close().catch(() => undefined);
}
console.log(exitCode === 0 ? `\n${step} checks passed. Pictures: ${shotsDir}` : `\n${step} checks passed before the failure (${shotsDir}).\nFAILED`);
process.exit(exitCode);
