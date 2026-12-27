// Checks the system map's batch 2, part 1: the small map in the corner, a chosen node lighting only its neighbours, the
// right-click menus on empty space, a line and a node, nodes snapping to the 20px grid, and the check list of the
// flow's gaps. Everything with the mouse and keyboard; the map is set out by the API.
//
//   node scripts/smoke-system-map-more.mjs [--shots <folder>]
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
const shotsDir = path.resolve(root, options.shots ?? path.join(os.tmpdir(), 'ludyn-system-map-more'));
mkdirSync(shotsDir, { recursive: true });
const workDir = mkdtempSync(path.join(os.tmpdir(), 'smoke-sysmap-more-'));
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
  const labels = ['開始回合', '出牌', '結束回合', '天氣'];
  const made = await api('POST', `/system-maps/${sysmap.id}/changes`, {
    ops: [
      ...labels.map((label, index) => ({ op: 'add_node', ref: `n${index}`, label, x: index < 3 ? index * 200 : 200, y: index < 3 ? 0 : 200 })),
      { op: 'add_edge', ref: 'e0', from: 'n0', to: 'n1' },
      { op: 'add_edge', ref: 'e1', from: 'n1', to: 'n2' },
    ],
  });
  const [start, play, end, weather] = labels.map((_, index) => made.created[`n${index}`]);
  const nodeEl = (id) => page.locator(`.react-flow__node[data-id="${id}"]`);
  // The box of something on the map once the view has stopped moving (it fits again when nodes come or go and when the
  // side column opens or closes).
  const settled = async (locator) => {
    let box = await locator.boundingBox();
    for (const end = Date.now() + 5000; Date.now() < end; ) {
      await sleep(250);
      const now = await locator.boundingBox();
      if (now && box && now.x === box.x && now.y === box.y && now.width === box.width) return now;
      box = now;
    }
    return box;
  };
  const mapNow = () => api('GET', `/system-maps/${sysmap.id}`);
  await page.locator('[data-testid="open-shelf"]').click();
  await page.locator('[data-testid="shelf-tab-system-map"]').click();
  await page.locator('[data-testid="system-map-link"]').first().click();
  await nodeEl(weather).waitFor();
  await sleep(500);

  // 1. The small map.
  const mini = page.locator('.sysmap__minimap');
  await mini.waitFor();
  assert.equal(await mini.locator('.react-flow__minimap-node').count(), 4, 'every node in the small map');
  passed('the small map in the corner shows the four nodes');

  // 2. A node chosen: it and its neighbours lit, the rest faded.
  await nodeEl(play).click();
  const dimmed = () => page.locator('.react-flow__node.sysmap--dim').evaluateAll((nodes) => nodes.map((node) => node.getAttribute('data-id')).sort());
  assert.deepEqual(await until(dimmed, (ids) => ids.length > 0, 'faded nodes'), [weather]);
  assert.equal(await page.locator('.react-flow__edge.sysmap--dim').count(), 0, 'both of 出牌\'s lines stay lit');
  await page.screenshot({ path: path.join(shotsDir, '60-board2-1366-neighbours.png') });
  await nodeEl(start).click();
  assert.deepEqual(await until(dimmed, (ids) => ids.length === 2, 'two faded'), [end, weather].sort());
  assert.equal(await page.locator('.react-flow__edge.sysmap--dim').count(), 1, '出牌 → 結束回合 fades');
  passed('出牌 chosen: only 天氣 fades; 開始回合 chosen: 結束回合 and 天氣 fade, and the line between them');

  // 3. Right-click on empty space: a sticky note where the click was.
  const canvas = await page.locator('[data-testid="system-map-canvas"] .react-flow__pane').boundingBox();
  // Whole pixels: the window's mouse events carry whole pixels, so a fraction here would not be where the click lands.
  const spot = { x: Math.round(canvas.x + canvas.width * 0.45), y: Math.round(canvas.y + canvas.height * 0.75) };
  // Where the click is on the map itself (the view fits again once a node is added, so screen places move).
  const onMap = await page.locator('.react-flow__viewport').evaluate((view, [x, y]) => {
    const matrix = new DOMMatrix(getComputedStyle(view).transform);
    const box = view.parentElement.getBoundingClientRect();
    return { x: (x - box.left - matrix.e) / matrix.a, y: (y - box.top - matrix.f) / matrix.d };
  }, [spot.x, spot.y]);
  await page.mouse.click(spot.x, spot.y, { button: 'right' });
  await page.locator('[data-testid="system-map-menu"][data-on="pane"]').waitFor();
  // Opened low on the canvas: the whole menu inside it (it opens upwards).
  const menuBox = await page.locator('[data-testid="system-map-menu"]').boundingBox();
  const canvasBox = await page.locator('[data-testid="system-map-canvas"]').boundingBox();
  assert.ok(menuBox.y >= canvasBox.y && menuBox.y + menuBox.height <= canvasBox.y + canvasBox.height + 1 && menuBox.x + menuBox.width <= canvasBox.x + canvasBox.width + 1, `the menu inside the canvas: ${JSON.stringify(menuBox)} in ${JSON.stringify(canvasBox)}`);
  await page.screenshot({ path: path.join(shotsDir, '61-board2-1366-menu-pane.png') });
  await page.locator('[data-testid="map-menu-add-sticky"]').click();
  const withSticky = await until(mapNow, (map) => map.nodes.some((one) => one.kind === 'sticky'), 'the sticky note');
  const sticky = withSticky.nodes.find((one) => one.kind === 'sticky');
  await until(() => nodeEl(sticky.id).boundingBox(), Boolean, 'the sticky note drawn');
  // On the grid point nearest the click (a new node snaps like a dragged one).
  const grid = (value) => Math.round(value / 20) * 20;
  assert.deepEqual([sticky.x, sticky.y], [grid(onMap.x), grid(onMap.y)], `the note's corner at the click: ${JSON.stringify(onMap)}`);
  passed(`right-click low on empty space: the whole menu is inside the canvas; 新增便利貼 puts the note's corner on the grid point nearest the click (${sticky.x}, ${sticky.y})`);

  // 4. Right-click on a line: made an influence.
  const lineId = made.created.e1;
  const line = page.locator(`.react-flow__edge[data-id="${lineId}"] path.react-flow__edge-interaction`);
  const lineBox = await settled(line);
  await page.mouse.click(lineBox.x + lineBox.width / 2, lineBox.y + lineBox.height / 2, { button: 'right' });
  await page.locator('[data-testid="system-map-menu"][data-on="edge"]').waitFor();
  await page.locator('[data-testid="map-menu-edge-kind"]').click();
  await until(mapNow, (map) => map.edges.find((one) => one.id === lineId)?.kind === 'influence', 'the line to be an influence');
  passed('right-click on 出牌 → 結束回合 → 改成影響: the line is an influence');

  // 5. Right-click on a node: removed; Ctrl+Z brings it back; Esc closes a menu.
  await settled(nodeEl(weather));
  await nodeEl(weather).click({ button: 'right' });
  await page.locator('[data-testid="system-map-menu"][data-on="node"]').waitFor();
  await page.keyboard.press('Escape');
  await page.locator('[data-testid="system-map-menu"]').waitFor({ state: 'detached' });
  await nodeEl(weather).click({ button: 'right' });
  // The removal's answer held back a second: Ctrl+Z is pressed while it is still on its way.
  const held = `**/system-maps/${sysmap.id}/changes`;
  await page.route(held, async (route) => {
    if (route.request().method() === 'POST') await sleep(1000);
    await route.continue().catch(() => {});
  });
  const versionBefore = (await mapNow()).version;
  const removalAnswered = page.waitForResponse((response) => response.url().endsWith(`/system-maps/${sysmap.id}/changes`) && response.request().method() === 'POST', { timeout: 10_000 });
  await page.locator('[data-testid="map-menu-remove"]').click();
  // The keyboard back on the map (an empty spot of it), out of the name field.
  await page.mouse.click(spot.x, spot.y - 60);
  await page.keyboard.press('Control+z');
  // 天氣 counts as back only after the removal has really gone through (while it is held, 天氣 was never gone; and the
  // held route is let go only after its answer, so the removal is not broken on its way).
  assert.equal((await removalAnswered).status(), 200, 'the removal went through');
  const back = await until(mapNow, (map) => map.nodes.some((one) => one.id === weather) && map.version >= versionBefore + 2, '天氣 back after its removal');
  await page.unroute(held);
  assert.equal(back.edges.find((one) => one.id === lineId).kind, 'influence', 'Ctrl+Z undid the change before the removal');
  passed('right-click on 天氣: Esc closes the menu; 刪掉節點, then Ctrl+Z while the removal is still on its way: 天氣 is back and the change before it stays');

  // 6. A dragged node snaps to the grid. 天氣 coming back fits the view again: the node is still first.
  let box = await nodeEl(start).boundingBox();
  for (const end = Date.now() + 5000; Date.now() < end; ) {
    await sleep(250);
    const now = await nodeEl(start).boundingBox();
    if (now.x === box.x && now.y === box.y) break;
    box = now;
  }
  await page.mouse.move(box.x + 20, box.y + 15);
  await page.mouse.down();
  await page.mouse.move(box.x + 20 + 37, box.y + 15 + 53, { steps: 6 });
  await page.mouse.up();
  const moved = await until(mapNow, (map) => map.nodes.find((one) => one.id === start).pinned, "開始回合 pinned");
  const place = moved.nodes.find((one) => one.id === start);
  assert.ok(place.x % 20 === 0 && place.y % 20 === 0 && (place.x !== 0 || place.y !== 0), `on the grid and moved: ${place.x}, ${place.y}`);
  passed(`開始回合 dragged 37, 53 px: saved at ${place.x}, ${place.y}, on the 20 px grid`);

  // 7. The check: the flow's gaps.
  await page.locator('[data-testid="system-map-check-toggle"]').click();
  const listed = (part) => page.locator(`[data-testid="system-map-check-${part}"] [data-testid="system-map-check-item"]`).evaluateAll((items) => items.map((item) => item.textContent));
  // 出牌 → 結束回合 is an influence now: the flow has two starts (開始回合, 結束回合) and two ends (出牌, 結束回合).
  assert.deepEqual(await listed('manyEnds'), ['出牌', '結束回合']);
  assert.deepEqual(await listed('manyStarts'), ['開始回合', '結束回合']);
  assert.deepEqual(await listed('alone'), ['天氣']);
  assert.match(await page.locator('[data-testid="system-map-check-toggle"]').innerText(), /\(5\)/);
  await page.screenshot({ path: path.join(shotsDir, '62-board2-1366-check.png') });
  await page.locator('[data-testid="system-map-check-alone"] [data-testid="system-map-check-item"]').click();
  await page.locator('[data-testid="system-map-node"]').waitFor();
  assert.equal(await page.locator('[data-testid="system-map-edit-label"]').inputValue(), '天氣');
  passed('檢查 (5): more than one end 出牌, 結束回合; more than one start 開始回合, 結束回合; 天氣 has no lines; clicking 天氣 chooses it');

  // 7b. The line a flow again and 天氣 taken away: one start and one end are shown, not counted; no gaps.
  await api('POST', `/system-maps/${sysmap.id}/changes`, { ops: [{ op: 'update_edge', id: lineId, kind: 'flow', sign: '' }, { op: 'remove_node', id: weather }] });
  await until(() => page.locator('[data-testid="system-map-check-toggle"]').innerText(), (text) => text.includes('(0)'), 'no gaps');
  assert.deepEqual(await listed('start'), ['開始回合']);
  assert.deepEqual(await listed('end'), ['結束回合']);
  assert.equal(await page.locator('[data-testid="system-map-check"] [data-gap="yes"]').count(), 0);
  assert.equal(await page.locator('[data-testid="system-map-check"] > p').innerText(), '流程沒有缺口。');
  passed('開始回合 → 出牌 → 結束回合 (天氣 taken away): 檢查 (0), 起點 開始回合, 終點 結束回合, 流程沒有缺口。');

  // 7c. The menu from the keyboard: the keyboard on 出牌 (as Tab puts it there), Shift+F10 opens its menu with the
  // keyboard on the first item; the down key moves; Esc closes it and the keyboard is back on 出牌. A click on a node
  // closes a menu.
  await nodeEl(play).focus();
  const before = await page.evaluate(() => document.activeElement?.closest('.react-flow__node')?.getAttribute('data-id') ?? document.activeElement?.tagName);
  await page.keyboard.press('Shift+F10');
  await page.locator('[data-testid="system-map-menu"][data-on="node"]').waitFor();
  const focused = () => page.evaluate(() => document.activeElement?.getAttribute('data-testid'));
  const firstItem = await page.locator('[data-testid="system-map-menu"] [role="menuitem"]').first().getAttribute('data-testid');
  assert.equal(await focused(), firstItem, 'the keyboard on the first item');
  await page.keyboard.press('ArrowDown');
  const secondItem = await page.locator('[data-testid="system-map-menu"] [role="menuitem"]').nth(1).getAttribute('data-testid');
  assert.equal(await focused(), secondItem, 'down moves to the second');
  await page.keyboard.press('Escape');
  await page.locator('[data-testid="system-map-menu"]').waitFor({ state: 'detached' });
  const after = await page.evaluate(() => document.activeElement?.closest('.react-flow__node')?.getAttribute('data-id') ?? document.activeElement?.tagName);
  assert.equal(after, before, 'the keyboard back where it was');
  await nodeEl(end).click({ button: 'right' });
  await page.locator('[data-testid="system-map-menu"]').waitFor();
  await nodeEl(start).click();
  await page.locator('[data-testid="system-map-menu"]').waitFor({ state: 'detached', timeout: 2000 });
  assert.equal(before, play, 'the keyboard was on 出牌');
  passed(`Shift+F10 on 出牌: its menu, the keyboard on ${firstItem}, ↓ to ${secondItem}, Esc closes it and the keyboard is back; a click on 開始回合 closes an open menu`);

  // 7d. At 1366x768 the canvas fits under the shelf's head: the zoom buttons and the small map are in the window.
  const inWindow = async (selector) => {
    const box = await page.locator(selector).first().boundingBox();
    const size = await page.evaluate(() => ({ width: window.innerWidth, height: window.innerHeight }));
    return box && box.y + box.height <= size.height && box.x + box.width <= size.width;
  };
  assert.ok(await inWindow('.sysmap__minimap'), 'the small map inside the window');
  assert.ok(await inWindow('.react-flow__controls'), 'the zoom buttons inside the window');
  // With the side column open, every node is still in sight (the view fits again when the canvas narrows).
  const pane = await page.locator('[data-testid="system-map-canvas"]').boundingBox();
  for (const id of [start, play, end]) {
    const box = await until(() => nodeEl(id).boundingBox(), (one) => one && one.x >= pane.x - 1 && one.x + one.width <= pane.x + pane.width + 1 && one.y >= pane.y - 1 && one.y + one.height <= pane.y + pane.height + 1, `node ${id} in sight`, 3000);
    assert.ok(box);
  }
  await page.mouse.move(5, 300);
  // 開始回合 is chosen, so the side column shows it: back to the list, on its 檢查 tab (the whiteboard page, 2.5).
  await page.locator('[data-testid="wall-back-to-list"]').click();
  if ((await page.locator('[data-testid="system-map-check-toggle"]').getAttribute('aria-selected')) !== 'true') await page.locator('[data-testid="system-map-check-toggle"]').click();
  await page.locator('[data-testid="system-map-check"]').scrollIntoViewIfNeeded();
  await page.screenshot({ path: path.join(shotsDir, '62b-board2-1366-check-start-end.png') });
  passed('at 1366x768 the small map and the zoom buttons are inside the window, and with the side column open all three nodes are in sight');

  // 8. At 860 too.
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setBounds({ x: 20, y: 10, width: 860, height: 540 }));
  await sleep(600);
  await page.locator('[data-testid="system-map-canvas"]').scrollIntoViewIfNeeded();
  await sleep(300);
  await page.screenshot({ path: path.join(shotsDir, '63-board2-860-check.png') });
  // The check column open at 860: under the map there.
  await page.locator('[data-testid="system-map-check"]').scrollIntoViewIfNeeded();
  await sleep(200);
  assert.ok(await page.locator('[data-testid="system-map-check-start"]').isVisible(), 'the check open at 860');
  await page.screenshot({ path: path.join(shotsDir, '63b-board2-860-check-open.png') });
  assert.ok(await mini.isVisible(), 'the small map at 860');
  passed('at 860x540 the small map and the check are still there');
  console.log(`${step} checks passed.`);
} catch (error) {
  exitCode = 1;
  console.error(error);
  console.log('FAILED');
} finally {
  await app?.close().catch(() => undefined);
}
process.exit(exitCode);
