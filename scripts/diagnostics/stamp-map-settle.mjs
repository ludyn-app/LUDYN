// Diagnostic (smoke-stamp-map failed 3 of 11 runs): how the stamp map's cards move over time (a) when the map is
// opened and (b) when a member is added while it is open. Every animation frame for 1.5 s, the screen position of
// each card is recorded in the page itself; printed: when each card first appeared, how long the cards kept moving,
// and every frame in which "you" was not between the others (what smoke step 2 checks). Nothing is clicked on the
// map; stand-in CLIs only.
//   node scripts/diagnostics/stamp-map-settle.mjs [times]
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import os from 'node:os';
import path from 'node:path';
import { electron } from '../lib/electron.mjs';

const times = Number(process.argv[2] ?? 5);
const root = path.resolve(import.meta.dirname, '..', '..');
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

/** Records the cards' centres on every frame for `ms`; returns [{t, cards: {id: [x, y]}}]. */
const record = (page, ms) =>
  page.evaluate(
    (duration) =>
      new Promise((resolve) => {
        const frames = [];
        const start = performance.now();
        const look = () => {
          const cards = {};
          for (const card of document.querySelectorAll('[data-testid="stamp-map-node"]')) {
            const box = card.getBoundingClientRect();
            // The third number: 1 when the card can be seen (React Flow keeps a card hidden until it has measured it).
            cards[card.getAttribute('data-member')] = [Math.round(box.x + box.width / 2), Math.round(box.y + box.height / 2), getComputedStyle(card).visibility === 'hidden' ? 0 : 1];
          }
          frames.push({ t: Math.round(performance.now() - start), cards, moving: document.querySelector('[data-testid="stamp-map"]')?.getAttribute('data-moving') === 'true' });
          if (performance.now() - start < duration) requestAnimationFrame(look);
          else resolve(frames);
        };
        look();
      }),
    ms,
  );

function summarise(frames, label) {
  const ids = [...new Set(frames.flatMap((frame) => Object.keys(frame.cards)))];
  const appeared = Object.fromEntries(ids.map((id) => [id, frames.find((frame) => frame.cards[id])?.t ?? null]));
  let lastMove = 0;
  let firstMove = null;
  // Frames in which something moved (is the movement one piece, how many frames show it, the longest gap).
  const movingFrames = [];
  for (let index = 1; index < frames.length; index++) {
    const before = frames[index - 1].cards;
    const now = frames[index].cards;
    // A card that only just appeared is not a movement of the others.
    if (ids.some((id) => before[id] && now[id] && JSON.stringify(before[id]) !== JSON.stringify(now[id]))) {
      lastMove = frames[index].t;
      firstMove ??= frames[index].t;
      movingFrames.push(frames[index].t);
    }
  }
  // Was the map marked as moving (presses held) in the frames where cards moved? And where were they before?
  const marked = frames.filter((frame) => movingFrames.includes(frame.t) && frame.moving).length;
  const firstSeen = frames.find((frame) => Object.keys(frame.cards).length > 0);
  const beforeJump = firstMove !== null ? frames.filter((frame) => frame.t < firstMove).at(-1) : null;
  const gaps = movingFrames.slice(1).map((t, index) => t - movingFrames[index]);
  const pieces = 1 + gaps.filter((gap) => gap > 50).length;
  // "you" between the others, as smoke step 2 checks.
  const odd = frames.filter((frame) => {
    const you = frame.cards.boss;
    const others = Object.entries(frame.cards).filter(([id]) => id !== 'boss').map(([, point]) => point);
    if (!you || others.length < 3) return false;
    const xs = others.map(([x]) => x);
    const ys = others.map(([, y]) => y);
    return !(you[0] > Math.min(...xs) && you[0] < Math.max(...xs) && you[1] > Math.min(...ys) && you[1] < Math.max(...ys));
  });
  const runs = [];
  for (const frame of odd) {
    const last = runs.at(-1);
    if (last && frame.t - last.to <= 40) last.to = frame.t;
    else runs.push({ from: frame.t, to: frame.t, example: frame.cards });
  }
  const movement = movingFrames.length ? `movement ${firstMove}-${lastMove} ms in ${movingFrames.length} frames, longest gap ${Math.max(0, ...gaps)} ms, ${pieces} piece(s)` : 'no movement of the cards already there';
  const where = `cards when first seen (+${firstSeen?.t ?? '?'} ms): ${JSON.stringify(firstSeen?.cards ?? {})}; just before the first movement: ${JSON.stringify(beforeJump?.cards ?? {})}; marked moving in ${marked} of ${movingFrames.length} moving frames`;
  return `${label}: ${where}; ${frames.length} frames; cards first seen at ${JSON.stringify(appeared)} ms; ${movement}; last movement at ${lastMove} ms; "you" not between the others in ${odd.length} frames${runs.length ? `: ${runs.map((run) => `${run.from}-${run.to} ms (e.g. ${JSON.stringify(run.example)})`).join('; ')}` : ''}`;
}

const workDir = mkdtempSync(path.join(os.tmpdir(), 'stamp-map-settle-'));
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

const app = await electron.launch({ executablePath: createRequire(import.meta.url)('electron'), args: [root, `--profile=${profile}`], env, timeout: 60_000 });
try {
  const page = await app.firstWindow({ timeout: 30_000 });
  await page.locator('[data-testid="connection"][data-state="live"][data-ready="true"]').waitFor({ timeout: 20_000 });
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setBounds({ x: 20, y: 10, width: 1400, height: 1000 }));
  const access = await page.evaluate(() => window.ludynShell.getApiAccess());
  const api = async (method, route, body) => {
    const response = await fetch(access.baseUrl + route, { method, headers: { Authorization: `Bearer ${access.token}`, ...(body ? { 'Content-Type': 'application/json' } : {}) }, body: body ? JSON.stringify(body) : undefined });
    const text = await response.text();
    return text ? JSON.parse(text) : undefined;
  };
  await app.evaluate(({ dialog }, chosen) => {
    dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [chosen] });
  }, projectDir);
  await page.locator('[data-testid="add-project"]').click();
  await page.locator('[data-testid="first-screen"]').waitFor();
  const project = (await api('GET', '/projects')).items[0];
  for (const [roleId, name] of [['designer', '企劃'], ['engineer', '程式'], ['tester', '測試']]) await api('POST', `/projects/${project.id}/members`, { roleId, cli: 'claude-code', name });
  await page.locator('[data-testid="workspace"]').waitFor({ timeout: 20_000 });
  const toggle = page.locator('[data-testid="show-stamp-map"]');
  for (let round = 1; round <= times; round++) {
    // (a) Opening: the recording starts in the same turn as the press.
    const opened = record(page, 1500);
    await toggle.click();
    console.log(summarise(await opened, `open ${round}`));
    // (b) A member added while the map is open.
    const added = record(page, 1500);
    await api('POST', `/projects/${project.id}/members`, { roleId: 'assistant', cli: 'claude-code', name: `助理${round}` });
    console.log(summarise(await added, `add ${round}`));
    await toggle.click();
    await sleep(500);
  }
} finally {
  await app.close().catch(() => undefined);
}
process.exit(0);
