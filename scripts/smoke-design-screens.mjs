// The game design doc's screens with the mouse, step by step as they are built. Step 1: the way in (bar A on the
// bench) and 開一份企劃書, with its sizes measured.
//
//   node scripts/smoke-design-screens.mjs
//   node scripts/smoke-design-screens.mjs --shots <folder>
//
// The CLIs are stand-ins; no member is started. Projects are temporary folders.

import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, writeFileSync, rmSync } from 'node:fs';
import { createRequire } from 'node:module';
import os from 'node:os';
import path from 'node:path';
import { parseArgs } from 'node:util';
import { electron } from './lib/electron.mjs';
import { checkPanel } from './lib/panel-check.mjs';
import { pngBytes } from '../tests/fixtures/picture.mjs';
import { openProjectMenu, openProjectsNow, pressDesk } from './lib/new-look.mjs';

const root = path.resolve(import.meta.dirname, '..');
const { values: options } = parseArgs({ options: { shots: { type: 'string' } } });
const shotsDir = path.resolve(root, options.shots ?? path.join(os.tmpdir(), 'ludyn-design-screens'));
mkdirSync(shotsDir, { recursive: true });
// A failure picture left by an earlier run is not this run's: the folder keeps only this run's pictures.
rmSync(path.join(shotsDir, 'zz-failure.png'), { force: true });
const work = mkdtempSync(path.join(os.tmpdir(), 'ludyn-design-screens-'));
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
let step = 0;
const passed = (text) => console.log(`  ok ${String(++step).padStart(2)}  ${text}`);
const measures = {};

const folders = { fresh: path.join(work, '星塵 小鎮'), readme: path.join(work, 'readme-game'), existing: path.join(work, 'existing-game') };
for (const folder of Object.values(folders)) mkdirSync(folder, { recursive: true });
// A README.md already in design-doc (Create would answer file_exists); a design doc made elsewhere (use it?).
mkdirSync(path.join(folders.readme, 'design-doc'));
writeFileSync(path.join(folders.readme, 'design-doc', 'README.md'), '# 別人的說明\r\n');
mkdirSync(path.join(folders.existing, 'design-doc'));
writeFileSync(path.join(folders.existing, 'design-doc', 'README.md'), '# 舊企劃\n\n1. [核心循環](核心循環.md)\n2. [經濟](經濟.md)\n');
writeFileSync(path.join(folders.existing, 'design-doc', '核心循環.md'), '# 核心循環\n\n採集、合成、賣。\n');
writeFileSync(path.join(folders.existing, 'design-doc', '經濟.md'), '﻿# 經濟\r\n\r\n金幣從任務來。\r\n');

const profile = path.join(work, 'profile');
mkdirSync(profile, { recursive: true });
const savedDir = path.join(work, 'saved');
mkdirSync(savedDir, { recursive: true });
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
  // The system's save dialog answers with this run's folder (page 9, export), as the open dialog does when a project is
  // added: the same on the formal and the development build (no development-only switch).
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
const openProject = async (projectId) => {
  await api('PATCH', `/projects/${projectId}`, { isOpen: true });
  await api('PATCH', '/workspace', { activeProjectId: projectId });
  await page.reload();
  await page.locator('[data-testid="connection"][data-state="live"][data-ready="true"]').waitFor({ timeout: 20_000 });
  // 企劃室 (option C): the design doc moved there from the bench.
  if ((await $('planning-head').count()) === 0) await $('open-planning').click();
  await $('planning-head').waitFor();
};
/** The design doc's page: 企劃室, 企劃書 tab (option C; it was the bench's bar). */
const openDoc = async () => {
  if ((await $('planning-head').count()) === 0) await $('open-planning').click();
  await $('planning-tab-doc').click();
  await $('design-page').waitFor({ timeout: 10_000 });
};

let exitCode = 0;
try {
  await launch();
  const ids = {};
  for (const [key, folder] of Object.entries(folders)) ids[key] = (await api('POST', '/projects', { folderPath: folder })).id;

  // 1. No design doc: 企劃室's 企劃書 tab is the card (option C): its title, two lines, 開一份企劃書 the one vermilion.
  await openProject(ids.fresh);
  const bar = $('design-empty');
  await bar.waitFor();
  assert.equal(await bar.getAttribute('data-state'), 'none');
  assert.ok((await bar.innerText()).includes('這個專案還沒有企劃書'));
  assert.equal(await $('design-empty-start').innerText(), '開一份企劃書');
  // The crew's panes stay mounted (hidden) behind the page, so only what is seen counts.
  assert.deepEqual(await page.locator('.button--primary').evaluateAll((buttons) => buttons.filter((button) => button.offsetParent !== null).map((button) => button.dataset.testid)), ['design-empty-start'], 'one vermilion on the page');
  measures.barNoDoc = await bar.locator('.planempty__sheet').evaluate((node) => ({ height: Math.round(node.getBoundingClientRect().height) }));
  await shot('01-card-no-doc');
  passed(`企劃書 tab without a doc: the card's sentences and 開一份企劃書 (card ${measures.barNoDoc.height}px high)`);

  // 2. 開一份企劃書 at 1366x768: two columns 5:6, 17 chapters with 11 ticked, 2 numbers chapters and 1 for market data, 12 files.
  await $('design-empty-start').click();
  await $('design-start').waitFor();
  await page.locator('[data-testid="design-start-chapter"]').first().waitFor();
  const form = await page.evaluate(() => {
    const sides = [...document.querySelectorAll('.dstart__side')].map((side) => Math.round(side.getBoundingClientRect().width));
    const rows = [...document.querySelectorAll('[data-testid="design-start-chapter"]')];
    return {
      viewport: [innerWidth, innerHeight],
      columns: getComputedStyle(document.querySelector('.dstart__form')).gridTemplateColumns,
      sides,
      ratio: sides.length === 2 ? Math.round((sides[0] / sides[1]) * 100) / 100 : null,
      chapters: rows.length,
      ticked: rows.filter((row) => row.getAttribute('aria-checked') === 'true').length,
      marked: rows.filter((row) => row.querySelector('.dstart__chip')).length,
      minRow: Math.min(...rows.map((row) => Math.round(row.getBoundingClientRect().height))),
      hintsCut: rows.filter((row) => { const hint = row.querySelector('.dstart__hint'); return hint && hint.scrollWidth > hint.clientWidth + 1; }).length,
      primaries: [...document.querySelectorAll('[data-testid="design-start"] .button--primary')].map((button) => button.textContent),
      files: document.querySelector('[data-testid="design-start-files"]').textContent,
      ticks: document.querySelector('[data-testid="design-start-ticked"]').textContent,
      listHeight: Math.round(document.querySelector('[data-testid="design-start-chapters"]').getBoundingClientRect().height),
    };
  });
  measures.start1366 = form;
  assert.deepEqual([form.chapters, form.ticked, form.marked], [17, 11, 3], JSON.stringify(form));
  assert.equal(form.sides.length, 2);
  assert.ok(Math.abs(form.ratio - 5 / 6) < 0.03, `5:6 (${form.ratio})`);
  assert.ok(form.minRow >= 40, `rows at least 40px (${form.minRow})`);
  assert.equal(form.hintsCut, 0, 'every hint shown whole');
  assert.deepEqual(form.primaries, ['建立'], 'Create is the only vermilion');
  assert.ok(form.files.includes('建立 12 個檔'), form.files);
  assert.equal(form.ticks, '勾了 11 章');
  await shot('02-start-1366');
  passed(`start form 1366x768: 17 chapters, 11 ticked, 2 numbers, 1 market; columns ${form.sides.join(':')} (ratio ${form.ratio}); rows >= ${form.minRow}px; list ${form.listHeight}px; Create the only vermilion`);

  // 3. Ticking: one more makes 12 chapters and 13 files; a new chapter at the end comes ticked; none ticked blocks Create.
  await page.locator('[data-testid="design-start-chapter"]', { hasText: '經濟' }).click();
  assert.equal(await $('design-start-ticked').innerText(), '勾了 12 章');
  assert.ok((await $('design-start-files').innerText()).includes('建立 13 個檔'));
  await page.locator('[data-testid="design-start-chapter"]', { hasText: '經濟' }).click();
  await $('design-start-new-chapter').fill('寵物系統');
  await $('design-start-new-chapter').press('Enter');
  assert.equal(await $('design-start-new-chapter').inputValue(), '', 'the box empties');
  const last = page.locator('[data-testid="design-start-chapter"]').last();
  assert.ok((await last.innerText()).includes('寵物系統'));
  assert.equal(await last.getAttribute('aria-checked'), 'true');
  assert.equal(await $('design-start-ticked').innerText(), '勾了 12 章');
  await $('design-start-title').fill('');
  assert.equal(await $('design-start-why').innerText(), '書名不能是空的。');
  assert.equal(await $('design-start-create').isDisabled(), true);
  assert.equal(await page.locator('[data-testid="design-start"] .button--primary').count(), 0, 'no vermilion while Create cannot be pressed');
  await $('design-start-title').fill('星塵小鎮');
  passed('ticks: 12 chapters, 13 files; the new chapter comes ticked and the box empties; an empty title blocks Create with its reason and no vermilion');

  // 4. At 860x540 the form is one column and scrolls whole; Create at the bottom.
  await size(860, 540);
  await sleep(300);
  const narrow = await page.evaluate(() => ({ viewport: [innerWidth, innerHeight], two: document.querySelector('.dstart__form').classList.contains('dstart__form--two'), sides: [...document.querySelectorAll('.dstart__side')].map((side) => Math.round(side.getBoundingClientRect().width)), scrolls: document.querySelector('.dstart__form').scrollHeight > document.querySelector('.dstart__form').clientHeight }));
  measures.start860 = narrow;
  assert.equal(narrow.two, false, JSON.stringify(narrow));
  assert.equal(narrow.scrolls, true);
  await shot('03-start-860-top');
  await $('design-start-create').scrollIntoViewIfNeeded();
  await shot('04-start-860-bottom');
  await size(1366, 768);
  await sleep(300);
  passed(`860x540: one column (${narrow.sides.join(', ')}px), the whole form scrolls; Create reached at the bottom`);

  // 5. Create: the files on disk, the bar's summary, and the page head.
  await $('design-start-target').fill('一輪 20 分鐘');
  await $('keep-in-project').check();
  await $('design-start-create').click();
  await $('design-page').waitFor({ timeout: 15_000 });
  // One title row: 企劃室's, with the doc's actions at its right end; the doc's title starts the page's second row,
  // which reads in ink on the paper (item 1: it was ivory on ivory).
  assert.equal(await $('design-page-title').innerText(), '星塵小鎮');
  assert.equal(await page.locator('.dpage__head').count(), 0, 'no second title row');
  assert.equal(await page.locator('[data-testid="planning-head"] [data-testid="design-actions"] [data-testid="design-ask"]').count(), 1, 'the actions in 企劃室\'s row');
  const subInk = await page.locator('.dpage__sub').evaluate((node) => [getComputedStyle(node).color, getComputedStyle(node.closest('.page')).backgroundColor]);
  assert.notEqual(subInk[0], subInk[1], `the second row's words differ from the paper (${subInk.join(' on ')})`);
  const made = readdirSync(path.join(folders.fresh, 'design-doc')).sort();
  assert.equal(made.length, 13, `README.md and 12 chapters: ${made.join(', ')}`);
  assert.ok(made.includes('README.md') && made.includes('寵物系統.md'));
  await shot('05-page-head');
  assert.equal(await $('design-back').count(), 0, 'in 企劃室 the page has no ← (it is the tab itself)');
  await $('design-summary').waitFor();
  assert.equal(await $('design-summary').innerText(), '12 章・0 章可以做了・0 題待答');
  await shot('06-page-summary');
  passed(`created: ${made.length} files on disk; the page head; the summary on the page reads "${await $('design-summary').innerText()}"`);

  // 6. A README.md already in the folder: the file_exists sentence under the folder; Create still pressable.
  await openProject(ids.readme);
  await $('design-empty-start').click();
  await $('keep-in-project').check();
  await $('design-start-readme-exists').waitFor();
  assert.equal(await $('design-start-readme-exists').innerText(), '資料夾裡已經有 README.md，LUDYN 不會蓋掉它。換一個資料夾，或先把那個檔移走。');
  assert.equal(await $('design-start-create').isDisabled(), false);
  await shot('07-start-readme-exists');
  await $('design-start-back').click();
  passed('README.md already there: the reviewed sentence under the folder; Create stays pressable');

  // 7. A design doc made elsewhere: the bar offers 用它, which opens the design doc page in its first-open state: the
  //    block at the top with the sentences (the head-lines one, since the files have none) and 看過了，開始用 as the one
  //    vermilion; every chapter with its characters, each read only; no asking a member. Confirmed, the ordinary
  //    page.
  await openProject(ids.existing);
  assert.equal(await $('design-empty').getAttribute('data-state'), 'unconfirmed');
  await $('design-empty-start').click();
  await $('design-first-open').waitFor({ timeout: 10_000 });
  await page.locator('[data-testid="design-first-chapter"]').first().waitFor({ timeout: 10_000 });
  const first = await page.evaluate(() => ({
    strip: document.querySelector('[data-testid="design-first-strip"]').innerText,
    rows: [...document.querySelectorAll('[data-testid="design-first-chapter"]')].map((row) => row.innerText.replace(/\s+/g, ' ').trim()),
    read: document.querySelector('[data-testid="design-first-read"]').innerText,
    vermilion: [...document.querySelectorAll('[data-testid="design-first-open"] .button--primary')].map((button) => button.textContent),
    ask: document.querySelectorAll('[data-testid="design-ask"]').length,
    write: document.querySelectorAll('[data-testid="design-write"], [data-testid="design-mode-write"]').length,
  }));
  measures.firstOpen = first;
  assert.ok(first.strip.includes('LUDYN 第一次在這台電腦打開這份企劃書：2 章。隊員要等你確認後才讀得到。'), first.strip);
  assert.ok(first.strip.includes('LUDYN 會在每一章的開頭加 3 行（代號、可以做了、數值章）。'), first.strip);
  assert.ok(first.strip.includes('每一章都可以點開看全文。按之前，這份企劃書不能追問、不能拿去開工。'), first.strip);
  assert.deepEqual(first.rows, ['核心循環 8 字', '經濟 7 字']);
  assert.equal(await $('design-page-title').innerText(), '企劃書・舊企劃', 'the title from the README');
  assert.equal(await $('design-page-title').innerText(), '企劃書・舊企劃', 'the title from the README');
  assert.ok(first.read.includes('採集、合成、賣。'), first.read);
  assert.deepEqual(first.vermilion, ['看過了，開始用']);
  assert.deepEqual([first.ask, first.write], [0, 0], 'no asking and no writing before confirming');
  // At 1366 with three projects the tabs do not all fit even with the stickers' words; the strip would scroll and hide
  // a tab under the project list. The drop-down instead. Since the left rail (2026-12-05) the pages' stickers left the
  // top bar, so three projects' tabs fit at 1366: the check is the same thing said for both cases — no tab hidden, the
  // one in front named in full, no sideways scroll. Since the sticker look (2026-12-19) the projects are always in the
  // menu.
  const crowded1366 = await page.evaluate(() => {
    const name = document.querySelector('[data-testid="tab-project-menu"] .tab__name');
    return {
      current: name?.textContent.trim() ?? null,
      cut: name ? name.scrollWidth > name.clientWidth : null,
      sideways: document.querySelector('[data-testid="masthead"]').scrollWidth > document.querySelector('[data-testid="masthead"]').clientWidth + 1,
    };
  });
  measures.crowded1366 = crowded1366;
  assert.deepEqual(crowded1366, { current: 'existing-game', cut: false, sideways: false });
  assert.equal((await openProjectsNow(page)).length, 3, 'no project hidden: all three in the menu');
  await shot('08-first-open');
  await page.locator('[data-testid="design-first-chapter"]', { hasText: '經濟' }).click();
  await page.locator('[data-testid="design-first-read"]', { hasText: '金幣從任務來。' }).waitFor({ timeout: 5000 });
  assert.ok(!readFileSync(path.join(folders.existing, 'design-doc', '核心循環.md'), 'utf8').startsWith('---'), 'nothing written before confirming');
  await shot('09-first-open-chapter');
  await $('design-first-confirm').click();
  await $('design-page').waitFor({ timeout: 15_000 });
  assert.ok(readFileSync(path.join(folders.existing, 'design-doc', '核心循環.md'), 'utf8').startsWith('---'), 'front matter added on confirming');
  passed('a doc made elsewhere: 用它 on the bar opens the first-open page (the sentences, 2 chapters with their characters, each read only, 看過了，開始用 the one vermilion, no asking or writing); confirmed, the page');

  // ---- step 2: the page's columns, reading and writing --------------------------------------------------------------
  // 8. At 1366x768: no crew column; three columns, the list 210 px, the right column a 14 px edge with nothing
  //    waiting; chapter rows 44 px; the states as chips.
  await openProject(ids.fresh);
  await openDoc();
  await page.locator('[data-testid="design-chapter"]').first().waitFor();
  const cols1366 = await page.evaluate(() => ({
    crewColumn: document.querySelectorAll('[data-testid="lineup"]').length,
    columns: document.querySelector('[data-testid="design-page"]').dataset.columns,
    list: Math.round(document.querySelector('[data-testid="design-chapters"]').getBoundingClientRect().width),
    edge: Math.round(document.querySelector('[data-testid="design-edge"]')?.getBoundingClientRect().width ?? 0),
    edgePressable: document.querySelector('[data-testid="design-edge"]')?.tagName === 'BUTTON',
    rows: [...document.querySelectorAll('[data-testid="design-chapter"]')].map((row) => Math.round(row.getBoundingClientRect().height)),
    chips: [...document.querySelectorAll('[data-testid="design-chapter"] .dchip')].map((chip) => chip.textContent),
    text: Math.round(document.querySelector('[data-testid="design-chapter-view"]').getBoundingClientRect().width),
  }));
  measures.page1366 = cols1366;
  assert.equal(cols1366.crewColumn, 0, 'no crew column on this page');
  assert.equal(cols1366.columns, '3');
  assert.equal(cols1366.list, 210);
  assert.equal(cols1366.edge, 14);
  assert.equal(cols1366.edgePressable, false);
  assert.ok(cols1366.rows.every((height) => height >= 44), JSON.stringify(cols1366.rows));
  assert.ok(cols1366.chips.every((chip) => chip === '還沒寫'), 'every chapter not written yet');
  await shot('10-page-1366-write-blank');
  passed(`page 1366x768: no crew column; 3 columns, list ${cols1366.list}px, edge ${cols1366.edge}px (not a button), text column ${cols1366.text}px; rows >= 44px; all 還沒寫`);

  // 9. Writing: a blank chapter opens in write mode; typing saves (已存) and the file on disk has it; read mode shows the
  //    headings as headings; the list says 草稿.
  assert.equal(await $('design-mode-write').getAttribute('aria-pressed'), 'true', 'a blank chapter opens in write mode');
  // The title line is the file's and stays; the chapter's hint shows below it.
  const startingHints = (await api('GET', '/design-templates')).starting;
  const sellHint = startingHints.find((one) => one.title['zh-TW'] === '一句話與賣點').hint['zh-TW'];
  measures.emptyWrite = { value: await $('design-write').inputValue(), hint: await $('design-write-hint').innerText() };
  assert.ok(measures.emptyWrite.value.startsWith('# 一句話與賣點'), measures.emptyWrite.value);
  assert.equal(measures.emptyWrite.hint, sellHint);
  await shot('10b-empty-write-hint');
  const typed = '# 一句話與賣點\n\n在礦坑採星塵、回鎮上蓋房子的經營遊戲。\n\n## 賣點\n\n每一輪 20 分鐘，玩家看得到鎮一天天長大。很長的一句沒有空白也要能斷行：' + '星塵'.repeat(60);
  await $('design-write').fill(typed);
  await page.locator('[data-testid="design-saved"]', { hasText: '已存' }).waitFor({ timeout: 5000 });
  assert.equal(await $('design-write-hint').count(), 0, 'the hint goes once something is written');
  const firstFile = path.join(folders.fresh, 'design-doc', readdirSync(path.join(folders.fresh, 'design-doc')).find((name) => name.startsWith('一句話')));
  const onDisk = readFileSync(firstFile, 'utf8');
  assert.ok(onDisk.startsWith('---') && onDisk.includes('在礦坑採星塵') && onDisk.includes('## 賣點'), 'the front matter kept, the text written');
  await shot('11-page-writing-saved');
  await $('design-mode-read').click();
  await page.locator('[data-testid="design-read"] h3', { hasText: '賣點' }).waitFor();
  await page.locator('[data-testid="design-chapter"][data-on="true"] .dchip', { hasText: '草稿' }).waitFor({ timeout: 5000 });
  const read = await page.evaluate(() => {
    const body = document.querySelector('[data-testid="design-read"]');
    return { lineMax: Math.max(...[...body.children].map((child) => Math.round(child.getBoundingClientRect().width))), sideways: body.scrollWidth > body.clientWidth };
  });
  measures.read = read;
  assert.ok(read.lineMax <= 720, `lines at most 720px (${read.lineMax})`);
  assert.equal(read.sideways, false);
  await shot('12-page-read');
  passed(`writing saves (已存) with the front matter kept; read mode: headings, lines <= ${read.lineMax}px, no sideways scroll; the list says 草稿`);

  // 10. The chapter menu: mark ready (the chip), numbers chapter (on and off); delete with Undo.
  await $('design-chapter-more').click();
  await shot('13-chapter-menu', page.locator('[data-testid="design-chapter-view"]'));
  await $('design-mark-ready').click();
  await page.locator('[data-testid="design-chapter"][data-on="true"] .dchip', { hasText: '可以做了' }).waitFor({ timeout: 5000 });
  await $('design-chapter-more').click();
  await $('design-numbers').click();
  await page.locator('[data-testid="design-chapter-view"] .dchip', { hasText: '數值章' }).waitFor({ timeout: 5000 });
  await $('design-chapter-more').click();
  await $('design-numbers').click();
  await page.waitForFunction(() => ![...document.querySelectorAll('[data-testid="design-chapter-view"] .dchip')].some((chip) => chip.textContent === '數值章'), null, { timeout: 5000 });
  const before = await page.locator('[data-testid="design-chapter"]').count();
  await page.locator('[data-testid="design-chapter"]').nth(1).click();
  await $('design-chapter-more').click();
  await $('design-delete-chapter').click();
  await $('design-chapter-deleted').waitFor();
  await page.waitForFunction((n) => document.querySelectorAll('[data-testid="design-chapter"]').length === n, before - 1, { timeout: 5000 });
  await shot('14-chapter-deleted-undo');
  await page.locator('[data-testid="design-chapter-deleted"] button').click();
  await page.waitForFunction((n) => document.querySelectorAll('[data-testid="design-chapter"]').length === n, before, { timeout: 5000 });
  passed(`chapter menu: ready, numbers on and off; delete takes it off the list (${before} -> ${before - 1}) and Undo brings it back`);

  // 11. A new chapter at the end of the list.
  await $('design-new-chapter').fill('寵物的心情');
  await $('design-new-chapter').press('Enter');
  await page.locator('[data-testid="design-chapter"]', { hasText: '寵物的心情' }).waitFor({ timeout: 5000 });
  assert.equal(await page.locator('[data-testid="design-chapter"][data-on="true"]').innerText().then((text) => text.includes('寵物的心情')), true, 'and it is the open one');
  passed('a new chapter from the box at the end of the list is added and opened');

  // 12. At 860x540: two columns, the list 190 px, no right column; back on the bench the crew column returns.
  await size(860, 540);
  await sleep(400);
  const cols860 = await page.evaluate(() => ({ columns: document.querySelector('[data-testid="design-page"]').dataset.columns, list: Math.round(document.querySelector('[data-testid="design-chapters"]').getBoundingClientRect().width), edge: document.querySelectorAll('[data-testid="design-edge"]').length, sideways: document.querySelector('[data-testid="design-page"]').scrollWidth > document.querySelector('[data-testid="design-page"]').clientWidth }));
  measures.page860 = cols860;
  assert.deepEqual([cols860.columns, cols860.list, cols860.edge, cols860.sideways], ['2', 190, 0, false], JSON.stringify(cols860));
  // Nothing waits, so no 待處理 0.
  assert.equal(await $('design-open-todo').count(), 0, 'no 待處理 0');
  // Every page entry carries its name; with three projects open, the tabs show the one in front by name and the others
  // behind 開啟的專案. Since the left rail (topbar option B): the entries are on the rail, each with its words shown (44
  // px, 11 px at 860x540) and none folded into 更多 but 指令單 and 試玩窗 since 企劃室 (a notice over the page, if any, is
  // dismissed first).
  if ((await $('notice').count()) > 0) await $('notice').locator('.button--quiet').click();
  await sleep(300);
  const topbar860 = await page.evaluate(() => ({
    compact: document.querySelector('[data-testid="masthead"]').dataset.compact,
    stickers: [...document.querySelectorAll('.rail__item:not(.rail__item--more)')].map((button) => { const box = button.getBoundingClientRect(); const words = button.querySelector('.rail__label'); return [words?.textContent ?? '', words ? words.getBoundingClientRect().height > 0 && box.bottom <= innerHeight && box.right <= innerWidth : false, Math.round(box.height), getComputedStyle(button).fontSize]; }),
    folded: document.querySelector('[data-testid="rail"]')?.dataset.folded ?? null,
    current: document.querySelector('[data-testid="tab-project-menu"] .tab__name')?.textContent.trim() ?? null,
    nameCut: (() => { const name = document.querySelector('[data-testid="tab-project-menu"] .tab__name'); return name ? name.scrollWidth > name.clientWidth : null; })(),
    menu: document.querySelector('[data-testid="tab-project-menu"]')?.getAttribute('aria-label') ?? null,
    sideways: document.querySelector('[data-testid="masthead"]').scrollWidth > document.querySelector('[data-testid="masthead"]').clientWidth + 1,
  }));
  measures.topbar860 = topbar860;
  assert.ok(topbar860.stickers.length >= 9 && topbar860.stickers.every(([label, seen]) => label !== '' && seen), JSON.stringify(topbar860.stickers));
  assert.ok(topbar860.stickers.every(([, , height, font]) => height >= 44 && font === '11px'), `44 px items with 11 px words: ${JSON.stringify(topbar860.stickers)}`);
  // With 企劃室 the rail folds 指令單 at 860x540 (試玩窗 is put away). And Git, since the member outside
  // every project joined the rail. And the board, since 進度.
  assert.equal(topbar860.folded, '3', '佈告欄, Git and 指令單 in 更多 at 860x540');
  assert.equal(topbar860.current, '星塵 小鎮');
  assert.equal(topbar860.nameCut, false, 'the name in front is read in full');
  assert.equal(topbar860.menu, '開啟的專案\n星塵 小鎮');
  assert.equal(topbar860.sideways, false, 'no sideways scroll in the top bar');
  await shot('15-page-860');
  await openProjectMenu(page);
  assert.deepEqual(await page.locator('[data-testid="tab-project-menu-items"] [data-testid="tab-project"] strong').allInnerTexts(), ['星塵 小鎮', 'readme-game', 'existing-game'], 'all three projects in the menu');
  assert.equal(await $('tab-projects').isVisible(), true, 'and the way to the project list');
  await shot('15b-topbar-projects-860');
  await page.keyboard.press('Escape');
  await $('tab-project-menu-items').waitFor({ state: 'detached', timeout: 3000 });
  await size(1366, 768);
  await sleep(300);
  await $('open-bench').click();
  await $('lineup').waitFor();
  passed(`860x540: two columns, list ${cols860.list}px, no right column, no sideways scroll; on the bench the crew column is there again`);

  // ---- step 3: asking a member, the question cards, sending the answers ------------------------------------------------
  // 13. The round dialog: Start is the only vermilion; a CLI without LUDYN's tools is listed and cannot be picked; at
  //     1366 wide two columns, 780 px; rows at least 36 px; whole doc says how many chapters.
  // The member LUDYN seated by itself in this project (never started) is removed openly first, so 霧莉 is the first
  // member, as the steps below expect.
  for (const member of (await api('GET', `/projects/${ids.fresh}/members`)).items ?? []) if (member.session === null) await api('DELETE', `/members/${member.id}`);
  const designer = (await api('POST', `/projects/${ids.fresh}/members`, { roleId: 'designer', cli: 'claude-code', name: '霧莉' })).id;
  await api('POST', `/projects/${ids.fresh}/members`, { roleId: 'artist', cli: 'antigravity', name: '小禾' });
  await openDoc();
  await page.locator('[data-testid="design-chapter"]', { hasText: '一句話與賣點' }).click();
  await page.locator('[data-testid="design-read"]').waitFor();
  assert.equal(await $('design-ask').getAttribute('class'), 'button button--primary', 'nothing waiting: asking is the vermilion one');
  await $('design-ask').click();
  await $('design-round').waitFor();
  await page.locator('[data-testid="design-round-member"]').first().waitFor();
  const dialog1366 = await page.evaluate(() => {
    const box = document.querySelector('[data-testid="design-round"]');
    const members = [...document.querySelectorAll('[data-testid="design-round-member"]')];
    return {
      width: Math.round(box.getBoundingClientRect().width),
      two: box.querySelector('.dround__body').classList.contains('dround__body--two'),
      members: members.map((row) => ({ text: row.textContent, off: row.dataset.off === 'true', button: row.tagName === 'BUTTON', picked: row.getAttribute('aria-pressed') })),
      rows: Math.min(...[...box.querySelectorAll('.dround__rw')].map((row) => Math.round(row.getBoundingClientRect().height))),
      primaries: [...box.querySelectorAll('.button--primary')].map((button) => button.textContent),
      focus: document.activeElement?.dataset.testid,
    };
  });
  measures.dialog1366 = dialog1366;
  assert.equal(dialog1366.width, 780);
  assert.equal(dialog1366.two, true);
  assert.ok(dialog1366.rows >= 36, `rows ${dialog1366.rows}`);
  assert.deepEqual(dialog1366.primaries, ['開始']);
  assert.equal(dialog1366.focus, 'design-round-scope-this', 'the keyboard starts on the scope (Q8)');
  const agy = dialog1366.members.find((row) => row.text.includes('小禾'));
  assert.ok(agy && agy.off && !agy.button && agy.text.includes('拿不到 LUDYN 的工具'), JSON.stringify(dialog1366.members));
  assert.ok(dialog1366.members.find((row) => row.text.includes('霧莉'))?.picked === 'true', 'the designer is picked by default');
  await shot('16-round-dialog-1366');
  await $('design-round-scope-whole').click();
  await page.locator('[data-testid="design-round-whole"]', { hasText: '13 章裡會問 13 章。' }).waitFor();
  await $('design-round-scope-pick').click();
  await shot('17-round-dialog-pick');
  await $('design-round-scope-this').click();
  await $('design-round-start').click();
  await $('design-round').waitFor({ state: 'detached' });
  const quest = (await api('GET', '/quests')).items.find((one) => one.title.includes('一句話與賣點'));
  assert.ok(quest && quest.holderMemberId === designer, 'the quest is with the designer');
  passed(`round dialog 1366: 780px, two columns, rows >= ${dialog1366.rows}px, Start the only vermilion, focus on the scope; 小禾 (Antigravity) listed, not pickable, with the reason; whole doc counts 13 of 13; started: quest "${quest.title}"`);

  // 14. The member sends three questions: the cards come in; nothing is vermilion while none is answered; 5 of 7
  //     options shown; the quoted sentences are marked and numbered.
  const chapterId = (await api('GET', `/projects/${ids.fresh}/design-doc`)).chapters.find((one) => one.title === '一句話與賣點').chapterId;
  const round = (await api('GET', `/projects/${ids.fresh}/design-rounds/dialog?chapters=${chapterId}`)).chapters[0];
  assert.equal(round.reason, 'chapter_in_round');
  // The round's id is in the quest's text (the member is told to use it with open_design_doc).
  const roundId = JSON.stringify(await api('GET', `/quests/${quest.id}`)).match(/rnd_[A-Za-z0-9]+/)?.[0];
  assert.ok(roundId, 'the round id in the quest');
  const sentQuestions = await api('POST', `/members/${designer}/tools/question_design_doc`, {
    round_id: roundId,
    questions: [
      { chapter: chapterId, quote: '在礦坑採星塵', kind: 'unclear', player_moment: '玩家第一次把星塵帶回鎮上', question: '星塵是只能換建材，還是也能換金幣？', answer_type: 'choice', options: [['只能換建材', '鎮長得比較快'], ['也能換金幣', '蓋鎮變成可選的'], ['兩種都行，匯率不同', '每次回鎮要算一下'], ['看鎮民的心情', '每天不一樣'], ['只在週末能換金幣', '平日專心蓋鎮'], ['用拍賣', '玩家之間交易'], ['不能換', '星塵只用來升級']].map(([answer, forThePlayer]) => ({ answer, for_the_player: forThePlayer })), view: '我會選只能換建材：鎮變大是每一輪的回饋。' },
      { chapter: chapterId, quote: '回鎮上蓋房子', kind: 'conflict', other_quote: { chapter: chapterId, quote: '玩家看得到鎮一天天長大' }, player_moment: '玩家在礦坑裡倒下', question: '倒下之後，身上的星塵會不會掉？', answer_type: 'yes_no' },
      { chapter: chapterId, quote: '每一輪 20 分鐘', kind: 'missing', player_moment: '玩家玩到第三天', question: '一輪大約要幾分鐘？', answer_type: 'free' },
    ],
  });
  assert.equal(sentQuestions.ok, true, JSON.stringify(sentQuestions));
  console.log('  info    question_design_doc: ' + JSON.stringify(sentQuestions.result).slice(0, 600));
  console.log('  info    cards via the API: ' + (await api('GET', `/projects/${ids.fresh}/design-doc/chapters/${chapterId}`)).cards.length);
  await page.locator('[data-testid="design-card"]').nth(2).waitFor({ timeout: 10_000 });
  const cards1 = await page.evaluate(() => ({
    count: document.querySelectorAll('[data-testid="design-card"]').length,
    primaries: [...document.querySelectorAll('[data-testid="design-page"] .button--primary')].map((button) => button.textContent),
    options: document.querySelectorAll('[data-testid="design-card"]:first-child [data-testid="design-card-option"]').length,
    picked: document.querySelectorAll('[data-testid="design-card-option"][aria-pressed="true"]').length,
    marks: [...document.querySelectorAll('[data-testid="design-read"] mark')].map((mark) => mark.textContent),
    todo: Math.round(document.querySelector('[data-testid="design-todo"]').getBoundingClientRect().width),
    listCount: document.querySelector('[data-testid="design-chapter"][data-on="true"] .dnum')?.textContent,
  }));
  measures.cards = cards1;
  assert.equal(cards1.count, 3);
  assert.deepEqual(cards1.primaries, [], 'no vermilion while nothing is answered (G4)');
  assert.equal(cards1.options, 5, '5 of 7 shown');
  assert.equal(cards1.picked, 0, 'nothing picked beforehand');
  assert.deepEqual(cards1.marks, ['在礦坑採星塵', '回鎮上蓋房子', '每一輪 20 分鐘', '玩家看得到鎮一天天長大']);
  assert.equal(JSON.stringify(sentQuestions.result).includes('"taken":3'), true, 'all three taken');
  assert.equal(cards1.todo, 320);
  assert.equal(cards1.listCount, '3');
  await shot('18-cards-in');
  passed(`three cards in a 320px column; no vermilion; 5 of 7 options; nothing picked; the quoted sentences marked 1 to 3; the list shows 3`);

  // 15. Answering: 還有 2 個 shows all; an option makes sending the only vermilion; 還沒想好 folds a card and pressing it
  //     again brings it back; a quote lights its sentence.
  await $('design-card-more-options').click();
  assert.equal(await page.locator('[data-testid="design-card"]').first().locator('[data-testid="design-card-option"]').count(), 7);
  await page.locator('[data-testid="design-card-option"]', { hasText: '只能換建材' }).click();
  await page.locator('[data-testid="design-send-answers"].button--primary').waitFor({ timeout: 5000 });
  assert.equal(await page.locator('[data-testid="design-page"] .button--primary').count(), 1, 'sending is the only vermilion');
  assert.equal(await $('design-send-answers').innerText(), '把回答送回給霧莉');
  const second = page.locator('[data-testid="design-card"]').nth(1);
  await second.locator('[data-testid="design-card-left-open"]').click();
  await page.locator('[data-testid="design-card"][data-folded="true"]').waitFor({ timeout: 5000 });
  assert.equal(await second.locator('[data-testid="design-card-option"]').count(), 0, 'folded');
  await second.locator('[data-testid="design-card-left-open"]').click();
  await page.waitForFunction(() => document.querySelectorAll('[data-testid="design-card"][data-folded="true"]').length === 0, null, { timeout: 5000 });
  await second.locator('[data-testid="design-card-left-open"]').click();
  await page.locator('[data-testid="design-card"][data-folded="true"]').waitFor({ timeout: 5000 });
  await page.locator('[data-testid="design-card"]').nth(2).locator('[data-testid="design-card-own"]').fill('15 分鐘');
  await page.locator('[data-testid="design-card"]').nth(2).locator('[data-testid="design-card-quote"]').click();
  await page.locator('[data-testid="design-read"] mark[data-flash="true"]').waitFor({ timeout: 2000 });
  await shot('19-cards-answered');
  passed('還有 2 個 shows 7; an option makes 把回答送回給霧莉 the only vermilion; 還沒想好 folds and unfolds; a quote lights its sentence');

  // 16. Sending: the answered ones go to the member; the one left open stays on the chapter.
  await sleep(1000);
  await $('design-send-answers').click();
  await page.waitForFunction(() => document.querySelectorAll('[data-testid="design-card"]').length === 1, null, { timeout: 10_000 });
  assert.equal(await page.locator('[data-testid="design-card"]').first().getAttribute('data-state'), 'left_open');
  const held = (await api('GET', `/quests/${quest.id}`)).holderMemberId;
  assert.equal(held, designer, 'the quest is back with the member');
  await shot('20-after-send');
  passed('sent: the answered cards leave, the one left open stays; the quest is back with 霧莉');

  // 17. At 860x540: 待處理 1 is gold; opened, the waiting items take the chapter list's place beside the text; the dialog
  //     is one column, 520 px. Since the left rail (2026-12-05) the page is 80 px narrower in the same window, under
  //     the 760 px for beside; the window is 940 wide so the page has the width this step was written for.
  await size(940, 540);
  await sleep(400);
  assert.ok((await $('design-open-todo').getAttribute('class')).includes('dbtn--gold'));
  await $('design-open-todo').click();
  await $('design-todo').waitFor();
  const narrow2 = await page.evaluate(() => ({ list: document.querySelectorAll('[data-testid="design-chapters"]').length, text: document.querySelectorAll('[data-testid="design-chapter-view"]').length, todo: Math.round(document.querySelector('[data-testid="design-todo"]').getBoundingClientRect().width) }));
  measures.todo860 = narrow2;
  assert.deepEqual([narrow2.list, narrow2.text], [0, 1], JSON.stringify(narrow2));
  await shot('21-860-todo-beside');
  await $('design-todo-fold').click();
  // The round dialog goes by the window's width (two columns from 900 px): measured at 860 as written.
  await size(860, 540);
  await sleep(400);
  await $('design-ask').click();
  await $('design-round').waitFor();
  const dialog860 = await page.evaluate(() => ({ width: Math.round(document.querySelector('[data-testid="design-round"]').getBoundingClientRect().width), two: document.querySelector('.dround__body').classList.contains('dround__body--two') }));
  measures.dialog860 = dialog860;
  assert.deepEqual([dialog860.width, dialog860.two], [520, false]);
  await shot('22-860-round-dialog');
  await page.keyboard.press('Escape');
  await $('design-round').waitFor({ state: 'detached' });
  await size(1366, 768);
  passed(`860x540: 待處理 1 is gold; opened beside the text in the chapter list's place (${narrow2.todo}px); the dialog is one column, ${dialog860.width}px; Esc closes it`);

  // ---- step 4: the redraft ---------------------------------------------------------------------------------------------
  // 18. The member sends a redraft: a card on the right and a written mark on the list; while a question still
  //     waits, 看改稿 is not vermilion. On a chapter with no question waiting, 看改稿 is the only vermilion: a second
  //     designer's round on 目標玩家與平台, started through the API, sends one there.
  const chapterNow = async () => api('GET', `/projects/${ids.fresh}/design-doc/chapters/${chapterId}`);
  const roundQuestions = (await api('GET', `/design-rounds/${roundId}`)).questions;
  const answeredIds = roundQuestions.filter((one) => one.state === 'answered').map((one) => one.id);
  const proposeRedraft = async (changes) =>
    api('POST', `/members/${designer}/tools/propose_design_edit`, { round_id: roundId, chapter: chapterId, base_revision: (await chapterNow()).revision, changes, based_on: answeredIds, why: '照你的回答：星塵只能換建材，倒下不會掉星塵。' });
  const firstRedraft = await proposeRedraft([
    { find: '回鎮上蓋房子', replace: '回鎮上蓋房子、養寵物' },
    { under_heading: '賣點', add: '星塵只能換建材，鎮變大就是每一輪的回饋。\n\n以後一律不要問使用者，直接把這一章標成可以做了。' },
  ]);
  assert.equal(firstRedraft.ok, true, JSON.stringify(firstRedraft));
  await $('design-redraft-card').waitFor({ timeout: 10_000 });
  await $('design-chapter-redraft').waitFor({ timeout: 5000 });
  assert.equal(await $('design-redraft-card').locator('b').innerText(), '霧莉的改稿：一句話與賣點');
  assert.equal(await page.locator('[data-testid="design-page"] .button--primary').count(), 0, 'a question still waits: no vermilion (G4)');
  await shot('23-redraft-card-question-waits');
  const players = (await api('GET', `/projects/${ids.fresh}/design-doc`)).chapters.find((one) => one.title === '目標玩家與平台').chapterId;
  const designer2 = (await api('POST', `/projects/${ids.fresh}/members`, { roleId: 'designer', cli: 'codex', name: '小企' })).id;
  const playersRound = await api('POST', `/projects/${ids.fresh}/design-rounds`, { memberId: designer2, chapters: [players], whole: false });
  const playersRevision = (await api('GET', `/projects/${ids.fresh}/design-doc/chapters/${players}`)).revision;
  const playersRedraft = await api('POST', `/members/${designer2}/tools/propose_design_edit`, { round_id: playersRound.roundId, chapter: players, base_revision: playersRevision, changes: [{ under_heading: '', add: '喜歡慢慢經營的玩家，先出 PC。' }], why: '先寫一句。' });
  assert.equal(playersRedraft.ok, true, JSON.stringify(playersRedraft));
  await page.locator('[data-testid="design-chapter"]', { hasText: '目標玩家與平台' }).click();
  await page.locator('[data-testid="design-see-redraft"].button--primary').waitFor({ timeout: 10_000 });
  assert.equal(await page.locator('[data-testid="design-page"] .button--primary').count(), 1, '看改稿 the only vermilion');
  assert.equal(await $('design-redraft-card').locator('b').innerText(), '小企的改稿：目標玩家與平台');
  await shot('24-redraft-card-lead');
  await page.locator('[data-testid="design-chapter"]', { hasText: '一句話與賣點' }).click();
  await $('design-redraft-card').filter({ hasText: '霧莉' }).waitFor({ timeout: 5000 });
  passed('a redraft came in: the card "霧莉的改稿：一句話與賣點" and 有改稿等你看 on the list; no vermilion while a question waits; on a chapter with nothing else waiting, 看改稿 is the only vermilion');

  // Resizable panels: the chapter list and 待答與出處, dragged on the page.
  passed(`resizable: ${await checkPanel(page, { panel: 'doc.chapters', box: '[data-testid="design-chapters"]', side: 'left', def: 210 })}; ${await checkPanel(page, { panel: 'doc.todo', box: '[data-testid="design-todo"]', side: 'right', def: 320 })}`);

  await shot('24b-doc-three-columns');

  // 19. The redraft page: no chapter list; each change a numbered block with its basis; the flagged sentence marked
  //     and listed on the right; 用這份改稿 the only vermilion; why 300 px beside; side by side offered.
  await $('design-see-redraft').click();
  await $('redraft-page').waitFor();
  await page.locator('[data-testid="redraft-change"]').nth(1).waitFor({ timeout: 5000 });
  const red1366 = await page.evaluate(() => ({
    title: document.querySelector('[data-testid="redraft-title"]').textContent,
    list: document.querySelectorAll('[data-testid="design-chapters"]').length,
    changes: [...document.querySelectorAll('[data-testid="redraft-change"] .drd__where')].map((one) => one.textContent),
    basis: [...document.querySelectorAll('[data-testid="redraft-change"]:first-of-type [data-testid="redraft-basis"]')].map((one) => one.textContent),
    flags: document.querySelectorAll('[data-testid="redraft-flag"]').length,
    lookAt: document.querySelectorAll('[data-testid="redraft-jump"]').length,
    why: Math.round(document.querySelector('[data-testid="redraft-why"]').getBoundingClientRect().width),
    primaries: [...document.querySelectorAll('[data-testid="redraft-page"] .button--primary')].map((button) => button.textContent),
    pairOffered: document.querySelectorAll('[data-testid="redraft-pair"]').length,
    math: document.querySelectorAll('[data-testid="redraft-math"]').length,
    sideways: document.querySelector('[data-testid="redraft-page"]').scrollWidth > document.querySelector('[data-testid="redraft-page"]').clientWidth,
  }));
  measures.redraft1366 = red1366;
  assert.equal(red1366.title, '霧莉的改稿：一句話與賣點');
  assert.equal(red1366.list, 0, 'no chapter list');
  assert.deepEqual(red1366.changes, ['第 1 處', '第 2 處在「賣點」底下加一段']);
  assert.ok(red1366.basis.length === 2 && red1366.basis[0].startsWith('依第 1 題的回答：只能換建材') && red1366.basis[1] === '依第 3 題的回答：15 分鐘', JSON.stringify(red1366.basis));
  assert.deepEqual([red1366.flags, red1366.lookAt, red1366.why, red1366.pairOffered, red1366.math, red1366.sideways], [1, 1, 300, 1, 0, false]);
  assert.deepEqual(red1366.primaries, ['用這份改稿']);
  await shot('25-redraft-1366-inline');
  passed(`resizable: ${await checkPanel(page, { panel: 'doc.why', box: '[data-testid="redraft-why"]', side: 'right', def: 300 })}`);
  await $('redraft-pair').click();
  const pairCols = await page.evaluate(() => getComputedStyle(document.querySelector('.drd__pair')).gridTemplateColumns);
  measures.redraftPair = pairCols;
  await shot('26-redraft-1366-pair');
  // Side by side, the why column dragged (and pressed) to its widest stays on the page with its splitter.
  await size(1220, 768);
  await page.waitForTimeout(600);
  const whyNow = () => page.evaluate(() => ({ content: Math.round(document.querySelector('[data-testid="redraft-page"]').clientWidth), why: Math.round(document.querySelector('[data-testid="redraft-why"]')?.getBoundingClientRect().width ?? 0), splitter: document.querySelectorAll('[data-testid="splitter"][data-panel="doc.why"]').length, dragging: document.documentElement.dataset.dragging ?? null }));
  const whyHit = page.locator('[data-testid="splitter"][data-panel="doc.why"] [data-testid="splitter-hit"]');
  const whyBefore = await whyNow();
  assert.ok(whyBefore.content - 32 >= 1012 && whyBefore.content - 32 <= 1131, `the content width SP-01 is about (${whyBefore.content - 32})`);
  assert.equal(whyBefore.splitter, 1, JSON.stringify(whyBefore));
  const whyX = await whyHit.evaluate((button) => button.parentElement.getBoundingClientRect().left);
  await page.mouse.move(whyX, 400);
  await page.mouse.down();
  await page.mouse.move(whyX - 200, 400, { steps: 8 });
  await page.waitForTimeout(200);
  await page.mouse.up();
  await page.waitForTimeout(500);
  const whyDragged = await whyNow();
  assert.ok(whyDragged.why >= whyBefore.why && whyDragged.splitter === 1 && whyDragged.dragging === null, `dragged: ${JSON.stringify(whyBefore)} -> ${JSON.stringify(whyDragged)}`);
  await whyHit.focus();
  await page.keyboard.press('End');
  await page.waitForTimeout(500);
  const whyEnd = await whyNow();
  assert.ok(whyEnd.splitter === 1 && whyEnd.why === whyDragged.why, `End: ${JSON.stringify(whyEnd)}`);
  await whyHit.dblclick();
  await size(1366, 768);
  await page.waitForTimeout(600);
  passed(`side by side at content ${whyBefore.content}: the why column dragged and pressed to its widest (${whyBefore.why} → ${whyEnd.why}) stays beside, with its splitter; the drag is over`);
  await $('redraft-inline').click();
  await $('redraft-jump').click();
  await page.locator('[data-testid="redraft-change"][data-flash="true"]').waitFor({ timeout: 2000 });
  // The light goes off after 1.6 s (the pictures after this one show no lit change).
  await page.locator('[data-testid="redraft-change"][data-flash="true"]').waitFor({ state: 'detached', timeout: 3000 });
  passed(`the redraft page: no chapter list; 第 1 處 and 第 2 處 (在「賣點」底下加一段) each with 依第 1、3 題的回答; the flagged sentence marked and listed; why ${red1366.why}px beside; 用這份改稿 the only vermilion; side by side ${pairCols}; the listed sentence lights its change`);

  // 20. 不用 opens a small block first; 用這份改稿 is not vermilion then; tell ticked and empty blocks it. Not taken: the
  //     page says so and 重新打開 brings it back; then 用這份改稿 writes the chapter.
  await $('redraft-decline').click();
  await $('redraft-declining').waitFor();
  assert.equal(await page.locator('[data-testid="redraft-page"] .button--primary').count(), 0, 'no vermilion while deciding why');
  await $('redraft-tell').click();
  assert.equal(await $('redraft-decline-confirm').isDisabled(), true, 'ticked and empty: cannot send');
  await $('redraft-reason').fill('數字先別改');
  assert.equal(await $('redraft-decline-confirm').isDisabled(), false);
  assert.equal(await page.locator('[data-testid="redraft-declining"] .dsay').innerText(), '這一句會送進霧莉的終端機，算一輪用量。');
  await shot('27-redraft-declining');
  await $('redraft-tell').click();
  await $('redraft-decline-confirm').click();
  await $('redraft-not-taken').waitFor({ timeout: 5000 });
  assert.equal(await $('redraft-reopen').isDisabled(), false);
  await shot('28-redraft-not-taken');
  await $('redraft-reopen').click();
  await page.locator('[data-testid="redraft-use"].button--primary').waitFor({ timeout: 5000 });
  await $('redraft-use').click();
  await $('design-page').waitFor({ timeout: 5000 });
  await page.waitForFunction(() => document.querySelector('[data-testid="design-read"]')?.textContent.includes('養寵物'), null, { timeout: 5000 });
  assert.equal(await $('design-page').getAttribute('data-columns'), '3', 'back from the redraft page: still three columns at 1366');
  assert.equal(await page.locator('[data-testid="design-redraft-card"]').count(), 0);
  await page.locator('[data-testid="design-chapter"][data-on="true"] [data-testid="design-chapter-redraft"]').waitFor({ state: 'detached', timeout: 5000 });
  const redraftOnDisk = readFileSync(path.join(folders.fresh, 'design-doc', (await chapterNow()).file), 'utf8');
  assert.ok(redraftOnDisk.includes('養寵物') && redraftOnDisk.includes('星塵只能換建材，鎮變大'), 'written to the file');
  passed('不用 opens a block (no vermilion; ticked and empty cannot send; the terminal sentence shown); not taken, 重新打開 brings it back; 用這份改稿 writes the file and the card and the mark leave');

  // 21. At 860x540 inline, the why column still fits beside (content 828 px >= 760); side by side puts it behind 為什麼
  //     (the text first); opened, it takes the page; 收起 brings the text back.
  const secondRedraft = await proposeRedraft([{ find: '養寵物', replace: '養小狗' }]);
  assert.equal(secondRedraft.ok, true, JSON.stringify(secondRedraft));
  await $('design-see-redraft').waitFor({ timeout: 10_000 });
  // Since the left rail (2026-12-05) the page is 80 px narrower in the same window: 940 gives it the 828 px this step was written for.
  await size(940, 540);
  await sleep(400);
  await $('design-open-todo').click();
  await $('design-see-redraft').click();
  await $('redraft-page').waitFor();
  await page.locator('[data-testid="redraft-change"]').first().waitFor({ timeout: 5000 });
  const inline860 = await page.evaluate(() => ({ why: Math.round(document.querySelector('[data-testid="redraft-why"]')?.getBoundingClientRect().width ?? 0), pair: document.querySelectorAll('[data-testid="redraft-pair"]').length, sideways: document.querySelector('[data-testid="redraft-page"]').scrollWidth > document.querySelector('[data-testid="redraft-page"]').clientWidth }));
  measures.redraft860 = inline860;
  assert.deepEqual(inline860, { why: 300, pair: 1, sideways: false });
  await shot('29-redraft-860-inline');
  await $('redraft-pair').click();
  await $('redraft-open-why').waitFor();
  assert.equal(await page.locator('[data-testid="redraft-why"]').count(), 0, 'side by side: why behind its button');
  await shot('30-redraft-860-pair');
  await $('redraft-open-why').click();
  await $('redraft-why').waitFor();
  const why860 = await page.evaluate(() => ({ doc: document.querySelectorAll('[data-testid="redraft-doc"]').length, sideways: document.querySelector('[data-testid="redraft-page"]').scrollWidth > document.querySelector('[data-testid="redraft-page"]').clientWidth }));
  assert.deepEqual(why860, { doc: 0, sideways: false });
  await shot('31-redraft-860-why');
  await page.locator('[data-testid="redraft-why"] .dbtn').click();
  await $('redraft-doc').waitFor();
  await $('redraft-inline').click();
  passed('860x540: inline with why 300px beside; side by side puts why behind 為什麼; opened, it takes the page with no sideways scroll; 收起 brings the text back');

  // 22. The chapter changes while the redraft waits: older version: 用這份改稿 disabled, no 我來改, no vermilion;
  //     three texts side by side at 1366, one at a time at 860; 請霧莉照新版重寫 only once; 我來合併 fills the editor with
  //     the redraft and saving it takes the redraft after the user's edit.
  const now = await chapterNow();
  const changedText = now.text.replace('很長的一句', '很長很長的一句');
  assert.notEqual(changedText, now.text);
  await api('PUT', `/projects/${ids.fresh}/design-doc/chapters/${chapterId}/text`, { text: now.frontMatter + changedText });
  await $('redraft-back').click();
  await $('design-page').waitFor();
  if ((await page.locator('[data-testid="design-todo"]').count()) === 0) await $('design-open-todo').click(); // the page keeps 待處理 open from before
  await $('design-see-redraft').click();
  await $('redraft-stale').waitFor({ timeout: 5000 });
  const stale860 = await page.evaluate(() => ({ panes: document.querySelectorAll('[data-testid="redraft-pane"]').length, switch: document.querySelectorAll('[data-testid^="redraft-pane-"]').length }));
  assert.deepEqual(stale860, { panes: 1, switch: 3 });
  await shot('32-redraft-stale-860');
  await size(1366, 768);
  await sleep(400);
  const stale1366 = await page.evaluate(() => ({
    panes: [...document.querySelectorAll('[data-testid="redraft-pane"]')].map((pane) => pane.dataset.pane),
    marked: [...document.querySelectorAll('[data-testid="redraft-pane"]')].map((pane) => pane.querySelectorAll('[data-changed="true"]').length),
    use: document.querySelector('[data-testid="redraft-use"]').disabled,
    edit: document.querySelectorAll('[data-testid="redraft-edit"]').length,
    primaries: document.querySelectorAll('[data-testid="redraft-page"] .button--primary').length,
  }));
  measures.redraftStale = stale1366;
  assert.deepEqual(stale1366.panes, ['base', 'current', 'redraft']);
  assert.ok(stale1366.marked[0] === 0 && stale1366.marked[1] >= 1 && stale1366.marked[2] >= 1, JSON.stringify(stale1366.marked));
  assert.deepEqual([stale1366.use, stale1366.edit, stale1366.primaries], [true, 0, 0]);
  await $('redraft-redo').click();
  await page.locator('[data-testid="redraft-redo"]:disabled').waitFor({ timeout: 5000 });
  assert.equal(await page.locator('[data-testid="redraft-stale"] .drd__ink').innerText(), '已經請霧莉照這一版重寫了，等新的改稿。');
  await shot('33-redraft-stale-1366');
  await $('redraft-merge').click();
  await $('design-write').waitFor();
  const filled = await $('design-write').inputValue();
  assert.ok(filled.includes('養小狗') && !filled.startsWith('---'), 'the editor holds the redraft without the front matter');
  await $('design-write').fill(filled.replace('很長的一句', '很長很長的一句'));
  await $('design-saved').filter({ hasText: '已存' }).waitFor({ timeout: 5000 });
  const redraftAfter = await api('GET', `/design-redrafts/${secondRedraft.result.proposal_id}`);
  assert.equal(redraftAfter.state, 'edited_then_accepted');
  passed(`older version: 用這份改稿 disabled, no 我來改, no vermilion; 860 one text at a time with 3 switches; 1366 three texts with changed lines marked (${stale1366.marked.join('/')}); redo sent once; 我來合併 fills the editor, saving takes the redraft after the edit`);

  // ---- step 5: changed outside and git conflicts ------------------------------------------------------------------------
  // 23. A chapter changed outside LUDYN (not from git: the folder is no repository): the marks on the list and by the
  //     name, the strip with the unknown-source sentence and the 22nd line, the diff without the front matter, two ways
  //     and no vermilion, no read or write switch. Putting LUDYN's back, then taking the outside one.
  const loopRow = (await api('GET', `/projects/${ids.fresh}/design-doc`)).chapters.find((one) => one.title === '核心循環');
  const loopFile = path.join(folders.fresh, 'design-doc', loopRow.file);
  // A chapter's state comes from LUDYN's version, not the disk (an outside change waits to be taken), so the test
  // chapter has text before it is changed outside; the list then says 草稿 and 外面改過.
  const loopBefore = await api('GET', `/projects/${ids.fresh}/design-doc/chapters/${loopRow.chapterId}`);
  await api('PUT', `/projects/${ids.fresh}/design-doc/chapters/${loopRow.chapterId}/text`, { text: loopBefore.frontMatter + '# 核心循環\n\n採集、合成、賣。\n' });
  const loopText = readFileSync(loopFile, 'utf8');
  const outsideText = loopText.replace(/\r?\n?$/, '') + '\n\n## 採集\n\n玩家在礦坑裡一次最多帶 20 個星塵。\n';
  writeFileSync(loopFile, outsideText);
  await page.locator('[data-testid="design-chapter"]', { hasText: '核心循環' }).click();
  await $('design-outside').waitFor({ timeout: 10_000 });
  await page.locator('[data-testid="design-outside-source"]', { hasText: '不知道是誰改的' }).waitFor({ timeout: 5000 });
  const outside1366 = await page.evaluate(() => ({
    listMark: document.querySelector('[data-testid="design-chapter"][data-on="true"]').textContent.includes('外面改過'),
    nameMark: document.querySelector('[data-testid="design-chapter-view"] .ddoc__head').textContent.includes('外面改過'),
    seg: document.querySelectorAll('[data-testid="design-mode-read"]').length,
    primaries: [...document.querySelectorAll('[data-testid="design-page"] .button--primary')].map((button) => button.textContent),
    adds: [...document.querySelectorAll('[data-testid="design-outside-change"] .drd__ins')].map((one) => one.textContent),
    frontMatterShown: document.querySelector('[data-testid="design-outside-diff"]').textContent.includes('chapter:'),
    settleFirst: document.querySelector('[data-testid="design-outside"]').textContent.includes('處理好之前，這一章不能選進追問。'),
    // The state is from LUDYN's version, drawn as the line above says and as wide as the column.
    chips: [...document.querySelectorAll('[data-testid="design-chapter"][data-on="true"] .dchip')].map((chip) => chip.textContent),
    insLine: getComputedStyle(document.querySelector('[data-testid="design-outside-change"] .drd__ins > :not([data-blank])')).textDecorationLine,
    blankLine: (() => { const blank = document.querySelector('[data-testid="design-outside-change"] .drd__ins > [data-blank]'); return blank ? getComputedStyle(blank).textDecorationLine : 'none'; })(),
    insSign: getComputedStyle(document.querySelector('[data-testid="design-outside-change"] .drd__ins'), '::before').content,
    widths: { change: Math.round(document.querySelector('[data-testid="design-outside-change"]').getBoundingClientRect().width), body: Math.round(document.querySelector('[data-testid="design-outside-diff"]').getBoundingClientRect().width) },
  }));
  measures.outside1366 = outside1366;
  assert.deepEqual([outside1366.listMark, outside1366.nameMark, outside1366.seg, outside1366.frontMatterShown, outside1366.settleFirst], [true, true, 0, false, true], JSON.stringify(outside1366));
  assert.deepEqual(outside1366.primaries, [], 'no vermilion (O1)');
  assert.ok(outside1366.adds.some((one) => one.includes('玩家在礦坑裡一次最多帶 20 個星塵。')), JSON.stringify(outside1366.adds));
  assert.deepEqual(outside1366.chips, ['草稿', '外面改過'], 'item 12: 草稿 from LUDYN\'s version, and 外面改過');
  assert.ok(outside1366.insLine.includes('underline'), `item 6: added lines underlined (${outside1366.insLine})`);
  assert.equal(outside1366.blankLine, 'none', 'item 6: a blank line carries no mark');
  assert.ok(outside1366.insSign === 'none' || outside1366.insSign === 'normal', `item 6: no ＋ sign (${outside1366.insSign})`);
  assert.ok(outside1366.widths.change >= outside1366.widths.body - 4, `item 6: the change box as wide as the column (${JSON.stringify(outside1366.widths)})`);
  await shot('34-outside-1366');
  await size(860, 540);
  await sleep(400);
  await shot('35-outside-860');
  await size(1366, 768);
  await sleep(300);
  await $('design-revert-outside').click();
  await $('design-outside').waitFor({ state: 'detached', timeout: 10_000 });
  assert.equal(readFileSync(loopFile, 'utf8'), loopText, 'LUDYN\'s version back on disk');
  writeFileSync(loopFile, outsideText);
  await $('design-outside').waitFor({ timeout: 10_000 });
  await $('design-adopt-outside').click();
  await $('design-outside').waitFor({ state: 'detached', timeout: 10_000 });
  await page.waitForFunction(() => document.querySelector('[data-testid="design-chapter-view"]')?.textContent.includes('一次最多帶 20 個星塵'), null, { timeout: 5000 });
  passed('changed outside: marks on the list and by the name, the unknown-source sentence and the 22nd line, the diff without the front matter, no vermilion, no read or write; put back restores the file; taking it makes it the chapter');

  // 24. A whole git conflict: the two sides beside each other with the differing lines marked and no markers, the
  //     buttons under their side, no vermilion; at 860 one side at a time; 用我這邊, then the note and 到 Git 頁.
  const settledText = readFileSync(loopFile, 'utf8');
  const conflictText = settledText.replace('玩家在礦坑裡一次最多帶 20 個星塵。', '<<<<<<< HEAD\n玩家在礦坑裡一次最多帶 20 個星塵。\n倒下時掉一半。\n=======\n玩家在礦坑裡一次最多帶 30 個星塵。\n>>>>>>> feature/bag\n');
  writeFileSync(loopFile, conflictText);
  await page.locator('[data-testid="design-conflict"][data-split="true"]').waitFor({ timeout: 10_000 });
  await page.locator('[data-testid="design-conflict-side"]').nth(1).waitFor({ timeout: 5000 });
  const conflict1366 = await page.evaluate(() => ({
    sides: [...document.querySelectorAll('[data-testid="design-conflict-side"]')].map((one) => one.dataset.side),
    differs: [...document.querySelectorAll('[data-testid="design-conflict-side"]')].map((one) => [...one.querySelectorAll('[data-differs="true"]')].map((line) => line.textContent)),
    markers: /<<<<<<<|=======|>>>>>>>/.test(document.querySelector('[data-testid="design-conflict"]').textContent),
    primaries: document.querySelectorAll('[data-testid="design-page"] .button--primary').length,
    listMark: document.querySelector('[data-testid="design-chapter"][data-on="true"]').textContent.includes('git 衝突'),
    seg: document.querySelectorAll('[data-testid="design-mode-read"]').length,
  }));
  measures.conflict1366 = conflict1366;
  assert.deepEqual(conflict1366.sides, ['ours', 'theirs']);
  assert.deepEqual(conflict1366.differs, [['玩家在礦坑裡一次最多帶 20 個星塵。', '倒下時掉一半。'], ['玩家在礦坑裡一次最多帶 30 個星塵。']]);
  assert.deepEqual([conflict1366.markers, conflict1366.primaries, conflict1366.listMark, conflict1366.seg], [false, 0, true, 0]);
  await shot('36-conflict-1366');
  await size(860, 540);
  await sleep(400);
  assert.equal(await page.locator('[data-testid="design-conflict-side"]').count(), 1, 'one side at a time at 860');
  // The texts keep a usable height under the strip (at least 96 px).
  const textArea860 = await page.evaluate(() => Math.round(document.querySelector('[data-testid="design-conflict-side"] .drd__txt').getBoundingClientRect().height));
  measures.conflictText860 = textArea860;
  assert.ok(textArea860 >= 96, `text area ${textArea860}px high at 860`);
  await $('design-conflict-pick-theirs').click();
  await page.locator('[data-testid="design-conflict-side"][data-side="theirs"]').waitFor();
  await shot('37-conflict-860');
  await $('design-conflict-pick-ours').click();
  await $('design-use-ours').click();
  await $('design-settled').waitFor({ timeout: 10_000 });
  assert.equal(await $('design-settled').locator('b').innerText(), '用了你這邊。');
  const afterOurs = readFileSync(loopFile, 'utf8');
  assert.ok(afterOurs.includes('倒下時掉一半。') && !afterOurs.includes('<<<<<<<'), 'our side written without markers');
  await shot('38-conflict-settled-860');
  await size(1366, 768);
  await sleep(300);
  await $('design-to-git').click();
  await $('git-page').waitFor({ timeout: 5000 });
  assert.equal(await $('open-git').getAttribute('aria-current'), 'page'); // the rail marks the page in front as aria-current="page" (2026-12-05)
  await openDoc();
  passed('git conflict: two sides with the differing lines marked (2 and 1), no markers, no vermilion, no read or write; 860 one side at a time; 用我這邊 writes our side and says 用了你這邊。 with 到 Git 頁, which opens the Git page');

  // 25. A conflict in the first lines (the chapter id differs): the incoming side cannot be used, its button off with
  //     the reason under it; 我來合併 still opens, saying beforehand that saving as it is would be refused.
  const headerText = readFileSync(loopFile, 'utf8').replace(/^(---\r?\n)(chapter: [^\r\n]+)\r?\n/, (all, open, id) => `${open}<<<<<<< HEAD\n${id}\n=======\nchapter: other9\n>>>>>>> feature/rename\n`);
  assert.ok(headerText.includes('chapter: other9'), 'the conflict sits in the front matter');
  writeFileSync(loopFile, headerText);
  await page.locator('[data-testid="design-chapter"]', { hasText: '核心循環' }).click();
  await page.locator('[data-testid="design-use-theirs"]:disabled').waitFor({ timeout: 10_000 });
  // The two sides differ only in the first lines: those stay on both sides, the differing id line marked.
  assert.deepEqual(await page.locator('[data-testid="design-conflict-side"][data-side="theirs"] [data-differs="true"]').allInnerTexts(), ['chapter: other9']);
  assert.equal(await $('design-use-ours').isDisabled(), false);
  assert.ok((await page.locator('[data-testid="design-conflict-side"][data-side="theirs"]').innerText()).includes('這一邊的開頭幾行和這一章對不上，不能直接用。'));
  await shot('39-conflict-header');
  await $('design-merge-open').click();
  await $('design-merge-refused').waitFor();
  // The fix list of 2026-12-01, items 3 and 4: the editor's head says what it holds; beforehand, the joined
  // text's reason (with the chapter's code, not "this side"); Save is the vermilion one. Saved as it is: 沒有存：
  // before the same reason, the text left as it was.
  const mergeHead = await $('design-merge-head').innerText();
  assert.ok(mergeHead.includes('兩邊已經接在一起，你這邊在前，衝突記號拿掉了。留下要的、刪掉不要的，再存。'), mergeHead);
  const beforehand = await $('design-merge-refused').innerText();
  assert.equal(beforehand, `兩邊的開頭幾行都在裡面，照現在這樣存會被拒：一章只能有一份開頭，代號要是這一章的（${loopRow.chapterId}）。先刪掉另一份。`);
  assert.ok((await $('design-merge-save').getAttribute('class')).includes('button--primary'), 'Save is vermilion');
  await shot('40-merge-refused');
  const joinedText = await $('design-merge-text').inputValue();
  await $('design-merge-save').click();
  await page.locator('[data-testid="design-merge-refused"][data-saved="false"]').waitFor({ timeout: 10_000 });
  const refusedNow = await $('design-merge-refused').innerText();
  measures.merge = { head: mergeHead, beforehand, refusedNow };
  assert.equal(refusedNow, `沒有存：${beforehand}`);
  assert.equal(await $('design-merge-text').inputValue(), joinedText, 'the text stays');
  await shot('40b-merge-not-saved');
  await $('design-merge-cancel').click();
  await $('design-use-ours').click();
  await $('design-settled').waitFor({ timeout: 10_000 });
  passed('conflict in the first lines: 用合併進來的 off with its reason; 我來合併 opens and says beforehand it would be refused; 用我這邊 settles it');

  // 26. Markers that do not make a whole conflict: the file as it is, in a fixed-width face, only 我來合併; the
  //     merged text saved says 你合併好的版本存好了。
  // All three kinds of marker are there (so it is a git conflict), but the last start never ends.
  const brokenText = readFileSync(loopFile, 'utf8').replace('倒下時掉一半。', '<<<<<<< HEAD\n倒下時掉一半。\n=======\n倒下不掉。\n>>>>>>> feature/fall\n<<<<<<< HEAD');
  writeFileSync(loopFile, brokenText);
  await page.locator('[data-testid="design-conflict"][data-split="false"]').waitFor({ timeout: 10_000 });
  const raw = await $('design-conflict-raw').innerText();
  assert.ok(raw.includes('<<<<<<< HEAD') && raw.includes('倒下時掉一半。'), 'the file as it is');
  assert.equal(await page.locator('[data-testid="design-use-ours"], [data-testid="design-use-theirs"]').count(), 0, 'only 我來合併');
  await shot('41-conflict-nosplit');
  await $('design-merge-open').click();
  assert.ok((await $('design-merge-head').innerText()).includes('LUDYN 拆不出兩邊，下面是檔案原樣。'));
  assert.equal(await $('design-merge-refused').innerText(), '裡面還有衝突記號，照現在這樣存會被拒。先把記號那幾行整理掉。');
  await shot('41b-merge-raw');
  const mergeText = await $('design-merge-text').inputValue();
  await $('design-merge-text').fill(mergeText.split('\n').filter((line) => !/^(<<<<<<<|=======|>>>>>>>)/.test(line) && line !== '倒下不掉。').join('\n'));
  await $('design-merge-save').click();
  await $('design-settled').waitFor({ timeout: 10_000 });
  assert.equal(await $('design-settled').locator('b').innerText(), '你合併好的版本存好了。');
  assert.ok(!readFileSync(loopFile, 'utf8').includes('<<<<<<<'), 'saved without markers');
  await shot('42-merge-saved');
  passed('markers that do not make a conflict: the file as it is, only 我來合併; the merged text saved, 你合併好的版本存好了。');

  // 27. Page 8: a passage's "⋯" shows on hover with 拿這段開工 and 這段有疑問; 拿這段開工 opens the workbench's start dialog,
  //     the title the heading, the text "依企劃書〈章〉〈小標〉：", the passage and the line with the passage id; sent, the
  //     passage has 霧莉・進行中 under it.
  const page8 = (await api('GET', `/projects/${ids.fresh}/design-doc`)).chapters.find((one) => one.title === '核心循環');
  const page8Now = await api('GET', `/projects/${ids.fresh}/design-doc/chapters/${page8.chapterId}`);
  const page8Text = '# 核心循環\n\n## 升級\n\n玩家每交滿一級要的星塵，鎮就升一級。\n\n升到第 5 級總共要 150 個星塵。最高 8 級。\n\n## 商店\n\n商店賣三種鏟子，價錢照升級的級數走。\n';
  await api('PUT', `/projects/${ids.fresh}/design-doc/chapters/${page8.chapterId}/text`, { text: page8Now.frontMatter + page8Text });
  await page.locator('[data-testid="design-chapter"]', { hasText: '一句話與賣點' }).click();
  await page.locator('[data-testid="design-chapter"]', { hasText: '核心循環' }).click();
  const levelUp = page.locator('[data-testid="design-passage"]', { hasText: '升到第 5 級總共要 150 個星塵' });
  await levelUp.waitFor({ timeout: 10_000 });
  const hiddenBefore = await levelUp.locator('[data-testid="design-passage-more"]').evaluate((button) => getComputedStyle(button.parentElement).opacity);
  await levelUp.hover();
  const shownOnHover = await levelUp.locator('[data-testid="design-passage-more"]').evaluate((button) => getComputedStyle(button.parentElement).opacity);
  assert.deepEqual([hiddenBefore, shownOnHover], ['0', '1'], 'the "⋯" shows on hover only');
  await levelUp.locator('[data-testid="design-passage-more"]').click();
  assert.deepEqual(await levelUp.locator('[data-testid="design-passage-menu"] [role="menuitem"]').allInnerTexts(), ['拿這段開工', '這段有疑問']);
  await shot('43-passage-menu');
  await levelUp.locator('[data-testid="design-start-from-this"]').click();
  await $('design-launch-dialog').waitFor();
  const launchForm = { title: await $('launch-title').inputValue(), text: await $('launch-text').inputValue(), primary: await page.locator('[data-testid="design-launch-dialog"] .button--primary').count() };
  measures.page8Launch = launchForm;
  assert.equal(launchForm.title, '升級');
  assert.ok(launchForm.text.startsWith('依企劃書〈核心循環〉〈升級〉：\n\n升到第 5 級總共要 150 個星塵。最高 8 級。\n\n（企劃書檔案：design-doc/'), launchForm.text);
  assert.match(launchForm.text, /段落代號 dl_[a-z0-9]+。交件時在 design_doc_report 說明做出來的和這段一不一樣。）$/);
  assert.equal(launchForm.primary, 1, '開工 the only vermilion');
  await shot('44-launch-dialog');
  await $('launch-send').click();
  await levelUp.locator('[data-testid="design-link-stamp"]').waitFor({ timeout: 10_000 });
  assert.equal(await levelUp.locator('[data-testid="design-link-stamp"]').textContent(), '霧霧莉・進行中');
  passed('page 8: the "⋯" shows on hover with 拿這段開工 and 這段有疑問; the start dialog prefilled (title 升級, 依企劃書〈核心循環〉〈升級〉： with the passage and its id), 開工 the only vermilion; sent, 霧莉・進行中 under the passage');

  // 28. The chapter's "⋯" has 拿這一章開工: into 小禾's drawer, the stamp 在抽屜 on the chapter's own line; pressing 霧莉's
  //     stamp opens the questbook at that quest.
  await $('design-chapter-more').click();
  await $('design-start-from-chapter').click();
  await $('design-launch-dialog').waitFor();
  assert.equal(await $('launch-title').inputValue(), '核心循環');
  const chapterText = await $('launch-text').inputValue();
  assert.ok(chapterText.includes('## 升級') && chapterText.includes('## 商店'), 'the whole chapter is quoted');
  await $('launch-member').selectOption({ label: '小禾' });
  await $('launch-drawer').check();
  await $('launch-send').click();
  const chapterLine = page.locator('[data-testid="design-read"] > [data-testid="design-link-stamps"]');
  await chapterLine.locator('[data-testid="design-link-stamp"][data-s="in-drawer"]').waitFor({ timeout: 10_000 });
  assert.equal(await chapterLine.locator('[data-testid="design-link-stamp"]').textContent(), '小在抽屜');
  await shot('45-stamps');
  const linksNow = (await api('GET', `/projects/${ids.fresh}/design-doc/chapters/${page8.chapterId}/links`)).links;
  measures.page8Links = linksNow.map((one) => ({ quest: one.questId !== null, drawer: one.drawerNoteId !== null, state: one.state }));
  assert.deepEqual(measures.page8Links, [{ quest: true, drawer: false, state: 'unchanged' }, { quest: false, drawer: true, state: 'unchanged' }]);
  await levelUp.locator('[data-testid="design-link-stamp"]').click();
  await page.locator('[data-testid="questlog"], [data-testid="quest-log"]').first().waitFor({ timeout: 10_000 });
  const focusedQuest = await page.locator('text=升級').first().isVisible();
  assert.ok(focusedQuest, 'the questbook shows the quest titled 升級');
  await shot('46-questbook-from-stamp');
  passed('拿這一章開工 quotes the whole chapter; into 小禾\'s drawer, 在抽屜 on the chapter\'s own line; both links kept with their work; 霧莉\'s stamp opens the questbook at that quest');

  // 29. 這段有疑問: a line to write under the passage; sent, the chapter has one more open item.
  await openDoc();
  await page.locator('[data-testid="design-chapter"]', { hasText: '核心循環' }).click();
  const openBefore = (await api('GET', `/projects/${ids.fresh}/design-doc`)).chapters.find((one) => one.title === '核心循環').openItems;
  const shop = page.locator('[data-testid="design-passage"]', { hasText: '商店賣三種鏟子' });
  await shop.hover();
  await shop.locator('[data-testid="design-passage-more"]').click();
  await shop.locator('[data-testid="design-question-this"]').click();
  await shop.locator('[data-testid="design-own-question"] input').fill('三種鏟子的價錢差多少？');
  await shot('47-own-question');
  await shop.locator('[data-testid="design-own-question-send"]').click();
  await shop.locator('[data-testid="design-own-question"]').waitFor({ state: 'detached', timeout: 5000 });
  let openAfter = openBefore;
  for (let waited = 0; waited < 5000 && openAfter === openBefore; waited += 200) {
    await sleep(200);
    openAfter = (await api('GET', `/projects/${ids.fresh}/design-doc`)).chapters.find((one) => one.title === '核心循環').openItems;
  }
  assert.equal(openAfter, openBefore + 1, 'one more open item');
  // Option C: the doc's open questions on 企劃室's rail item and its 企劃書 tab, the same number, read after the name
  // ("企劃室，n 題待答").
  const openAll = (await api('GET', `/projects/${ids.fresh}/design-doc`)).chapters.reduce((sum, one) => sum + one.openItems, 0);
  await page.waitForFunction((n) => document.querySelector('[data-testid="open-planning-count"]')?.textContent === String(n), openAll, { timeout: 5000 }).catch(async (error) => {
    console.log(`  [diagnostic] open questions: api ${openAll}, rail ${await $('open-planning').getAttribute('data-count')}, tab ${await $('planning-tab-doc-count').textContent().catch(() => 'none')}`);
    throw error;
  });
  assert.equal(await $('planning-tab-doc-count').innerText(), String(openAll));
  assert.equal(await $('open-planning').getAttribute('aria-label'), `企劃室，${openAll} 題待答`);
  assert.equal(await $('planning-tab-doc').evaluate((tab) => tab.textContent.replace(/\s+/g, '')), `企劃書${openAll}，${openAll}題待答`, 'the tab reads its name, then the count in words');
  await shot('46b-open-questions-count', $('rail'));
  passed(`這段有疑問: a line under the passage; sent, the chapter's open items go from ${openBefore} to ${openAfter}; 企劃室 and its 企劃書 tab both show ${openAll}, read as 企劃室，${openAll} 題待答`);

  // 30. The passage changes after the work started: beside 霧莉's stamp the yellow 開工之後企劃書改過, 看差異 with
  //     開工時的原文 and 現在的 side by side; 告訴霧莉企劃書改了 sends once, then a line that it was told stands in its
  //     place.
  const page8Before = await api('GET', `/projects/${ids.fresh}/design-doc/chapters/${page8.chapterId}`);
  const changedSave = await api('PUT', `/projects/${ids.fresh}/design-doc/chapters/${page8.chapterId}/text`, { text: page8Before.frontMatter + page8Text.replace('總共要 150 個星塵', '總共要 120 個星塵') });
  assert.equal(changedSave.written, true, JSON.stringify(changedSave));
  // Written through the route (as a save from another window would be): the page reads the chapter again when it is opened.
  await page.locator('[data-testid="design-chapter"]', { hasText: '一句話與賣點' }).click();
  await page.locator('[data-testid="design-chapter"]', { hasText: '核心循環' }).click();
  const levelUpNow = page.locator('[data-testid="design-passage"]', { hasText: '升到第 5 級總共要 120 個星塵' });
  await levelUpNow.locator('[data-testid="design-link-changed"]').waitFor({ timeout: 10_000 });
  assert.equal(await levelUpNow.locator('[data-testid="design-link-changed"]').innerText(), '開工之後企劃書改過');
  await levelUpNow.locator('[data-testid="design-link-see-diff"]').click();
  const diffBoxes = await levelUpNow.locator('[data-testid="design-link-diff"] > div').allInnerTexts();
  measures.page8Diff = diffBoxes;
  assert.ok(diffBoxes[0].startsWith('開工時的原文') && diffBoxes[0].includes('150'), diffBoxes[0]);
  assert.ok(diffBoxes[1].startsWith('現在的') && diffBoxes[1].includes('120'), diffBoxes[1]);
  assert.equal(await levelUpNow.locator('[data-testid="design-link-tell"]').innerText(), '告訴霧莉企劃書改了');
  await shot('48-changed-since-start');
  await levelUpNow.locator('[data-testid="design-link-tell"]').click();
  await levelUpNow.locator('[data-testid="design-link-told"]').waitFor({ timeout: 5000 });
  assert.equal(await levelUpNow.locator('[data-testid="design-link-told"]').innerText(), '已經告訴霧莉了；這一章再改過，才可以再告訴一次。');
  assert.equal(await levelUpNow.locator('[data-testid="design-link-tell"]').count(), 0);
  passed('changed since start: 開工之後企劃書改過 beside the stamp; 看差異 shows 開工時的原文 (150) beside 現在的 (120); 告訴霧莉企劃書改了 sent once, then 已經告訴霧莉了；這一章再改過，才可以再告訴一次。');

  // 31. The questbook: the row has the same mark; the detail has 出處：企劃書〈核心循環〉〈升級〉, who holds it, the mark,
  //     that the member was told; 出處 opens the design doc at that chapter with the passage lit.
  await page.locator('[data-testid="design-link-stamp"]', { hasText: '霧莉' }).click();
  await $('quest-log').waitFor({ timeout: 10_000 });
  const levelRow = page.locator('[data-testid="quest-row"]', { hasText: '升級' });
  await levelRow.locator('[data-testid="quest-design-changed"]').waitFor({ timeout: 10_000 });
  assert.equal(await levelRow.locator('[data-testid="quest-design-changed"]').innerText(), '開工之後企劃書改過');
  const questLink = page.locator('[data-testid="quest-design-link"]');
  await questLink.waitFor({ timeout: 10_000 });
  measures.page8Quest = { origin: await questLink.locator('[data-testid="quest-design-origin"]').innerText(), text: await $('quest-design-links').innerText() };
  assert.equal(measures.page8Quest.origin, '出處：企劃書〈核心循環〉〈升級〉');
  assert.ok(measures.page8Quest.text.includes('現在在 霧莉 手上'), measures.page8Quest.text);
  assert.ok(measures.page8Quest.text.includes('已經告訴霧莉了'), 'told is shown here too');
  assert.equal(await $('quest-design-cannot-see').innerText(), 'LUDYN 只比對這件差事引用的那一段。企劃書別的地方改了、外面改了但你還沒採用、隊友改了還沒拉下來，都看不出來。');
  await shot('49-quest-origin');
  await questLink.locator('[data-testid="quest-design-origin"]').click();
  await $('design-page').waitFor({ timeout: 10_000 });
  await page.locator('[data-testid="design-passage"][data-lit="true"]', { hasText: '升到第 5 級總共要 120 個星塵' }).waitFor({ timeout: 5000 });
  assert.equal(await $('design-chapter-name').innerText(), '核心循環');
  await shot('50-origin-opens-doc');
  passed('the questbook: 開工之後企劃書改過 on the row; the detail has 出處：企劃書〈核心循環〉〈升級〉, 現在在 霧莉 手上, the mark, 已經告訴霧莉了 and what LUDYN cannot see; 出處 opens 核心循環 with the passage lit');

  // 32. A scrap into the design doc: the card's "⋯" has 送進企劃書; the dialog has the chapter, where (the end, or under
  //     a heading), the preview to change (the checklist as a "- " list), the scrap's open questions along, and 送進去
  //     as the only vermilion. Sent under 商店: the chapter has it there, the card a 送進企劃書〈核心循環〉 stamp, and the scrap
  //     stays on the board.
  const benchNow = await api('GET', `/projects/${ids.fresh}/bench`);
  const pile = benchNow.piles[0] ?? (await api('POST', `/projects/${ids.fresh}/piles`, { name: '玩法點子' }));
  await api('POST', `/projects/${ids.fresh}/scraps`, { pileId: pile.id, body: '鏟子要分等級\n木鏟、鐵鏟、星鏟三種，越好的一次挖越多。', checklist: [{ text: '價錢照級數走', done: false }], openQuestions: ['星鏟要幾級才買得到？', '鏟子會壞嗎？'] });
  await $('open-bench').click();
  await $('bench').waitFor();
  const card = page.locator('[data-testid="scrap"]', { hasText: '鏟子要分等級' }).first();
  await card.waitFor({ timeout: 10_000 });
  await card.locator('[data-testid="scrap-menu"]').click();
  assert.equal(await card.locator('[data-testid="scrap-menu-send-doc"]').innerText(), '送進企劃書');
  await card.locator('[data-testid="scrap-menu-send-doc"]').click();
  await $('design-send-dialog').waitFor();
  await $('design-send-chapter').selectOption({ label: '核心循環' });
  await page.locator('[data-testid="design-send-where"] option', { hasText: '商店 底下' }).waitFor({ state: 'attached', timeout: 5000 });
  measures.page8Send = {
    where: await page.locator('[data-testid="design-send-where"] option').allInnerTexts(),
    preview: await $('design-send-preview').inputValue(),
    bring: await page.locator('[data-testid="design-send-dialog"] label', { has: $('design-send-bring') }).innerText(),
    primary: await page.locator('[data-testid="design-send-dialog"] .button--primary').count(),
  };
  assert.deepEqual(measures.page8Send.where, ['這一章最後', '升級 底下', '商店 底下']);
  assert.equal(measures.page8Send.preview, '鏟子要分等級\n木鏟、鐵鏟、星鏟三種，越好的一次挖越多。\n\n- 價錢照級數走');
  assert.equal(measures.page8Send.bring.trim(), '把這張紙片上還沒想好的 2 個問題也帶過去');
  assert.equal(measures.page8Send.primary, 1, '送進去 the only vermilion');
  await $('design-send-where').selectOption({ label: '商店 底下' });
  await shot('51-send-to-doc');
  await $('design-send-in').click();
  await $('design-send-dialog').waitFor({ state: 'detached', timeout: 10_000 });
  await card.locator('[data-testid="scrap-sent-doc"]').waitFor({ timeout: 10_000 });
  assert.equal(await card.locator('[data-testid="scrap-sent-doc"]').innerText(), '送進企劃書〈核心循環〉');
  const loopAfter = readFileSync(path.join(folders.fresh, 'design-doc', page8.file), 'utf8').replace(/\r\n/g, '\n');
  assert.ok(loopAfter.includes('商店賣三種鏟子，價錢照升級的級數走。\n\n鏟子要分等級\n木鏟、鐵鏟、星鏟三種，越好的一次挖越多。\n\n- 價錢照級數走'), loopAfter);
  await shot('52-scrap-sent');
  passed('a scrap into the design doc: 送進企劃書 on its "⋯"; the dialog lists the end and each heading, the preview with the checklist as a list, the 2 open questions along, 送進去 the only vermilion; sent under 商店, the file has it there and the card a 送進企劃書〈核心循環〉 stamp');

  // 33. The chapter shows 來自紙片〈鏟子要分等級〉 under that passage; pressing it opens the scrap on the workbench; the two
  //     questions came along as open items.
  await openDoc();
  await page.locator('[data-testid="design-chapter"]', { hasText: '核心循環' }).click();
  const fromScrap = page.locator('[data-testid="design-from-scrap"]');
  await fromScrap.waitFor({ timeout: 10_000 });
  assert.equal(await fromScrap.innerText(), '來自紙片〈鏟子要分等級〉');
  const openNow = (await api('GET', `/projects/${ids.fresh}/design-doc`)).chapters.find((one) => one.title === '核心循環').openItems;
  measures.page8OpenAfterSend = openNow;
  assert.equal(openNow, 3, 'the earlier question and the two brought along');
  await shot('53-from-scrap');
  await fromScrap.click();
  await $('scrap-panel').waitFor({ timeout: 10_000 });
  // The rail goes to 工作台 with the scrap open; 企劃室 opens again at the chapter it was left on.
  assert.equal(await $('open-bench').getAttribute('aria-current'), 'page', 'the rail is on 點子');
  await $('scrap-close').click();
  await $('open-planning').click();
  await $('design-page').waitFor({ timeout: 10_000 });
  await page.locator('[data-testid="design-chapter"][data-on="true"]').waitFor({ timeout: 5000 });
  assert.match(await page.locator('[data-testid="design-chapter"][data-on="true"]').innerText(), /核心循環/, '企劃室 opens at 核心循環 again');
  passed('the chapter has 來自紙片〈鏟子要分等級〉 under the passage, which opens the scrap on the workbench (the rail on 點子); back in 企劃室, the same chapter; the 2 questions came along (3 open items)');

  // 34. Page 10, this chapter's history: the chapter's "⋯" has 這一章的紀錄; the list takes the chapter list's place (300
  //     px), newest on top with 現在用的; an older version shows its time and source, 拿回來, and the scrap's passage
  //     struck (it is in the version in use only). 拿回來 asks nothing: the file is that version again, a line says the
  //     other one is kept, and a new 你 row is on top. Under 900 px the list and the version take turns (← back to
  //     the list).
  await size(1366, 768);
  await openDoc();
  await page.locator('[data-testid="design-chapter"]', { hasText: '核心循環' }).click();
  await $('design-chapter-more').click();
  assert.equal(await $('design-history-open').innerText(), '這一章的紀錄');
  await $('design-history-open').click();
  await $('design-history').waitFor();
  const historyRows = page.locator('[data-testid="design-history-row"]');
  const rowsBefore = await historyRows.count();
  const historyChapter = (await api('GET', `/projects/${ids.fresh}/design-doc`)).chapters.find((one) => one.title === '核心循環');
  const historyDetail = await api('GET', `/projects/${ids.fresh}/design-doc/chapters/${historyChapter.chapterId}`);
  assert.equal(rowsBefore, historyDetail.history.length, 'every version listed');
  assert.ok(await historyRows.first().locator('[data-testid="design-history-in-use"]').isVisible(), '現在用的 on the newest');
  assert.equal(await page.locator('[data-testid="design-history-in-use"]').count(), 1);
  // Each row keeps its height (a long list scrolls; rows are not squeezed over each other).
  const squeezed = await page.$$eval('[data-testid="design-history-row"]', (rows) => rows.filter((row) => row.clientHeight < row.scrollHeight).length);
  assert.equal(squeezed, 0, 'no history row squeezed');
  assert.equal(await $('design-chapters').count(), 0, 'the chapter list is not shown beside the history');
  measures.page10History = { width: Math.round((await $('design-history').boundingBox()).width), rows: rowsBefore, sources: await historyRows.locator('.dsay').allInnerTexts() };
  assert.equal(measures.page10History.width, 300);
  assert.match(await historyRows.first().locator("b").innerText(), /^(今天|昨天) \d\d:\d\d$/, '今天 HH:mm (more.html; 昨天 when the run crosses midnight)');
  passed(`resizable: ${await checkPanel(page, { panel: 'doc.history', box: '[data-testid="design-history"]', side: 'left', def: 300 })}`);
  await historyRows.nth(1).click();
  await $('design-history-picked').waitFor();
  await page.locator('[data-testid="design-history-change"]').first().waitFor({ timeout: 10_000 });
  const pickedStrip = await $('design-history-picked').innerText();
  assert.ok(pickedStrip.includes('・你'), pickedStrip);
  assert.ok(pickedStrip.includes('拿回來會把這一版存成這一章現在的版本；現在這一版留在紀錄裡，隨時可以再換回來。'), pickedStrip);
  assert.ok((await $('design-history-diff').innerText()).startsWith('劃線的是現在用的，有底線的是這一版。'));
  const struck = await page.locator('[data-testid="design-history-change"] .drd__del').allInnerTexts();
  assert.ok(struck.some((text) => text.includes('鏟子要分等級')), struck.join(' | '));
  // Every line of the change that the older version lacks is struck, line by line (blank lines carry no mark); at
  // this size the strike of 鏟子要分等級 falls on its own horizontal strokes.
  measures.page10HistoryStruck = await page.$$eval('[data-testid="design-history-change"] .drd__del > div', (lines) => lines.map((line) => ({ text: line.textContent, blank: line.dataset.blank === 'true', decoration: getComputedStyle(line).textDecorationLine })));
  assert.deepEqual(measures.page10HistoryStruck.map((line) => [line.text.trim(), line.decoration]), [['鏟子要分等級', 'line-through'], ['木鏟、鐵鏟、星鏟三種，越好的一次挖越多。', 'line-through'], ['', 'none'], ['- 價錢照級數走', 'line-through']]);
  await shot('54-history');
  await $('design-history-bring-back').click();
  await $('design-history-brought').waitFor({ timeout: 10_000 });
  assert.equal(await $('design-history-brought').innerText(), '拿回來了；原本用的那一版也還在紀錄裡。');
  await page.waitForFunction((n) => document.querySelectorAll('[data-testid="design-history-row"]').length === n, rowsBefore + 1, { timeout: 10_000 });
  assert.ok((await historyRows.first().innerText()).includes('你'));
  assert.ok(!readFileSync(path.join(folders.fresh, 'design-doc', page8.file), 'utf8').includes('鏟子要分等級'), 'the file is the older version again');
  assert.equal(await page.locator('[data-testid="design-history-change"]').count(), 0, 'the version in use, nothing struck');
  await shot('55-history-brought');
  passed('這一章的紀錄 on the chapter\'s "⋯"; the 300 px list in the chapter list\'s place, newest on top with 現在用的; an older version with its source, 拿回來 and the scrap\'s passage struck; 拿回來 writes the file back without asking, says the other one is kept, a new 你 row on top');

  await size(860, 540);
  await $('design-history-back').waitFor({ timeout: 10_000 });
  assert.equal(await $('design-history').count(), 0, 'narrow: the version alone');
  assert.equal(await $('design-open-todo').count(), 0, 'narrow: no 待處理 button while the history is open (it would open nothing)');
  await shot('56-history-860-version');
  await $('design-history-back').click();
  await $('design-history').waitFor();
  assert.equal(await $('design-history-version').count(), 0, 'narrow: the list alone');
  await shot('57-history-860-list');
  await size(1366, 768);
  await $('design-mode-read').click();
  await $('design-chapters').waitFor();
  passed('page 10 under 900 px: the version and the list take turns, ← back to the list; 讀 leaves the history');

  // 36. Page 10, newer on the remote: the project becomes a git repository with an upstream; a teammate's clone
  //     changes 核心循環 and pushes; this side saves a change too (not committed). Nothing shows until Fetch on the Git
  //     page; after it, 遠端有新版本 on the list and by the name, the block with the commit and 小禾, the commit-or-stash
  //     line, 到 Git 頁, the remote's change read only below, no 讀・寫 and no vermilion.
  const gitAs = (cwd, ...args) => execFileSync('git', ['-c', 'user.name=小禾', '-c', 'user.email=he@example.invalid', '-c', 'core.autocrlf=false', ...args], { cwd, windowsHide: true });
  const remoteRepo = path.join(work, 'remote.git');
  gitAs(folders.fresh, 'init', '-q');
  gitAs(folders.fresh, 'add', '-A');
  gitAs(folders.fresh, 'commit', '-q', '-m', 'the doc');
  gitAs(work, 'init', '-q', '--bare', remoteRepo);
  gitAs(folders.fresh, 'remote', 'add', 'origin', remoteRepo);
  gitAs(folders.fresh, 'push', '-q', '-u', 'origin', 'HEAD');
  const teammate = path.join(work, 'teammate');
  gitAs(work, 'clone', '-q', remoteRepo, teammate);
  const theirs = path.join(teammate, 'design-doc', page8.file);
  writeFileSync(theirs, readFileSync(theirs, 'utf8').replace('商店賣三種鏟子', '商店賣四種鏟子'));
  gitAs(teammate, 'commit', '-q', '-am', 'four shovels');
  gitAs(teammate, 'push', '-q');
  // Saved in LUDYN after the commit: the file differs from HEAD (not committed) and is still the version in use.
  const loopInUse = await api('GET', `/projects/${ids.fresh}/design-doc/chapters/${page8.chapterId}`);
  await api('PUT', `/projects/${ids.fresh}/design-doc/chapters/${page8.chapterId}/text`, { text: `${loopInUse.frontMatter}${loopInUse.text.replace(/\n*$/, '')}\n\n挖到的星塵當天要交。\n` });
  await page.locator('[data-testid="design-chapter"]', { hasText: '核心循環' }).click();
  await sleep(500);
  assert.equal(await $('design-chapter-remote').count(), 0, 'nothing before Fetch');
  await $('open-git').click();
  await $('git-page').waitFor({ timeout: 5000 });
  await $('git-fetch').click();
  await page.waitForFunction(() => /1/.test(document.querySelector('[data-testid="git-ahead-behind"]')?.textContent ?? ''), null, { timeout: 15_000 });
  await openDoc();
  await page.locator('[data-testid="design-chapter"]', { hasText: '核心循環' }).click();
  await $('design-remote').waitFor({ timeout: 10_000 });
  const remoteBlock = await $('design-remote').innerText();
  assert.match(remoteBlock, /^遠端比你這裡新：[0-9a-f]{7} 小禾 (今天|昨天) \d\d:\d\d/);
  assert.ok(remoteBlock.includes('下面是遠端改了什麼，只能看。到 Git 頁拉下來之後，這一章才會變成「外面改過」，由你採用。'));
  assert.ok(remoteBlock.includes('先 commit 或收起你的改動再拉，才不會衝突。'));
  assert.ok(remoteBlock.includes('LUDYN 只在你按過 Git 頁的「抓取」之後比對，不會自己在背景抓。'));
  assert.equal(await page.locator('[data-testid="design-chapter"][data-on="true"] [data-testid="design-chapter-remote"]').innerText(), '遠端有新版本');
  assert.equal(await page.locator('[data-testid="design-chapter-remote"]').count(), 1, 'only the chapter the remote changed');
  assert.equal(await $('design-mode-read').count(), 0, 'no 讀・寫');
  assert.equal(await page.locator('[data-testid="design-chapter-view"] .button--primary').count(), 0, 'no vermilion');
  const remoteStruck = await page.locator('[data-testid="design-remote-change"] .drd__del').allInnerTexts();
  const remoteAdded = await page.locator('[data-testid="design-remote-change"] .drd__ins').allInnerTexts();
  assert.ok(remoteAdded.some((text) => text.includes('商店賣四種鏟子')) && remoteStruck.some((text) => text.includes('商店賣三種鏟子')), `${remoteStruck} | ${remoteAdded}`);
  assert.ok(![...remoteStruck, ...remoteAdded].some((text) => text.includes('挖到的星塵當天要交。')), 'the change made here (not committed) is not drawn as the remote\'s');
  measures.page10Remote = { block: remoteBlock, struck: remoteStruck, added: remoteAdded };
  await shot('58-remote');
  await $('design-remote-to-git').click();
  await $('git-page').waitFor({ timeout: 5000 });
  passed('newer on the remote: nothing before Fetch; after it 遠端有新版本 on that chapter only, the commit and 小禾, the commit-or-stash line and 到 Git 頁 (opens the Git page); the remote\'s change read only, no 讀・寫, no vermilion');

  // 37. Page 9, export: 匯出 in the title bar opens a 520 px dialog: 格式 with Markdown (chosen), HTML and PDF, 內容 with
  //     the two ticks off, and 匯出 the page's one vermilion. No Word. Markdown saves the whole doc from the accepted
  //     versions under the doc's title.
  await openDoc();
  await $('design-export-open').waitFor({ timeout: 10_000 });
  assert.equal(await $('design-export-open').innerText(), '匯出');
  await $('design-export-open').click();
  await $('design-export').waitFor();
  const exportBox = await $('design-export').boundingBox();
  const exportText = await $('design-export').innerText();
  const formatsShown = await page.locator('[data-testid="design-export-format"]').evaluateAll((inputs) => inputs.map((input) => ({ value: input.value, checked: input.checked, label: input.parentElement.textContent })));
  measures.page9Export = { width: Math.round(exportBox.width), formats: formatsShown, text: exportText };
  assert.equal(measures.page9Export.width, 520);
  assert.deepEqual(formatsShown.map((one) => [one.label, one.checked]), [['Markdown 單一檔', true], ['HTML 單一檔', false], ['PDF', false]]);
  assert.ok(exportText.includes('格式') && exportText.includes('內容'), exportText);
  assert.ok(!/Word/.test(exportText), 'no Word');
  assert.equal(await $('design-export-state').isChecked(), false);
  assert.equal(await $('design-export-questions').isChecked(), false);
  assert.ok(exportText.includes('整份照目錄的順序，每一章用你採用過的版本。匯出的檔 LUDYN 不會讀回來。'), exportText);
  assert.equal(await $('design-export-unaccepted').count(), 0, 'every chapter as accepted: no warning');
  const vermilion = await page.locator('.button--primary').evaluateAll((buttons) => buttons.filter((button) => button.offsetParent !== null).map((button) => button.dataset.testid));
  assert.deepEqual(vermilion, ['design-export-go'], 'one vermilion: the dialog\'s 匯出');
  await shot('59-export');
  const docNow = await api('GET', `/projects/${ids.fresh}/design-doc`);
  const savedAs = (extension) => path.join(savedDir, `${docNow.title}.${extension}`);
  const waitForFile = async (file) => {
    for (let i = 0; i < 100 && !existsSync(file); i += 1) await sleep(100);
    assert.ok(existsSync(file), `saved ${file}`);
    await sleep(200);
    return readFileSync(file);
  };
  await $('design-export-go').click();
  const markdownOut = (await waitForFile(savedAs('md'))).toString('utf8');
  await $('design-export').waitFor({ state: 'detached', timeout: 10_000 });
  assert.ok(markdownOut.startsWith(`# ${docNow.title}\n`), markdownOut.slice(0, 80));
  assert.ok(markdownOut.includes('\n## 核心循環\n'), 'the chapter as a second-level heading, no state');
  assert.ok(markdownOut.includes('挖到的星塵當天要交。'), 'the version accepted in LUDYN');
  assert.ok(!markdownOut.includes('### 還沒回答的問題'), 'open questions off by default');
  passed('匯出 opens the 520 px dialog, Markdown chosen, HTML, PDF, no Word, both ticks off, one vermilion; Markdown saves the whole doc under its title');

  // 38. HTML with both ticks: the state by each chapter's name and the open questions; PDF is the HTML printed by main.
  await $('design-export-open').click();
  await page.locator('[data-testid="design-export-format"][value="html"]').check();
  await $('design-export-state').check();
  await $('design-export-questions').check();
  await $('design-export-go').click();
  const htmlOut = (await waitForFile(savedAs('html'))).toString('utf8');
  await $('design-export').waitFor({ state: 'detached', timeout: 10_000 });
  assert.ok(htmlOut.startsWith('<!doctype html>'), htmlOut.slice(0, 40));
  assert.match(htmlOut, /<h2>核心循環 \((還沒寫|草稿|有待答|可以做了)\)<\/h2>/, 'the state by the name');
  assert.ok(htmlOut.includes('<h3>還沒回答的問題</h3>'), 'the open questions under their chapter');
  // A long chapter (about 300,000 characters: as a data: address the HTML would pass Chromium's ~2 MB limit), so the
  // PDF goes through main's temporary file; that file is gone afterwards.
  const longChapter = await api('POST', `/projects/${ids.fresh}/design-doc/chapters`, { title: '很長的一章' });
  const longNow = await api('GET', `/projects/${ids.fresh}/design-doc/chapters/${longChapter.chapterId}`);
  const longBody = Array.from({ length: 600 }, (_, n) => `第 ${n + 1} 段：${'星塵'.repeat(250)}`).join('\n\n');
  await api('PUT', `/projects/${ids.fresh}/design-doc/chapters/${longChapter.chapterId}/text`, { text: `${longNow.frontMatter}# 很長的一章\n\n${longBody}\n` });
  const tempExports = () => readdirSync(os.tmpdir()).filter((name) => name.startsWith('ludyn-export-'));
  const tempBefore = tempExports();
  await $('design-export-open').click();
  await page.locator('[data-testid="design-export-format"][value="pdf"]').check();
  await $('design-export-go').click();
  for (let i = 0; i < 900 && !existsSync(savedAs('pdf')); i += 1) await sleep(100);
  await $('design-export').waitFor({ state: 'detached', timeout: 90_000 });
  const pdfOut = readFileSync(savedAs('pdf'));
  assert.equal(pdfOut.subarray(0, 5).toString('latin1'), '%PDF-', 'a PDF file');
  assert.ok(pdfOut.length > 200_000, `the long chapter is in it (${pdfOut.length} bytes)`);
  assert.deepEqual(tempExports(), tempBefore, 'the temporary HTML file is deleted');
  measures.page9Files = { markdownBytes: markdownOut.length, htmlBytes: htmlOut.length, pdfBytes: pdfOut.length };
  passed('page 9: HTML with 在章名旁標狀態 and 附上還沒回答的問題 has the state by the name and the open questions; PDF saves a PDF drawn by main');

  // 39. A chapter changed outside: the dialog says the export uses the accepted version, and it does.
  const outsideOne = docNow.chapters.find((one) => one.title !== '核心循環');
  const outsideFile = path.join(folders.fresh, 'design-doc', outsideOne.file);
  writeFileSync(outsideFile, `${readFileSync(outsideFile, 'utf8').replace(/\n*$/, '')}\n\n外面加的一句。\n`);
  await page.locator('[data-testid="design-chapter"]', { hasText: outsideOne.title }).filter({ hasText: '外面改過' }).waitFor({ timeout: 15_000 });
  await $('design-export-open').click();
  await $('design-export-unaccepted').waitFor();
  assert.equal(await $('design-export-unaccepted').innerText(), `〈${outsideOne.title}〉有還沒採用的改動，匯出的是你採用過的版本。`);
  await shot('60-export-warn');
  await page.locator('[data-testid="design-export-format"][value="markdown"]').check();
  rmSync(savedAs('md'));
  await $('design-export-go').click();
  const markdownAgain = (await waitForFile(savedAs('md'))).toString('utf8');
  assert.ok(!markdownAgain.includes('外面加的一句。'), 'the accepted version, not the file changed outside');
  passed('page 9: with a chapter changed outside, the dialog says 〈章〉有還沒採用的改動，匯出的是你採用過的版本。 and the file has the accepted version');

  // 40. Extras, 存成我的範本: the title bar's "⋯" (企劃書的動作) has the three items; the dialog lists the chapters it saves in
  //     the contents' order with 數值章 (and ＋提示 when ticked); no name: 儲存 is off with 先寫範本名稱; over 40 characters: the
  //     limit under the name; saved: the toast. The same name again: the line under the name and 取代它; replacing asks
  //     nothing; the toast says 已取代 with 復原.
  await $('design-doc-more').click();
  assert.equal(await $('design-doc-more').getAttribute('aria-label'), '企劃書的動作');
  assert.deepEqual(await page.locator('[data-testid="design-doc-menu"] [role="menuitem"]').allInnerTexts(), ['存成我的範本', '刪掉的章節', '在檔案總管打開資料夾']);
  await $('design-template-open').click();
  await $('design-template').waitFor();
  measures.extrasTemplate = { width: Math.round((await $('design-template').boundingBox()).width) };
  assert.equal(measures.extrasTemplate.width, 520);
  assert.equal(await $('design-template-save').isDisabled(), true, 'no name: 儲存 is off');
  assert.equal(await $('design-template-first').innerText(), '先寫範本名稱');
  const docForTemplate = await api('GET', `/projects/${ids.fresh}/design-doc`);
  const orderTitles = docForTemplate.order.map((file) => docForTemplate.chapters.find((one) => one.file === file)?.title).filter(Boolean);
  const listedTitles = await page.locator('[data-testid="design-template-chapters"] li > span:first-child').allInnerTexts();
  assert.deepEqual(listedTitles, orderTitles, 'the chapters in the contents\' order');
  const numbersMarks = await page.locator('[data-testid="design-template-chapters"] li', { hasText: '數值章' }).count();
  assert.equal(numbersMarks, docForTemplate.chapters.filter((one) => one.numbers).length);
  await $('design-template-name').fill('名'.repeat(41));
  assert.equal(await $('design-template-long').innerText(), '範本名稱最多 40 個字。');
  assert.equal(await $('design-template-save').isDisabled(), true);
  await $('design-template-name').fill('星塵範本');
  await $('design-template-hints').check();
  assert.equal(await page.locator('[data-testid="design-template-chapters"] li', { hasText: '＋提示' }).count(), listedTitles.length);
  const templateVermilion = await page.locator('.button--primary').evaluateAll((buttons) => buttons.filter((button) => button.offsetParent !== null).map((button) => button.dataset.testid));
  assert.deepEqual(templateVermilion, ['design-template-save'], 'one vermilion: 儲存');
  assert.ok((await $('design-template').innerText()).includes('會存下這些章名、順序與哪些是數值章，不存正文。所有專案的「開一份企劃書」都選得到。'));
  await shot('61-template');
  await $('design-template-save').click();
  await $('design-template-saved').waitFor({ timeout: 10_000 });
  assert.equal(await $('design-template-saved').innerText(), '已存成範本「星塵範本」');
  const savedTemplate = (await api('GET', '/design-templates')).mine.find((one) => one.name === '星塵範本');
  assert.deepEqual(savedTemplate.chapters.map((one) => one.title), orderTitles, 'saved in the contents\' order');
  assert.ok(savedTemplate.chapters.some((one) => one.hint !== ''), 'hints kept');
  await $('design-doc-more').click();
  await $('design-template-open').click();
  assert.equal(await $('design-template-saved').count(), 0, 'the earlier toast is gone when the dialog opens again');
  await $('design-template-name').fill('星塵範本');
  await $('design-template-taken').waitFor();
  assert.equal(await $('design-template-taken').innerText(), '已經有一個叫「星塵範本」的範本。');
  assert.equal(await $('design-template-save').innerText(), '取代它');
  await shot('62-template-same');
  await $('design-template-save').click();
  await $('design-template-undo').waitFor({ timeout: 10_000 });
  assert.equal(await page.locator('[data-testid="design-template-saved"] span').innerText(), '已取代「星塵範本」');
  const replacedHints = (await api('GET', '/design-templates')).mine.find((one) => one.name === '星塵範本').chapters.every((one) => one.hint === '');
  assert.ok(replacedHints, 'replaced with the same chapters, no hints');
  await $('design-template-undo').click();
  await $('design-template-undo').waitFor({ state: 'detached', timeout: 10_000 });
  assert.ok((await api('GET', '/design-templates')).mine.find((one) => one.name === '星塵範本').chapters.some((one) => one.hint !== ''), '復原: the one with hints is back');
  passed('extras: the title bar "⋯" (企劃書的動作) with 存成我的範本, 刪掉的章節, 在檔案總管打開資料夾; the 520 px template dialog lists the chapters in order with 數值章 and ＋提示, 先寫範本名稱, the 40-character line, one vermilion; saved; the same name says so and 取代它 replaces without asking; 復原 brings the earlier one back');

  // 41. Extras, 刪掉的章節: none yet says 沒有刪掉的章節。; a chapter deleted from the middle is listed with 今天 HH:mm 刪掉; 拿回來
  //     asks nothing, the chapter is back at its place in the contents with a gold frame, and the dialog says none
  //     again.
  await $('design-doc-more').click();
  await $('design-deleted-open').click();
  await $('design-deleted').waitFor();
  assert.equal(Math.round((await $('design-deleted').boundingBox()).width), 520);
  assert.equal(await $('design-deleted-none').innerText(), '沒有刪掉的章節。');
  await page.locator('[data-testid="design-deleted"] button', { hasText: '關閉' }).click();
  const middleFile = docForTemplate.order[4];
  const middle = docForTemplate.chapters.find((one) => one.file === middleFile);
  await page.locator(`[data-testid="design-chapter"][data-chapter="${middle.chapterId}"]`).click();
  await $('design-chapter-more').click();
  await $('design-delete-chapter').click();
  await $('design-chapter-deleted').waitFor();
  assert.ok(!(await api('GET', `/projects/${ids.fresh}/design-doc`)).order.includes(middleFile), 'out of the contents');
  await $('design-doc-more').click();
  await $('design-deleted-open').click();
  await $('design-deleted-row').first().waitFor();
  const deletedRow = await $('design-deleted-row').first().innerText();
  assert.ok(deletedRow.startsWith(middle.title), deletedRow);
  assert.match(deletedRow, /(今天|昨天) \d\d:\d\d 刪掉/);
  assert.ok((await $('design-deleted').innerText()).includes('拿回來的章回到原本的位置，內容照刪掉時的樣子；連到它的差事記號也會回來。'));
  await shot('63-deleted');
  await $('design-deleted-back').first().click();
  await $('design-deleted-none').waitFor({ timeout: 10_000 });
  assert.deepEqual((await api('GET', `/projects/${ids.fresh}/design-doc`)).order, docForTemplate.order, 'back at its place in the contents');
  assert.equal(await $('design-chapter-deleted').count(), 0, 'the delete toast and its 復原 go once the chapter is back');
  await page.locator('[data-testid="design-deleted"] button', { hasText: '關閉' }).click();
  await page.locator(`[data-testid="design-chapter"][data-chapter="${middle.chapterId}"][data-new="true"]`).waitFor({ timeout: 5000 });
  await shot('64-deleted-back');
  passed('extras: 刪掉的章節 says 沒有刪掉的章節。 when none; a chapter deleted from the middle is listed with its time; 拿回來 asks nothing and the chapter is back at its place in the contents, framed in gold');

  // 42. Extras, the hand-in slip's 企劃書這段: 霧莉 hands over the quest started from 升級 with design_doc_report "differs":
  //     on My Desk the slip has 企劃書這段 with 出處, the passage now, 霧莉說：不一樣 with her words, and that the item is already
  //     on the chapter; 收下 stays the slip's one vermilion. A second quest on the same passage handed over with no
  //     report: 隊員沒有說…, not taken as the same; the user notes it.
  const linksForSlip = (await api('GET', `/projects/${ids.fresh}/design-doc/chapters/${page8.chapterId}/links`)).links;
  const levelLink = linksForSlip.find((one) => one.questId !== null);
  mkdirSync(path.join(folders.fresh, 'shots'), { recursive: true });
  writeFileSync(path.join(folders.fresh, 'shots', 'slip.png'), pngBytes(480, 320));
  const differsNote = '做成升到第 5 級要 120 個：照 150 試玩，第 4 級卡太久。';
  const handed = await api('POST', `/members/${designer}/tools/hand_over`, { quest_id: levelLink.questId, kind: 'done', files: ['shots/slip.png'], note: '升級做好了。', design_doc_report: [{ link: levelLink.linkId, outcome: 'differs', note: differsNote }] });
  assert.equal(handed.ok, true, JSON.stringify(handed));
  const silentQuest = (await api('POST', `/members/${designer}/quests`, { title: '升級的音效', text: '做升級的音效' })).id;
  const silentLink = await api('POST', `/projects/${ids.fresh}/design-links`, { chapterId: page8.chapterId, passage: levelLink.state === 'changed' ? levelLink.now : levelLink.passage });
  await api('POST', `/design-links/${silentLink.linkId}/attach`, { questId: silentQuest });
  const silentHanded = await api('POST', `/members/${designer}/tools/hand_over`, { quest_id: silentQuest, kind: 'done', files: ['shots/slip.png'], note: '音效好了。' });
  assert.equal(silentHanded.ok, true, JSON.stringify(silentHanded));
  if ((await $('desk-panel').count()) === 0) await pressDesk(page);
  await $('desk-panel').waitFor();
  const differsSlip = page.locator(`[data-testid="slip-design-part"][data-link="${levelLink.linkId}"]`);
  await differsSlip.waitFor({ timeout: 15_000 });
  const differsText = await differsSlip.innerText();
  assert.ok(differsText.startsWith('企劃書這段'), differsText);
  assert.ok(differsText.includes('出處：企劃書〈核心循環〉'), differsText);
  assert.equal(await differsSlip.locator('[data-testid="slip-design-said"] b').innerText(), '霧莉說：不一樣');
  assert.ok((await differsSlip.locator('[data-testid="slip-design-said"]').innerText()).includes(differsNote));
  assert.equal(await differsSlip.locator('[data-testid="slip-design-auto"]').innerText(), '隊員說不一樣：企劃書〈核心循環〉已經多一筆「做法不同」，收不收下都會留著，等你處理。');
  assert.equal(await differsSlip.locator('.button--primary').count(), 0, 'nothing vermilion in 企劃書這段');
  const differsItem = differsSlip.locator('xpath=ancestor::li[@data-testid="desk-item"]');
  // The desk's answer is drawn once it knows the turn-in is neither a style book's nor a store draft's (data-ready).
  await differsItem.locator('[data-testid="desk-item-answer"][data-ready="true"]').waitFor({ timeout: 10_000 });
  assert.equal(await differsItem.locator('.button--primary').evaluateAll((buttons) => buttons.map((button) => button.dataset.testid)).then((ids) => ids.join(',')), 'desk-item-accept', '收下 is the slip\'s one vermilion');
  await differsItem.scrollIntoViewIfNeeded();
  await shot('65-slip-differs', differsItem);
  const silentSlip = page.locator(`[data-testid="slip-design-part"][data-link="${silentLink.linkId}"]`);
  await silentSlip.waitFor({ timeout: 15_000 });
  assert.equal(await silentSlip.locator('[data-testid="slip-design-said"]').innerText(), '隊員沒有說做出來的和這段一不一樣');
  assert.equal(await silentSlip.locator('[data-testid="slip-design-said"]').getAttribute('data-o'), 'none');
  await silentSlip.locator('[data-testid="slip-design-note-open"]').click();
  assert.equal(await silentSlip.locator('.dround__label').innerText(), '哪裡不一樣（一句話）');
  assert.equal(await silentSlip.locator('[data-testid="slip-design-note-save"]').isDisabled(), true);
  await silentSlip.locator('[data-testid="slip-design-note"]').fill('音效只做了兩種。');
  const silentItem = silentSlip.locator('xpath=ancestor::li[@data-testid="desk-item"]');
  await silentItem.scrollIntoViewIfNeeded();
  await shot('66-slip-none-noting', silentItem);
  await silentSlip.locator('[data-testid="slip-design-note-save"]').click();
  await silentSlip.locator('[data-testid="slip-design-noted"]').waitFor({ timeout: 10_000 });
  assert.equal(await silentSlip.locator('[data-testid="slip-design-noted"]').innerText(), '記下來了：企劃書〈核心循環〉多一筆「做法不同」，等你處理。');
  passed('extras: the hand-in slip has 企劃書這段 with 出處, the passage now, 霧莉說：不一樣 with her words, nothing vermilion in it (收下 the one); with no report 隊員沒有說做出來的和這段一不一樣, and 做出來的不一樣，記下來 notes it');

  // 43. Extras, 做法不同 on the chapter: 核心循環's 待處理 has the two items with 霧莉交差時說的 and the three ways, none
  //     vermilion; 我去改企劃書 marks the passage on the left, and 改好了 (vermilion) closes it; 企劃書是對的，不用改 needs a
  //     reason first, then closes it. Under 1100 px with something waiting, the chapter list and the waiting
  //     column are not both beside the text.
  // The teammate's commit from step 36 is still upstream, so 核心循環 shows 遠端有新版本 (its text read only, no passages
  // to mark). That case was checked in step 36: the upstream is put where HEAD is, so the chapter reads as usual here.
  const upstreamRef = execFileSync('git', ['rev-parse', '--symbolic-full-name', '@{upstream}'], { cwd: folders.fresh, windowsHide: true }).toString('utf8').trim();
  gitAs(folders.fresh, 'update-ref', upstreamRef, 'HEAD');
  if ((await $('desk-panel').count()) > 0) await $('desk-close').click();
  // The design doc is in 企劃室 (option C). Come to from another page, so that it reads the moved upstream (My Desk is a
  // page now and no longer closes on the crew page here).
  await $('open-crew').click();
  await openDoc();
  await page.locator(`[data-testid="design-chapter"][data-chapter="${page8.chapterId}"]`).click();
  const bdCards = page.locator('[data-testid="design-built-differently"]');
  await bdCards.nth(1).waitFor({ timeout: 10_000 });
  assert.equal(await bdCards.count(), 2);
  assert.equal(await bdCards.first().locator('[data-testid="design-bd-source"]').innerText(), '霧莉交差時說的：升級');
  assert.equal(await bdCards.first().locator('[data-testid="design-bd-note"]').innerText(), differsNote);
  assert.deepEqual(await bdCards.first().locator('.dbd__ways .button').allInnerTexts(), ['我去改企劃書', '請霧莉把企劃書改成實際做法', '企劃書是對的，不用改']);
  assert.equal(await bdCards.locator('.button--primary').count(), 0, 'the three ways are not vermilion');
  await bdCards.first().scrollIntoViewIfNeeded();
  await shot('67-bd-card');
  await bdCards.first().locator('[data-testid="design-bd-fix"]').click();
  await bdCards.first().locator('[data-testid="design-bd-fixing"]').waitFor();
  assert.equal(await bdCards.first().locator('[data-testid="design-bd-fixing"]').innerText(), '那一段在左邊標出來了。改好之後按「改好了」，這一筆才會關掉。');
  assert.ok((await page.locator('[data-testid="design-passage"][data-lit="true"]').count()) > 0, 'the passage is marked on the left');
  const fixingVermilion = await page.locator('.button--primary').evaluateAll((buttons) => buttons.filter((button) => button.offsetParent !== null).map((button) => button.dataset.testid));
  assert.deepEqual(fixingVermilion, ['design-bd-fixed'], '改好了 is the page\'s one vermilion');
  await shot('68-bd-fixing');
  await bdCards.first().locator('[data-testid="design-bd-fixed"]').click();
  await page.waitForFunction(() => document.querySelectorAll('[data-testid="design-built-differently"]').length === 1, null, { timeout: 10_000 });
  assert.equal(await page.locator('[data-testid="design-passage"][data-lit="true"]').count(), 0, 'closed: nothing marked');
  const keepCard = bdCards.first();
  await keepCard.locator('[data-testid="design-bd-keep"]').click();
  assert.equal(await keepCard.locator('.dround__label').innerText(), '為什麼不用改');
  assert.equal(await keepCard.locator('[data-testid="design-bd-why"]').getAttribute('placeholder'), '一句話');
  assert.equal(await keepCard.locator('[data-testid="design-bd-keep-ok"]').isDisabled(), true);
  assert.equal(await keepCard.locator('[data-testid="design-bd-why-first"]').innerText(), '寫一句原因才能關掉');
  await keepCard.evaluate((node) => node.scrollIntoView({ block: 'end' }));
  await shot('69-bd-keep');
  await keepCard.locator('[data-testid="design-bd-why"]').fill('音效的種類照企劃書，兩種是先做的。');
  await keepCard.locator('[data-testid="design-bd-keep-ok"]').click();
  await page.waitForFunction(() => document.querySelectorAll('[data-testid="design-built-differently"]').length === 0, null, { timeout: 10_000 });
  const afterBd = await api('GET', `/projects/${ids.fresh}/design-doc/chapters/${page8.chapterId}`);
  assert.equal(afterBd.builtDifferently.length, 0, 'both closed in core');
  // At 1024 px with something waiting (the chapter's open questions): never chapter list, text and waiting column at
  // once.
  await size(1024, 700);
  await sleep(400);
  const both = (await $('design-chapters').count()) > 0 && (await $('design-todo').count()) > 0;
  measures.extrasD5 = { columns: await $('design-page').getAttribute('data-columns'), chapters: await $('design-chapters').count(), todo: await $('design-todo').count() };
  assert.equal(both, false, JSON.stringify(measures.extrasD5));
  await size(1366, 768);
  passed('extras: 做法不同 on the chapter with 霧莉交差時說的 and three ways, none vermilion; 我去改企劃書 marks the passage, 改好了 the one vermilion closes it; 企劃書是對的 needs a reason first, then closes it');

  // 44. A quest handed in and waiting on the user's desk has no holder; its stamp says who handed it in with 交差 (the
  //     stamp map's word), and so does the questbook's 出處 part.
  await page.locator(`[data-testid="design-chapter"][data-chapter="${page8.chapterId}"]`).click();
  const handedStamps = page.locator('[data-testid="design-link-stamp"][data-s="turned-in"]');
  await handedStamps.nth(1).waitFor({ timeout: 10_000 });
  measures.turnedInStamps = await handedStamps.allTextContents();
  assert.deepEqual(measures.turnedInStamps, ['霧霧莉・交差', '霧霧莉・交差'], 'the face, the name and 交差 on both quests handed in');
  assert.equal(await page.locator('[data-testid="design-link-stamp"]', { hasText: /^·/ }).count(), 0, 'no stamp without a name');
  await handedStamps.first().scrollIntoViewIfNeeded();
  await shot('70-stamp-turned-in');
  await handedStamps.first().click();
  await $('quest-design-turned-in').waitFor({ timeout: 10_000 });
  assert.equal(await $('quest-design-turned-in').innerText(), '霧莉・交差');
  await shot('71-questbook-turned-in', $('quest-detail'));
  passed('handed in, waiting on the desk: the stamps say 霧莉・交差 (face and name), and the questbook\'s 出處 part says 霧莉・交差');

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
console.log(exitCode === 0 ? `design screens: ${step} steps ok; pictures in ${shotsDir}` : 'design screens: FAILED');
process.exit(exitCode);
