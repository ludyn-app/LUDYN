// Checks that system-map boxes stay visible after being dragged: a map with six boxes, ten drags with a real mouse,
// each one a box moved and pinned; after each, once the move is saved, every box must be visible within 3 s. Prints how
// many of the ten drags left a box hidden.
//
//   node scripts/smoke-system-map-drag.mjs
//
// No CLI is used.
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync } from 'node:fs';
import { createRequire } from 'node:module';
import os from 'node:os';
import path from 'node:path';
import { electron } from './lib/electron.mjs';
import { backToFirstScreen } from './lib/first-screen.mjs';
import { standInClis } from './lib/stand-ins.mjs';

const root = path.resolve(import.meta.dirname, '..');
const workDir = mkdtempSync(path.join(os.tmpdir(), 'smoke-sysmap-drag-'));
const profile = path.join(workDir, 'profile');
const projectDir = path.join(workDir, 'harbor-game');
mkdirSync(projectDir, { recursive: true });
spawnSync('git', ['init', '-q', '-b', 'main'], { cwd: projectDir });
mkdirSync(profile, { recursive: true });
standInClis(workDir, profile);
const env = { ...process.env, LOCALAPPDATA: path.join(workDir, 'localappdata') };
mkdirSync(env.LOCALAPPDATA, { recursive: true });
delete env.ELECTRON_RENDERER_URL;
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const DRAGS = 10;

let app;
let exitCode = 0;
try {
  app = await electron.launch({ executablePath: createRequire(import.meta.url)('electron'), args: [root, `--profile=${profile}`], env, timeout: 60_000 });
  const page = await app.firstWindow({ timeout: 30_000 });
  await page.locator('[data-testid="connection"][data-state="live"][data-ready="true"]').waitFor({ timeout: 20_000 });
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setBounds({ x: 20, y: 10, width: 1400, height: 1000 }));
  const access = await page.evaluate(() => window.ludynShell.getApiAccess());
  const api = async (method, route, body) => (await fetch(access.baseUrl + route, { method, headers: { Authorization: `Bearer ${access.token}`, 'Content-Type': 'application/json' }, body: body ? JSON.stringify(body) : undefined })).json();
  await app.evaluate(({ dialog }, chosen) => {
    dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [chosen] });
  }, projectDir);
  await page.locator('[data-testid="add-project"]').click();
  await backToFirstScreen(page); // LUDYN seats a member by itself: removed openly (scripts/lib/first-screen.mjs)
  const project = (await api('GET', '/projects')).items[0];
  const sysmap = await api('POST', `/projects/${project.id}/system-maps`, { name: '遊戲系統' });
  const labels = ['存檔', '戰鬥', '經濟', '商店', '背包', 'UI'];
  const made = await api('POST', `/system-maps/${sysmap.id}/changes`, { ops: [...labels.map((label, index) => ({ op: 'add_node', ref: `n${index}`, label, x: index * 120, y: (index % 2) * 140 })), { op: 'add_edge', from: 'n0', to: 'n1' }, { op: 'add_edge', from: 'n2', to: 'n3' }] });
  const ids = labels.map((_, index) => made.created[`n${index}`]);
  await page.locator('[data-testid="open-shelf"]').click();
  await page.locator('[data-testid="shelf-tab-system-map"]').click();
  await page.locator('[data-testid="system-map-link"]').first().click();
  await page.locator('[data-testid="map-node"]').nth(5).waitFor();
  const hiddenNow = () => page.locator('[data-testid="map-node"]').evaluateAll((nodes) => nodes.filter((node) => getComputedStyle(node).visibility === 'hidden').map((node) => node.getAttribute('data-id')));
  // All six visible before the first drag.
  for (let waited = 0; waited < 3000 && (await hiddenNow()).length > 0; waited += 100) await sleep(100);

  let bad = 0;
  for (let drag = 0; drag < DRAGS; drag++) {
    const id = ids[drag % ids.length];
    const version = (await api('GET', `/system-maps/${sysmap.id}`)).version;
    const handle = page.locator(`.react-flow__node[data-id="${id}"]`);
    const box = await handle.boundingBox();
    await page.mouse.move(box.x + 30, box.y + 20);
    await page.mouse.down();
    await page.mouse.move(box.x + 30 + (drag % 2 ? -60 : 60), box.y + 20 + 40, { steps: 6 });
    await page.mouse.up();
    // Saved: the map's version moved on.
    for (let waited = 0; waited < 5000 && (await api('GET', `/system-maps/${sysmap.id}`)).version === version; waited += 100) await sleep(100);
    let hidden = await hiddenNow();
    for (let waited = 0; waited < 3000 && hidden.length > 0; waited += 100) {
      await sleep(100);
      hidden = await hiddenNow();
    }
    const ok = hidden.length === 0;
    if (!ok && bad === 0 && process.env.SHOT) await page.screenshot({ path: process.env.SHOT });
    if (!ok) bad++;
    console.log(`  ${ok ? 'ok' : '!!'}  drag ${drag + 1} (${labels[drag % labels.length]}): ${ok ? 'every box visible after the save' : `hidden 3 s after the save: ${hidden.map((one) => labels[ids.indexOf(one)] ?? one).join(', ')}`}`);
  }
  console.log(`\n${DRAGS - bad} of ${DRAGS} drags left every box visible.`);
  if (bad > 0) {
    exitCode = 1;
    console.log('FAILED');
  } else console.log(`${DRAGS} checks passed.`);
} catch (error) {
  exitCode = 1;
  console.error(error);
  console.log('FAILED');
} finally {
  await app?.close().catch(() => undefined);
}
process.exit(exitCode);
