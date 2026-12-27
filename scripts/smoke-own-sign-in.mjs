// Claude Code and Codex run on sign-ins made in LUDYN only. Without one nothing starts: the card before the user's own
// start, the card on My Desk for what LUDYN would have started; there is no way to the user's own. At the end nothing new is
// in the user's own .claude and .codex. A temporary folder stands in for the user's (USERPROFILE, HOME) and the CLIs are
// stand-ins (their code is "ok"): nobody is really signed in to anything.
//
//   node scripts/smoke-own-sign-in.mjs [--shots <folder>]

import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import os from 'node:os';
import path from 'node:path';
import { parseArgs } from 'node:util';
import { electron } from './lib/electron.mjs';
import { pressDesk } from './lib/new-look.mjs';

const root = path.resolve(import.meta.dirname, '..');
const { values: options } = parseArgs({ options: { shots: { type: 'string' } } });
const shotsDir = path.resolve(root, options.shots ?? path.join('out', 'shots', 'own-sign-in'));
mkdirSync(shotsDir, { recursive: true });
const work = mkdtempSync(path.join(os.tmpdir(), 'ludyn-own-sign-in-'));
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
const asked = path.join(work, 'asked.jsonl');
const user = path.join(work, 'user');
mkdirSync(path.join(user, '.claude'), { recursive: true });
// Windows' own folders under it: Electron stops at its start without them.
for (const folder of ['Documents', 'Desktop', 'Downloads', 'AppData/Roaming', 'AppData/Local']) mkdirSync(path.join(user, folder), { recursive: true });
writeFileSync(path.join(user, '.claude', 'CLAUDE.md'), '# mine\n');
for (const [file, persona, more] of [['claude', 'claude', [`set "FAKECLI_RECORD=${record}"`, `set "FAKECLI_ASKED=${asked}"`, `set "FAKECLI_KEEPS=1"`]], ['codex', 'codex', [`set "FAKECLI_RECORD=${record}"`, `set "FAKECLI_ASKED=${asked}"`, `set "FAKECLI_KEEPS=1"`]], ['agy', 'agy', []]]) writeFileSync(path.join(bin, `${file}.cmd`), ['@echo off', `set "FAKECLI_PERSONA=${persona}"`, ...more, `"${process.execPath}" "${fakeCli}" %*`, ''].join('\r\n'));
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

const card = () => $('own-sign-in');
const ownOf = async (cli) => (await api('GET', '/sign-ins/own')).items.find((one) => one.cli === cli);
const chosen = async (cli = 'claude-code') => (await ownOf(cli)).chosen;
const byName = (name) => page.locator('[data-testid="member-select"]').filter({ hasText: name }).first();
const box = () => page.locator('[data-testid="composer"] textarea').first();

/** Every word in it stands out from what is behind it (4.5 to 1). */
const readable = async (testId) => {
  const faint = await page.evaluate((id) => {
    const rgb = (value) => (value.match(/[\d.]+/g) ?? []).map(Number);
    const light = ([r, g, b]) => [r, g, b].map((one) => one / 255).map((one) => (one <= 0.03928 ? one / 12.92 : ((one + 0.055) / 1.055) ** 2.4)).reduce((sum, one, at) => sum + one * [0.2126, 0.7152, 0.0722][at], 0);
    const behind = (el) => { for (let at = el; at; at = at.parentElement) { const colour = rgb(getComputedStyle(at).backgroundColor); if (colour.length === 3 || colour[3] === 1) return colour; if (getComputedStyle(at).backgroundImage !== 'none') return null; } return [255, 255, 255]; };
    return [...document.querySelectorAll(`[data-testid="${id}"] :is(h1,h2,h3,p,small,label)`)].filter((el) => el.textContent.trim() !== '').map((el) => { const back = behind(el); if (!back) return null; const [a, b] = [light(rgb(getComputedStyle(el).color)), light(back)].sort((x, y) => y - x); return { text: el.textContent.trim().slice(0, 24), ratio: Math.round(((a + 0.05) / (b + 0.05)) * 10) / 10 }; }).filter((one) => one && one.ratio < 4.5);
  }, testId);
  assert.deepEqual(faint, [], 'words that cannot be read');
};

/** Every conversation kept under a folder of a CLI's: Claude Code's projects, Codex's sessions. */
const kept = (folder) => ['projects', 'sessions'].flatMap((name) => (existsSync(path.join(folder, name)) ? readdirSync(path.join(folder, name), { recursive: true }).filter((file) => String(file).endsWith('.jsonl')) : []));
const theirs = path.join(user, '.claude');
const mine = () => [...kept(theirs), ...kept(path.join(user, '.codex'))];

let exitCode = 0;
try {
  const env = { ...process.env, LOCALAPPDATA: path.join(work, 'localappdata'), USERPROFILE: user, HOME: user };
  for (const name of ['ELECTRON_RENDERER_URL', 'CODEX_HOME', 'CLAUDE_CONFIG_DIR']) delete env[name];
  app = await electron.launch({ asksWhere: true, executablePath: createRequire(import.meta.url)('electron'), args: [root, `--profile=${profile}`], env, timeout: 60_000 });
  page = await app.firstWindow({ timeout: 30_000 });
  await live();
  await page.evaluate(() => document.fonts.ready);
  await size(1366, 768);
  access = await page.evaluate(() => window.ludynShell.getApiAccess());
  const projectId = (await api('POST', '/projects', { folderPath: game })).id;
  const add = (name, more = {}) => api('POST', `/projects/${projectId}/members`, { roleId: 'engineer', cli: 'claude-code', name, ...more });
  const [first, second] = [await add('栩行'), await add('千螢')];
  await api('PATCH', '/workspace', { activeProjectId: projectId });
  await page.reload();
  await live();
  if (await $('project-list-page').isVisible()) await page.locator('[data-testid="project-cards"] > li').filter({ hasText: '城堡遊戲' }).locator('[data-testid="open-project"]').click();
  await $('pane').first().waitFor({ timeout: 20_000 });

  // 1. The user's own start: the card, with one way on. Closed, nothing starts and the words stay.
  await byName('栩行').click();
  await box().fill('先看一下專案');
  await box().press('Control+Enter');
  await card().waitFor();
  assert.match(await card().innerText(), /先登入 Claude Code 的「LUDYN 專用」[\s\S]*不會出現在你自己的 Claude Code 清單裡[\s\S]*乾淨的設定[\s\S]*先不要[\s\S]*登入 LUDYN 專用/);
  assert.equal(await card().locator('button, input, select').count(), 2, 'one way on and one way out');
  await shot('01-sign-in-first');
  await readable('own-sign-in');
  await $('own-sign-in-later').click();
  await card().waitFor({ state: 'detached' });
  await page.waitForTimeout(800);
  assert.deepEqual([starts().length, await chosen(), await box().inputValue(), await page.locator('[role="alert"]').count()], [0, '', '先看一下專案', 0]);
  passed('the user\'s start asks for LUDYN\'s own sign-in and offers no other way; put off, nothing starts and the message stays');

  // 2. What LUDYN starts by itself: refused, and a card on My Desk says who waits.
  await api('POST', `/members/${second.id}/quests`, { title: '修城門', text: '修城門' });
  await assert.rejects(api('POST', `/members/${second.id}/sessions`, { mode: 'fresh' }), /409.*claude_sign_in_needed/);
  await pressDesk(page);
  const paper = $('desk-sign-in');
  await paper.waitFor();
  assert.match(await paper.innerText(), /要先登入 Claude Code 的「LUDYN 專用」[\s\S]*千螢在等你登入，登入好就會開始。[\s\S]*LUDYN 裡還沒有登入 Claude Code/);
  await $('desk-close').click();
  await $('open-desk').first().click();
  await page.locator('[data-testid="desk-sign-in"][data-spot="front"]').waitFor({ timeout: 10_000 });
  await page.waitForTimeout(700);
  await shot('02-on-the-desk');
  await readable('desk-sign-in');
  assert.equal(starts().length, 0);
  passed('what LUDYN starts by itself does not start either: My Desk says who waits');

  // 3. Signed in from the desk: not finished, nothing changes; finished, who waited starts by itself.
  await $('desk-sign-in-go').click();
  await card().waitFor();
  await $('own-sign-in-go').click();
  await $('sign-in-dialog').waitFor();
  await typeCode('wrong');
  await result('out');
  assert.equal(starts().length, 0, 'not signed in: nothing starts');
  await $('sign-in-again').click();
  await result('open');
  await typeCode('ok');
  await result('in');
  await $('sign-in-note').waitFor();
  await shot('03-signed-in');
  await readable('sign-in-dialog');
  await $('sign-in-close').click();
  await untilStarted(1);
  const own = await ownOf('claude-code');
  const its = path.join(profile, 'sign-ins', own.chosen);
  assert.deepEqual([own.needed, (await api('GET', `/members/${first.id}`)).signIn, (await api('GET', `/members/${second.id}`)).signIn], [null, own.chosen, own.chosen]);
  assert.equal(starts()[0].env.CLAUDE_CONFIG_DIR, its);
  await $('desk-sign-in').waitFor({ state: 'detached' });
  assert.equal(existsSync(path.join(its, 'CLAUDE.md')), false, 'nothing of the user\'s comes along by itself');
  passed('a sign-in that fails changes nothing; one that works is used by everybody, and the member that waited starts by itself');

  // 4. Codex the same way; then her and a round table with both: all in LUDYN's folders, and the user's stay empty.
  await $('desk-close').click();
  await $('open-crew').first().click();
  await byName('栩行').click();
  await box().press('Control+Enter');
  await untilStarted(2);
  assert.equal(await card().count(), 0, 'asked once');
  const coder = await add('朔真', { cli: 'codex' });
  await byName('朔真').click();
  await box().fill('你好');
  await box().press('Control+Enter');
  await card().waitFor();
  assert.match(await card().innerText(), /先登入 Codex 的「LUDYN 專用」[\s\S]*你的 Codex 帳號/);
  await shot('04-codex');
  await $('own-sign-in-go').click();
  await $('sign-in-dialog').waitFor();
  await typeCode('ok');
  await result('in');
  await $('sign-in-then').click();
  await untilStarted(3);
  const itsCodex = path.join(profile, 'sign-ins', await chosen('codex'));
  assert.equal((await api('GET', `/members/${coder.id}`)).signIn, await chosen('codex'));
  await $('open-outside').click();
  await $('outside-box').fill('早安');
  await $('outside-send').click();
  await untilStarted(4);
  await $('outside-close').click();
  const table = await api('POST', `/projects/${projectId}/round-tables`, { topic: '存檔用什麼格式？', seats: [{ cli: 'claude-code', stance: 'programmer' }, { cli: 'codex', stance: 'player' }], moderatorCli: 'claude-code', budget: { rounds: 1, minutes: 2, words: 100 } });
  for (let waited = 0; (await api('GET', `/round-tables/${table.id}`)).state === 'running' && waited < 60_000; waited += 500) await page.waitForTimeout(500);
  const all = readFileSync(asked, 'utf8').trim().split('\n').map((line) => JSON.parse(line));
  const of = (persona) => all.filter((one) => one.persona === persona);
  assert.ok(of('claude').some((one) => one.args[0] === '-p') && of('codex').some((one) => one.args.includes('exec') && one.args.includes('--ephemeral')), 'the round table ran, with both');
  assert.deepEqual([[...new Set(of('claude').map((one) => one.folder))], [...new Set(of('codex').map((one) => one.folder))]], [[its], [itsCodex]], 'every start, the questions about version and sign-in included');
  assert.deepEqual(mine(), [], 'no conversation in the user\'s own .claude and .codex');
  assert.deepEqual([kept(its).length, kept(itsCodex).length], [3, 1], 'the members\' and hers are in LUDYN\'s; the round table kept none');
  passed(`members on both, the one outside and a round table: ${all.length} starts, all in LUDYN's folders; the user's own .claude/projects and .codex/sessions have nothing new`);

  // 5. Signed out there: refused again; nothing falls back.
  const before = starts().length;
  const third = await add('祈澄');
  assert.equal(third.signIn, own.chosen);
  rmSync(path.join(its, 'fake-signed-in.json'));
  await api('POST', '/sign-ins/check', { id: own.chosen, again: true }).catch(() => undefined);
  await byName('祈澄').click();
  await box().fill('你好');
  await box().press('Control+Enter');
  await card().waitFor({ timeout: 20_000 });
  await page.keyboard.press('Escape');
  await card().waitFor({ state: 'detached' });
  assert.equal(starts().length, before);
  assert.deepEqual(mine(), []);
  writeFileSync(path.join(its, 'fake-signed-in.json'), '{}');
  passed('signed out: the card again, nothing starts');

  // 6. Settings: what was signed in to in LUDYN, and nothing that means the user's own. agy stays as it is.
  await openSettings();
  for (const cli of ['claude-code', 'codex']) {
    const section = page.locator(`[data-testid="sign-ins-cli"][data-cli="${cli}"]`);
    // The page is drawn a moment before its list is read.
    await section.locator('[data-testid="sign-in"]').first().waitFor({ timeout: 10_000 });
    assert.deepEqual(await section.locator('[data-testid="sign-in"]').evaluateAll((all) => all.map((one) => one.dataset.name)), ['LUDYN 專用']);
    assert.equal(await section.locator('select').count(), 0, 'one sign-in: nothing to choose');
  }
  assert.doesNotMatch(await $('sign-ins').innerText(), /我原本的|用你原本/);
  assert.equal(await page.locator('[data-testid="sign-ins-cli"][data-cli="antigravity"] [data-testid="sign-in"]').count(), 1);
  await shot('05-settings');
  passed('settings: only the sign-ins made in LUDYN; no choice means the user\'s own');

  // 7. The card in the dark, narrow and in English.
  rmSync(path.join(its, 'fake-signed-in.json'));
  await api('POST', '/sign-ins/check', { id: own.chosen, again: true });
  await $('open-crew').first().click();
  const again = async (name) => {
    await byName('祈澄').click();
    await box().fill('你好');
    await box().press('Control+Enter');
    await card().waitFor();
    await shot(name);
    await readable('own-sign-in');
  };
  await size(860, 700);
  await api('PATCH', '/settings?scope=global', { values: { 'appearance.theme': 'dark' } });
  await page.waitForTimeout(600);
  await again('06-dark-860');
  assert.ok(await page.evaluate(() => { const box = document.querySelector('[data-testid="own-sign-in"]'); return box.scrollWidth <= box.clientWidth + 1; }), 'nothing is cut off at 860 wide');
  await page.keyboard.press('Escape');
  await card().waitFor({ state: 'detached' });
  await api('PATCH', '/settings?scope=global', { values: { 'appearance.theme': 'light', 'language.interface': 'en' } });
  await page.waitForTimeout(1000);
  await again('07-english');
  await page.keyboard.press('Escape');
  assert.deepEqual([starts().length, mine()], [before, []]);
  passed('dark, 860 wide and English fit; at the end nothing new is in the user\'s own .claude and .codex');
} catch (error) {
  exitCode = 1;
  console.error(error);
  await page?.screenshot({ path: path.join(shotsDir, 'zz-failure.png'), timeout: 5000 }).catch(() => {});
} finally {
  const started = app?.process();
  await Promise.race([app?.close().catch(() => {}), new Promise((resolve) => setTimeout(resolve, 15_000))]);
  if (started && started.exitCode === null) started.kill();
}
console.log(exitCode === 0 ? `own sign-in: ${step} steps ok` : 'own sign-in: FAILED');
process.exit(exitCode);
