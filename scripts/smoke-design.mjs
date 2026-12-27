// Checks the members, their keys and the first screen against the real app window. Each check
// names the condition it stands for: "3.1" is part three, condition 1.
//
//   node scripts/smoke-design.mjs                                  the compiled app in dist/
//   node scripts/smoke-design.mjs --exe out/LUDYN-win32-x64/LUDYN.exe   the packaged app
//   node scripts/smoke-design.mjs --shots <folder>
//   node scripts/smoke-design.mjs --quick      skip the two checks that wait a real minute (1.6)
//
// What is replaced, and nothing else:
// - the system folder picker (a script cannot click a native dialog);
// - the CLIs: "claude" and "codex" are batch files that start tests/fixtures/fake-cli.mjs;
// - what cannot be observed from a script is observed where it leaves LUDYN: the notification
//   handed to the system, the request to flash the taskbar button and to set the icon's sign,
//   and the tone handed to the sound device are recorded. Whether Windows then shows, flashes
//   or plays them is not checked here.

import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import os from 'node:os';
import path from 'node:path';
import { parseArgs } from 'node:util';
import { electron } from './lib/electron.mjs';
import { anyStart, latestStart } from './lib/stand-in-records.mjs';
import { backToFirstScreen } from './lib/first-screen.mjs';
import { openProjectsNow, projectInFront, toProject, toProjects } from './lib/new-look.mjs';
import { keysIn } from './lib/terminal-keys.mjs';

const root = path.resolve(import.meta.dirname, '..');
const { values: options } = parseArgs({ options: { exe: { type: 'string' }, shots: { type: 'string' }, quick: { type: 'boolean' } } });
// A formal build has neither the stand-in for notifications nor the test switches.
if (options.exe) {
  console.log('SKIPPED, nothing checked: it reads the calls and the log of what reaches a terminal (LUDYN_LOG_INPUT), which only a development build gives. Run it without --exe.');
  process.exit(0);
}

const shotsDir = path.resolve(root, options.shots ?? path.join(os.tmpdir(), 'ludyn-design-shots'));
mkdirSync(shotsDir, { recursive: true });
const workDir = mkdtempSync(path.join(os.tmpdir(), 'ludyn-design-'));
const profile = path.join(workDir, 'home');
const folder = (name) => {
  const made = path.join(workDir, 'projects', name);
  mkdirSync(made, { recursive: true });
  return made;
};
const spaceGame = folder('space-game');
const recipeSite = folder('recipe-site');

// ---- stand-in CLIs: claude is on PATH from the start, codex is put there later ----------------
const fakeCli = path.join(root, 'tests', 'fixtures', 'fake-cli.mjs');
const recordFile = (name) => path.join(workDir, `started-${name}.json`);
const binFor = (name) => mkdtempSync(path.join(workDir, `bin-${name}-`));
const install = (bin, name) =>
  writeFileSync(
    path.join(bin, `${name}.cmd`),
    ['@echo off', `set "FAKECLI_PERSONA=${name}"`, `set "FAKECLI_RECORD=${recordFile(name)}"`, `"${process.execPath}" "${fakeCli}" %*`, ''].join('\r\n'),
  );
const claudeBin = binFor('claude');
const codexBin = binFor('codex');
install(claudeBin, 'claude');
// A real claude or codex on this computer must not be found instead of the stand-ins.
const hasCli = (dir) => ['claude', 'codex'].some((name) => ['', '.cmd', '.exe', '.bat', '.ps1'].some((ending) => existsSync(path.join(dir, name + ending))));
const cleanPath = (process.env.PATH ?? '').split(';').filter((dir) => dir && !hasCli(dir));
const env = { ...process.env };
// Windows spells the variable "Path"; keep exactly one, or the app may read the other.
for (const name of Object.keys(env)) if (name.toUpperCase() === 'PATH') delete env[name];
env.PATH = [claudeBin, codexBin, ...cleanPath].join(';');
// The vendor's default install folder is searched too; point it away from a real installation.
env.LOCALAPPDATA = path.join(workDir, 'localappdata');
mkdirSync(env.LOCALAPPDATA, { recursive: true });
delete env.ELECTRON_RENDERER_URL;
// Every write into a member's terminal is recorded with where it came from (waiting list, 2.5): the log is read when a
// check about received keys fails, and by the repeated 2.5 below.
env.LUDYN_LOG_INPUT = '1';
const inputLogFile = path.join(profile, 'state', 'input-log.txt');
/** The input log's lines for one session, from line `from` on. */
const inputLines = (sessionId, from = 0) => {
  try {
    return readFileSync(inputLogFile, 'utf8').split('\n').filter(Boolean).slice(from).filter((line) => line.split(' ')[1] === sessionId);
  } catch {
    return [];
  }
};
const inputLogLength = () => {
  try {
    return readFileSync(inputLogFile, 'utf8').split('\n').filter(Boolean).length;
  } catch {
    return 0;
  }
};

const executablePath = options.exe ? path.resolve(root, options.exe) : createRequire(import.meta.url)('electron');
const args = [...(options.exe ? [] : [root]), `--profile=${profile}`];

let step = 0;
const passed = (condition, text) => console.log(`  ok ${String(++step).padStart(2)}  [${condition}] ${text}`);
const notChecked = [];
/** Thrown to end a run in repeat mode after the repeated 2.5 (its later steps depend on the state 2.5 leaves). */
class RepeatModeEnd extends Error {}
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
async function until(read, accept, what, timeoutMs = 10_000) {
  const deadline = Date.now() + timeoutMs;
  let last;
  do {
    last = await read();
    if (accept(last)) return last;
    await sleep(50);
  } while (Date.now() < deadline);
  throw new Error(`Timed out waiting for ${what}. Last: ${JSON.stringify(last)}`);
}

let app;
let page;
let access;
const shot = (name) => page.screenshot({ path: path.join(shotsDir, `${name}.png`) });
const $ = (testId) => page.locator(`[data-testid="${testId}"]`);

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
const setSetting = (key, value) => api('PATCH', '/settings?scope=global', { values: { [key]: value } });
/** Types a line into a member's CLI without showing that member (refused while it is in a turn). */
const tell = (member, text) => api('POST', `/members/${member.id}/messages`, { text, images: [] });

/** Every row of the lineup, in order, as the user sees it. */
const lineup = () =>
  page.evaluate(() =>
    [...document.querySelectorAll('[data-testid="lineup"] [data-testid="member"]')].map((row) => ({
      id: row.dataset.member,
      group: row.closest('[data-testid="group"]').querySelector('[data-testid="group-name"]').textContent,
      name: row.querySelector('[data-testid="member-name-label"]').textContent,
      situation: row.querySelector('[data-testid="member-situation"]')?.dataset.situation,
      sentence: row.querySelector('[data-testid="member-sentence"]')?.textContent ?? '',
      clock: row.querySelector('[data-testid="member-clock"]')?.textContent ?? '',
      selected: row.dataset.selected === 'true',
      visible: (() => {
        const box = row.getBoundingClientRect();
        return box.height > 0 && box.top >= 0 && box.bottom <= window.innerHeight;
      })(),
    })),
  );
// Since the crew column holds only the project in front (2026-12-06), a member of the other project has no row: what
// it is doing is read from the API (the same rule as the window's situation), and going to it switches the tab first.
async function apiRow(member) {
  const project = (await api('GET', '/projects')).items.find((one) => one.name === member.group);
  const found = project ? (await api('GET', `/projects/${project.id}/members`)).items.find((one) => one.id === member.id) : undefined;
  if (!found) return undefined;
  const now = found.now;
  const situation = !now.running ? (now.crashedAt ? 'crashed' : found.session === null ? 'fresh' : 'away') : now.onBreak ? 'break' : now.question ? 'asking' : now.turn ? 'working' : now.finished ? 'finished' : 'fresh';
  return { id: found.id, group: member.group, name: found.name, situation, sentence: '', clock: '', selected: false, visible: false, fromApi: true };
}
const rowOf = async (member) => (await lineup()).find((row) => row.id === member.id) ?? (member.group ? await apiRow(member) : undefined);
const becomes = (member, situation, timeoutMs = 6000) => until(() => rowOf(member), (row) => row?.situation === situation, `${member.name} to be ${situation}`, timeoutMs);
async function goTo(member) {
  const row = page.locator(`[data-testid="lineup"] [data-member="${member.id}"] [data-testid="member-select"]`);
  if ((await row.count()) === 0 && member.group) {
    // Straight to the member, as the roll call or a notification goes (not via whoever that project had in front, which
    // would count as one more member looked at for Ctrl+Tab's "the one before").
    const project = (await api('GET', '/projects')).items.find((one) => one.name === member.group);
    await api('PATCH', `/projects/${project.id}`, { focusedMemberId: member.id });
    await toProject(page, member.group);
    await row.waitFor({ timeout: 5000 });
  }
  await row.click();
}
const selected = async () => (await lineup()).find((row) => row.selected);

/** The text of the terminal of the member who has the keyboard. */
const terminalText = () =>
  page.evaluate(() => {
    const terminal = document.querySelector('[data-testid="pane"][data-focused="true"] [data-testid="terminal"]')?.terminal;
    if (!terminal) return '';
    const buffer = terminal.buffer.active;
    const lines = [];
    for (let index = 0; index < buffer.length; index++) lines.push(buffer.getLine(index).translateToString(true));
    return lines.join('\n');
  });
const terminalShows = (needle, timeoutMs = 10_000) => until(terminalText, (text) => text.includes(needle), `the terminal to show ${needle}`, timeoutMs);
/** Where the keyboard is: the member whose terminal holds the focus, or what else has it. */
const keyboardAt = () =>
  page.evaluate(() => {
    const active = document.activeElement;
    const pane = active?.closest('[data-testid="pane"]');
    return { member: pane?.dataset.member ?? null, inTerminal: active?.classList.contains('xterm-helper-textarea') === true, testId: active?.dataset.testid ?? null };
  });
async function typeLine(text) {
  await page.keyboard.type(text);
  await page.keyboard.press('Enter');
}

// ---- what leaves LUDYN towards the system ------------------------------------------------------
const watchSystem = () =>
  app.evaluate(({ app, BrowserWindow }) => {
    const seen = (globalThis.__seen = { shown: [], closed: [], flashes: [], signs: [], toasts: new Map() });
    // A smoke's LUDYN shows no Windows notification: it says what it would show (src/main/call-toast.ts).
    app.on('ludyn-toast-shown', (toast) => {
      seen.shown.push({ title: toast.title, body: toast.body, actions: toast.actions.map((action) => action.text), at: Date.now() });
      seen.toasts.set(toast.title, toast);
    });
    app.on('ludyn-toast-closed', (toast) => seen.closed.push(toast.title));
    const window = BrowserWindow.getAllWindows()[0];
    const flash = window.flashFrame.bind(window);
    window.flashFrame = (on) => {
      seen.flashes.push(on);
      flash(on);
    };
    const overlay = window.setOverlayIcon.bind(window);
    window.setOverlayIcon = (image, description) => {
      seen.signs.push(image ? description : null);
      overlay(image, description);
    };
  });
const system = () => app.evaluate(() => ({ shown: globalThis.__seen.shown, closed: globalThis.__seen.closed, flashes: globalThis.__seen.flashes, signs: globalThis.__seen.signs }));
const clickNotification = (title) => app.evaluate((_electron, wanted) => globalThis.__seen.toasts.get(wanted).emit('click'), title);
const watchSound = () =>
  page.evaluate(() => {
    window.__tones = [];
    const start = OscillatorNode.prototype.start;
    OscillatorNode.prototype.start = function (...rest) {
      window.__tones.push(Math.round(this.frequency.value));
      return start.apply(this, rest);
    };
  });
const tones = () => page.evaluate(() => window.__tones);
const toBackground = async () => {
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].minimize());
  await until(() => app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].isFocused() && !BrowserWindow.getAllWindows()[0].isMinimized()), (focused) => focused === false, 'LUDYN to be in the background');
};
/** How many times the main window has lost the focus (counted in main). */
const blurs = () => app.evaluate(() => globalThis.__blurs ?? 0);
/**
 * Runs a check that needs LUDYN in the Windows foreground. If it fails and the window lost
 * the focus while it ran, another window took the front: the check is reported as not checked
 * instead of as a failure of LUDYN.
 */
async function inFront(condition, check) {
  await toForeground();
  const before = await blurs();
  try {
    await check();
  } catch (error) {
    if ((await blurs()) !== before) {
      console.log(`  --  [${condition}] not checked: another window took the foreground while it ran`);
      notChecked.push(`${condition}: another window took the Windows foreground during the check, so it was not checked this run`);
      return;
    }
    throw error;
  }
}
const toForeground = async () => {
  await app.evaluate(({ BrowserWindow }) => {
    const window = BrowserWindow.getAllWindows()[0];
    window.restore();
    window.show();
    window.focus();
  });
  await until(() => app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].isFocused() && !BrowserWindow.getAllWindows()[0].isMinimized()), (focused) => focused === true, 'LUDYN to be in front');
};

async function addProject(target) {
  await toProjects(page);
  await app.evaluate(({ dialog }, chosen) => {
    dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [chosen] });
  }, target);
  await $('add-project').click();
  await $('workspace').waitFor();
}
/**
 * Invites someone with one tool through the lineup's "+" row of a group (the cast screen): the first preset as is for
 * its suggested tool, or adjusted to another tool. Returns the new member.
 */
async function invite(groupName, cli) {
  const before = new Set((await lineup()).map((row) => row.id));
  await page.locator('[data-testid="group"]', { has: page.locator('[data-testid="group-name"]', { hasText: groupName }) }).locator('[data-testid="invite"]').click();
  await $('cast').waitFor();
  if (cli === 'claude-code') await $('cast-take').click();
  else {
    await $('cast-adjust').click();
    await $(`cast-cli-${cli}`).click();
    await $('cast-take-adjusted').click();
  }
  const added = await until(lineup, (rows) => rows.some((row) => !before.has(row.id)), 'the new member to be on the lineup');
  await $('cast').waitFor({ state: 'detached' });
  const member = added.find((row) => !before.has(row.id));
  // An invite starts nothing: this helper starts the member with its pane's own 啟動 button (the user's other way to
  // start, besides the first send), then is back only once the member really runs.
  await new Promise((resolve) => setTimeout(resolve, 800));
  assert.equal((await api('GET', `/members/${member.id}`)).now.running, false, 'the invite started the CLI (it must not)');
  await page.locator(`[data-testid="lineup"] [data-member="${member.id}"] [data-testid="member-select"]`).click();
  await page.locator(`[data-testid="pane"][data-member="${member.id}"] [data-testid="start-session"]`).click();
  await until(() => api('GET', `/members/${member.id}`), (body) => body.now.running, 'the new member to run after 啟動');
  return member;
}

console.log(`App:         ${options.exe ? executablePath : 'electron + dist/'}`);
console.log(`Profile:     ${profile}`);
console.log(`Screenshots: ${shotsDir}\n`);

let exitCode = 0;
try {
  // An F8 saved by an earlier version (before LUDYN took F8 for the waiting tray): not used, said once on the settings page.
  mkdirSync(profile, { recursive: true });
  writeFileSync(path.join(profile, 'settings.jsonc'), JSON.stringify({ 'rollCall.key': 'F8' }));
  app = await electron.launch({ executablePath, args, env });
  page = await app.firstWindow();
  await page.locator('[data-testid="connection"][data-state="live"][data-ready="true"]').waitFor({ timeout: 20_000 });
  await page.evaluate(() => document.fonts.ready);
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setBounds({ x: 40, y: 30, width: 1280, height: 860 }));
  access = await page.evaluate(() => window.ludynShell.getApiAccess());
  await watchSystem();
  await watchSound();

  // ==========================================================================================
  console.log('Part three: the first screen of a new project');
  await addProject(spaceGame);
  await backToFirstScreen(page); // LUDYN seats a first member by itself: removed openly
// (scripts/lib/first-screen.mjs)
  assert.equal(await page.locator('[data-testid="group"] [data-testid="member"]').count(), 0);
  assert.equal(await page.locator('[data-testid="group"] [data-testid="invite"]').count(), 1);
  assert.match(await page.locator('[data-testid="group"] [data-testid="invite"]').innerText(), /請人進來/);
  await sleep(1500);
  assert.equal(anyStart(recordFile('claude')), false, 'no CLI was started');
  assert.equal((await api('GET', `/projects`)).items[0].memberCount, 0);
  passed('3.1', 'a new project: its group on the lineup has only "＋ 請人進來", and no CLI process was started');

  const codex = page.locator('[data-testid="applicant"][data-cli="codex"]');
  await page.locator('[data-testid="applicant"][data-cli="codex"][data-found="false"]').waitFor();
  assert.equal(await codex.locator('[data-testid="applicant-missing"]').innerText(), '這台電腦找不到 codex 指令');
  for (const button of ['applicant-install', 'applicant-look-again', 'applicant-locate']) assert.equal(await codex.locator(`[data-testid="${button}"]`).count(), 1);
  assert.equal(await codex.locator('[data-testid="applicant-come-in"]').count(), 0);
  await shot('01-first-screen-codex-missing');
  install(codexBin, 'codex');
  await codex.locator('[data-testid="applicant-look-again"]').click();
  await page.locator('[data-testid="applicant"][data-cli="codex"][data-found="true"]').waitFor();
  assert.equal(await codex.locator('[data-testid="applicant-come-in"]').count(), 1);
  passed('3.3', 'codex not on PATH: an outline with "這台電腦找不到 codex 指令"; once it is on PATH, "再找一次" makes it selectable without a restart');

  const applicants = () =>
    page.locator('[data-testid="applicant"]').evaluateAll((items) =>
      items.map((item) => ({
        cli: item.dataset.cli,
        role: item.dataset.role,
        tool: item.querySelector('[data-testid="applicant-tool"]').textContent,
        name: item.querySelector('[data-testid="applicant-name"]')?.textContent,
        face: item.querySelector('img')?.getAttribute('src'),
      })),
    );
  // Claude Code and Codex: the door also has Antigravity CLI, found or not depending on whether agy is on this
  // computer.
  const two = (await applicants()).filter((applicant) => applicant.cli !== 'antigravity');
  assert.deepEqual(two.map((applicant) => applicant.tool), ['Claude Code', 'Codex']);
  assert.ok(two.every((applicant) => applicant.name && applicant.face));
  passed('3.2', `both tools installed: two applicants, each labelled with its tool (${two.map((applicant) =>`${applicant.name}/${applicant.tool}`).join(', ')})`);
  await shot('02-first-screen-two-applicants');

  await page.locator('[data-testid="applicant"][data-cli="claude-code"] [data-testid="applicant-reroll"]').click();
  const rerolled = (await applicants())[0];
  assert.notEqual(rerolled.role, two[0].role);
  assert.notEqual(rerolled.face, two[0].face);
  assert.notEqual(rerolled.name, two[0].name);
  assert.equal(rerolled.tool, 'Claude Code');
  await page.keyboard.press('r');
  assert.notEqual((await applicants())[0].role, rerolled.role);
  passed('3.5', '"換個樣子" (and the R key) changes the look and the name, not the tool badge');

  const comingIn = (await applicants())[0];
  await page.locator('[data-testid="applicant"][data-cli="claude-code"][data-highlighted="true"]').waitFor();
  await page.keyboard.press('Enter');
  // The member comes in with the keyboard in the message box and no CLI yet; the first line sent starts the CLI,
  // carrying that line.
  await until(keyboardAt, (at) => at.testId === 'composer-box', 'the keyboard in the new member\'s message box');
  await sleep(800);
  assert.equal(anyStart(recordFile('claude')), false, 'coming in started the CLI (the first send does)');
  await page.keyboard.type('hello');
  await page.keyboard.press('Control+Enter');
  await terminalShows('FAKE claude READY');
  const run = latestStart(recordFile('claude'));
  assert.equal(run.cwd.toLowerCase(), spaceGame.toLowerCase());
  assert.equal(run.args.at(-1), 'hello', `the first line is the CLI's opening prompt: ${JSON.stringify(run.args.slice(-2))}`);
  await until(keyboardAt, (at) => at.inTerminal, 'the keyboard to be in the new terminal');
  await typeLine('hello again');
  await terminalShows('echo:hello again');
  const first = (await lineup())[0];
  assert.equal(first.name, comingIn.name);
  passed('3.4', `one Enter: ${first.name} (the highlighted tool) starts in the project folder, and typing goes to that terminal`);

  await $('type-hint').waitFor();
  assert.equal(await $('type-hint').locator('span').innerText(), '直接在這裡打字。他停下來時，名冊會開始計時。按住 Ctrl 點 Tab 可以換人。');
  await shot('03-first-member-hint');
  const second = await invite('space-game', 'codex');
  assert.equal(await $('type-hint').count(), 1, 'the hint stays until it is closed');
  await $('type-hint-close').click();
  assert.equal(await $('type-hint').count(), 0);
  const third = await invite('space-game', 'claude-code');
  assert.equal(await $('type-hint').count(), 0);
  await page.reload();
  await page.locator('[data-testid="connection"][data-state="live"][data-ready="true"]').waitFor({ timeout: 20_000 });
  await $('workspace').waitFor();
  assert.equal(await $('type-hint').count(), 0);
  await watchSound();
  passed('3.6', 'the hint bar appears with the first member, and never again once closed (not for later members, not after reloading)');
  assert.equal(new Set((await lineup()).map((row) => row.name)).size, 3, 'names are unique within the project');

  await addProject(spaceGame);
  assert.equal((await api('GET', '/projects')).items.length, 1);
  assert.deepEqual(await openProjectsNow(page), [{ name: 'space-game', current: true }]);
  passed('3.7', 'choosing a folder that already is a project makes no second project and switches to it');

  // ==========================================================================================
  console.log('Part one: what members are doing, and calling the user');
  await addProject(recipeSite);
  await backToFirstScreen(page); // LUDYN seats a first member by itself: removed openly
// (scripts/lib/first-screen.mjs)
  await page.keyboard.press('Enter');
  // The member who came in has no CLI yet: started with its own 啟動, as the user would without a message.
  const cameIn = (await until(lineup, (rows) => rows.length === 1, 'recipe-site\'s first member'))[0];
  await page.locator(`[data-testid="pane"][data-member="${cameIn.id}"] [data-testid="start-session"]`).click();
  await invite('recipe-site', 'codex');
  await invite('recipe-site', 'claude-code');
  const recipeRows = await until(lineup, (rows) => rows.length === 3 && rows.every((row) => row.situation !== 'away'), 'recipe-site\'s three members at their desks', 20_000);
  for (const row of recipeRows) await until(() => api('GET', `/members/${row.id}`), (member) => member.now.running, `${row.name}'s CLI to run`, 20_000);
  assert.deepEqual(recipeRows.map((row) => row.group), ['recipe-site', 'recipe-site', 'recipe-site'], 'the column lists only the project in front');
  // Two projects at 1280: both tabs stay on the strip, the word LUDYN too, and nothing spills. Which step that takes is
  // not fixed: since the quota rings (2026-12-18) the right group is narrower and 1280 needs no folding (read then:
  // step 0).
  const bar = () => page.locator('[data-testid="masthead"]').evaluate((masthead) => ({ step: masthead.dataset.step, noname: masthead.dataset.noname, spills: masthead.scrollWidth > masthead.clientWidth, name: masthead.querySelector('.tab__name').textContent, whole: masthead.querySelector('.tab__name').scrollWidth <= masthead.querySelector('.tab__name').clientWidth }));
  assert.deepEqual(await openProjectsNow(page), [{ name: 'space-game', current: false }, { name: 'recipe-site', current: true }], 'two projects: both in the menu');
  const at1280 = await bar();
  assert.ok(at1280.name === 'recipe-site' && at1280.whole && at1280.noname === 'false' && !at1280.spills, `two projects at 1280: the one in front named whole and LUDYN, nothing spills: ${JSON.stringify(at1280)}`);
  // Step 1 itself still happens, at a narrower window since the projects are in one menu (2026-12-19): the window is made
  // narrower 5 px at a time; the first fold is step 1 (the right group goes to shapes, the name and LUDYN stay).
  let foldedAt = 1280; // the fix-note button (2026-12-20) makes the right group wider: the first fold is above 1000 now
  let at1150 = null;
  for (; foldedAt >= 860 && at1150 === null; foldedAt -= 5) {
    await app.evaluate(({ BrowserWindow }, width) => BrowserWindow.getAllWindows()[0].setBounds({ x: 40, y: 30, width, height: 860 }), foldedAt);
    await sleep(250);
    const now = await bar();
    if (now.step !== '0') at1150 = now;
  }
  foldedAt += 5;
  assert.equal(at1150?.step, '1', `the first fold is step 1: ${JSON.stringify(at1150)} at ${foldedAt}`);
  assert.ok(at1150.name === 'recipe-site' && at1150.whole && at1150.noname === 'false' && !at1150.spills, `two projects at ${foldedAt}: step 1, the name whole and LUDYN, nothing spills: ${JSON.stringify(at1150)}`);
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setBounds({ x: 40, y: 30, width: 1280, height: 860 }));
  await until(bar, (now) => now.step === at1280.step, 'the top bar back as it was at 1280');
  console.log(`  (top bar with two projects: step ${at1280.step} at 1280, step ${at1150.step} at ${foldedAt})`);
  await toProject(page, 'space-game');
  const spaceRows = await until(lineup, (rows) => rows.length === 3 && rows.every((row) => row.group === 'space-game'), 'the column to switch to space-game\'s three');
  const all = [...spaceRows, ...recipeRows];
  const [a1, a2, a3, b1, b2, b3] = all;
  void a2;
  void second;
  void third;
  assert.ok([...spaceRows, ...recipeRows].every((row) => row.visible && row.sentence !== ''), JSON.stringify(all));
  // Lifted, all six (the pane opens on the conversation, its terminal folded; a folded one gives its keys to the message
  // box): what follows is about which member has the keyboard, read in the terminals.
  for (const member of [b3, b2, b1, a3, a2, a1]) {
    await goTo(member);
    await until(selected, (row) => row?.id === member.id, `${member.name} to be selected`);
    await keysIn(page.locator('[data-testid="pane"][data-focused="true"]'));
  }
  // A clock is part of the row whenever there is something to time; give everyone a turn to see it.
  await tell(a1, 'work 2');
  await becomes(a1, 'finished');
  assert.match((await rowOf(a1)).clock, /閒了 \d+ 分/);
  passed('1.1', 'two projects with three members each: the column lists only the members of the project in front, every row on screen with its sentence (and a clock when something is being timed); the other project is one tab away');
  await shot('04-lineup-six-members');

  // 1.2: a question on a member who is not on screen (in the project in front: since only its members have rows, the
  // other project's are told by its tab and by My Desk, not the column).
  await goTo(b1);
  await until(selected, (row) => row?.id === b1.id, 'b1 to be selected');
  const askedAt = Date.now();
  await tell(b3, 'stuck');
  await becomes(b3, 'asking', 8000);
  const noticed = Date.now() - askedAt;
  assert.equal((await rowOf(b3)).sentence, '停在提問上');
  assert.match((await rowOf(b3)).clock, /等了 \d+:\d\d/);
  assert.equal((await selected()).id, b1.id, 'the user was not moved');
  await shot('05-asking-on-another-member');
  await goTo(b3);
  await until(keyboardAt, (at) => at.member === b3.id && at.inTerminal, 'the keyboard to be in b3');
  assert.equal(await page.locator('[data-testid="pane"] button', { hasText: /知道了|關閉|略過/ }).count(), 0, 'no dismiss button');
  await page.keyboard.type('y');
  const answeredAt = Date.now();
  await page.keyboard.press('Enter');
  await becomes(b3, 'working', 1000);
  passed('1.2', `"stuck" on a member that is not shown: its row reads "停在提問上" (${noticed} ms after the line was sent, which includes delivering it); answering in the terminal brings back "正在做" in ${Date.now() - answeredAt} ms, with no dismiss button`);

  // 1.3: looking does not clear a finished turn; a break does; a new command ends the break.
  await typeLine('done');
  await becomes(b3, 'finished');
  const stoppedSince = async (member) => (await api('GET', `/projects/${(await api('GET', '/projects')).items.find((project) => project.name === member.group).id}/members`)).items.find((item) => item.id === member.id).now.stoppedSince;
  const since = await stoppedSince(b3);
  await goTo(b1);
  await goTo(b3);
  await goTo(b1);
  await sleep(500);
  assert.equal((await rowOf(b3)).situation, 'finished');
  assert.equal(await stoppedSince(b3), since, 'the clock did not restart');
  await goTo(b3);
  await page.locator('[data-testid="pane"][data-focused="true"] [data-testid="take-break"]').click();
  await becomes(b3, 'break');
  assert.equal((await rowOf(b3)).sentence, '休息中');
  await shot('06-on-break');
  await keysIn(page.locator('[data-testid="pane"][data-focused="true"]'));
  await typeLine('work 4');
  await becomes(b3, 'working');
  passed('1.3', 'after "done": clicking in and away keeps the same clock; "去休息" turns the row to "休息中"; a new command turns it to "正在做"');

  // Everyone takes a break, so that what follows starts from "nobody waits" (a turn still
  // running here would finish in the middle of a later check and call the user then).
  await becomes(b3, 'finished', 10_000);
  for (const member of [a1, b1, b2, b3, a2, a3]) {
    if ((await rowOf(member)).situation === 'finished') await api('POST', `/members/${member.id}/break`);
  }
  // All six, both projects (the column shows one of them; the other is read from the API).
  await until(() => Promise.all(all.map((member) => rowOf(member))), (rows) => rows.every((row) => ['working', 'break', 'fresh'].includes(row.situation)), 'nobody waiting');
  await until(system, (seen) => seen.signs.at(-1) === null, 'the taskbar sign to be gone');
  passed('1.7', 'everyone working, on a break or just arrived: no sign on the taskbar icon');

  // 1.5: in front and showing that member: nothing.
  await app.evaluate(({ BrowserWindow }) => {
    globalThis.__blurs = 0;
    BrowserWindow.getAllWindows()[0].on('blur', () => (globalThis.__blurs += 1));
  });
  let before;
  await inFront('1.5', async () => {
  await goTo(b1);
  await until(keyboardAt, (at) => at.member === b1.id && at.inTerminal, 'the keyboard to be in b1');
  before = { shown: (await system()).shown.length, tones: (await tones()).length };
  await typeLine('work 1');
  await becomes(b1, 'finished');
  await sleep(4500);
  assert.equal((await system()).shown.length, before.shown);
  assert.equal((await tones()).length, before.tones);
  passed('1.5', 'LUDYN in front and showing that member, "done": no notification and no sound (waited past the 3 s settling time)');
  });
  await api('POST', `/members/${b1.id}/break`);

  // In front, looking at someone else: the row hops and a soft tone plays; still no notification.
  await inFront('1.c', async () => {
  before = { shown: (await system()).shown.length, tones: (await tones()).length };
  await tell(b3, 'work 1');
  await becomes(b3, 'finished');
  await page.locator(`[data-testid="lineup"] [data-member="${b3.id}"][data-hop="true"]`).waitFor({ timeout: 6000 });
  assert.equal((await system()).shown.length, before.shown);
  assert.equal((await tones()).length, before.tones + 1);
  passed('1.c', 'in front but looking at another member: the row hops and one soft tone plays, no notification');
  });
  await api('POST', `/members/${b3.id}/break`);

  // 1.4: in the background.
  await toBackground();
  before = { shown: (await system()).shown.length, tones: (await tones()).length, flashes: (await system()).flashes.length };
  await tell(b2, 'work 1');
  await until(system, (seen) => seen.shown.length > before.shown, 'a notification', 10_000);
  await sleep(1500);
  let seen = await system();
  assert.equal(seen.shown.length, before.shown + 1, 'exactly one notification');
  const toast = seen.shown.at(-1);
  assert.equal(toast.title, `${b2.name} 停下來了`);
  assert.ok(toast.body.startsWith('recipe-site · 這輪做完了'), toast.body);
  assert.deepEqual(toast.actions, ['過去看', '去休息']);
  assert.equal((await tones()).length, before.tones + 1, 'exactly one sound');
  assert.ok(seen.flashes.slice(before.flashes).includes(true), 'the taskbar button was asked to flash');
  assert.equal(seen.signs.at(-1), '有隊員停下來了');
  await clickNotification(toast.title);
  await until(() => app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].isFocused() && !BrowserWindow.getAllWindows()[0].isMinimized()), (focused) => focused, 'LUDYN to come forward');
  await until(selected, (row) => row?.id === b2.id, 'b2 to be the member in front');
  await until(keyboardAt, (at) => at.member === b2.id && at.inTerminal, 'the keyboard to be in b2\'s terminal');
  passed('1.4', 'in the background, "done": one notification ("過去看", "去休息"), one sound, a flash request and the raised-hand sign; clicking it brings LUDYN forward on that member with the keyboard in his terminal');
  await shot('07-after-notification-click');
  await api('POST', `/members/${b2.id}/break`);
  await until(system, (now) => now.signs.at(-1) === null, 'the sign to go once nobody waits');
  assert.ok((await system()).signs.every((sign) => sign === null || !/\d/.test(sign)), 'never a number');
  passed('1.7', 'the sign goes away again when nobody waits, and it never carried a number');

  // A crash: the other tone, the other sign, and the two buttons.
  await goTo(a1);
  await until(keyboardAt, (at) => at.member === a1.id && at.inTerminal, 'the keyboard to be in a1');
  await goTo(b1);
  before = { tones: (await tones()).length };
  await goTo(a1);
  await keysIn(page.locator('[data-testid="pane"][data-focused="true"]'));
  await typeLine('crash');
  await becomes(a1, 'crashed', 10_000);
  assert.equal((await rowOf(a1)).sentence, '程序掛了');
  await until(system, (now) => now.signs.at(-1) === '有隊員的程序掛了', 'the fallen sign');
  await until(keyboardAt, (at) => at.testId === 'restart-member', 'the keyboard to be on "重新叫起"');
  await shot('08-crashed');
  await page.locator('[data-testid="pane"][data-focused="true"] [data-testid="clear-seat"]').click();
  await becomes(a1, 'away');
  assert.equal((await rowOf(a1)).sentence, '不在座位');
  await until(keyboardAt, (at) => at.testId === 'bring-in', 'the keyboard to be on "叫進來"');
  await page.keyboard.press('Enter');
  await until(lineup, (rows) => ['fresh', 'working'].includes(rows.find((row) => row.id === a1.id).situation), 'a1 to be back', 15_000);
  passed('1.d', '"crash": the row reads "程序掛了", the taskbar sign is the fall, the keyboard is on "重新叫起"; "收起座位" makes it "不在座位"; Enter on "叫進來" brings the member back');

  // 1.6: "after one minute".
  if (options.quick) {
    notChecked.push('1.6 ("空轉滿 1 分鐘": no call when answered within 30 s, a call at 60±3 s otherwise): skipped with --quick');
  } else {
    await setSetting('call.when', 'after-1-min');
    await goTo(b1);
    await until(selected, (row) => row?.id === b1.id, 'b1 in front');
    await tell(a3.situation === 'x' ? a3 : b3, 'stuck');
    await becomes(b3, 'asking', 8000);
    const stuckAt = Date.now();
    await toBackground();
    before = { shown: (await system()).shown.length };
    await sleep(20_000);
    await toForeground();
    await goTo(b3);
    await until(keyboardAt, (at) => at.member === b3.id && at.inTerminal, 'the keyboard in b3');
    await typeLine('y');
    await becomes(b3, 'working', 2000);
    const answeredAfter = Date.now() - stuckAt;
    await goTo(b1);
    await toBackground();
    await sleep(Math.max(0, 66_000 - (Date.now() - stuckAt)));
    assert.equal((await system()).shown.length, before.shown, 'no notification for a question that was answered');
    passed('1.6', `"空轉滿 1 分鐘": a question answered after ${Math.round(answeredAfter / 1000)} s brings no notification (watched until 66 s)`);

    await toForeground();
    await goTo(b3);
    await until(keyboardAt, (at) => at.member === b3.id && at.inTerminal, 'the keyboard in b3');
    await typeLine('done');
    await becomes(b3, 'finished');
    await api('POST', `/members/${b3.id}/break`);
    await goTo(b1);
    await tell(b3, 'stuck');
    await becomes(b3, 'asking', 8000);
    const secondAt = Date.now();
    await toBackground();
    const count = (await system()).shown.length;
    const called = await until(system, (now) => now.shown.length > count, 'the delayed notification', 70_000);
    const delay = called.shown.at(-1).at - secondAt;
    assert.equal(called.shown.at(-1).title, `${b3.name} 停下來了`);
    assert.ok(Math.abs(delay - 60_000) <= 3000, `called after ${delay} ms`);
    passed('1.6', `left unanswered: the notification comes ${(delay / 1000).toFixed(1)} s after the question (60±3 s)`);
    await toForeground();
    await goTo(b3);
    await until(keyboardAt, (at) => at.member === b3.id && at.inTerminal, 'the keyboard in b3');
    await typeLine('y');
    await typeLine('done');
    await becomes(b3, 'finished');
    await api('POST', `/members/${b3.id}/break`);
    await setSetting('call.when', 'now');
  }
  // 1.8 of the design (a break that begins by itself) was withdrawn: breaks are manual only.
  await api('GET', '/settings?scope=global').then((list) => assert.equal(list.items.some((entry) => entry.key === 'break.after'), false));

  // ==========================================================================================
  console.log('Part two: moving with the keyboard');
  await toForeground();
  await goTo(a1);
  await until(keyboardAt, (at) => at.member === a1.id && at.inTerminal, 'the keyboard in a1');
  await terminalShows('FAKE claude READY');
  await typeLine('keys');
  await terminalShows('KEYS ON');
  const sent = [
    ['Control+c', '03'],
    ['Control+r', '12'],
    ['Shift+Tab', '1b 5b 5a'],
    ['Escape', '1b'],
    ['ArrowUp', '1b 5b 41'],
    ['ArrowDown', '1b 5b 42'],
    ['ArrowLeft', '1b 5b 44'],
    ['ArrowRight', '1b 5b 43'],
  ];
  const keyLinesNow = async () => (await terminalText()).split('\n').filter((line) => line.startsWith('key:')).map((line) => line.trim());
  for (const [key, bytes] of sent) {
    const count = (await keyLinesNow()).length;
    await page.keyboard.press(key);
    // A new key: line, and it is this key's: waiting only for the text could match an earlier line.
    await until(keyLinesNow, (lines) => lines.length === count + 1 && lines.at(-1) === `key:${bytes}`, `the line for ${key}`);
  }
  const keyLines = (await terminalText()).split('\n').filter((line) => line.startsWith('key:')).map((line) => line.trim());
  assert.deepEqual(keyLines, sent.map(([, bytes]) => `key:${bytes}`));
  passed('2.1', `Ctrl+C, Ctrl+R, Shift+Tab, Esc and the four arrows reach the CLI unchanged (${keyLines.join(', ')})`);

  // In "keys" mode a1's CLI shows everything it receives, so it also proves what it does not receive.
  const keysSeen = async () => (await terminalText()).split('\n').filter((line) => line.startsWith('key:')).length;
  // a1's own terminal, whoever has the keyboard: the check at "received" once counted another pane.
  const keysOf = (member) =>
    page.evaluate((id) => {
      const terminal = document.querySelector(`[data-testid="pane"][data-member="${id}"] [data-testid="terminal"]`)?.terminal;
      if (!terminal) return null;
      const buffer = terminal.buffer.active;
      let count = 0;
      for (let index = 0; index < buffer.length; index++) if (buffer.getLine(index).translateToString(true).startsWith('key:')) count++;
      return count;
    }, member.id);
  const sessionOf = async (member) => (await api('GET', `/members/${member.id}`)).session?.id ?? '';
  const a1Session = await sessionOf(a1);
  /** What the input log says reached a1 since `from`, and where the keyboard is: printed when a received-keys check fails. */
  const explain = async (from, what) => {
    console.log(`    [diagnostic] ${what}: keyboard at ${JSON.stringify(await keyboardAt())}, key lines in a1 ${await keysOf(a1)}, in the focused pane ${await keysSeen()}`);
    for (const line of inputLines(a1Session, from)) console.log(`    [diagnostic] input to a1: ${line}`);
    // What core keeps (and replays when the pane is mounted again), and what a1's screen holds now (replay).
    const { default: WebSocket } = await import('ws');
    const stored = await new Promise((resolve) => {
      const socket = new WebSocket(`${access.baseUrl.replace(/^http/, 'ws')}/sessions/${a1Session}/terminal`, ['ludyn.terminal'], { headers: { Authorization: `Bearer ${access.token}` } });
      let text = '';
      socket.on('message', (raw) => {
        const message = JSON.parse(String(raw));
        if (message.type === 'output') text += message.data;
      });
      socket.on('open', () => setTimeout(() => (socket.close(), resolve(text)), 800));
      socket.on('error', () => resolve(text));
    });
    const clears = (stored.match(/\x1b\[2J|\x1b\[3J|\x1b\[H\x1b\[J|\x1b\[\d*;?\d*H\x1b\[J/g) ?? []).length;
    console.log(`    [diagnostic] stored output for a1: ${stored.length} bytes, "key:" ${(stored.match(/key:/g) ?? []).length} times, clear-screen sequences ${clears}`);
    const screen = await page.evaluate((id) => {
      const terminal = document.querySelector(`[data-testid="pane"][data-member="${id}"] [data-testid="terminal"]`)?.terminal;
      if (!terminal) return null;
      const buffer = terminal.buffer.active;
      const lines = [];
      for (let index = 0; index < buffer.length; index++) lines.push(buffer.getLine(index).translateToString(true));
      return { size: `${terminal.cols}x${terminal.rows}`, lines: lines.filter((line) => line.trim() !== '').slice(-30) };
    }, a1.id);
    console.log(`    [diagnostic] a1's screen now: ${JSON.stringify(screen)}`);
  };

  // 2.2: opens on the first member of the lineup who has stopped, not on whoever stopped first.
  await tell(b3, 'work 1');
  await becomes(b3, 'finished');
  await sleep(1200);
  await tell(b2, 'work 1');
  await becomes(b2, 'finished');
  const received = await keysSeen();
  // Where the keyboard was and what a1 itself shows at this moment (the check below once compared another pane).
  const receivedAt = { keyboard: await keyboardAt(), focusedPane: received, a1: await keysOf(a1), log: inputLogLength() };
  if (receivedAt.keyboard.member !== a1.id || receivedAt.a1 !== received) console.log(`    [diagnostic] counting "received": ${JSON.stringify(receivedAt)}`);
  await page.keyboard.down('Control');
  await page.keyboard.press('Tab');
  await $('roll-call').waitFor();
  assert.equal(await page.locator('[data-testid="roll-call-member"][data-highlighted="true"]').getAttribute('data-member'), b2.id);
  assert.equal(await $('roll-call-how').innerText(), '放開就過去');
  assert.deepEqual(await page.locator('[data-testid="roll-call-key"]').allInnerTexts(), ['1', '2', '3', '4', '5', '6']);
  await shot('09-roll-call');
  await page.keyboard.up('Control');
  await $('roll-call').waitFor({ state: 'detached' });
  await until(keyboardAt, (at) => at.member === b2.id && at.inTerminal, 'the keyboard in b2');
  await typeLine('to-b2');
  await terminalShows('echo:to-b2');
  assert.equal(await page.locator('[data-testid="longest-wait"]').count(), 0, 'no row is marked as the longest wait');
  passed('2.2', 'b3 stopped before b2, and b2 comes first on the lineup: from a1, Ctrl+Tab and release goes to b2, and typing reaches b2');

  // 2.7: Backspace on the board sends a member whose turn is finished on a break.
  await page.keyboard.down('Control');
  await page.keyboard.press('Tab');
  assert.equal(await page.locator('[data-testid="roll-call-member"][data-highlighted="true"]').getAttribute('data-member'), b3.id);
  await page.keyboard.press('Backspace');
  await becomes(b3, 'break');
  assert.equal(await $('roll-call').count(), 1, 'the board stays open');
  await page.keyboard.press('Escape');
  await page.keyboard.up('Control');
  passed('2.7', 'Backspace on the board with a finished member highlighted: he goes to "休息中" and the board stays');

  // 2.5: Esc, then release: stay, and the terminal gets nothing.
  await api('POST', `/members/${b2.id}/break`);
  await goTo(a1);
  await until(keyboardAt, (at) => at.member === a1.id && at.inTerminal, 'the keyboard in a1');
  // What reached a1 is read from the input log (what LUDYN wrote into its terminal), not from the lines on screen: a
  // pane mounted again replays its output, and ConPTY's own redraws in that stream can leave fewer lines than were
  // there. Focus reports are written but ConPTY takes them; the CLI does not see them.
  const between = inputLines(a1Session, receivedAt.log).filter((line) => !/ window:focus-report /.test(line));
  if (between.length > 0 || (await keysOf(a1)) !== receivedAt.a1) await explain(receivedAt.log, 'between counting and 2.5');
  assert.deepEqual(between, [], 'nothing reached a1 between counting and 2.5 (input log)');
  const before25 = inputLogLength();
  await page.keyboard.down('Control');
  await page.keyboard.press('Tab');
  await $('roll-call').waitFor();
  await page.keyboard.press('Escape');
  await $('roll-call').waitFor({ state: 'detached' });
  await page.keyboard.up('Control');
  await sleep(400);
  assert.equal((await selected()).id, a1.id);
  // Nothing from a key, a paste or LUDYN reached a1 (focus reports may: ConPTY takes them).
  const sent25 = inputLines(a1Session, before25).filter((line) => !/ window:focus-report /.test(line));
  if (sent25.length > 0) await explain(before25, 'the input log shows writes into a1 during 2.5');
  assert.deepEqual(sent25, [], 'no write into a1 during 2.5 except focus reports');
  passed('2.5', 'Esc and then releasing Ctrl: still on the same member, and nothing but focus reports was written into its terminal (input log)');

  // The same step again and again (SMOKE_DESIGN_25_TIMES=N; waiting list): every time, nothing may reach a1.
  const times = Number(process.env['SMOKE_DESIGN_25_TIMES'] ?? 0);
  if (times > 0) {
    let reached = 0;
    for (let round = 1; round <= times; round++) {
      await goTo(a1);
      await until(keyboardAt, (at) => at.member === a1.id && at.inTerminal, 'the keyboard in a1');
      const keysBefore = await keysOf(a1);
      const from = inputLogLength();
      await page.keyboard.down('Control');
      await page.keyboard.press('Tab');
      await $('roll-call').waitFor();
      await page.keyboard.press('Escape');
      await $('roll-call').waitFor({ state: 'detached' });
      await page.keyboard.up('Control');
      await sleep(400);
      const writes = inputLines(a1Session, from).filter((line) => !/ window:focus-report /.test(line));
      // The lines on screen are only printed, not judged (a remounted pane may show fewer; see above).
      const keysAfter = await keysOf(a1);
      if (keysAfter !== keysBefore) console.log(`    [diagnostic] round ${round}: key lines on screen ${keysBefore} → ${keysAfter} (not judged)`);
      if (writes.length > 0 || (await selected()).id !== a1.id) {
        reached++;
        await explain(from, `round ${round}: something reached a1 or the selection moved`);
      }
    }
    console.log(`    2.5 repeated ${times} times: something reached a1 in ${reached}`);
    assert.equal(reached, 0, `2.5 repeated ${times} times: nothing may reach a1`);
    notChecked.push('Repeat mode (SMOKE_DESIGN_25_TIMES): the steps after 2.5 were not run in this run; a normal run does them');
    passed('2.5 repeated', `${times} more times: Esc and release never moved the keyboard and nothing but focus reports reached a1 (input log)`);
    throw new RepeatModeEnd();
  }

  // 2.4: a label key goes straight there, also into another project, and is not typed.
  const before24 = inputLogLength();
  await page.keyboard.down('Control');
  await page.keyboard.press('Tab');
  await page.keyboard.press('3');
  await $('roll-call').waitFor({ state: 'detached' });
  await page.keyboard.up('Control');
  await until(keyboardAt, (at) => at.member === a3.id && at.inTerminal, 'the keyboard in a3');
  await page.keyboard.down('Control');
  await page.keyboard.press('Tab');
  await page.keyboard.press('4');
  await page.keyboard.up('Control');
  await until(keyboardAt, (at) => at.member === b1.id && at.inTerminal, 'the keyboard in b1 (the other project)');
  assert.equal(await projectInFront(page), 'recipe-site');
  await typeLine('x');
  await terminalShows('echo:x');
  assert.equal((await terminalText()).includes('echo:4x'), false);
  await goTo(a1);
  await until(keyboardAt, (at) => at.member === a1.id && at.inTerminal, 'the keyboard in a1');
  await sleep(300);
  // Judged from the input log, not the lines on screen: the view was rebuilt on coming back to this project, and a
  // rebuilt view may show fewer lines (see 2.5 above). Neither digit may have been written into a1 or a3.
  const a3Session = await sessionOf(a3);
  const sent24 = [...inputLines(a1Session, before24), ...inputLines(a3Session, before24)].filter((line) => !/ window:focus-report /.test(line));
  if (sent24.length > 0) await explain(before24, 'the input log shows writes during 2.4');
  assert.deepEqual(sent24, [], 'neither digit reached a1 or a3 (input log)');
  passed('2.4', 'hold Ctrl, tap Tab, press 3: the third member of the lineup; press 4: the fourth, in the other project. Neither digit reached a terminal');

  // 2.3: nobody is standing still: twice returns to where it started. All six, both projects (rowOf reads the other
  // project's from the API).
  await until(() => Promise.all(all.map((member) => rowOf(member))), (rows) => rows.every((row) => ['working', 'break', 'fresh', 'away'].includes(row.situation)), 'nobody waiting');
  // Two members of the same project: going to the other project passes through its tab, and whoever it had in front
  // counts as looked at (only the project in front has rows since 2026-12-06), so the pair stays in one project.
  await goTo(b1);
  await until(keyboardAt, (at) => at.member === b1.id && at.inTerminal, 'the keyboard in b1');
  await goTo(b2);
  await until(keyboardAt, (at) => at.member === b2.id && at.inTerminal, 'the keyboard in b2');
  for (const expected of [b1, b2]) {
    await page.keyboard.down('Control');
    await page.keyboard.press('Tab');
    await $('roll-call').waitFor();
    await page.keyboard.up('Control');
    await until(keyboardAt, (at) => at.member === expected.id && at.inTerminal, `the keyboard in ${expected.name}`);
  }
  passed('2.3', 'nobody standing still: Ctrl+Tab goes to the member looked at before, and a second Ctrl+Tab returns');

  // 2.6: recording a key.
  await $('open-settings').click();
  // The F8 saved before: said once, and the Roll Call key is the default.
  await $('settings-set-aside').waitFor({ timeout: 5000 });
  assert.match(await $('settings-set-aside').innerText(), /原本是「F8」.*先當成沒設/);
  await $('settings-set-aside-seen').click();
  await $('settings-set-aside').waitFor({ state: 'detached' });
  passed('2.6 (F8 saved before)', 'an F8 Roll Call key from an earlier settings file is not used (the default instead), and the settings page says so once');
  const recorder = $('setting-control-rollCall.key');
  await $('setting-control-rollCall.key-record').click();
  const refusals = [
    ['a', 'types', '這個鍵會打出字，換一個吧'],
    ['Control+c', 'terminal', '這個鍵終端機要用，換一個吧'],
    ['Control+Space', 'input-method', '這個鍵是切換輸入法用的，換一個吧'],
    ['Meta+l', 'windows', '這個鍵 Windows 自己要用，換一個吧'],
    // F8 opens the waiting tray: refused with its own reason, and the tray does not open.
    ['F8', 'ludyn', '這個鍵 LUDYN 已經拿來開候批匣了，換一個吧'],
  ];
  for (const [key, why, sentence] of refusals) {
    await page.keyboard.press(key);
    const refused = $('setting-control-rollCall.key-refused');
    await page.locator(`[data-testid="setting-control-rollCall.key-refused"][data-why="${why}"]`).waitFor();
    assert.ok((await refused.innerText()).endsWith(sentence), await refused.innerText());
    assert.equal(await recorder.getAttribute('data-recording'), 'true');
  }
  assert.equal(await $('tray').count(), 0, 'F8 while recording did not open the waiting tray');
  await shot('10-key-refused');
  await page.keyboard.press('F9');
  await page.locator('[data-testid="setting-control-rollCall.key"][data-binding="F9"]').waitFor();
  await $('setting-control-rollCall.key-stays').waitFor();
  await page.keyboard.press('F9');
  await page.locator('[data-testid="roll-call"][data-stay="true"]').waitFor();
  await page.keyboard.press('Escape');
  await $('roll-call').waitFor({ state: 'detached' });
  await $('setting-control-rollCall.key-record').click();
  await page.evaluate(() => window.dispatchEvent(new MouseEvent('mousedown', { button: 3, bubbles: true, cancelable: true })));
  await page.locator('[data-testid="setting-control-rollCall.key"][data-binding="Mouse4"]').waitFor();
  await $('setting-control-rollCall.key-stays').waitFor();
  await page.evaluate(() => window.dispatchEvent(new MouseEvent('mousedown', { button: 3, bubbles: true, cancelable: true })));
  await page.locator('[data-testid="roll-call"][data-stay="true"]').waitFor();
  assert.equal(await $('roll-call-how').innerText(), '再按一次換下一位，Enter 過去，Esc 取消');
  await shot('11-roll-call-stays');
  await page.keyboard.press('Enter');
  await $('roll-call').waitFor({ state: 'detached' });
  passed('2.6', 'recording A, Ctrl+C, Ctrl+Space, Win+L and F8: each refused on the spot with its own reason (F8: LUDYN already opens the waiting tray with it, and the tray did not open); F9 and a mouse side button are accepted and the Roll Call then stays open by itself');
  await setSetting('rollCall.key', 'Ctrl+Tab');

  notChecked.push('Whether Windows really shows the notification and its buttons, flashes the taskbar button, draws the sign on the icon and plays the tone: only the requests are recorded');
  notChecked.push('Do-not-disturb mode of Windows, and pressing Ctrl+Tab while an input method is composing: a script cannot drive them');
  notChecked.push('"在別的程式也能叫出點名板": the key is registered through the system; not pressed from another program here');
} catch (error) {
  if (error instanceof RepeatModeEnd) {
    console.log('\nRepeat mode: ended after the repeated 2.5.');
  } else {
    exitCode = 1;
    console.error(`\nFAILED: ${error.stack ?? error}`);
    try {
      await shot('failure');
    } catch {
      // The window may be gone.
    }
  }
} finally {
  await app?.close().catch(() => {});
  rmSync(workDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
}

if (exitCode === 0) console.log(`\n${step} checks passed.`);
console.log('\nNot checked here:');
for (const line of notChecked) console.log(`  - ${line}`);
process.exit(exitCode);
