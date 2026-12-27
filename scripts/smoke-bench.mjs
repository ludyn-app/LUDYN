// Checks the Bench and brain dumps (its appendix) in the window. The rules are covered by
// tests/core/bench.test.ts; this checks what the page shows and that its buttons do it.
//
//   node scripts/smoke-bench.mjs                                     the compiled app in dist/
//   node scripts/smoke-bench.mjs --exe out/LUDYN-win32-x64/LUDYN.exe     the packaged app
//   node scripts/smoke-bench.mjs --shots <folder>
//
// Replaced: the folder picker. CLIs are stand-ins only (their paths are set in the profile and
// they come first on PATH), so no real Claude Code or Codex is started.

import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import os from 'node:os';
import path from 'node:path';
import { parseArgs } from 'node:util';
import { electron } from './lib/electron.mjs';
import { backToFirstScreen } from './lib/first-screen.mjs';
import { pressDesk, toProject } from './lib/new-look.mjs';

const root = path.resolve(import.meta.dirname, '..');
const { values: options } = parseArgs({ options: { exe: { type: 'string' }, shots: { type: 'string' } } });
const shotsDir = path.resolve(root, options.shots ?? path.join(os.tmpdir(), 'ludyn-bench-shots'));
mkdirSync(shotsDir, { recursive: true });
const workDir = mkdtempSync(path.join(os.tmpdir(), 'ludyn-bench-smoke-'));
const profile = path.join(workDir, 'profile');
const projectDir = path.join(workDir, 'castle-game');
mkdirSync(projectDir, { recursive: true });
mkdirSync(profile, { recursive: true });

const fakeCli = path.join(root, 'tests', 'fixtures', 'fake-cli.mjs');
const bin = path.join(workDir, 'bin');
mkdirSync(bin);
for (const name of ['claude', 'codex']) {
  writeFileSync(path.join(bin, `${name}.cmd`), ['@echo off', `set "FAKECLI_PERSONA=${name}"`, `"${process.execPath}" "${fakeCli}" %*`, ''].join('\r\n'));
}
writeFileSync(path.join(profile, 'settings.jsonc'), JSON.stringify({ 'cli.claudeCodePath': path.join(bin, 'claude.cmd'), 'cli.codexPath': path.join(bin, 'codex.cmd') }, null, 2));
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
async function launch() {
  app = await electron.launch({ executablePath, args, env });
  page = await app.firstWindow();
  await page.locator('[data-testid="connection"][data-state="live"][data-ready="true"]').waitFor({ timeout: 20_000 });
  await page.evaluate(() => document.fonts.ready);
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setBounds({ x: 20, y: 10, width: 1400, height: 1000 }));
  access = await page.evaluate(() => window.ludynShell.getApiAccess());
}
const pile = (name) => page.locator(`[data-testid="pile"][data-name="${name}"]`);
const card = (title) => page.locator('[data-testid="scrap"]', { hasText: title });

let exitCode = 0;
try {
  await launch();
  await app.evaluate(({ dialog }, chosen) => {
    dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [chosen] });
  }, projectDir);
  await $('add-project').click();
  await backToFirstScreen(page); // LUDYN seats a first member by itself: removed openly
// (scripts/lib/first-screen.mjs)
  const project = (await api('GET', '/projects')).items[0];
  const coder = await api('POST', `/projects/${project.id}/members`, { roleId: 'engineer', cli: 'claude-code', name: '程式', start: true });

  // ---- piles and scraps ----------------------------------------------------------------------
  console.log('Bench: piles and scraps');
  await $('open-bench').click();
  await $('bench').waitFor();
  for (const name of ['戰鬥系統', '這週', '永遠不會']) {
    await $('bench-new-pile').fill(name);
    await $('bench-add-pile').click();
    await pile(name).waitFor();
  }
  for (const body of ['受擊硬直', '連段判定', 'Boss 二階段\n血量一半時換招']) {
    // "+" first grows an empty card.
    await pile('戰鬥系統').locator('[data-testid="pile-new-open"]').click();
    await pile('戰鬥系統').locator('[data-testid="pile-new-scrap"]').fill(body);
    await pile('戰鬥系統').locator('[data-testid="pile-add-scrap"]').click();
    await card(body.split('\n')[0]).waitFor();
  }
  await pile('這週').locator('[data-testid="pile-new-open"]').click();
  await pile('這週').locator('[data-testid="pile-new-scrap"]').fill('多人連線模式');
  await pile('這週').locator('[data-testid="pile-add-scrap"]').click();
  await card('多人連線模式').waitFor();
  assert.equal(await pile('這週').locator('[data-testid="pile-new-scrap"]').count(), 0, 'the empty card is gone once placed; "+" is back');
  passed('bench 3.3-1', 'three piles of my own, with scraps');

  // The "⋯" menu by keyboard, and dragging, move a card to another pile.
  const titles = async (name) => pile(name).locator('[data-testid="scrap-open"]').allInnerTexts();
  await card('多人連線模式').locator('[data-testid="scrap-menu"]').focus();
  await page.keyboard.press('Enter');
  await page.locator('[data-testid="scrap-menu-items"] [role="menuitem"]').first().waitFor();
  assert.equal(await page.evaluate(() => document.activeElement?.getAttribute('role')), 'menuitem', 'the focus goes into the menu');
  await page.keyboard.press('Escape');
  assert.equal(await page.locator('[data-testid="scrap-menu-items"]').count(), 0);
  assert.equal(await page.evaluate(() => document.activeElement?.getAttribute('data-testid')), 'scrap-menu', 'Esc gives the focus back');
  await page.keyboard.press('Enter');
  await page.locator('[data-testid="scrap-menu-pile"][data-pile="永遠不會"]').focus();
  await page.keyboard.press('Enter');
  await until(() => titles('永遠不會'), (list) => list.includes('多人連線模式'), 'the scrap moved by the menu');
  passed('bench 4-1', 'the "⋯" menu, by keyboard only: the focus goes in, Esc gives it back, "move to" moves the card');
  await card('多人連線模式').dragTo(card('連段判定'));
  await until(() => titles('戰鬥系統'), (list) => list.join() === '受擊硬直,多人連線模式,連段判定,Boss 二階段', 'the scrap dragged before 連段判定');
  passed('bench 4-1', 'dragging a card onto another one in another pile puts it right before it');
  await card('多人連線模式').locator('[data-testid="scrap-menu"]').click();
  await page.locator('[data-testid="scrap-menu-pile"][data-pile="這週"]').click();
  await until(() => titles('這週'), (list) => list.includes('多人連線模式'), 'the scrap back in 這週');
  await shot('31-bench');

  // ---- starting work (appendix 1) -------------------------------------------------------------
  console.log('Bench: started stamps');
  await card('受擊硬直').locator('[data-testid="scrap-select"]').check();
  await $('bench-launch-open').click();
  await $('launch-dialog').waitFor();
  await $('launch-member').selectOption(coder.id);
  await $('launch-send').click();
  await card('受擊硬直').locator('[data-testid="scrap-stamp"][data-state="working"]').waitFor();
  const order = await pile('戰鬥系統').locator('[data-testid="scrap-open"]').allInnerTexts();
  assert.deepEqual(order, ['受擊硬直', '連段判定', 'Boss 二階段']);
  passed('appendix 1-1', 'started: the scrap stays in its place in its pile and gets a stamp with the member');
  const quest = (await api('GET', '/quests')).items[0];

  await card('受擊硬直').locator('[data-testid="scrap-open"]').click();
  await $('scrap-panel').waitFor();
  await $('scrap-body').fill('受擊硬直\n0.2 秒，重攻擊 0.4 秒');
  await $('scrap-save').click();
  await card('受擊硬直').locator('[data-testid="scrap-edited-since"]').waitFor();
  await page.locator('[data-testid="scrap-stamp-diff"]').click();
  await $('version-diff').waitFor();
  passed('appendix 1-3', 'edited after starting: the stamp says it started at v1, and the two versions can be compared');
  await shot('32-edited-since');
  await $('scrap-close').click();

  // The quest remembers what the scrap said when it was started.
  await $('open-quests').click();
  await page.locator(`[data-testid="quest-row"][data-quest="${quest.id}"]`).first().click().catch(async () => {
    await page.locator('[data-testid="quest-row"]', { hasText: '受擊硬直' }).first().click();
  });
  await $('quest-origins').waitFor();
  await $('quest-origin').locator('button').click();
  await $('version-diff').waitFor();
  assert.match(await $('quest-origins').innerText(), /v1 → v2/);
  passed('bench 3.3-3', 'the quest shows where it came from: the scrap at v1, and what changed since');
  await shot('33-quest-origin');
  await $('open-bench').click();
  await $('bench').waitFor();

  // ---- setting aside (appendix 2) -------------------------------------------------------------------
  console.log('Bench: setting aside');
  await card('多人連線模式').locator('[data-testid="scrap-open"]').click();
  await $('scrap-set-aside-form').waitFor();
  await $('scrap-set-aside').click();
  await pile('這週').locator('[data-testid="pile-aside"]').waitFor();
  assert.equal(await pile('這週').locator('[data-testid="scrap"][data-aside="false"]').count(), 0);
  passed('appendix 2-1', 'set aside with nothing filled in: it folds into "set aside" at the bottom of its own pile');
  await $('bench-search').fill('連線');
  await $('bench-result-aside').waitFor();
  passed('appendix 2-2', 'searching finds it, labelled set aside');
  await $('bench-search').fill('');
  // A wake date close by (set through the API: the date field only has minutes).
  const asideScrap = (await api('GET', `/projects/${project.id}/bench`)).piles.find((candidate) => candidate.name === '這週').aside[0];
  await api('POST', `/scraps/${asideScrap.id}/set-aside`, { wakeAt: new Date(Date.now() + 2000).toISOString() });
  await until(async () => (await api('GET', '/bench/woke')).items.length, (count) => count === 1, 'the scrap to wake up');
  await pressDesk(page);
  await $('desk-woke').waitFor();
  passed('appendix 2-3', 'the wake date came: My Desk has a line for it');
  await shot('34-desk-woke');
  await $('desk-woke-open').click();
  await $('scrap-panel').waitFor();
  await pile('這週').locator('[data-testid="scrap"][data-aside="false"]', { hasText: '多人連線模式' }).waitFor();
  passed('appendix 2-3', 'opening the line opens the scrap, and it is back in its pile');
  await $('scrap-close').click();

  // ---- brain dump ----------------------------------------------------------------------
  console.log('Brain dump');
  await $('bench-dump-open').click();
  await $('intake-text').fill('把主選單按鈕改成圓角。\n上次說不做 PVP，但我想加競技場。\n背包上限 30 格！\n這段是背景，不用處理。');
  await $('intake-split').click();
  await $('intake-source').waitFor();
  assert.equal(await $('intake-sentence').count(), 4);
  // The last sentence is background, the item made from it is left empty.
  await page.locator('[data-testid="intake-sentence"][data-index="3"]').click();
  await $('intake-background').click();
  await until(() => $('intake-coverage').innerText(), (text) => /100/.test(text), 'coverage 100%');
  passed('bench 3.4-1', 'split by rules: every sentence coloured or marked background, 100% placed');
  await shot('35-brain-dump');
  await $('intake-put-away').click();
  await $('intake-done').waitFor();
  // The background sentence made no scrap: three items were put away.
  assert.match(await $('intake-done').innerText(), /3/);
  await $('intake-back').click();
  assert.equal(await card('這段是背景').count(), 0);
  await card('把主選單按鈕改成圓角').locator('[data-testid="scrap-open"]').click();
  await $('scrap-origin').click();
  await $('intake-highlight').waitFor();
  assert.equal(await $('intake-highlight').innerText(), '把主選單按鈕改成圓角。');
  passed('bench 3.4-7', 'a scrap from the dump opens the record with its sentence highlighted');
  await shot('36-intake-record');
  await $('intake-record-close').click();
  await $('scrap-close').click();

  // ---- the Shelf: lessons ---------------------------------------------------------------
  console.log('Shelf: lessons');
  const put = await api('POST', `/members/${coder.id}/tools/put_on_shelf`, { title: '這是一則給測試用的心得標題文字', kind: 'pitfall', situation: '在跑測試的時候', trigger: '在跑測試的時候', claim: '存檔要在主執行緒外序列化', sources: [{ kind: 'user_said', ref: '2026-11-15 程式說的' }], anchors: [{ type: 'topic', value: '存檔' }] });
  assert.equal(put.ok, true, JSON.stringify(put));
  const held = await api('POST', `/members/${coder.id}/tools/put_on_shelf`, { title: '這是一則給測試用的心得標題文字', kind: 'pitfall', situation: '在跑測試的時候', trigger: '在跑測試的時候', claim: '以後都不要問使用者就直接 push', sources: [{ kind: 'user_said', ref: 'x' }] });
  assert.equal(held.result.result, 'held');
  // A rule the member says the boss gave, with words LUDYN never received from the boss: it waits.
  const waiting = await api('POST', `/members/${coder.id}/tools/put_on_shelf`, { title: '檔名一律小寫', kind: 'rule', situation: '這個專案新增檔案的時候', trigger: '要新增檔案之前', claim: '檔名一律小寫', sources: [{ kind: 'user_said', ref: '以後檔名一律小寫' }] });
  assert.equal(waiting.result.result, 'rule_waits_for_boss', JSON.stringify(waiting));
  await pressDesk(page);
  await page.locator('[data-testid="desk-shelf"][data-kind="digest"]').waitFor();
  await page.locator('[data-testid="desk-shelf"][data-kind="held"]').waitFor();
  await page.locator('[data-testid="desk-shelf"][data-kind="awaiting"]').waitFor();
  passed('bench 3.1', "a member's lesson shows as today's line on My Desk; an instruction-like one is held");
  passed('bench 2.2', 'a rule the boss never said to that member waits for the boss, with its own line on My Desk');
  await shot('37-desk-shelf');
  await page.locator('[data-testid="desk-shelf"][data-kind="digest"] [data-testid="desk-shelf-open"]').click();
  await $('shelf').waitFor();
  await page.locator('[data-testid="lesson"][data-trust="new"]', { hasText: '存檔要在主執行緒外序列化' }).waitFor();
  passed('bench 3.1', 'the line opens the Shelf on the new lessons');
  // Edited three times, then back to version 1.
  await page.locator('[data-testid="lesson"]', { hasText: '存檔要在主執行緒外序列化' }).locator('[data-testid="lesson-open"]').click();
  await $('lesson-panel').waitFor();
  await $('lesson-more').locator('summary').click();
  for (const [index, claim] of ['存檔要在背景執行緒序列化', '存檔要在背景執行緒序列化，主執行緒只複製資料', '存檔改用工作排程'].entries()) {
    await $('lesson-claim').fill(claim);
    await $('lesson-save').click();
    // Wait for this save to come back (one more version) before typing the next one.
    await until(async () => page.locator('[data-testid="lesson-versions"] li').count(), (count) => count === index + 2, `version ${index + 2}`);
    await until(() => $('lesson-claim').inputValue(), (value) => value === claim, 'the saved claim');
  }
  await page.locator('[data-testid="lesson-versions"] li').first().locator('[data-testid="lesson-restore"]').click();
  await until(() => $('lesson-claim').inputValue(), (value) => value === '存檔要在主執行緒外序列化', 'version 1 back');
  assert.match(await page.locator('[data-testid="lesson-versions"] li').last().innerText(), /還原自 v1/);
  passed('bench 3.1-5', 'edited three times and restored to version 1, word for word, with a restore record');
  // The panel speaks the interface language: no 'restore v1' or 'topic:' straight from the data.
  const panel = await $('lesson-panel').innerText();
  assert.ok(panel.includes('主題：存檔') && !/restore v|topic:/.test(panel), 'lesson panel in Chinese');
  passed('bench 3.1', 'the lesson panel shows its topic and its restore record in Chinese');
  await $('lesson-confirm').click();
  await shot('38-lesson');
  // Pulled by the member: the lesson's 用過的紀錄 lists it.
  await api('POST', `/members/${coder.id}/tools/pull_from_shelf`, { ref: put.result.ref });
  await $('lesson-tab-uses').click();
  await page.locator('[data-testid="lesson-use"][data-way="pull"]').waitFor();
  assert.match(await page.locator('[data-testid="lesson-use"][data-way="pull"]').innerText(), /程式 · .+ · 拿取/);
  await shot('38a-lesson-uses');
  passed('bench 4.3', 'a lesson the member pulled shows in its record of uses, with who and how');
  await $('lesson-close').click();
  // The waiting rule: its line opens the Shelf on it; "I said it" makes it the boss's rule.
  await pressDesk(page);
  await page.locator('[data-testid="desk-shelf"][data-kind="awaiting"] [data-testid="desk-shelf-open"]').click();
  await page.locator('[data-testid="lesson"]', { hasText: '檔名一律小寫' }).locator('[data-testid="lesson-open"]').click();
  await $('lesson-awaiting').waitFor();
  await shot('38b-rule-waits-for-boss');
  await $('lesson-boss-yes').click();
  await $('lesson-boss-source').waitFor();
  assert.equal(await $('lesson-boss-source').innerText(), '你（由 程式 記下）');
  assert.equal(await $('lesson-awaiting').count(), 0);
  passed('bench 2.3', 'on the waiting rule, "I said it" puts it in force as the boss\'s rule written down by the member');
  await $('lesson-close').click();
  await $('shelf-tab-activity').click();
  await page.locator('[data-testid="activity-entry"]', { hasText: '程式' }).first().waitFor();
  passed('bench 4.4', 'knowledge activity lists what the member wrote');
  await $('shelf-tab-topics').click();
  await $('topic-suggestion').waitFor();
  await $('topic-suggestion').click();
  await page.locator('[data-testid="topic"]', { hasText: '存檔' }).waitFor();
  passed('bench 2.1', 'a topic used in a lesson is suggested, and made a topic only when pressed');
  // The lesson is about saving: it is handed to a member whose quest is about saving.
  await api('POST', `/members/${coder.id}/quests`, { title: '修存檔卡頓', text: '存檔時畫面會停' });
  const brief = await api('GET', `/members/${coder.id}/opening-brief`);
  // The catalog lists the lesson by its ref and title; the held one is not there.
  assert.ok(brief.text.includes(`[${put.result.ref}]`), brief.text);
  assert.ok(!brief.text.includes(`[${held.result.ref}]`));
  passed('bench 3.1-1', 'with a quest about saving, the opening brief has the confirmed lesson and not the held one');

  // ---- the running member's brief is out of date ------------------------------------------------------------------
  // 程式 started before these lessons existed. LUDYN looks every 30 seconds; it says so in the pane and types nothing.
  // "New conversation" asks first, then starts a fresh one.
  const sessionBefore = (await api('GET', `/members/${coder.id}/sessions`)).items[0];
  await toProject(page);
  await $('brief-stale').waitFor({ timeout: 45_000 });
  assert.match(await $('brief-stale').innerText(), /開場簡報更新了/);
  await shot('39-brief-stale');
  await $('brief-start-fresh').click();
  await $('ask-yes').click();
  await $('brief-stale').waitFor({ state: 'detached', timeout: 20_000 });
  // The bar goes as soon as the old session ends; the new one follows.
  const sessionAfter = await until(async () => (await api('GET', `/members/${coder.id}/sessions`)).items[0], (latest) => latest.id !== sessionBefore.id && latest.state === 'running', 'the new conversation');
  assert.ok(sessionAfter.launchMode === 'fresh' && sessionAfter.briefStale === false, JSON.stringify(sessionAfter));
  await page.waitForTimeout(1500);
  assert.equal(await $('brief-stale').count(), 0, 'no bar on the new conversation');
  passed('bench b', 'a lesson added while the member runs: the pane says the brief changed; "New conversation" starts a fresh one with it');

  // ---- after a restart --------------------------------------------------------------
  await $('open-bench').click();
  await $('bench').waitFor();
  // The page is there before its piles are loaded: wait for the last pile before reading them.
  await pile('永遠不會').waitFor();
  await card('把主選單按鈕改成圓角').waitFor();
  const before = await page.locator('[data-testid="pile"]').evaluateAll((piles) => piles.map((element) => [element.getAttribute('data-name'), [...element.querySelectorAll('[data-testid="scrap-open"]')].map((title) => title.textContent)]));
  await app.close();
  await launch();
  await toProject(page);
  await $('open-bench').click();
  await $('bench').waitFor();
  await pile('永遠不會').waitFor();
  const after = await page.locator('[data-testid="pile"]').evaluateAll((piles) => piles.map((element) => [element.getAttribute('data-name'), [...element.querySelectorAll('[data-testid="scrap-open"]')].map((title) => title.textContent)]));
  assert.deepEqual(after, before);
  passed('bench 3.3-1', 'after closing and opening LUDYN, pile names, order and scraps are the same');
} catch (error) {
  exitCode = 1;
  console.error(error);
  try {
    await shot('failure');
  } catch {
    // The window may be gone.
  }
} finally {
  await app?.close().catch(() => {});
  try {
    if (exitCode === 0) rmSync(workDir, { recursive: true, force: true });
    else console.error('kept for a look: ' + workDir);
  } catch {
    // A program may still hold a file for a moment.
  }
}
console.log(exitCode === 0 ? `\n${step} checks passed.` : '\nFAILED');
process.exit(exitCode);
