// Drives the real app window end to end and saves screenshots. Works on a throwaway data
// profile (--profile=<folder>), so it never touches the real LUDYN folder or a LUDYN that is running.
//
//   npm run smoke                                   the compiled app in dist/ (run `npm run compile` first)
//   npm run smoke -- --exe out/LUDYN-win32-x64/LUDYN.exe      the packaged app
//   npm run smoke -- --renderer-url http://127.0.0.1:5173     against a running `npm run dev` server
//   npm run smoke -- --shots <folder>    where screenshots go
//   npm run smoke -- --part p2                                only the P2 half (p1: only the P1 half)
//
// Two things are replaced, and only these two:
// - the system folder picker: a script cannot click a native dialog, so dialog.showOpenDialog
//   is swapped for a function that returns the test folder;
// - the CLIs: "claude" and "codex" on PATH are batch files that start tests/fixtures/fake-cli.mjs,
//   so no real CLI runs and no quota is used. (scripts/verify-real-cli.mjs covers the real ones.)
// Everything else (terminals, preload bridge, API, events, database) is the real thing.

import assert from 'node:assert/strict';
import { execFileSync, spawn, spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import os from 'node:os';
import path from 'node:path';
import { parseArgs } from 'node:util';
import { electron } from './lib/electron.mjs';
import { anyStart, latestStart } from './lib/stand-in-records.mjs';
import { backToFirstScreen } from './lib/first-screen.mjs';
import { mailboxEnv } from './lib/build-kind.mjs';
import { runP2 } from './smoke-p2.mjs';
import { openProjectsNow, toProject, toProjects } from './lib/new-look.mjs';
import { enterIn, keysIn } from './lib/terminal-keys.mjs';

const root = path.resolve(import.meta.dirname, '..');
const { values: options } = parseArgs({
  options: {
    exe: { type: 'string' },
    'renderer-url': { type: 'string' },
    shots: { type: 'string' },
    // "p1" or "p2" runs only that half; the default runs both.
    part: { type: 'string' },
  },
});

const shotsDir = path.resolve(root, options.shots ?? path.join(os.tmpdir(), 'ludyn-smoke-shots'));
mkdirSync(shotsDir, { recursive: true });

const workDir = mkdtempSync(path.join(os.tmpdir(), 'ludyn-smoke-'));
const homeDir = path.join(workDir, 'home');
const folder = (name) => {
  const made = path.join(workDir, 'projects', name);
  mkdirSync(made, { recursive: true });
  return made;
};
const spaceGame = folder('space-game');
const recipeSite = folder('recipe-site');

// ---- stand-in CLIs ------------------------------------------------------------------------
const fakeCli = path.join(root, 'tests', 'fixtures', 'fake-cli.mjs');
const recordFile = (name) => path.join(workDir, `started-${name}.json`);
// One record per start (scripts/lib/stand-in-records.mjs); a step looks at the latest.
const started = (name) => latestStart(recordFile(name));
function fakeBin(names) {
  const bin = mkdtempSync(path.join(workDir, 'bin-'));
  for (const name of names) {
    writeFileSync(
      path.join(bin, `${name}.cmd`),
      ['@echo off', `set "FAKECLI_PERSONA=${name}"`, `set "FAKECLI_RECORD=${recordFile(name)}"`, `"${process.execPath}" "${fakeCli}" %*`, ''].join('\r\n'),
    );
  }
  return bin;
}

const executablePath = options.exe ? path.resolve(root, options.exe) : createRequire(import.meta.url)('electron');
const args = options.exe ? [] : [root];
const withProfile = (profile) => [...args, `--profile=${profile}`];
// LUDYN_COUNT_INPUT: core counts the bytes typed into each terminal, printed when step 53 fails. LOCALAPPDATA in the
// work folder: the Antigravity CLI's install folder is under it, and no real CLI may be reached (the launcher stops a
// smoke that could).
const baseEnv = { ...process.env, PATH: `${fakeBin(['claude', 'codex'])};${process.env.PATH}`, LOCALAPPDATA: path.join(workDir, 'localappdata'), LUDYN_COUNT_INPUT: '1', ...mailboxEnv };
delete baseEnv.ELECTRON_RENDERER_URL;
if (options['renderer-url']) baseEnv.ELECTRON_RENDERER_URL = options['renderer-url'];

let step = 0;
// The watchdog (waiting list, "reopening hung for 25 minutes"): what the smoke is doing, and since when.
const progress = { at: Date.now(), doing: 'starting' };
const doing = (what) => {
  progress.at = Date.now();
  progress.doing = what;
};
const passed = (text) => {
  console.log(`  ok ${String(++step).padStart(2)}  ${text}`);
  doing(`after check ${step}`);
};
const alive = (pid) => {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
};
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
async function until(read, accept, what, timeoutMs = 10_000) {
  const deadline = Date.now() + timeoutMs;
  let last;
  do {
    last = await read();
    if (accept(last)) return last;
    await sleep(100);
  } while (Date.now() < deadline);
  throw new Error(`Timed out waiting for ${what}. Last: ${JSON.stringify(last)}`);
}

// ---- driving the window -------------------------------------------------------------------
/**
 * The last lines the main process wrote (stdout and stderr), kept per launch for the failure report (two runs
 * stopped with the page closed or a tab missing after a restart; what main said then tells more than a timeout).
 */
const mainLines = new WeakMap();
/**
 * Step #7's forced end: taskkill's exit code is not trusted. Once a rail-era run got 255 and main lived on (cause
 * undetermined). So: taskkill the tree, wait until the process is really gone, and taskkill again if it is not (at
 * most 3 times). The first taskkill's output is printed as it was, read as cp950 (big5): taskkill writes in the
 * system language.
 */
async function forceEnd(pid) {
  for (let attempt = 1; attempt <= 3; attempt += 1) {
    const run = spawnSync('taskkill', ['/PID', String(pid), '/T', '/F']);
    if (attempt === 1) {
      const text = (bytes) => new TextDecoder('big5').decode(bytes ?? new Uint8Array()).trim();
      console.log(`     (taskkill exit ${run.status}; stdout: ${JSON.stringify(text(run.stdout))}; stderr: ${JSON.stringify(text(run.stderr))})`);
    } else {
      console.error(`[diagnostic] taskkill attempt ${attempt} (exit ${run.status}): LUDYN was still there`);
    }
    const gone = await until(() => alive(pid), (running) => !running, 'LUDYN to be gone', 5000).then(
      () => true,
      () => false,
    );
    if (gone) return;
  }
  throw new Error(`LUDYN (${pid}) was still there after 3 taskkill /T /F`);
}

/** Closes an app this run started, at most 10 s; then ends its process tree (only this run's own app). */
async function closeWithin(app) {
  const closed = await Promise.race([app.close().then(() => true, () => true), sleep(10_000).then(() => false)]);
  if (closed) return;
  const pid = app.process().pid;
  console.error(`[diagnostic] the app did not close within 10 s; ending its process tree (${pid})`);
  try {
    execFileSync('taskkill', ['/PID', String(pid), '/T', '/F'], { stdio: 'ignore' });
  } catch {
    // Already gone.
  }
}

/** The app being started right now (its window may not have come up yet): the watchdog reports its output. */
let launching = null;
async function launch(env = baseEnv, profile = homeDir) {
  doing(`launching (profile ${path.basename(profile)})`);
  // Every step of starting has its own limit, so that a start that never finishes fails here, with what was seen.
  const app = await electron.launch({ executablePath, args: withProfile(profile), env, timeout: 60_000 });
  const lines = [];
  mainLines.set(app, lines);
  launching = app;
  for (const stream of [app.process().stdout, app.process().stderr]) {
    stream?.on('data', (chunk) => {
      for (const line of String(chunk).split(/\r?\n/)) if (line.trim() !== '') lines.push(`${new Date().toISOString().slice(11, 23)} ${line}`);
      if (lines.length > 60) lines.splice(0, lines.length - 60);
    });
  }
  doing('launching: waiting for the first window');
  const page = await app.firstWindow({ timeout: 30_000 });
  doing('launching: waiting for core to be live');
  await page.locator('[data-testid="connection"][data-state="live"][data-ready="true"]').waitFor({ timeout: 20_000 });
  doing('launching: waiting for the fonts');
  await Promise.race([page.evaluate(() => document.fonts.ready), sleep(15_000).then(() => Promise.reject(new Error('The fonts were not ready within 15 s.')))]);
  launching = null;
  doing('launched');
  return { app, page };
}
const shot = (page, name) => page.screenshot({ path: path.join(shotsDir, `${name}.png`) });
const askForFolder = (app, chosen) =>
  app.evaluate(({ dialog }, target) => {
    dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [target] });
  }, chosen);
const count = (page, testId) => page.locator(`[data-testid="${testId}"]`).count();
const expectCount = (page, testId, expected) =>
  until(() => count(page, testId), (found) => found === expected, `${expected} × ${testId}`);

/** Everything in the visible terminal's buffer, scrollback included. */
const terminalText = (page) =>
  page.evaluate(() => {
    const terminal = document.querySelector('[data-testid="terminal"]')?.terminal;
    if (!terminal) return '';
    const buffer = terminal.buffer.active;
    const lines = [];
    for (let index = 0; index < buffer.length; index++) lines.push(buffer.getLine(index).translateToString(true));
    return lines.join('\n');
  });
const terminalShows = (page, needle, timeoutMs) =>
  until(() => terminalText(page), (text) => (needle instanceof RegExp ? needle.test(text) : text.includes(needle)), `terminal to show ${needle}`, timeoutMs);
async function typeInTerminal(page, text) {
  await enterIn(page, page.locator('[data-testid="pane"][data-focused="true"]'), text);
}
/** The group of the project in front, on the lineup. */
const group = (page) => page.locator('[data-testid="group"][data-front="true"]');
/**
 * What the lineup says about a member of the project in front: `is` is the situation the row
 * shows (working, asking, finished, crashed, away, fresh, break), with its sentence and clock.
 */
const stateOf = (page, memberName) =>
  group(page).evaluate((section, name) => {
    const row = [...section.querySelectorAll('[data-testid="member"]')].find(
      (item) => item.querySelector('[data-testid="member-name-label"]').textContent === name,
    );
    const situation = row?.querySelector('[data-testid="member-situation"]');
    if (!situation) return null;
    return {
      is: situation.dataset.situation,
      sentence: situation.querySelector('[data-testid="member-sentence"]').textContent,
      clock: situation.querySelector('[data-testid="member-clock"]')?.textContent ?? '',
      guessed: situation.querySelector('[data-testid="member-guessed"]') !== null,
    };
  }, memberName);
const becomes = (page, memberName, is, timeoutMs = 4000) =>
  until(() => stateOf(page, memberName), (found) => found?.is === is, `${memberName} to be ${is}`, timeoutMs);
/** The member just added (in front) is started with its pane's 啟動: an added member starts nothing by itself. */
async function startNew(page) {
  const start = page.locator('[data-testid="pane"][data-focused="true"] [data-testid="start-session"]');
  await start.waitFor({ timeout: 10_000 });
  await start.click();
}

/** Opens the dialog where role, tool and name are chosen by hand: from the first screen, or from the lineup's "+" row. */
async function openMemberDialog(page) {
  // The first screen's door, or the lineup's '+' row, opens the cast screen; its form link opens the dialog.
  if ((await count(page, 'first-screen')) === 0) await group(page).locator('[data-testid="invite"]').click();
  else await page.locator('[data-testid="applicants"] [data-testid="applicant-pick-myself"]').click();
  await page.locator('[data-testid="cast"] [data-testid="applicant-pick-myself"]').click();
  await page.locator('[data-testid="member-dialog"]').waitFor();
}
const lineupNames = (page) => group(page).locator('[data-testid="member-name-label"]').allInnerTexts();
/**
 * Puts a member in front and waits until the keyboard is in that member's pane: waiting for
 * text on "the" terminal could read the previous member's, which may show the same text.
 */
const selectMember = async (page, name) => {
  const row = group(page).locator('[data-testid="member"]', { hasText: name });
  await row.locator('[data-testid="member-select"]').click();
  const memberId = await row.getAttribute('data-member');
  await until(
    () => page.evaluate(() => document.activeElement?.closest('[data-testid="pane"]')?.getAttribute('data-member') ?? null),
    (focused) => focused === memberId,
    `the keyboard to be in ${name}'s pane`,
  );
};

console.log(`App:         ${options.exe ? executablePath : 'electron + dist/'}`);
console.log(`Renderer:    ${options['renderer-url'] ?? 'built files'}`);
console.log(`Profile:     ${homeDir}`);
console.log(`Screenshots: ${shotsDir}\n`);

let exitCode = 0;
let session;
// The watchdog: no progress for 5 minutes (no check passed, no step of starting finished) means something waits with no
// limit of its own. It says what the smoke was doing, what the app being started wrote, which of this run's processes
// are still there and the machine's load, ends those processes (only this run's: their command line names this run's
// folder) and fails, instead of hanging until an outer timeout kills it with nothing said.
const WATCHDOG_MS = 5 * 60_000;
const watchdog = setInterval(() => {
  if (Date.now() - progress.at < WATCHDOG_MS) return;
  clearInterval(watchdog);
  console.error(`\n[watchdog] no progress for ${Math.round((Date.now() - progress.at) / 1000)} s; the smoke was: ${progress.doing}; checks passed: ${step}`);
  const app = launching ?? session?.app;
  if (app) console.error(`[watchdog] the app's last lines:\n${(mainLines.get(app) ?? []).join('\n') || '(none)'}`);
  let mine = '';
  try {
    mine = execFileSync('powershell', ['-NoProfile', '-Command', `Get-CimInstance Win32_Process | Where-Object { $_.CommandLine -like '*${path.basename(workDir)}*' } | ForEach-Object { '{0} {1} {2}' -f $_.ProcessId, $_.Name, $_.CommandLine.Substring(0, [Math]::Min(140, $_.CommandLine.Length)) }`], { encoding: 'utf8' });
    const load = execFileSync('powershell', ['-NoProfile', '-Command', '(Get-CimInstance Win32_Processor | Measure-Object -Property LoadPercentage -Average).Average'], { encoding: 'utf8' }).trim();
    console.error(`[watchdog] load: ${load}%\n[watchdog] this run's processes:\n${mine.trim() || '(none)'}`);
  } catch (problem) {
    console.error(`[watchdog] could not list processes: ${problem}`);
  }
  for (const line of mine.split(/\r?\n/)) {
    const pid = Number(line.split(' ')[0]);
    if (Number.isInteger(pid) && pid > 0 && pid !== process.pid) {
      try {
        execFileSync('taskkill', ['/PID', String(pid), '/T', '/F'], { stdio: 'ignore' });
      } catch {
        // Already gone.
      }
    }
  }
  process.exit(1);
}, 15_000);
watchdog.unref();
try {
  p1: {
  if (options.part === 'p2') break p1;
  // ======================================================================================
  console.log('#1 project list');
  session = await launch();
  let { app, page } = session;
  assert.equal(await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().length), 1);
  await page.locator('[data-testid="empty"]').waitFor();
  await shot(page, '01-empty-list');

  await askForFolder(app, spaceGame);
  await page.locator('[data-testid="add-project"]').click();
  await page.locator('[data-testid="workspace"]').waitFor();
  passed('adding a folder creates the project and opens it');

  // ======================================================================================
  console.log('#2 #3 members and terminals');
  // A new project has nobody in it and starts nothing; the first member is invited by the user.
  await backToFirstScreen(page); // LUDYN seats a first member by itself: removed openly
// (scripts/lib/first-screen.mjs)
  assert.deepEqual(await lineupNames(page), []);
  assert.equal(anyStart(recordFile('claude')), false);
  await shot(page, '01b-first-screen');
  await openMemberDialog(page);
  await page.locator('[data-testid="role-assistant"]').click();
  await page.locator('[data-testid="cli-claude-code"]').click();
  assert.equal(await page.locator('[data-testid="member-name"]').inputValue(), '霧莉');
  await page.locator('[data-testid="member-save"]').click();
  await until(() => lineupNames(page), (names) => names.join() === '霧莉', 'the first member on the lineup');
  // Since the head follows the chosen design its second line is the CLI and model; the role is the name's tooltip.
  assert.equal(await page.locator('[data-testid="terminal-title"]').getAttribute('title'), '常駐助理');
  assert.match(await page.locator('.stage__role').innerText(), /Claude Code/);
  // Added by hand, no CLI yet; the first line sent from the message box starts it, carrying that line.
  await sleep(800);
  assert.equal(anyStart(recordFile('claude')), false, 'adding the member started a CLI (the first send does)');
  await page.locator('[data-testid="composer-box"]').fill('你好');
  await page.locator('[data-testid="composer-send"]').click();
  await terminalShows(page, 'FAKE claude READY');
  const assistantRun = started('claude');
  assert.equal(assistantRun.args.at(-1), '你好', `the first line is the opening prompt: ${JSON.stringify(assistantRun.args.slice(-2))}`);
  assert.equal(assistantRun.cwd.toLowerCase(), spaceGame.toLowerCase());
  assert.equal(assistantRun.isTerminal, true);
  const instructions = readFileSync(assistantRun.args[assistantRun.args.indexOf('--append-system-prompt-file') + 1], 'utf8');
  assert.ok(instructions.includes('你是 LUDYN 的常駐助理') && instructions.includes('霧莉'));
  passed('a new project has nobody and starts no CLI; the assistant 霧莉, added by hand, starts in the project folder with her role instructions');

  const fonts = await page.evaluate(() => ({
    ui: document.fonts.check('500 15px "LUDYN UI"'),
    mono: document.fonts.check('400 14px "LUDYN Mono"'),
  }));
  assert.deepEqual(fonts, { ui: true, mono: true });

  await typeInTerminal(page, 'hello 你好');
  await terminalShows(page, 'echo:hello 你好');
  passed('typing in the terminal reaches the CLI (including Chinese) and its answer shows');
  await shot(page, '02-terminal-running');

  await typeInTerminal(page, 'lines 1000');
  await terminalShows(page, 'line 1000');
  const scrolled = await terminalText(page);
  assert.ok(/(^|\n)line 1(\n|$)/.test(scrolled) && scrolled.includes('line 500'), 'line 1 is still in the scrollback');
  passed('1,000 lines of output: the first line can still be scrolled back to');

  // Taller and lower again: every line is there, once.
  const lineNumbers = async () => [...(await terminalText(page)).matchAll(/^line (\d+)$/gm)].map((found) => Number(found[1]));
  const rowsNow = () => page.evaluate(() => document.querySelector('[data-testid="terminal"]').terminal.rows);
  const heights = [await rowsNow()];
  for (let turn = 0; turn < 4; turn++) {
    const before = heights.at(-1);
    await page.locator('[data-testid="terminal-drawer-toggle"]').first().click();
    heights.push(await until(rowsNow, (rows) => rows !== before, 'the terminal to get taller or lower'));
    // What Windows draws again has come.
    await sleep(1000);
    assert.deepEqual(await lineNumbers(), Array.from({ length: 1000 }, (_, index) => index + 1), `every line once, at ${heights.join(' → ')} lines`);
  }
  passed(`lifted and lowered twice (${heights.join(' → ')} lines): all 1,000 lines are in the terminal, each once`);

  const columnsBefore = await page.evaluate(() => document.querySelector('[data-testid="terminal"]').terminal.cols);
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setBounds({ x: 60, y: 40, width: 1000, height: 700 }));
  const columnsAfter = await until(
    () => page.evaluate(() => document.querySelector('[data-testid="terminal"]').terminal.cols),
    (columns) => columns !== columnsBefore,
    'the terminal to re-fit',
  );
  passed(`resizing the window re-fits the terminal (${columnsBefore} → ${columnsAfter} columns)`);

  // ======================================================================================
  console.log('#4 how things stand with a member');
  assert.equal((await stateOf(page, '霧莉')).is, 'fresh', 'a CLI that has just started and done nothing yet');
  await typeInTerminal(page, 'start');
  await becomes(page, '霧莉', 'working', 2000);
  const working = await until(() => stateOf(page, '霧莉'), (found) => /^0:0[2-9]$/.test(found.clock), 'the timer to pass two seconds', 6000);
  assert.equal(working.sentence, '正在做');
  assert.equal(working.guessed, false);
  passed('giving it work → "正在做" within 2 s, and the timer runs');
  await shot(page, '03-working');

  await typeInTerminal(page, 'ask');
  const asking = await becomes(page, '霧莉', 'asking', 2000);
  assert.equal(asking.sentence, '停在提問上');
  assert.match(asking.clock, /等了 0:0\d/);
  passed('the CLI asks for permission → "停在提問上" within 2 s, with a clock that counts the wait');
  await shot(page, '04-asking');

  await keysIn(page.locator('[data-testid="pane"][data-focused="true"]'));
  await page.keyboard.press('Enter');
  await becomes(page, '霧莉', 'working', 2000);
  passed('answering in the terminal → back to "正在做"');

  await typeInTerminal(page, 'finish');
  const finished = await becomes(page, '霧莉', 'finished', 2000);
  assert.equal(finished.sentence, '這輪做完了');
  assert.match(finished.clock, /閒了 0 分/);
  passed('the turn ends → "這輪做完了" within 2 s, with a clock that counts the idle time');
  await shot(page, '05-finished');
  await sleep(1500);
  await page.locator('[data-testid="pane"]').click({ position: { x: 200, y: 200 } });
  await sleep(500);
  assert.equal((await stateOf(page, '霧莉')).is, 'finished', 'looking at the member changes nothing');
  await page.locator('[data-testid="take-break"]').click();
  await becomes(page, '霧莉', 'break', 2000);
  passed('looking does not clear it; "去休息" does, and the row reads "休息中"');

  // ---- add a Codex member ----------------------------------------------------------------
  await openMemberDialog(page);
  await page.locator('[data-testid="role-engineer"]').click();
  await page.locator('[data-testid="cli-codex"]').click();
  // The preset's character name.
  assert.equal(await page.locator('[data-testid="member-name"]').inputValue(), '栩行');
  await page.locator('[data-testid="member-extra"]').fill('只負責戰鬥系統。');
  await shot(page, '06-add-member-dialog');
  await page.locator('[data-testid="member-save"]').click();
  await expectCount(page, 'member', 2);
  await startNew(page); // A member added by hand starts with its own 啟動 (or the first send)
  await terminalShows(page, 'FAKE codex READY');
  const codexRun = started('codex');
  const developerInstructions = JSON.parse(
    codexRun.args.find((argument) => argument.startsWith('developer_instructions=')).slice('developer_instructions='.length),
  );
  assert.ok(developerInstructions.includes('你是程式。') && developerInstructions.includes('只負責戰鬥系統。'));
  passed('adding a Codex member starts Codex with the role and the extra instructions');

  await typeInTerminal(page, 'lines 3');
  const guessed = await becomes(page, '栩行', 'working', 2000);
  assert.equal(guessed.guessed, true);
  passed('Codex sends no "turn started": the turn is guessed from the terminal and marked so');
  await shot(page, '07-turn-guessed');
  await typeInTerminal(page, 'finish');
  await terminalShows(page, 'signal turn-finished -> exit 0');
  assert.equal((await becomes(page, '栩行', 'finished', 3000)).guessed, false);
  await sleep(1500); // a ring right after a finished turn belongs to that turn
  await typeInTerminal(page, 'ring');
  await becomes(page, '栩行', 'asking', 4000);
  passed('Codex: finished turn through notify, and a ring for approval shows as "停在提問上"');

  // ---- custom role (配樂: not one LUDYN comes with) ------------------------------------------------------------------------
  await page.locator('[data-testid="manage-roles"]').click();
  await page.locator('[data-testid="role-title"]').fill('配樂');
  await page.locator('[data-testid="role-specialty"]').fill('配樂與音效');
  await page.locator('[data-testid="role-instructions"]').fill('你是音效設計。先給十秒的小樣確認方向。');
  await page.locator('[data-testid="avatar-artist"]').click();
  await page.locator('[data-testid="role-save"]').click();
  await expectCount(page, 'custom-role', 1);
  await shot(page, '08-custom-role');
  await page.keyboard.press('Escape');

  await openMemberDialog(page);
  await page.locator('[data-testid="role-choices"] label', { hasText: '配樂' }).click();
  await page.locator('[data-testid="member-save"]').click();
  await expectCount(page, 'member', 3);
  await startNew(page); // A member added by hand starts with its own 啟動 (or the first send)
  await terminalShows(page, 'FAKE claude READY');
  const soundRun = started('claude');
  const soundInstructions = readFileSync(soundRun.args[soundRun.args.indexOf('--append-system-prompt-file') + 1], 'utf8');
  assert.ok(soundInstructions.includes('你是音效設計。先給十秒的小樣確認方向。'));
  // The role was made on 彩芽's portrait (since the drawn heads of 2026-12-13 a file is named for its expression; the head says
  // whose it is).
  const avatar = await page.locator('[data-testid="member"]', { hasText: '配樂' }).locator('.pose__face').getAttribute('data-head');
  assert.equal(avatar, 'artist');
  passed('a custom role can be made and used: its portrait shows and its instructions reach the CLI');

  // ---- four at once, reorder, edit, remove ---------------------------------------------------
  await openMemberDialog(page);
  await page.locator('[data-testid="role-tester"]').click();
  await page.locator('[data-testid="cli-codex"]').click();
  await page.locator('[data-testid="member-save"]').click();
  await expectCount(page, 'member', 4);
  await startNew(page); // A member added by hand starts with its own 啟動 (or the first send)
  await terminalShows(page, 'FAKE codex READY');
  await typeInTerminal(page, 'finish'); // 測試: finished
  await selectMember(page, '配樂');
  await terminalShows(page, 'FAKE claude READY');
  await typeInTerminal(page, 'start'); // 配樂: working
  await selectMember(page, '霧莉');
  await terminalShows(page, 'FAKE claude READY');
  await typeInTerminal(page, 'start');
  await typeInTerminal(page, 'ask'); // 霧莉: asking
  await becomes(page, '霧莉', 'asking');
  await becomes(page, '配樂', 'working');
  assert.equal((await stateOf(page, '栩行')).is, 'asking');
  assert.equal((await stateOf(page, '千螢')).is, 'finished');
  passed('four members at once each have their own sentence and clock');
  await shot(page, '09-four-members');

  // Four cards do not fit in 700 px: tall enough that both are in sight, so nothing scrolls between the press and the drag.
  const tall = (height) => app.evaluate(({ BrowserWindow }, h) => BrowserWindow.getAllWindows()[0].setBounds({ x: 60, y: 40, width: 1000, height: h }), height);
  await tall(900);
  await until(() => page.evaluate(() => innerHeight), (height) => height > 860, 'the taller window');
  await page.locator('[data-testid="member"]', { hasText: '千螢' }).dragTo(page.locator('[data-testid="member"]', { hasText: '霧莉' }));
  await until(() => lineupNames(page), (names) => names[0] === '千螢', 'the lineup to be reordered');
  passed('dragging a member reorders the lineup');
  await tall(700);

  await selectMember(page, '千螢');
  await page.locator('[data-testid="pane"][data-focused="true"] [data-testid="member-more"]').click(); // 編輯 and 移除 are
// in ⋯
  await page.locator('[data-testid="edit-member"]').click();
  await page.locator('[data-testid="member-name"]').fill('阿測');
  await page.locator('[data-testid="member-save"]').click();
  await until(() => lineupNames(page), (names) => names.includes('阿測'), 'the member to be renamed');

  await selectMember(page, '栩行');
  await terminalShows(page, 'FAKE codex READY');
  const engineerPid = codexRun.pid;
  assert.ok(alive(engineerPid), 'the engineer CLI is running before removal');
  await page.locator('[data-testid="pane"][data-focused="true"] [data-testid="member-more"]').click();
  await page.locator('[data-testid="remove-member"]').click();
  await page.locator('[data-testid="ask-yes"]').click();
  await expectCount(page, 'member', 3);
  await until(() => alive(engineerPid), (running) => !running, 'the removed member CLI process to end', 8000);
  passed('removing a member takes it off the lineup and its CLI process is gone');

  // ======================================================================================
  console.log('#1 project list (continued)');
  await toProjects(page);
  await page.locator('[data-testid="project-list-page"]').waitFor();
  assert.equal(await page.locator('[data-testid="project-name"]').innerText(), 'space-game');
  assert.match(await page.locator('[data-testid="project-members"]').innerText(), /3/);
  assert.ok(!(await page.locator('[data-testid="project-last-opened"]').innerText()).includes('還沒'));
  passed('the card shows name, path, member count and when it was last opened');
  await shot(page, '10-project-card');

  await page.locator('[data-testid="add-project"]').click(); // same folder again
  await page.locator('[data-testid="workspace"]').waitFor();
  await toProjects(page);
  await expectCount(page, 'project', 1);
  passed('adding the same folder again opens the existing project; no second card');

  await askForFolder(app, recipeSite);
  await page.locator('[data-testid="add-project"]').click();
  await backToFirstScreen(page); // LUDYN seats a first member by itself: removed openly
// (scripts/lib/first-screen.mjs)
  await page.locator('[data-testid="first-screen"] [data-cli="claude-code"] [data-testid="applicant-come-in"]').click();
  await startNew(page);
  await terminalShows(page, 'FAKE claude READY');
  await typeInTerminal(page, 'lines 7');
  await terminalShows(page, 'line 7');
  await toProjects(page);
  await expectCount(page, 'project', 2);
  assert.deepEqual(await page.locator('[data-testid="project-name"]').allInnerTexts(), ['recipe-site', 'space-game']);
  passed('a second project appears first: the list is sorted by last opened');

  await page.locator('[data-testid="project-search"]').fill('SPACE');
  await expectCount(page, 'project', 1);
  assert.equal(await page.locator('[data-testid="project-name"]').innerText(), 'space-game');
  await shot(page, '11-search');
  await page.locator('[data-testid="project-search"]').fill('zzz');
  await page.locator('[data-testid="no-match"]').waitFor();
  await page.locator('[data-testid="project-search"]').fill('');
  passed('the search box filters by part of the name');

  const recipeCard = page.locator('[data-testid="project"]', { hasText: 'recipe-site' });
  await recipeCard.locator('[data-testid="project-more"]').click(); // 改名 and 移除 are in the card's ⋯
  await recipeCard.locator('[data-testid="rename-project"]').click();
  await page.locator('[data-testid="rename-input"]').fill('食譜網站');
  await page.locator('[data-testid="rename-save"]').click();
  await page.locator('[data-testid="project-name"]', { hasText: '食譜網站' }).waitFor();
  passed('a project can be renamed');

  // ======================================================================================
  console.log('#7 restore after closing');
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setBounds({ x: 90, y: 70, width: 1300, height: 760 }));
  await toProject(page, 'space-game');
  await selectMember(page, '霧莉');
  await terminalShows(page, 'line 1000');
  const conversation = assistantRun.args[assistantRun.args.indexOf('--session-id') + 1];
  // No waiting: the place is written as the window closes, and quitting waits for it.
  await app.close();
  await until(() => alive(assistantRun.pid), (running) => !running, 'CLIs to end when LUDYN closes', 8000);
  passed('closing LUDYN ends the CLIs it started');

  session = await launch();
  ({ app, page } = session);
  await page.locator('[data-testid="workspace"]').waitFor();
  assert.deepEqual((await openProjectsNow(page)).map((one) => one.name), ['space-game', '食譜網站']);
  assert.deepEqual(await lineupNames(page), ['阿測', '霧莉', '配樂']);
  const bounds = await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].getBounds());
  assert.deepEqual(bounds, { x: 90, y: 70, width: 1300, height: 760 });
  passed('after reopening: both projects are open, the lineup and its order are back, the window is where it was');

  // A place on a screen that is no longer there (here: far to the left of every screen) is not
  // used as it is: the title bar could not be grabbed. The window opens in the middle of the main screen.
  const access = await page.evaluate(() => window.ludynShell.getApiAccess());
  const offScreen = { x: -20000, y: 300, width: 1100, height: 720, maximized: false };
  await fetch(`${access.baseUrl}/workspace`, { method: 'PATCH', headers: { Authorization: `Bearer ${access.token}`, 'Content-Type': 'application/json' }, body: JSON.stringify({ window: offScreen }) });
  // Closed by ending the process, so the closing window does not write its own place over it.
  {
    const pid = app.process().pid;
    execFileSync('taskkill', ['/PID', String(pid), '/T', '/F'], { stdio: 'ignore' });
    await until(() => alive(pid), (running) => !running, 'LUDYN to be gone');
  }
  session = await launch();
  ({ app, page } = session);
  const recentred = await app.evaluate(({ BrowserWindow, screen }) => ({ bounds: BrowserWindow.getAllWindows()[0].getBounds(), area: screen.getPrimaryDisplay().workArea }));
  assert.equal(recentred.bounds.width, 1100);
  assert.ok(Math.abs(recentred.bounds.x - (recentred.area.x + (recentred.area.width - 1100) / 2)) <= 1, JSON.stringify(recentred));
  assert.ok(recentred.bounds.y >= recentred.area.y && recentred.bounds.y + recentred.bounds.height <= recentred.area.y + recentred.area.height + 1, JSON.stringify(recentred));
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setBounds({ x: 90, y: 70, width: 1300, height: 760 }));
  passed('a saved place whose title bar no screen shows: the window opens in the middle of the main screen at the same size');

  await toProjects(page);
  assert.deepEqual(await page.locator('[data-testid="project-name"]').allInnerTexts(), ['食譜網站', 'space-game']);
  passed('the project list and its order are the same as before closing');
  await toProject(page);

  await page.locator('[data-testid="session-ended"]').waitFor();
  await terminalShows(page, 'line 1000');
  assert.equal(await page.locator('[data-testid="terminal"]').getAttribute('data-live'), 'false');
  assert.equal((await stateOf(page, '霧莉')).is, 'away');
  await shot(page, '12-restored-read-only');
  passed('the member terminal shows the last screen, read-only, and no CLI was started by itself');

  await page.locator('[data-testid="bring-in"]').click();
  await page.locator('[data-testid="terminal"][data-live="true"]').waitFor({ state: 'attached' });
  await terminalShows(page, 'FAKE claude READY');
  const resumedRun = await until(() => started('claude'), (record) => record.args[0] === '--resume', 'the CLI to be started again');
  assert.deepEqual(resumedRun.args.slice(0, 2), ['--resume', conversation]);
  await shot(page, '13-resumed');
  passed('"叫進來" starts the CLI with its official resume option and the same conversation');

  // ======================================================================================
  console.log('#7 restore after a forced end');
  await typeInTerminal(page, 'lines 12');
  await terminalShows(page, 'line 12');
  console.log('     (waiting 11 s so the periodic save has run)');
  await sleep(11_000);
  const mainPid = app.process().pid;
  await forceEnd(mainPid);
  await until(() => alive(resumedRun.pid), (running) => !running, 'the CLI to end with LUDYN', 8000);
  passed('LUDYN was ended with taskkill /F; the CLI it had started is gone too');

  session = await launch();
  ({ app, page } = session);
  await page.locator('[data-testid="workspace"]').waitFor();
  assert.deepEqual(await lineupNames(page), ['阿測', '霧莉', '配樂']);
  await page.locator('[data-testid="session-ended"][data-state="interrupted"]').waitFor();
  await terminalShows(page, 'line 12');
  await shot(page, '14-restored-after-kill');
  passed('after a forced end: projects, members and the saved screen are back, marked as interrupted');

  // ---- missing folder, remove -----------------------------------------------------------------
  console.log('#1 project list (missing folder, remove)');
  await toProjects(page);
  const moved = `${recipeSite}-moved`;
  renameSync(recipeSite, moved);
  await page.reload();
  await page.locator('[data-testid="connection"][data-ready="true"]').waitFor();
  await toProjects(page);
  await page.locator('[data-testid="folder-missing"]').waitFor();
  await shot(page, '15-folder-missing');
  await askForFolder(app, moved);
  await page.locator('[data-testid="relocate-project"]').click();
  await until(() => count(page, 'folder-missing'), (found) => found === 0, 'the missing-folder flag to clear');
  assert.equal((await page.locator('[data-testid="project"]', { hasText: '食譜網站' }).locator('[data-testid="project-path"]').getAttribute('title')).toLowerCase(), moved.toLowerCase());
  passed('a project whose folder moved is flagged and can be pointed at the new place');

  writeFileSync(path.join(moved, 'keep.txt'), 'still here');
  await page.locator('[data-testid="project"]', { hasText: '食譜網站' }).locator('[data-testid="project-more"]').click();
  await page.locator('[data-testid="project"]', { hasText: '食譜網站' }).locator('[data-testid="remove-project"]').click();
  await page.locator('[data-testid="remove-project-confirm"]').click();
  await expectCount(page, 'project', 1);
  assert.equal(readFileSync(path.join(moved, 'keep.txt'), 'utf8'), 'still here');
  passed('removing a project (after confirming) takes its card away and leaves the folder alone');

  const secondExit = await new Promise((resolve, reject) => {
    const second = spawn(executablePath, withProfile(homeDir), { env: baseEnv, stdio: 'ignore' });
    const timer = setTimeout(() => reject(new Error('A second launch kept running.')), 15_000);
    second.on('exit', (code) => {
      clearTimeout(timer);
      resolve(code);
    });
  });
  assert.equal(await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().length), 1);
  passed(`a second launch exits (code ${secondExit}); still one window`);
  await app.close();

  // ======================================================================================
  console.log('#3 a CLI that is not installed');
  // Only "claude" exists here, and the folder Codex's installer uses is pointed somewhere empty.
  const withoutCodex = {
    ...baseEnv,
    PATH: `${fakeBin(['claude'])};${path.join(process.env.SystemRoot ?? 'C:\\Windows', 'System32')}`,
    LOCALAPPDATA: path.join(workDir, 'no-codex-here'),
  };
  mkdirSync(withoutCodex.LOCALAPPDATA, { recursive: true });
  session = await launch(withoutCodex);
  ({ app, page } = session);
  // The project list was in front when LUDYN closed; a start with no project in use opens the one opened most recently
  // (only at start), so it reopens in a project.
  await page.locator('[data-testid="workspace"]').waitFor();
  await toProject(page);
  await page.locator('[data-testid="workspace"]').waitFor();
  await openMemberDialog(page);
  await page.locator('[data-testid="role-engineer"]').click();
  await page.locator('[data-testid="cli-codex"]').click();
  assert.match(await page.locator('[data-testid="cli-codex"]').innerText(), /還沒安裝|Not installed/);
  await page.locator('[data-testid="member-save"]').click();
  await startNew(page); // Nothing starts on adding; starting is what finds the CLI missing
  await page.locator('[data-testid="cli-missing"]').waitFor();
  assert.equal(await page.locator('[data-testid="cli-install-link"]').getAttribute('href'), 'https://developers.openai.com/codex/cli');
  assert.equal(await count(page, 'terminal'), 0);
  await shot(page, '16-cli-missing');
  passed('adding a Codex member without Codex installed shows the install instructions, not an empty screen');
  await app.close();
  session = null;
  }

  if (options.part !== 'p1') {
    await runP2({
      root,
      workDir,
      shotsDir,
      baseEnv,
      launch,
      shot,
      askForFolder,
      until,
      sleep,
      passed,
      started,
      alive,
      // Lets the failure handler photograph and close whichever window is open.
      track: (opened) => {
        session = opened;
      },
    });
    session = null;
  }

  console.log(`\nSmoke test passed: ${step} checks.`);
} catch (error) {
  exitCode = 1;
  console.error('\nSmoke test FAILED:', error);
  if (launching) {
    // It failed while an app was being started: that app is the one to describe.
    const starting = launching.process();
    console.error(`[diagnostic] failed while starting: main process ${starting.pid}, ${starting.exitCode === null && starting.signalCode === null ? 'alive' : `ended (code ${starting.exitCode}, signal ${starting.signalCode})`}`);
    console.error(`[diagnostic] its last lines:\n${(mainLines.get(launching) ?? []).join('\n') || '(none)'}`);
  }
  if (session) {
    // Diagnostic: how many windows there were, whether main was still alive, and the last lines it wrote.
    const main = session.app.process();
    const windows = await Promise.race([Promise.resolve().then(() => session.app.windows().length), sleep(2000).then(() => 'no answer')]).catch((problem) => `could not tell: ${problem}`);
    const state = main.exitCode === null && main.signalCode === null ? 'alive' : `ended (code ${main.exitCode}, signal ${main.signalCode})`;
    console.error(`[diagnostic] windows: ${windows}; main process ${main.pid}: ${state}`);
    // Clue 1: what each window is. The renderer side says its address, title and loading state; main says its
    // BrowserWindow id, bounds, whether it is shown and what it has loaded.
    const settle = (promise) => Promise.race([promise, sleep(2000).then(() => 'no answer')]).catch((problem) => `could not tell: ${problem}`);
    for (const [index, page] of (session.app.windows?.() ?? []).entries()) {
      const inside = await settle(page.evaluate(() => ({ readyState: document.readyState, screen: Boolean(document.getElementById('screen')), body: document.body?.innerText.slice(0, 80) ?? '' })));
      console.error(`[diagnostic] window ${index}: url=${page.url()} title=${JSON.stringify(await settle(page.title()))} inside=${JSON.stringify(inside)}`);
    }
    const fromMain = await settle(session.app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().map((w) => ({ id: w.id, url: w.webContents.getURL(), title: w.getTitle(), visible: w.isVisible(), loading: w.webContents.isLoading(), crashed: w.webContents.isCrashed(), bounds: w.getBounds() }))));
    console.error(`[diagnostic] BrowserWindows seen by main: ${JSON.stringify(fromMain)}`);
    console.error(`[diagnostic] main's last lines:\n${(mainLines.get(session.app) ?? []).join('\n') || '(none)'}`);
    await shot(session.page, 'failure').catch(() => {});
    await closeWithin(session.app);
  }
  if (launching) await closeWithin(launching);
} finally {
  for (let attempt = 0; attempt < 20; attempt++) {
    try {
      rmSync(workDir, { recursive: true, force: true });
      break;
    } catch {
      await sleep(250);
    }
  }
  if (existsSync(workDir)) console.warn(`Could not remove ${workDir}`);
}
process.exit(exitCode);
