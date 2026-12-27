// Checks "Suggested: …" and "Check first" in the dialogs that open a quest, in the window with stand-in CLIs.
//
//   node scripts/smoke-assign-advice.mjs                  the compiled app in dist
//   node scripts/smoke-assign-advice.mjs --shots <folder>

import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import os from 'node:os';
import path from 'node:path';
import { parseArgs } from 'node:util';
import { electron } from './lib/electron.mjs';
import { backToFirstScreen } from './lib/first-screen.mjs';

const root = path.resolve(import.meta.dirname, '..');
const { values: options } = parseArgs({ options: { exe: { type: 'string' }, shots: { type: 'string' } } });
const shotsDir = path.resolve(root, options.shots ?? path.join(os.tmpdir(), 'ludyn-assign-advice-shots'));
mkdirSync(shotsDir, { recursive: true });
const workDir = mkdtempSync(path.join(os.tmpdir(), 'advice-smoke-'));
const profile = path.join(workDir, 'profile');
const projectDir = path.join(workDir, 'castle-game');
mkdirSync(projectDir, { recursive: true });
mkdirSync(profile, { recursive: true });
const bin = path.join(workDir, 'bin');
mkdirSync(bin);
writeFileSync(path.join(bin, 'claude.cmd'), ['@echo off', 'set "FAKECLI_PERSONA=claude"', `"${process.execPath}" "${path.join(root, 'tests', 'fixtures', 'fake-cli.mjs')}" %*`, ''].join('\r\n'));
writeFileSync(path.join(profile, 'settings.jsonc'), JSON.stringify({ 'cli.claudeCodePath': path.join(bin, 'claude.cmd') }, null, 2));
const env = { ...process.env };
for (const name of Object.keys(env)) if (name.toUpperCase() === 'PATH') env.PATH = `${bin};${env[name]}`;
for (const name of Object.keys(env)) if (name.toUpperCase() === 'PATH' && name !== 'PATH') delete env[name];
env.LOCALAPPDATA = path.join(workDir, 'localappdata');
mkdirSync(env.LOCALAPPDATA, { recursive: true });
delete env.ELECTRON_RENDERER_URL;
const executablePath = options.exe ? path.resolve(root, options.exe) : createRequire(import.meta.url)('electron');
const args = [...(options.exe ? [] : [root]), `--profile=${profile}`];

let step = 0;
const passed = (condition, text) => console.log(`  ok ${String(++step).padStart(2)}  [${condition}] ${text}`);
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
async function until(read, accept, what, timeoutMs = 15_000) {
  const deadline = Date.now() + timeoutMs;
  let last;
  do {
    last = await read();
    if (accept(last)) return last;
    await sleep(150);
  } while (Date.now() < deadline);
  throw new Error(`Timed out waiting for ${what}. Last: ${JSON.stringify(last)?.slice(0, 400)}`);
}

let app;
let page;
let access;
const $ = (testId) => page.locator(`[data-testid="${testId}"]`);
const shot = (name) => page.screenshot({ path: path.join(shotsDir, `${name}.png`) });
const textOf = async (testId) => (await $(testId).innerText()).replace(/\s+/g, ' ').trim();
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
async function open() {
  app = await electron.launch({ executablePath, args, env });
  page = await app.firstWindow();
  await page.locator('[data-testid="connection"][data-state="live"][data-ready="true"]').waitFor({ timeout: 20_000 });
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setBounds({ x: 20, y: 10, width: 1400, height: 1000 }));
  access = await page.evaluate(() => window.ludynShell.getApiAccess());
}
const quests = async () => (await api('GET', '/quests')).items;
const questCalled = (title) => until(async () => (await quests()).find((one) => one.title === title), Boolean, `the quest "${title}"`);
const assignTo = async (name) => {
  await page.locator('[data-testid="member-select"]', { hasText: name }).click();
  await page.locator('[data-testid="pane"] [data-testid="assign-quest"]').first().click();
  await $('assign-dialog').waitFor();
};
const suggested = (words) => until(() => textOf('advice-line'), (line) => line.includes(words), `the suggestion "${words}"`);
/** New buttons take no click for 0.6 s. */
const settle = () => sleep(700);
const gone = (testId) => $(testId).waitFor({ state: 'detached', timeout: 10_000 });

let exitCode = 0;
try {
  await open();
  await app.evaluate(({ dialog }, chosen) => {
    dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [chosen] });
  }, projectDir);
  await $('add-project').click();
  await backToFirstScreen(page);
  const project = (await api('GET', '/projects')).items[0];
  const hire = (roleId, name) => api('POST', `/projects/${project.id}/members`, { roleId, cli: 'claude-code', name });
  const engineer = await hire('engineer', '栩行');
  const balancer = await hire('balancer', '秤月');
  await page.locator('[data-testid="member-select"]', { hasText: '秤月' }).waitFor();

  console.log('Assign: the suggestion and the one reminder');
  await assignTo('栩行');
  assert.equal(await textOf('advice-line'), '', 'nothing to say yet');
  const sendBefore = await $('assign-send').boundingBox();
  await $('assign-title').fill('算出第一關要玩幾分鐘');
  await suggested('建議交給秤月（數值）：提到「算出」「幾分鐘」。');
  const sendAfter = await $('assign-send').boundingBox();
  assert.ok(Math.abs(sendAfter.y - sendBefore.y) <= 1, `the button did not move (${sendBefore.y} -> ${sendAfter.y})`);
  assert.equal(await page.locator('[data-testid="assign-dialog"] .button--primary').count(), 1, 'one primary button');
  await shot('01-suggested');
  passed('assign-advice 7.1-6', '建議交給秤月（數值）：提到「算出」「幾分鐘」。; the buttons below did not move');

  // A real double click: the second half must not give it away.
  await $('assign-send').dblclick();
  await $('advice-remind').waitFor();
  const words = await textOf('advice-remind');
  assert.match(words, /先看一下：這件看起來是數值的事，提到「算出」「幾分鐘」；栩行是程式。/);
  assert.match(words, /改交給秤月 照樣派給栩行$/);
  assert.equal(await page.evaluate(() => document.activeElement?.getAttribute('data-testid')), 'advice-remind-give');
  assert.equal(await $('assign-send').count(), 0);
  assert.equal(await page.locator('[data-testid="assign-dialog"] .button--primary').count(), 1);
  await $('advice-anyway').click();
  assert.equal(await $('assign-dialog').count(), 1, 'a click within 0.6 s does nothing');
  assert.deepEqual(await quests(), []);
  await shot('02-check-first');
  passed('assign-advice 7.1-7', 'nothing given yet; the reminder says whose work it looks like; the focus is on 改交給秤月; a click at once does nothing');

  await $('assign-title').fill('算出第一關大概要玩幾分鐘');
  await gone('advice-remind');
  await settle(); // the reminder came less than 0.6 s ago: a click would still count as its double click
  await $('assign-send').click();
  await $('advice-remind').waitFor();
  await settle();
  await $('advice-remind-give').click();
  await gone('advice-remind');
  await until(() => $('assign-dialog').getAttribute('aria-label'), (label) => label === '交辦給秤月', 'the dialog to be for 秤月');
  await suggested('適合秤月（數值）');
  assert.equal(await $('assign-title').inputValue(), '算出第一關大概要玩幾分鐘');
  assert.deepEqual(await quests(), [], 'giving it to somebody else does not send it');
  await shot('03-fits');
  await page.keyboard.press('Escape');
  await gone('assign-dialog');
  passed('assign-advice 6', 'changed words put the reminder away; 改交給秤月 changes whom it goes to and sends nothing');

  await assignTo('栩行');
  await $('assign-title').fill('算出第一關要玩幾分鐘');
  await $('assign-text').fill('給我一個數字');
  await $('assign-send').click();
  await $('advice-remind').waitFor();
  await settle();
  await $('advice-anyway').click();
  await gone('assign-dialog');
  const anyway = await questCalled('算出第一關要玩幾分鐘');
  assert.equal(anyway.holderMemberId, engineer.id);
  assert.equal(anyway.about, '給我一個數字\n\n（⟦user⟧看過範圍提醒，確認這件由栩行做。）');
  passed('assign-advice 7.1-8', '照樣派給栩行: it is in his hands, with 看過範圍提醒 at the end');

  const straight = async (title, condition) => {
    await assignTo('栩行');
    await $('assign-title').fill(title);
    await suggested('建議交給秤月');
    await $('assign-send').click();
    await gone('assign-dialog');
    const quest = await questCalled(title);
    assert.equal(quest.about, '（⟦user⟧先前看過範圍提醒，確認這類差事由栩行做，這件也是。）');
    passed(condition, `「${title}」: suggested, not stopped, given`);
  };
  await straight('模擬第二關要玩幾分鐘', 'assign-advice 7.1-9');
  await app.close();
  await open();
  await page.locator('[data-testid="member-select"]', { hasText: '栩行' }).waitFor();
  await straight('模擬第三關要玩幾分鐘', 'assign-advice 7.1-10, after a restart');

  await assignTo('栩行');
  await $('assign-title').fill('弄好它');
  await sleep(900);
  assert.equal(await textOf('advice-line'), '');
  await $('assign-send').click();
  await gone('assign-dialog');
  assert.equal((await questCalled('弄好它')).about, '');
  passed('assign-advice 7.1-12', '「弄好它」: no suggestion, no reminder, given at once');

  console.log('Nobody on the team for it');
  await api('DELETE', `/members/${balancer.id}`);
  const other = await hire('engineer', '小程');
  await page.locator('[data-testid="member-select"]', { hasText: '小程' }).waitFor();
  await assignTo('小程');
  await $('assign-title').fill('算出第四關要玩幾分鐘');
  await $('assign-text').fill('先抓個大概');
  await suggested('建議交給數值：提到「算出」「幾分鐘」。 隊上還沒有數值。');
  await $('assign-send').click();
  await $('advice-remind').waitFor();
  await settle();
  await shot('04-nobody');
  await $('advice-remind-invite').click();
  await $('cast').waitFor();
  assert.equal(await $('cast-card-balancer').getAttribute('data-chosen'), 'true');
  await shot('05-cast-open-at-the-role');
  await page.keyboard.press('Escape');
  await gone('cast');
  assert.equal(await $('assign-dialog').count(), 1, 'Esc closes only the cast screen');
  await settle();
  await $('advice-remind-invite').click();
  await $('cast').waitFor();
  await $('cast-take').click();
  await gone('cast');
  await until(() => $('assign-dialog').getAttribute('aria-label'), (label) => label === '交辦給秤月', 'the dialog to be for the new member');
  assert.deepEqual([await $('assign-title').inputValue(), await $('assign-text').inputValue()], ['算出第四關要玩幾分鐘', '先抓個大概']);
  assert.ok(!(await quests()).some((one) => one.title === '算出第四關要玩幾分鐘'), 'not sent by itself');
  await suggested('適合秤月（數值）');
  await settle();
  await $('assign-send').click();
  await gone('assign-dialog');
  assert.notEqual((await questCalled('算出第四關要玩幾分鐘')).holderMemberId, other.id);
  passed('assign-advice 7.1-11', '請數值進來 opens the cast at that card; back with the words kept, for the new member, not sent by itself');

  const music = await api('POST', '/roles', { title: '配樂師', scope: '負責配樂和環境音。不寫程式。' });
  await assignTo('小程');
  await $('assign-title').fill('做雨天的環境音');
  await suggested('建議交給配樂師');
  assert.equal(await $('advice-line').getAttribute('data-target'), music.id);
  await page.keyboard.press('Escape');
  await gone('assign-dialog');
  passed('assign-advice 7.1-13', 'a role the user wrote is suggested from its own scope');

  console.log('When the advice does not come');
  await page.route('**/assign-advice*', (route) => route.fulfill({ status: 500, contentType: 'application/json', body: '{"code":"internal","message":"x"}' }));
  await assignTo('小程');
  await $('assign-title').fill('算出第五關要玩幾分鐘');
  await sleep(900);
  assert.equal(await textOf('advice-line'), '');
  await $('assign-send').click();
  await gone('assign-dialog');
  assert.equal((await questCalled('算出第五關要玩幾分鐘')).about, '');
  await page.unroute('**/assign-advice*');
  passed('assign-advice 7.1-14', 'an error: no line, and the quest goes out as before');

  console.log('From an idea on the Bench, and into the drawer');
  const pile = await api('POST', `/projects/${project.id}/piles`, { name: '想法' });
  await api('POST', `/projects/${project.id}/scraps`, { pileId: pile.id, body: '寫第一關的對白' });
  await $('open-bench').click();
  const card = page.locator('[data-testid="scrap"]', { hasText: '寫第一關的對白' });
  await card.waitFor();
  await card.locator('[data-testid="scrap-select"]').check();
  await $('bench-launch-open').click();
  await $('launch-dialog').waitFor();
  await $('launch-member').selectOption(other.id);
  await suggested('建議交給敘事');
  await $('launch-send').click();
  await $('advice-remind').waitFor();
  await shot('06-bench');
  await $('launch-drawer').check();
  await gone('advice-remind');
  await suggested('建議交給敘事');
  await settle();
  await $('launch-send').click();
  await gone('launch-dialog');
  assert.ok(!(await quests()).some((one) => one.title === '寫第一關的對白'), 'it is a drawer note, not a quest');
  passed('assign-advice 5.5', 'the Bench: suggested and stopped; into the drawer: suggested, not stopped');
} catch (error) {
  exitCode = 1;
  console.error(error);
  await shot('failed').catch(() => undefined);
} finally {
  await app?.close().catch(() => undefined);
}
console.log(exitCode === 0 ? `All ${step} checks passed. Screenshots: ${shotsDir}` : 'FAILED');
process.exit(exitCode);
