// The skill cabinet screens with the mouse: Settings › Skill Cabinet — the list with its layer and status filters,
// adding a card (it hides the personal card of the same name), handing it to a role and taking it from one member (and
// when that takes effect), a card brought in by the project's files waiting for a check and then confirmed, a card's
// detail (its text, enclosures, how often it was opened, dusty), drafting from lessons and the source-changed mark,
// proposals stamped and declined (no web-page mark: not hooked up), and the page at 860 wide.
//
//   node scripts/smoke-skills-screens.mjs
//   node scripts/smoke-skills-screens.mjs --shots <folder>
//
// Stand-ins, said here and in the verification README: a member opening a card and proposing one goes through the
// test-tools routes (the same SkillCards calls the MCP tools make); "dusty" (30 days unopened) is made by changing this run's own temporary database
// while the app is closed. No real CLI. Everything is in a temporary folder.

import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { parseArgs } from 'node:util';
import { makePicture } from '../tests/fixtures/picture.mjs';
import { electron } from './lib/electron.mjs';
import { toProjects } from './lib/new-look.mjs';
import { enterIn } from './lib/terminal-keys.mjs';
import { skipOnFormalBuild } from './lib/build-kind.mjs';

skipOnFormalBuild('smoke-skills-screens', 'the test entries: LUDYN_TEST_TOOLS');

const root = path.resolve(import.meta.dirname, '..');
const { values: options } = parseArgs({ options: { shots: { type: 'string' } } });
const shotsDir = path.resolve(root, options.shots ?? path.join(os.tmpdir(), 'ludyn-skills-screens'));
mkdirSync(shotsDir, { recursive: true });
const work = mkdtempSync(path.join(os.tmpdir(), 'ludyn-skills-screens-'));
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
let step = 0;
const passed = (text) => console.log(`  ok ${String(++step).padStart(2)}  ${text}`);
const card = (name, when, steps) => [`# ${name}`, '', '## 何時用', '', when, '', '## 前置條件', '', '專案能建置', '', '## 步驟', '', steps, '', '## 做完要附什麼證據', '', '測試輸出與截圖', '', '## 常見錯誤', '', '只說「好了」沒附證據', '', '## 出處', '', '程式為這個 smoke 寫的', ''].join('\n');

const project = path.join(work, 'skills-game');
mkdirSync(project, { recursive: true });
spawnSync('git', ['init', '-q', '-b', 'main'], { cwd: project });
const profile = path.join(work, 'profile');
mkdirSync(profile, { recursive: true });
// The stand-in Claude Code (tests/fixtures/fake-cli.mjs): it calls LUDYN's hooks and its MCP tools as the real one does.
const fakeCli = path.join(root, 'tests', 'fixtures', 'fake-cli.mjs');
const bin = path.join(work, 'bin');
mkdirSync(bin);
writeFileSync(path.join(bin, 'claude.cmd'), ['@echo off', 'set "FAKECLI_PERSONA=claude"', `"${process.execPath}" "${fakeCli}" %*`, ''].join('\r\n'));
writeFileSync(path.join(profile, 'settings.jsonc'), JSON.stringify({ 'cli.claudeCodePath': path.join(bin, 'claude.cmd') }, null, 2));

let app;
let page;
let access;
async function api(method, route, body) {
  const response = await fetch(access.baseUrl + route, { method, headers: { Authorization: `Bearer ${access.token}`, ...(body === undefined ? {} : { 'Content-Type': 'application/json' }) }, body: body === undefined ? undefined : JSON.stringify(body) });
  const text = await response.text();
  if (!response.ok) throw new Error(`${method} ${route} -> ${response.status} ${text}`);
  return text ? JSON.parse(text) : undefined;
}
async function launch(width = 1400) {
  const env = { ...process.env, LOCALAPPDATA: path.join(work, 'localappdata'), LUDYN_TEST_TOOLS: '1' };
  for (const name of Object.keys(env)) if (name.toUpperCase() === 'PATH') env.PATH = `${bin};${env[name]}`;
  for (const name of Object.keys(env)) if (name.toUpperCase() === 'PATH' && name !== 'PATH') delete env[name];
  delete env.ELECTRON_RENDERER_URL;
  app = await electron.launch({ executablePath: createRequire(import.meta.url)('electron'), args: [root, `--profile=${profile}`], env, timeout: 60_000 });
  page = await app.firstWindow({ timeout: 30_000 });
  await page.locator('[data-testid="connection"][data-state="live"][data-ready="true"]').waitFor({ timeout: 20_000 });
  await page.evaluate(() => document.fonts.ready);
  await app.evaluate(({ BrowserWindow }, w) => BrowserWindow.getAllWindows()[0].setBounds({ x: 20, y: 10, width: w, height: 900 }), width);
  access = await page.evaluate(() => window.ludynShell.getApiAccess());
}
const $ = (testId) => page.locator(`[data-testid="${testId}"]`);
const row = (code) => page.locator(`[data-testid="cabinet-row"][data-code="${code}"]`);
/** A picture; the Windows user name is shown as <user> in text, and boxes holding it get a cover (React owns their values). */
const shot = async (name, locator) => {
  const user = os.userInfo().username;
  await page.evaluate((user) => {
    const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
    for (let node = walker.nextNode(); node; node = walker.nextNode()) if (node.nodeValue.includes(user)) node.nodeValue = node.nodeValue.split(user).join('<user>');
    for (const box of document.querySelectorAll('input, textarea')) {
      if (!box.value.includes(user)) continue;
      const rect = box.getBoundingClientRect();
      const look = getComputedStyle(box);
      const cover = document.createElement('div');
      cover.className = '__mask-cover';
      Object.assign(cover.style, { position: 'fixed', left: `${rect.left}px`, top: `${rect.top}px`, width: `${rect.width}px`, height: `${rect.height}px`, boxSizing: 'border-box', zIndex: '99999', overflow: 'hidden', whiteSpace: 'pre-wrap', background: look.backgroundColor, color: look.color, font: look.font, padding: look.padding, border: look.border, borderRadius: look.borderRadius });
      cover.textContent = box.value.split(user).join('<user>');
      document.body.appendChild(cover);
    }
  }, user);
  await (locator ?? page).screenshot({ path: path.join(shotsDir, `${name}.png`) });
  await page.evaluate(() => document.querySelectorAll('.__mask-cover').forEach((cover) => cover.remove()));
};
const openCabinet = async () => {
  await $('open-settings').click();
  await $('settings-tab-skills').click();
  await $('skills').waitFor();
};

let exitCode = 0;
try {
  await launch();
  const projectId = (await api('POST', '/projects', { folderPath: project })).id;
  const engineer = (await api('POST', `/projects/${projectId}/members`, { roleId: 'engineer', cli: 'claude-code', name: '程式' })).id;
  const artist = (await api('POST', `/projects/${projectId}/members`, { roleId: 'artist', cli: 'claude-code', name: '美術' })).id;
  // A personal card, already in the cabinet (the one the project card will hide).
  const personal = await api('POST', '/skill-cards', { layer: 'personal', text: card('把問題寫成能重現的步驟', '回報錯誤之前', '1. 寫下最短的重現步驟') });
  await api('PUT', `/skill-cards/${personal.id}/status`, { status: 'published' });
  await page.reload();
  await page.locator('[data-testid="connection"][data-state="live"][data-ready="true"]').waitFor({ timeout: 20_000 });

  // 1. The list and its filters.
  await openCabinet();
  await row(personal.code).waitFor();
  assert.equal(await $('settings-tab-skills').innerText(), '技能櫃');
  await $('cabinet-filter-layer').selectOption('project');
  assert.equal(await page.locator('[data-testid="cabinet-row"]').count(), 0);
  await $('cabinet-filter-layer').selectOption('');
  await page.locator('[data-testid="cabinet-row"][data-layer="builtin"]').nth(15).waitFor();
  assert.equal(await page.locator('[data-testid="cabinet-row"]:not([data-layer="builtin"])').count(), 1);
  await shot('01-list');
  passed('Settings › 技能櫃: the list; filtering by 層 (專案: none) and back to 全部');

  // 2. Adding a project card of the same name with the mouse: a draft, put in the cabinet; it hides the personal one.
  await $('cabinet-add').click();
  await $('cabinet-new').waitFor();
  assert.equal(await page.locator('[data-testid="cabinet-new"] h3').innerText(), '新增一張技能卡');
  await $('cabinet-new-layer-project').check();
  await $('cabinet-new-text').fill(card('把問題寫成能重現的步驟', '回報錯誤之前，或接手別人回報的錯誤時', '1. 從乾淨的專案開始\n2. 寫下最短的重現步驟\n3. 附上實際看到與預期的結果'));
  await shot('02-add-card');
  await $('cabinet-new-save').click();
  await $('cabinet-detail').waitFor();
  const projectCard = await page.locator('[data-testid="cabinet-detail"]').getAttribute('data-code');
  await $('cabinet-publish').click();
  await page.locator('[data-testid="cabinet-detail"] [data-testid="cabinet-mark-overrides"]').waitFor();
  assert.equal(await page.locator('[data-testid="cabinet-detail"] [data-testid="cabinet-mark-overrides"]').innerText(), '蓋掉了個人的那一張');
  assert.ok(await row(projectCard).locator('[data-testid="cabinet-mark-overrides"]').isVisible());
  await shot('03-overrides');
  passed(`新增一張技能卡 (專案) by the mouse, 上架; it shows 蓋掉了個人的那一張 in the list and the detail`);

  // 3. Handing it: to the engineer role, then taken from the member 程式; members see it from their next conversation.
  assert.equal(await $('cabinet-when').innerText(), '掛卡或拿掉後，隊員下次開始對話時才會看到');
  await $('cabinet-hand-target').selectOption('role');
  await $('cabinet-hand-who').selectOption('engineer');
  await $('cabinet-hand-go').click();
  await page.locator('[data-testid="cabinet-mount"]').first().waitFor();
  assert.deepEqual((await api('GET', `/members/${engineer}/skill-cards`)).items.map((entry) => entry.code), [projectCard]);
  assert.deepEqual((await api('GET', `/members/${artist}/skill-cards`)).items, []);
  // Opened once by the engineer before being taken (the test-tools route).
  await api('POST', `/members/${engineer}/skill-cards/${projectCard}/open`);
  await $('cabinet-hand-target').selectOption('member');
  await $('cabinet-hand-who').selectOption(engineer);
  await $('cabinet-hand-take').check();
  assert.equal(await $('cabinet-hand-go').innerText(), '從這位拿掉');
  await $('cabinet-hand-go').click();
  await page.locator('[data-testid="cabinet-mount"]').nth(1).waitFor();
  assert.deepEqual((await api('GET', `/members/${engineer}/skill-cards`)).items, []);
  await $('cabinet-opens').waitFor();
  assert.match(await $('cabinet-opens').innerText(), /^翻開 1 次・最後翻開 /);
  assert.equal(await $('cabinet-enclosures').count(), 0, 'no 附件 heading on a card without enclosures');
  assert.ok((await $('cabinet-not-supported').innerText()).endsWith('· 不支援'));
  await shot('04-hand', $('cabinet-detail'));
  passed('掛卡 to the 角色 程式 (the engineer has it, the artist not), then 從這位拿掉 for 程式 (gone); the when-effective line; 翻開 1 次');
  // Putting the take back by the mouse (收回), so the engineer has it again.
  await page.locator('[data-testid="cabinet-mount"]').nth(1).locator('[data-testid="cabinet-mount-remove"]').click();
  await page.waitForFunction(() => document.querySelectorAll('[data-testid="cabinet-mount"]').length === 1);
  assert.deepEqual((await api('GET', `/members/${engineer}/skill-cards`)).items.map((entry) => entry.code), [projectCard]);

  // 4. A card brought in by the project's files: waiting for a check, its text and enclosures shown; confirmed by the mouse.
  const dir = path.join(profile, 'projects', projectId, 'files', '.ludyn', 'skills', 'scene-checklist');
  mkdirSync(dir, { recursive: true });
  writeFileSync(path.join(dir, 'card.md'), card('改場景前的檢查', '要動場景或資產之前', '1. 先 commit\n2. 改完截圖對照\n3. 再 commit'));
  writeFileSync(path.join(dir, 'checklist.txt'), '- commit\n- screenshot\n- commit\n');
  await $('settings-tab-ownTools').click();
  await $('settings-tab-skills').click();
  await row('scene-checklist').click();
  await $('cabinet-confirm').waitFor();
  assert.equal(await $('cabinet-confirm-text').innerText(), '這張卡是從專案檔帶進來的，在這台電腦上還沒看過。看過下面的全文與附件清單，按確認後隊員才拿得到。');
  assert.match(await $('cabinet-enclosures').innerText(), /checklist\.txt/);
  assert.equal(await $('cabinet-confirm-button').innerText(), '看過了，確認');
  // The enclosure opened by the mouse, read only, before confirming.
  await $('cabinet-enclosure').click();
  await $('cabinet-enclosure-text').waitFor();
  assert.equal((await $('cabinet-enclosure-text').innerText()).trimEnd(), ['- commit', '- screenshot', '- commit'].join('\n'));
  await shot('05-brought-in', $('cabinet-detail'));
  await $('cabinet-confirm-button').click();
  await $('cabinet-publish').waitFor();
  assert.equal(await $('cabinet-confirm').count(), 0);
  await $('cabinet-publish').click();
  await $('cabinet-retire').waitFor();
  await $('cabinet-hand-target').selectOption('role');
  await $('cabinet-hand-who').selectOption('engineer');
  await $('cabinet-hand-go').click();
  await page.locator('[data-testid="cabinet-mount"]').first().waitFor();
  await api('POST', `/members/${engineer}/skill-cards/scene-checklist/open`);
  await shot('06-confirmed', $('cabinet-detail'));
  passed('a card brought in by the files: the sentence, its text, 附件 (checklist.txt opened by the mouse, read only); 看過了，確認 → 上架 → 掛卡');

  // 5. Drafting from lessons, then one lesson retired: 出處已變.
  const lesson = (await api('POST', `/projects/${projectId}/lessons`, { claim: '存檔要在主執行緒外序列化', sources: [{ kind: 'user_said', ref: '使用者說的' }] })).lessonId;
  await api('POST', `/projects/${projectId}/lessons`, { claim: '關卡資料改動後要重跑載入測試', sources: [{ kind: 'user_said', ref: '使用者說的' }] });
  await $('cabinet-draft').click();
  await $('cabinet-draft-form').waitFor();
  await page.locator('[data-testid="cabinet-draft-lesson"]').nth(1).waitFor();
  await $('cabinet-draft-name').fill('存檔的做法');
  await page.locator('label', { hasText: '存檔要在主執行緒外序列化' }).locator('[data-testid="cabinet-draft-lesson"]').check();
  await shot('07-draft-from-lessons');
  await $('cabinet-draft-save').click();
  await $('cabinet-detail').waitFor();
  const drafted = await page.locator('[data-testid="cabinet-detail"]').getAttribute('data-code');
  // The draft names its lessons under 出處 (and, until the user writes it, under 何時用); the other sections are the user's.
  assert.ok((await $('cabinet-card-text').innerText()).includes(`## 出處\n\n- ${lesson}`));
  await api('POST', `/lessons/${lesson}/trust`, { trust: 'retired' });
  await page.locator(`[data-testid="cabinet-row"][data-code="${drafted}"] [data-testid="cabinet-mark-source"]`).waitFor({ timeout: 10_000 }).catch(async () => {
    await $('settings-tab-ownTools').click();
    await $('settings-tab-skills').click();
    await page.locator(`[data-testid="cabinet-row"][data-code="${drafted}"] [data-testid="cabinet-mark-source"]`).waitFor();
  });
  assert.equal(await page.locator(`[data-testid="cabinet-row"][data-code="${drafted}"] [data-testid="cabinet-mark-source"]`).innerText(), '出處已變');
  await shot('08-source-changed');
  passed('從心得起草一張卡: named, one lesson picked, the draft holds it; that lesson retired → 出處已變');

  // 6. Proposals: stamped and declined with the mouse.
  const propose = (name) => api('POST', `/members/${engineer}/skill-proposals`, { name, whenToUse: '寫測試之前', cardText: card(name, '寫測試之前', '1. 先寫會失敗的測試') });
  await propose('先寫會失敗的測試');
  await propose('測試要能單獨跑');
  await page.locator('[data-testid="cabinet-proposal"]').nth(1).waitFor({ timeout: 10_000 });
  assert.equal(await page.locator('[data-testid="cabinet-proposals"] h3').innerText(), '提案');
  await page.locator('[data-testid="cabinet-proposal-member"]', { hasText: '程式' }).first().waitFor();
  await shot('09-proposals', $('cabinet-proposals'));
  await page.locator('[data-testid="cabinet-proposal"]').filter({ has: page.locator('strong').getByText('先寫會失敗的測試', { exact: true }) }).locator('[data-testid="cabinet-stamp"]').click();
  await page.waitForFunction(() => document.querySelectorAll('[data-testid="cabinet-proposal"]').length === 1);
  await page.locator('[data-testid="cabinet-proposal"]').filter({ has: page.locator('strong').getByText('測試要能單獨跑', { exact: true }) }).locator('[data-testid="cabinet-decline"]').click();
  await $('cabinet-proposals').waitFor({ state: 'detached' });
  const cards = (await api('GET', `/skill-cards?projectId=${projectId}`)).items;
  assert.ok(cards.some((entry) => entry.name === '先寫會失敗的測試' && entry.status === 'published'));
  assert.ok(!cards.some((entry) => entry.name === '測試要能單獨跑'));
  passed('提案: 蓋章 puts it in the cabinet, 退回 leaves no card');
  // One more, left waiting: no mark about web pages on it (that check is not hooked up, so nothing is shown).
  await propose('照官方文件設定建置');
  await app.close();
  app = undefined;

  // 7. The stand-ins, in this run's own database while the app is closed: the scene card unopened for 40 days.
  const db = new DatabaseSync(path.join(profile, 'state', 'studio.sqlite'));
  const longAgo = new Date(Date.now() - 40 * 86_400_000).toISOString();
  db.prepare("UPDATE skill_cards SET created_at = ? WHERE code = 'scene-checklist'").run(longAgo);
  db.prepare("UPDATE skill_opens SET at = ? WHERE card_id = (SELECT id FROM skill_cards WHERE code = 'scene-checklist')").run(longAgo);
  db.close();
  await launch();
  await openCabinet();
  await row('scene-checklist').locator('[data-testid="cabinet-mark-dusty"]').waitFor();
  await row('scene-checklist').click();
  await $('cabinet-detail').waitFor();
  assert.equal(await page.locator('[data-testid="cabinet-detail"] [data-testid="cabinet-mark-dusty"]').innerText(), '積灰');
  assert.match(await $('cabinet-card-text').innerText(), /## 何時用[\s\S]*## 前置條件[\s\S]*## 步驟[\s\S]*## 做完要附什麼證據[\s\S]*## 常見錯誤[\s\S]*## 出處/);
  assert.match(await $('cabinet-opens').innerText(), /^翻開 1 次・最後翻開 /);
  await shot('10-detail-dusty', $('cabinet-detail'));
  await $('cabinet-proposal').waitFor();
  assert.equal(await page.locator('[data-testid="cabinet-proposal"] .skills__warn').count(), 0, 'no web-page mark on a proposal');
  passed('a card\'s detail: the six sections, 附件, 翻開 1 次・最後翻開…, 積灰; a waiting proposal carries no web-page mark');

  // 8. The whole page, and at 860 wide.
  await shot('11-cabinet-page');
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setBounds({ x: 20, y: 10, width: 860, height: 900 }));
  await sleep(500);
  await page.evaluate(() => document.querySelectorAll('*').forEach((element) => element.scrollTop > 0 && element.scrollTo(0, 0)));
  const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
  assert.ok(overflow <= 0, `no sideways scrolling at 860 wide (${overflow} px)`);
  await shot('12-cabinet-860');
  passed('the cabinet at 860 wide: no sideways scrolling');
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setBounds({ x: 20, y: 10, width: 1400, height: 900 }));

  // 9. The worksheet's ticket: which cards the round opened, which version, and the self-report given at turn-in. The
  // stand-in Claude Code opens two cards through the real MCP path, then the round ends and the work is turned in.
  // Since the left rail (2026-12-05): back to where settings was opened from: 隊員 in a project, 專案清單 on the list.
  await ((await $('open-crew').count()) > 0 ? $('open-crew').click() : toProjects(page));
  await $('skills').waitFor({ state: 'detached' });
  if ((await $('open-project').count()) > 0) await $('open-project').first().click();
  const questId = (await api('POST', `/members/${engineer}/quests`, { title: '修存檔', text: '存檔偶爾壞掉，修好它' })).id;
  if (!(await api('GET', `/members/${engineer}`)).now.running) await api('POST', `/members/${engineer}/sessions`, {});
  const pane = page.locator(`[data-testid="pane"][data-member="${engineer}"]`);
  await page.locator(`[data-testid="lineup"] [data-member="${engineer}"] [data-testid="member-select"]`).click();
  await pane.locator('.xterm-helper-textarea').waitFor({ state: 'attached', timeout: 20_000 });
  await sleep(1500);
  const say = async (text) => {
    await enterIn(page, pane, text);
    await sleep(400);
  };
  // The quest reaching the member is a round of its own; the work is the next one. A round begins with its first step
  // (the stand-in's edit), so the cards are opened after it, as a member reads a card once it starts the work.
  for (let tries = 0; tries < 50 && !(await api('GET', `/members/${engineer}/sheet`)).items.some((turn) => turn.endedAt); tries++) await sleep(200);
  await sleep(500);
  await say('edit src/save.ts');
  await say(`call open_skill_card {"code":"${projectCard}"}`);
  await say('call open_skill_card {"code":"scene-checklist"}');
  await say('say 存檔改成先寫暫存檔再換名，修好了。');
  // The ticket is on the steps page; the pane opens on the conversation.
  await pane.locator('[data-testid="sheet-page-steps"]').click();
  const ticket = pane.locator('[data-testid="ticket-skill-cards"]').last();
  await ticket.waitFor({ timeout: 15_000 }).catch(async (error) => {
    console.error('opens:', JSON.stringify((await api('GET', `/members/${engineer}/skill-opens`)).items));
    console.error('turns:', JSON.stringify((await api('GET', `/members/${engineer}/sheet`)).items.map((turn) => [turn.startedAt, turn.endedAt])));
    throw error;
  });
  await api('POST', `/members/${engineer}/tools/hand_over`, { quest_id: questId, kind: 'done', files: [makePicture(project)], note: '做完了', skill_cards: [{ code: projectCard, outcome: 'deviated', note: '專案沒有測試資料，改用存檔重現' }, { code: 'scene-checklist', outcome: 'followed' }] });
  await page.waitForFunction(() => [...document.querySelectorAll('[data-testid="ticket-skill-card"]')].filter((item) => item.getAttribute('data-outcome')).length === 2, null, { timeout: 15_000 });
  const lines = await ticket.locator('[data-testid="ticket-skill-card"]').allInnerTexts();
  assert.equal(lines.length, 2);
  assert.match(lines[0], /^把問題寫成能重現的步驟（版本 [0-9a-f]{8}）・改了做法：專案沒有測試資料，改用存檔重現$/);
  assert.match(lines[1], /^改場景前的檢查（版本 [0-9a-f]{8}）・照做$/);
  const tops = await ticket.locator('[data-testid="ticket-skill-card"]').evaluateAll((items) => items.map((item) => item.getBoundingClientRect().top));
  assert.ok(tops[1] > tops[0], 'one card per line');
  await shot('13-ticket-skill-cards', pane.locator('.round').last());
  passed('the worksheet ticket: 技能卡 — both cards the round opened, one per line, with version, 改了做法 and its reason, 照做');
} catch (error) {
  exitCode = 1;
  console.error(error);
  if (page) await shot('failure').catch(() => undefined);
} finally {
  await app?.close().catch(() => undefined);
}
console.log(exitCode === 0 ? `\n${step} checks passed.` : `\n${step} checks passed before the failure.\nFAILED`);
process.exit(exitCode);
