// The member outside every project, in the window, with the mouse and the keyboard:
//   1. no project: her place on the rail opens a column beside the page, nothing starts; the first sentence starts her CLI;
//   2. a scrap on a project's Bench, taken back; how the projects stand; a draft made a quest in the quest log only;
//   3. reading a project: refused, then allowed once;
//   4. the column beside the page: nothing covered, one vermilion, the splitter; the crew column folds by itself at 1024,
//      opened again it stays, and comes back as it was when her column closes; 860x540: store prep's list, an item, back;
//   5. after a restart the conversation is there and nothing has started;
//   6. her name, never 助理 or Assistant as one; another role, another name.
// The stand-in CLI only (tests/fixtures/fake-cli.mjs): what the real one does is checked by hand.
//   node scripts/smoke-outside.mjs [--shots <folder>]
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import os from 'node:os';
import path from 'node:path';
import { parseArgs } from 'node:util';
import { electron } from './lib/electron.mjs';
import { checkPanel } from './lib/panel-check.mjs';
import { anyStart, clearStarts, latestStart } from './lib/stand-in-records.mjs';

const root = path.resolve(import.meta.dirname, '..');
const { values: options } = parseArgs({ options: { shots: { type: 'string' } } });
const work = mkdtempSync(path.join(os.tmpdir(), 'ludyn-outside-'));
const shotsDir = path.resolve(root, options.shots ?? path.join(work, 'shots'));
const profile = path.join(work, 'profile');
const castle = path.join(work, 'castle');
// Not with the rest: temporary files are in AppData, where she may not work. out/ is not in git. A copy
// of LUDYN that is itself in AppData says where with LUDYN_SMOKE_OUTSIDE_FOLDER.
const herPlace = path.resolve(process.env.LUDYN_SMOKE_OUTSIDE_FOLDER ?? path.join(root, 'out'));
if (/[\\/]appdata[\\/]/i.test(herPlace + path.sep)) {
  console.error(`This copy of LUDYN is in AppData, where she may not work (SW-04). Set LUDYN_SMOKE_OUTSIDE_FOLDER to a folder outside it and run again.\n  ${herPlace}\nFAILED`);
  process.exit(1);
}
mkdirSync(herPlace, { recursive: true });
const hers = mkdtempSync(path.join(herPlace, 'smoke-outside-'));
const bin = path.join(work, 'bin');
for (const folder of [shotsDir, profile, castle, bin, path.join(work, 'local')]) mkdirSync(folder, { recursive: true });
writeFileSync(path.join(castle, 'save.txt'), 'the save code');
const record = path.join(work, 'started.json');
writeFileSync(path.join(bin, 'claude.cmd'), ['@echo off', 'set "FAKECLI_PERSONA=claude"', `set "FAKECLI_RECORD=${record}"`, `"${process.execPath}" "${path.join(root, 'tests', 'fixtures', 'fake-cli.mjs')}" %*`, ''].join(os.EOL));
// Her folder is set here, so the smoke makes nothing in the user's Documents.
writeFileSync(path.join(profile, 'settings.jsonc'), JSON.stringify({ 'cli.claudeCodePath': path.join(bin, 'claude.cmd'), 'outside.folder': hers, 'language.interface': 'zh-TW' }));
const env = { ...process.env, LOCALAPPDATA: path.join(work, 'local') };
delete env.ELECTRON_RENDERER_URL;
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
let step = 0;
const passed = (text) => console.log(`  ok ${String(++step).padStart(2)}  ${text}`);
let exitCode = 0;
let app;
let win;
let access;
const $ = (id) => win.locator(`[data-testid="${id}"]`);
const size = async (width, height) => {
  await app.evaluate(({ BrowserWindow }, [w, h]) => BrowserWindow.getAllWindows()[0].setContentSize(w, h), [width, height]);
  await sleep(500);
};
const shot = (name) => win.screenshot({ path: path.join(shotsDir, `${name}.png`) });
const api = async (method, route, body) => {
  const response = await fetch(access.baseUrl + route, { method, headers: { Authorization: `Bearer ${access.token}`, 'Content-Type': 'application/json' }, body: body === undefined ? undefined : JSON.stringify(body) });
  const text = await response.text();
  if (!response.ok) throw new Error(`${method} ${route} -> ${response.status} ${text}`);
  return text ? JSON.parse(text) : null;
};
const until = async (read, what, ms = 15_000) => {
  const end = Date.now() + ms;
  for (;;) {
    const got = await read().catch(() => null);
    if (got) return got;
    if (Date.now() > end) throw new Error(`timed out: ${what}`);
    await sleep(100);
  }
};
async function launch() {
  app = await electron.launch({ executablePath: createRequire(import.meta.url)('electron'), args: [root, `--profile=${profile}`], env, timeout: 60_000 });
  win = await app.firstWindow({ timeout: 30_000 });
  await win.locator('[data-testid="connection"][data-state="live"][data-ready="true"]').waitFor({ timeout: 30_000 });
  access = await win.evaluate(() => window.ludynShell.getApiAccess());
  await size(1366, 768);
}
const say = async (text) => {
  const before = await $('outside-answer').count();
  await $('outside-box').fill(text);
  await $('outside-send').click();
  return before;
};
const answered = (before) => until(async () => (await $('outside-answer').count()) > before, 'her answer');
const boxOf = (selector) => win.evaluate((one) => {
  const box = document.querySelector(one)?.getBoundingClientRect();
  return box ? { left: Math.round(box.left), right: Math.round(box.right), width: Math.round(box.width) } : null;
}, selector);
/** Every main button drawn as one (the vermilion of .button--primary is a gradient). */
const vermilion = () => win.evaluate(() => [...document.querySelectorAll('.button--primary, .outside__send')].filter((one) => one.checkVisibility() && !one.disabled && (one.matches('.outside__send') || getComputedStyle(one).backgroundImage !== 'none')).map((one) => one.dataset.testid ?? one.textContent.trim()));

try {
  await launch();
  // 1. No project.
  // The rail calls her by what she is since the sticker look (2026-12-19); her name is in her column and the tooltip.
  assert.equal(await $('open-outside').innerText(), '助理');
  assert.equal(await $('open-outside').getAttribute('title'), '霧莉');
  const pageBefore = await boxOf('.shell__main');
  await $('open-outside').click();
  await $('outside').waitFor();
  await $('outside-hello').waitFor();
  const column = await boxOf('[data-testid="outside"]');
  const page = await boxOf('.shell__main');
  assert.equal(column.width, 400);
  assert.ok(page.right <= column.left + 1, `beside the page, not over it (${JSON.stringify({ page, column })})`);
  assert.equal(pageBefore.width - page.width, 400, 'the page gave exactly its width');
  assert.equal(anyStart(record), false, 'nothing started');
  assert.deepEqual(await win.locator('[data-testid="outside-cli"]').evaluateAll((all) => all.map((one) => [one.dataset.cli, one.disabled, one.getAttribute('aria-checked')])), [['claude-code', false, 'true'], ['codex', true, 'false'], ['antigravity', true, 'false']]);
  assert.match(await $('outside-cli-why').innerText(), /^LUDYN 還沒辦法在 .+ 上擋住專案的檔案，所以先不能選。$/);
  await $('outside-send').click();
  assert.equal(await win.evaluate(() => document.activeElement?.dataset.testid), 'outside-box', 'an empty send goes to the box');
  assert.equal(anyStart(record), false);
  await shot('01-first');
  let before = await say('早安');
  await answered(before);
  const started = latestStart(record);
  assert.equal(started.cwd.toLowerCase(), hers.toLowerCase());
  assert.ok(started.args.includes('--restricted'));
  assert.deepEqual(await $('outside-said').allInnerTexts(), ['早安']);
  passed('no project: 霧莉 on the rail opens a 400px column beside the page, nothing starts; the first sentence starts her CLI in her folder, and she answers in the column');

  // 2. With projects.
  const project = await api('POST', '/projects', { folderPath: castle });
  await api('PATCH', `/projects/${project.id}`, { name: '城堡遊戲', isOpen: true });
  const member = await api('POST', `/projects/${project.id}/members`, { roleId: 'engineer', cli: 'claude-code', name: '栩行' });
  before = await say('幫我記一下：城堡遊戲可以加「下雨天石材變貴」');
  await answered(before);
  const jotted = win.locator('[data-testid="outside-card"][data-kind="jotted"]');
  assert.match((await jotted.innerText()).replace(/\s+/g, ' '), /記成點子 城堡遊戲：下雨天石材變貴 放在「霧莉記的」・出處：霧莉 打開 拿回來/);
  await jotted.locator('[data-testid="outside-jot-open"]').click();
  await win.locator('[data-testid="scrap-panel"]').waitFor({ timeout: 10_000 });
  // Beside her column, not over it. Who noted it.
  const edges = await win.evaluate(() => ({ panel: document.querySelector('[data-testid="scrap-panel"]').getBoundingClientRect().right, hers: document.querySelector('[data-testid="outside"]').getBoundingClientRect().left }));
  assert.ok(edges.panel <= edges.hers + 0.5, JSON.stringify(edges));
  assert.equal(await win.locator('[data-testid="scrap-from"]').innerText(), '出處：霧莉');
  await shot('02-jotted');
  await $('scrap-close').click();
  await jotted.locator('[data-testid="outside-jot-take-back"]').click();
  await win.locator('[data-testid="outside-card"][data-kind="jotted"][data-state="taken_back"]').waitFor();
  assert.ok(!(await win.locator('.shell__main').innerText()).includes('下雨天石材變貴'), 'the scrap is gone from the Bench');
  passed('記成點子: the scrap on the Bench, 霧莉記的, opened from the card; 拿回來 and it is gone');

  await api('POST', `/members/${member.id}/sessions`, { mode: 'fresh' });
  await until(async () => (await api('GET', `/members/${member.id}`)).session?.state === 'running', 'the engineer running');
  // Its CLI takes words once it is at its prompt.
  await until(() => api('POST', `/members/${member.id}/messages`, { text: 'ask' }).then(() => true, () => false), 'the CLI to take a line');
  await until(async () => (await api('GET', `/members/${member.id}`)).now.question, 'the engineer asking');
  before = await say('今天各專案怎樣？');
  await answered(before);
  const projects = win.locator('[data-testid="outside-card"][data-kind="projects"]').last();
  assert.match((await projects.innerText()).replace(/\s+/g, ' '), /各專案現在 城堡遊戲 需要你 1 位 去看 程式 栩行・停在提問上・等了 [\d:]+ 去回答 只讀・\d\d:\d\d 的狀況/);
  await shot('03-projects-now');
  await projects.locator('[data-testid="outside-go-answer"]').click();
  await win.locator(`[data-testid="pane"][data-member="${member.id}"]`).waitFor({ timeout: 10_000 });
  assert.deepEqual(await vermilion(), ['outside-send'], 'one vermilion, also beside the message box');
  // Her name under her face, whole, on the compact rail too.
  assert.ok(await $('open-outside').evaluate((item) => {
    const words = item.querySelector('.rail__label').getBoundingClientRect();
    const face = item.querySelector('.rail__face').getBoundingClientRect();
    const box = item.getBoundingClientRect();
    return face.bottom <= words.top + 2 && words.bottom <= box.bottom + 1;
  }), 'her name is not under her face or cut off');
  passed('各專案現在: 需要你 1 位, who waits and for how long; 去回答 leads to the member (no button that answers for the user)');

  before = await say('請城堡遊戲的栩行把存檔改成自動存。');
  await answered(before);
  const draft = win.locator('[data-testid="outside-card"][data-kind="draft"]');
  assert.deepEqual(await draft.locator('button').allInnerTexts(), ['到差事簿看'], 'no button here makes it a quest');
  assert.deepEqual((await api('GET', '/quests')).items, []);
  await draft.locator('[data-testid="outside-see-quests"]').click();
  await $('quest-draft').waitFor({ timeout: 10_000 });
  assert.match((await $('quest-draft').innerText()).replace(/\s+/g, ' '), /草稿・等你確認 存檔改成自動存 城堡遊戲 霧莉送來的/);
  assert.deepEqual(await vermilion(), ['outside-send'], 'one vermilion: sending to her');
  await shot('04-draft');
  await $('quest-draft-make').click();
  await $('quest-draft').waitFor({ state: 'detached', timeout: 10_000 });
  assert.deepEqual((await api('GET', '/quests')).items.map((one) => one.title), ['存檔改成自動存']);
  await win.locator('[data-testid="outside-card"][data-kind="draft"][data-state="made"]').waitFor();
  passed('a draft: the conversation only says where it is; made a quest in the quest log, and only then');

  // 3. Reading a project.
  before = await say('讀城堡遊戲的save.txt');
  const waiting = win.locator('[data-testid="outside-card"][data-kind="read"][data-state="waiting"]');
  await waiting.waitFor({ timeout: 10_000 });
  assert.deepEqual(await waiting.locator('button').allInnerTexts(), ['只讓她讀這一次', '不要']);
  await shot('05-wants-to-read');
  // Her column closed, her place on the rail says she waits; only while she does.
  await $('outside-close').click();
  await $('outside-needs-you').waitFor({ timeout: 10_000 });
  assert.equal(await $('open-outside').getAttribute('aria-label'), '助理，需要你');
  await shot('05-waits-closed');
  await $('open-outside').click();
  await waiting.locator('[data-testid="outside-read-no"]').click();
  await answered(before);
  await $('outside-needs-you').waitFor({ state: 'detached', timeout: 10_000 });
  assert.equal((await $('outside-answer').last().innerText()).includes('the save code'), false);
  before = await say('讀城堡遊戲的save.txt');
  await waiting.waitFor({ timeout: 10_000 });
  await waiting.locator('[data-testid="outside-read-yes"]').click();
  await answered(before);
  assert.match(await $('outside-answer').last().innerText(), /the save code/);
  passed('想讀專案資料夾: 不要, and nothing was read; 只讓她讀這一次, and it was');

  // 4. Beside the page.
  const dragged = await checkPanel(win, { panel: 'outside', box: '[data-testid="outside"]', side: 'right', def: 400 });
  await $('outside-close').click();
  await $('outside').waitFor({ state: 'detached' });
  await size(1024, 700);
  await $('crew-frame').waitFor();
  await $('open-outside').click();
  await $('crew-strip').waitFor({ timeout: 5000 });
  assert.equal(await $('crew-strip').getAttribute('data-auto'), 'true');
  await shot('06-1024-crew-folded');
  await $('crew-unfold').click();
  await $('crew-frame').waitFor();
  await sleep(500);
  assert.equal(await $('crew-strip').count(), 0, 'opened again by the user, it stays open');
  await $('open-outside').click();
  await $('outside').waitFor({ state: 'detached' });
  await $('crew-frame').waitFor();
  await $('open-outside').click();
  await $('crew-strip').waitFor({ timeout: 5000 });
  await $('open-outside').click();
  await $('crew-frame').waitFor();
  assert.deepEqual(JSON.parse((await api('GET', '/settings?scope=global')).items?.find((one) => one.key === 'layout.panelWidths')?.value || '{"pages":{}}').pages.quests?.crew, undefined, 'folding by itself is nobody\'s choice: not kept');
  passed(`the splitter: ${dragged}; at 1024 the crew column folds by itself, opened again it stays, and is as it was once her column closes`);

  await size(860, 540);
  await $('open-planning').click();
  await $('planning-tab-store').click();
  await $('open-outside').click();
  await $('outside').waitFor();
  await sleep(500);
  const narrow = { column: await boxOf('[data-testid="outside"]'), page: await boxOf('.shell__main') };
  assert.ok(narrow.page.width >= 376 && narrow.column.width >= 320, JSON.stringify(narrow));
  assert.equal(await win.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth), true, 'no sideways scrolling');
  await shot('07-860-store-list');
  await win.locator('[data-testid="store-item"]').first().click();
  await $('store-back').waitFor({ timeout: 5000 });
  await shot('08-860-store-item');
  await $('store-back').click();
  await win.locator('[data-testid="store-item"]').first().waitFor();
  assert.ok(await $('open-outside').isVisible() && await $('open-settings').isVisible(), 'her place and settings are on the rail');
  passed(`860x540 with her column open: the page ${narrow.page.width}px, hers ${narrow.column.width}px; store prep's list, an item, back to the list`);

  // 5. After a restart.
  await size(1366, 768);
  const said = await $('outside-said').allInnerTexts();
  await app.close();
  clearStarts(record);
  await launch();
  await $('open-outside').click();
  await $('outside-said').first().waitFor({ timeout: 10_000 });
  assert.deepEqual(await $('outside-said').allInnerTexts(), said);
  assert.match(await $('outside-hint').innerText(), /^寫一句話送出，Claude Code 這時才啟動，接著這段對話。$/);
  assert.equal(anyStart(record), false, 'nothing started');
  await shot('09-reopened');
  before = await say('還在嗎');
  await answered(before);
  assert.ok(latestStart(record).args.includes('--resume'));
  assert.ok((await $('outside-log').innerText()).includes('LUDYN 重新開過'));
  passed('closed and opened: the conversation is there, nothing has started; the next sentence goes on with it');

  // 6. Her name.
  // Said by what she is on the rail only (the sticker look, 2026-12-19); everywhere else by her name.
  const words = await win.evaluate(() => [...document.body.querySelectorAll('.masthead, .shell__body > :not(.rail)')].map((part) => part.innerText).join('\n'));
  assert.ok(words.includes('霧莉'), 'her name is on screen');
  assert.ok(!/助理|Assistant/.test(words.replaceAll('常駐助理', '').replaceAll('也可以請助理記下來', '')), 'not called 助理');
  await $('outside-settings').click();
  await $('outside-settings-page').waitFor();
  await shot('10-settings');
  const roles = await $('outside-role').locator('option').evaluateAll((all) => all.map((one) => [one.value, one.textContent]));
  const tester = roles.find(([value]) => value === 'tester');
  await $('outside-role').selectOption('tester');
  const name = /^(.+?)（/.exec(tester[1])?.[1] ?? tester[1];
  await until(async () => (await $('outside-name').innerText()) === name, 'the other name');
  // The rail keeps what she is; her new name is the tooltip (the sticker look, 2026-12-19).
  assert.equal(await $('open-outside').innerText(), '助理');
  assert.equal(await $('open-outside').getAttribute('title'), name);
  await shot('11-renamed');
  await $('outside-clear').click();
  await $('outside-clear-yes').click();
  await $('outside-settings').click();
  await $('outside-hello').waitFor({ timeout: 10_000 });
  passed(`her name, never 助理; another role, and the rail and the title say ${name}; 清掉這段對話 asks first, then it is gone`);
} catch (error) {
  exitCode = 1;
  console.error(error);
  await shot('zz-failure').catch(() => undefined);
} finally {
  await app?.close().catch(() => undefined);
  rmSync(hers, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
}
console.log(exitCode === 0 ? `\n${step} checks passed. Pictures: ${shotsDir}` : `\n${step} checks passed before the failure (${shotsDir}).\nFAILED`);
process.exit(exitCode);
