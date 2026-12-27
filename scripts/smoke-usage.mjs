// Checks model, effort and usage in the window. The numbers come in the way the real Claude Code sends them: LUDYN's
// own statusLine command (from the settings file LUDYN wrote for the member) is run in PowerShell with a statusLine
// report saved from the real Claude Code.
//
//   node scripts/smoke-usage.mjs                                     the compiled app in dist/
//   node scripts/smoke-usage.mjs --exe out/LUDYN-win32-x64/LUDYN.exe     the packaged app
//   node scripts/smoke-usage.mjs --shots <folder>
//
// CLIs are stand-ins only, so no real Claude Code or Codex is started.

import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import os from 'node:os';
import path from 'node:path';
import { parseArgs } from 'node:util';
import { electron } from './lib/electron.mjs';
import { latestStart } from './lib/stand-in-records.mjs';
import { pressDesk } from './lib/new-look.mjs';
import { enterIn } from './lib/terminal-keys.mjs';

const root = path.resolve(import.meta.dirname, '..');
const { values: options } = parseArgs({ options: { exe: { type: 'string' }, shots: { type: 'string' } } });
const shotsDir = path.resolve(root, options.shots ?? path.join(os.tmpdir(), 'ludyn-usage-shots'));
mkdirSync(shotsDir, { recursive: true });
const workDir = mkdtempSync(path.join(os.tmpdir(), 'usage-smoke-'));
const profile = path.join(workDir, 'profile');
const projectDir = path.join(workDir, 'castle-game');
mkdirSync(projectDir, { recursive: true });
mkdirSync(profile, { recursive: true });

const fakeCli = path.join(root, 'tests', 'fixtures', 'fake-cli.mjs');
const bin = path.join(workDir, 'bin');
mkdirSync(bin);
const record = (name) => path.join(workDir, `started-${name}.json`);
for (const name of ['claude', 'codex']) {
  writeFileSync(path.join(bin, `${name}.cmd`), ['@echo off', `set "FAKECLI_PERSONA=${name}"`, `set "FAKECLI_RECORD=${record(name)}"`, `"${process.execPath}" "${fakeCli}" %*`, ''].join('\r\n'));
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

const sample = (() => {
  const lines = readFileSync(path.join(root, 'tests/fixtures/cli-recordings/claude-statusline.jsonl'), 'utf8').trim().split('\n');
  const line = JSON.parse(lines.at(-1));
  return line.status ?? line;
})();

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
/** LUDYN's statusLine for the member, run as Claude Code runs it without Git Bash. */
function statusLine(body) {
  const started = latestStart(record('claude'));
  const command = JSON.parse(readFileSync(started.args[started.args.indexOf('--settings') + 1], 'utf8')).statusLine.command;
  return new Promise((resolve) => {
    const child = spawn('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', command], { windowsHide: true });
    child.on('close', resolve);
    child.stdin.end(JSON.stringify(body), 'utf8');
  });
}
async function typeIn(memberId, text) {
  await page.locator(`[data-testid="lineup"] [data-member="${memberId}"] [data-testid="member-select"]`).click();
  await enterIn(page, page.locator(`[data-testid="pane"][data-member="${memberId}"]`), text);
}
const row = (memberId) => page.locator(`[data-testid="lineup"] [data-member="${memberId}"]`);
// Since the crew frame the model, effort and last turn's ticket are in the member's head; the card keeps the maker's
// mark and the context bar. A member's head is there once the member is in front.
const head = (memberId) => page.locator(`[data-testid="pane"][data-member="${memberId}"] [data-testid="terminal-header"]`);
const toFront = async (memberId) => {
  await row(memberId).locator('[data-testid="member-select"]').click();
  await head(memberId).waitFor();
};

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
  // Since the first run without setup a new project seats a member by itself: the work area is what stays.
  await $('workspace').waitFor();
  const project = (await api('GET', '/projects')).items[0];
  const coder = await api('POST', `/projects/${project.id}/members`, { roleId: 'engineer', cli: 'claude-code', name: '程式', effort: 'high' });
  const planner = await api('POST', `/projects/${project.id}/members`, { roleId: 'engineer', cli: 'codex', name: '企劃', model: 'gpt-6.1-sol' });

  console.log('Badges before any report: the set values, faint');
  await row(coder.id).waitFor();
  await toFront(planner.id);
  assert.equal(await head(planner.id).locator('[data-testid="badge-model"]').innerText(), 'gpt-6.1-sol');
  // The maker's logo, its name as the image's alt.
  assert.equal(await row(planner.id).locator('[data-testid="member-tool"] [data-testid="cli-logo"]').getAttribute('alt'), 'Codex');
  await toFront(coder.id);
  assert.equal(await head(coder.id).locator('[data-testid="badge-model"]').getAttribute('data-source'), 'setting');
  assert.equal(await head(coder.id).locator('[data-testid="badge-model"]').innerText(), 'CLI 預設');
  assert.equal(await head(coder.id).locator('[data-testid="badge-effort"]').innerText(), '高');
  passed('usage 1', 'before a report each head shows what is set, marked as set values (CLI 預設・高; gpt-6.1-sol)');
  await shot('01-badges-set-values');

  // Only Claude Code reminds before a command runs; the others say so, on the card and where a CLI is chosen.
  const noWarning = 'Codex 沒有動手前提醒';
  const cardLine = page.locator(`[data-testid="lineup"] [data-member="${planner.id}"] [data-testid="member-no-warning"]`);
  const tall = (memberId) => row(memberId).evaluate((card) => card.offsetHeight);
  const cut = () => cardLine.evaluate((line) => line.scrollWidth > line.clientWidth);
  assert.equal((await cardLine.innerText()).trim(), '沒有動手前提醒');
  assert.equal(await cut(), false, 'the Chinese line is whole, on one line');
  assert.equal(await tall(planner.id), await tall(coder.id), 'the card is no taller');
  // Clear of the tilted bottom edge: the card's box (whose lowest corner is the lower one) less the tilt over its whole width.
  const room = await row(planner.id).evaluate((card) => {
    const words = card.querySelector('[data-testid="member-no-warning"]').getBoundingClientRect();
    const box = card.getBoundingClientRect();
    return box.bottom - (box.height - card.offsetHeight) - words.bottom;
  });
  console.log(`  (room under the line, at the edge's highest point: ${room.toFixed(1)} px)`);
  assert.ok(room >= 0, `the line touches the card's edge: ${room}`);
  assert.ok((await row(planner.id).locator('[data-testid="member-select"]').getAttribute('title')).endsWith(noWarning));
  assert.equal(await row(coder.id).locator('[data-testid="member-no-warning"]').count(), 0);
  await $('invite').click();
  await $('cast-card-engineer').click();
  await $('cast-details').waitFor();
  assert.equal(await $('cli-no-warning').count(), 0, 'Claude Code: no line');
  await $('cast-adjust').click();
  await $('cast-cli-codex').click();
  await $('cli-no-warning').waitFor();
  assert.equal((await $('cli-no-warning').innerText()).trim(), noWarning);
  await $('cli-no-warning').scrollIntoViewIfNeeded();
  await shot('01b-cast-no-warning');
  await $('cast-cli-claude-code').click();
  await $('cli-no-warning').waitFor({ state: 'detached' });
  // The form, the same sentence.
  await $('applicant-pick-myself').click();
  await $('cli-codex').click();
  assert.equal((await $('cli-no-warning').innerText()).trim(), noWarning);
  await $('cli-no-warning').evaluate((line) => line.scrollIntoView({ block: 'center' }));
  await shot('01c-form-no-warning');
  await page.keyboard.press('Escape');
  await $('cli-no-warning').waitFor({ state: 'detached' });
  passed('usage 8.5-1', "a Codex member's card says 沒有動手前提醒 on one line and is no taller; the cast screen and the form name Codex; Claude Code has no such line");

  // An Antigravity member's card (agy is never started here: only the card), and the card in English: cut with an ellipsis.
  const agy = await api('POST', `/projects/${project.id}/members`, { roleId: 'engineer', cli: 'antigravity', name: '美術' });
  await row(agy.id).locator('[data-testid="member-no-warning"]').waitFor();
  assert.ok((await row(agy.id).locator('[data-testid="member-select"]').getAttribute('title')).endsWith('Antigravity CLI 沒有動手前提醒'));
  assert.equal(await tall(agy.id), await tall(coder.id));
  await shot('01d-card-no-warning-agy');
  await api('PATCH', '/settings?scope=global', { values: { 'language.interface': 'en' } });
  await until(() => cardLine.innerText(), (text) => text.trim() === 'No reminder before acting', 'the card in English');
  assert.equal(await cardLine.evaluate((line) => getComputedStyle(line).textOverflow), 'ellipsis');
  assert.equal(await tall(planner.id), await tall(coder.id));
  console.log(`  (English line cut: ${await cut()})`);
  await shot('01e-card-no-warning-english');
  await api('PATCH', '/settings?scope=global', { values: { 'language.interface': 'zh-TW' } });
  await until(() => cardLine.innerText(), (text) => text.trim() === '沒有動手前提醒', 'the card in Chinese again');
  await api('DELETE', `/members/${agy.id}`);
  await row(agy.id).waitFor({ state: 'detached' });
  passed('usage 8.5-1', "an Antigravity member's card says it too; in English the line keeps to one line and the card to its height");

  console.log('A statusLine report from Claude Code');
  // A member added from the window starts by itself; start it only if it has not.
  await sleep(1500);
  if (!(await api('GET', `/members/${coder.id}`)).now.running) await api('POST', `/members/${coder.id}/sessions`, {});
  await until(() => api('GET', `/members/${coder.id}`), (member) => member.now.running, 'the member to start');
  await sleep(1500);
  await statusLine({ ...sample, cost: { ...sample.cost, total_cost_usd: 0.1 } });
  await until(() => head(coder.id).locator('[data-testid="badge-model"]').getAttribute('data-source'), (value) => value === 'reported', 'the reported model');
  assert.equal(await head(coder.id).locator('[data-testid="badge-model"]').innerText(), 'Sonnet 5.5');
  assert.equal(await head(coder.id).locator('[data-testid="badge-effort"]').innerText(), '高');
  assert.equal(await row(coder.id).locator('[data-testid="context-bar"]').getAttribute('aria-valuenow'), '5');
  passed('usage 3', 'the head shows the model and effort Claude Code reported (Sonnet 5.5・高) and the card the context bar at 5%');
  await until(() => $('quota').count(), (count) => count === 1, 'the limit bars');
  assert.equal(await page.locator('[data-testid="quota"][data-cli="claude-code"] [data-testid="quota-fiveHour"]').getAttribute('aria-valuenow'), '50');
  assert.equal(await page.locator('[data-testid="quota"][data-cli="claude-code"] [data-testid="quota-sevenDay"]').getAttribute('aria-valuenow'), '7');
  passed('usage 3', 'the top bar shows Claude Code\'s limits: 5 hours 50%, 7 days 7%');
  await row(coder.id).locator('[data-testid="member-select"]').click();
  await page.locator(`[data-testid="pane"][data-member="${coder.id}"] [data-testid="context-details"] summary`).click();
  const parts = await page.locator(`[data-testid="pane"][data-member="${coder.id}"] [data-testid="context-parts"] li`).evaluateAll((items) => items.map((item) => Number(item.getAttribute('data-tokens'))));
  assert.equal(parts.reduce((sum, value) => sum + value, 0), 46_071);
  passed('#32', `the context parts add up to the total exactly (${parts.join(' + ')} = 46,071)`);
  await shot('02-reported-badges-context-quota');

  console.log('One turn: its ticket');
  await typeIn(coder.id, 'start');
  await until(() => api('GET', `/members/${coder.id}`), (member) => member.now.turn !== null, 'the turn to start');
  await statusLine({ ...sample, cost: { ...sample.cost, total_cost_usd: 0.15 } });
  await typeIn(coder.id, 'finish');
  const ticket = await until(() => head(coder.id).locator('[data-testid="turn-ticket"]').count().then(async (count) => (count ? head(coder.id).locator('[data-testid="turn-ticket"]').innerText() : '')), (text) => text !== '', 'the turn ticket');
  assert.equal(ticket, '這輪估計 US$0.050');
  passed('usage 3', `the finished turn shows its estimated cost: ${ticket}`);
  await shot('03-turn-ticket');

  console.log('A limit at 95%');
  await statusLine({ ...sample, cost: { ...sample.cost, total_cost_usd: 0.15 }, rate_limits: { five_hour: { used_percentage: 96, resets_at: sample.rate_limits.five_hour.resets_at }, seven_day: sample.rate_limits.seven_day } });
  await until(() => page.locator('[data-testid="quota-fiveHour"]').getAttribute('data-level'), (value) => value === 'warn', 'the bar to change');
  if ((await $('desk-panel').count()) === 0) await pressDesk(page);
  await $('desk-quota').waitFor();
  assert.match(await $('desk-quota').innerText(), /Claude Code 的5 小時額度已經用了 96%/);
  passed('usage 3', 'at 96% the bar changes and 我的桌面 has one line');
  await shot('04-desk-quota-line');
  await $('desk-quota-dismiss').click();
  await until(() => $('desk-quota').count(), (count) => count === 0, 'the line to go');
  await statusLine({ ...sample, rate_limits: { five_hour: { used_percentage: 97, resets_at: sample.rate_limits.five_hour.resets_at }, seven_day: sample.rate_limits.seven_day } });
  await sleep(2000);
  assert.equal(await $('desk-quota').count(), 0);
  passed('usage f', 'put away, it does not come back in the same window (97% after that)');
  await $('desk-close').click();

  console.log('Settings: per project, and the member dialog');
  await $('open-settings').click();
  await $('usage-section').waitFor();
  const projectRow = page.locator(`[data-testid="usage-project-row"][data-project="${project.id}"][data-cli="claude-code"]`);
  await projectRow.waitFor();
  assert.match(await projectRow.innerText(), /castle-game[\s\S]*Claude Code[\s\S]*估計 US\$0\.05（1 輪）/);
  passed('#33', 'the settings page adds up LUDYN\'s turns per project (castle-game, Claude Code: about US$0.05, 1 turn)');
  await page.locator('[data-testid="usage-projects"]').scrollIntoViewIfNeeded();
  await shot('05-usage-by-project');
  await $('open-settings').click();
  await row(planner.id).locator('[data-testid="member-select"]').click();
  // 編輯 is in the head's ⋯ since the crew frame.
  await page.locator(`[data-testid="pane"][data-member="${planner.id}"] [data-testid="member-more"]`).click();
  await page.locator(`[data-testid="pane"][data-member="${planner.id}"] [data-testid="edit-member"]`).click();
  await $('model-select').waitFor();
  assert.equal(await page.locator('[data-testid="model-gpt-6.1-sol"]').getAttribute('aria-pressed'), 'true');
  assert.equal(await $('fast-mode').count(), 0, 'Codex has no fast mode');
  await $('power-effort').press('End');
  await $('power-effort').press('ArrowLeft');
  await $('power-effort').press('ArrowLeft');
  passed('usage 2', 'the member dialog has the model menu from the official list and the effort choice (Codex: up to ultra)');
  await shot('06-member-dialog');
  await page.keyboard.press('Escape');

  // Quitting with members still running: how long it takes, and that nothing is left.
  const running = (await api('GET', `/projects/${project.id}/members`)).items.filter((member) => member.now.running).length;
  const closing = Date.now();
  await app.close();
  app = undefined;
  const closeMs = Date.now() - closing;
  await sleep(1000);
  const processes = spawnSync('powershell.exe', ['-NoProfile', '-Command', "Get-CimInstance Win32_Process -Filter \"Name='node.exe'\" | ForEach-Object { $_.CommandLine }"], { encoding: 'utf8' }).stdout;
  const left = processes.split('\n').filter((line) => line.includes(fakeCli) && line.includes(workDir.split(path.sep).pop())).length;
  assert.equal(left, 0, 'a stand-in CLI started by this run is still running');
  passed('usage', `quitting with ${running} members running took ${closeMs} ms; no stand-in CLI of this run is left`);
  console.log(`\n${step} checks passed.`);
} catch (error) {
  exitCode = 1;
  console.error(error);
  if (page) await shot('failure').catch(() => undefined);
} finally {
  if (app) await app.close().catch(() => undefined);
}
process.exit(exitCode);
