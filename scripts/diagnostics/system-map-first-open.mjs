// Diagnostic (measures only): when a system map is opened the first time in a run, do its boxes appear in one place
// and then jump (the component's own first fit), and can that be seen? A fresh LUDYN each time; a map with six boxes
// made through the API first; then the map is opened with a press and every frame for 2 s records each box's centre
// and whether it can be seen (React Flow hides a box until it has measured it).
//   node scripts/diagnostics/system-map-first-open.mjs [times]
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import os from 'node:os';
import path from 'node:path';
import { electron } from '../lib/electron.mjs';

const times = Number(process.argv[2] ?? 5);
const root = path.resolve(import.meta.dirname, '..', '..');

for (let round = 1; round <= times; round++) {
  const workDir = mkdtempSync(path.join(os.tmpdir(), 'sysmap-first-'));
  const profile = path.join(workDir, 'profile');
  const projectDir = path.join(workDir, 'harbor-game');
  mkdirSync(projectDir, { recursive: true });
  spawnSync('git', ['init', '-q', '-b', 'main'], { cwd: projectDir });
  mkdirSync(profile, { recursive: true });
  const env = { ...process.env, LOCALAPPDATA: path.join(workDir, 'localappdata') };
  mkdirSync(env.LOCALAPPDATA, { recursive: true });
  delete env.ELECTRON_RENDERER_URL;
  const app = await electron.launch({ executablePath: createRequire(import.meta.url)('electron'), args: [root, `--profile=${profile}`], env, timeout: 60_000 });
  try {
    const page = await app.firstWindow({ timeout: 30_000 });
    await page.locator('[data-testid="connection"][data-state="live"][data-ready="true"]').waitFor({ timeout: 20_000 });
    await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setBounds({ x: 20, y: 10, width: 1400, height: 1000 }));
    const access = await page.evaluate(() => window.ludynShell.getApiAccess());
    const api = async (method, route, body) => (await fetch(access.baseUrl + route, { method, headers: { Authorization: `Bearer ${access.token}`, 'Content-Type': 'application/json' }, body: body ? JSON.stringify(body) : undefined })).json();
    await app.evaluate(({ dialog }, chosen) => {
      dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [chosen] });
    }, projectDir);
    await page.locator('[data-testid="add-project"]').click();
    await page.locator('[data-testid="first-screen"]').waitFor();
    const project = (await api('GET', '/projects')).items[0];
    const sysmap = await api('POST', `/projects/${project.id}/system-maps`, { name: '遊戲系統' });
    const labels = ['存檔', '戰鬥', '經濟', '商店', '背包', 'UI'];
    await api('POST', `/system-maps/${sysmap.id}/changes`, { ops: [...labels.map((label, index) => ({ op: 'add_node', ref: `n${index}`, label, x: index * 40, y: index * 30 })), { op: 'add_edge', from: 'n0', to: 'n1' }, { op: 'add_edge', from: 'n1', to: 'n2' }] });
    await page.locator('[data-testid="open-shelf"]').click();
    await page.locator('[data-testid="shelf-tab-system-map"]').click();
    const link = page.locator('[data-testid="system-map-link"]').first();
    await link.waitFor();
    // Recording starts in the same turn as the press that opens the map.
    const watching = page.evaluate(
      () =>
        new Promise((resolve) => {
          const frames = [];
          const start = performance.now();
          const look = () => {
            const boxes = [...document.querySelectorAll('[data-testid="map-node"]')].map((node) => {
              const box = node.getBoundingClientRect();
              return `${Math.round(box.x + box.width / 2)},${Math.round(box.y + box.height / 2)},${getComputedStyle(node).visibility === 'hidden' ? 0 : 1}`;
            });
            frames.push([Math.round(performance.now() - start), boxes.join(' ')]);
            if (performance.now() - start < 2000) requestAnimationFrame(look);
            else resolve(frames);
          };
          look();
        }),
    );
    const box = await link.boundingBox();
    await page.mouse.click(box.x + box.width / 2, box.y + box.height / 2);
    const frames = await watching;
    const changes = frames.filter((frame, index) => frame[1] !== '' && (index === 0 || frame[1] !== frames[index - 1][1]));
    const visible = changes.filter(([, boxes]) => boxes.split(' ').some((one) => one.endsWith(',1')));
    console.log(`round ${round}: frames where the boxes changed: ${changes.map(([t, boxes]) => `+${t} ms [${boxes}]`).join(' → ')}`);
    console.log(`round ${round}: of those, frames with a box that can be seen: ${visible.length}${visible.length > 1 ? ' (the boxes moved while visible)' : visible.length === 1 ? ' (first seen already in place)' : ''}`);
  } finally {
    await app.close().catch(() => undefined);
  }
}
process.exit(0);
