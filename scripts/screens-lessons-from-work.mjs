// Lessons kept from the work, in the window, at 1366 wide: the send-back box with 記住 and 這則心得害的 ticked and the hint for
// a short reason, the findings of a turn-in with 記成心得, the desk's gap line, the lines for lessons just kept, a quest's
// estimates, and the play note. Then settings → 隊員與 CLI again for the logo's gap (picture 05 of screens-cli-logos). A
// temporary profile; the CLIs are stand-ins.
//
//   node scripts/screens-lessons-from-work.mjs [--shots <folder>]

import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import os from 'node:os';
import path from 'node:path';
import { parseArgs } from 'node:util';
import { electron } from './lib/electron.mjs';
import { makePicture } from '../tests/fixtures/picture.mjs';
import { pressDesk, toProjects } from './lib/new-look.mjs';

const root = path.resolve(import.meta.dirname, '..');
const { values: options } = parseArgs({ options: { shots: { type: 'string' } } });
const shotsDir = path.resolve(root, options.shots ?? path.join('out', 'shots', 'lessons-from-work'));
mkdirSync(shotsDir, { recursive: true });
const work = mkdtempSync(path.join(os.tmpdir(), 'ludyn-work-lessons-'));
let step = 0;
const passed = (text) => console.log(`  ok ${String(++step).padStart(2)}  ${text}`);

const game = path.join(work, 'projects', '城堡遊戲');
mkdirSync(path.join(game, 'ProjectSettings'), { recursive: true });
writeFileSync(path.join(game, 'ProjectSettings', 'ProjectVersion.txt'), 'm_EditorVersion: 6000.0.23f1\n');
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
const tool = async (member, name, body) => {
  const answer = await api('POST', `/members/${member}/tools/${name}`, body);
  if (!answer.ok) throw new Error(`${name}: ${JSON.stringify(answer)}`);
  return answer.result;
};
const $ = (testId) => page.locator(`[data-testid="${testId}"]`);
const live = () => page.locator('[data-testid="connection"][data-state="live"][data-ready="true"]').waitFor({ timeout: 20_000 });
const hideUser = async () => {
  // The user's name never goes into a picture.
  const user = os.userInfo().username;
  await page.evaluate((user) => {
    const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
    for (let node = walker.nextNode(); node; node = walker.nextNode()) if (node.nodeValue.includes(user)) node.nodeValue = node.nodeValue.split(user).join('<user>');
  }, user);
  await page.mouse.move(0, 0);
};
const shoot = async (name) => {
  await page.waitForTimeout(300);
  await hideUser();
  await page.screenshot({ path: path.join(shotsDir, name) });
};
/** The desk item of a quest. */
const itemOf = (questId) => page.locator('[data-testid="desk-item"]').filter({ has: page.locator(`[data-testid="send-back-lessons"]`) }).filter({ hasText: questTitles[questId] });
const questTitles = {};

let exitCode = 0;
try {
  const env = { ...process.env, LOCALAPPDATA: path.join(work, 'localappdata') };
  for (const name of Object.keys(env)) if (name.toUpperCase() === 'PATH') env.PATH = `${bin};${env[name]}`;
  for (const name of Object.keys(env)) if (name.toUpperCase() === 'PATH' && name !== 'PATH') delete env[name];
  delete env.ELECTRON_RENDERER_URL;
  app = await electron.launch({ playShown: true, executablePath: createRequire(import.meta.url)('electron'), args: [root, `--profile=${profile}`], env, timeout: 60_000 });
  page = await app.firstWindow({ timeout: 30_000 });
  await live();
  await page.evaluate(() => document.fonts.ready);
  await app.evaluate(({ BrowserWindow }) => {
    const window = BrowserWindow.getAllWindows()[0];
    window.setPosition(20, 10);
    window.setContentSize(1366, 768);
  });
  access = await page.evaluate(() => window.ludynShell.getApiAccess());

  // The project, three members, and the work: a lesson pulled in a quest that is turned in, a tester's findings, an
  // estimate with its actual far off.
  const projectId = (await api('POST', '/projects', { folderPath: game })).id;
  const ids = [];
  for (const [roleId, cli, name] of [['engineer', 'claude-code', '程式'], ['engineer', 'codex', '測試'], ['engineer', 'antigravity', '數值']]) ids.push((await api('POST', `/projects/${projectId}/members`, { roleId, cli, name })).id);
  const [coderId, testerId, numbersId] = ids;
  const quest = async (member, title) => {
    const id = (await api('POST', `/members/${member}/quests`, { title, text: title })).id;
    questTitles[id] = title;
    return id;
  };
  const turnIn = (member, questId, extra = {}) => tool(member, 'hand_over', { quest_id: questId, kind: 'done', files: [makePicture(game)], note: '好了', learned: '沒有', ...extra });
  const lessonId = (await api('POST', `/projects/${projectId}/lessons`, { claim: '存檔前先檢查存檔的版本號', title: '讀寫存檔前先看版本號再動手', kind: 'method', situation: '改存檔格式的時候', sources: [{ kind: 'user_said', ref: '老闆說的' }] })).lessonId;
  const saveQuest = await quest(coderId, '修存檔會卡住');
  await tool(coderId, 'pull_from_shelf', { ref: `lesson:${lessonId}` });
  await turnIn(coderId, saveQuest);
  const playQuest = await quest(testerId, '試玩第一關');
  await turnIn(testerId, playQuest, {
    findings: [
      { what: '跳躍鍵按住不放會連跳' },
      { what: '第一關的門打不開', steps: '1. 拿鑰匙\n2. 走到門前按 E', expected: '門打開', actual: '沒有反應' },
      { what: '背景音樂第二次播放時沒有聲音', actual: '靜音' },
    ],
  });
  const planQuest = await quest(numbersId, '定第一關長度');
  const [estimate] = (await turnIn(numbersId, planQuest, { estimates: [{ what: '第一關通關時間', value: 3, unit: '分鐘' }, { what: '第二關通關時間', value: 4, unit: '分鐘' }] })).estimates;
  const deskNow = async () => (await api('GET', '/desk')).items;
  await api('POST', `/desk/${(await deskNow()).find((one) => one.questId === planQuest).id}/accept`, {});
  const checkQuest = await quest(testerId, '量第一關的通關時間');
  await turnIn(testerId, checkQuest, { measured: [{ estimate, value: 7, how: '三個人各玩一次取平均' }] });
  await api('POST', `/desk/${(await deskNow()).find((one) => one.questId === checkQuest).id}/accept`, {});
  passed('the work is there: a pulled lesson turned in, three findings, an estimate of 3 measured at 7');

  await page.reload();
  await live();
  if (!(await $('project-list-page').isVisible())) await toProjects(page);
  await $('project-list-page').waitFor();
  await page.locator('[data-testid="project-cards"] > li').filter({ hasText: '城堡遊戲' }).locator('[data-testid="open-project"]').click();
  await page.locator('[data-testid="workspace"]').waitFor({ timeout: 20_000 });
  await page.evaluate(() => document.fonts.ready);

  // 01: the send-back box, 記住 and 這則心得害的 ticked, a two-character reason: the hint shows; the send-back is not stopped.
  await pressDesk(page);
  await $('desk-panel').waitFor();
  const saveItem = itemOf(saveQuest);
  await saveItem.waitFor({ timeout: 20_000 });
  assert.equal(await itemOf(playQuest).locator('[data-testid="send-back-used"]').count(), 0, 'a quest with no lesson pulled has no 這次用到的心得');
  await saveItem.locator('[data-testid="desk-item-input"]').fill('重做');
  await saveItem.locator('[data-testid="send-back-remember"]').check();
  assert.ok(await saveItem.locator('[data-testid="send-back-remember-pitfall"]').isChecked(), '坑 first');
  await saveItem.locator('[data-testid="send-back-short"]').waitFor();
  await saveItem.locator('[data-testid="send-back-used-lesson"]').filter({ hasText: '讀寫存檔前先看版本號再動手' }).locator('[data-testid="send-back-blame"]').check();
  await saveItem.scrollIntoViewIfNeeded();
  await shoot('01-send-back-box.png');
  passed('退回框: 記住 (坑 first), the short-reason hint, and the used lesson with 這則心得害的 ticked');

  // 02: the findings of a turn-in, the second one ticked and kept as a pitfall.
  const playItem = itemOf(playQuest);
  await playItem.locator('[data-testid="turn-in-finding"]').first().waitFor();
  assert.equal(await playItem.locator('[data-testid="turn-in-finding"]').count(), 3);
  assert.equal(await playItem.locator('[data-testid="turn-in-finding-keep"]:checked').count(), 0, 'none ticked at first');
  const second = playItem.locator('[data-testid="turn-in-finding"][data-number="2"]');
  await second.locator('[data-testid="turn-in-finding-keep"]').check();
  await second.locator('[data-testid="turn-in-finding-kind"]').selectOption('pitfall');
  await playItem.scrollIntoViewIfNeeded();
  await shoot('02-accept-findings.png');
  passed('收下框: three findings, none ticked at first; the second ticked, as a pitfall');

  // 03: the gap line.
  const gap = $('desk-estimate-gap');
  await gap.waitFor({ timeout: 20_000 });
  assert.equal(await gap.locator('[data-testid="desk-estimate-gap-text"]').textContent(), '第一關通關時間：預估 3 分鐘，實際 7 分鐘（+133%）。記成心得？');
  // The gap line counts on the rail's 我的桌面 as on the desk's own head.
  const railCount = await $('open-desk').getAttribute('data-count');
  const deskCount = await $('desk-panel').locator('.questgroup__count').first().textContent();
  assert.equal(railCount, deskCount, 'the rail and the desk count the same');
  await gap.scrollIntoViewIfNeeded();
  await shoot('03-desk-gap-line.png');
  passed('the desk asks once: 預估 3 分鐘，實際 7 分鐘（+133%）, with 記住 and 不用');

  // Then each is done for real: sent back, taken, kept. 04: the lines for the lessons just kept.
  await saveItem.locator('[data-testid="desk-item-send-back"]').click();
  await second.locator('[data-testid="turn-in-finding-kind"]').waitFor();
  await playItem.locator('[data-testid="desk-item-accept"]').click();
  await gap.locator('[data-testid="desk-estimate-gap-keep"]').click();
  await page.waitForFunction(() => document.querySelectorAll('[data-testid="desk-kept-lesson"]').length === 3, undefined, { timeout: 20_000 });
  await gap.waitFor({ state: 'detached', timeout: 20_000 });
  const keptTexts = await $('desk-kept-lesson').allTextContents();
  assert.ok(keptTexts.some((text) => text.includes('已記成心得：重做')), JSON.stringify(keptTexts));
  assert.ok(keptTexts.some((text) => text.includes('已記成心得：第一關的門打不開')), JSON.stringify(keptTexts));
  assert.ok(keptTexts.some((text) => text.includes('第一關通關時間：預估 3 分鐘，實際 7 分鐘')), JSON.stringify(keptTexts));
  const shelf = (await api('GET', `/projects/${projectId}/shelf`)).items;
  assert.ok(shelf.some((one) => one.claim === '重做' && one.kind === 'pitfall' && one.trust === 'confirmed'), 'the reason, word for word, a confirmed pitfall');
  assert.ok(shelf.some((one) => one.claim === '第一關的門打不開（預期：門打開；實際：沒有反應）' && one.kind === 'pitfall'), 'the finding, as a pitfall');
  assert.equal(shelf.find((one) => one.id === lessonId).doubts.length, 1, 'the lesson named has a doubt by the boss');
  await $('desk-kept-lesson').first().scrollIntoViewIfNeeded();
  // One row each: the sentence beside its sign, not under it.
  const oneRow = await $('desk-kept-lesson').evaluateAll((all) => all.map((li) => { const sign = li.querySelector('.desk__sign').getBoundingClientRect(); const text = li.querySelector('.workles__desktext').getBoundingClientRect(); const close = li.querySelector('[data-testid="desk-kept-lesson-dismiss"]').getBoundingClientRect(); return text.left > sign.right && text.top < sign.bottom && close.left >= text.right && close.right <= li.getBoundingClientRect().right + 0.5; }));
  assert.ok(oneRow.every(Boolean), 'each kept line keeps its sentence beside its sign and its × inside the line');
  assert.equal(await $('open-desk').getAttribute('data-count'), await $('desk-panel').locator('.questgroup__count').first().textContent(), 'the kept lines count on neither');
  await shoot('04-desk-kept-lines.png');
  passed('sent back, taken and kept: three 已記成心得 lines; the Shelf has the reason and the finding, and the doubt');

  // 05: the quest page's estimates.
  await $('desk-close').click();
  await $('open-quests').click();
  await page.locator(`[data-testid="quest-row"][data-quest="${planQuest}"] [data-testid="quest-open"]`).click({ timeout: 20_000 }).catch(async () => {
    // A finished quest is under its own tab.
    await page.locator('[data-testid^="quest-tab-"]').filter({ hasText: /完成|Done|Finished/ }).first().click();
    await page.locator(`[data-testid="quest-row"][data-quest="${planQuest}"] [data-testid="quest-open"]`).click();
  });
  const estimates = $('quest-estimates');
  await estimates.waitFor({ timeout: 20_000 });
  const rows = await estimates.locator('[data-testid="quest-estimate-text"]').allTextContents();
  assert.deepEqual(rows, ['第一關通關時間：預估 3 分鐘，實際 7 分鐘', '第二關通關時間：預估 4 分鐘']);
  await estimates.scrollIntoViewIfNeeded();
  await shoot('05-quest-estimates.png');
  passed('差事頁: 預估 with both numbers for the first, and 填實際值 on each');

  // 06: the play note on the play window page.
  if (!(await $('open-play').isVisible())) await $('rail-more').click();
  await $('open-play').click();
  await $('play-note').waitFor({ timeout: 20_000 });
  await $('play-note-text').fill('第一關太長，玩到一半就想關掉');
  await $('play-note-quest').selectOption(saveQuest);
  await $('play-note-keep').click();
  await $('play-note-kept').waitFor();
  await shoot('06-play-note.png');
  const trail = (await api('GET', `/quests/${saveQuest}`)).trail;
  assert.ok(trail.some((stamp) => stamp.kind === 'lesson-noted'), 'a lesson-noted stamp on the quest');
  passed('試玩窗: the play note kept, on a quest, which has its lesson-noted stamp');

  // 07: settings → 隊員與 CLI: the logo and the sentence apart (picture 05 of screens-cli-logos).
  if ((await $('settings-page').count()) === 0) await $('open-settings').click();
  await $('settings-page').waitFor();
  await $('settings-tab-crew').click();
  const gaps = await $('cli-found').locator('li .cli-named').evaluateAll((all) =>
    all.map((one) => {
      const logo = one.querySelector('img.cli-logo').getBoundingClientRect();
      const text = one.querySelector('.cli-named__text').getBoundingClientRect();
      return Math.round(text.left - logo.right);
    }),
  );
  assert.ok(gaps.length === 3 && gaps.every((px) => px >= 4 && px <= 6), `the gap between logo and sentence: ${JSON.stringify(gaps)}`);
  await $('cli-found').evaluate((list) => list.scrollIntoView({ block: 'center' }));
  await shoot('07-settings-crew-logo-gap.png');
  passed(`settings, 隊員與 CLI: ${gaps[0]}px between each logo and its sentence`);
} catch (error) {
  exitCode = 1;
  console.error('screens-lessons-from-work FAILED:', error);
  if (page) await page.screenshot({ path: path.join(shotsDir, 'failed.png') }).catch(() => undefined);
} finally {
  await app?.close().catch(() => undefined);
  rmSync(work, { recursive: true, force: true, maxRetries: 5, retryDelay: 500 });
}
console.log(exitCode === 0 ? `${step} checks passed. Pictures: ${shotsDir}` : 'FAILED');
process.exit(exitCode);
