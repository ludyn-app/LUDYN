// Checks the desk pet (桌寵: the 3D office, a member being a name tag over a character) with the mouse:
//   1. a member starts working → their character changes within 3 s;
//   2. a member needs you → a sign over the head and a gold ring on the name; a click on the name goes to that member (main window in front, keyboard in
//      their pane), and nothing the pet does writes to a terminal;
//   3. dragged elsewhere, LUDYN restarted → same place; shrinking to a light and opening again; closing;
//   4. the window in front full screen → hidden, back after (pretended through the test tools: a real full-screen
//      program is for the hands-on list).
// The pet never takes the keyboard and never brings the main window forward by itself, checked after every change of
// state (keyboard in the main window's message box, and with the main window minimised). Closing LUDYN ends the pet
// window and the full-screen child (only those).
//
//   node scripts/smoke-desk-pet.mjs
//   node scripts/smoke-desk-pet.mjs --shots <folder>
//
// The stand-in Claude Code only (tests/fixtures/fake-cli.mjs); LUDYN_LOG_INPUT=1 to see that nothing reaches a terminal.

import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import os from 'node:os';
import path from 'node:path';
import { parseArgs } from 'node:util';
import { electron } from './lib/electron.mjs';
import { openProjectsNow, toProject } from './lib/new-look.mjs';
import { skipOnFormalBuild } from './lib/build-kind.mjs';

skipOnFormalBuild('smoke-desk-pet', 'the test entries: LUDYN_TEST_TOOLS');

const root = path.resolve(import.meta.dirname, '..');
const { values: options } = parseArgs({ options: { shots: { type: 'string' } } });
const shotsDir = path.resolve(root, options.shots ?? path.join(os.tmpdir(), 'ludyn-desk-pet-shots'));
mkdirSync(shotsDir, { recursive: true });
const workDir = mkdtempSync(path.join(os.tmpdir(), 'ludyn-desk-pet-'));
const profile = path.join(workDir, 'profile');
const projectDir = path.join(workDir, 'lantern-game');
mkdirSync(projectDir, { recursive: true });
spawnSync('git', ['init', '-q', '-b', 'main'], { cwd: projectDir });
mkdirSync(profile, { recursive: true });
const fakeCli = path.join(root, 'tests', 'fixtures', 'fake-cli.mjs');
const bin = path.join(workDir, 'bin');
mkdirSync(bin);
writeFileSync(path.join(bin, 'claude.cmd'), ['@echo off', 'set "FAKECLI_PERSONA=claude"', `"${process.execPath}" "${fakeCli}" %*`, ''].join('\r\n'));
writeFileSync(path.join(profile, 'settings.jsonc'), JSON.stringify({ 'cli.claudeCodePath': path.join(bin, 'claude.cmd') }));
const env = { ...process.env, LOCALAPPDATA: path.join(workDir, 'localappdata'), LUDYN_LOG_INPUT: '1', LUDYN_TEST_TOOLS: '1' };
mkdirSync(env.LOCALAPPDATA, { recursive: true });
delete env.ELECTRON_RENDERER_URL;

let step = 0;
const passed = (text) => console.log(`  ok ${String(++step).padStart(2)}  ${text}`);
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
async function until(read, accept, what, timeoutMs = 10_000) {
  const deadline = Date.now() + timeoutMs;
  let last;
  do {
    last = await read();
    if (accept(last)) return last;
    await sleep(50);
  } while (Date.now() < deadline);
  throw new Error(`Timed out waiting for ${what}. Last: ${JSON.stringify(last)?.slice(0, 300)}`);
}

let app;
let page;
let access;
const $ = (testId) => page.locator(`[data-testid="${testId}"]`);
async function api(method, route, body) {
  const response = await fetch(access.baseUrl + route, { method, headers: { Authorization: `Bearer ${access.token}`, ...(body === undefined ? {} : { 'Content-Type': 'application/json' }) }, body: body === undefined ? undefined : JSON.stringify(body) });
  const text = await response.text();
  if (!response.ok) throw new Error(`${method} ${route} -> ${response.status} ${text}`);
  return text ? JSON.parse(text) : undefined;
}
async function launch() {
  app = await electron.launch({ executablePath: createRequire(import.meta.url)('electron'), args: [root, `--profile=${profile}`], env, timeout: 60_000 });
  // The main window, not the pet (which may open first, with 開啟 LUDYN 時一起開桌寵 on).
  await app.firstWindow({ timeout: 30_000 });
  page = await until(() => app.windows().find((one) => one.url().includes('index.html')), Boolean, 'the main window', 30_000);
  await page.locator('[data-testid="connection"][data-state="live"][data-ready="true"]').waitFor({ timeout: 20_000 });
  await page.evaluate(() => document.fonts.ready);
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().find((one) => !one.webContents.getURL().includes('pet.html')).setBounds({ x: 20, y: 10, width: 1300, height: 900 }));
  access = await page.evaluate(() => window.ludynShell.getApiAccess());
}
/** The pet's page, once its window is there. */
const petPage = () => until(() => app.windows().find((one) => one.url().includes('pet.html')), Boolean, 'the desk pet window', 15_000);
/** Which window has the keyboard (title and page), whether the main window is minimised, and whether the pet window is visible. */
const windowsNow = () =>
  app.evaluate(({ BrowserWindow }) => {
    const all = BrowserWindow.getAllWindows();
    const pet = all.find((one) => one.webContents.getURL().includes('pet.html'));
    const main = all.find((one) => !one.webContents.getURL().includes('pet.html'));
    const focused = BrowserWindow.getFocusedWindow();
    return {
      focused: focused ? (focused === pet ? 'pet' : focused === main ? 'main' : 'other') : 'none',
      mainMinimised: main?.isMinimized() ?? null,
      petVisible: pet?.isVisible() ?? null,
      petFocused: pet?.isFocused() ?? null,
      petBounds: pet?.getBounds() ?? null,
    };
  });
const activeIs = () => page.evaluate(() => document.activeElement?.getAttribute('data-testid') ?? document.activeElement?.className ?? 'body');
const LINE_BREAK = '\n';
const logFile = path.join(profile, 'state', 'input-log.txt');
const logLines = () => (existsSync(logFile) ? readFileSync(logFile, 'utf8').split('\n').filter(Boolean).length : 0);
/** Processes the main LUDYN process started that are PowerShell (the full-screen child). */
const powershellChildren = (pid) => {
  const out = execFileSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', `Get-CimInstance Win32_Process -Filter "ParentProcessId=${pid} AND Name='powershell.exe'" | ForEach-Object { $_.ProcessId }`], { encoding: 'utf8', windowsHide: true });
  return out.split(/\s+/).filter(Boolean).map(Number);
};
const alive = (pid) => {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
};

let exitCode = 0;
try {
  await launch();
  await app.evaluate(({ dialog }, chosen) => {
    dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [chosen] });
  }, projectDir);
  await $('add-project').click();
  // Since the first run without setup (2026-12-05) a new project seats one member by itself; this check is about two
  // members of its own, so that one leaves first.
  await $('workspace').waitFor();
  const project = (await api('GET', '/projects')).items[0];
  const seatedByItself = await until(async () => (await api('GET', `/projects/${project.id}/members`)).items ?? [], (list) => list.length > 0, 'the member seated by itself', 10_000);
  for (const member of seatedByItself) await api('DELETE', `/members/${member.id}`);
  const first = await api('POST', `/projects/${project.id}/members`, { roleId: 'engineer', cli: 'claude-code', name: '燈籠' });
  const second = await api('POST', `/projects/${project.id}/members`, { roleId: 'artist', cli: 'claude-code', name: '紙鶴' });
  // b: the member whose pane is on screen (the keyboard waits in its message box); a: the other one, who works, crashes,
  // starts again and then needs you.
  await page.locator('[data-testid="pane"]').first().waitFor({ timeout: 20_000 });
  const onScreen = await page.locator('[data-testid="pane"]').first().getAttribute('data-member');
  const [a, b] = onScreen === first.id ? [second, first] : [first, second];
  const running = (member) => async () => (await api('GET', `/members/${member.id}`)).session?.state === 'running';
  for (const member of [a, b]) {
    if (!(await running(member)())) await api('POST', `/members/${member.id}/sessions`, { mode: 'fresh' }).catch(() => undefined);
    await until(running(member), Boolean, `${member.name} running`, 20_000);
  }
  const say = (member, text) => api('POST', `/members/${member.id}/messages`, { text });

  // ---- open; the keyboard stays where it was --------------------------------------------------------------------------
  const box = page.locator(`[data-testid="pane"][data-member="${b.id}"] [data-testid="composer-box"]`);
  await page.locator(`[data-testid="pane"][data-member="${b.id}"] .xterm-helper-textarea`).waitFor({ state: 'attached', timeout: 20_000 });
  await sleep(500);
  if ((await box.count()) === 0) await page.locator(`[data-testid="pane"][data-member="${b.id}"] [data-testid="composer-toggle"]`).click();
  await box.click();
  // The full-screen child runs only while the pet is open: none before.
  const childrenBefore = powershellChildren(await app.evaluate(() => process.pid)).length;
  assert.equal(childrenBefore, 0, 'no full-screen child while the pet is closed');
  await $('open-desk-pet').click();
  const pet = await petPage();
  await pet.locator('[data-testid="office-tag"]').nth(1).waitFor({ timeout: 15_000 });
  await box.click();
  const before = { windows: await windowsNow(), active: await activeIs() };
  assert.equal(await $('open-desk-pet').getAttribute('aria-pressed'), 'true');
  assert.equal(before.windows.petFocused, false);
  passed(`before it opened there was no full-screen child; the pet opened from 桌寵 with both members; the keyboard is in the main window (${before.windows.focused}, ${before.active}), the pet window is not focused`);

  // ---- working within 3 s ----------------------------------------------------------------------------------
  const sent = Date.now();
  await say(a, 'work 3');
  await pet.locator(`[data-testid="office-tag"][data-member="${a.id}"][data-situation="working"]`).waitFor({ timeout: 3000 });
  const tookMs = Date.now() - sent;
  passed(`${a.name} started working; the character changed in ${tookMs} ms (limit 3000)`);

  // No state change takes the keyboard or brings the main window forward ------------------------------------
  const unchanged = async (what) => {
    const now = { windows: await windowsNow(), active: await activeIs() };
    assert.equal(now.windows.focused, before.windows.focused, `${what}: the focused window changed to ${now.windows.focused}`);
    assert.equal(now.active, before.active, `${what}: the keyboard moved to ${now.active}`);
    assert.equal(now.windows.petFocused, false, `${what}: the pet took the focus`);
    return now;
  };
  await unchanged('working');
  await pet.locator(`[data-testid="office-tag"][data-member="${a.id}"][data-situation="finished"]`).waitFor({ timeout: 10_000 });
  await unchanged('finished');
  await say(b, 'ask');
  await pet.locator(`[data-testid="office-tag"][data-member="${b.id}"][data-situation="asking"]`).waitFor({ timeout: 10_000 });
  await unchanged('asking');
  await say(a, 'crash');
  await pet.locator(`[data-testid="office-tag"][data-member="${a.id}"][data-situation="crashed"]`).waitFor({ timeout: 10_000 });
  await unchanged('crashed');
  // The main window minimised: a change on the pet does not bring it back.
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().find((one) => !one.webContents.getURL().includes('pet.html')).minimize());
  await until(windowsNow, (now) => now.mainMinimised === true, 'the main window minimised');
  await api('POST', `/members/${a.id}/sessions`, { mode: 'fresh' });
  await pet.locator(`[data-testid="office-tag"][data-member="${a.id}"][data-situation="fresh"]`).waitFor({ timeout: 20_000 });
  await sleep(500);
  const whileMinimised = await windowsNow();
  assert.equal(whileMinimised.mainMinimised, true, 'the main window stayed minimised');
  assert.notEqual(whileMinimised.focused, 'pet');
  passed(`working, finished, asking, crashed: the keyboard stayed in ${b.name}'s message box, the main window stayed the focused one, the pet never took the focus; with the main window minimised, ${a.name} starting again did not bring it back`);

  // ---- needs you is plain to see; a click goes there; nothing reaches a terminal ---------------------------------
  await say(a, 'ask');
  await pet.locator(`[data-testid="office-tag"][data-member="${a.id}"][data-situation="asking"]`).waitFor({ timeout: 10_000 });
  const asking = pet.locator(`[data-testid="office-tag"][data-member="${a.id}"]`);
  assert.equal(await asking.getAttribute('data-need'), 'true');
  const outline = await asking.evaluate((element) => getComputedStyle(element).borderTopColor);
  // The sign over the head is drawn in the scene: asked through the scene's own probe.
  const bubble = await pet.evaluate((id) => window.ludynOffice.probe().seated.find((one) => one.id === id)?.sign ?? 'none', a.id);
  assert.equal(bubble, 'ask', 'the gold "!" shows over the head');
  if (options.shots) await pet.screenshot({ path: path.join(shotsDir, 'smoke-needs-you.png') });
  const box2 = await asking.boundingBox();
  await pet.mouse.move(box2.x + box2.width / 2, box2.y + box2.height / 2);
  await pet.locator('[data-testid="pet-tip"]').waitFor();
  assert.equal(await pet.locator('[data-testid="pet-tip"]').innerText(), `${a.name}：停在提問上`);
  const linesBefore = logLines();
  // Around the pet without going anywhere: the name's corner, the top right corner where the buttons show.
  await pet.mouse.move(box2.x + 4, box2.y + 4);
  await pet.locator('[data-testid="pet"]').hover({ position: { x: 20, y: 20 } });
  await pet.mouse.click(box2.x + box2.width / 2, box2.y + box2.height / 2);
  const went = await until(windowsNow, (now) => now.focused === 'main' && now.mainMinimised === false, 'the main window in front after the click', 10_000);
  const inA = await until(() => page.evaluate((id) => document.activeElement?.closest('[data-testid="pane"]')?.getAttribute('data-member') === id, a.id), Boolean, 'the keyboard in the pane of the member clicked', 10_000).catch(() => false);
  await sleep(500);
  const linesAfter = logLines();
  assert.ok(inA, 'the keyboard is in the pane of the member clicked');
  const newLines = (existsSync(logFile) ? readFileSync(logFile, 'utf8').split(LINE_BREAK).filter(Boolean) : []).slice(linesBefore);
  // The terminal that gets the keyboard reports "focus in" (ESC [ I) to a CLI that asked for it, as when the user goes
  // there any other way (the roll call, a notification); that is the terminal's report, not a key. Anything else fails.
  const keys = newLines.filter((line) => !line.includes(' window:focus-report '));
  const reports = newLines.length - keys.length;
  assert.deepEqual(keys, [], `nothing but focus reports was written to a terminal; new input-log lines: ${newLines.join(' | ')}`);
  passed(`${a.name} needs you: the "!" over the head, the name's ring ${outline}; the tip reads ${a.name}：停在提問上; a click brought the minimised main window back (${went.focused}) with the keyboard in ${a.name}'s pane; the input log got no key, only ${reports} focus report(s) from the terminal that got the keyboard`);

  // ---- the light, and opening again --------------------------------------------------------------------------------------
  await pet.locator('[data-testid="pet"]').hover();
  await pet.locator('[data-testid="pet-shrink"]').click();
  await pet.locator('[data-testid="pet-light"]').waitFor();
  const asLight = await until(windowsNow, (now) => now.petBounds?.width === 44, 'the pet as a light');
  assert.equal(await pet.locator('[data-testid="pet-light"]').getAttribute('data-colour'), 'vermilion', 'someone asks: vermilion');
  // The window is 44×44 with the light's margin; the light itself is 28 px.
  const lightBox = await pet.locator('[data-testid="pet-light"]').evaluate((element) => { const box = element.getBoundingClientRect(); return { width: box.width, height: box.height }; });
  assert.deepEqual(lightBox, { width: 28, height: 28 }, 'the light itself is 28 × 28');
  if (options.shots) await pet.screenshot({ path: path.join(shotsDir, 'smoke-light.png') });
  await pet.locator('[data-testid="pet-light"]').click();
  await pet.locator('[data-testid="pet-office"] canvas').waitFor();
  const opened = await until(windowsNow, (now) => now.petBounds?.width > 44, 'the pet open again');
  passed(`縮成燈: the light itself ${lightBox.width}×${lightBox.height} px in a 44×44 window (its margin), vermilion while B asks (bounds ${JSON.stringify(asLight.petBounds)}); a click opens it again (${opened.petBounds.width}×${opened.petBounds.height})`);

  // ---- full screen hides it, it comes back ------------------------------------------------------------
  await page.evaluate(() => window.ludynShell.testDeskPetFullscreen(true));
  await until(windowsNow, (now) => now.petVisible === false, 'the pet hidden');
  await page.evaluate(() => window.ludynShell.testDeskPetFullscreen(false));
  const back = await until(windowsNow, (now) => now.petVisible === true, 'the pet back');
  assert.notEqual(back.focused, 'pet');
  passed('through the test tools: "full screen" hides the pet; afterwards it shows again without taking the focus');

  // ---- dragged elsewhere, LUDYN restarted, same place ------------------------------------------------------------
  const office = await pet.locator('[data-testid="pet-office"]').boundingBox();
  const grip = { x: office.x + 10, y: office.y + office.height - 70 };
  const start = (await windowsNow()).petBounds;
  await pet.mouse.move(grip.x + 20, grip.y + 4);
  await pet.mouse.down();
  for (let index = 1; index <= 10; index++) await pet.mouse.move(grip.x + 20 - index * 12, grip.y + 4 - index * 8);
  await pet.mouse.up();
  const moved = await until(windowsNow, (now) => now.petBounds && (now.petBounds.x !== start.x || now.petBounds.y !== start.y), 'the pet moved');
  await sleep(800);
  const placed = (await windowsNow()).petBounds;
  const mainPid = await app.evaluate(() => process.pid);
  const children = powershellChildren(mainPid);
  assert.equal(children.length, 1, `one full-screen child while the pet is open (found ${children.length})`);
  passed(`dragged by the office itself from (${start.x}, ${start.y}) to (${placed.x}, ${placed.y}); one PowerShell child (the full-screen watch) is running`);

  // Next time it opens by itself: the setting 開啟 LUDYN 時一起開桌寵.
  await api('PATCH', '/settings?scope=global', { values: { 'deskPet.openAtStart': true } });
  await app.close();
  await sleep(1500);
  assert.equal(alive(children[0]), false, 'the full-screen child ended with LUDYN');
  assert.equal(alive(mainPid), false, 'LUDYN ended');
  passed('closing LUDYN ended the pet window and its full-screen child (only that child, by its process id)');

  await launch();
  const again = await petPage();
  // After the restart nobody is running: away from desk, so the desks are empty; the office is there.
  await again.locator('[data-testid="pet-office"] canvas').waitFor({ timeout: 15_000 });
  const reopened = await until(windowsNow, (now) => now.petBounds !== null, 'the pet window');
  const allWindows = await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().map((one) => ({ url: one.webContents.getURL().slice(-60), bounds: one.getBounds() })));
  assert.equal(reopened.petBounds.x, placed.x, `windows: ${JSON.stringify(allWindows)}; saved: ${JSON.stringify((await api('GET', '/workspace')).deskPet)}`);
  assert.equal(reopened.petBounds.width, placed.width);
  assert.ok(Math.abs(reopened.petBounds.y + reopened.petBounds.height - (placed.y + placed.height)) <= 1, 'the same bottom edge');
  passed(`after restarting (with 開啟 LUDYN 時一起開桌寵 on, so it opened by itself), the pet opens at (${reopened.petBounds.x}, ${reopened.petBounds.y}), ${reopened.petBounds.width} wide, bottom edge where it was`);

  // ---- two projects: the pet shows the office of the project in front in the main window -------------------------
  const secondDir = path.join(workDir, 'paper-cranes');
  mkdirSync(secondDir, { recursive: true });
  spawnSync('git', ['init', '-q', '-b', 'main'], { cwd: secondDir });
  const otherProject = await api('POST', '/projects', { folderPath: secondDir });
  if (!otherProject.isOpen) await api('PATCH', `/projects/${otherProject.id}`, { isOpen: true });
  await api('POST', `/projects/${otherProject.id}/members`, { roleId: 'tester', cli: 'claude-code', name: '紙飛機' });
  const projectsNow = (await api('GET', '/projects')).items;
  const shownNow = () => again.evaluate(() => ({ project: document.querySelector('[data-testid="pet"]')?.getAttribute('data-project') ?? '', plate: document.querySelector('[data-testid="pet-project"]')?.textContent ?? '', names: document.querySelectorAll('[data-testid="office-board-members"] .office-board__dots .office-board__dot').length }));
  // This step failed once without a trace: on a failure, everything that decides which office the pet shows is
  // written down before the error goes on.
  let firstShown;
  let secondShown;
  try {
    firstShown = await until(shownNow, (now) => now.project === project.id && now.names === 2, 'the first project in front, its office on the pet', 20_000);
    assert.equal(firstShown.plate, projectsNow.find((one) => one.id === project.id)?.name);
    // Two projects at 1300: both in the menu, and no step since the usage rings take less room.
    assert.equal((await openProjectsNow(page)).length, 2, 'two projects at 1300: both in the menu');
    assert.equal(await page.locator('[data-testid="masthead"]').getAttribute('data-step'), '0', 'two projects at 1300: step 0');
    await toProject(page, projectsNow.find((one) => one.id === otherProject.id)?.name);
    secondShown = await until(shownNow, (now) => now.project === otherProject.id && now.names === 1, 'the second project in front, its office on the pet', 20_000);
    assert.equal(secondShown.plate, projectsNow.find((one) => one.id === otherProject.id)?.name);
  } catch (error) {
    const grab = (read) => read().catch((reason) => `(could not read: ${reason?.message ?? reason})`);
    const state = {
      error: String(error?.stack ?? error),
      firstShown: firstShown ?? null,
      petNow: await grab(shownNow),
      petPage: await grab(() => again.evaluate(() => ({
        project: document.querySelector('[data-testid="pet"]')?.getAttribute('data-project') ?? null,
        plate: document.querySelector('[data-testid="pet-project"]')?.textContent ?? null,
        sceneMounted: document.querySelector('[data-testid="pet-office"] canvas') !== null,
        tags: [...document.querySelectorAll('[data-testid="office-tag"]')].map((tag) => ({ member: tag.dataset.member ?? null, situation: tag.dataset.situation ?? null, shown: tag.style.display !== 'none', text: tag.textContent })),
        membersBoard: document.querySelector('[data-testid="office-board-members"]')?.textContent ?? null,
        probe: window.ludynOffice ? window.ludynOffice.probe() : null,
      }))),
      mainTabs: await grab(() => openProjectsNow(page)),
      projects: await grab(async () => (await api('GET', '/projects')).items.map((one) => ({ id: one.id, name: one.name, isOpen: one.isOpen }))),
      members: await grab(async () => Object.fromEntries(await Promise.all([project.id, otherProject.id].map(async (id) => [id, ((await api('GET', `/projects/${id}/members`)).items ?? []).map((one) => ({ id: one.id, name: one.name, running: one.now?.running ?? null, session: one.session ? one.session.state : null }))])))),
      workspace: await grab(async () => { const w = await api('GET', '/workspace'); return { activeProjectId: w.activeProjectId ?? null, deskPet: w.deskPet ?? null }; }),
      windows: await grab(windowsNow),
    };
    const out = path.join(shotsDir, 'step10-failure.json');
    writeFileSync(out, JSON.stringify(state, null, 2));
    await again.screenshot({ path: path.join(shotsDir, 'step10-failure-pet.png') }).catch(() => undefined);
    await page.screenshot({ path: path.join(shotsDir, 'step10-failure-main.png') }).catch(() => undefined);
    console.error(`step 10 failed; its state is in ${out} (with step10-failure-pet.png and step10-failure-main.png)`);
    throw error;
  }
  if (options.shots) await again.screenshot({ path: path.join(shotsDir, 'smoke-front-project.png') });
  passed(`two projects: the pet shows the office of the project in front (${firstShown.plate}, 2 on its members board), and follows when the main window brings ${secondShown.plate} to the front (1)`);

  // ---- closing it --------------------------------------------------------------------------------------------------------
  await again.locator('[data-testid="pet"]').hover();
  await again.locator('[data-testid="pet-close"]').click();
  await until(() => app.windows().filter((one) => one.url().includes('pet.html')).length, (count) => count === 0, 'the pet closed');
  await until(() => $('open-desk-pet').getAttribute('aria-pressed'), (pressed) => pressed === 'false', 'the button says closed');
  await sleep(1500);
  assert.equal(powershellChildren(await app.evaluate(() => process.pid)).length, 0, 'no full-screen child once the pet is closed');
  passed('關閉: the pet window closed, 桌寵 is no longer pressed, and its full-screen child is gone');
} catch (error) {
  exitCode = 1;
  console.error(error);
  // A failure with the cause unknown: whether the pet's page answers at all, and what it shows.
  const petNow = app?.windows().find((one) => one.url().includes('pet.html'));
  if (petNow) {
    const asked = Date.now();
    const late = sleep(5000).then(() => '(no answer from the pet page in 5 s)');
    const state = await Promise.race([late, petNow.evaluate(() => ({ hidden: document.hidden, tags: [...document.querySelectorAll('[data-testid="office-tag"]')].map((tag) => ({ ...tag.dataset, display: tag.style.display, visibility: tag.style.visibility })), board: document.querySelector('[data-testid="office-board-members"]')?.textContent ?? null, probe: window.ludynOffice?.probe() ?? null }))]).catch((reason) => String(reason));
    console.error(`the pet page after the failure (answered in ${Date.now() - asked} ms): ${JSON.stringify(state)}`);
    console.error(`members: ${JSON.stringify(await api('GET', '/projects').then(async ({ items }) => (await Promise.all(items.map((one) => api('GET', `/projects/${one.id}/members`)))).flatMap((list) => list.items.map((one) => ({ id: one.id, now: one.now })))).catch(String))}`);
  }
  await page?.screenshot({ path: path.join(shotsDir, 'failure-main.png') }).catch(() => undefined);
} finally {
  await app?.close().catch(() => undefined);
}
console.log(exitCode === 0 ? `\n${step} checks passed.` : `\n${step} checks passed before the failure.\nFAILED`);
process.exit(exitCode);
