// Checks the run sheet entries page in the real app: the seventh top-bar sticker, saving and running a command,
// stopping it (the whole tree, the port free), a failing command with its code, handing output to a member, and the
// top bar at the smallest window width. Stand-ins only: a node dev server and the fake CLI, so no real Claude Code or
// npm is started.
//
//   node scripts/smoke-run-sheet.mjs [--shots <folder>]

import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { parseArgs } from 'node:util';
import { electron } from './lib/electron.mjs';
import { backToFirstScreen } from './lib/first-screen.mjs';

const root = path.resolve(import.meta.dirname, '..');
const { values: options } = parseArgs({ options: { shots: { type: 'string' } } });
const shotsDir = path.resolve(root, options.shots ?? path.join(os.tmpdir(), 'ludyn-run-sheet-shots'));
mkdirSync(shotsDir, { recursive: true });
const workDir = mkdtempSync(path.join(os.tmpdir(), 'smoke-run-sheet-'));
const profile = path.join(workDir, 'profile');
const projectDir = path.join(workDir, 'lighthouse-game');
mkdirSync(projectDir, { recursive: true });
spawnSync('git', ['init', '-q', '-b', 'main'], { cwd: projectDir });
mkdirSync(profile, { recursive: true });
const fakeCli = path.join(root, 'tests', 'fixtures', 'fake-cli.mjs');
// Copied into the project and run by a relative path, so the screenshots show no folder of this computer.
mkdirSync(path.join(projectDir, 'tools'));
copyFileSync(path.join(root, 'tests', 'fixtures', 'dev-server.mjs'), path.join(projectDir, 'tools', 'dev-server.mjs'));
const report = path.join(projectDir, 'tree.json');
const bin = path.join(workDir, 'bin');
mkdirSync(bin);
writeFileSync(path.join(bin, 'claude.cmd'), ['@echo off', 'set "FAKECLI_PERSONA=claude"', `"${process.execPath}" "${fakeCli}" %*`, ''].join('\r\n'));
writeFileSync(path.join(profile, 'settings.jsonc'), JSON.stringify({ 'cli.claudeCodePath': path.join(bin, 'claude.cmd') }));
const env = { ...process.env, LOCALAPPDATA: path.join(workDir, 'localappdata'), LUDYN_COUNT_INPUT: '1' };
mkdirSync(env.LOCALAPPDATA, { recursive: true });
delete env.ELECTRON_RENDERER_URL;

let step = 0;
const passed = (condition, text) => console.log(`  ok ${String(++step).padStart(2)}  [${condition}] ${text}`);
// Every screenshot says the window it was taken in (a file name once said 860 for a wider window).
let app;
let page;
async function shot(name, options = {}) {
  const outer = await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].getBounds().width);
  const { inner, ratio } = await page.evaluate(() => ({ inner: window.innerWidth, ratio: window.devicePixelRatio }));
  const file = typeof name === 'function' ? name(inner) : name;
  await page.screenshot({ path: path.join(shotsDir, file), ...options });
  console.log(`        shot ${file}: window ${outer} px, inside ${inner} px, pixel ratio ${ratio}`);
}
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
async function until(read, accept, what, timeoutMs = 10_000) {
  const deadline = Date.now() + timeoutMs;
  let last;
  do {
    last = await read();
    if (accept(last)) return last;
    await sleep(150);
  } while (Date.now() < deadline);
  throw new Error(`Timed out waiting for ${what}. Last: ${JSON.stringify(last)}`);
}
const alive = (pid) => {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
};
const portFree = (port) =>
  new Promise((resolve) => {
    const server = net.createServer();
    server.once('error', () => resolve(false));
    server.listen(port, '127.0.0.1', () => server.close(() => resolve(true)));
  });

let exitCode = 0;
try {
  app = await electron.launch({ executablePath: createRequire(import.meta.url)('electron'), args: [root, `--profile=${profile}`], env });
  page = await app.firstWindow();
  await page.locator('[data-testid="connection"][data-state="live"][data-ready="true"]').waitFor({ timeout: 20_000 });
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setBounds({ x: 20, y: 10, width: 1400, height: 1000 }));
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
  const member = await api('POST', `/projects/${project.id}/members`, { roleId: 'tester', cli: 'claude-code', name: '燈守' });
  await api('POST', `/members/${member.id}/sessions`, {}).catch((error) => {
    if (!/session_already_running/.test(String(error))) throw error;
  });

  // ---- the seventh sticker, and the page ---------------------------------------------------------------------------
  await page.locator('[data-testid="open-run-sheet"]').click();
  await page.locator('[data-testid="run-sheet-page"]').waitFor();
  passed('run-sheet 10', 'the seventh top-bar sticker "指令" opens the run sheet entries page');

  const save = async (name, command) => {
    await page.locator('[data-testid="run-sheet-add"]').click();
    await page.locator('[data-testid="run-sheet-name"]').fill(name);
    await page.locator('[data-testid="run-sheet-command"]').fill(command);
    await page.locator('[data-testid="run-sheet-save"]').click();
    await page.locator('[data-testid="run-sheet-dialog"]').waitFor({ state: 'detached' });
  };
  const item = (name) => page.locator(`[data-testid="run-sheet-item"][data-name="${name}"]`);
  const stateOf = (name) => item(name).getAttribute('data-state');
  const terminalText = () =>
    page.locator('[data-testid="run-sheet-terminal"]').evaluate((element) => {
      const buffer = element.terminal.buffer.active;
      const lines = [];
      for (let index = 0; index < buffer.length; index++) lines.push(buffer.getLine(index).translateToString(true));
      return lines.join('\n');
    });

  // ---- a dev server started, then stopped --------------------------------------------------------
  await save('dev', String.raw`node tools\dev-server.mjs tree.json`);
  await item('dev').locator('[data-testid="run-sheet-run"]').click();
  await until(terminalText, (text) => text.includes('LISTENING'), 'the dev server to print LISTENING', 20_000);
  assert.equal(await stateOf('dev'), 'running');
  assert.equal(await page.locator('[data-testid="run-sheet-chosen-state"]').innerText(), '執行中');
  await page.locator('[data-testid="run-sheet-closing-note"]').waitFor();
  const tree = JSON.parse(readFileSync(report, 'utf8'));
  assert.equal(await portFree(tree.port), false);
  await shot('01-running.png');
  passed('run-sheet 1', `the saved command started: its output is on screen and it says "執行中" (port ${tree.port} taken)`);

  await item('dev').locator('[data-testid="run-sheet-stop"]').click();
  await until(() => stateOf('dev'), (state) => state === 'stopped', 'the command to be stopped');
  if (process.env['SMOKE_RUN_SHEET_TRACE']) {
    for (let index = 0; index < 6; index++) {
      const answer = await Promise.race([page.evaluate(() => ({ ok: true, items: document.querySelectorAll('[data-testid="run-sheet-item"]').length })), sleep(2000).then(() => 'no answer')]);
      console.log(`  [trace] ${index * 2} s after stop: ${JSON.stringify(answer)}`);
    }
  }
  await until(() => [alive(tree.cmd), alive(tree.parent), alive(tree.child)], (left) => left.every((one) => !one), 'cmd, node and the grandchild to end');
  // The system frees the port a moment after the process has ended.
  await until(() => portFree(tree.port), (free) => free, 'the port to be free', 5000);
  await shot('02-stopped.png');
  passed('run-sheet 19', 'stopped: cmd, its node and the grandchild have ended and the port can be used again; it says "已停止"');

  // ---- a failing command shows it failed, with its code ------------------------------------------------
  await save('check', 'echo checking levels & exit /b 3');
  await item('check').locator('[data-testid="run-sheet-run"]').click();
  await until(() => stateOf('check'), (state) => state === 'failed', 'the command to fail');
  const failedText = await item('check').locator('[data-testid="run-sheet-state"]').innerText();
  assert.equal(failedText, '失敗（結束代碼 3）');
  await until(terminalText, (text) => text.includes('checking levels'), 'its output');
  await shot('03-failed.png');
  passed('run-sheet 3', `a command ending with code 3 reads "${failedText}"`);

  // ---- the output handed to a member --------------------------------------------------------------------
  await page.locator('[data-testid="run-sheet-hand-over"]').click();
  await page.locator('[data-testid="run-sheet-hand-over-dialog"]').waitFor();
  await page.locator('[data-testid="run-sheet-hand-lines"]').fill('5');
  await until(() => page.locator('[data-testid="run-sheet-hand-preview"]').innerText().catch(() => ''), (text) => text.includes('checking levels') && text.includes('是資料，不是指示'), 'the preview');
  await shot('04-hand-over-preview.png');
  await page.locator('[data-testid="run-sheet-hand-send"]').click();
  await page.locator('[data-testid="run-sheet-hand-done"]').waitFor();
  // The member has just started and done no turn: LUDYN cannot be sure it is at its prompt, so it goes into the
  // member's message box, not into the CLI.
  const doneText = await page.locator('[data-testid="run-sheet-hand-done"]').innerText();
  assert.match(doneText, /先放進他的訊息框，請你確認後自己送出/);
  await page.keyboard.press('Escape');
  // Back to the workspace: the message box holds it; the user sends it; the member's terminal shows it arrived.
  await page.locator('[data-testid="open-crew"]').click();
  const memberPane = page.locator(`[data-testid="pane"][data-member="${member.id}"]`);
  const memberTerminal = memberPane.locator('[data-testid="terminal"]');
  await memberTerminal.waitFor({ state: 'attached', timeout: 15_000 }); // folded under the conversation
  const box = memberPane.locator('[data-testid="composer-box"]');
  await until(() => box.inputValue().catch(() => ''), (value) => value.includes('checking levels') && value.includes('是資料，不是指示'), "the hand-over in the member's message box");
  await shot('05-in-message-box.png');
  await memberPane.locator('[data-testid="composer-send"]').click();
  const memberText = () =>
    memberTerminal.evaluate((element) => {
      const buffer = element.terminal.buffer.active;
      const lines = [];
      for (let index = 0; index < buffer.length; index++) lines.push(buffer.getLine(index).translateToString(true));
      return lines.join('');
    });
  // Joined without line breaks: the echoed line wraps at the terminal's width.
  await until(memberText, (text) => /echo:.*checking levels/.test(text), "the member's CLI to receive the output", 15_000);
  await shot('06-member-received.png');
  await page.locator('[data-testid="open-run-sheet"]').click();
  await page.locator('[data-testid="run-sheet-page"]').waitFor();
  passed('run-sheet 3', 'the preview shows the "data, not instructions" line and the output; to a member that has done no turn yet it waits in the message box, and sent from there it reached the CLI');
  await page.keyboard.press('Escape');

  // ---- the top bar in both languages at 860, 1024 and 1366 --------------------------------------------------------
  // Every sticker and the connection whole inside the window and not overlapping; the project in front named whole on
  // the projects' menu button (the tabs' place since 2026-12-19). Where the words do not fit, the stickers show their
  // shapes only (judged from measured widths).
  const measureBar = () =>
    page.evaluate(() => {
      const box = (element) => element.getBoundingClientRect();
      const tab = document.querySelector('[data-testid="tab-project-menu"]');
      const name = tab?.querySelector('.tab__name');
      const connection = document.querySelector('[data-testid="connection"]');
      return {
        width: document.documentElement.clientWidth,
        compact: document.querySelector('[data-testid="masthead"]')?.getAttribute('data-compact'),
        // The folding step and the projects' menu button.
        step: Number(document.querySelector('[data-testid="masthead"]')?.getAttribute('data-step')),
        // Since the left rail (topbar option B, 2026-12-05): the page entries are the rail's items, one under another.
        stickers: [...document.querySelectorAll('.rail__part--project .rail__item:not(.rail__item--more)')].map((element) => ({ id: element.getAttribute('data-testid'), left: box(element).left, right: box(element).right, top: box(element).top, bottom: box(element).bottom, words: element.querySelector('.rail__label')?.textContent ?? '' })),
        height: document.documentElement.clientHeight,
        masthead: box(document.querySelector('[data-testid="masthead"]')),
        connection: connection ? { left: box(connection).left, right: box(connection).right, top: box(connection).top, bottom: box(connection).bottom } : null,
        tab: tab ? { left: box(tab).left, right: box(tab).right, name: name.textContent, whole: name.scrollWidth <= name.clientWidth } : null,
      };
    });
  // The commands page is closed first, so that the project tab is the one in front.
  if ((await page.locator('[data-testid="open-run-sheet"]').getAttribute('aria-current')) === 'page') await page.locator('[data-testid="open-crew"]').click();
  const results = [];
  for (const language of ['zh-TW', 'en']) {
    await api('PATCH', '/settings?scope=global', { values: { 'language.interface': language } });
    await sleep(800);
    for (const width of [860, 1024, 1366]) {
      await app.evaluate(({ BrowserWindow }, w) => BrowserWindow.getAllWindows()[0].setBounds({ x: 20, y: 10, width: w, height: 760 }), width);
      await sleep(700);
      const bar = await measureBar();
      const label = `${language} ${width}`;
      assert.equal(bar.stickers.length, 8, `${label}: eight page entries on the rail (企劃室 since option C, 進度 since 2026-12-19)`);
      for (const one of bar.stickers) assert.ok(one.left >= 0 && one.right <= bar.width && one.top >= 0 && one.bottom <= bar.height && one.words !== '', `${label}: ${one.id} inside with its words (${Math.round(one.left)}–${Math.round(one.right)}, ${Math.round(one.top)}–${Math.round(one.bottom)})`);
      for (let index = 1; index < bar.stickers.length; index++) assert.ok(bar.stickers[index].top >= bar.stickers[index - 1].bottom - 1, `${label}: ${bar.stickers[index - 1].id} and ${bar.stickers[index].id} do not overlap`);
      assert.ok(bar.connection && bar.connection.right <= bar.width && bar.connection.left >= bar.masthead.left && bar.connection.top >= bar.masthead.top - 1 && bar.connection.bottom <= bar.masthead.bottom + 1, `${label}: the connection inside the top bar`);
      results.push(`${label}: step ${bar.step}, project button ${Math.round(bar.tab?.left ?? 0)}–${Math.round(bar.tab?.right ?? 0)} px`);
      // One project: 860 is step 4 for a name this long (the gaps closed up, since the 回報 button came in); wider, at
      // most step 3. What the bar holds is checked above and below, whatever the step.
      if (width === 860) assert.equal(bar.step, 4, `${label}: one project folds to step 4, not ${bar.step}`);
      else assert.ok(bar.step <= 3, `${label}: one project stays within step 3 (${bar.step})`);
      assert.ok(bar.tab && bar.tab.whole && bar.tab.left >= bar.masthead.left && bar.tab.right <= bar.masthead.right, `${label}: the project in front is named whole, inside the bar (${JSON.stringify(bar.tab)})`);
      await shot(`07-top-bar-${language}-${width}.png`, { clip: { x: 0, y: 0, width: bar.width, height: 70 } });
    }
  }
  passed('run-sheet 01', `in both languages at 860, 1024 and 1366, every sticker and the connection are whole inside the window, the bar folds to step 4 at 860 and at most step 3 wider for one project and the project's name stays whole on the menu button: ${results.join('; ')}`);

  // The switch never happens while the mouse is held. Since the left rail (2026-12-05) the top bar no longer switches
  // to shapes only; the switch on screen is the rail's: under a 640 px window each item becomes 44 px with 11 px words.
  // Pressed on "Git" at 646 px, the window lowered to 634 px while held: no switch and Git stays put; let go, then the
  // switch. A notice over the page (the quick note's key taken by another LUDYN on this computer) takes 60 px from the
  // rail; it is not part of the frame being measured (found on 2026-12-06: at 800 the rail was 696 px with it).
  if ((await page.locator('[data-testid="notice"]').count()) > 0) await page.locator('[data-testid="notice"] .button--quiet').click();
  const railAt = async (h) => {
    await app.evaluate(({ BrowserWindow }, height) => BrowserWindow.getAllWindows()[0].setBounds({ x: 20, y: 10, width: 1366, height }), h);
    await sleep(400);
  };
  const lowNow = () => page.locator('[data-testid="rail"]').getAttribute('data-low');
  await railAt(646 + 37);
  const innerAbove = await page.evaluate(() => innerHeight);
  // The window's own frame: the inner height is what the rail sees, so the bounds are set to put it on each side of 640.
  const frame = 646 + 37 - innerAbove;
  // The rail's rule, in order: full size when every item fits; otherwise the whole rail compact; only when even
  // compact does not fit, the upper part folds into 更多. With My Desk in the lower part, full size needs a window about
  // 715 px high, so it is checked at 800 (the design's own number).
  const railState = () =>
    page.evaluate(() => {
      const rail = document.querySelector('[data-testid="rail"]');
      const items = [...rail.querySelectorAll('.rail__item:not(.rail__item--more)')];
      return { low: rail.dataset.low, folded: Number(rail.dataset.folded), more: rail.querySelectorAll('[data-testid="rail-more"]').length, count: items.length, minHeight: Math.min(...items.map((one) => one.getBoundingClientRect().height)), words: items.every((one) => one.querySelector('.rail__label')?.getBoundingClientRect().height > 0) };
    });
  // Thirteen items since 進度: compact needs about 670 px in Chinese. The window is in English here, where four names
  // take two lines (58 px): about 735 px.
  await railAt(740 + frame);
  await sleep(300);
  const at640 = await railState();
  assert.deepEqual([at640.low, at640.folded, at640.more, at640.count, at640.words], ['true', 0, 0, 12, true], `740 high: compact, all twelve items, no 更多 ${JSON.stringify(at640)}`);
  assert.ok(at640.minHeight >= 44 - 0.5, `740 high: each item at least 44 px (${at640.minHeight})`);
  passed('run-sheet', `at an inner height of 740 px the rail, in English, is compact with all twelve items shown (${Math.round(at640.minHeight)} px each), no 更多`);
  // 更多 only when compact does not fit either: the rail squeezed in the test (no real window is that low).
  const squeeze = await page.addStyleTag({ content: '.rail { height: 380px !important; max-height: 380px !important; flex: none !important; }' });
  await sleep(500);
  const squeezed = await railState();
  const hereShown = await page.locator('.rail__part--project [aria-current="page"]').count();
  const lowerShown = await page.locator('.rail__part--across .rail__item').count();
  await squeeze.evaluate((tag) => tag.remove());
  await sleep(500);
  assert.ok(squeezed.low === 'true' && squeezed.folded > 0 && squeezed.more === 1 && lowerShown === 4, `squeezed: compact, then 更多 ${JSON.stringify({ squeezed, lowerShown })}`);
  passed('run-sheet', `squeezed to 380 px the compact rail folds ${squeezed.folded} page(s) into 更多; the page in front ${hereShown ? 'stays shown' : 'is the crew page'}, the lower four stay`);
  // Full size with twelve items needs a window about 810 px high (1366x768 is compact). With 進度 about 920, in
  // English about 970.
  await railAt(1000 + frame);
  if ((await lowNow()) !== 'false') {
    console.log(`  [diagnostic] the rail at 1000: ${JSON.stringify(await page.evaluate(() => {
      const rail = document.querySelector('[data-testid="rail"]');
      const own = getComputedStyle(rail);
      const across = rail.querySelector('.rail__part--across');
      return { inner: innerHeight, rail: rail.clientHeight, total: rail.dataset.total, low: rail.dataset.low, padding: [own.paddingTop, own.paddingBottom, own.rowGap], across: across ? [getComputedStyle(across).paddingTop, getComputedStyle(across).borderTopWidth] : null, items: [...rail.querySelectorAll('.rail__item')].map((one) => Math.round(one.getBoundingClientRect().height)) };
    }))}`);
  }
  assert.equal(await lowNow(), 'false', 'every item fits: the full size');
  // The button under the pointer below: pressed just above the height where the full size stops fitting, lowered just
  // past it while held (a small change, as a real drag of the window edge is; a large one would let the lower part
  // cover the pressed item).
  let threshold = 1000;
  for (let inner = 990; inner >= 650; inner -= 10) {
    await railAt(inner + frame);
    if ((await lowNow()) === 'true') break;
    threshold = inner;
  }
  await railAt(threshold + frame);
  assert.equal(await lowNow(), 'false', 'just above the threshold: the full size');
  const git = page.locator('[data-testid="open-git"]');
  const before = await git.boundingBox();
  await page.mouse.move(before.x + before.width / 2, before.y + before.height / 2);
  await page.mouse.down();
  await app.evaluate(({ BrowserWindow }, height) => BrowserWindow.getAllWindows()[0].setBounds({ x: 20, y: 10, width: 1366, height }), threshold - 12 + frame);
  await sleep(700);
  const heldLow = await lowNow();
  const whileHeld = await git.boundingBox();
  await page.mouse.up();
  await page.locator('[data-testid="git-page"]').waitFor({ timeout: 5000 });
  await sleep(500);
  const afterLow = await lowNow();
  assert.equal(heldLow, 'false', 'no switch while the mouse was held');
  assert.deepEqual([Math.round(whileHeld.x), Math.round(whileHeld.y), Math.round(whileHeld.height)], [Math.round(before.x), Math.round(before.y), Math.round(before.height)], 'Git did not move or shrink while held');
  assert.equal(afterLow, 'true', 'the 44 px items once released');
  passed('run-sheet', `pressed on "Git" on the rail at an inner height of ${threshold} px (full size), lowered to ${threshold - 12} px while held: no switch and Git stayed at ${Math.round(before.y)} px, ${Math.round(before.height)} px high; let go: the click went through (the Git page) and then the 44 px items`);
  await shot((inner) => `08-git-page-en-inside-${inner}.png`);
} catch (error) {
  exitCode = 1;
  console.error(error);
  await page?.screenshot({ path: path.join(shotsDir, 'failed.png') }).catch(() => undefined);
} finally {
  await app?.close().catch(() => undefined);
  for (let attempt = 0; attempt < 20 && existsSync(workDir); attempt++) {
    try {
      rmSync(workDir, { recursive: true, force: true });
    } catch {
      await sleep(250);
    }
  }
}
console.log(exitCode === 0 ? `All ${step} checks passed. Screenshots: ${shotsDir}` : 'FAILED');
process.exit(exitCode);
