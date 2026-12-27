// The left rail and the 44 px top bar. The project list keeps only the pages across projects; in a project, seven pages
// on top and two at the bottom, each a sticker with its name; the page you are on is gold; pressing it keeps you there;
// 隊員 always goes back to the crew workspace; at 860x540 each item is 44 px with 11 px words and nothing folds into 更多.
// Every page in front at 1366x768 and at 860x540, a picture each.
//
//   node scripts/smoke-rail.mjs --shots <folder>
//
// The CLIs are stand-ins; no member is started. The project is a temporary folder.

import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import os from 'node:os';
import path from 'node:path';
import { parseArgs } from 'node:util';
import { electron } from './lib/electron.mjs';

const root = path.resolve(import.meta.dirname, '..');
const { values: options } = parseArgs({ options: { shots: { type: 'string' } } });
const shotsDir = path.resolve(root, options.shots ?? path.join(os.tmpdir(), 'ludyn-rail-screens'));
mkdirSync(shotsDir, { recursive: true });
rmSync(path.join(shotsDir, 'zz-failure.png'), { force: true });
const work = mkdtempSync(path.join(os.tmpdir(), 'ludyn-rail-'));
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
let step = 0;
const passed = (text) => console.log(`  ok ${String(++step).padStart(2)}  ${text}`);
const measures = {};

const project = path.join(work, '城堡遊戲');
mkdirSync(project, { recursive: true });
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
const $ = (testId) => page.locator(`[data-testid="${testId}"]`);
const shot = async (name) => {
  const user = os.userInfo().username;
  await page.evaluate((user) => {
    const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
    for (let node = walker.nextNode(); node; node = walker.nextNode()) if (node.nodeValue.includes(user)) node.nodeValue = node.nodeValue.split(user).join('<user>');
  }, user);
  await page.screenshot({ path: path.join(shotsDir, `${name}.png`) });
};
const rail = () =>
  page.evaluate(() => {
    const box = (element) => element.getBoundingClientRect();
    const items = [...document.querySelectorAll('[data-testid="rail"] .rail__item:not(.rail__item--more)')].map((item) => {
      const words = item.querySelector('.rail__label');
      const b = box(item);
      return { id: item.dataset.testid, words: words?.textContent ?? '', wordsSeen: words ? box(words).height > 0 && box(words).bottom <= innerHeight : false, width: Math.round(b.width), height: Math.round(b.height), top: Math.round(b.top), bottom: Math.round(b.bottom), font: getComputedStyle(item).fontSize, current: item.getAttribute('aria-current'), background: getComputedStyle(item).backgroundColor };
    });
    const top = box(document.querySelector('[data-testid="masthead"]'));
    return { items, folded: document.querySelector('[data-testid="rail"]').dataset.folded, mastheadHeight: Math.round(top.height), railWidth: Math.round(box(document.querySelector('[data-testid="rail"]')).width) };
  });
const PAGES = [
  ['open-crew', 'crew', '[data-testid="lineup"]'],
  // 進度, right after 隊員.
  ['open-progress', 'progress', '[data-testid="progress-page"]'],
  ['open-bench', 'bench', '[data-testid="bench"]'],
  // 企劃室 under 工作台.
  ['open-planning', 'planning', '[data-testid="planning-head"]'],
  ['open-shelf', 'shelf', '[data-testid="shelf"]'],
  ['open-team-board', 'board', '[data-testid="team-board"]'],
  ['open-git', 'git', '[data-testid="git-page"]'],
  ['open-run-sheet', 'run-sheet', '[data-testid="run-sheet-page"]'],
  ['open-quests', 'quests', '[data-testid="quest-log"]'],
  ['open-settings', 'settings', '[data-testid="settings-page"]'],
];

let exitCode = 0;
try {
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
  // A notice over the page (the quick note's key taken by another LUDYN on this computer) is not part of the frame.
  const dismissNotice = async () => {
    if ((await $('notice').count()) > 0) await $('notice').locator('.button--quiet').click();
    await sleep(200);
  };
  await dismissNotice();

  // 1. The project list: the top bar is 44 px; the rail's upper part is empty; 我的桌面, 差事簿 and 設定 at the bottom.
  const lobby = await rail();
  measures.lobby = lobby;
  assert.equal(lobby.mastheadHeight, 44);
  assert.equal(lobby.railWidth, 80);
  // My Desk joined the lower part in the crew frame, above 差事簿.
  assert.deepEqual(lobby.items.map((one) => one.id), ['open-outside', 'open-desk', 'open-quests', 'open-settings'], 'the member outside every project is above My Desk (2026-12-07)');
  assert.equal(await $('connection').locator('.connection__dot').count(), 1);
  assert.equal(await $('connection').evaluate((node) => node.querySelector('.connection__text').getBoundingClientRect().width <= 1), true, 'all well: a dot only (the words for readers)');
  await shot('00-lobby-1366');
  passed('the project list: a 44 px top bar, the 80 px rail with only 差事簿 and 設定, the connection a dot only');

  // 2. In a project: seven pages on top in order and two at the bottom, each 68 px wide and at least 50 px high with its
  //    words; 隊員 is the page in front, gold.
  const projectId = (await api('POST', '/projects', { folderPath: project })).id;
  await api('POST', `/projects/${projectId}/members`, { roleId: 'engineer', cli: 'claude-code', name: '程式' });
  await api('PATCH', `/projects/${projectId}`, { isOpen: true });
  await api('PATCH', '/workspace', { activeProjectId: projectId });
  await page.reload();
  await page.locator('[data-testid="connection"][data-state="live"][data-ready="true"]').waitFor({ timeout: 20_000 });
  await dismissNotice();
  await $('open-crew').waitFor();
  const inside = await rail();
  measures.project1366 = inside;
  // 我的桌面 sits in the lower part, above 差事簿, since the crew frame.
  const withDesk = [...PAGES.map(([id]) => id)];
  withDesk.splice(withDesk.indexOf('open-quests'), 0, 'open-outside', 'open-desk');
  assert.deepEqual(inside.items.map((one) => one.id), withDesk);
  assert.deepEqual(inside.items.map((one) => one.words), ['隊員', '進度', '點子', '企劃室', '書架', '佈告欄', 'Git', '指令單', '助理', '我的桌面', '差事簿', '設定']);
  // Full size when all fit, otherwise the whole rail compact (44 px), never folded while compact fits. With 企劃室
  // a 1366×768 window is compact (about 780 px of content needed for full size).
  const insideLow = await $('rail').getAttribute('data-low');
  const lowestOk = insideLow === 'true' ? 44 : 50;
  assert.ok(inside.items.every((one) => one.width === 68 && one.height >= lowestOk - 0.5 && one.wordsSeen), `${insideLow === 'true' ? 'compact' : 'full size'}: ${JSON.stringify(inside.items)}`);
  for (let index = 1; index < inside.items.length; index++) assert.ok(inside.items[index].top >= inside.items[index - 1].bottom, `${inside.items[index].id} below ${inside.items[index - 1].id}`);
  assert.equal(inside.items.find((one) => one.current === 'page')?.id, 'open-crew');
  assert.equal(inside.folded, '0');
  // At 1366×768 nothing on the rail is cut or has to be scrolled.
  const cut = await page.evaluate(() => {
    const boxes = [document.querySelector('[data-testid="rail"]'), ...document.querySelectorAll('[data-testid="rail"] .rail__part')];
    return boxes.map((one) => one.scrollHeight - one.clientHeight);
  });
  assert.ok(cut.every((over) => over <= 0), `the rail at 768 high is neither cut nor scrolled: ${JSON.stringify(cut)}`);
  assert.ok(inside.items.at(-1).bottom <= 768, 'the last item is inside the window');
  passed(`in a project: 隊員 進度 點子 企劃室 書架 佈告欄 Git 指令單 on top, 我的桌面 差事簿 設定 at the bottom; every item 68 px wide, ${insideLow === 'true' ? 'compact (44 px, all eleven fit only so)' : 'full size (at least 50 px)'}, its words seen, none folded; 隊員 is the one in front`);

  // 3. Every page from the rail at 1366x768: it opens and is the gold one; pressing it again keeps it; 隊員 goes back.
  for (const [id, name, marker] of PAGES) {
    await $(id).click();
    await page.locator(marker).first().waitFor({ timeout: 10_000 });
    await sleep(300);
    await dismissNotice();
    assert.equal(await $(id).getAttribute('aria-current'), 'page', `${name} is the page in front`);
    await shot(`01-${name}-1366`);
    if (id !== 'open-crew') {
      await $(id).click();
      await sleep(300);
      assert.equal(await $(id).getAttribute('aria-current'), 'page', `pressing ${name} again keeps it`);
      assert.ok((await page.locator(marker).count()) > 0, `${name} still shown`);
      await $('open-crew').click();
      await $('lineup').waitFor();
      assert.equal(await $('open-crew').getAttribute('aria-current'), 'page', '隊員 goes back to the crew');
    }
  }
  passed('1366x768: each of the ten pages opens from the rail and is the gold one; pressing it again keeps it; 隊員 always goes back to the crew workspace');

  // 4. 860x540: each item 44 px with 11 px words, all seen; with 企劃室, 指令單 go into 更多 (the page in
  //    front never does); every page again, a picture each, the folded two through 更多.
  await size(860, 540);
  await sleep(600);
  await dismissNotice();
  const low = await rail();
  measures.project860 = low;
  assert.equal(low.folded, '3', 'three folded at 860x540 (the member outside every project and 進度 are on the rail)');
  assert.ok(!low.items.some((one) => one.id === 'open-run-sheet'), `指令單 in 更多: ${low.items.map((one) => one.id).join(' ')}`);
  assert.ok(low.items.every((one) => one.height >= 44 && one.height <= 46 && one.font === '11px' && one.wordsSeen), JSON.stringify(low.items));
  for (const [id, name, marker] of PAGES) {
    if ((await page.locator(`[data-testid="rail"] .rail__part--project > [data-testid="${id}"], [data-testid="rail"] .rail__part--across > [data-testid="${id}"]`).count()) === 0) {
      await $('rail-more').click();
      await page.locator(`[data-testid="rail-more-menu"] [data-testid="${id}"]`).click();
    } else await $(id).click();
    await page.locator(marker).first().waitFor({ timeout: 10_000 });
    await sleep(300);
    await dismissNotice();
    await shot(`02-${name}-860`);
  }
  await $('open-crew').click();
  passed('860x540: every item 44 px with 11 px words and its words seen; 指令單 in 更多; each page a picture (the two through 更多)');

  // 5. English, whose names can take two lines: no item lies over the next one and every word is inside its own item, at
  //    both sizes and in both languages. With the height once fixed at 44 px the same measure does find the overlap.
  const inItems = () =>
    page.evaluate(() => {
      const items = [...document.querySelectorAll('[data-testid="rail"] .rail__item')].map((item) => ({ name: item.textContent.trim(), box: item.getBoundingClientRect(), words: item.querySelector('.rail__label')?.getBoundingClientRect() }));
      const parts = [document.querySelector('[data-testid="rail"]'), ...document.querySelectorAll('[data-testid="rail"] .rail__part')];
      return {
        wrong: items.flatMap((one, index) => [...(index > 0 && one.box.top < items[index - 1].box.bottom - 0.5 ? [`${one.name} over ${items[index - 1].name}`] : []), ...(one.words && (one.words.bottom > one.box.bottom + 0.5 || one.words.top < one.box.top - 0.5) ? [`${one.name}: words outside`] : []), ...(one.box.bottom > innerHeight ? [`${one.name}: below the window`] : [])]),
        cut: Math.max(...parts.map((one) => one.scrollHeight - one.clientHeight)),
        folded: document.querySelector('[data-testid="rail"]').dataset.folded,
        low: document.querySelector('[data-testid="rail"]').dataset.low,
        heights: items.map((one) => [one.name, Math.round(one.box.height)]),
      };
    });
  for (const [language, width, height] of [['zh-TW', 860, 540], ['zh-TW', 1366, 768], ['en', 1366, 768], ['en', 860, 540]]) {
    await api('PATCH', '/settings?scope=global', { values: { 'language.interface': language } });
    await size(width, height);
    await sleep(600);
    await dismissNotice();
    const seen = await inItems();
    measures[`${language}-${height}`] = seen;
    assert.deepEqual(seen.wrong, [], `${language} ${width}x${height}`);
    assert.ok(seen.cut <= 0, `${language} ${width}x${height}: nothing cut or scrolled (${seen.cut})`);
    if (height === 768) assert.equal(seen.folded, '0', `${language}: nothing in 更多 at 768`);
    await shot(`03-${language}-${height}`);
    if (language === 'en' && height === 768) {
      const old = await page.addStyleTag({ content: '.rail[data-low="true"] .rail__item { height: 44px !important; }' });
      const before = await inItems();
      measures.oldRule = before;
      assert.ok(before.wrong.length > 0, 'the old fixed height does overlap: the measure finds it');
      await shot('03-en-768-old-rule');
      await old.evaluate((node) => node.remove());
      await sleep(200);
    }
  }
  passed('Chinese and English at 1366x768 and 860x540: no item over another, every word inside its item, nothing folded at 768');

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
console.log(exitCode === 0 ? `rail: ${step} steps ok; pictures in ${shotsDir}` : 'rail: FAILED');
process.exit(exitCode);
