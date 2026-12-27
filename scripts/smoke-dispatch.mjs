// Work handed out by role 自動派工 in the real window: a big card goes to the producer, the plan is looked at once, and its
// parts go out by themselves, each to whoever has the role, once what it waits for was taken in; one that does not pass its
// test goes back; the report comes to the user. The other mode starts without asking. A role nobody has, stop all, and
// LUDYN closed and opened in between.
//
//   node scripts/smoke-dispatch.mjs --shots <folder>
//   node scripts/smoke-dispatch.mjs --demo        stays open with the project for the user to try
//
// The CLIs are stand-ins that LUDYN really starts; what a member hands in is said for it by this script. No model is
// called. The project is a temporary folder.

import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import os from 'node:os';
import path from 'node:path';
import { parseArgs } from 'node:util';
import { makePicture } from '../tests/fixtures/picture.mjs';
import { electron } from './lib/electron.mjs';

const root = path.resolve(import.meta.dirname, '..');
const { values: options } = parseArgs({ options: { shots: { type: 'string' }, demo: { type: 'boolean' } } });
const shotsDir = path.resolve(root, options.shots ?? path.join(os.tmpdir(), 'ludyn-dispatch-screens'));
mkdirSync(shotsDir, { recursive: true });
rmSync(path.join(shotsDir, 'zz-failure.png'), { force: true });
const work = mkdtempSync(path.join(os.tmpdir(), 'ludyn-dispatch-smoke-'));
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
let step = 0;
const passed = (text) => console.log(`  ok ${String(++step).padStart(2)}  ${text}`);

const folder = path.join(work, '城堡遊戲');
mkdirSync(folder, { recursive: true });
makePicture(folder, 'proof.png');
const profile = path.join(work, 'profile');
mkdirSync(profile);
const bin = path.join(work, 'bin');
mkdirSync(bin);
// While this file is there, the stand-in asks something when it starts, as Claude Code does about a folder.
const asksFirst = path.join(work, 'asks-first');
writeFileSync(path.join(bin, 'claude.cmd'), ['@echo off', 'set "FAKECLI_PERSONA=claude"', `set "FAKECLI_HANG_IF=${asksFirst}"`, `"${process.execPath}" "${path.join(root, 'tests', 'fixtures', 'fake-cli.mjs')}" %*`, ''].join('\r\n'));
writeFileSync(path.join(profile, 'settings.jsonc'), JSON.stringify({ 'language.interface': 'zh-TW', 'appearance.splash': false, 'cli.claudeCodePath': path.join(bin, 'claude.cmd') }, null, 2));

let app;
let page;
let access;
let projectId;
async function api(method, route, body) {
  const response = await fetch(access.baseUrl + route, { method, headers: { Authorization: `Bearer ${access.token}`, ...(body === undefined ? {} : { 'Content-Type': 'application/json' }) }, body: body === undefined ? undefined : JSON.stringify(body) });
  const text = await response.text();
  if (!response.ok) throw new Error(`${method} ${route} -> ${response.status} ${text}`);
  return text ? JSON.parse(text) : undefined;
}
const $ = (testId, within = page) => within.locator(`[data-testid="${testId}"]`);
const until = async (read, what, ms = 10_000) => {
  const end = Date.now() + ms;
  for (;;) {
    const got = await read();
    if (got) return got;
    if (Date.now() > end) throw new Error(`timed out: ${what}\n${await shape().catch(() => '')}`);
    await sleep(80);
  }
};
const size = async (width, height) => {
  await app.evaluate(({ BrowserWindow }, [w, h]) => BrowserWindow.getAllWindows()[0].setContentSize(w, h), [width, height]);
  await sleep(500);
};
const shot = async (name) => {
  await sleep(250);
  await page.screenshot({ path: path.join(shotsDir, `${name}.png`) });
};
const live = () => page.locator('[data-testid="connection"][data-state="live"][data-ready="true"]').waitFor({ timeout: 20_000 });
const dismissNotice = async () => {
  if ((await $('notice').count()) > 0) await $('notice').locator('.button--quiet').click();
};
async function start() {
  const env = { ...process.env, LOCALAPPDATA: path.join(work, 'localappdata') };
  delete env.ELECTRON_RENDERER_URL;
  app = await electron.launch({ executablePath: createRequire(import.meta.url)('electron'), args: [root, `--profile=${profile}`], env, timeout: 60_000 });
  page = await app.firstWindow({ timeout: 30_000 });
  await live();
  await page.evaluate(() => document.fonts.ready);
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setPosition(20, 10));
  await size(1366, 768);
  access = await page.evaluate(() => window.ludynShell.getApiAccess());
  await sleep(300);
  await dismissNotice();
}
const toBoard = async () => {
  if ((await $('desk-close').count()) > 0) await $('desk-close').click();
  await $('open-crew').click();
  await $('open-progress').click();
  await $('progress-tab-work').click();
  await page.locator('[data-testid="progress-page"][data-tab="work"][data-ready="true"]').waitFor({ timeout: 15_000 });
};

const quoted = (title) => `[data-testid="work-card"]:has([data-testid="work-open"]:text-is("${title}"))`;
const card = (title) => page.locator(quoted(title)).first();
const shape = () => page.locator('[data-testid="progress-page"]').innerText();
const board = () => api('GET', `/projects/${projectId}/work-list`);
const runOf = async (title) => {
  const list = await board();
  const { id } = list.records.find((one) => one.title === title);
  return list.runs.find((one) => one.workId === id);
};
/** Every part of a run by its title, with how it stands. */
const states = async (title) => {
  const list = await board();
  const run = await runOf(title);
  return Object.fromEntries(run.items.map((item) => [list.records.find((one) => one.id === item.workId)?.title, item.state]));
};
const stands = (title, part, state) => until(async () => (await states(title))[part] === state, `${part}: ${state}`, 20_000);
const openCard = async (title) => {
  // Read in one go: the one that is open may close by itself (its card was just left out).
  if ((await page.locator(`[data-testid="work-detail"][aria-label="${title}"]`).count()) > 0) return;
  await $('work-open', card(title)).click();
  await page.locator(`[data-testid="work-detail"][aria-label="${title}"]`).waitFor();
};
const detail = async (testId) => {
  await $(testId, $('work-detail')).scrollIntoViewIfNeeded();
};
const member = {};
/** A member hands in what it has in hand, once it has read it. */
const turnIn = async (title, note) => {
  const quest = await until(async () => (await api('GET', `/quests?projectId=${projectId}`)).items.find((one) => one.title === title && !one.droppedAt && !one.upNext && one.holderMemberId), `${title} reached its member`, 30_000);
  const done = await api('POST', `/members/${quest.holderMemberId}/tools/hand_over`, { quest_id: quest.id, kind: 'done', note, files: ['proof.png'] });
  return done.result.result;
};
const testResult = async (result, note) => (await api('POST', `/members/${member['千螢']}/tools/test_result`, { result, note })).result.result;
const PARTS = [
  { title: '寫商店規則', role: 'designer', accept: '寫明每樣道具多少錢、買了會怎樣。' },
  { title: '做商店', role: 'engineer', accept: '按 E 開商店，買了會扣錢、東西會進背包。', folders: ['src/shop'], waits_for: [1] },
  { title: '試玩整段', role: 'tester', accept: '從撿到錢到買到一把劍，全程走得完。', waits_for: [2] },
];
const plan = async (title, parts) => {
  const list = await board();
  const said = await api('POST', `/members/${member['朔真']}/tools/work_propose`, { work_id: list.records.find((one) => one.title === title).id, parts });
  assert.equal(said.result?.proposed, parts.length, JSON.stringify(said));
};
const newBig = async (title, about) => {
  await api('POST', `/projects/${projectId}/work-items`, { titles: [title], about });
  await card(title).waitFor();
};

let exitCode = 0;
try {
  await start();
  projectId = (await api('POST', '/projects', { folderPath: folder })).id;
  await api('PATCH', `/projects/${projectId}`, { name: '城堡遊戲', isOpen: true });
  await api('PATCH', '/workspace', { activeProjectId: projectId });
  for (const [name, roleId] of [['朔真', 'producer'], ['祈澄', 'designer'], ['栩行', 'engineer'], ['千螢', 'tester']]) member[name] = (await api('POST', `/projects/${projectId}/members`, { roleId, cli: 'claude-code', name })).id;
  await page.reload();
  await live();
  await dismissNotice();
  await toBoard();

  // ---- A: looked at once ----
  await newBig('做一間商店', '玩家撿到的錢可以買道具。');
  await openCard('做一間商店');
  await detail('work-run-begin');
  await shot('a1-give-it-to-the-producer');
  await $('work-run-begin').click();
  await $('work-proposal-wait').waitFor();
  assert.equal((await runOf('做一間商店')).state, 'planning');
  await plan('做一間商店', PARTS);
  await $('work-run-plan').waitFor();
  assert.equal(await $('work-run-part').count(), 3);
  assert.equal((await board()).records.length, 1, 'nothing is on the board before the yes');
  await until(async () => /計畫等你看/.test(await card('做一間商店').innerText()), 'said on the card');
  await dismissNotice();
  await detail('work-run-plan');
  await shot('a2-the-plan');
  // The yes covers the file changes in the folders the plan names; the tick is on, and says what still asks.
  assert.equal(await $('work-run-edits').isChecked(), true);
  assert.equal(await $('work-run-edits-whole').count(), 0, 'no part of it changes the whole project');
  await detail('work-run-yes');
  await shot('a3-the-yes');
  passed('a big card goes to the producer; the plan has a role, an acceptance and the order of each part, and nothing starts yet');

  await $('work-run-yes').click();
  await stands('做一間商店', '寫商店規則', 'handed');
  assert.deepEqual(await states('做一間商店'), { 寫商店規則: 'handed', 做商店: 'waiting', 試玩整段: 'waiting' });
  await detail('work-run');
  await shot('a4-running');
  assert.equal(await turnIn('寫商店規則', '一把劍 50 元，藥水 10 元。'), 'delivered');
  await stands('做一間商店', '做商店', 'handed');
  assert.equal((await runOf('做一間商店')).editsAllowed, true);
  await until(async () => (await api('GET', `/quests?projectId=${projectId}`)).items.find((one) => one.title === '做商店')?.upNext === false, 'the part reached the engineer', 30_000);
  const rulings = async () => (await api('GET', `/members/${member['栩行']}/sheet`)).items.flatMap((turn) => turn.items).filter((one) => one.kind === 'permission');
  await api('POST', `/members/${member['栩行']}/messages`, { text: 'permission-edit src/shop/buy.js' });
  const covered = await until(async () => (await rulings()).find((one) => one.allowedByPlan), 'the change the plan covers', 30_000);
  assert.deepEqual([covered.state, covered.allowedByPlan.title], ['answered', '做一間商店']);
  const engineer = async () => (await api('GET', `/projects/${projectId}/members`)).items.find((one) => one.id === member['栩行']);
  await until(async () => (await engineer()).now.turn === null, 'the engineer\'s turn is over', 20_000);
  await api('POST', `/members/${member['栩行']}/messages`, { text: 'permission-edit src/other.js' });
  const asked = await until(async () => (await rulings()).find((one) => one.state === 'waiting'), 'the change outside it waits for the user', 30_000);
  await $('open-crew').first().click();
  await page.locator('[data-testid="member-select"]').filter({ hasText: '栩行' }).first().click();
  await page.locator('[data-testid="ruling-strip"]', { hasText: 'LUDYN 依你同意的計畫准了（做一間商店）' }).first().waitFor();
  await shot('a4b-allowed-by-the-plan');
  await api('POST', `/sheet-items/${asked.id}/answer`, { behavior: 'deny' });
  await api('POST', `/sheet-items/${asked.id}/send-now`);
  await until(async () => (await engineer()).now.turn === null, 'the engineer\'s turn is over again', 20_000);
  await toBoard();
  passed('ticked at the yes: a change in the plan\'s folder goes through at once and is written on the worksheet; one outside it still asks');
  assert.equal(await turnIn('做商店', '按 E 會開商店。'), 'delivered');
  await stands('做一間商店', '驗收：做商店', 'handed');
  passed('one yes: the design goes out, and once it is taken in the engineering goes by itself; then the tester gets it');
  await openCard('做一間商店');
  await shot('a5-being-tested');
  await until(async () => (await api('GET', `/quests?projectId=${projectId}`)).items.find((one) => one.title === '驗收：做商店')?.upNext === false, 'the check reached the tester', 30_000);
  assert.equal(await testResult('failed', '1. 撿 50 元 2. 按 E 買劍。預期：錢變 0。實際：錢還是 50。'), 'sent_back');
  await stands('做一間商店', '做商店', 'handed');
  assert.equal((await runOf('做一間商店')).items.find((one) => one.returns === 1) !== undefined, true);
  await $('work-kid').filter({ hasText: '做商店' }).first().locator('.work__title').click();
  await page.locator('[data-testid="work-run-item"] [data-did="returned"]').waitFor();
  await detail('work-run-item');
  await shot('a6-sent-back-with-why');
  passed('a check that fails sends it back to the engineer, with what the tester wrote; the card says when, to whom and why');

  assert.equal(await turnIn('做商店', '買了會扣錢。'), 'delivered');
  await stands('做一間商店', '驗收：做商店', 'handed');
  await until(async () => (await api('GET', `/quests?projectId=${projectId}`)).items.find((one) => one.title === '驗收：做商店')?.upNext === false, 'the check reached the tester again', 30_000);
  assert.equal(await testResult('passed', '照步驟買了三次，錢都對。'), 'taken_in');
  assert.equal(await turnIn('試玩整段', '從頭走到買劍，沒有卡住。'), 'delivered');
  assert.equal(await turnIn('總結：做一間商店', '商店做好了，退回過一次。'), 'on_boss_desk');
  await until(async () => (await runOf('做一間商店')).state === 'toCheck', 'the report is in');
  await $('work-detail-close').click();
  await openCard('做一間商店');
  await page.locator('[data-testid="work-run-log"] summary').click();
  await detail('work-run');
  await shot('a7-the-report-is-yours');
  const report = (await board()).records.find((one) => one.title === '總結：做一間商店');
  await $('work-run-report').click();
  await $('desk-close').waitFor();
  await shot('a8-the-report-on-the-desk');
  // Its trail says LUDYN waived the picture, not the user.
  await $('desk-close').click();
  await $('open-quests').first().click();
  await page.locator('[data-testid="quest-row"]', { hasText: '總結：做一間商店' }).locator('[data-testid="quest-open"]').click();
  const waived = page.locator('[data-testid="quest-detail"] [data-testid="stamp"][data-kind="picture-waived"]');
  await waived.waitFor();
  assert.match((await waived.innerText()).replace(/\s+/g, ' '), /免附圖 LUDYN LUDYN 自動免附圖：總結是文字，沒有圖/);
  await shot('report-waived-by-ludyn');
  await $('open-progress').click();
  await api('POST', `/desk/${report.quest.deskItemId}/accept`, {});
  await until(async () => (await runOf('做一間商店')).state === 'done', 'done');
  await until(async () => (await card('做一間商店').getAttribute('data-column')) === 'done', 'the big card is done');
  passed('it passes the second time, the rest goes on, and the only thing the user takes in is the report');

  // ---- B: straight on, somebody missing, stop all ----
  await api('PATCH', `/settings?scope=project:${projectId}`, { values: { 'dispatch.mode': 'auto' } });
  await newBig('地圖選單', '可以看到每一關過了沒。');
  await openCard('地圖選單');
  await $('work-run-begin').click();
  await $('work-proposal-wait').waitFor();
  await plan('地圖選單', [{ title: '寫地圖規則', role: 'designer', accept: '寫明哪一關接哪一關。' }, { title: '地圖的聲音', role: 'sound-designer', accept: '選一關有聲音。' }, { title: '做地圖選單', role: 'engineer', accept: '選得到每一關。', folders: ['src/map'], waits_for: [1] }]);
  await stands('地圖選單', '寫地圖規則', 'handed');
  await stands('地圖選單', '地圖的聲音', 'noRole');
  assert.equal(await $('work-run-plan').count(), 0, 'nobody was asked');
  await dismissNotice();
  await detail('work-run');
  await shot('b1-straight-on');
  await $('work-kid').filter({ hasText: '地圖的聲音' }).locator('.work__title').click();
  await $('work-run-need').waitFor();
  await detail('work-run-item');
  await shot('b2-nobody-for-it');
  assert.equal(await turnIn('寫地圖規則', '一關接一關。'), 'delivered');
  await stands('地圖選單', '做地圖選單', 'handed');
  passed('the other mode starts without asking; a part nobody can take waits for the user, and the others go on');

  await $('work-run-leave-out').click();
  await $('work-run-leave-ask-yes').click();
  await until(async () => (await states('地圖選單'))['地圖的聲音'] === undefined, 'left out');
  await api('PUT', '/hold-all', { on: true });
  await openCard('地圖選單');
  await $('work-run-paused').waitFor();
  assert.equal(await turnIn('做地圖選單', '做好了').catch(() => 'held'), 'delivered');
  await sleep(6000);
  assert.equal((await states('地圖選單'))['驗收：做地圖選單'], 'waiting');
  await api('PUT', '/hold-all', { on: false });
  await sleep(6000);
  assert.equal((await states('地圖選單'))['驗收：做地圖選單'], 'waiting', 'letting go does not start it again');
  await shot('b3-stop-all');
  passed('stop all: nothing more is handed out, also after it is let go, until the user goes on');

  await app.close();
  await start();
  await toBoard();
  await openCard('地圖選單');
  assert.equal((await states('地圖選單'))['驗收：做地圖選單'], 'waiting');
  await $('work-run-go-on').click();
  await stands('地圖選單', '驗收：做地圖選單', 'handed');
  passed('closed and opened: nothing starts by itself; 繼續 goes on from there');

  // ---- a quest called off and a new one, while the CLI asks something at its start ----
  const late = (await api('POST', `/projects/${projectId}/members`, { roleId: 'assistant', cli: 'claude-code', name: '晚到' })).id;
  await $('open-crew').click();
  await $('member-select').filter({ hasText: '晚到' }).first().click();
  await sleep(600);
  const terminal = async () => {
    if (!(await page.locator('.xterm').first().isVisible().catch(() => false))) await $('terminal-drawer-toggle').first().click();
    return (await page.locator('.xterm-accessibility-tree, .xterm-rows').first().innerText()).replaceAll('\u00a0', ' ');
  };
  const earlier = await api('POST', `/members/${late}/sessions`, { mode: 'fresh' });
  const old = (await api('POST', `/members/${late}/quests`, { title: '畫舊封面', text: '先做這件' })).id;
  await until(async () => /echo:[^]*畫舊封面/.test(await terminal()), 'the first quest went in', 20_000);
  await api('DELETE', `/sessions/${earlier.id}`);
  await until(async () => !(await api('GET', `/members/${late}`)).now.running, 'ended', 15_000);
  writeFileSync(asksFirst, '');
  await api('POST', `/members/${late}/sessions`, { mode: 'fresh' });
  await until(async () => (await terminal()).includes('Do you trust'), 'the question at the start', 15_000);
  rmSync(asksFirst);
  await api('POST', `/quests/${old}/drop`, {});
  await api('POST', `/members/${late}/quests`, { title: '畫新封面', text: '改做這件' });
  await sleep(4000);
  assert.ok(!/answered:|封面/.test(await terminal()), `nothing is typed into the question:\n${await terminal()}`);
  await shot('b4-question-left-alone');
  await page.locator('.xterm-helper-textarea').first().focus();
  await page.keyboard.type('yes');
  await page.keyboard.press('Enter');
  await until(async () => ((await terminal()).match(/echo:/g) ?? []).length >= 2, 'both went in', 45_000);
  const [offWords, newWords, ...more] = (await terminal()).split('\n').filter((line) => line.startsWith('echo:'));
  assert.ok(more.length === 0 && offWords.includes('畫舊封面') && offWords.includes('不做了') && !offWords.includes('畫新封面') && newWords.includes('畫新封面') && !newWords.includes('畫舊封面'), await terminal());
  await shot('b5-two-messages');
  await toBoard();
  passed('a CLI asking something at its start is left alone; once answered, 「不做了」 and the new quest go in as two messages, in that order');

  await api('PATCH', '/settings', { values: { 'dispatch.mode': 'plan' } });
  await api('PATCH', `/settings?scope=project:${projectId}`, { values: { 'dispatch.mode': null } });
  // ---- the producer stops without a plan; and the notice goes by itself ----
  await newBig('開場動畫', '五秒的開場。');
  await openCard('開場動畫');
  await $('work-run-begin').click();
  const stateLine = () => $('work-run-state').first().innerText();
  await until(async () => (await stateLine()).includes('朔真正在拆'), 'being split');
  // Its turn ends and no plan came: the stand-in is told to end one.
  await until(() => api('POST', `/members/${member['朔真']}/messages`, { text: 'finish', images: [] }).then(() => true, () => false), 'the producer takes a line', 20_000);
  await until(async () => (await stateLine()).includes('朔真停下來了，還沒交出計畫'), 'said on the card', 15_000);
  assert.ok((await $('work-proposal-wait').innerText()).includes('朔真停下來了，還沒交出計畫'), 'and below');
  await shot('b6-stopped-without-a-plan');
  await plan('開場動畫', PARTS);
  await page.locator('[data-testid="notice"]:has-text("「開場動畫」的計畫拆好了，等你看")').waitFor({ timeout: 10_000 });
  await $('work-run-plan').waitFor();
  await $('work-run-no').click();
  await page.locator('[data-testid="notice"]').waitFor({ state: 'detached', timeout: 10_000 });
  passed('a producer that stopped without a plan is said to; the notice about a plan goes once it is dealt with');

  // ---- narrow, dark, English ----
  await newBig('結局', '兩個結局。');
  await openCard('結局');
  await $('work-run-begin').click();
  await $('work-proposal-wait').waitFor();
  await plan('結局', PARTS);
  await $('work-run-plan').waitFor();
  const sideways = () => page.evaluate(() => [document.querySelector('[data-testid="work-detail"]'), document.documentElement].map((one) => one.scrollWidth - one.clientWidth));
  await size(1280, 720);
  await dismissNotice();
  await detail('work-run-plan');
  assert.ok((await sideways()).every((one) => one <= 1), String(await sideways()));
  await shot('c1-plan-1280');
  await api('PATCH', '/settings', { values: { 'appearance.theme': 'dark' } });
  await sleep(400);
  await shot('c2-plan-dark');
  await api('PATCH', '/settings', { values: { 'language.interface': 'en' } });
  await page.locator('[data-testid="work-run-yes"]:text-is("Yes, start")').waitFor();
  assert.ok((await sideways()).every((one) => one <= 1), String(await sideways()));
  await shot('c3-plan-dark-english');
  await api('PATCH', '/settings', { values: { 'language.interface': 'zh-TW', 'appearance.theme': 'light' } });
  // The third waited for the second; with the second left out it waits for the first.
  await $('work-run-drop-part').nth(1).click();
  await $('work-run-down').first().click();
  await until(async () => JSON.stringify((await board()).proposals[0].parts.map((one) => [one.title, one.waits])) === JSON.stringify([['試玩整段', ['p1']], ['寫商店規則', []]]), 'the changes are kept');
  await $('work-run-no').click();
  await until(async () => (await runOf('結局')).state === 'stopped', 'put away');
  passed('1280 wide, dark and English hold; parts can be left out and moved, and a plan put away starts nothing');

  if (options.demo) {
    console.log('\nLUDYN stays open with this project. Close its window when done.');
    await new Promise((resolve) => app.process().once('exit', resolve));
  }
} catch (error) {
  exitCode = 1;
  console.error(error);
  await page?.screenshot({ path: path.join(shotsDir, 'zz-failure.png') }).catch(() => undefined);
} finally {
  await app?.close().catch(() => undefined);
}
console.log(exitCode === 0 ? `\nAll ${step} steps passed. Screens in ${shotsDir}` : '\nFAILED');
process.exit(exitCode);
