// Long words in the boxes: 300 digits without a space, a long link, long Chinese and 20 lines never make a box or the
// page wider, and nothing scrolls sideways. The message box grows to eight lines, then scrolls inside; 截圖 and 送出
// stay in reach; sent, it is one line again. At 1366 and 1920 wide, with one member and two on screen. Then the other
// boxes long words are written in: 交辦, a slip's own words, the member outside, 回報, the user's name in the settings.
//
//   node scripts/smoke-long-words.mjs [--shots <folder>]

import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import os from 'node:os';
import path from 'node:path';
import { parseArgs } from 'node:util';
import { electron } from './lib/electron.mjs';
import { toProjects } from './lib/new-look.mjs';

const root = path.resolve(import.meta.dirname, '..');
const { values: options } = parseArgs({ options: { shots: { type: 'string' } } });
const work = mkdtempSync(path.join(os.tmpdir(), 'ludyn-long-words-'));
const shotsDir = path.resolve(root, options.shots ?? path.join(os.tmpdir(), 'ludyn-long-words-shots'));
mkdirSync(shotsDir, { recursive: true });
let step = 0;
const passed = (text) => console.log(`  ok ${String(++step).padStart(2)}  ${text}`);
const pause = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
async function until(read, what, timeoutMs = 20_000) {
  const end = Date.now() + timeoutMs;
  for (;;) {
    const seen = await read();
    if (seen) return seen;
    if (Date.now() > end) throw new Error(`Timed out: ${what}`);
    await pause(100);
  }
}

const WORDS = {
  digits: '1'.repeat(300),
  link: `https://example.test/${'a-very-long-path-without-an-end/'.repeat(12)}?${'key=value&'.repeat(12)}`,
  chinese: '這是一段很長而且中間完全沒有空格也沒有換行的中文字'.repeat(14),
  lines: Array.from({ length: 20 }, (_, at) => `第 ${at + 1} 行`).join('\n'),
};
const LINES = 8;

const game = path.join(work, 'projects', '城堡遊戲');
mkdirSync(game, { recursive: true });
const hers = path.join(work, 'outside');
mkdirSync(hers);
const profile = path.join(work, 'profile');
mkdirSync(profile);
const fakeCli = path.join(root, 'tests', 'fixtures', 'fake-cli.mjs');
const bin = path.join(work, 'bin');
mkdirSync(bin);
for (const [file, persona] of [['claude', 'claude'], ['codex', 'codex'], ['agy', 'agy']]) writeFileSync(path.join(bin, `${file}.cmd`), ['@echo off', `set "FAKECLI_PERSONA=${persona}"`, `"${process.execPath}" "${fakeCli}" %*`, ''].join('\r\n'));
writeFileSync(path.join(profile, 'settings.jsonc'), JSON.stringify({ 'cli.claudeCodePath': path.join(bin, 'claude.cmd'), 'cli.codexPath': path.join(bin, 'codex.cmd'), 'cli.antigravityPath': path.join(bin, 'agy.cmd'), 'language.interface': 'zh-TW' }));

let app;
let page;
const $ = (testId) => page.locator(`[data-testid="${testId}"]`);
const live = () => page.locator('[data-testid="connection"][data-state="live"][data-ready="true"]').waitFor({ timeout: 20_000 });
const size = async (wide, high) => {
  await app.evaluate(({ BrowserWindow }, [w, h]) => BrowserWindow.getAllWindows()[0].setContentSize(w, h), [wide, high]);
  await until(async () => (await page.evaluate(() => innerWidth)) === wide, `${wide} wide`);
  await pause(300);
};
const shot = async (name) => {
  await page.evaluate((user) => {
    const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
    for (let node = walker.nextNode(); node; node = walker.nextNode()) if (node.nodeValue.includes(user)) node.nodeValue = node.nodeValue.split(user).join('<user>');
  }, os.userInfo().username);
  await pause(300);
  await page.screenshot({ path: path.join(shotsDir, `${name}.png`) });
};

/** Every part a box could push: how wide it is and where it begins, and what scrolls (or could) sideways. */
const layout = () =>
  page.evaluate(() => {
    const parts = {};
    for (const one of document.querySelectorAll('.masthead, .shell__body, .shell__main, .lineup, .stage, .crew, .pane, .outside, .deskpage, [role="dialog"], .settings, .composer, .composer__buttons')) {
      if (!one.checkVisibility()) continue;
      const box = one.getBoundingClientRect();
      const name = one.dataset.testid ?? one.className;
      parts[parts[name] ? `${name} ${Object.keys(parts).length}` : name] = `${Math.round(box.x)}+${Math.round(box.width)}`;
    }
    const sideways = [document.scrollingElement, ...document.querySelectorAll('body *')].filter((one) => {
      if (one.scrollWidth <= one.clientWidth + 1 || one.clientWidth === 0) return false;
      return one.scrollLeft !== 0 || /auto|scroll/.test(getComputedStyle(one).overflowX) || one === document.scrollingElement;
    });
    return { parts, sideways: sideways.filter((one) => !one.matches('.xterm-viewport, .xterm-scrollable-element, input')).map((one) => `${one.dataset?.testid ?? ''}.${one.className} ${one.scrollWidth}>${one.clientWidth} at ${one.scrollLeft}`) };
  });

/** One box: how high in lines, whether its words go past its edge, whether it scrolls inside, and whether the buttons can be pressed. */
const box = (locator) =>
  locator.evaluate((one) => {
    const style = getComputedStyle(one);
    const line = parseFloat(style.lineHeight) || parseFloat(style.fontSize) * 1.5;
    const inside = one.clientHeight - parseFloat(style.paddingTop) - parseFloat(style.paddingBottom);
    const at = one.getBoundingClientRect();
    return { lines: Math.round((inside / line) * 10) / 10, wide: Math.round(at.width), past: one.scrollWidth - one.clientWidth, scrolls: one.scrollHeight > one.clientHeight + 2, inWindow: at.x >= 0 && at.right <= innerWidth && at.bottom <= innerHeight };
  });
const pressable = (testId) =>
  $(testId).evaluateAll((all) =>
    all.filter((one) => one.checkVisibility()).map((one) => {
      const at = one.getBoundingClientRect();
      const top = document.elementFromPoint(at.x + at.width / 2, at.y + at.height / 2);
      return at.x >= 0 && at.right <= innerWidth && at.bottom <= innerHeight && !!top && (top === one || one.contains(top));
    }),
  );

/** Writes each kind of long words into the message box; the page has to stay as it was with nothing in it. */
async function messageBox(where, pictures) {
  await $('composer-box').fill('');
  await pause(150);
  const before = await layout();
  assert.deepEqual(before.sideways, [], `${where}: nothing scrolls sideways to begin with`);
  const empty = await box($('composer-box'));
  assert.equal(empty.lines, 1, `${where}: empty, one line: ${JSON.stringify(empty)}`);
  for (const [kind, words] of Object.entries(WORDS)) {
    await $('composer-box').fill(words);
    await pause(200);
    const now = await layout();
    assert.deepEqual(now, before, `${where}, ${kind}: the page is as wide as before, nothing scrolls sideways`);
    const seen = await box($('composer-box'));
    assert.ok(seen.wide === empty.wide && seen.past <= 0 && seen.inWindow, `${where}, ${kind}: the box keeps its width and its words: ${JSON.stringify(seen)}`);
    assert.ok(seen.lines > 1 && seen.lines <= LINES, `${where}, ${kind}: it grew, to ${LINES} lines at most: ${JSON.stringify(seen)}`);
    if (kind === 'lines') assert.ok(seen.lines === LINES && seen.scrolls, `${where}: 20 lines scroll inside ${LINES}: ${JSON.stringify(seen)}`);
    for (const id of ['composer-send', 'composer-capture']) assert.deepEqual(await pressable(id), [true], `${where}, ${kind}: ${id} is in reach`);
    if (pictures) await shot(`${pictures}-${kind}`);
  }
  await $('composer-box').fill('');
  await until(async () => (await box($('composer-box'))).lines === 1, `${where}: emptied, one line again`);
  assert.deepEqual(await layout(), before, `${where}: as before`);
}

/** Another box: long words in it, and neither it nor what it stands in gets wider. */
async function otherBox(where, locator, kinds = ['digits', 'link', 'lines'], limit = Infinity) {
  await locator.fill('');
  await pause(200);
  const before = await layout();
  assert.deepEqual(before.sideways, [], `${where}: nothing scrolls sideways to begin with`);
  const was = await box(locator);
  const area = (await locator.evaluate((one) => one.tagName)) === 'TEXTAREA';
  for (const kind of kinds) {
    await locator.fill(WORDS[kind].slice(0, limit));
    await pause(200);
    const now = await box(locator);
    assert.deepEqual(await layout(), before, `${where}, ${kind}: nothing moved`);
    assert.equal(now.wide, was.wide, `${where}, ${kind}: as wide as before`);
    if (area) assert.ok(now.past <= 0, `${where}, ${kind}: the words break: ${JSON.stringify(now)}`);
    if (kind === kinds[0]) await shot(`5-${where.replaceAll(/[^\p{L}\p{N}]+/gu, '-')}`);
  }
  await locator.fill('');
}

let exitCode = 0;
try {
  const env = { ...process.env, LOCALAPPDATA: path.join(work, 'localappdata') };
  for (const name of Object.keys(env)) if (name.toUpperCase() === 'PATH') env.PATH = `${bin};${env[name]}`;
  for (const name of Object.keys(env)) if (name.toUpperCase() === 'PATH' && name !== 'PATH') delete env[name];
  delete env.ELECTRON_RENDERER_URL;
  app = await electron.launch({ executablePath: createRequire(import.meta.url)('electron'), args: [root, `--profile=${profile}`], env, timeout: 60_000 });
  page = await app.firstWindow({ timeout: 30_000 });
  await live();
  await size(1366, 768);
  const access = await page.evaluate(() => window.ludynShell.getApiAccess());
  const api = async (method, route, body) => {
    const response = await fetch(access.baseUrl + route, { method, headers: { Authorization: `Bearer ${access.token}`, 'Content-Type': 'application/json' }, body: body === undefined ? undefined : JSON.stringify(body) });
    assert.ok(response.ok, `${method} ${route}: ${response.status}`);
    const text = await response.text();
    return text ? JSON.parse(text) : undefined;
  };
  const projectId = (await api('POST', '/projects', { folderPath: game })).id;
  const first = await api('POST', `/projects/${projectId}/members`, { roleId: 'assistant', cli: 'claude-code', name: '小橘' });
  await api('POST', `/projects/${projectId}/members`, { roleId: 'engineer', cli: 'claude-code', name: '阿碼' });
  await page.reload();
  await live();
  if (!(await $('project-list-page').isVisible())) await toProjects(page);
  await page.locator('[data-testid="project-cards"] > li').filter({ hasText: '城堡遊戲' }).locator('[data-testid="open-project"]').click();
  await $('composer-box').waitFor({ timeout: 20_000 });
  await page.evaluate(() => document.fonts.ready);

  // 1. One member on screen, before the CLI ever ran.
  for (const [wide, high] of [[1366, 768], [1920, 1032]]) {
    await size(wide, high);
    await messageBox(`${wide} wide`, `1-${wide}`);
  }
  passed('300 digits, a long link, long Chinese and 20 lines at 1366 and 1920: the box breaks them, grows to 8 lines and scrolls inside; the page keeps its width; 送出 and 截圖 in reach');

  // 2. Sent: one line again, and the words in the conversation break too. The first message starts the CLI, the next one goes to it as it runs.
  await size(1366, 768);
  for (const kind of ['digits', 'link']) {
    await $('composer-box').fill(WORDS[kind]);
    await until(async () => (await $('composer-send').innerText()).startsWith('送出') && !(await $('composer-send').isDisabled()), 'the send button');
    await $('composer-send').click();
    await until(async () => (await $('composer-box').inputValue()) === '', `${kind}: sent`);
    assert.equal((await box($('composer-box'))).lines, 1, `${kind}: one line again after sending`);
    await until(async () => (await api('GET', `/members/${first.id}`)).now.turn === null && (await api('GET', `/members/${first.id}`)).now.running, `${kind}: the turn is over`);
    await pause(1000);
    const seen = await layout();
    assert.deepEqual(seen.sideways, [], `${kind}: sent, nothing scrolls sideways`);
    await shot(`2-sent-${kind}`);
  }
  passed('sent, the box is one line again and nothing scrolls sideways');

  // 3. Two members on screen, each with half the width.
  await page.locator(`[data-testid="member-shown"]`).nth(1).click();
  await until(async () => (await $('pane').count()) === 2, 'two members on screen');
  for (const [wide, high] of [[1366, 768], [1920, 1032]]) {
    await size(wide, high);
    await messageBox(`two members, ${wide} wide`, wide === 1366 ? '3-two' : undefined);
  }
  await page.locator(`[data-testid="member-shown"]`).nth(1).click();
  await until(async () => (await $('pane').count()) === 1, 'one member again');
  passed('the same with two members on screen');

  // 4. The other boxes.
  await size(1366, 768);
  await $('assign-quest').click();
  await $('assign-dialog').waitFor();
  await otherBox('交辦 內容', $('assign-text'));
  await otherBox('交辦 標題', $('assign-title'), ['digits'], 120);
  await page.keyboard.press('Escape');
  await $('assign-dialog').waitFor({ state: 'detached' });
  await api('POST', `/members/${first.id}/messages`, { text: 'ask-slip art', images: [] });
  await $('request-note').first().waitFor({ state: 'attached', timeout: 20_000 });
  if ((await $('terminal-drawer-toggle').getAttribute('aria-expanded')) === 'true') await $('terminal-drawer-toggle').click();
  const note = page.locator('[data-testid="request-note"]:visible').first();
  await note.waitFor({ timeout: 10_000 });
  await otherBox('請示單 自己寫', note, ['digits', 'link']);
  // Written with the keyboard, what is written last is above the row with 蓋章, not under it.
  await note.click();
  await page.keyboard.insertText(WORDS.digits.slice(0, 220));
  await page.keyboard.type('22222');
  await pause(300);
  const written = await note.evaluate((one) => ({ box: one.getBoundingClientRect().bottom, row: one.closest('.slip').querySelector('.slip__buttons').getBoundingClientRect().top }));
  assert.ok(written.box <= written.row + 2, `the slip: its box ends above 蓋章: ${JSON.stringify(written)}`);
  await shot('5-請示單-鍵盤寫');
  await note.fill('');
  await $('open-settings').click();
  const name = page.locator('[data-testid="setting"][data-key="general.userName"] input');
  await name.waitFor();
  await otherBox('設定 怎麼稱呼你', name, ['digits'], 20);
  await $('open-crew').click();
  await $('open-outside').click();
  await $('outside-box').waitFor();
  for (const [wide, high] of [[1920, 1032], [1366, 768]]) {
    await size(wide, high);
    await otherBox(`助理 ${wide}`, $('outside-box'));
  }
  await $('outside-close').click();
  await size(1366, 768);
  await $('fix-note-take').click();
  await $('fix-note-layer').waitFor({ timeout: 15_000 });
  await $('fix-note-layer').focus();
  for (const key of ['Enter', 'ArrowRight', 'ArrowRight', 'ArrowDown', 'ArrowDown', 'Enter']) await page.keyboard.press(key);
  await $('fix-note-mark-words').waitFor({ timeout: 5000 });
  await otherBox('回報 標記', $('fix-note-mark-words'), ['digits', 'link'], 280);
  await $('fix-note-words-open').click();
  await $('fix-note-words').waitFor();
  await otherBox('回報 整段', $('fix-note-words'), ['digits', 'link']);
  await $('fix-note-cancel').click();
  await $('fix-note-go').click();
  await $('fix-note-view').waitFor({ state: 'detached' });
  passed('交辦, a slip, the settings, the member outside and 回報: long words break in the box, nothing gets wider');

  // 5. Shown again elsewhere: a quest whose name and text are one long word.
  await api('POST', `/members/${first.id}/quests`, { title: WORDS.digits.slice(0, 120), text: WORDS.link });
  for (const [button, where] of [['open-crew', 'crew'], ['open-progress', 'progress'], ['open-quests', 'quests'], ['open-desk', 'desk']]) {
    await $(button).first().click();
    await pause(900);
    assert.deepEqual((await layout()).sideways, [], `${where}: a quest named with one long word scrolls nothing sideways`);
    await shot(`6-${where}`);
  }
  passed('a quest whose name is 120 digits: the crew, progress, quest log and desk pages do not scroll sideways');
  console.log(`${step} steps passed. Pictures: ${shotsDir}`);
} catch (error) {
  exitCode = 1;
  console.error(error);
  if (page) await page.screenshot({ path: path.join(shotsDir, 'zz-failure.png') }).catch(() => undefined);
  console.error('FAILED');
} finally {
  await app?.close().catch(() => undefined);
  rmSync(work, { recursive: true, force: true, maxRetries: 5, retryDelay: 500 });
}
process.exit(exitCode);
