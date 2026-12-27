// Diagnostic (waiting list, "a button shrinks while pressed"): buttons shrink to 0.86 while held. Pressed within a few
// pixels of their edge, is the pointer outside the shrunken button when it is released, so that no click happens? Sends
// mouse down and mouse up as separate events, 120 ms apart (longer than the 70 ms shrink), at 1, 2, 3, 5 and 8 px
// inside the left edge (vertical middle) and inside the top-left corner, of several kinds of button, and records
// whether a click reached the button. Clicks are caught at the window and stopped there, so no button does anything.
//   node scripts/diagnostics/press-edge.mjs
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import os from 'node:os';
import path from 'node:path';
import { _electron as electron } from 'playwright-core';

const root = path.resolve(import.meta.dirname, '..', '..');
const workDir = mkdtempSync(path.join(os.tmpdir(), 'press-edge-'));
const profile = path.join(workDir, 'profile');
const projectDir = path.join(workDir, 'kite-game');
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

const app = await electron.launch({ executablePath: createRequire(import.meta.url)('electron'), args: [root, `--profile=${profile}`], env });
try {
  const page = await app.firstWindow();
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
  await api('POST', `/projects/${project.id}/members`, { roleId: 'engineer', cli: 'claude-code', name: '風箏' });

  // While measuring, clicks are recorded and stopped at the window, so pressing does nothing else.
  await page.evaluate(() => {
    window.__clicks = [];
    window.addEventListener('click', (event) => {
      if (!window.__catching) return;
      window.__clicks.push(event.target.closest('[data-press-target]')?.getAttribute('data-press-target') ?? 'elsewhere');
      event.stopPropagation();
      event.preventDefault();
    }, true);
  });

  const results = [];
  const measure = async (kind, locator) => {
    await locator.waitFor({ timeout: 10_000 });
    await locator.evaluate((element, name) => element.setAttribute('data-press-target', name), kind);
    const box = await locator.boundingBox();
    await page.evaluate(() => (window.__catching = true));
    for (const [where, dx, dy] of [
      ['left 1px', 1, null], ['left 2px', 2, null], ['left 3px', 3, null], ['left 5px', 5, null], ['left 8px', 8, null],
      ['corner 2px', 2, 2], ['corner 5px', 5, 5],
    ]) {
      const x = box.x + dx;
      const y = dy === null ? box.y + box.height / 2 : box.y + dy;
      await page.evaluate(() => (window.__clicks = []));
      await page.mouse.move(x, y);
      await page.mouse.down();
      await sleep(120);
      const pressed = await locator.evaluate((element) => ({ transform: getComputedStyle(element).transform, box: element.getBoundingClientRect().toJSON() }));
      await page.mouse.up();
      await sleep(80);
      const clicks = await page.evaluate(() => window.__clicks);
      const inside = x >= pressed.box.left && x <= pressed.box.right && y >= pressed.box.top && y <= pressed.box.bottom;
      results.push({ kind, size: `${Math.round(box.width)}x${Math.round(box.height)}`, where, clicked: clicks.includes(kind), pointerInsideWhilePressed: inside, transformWhilePressed: pressed.transform });
      await page.mouse.move(box.x + box.width + 60, box.y + box.height + 60);
      await sleep(350);
    }
    await page.evaluate(() => (window.__catching = false));
  };

  // Top bar stickers, a primary button, an ordinary button, a small list button, and the lobby's member card.
  await measure('sticker (工作台)', page.locator('[data-testid="open-bench"]'));
  await page.locator('[data-testid="open-run-sheet"]').click();
  await measure('primary button (新增指令)', page.locator('[data-testid="run-sheet-add"]'));
  await api('POST', `/projects/${project.id}/run-sheet`, { name: 'build', command: 'echo ok' });
  await measure('small button (執行)', page.locator('[data-testid="run-sheet-run"]'));
  await measure('ordinary button (交給隊員)', page.locator('[data-testid="run-sheet-hand-over"]'));
  await page.locator('[data-testid="open-run-sheet"]').click();
  await page.locator('.tab', { hasText: '專案清單' }).first().click({ force: true }).catch(() => {});
  if (await page.locator('[data-testid="lobby-member"]').count()) await measure('member card (lobby)', page.locator('[data-testid="lobby-member"]').first());

  console.log('kind | size | where | click? | pointer inside the pressed button? | transform while pressed');
  for (const row of results) console.log(`${row.kind} | ${row.size} | ${row.where} | ${row.clicked ? 'click' : 'NO CLICK'} | ${row.pointerInsideWhilePressed ? 'inside' : 'outside'} | ${row.transformWhilePressed}`);
} finally {
  await app.close().catch(() => undefined);
}
process.exit(0);
