// Diagnostic (waiting list, new item: after switching to another project and back, a member's terminal shows fewer
// lines). a1 prints "line 1" … "line N"; the user goes to a member of another project and back. Measured before and
// after: which numbered lines are in the whole buffer (history included) and which are on screen now; and whether the
// output core keeps (what is replayed) holds all of them. Conditions: the same size; a different window size while
// away; more members shown (smaller panes) while away. Nothing is written into any terminal by the measuring.
//   node scripts/diagnostics/replay-lines.mjs [lines]
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import os from 'node:os';
import path from 'node:path';
import { _electron as electron } from 'playwright-core';
import WebSocket from 'ws';

const total = Number(process.argv[2] ?? 120);
const root = path.resolve(import.meta.dirname, '..', '..');
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

async function run(condition) {
  const workDir = mkdtempSync(path.join(os.tmpdir(), 'replay-lines-'));
  const profile = path.join(workDir, 'profile');
  mkdirSync(profile, { recursive: true });
  const fakeCli = path.join(root, 'tests', 'fixtures', 'fake-cli.mjs');
  const bin = path.join(workDir, 'bin');
  mkdirSync(bin);
  writeFileSync(path.join(bin, 'claude.cmd'), ['@echo off', 'set "FAKECLI_PERSONA=claude"', `"${process.execPath}" "${fakeCli}" %*`, ''].join('\r\n'));
  writeFileSync(path.join(profile, 'settings.jsonc'), JSON.stringify({ 'cli.claudeCodePath': path.join(bin, 'claude.cmd') }));
  const env = { ...process.env, LOCALAPPDATA: path.join(workDir, 'localappdata'), LUDYN_LOG_INPUT: '1' };
  mkdirSync(env.LOCALAPPDATA, { recursive: true });
  delete env.ELECTRON_RENDERER_URL;
  const app = await electron.launch({ executablePath: createRequire(import.meta.url)('electron'), args: [root, `--profile=${profile}`], env });
  try {
    const page = await app.firstWindow();
    await page.locator('[data-testid="connection"][data-state="live"][data-ready="true"]').waitFor({ timeout: 20_000 });
    const bounds = (width, height) => app.evaluate(({ BrowserWindow }, size) => BrowserWindow.getAllWindows()[0].setBounds({ x: 20, y: 10, ...size }), { width, height });
    await bounds(1400, 1000);
    const access = await page.evaluate(() => window.ludynShell.getApiAccess());
    const api = async (method, route, body) => (await fetch(access.baseUrl + route, { method, headers: { Authorization: `Bearer ${access.token}`, 'Content-Type': 'application/json' }, body: body ? JSON.stringify(body) : undefined })).json();
    for (const name of ['alpha-game', 'beta-game']) {
      const dir = path.join(workDir, name);
      mkdirSync(dir, { recursive: true });
      spawnSync('git', ['init', '-q', '-b', 'main'], { cwd: dir });
      await app.evaluate(({ dialog }, chosen) => {
        dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [chosen] });
      }, dir);
      await page.locator('[data-testid="tab-projects"]').click();
      await page.locator('[data-testid="add-project"]').click();
      await sleep(800);
    }
    const [alpha, beta] = (await api('GET', '/projects')).items.sort((x, y) => x.name.localeCompare(y.name));
    const a1 = (await api('POST', `/projects/${alpha.id}/members`, { roleId: 'engineer', cli: 'claude-code' })).id;
    const a2 = (await api('POST', `/projects/${alpha.id}/members`, { roleId: 'tester', cli: 'claude-code' })).id;
    const b1 = (await api('POST', `/projects/${beta.id}/members`, { roleId: 'designer', cli: 'claude-code' })).id;
    const goTo = (id) => page.locator(`[data-testid="lineup"] [data-member="${id}"] [data-testid="member-select"]`).click();
    const pane = (id) => page.locator(`[data-testid="pane"][data-member="${id}"]`);
    await goTo(a1);
    await pane(a1).locator('.xterm-helper-textarea').waitFor({ state: 'attached', timeout: 20_000 });
    // The terminal waits in a drawer under the worksheet: lift it, as a user reading the terminal does.
    if (process.env.LIFT !== '0') await pane(a1).locator('[data-testid="terminal-drawer-toggle"]').click();
    await sleep(2500);
    await pane(a1).locator('.xterm-helper-textarea').focus();
    await page.keyboard.type(`lines ${total}`);
    await page.keyboard.press('Enter');
    await sleep(1500);
    const look = () =>
      page.evaluate((id) => {
        const terminal = document.querySelector(`[data-testid="pane"][data-member="${id}"] [data-testid="terminal"]`)?.terminal;
        if (!terminal) return null;
        const buffer = terminal.buffer.active;
        const numbers = (from, to) => {
          const found = [];
          for (let index = from; index < to; index++) {
            const match = /^line (\d+)$/.exec(buffer.getLine(index)?.translateToString(true).trim() ?? '');
            if (match) found.push(Number(match[1]));
          }
          return found;
        };
        const all = numbers(0, buffer.length);
        const top = buffer.viewportY;
        const onScreen = numbers(top, top + terminal.rows);
        const range = (list) => (list.length === 0 ? 'none' : `${Math.min(...list)}-${Math.max(...list)} (${list.length})`);
        return { size: `${terminal.cols}x${terminal.rows}`, bufferLines: buffer.length, history: range(all), onScreen: range(onScreen), missing: all.length };
      }, a1);
    const before = await look();
    // What core keeps and replays: read straight from the terminal socket (it sends the stored output on attach).
    const session = (await api('GET', `/members/${a1}`)).session.id;
    const stored = await new Promise((resolve, reject) => {
      const socket = new WebSocket(`${access.baseUrl.replace(/^http/, 'ws')}/sessions/${session}/terminal`, ['ludyn.terminal'], { headers: { Authorization: `Bearer ${access.token}` } });
      let text = '';
      socket.on('message', (raw) => {
        const message = JSON.parse(String(raw));
        if (message.type === 'output') text += message.data;
      });
      socket.on('open', () => setTimeout(() => {
        socket.close();
        resolve(text);
      }, 1000));
      socket.on('error', reject);
    });
    const storedNumbers = [...stored.matchAll(/line (\d+)\r?\n/g)].map((match) => Number(match[1]));
    const clears = (stored.match(/\x1b\[2J|\x1b\[H\x1b\[J|\x1b\[3J/g) ?? []).length;
    const logFile = path.join(profile, 'state', 'input-log.txt');
    const logBefore = readFileSync(logFile, 'utf8').split('\n').filter(Boolean).length;

    await goTo(b1);
    await sleep(1000);
    if (condition === 'other-size') await bounds(1000, 700);
    if (condition === 'more-shown') {
      await page.locator(`[data-testid="lineup"] [data-member="${a2}"] [data-testid="member-shown"]`).click().catch(() => undefined);
      await sleep(500);
    }
    await sleep(1000);
    await goTo(a1);
    // How long the returned terminal is blank: from the click until the replay has put every numbered line back.
    const clicked = Date.now();
    const timeline = [];
    let refilledAfter = null;
    while (Date.now() - clicked < 2500) {
      const now = await look();
      const count = now ? now.missing : -1;
      if (timeline.length === 0 || timeline[timeline.length - 1].lines !== count) timeline.push({ ms: Date.now() - clicked, lines: count });
      if (refilledAfter === null && count >= total) refilledAfter = Date.now() - clicked;
      await sleep(20);
    }
    const after = await look();
    // The drawer as it was left, and where the keyboard is (it follows the user's choice, not the drawer).
    const drawerAfter = await pane(a1).locator('[data-testid="terminal-drawer"]').getAttribute('data-lifted');
    const keyboardAfter = await page.evaluate(() => {
      const active = document.activeElement;
      const holder = active?.closest('[data-testid="pane"]');
      return { member: holder?.getAttribute('data-member') ?? null, inTerminal: Boolean(active?.classList.contains('xterm-helper-textarea')), tag: active?.tagName ?? null };
    });
    const writes = readFileSync(logFile, 'utf8').split('\n').filter(Boolean).slice(logBefore).filter((line) => line.split(' ')[1] === session);
    return {
      condition,
      before,
      after,
      afterReturn: { refilledAfterMs: refilledAfter, timeline, drawerLifted: drawerAfter, keyboard: keyboardAfter, keyboardOnA1: keyboardAfter.member === a1 },
      drawerBefore: process.env.LIFT !== '0' ? 'true' : 'false',
      stored: { numbered: storedNumbers.length, complete: storedNumbers.length >= total && storedNumbers.slice(-total).every((number, index) => number === index + 1), clearAndRedraws: clears, bytes: stored.length },
      writesInto: writes.map((line) => line.split(' ').slice(3).join(' ')),
    };
  } finally {
    await app.close().catch(() => undefined);
  }
}

for (const condition of ['same-size', 'other-size', 'more-shown']) {
  console.log(JSON.stringify(await run(condition)));
}
process.exit(0);
