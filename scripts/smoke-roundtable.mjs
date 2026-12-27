// Checks the round table in the window. The rules are covered by tests/core/round-table.test.ts;
// this checks what the page shows and that its buttons do it.
//
//   node scripts/smoke-roundtable.mjs                                        the compiled app in dist/
//   node scripts/smoke-roundtable.mjs --exe out/LUDYN-win32-x64/LUDYN.exe    the packaged app
//   node scripts/smoke-roundtable.mjs --shots <folder>
//
// Replaced: the folder picker. The side seats are stand-in CLIs only (their paths are set in the
// profile and they come first on PATH), so no real Claude Code or Codex is started and no quota
// is used. Their answers are slowed down (FAKECLI_SIDE_DELAY_MS) so there is time to chime in.

import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import os from 'node:os';
import path from 'node:path';
import { parseArgs } from 'node:util';
import { electron } from './lib/electron.mjs';
import { backToFirstScreen } from './lib/first-screen.mjs';
import { pressDesk } from './lib/new-look.mjs';

const root = path.resolve(import.meta.dirname, '..');
const { values: options } = parseArgs({ options: { exe: { type: 'string' }, shots: { type: 'string' } } });
const shotsDir = path.resolve(root, options.shots ?? path.join(os.tmpdir(), 'ludyn-roundtable-shots'));
mkdirSync(shotsDir, { recursive: true });
// A failure picture from an earlier run would look like this run failed: start without one.
rmSync(path.join(shotsDir, 'failure.png'), { force: true });
const workDir = mkdtempSync(path.join(os.tmpdir(), 'ludyn-roundtable-smoke-'));
const profile = path.join(workDir, 'profile');
const projectDir = path.join(workDir, 'castle-game');
mkdirSync(projectDir, { recursive: true });
mkdirSync(profile, { recursive: true });
writeFileSync(path.join(projectDir, 'save.md'), '# 存檔\n目前用 JSON。\n');
execFileSync('git', ['init', '-q', '-b', 'main'], { cwd: projectDir });
execFileSync('git', ['add', '-A'], { cwd: projectDir });
execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.invalid', 'commit', '-q', '-m', 'start'], { cwd: projectDir });

const fakeCli = path.join(root, 'tests', 'fixtures', 'fake-cli.mjs');
const bin = path.join(workDir, 'bin');
mkdirSync(bin);
for (const name of ['claude', 'codex', 'agy']) {
  writeFileSync(path.join(bin, `${name}.cmd`), ['@echo off', `set "FAKECLI_PERSONA=${name}"`, `"${process.execPath}" "${fakeCli}" %*`, ''].join('\r\n'));
}
writeFileSync(path.join(profile, 'settings.jsonc'), JSON.stringify({ 'cli.claudeCodePath': path.join(bin, 'claude.cmd'), 'cli.codexPath': path.join(bin, 'codex.cmd'), 'cli.antigravityPath': path.join(bin, 'agy.cmd') }, null, 2));
const env = { ...process.env, FAKECLI_SIDE_DELAY_MS: '1500' };
for (const name of Object.keys(env)) if (name.toUpperCase() === 'PATH') env.PATH = `${bin};${env[name]}`;
for (const name of Object.keys(env)) if (name.toUpperCase() === 'PATH' && name !== 'PATH') delete env[name];
env.LOCALAPPDATA = path.join(workDir, 'localappdata');
mkdirSync(env.LOCALAPPDATA, { recursive: true });
delete env.ELECTRON_RENDERER_URL;
const executablePath = options.exe ? path.resolve(root, options.exe) : createRequire(import.meta.url)('electron');
const args = [...(options.exe ? [] : [root]), `--profile=${profile}`];

let step = 0;
const passed = (condition, text) => console.log(`  ok ${String(++step).padStart(2)}  [${condition}] ${text}`);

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
const until = async (check) => {
  for (let tries = 0; tries < 50; tries++) {
    if (await check()) return;
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  throw new Error('waited too long for ' + check);
};
const status = () => execFileSync('git', ['status', '--porcelain'], { cwd: projectDir, encoding: 'utf8' });

let exitCode = 0;
try {
  app = await electron.launch({ executablePath, args, env });
  page = await app.firstWindow();
  await page.locator('[data-testid="connection"][data-state="live"][data-ready="true"]').waitFor({ timeout: 20_000 });
  await page.evaluate(() => document.fonts.ready);
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setBounds({ x: 20, y: 10, width: 1400, height: 1000 }));
  access = await page.evaluate(() => window.ludynShell.getApiAccess());
  await app.evaluate(({ dialog }, chosen) => {
    dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [chosen] });
  }, projectDir);
  await $('add-project').click();
  // The first screen seats a member by itself; it is removed so the first screen this smoke checks is back.
  await backToFirstScreen(page);
  const project = (await api('GET', '/projects')).items[0];
  const member = await api('POST', `/projects/${project.id}/members`, { roleId: 'engineer', cli: 'claude-code', name: '程式隊員' });
  const pile = await api('POST', `/projects/${project.id}/piles`, { name: '存檔' });
  await api('POST', `/projects/${project.id}/scraps`, { pileId: pile.id, body: '存檔要能手動改\n企劃要能直接打開存檔，改金幣數來試平衡。' });
  const quest = await api('POST', `/members/${member.id}/quests`, { title: '存檔系統', text: '做存檔' });
  const statusBefore = status();
  const sessionOf = async () => (await api('GET', `/projects/${project.id}/members`)).items.find((item) => item.id === member.id).session?.id ?? null;
  const sessionBefore = await sessionOf();
  const workNotices = async () => { const board = await api('GET', `/projects/${project.id}/team`); return { notices: board.notices, siteMap: board.siteMap, entries: board.entries }; };
  const noticesBefore = await workNotices();
  console.log(`  (the member's session before the round table: ${sessionBefore ?? 'none'})`);

  // ---- planning ------------------------------------------------------------------------------
  console.log('Round table: planning');
  await $('open-bench').click();
  await $('bench').waitFor();
  await $('bench-round-tables').click();
  await $('round-tables').waitFor();
  await $('rt-new').click();
  await $('rt-plan').waitFor();
  assert.equal(await $('rt-seat-form').count(), 3);
  assert.match(await $('rt-estimate').innerText(), /10/);
  await $('rt-topic').fill('存檔要用 JSON 還是二進位？');
  assert.equal(await $('rt-by-step').isChecked(), true);
  await $('rt-extra-outside').check();
  await $('rt-outside').waitFor();
  assert.deepEqual(await $('rt-outside').locator('option').allTextContents(), ['Antigravity CLI']);
  assert.match(await $('rt-plan').innerText(), /整場的討論與附上的資料會送給這一家/);
  // The agy stand-in is a batch file and cannot take a prompt with line breaks: Codex is asked instead.
  await $('rt-seat-form').nth(2).locator('select').first().selectOption('claude-code');
  await $('rt-outside').selectOption('codex');
  await $('rt-extra-failure').check();
  assert.match(await $('rt-estimate').innerText(), /14/);
  passed('roundtable 3.5', 'the plan: topic, three seats (two Claude Code, one Codex), moderator, budget, and the estimated number of CLI calls');
  await shot('51-rt-plan');
  await $('rt-start').click();

  // ---- under way: chime in during round 2 ----------------------------------------------------
  console.log('Round table: under way');
  const paused = (round) => page.locator(`[data-testid="rt-table"][data-round="${round}"][data-paused="true"]`).waitFor({ timeout: 30_000 });
  await paused(1);
  const points = page.locator('[data-testid="rt-point"]');
  assert.equal(await points.count(), 6);
  for (const one of await points.all()) assert.equal((await one.locator('[data-testid="rt-cite"], [data-testid="rt-view"]').count()), 1);
  await $('rt-cite').first().click();
  assert.match(await $('rt-quote').innerText(), /改金幣數/);
  passed('6-1', 'every point has a source or 意見; a source shows its words');
  await shot('52a-rt-step-1');
  await points.first().locator('[data-testid="rt-agree"]').click();
  await page.waitForTimeout(400);
  assert.equal(await points.count(), 6);
  await $('rt-next').click();
  await paused(2);
  assert.equal(await page.locator('[data-testid="rt-turn"][data-round="3"]').count(), 0);
  passed('6-2', 'one step at a time: nothing goes on until "next" is pressed');
  await $('rt-chime').fill('請考慮手機版');
  await $('rt-chime-send').click();
  await page.locator('[data-testid="rt-chime"]').and(page.locator('[value=""]')).waitFor();
  passed('roundtable 3.5-4', 'chimed in after round 2');
  // Pin one as decided, one as to do; one point is in one list only.
  await points.nth(0).locator('[data-testid="rt-pin-decided"]').click();
  await $('rt-pins-decided').locator('[data-testid="rt-pin"]').waitFor();
  await points.nth(1).locator('[data-testid="rt-pin-decided"]').click();
  await points.nth(1).locator('[data-testid="rt-pin-todo"]').click();
  await $('rt-pins-todo').locator('[data-testid="rt-pin"]').waitFor();
  assert.equal(await $('rt-pins-decided').locator('[data-testid="rt-pin"]').count(), 1);
  passed('6-3', 'pinned points show on the right at once, each in one list');
  await shot('52-rt-running');
  await $('rt-tab-map').click();
  await $('rt-map').waitFor();
  assert.equal(await $('rt-map-block').count(), await points.count());
  assert.equal(await $('rt-map-line').count(), (await points.count()) - 6);
  await $('rt-map-block').last().click();
  await page.locator('[data-testid="rt-point"][data-hit="true"]').waitFor();
  passed('6-4', 'the argument map joins every critique to what it is about; a block goes to the sentence');
  await shot('52b-rt-map');
  await $('rt-run-all').click();

  await page.locator('[data-testid="rt-table"][data-state="done"]').waitFor({ timeout: 60_000 });
  await $('rt-verdict').waitFor();
  assert.equal(await page.locator('[data-testid="rt-turn"][data-round="6"]').count(), 3);
  assert.equal(await page.locator('[data-testid="rt-turn"][data-round="7"]').count(), 1);
  await shot('52c-rt-map-done');
  await $('rt-tab-sources').click();
  await $('rt-source').first().waitFor();
  await $('rt-tab-pins').click();
  const replies = page.locator('[data-testid="rt-turn"][data-round="3"]');
  assert.equal(await replies.count(), 3);
  for (const text of await replies.allInnerTexts()) assert.match(text, /請考慮手機版/);
  passed('roundtable 3.5-4', 'every seat answered the chime-in in round 3');
  const members = (await api('GET', `/projects/${project.id}/members`)).items;
  assert.equal(members.length, 1);
  assert.equal(await sessionOf(), sessionBefore);
  assert.deepEqual(await workNotices(), noticesBefore);
  passed('roundtable 3.5-1', "no member was added, and the member's session is the same one as before (not started or replaced by the round table); no new work notice or entry on the team board");
  assert.equal(status(), statusBefore);
  passed('roundtable 3.5-6', 'git status of the project is the same as before');
  await $('rt-verdict').scrollIntoViewIfNeeded();
  await shot('53-rt-verdict');

  // ---- the debug view: blind first round ------------------------------------------------------
  await $('rt-debug').check();
  const drafts = await page.locator('[data-testid="rt-turn"][data-round="1"]').evaluateAll((items) => items.map((item) => ({ text: item.querySelector('[data-testid="rt-point"] p').textContent, prompts: [...item.querySelectorAll('[data-testid="rt-prompt"]')].map((pre) => pre.textContent).join('\n') })));
  assert.equal(drafts.length, 3);
  for (const turn of drafts) for (const other of drafts) if (other !== turn) assert.ok(!turn.prompts.includes(other.text));
  passed('roundtable 3.5-2', 'debug view: no round-1 prompt contains another seat\'s draft');
  await page.locator('[data-testid="rt-turn"][data-round="1"]').first().scrollIntoViewIfNeeded();
  await shot('54-rt-debug');
  await $('rt-debug').uncheck();

  // ---- take a point to a scrap ---------------------------------------------------------------
  assert.equal(await page.locator('.rt__talk').evaluate((el) => el.scrollWidth <= el.clientWidth + 1), true);
  const consensus = page.locator('[data-testid="rt-consensus"]').first();
  const pointText = (await consensus.innerText()).split(' ')[0];
  await consensus.locator('[data-testid="rt-take"]').click();
  await $('rt-take-dialog').waitFor();
  await $('rt-take-to').selectOption('scrap');
  await $('rt-take-target').selectOption({ label: '存檔' });
  await shot('55-rt-take');
  await $('rt-take-send').click();
  await $('rt-taken').waitFor();
  await page.keyboard.press('Escape');
  // ---- closing ----------------------------------------------------------------------------------
  await $('rt-close').click();
  await $('rt-closing').waitFor();
  await shot('58-rt-closing');
  await $('rt-close-decided').locator('textarea').fill('長'.repeat(501));
  assert.equal(await $('rt-close-long').innerText(), '這一句 501 字，最多 500 字。');
  assert.equal(await $('rt-close-do').isDisabled(), true);
  await $('rt-close-decided').locator('textarea').fill('第一版用 JSON');
  await page.keyboard.press('Escape');
  await $('rt-closing').waitFor({ state: 'detached' });
  assert.equal(await $('rt-table').count(), 1);
  await $('rt-close').click();
  await $('rt-close-decided').locator('textarea').fill('第一版用 JSON');
  await $('rt-close-decided').locator('select').selectOption(quest.id);
  await $('rt-close-todo').locator('textarea').fill('量一次存檔大小');
  await $('rt-close-do').click();
  await $('rt-said').waitFor();
  assert.match(await $('rt-said').innerText(), /1 張請示單.*1 件差事/);
  assert.doesNotMatch(await $('rt-link').first().innerText(), /個決定/);
  assert.match(await $('rt-link').first().innerText(), /散了/);
  await shot('59-rt-lobby');
  await $('open-quests').click();
  await $('quest-deciding').waitFor();
  assert.ok((await $('quest-title').allInnerTexts()).some((text) => /量一次存檔大小/.test(text)));
  await shot('60-rt-quests');
  await pressDesk(page);
  await $('table-slip').waitFor();
  assert.match(await $('table-slip').innerText(), /第一版用 JSON/);
  assert.equal(await $('table-slip-stamp').isDisabled(), true);
  await shot('61-rt-slip');
  await $('table-slip-take').click();
  await $('table-slip-stamp').click();
  await $('table-slip').waitFor({ state: 'detached' });
  await $('quest-deciding').waitFor({ state: 'detached' });
  await $('desk-close').click();
  const todo = page.locator('[data-testid="quest-row"]', { hasText: '量一次存檔大小' });
  await todo.locator('[data-testid="quest-actions"]').click();
  await page.locator('[data-testid="quest-finish"]').click();
  await until(async () => (await api('GET', '/quests')).items.some((one) => one.title === '量一次存檔大小' && one.acceptedAt));
  const pages = (await api('GET', `/projects/${project.id}/wiki`)).items;
  assert.match(pages[0].titleZh, /圓桌：存檔要用/);
  await until(async () => /決定：第一版用 JSON/.test(JSON.stringify(await api('GET', `/wiki/${pages[0].id}`))));
  await $('open-bench').click();
  await $('bench-round-tables').click();
  assert.match(await $('rt-link').first().innerText(), /帶出 1 個決定/);
  passed('6-5', 'closed: the decision is a request slip that holds its quest until stamped; the to-do a quest in my hands that I can finish; the record a wiki page; the lobby counts only what was stamped');
  // The narrow window: who is there folds, what was said and the pins take turns.
  await $('rt-link').first().click();
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setBounds({ width: 900, height: 640 }));
  await $('rt-flip-right').waitFor();
  await $('rt-flip-right').click();
  await $('rt-tab-map').click();
  await $('rt-map').waitFor();
  await shot('62-rt-narrow-map');
  await $('rt-map-block').first().click();
  await page.locator('[data-testid="rt-point"][data-hit="true"]').waitFor();
  await shot('63-rt-narrow-talk');
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setBounds({ width: 1400, height: 1000 }));
  await $('rt-lobby').click();
  await $('bench-back-to-board').click();
  const scrap = page.locator('[data-testid="scrap"]').first();
  await scrap.waitFor();
  const board = await api('GET', `/projects/${project.id}/bench`);
  const taken = board.piles.find((pile) => pile.name === '存檔').scraps.find((one) => one.origin?.kind === 'roundtable');
  assert.ok(taken);
  assert.equal(taken.origin.kind, 'roundtable');
  assert.ok(pointText.length > 0);
  passed('roundtable 3.5-7', '"take this" made a scrap whose origin is the round table turn');
  await shot('56-rt-scrap');

  // ---- wrap up early ---------------------------------------------------------------------------
  console.log('Round table: wrap up early');
  await $('bench-round-tables').click();
  await $('rt-new').click();
  await $('rt-topic').fill('UI 要不要用圓角？');
  await $('rt-by-step').uncheck();
  await $('rt-start').click();
  await page.locator('[data-testid="rt-table"][data-round="2"]').waitFor({ timeout: 30_000 });
  const asked = Date.now();
  await $('rt-wrap-up').click();
  await page.locator('[data-testid="rt-table"][data-state="done"]').waitFor({ timeout: 30_000 });
  assert.ok(Date.now() - asked < 30_000);
  assert.match(await $('rt-status').innerText(), /2/);
  assert.equal(await page.locator('[data-testid="rt-turn"][data-round="3"]').count(), 0);
  passed('roundtable 3.5-5', `"wrap up now" in round 2: verdict in ${Math.round((Date.now() - asked) / 1000)} s, marked as ended in round 2`);
  await shot('57-rt-ended-early');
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
