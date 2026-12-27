// Checks the stamp map's first opening: the frame in which the cards are first seen already has them where they stay
// (you in the middle), and they do not jump afterwards. Also that the view still fits again when the stamps panel
// opens and closes, and that the map still shows and works after the window is resized (it does not refit on a
// resize; that is not a feature).
//
//   node scripts/smoke-stamp-map-first.mjs
//
// A fresh LUDYN each run, so the opening is the first one. Real mouse presses. Stand-in CLIs only.
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import os from 'node:os';
import path from 'node:path';
import { electron } from './lib/electron.mjs';
import { backToFirstScreen } from './lib/first-screen.mjs';

const root = path.resolve(import.meta.dirname, '..');
const workDir = mkdtempSync(path.join(os.tmpdir(), 'smoke-stamp-first-'));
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
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

const results = [];
const record = (label, ok, detail) => {
  results.push(ok);
  console.log(`  ${ok ? 'ok' : '!!'}  ${label}: ${detail}`);
};

/** Every frame for `ms`: each visible card's centre (a card counts only once the map is not hidden). */
const watchCards = (page, ms) =>
  page.evaluate(
    (duration) =>
      new Promise((resolve) => {
        const frames = [];
        const start = performance.now();
        const look = () => {
          const flow = document.querySelector('.stampmap__flow');
          const shown = flow && getComputedStyle(flow).visibility !== 'hidden';
          const cards = {};
          if (shown) {
            for (const card of document.querySelectorAll('[data-testid="stamp-map-node"]')) {
              const box = card.getBoundingClientRect();
              if (box.width > 0 && getComputedStyle(card).visibility !== 'hidden') cards[card.getAttribute('data-member')] = [Math.round(box.x + box.width / 2), Math.round(box.y + box.height / 2)];
            }
          }
          frames.push({ t: Math.round(performance.now() - start), cards });
          if (performance.now() - start < duration) requestAnimationFrame(look);
          else resolve(frames);
        };
        look();
      }),
    ms,
  );
const youInMiddle = (cards) => {
  const you = cards.boss;
  const others = Object.entries(cards).filter(([id]) => id !== 'boss').map(([, point]) => point);
  if (!you || others.length < 3) return false;
  const xs = others.map(([x]) => x);
  const ys = others.map(([, y]) => y);
  return you[0] > Math.min(...xs) && you[0] < Math.max(...xs) && you[1] > Math.min(...ys) && you[1] < Math.max(...ys);
};

let app;
let exitCode = 0;
try {
  app = await electron.launch({ executablePath: createRequire(import.meta.url)('electron'), args: [root, `--profile=${profile}`], env, timeout: 60_000 });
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
  await backToFirstScreen(page); // LUDYN seats a first member by itself: removed openly
// (scripts/lib/first-screen.mjs)
  const project = (await api('GET', '/projects')).items[0];
  const members = [];
  for (const [roleId, name] of [['designer', '企劃'], ['engineer', '程式'], ['tester', '測試']]) members.push(await api('POST', `/projects/${project.id}/members`, { roleId, cli: 'claude-code', name }));
  await page.locator('[data-testid="workspace"]').waitFor({ timeout: 20_000 });
  // A hand-over, so there is a line to press for the stamps panel.
  await api('PUT', '/lines', { fromMemberId: members[0].id, toMemberId: members[1].id, mode: 'direct' });
  const quest = await api('POST', `/members/${members[0].id}/quests`, { title: '存檔系統', text: '做存檔' });
  await api('POST', `/members/${members[0].id}/tools/hand_over`, { quest_id: quest.id, to: '程式', kind: 'pass', note: '照做' });

  // 1. The first opening: the recording starts in the same turn as the press.
  const watching = watchCards(page, 2000);
  const toggle = page.locator('[data-testid="show-stamp-map"]');
  const box = await toggle.boundingBox();
  await page.mouse.click(box.x + box.width / 2, box.y + box.height / 2);
  const frames = await watching;
  const firstSeen = frames.findIndex((frame) => Object.keys(frame.cards).length >= 4);
  const seen = frames[firstSeen];
  const later = frames.slice(firstSeen + 1).filter((frame) => Object.keys(frame.cards).length >= 4 && JSON.stringify(frame.cards) !== JSON.stringify(seen.cards));
  record('first frame in place', firstSeen >= 0 && youInMiddle(seen.cards), firstSeen >= 0 ? `cards first seen at +${seen.t} ms: ${JSON.stringify(seen.cards)}; "you" in the middle: ${youInMiddle(seen.cards)}` : 'the cards were never seen');
  record('no jump afterwards', firstSeen >= 0 && later.length === 0, later.length ? `${later.length} later frame(s) with the cards elsewhere, first at +${later[0].t} ms: ${JSON.stringify(later[0].cards)}` : 'the cards stayed where they were first seen for the rest of the 2 s');

  // 2. The stamps panel opens and closes: the view fits again (the map is narrower, then wider).
  const map = page.locator('[data-testid="stamp-map"]');
  const spots = () => page.locator('[data-testid="stamp-map-node"]').evaluateAll((cards) => cards.map((card) => { const r = card.getBoundingClientRect(); return [Math.round(r.x), Math.round(r.y), Math.round(r.width)]; }));
  const flowWidth = () => page.locator('.stampmap__flow').evaluate((flow) => Math.round(flow.getBoundingClientRect().width));
  await sleep(500);
  const beforePanel = await spots();
  const widthBefore = await flowWidth();
  const line = map.locator('.react-flow__edge[aria-label="企劃 → 程式"] path.react-flow__edge-interaction');
  const point = await line.evaluate((path) => {
    const at = path.getPointAtLength(path.getTotalLength() * 0.66);
    const screen = new DOMPoint(at.x, at.y).matrixTransform(path.getScreenCTM());
    return { x: screen.x, y: screen.y };
  });
  await page.mouse.click(point.x, point.y);
  await page.locator('[data-testid="stamp-map-stamps"]').waitFor({ timeout: 5000 });
  await sleep(700);
  const withPanel = await spots();
  const widthWith = await flowWidth();
  const allInside = (list, width) => list.every(([x, , w]) => x >= 0 && x + w <= width + 300);
  record('panel opens: fits again', JSON.stringify(withPanel) !== JSON.stringify(beforePanel) && widthWith < widthBefore, `map width ${widthBefore} → ${widthWith}; cards moved to fit: ${JSON.stringify(withPanel) !== JSON.stringify(beforePanel)}`);
  await page.locator('[data-testid="stamp-map-stamps-close"]').click();
  await sleep(700);
  const afterPanel = await spots();
  record('panel closes: fits again', JSON.stringify(afterPanel) !== JSON.stringify(withPanel), `cards moved back to fit the wider map: ${JSON.stringify(afterPanel) !== JSON.stringify(withPanel)}`);

  // 3. The window is resized: the map still shows its cards and a press on one works (no refit is expected).
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setBounds({ x: 20, y: 10, width: 1100, height: 800 }));
  await sleep(800);
  const visible = await page.locator('[data-testid="stamp-map-node"]').count();
  const target = page.locator(`[data-testid="stamp-map-node"][data-member="${members[2].id}"] [data-testid="stamp-map-open"]`);
  const targetBox = await target.boundingBox();
  await page.mouse.click(targetBox.x + targetBox.width / 2, targetBox.y + targetBox.height / 2);
  await sleep(500);
  const focused = await page.locator('[data-testid="pane"][data-focused="true"]').getAttribute('data-member').catch(() => null);
  record('after a resize', visible === 4 && focused === members[2].id, `${visible} cards on the map; pressing 測試 went to ${focused === members[2].id ? '測試' : focused}`);
} catch (error) {
  results.push(false);
  console.error(error);
} finally {
  await app?.close().catch(() => undefined);
}
const passedCount = results.filter(Boolean).length;
if (passedCount === results.length && results.length > 0) console.log(`\n${passedCount} checks passed.`);
else {
  exitCode = 1;
  console.log(`\n${passedCount} of ${results.length} checks passed.\nFAILED`);
}
process.exit(exitCode);
