// Checks the system map's batch 2, part 2: a node's shape from the right-click menu, the card while the pointer rests
// on a node, bending a chosen line by its handle and straightening it, and a branch from where a line starts (undone
// with Ctrl+Z). Everything with the mouse and keyboard; the map is set out by the API.
//
//   node scripts/smoke-system-map-shapes.mjs [--shots <folder>]
//
// No CLI is used.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync } from 'node:fs';
import { createRequire } from 'node:module';
import os from 'node:os';
import path from 'node:path';
import { parseArgs } from 'node:util';
import { electron } from './lib/electron.mjs';
import { backToFirstScreen } from './lib/first-screen.mjs';
import { standInClis } from './lib/stand-ins.mjs';

const root = path.resolve(import.meta.dirname, '..');
const { values: options } = parseArgs({ options: { shots: { type: 'string' } } });
const shotsDir = path.resolve(root, options.shots ?? path.join(os.tmpdir(), 'ludyn-system-map-shapes'));
mkdirSync(shotsDir, { recursive: true });
const workDir = mkdtempSync(path.join(os.tmpdir(), 'smoke-sysmap-shapes-'));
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
let step = 0;
const passed = (text) => console.log(`  ok ${String(++step).padStart(2)}  ${text}`);
const until = async (read, accept, what, ms = 5000) => {
  let last;
  for (const end = Date.now() + ms; Date.now() < end; await sleep(100)) if (accept((last = await read()))) return last;
  throw new Error(`Timed out waiting for ${what}. Last: ${JSON.stringify(last)}`);
};

let app;
let exitCode = 0;
try {
  app = await electron.launch({ executablePath: createRequire(import.meta.url)('electron'), args: [root, `--profile=${profile}`], env, timeout: 60_000 });
  const page = await app.firstWindow({ timeout: 30_000 });
  await page.locator('[data-testid="connection"][data-state="live"][data-ready="true"]').waitFor({ timeout: 20_000 });
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setBounds({ x: 20, y: 10, width: 1366, height: 768 }));
  const access = await page.evaluate(() => window.ludynShell.getApiAccess());
  const api = async (method, route, body) => (await fetch(access.baseUrl + route, { method, headers: { Authorization: `Bearer ${access.token}`, 'Content-Type': 'application/json' }, body: body ? JSON.stringify(body) : undefined })).json();
  await app.evaluate(({ dialog }, chosen) => {
    dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [chosen] });
  }, projectDir);
  await page.locator('[data-testid="add-project"]').click();
  await backToFirstScreen(page);
  const project = (await api('GET', '/projects')).items[0];
  const sysmap = await api('POST', `/projects/${project.id}/system-maps`, { name: '回合' });
  const made = await api('POST', `/system-maps/${sysmap.id}/changes`, {
    ops: [
      { op: 'add_node', ref: 'a', label: '出牌', note: '選一張打出', paths: ['src/cards/play.ts'], x: 0, y: 0 },
      { op: 'add_node', ref: 'b', label: '還有行動點？', x: 360, y: 0 },
      { op: 'add_edge', ref: 'ab', from: 'a', to: 'b' },
    ],
  });
  const [play, more, lineId] = [made.created.a, made.created.b, made.created.ab];
  const nodeEl = (id) => page.locator(`.react-flow__node[data-id="${id}"]`);
  const mapNow = () => api('GET', `/system-maps/${sysmap.id}`);
  const changes = async () => (await api('GET', `/system-maps/${sysmap.id}/changes`)).items.length;
  const edgeNow = async () => (await mapNow()).edges.find((one) => one.id === lineId);
  await page.locator('[data-testid="open-shelf"]').click();
  await page.locator('[data-testid="shelf-tab-system-map"]').click();
  await page.locator('[data-testid="system-map-link"]').first().click();
  await nodeEl(more).waitFor();
  await sleep(500);
  // The view settles (it fits the map once drawn) before anything is pointed at.
  const settled = async (id) => {
    let box = await nodeEl(id).boundingBox();
    for (const end = Date.now() + 5000; Date.now() < end; ) {
      await sleep(250);
      const now = await nodeEl(id).boundingBox();
      if (now.x === box.x && now.y === box.y) return now;
      box = now;
    }
    return box;
  };

  // 1. A shape from the right-click menu.
  await settled(more);
  await nodeEl(more).click({ button: 'right' });
  await page.locator('[data-testid="system-map-menu"][data-on="node"]').waitFor();
  assert.equal(await page.locator('[data-testid="map-menu-shape-box"]').count(), 0, 'the shape it has is not offered');
  await page.locator('[data-testid="map-menu-shape-diamond"]').click();
  await until(mapNow, (map) => map.nodes.find((one) => one.id === more).shape === 'diamond', 'the diamond saved');
  await page.locator(`[data-testid="map-node"][data-id="${more}"][data-shape="diamond"]`).waitFor();
  passed('right-click on 還有行動點？ → 改成菱形: saved and drawn as a diamond (改成方框 is not offered while it is a box)');

  // 2. The card while the pointer rests on a node.
  const playBox = await settled(play);
  await page.mouse.move(playBox.x + playBox.width / 2, playBox.y + playBox.height / 2);
  const card = page.locator(`[data-testid="map-hover-card"][data-id="${play}"]`);
  await card.waitFor();
  const cardText = await card.innerText();
  assert.ok(cardText.includes('出牌') && cardText.includes('選一張打出') && cardText.includes('src/cards/play.ts'), cardText);
  assert.equal(await page.locator('[data-testid="map-hover-lines"]').innerText(), '0 條連進來、1 條連出去');
  await page.screenshot({ path: path.join(shotsDir, '64-board2-1366-hover-diamond.png') });
  await page.mouse.move(playBox.x + playBox.width / 2, playBox.y + playBox.height + 160);
  await until(() => card.count(), (count) => count === 0, 'the card gone once the pointer leaves');
  passed('resting on 出牌: a card with its note, its path and "0 條連進來、1 條連出去"; it goes when the pointer leaves');

  // 3. A chosen line bent by its handle.
  const line = page.locator(`.react-flow__edge[data-id="${lineId}"] path.react-flow__edge-interaction`);
  const lineBox = await line.boundingBox();
  await page.mouse.click(lineBox.x + lineBox.width / 2, lineBox.y + lineBox.height / 2);
  const handle = page.locator('[data-testid="map-edge-bend"]');
  await handle.waitFor();
  const handleBox = await handle.boundingBox();
  const zoom = await page.locator('.react-flow__viewport').evaluate((view) => new DOMMatrix(getComputedStyle(view).transform).a);
  await page.mouse.move(handleBox.x + handleBox.width / 2, handleBox.y + handleBox.height / 2);
  await page.mouse.down();
  await page.mouse.move(handleBox.x + handleBox.width / 2, handleBox.y + handleBox.height / 2 + 60 * zoom, { steps: 6 });
  await page.mouse.up();
  const bent = await until(edgeNow, (edge) => edge.bend !== 0, 'the bend saved');
  // Down is to the right of a line going right: a negative bend, 60 map pixels give or take the pointer's rounding.
  assert.ok(bent.bend <= -55 && bent.bend >= -65, `bend ${bent.bend}`);
  const drawn = await page.locator(`.react-flow__edge[data-id="${lineId}"] path.react-flow__edge-path`).getAttribute('d');
  assert.match(drawn, / Q /, drawn);
  // With the line chosen the side column is open and the canvas narrow: the view fits again, down to 0.6 if it must,
  // so both nodes are in sight (at 0.9 the diamond was cut off).
  const inSight = async () => {
    const pane = await page.locator('[data-testid="system-map-canvas"]').boundingBox();
    const boxes = await Promise.all([play, more].map((id) => nodeEl(id).boundingBox()));
    return boxes.every((one) => one && one.x >= pane.x - 1 && one.x + one.width <= pane.x + pane.width + 1 && one.y >= pane.y - 1 && one.y + one.height <= pane.y + pane.height + 1);
  };
  await until(inSight, Boolean, 'both nodes in sight with the side column open', 3000);
  await sleep(300);
  await page.screenshot({ path: path.join(shotsDir, '65-board2-1366-bent.png') });
  // Pressed and let go without moving, and right-clicked: no change of its own (each would take a Ctrl+Z).
  const afterBend = await changes();
  const still = await handle.boundingBox();
  await page.mouse.click(still.x + still.width / 2, still.y + still.height / 2);
  await page.mouse.click(still.x + still.width / 2, still.y + still.height / 2, { button: 'right' });
  await page.keyboard.press('Escape');
  await sleep(600);
  assert.equal(await changes(), afterBend, 'a click or a right-click on the handle changes nothing');
  assert.equal((await edgeNow()).bend, bent.bend);
  passed(`出牌 → 還有行動點？ chosen, its handle dragged 60 px down: saved bend ${bent.bend}, drawn as a curve; a click or a right-click on the handle saves nothing`);

  // 4. Straightened from the menu.
  const bentBox = await line.boundingBox();
  await page.mouse.click(bentBox.x + bentBox.width / 2, bentBox.y + bentBox.height - 2, { button: 'right' });
  await page.locator('[data-testid="system-map-menu"][data-on="edge"]').waitFor();
  await page.locator('[data-testid="map-menu-straighten"]').click();
  await until(edgeNow, (edge) => edge.bend === 0, 'the line straight again');
  passed('right-click on the bent line → 拉直: straight again');

  // 5. A branch from where the line starts, and Ctrl+Z.
  // Core has it straight a moment before the page draws it so: pointed at too early, the middle of the bend is empty.
  const straightBox = await until(() => line.boundingBox(), (box) => box.height !== bentBox.height, 'the line drawn straight');
  await page.mouse.click(straightBox.x + straightBox.width / 2, straightBox.y + straightBox.height / 2, { button: 'right' });
  await page.locator('[data-testid="system-map-menu"][data-on="edge"]').waitFor();
  await page.locator('[data-testid="map-menu-branch"]').click();
  const branched = await until(mapNow, (map) => map.nodes.length === 3 && map.edges.length === 2, 'the branch');
  const branch = branched.nodes.find((one) => one.id !== play && one.id !== more);
  assert.ok(branched.edges.some((edge) => edge.from === play && edge.to === branch.id && edge.kind === 'flow'), 'a flow line from 出牌 to the new node');
  await nodeEl(branch.id).waitFor();
  // Under the line's end, clear of every node as drawn (出牌 is wider than its name: its note is in it).
  const boxes = await Promise.all([play, more, branch.id].map((id) => settled(id)));
  const apart = (p, q) => p.x + p.width <= q.x || q.x + q.width <= p.x || p.y + p.height <= q.y || q.y + q.height <= p.y;
  assert.ok(apart(boxes[2], boxes[0]) && apart(boxes[2], boxes[1]), `the new node on top of another: ${JSON.stringify(boxes)}`);
  assert.ok(boxes[2].y > boxes[1].y + boxes[1].height, 'under 還有行動點？');
  await page.screenshot({ path: path.join(shotsDir, '66-board2-1366-branch.png') });
  await page.locator('[data-testid="system-map-canvas"] .react-flow__pane').click({ position: { x: 20, y: 60 } });
  await page.keyboard.press('Control+z');
  await until(mapNow, (map) => map.nodes.length === 2 && map.edges.length === 1, 'the branch undone');
  passed(`right-click → 從這條線的起點分出去: a new node "${branch.label}" with a flow line from 出牌, under 還有行動點？ and clear of every node; Ctrl+Z takes both away`);

  // 6. Undo of the shape: back to a box.
  await page.keyboard.press('Control+z');
  await page.keyboard.press('Control+z');
  await page.keyboard.press('Control+z');
  await until(mapNow, (map) => map.nodes.find((one) => one.id === more).shape === 'box' && map.edges[0].bend === 0, 'the diamond undone');
  await page.locator(`[data-testid="map-node"][data-id="${more}"][data-shape="box"]`).waitFor();
  passed('Ctrl+Z three more times (拉直, the bend, the diamond): 還有行動點？ is a box again and the line straight');
  // 7. The whole window: since the whiteboard page a map always opens over the whole window, every node in sight; ←
  //    goes back to the Shelf's list.
  const page7 = await page.locator('[data-testid="system-map"]').boundingBox();
  const filledCanvas = await page.locator('[data-testid="system-map-canvas"]').boundingBox();
  assert.ok(page7.x === 0 && filledCanvas.width > 900, `the page from x=${page7.x}, the canvas ${filledCanvas.width}`);
  await until(inSight, Boolean, 'both nodes in sight in the whole window', 3000);
  await page.screenshot({ path: path.join(shotsDir, '67-board2-1366-whole-window.png') });
  await page.locator('[data-testid="system-map-back"]').click();
  await page.locator('[data-testid="wall-list-map"]').first().waitFor();
  passed(`the whole window: the canvas ${Math.round(filledCanvas.width)} px wide, both nodes in sight; ← goes back to the list`);
  console.log(`${step} checks passed.`);
} catch (error) {
  exitCode = 1;
  console.error(error);
  console.log('FAILED');
} finally {
  await app?.close().catch(() => undefined);
}
process.exit(exitCode);
