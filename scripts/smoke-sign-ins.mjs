// Signing the CLIs in from LUDYN, and two accounts of one CLI at the same time: the strip in a member's pane, the CLI's
// own sign-in in a terminal, settings › 登入, choosing a member's sign-in, and the applicants at the door. A temporary
// profile; the CLIs are stand-ins (their code is "ok"), nobody is really signed in to anything.
//
//   node scripts/smoke-sign-ins.mjs [--shots <folder>]

import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import os from 'node:os';
import path from 'node:path';
import { parseArgs } from 'node:util';
import { signedIn, signedInFolder } from '../tests/fixtures/signed-in.mjs';
import { electron } from './lib/electron.mjs';

const root = path.resolve(import.meta.dirname, '..');
const { values: options } = parseArgs({ options: { shots: { type: 'string' } } });
const shotsDir = path.resolve(root, options.shots ?? path.join('out', 'shots', 'sign-ins'));
mkdirSync(shotsDir, { recursive: true });
const work = mkdtempSync(path.join(os.tmpdir(), 'ludyn-sign-ins-'));
let step = 0;
const passed = (text) => console.log(`  ok ${String(++step).padStart(2)}  ${text}`);

const game = path.join(work, 'projects', '城堡遊戲');
mkdirSync(game, { recursive: true });
const profile = path.join(work, 'profile');
mkdirSync(profile, { recursive: true });
const fakeCli = path.join(root, 'tests', 'fixtures', 'fake-cli.mjs');
const bin = path.join(work, 'bin');
mkdirSync(bin);
const record = path.join(work, 'started');
// Claude Code starts signed out, the other two signed in.
signedIn(profile);
const firstFolder = signedInFolder(profile, 'claude-code');
rmSync(path.join(firstFolder, 'fake-signed-in.json'));
for (const [file, persona, more] of [['claude', 'claude', [`set "FAKECLI_RECORD=${record}"`]], ['codex', 'codex', []], ['agy', 'agy', []]]) writeFileSync(path.join(bin, `${file}.cmd`), ['@echo off', `set "FAKECLI_PERSONA=${persona}"`, ...more, `"${process.execPath}" "${fakeCli}" %*`, ''].join('\r\n'));
writeFileSync(path.join(profile, 'settings.jsonc'), JSON.stringify({ 'language.interface': 'zh-TW', 'cli.claudeCodePath': path.join(bin, 'claude.cmd'), 'cli.codexPath': path.join(bin, 'codex.cmd'), 'cli.antigravityPath': path.join(bin, 'agy.cmd') }, null, 2));
const starts = () => readdirSync(work).filter((file) => file.startsWith('started.') && file.endsWith('.json')).sort().map((file) => JSON.parse(readFileSync(path.join(work, file), 'utf8')));

let app;
let page;
let access;
async function api(method, route, body) {
  const response = await fetch(access.baseUrl + route, { method, headers: { Authorization: `Bearer ${access.token}`, ...(body === undefined ? {} : { 'Content-Type': 'application/json' }) }, body: body === undefined ? undefined : JSON.stringify(body) });
  const text = await response.text();
  if (!response.ok) throw new Error(`${method} ${route} -> ${response.status} ${text}`);
  return text ? JSON.parse(text) : undefined;
}
const $ = (testId) => page.locator(`[data-testid="${testId}"]`);
const live = () => page.locator('[data-testid="connection"][data-state="live"][data-ready="true"]').waitFor({ timeout: 20_000 });
const shot = async (name) => {
  // The user's name never goes into a picture.
  await page.evaluate((user) => {
    const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
    for (let node = walker.nextNode(); node; node = walker.nextNode()) if (node.nodeValue.includes(user)) node.nodeValue = node.nodeValue.split(user).join('<user>');
  }, os.userInfo().username);
  await page.mouse.move(0, 0);
  await page.waitForTimeout(400);
  await page.screenshot({ path: path.join(shotsDir, `${name}.png`) });
};
const size = (width, height) =>
  app.evaluate(({ BrowserWindow }, [w, h]) => {
    const window = BrowserWindow.getAllWindows()[0];
    window.setPosition(20, 10);
    window.setContentSize(w, h);
  }, [width, height]);
/** What the user does in the terminal: click it, type the code, press Enter. */
const typeCode = async (code) => {
  const terminal = $('sign-in-dialog').locator('[data-testid="run-sheet-terminal"]');
  await page.waitForFunction((el) => {
    const buffer = el.terminal?.buffer.active;
    return buffer && Array.from({ length: buffer.length }, (_, at) => buffer.getLine(at)?.translateToString(true) ?? '').join('\n').includes('Paste the code here');
  }, await terminal.elementHandle(), { timeout: 15_000 });
  await terminal.click();
  await page.keyboard.type(code);
  await page.keyboard.press('Enter');
};
const result = (state) => page.locator(`[data-testid="sign-in-result"][data-state="${state}"]`).waitFor({ timeout: 15_000 });
const openSettings = async () => {
  if ((await $('settings-page').count()) === 0) await $('open-settings').click();
  await $('settings-tab-signIns').click();
  await $('sign-ins').waitFor();
};
/** The CLI's own record of its start comes a moment after the window shows it. */
const untilStarted = async (count) => {
  for (let waited = 0; starts().length < count && waited < 15_000; waited += 200) await page.waitForTimeout(200);
  assert.equal(starts().length, count, 'members started');
};
const claude = () => page.locator('[data-testid="sign-ins-cli"][data-cli="claude-code"]');

let exitCode = 0;
try {
  const env = { ...process.env, LOCALAPPDATA: path.join(work, 'localappdata') };
  delete env.ELECTRON_RENDERER_URL;
  delete env.CLAUDE_CONFIG_DIR;
  delete env.CODEX_HOME;
  app = await electron.launch({ executablePath: createRequire(import.meta.url)('electron'), args: [root, `--profile=${profile}`], env, timeout: 60_000 });
  page = await app.firstWindow({ timeout: 30_000 });
  await live();
  await page.evaluate(() => document.fonts.ready);
  await size(1366, 768);
  access = await page.evaluate(() => window.ludynShell.getApiAccess());
  const projectId = (await api('POST', '/projects', { folderPath: game })).id;
  const first = await api('POST', `/projects/${projectId}/members`, { roleId: 'engineer', cli: 'claude-code', name: '栩行' });
  await api('PATCH', '/workspace', { activeProjectId: projectId });
  await page.reload();
  await live();
  if (await $('project-list-page').isVisible()) await page.locator('[data-testid="project-cards"] > li').filter({ hasText: '城堡遊戲' }).locator('[data-testid="open-project"]').click();
  await $('pane').first().waitFor({ timeout: 20_000 });

  // 1. The member's pane says so, and signing in is one press away.
  await $('signed-out').waitFor({ timeout: 20_000 });
  assert.match(await $('signed-out').innerText(), /Claude Code 的「LUDYN 專用」還沒登入/);
  await shot('01-pane-not-signed-in');
  passed('a member whose CLI is signed out says so, with 登入 beside it');
  await $('signed-out-sign-in').click();
  await $('sign-in-dialog').waitFor();
  await typeCode('wrong');
  await result('out');
  assert.equal(await $('sign-in-then').count(), 0);
  passed('a sign-in that did not work says so and offers another try');
  await $('sign-in-again').click();
  await result('open');
  await shot('02-signing-in');
  await typeCode('ok');
  await result('in');
  await shot('03-signed-in');
  await $('sign-in-then').click();
  await $('signed-out').waitFor({ state: 'detached' });
  await page.waitForFunction(() => document.querySelector('[data-testid="talk-not-heard"]'), null, { timeout: 20_000 });
  await untilStarted(1);
  await shot('04-started');
  passed('signed in: the strip goes, and the member starts from the same window');

  // 2. Settings: a second account of the same CLI, both signed in at once.
  await openSettings();
  // The tab is drawn before its list has been read.
  await claude().locator('[data-testid="sign-in"][data-state="in"]').waitFor();
  assert.deepEqual(await claude().locator('[data-testid="sign-in-state"]').allInnerTexts(), ['已登入']);
  await page.locator('[data-testid="sign-ins-cli"][data-cli="codex"] [data-testid="sign-in"][data-state="in"]').waitFor();
  assert.equal(await $('sign-in-one-only').count(), 1, 'only Antigravity CLI has one account at a time');
  assert.equal(await page.locator('[data-testid="sign-ins-cli"][data-cli="antigravity"] [data-testid="sign-in-add"]').count(), 0);
  await claude().locator('[data-testid="sign-in-add"]').click();
  await $('sign-in-name').fill('公司');
  await shot('05-settings-adding');
  await $('sign-in-save').click();
  await $('sign-in-dialog').waitFor();
  await typeCode('ok');
  await result('in');
  await $('sign-in-close').click();
  await claude().locator('[data-testid="sign-in"][data-name="公司"][data-state="in"]').waitFor();
  assert.deepEqual(await claude().locator('[data-testid="sign-in-state"]').allInnerTexts(), ['已登入', '已登入']);
  await shot('06-settings-two-accounts');
  passed('two Claude Code accounts are signed in at the same time');

  // 3. A member on the second one, beside the first on the first.
  const second = await api('POST', `/projects/${projectId}/members`, { roleId: 'tester', cli: 'claude-code', name: '千螢' });
  await $('open-crew').first().click();
  const card = page.locator(`[data-testid="member-card"][data-member="${second.id}"], [data-member="${second.id}"]`).first();
  await card.click();
  const pane = page.locator(`[data-testid="pane"][data-member="${second.id}"]`);
  await pane.waitFor();
  await pane.locator('[data-testid="member-more"]').click();
  await page.locator('[data-testid="edit-member"]').click();
  await $('member-sign-in').selectOption({ label: '公司' });
  await $('member-sign-in').scrollIntoViewIfNeeded();
  await shot('07-member-chooses');
  await $('member-save').click();
  await $('member-dialog').waitFor({ state: 'detached' });
  await api('POST', `/members/${second.id}/sessions`, { mode: 'fresh' });
  await untilStarted(2);
  const folders = starts().map((one) => one.env.CLAUDE_CONFIG_DIR ?? '');
  assert.deepEqual([folders[0], existsSync(path.join(folders[1], 'fake-signed-in.json')), folders[1] !== folders[0]], [firstFolder, true, true], 'each on an account of its own');
  const both = (await api('GET', `/projects/${projectId}/members`)).items;
  assert.deepEqual(both.map((member) => [member.id === first.id, member.now.running, member.signInName]), [[true, true, 'LUDYN 專用'], [false, true, '公司']]);
  await page.locator('[data-testid="badge-sign-in"]', { hasText: '公司' }).first().waitFor();
  await shot('08-two-members-two-accounts');
  passed('two members run side by side, each on its own account, with its name on the card');

  // 4. In use: not to be removed. Then dark, narrow and English.
  await openSettings();
  assert.ok(await claude().locator('[data-testid="sign-in"][data-name="公司"] [data-testid="sign-in-remove"]').isDisabled());
  await api('PATCH', '/settings?scope=global', { values: { 'appearance.theme': 'dark' } });
  await page.waitForTimeout(500);
  await shot('09-settings-dark');
  await size(860, 700);
  await page.waitForTimeout(500);
  assert.ok(await page.evaluate(() => { const box = document.querySelector('[data-testid="sign-ins"]'); return box.scrollWidth <= box.clientWidth + 1; }), 'nothing is cut off at 860 wide');
  await shot('10-settings-860');
  await api('PATCH', '/settings?scope=global', { values: { 'language.interface': 'en' } });
  await $('settings-tab-signIns').filter({ hasText: 'Sign-ins' }).waitFor();
  await shot('11-settings-english');
  await size(1366, 768);
  await api('PATCH', '/settings?scope=global', { values: { 'language.interface': 'zh-TW', 'appearance.theme': 'light' } });
  passed('a sign-in in use cannot be removed; dark, 860 wide and English fit');

  // Antigravity CLI's one sign-in is the user's own terminal's too: changing its account is asked first.
  const defaultRow = page.locator('[data-testid="sign-ins-cli"][data-cli="antigravity"]').locator('[data-testid="sign-in"]').first();
  await defaultRow.locator('[data-testid="sign-in-open"]').click();
  await $('sign-in-other-sure').waitFor();
  assert.match(await $('sign-in-other-sure').innerText(), /這會換掉這台電腦上 Antigravity CLI 原本的帳號/);
  await shot('13-change-account-asked');
  await $('sign-in-other-cancel').click();
  await $('sign-in-other-sure').waitFor({ state: 'detached' });
  assert.equal(await $('sign-in-dialog').count(), 0);
  assert.ok((await api('GET', '/sign-ins')).items.every((one) => !one.open), 'nothing was started');
  await defaultRow.locator('[data-testid="sign-in-open"]').click();
  await $('sign-in-other-go').click();
  await $('sign-in-dialog').waitFor();
  await result('open');
  await $('sign-in-close').click();
  await claude().locator('[data-testid="sign-in"][data-name="公司"] [data-testid="sign-in-open"]').click();
  await $('sign-in-dialog').waitFor();
  assert.equal(await $('sign-in-other-sure').count(), 0, 'one of LUDYN\'s own is changed without asking');
  await result('open');
  await $('sign-in-close').click();
  passed('changing the account of the one sign-in agy has is asked first');

  // 5. Freed, it can be removed, and its folder goes.
  for (const member of both) {
    await api('DELETE', `/sessions/${member.session.id}`);
  }
  for (let waited = 0; waited < 15_000 && (await api('GET', `/projects/${projectId}/members`)).items.some((member) => member.now.running); waited += 200) await page.waitForTimeout(200);
  await api('PATCH', `/members/${second.id}`, { signIn: '' });
  await claude().locator('[data-testid="sign-in"][data-name="公司"] [data-testid="sign-in-remove"]:not([disabled])').click();
  await page.locator('[data-testid="ask-yes"]').click();
  await claude().locator('[data-testid="sign-in"][data-name="公司"]').waitFor({ state: 'detached' });
  assert.equal(existsSync(folders[1]), false);
  passed('freed, it is removed with its folder');

  // 6. The applicants at the door: signed out is said there too.
  rmSync(path.join(firstFolder, 'fake-signed-in.json'));
  await api('POST', '/sign-ins/check', { cli: 'claude-code', again: true });
  for (const member of both) await api('DELETE', `/members/${member.id}`);
  await $('open-crew').first().click();
  // An empty project seats one member by itself, once.
  let seated = [];
  for (let waited = 0; seated.length === 0 && waited < 15_000; waited += 200) {
    await page.waitForTimeout(200);
    seated = (await api('GET', `/projects/${projectId}/members`)).items;
  }
  await api('DELETE', `/members/${seated[0].id}`);
  await $('first-screen').waitFor();
  await page.locator('[data-testid="applicant"][data-cli="claude-code"] [data-testid="applicant-sign-in"]').waitFor();
  assert.equal(await $('applicant-signed-out').count(), 1, 'the two signed in say nothing');
  await shot('12-at-the-door');
  await $('applicant-sign-in').click();
  await $('own-sign-in-go').click();
  await $('sign-in-dialog').waitFor();
  await typeCode('ok');
  await result('in');
  await $('sign-in-close').click();
  await $('applicant-signed-out').waitFor({ state: 'detached' });
  passed('at the door: the one signed out says so and can be signed in there');
} catch (error) {
  exitCode = 1;
  console.error('smoke-sign-ins FAILED:', error);
  if (page) await page.screenshot({ path: path.join(shotsDir, 'failed.png') }).catch(() => undefined);
} finally {
  await app?.close().catch(() => undefined);
  rmSync(work, { recursive: true, force: true, maxRetries: 5, retryDelay: 500 });
}
console.log(exitCode === 0 ? `${step} checks passed. Pictures: ${shotsDir}` : 'FAILED');
process.exit(exitCode);
