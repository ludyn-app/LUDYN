// The game's text on the real window:
//   - 企劃室's 遊戲文字 tab between 美術參考 and 上架準備; the tabs stay on one line at 1366, 1024 and 860, zh-TW and English;
//   - 開始整理 makes the folder; one source changed on screen makes that line outdated in three languages, a new
//     translation brings back only its own (3), a change in an editor shows within two seconds (2);
//   - a break is said while typing; what the user is typing is kept when the line changes outside;
//   - delete and 復原; a damaged file is named with its line;
//   - keyboard only: find a line, change it, save, go to the next (13); no horizontal scroll at 1024, 1366, 1920;
//   - a CSV imported and the text exported by the keyboard, read by a small web game that knows nothing of LUDYN, in an
//     Electron of its own: every line as written by hand in tests/fixtures/text-game (11); a damaged file must fail there;
//   - 5,000 lines: at most 60 rows drawn, no long task over 100 ms while scrolling (12).
//
//   node scripts/smoke-game-text.mjs --shots <folder>
//
// The CLIs are stand-ins; no member is started. Works on the formal and the development build.

import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import http from 'node:http';
import { createRequire } from 'node:module';
import os from 'node:os';
import path from 'node:path';
import { parseArgs } from 'node:util';
import { electron } from './lib/electron.mjs';
import { pressDesk } from './lib/new-look.mjs';

const root = path.resolve(import.meta.dirname, '..');
const { values: options } = parseArgs({ options: { shots: { type: 'string' } } });
const shotsDir = path.resolve(root, options.shots ?? path.join(os.tmpdir(), 'ludyn-game-text'));
mkdirSync(shotsDir, { recursive: true });
rmSync(path.join(shotsDir, 'zz-failure.png'), { force: true });
const work = mkdtempSync(path.join(os.tmpdir(), 'ludyn-text-smoke-'));
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
let step = 0;
const passed = (text) => console.log(`  ok ${String(++step).padStart(2)}  ${text}`);
const measures = {};

const project = path.join(work, '城堡遊戲');
const big = path.join(work, '大遊戲');
const profile = path.join(work, 'profile');
const bin = path.join(work, 'bin');
for (const folder of [project, big, profile, bin]) mkdirSync(folder, { recursive: true });
const fakeCli = path.join(root, 'tests', 'fixtures', 'fake-cli.mjs');
for (const persona of ['claude', 'codex', 'agy']) writeFileSync(path.join(bin, `${persona}.cmd`), ['@echo off', `set "FAKECLI_PERSONA=${persona}"`, `"${process.execPath}" "${fakeCli}" %*`, ''].join('\r\n'));
writeFileSync(path.join(profile, 'settings.jsonc'), JSON.stringify({ 'cli.claudeCodePath': path.join(bin, 'claude.cmd'), 'cli.codexPath': path.join(bin, 'codex.cmd'), 'cli.antigravityPath': path.join(bin, 'agy.cmd'), 'language.interface': 'zh-TW' }, null, 2));

const LANGUAGES = ['en', 'ja', 'ko'];
const SOURCE = {
  'menu.start': '開始遊戲', 'menu.load': '讀取進度', 'menu.quit': '離開',
  'level1.door.locked': '門鎖住了。\n去找 {name} 拿鑰匙。', 'level1.door.open': '門開了。', 'level1.npc.hello': '嗨，{name}！', 'level1.npc.bye': '路上小心。',
  'ui.gold': '<b>{count}</b> 枚金幣', 'ui.save': '已存檔', 'ui.back': '返回',
};

let app;
let other;
let server;
let win;
let access;
async function api(method, route, body) {
  const response = await fetch(access.baseUrl + route, { method, headers: { Authorization: `Bearer ${access.token}`, ...(body === undefined ? {} : { 'Content-Type': 'application/json' }) }, body: body === undefined ? undefined : JSON.stringify(body) });
  const text = await response.text();
  assert.ok(response.status < 400, `${method} ${route}: ${text}`);
  return text ? JSON.parse(text) : undefined;
}
const $ = (testId) => win.locator(`[data-testid="${testId}"]`);
const row = (key) => win.locator(`[data-testid="text-row"][data-key="${key}"]`);
const language = (code) => win.locator(`[data-testid="text-language"][data-language="${code}"]`);
const shot = (name) => win.screenshot({ path: path.join(shotsDir, `${name}.png`) });
const size = async (width, height) => {
  await app.evaluate(({ BrowserWindow }, [w, h]) => BrowserWindow.getAllWindows()[0].setContentSize(w, h), [width, height]);
  await sleep(350);
};
const live = () => win.locator('[data-testid="connection"][data-state="live"][data-ready="true"]').waitFor({ timeout: 20_000 });
async function until(check, what, ms = 10_000) {
  const started = Date.now();
  for (;;) {
    if (await check()) return Date.now() - started;
    if (Date.now() - started > ms) throw new Error(`timed out waiting for ${what}`);
    await sleep(50);
  }
}
const file = (folder, name) => path.join(folder, 'game-text', name);
const readJson = (name) => JSON.parse(readFileSync(file(project, name), 'utf8'));
const status = (key) => row(key).getAttribute('data-status');
/** The tabs on one line, none cut; nothing on the page wider than the window. */
const layout = () =>
  win.evaluate(() => {
    const tabs = [...document.querySelectorAll('[data-testid="planning-head"] [role="tab"]')].map((tab) => tab.getBoundingClientRect());
    const main = document.querySelector('.gtmain')?.getBoundingClientRect();
    const search = document.querySelector('[data-testid="text-search"]')?.getBoundingClientRect();
    return { lines: new Set(tabs.map((box) => Math.round(box.top))).size, right: Math.max(...tabs.map((box) => box.right)), width: innerWidth, scroll: document.documentElement.scrollWidth, main: main?.right ?? 0, search: search?.width ?? 999, head: document.querySelector('[data-testid="planning-head"]').getBoundingClientRect().right, filters: new Set([...document.querySelectorAll('.gtfilter')].map((one) => Math.round(one.getBoundingClientRect().top))).size, over: [...document.querySelectorAll('.gttools, .gtlangs, .gtdetail')].some((one) => one.scrollWidth > one.clientWidth + 1) };
  });
async function checkLayout(name) {
  const found = await layout();
  measures[name] = found;
  assert.ok(found.lines === 1 && found.right <= found.head + 1 && found.scroll <= found.width && found.main <= found.width && found.filters <= 1 && !found.over && found.search >= 80, `${name}: ${JSON.stringify(found)}`);
}

let exitCode = 0;
try {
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
  const open = async (folderPath) => {
    const { id } = await api('POST', '/projects', { folderPath });
    await api('PATCH', `/projects/${id}`, { isOpen: true });
    await api('PATCH', '/workspace', { activeProjectId: id });
    await win.reload();
    await live();
    if ((await $('notice').count()) > 0) await $('notice').locator('.button--quiet').click();
    await $('open-planning').click();
    await $('planning-tab-text').click();
    return id;
  };
  const projectId = await open(project);

  // 1. The card, then the folder.
  await $('text-start').waitFor({ timeout: 10_000 });
  const tabs = await win.locator('[data-testid="planning-head"] [role="tab"]').allInnerTexts();
  assert.deepEqual(tabs.map((one) => one.trim()), ['企劃書', '數值', '美術參考', '遊戲文字', '上架準備', 'GDD']);
  await shot('01-start');
  await $('text-start-languages').fill('en ja k');
  assert.equal(await $('text-start-do').isDisabled(), true);
  await $('text-start-languages').fill('en ja ko');
  await $('keep-in-project').check();
  await $('text-start-do').click();
  await $('text-list').waitFor();
  assert.equal(readJson('game-text.json').source, 'zh-TW');
  const items = Object.entries(SOURCE).flatMap(([key, text]) => [{ key, language: 'zh-TW', text }, ...LANGUAGES.map((code) => ({ key, language: code, text: `${code}: ${text}` }))]);
  const { outcomes } = await api('POST', `/projects/${projectId}/game-text/lines`, { items });
  assert.ok(outcomes.every((one) => one.saved));
  await until(async () => (await $('text-list').getAttribute('data-total')) === '10', 'the ten lines');
  passed('the card; 開始整理 makes game-text/; ten lines in three languages shown without a reload');

  // 2. Acceptance 1 and 3 on the screen.
  await language('zh-TW').click();
  await row('menu.start').click();
  await $('text-editor').fill('開始冒險');
  assert.match(await $('text-will-outdate').innerText(), /3 種語言/);
  await shot('02-source');
  await $('text-save').click();
  for (const code of LANGUAGES) {
    await language(code).click();
    await until(async () => (await status('menu.start')) === 'outdated', `${code} outdated`);
    assert.equal(await win.locator('[data-testid="text-row"][data-status="done"]').count(), 9);
  }
  await language('en').click();
  assert.match(await $('text-before').innerText(), /遊戲[\s\S]*冒險/);
  await shot('03-outdated');
  await $('text-editor').fill('Start the adventure');
  await $('text-save').click();
  await until(async () => (await status('menu.start')) === 'done', 'English done again');
  await language('ja').click();
  await until(async () => (await status('menu.start')) === 'outdated', 'Japanese still outdated');
  assert.equal(readJson('en.json')['menu.start'], 'Start the adventure');
  passed('one source changed: outdated in three languages, the other 27 unchanged; a new translation brings back only English');

  // 3. A change in an editor; what the user types is kept.
  await language('en').click();
  await row('level1.door.open').click();
  await $('text-editor').fill('My half-typed text');
  writeFileSync(file(project, 'en.json'), JSON.stringify({ ...readJson('en.json'), 'level1.door.open': 'Someone else' }, null, 2));
  writeFileSync(file(project, 'zh-TW.json'), JSON.stringify({ ...readJson('zh-TW.json'), 'ui.back': '回上一頁' }, null, 2));
  measures.outsideMs = await until(async () => (await status('ui.back')) === 'outdated', 'the change outside', 2000);
  await $('text-moved').waitFor();
  assert.equal(await $('text-editor').inputValue(), 'My half-typed text');
  assert.equal(await $('text-save').isDisabled(), true);
  await shot('04-moved');
  await $('text-keep-mine').click();
  await $('text-save').click();
  await until(() => readJson('en.json')['level1.door.open'] === 'My half-typed text', 'mine saved');
  passed(`a file changed outside shows after ${measures.outsideMs} ms; the half-typed text stays and the user chooses`);

  // 4. A break while typing; the filter.
  await row('level1.npc.hello').click();
  await $('text-editor').fill('Hi!');
  assert.match(await $('text-breaks').innerText(), /少了變數：name/);
  await $('text-save').click();
  await $('text-filter-broken').click();
  await until(async () => (await $('text-list').getAttribute('data-total')) === '1', 'one broken line');
  await row('level1.npc.hello').click();
  await shot('05-broken');
  await $('text-meant').click();
  await until(async () => (await $('text-list').getAttribute('data-total')) === '0', 'nothing broken');
  await $('text-filter-all').click();
  passed('a missing variable is said while typing, found by the filter, and gone once marked as meant');

  // 5. Delete, undo; a damaged file.
  await row('ui.save').click();
  await $('text-line-more').click();
  await $('text-delete').click();
  await $('text-toast').waitFor();
  assert.equal(readJson('ja.json')['ui.save'], undefined);
  await $('text-undo').click();
  await until(() => readJson('ja.json')['ui.save'] === 'ja: 已存檔', 'the line back');
  const korean = readFileSync(file(project, 'ko.json'), 'utf8');
  writeFileSync(file(project, 'ko.json'), korean.replace('  "menu.load"', '  "menu.quit": "x",\n  "menu.load"'));
  await $('text-file-problems').waitFor({ timeout: 3000 });
  assert.match(await $('text-file-problems').innerText(), /game-text\/ko\.json:\d+\s+key 重複：menu\.quit/);
  assert.match(await language('ko').innerText(), /檔案有問題/);
  await shot('06-file-problem');
  writeFileSync(file(project, 'ko.json'), korean);
  await $('text-file-problems').waitFor({ state: 'detached', timeout: 3000 });
  passed('a deleted line comes back with 復原; a key twice in a file is said with its line');

  // 6. Keyboard only: find, open, change, save and go on.
  await $('text-search').focus();
  await win.keyboard.type('level1.');
  await until(async () => (await $('text-list').getAttribute('data-total')) === '4', 'the search');
  for (let n = 0; n < 12 && !(await win.evaluate(() => document.activeElement?.getAttribute('data-testid') === 'text-list')); n += 1) await win.keyboard.press('Tab');
  await win.keyboard.press('ArrowDown');
  await win.keyboard.press('Enter');
  await until(() => win.evaluate(() => document.activeElement?.id === 'gt-editor'), 'the keyboard in the editor');
  const first = await $('text-detail').getAttribute('data-key');
  await win.keyboard.press('Control+A');
  await win.keyboard.type('The door is locked.');
  await win.keyboard.press('Shift+Enter');
  await win.keyboard.type('Ask {name} for the key.');
  await win.keyboard.press('Control+Enter');
  await until(() => readJson('en.json')[first] === 'The door is locked.\nAsk {name} for the key.', 'saved by the keyboard');
  await until(async () => (await $('text-detail').getAttribute('data-key')) !== first && (await win.evaluate(() => document.activeElement?.id === 'gt-editor')), 'the next line, keyboard in its editor');
  await win.keyboard.press('Escape');
  assert.equal(await win.evaluate(() => document.activeElement?.getAttribute('data-testid')), 'text-list');
  await $('text-search').fill('');
  passed('keyboard only: search, arrow, Enter, type, Ctrl+Enter saves and opens the next, Esc goes back to the list');

  // 7. Widths, both languages.
  for (const [width, height] of [[1920, 1000], [1366, 768], [1024, 700]]) {
    await size(width, height);
    await checkLayout(`zh-${width}`);
    await shot(`07-zh-${width}`);
  }
  await $('text-detail-close').click();
  await checkLayout('zh-1024-list');
  await shot('07-zh-1024-list');
  await api('PATCH', '/settings?scope=global', { values: { 'language.interface': 'en' } });
  await until(async () => /Game text/.test(await $('planning-tab-text').innerText()), 'English');
  await checkLayout('en-1024');
  await shot('08-en-1024');
  await $('planning-tab-store').click();
  await sleep(300);
  await checkLayout('en-1024-store');
  await shot('08-en-1024-store');
  await $('planning-tab-text').click();
  await size(1366, 768);
  await api('PATCH', '/settings?scope=global', { values: { 'language.interface': 'zh-TW' } });
  await until(async () => /遊戲文字/.test(await $('planning-tab-text').innerText()), 'Chinese again');
  passed('no horizontal scroll at 1920, 1366, 1024; the tabs on one line, in Chinese and English, also beside the crew column');

  // 8. 5,000 lines.
  mkdirSync(path.join(big, 'game-text'));
  writeFileSync(file(big, 'game-text.json'), JSON.stringify({ source: 'zh-TW', languages: LANGUAGES }));
  for (const code of ['zh-TW', ...LANGUAGES]) writeFileSync(file(big, `${code}.json`), JSON.stringify(Object.fromEntries(Array.from({ length: 5000 }, (_, n) => [`level${n % 20}.line${n}`, `${code} 第 ${n} 句，去找 {name} 拿鑰匙`]))));
  await open(big);
  await until(async () => (await $('text-list').getAttribute('data-total')) === '5000' && (await win.locator('[data-testid="text-row"][data-key]').count()) > 5, '5,000 lines');
  measures.scroll = await $('text-list').evaluate(async (list) => {
    const long = [];
    const watch = new PerformanceObserver((seen) => long.push(...seen.getEntries().map((entry) => Math.round(entry.duration))));
    watch.observe({ type: 'longtask' });
    let most = 0;
    for (let n = 0; n < 240; n += 1) {
      list.scrollTop += 700;
      await new Promise((resolve) => requestAnimationFrame(resolve));
      most = Math.max(most, list.querySelectorAll('[role="row"]').length);
    }
    await new Promise((resolve) => setTimeout(resolve, 300));
    watch.disconnect();
    return { most, longest: Math.max(0, ...long), blank: [...list.querySelectorAll('[role="row"]')].filter((one) => !one.dataset.key).length };
  });
  const started = Date.now();
  await $('text-search').fill('第 4321 句');
  await until(async () => (await $('text-list').getAttribute('data-total')) === '1', 'the search in 5,000');
  measures.searchMs = Date.now() - started;
  await $('text-search').fill('');
  await shot('09-5000');
  assert.ok(measures.scroll.most <= 60 && measures.scroll.longest <= 100 && measures.scroll.blank === 0, JSON.stringify(measures.scroll));
  passed(`5,000 lines: at most ${measures.scroll.most} rows drawn, longest task ${measures.scroll.longest} ms while scrolling, a search shown after ${measures.searchMs} ms (200 ms of it waiting for the typing to stop)`);

  // 9. 交給隊員: what is shown goes to a member; what LUDYN counted is on the turn-in.
  await open(project);
  const { id: translator } = await api('POST', `/projects/${projectId}/members`, { roleId: 'designer', cli: 'claude-code', name: '譯者' });
  await language('ja').click();
  await until(async () => (await $('text-list').getAttribute('data-total')) === '10', 'the ten lines again');
  await $('text-give').click();
  await $('text-give-who').selectOption(translator);
  await until(async () => /未翻、過期，共 2 句/.test(await $('text-give-scope').innerText()), 'the scope');
  await shot('15-give');
  await $('text-give-do').click();
  assert.match(await $('text-given').innerText(), /已經開了差事給 譯者，共 2 句/);
  await $('text-give-close').click();
  const asMember = async (name, input) => {
    const { ok, result } = await api('POST', `/members/${translator}/tools/${name}`, input);
    assert.ok(ok, JSON.stringify(result));
    return result;
  };
  const { quests } = await asMember('whats_in_my_hands', {});
  const questId = quests[0].quest_id ?? quests[0].id;
  const { lines: todo } = await asMember('read_game_text', { language: 'ja', status: ['missing', 'outdated'] });
  await asMember('write_game_text', { items: [{ key: todo[0].key, language: 'ja', text: '日本語', rev: todo[0].rev }] });
  await asMember('hand_over', { quest_id: questId, kind: 'done', note: '翻好了' });
  await pressDesk(win);
  await $('desk-item-text-numbers').waitFor({ timeout: 10_000 });
  assert.match(await $('desk-item-text-numbers').innerText(), /日文：開工時 2 句，現在已翻 1、未翻 0、過期 1、待確認 0、會壞 0/);
  await shot('16-turn-in');
  await $('desk-close').click();
  passed('交給隊員: two lines to a member; one translated with the tools and turned in as done: the desk says 1 done, 1 outdated');

  // 10. The small game: in by a CSV, out by the keyboard, read by the game.
  const fixture = path.join(root, 'tests', 'fixtures', 'text-game');
  const { texts, shown } = JSON.parse(readFileSync(path.join(fixture, 'lines.json'), 'utf8'));
  const small = path.join(work, '小遊戲');
  mkdirSync(small);
  writeFileSync(path.join(small, 'index.html'), readFileSync(path.join(fixture, 'index.html')));
  const cell = (text) => `"${text.replaceAll('"', '""')}"`;
  const csvFile = path.join(work, '翻譯.csv');
  writeFileSync(csvFile, ['key,zh-TW,en,ja', ...Object.entries(texts).map(([key, one]) => [key, one['zh-TW'], one.en, one.ja ?? ''].map(cell).join(','))].join('\r\n'));
  await open(small);
  await $('text-start-languages').fill('en ja');
  await $('keep-in-project').check();
  await $('text-start-do').click();
  await $('text-import').click();
  await $('text-import-file').setInputFiles(csvFile);
  await $('text-import-plan').first().waitFor();
  assert.match(await win.locator('[data-testid="text-import-plan"][data-language="ja"]').innerText(), /新增 6/);
  await shot('10-import');
  await $('text-import-do').click();
  await until(async () => (await $('text-list').getAttribute('data-total')) === '7', 'the imported lines');
  await $('text-export').focus();
  await win.keyboard.press('Enter');
  await win.locator('[data-testid="text-export-file"][data-state="new"]').nth(2).waitFor();
  await shot('11-export');
  await until(async () => !(await $('text-export-do').isDisabled()), 'the export ready');
  for (let n = 0; n < 12 && !(await win.evaluate(() => document.activeElement?.getAttribute('data-testid') === 'text-export-do')); n += 1) await win.keyboard.press('Tab');
  await win.keyboard.press('Enter');
  await $('text-export-result').waitFor();
  await shot('12-exported');
  await $('text-export-close').click();

  server = http.createServer((request, response) => {
    const name = decodeURIComponent(new URL(request.url, 'http://x').pathname).slice(1) || 'index.html';
    if (!/^(?:index\.html|i18n\/[A-Za-z-]+\.json)$/.test(name)) return void response.writeHead(404).end();
    try {
      response.writeHead(200, { 'Content-Type': name.endsWith('.html') ? 'text/html' : 'application/json' }).end(readFileSync(path.join(small, name)));
    } catch {
      response.writeHead(404).end();
    }
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const shell = path.join(work, 'game-shell');
  mkdirSync(shell);
  writeFileSync(path.join(shell, 'package.json'), '{"name":"game-shell","main":"main.cjs"}');
  writeFileSync(path.join(shell, 'main.cjs'), `const { app, BrowserWindow } = require('electron'); app.whenReady().then(() => new BrowserWindow({ width: 700, height: 520 }).loadURL('http://127.0.0.1:${server.address().port}/'));`);
  // The small game's own window, not LUDYN: the stand-ins' PATH all the same.
  other = await electron.launch({ executablePath: createRequire(import.meta.url)('electron'), args: [shell, `--user-data-dir=${path.join(work, 'game-profile')}`], env, timeout: 60_000 });
  const game = await other.firstWindow();
  const state = (wanted) => game.locator(`body[data-state="${wanted}"]`).waitFor({ timeout: 10_000 });
  for (const code of ['zh-TW', 'en', 'ja']) {
    await game.locator(`button[data-language="${code}"]`).click();
    await game.locator(`html[lang="${code}"] body[data-state="ready"]`).waitFor({ timeout: 10_000 });
    const seen = await game.evaluate(() => Object.fromEntries([...document.querySelectorAll('li')].map((one) => [one.dataset.key, one.textContent])));
    assert.deepEqual(seen, shown[code], code);
    assert.equal(await game.locator('li[data-key="gold"] b').innerText(), '3');
    assert.match(await game.locator('li[data-key="door.locked"]').innerText(), /\n/);
    await game.screenshot({ path: path.join(shotsDir, `13-game-${code}.png`) });
  }
  // The other way round: a damaged file must not pass.
  const good = readFileSync(path.join(small, 'i18n', 'en.json'), 'utf8');
  writeFileSync(path.join(small, 'i18n', 'en.json'), good.slice(0, -4));
  await game.locator('button[data-language="en"]').click();
  await state('failed');
  await win.evaluate(() => document.activeElement?.blur());
  await $('text-export').click();
  await win.locator('[data-testid="text-export-file"][data-state="theirs"]').waitFor();
  await $('text-export-do').click();
  assert.match(await win.locator('[data-testid="text-export-dialog"]').filter({ has: $('text-export-result') }).innerText(), /沒有蓋掉：i18n\/en\.json/);
  await $('text-export-close').click();
  await $('text-export').click();
  await $('text-export-agree').check();
  await $('text-export-do').click();
  await $('text-export-result').waitFor();
  assert.equal(readFileSync(path.join(small, 'i18n', 'en.json'), 'utf8'), good);
  await game.locator('button[data-language="en"]').click();
  await state('ready');
  await $('text-export-close').click();
  await size(1024, 700);
  await api('PATCH', '/settings?scope=global', { values: { 'language.interface': 'en' } });
  await until(async () => /Game text/.test(await $('planning-tab-text').innerText()), 'English');
  await checkLayout('en-1024-buttons');
  await $('text-export').click();
  await $('text-export-counts').waitFor();
  await shot('14-en-1024-export');
  await $('text-export-format').selectOption('unity');
  await $('text-export-template').waitFor();
  await until(async () => (await win.locator('[data-testid="text-export-file"]').count()) === 1, 'the one Unity file');
  assert.equal(await win.locator('[data-testid="text-export-dialog"]').evaluate((node) => node.scrollWidth > node.clientWidth + 1), false);
  await shot('17-en-1024-unity');
  passed('a CSV in, the text out by the keyboard; a small web game shows every line of three languages as written by hand, fails on a damaged file, and a file changed by hand is asked about first');
  console.log(`\nsmoke-game-text: ${step} steps passed. ${shotsDir}`);
} catch (error) {
  exitCode = 1;
  console.error(error);
  await win?.screenshot({ path: path.join(shotsDir, 'zz-failure.png') }).catch(() => {});
} finally {
  writeFileSync(path.join(shotsDir, 'measures.json'), `${JSON.stringify(measures, null, 2)}\n`);
  await other?.close().catch(() => {});
  server?.close();
  await app?.close().catch(() => {});
  for (let n = 0; n < 20; n += 1) {
    try {
      rmSync(work, { recursive: true, force: true });
      break;
    } catch {
      await sleep(250);
    }
  }
}
process.exit(exitCode);
