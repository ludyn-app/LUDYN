// The three pages of a member's middle column in the real app and choosing the model in its head.
//
//   node scripts/smoke-talk.mjs [--shots <folder>]
//
// CLIs are stand-ins only. Claude Code's writes its record as the real one does; Codex's and agy's are written here, in the
// measured shapes. All of it is in a temporary folder that stands for the home folder: the user's own is never looked at.
// The clipboard is stood in for in the page.

import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { appendFileSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { parseArgs } from 'node:util';
import { signedInFolder } from '../tests/fixtures/signed-in.mjs';
import { electron } from './lib/electron.mjs';

const root = path.resolve(import.meta.dirname, '..');
const { values: options } = parseArgs({ options: { shots: { type: 'string' } } });
const shotsDir = path.resolve(root, options.shots ?? path.join(os.tmpdir(), 'ludyn-talk-shots'));
const work = mkdtempSync(path.join(os.tmpdir(), 'ludyn-talk-smoke-'));
const [profile, bin, game, local, home] = ['profile', 'bin', 'castle-game', 'local', 'home'].map((name) => path.join(work, name));
for (const folder of [shotsDir, profile, bin, game, local, path.join(home, 'Documents')]) mkdirSync(folder, { recursive: true });
writeFileSync(path.join(game, 'package.json'), JSON.stringify({ scripts: { build: 'tsc' } }));
const started = (name) => path.join(work, `started-${name}`);
// Shaped like npm's own launchers, which LUDYN starts through node: a plain batch file cannot take the lines of agy's brief.
for (const name of ['claude', 'codex', 'agy']) {
  const set = { FAKECLI_PERSONA: name, FAKECLI_TRANSCRIPT: '1', FAKECLI_RECORD: started(name) };
  writeFileSync(path.join(bin, `fake-cli-${name}.mjs`), `Object.assign(process.env, ${JSON.stringify(set)});\nawait import(${JSON.stringify(pathToFileURL(path.join(root, 'tests', 'fixtures', 'fake-cli.mjs')).href)});\n`);
  writeFileSync(path.join(bin, `${name}.cmd`), ['@echo off', `"%~dp0\\node.exe" "%~dp0\\fake-cli-${name}.mjs" %*`, ''].join('\r\n'));
}
writeFileSync(path.join(profile, 'settings.jsonc'), JSON.stringify({ 'cli.claudeCodePath': path.join(bin, 'claude.cmd'), 'cli.codexPath': path.join(bin, 'codex.cmd'), 'cli.antigravityPath': path.join(bin, 'agy.cmd'), 'language.interface': 'zh-TW', 'appearance.splash': false, 'appearance.theme': 'light' }));
const env = { ...process.env, LOCALAPPDATA: local, USERPROFILE: home, CLAUDE_CONFIG_DIR: path.join(home, '.claude'), CODEX_HOME: path.join(home, '.codex') };
delete env.ELECTRON_RENDERER_URL;
const key = `sk-ant-${'api03'}-${'Zx9Qw7Er5Ty3Ui1Op8As6Df4Gh2Jk0Lz'}`;

let step = 0;
const passed = (text) => console.log(`  ok ${String(++step).padStart(2)}  ${text}`);
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
async function until(read, accept, what, timeoutMs = 15_000) {
  const deadline = Date.now() + timeoutMs;
  let last;
  do {
    last = await read();
    if (accept(last)) return last;
    await sleep(120);
  } while (Date.now() < deadline);
  throw new Error(`Timed out waiting for ${what}. Last: ${JSON.stringify(last)?.slice(0, 1500)}`);
}

let app;
let page;
let access;
let exitCode = 0;
const open = async () => {
  app = await electron.launch({ executablePath: createRequire(import.meta.url)('electron'), args: [root, `--profile=${profile}`], env, timeout: 60_000, colorScheme: null });
  page = await app.firstWindow({ timeout: 30_000 });
  await page.locator('[data-testid="connection"][data-state="live"][data-ready="true"]').waitFor({ timeout: 30_000 });
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setBounds({ x: 10, y: 10, width: 1366, height: 768 }));
  access = await page.evaluate(() => window.ludynShell.getApiAccess());
};
const api = async (method, route, body) => {
  const response = await fetch(access.baseUrl + route, { method, headers: { Authorization: `Bearer ${access.token}`, 'Content-Type': 'application/json' }, body: body === undefined ? undefined : JSON.stringify(body) });
  const text = await response.text();
  if (!response.ok) throw new Error(`${method} ${route} -> ${response.status} ${text}`);
  return text ? JSON.parse(text) : null;
};
const shot = (name) => page.screenshot({ path: path.join(shotsDir, `${name}.png`) });
const startsOf = (name) =>
  readdirSync(work)
    .filter((file) => file.startsWith(`started-${name}.`) && file.endsWith('.json'))
    .sort()
    .map((file) => JSON.parse(readFileSync(path.join(work, file), 'utf8')));

try {
  await open();
  const project = await api('POST', '/projects', { folderPath: game });
  await api('PATCH', `/projects/${project.id}`, { name: '城堡遊戲', isOpen: true });
  for (const one of (await api('GET', `/projects/${project.id}/members`)).items) await api('DELETE', `/members/${one.id}`);
  const crew = {};
  for (const [name, roleId, cli] of [['程式', 'engineer', 'claude-code'], ['測試', 'tester', 'codex'], ['美術', 'artist', 'antigravity']]) {
    crew[name] = (await api('POST', `/projects/${project.id}/members`, { roleId, cli, name })).id;
    await api('POST', `/members/${crew[name]}/sessions`, { mode: 'fresh' });
    await until(() => api('GET', `/members/${crew[name]}`), (one) => one.now?.running === true, `${name} to start`, 20_000);
  }
  await page.reload();
  await page.locator('[data-testid="connection"][data-state="live"][data-ready="true"]').waitFor({ timeout: 30_000 });
  await page.evaluate(() => {
    window.copied = [];
    Object.defineProperty(navigator, 'clipboard', { value: { writeText: async (text) => void window.copied.push(text) }, configurable: true });
  });
  const tell = (name, text) => api('POST', `/members/${crew[name]}/messages`, { text });
  const sheet = async (name) => (await api('GET', `/members/${crew[name]}/sheet`)).items;
  const items = (kind, count) => (turns) => (turns.at(-1)?.items ?? []).filter((one) => one.kind === kind).length >= count;
  const pane = (name) => page.locator(`[data-testid="pane"][data-member="${crew[name]}"]`);
  const choose = async (name) => {
    await page.locator(`[data-testid="member"][data-member="${crew[name]}"], [data-testid="member-card"][data-member="${crew[name]}"], .member[data-member="${crew[name]}"]`).first().click();
    await pane(name).waitFor({ timeout: 10_000 });
  };
  // In the middle of a turn LUDYN sends nothing: these go straight into the terminal.
  const type = async (name, line) => {
    const drawer = pane(name).locator('[data-testid="terminal-drawer-toggle"]');
    if ((await drawer.getAttribute('aria-expanded')) !== 'true') await drawer.click();
    await pane(name).locator('.xterm-helper-textarea').focus();
    await page.keyboard.type(line);
    await page.keyboard.press('Enter');
    await drawer.click();
  };
  const turnTo = (name, which) => pane(name).locator(`[data-testid="sheet-page-${which}"]`).click();

  // ---- 1, 2: what was said, and the line to the work -------------------------------------------------------------------------
  console.log('The conversation');
  await choose('程式');
  const A = pane('程式');
  assert.equal(await A.locator('[data-testid="sheet-page-talk"]').getAttribute('aria-selected'), 'true', 'the conversation is what opens');
  await tell('程式', 'prompt 幫我看存檔為什麼會壞');
  await until(() => sheet('程式'), (turns) => turns.length === 1, 'the round to begin');
  for (const [text, accept] of [['mid 先讀存檔的程式。', null], ['read src/save.ts', items('step', 1)], ['mid 找到了，少了一個括號。', null], ['edit src/save.ts', items('change', 1)], ['fail npm test', items('command', 1)], ['say 改好了，但有一個測試還沒過。', (turns) => turns.at(-1).endedAt !== null]]) {
    await type('程式', text);
    if (accept) await until(() => sheet('程式'), accept, text);
    else await sleep(400);
  }
  await A.locator('[data-testid="talk-hers"]').nth(2).waitFor({ timeout: 10_000 });
  const hers = (await A.locator('[data-testid="talk-hers"] .prose').allInnerTexts()).map((one) => one.trim());
  assert.deepEqual(hers, ['先讀存檔的程式。', '找到了，少了一個括號。', '改好了，但有一個測試還沒過。']);
  assert.match(await A.locator('[data-testid="talk-mine"]').innerText(), /幫我看存檔為什麼會壞/);
  assert.equal(await A.locator('[data-testid="talk-brief"]').count(), 1, 'the opening brief, folded');
  await shot('01-talk');
  passed('every sentence of both, the two said in the middle of the work included, with the terminal down');

  const did = A.locator('[data-testid="talk-did"]');
  const sums = await did.evaluateAll((all) => all.map((one) => [Number(one.dataset.steps), Number(one.dataset.failed)]));
  await did.last().click();
  const strip = await A.locator('[data-testid="round"] [data-testid="step-strip"] summary').last().innerText();
  const turn = (await sheet('程式')).at(-1);
  const done = turn.items.filter((one) => ['command', 'change', 'step'].includes(one.kind));
  assert.equal(sums.reduce((sum, one) => sum + one[0], 0), done.length);
  assert.equal(sums.reduce((sum, one) => sum + one[1], 0), 1);
  assert.match(strip, /3 步/);
  assert.match(strip, /1/);
  assert.equal(await A.locator(`[data-testid="round"][data-turn="${turn.id}"]`).getAttribute('data-found'), 'true', 'the round it pointed at');
  await shot('02-work');
  passed(`"做了幾步" leads to the same round on the work page: ${done.length} steps, 1 failed on both`);

  // ---- 3, 12: a slip on all three pages, and the room they have ----------------------------------------------------------------
  console.log('A slip');
  const share = () =>
    A.evaluate((element) => {
      const column = element.querySelector('[data-testid="worksheet"]').parentElement.getBoundingClientRect();
      const list = element.querySelector('.sheet__list').getBoundingClientRect();
      return list.height / column.height;
    });
  await turnTo('程式', 'talk');
  const without = await share();
  await tell('程式', 'prompt 先建置一次');
  await until(() => sheet('程式'), (turns) => turns.length === 2, 'the second round');
  await type('程式', 'permission npm run build');
  const slip = A.locator('[data-testid="clearance-slip"]');
  await slip.waitFor({ timeout: 15_000 });
  await sleep(500);
  const withSlip = await share();
  await shot('03-talk-slip');
  const ids = [];
  for (const which of ['talk', 'steps', 'hand']) {
    await turnTo('程式', which);
    assert.equal(await A.locator('[data-testid="sheet-dock"]').count(), 1);
    if (which !== 'talk') {
      assert.equal(await slip.isVisible(), false, `${which}: one line until it is opened`);
      await shot(`04-${which}-slip`);
      if (which === 'hand') {
        const seen = await A.locator('[data-testid="hand-item"]').evaluateAll((all) => {
          const list = all[0].closest('.sheet__list').getBoundingClientRect();
          return all.filter((one) => one.getBoundingClientRect().top >= list.top - 1 && one.getBoundingClientRect().bottom <= list.bottom + 1).length;
        });
        assert.ok(seen >= 4, `${seen} things on hand seen with a slip waiting`);
      }
      await A.locator('[data-testid="slip-open"]').click();
    }
    assert.equal(await slip.isVisible(), true, which);
    ids.push(await slip.getAttribute('data-item'));
  }
  assert.equal(new Set(ids).size, 1, 'the same slip');
  assert.ok(withSlip >= 0.45, `with a slip the words have ${(withSlip * 100).toFixed(0)}%`);
  assert.ok(without >= 0.65, `without one ${(without * 100).toFixed(0)}%`);
  await slip.locator('[data-testid="clearance-allow"]').click();
  await until(() => A.locator('[data-testid="sheet-dock"]').count(), (count) => count === 0, 'the slip to be gone everywhere', 15_000);
  await turnTo('程式', 'talk');
  await A.locator('.talk__ruling').waitFor({ timeout: 5000 });
  passed(`one slip on three pages, answered once; at 1366×768 the words have ${(withSlip * 100).toFixed(0)}% with it, ${(without * 100).toFixed(0)}% without`);

  // ---- 7, 8, 11: on hand ------------------------------------------------------------------------------------------------------
  console.log('On hand');
  const conversation = startsOf('claude')[0].args[startsOf('claude')[0].args.indexOf('--session-id') + 1];
  const record = path.join(signedInFolder(profile, 'claude-code'), 'projects', game.replace(/[^A-Za-z0-9]/g, '-'), `${conversation}.jsonl`);
  const line = (type, content) => appendFileSync(record, `${JSON.stringify({ type, uuid: `s${Math.random()}`, parentUuid: null, isSidechain: false, timestamp: new Date().toISOString(), message: { role: type, content } })}\n`);
  line('assistant', [{ type: 'tool_use', id: 'big', name: 'Read', input: { file_path: 'data/levels.json' } }]);
  line('user', [{ type: 'tool_result', tool_use_id: 'big', content: Array.from({ length: 9000 }, (_, n) => `{"level": ${n}, "enemy": "slime"}`).join('\n') }]);
  line('assistant', [{ type: 'tool_use', id: 'env', name: 'Read', input: { file_path: '.env' } }]);
  line('user', [{ type: 'tool_result', tool_use_id: 'env', content: `API_KEY=${key}\nMODE=dev` }]);
  line('assistant', [{ type: 'tool_use', id: 'curl', name: 'Bash', input: { command: `curl -H "x-api-key: ${key}" https://x.example` } }]);
  line('user', [{ type: 'tool_result', tool_use_id: 'curl', content: 'ok' }]);
  line('assistant', [{ type: 'text', text: `設定檔裡的是 ${key}` }]);
  const sample = readFileSync(path.join(root, 'tests/fixtures/cli-recordings/claude-statusline.jsonl'), 'utf8').trim().split('\n').map((one) => JSON.parse(one)).map((one) => one.status ?? one).find((one) => one.context_window?.used_percentage > 0);
  const settings = JSON.parse(readFileSync(startsOf('claude')[0].args[startsOf('claude')[0].args.indexOf('--settings') + 1], 'utf8'));
  await new Promise((resolve) => {
    const child = spawn('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', settings.statusLine.command], { windowsHide: true, stdio: ['pipe', 'ignore', 'ignore'] });
    child.on('close', resolve);
    child.stdin.end(JSON.stringify({ ...sample, session_id: conversation, context_window: { ...sample.context_window, context_window_size: 200_000, used_percentage: 82, current_usage: { ...sample.context_window.current_usage, cache_read_input_tokens: 142_000 } } }), 'utf8');
  });
  await turnTo('程式', 'hand');
  await A.locator('[data-testid="hand-used"][data-tokens]').waitFor({ timeout: 15_000 });
  await until(() => A.locator('[data-testid="hand-item"]').count(), (count) => count >= 10, 'the things read');
  const sizes = await A.locator('[data-testid="hand-item"]').evaluateAll((all) => all.map((one) => Number(one.dataset.tokens)));
  const total = Number(await A.locator('[data-testid="hand-used"]').getAttribute('data-tokens'));
  const unseen = Number((await A.locator('[data-testid="hand-unseen"]').getAttribute('data-tokens')) ?? 0);
  assert.equal(sizes.reduce((a, b) => a + b, 0) + unseen, total, 'the sizes and what cannot be seen add up to the CLI\'s number');
  const used = (await api('GET', `/members/${crew['程式']}`)).usage.context;
  assert.equal(total, used.usedTokens, 'the same number as the head\'s');
  passed(`${sizes.length} things and the unseen part add up to ${total}, the number in the head`);

  await A.locator('[data-testid="hand-big-only"]').click();
  assert.equal(await A.locator('[data-testid="hand-item"]').count(), 1);
  assert.equal(await A.locator('[data-testid="hand-item"]').getAttribute('data-big'), 'true');
  await A.locator('[data-testid="hand-item"]').click();
  assert.match(await A.locator('[data-testid="hand-text"]').innerText(), /"enemy": "slime"/);
  await shot('05-hand-big');
  await A.locator('[data-testid="hand-big-only"]').click();
  passed('the large file is marked, found with "只看大件", and opens');

  const search = A.locator('[data-testid="hand-search"]');
  await search.fill('API_KEY');
  await until(() => A.locator('[data-testid="hand-item"]').count(), (count) => count === 1, 'the file with the words');
  await A.locator('[data-testid="hand-item"]').click();
  assert.match(await A.locator('[data-testid="hand-text"]').innerText(), /API_KEY=••••••\nMODE=dev/);
  await search.fill(key.slice(0, 20));
  await A.locator('[data-testid="hand-none"]').waitFor({ timeout: 5000 });
  await search.fill('');
  const noKey = async (where) => assert.ok(!(await page.evaluate(() => document.documentElement.outerHTML)).includes(key.slice(8, 24)), `the key is on ${where}`);
  await noKey('the on-hand page');
  await turnTo('程式', 'steps');
  await noKey('the work page');
  await turnTo('程式', 'talk');
  await A.locator('[data-testid="talk-hers"]').filter({ hasText: '設定檔裡的是' }).waitFor({ timeout: 10_000 });
  await noKey('the conversation');
  const last = A.locator('[data-testid="talk-hers"]').filter({ hasText: '設定檔裡的是' });
  await last.hover();
  await last.locator('[data-testid="talk-copy"]').click();
  assert.deepEqual(await page.evaluate(() => window.copied), ['設定檔裡的是 ••••••']);
  passed('a key in a file, a command and a sentence: covered on the three pages, not found by searching, not copied');

  // ---- 10: the keyboard ---------------------------------------------------------------------------------------------------------
  await A.locator('[data-testid="sheet-page-talk"]').focus();
  await page.keyboard.press('ArrowRight');
  assert.equal(await A.locator('[data-testid="sheet-page-steps"]').getAttribute('aria-selected'), 'true');
  await page.keyboard.press('ArrowRight');
  assert.equal(await page.evaluate(() => document.activeElement?.dataset['testid']), 'sheet-page-hand');
  await page.keyboard.press('ArrowRight');
  passed('the pages are turned with the arrow keys');

  // ---- 4, 5: agy -----------------------------------------------------------------------------------------------------------------
  console.log('agy');
  await choose('美術');
  const B = pane('美術');
  const agyFile = path.join(home, '.gemini', 'antigravity-cli', 'brain', 'agy-fake-0001', '.system_generated', 'logs', 'transcript.jsonl');
  mkdirSync(path.dirname(agyFile), { recursive: true });
  const second = () => `${new Date().toISOString().slice(0, 19)}Z`;
  let n = 0;
  const agy = (more) => ({ step_index: n++, status: 'DONE', created_at: second(), ...more });
  const agyLines = [agy({ source: 'USER_EXPLICIT', type: 'USER_INPUT', content: '<USER_REQUEST>\n把圖示改成圓角\n</USER_REQUEST>' })];
  const put = (lines) => writeFileSync(agyFile, lines.map((one) => `${typeof one === 'string' ? one : JSON.stringify(one)}\n`).join(''));
  put(agyLines);
  // Nothing read yet: the terminal comes up by itself.
  await B.locator('[data-testid="terminal-drawer"][data-lifted="true"]').waitFor({ timeout: 5000 });
  // Typed in the terminal, which stays up when the record is read in the middle of it: no letter lands in the message box.
  await B.locator('.xterm-helper-textarea').focus();
  await page.keyboard.type('start');
  await page.keyboard.press('Enter');
  await until(() => api('GET', `/members/${crew['美術']}/conversation`), (read) => read.entries.some((one) => one.kind === 'said'), 'agy\'s round');
  await sleep(1500);
  assert.equal(await B.locator('[data-testid="terminal-drawer"]').getAttribute('data-lifted'), 'true', 'still up under the user\'s hands');
  agyLines.push(
    agy({ source: 'MODEL', type: 'PLANNER_RESPONSE', content: '先看圖示。', tool_calls: [{ name: 'edit_file', args: { Path: JSON.stringify('C:\\game\\icon.svg') } }] }),
    agy({ source: 'MODEL', type: 'GENERIC', content: 'ok' }),
    agy({ source: 'MODEL', type: 'PLANNER_RESPONSE', content: '換好了。' }),
  );
  put(agyLines);
  await type('美術', 'finish');
  await B.locator('[data-testid="talk-hers"]').nth(1).waitFor({ timeout: 10_000 });
  await turnTo('美術', 'steps');
  assert.match(await B.locator('[data-testid="change-list"]').last().innerText(), /icon\.svg/);
  assert.equal(await B.locator('[data-testid="source-stamp"]').getAttribute('data-source'), 'record');
  passed('agy: what was said, and the file it changed on the work page');
  await turnTo('美術', 'talk');
  for (const [what, lines] of [['a broken line', ['{"step_index": 0, "sou', ...agyLines]], ['a missing field', agyLines.map(({ type, ...rest }) => rest)], ['no record', null]]) {
    if (lines) put(lines);
    else rmSync(agyFile);
    await B.locator('[data-testid="talk-unread"]').waitFor({ timeout: 10_000 });
    if (lines === null) await shot('06-agy-unread');
    await turnTo('美術', 'steps');
    const round = await B.locator('[data-testid="round"]').last().innerText();
    assert.ok(round.includes('讀不到，請看終端機') && !round.includes('沒有改檔'), `${what}: ${round}`);
    await turnTo('美術', 'talk');
    if (lines) {
      put(agyLines);
      await B.locator('[data-testid="talk"][data-source="read"]').waitFor({ timeout: 10_000 });
    }
  }
  await B.locator('[data-testid="talk-to-terminal"]').click();
  await B.locator('[data-testid="terminal-drawer"][data-lifted="true"]').waitFor({ timeout: 5000 });
  await page.keyboard.type('lines 2');
  await page.keyboard.press('Enter');
  await until(() => B.locator('[data-testid="terminal"]').evaluate((element) => Array.from({ length: element.terminal.buffer.active.length }, (_, at) => element.terminal.buffer.active.getLine(at).translateToString(true)).join('\n')), (text) => text.includes('line 2'), 'the terminal to answer');
  passed('agy\'s record with a broken line, without a field, gone: each time "only the terminal", and the terminal works');

  // ---- 9: two hundred rounds ---------------------------------------------------------------------------------------------------
  console.log('Two hundred rounds');
  const today = new Date();
  const day = path.join(signedInFolder(profile, 'codex'), 'sessions', String(today.getFullYear()), String(today.getMonth() + 1).padStart(2, '0'), String(today.getDate()).padStart(2, '0'));
  mkdirSync(day, { recursive: true });
  const at = (round, second) => new Date(Date.now() - (200 - round) * 60_000 - 60_000 + second * 1000).toISOString();
  const codex = (when, payload) => `${JSON.stringify({ timestamp: when, type: 'response_item', payload })}\n`;
  let words = '';
  for (let round = 0; round < 200; round += 1) {
    words += codex(at(round, 0), { type: 'message', role: 'user', content: [{ type: 'input_text', text: `第 ${round + 1} 件事：看看這個` }] });
    for (let one = 0; one < 10; one += 1) {
      words += codex(at(round, one * 2 + 1), { type: 'message', role: 'assistant', content: [{ type: 'output_text', text: `第 ${one + 1} 步，先看這裡。\n\n- 一個\n- 兩個` }] });
      words += codex(at(round, one * 2 + 1), { type: 'function_call', name: 'shell_command', arguments: JSON.stringify({ command: `npm run step${one}` }), call_id: `c${round}-${one}` });
      words += codex(at(round, one * 2 + 2), { type: 'function_call_output', call_id: `c${round}-${one}`, output: 'line of output\n'.repeat(80) });
    }
  }
  writeFileSync(path.join(day, 'rollout-2026-12-20T00-00-00-fake-thread-0001.jsonl'), words);
  await tell('測試', 'done');
  await until(() => api('GET', `/members/${crew['測試']}/conversation`), (read) => read.entries.length > 100, 'the long conversation');
  const C = pane('測試');
  const began = Date.now();
  await page.locator(`.member[data-member="${crew['測試']}"]`).first().click();
  await C.locator('[data-testid="talk-hers"]').first().waitFor({ timeout: 10_000 });
  await C.locator('[data-testid="talk"]').evaluate((element) => (element.scrollTop -= 300));
  const opened = Date.now() - began;
  assert.ok(opened < 1000, `${opened} ms until it could be scrolled`);
  const slow = await page.evaluate(async () => {
    const box = document.querySelector('[data-testid="composer-box"]');
    box.focus();
    const took = [];
    for (let n = 0; n < 30; n += 1) {
      const from = performance.now();
      document.execCommand('insertText', false, '字');
      await new Promise((resolve) => requestAnimationFrame(() => setTimeout(resolve)));
      took.push(performance.now() - from);
    }
    return took.sort((a, b) => a - b);
  });
  assert.ok(slow[27] < 100, `typing: ${slow.map((one) => one.toFixed(0))}`);
  // Up to the very first: what is drawn grows as the top is reached, and what is being read stays where it is.
  const top = () => C.locator('[data-testid="talk"]').evaluate((element) => {
    const line = [...element.querySelectorAll('.talk__entry')].find((one) => one.getBoundingClientRect().bottom > element.getBoundingClientRect().top);
    return { id: line.dataset.entry, y: Math.round(line.lastElementChild.getBoundingClientRect().top) };
  });
  // The words themselves: the day above the first line moves up with what comes before it.
  const placeOf = (id) => C.locator(`[data-entry="${id}"]`).evaluate((element) => Math.round(element.lastElementChild.getBoundingClientRect().top));
  let moved = 0;
  await until(
    async () => {
      const drawn = await C.locator('.talk__entry').count();
      await C.locator('[data-testid="talk"]').evaluate((element) => (element.scrollTop = 50));
      const was = await top();
      await until(() => C.locator('.talk__entry').count(), (count) => count !== drawn, 'more above', 3000).catch(() => undefined);
      moved = Math.max(moved, Math.abs((await placeOf(was.id)) - was.y));
      return C.locator('[data-testid="talk-mine"]').first().innerText();
    },
    (words) => words.includes('第 1 件事'),
    'the first thing ever said',
    60_000,
  );
  assert.ok(moved <= 2, `what was being read moved by ${moved} px`);
  await shot('07-two-hundred');
  passed(`200 rounds: ${opened} ms until it can be scrolled, a letter in ${slow[15].toFixed(0)} ms (9 of 10 within ${slow[27].toFixed(0)}); scrolled up to the very first without what is read moving`);

  // ---- the model in the head ------------------------------------------------------------------------------------------------------
  console.log('The model in the head');
  await choose('程式');
  const head = A.locator('[data-testid="model-pick"]');
  await head.click();
  const card = page.locator('[data-testid="model-card"]');
  await card.waitFor();
  assert.match(await card.locator('[data-testid="model-how"]').innerText(), /接著同一段對話/);
  await card.locator('[data-testid="model-opus"]').click();
  // The effort is a slider: from its end, one step back is 很高.
  await card.locator('[data-testid="power-effort"]').press('End');
  await card.locator('[data-testid="power-effort"]').press('ArrowLeft');
  await shot('08-model');
  assert.equal((await api('GET', `/members/${crew['程式']}`)).model, '', 'nothing changes until a button is pressed');
  await card.locator('[data-testid="model-later"]').click();
  await A.locator('[data-testid="model-next"]').waitFor({ timeout: 5000 });
  assert.equal((await A.locator('[data-testid="model-next"]').innerText()).trim(), '下次：opus・很高（xhigh）');
  await page.reload();
  await A.locator('[data-testid="model-next"]').waitFor({ timeout: 20_000 });
  passed('"下次啟動再換": the settings are kept, the head says what comes next, also after the window is loaded again');

  await head.click();
  await card.locator('[data-testid="model-now"]').click();
  const again = await until(() => startsOf('claude'), (all) => all.length === 2, 'the CLI to start again', 25_000);
  const flag = (start, name) => start.args[start.args.indexOf(name) + 1];
  assert.deepEqual([flag(again[1], '--resume'), flag(again[1], '--model'), flag(again[1], '--effort')], [conversation, 'opus', 'xhigh']);
  await until(() => A.locator('[data-testid="model-next"]').count(), (count) => count === 0, 'nothing left to say');
  await A.locator('[data-testid="talk-hers"]').first().waitFor({ timeout: 10_000 });
  passed('"現在換": ended and started again in the same conversation, with the new model and effort');

  await head.click();
  await card.locator('[data-testid="model-haiku"]').click();
  await card.locator('[data-testid="model-later"]').click();
  await A.locator('[data-testid="model-next"]').waitFor({ timeout: 5000 });
  await app.close();
  await open();
  await choose('程式');
  await pane('程式').locator('[data-testid="model-next"]').waitFor({ timeout: 10_000 });
  assert.match(await pane('程式').locator('[data-testid="model-next"]').innerText(), /haiku/);
  await pane('程式').locator('[data-testid="talk-hers"]').first().waitFor({ timeout: 10_000 });
  passed('LUDYN closed and opened again: "下次：…" and the conversation are still there');
  console.log(`Talk smoke passed (${step} steps). Pictures: ${shotsDir}`);
} catch (error) {
  exitCode = 1;
  console.error(error);
  await shot('failed').catch(() => undefined);
} finally {
  await app?.close().catch(() => undefined);
  try {
    rmSync(work, { recursive: true, force: true, maxRetries: 20, retryDelay: 250 });
  } catch {
    console.log(`left behind: ${work}`);
  }
}
process.exit(exitCode);
