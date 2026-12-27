// The keyboard stays with the member the user chose last in this window, even when core's answers to earlier choices
// come back late and out of order. The window's requests that store a project's focus are held back on purpose (the
// first by 2.5 s, the second by 3.5 s), so that core reports A, then B, after the user has already gone on to C; C is
// also what core had stored before, the case that pulled the keyboard away.
//
//   node scripts/smoke-focus.mjs [--shots <folder>] [--part terminals|box]   (--part: only one of the two cases)
//
// CLIs are stand-ins only, so no real Claude Code is started.

import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import os from 'node:os';
import path from 'node:path';
import { parseArgs } from 'node:util';
import { electron } from './lib/electron.mjs';
import { backToFirstScreen } from './lib/first-screen.mjs';
import { keysIn } from './lib/terminal-keys.mjs';

const root = path.resolve(import.meta.dirname, '..');
const { values: options } = parseArgs({ options: { shots: { type: 'string' }, part: { type: 'string' } } });
const shotsDir = path.resolve(root, options.shots ?? path.join(os.tmpdir(), 'ludyn-focus-shots'));
mkdirSync(shotsDir, { recursive: true });
const workDir = mkdtempSync(path.join(os.tmpdir(), 'focus-'));
const profile = path.join(workDir, 'profile');
const projectDir = path.join(workDir, 'harbor-game');
mkdirSync(projectDir, { recursive: true });
spawnSync('git', ['init', '-q', '-b', 'main'], { cwd: projectDir });
mkdirSync(profile, { recursive: true });
const fakeCli = path.join(root, 'tests', 'fixtures', 'fake-cli.mjs');
const bin = path.join(workDir, 'bin');
mkdirSync(bin);
writeFileSync(path.join(bin, 'claude.cmd'), ['@echo off', 'set "FAKECLI_PERSONA=claude"', `"${process.execPath}" "${fakeCli}" %*`, ''].join('\r\n'));
writeFileSync(path.join(profile, 'settings.jsonc'), JSON.stringify({ 'cli.claudeCodePath': path.join(bin, 'claude.cmd') }));
const env = { ...process.env, LOCALAPPDATA: path.join(workDir, 'localappdata') };
mkdirSync(env.LOCALAPPDATA, { recursive: true });
delete env.ELECTRON_RENDERER_URL;

let step = 0;
const passed = (condition, text) => console.log(`  ok ${String(++step).padStart(2)}  [${condition}] ${text}`);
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

let app;
let page;
let exitCode = 0;
try {
  app = await electron.launch({ executablePath: createRequire(import.meta.url)('electron'), args: [root, `--profile=${profile}`], env });
  page = await app.firstWindow();
  await page.locator('[data-testid="connection"][data-state="live"][data-ready="true"]').waitFor({ timeout: 20_000 });
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setBounds({ x: 20, y: 10, width: 1500, height: 1000 }));
  const access = await page.evaluate(() => window.ludynShell.getApiAccess());
  const api = async (method, route, body) => {
    const response = await fetch(access.baseUrl + route, { method, headers: { Authorization: `Bearer ${access.token}`, ...(body ? { 'Content-Type': 'application/json' } : {}) }, body: body ? JSON.stringify(body) : undefined });
    const text = await response.text();
    if (!response.ok) throw new Error(`${method} ${route} -> ${response.status} ${text}`);
    return text ? JSON.parse(text) : undefined;
  };
  await app.evaluate(({ dialog }, chosen) => {
    dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [chosen] });
  }, projectDir);
  await page.locator('[data-testid="add-project"]').click();
  await backToFirstScreen(page); // LUDYN seats a first member by itself: removed openly
// (scripts/lib/first-screen.mjs)
  const project = (await api('GET', '/projects')).items[0];
  const members = {};
  for (const [name, roleId] of [['A', 'engineer'], ['B', 'designer'], ['C', 'artist']]) {
    members[name] = await api('POST', `/projects/${project.id}/members`, { roleId, cli: 'claude-code', name, start: true });
  }
  const { A: a, B: b, C: c } = members;
  const pane = (member) => page.locator(`[data-testid="pane"][data-member="${member.id}"]`);
  const panesStart = async () => {
  for (const member of [a, b, c]) {
    await pane(member).locator('.xterm-helper-textarea').waitFor({ state: 'attached', timeout: 20_000 });
    await until(() => api('GET', `/members/${member.id}`), (now) => now.now.running, `${member.name} to run`, 20_000);
    await until(() => textOf(member), (text) => text.includes('READY'), `${member.name}'s CLI to be ready`, 20_000);
  }
  };

  const focusedId = () => page.evaluate(() => document.querySelector('[data-testid="pane"][data-focused="true"]')?.getAttribute('data-member'));
  const storedFocus = async () => (await api('GET', `/projects/${project.id}`)).focusedMemberId;
  function textOf(member) {
    return pane(member).locator('[data-testid="terminal"]').evaluate((element) => {
      const buffer = element.terminal.buffer.active;
      const lines = [];
      for (let index = 0; index < buffer.length; index++) lines.push(buffer.getLine(index).translateToString(true));
      return lines.join('\n');
    });
  }
  const nameOf = (id) => Object.values(members).find((member) => member.id === id)?.name ?? String(id);
  /** Holds back the next requests that store this project (the first by `delays[0]` ms, and so on), in the window. */
  const holdBackStores = (delays) =>
    page.evaluate(
      ({ projectId, delays }) => {
        const original = window.__originalFetch ?? window.fetch;
        window.__originalFetch = original;
        const queue = [...delays];
        window.__heldStores = [];
        window.__storesDone = 0;
        window.fetch = async (input, init) => {
          const url = String(input instanceof Request ? input.url : input);
          if ((init?.method ?? 'GET') === 'PATCH' && url.endsWith(`/projects/${projectId}`) && queue.length > 0) {
            const delay = queue.shift();
            window.__heldStores.push({ body: init.body, delay });
            await new Promise((resolve) => setTimeout(resolve, delay));
            try {
              return await original(input, init);
            } finally {
              window.__storesDone++;
            }
          }
          return original(input, init);
        };
      },
      { projectId: project.id, delays },
    );
  const releaseFetch = () => page.evaluate(() => { if (window.__originalFetch) window.fetch = window.__originalFetch; });
  /** Every focus change and key, in order, to show where the keyboard went if a check fails. */
  await page.evaluate(() => {
    const begun = performance.now();
    const log = (window.__keyboardLog = []);
    const paneOf = (element) => element?.closest?.('[data-testid="pane"]')?.querySelector('[data-testid="terminal-title"]')?.textContent ?? String(element?.tagName ?? 'none');
    // Who moved the keyboard: focusin is sent synchronously from the element's focus(), so the stack here names the
    // caller. Shortened to function and file:line, the listener's own frame left out.
    const stackNow = () =>
      (new Error().stack ?? '')
        .split('\n')
        .slice(2, 9)
        .map((line) => line.trim().replace(/^at /, '').replace(/(?:https?|file):\/\/\S*\/([^/\s)?]+)(?:\?[^:)]*)?/, '$1'))
        .join(' < ');
    document.addEventListener('focusin', (event) => log.push(`${Math.round(performance.now() - begun)}ms focus → ${paneOf(event.target)} ${event.target.tagName} [${stackNow()}]`), true);
    document.addEventListener('keydown', (event) => log.push(`${Math.round(performance.now() - begun)}ms key "${event.key}" → ${paneOf(event.target)}`), true);
  });
  const showLog = async () => {
    for (const line of await page.evaluate(() => window.__keyboardLog.splice(0))) console.log('    ' + line);
  };

  // ---- 0. Putting B and C on screen in quick succession while core answers late. ------------------------------------
  console.log('Putting B and C on screen quickly while core answers late');
  const toggleOf = (name) =>
    page.locator('[data-testid="member"]').filter({ has: page.locator('[data-testid="member-name-label"]').filter({ hasText: new RegExp(`^${name}$`) }) }).locator('[data-testid="member-shown"]');
  await toggleOf('C').waitFor();
  await until(() => toggleOf('A').getAttribute('aria-checked'), (value) => value === 'true', 'A to be the one on screen');
  await holdBackStores([1500, 2500]);
  await toggleOf('B').click();
  await toggleOf('C').click();
  const shownNow = () => page.evaluate(() => [...document.querySelectorAll('[data-testid="pane"]')].map((element) => element.querySelector('[data-testid="terminal-title"]')?.textContent));
  try {
    await until(shownNow, (names) => names.join() === 'A,B,C', 'A, B and C on screen', 1000);
    await until(() => page.evaluate(() => window.__storesDone), (done) => done === 2, 'the two held requests to be answered', 15_000);
    await sleep(500);
    assert.equal((await shownNow()).join(), 'A,B,C', 'still A, B and C once core has answered');
    const stored = await api('GET', `/projects/${project.id}`);
    assert.deepEqual(stored.view?.shownMemberIds.map(nameOf).sort(), ['A', 'B', 'C'], 'core stored all three');
    // Putting someone on screen leaves the keyboard where it was: with A, who had it; the late answers must not move it
    // either.
    assert.equal(nameOf(stored.focusedMemberId), 'A', 'core stored the keyboard with A, who had it');
  } catch (error) {
    const stored = await api('GET', `/projects/${project.id}`);
    console.log(`  on screen: ${(await shownNow()).join()}; core: view ${JSON.stringify(stored.view?.shownMemberIds.map(nameOf))}, keyboard ${nameOf(stored.focusedMemberId)}`);
    throw error;
  }
  await releaseFetch();
  passed('focus 4', 'B and C put on screen in quick succession, their stores held 1.5 s and 2.5 s: A, B, C on screen at once and still after core answered; core stored all three and the keyboard still with A (putting members on screen does not move it)');
  if (process.env['SMOKE_FOCUS_TRACE']) {
    for (let index = 0; index < 12; index++) {
      const stored = await api('GET', `/projects/${project.id}`);
      console.log(`  [trace] ${index * 500} ms: on screen ${(await shownNow()).join()}; core view ${JSON.stringify(stored.view?.shownMemberIds.map(nameOf))}; keyboard ${nameOf(stored.focusedMemberId)}`);
      await sleep(500);
    }
  }
  await panesStart();
  // Lifted, all three: a folded terminal gives its keys to the message box.
  for (const member of [a, b, c]) await keysIn(pane(member));

  // ---- 1. Terminals: A, B, C in quick succession, C being what core had stored before. ------------------------------
  const before = { a: await textOf(a), b: await textOf(b) };
  if (options.part !== 'box') {
  console.log('Choosing A, B, C while core answers late and out of order');
  await pane(c).locator('.xterm-helper-textarea').focus();
  await until(storedFocus, (id) => id === c.id, 'core to have C stored');
  await sleep(500);
  await holdBackStores([2500, 3500]);
  await pane(a).locator('.xterm-helper-textarea').focus();
  await pane(b).locator('.xterm-helper-textarea').focus();
  await pane(c).locator('.xterm-helper-textarea').focus();
  // Typed slowly, so that the keys are still coming when the held answers for A and B arrive.
  const line = 'harbor lights on';
  const typingBegun = Date.now();
  for (const character of line) {
    await page.keyboard.type(character);
    await sleep(280);
  }
  await page.keyboard.press('Enter');
  const typedFor = Date.now() - typingBegun;
  await until(() => page.evaluate(() => window.__storesDone), (done) => done === 2, 'the two held requests to be answered', 15_000);
  await sleep(1500);
  const held = await page.evaluate(() => window.__heldStores.length);
  try {
    assert.equal(held, 2, 'both stores were held back');
    // One store in flight per project, the latest choice waiting; so what core keeps is C.
    assert.equal(nameOf(await storedFocus()), 'C', 'core stored the last choice');
    await until(() => textOf(c), (text) => text.includes(`echo:${line}`), `C's terminal to show "echo:${line}"`, 5000);
    assert.equal(nameOf(await focusedId()), 'C', 'C still has the keyboard');
    assert.equal(await textOf(a), before.a, "nothing reached A's terminal");
    assert.equal(await textOf(b), before.b, "nothing reached B's terminal");
  } catch (error) {
    console.log(`  stored focus now: ${nameOf(await storedFocus())}; pane with the keyboard: ${nameOf(await focusedId())}`);
    console.log(`  C's terminal: ${JSON.stringify((await textOf(c)).slice(-200))}`);
    console.log(`  A's terminal: ${JSON.stringify((await textOf(a)).slice(-120))}; B's: ${JSON.stringify((await textOf(b)).slice(-120))}`);
    console.log('  where the keyboard went:');
    await showLog();
    throw error;
  }
  await page.screenshot({ path: path.join(shotsDir, '01-terminals.png') });
  passed('focus 6', `chose A, B, C (C = core's old value), answers for A and B held 2.5 s and 3.5 s: every key typed over ${typedFor} ms went to C, none to A or B, and C kept the keyboard`);
  passed('focus', 'with the stores held back, what core stored in the end is the last choice (C): one store in flight, the latest choice waiting');
  await releaseFetch();
  await page.evaluate(() => window.__keyboardLog.splice(0));
  }
  if (options.part !== 'terminals') {
  // ---- 2. The message box: late answers do not take the keyboard out of it. -----------------------------------------
  console.log('Writing in C\'s message box while late answers come back');
  await until(storedFocus, (id) => id === c.id || id === b.id || id === a.id, 'core to settle');
  // Core has C stored again, as in the first case.
  await pane(a).locator('.xterm-helper-textarea').focus();
  await until(storedFocus, (id) => id === a.id, 'core to have A stored');
  await pane(c).locator('.xterm-helper-textarea').focus();
  await until(storedFocus, (id) => id === c.id, 'core to have C stored again');
  await sleep(500);
  await holdBackStores([2500, 3500]);
  await pane(a).locator('.xterm-helper-textarea').focus();
  await pane(b).locator('.xterm-helper-textarea').focus();
  await pane(c).locator('.xterm-helper-textarea').focus();
  // Side by side there is one message box under the panes, writing to the member with the keyboard.
  const box = page.locator('[data-testid="crew-composer"] [data-testid="composer-box"]');
  await until(() => box.getAttribute('aria-label').catch(() => ''), (label) => label.includes(c.name), "the shared message box to write to C", 3000);
  await box.focus();
  const note = 'check the tide table first';
  for (const character of note) {
    await page.keyboard.type(character);
    await sleep(200);
  }
  await sleep(1500);
  try {
    assert.equal(await page.evaluate(() => document.activeElement?.getAttribute('data-testid')), 'composer-box', 'the message box still has the keyboard');
    assert.equal(await box.inputValue({ timeout: 1000 }), note, 'every key reached the message box');
    assert.equal(nameOf(await focusedId()), 'C', 'C still has the keyboard');
    assert.equal(await textOf(a), before.a, "nothing reached A's terminal");
    assert.equal(await textOf(b), before.b, "nothing reached B's terminal");
  } catch (error) {
    const boxNow = await box.inputValue({ timeout: 1000 }).catch(() => '(no message box: it folded)');
    console.log(`  box: ${JSON.stringify(boxNow)}; pane with the keyboard: ${nameOf(await focusedId())}; focused element: ${await page.evaluate(() => document.activeElement?.className)}`);
    console.log('  where the keyboard went:');
    await showLog();
    throw error;
  }
  await page.screenshot({ path: path.join(shotsDir, '02-message-box.png') });
  passed('focus 6', "writing in C's message box while the held answers for A and B arrive: every key stays in the box, nothing reaches A or B");
  }
} catch (error) {
  exitCode = 1;
  console.error(error);
  await page?.screenshot({ path: path.join(shotsDir, 'failed.png') }).catch(() => undefined);
} finally {
  await app?.close().catch(() => undefined);
}
console.log(exitCode === 0 ? `All ${step} checks passed. Screenshots: ${shotsDir}` : 'FAILED');
process.exit(exitCode);
