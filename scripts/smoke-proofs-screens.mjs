// The #19 screens with the mouse: Settings › Check Recipes (list, registering, the sentence before approving, waiting
// and approved, the judging seat switch), the proof stamp on a ticket and its items with an exhibit, the send form,
// the five things on My Desk, what is said before a judging seat opens, the page at 860 wide; and acceptance 10 for
// real: while a slip runs, the stand-in CLI asks for a permission, and it keeps waiting: LUDYN answers nothing and
// writes no key into that terminal.
//
//   node scripts/smoke-proofs-screens.mjs
//   node scripts/smoke-proofs-screens.mjs --shots <folder>
//
// The CLI is the stand-in (tests/fixtures/fake-cli.mjs), the judging seat too; recipes are small .cmd files in a temporary
// git project. Nothing real is started.

import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import os from 'node:os';
import path from 'node:path';
import { parseArgs } from 'node:util';
import { electron } from './lib/electron.mjs';
import { pressDesk } from './lib/new-look.mjs';
import { enterIn } from './lib/terminal-keys.mjs';
import { terminalText as textInTerminal } from './lib/terminal-keys.mjs';
import { skipOnFormalBuild } from './lib/build-kind.mjs';

skipOnFormalBuild('smoke-proofs-screens', 'the test entries: LUDYN_TEST_TOOLS');

const root = path.resolve(import.meta.dirname, '..');
const { values: options } = parseArgs({ options: { shots: { type: 'string' } } });
const shotsDir = path.resolve(root, options.shots ?? path.join(os.tmpdir(), 'ludyn-proofs-screens'));
mkdirSync(shotsDir, { recursive: true });
const work = mkdtempSync(path.join(os.tmpdir(), 'ludyn-proofs-screens-'));
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
let step = 0;
const passed = (text) => console.log(`  ok ${String(++step).padStart(2)}  ${text}`);
const git = (...args) => {
  const result = spawnSync('git', args, { cwd: project, encoding: 'utf8' });
  if (result.status !== 0) throw new Error(`git ${args.join(' ')}: ${result.stderr}`);
};

const project = path.join(work, 'proof-game');
mkdirSync(project, { recursive: true });
git('init', '-q', '-b', 'main');
git('config', 'user.email', 'smoke@example.invalid');
git('config', 'user.name', 'smoke');
for (const [name, content] of Object.entries({
  'pass.cmd': '@echo ok-line\r\n@exit /b 0\r\n',
  'fail.cmd': '@echo broken\r\n@exit /b 3\r\n',
  'slow.cmd': '@ping -n 30 127.0.0.1 >nul\r\n',
  'wait8.cmd': '@ping -n 9 127.0.0.1 >nul\r\n@exit /b 0\r\n',
  // Ends, and leaves a program that keeps its output open (a build tool's daemon); that one ends by itself after 60 s.
  'daemon.cmd': `@"${process.execPath}" daemon.cjs\r\n`,
  'daemon.cjs': "console.log('built'); const c = require('child_process').spawn(process.execPath, ['-e', 'setTimeout(() => {}, 60000)'], { detached: true, stdio: ['ignore', 'inherit', 'inherit'] }); require('fs').writeFileSync('../stays.pid', String(c.pid)); c.unref();",
})) writeFileSync(path.join(project, name), content);
git('add', '.');
git('commit', '-q', '-m', 'scripts');
const profile = path.join(work, 'profile');
mkdirSync(profile, { recursive: true });
const fakeCli = path.join(root, 'tests', 'fixtures', 'fake-cli.mjs');
const bin = path.join(work, 'bin');
mkdirSync(bin);
// Every CLI LUDYN knows points at the stand-in, so nothing real can ever be picked (a judging seat included).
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
async function until(read, accept, what, timeoutMs = 20_000) {
  const deadline = Date.now() + timeoutMs;
  let last;
  do {
    last = await read();
    if (accept(last)) return last;
    await sleep(200);
  } while (Date.now() < deadline);
  throw new Error(`Timed out waiting for ${what}. Last: ${JSON.stringify(last)?.slice(0, 300)}`);
}
async function launch(extra = {}) {
  const env = { ...process.env, LOCALAPPDATA: path.join(work, 'localappdata'), LUDYN_TEST_TOOLS: '1', LUDYN_LOG_INPUT: '1', ...extra };
  for (const name of Object.keys(env)) if (name.toUpperCase() === 'PATH') env.PATH = `${bin};${env[name]}`;
  for (const name of Object.keys(env)) if (name.toUpperCase() === 'PATH' && name !== 'PATH') delete env[name];
  delete env.ELECTRON_RENDERER_URL;
  // Inherited from the agent's own shell, not a user's: it keeps cmd from finding a program in the current folder, so
  // `pass.cmd` would not be found. LUDYN does not remove it from a recipe's environment (the same as the user's terminal).
  for (const name of Object.keys(env)) if (name.toLowerCase() === 'nodefaultcurrentdirectoryinexepath') delete env[name];
  app = await electron.launch({ executablePath: createRequire(import.meta.url)('electron'), args: [root, `--profile=${profile}`], env, timeout: 60_000 });
  page = await app.firstWindow({ timeout: 30_000 });
  await page.locator('[data-testid="connection"][data-state="live"][data-ready="true"]').waitFor({ timeout: 20_000 });
  await page.evaluate(() => document.fonts.ready);
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setBounds({ x: 20, y: 10, width: 1400, height: 900 }));
  access = await page.evaluate(() => window.ludynShell.getApiAccess());
}
const $ = (testId) => page.locator(`[data-testid="${testId}"]`);
/** A picture; the Windows user name is shown as <user> (text, and a cover over boxes holding it). */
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
      Object.assign(cover.style, { position: 'fixed', left: `${rect.left}px`, top: `${rect.top}px`, width: `${rect.width}px`, height: `${rect.height}px`, boxSizing: 'border-box', zIndex: '99999', overflow: 'hidden', whiteSpace: 'pre', background: look.backgroundColor, color: look.color, font: look.font, padding: look.padding, border: look.border, borderRadius: look.borderRadius });
      cover.textContent = box.value.split(user).join('<user>');
      document.body.appendChild(cover);
    }
  }, user);
  await (locator ?? page).screenshot({ path: path.join(shotsDir, `${name}.png`) });
  await page.evaluate(() => document.querySelectorAll('.__mask-cover').forEach((cover) => cover.remove()));
};
const openSettingsTab = async () => {
  if ((await $('settings-page').count()) === 0) await $('open-settings').click();
  await $('settings-tab-checkRecipes').click();
  await $('recipes').waitFor();
};
const closeSettings = async () => {
  if ((await $('settings-page').count()) > 0) await $('open-settings').click();
};
const deskOpen = async () => {
  if ((await $('desk-panel').count()) === 0) await pressDesk(page);
  await $('desk-panel').waitFor();
};
const send = (memberId, items) => api('POST', `/members/${memberId}/proofs/send`, { items });
const settled = (slipId) => api('POST', `/proofs/${slipId}/settled`);

let exitCode = 0;
try {
  await launch();
  const projectId = (await api('POST', '/projects', { folderPath: project })).id;
  const engineer = (await api('POST', `/projects/${projectId}/members`, { roleId: 'engineer', cli: 'claude-code', name: '程式', start: true })).id;
  await page.reload();
  await page.locator('[data-testid="connection"][data-state="live"][data-ready="true"]').waitFor({ timeout: 20_000 });
  if ((await $('open-project').count()) > 0) await $('open-project').first().click();

  // 1. Registering a recipe with the mouse: waiting for approval, the full text and the sentence about running your own program.
  await openSettingsTab();
  assert.equal(await $('settings-tab-checkRecipes').innerText(), '驗法');
  await $('recipes-add').click();
  await $('recipes-form').waitFor();
  await $('recipes-name').fill('單元測試');
  await $('recipes-command').fill('pass.cmd');
  await $('recipes-timeout').fill('60');
  await $('recipes-success-exit0').check();
  await shot('01-register');
  await $('recipes-save').click();
  await page.locator('[data-testid="recipes-detail"][data-name="單元測試"]').waitFor();
  assert.equal(await $('recipes-state').innerText(), '待放行');
  const explain = await $('recipes-explain').innerText();
  assert.match(explain, /^這個指令會在專案資料夾裡執行，等於執行你自己的程式/);
  assert.match(explain, /已經自己脫離出去的程式結束不到。$/);
  assert.equal(await $('recipes-full-command').innerText(), 'pass.cmd');
  await shot('02-waiting', $('recipes-detail'));
  passed('驗法: registered by the mouse; 待放行 with the full text and the reviewed sentence (runs your own program; the three differences)');

  // 2. Approved; the list shows name and state only; the judging seat switch.
  await $('recipes-approve').click();
  await page.locator('[data-testid="recipes-detail"][data-approved="true"]').waitFor();
  assert.equal(await $('recipes-state').innerText(), '已放行');
  assert.equal(await page.locator('[data-testid="recipes-row"][data-name="單元測試"]').innerText().then((text) => text.replace(/\s+/g, ' ').trim()), '單元測試 已放行');
  assert.equal(await $('recipes-seat-switch').isChecked(), true);
  assert.match(await $('recipes-seat').innerText(), /沒有測試隊員時，用判讀席判讀[\s\S]*關掉時，判讀項會放到我的桌面，由你看證物決定。/);
  await shot('03-approved-and-seat-switch');
  passed('已放行; each list row is the name and the state only; the project switch 沒有測試隊員時，用判讀席判讀 (on)');
  // More recipes for the rest, through the window's own routes.
  for (const [name, command, timeoutSeconds] of [['會失敗', 'fail.cmd', 60], ['很慢', 'slow.cmd', 1], ['等八秒', 'wait8.cmd', 60], ['留下程式', 'daemon.cmd', 30]]) {
    const made = await api('POST', `/projects/${projectId}/check-recipes`, { name, command, timeoutSeconds, success: { kind: 'exit0' } });
    await api('POST', `/check-recipes/${made.id}/approve`, { seen: made.hash });
  }

  // 3. A round on the worksheet, then 送驗 from its ticket with the mouse.
  await closeSettings();
  const pane = page.locator(`[data-testid="pane"][data-member="${engineer}"]`);
  await page.locator(`[data-testid="lineup"] [data-member="${engineer}"] [data-testid="member-select"]`).click();
  await pane.locator('.xterm-helper-textarea').waitFor({ state: 'attached', timeout: 20_000 });
  await sleep(1500);
  const say = async (text) => {
    await enterIn(page, pane, text);
    await sleep(400);
  };
  await say('edit src/save.ts');
  await say('say 存檔修好了。');
  // The ticket is on the steps page; the pane opens on the conversation.
  await pane.locator('[data-testid="sheet-page-steps"]').click();
  await pane.locator('[data-testid="proof-send-open"]').waitFor({ timeout: 15_000 });
  await pane.locator('[data-testid="proof-send-open"]').click();
  const form = pane.locator('[data-testid="proof-send-form"]');
  await form.locator('[data-testid="proof-send-description"]').fill('單元測試會過');
  await form.locator('[data-testid="proof-send-expected"]').fill('結束代碼 0');
  await form.locator('[data-testid="proof-send-recipe"]').selectOption('單元測試');
  await form.locator('[data-testid="proof-send-add"]').click();
  await form.locator('[data-testid="proof-send-description"]').nth(1).fill('讀檔後手感沒變');
  await form.locator('[data-testid="proof-send-kind"]').nth(1).selectOption('hands_on');
  await form.locator('[data-testid="proof-send-expected"]').nth(1).fill('和改之前一樣');
  await shot('04-send-form', form);
  await form.locator('[data-testid="proof-send-submit"]').click();
  const stamp = pane.locator('[data-testid="proof-stamp"]').last();
  await until(() => stamp.innerText().catch(() => ''), (text) => text === '待親測', 'the stamp to read 待親測').catch(async (error) => {
    console.error('slips:', JSON.stringify((await api('GET', `/projects/${projectId}/proofs`)).items.map((slip) => ({ result: slip.result, items: slip.items, exhibits: slip.exhibits }))));
    throw error;
  });
  await stamp.click();
  await pane.locator('[data-testid="proof-exhibit-open"]').first().click();
  await pane.locator('[data-testid="proof-exhibit-text"]').waitFor();
  assert.match(await pane.locator('[data-testid="proof-exhibit-text"]').innerText(), /ok-line/);
  await shot('05-stamp-items-exhibit', pane.locator('[data-testid="proof-stamps"]'));
  passed('送驗 from the ticket by the mouse (a machine item with 單元測試, a hands-on item): 驗章 待親測; the items open with 判定：LUDYN and the exhibit');

  // 4. My Desk: the hands-on check, decided by the mouse.
  await deskOpen();
  const handsOn = page.locator('[data-testid="proof-desk-handson"]').first();
  await handsOn.waitFor();
  assert.equal(await handsOn.locator('[data-testid="proof-desk-handson-open"]').innerText(), '程式的驗單有 1 項等你親測');
  // Whose slip and which project, by name.
  assert.equal(await page.locator('[data-testid="proof-desk"]').first().locator('[data-testid="proof-desk-who"]').innerText().then((text) => text.replace(/\s+/g, '')), 'proof-game程式', 'project, then member (the separator is drawn by CSS)');
  await shot('06-desk-hands-on', page.locator('[data-testid="proof-desk"]').first());
  // The line leads to the slip: the member's worksheet, the slip opened on its ticket.
  const handsOnSlip = await page.locator('[data-testid="proof-desk"]').first().getAttribute('data-slip');
  await handsOn.locator('[data-testid="proof-desk-handson-open"]').click();
  await pane.locator(`[data-testid="proof-stamp-slip"][data-slip="${handsOnSlip}"] [data-testid="proof-items"]`).waitFor({ timeout: 10_000 });
  await deskOpen();
  await page.locator('[data-testid="proof-desk-handson"]').first().locator('[data-testid="proof-rule-passed"]').click();
  // My Desk is a page over the ticket since the sticker look (2026-12-19).
  await $('desk-close').click();
  await until(() => stamp.innerText().catch(() => ''), (text) => text === '通過', 'the stamp to read 通過');
  passed('我的桌面: 程式的驗單有 1 項等你親測, with its project and member; the line leads to the slip, opened on its ticket; 通過 by the mouse turns the stamp into 通過');

  // 5. A judging seat to open: what is said before it opens; opened by the mouse.
  const seatSlip = (await send(engineer, [
    { description: '單元測試會過', kind: 'machine', expected: '結束代碼 0', recipe: '單元測試' },
    { description: '輸出有 ok-line', kind: 'read', expected: '看得到 ok-line' },
  ])).proof_slip_id;
  await settled(seatSlip);
  const seatLine = page.locator(`[data-testid="proof-desk"][data-slip="${seatSlip}"] [data-testid="proof-desk-seat"]`);
  await deskOpen();
  await seatLine.locator('[data-testid="proof-seat-open"]').waitFor();
  // Three CLIs here (all stand-ins): the seat is a different vendor from the changer (Claude Code), so Codex, and no
  // same-vendor sentence (that one shows with a single CLI; the core test covers it).
  assert.equal(await seatLine.locator('[data-testid="proof-seat-usage"]').innerText(), '會開 1 席判讀席，用 Codex，花的是你的 Codex 額度。');
  assert.equal(await seatLine.locator('[data-testid="proof-seat-same-vendor"]').count(), 0);
  assert.ok(!/費用|cost|便宜|cheap|model|模型/i.test(await seatLine.innerText()), 'no cost comparison, no model advice');
  await shot('07-desk-seat', page.locator(`[data-testid="proof-desk"][data-slip="${seatSlip}"]`));
  await seatLine.locator('[data-testid="proof-seat-open"]').click();
  await until(() => api('GET', `/proofs/${seatSlip}`), (slip) => slip.result === 'passed', 'the seat to judge');
  passed('開判讀席 before it opens: 會開 1 席判讀席，用 Codex，花的是你的 Codex 額度。 (a different vendor from the changer, so no same-vendor sentence); no cost or model words; opened by the mouse, judged');

  // 5b. Why an item is blocked, on the ticket, in LUDYN's fixed words (a recipe that times out after 1
  // second).
  const blockedSlip = (await send(engineer, [{ description: '很慢的測試', kind: 'machine', expected: '結束', recipe: '很慢' }])).proof_slip_id;
  await settled(blockedSlip);
  await deskOpen();
  await $('desk-close').click();
  const blockedStamp = pane.locator(`[data-testid="proof-stamp-slip"][data-slip="${blockedSlip}"] [data-testid="proof-stamp"]`);
  await until(() => blockedStamp.innerText().catch(() => ''), (text) => text === '驗不了', 'the blocked stamp');
  await blockedStamp.click();
  const reason = pane.locator(`[data-testid="proof-stamp-slip"][data-slip="${blockedSlip}"] [data-testid="proof-item-reason"]`);
  // The label and the reason (the gap between them is drawn by CSS).
  assert.equal(await reason.innerText().then((text) => text.replace(/\s+/g, '')), '理由逾時1秒，沒有結束代碼');
  await shot('07b-blocked-reason', pane.locator(`[data-testid="proof-stamp-slip"][data-slip="${blockedSlip}"]`));
  passed('驗不了 on the ticket with its reason in the reviewed words: 逾時 1 秒，沒有結束代碼');

  // 5c. A command that ended and left a program holding its output: its own result, and the sentence beside the exhibit.
  const heldSlip = (await send(engineer, [{ description: '建置會過', kind: 'machine', expected: '結束代碼 0', recipe: '留下程式' }])).proof_slip_id;
  await settled(heldSlip);
  process.kill(Number(readFileSync(path.join(work, 'stays.pid'), 'utf8')));
  const heldTicket = pane.locator(`[data-testid="proof-stamp-slip"][data-slip="${heldSlip}"]`);
  await until(() => heldTicket.locator('[data-testid="proof-stamp"]').innerText().catch(() => ''), (text) => text === '通過', 'the stamp of the command that left a program');
  await heldTicket.locator('[data-testid="proof-stamp"]').click();
  const heldLine = await heldTicket.locator('[data-testid="proof-exhibit"]').innerText();
  assert.ok(heldLine.includes('還有程式占著輸出，後面的沒有收') && !heldLine.includes('逾時'), heldLine);
  await shot('07c-output-held', heldTicket);
  passed('通過 by its own exit code though a program it left holds the output: 還有程式占著輸出，後面的沒有收');

  // 6. Two failing rounds in a row; the same item blocked twice.
  await deskOpen();
  const third = (await api('POST', `/projects/${projectId}/members`, { roleId: 'engineer', cli: 'claude-code', name: '程式三' })).id;
  for (let round = 0; round < 2; round++) await settled((await send(third, [{ description: '會失敗的測試', kind: 'machine', expected: '全過', recipe: '會失敗' }])).proof_slip_id);
  await page.locator('[data-testid="proof-desk-rounds"]').waitFor();
  assert.equal(await page.locator('[data-testid="proof-desk-rounds"]').innerText(), '程式三的驗單連續 2 輪沒過，停下來等你看');
  await shot('08-desk-rounds', page.locator('[data-testid="proof-desk-rounds"]').locator('xpath=..'));
  const other = (await api('POST', `/projects/${projectId}/members`, { roleId: 'engineer', cli: 'claude-code', name: '程式二' })).id;
  for (let round = 0; round < 2; round++) await settled((await send(other, [{ description: '很慢的測試', kind: 'machine', expected: '結束', recipe: '很慢' }])).proof_slip_id);
  await page.locator('[data-testid="proof-desk-blocked"]').waitFor();
  assert.equal(await page.locator('[data-testid="proof-desk-blocked"]').innerText(), '同一項連續 2 輪驗不了，多半是驗法或環境要你處理');
  // The sentence has no name in it; the line above it says whose it is.
  assert.equal(await page.locator('[data-testid="proof-desk-blocked"]').locator('xpath=..').locator('[data-testid="proof-desk-who"]').innerText().then((text) => text.replace(/\s+/g, '')), 'proof-game程式二');
  await shot('09-desk-blocked-twice', page.locator('[data-testid="proof-desk-blocked"]').locator('xpath=..'));
  passed('我的桌面: 連續 2 輪沒過; 同一項連續 2 輪驗不了');

  // 7. A slip running for 8 seconds; meanwhile the CLI asks for a permission. It keeps waiting.
  // My Desk is a page over the terminal since the sticker look (2026-12-19): closed before typing there.
  await $('desk-close').click();
  const inputLog = path.join(profile, 'state', 'input-log.txt');
  const running = (await send(engineer, [{ description: '等八秒', kind: 'machine', expected: '結束', recipe: '等八秒' }])).proof_slip_id;
  await say('permission npm run build');
  const linesBefore = existsSync(inputLog) ? readFileSync(inputLog, 'utf8').split('\n').filter(Boolean).length : 0;
  // The log really records: what was typed for "permission" just now is in it (else an unchanged count would prove nothing).
  assert.ok(linesBefore > 0, 'the input log records what is typed');
  await until(() => api('GET', `/members/${engineer}/sheet`), (sheet) => sheet.items.at(-1)?.items?.some((item) => item.kind === 'permission' && item.state === 'waiting'), 'the permission request on the worksheet');
  const done = await settled(running);
  assert.equal(done.items[0].ruling, 'passed');
  await sleep(1000);
  const sheet = await api('GET', `/members/${engineer}/sheet`);
  assert.ok(sheet.items.at(-1).items.some((item) => item.kind === 'permission' && item.state === 'waiting'), 'still waiting after the slip finished');
  const terminalText = await textInTerminal(pane);
  assert.ok(!/permission ->/.test(terminalText), 'the CLI got no answer');
  const linesAfter = existsSync(inputLog) ? readFileSync(inputLog, 'utf8').split('\n').filter(Boolean).length : 0;
  assert.equal(linesAfter, linesBefore, 'no key was written into the terminal while the slip ran');
  passed('during the slip the CLI asked for a permission; after the slip it still waits, got no answer, and no key was written into its terminal (input log unchanged)');

  // 8. A judging seat that changes the project's files: the result does not count (a run with the stand-in told to touch).
  await app.close();
  await launch({ FAKECLI_SIDE_TOUCH: '1' });
  const touched = (await send(engineer, [
    { description: '單元測試會過', kind: 'machine', expected: '結束代碼 0', recipe: '單元測試' },
    { description: '輸出有 ok-line', kind: 'read', expected: '看得到 ok-line' },
  ])).proof_slip_id;
  await settled(touched);
  await api('POST', `/proofs/${touched}/seat`).catch(() => undefined);
  await deskOpen();
  await page.locator('[data-testid="proof-desk-touched"]').waitFor();
  assert.equal(await page.locator('[data-testid="proof-desk-touched"]').innerText(), '判讀席動到了專案檔案，這次的結果不算數');
  await shot('10-desk-seat-touched', page.locator('[data-testid="proof-desk-touched"]').locator('xpath=..'));
  await shot('11-desk-all', $('desk-panel'));
  passed('我的桌面: 判讀席動到了專案檔案，這次的結果不算數; all five kinds seen');

  // 9. The tab at 860 wide (the desk closed first, so the tab is what shows).
  if ((await $('desk-panel').count()) > 0) await $('desk-close').click();
  await openSettingsTab();
  await page.locator('[data-testid="recipes-row"][data-name="單元測試"]').click();
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setBounds({ x: 20, y: 10, width: 860, height: 900 }));
  await sleep(500);
  const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
  assert.ok(overflow <= 0, `no sideways scrolling at 860 wide (${overflow} px)`);
  await shot('12-recipes-860');
  passed('驗法 at 860 wide: no sideways scrolling');
} catch (error) {
  exitCode = 1;
  console.error(error);
  if (page) await shot('failure').catch(() => undefined);
} finally {
  await app?.close().catch(() => undefined);
}
console.log(exitCode === 0 ? `\n${step} checks passed.` : `\n${step} checks passed before the failure.\nFAILED`);
process.exit(exitCode);
