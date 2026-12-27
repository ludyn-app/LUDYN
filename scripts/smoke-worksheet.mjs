// Checks the worksheet in the window (#13). The stand-in// Claude Code calls the hooks LUDYN wrote for it and holds a
// permission request or a question until it is answered,// as the real one does; answers are given only by clicking in
// the window.////   node scripts/smoke-worksheet.mjs                                     the compiled app in dist///  
// node scripts/smoke-worksheet.mjs --exe out/LUDYN-win32-x64/LUDYN.exe     the packaged app//   node
// scripts/smoke-worksheet.mjs --shots <folder> CLIs are stand-ins only, so no real Claude Code or Codex is started.

import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import os from 'node:os';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import { parseArgs } from 'node:util';
import { makePicture } from '../tests/fixtures/picture.mjs';
import { electron } from './lib/electron.mjs';
import { backToFirstScreen } from './lib/first-screen.mjs';
import { pressDesk, setScope } from './lib/new-look.mjs';
import { enterIn } from './lib/terminal-keys.mjs';

const root = path.resolve(import.meta.dirname, '..');
const { values: options } = parseArgs({ options: { exe: { type: 'string' }, shots: { type: 'string' } } });
const shotsDir = path.resolve(root, options.shots ?? path.join(os.tmpdir(), 'ludyn-worksheet-shots'));
mkdirSync(shotsDir, { recursive: true });
const workDir = mkdtempSync(path.join(os.tmpdir(), 'worksheet-smoke-'));
const profile = path.join(workDir, 'profile');
const projectDir = path.join(workDir, 'castle-game');
mkdirSync(projectDir, { recursive: true });
// A git project, so LUDYN's files can be kept out of commits with .git/info/exclude.
spawnSync('git', ['init', '-q', '-b', 'main'], { cwd: projectDir });
// An npm script is judged by what it runs, read from package.json; without one `npm run build` is a heavy item
// ("LUDYN 認不出這個動作"). The project has a build script that only type-checks, so it stays an ordinary item.
writeFileSync(path.join(projectDir, 'package.json'), JSON.stringify({ name: 'castle-game', private: true, scripts: { build: 'tsc --noEmit' } }, null, 2));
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
async function typeIn(memberId, text) {
  await page.locator(`[data-testid="lineup"] [data-member="${memberId}"] [data-testid="member-select"]`).click();
  await enterIn(page, page.locator(`[data-testid="pane"][data-member="${memberId}"]`), text);
}
const row = (memberId) => page.locator(`[data-testid="lineup"] [data-member="${memberId}"]`);

const pane = (memberId) => page.locator(`[data-testid="pane"][data-member="${memberId}"]`);
const sheet = (memberId) => pane(memberId).locator('[data-testid="worksheet"]');
/** The steps page (the conversation opens first), with the slips at hand opened. */
async function steps(memberId) {
  await pane(memberId).locator('[data-testid="sheet-page-steps"]').click();
}
async function openSlip(memberId) {
  await pane(memberId).locator('[data-testid="slip-open"][aria-expanded="false"]').click();
}
async function waitRunning(memberId) {
  await sleep(1500);
  if (!(await api('GET', `/members/${memberId}`)).now.running) await api('POST', `/members/${memberId}/sessions`, {});
  await until(() => api('GET', `/members/${memberId}`), (member) => member.now.running, 'the member to run');
  await pane(memberId).locator('.xterm-helper-textarea').waitFor({ state: 'attached', timeout: 15_000 });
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
  await backToFirstScreen(page); // LUDYN seats a first member by itself: removed openly
// (scripts/lib/first-screen.mjs)
  const project = (await api('GET', '/projects')).items[0];
  const coder = await api('POST', `/projects/${project.id}/members`, { roleId: 'engineer', cli: 'claude-code', name: '程式' });
  await row(coder.id).locator('[data-testid="member-select"]').click();
  await waitRunning(coder.id);

  console.log('The worksheet is what shows first');
  await sheet(coder.id).waitFor();
  assert.equal(await pane(coder.id).locator('[data-testid="source-stamp"]').innerText(), '工作紙完整');
  assert.equal(await pane(coder.id).locator('[data-testid="terminal-drawer"]').getAttribute('data-lifted'), 'false');
  passed('worksheet 1', 'a new member shows the worksheet, stamped 工作紙完整, with the terminal lowered in its drawer');
  await steps(coder.id);

  console.log('A round: command, change, a clearance slip answered by a click');
  await typeIn(coder.id, 'start');
  await typeIn(coder.id, 'run npm test');
  await typeIn(coder.id, 'edit src/save.ts');
  await typeIn(coder.id, 'permission npm run build');
  const clearance = sheet(coder.id).locator('[data-testid="clearance-slip"]');
  await openSlip(coder.id);
  await clearance.waitFor();
  assert.equal(await clearance.locator('[data-testid="clearance-what"]').innerText(), 'npm run build');
  assert.match(await clearance.innerText(), /要執行指令/);
  // An ordinary item is allowed with one click; the heavy mark and the hold are for heavy items only.
  assert.equal(await clearance.getAttribute('data-heavy'), 'false', 'npm run build with a type-check script is an ordinary item');
  passed('worksheet 3', 'the clearance slip names the action (要執行指令) and the whole command, with 准這次 and 不准');
  await shot('01-clearance-slip');
  await clearance.locator('[data-testid="clearance-allow"]').click();
  const strip = sheet(coder.id).locator('[data-testid="ruling-strip"][data-kind="permission"]');
  await until(() => strip.count().then(async (count) => (count ? strip.innerText() : '')), (text) => /執行了/.test(text), 'the strip to say it ran');
  passed('worksheet 2', `after the click the slip shrinks to a strip with what the CLI really did: ${await strip.innerText()}`);

  console.log('A request slip: an option and a handwritten line');
  await typeIn(coder.id, 'ask-card');
  const request = sheet(coder.id).locator('[data-testid="request-slip"]');
  await openSlip(coder.id);
  await request.waitFor();
  assert.equal(await request.locator('[data-testid="request-option"]').count(), 2);
  assert.match(await request.innerText(), /Which color\?[\s\S]*Red[\s\S]*warm[\s\S]*Blue[\s\S]*cool/);
  await shot('02-request-slip');
  await request.locator('[data-testid="request-option"]', { hasText: 'Blue' }).click();
  await request.locator('[data-testid="request-stamp"]').click();
  await until(() => sheet(coder.id).locator('[data-testid="ruling-strip"][data-kind="question"]').count(), (count) => count === 1, 'the question strip');
  passed('worksheet 3', 'the request slip shows the question, each option and its description; one click and 蓋章 answers it');

  console.log('The round ends: its ticket');
  // The question began a round of its own (the stand-in reports its prompt first, as a real CLI does): a change in it too.
  await typeIn(coder.id, 'edit src/save.ts');
  await typeIn(coder.id, 'say 存檔改好了，測試都過了。');
  const round = sheet(coder.id).locator('[data-testid="round"]').last();
  await until(() => round.getAttribute('data-open'), (value) => value === 'false', 'the round to close');
  assert.equal(await round.locator('[data-testid="report"]').innerText(), '存檔改好了，測試都過了。');
  assert.match(await round.locator('[data-testid="rulings"]').innerText(), /〔批〕：Blue/);
  assert.equal(await round.locator('[data-testid="change-list"]').innerText(), 'src/save.ts +2 −1');
  passed('decision 9', 'the ticket has the report, the rulings (〔批〕：Blue) and the changed files, without opening anything');
  await shot('03-ticket');

  console.log('the step under way, pass and fail, the failure\'s lines, lines added and removed, code');
  await typeIn(coder.id, 'start');
  await typeIn(coder.id, 'busy npm test');
  const underWay = sheet(coder.id).locator('[data-testid="step-under-way"]');
  await underWay.waitFor();
  assert.match(await underWay.innerText(), /正在跑 npm test（/);
  passed('worksheet 2', `the step under way shows with its clock: ${await underWay.innerText()}`);
  await typeIn(coder.id, 'run npm test');
  await typeIn(coder.id, 'fail npm run lint');
  await typeIn(coder.id, 'read src/save.ts');
  await typeIn(coder.id, 'edit src/save.ts');
  await typeIn(coder.id, 'create src/backup.ts');
  await typeIn(coder.id, 'say-code');
  const third = sheet(coder.id).locator('[data-testid="round"]').last();
  await until(() => third.getAttribute('data-open'), (value) => value === 'false', 'the third round to close');
  assert.equal(await third.locator('[data-testid="step-under-way"]').count(), 0, 'nothing under way once done');
  const stubs = third.locator('[data-testid="command-stub"]');
  assert.deepEqual(await stubs.locator('[data-testid="command-verdict"]').allInnerTexts(), ['過', '失敗']);
  const tail = await third.locator('[data-testid="command-tail"]').innerText();
  assert.equal(tail.split('\n').length, 10);
  assert.match(tail, /^error line 3[\s\S]*error line 12$/);
  passed('worksheet 2', 'a failed command shows its 失敗 stamp and its last 10 lines without opening anything; each command has its time');
  assert.match(await third.locator('[data-testid="step-strip"] summary').innerText(), /做了 5 步・改 2 檔・跑 2 個指令・讀 1 檔・1 個失敗/);
  // The timeline: told apart by kind; folded once the round is over.
  const timeline = third.locator('[data-testid="step-strip"]');
  assert.equal(await timeline.evaluate((el) => el.open), false);
  await timeline.locator("summary").click();
  const kinds = await timeline.locator(`[data-testid="timeline-entry"]`).evaluateAll((list) => list.map((el) => el.dataset.kind + (el.dataset.failed === 'true' ? '!' : '')));
  assert.deepEqual([...new Set(kinds)].sort(), ['change', 'read', 'report', 'run', 'run!']);
  const dots = await timeline.locator(".timeline__dot").evaluateAll((list) => [...new Set(list.map((el) => getComputedStyle(el).backgroundColor + el.textContent))].length);
  assert.equal(dots, 4);
  assert.match(await timeline.locator(`[data-failed="true"]`).innerText(), /失敗[\s\S]*error line 12/);
  await timeline.scrollIntoViewIfNeeded();
  await shot('03c-timeline');
  await timeline.locator("summary").click();
  passed('crew-feel 2', 'the round as a timeline: read, changed, ran and reported each with its own colour and sign');
  passed('worksheet 3', 'the step strip counts every tool call: 5 steps for the 5 reported (2 commands, 1 read, 2 changes)');
  assert.deepEqual(await third.locator('[data-testid="change-file"]').allInnerTexts(), ['src/save.ts +2 −1', '、src/backup.ts +3 −0']);
  passed('worksheet 2', 'the change list gives each file with its lines added and removed');
  const code = third.locator('[data-testid="report-code"]');
  assert.equal((await code.locator('[data-testid="report-code-head"]').innerText()).split('\n').length, 15);
  assert.match(await code.locator('[data-testid="report-code-rest"] summary').innerText(), /展開其餘 5 行/);
  await code.locator('[data-testid="report-code-copy"]').waitFor();
  passed('worksheet 2', 'code in the report shows its first 15 lines with a copy button; the other 5 fold');
  await third.scrollIntoViewIfNeeded();
  await shot('03b-steps-failure-lines-code');

  console.log('Answered in the terminal first');
  await typeIn(coder.id, 'start');
  await typeIn(coder.id, 'ask-card-in-terminal Red');
  const terminalStrip = sheet(coder.id).locator('[data-testid="ruling-strip"][data-state="terminal"]');
  await until(() => terminalStrip.count().then(async (count) => (count ? terminalStrip.innerText() : '')), (text) => /已在終端機回答：Red/.test(text), 'the terminal answer');
  passed('worksheet 2', `the slip says it was answered in the terminal, with what the CLI got: ${await terminalStrip.innerText()}`);
  await shot('04-answered-in-terminal');

  console.log('Lift and lower the terminal');
  await pane(coder.id).locator('[data-testid="source-stamp"]').click();
  await page.keyboard.press('Control+Backquote');
  await until(() => pane(coder.id).locator('[data-testid="terminal-drawer"]').getAttribute('data-lifted'), (value) => value === 'true', 'the drawer to lift');
  await shot('05-terminal-lifted');
  await page.keyboard.press('Control+Backquote');
  await until(() => pane(coder.id).locator('[data-testid="terminal-drawer"]').getAttribute('data-lifted'), (value) => value === 'false', 'the drawer to lower');
  assert.ok((await api('GET', `/members/${coder.id}`)).now.running, 'the member keeps running');
  passed('worksheet 2', 'Ctrl+Backquote lifts and lowers the terminal; the member keeps running');

  console.log('Two slips side by side, and a Codex member');
  const second = await api('POST', `/projects/${project.id}/members`, { roleId: 'engineer', cli: 'claude-code', name: '美術' });
  await row(second.id).locator('[data-testid="member-select"]').click();
  await waitRunning(second.id);
  await steps(second.id);
  await typeIn(coder.id, 'permission rm -rf build');
  await typeIn(second.id, 'ask-card');
  // Both members on screen together.
  if ((await row(coder.id).getAttribute('data-shown')) !== 'true') await row(coder.id).locator('[data-testid="member-shown"]').click();
  await openSlip(coder.id);
  await openSlip(second.id);
  await sheet(coder.id).locator('[data-testid="clearance-slip"]').waitFor();
  // Deleting is a heavy item, marked with its reason; 不准 still answers it with one click.
  assert.equal(await sheet(coder.id).locator('[data-testid="clearance-slip"]').getAttribute('data-heavy'), 'true');
  assert.match(await sheet(coder.id).locator('[data-testid="clearance-heavy-why"]').innerText(), /刪/);
  await sheet(second.id).locator('[data-testid="request-slip"]').waitFor();
  await shot('06-clearance-and-request-side-by-side');
  passed('worksheet 3', 'a clearance slip and a request slip on screen together (picture 06)');
  await sheet(coder.id).locator('[data-testid="clearance-deny"]').click();
  await sheet(coder.id).locator('[data-testid="ruling-strip"][data-state="answered"]').last().waitFor();
  await sheet(second.id).locator('[data-testid="request-note"]').fill('都不要，用綠色');
  // What was typed stays while the other member's slip turns into a strip.
  await sleep(1000);
  assert.equal(await sheet(second.id).locator('[data-testid="request-note"]').inputValue(), '都不要，用綠色');
  await sheet(second.id).locator('[data-testid="request-stamp"]').click();
  await until(() => sheet(second.id).locator('[data-testid="ruling-strip"]').last().innerText(), (text) => /都不要，用綠色/.test(text), 'the handwritten ruling');
  passed('worksheet 3', `a handwritten ruling alone is sent: ${await sheet(second.id).locator('[data-testid="ruling-strip"]').last().innerText()}`);
  console.log('The tickets join the turn-in');
  const questId = (await api('POST', `/members/${second.id}/quests`, { title: '存檔', text: '把存檔改成兩份' })).id;
  await until(async () => (await api('GET', `/quests/${questId}`)).holderMemberId === second.id, (held) => held, 'the quest to reach 美術');
  await sleep(1500);
  await typeIn(second.id, 'start');
  await typeIn(second.id, 'edit src/save.ts');
  await typeIn(second.id, 'say 存檔改成兩份了。');
  await until(async () => (await api('GET', `/members/${second.id}/sheet`)).items.at(-1)?.report, (report) => report === '存檔改成兩份了。', 'the round to end');
  await api('POST', `/members/${second.id}/tools/hand_over`, { quest_id: questId, kind: 'done', files: [makePicture(projectDir)], note: '做完了' });
  if ((await $('desk-panel').count()) === 0) await pressDesk(page);
  const turnedIn = page.locator('[data-testid="desk-item"][data-kind="turned-in"]');
  await turnedIn.waitFor();
  await turnedIn.locator('[data-testid="desk-item-tickets"]').waitFor();
  assert.match(await turnedIn.locator('[data-testid="desk-item-tickets"]').innerText(), /存檔改成兩份了。[\s\S]*src\/save\.ts/);
  passed('decision 9', 'the turn-in on 我的桌面 carries the tickets of the rounds since the quest began (report and changed files)');
  await shot('07-turn-in-with-tickets');
  await $('desk-close').click();

  const planner = await api('POST', `/projects/${project.id}/members`, { roleId: 'engineer', cli: 'codex', name: '企劃' });
  await row(planner.id).locator('[data-testid="member-select"]').click();
  await waitRunning(planner.id);
  assert.equal(await pane(planner.id).locator('[data-testid="source-stamp"]').innerText(), '只有文字');
  passed('worksheet 5', 'a Codex member is stamped 只有文字: no buttons are made up for what it does not report');
  await shot('08-codex-text-only');

  console.log("LUDYN's files in the project, only with consent");
  const consent = pane(planner.id).locator('[data-testid="project-files-card"]');
  await consent.waitFor();
  // The card may start folded to its 44 px bar: the bar has no 同意; it is unfolded to read and answer.
  if ((await consent.getAttribute('data-folded')) === 'true') {
    assert.equal(await consent.locator('[data-testid="project-files-yes"]').count(), 0, 'no 同意 on the folded bar');
    await consent.locator('[data-testid="project-files-unfold"]').click();
  }
  assert.match(await consent.innerText(), /\.codex\/hooks\.json[\s\S]*\.git\/info\/exclude[\s\S]*\/hooks/);
  assert.ok(!existsSync(path.join(projectDir, '.codex', 'hooks.json')), 'nothing written before the answer');
  passed('worksheet a, b', 'the first Codex member shows the card: the file, what it does, exclude, how to remove, and the /hooks review');
  await shot('09-consent-card');
  await consent.locator('[data-testid="project-files-yes"]').click();
  await pane(planner.id).locator('[data-testid="project-files-review"]').waitFor();
  assert.ok(existsSync(path.join(projectDir, '.codex', 'hooks.json')));
  assert.match(readFileSync(path.join(projectDir, '.git', 'info', 'exclude'), 'utf8'), /# LUDYN: [^\n]+\n\/\.codex\/hooks\.json\n# LUDYN: end/);
  passed('worksheet c, e', 'yes puts the file in and marks its exclude line; the pane says to review it once in Codex with /hooks');
  await $('open-settings').click();
  await setScope(page, `project:${project.id}`);
  const filesRow = page.locator('[data-testid="project-files-row"][data-cli="codex"]');
  await filesRow.waitFor();
  // A file from an earlier LUDYN (other content, recorded as LUDYN's own): settings say so; only the button replaces it.
  const hooksFile = path.join(projectDir, '.codex', 'hooks.json');
  const current = readFileSync(hooksFile, 'utf8');
  const earlier = '{"hooks":{"PreToolUse":[]}}\n';
  writeFileSync(hooksFile, earlier);
  const db = new DatabaseSync(path.join(profile, 'state', 'studio.sqlite'));
  db.prepare('UPDATE project_files SET sha256 = ? WHERE project_id = ?').run(createHash('sha256').update(earlier).digest('hex'), project.id);
  db.close();
  await setScope(page, 'global');
  await setScope(page, `project:${project.id}`);
  await filesRow.locator('[data-testid="project-files-outdated"]').waitFor();
  assert.equal(readFileSync(hooksFile, 'utf8'), earlier, 'nothing replaced before the button');
  await shot('10a-project-files-outdated');
  // Its buttons do not touch, and the whole content, opened, stays inside the row.
  const boxOf = (testId) => filesRow.locator(`[data-testid="${testId}"]`).boundingBox();
  const [updateBox, removeBox] = [await boxOf('project-files-update'), await boxOf('project-files-remove')];
  assert.ok(removeBox.x - (updateBox.x + updateBox.width) >= 8 || removeBox.y - (updateBox.y + updateBox.height) >= 8, 'room between the two buttons');
  await filesRow.locator('summary').click();
  const [rowBox, contentBox] = [await filesRow.boundingBox(), await filesRow.locator('pre').last().boundingBox()];
  assert.ok(contentBox.x >= rowBox.x - 1 && contentBox.x + contentBox.width <= rowBox.x + rowBox.width + 1, 'the content stays inside the row');
  await shot('10b-project-files-outdated-open');
  await filesRow.locator('[data-testid="project-files-update"]').click();
  await filesRow.locator('[data-testid="project-files-outdated"]').waitFor({ state: 'detached' });
  assert.equal(readFileSync(hooksFile, 'utf8'), current);
  passed('worksheet 8-3', 'a hooks file from an earlier LUDYN is told in the project settings and replaced only by the button');
  await filesRow.locator('[data-testid="project-files-remove"]').click();
  await page.locator('[data-testid="project-files-removed"]').waitFor();
  assert.ok(!existsSync(path.join(projectDir, '.codex', 'hooks.json')));
  assert.doesNotMatch(readFileSync(path.join(projectDir, '.git', 'info', 'exclude'), 'utf8'), /LUDYN/);
  passed('worksheet e', "project settings remove the file and LUDYN's exclude lines");
  await shot('10-project-files-removed');
  console.log(`\n${step} checks passed.`);
} catch (error) {
  exitCode = 1;
  console.error(error);
  if (page) await shot('failure').catch(() => undefined);
} finally {
  if (app) await app.close().catch(() => undefined);
}
process.exit(exitCode);
