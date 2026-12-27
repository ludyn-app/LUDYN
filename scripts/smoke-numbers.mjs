// Number simulation in the window: the user's goal, a member's proposal with its runs and assumptions on the desk, one
// number changed and played again, the play time typed in, and all of it still there after LUDYN starts again.
//
//   node scripts/smoke-numbers.mjs --shots <folder>
//
// Needs a compiled app (npm run compile). The CLIs are stand-ins and no member is started: the balancer's tools are
// called by hand as that member, the same code a CLI reaches. The simulations are really played, in the sealed room.
// The pictures 1366, 860 and grayscale are for a person to look at.

import assert from 'node:assert/strict';
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import os from 'node:os';
import path from 'node:path';
import { parseArgs } from 'node:util';
import { electron } from './lib/electron.mjs';
import { pressDesk } from './lib/new-look.mjs';

const root = path.resolve(import.meta.dirname, '..');
const { values: options } = parseArgs({ options: { shots: { type: 'string' } } });
const shotsDir = path.resolve(root, options.shots ?? path.join(os.tmpdir(), 'ludyn-numbers'));
mkdirSync(shotsDir, { recursive: true });
rmSync(path.join(shotsDir, 'zz-failure.png'), { force: true });
const work = mkdtempSync(path.join(os.tmpdir(), 'ludyn-numbers-'));
let step = 0;
const passed = (text) => console.log(`  ok ${String(++step).padStart(2)}  ${text}`);

const project = path.join(work, '星塵小鎮');
mkdirSync(path.join(project, 'sim'), { recursive: true });
const simFile = path.join(project, 'sim', 'level-1.js');
copyFileSync(path.join(root, 'tests', 'fixtures', 'simulation', 'level-1.js'), simFile);
const simText = readFileSync(simFile, 'utf8');
const profile = path.join(work, 'profile');
mkdirSync(profile, { recursive: true });
const fakeCli = path.join(root, 'tests', 'fixtures', 'fake-cli.mjs');
const bin = path.join(work, 'bin');
mkdirSync(bin);
for (const name of ['claude', 'codex', 'agy']) writeFileSync(path.join(bin, `${name}.cmd`), ['@echo off', `set "FAKECLI_PERSONA=${name}"`, `"${process.execPath}" "${fakeCli}" %*`, ''].join('\r\n'));
writeFileSync(path.join(profile, 'settings.jsonc'), JSON.stringify({ 'cli.claudeCodePath': path.join(bin, 'claude.cmd'), 'cli.codexPath': path.join(bin, 'codex.cmd'), 'cli.antigravityPath': path.join(bin, 'agy.cmd') }, null, 2));

let app;
let win;
let access;
async function api(method, route, body) {
  const response = await fetch(access.baseUrl + route, { method, headers: { Authorization: `Bearer ${access.token}`, ...(body === undefined ? {} : { 'Content-Type': 'application/json' }) }, body: body === undefined ? undefined : JSON.stringify(body) });
  const text = await response.text();
  const read = text ? JSON.parse(text) : undefined;
  assert.ok(response.status < 300, `${method} ${route} -> ${response.status} ${text.slice(0, 400)}`);
  return read;
}
const $ = (testId) => win.locator(`[data-testid="${testId}"]`);
const size = async (width, height) => {
  await app.evaluate(({ BrowserWindow }, [w, h]) => BrowserWindow.getAllWindows().find((one) => one.isVisible()).setContentSize(w, h), [width, height]);
  await win.waitForFunction(([w, h]) => innerWidth === w && innerHeight === h, [width, height], { timeout: 10_000 });
};
const shot = (name) => win.screenshot({ path: path.join(shotsDir, `${name}.png`) });
const shows = (locator, text) => locator.filter({ hasText: text }).first().waitFor({ timeout: 20_000 });

async function start() {
  const env = { ...process.env, LOCALAPPDATA: path.join(work, 'localappdata') };
  for (const name of Object.keys(env)) if (name.toUpperCase() === 'PATH') env.PATH = `${bin};${env[name]}`;
  for (const name of Object.keys(env)) if (name.toUpperCase() === 'PATH' && name !== 'PATH') delete env[name];
  delete env.ELECTRON_RENDERER_URL;
  app = await electron.launch({ executablePath: createRequire(import.meta.url)('electron'), args: [root, `--profile=${profile}`], env, timeout: 60_000 });
  win = await app.firstWindow({ timeout: 30_000 });
  await live();
  access = await win.evaluate(() => window.ludynShell.getApiAccess());
  await size(1366, 768);
}
async function live() {
  await win.locator('[data-testid="connection"][data-state="live"][data-ready="true"]').waitFor({ timeout: 20_000 });
  await win.evaluate(() => document.fonts.ready);
  if ((await $('notice').count()) > 0) await $('notice').locator('.button--quiet').click();
}
const openDesk = async () => {
  if ((await $('desk-panel').count()) === 0) await pressDesk(win);
};
async function openNumbers() {
  await $('open-planning').click();
  await $('planning-tab-numbers').click();
}
/** Nothing sticks out sideways, and no two texts of the ruler lie over each other. */
async function fits(where) {
  const read = await win.evaluate(() => {
    const page = document.querySelector('[data-testid="numbers-page"]');
    const texts = [...document.querySelectorAll('[data-testid="number-ruler"] text')].map((one) => ({ text: one.textContent, box: one.getBoundingClientRect() }));
    const svg = document.querySelector('[data-testid="number-ruler"]').getBoundingClientRect();
    const over = [];
    texts.forEach((a, index) => {
      for (const b of texts.slice(index + 1)) if (a.box.left < b.box.right - 1 && b.box.left < a.box.right - 1 && a.box.top < b.box.bottom - 2 && b.box.top < a.box.bottom - 2) over.push(`${a.text} / ${b.text}`);
    });
    return { window: document.documentElement.scrollWidth > innerWidth, page: page.scrollWidth > page.clientWidth + 1, cut: texts.filter((one) => one.box.right > svg.right + 1 || one.box.left < svg.left - 1).map((one) => one.text), over };
  });
  assert.deepEqual(read, { window: false, page: false, cut: [], over: [] }, where);
}

let exitCode = 0;
try {
  await start();
  const projectId = (await api('POST', '/projects', { folderPath: project })).id;
  await api('PATCH', `/projects/${projectId}`, { isOpen: true });
  await api('PATCH', '/workspace', { activeProjectId: projectId });
  const balancer = (await api('POST', `/projects/${projectId}/members`, { roleId: 'balancer', cli: 'claude-code', name: '秤月' })).id;
  const tool = async (name, body) => (await api('POST', `/members/${balancer}/tools/${name}`, body)).result;
  await win.reload();
  await live();

  // 1. The tab right after the doc; no goal yet: one card. 5 minutes: 4 to 6 filled in by itself.
  await openNumbers();
  await $('numbers-empty').waitFor({ timeout: 10_000 });
  assert.deepEqual((await win.locator('[data-testid="planning-head"] [role="tab"]').allInnerTexts()).slice(0, 2).map((one) => one.trim()), ['企劃書', '數值']);
  assert.equal(await $('goal-add').count(), 1);
  await shot('01-no-goal');
  await $('goal-add').click();
  await $('goal-title').fill('第一關通關時間');
  await $('goal-value').fill('5');
  assert.deepEqual([await $('goal-low').inputValue(), await $('goal-high').inputValue(), await $('goal-unit').inputValue()], ['4', '6', '分鐘']);
  await shot('02-goal-form');
  await $('goal-save').click();
  await $('goal-detail').waitFor({ timeout: 10_000 });
  assert.equal(await $('goal-text').innerText(), '目標 5（4 到 6） 分鐘');
  assert.equal(await $('goal-add').count(), 1, 'one main button, in the title row');
  passed('數值: the empty card; a goal of 5 minutes, 4 to 6 filled in by itself');

  // 2, 3. The balancer plays it in the sealed room, then again with 72 hit points.
  const quest = (await api('POST', `/members/${balancer}/quests`, { title: '第一關的數值', text: '讓第一關大約 5 分鐘。' })).id;
  const seen = await tool('quest_read', { quest_id: quest });
  const goalId = seen.goals[0].id;
  const first = await tool('run_simulation', { script: 'sim/level-1.js', seed: 20261219, goals: { minutes: goalId } });
  assert.equal(first.outputs[0].median, 4.51, JSON.stringify(first.outputs));
  const second = await tool('run_simulation', { base: first.run, change: { enemyHp: 72 } });
  assert.equal(second.outputs[0].median, 4.86, JSON.stringify(second.outputs));
  passed('run_simulation as the balancer, really played: 4.51, then 4.86 with 小怪血量 72');

  // 4, 5. Handed in with the run and the picture LUDYN drew: the desk shows the result, what changed, the assumptions.
  const picture = path.join(project, 'numbers.png');
  copyFileSync(second.chart, picture);
  copyFileSync(second.chart, path.join(shotsDir, '03-turn-in-picture.png'));
  const handed = await tool('hand_over', { quest_id: quest, kind: 'done', note: '小怪血量改成 72，第一關大約 4.9 分鐘。', learned: '沒有', files: ['numbers.png'], simulations: [second.run] });
  assert.deepEqual(handed.simulations, [second.run], JSON.stringify(handed));
  await openDesk();
  const block = $('quest-simulation');
  await block.waitFor({ timeout: 20_000 });
  const said = await block.innerText();
  for (const part of ['第一關通關時間', '4.86 分鐘', '目標 5（4 到 6）', '✓ 在範圍內', '依照這些假設，', '小怪血量 60 → 72', '4.51 → 4.86', '假設（5）', '命中率 0.7', '新手的手感，還沒量過']) assert.ok(said.includes(part), `the desk says ${part}: ${said}`);
  await block.scrollIntoViewIfNeeded();
  await shot('04-desk');
  await $('quest-simulation-all').click();
  assert.equal(await $('quest-simulation-assumptions').locator('li').count(), 5);
  passed('the desk: 4.86 against the goal, ✓ 在範圍內, what changed and from what, the five assumptions');

  await $('quest-simulation-open').click();
  await $('run-view').waitFor({ timeout: 20_000 });
  await shows($('run-result'), '4.86');
  assert.match(await $('run-changed').innerText(), /小怪血量 60 → 72/);
  assert.match(await $('run-compare').innerText(), /4\.51 分鐘\s+4\.86 分鐘/);
  await fits('1366, before and now');
  await shot('05-before-and-now');
  passed('看細節: 企劃室 at that goal and run; 4.51 and 4.86 side by side');

  // 6. The user's own try: 84. The file stays as it was; checking a run by rerunning gives the same.
  await $('trial-enemyHp').fill('84');
  await $('trial-run').click();
  await shows($('run-result'), '5.26');
  assert.match(await $('run-changed').innerText(), /小怪血量 72 → 84/);
  assert.ok((await win.locator('[data-testid="run-pick"]').allInnerTexts()).some((one) => one.includes('你試的') && one.includes('5.26')));
  assert.equal(readFileSync(simFile, 'utf8'), simText, 'the simulation file is untouched');
  assert.match(await $('run-assign').innerText(), /交給秤月改/);
  await shot('06-own-try');
  await $('run-recheck').click();
  await shows($('numbers-said'), '完全相同');
  passed('84 typed and 重跑: 5.26, 你試的, the file untouched; 重跑核對: exactly the same');

  // 7. Taken in, then played: 6:30.
  const item = (await api('GET', '/desk')).items.find((one) => one.questId === quest && one.kind === 'turned-in');
  await api('POST', `/desk/${item.id}/accept`, {});
  await win.waitForFunction(() => !document.querySelector('[data-testid="goal-estimate"]').textContent.includes('還沒收下'), undefined, { timeout: 20_000 });
  await $('goal-actual-value').fill('6:30');
  await $('goal-actual-how').fill('我自己玩一次');
  await $('goal-actual-add').click();
  await $('goal-actual').waitFor({ timeout: 20_000 });
  const actual = await $('goal-actual').innerText();
  for (const part of ['6.5 分鐘', '對預估 +34%', '對目標 +30%', '↑ 偏高', '比模擬的大多數都久']) assert.ok(actual.includes(part), `the actual says ${part}: ${actual}`);
  await win.locator(`[data-testid="run-pick"][data-run="${second.run}"]`).click();
  await shows($('run-result'), '4.86');
  await fits('1366, all four rows');
  await shot('07-played');
  await win.evaluate(() => (document.documentElement.style.filter = 'grayscale(1)'));
  await $('number-ruler').screenshot({ path: path.join(shotsDir, '08-ruler-gray.png') });
  await win.evaluate(() => (document.documentElement.style.filter = ''));
  await size(860, 540);
  await fits('860');
  await shot('09-played-860');
  await size(1366, 768);
  await openDesk();
  await win.getByText('記成心得？').first().waitFor({ timeout: 20_000 });
  passed('6:30 typed: 6.5 分鐘, +34% against the estimate, +30% against the goal ↑ 偏高; the desk asks 記成心得？; 1366 and 860 fit');

  // 15. The goal changed to 7, 6 to 8: judged low at once, the share only after running again.
  await $('desk-close').click();
  await $('open-planning').click();
  await $('goal-more').click();
  await $('goal-edit').click();
  await $('goal-value').fill('7');
  await $('goal-low').fill('6');
  await $('goal-high').fill('8');
  await $('goal-save').click();
  await shows($('run-verdict'), '↓ 偏低');
  assert.match(await $('run-share').innerText(), /^目標改過，重跑才算得出來/);
  passed('the goal changed to 6 to 8: ↓ 偏低 at once, and 重跑才算得出 in place of the old share');

  // Step 4: the goal hung on a chapter is under that chapter's title in the doc, and leads back to its numbers.
  const doc = await api('POST', `/projects/${projectId}/design-doc`, { title: '星塵小鎮', targetPlayTime: '一輪 20 分鐘，全破約 6 小時', chapters: [{ title: '關卡', numbers: true }] });
  await api('PATCH', `/number-goals/${goalId}`, { chapterId: doc.chapters[0].chapterId });
  // Made over the API, not by the page's own button: the page reads it when it is opened again.
  await $('open-crew').click();
  await $('open-planning').click();
  await $('planning-tab-doc').click();
  await $('chapter-goal').waitFor({ timeout: 20_000 });
  assert.equal((await $('chapter-goal').innerText()).trim(), '第一關通關時間 7（6 到 8） 分鐘');
  await shot('10-chapter-goal');
  await $('chapter-goal').click();
  await $('goal-detail').waitFor({ timeout: 20_000 });
  assert.match(await $('numbers-target').innerText(), /一輪 20 分鐘，全破約 6 小時/);
  assert.match(await $('goal-chapter').innerText(), /關卡/);
  passed('the chapter names its goal and leads to its numbers; the doc\'s target play time stands on top as it was written');

  // A goal deleted comes back with 復原.
  await $('goal-more').click();
  await $('goal-remove').click();
  await $('numbers-empty').waitFor({ timeout: 10_000 });
  await $('goal-undo').click();
  await $('goal-detail').waitFor({ timeout: 10_000 });
  passed('刪除目標 and 復原');

  // 11. A turn-in without one: taken, said on the desk; 請他補 only fills the reason in.
  const bare = (await api('POST', `/members/${balancer}/quests`, { title: '第二關的數值', text: '第二關。' })).id;
  const taken = await tool('hand_over', { quest_id: bare, kind: 'done', note: '第二關先這樣。', learned: '沒有', files: ['numbers.png'] });
  assert.ok(taken.simulation_reminder, JSON.stringify(taken));
  await openDesk();
  await $('quest-no-simulation').waitFor({ timeout: 20_000 });
  await $('quest-ask-simulation').click();
  assert.equal(await $('desk-item-input').first().inputValue(), '請附上可以重跑的模擬和假設清單');
  assert.ok((await api('GET', '/desk')).items.some((one) => one.questId === bare), 'nothing was sent back by 請他補');
  await shot('11-no-simulation');
  passed('a turn-in without a simulation is taken; 這件沒有附模擬, and 請他補 fills the reason in without sending');

  // 8. Started again: the same numbers.
  await app.close();
  await start();
  await openNumbers();
  await $('goal-actual').waitFor({ timeout: 20_000 });
  assert.match(await $('goal-actual').innerText(), /6\.5 分鐘/);
  assert.match(await $('goal-estimate').innerText(), /4\.86 分鐘/);
  const kept = (await win.locator('[data-testid="run-pick"]').allInnerTexts()).join(' ');
  for (const number of ['4.51', '4.86', '5.26']) assert.ok(kept.includes(number), `${number} is kept: ${kept}`);
  passed('LUDYN closed and started again: the goal, the runs, the estimate and the play time are all there');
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
console.log(exitCode === 0 ? `numbers: ${step} steps ok; pictures in ${shotsDir}` : 'numbers: FAILED');
process.exit(exitCode);
