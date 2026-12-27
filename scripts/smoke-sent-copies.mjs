// Priority 8, "see what they were sent", in the window, with stand-in CLIs only: no real Claude Code or Codex is
// started. The stand-in writes its copies the way Claude Code's documentation describes (tests/fixtures/fake-cli.mjs);
// whether the real one does is checked by hand; this smoke cannot.
//
//   node scripts/smoke-sent-copies.mjs                                       the compiled app in dist/
//   node scripts/smoke-sent-copies.mjs --shots <folder>
//
// What it checks: a member works a round; their copy shows this request's instructions, tool list and messages as sent;
// the input tokens equal what the CLI reported to the head; a word searched for is found. Also: the entry is in the
// member's ⋯ (not under the context bar), nothing is kept until "start", the head says "keeping a copy" only while it
// is, Codex members get the one sentence, stopping deletes.

import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import os from 'node:os';
import path from 'node:path';
import { parseArgs } from 'node:util';
import { signedInFolder } from '../tests/fixtures/signed-in.mjs';
import { electron } from './lib/electron.mjs';
import { anyStart, clearStarts, latestStart } from './lib/stand-in-records.mjs';
import { enterIn } from './lib/terminal-keys.mjs';

const root = path.resolve(import.meta.dirname, '..');
const { values: options } = parseArgs({ options: { exe: { type: 'string' }, shots: { type: 'string' } } });
const shotsDir = path.resolve(root, options.shots ?? path.join(os.tmpdir(), 'ludyn-sent-copies-shots'));
mkdirSync(shotsDir, { recursive: true });
const workDir = mkdtempSync(path.join(os.tmpdir(), 'sent-copies-smoke-'));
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
// This computer's own telemetry settings would decide whether a copy may be kept; the smoke looks at empty ones.
for (const name of Object.keys(env)) if (/^(OTEL_|DISABLE_TELEMETRY$|DO_NOT_TRACK$)/i.test(name)) delete env[name];
env.CLAUDE_CONFIG_DIR = path.join(workDir, 'claude-config');
// Managed settings (C:\Program Files\ClaudeCode) cannot be pointed elsewhere: Windows sets ProgramFiles for the app
// itself. They are covered by tests/core/sent-copies.test.ts; this smoke reads this computer's (normally none).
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
const row = (memberId) => page.locator(`[data-testid="lineup"] [data-member="${memberId}"]`);
const pane = (memberId) => page.locator(`[data-testid="pane"][data-member="${memberId}"]`);
const head = (memberId) => pane(memberId).locator('[data-testid="terminal-header"]');
const toFront = async (memberId) => {
  await row(memberId).locator('[data-testid="member-select"]').click();
  await head(memberId).waitFor();
};
async function typeIn(memberId, text) {
  await toFront(memberId);
  await enterIn(page, pane(memberId), text);
}
async function openCopies(memberId) {
  await toFront(memberId);
  await pane(memberId).locator('[data-testid="member-more"]').click();
  await pane(memberId).locator('[data-testid="see-sent"]').click();
  await $('copies-dialog').waitFor();
}
const closeDialog = async () => {
  await page.keyboard.press('Escape');
  await until(() => $('copies-dialog').count(), (count) => count === 0, 'the dialog to close');
};
/** Ends the member's running session (if any) and starts a fresh one. */
async function restart(memberId) {
  const member = await api('GET', `/members/${memberId}`);
  if (member.now.running && member.session) await api('DELETE', `/sessions/${member.session.id}`);
  await until(() => api('GET', `/members/${memberId}`), (found) => !found.now.running, 'the member to stop');
  clearStarts(record('claude'));
  for (let tries = 0; ; tries++) {
    try {
      await api('POST', `/members/${memberId}/sessions`, { mode: 'fresh' });
      break;
    } catch (error) {
      if (tries > 20 || !String(error).includes('session_already_running')) throw error;
      await sleep(300);
    }
  }
  await until(() => api('GET', `/members/${memberId}`), (found) => found.now.running, 'the member to start');
  await until(async () => anyStart(record('claude')), Boolean, 'the stand-in to record how it was started');
}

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
  await $('workspace').waitFor();
  const project = (await api('GET', '/projects')).items[0];
  const coder = await api('POST', `/projects/${project.id}/members`, { roleId: 'engineer', cli: 'claude-code', name: '程式' });
  const planner = await api('POST', `/projects/${project.id}/members`, { roleId: 'engineer', cli: 'codex', name: '企劃' });
  await row(coder.id).waitFor();
  await sleep(1500);

  console.log('The entry: the member\'s ⋯, an explanation first, nothing kept yet');
  await toFront(coder.id);
  assert.equal(await head(coder.id).locator('[data-testid="keeping-copy"]').count(), 0);
  await openCopies(coder.id);
  await $('copies-intro').waitFor();
  const intro = await $('copies-dialog').innerText();
  assert.match(intro, /會把這位隊員送給模型的程式碼和對話全文存在這台電腦。下次啟動他才開始。/);
  assert.match(intro, /思考內容/);
  assert.match(intro, /密碼檔/);
  assert.match(intro, /200 次、7 天，所有隊員合計 500 MB/);
  assert.equal(await page.locator('[data-testid="context-details"] [data-testid="see-sent"]').count(), 0, 'not under the context bar');
  passed('sent-copies 01', 'opened from the member\'s ⋯; first an explanation (what, where, how long, thinking not shown, secret files included)');
  await shot('01-intro');

  await $('copies-start').click();
  await until(() => $('copies-now').getAttribute('data-keeping').catch(() => null), (value) => value === 'next', 'keeping from the next start');
  assert.match(await $('copies-now').innerText(), /下次啟動程式才開始錄/);
  assert.equal(await head(coder.id).locator('[data-testid="keeping-copy"]').count(), 0, 'not yet: the running CLI was started without it');
  passed('sent-copies 2', '"開始錄" takes effect at the next start; until then the head does not say it is kept');
  await shot('02-from-next-start');
  await closeDialog();

  console.log('The next start: the head says so; a round');
  await restart(coder.id);
  await head(coder.id).locator('[data-testid="keeping-copy"]').waitFor();
  assert.equal(await head(coder.id).locator('[data-testid="keeping-copy"]').innerText(), '錄製中');
  const started = latestStart(record('claude'));
  assert.match(started.env.OTEL_LOG_RAW_API_BODIES, /^file:.+sent-copies/);
  assert.equal(started.env.OTEL_METRICS_EXPORTER, 'none');
  passed('sent-copies 1a', 'started again: "錄製中" in the head; the CLI got Claude Code\'s own switch with every exporter set to none');
  await typeIn(coder.id, 'work');
  await sleep(800);
  await typeIn(coder.id, '把寶箱的開啟動畫改快一點');
  await sleep(800);
  await statusLine(sample);
  await until(() => head(coder.id).locator('[data-testid="context-details"] summary').count(), (count) => count === 1, 'the context the CLI reported');
  const reported = await head(coder.id).locator('[data-testid="context-details"] summary').innerText();
  assert.match(reported, /46,071/);
  await shot('03-head-keeping');

  console.log('the copy of this round');
  await openCopies(coder.id);
  await until(() => $('copies-row').count(), (count) => count === 2, 'two requests');
  const rows = await $('copies-row-tokens').allInnerTexts();
  assert.deepEqual(rows, ['輸入 46,071', '輸入 46,071']);
  passed('sent-copies 8', `each request's input tokens equal what the CLI reported to the head (${rows[1]}; head: ${reported.trim()})`);
  await $('copies-items-messages').waitFor();
  const messages = await $('copies-items-messages').innerText();
  assert.match(messages, /把寶箱的開啟動畫改快一點/);
  assert.match(messages, /working on it/);
  assert.match(await $('copies-usage').innerText(), /輸入 46,071（未快取 2・快取讀 22,431・快取寫 23,638）・輸出 5/);
  passed('sent-copies 8', 'the newest request shows its messages as sent (the earlier round, the answer, this round)');
  await shot('04-messages');
  await $('copies-tab-instructions').click();
  const instructions = await $('copies-items-instructions').innerText();
  assert.match(instructions, /程式/);
  passed('sent-copies 8', 'the instructions tab shows the instructions as sent, with the ones LUDYN handed over');
  await shot('05-instructions');
  await $('copies-tab-tools').click();
  const tools = await $('copies-items-tools').locator('summary').allInnerTexts();
  assert.deepEqual(tools, ['Read', 'Bash', 'mcp__ludyn__post_note']);
  await $('copies-items-tools').locator('summary').nth(2).click();
  passed('sent-copies 8', `the tools tab lists each tool definition (${tools.join(', ')}), one opened`);
  await shot('06-tools');

  await $('copies-search').fill('寶箱');
  await $('copies-search').press('Enter');
  await until(() => $('copies-hits').innerText().catch(() => ''), (text) => /共 1 個/.test(text), 'the search');
  assert.equal(await $('copies-items-messages').locator('mark').first().innerText(), '寶箱');
  assert.equal(await $('copies-items-messages').locator('[data-current="true"]').count(), 1);
  passed('sent-copies 8', 'a word searched for is found and marked ("寶箱": 第 1 個，共 1 個)');
  await shot('07-search');
  assert.match(await $('copies-size').innerText(), /^目前 \d+ KB$/);
  assert.equal(await $('copies-items-messages').locator('.copies__head').first().innerText(), '你方（user）');
  passed('sent-copies 4', `under 1 MB the size is in KB (${await $('copies-size').innerText()}); a message is headed 你方（user）`);
  // Two small sizes: the dialog at 1366×768 and 860×540.
  for (const [width, height] of [[1366, 768], [860, 540]]) {
    await app.evaluate(({ BrowserWindow }, size) => BrowserWindow.getAllWindows()[0].setContentSize(size[0], size[1]), [width, height]);
    await sleep(600);
    const box = await $('copies-dialog').boundingBox();
    assert.ok(box && box.width <= width && box.height <= height, `the dialog fits in ${width}×${height}: ${JSON.stringify(box)}`);
    await shot(`07-search-${width}x${height}`);
  }
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setBounds({ x: 20, y: 10, width: 1400, height: 1000 }));
  await sleep(600);
  passed('sent-copies', 'the dialog fits at 1366×768 and 860×540');
  await closeDialog();

  console.log('A Codex member: the one sentence');
  await openCopies(planner.id);
  assert.equal(await $('copies-not-offered').innerText(), '這個 CLI 沒有提供完整內容。');
  passed('sent-copies 4', 'a Codex member\'s page says only that the CLI does not offer it');
  await shot('08-codex');
  await closeDialog();

  console.log('Stop: deleted, the head no longer says it');
  await openCopies(coder.id);
  await $('copies-stop').click();
  await $('ask-yes').click();
  await $('copies-intro').waitFor();
  await until(() => head(coder.id).locator('[data-testid="keeping-copy"]').count(), (count) => count === 0, 'the head to stop saying it');
  const folder = latestStart(record('claude')).env.OTEL_LOG_RAW_API_BODIES.slice('file:'.length);
  await until(async () => existsSync(folder), (there) => !there, 'the copies to be deleted', 20_000);
  passed('sent-copies 4', 'stopping deletes the copies; the head no longer says "錄製中"');
  await shot('09-stopped');
  // The CLI was started with the switch and still runs: the page and the head say to restart it.
  await $('copies-still-writing').waitFor();
  assert.match(await $('copies-still-writing').innerText(), /要完全停止，請重新啟動程式/);
  await closeDialog();
  await head(coder.id).locator('[data-testid="copy-still-writing"]').waitFor();
  assert.equal(await head(coder.id).locator('[data-testid="copy-still-writing"]').innerText(), '重新啟動才會停錄');
  passed('sent-copies 02', 'after a stop the running CLI still writes: the page and the head say to restart it');
  await shot('12-still-writing-head');

  console.log('A credential in a copy: deleted, keeping stops, the page says so');
  await openCopies(coder.id);
  await $('copies-start').click();
  await until(() => $('copies-now').count(), (count) => count === 1, 'keeping again');
  await closeDialog();
  mkdirSync(folder, { recursive: true });
  const leaked = path.join(folder, '00000000-0000-4000-8000-000000000001.request.json');
  writeFileSync(leaked, JSON.stringify({ model: 'claude-sonnet-5-5', headers: { 'x-api-key': 'stand-in' }, messages: [] }));
  await openCopies(coder.id);
  await $('copies-stopped').waitFor();
  assert.match(await $('copies-stopped').innerText(), /請求標頭裡的憑證（欄位 headers\.x-api-key）/);
  assert.equal(existsSync(leaked), false);
  passed('condition 2 b', 'a copy with a header credential is deleted, keeping stops, and the page names the field');
  await shot('10-credential-stopped');
  await app.evaluate(({ BrowserWindow }, size) => BrowserWindow.getAllWindows()[0].setContentSize(size[0], size[1]), [860, 540]);
  await sleep(600);
  await shot('10-credential-stopped-860x540');
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setBounds({ x: 20, y: 10, width: 1400, height: 1000 }));
  await sleep(600);
  assert.equal(await $('copies-still-writing').count(), 1, 'a credential stop says to restart too');
  // With a reason not to keep one there is no start button, and the red line no longer says to press it.
  const projectOtel = path.join(projectDir, '.claude', 'settings.local.json');
  mkdirSync(path.dirname(projectOtel), { recursive: true });
  writeFileSync(projectOtel, JSON.stringify({ env: { OTEL_EXPORTER_OTLP_ENDPOINT: 'http://collector:4317' } }));
  await $('copies-blocked').waitFor();
  assert.equal(await $('copies-stopped').innerText(), '在一份紀錄裡找到請求標頭裡的憑證（欄位 headers.x-api-key）。那份已經刪掉，錄製也停了。');
  assert.equal(await $('copies-start').count(), 0);
  await shot('10-credential-stopped-blocked');
  rmSync(projectOtel, { force: true });
  await until(() => $('copies-blocked').count(), (count) => count === 0, 'the reason to go');
  assert.match(await $('copies-stopped').innerText(), /要再錄就按「開始錄」/);
  passed('sent-copies', 'a credential stop with a reason not to keep one leaves out "press start"; without one it says it');

  console.log('Restart from the page: started again without the switch');
  clearStarts(record('claude'));
  await $('copies-restart').click();
  await $('ask-yes').click();
  await until(() => $('copies-dialog').count(), (count) => count === 0, 'the page to close (the new terminal takes the keyboard)');
  await until(async () => anyStart(record('claude')), Boolean, 'the stand-in to record how it was started');
  const again = latestStart(record('claude'));
  assert.equal(Object.keys(again.env).some((name) => name.startsWith('OTEL_')), false, 'restarted without the switch');
  await openCopies(coder.id);
  assert.equal(await $('copies-still-writing').count(), 0, 'the page no longer says it');
  await closeDialog();
  await until(() => head(coder.id).locator('[data-testid="copy-still-writing"]').count(), (count) => count === 0, 'the head to stop saying it');
  passed('sent-copies 02', 'the page restarts the member; it runs without the switch and nothing more is said');

  console.log('The three reasons not to keep a copy');
  // Starting again clears the credential notice, so each picture shows only its reason.
  await api('PUT', `/members/${coder.id}/sent-copies/keeping`, { on: true });
  await api('PUT', `/members/${coder.id}/sent-copies/keeping`, { on: false });
  const reasons = [
    ['sends_elsewhere', path.join(signedInFolder(profile, 'claude-code'), 'settings.json'), { env: { OTEL_LOGS_EXPORTER: 'otlp' } }, /隊員用的 Claude Code 登入的設定/],
    ['telemetry_off', path.join(signedInFolder(profile, 'claude-code'), 'settings.json'), { env: { DISABLE_TELEMETRY: '1' } }, /隊員用的 Claude Code 登入的設定關掉了/],
    ['project_otel', path.join(projectDir, '.claude', 'settings.json'), { env: { OTEL_EXPORTER_OTLP_ENDPOINT: 'http://collector:4317' } }, /OTEL_ 開頭/],
  ];
  for (const [code, file, content, says] of reasons) {
    mkdirSync(path.dirname(file), { recursive: true });
    writeFileSync(file, JSON.stringify(content));
    await openCopies(coder.id);
    await $('copies-blocked').waitFor();
    assert.equal(await $('copies-blocked').getAttribute('data-code'), code);
    assert.match(await $('copies-blocked').innerText(), says);
    assert.equal(await $('copies-start').count(), 0, 'no start button');
    await shot(`11-blocked-${code}`);
    await closeDialog();
    rmSync(file, { force: true });
  }
  passed('conditions 1 b, 3', 'each reason (sends elsewhere, telemetry off, the project names OTEL_) says why and offers no start');

  console.log(`\n${step} checks passed.`);
} catch (error) {
  exitCode = 1;
  console.error(error);
  if (page) await shot('failure').catch(() => undefined);
} finally {
  if (app) await app.close().catch(() => undefined);
}
process.exit(exitCode);
