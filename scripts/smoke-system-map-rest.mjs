// Checks the rest of the system map's batch 2: a new map from a template (one change, so one Ctrl+Z takes it away), a
// member's sticky as a suggestion adopted or taken away, talk and votes on a node, the map's terms on the hover card,
// the icon card, and the offer to fold a crowded column. Everything the person does is done with the mouse and
// keyboard; what a member does goes through the member tools.
//
//   node scripts/smoke-system-map-rest.mjs [--shots <folder>]
//
// No CLI is used (the member is a stand-in that is never asked anything).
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
const shotsDir = path.resolve(root, options.shots ?? path.join(os.tmpdir(), 'ludyn-system-map-rest'));
mkdirSync(shotsDir, { recursive: true });
const workDir = mkdtempSync(path.join(os.tmpdir(), 'smoke-sysmap-rest-'));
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
  const member = (await api('POST', `/projects/${project.id}/members`, { roleId: 'designer', name: '企劃', cli: 'claude-code' })).id;
  const nodeEl = (id) => page.locator(`.react-flow__node[data-id="${id}"]`);
  const settled = async (id) => {
    let box = await nodeEl(id).boundingBox();
    for (const end = Date.now() + 5000; Date.now() < end; ) {
      await sleep(250);
      const now = await nodeEl(id).boundingBox();
      if (now && box && now.x === box.x && now.y === box.y) return now;
      box = now;
    }
    return box;
  };
  const emptyPane = () => page.locator('[data-testid="system-map-canvas"] .react-flow__pane').click({ position: { x: 20, y: 60 } });

  // 1. A new map from a template: one change; one Ctrl+Z takes the whole of it away.
  await page.locator('[data-testid="open-shelf"]').click();
  await page.locator('[data-testid="shelf-tab-system-map"]').click();
  // 新的白板: the name and the template in its dialog.
  await page.locator('[data-testid="wall-new-button"]').click();
  await page.locator('[data-testid="system-map-new-name"]').fill('核心循環');
  await page.locator('[data-testid="system-map-template"][data-template="loop"]').click();
  await page.locator('[data-testid="wall-new-make"]').click();
  const loopMap = await until(async () => (await api('GET', `/projects/${project.id}/system-maps`)).items.find((one) => one.name === '核心循環'), Boolean, 'the map made');
  const mapNow = (id = loopMap.id) => api('GET', `/system-maps/${id}`);
  const filled = await until(mapNow, (map) => map.nodes.length === 3 && map.edges.length === 3, 'the template on the map');
  assert.deepEqual(filled.nodes.map((one) => one.label).sort(), ['得到', '行動', '變強'].sort());
  assert.equal(filled.edges.find((one) => one.label === '再行動')?.to, filled.nodes.find((one) => one.label === '行動').id, '變強 →(再行動)→ 行動');
  assert.equal((await api('GET', `/system-maps/${loopMap.id}/changes`)).items.length, 1, 'one change');
  await page.locator('[data-testid="map-node"]').nth(2).waitFor();
  await settled(filled.nodes[0].id);
  await page.screenshot({ path: path.join(shotsDir, '72-board2rest-1366-template.png') });
  await emptyPane();
  await page.keyboard.press('Control+z');
  await until(mapNow, (map) => map.nodes.length === 0 && map.edges.length === 0, 'the template undone');
  passed('名稱「核心循環」, 範本「核心循環」, 新增結構圖: 行動 → 得到 → 變強 →(再行動)→ 行動 in one change; one Ctrl+Z takes all of it away');

  // 2. A member's sticky: a dashed suggestion with who suggested it; adopted (Ctrl+Z makes it a suggestion again), or taken away.
  const turn = await api('POST', `/projects/${project.id}/system-maps`, { name: '回合' });
  const made = await api('POST', `/system-maps/${turn.id}/changes`, {
    ops: [
      { op: 'add_node', ref: 'a', label: '出牌', note: '每次花 1 行動點', x: 0, y: 0 },
      { op: 'add_node', ref: 'b', label: '還有行動點？', x: 360, y: 0 },
      { op: 'add_edge', from: 'a', to: 'b' },
    ],
  });
  const [play, more] = [made.created.a, made.created.b];
  let version = (await mapNow(turn.id)).version;
  const stuck = (await api('POST', `/members/${member}/tools/amend_on_shelf`, { ref: `system-map:${turn.id}`, base_version: version, change: { ops: [{ op: 'add_node', ref: 's', label: '要不要先抽一張？', kind: 'sticky', near: play }, { op: 'add_node', ref: 't', label: '這格可以拿掉', kind: 'sticky', near: more }] }, why: '建議' })).result;
  assert.equal(stuck.result, 'in_force', JSON.stringify(stuck));
  await page.locator('[data-testid="system-map-back"]').click();
  await page.locator('[data-testid="wall-list-map"]', { hasText: '回合' }).locator('[data-testid="system-map-link"]').click();
  const suggestion = page.locator(`[data-testid="map-node"][data-id="${stuck.created.s}"]`);
  await suggestion.locator('[data-testid="map-sticky-by"]').waitFor();
  assert.equal(await suggestion.getAttribute('data-suggested'), 'true');
  assert.equal(await suggestion.locator('[data-testid="map-sticky-by"]').innerText(), '企劃 的建議');
  assert.equal(await suggestion.evaluate((el) => getComputedStyle(el).borderTopStyle), 'dashed');
  await settled(stuck.created.s);
  await page.screenshot({ path: path.join(shotsDir, '73-board2rest-1366-suggested-sticky.png') });
  await suggestion.locator('[data-testid="map-sticky-adopt"]').click();
  await until(() => mapNow(turn.id), (map) => map.nodes.find((one) => one.id === stuck.created.s).suggested === false, 'adopted');
  await page.locator(`[data-testid="map-node"][data-id="${stuck.created.s}"][data-suggested="false"]`).waitFor();
  assert.equal(await suggestion.locator('[data-testid="map-sticky-adopt"]').count(), 0, 'no buttons once adopted');
  await emptyPane();
  await page.keyboard.press('Control+z');
  await until(() => mapNow(turn.id), (map) => map.nodes.find((one) => one.id === stuck.created.s).suggested === true, 'a suggestion again');
  await page.locator(`[data-testid="map-node"][data-id="${stuck.created.t}"] [data-testid="map-sticky-drop"]`).click();
  await until(() => mapNow(turn.id), (map) => !map.nodes.some((one) => one.id === stuck.created.t), 'taken away');
  passed('企劃 puts up two stickies: dashed, "企劃 的建議"; 採納 makes one ordinary (Ctrl+Z: a suggestion again), 拿掉 takes the other away');

  // 3. Talk and votes: the member's comment and vote, the person's comment and vote; the hover card counts them.
  const beforeTalk = (await mapNow(turn.id)).version;
  await api('POST', `/members/${member}/tools/talk_about_map_node`, { ref: `system-map:${turn.id}`, node: play, text: '出牌太慢了', vote: 'for' });
  await nodeEl(play).click();
  const talk = page.locator('[data-testid="system-map-talk"]');
  await talk.locator('[data-testid="system-map-talk-item"]').first().waitFor();
  await talk.locator('[data-testid="system-map-talk-text"]').fill('我再想想');
  await talk.locator('[data-testid="system-map-talk-send"]').click();
  await until(() => talk.locator('[data-testid="system-map-talk-item"]').count(), (n) => n === 2, 'two comments');
  await talk.locator('[data-testid="system-map-vote-against"]').click();
  await talk.locator('[data-testid="system-map-vote-against"][aria-pressed="true"]').waitFor();
  assert.equal(await talk.locator('[data-testid="system-map-voted-for"]').innerText(), '贊成：企劃');
  assert.equal(await talk.locator('[data-testid="system-map-voted-against"]').innerText(), '反對：你');
  assert.equal((await mapNow(turn.id)).version, beforeTalk, 'talk and votes do not change the map');
  await page.screenshot({ path: path.join(shotsDir, '74-board2rest-1366-talk.png') });
  await emptyPane();
  const playBox = await settled(play);
  await page.mouse.move(playBox.x + playBox.width / 2, playBox.y + playBox.height / 2);
  await page.locator('[data-testid="map-hover-talk"]').waitFor();
  assert.equal(await page.locator('[data-testid="map-hover-talk"]').innerText(), '2 則討論、1 贊成、1 反對');
  passed('企劃: "出牌太慢了" and 贊成; you write "我再想想" and press 反對: 贊成：企劃, 反對：你; resting on 出牌: "2 則討論、1 贊成、1 反對"');

  // 4. Terms: added in the side column with nothing chosen; the hover card of a node using the word shows it; Ctrl+Z.
  await page.mouse.move(playBox.x + playBox.width / 2, playBox.y + playBox.height + 200);
  await page.locator('[data-testid="system-map-terms-toggle"]').click();
  await page.locator('[data-testid="system-map-term-word"]').fill('行動點');
  await page.locator('[data-testid="system-map-term-meaning"]').fill('每回合可以花的點數');
  await page.locator('[data-testid="system-map-term-add"]').click();
  await page.locator('[data-testid="system-map-term"][data-word="行動點"]').waitFor();
  const moreBox = await settled(more);
  await page.mouse.move(moreBox.x + moreBox.width / 2, moreBox.y + moreBox.height / 2);
  const terms = page.locator('[data-testid="map-hover-terms"]');
  await terms.waitFor();
  assert.ok((await terms.innerText()).includes('每回合可以花的點數'), await terms.innerText());
  await page.screenshot({ path: path.join(shotsDir, '75-board2rest-1366-terms.png') });
  await page.mouse.move(moreBox.x + moreBox.width / 2, moreBox.y + moreBox.height + 200);
  await page.keyboard.press('Control+z');
  await until(() => mapNow(turn.id), (map) => map.terms.length === 0, 'the term undone');
  passed('名詞（0）→ 行動點「每回合可以花的點數」: resting on 還有行動點？ shows it; Ctrl+Z takes it back');

  // 5. The icon card: from the right-click menu, then a picture chosen in the side column.
  await nodeEl(more).click({ button: 'right' });
  await page.locator('[data-testid="map-menu-shape-card"]').click();
  await until(() => mapNow(turn.id), (map) => map.nodes.find((one) => one.id === more).shape === 'card', 'the card saved');
  await page.locator('[data-testid="system-map-icon"][data-icon="gear"]').click();
  await until(() => mapNow(turn.id), (map) => map.nodes.find((one) => one.id === more).icon === 'gear', 'the gear');
  await page.locator(`[data-testid="map-node"][data-id="${more}"][data-shape="card"][data-icon="gear"] .sticker__art`).waitFor();
  await settled(more);
  await page.screenshot({ path: path.join(shotsDir, '76-board2rest-1366-icon-card.png') });
  passed('right-click on 還有行動點？ → 改成圖示卡, then 齒輪 in the side column: saved and drawn as a card with the gear over its name');

  // 6. A crowded column: offered, not done; framed and folded when asked; Ctrl+Z; 不用 hides the offer.
  const crowd = await api('POST', `/projects/${project.id}/system-maps`, { name: '一大欄' });
  await api('POST', `/system-maps/${crowd.id}/changes`, { ops: Array.from({ length: 14 }, (_, n) => ({ op: 'add_node', label: `卡 ${n + 1}`, x: 0, y: n * 80 })) });
  await page.locator('[data-testid="system-map-back"]').click();
  await page.locator('[data-testid="wall-list-map"]', { hasText: '一大欄' }).locator('[data-testid="system-map-link"]').click();
  const offer = page.locator('[data-testid="system-map-crowded"]');
  await offer.waitFor();
  assert.equal(await offer.evaluate((el) => el.firstChild.textContent), '第 1 欄有 14 個節點，要框成一組收起來嗎？');
  assert.equal((await mapNow(crowd.id)).groups.length, 0, 'offered only');
  await page.screenshot({ path: path.join(shotsDir, '77-board2rest-1366-crowded.png') });
  await page.locator('[data-testid="system-map-crowded-fold"]').click();
  const folded = await until(() => mapNow(crowd.id), (map) => map.groups.length === 1, 'the group');
  assert.deepEqual([folded.groups[0].label, folded.groups[0].collapsed], ['第 1 欄', true]);
  await until(() => offer.count(), (n) => n === 0, 'no offer once folded');
  await emptyPane();
  await page.keyboard.press('Control+z');
  await until(() => mapNow(crowd.id), (map) => map.groups.length === 0, 'the fold undone');
  await offer.waitFor();
  await page.locator('[data-testid="system-map-crowded-no"]').click();
  await until(() => offer.count(), (n) => n === 0, 'the offer gone after 不用');
  passed('14 nodes in one column: "第 1 欄有 14 個節點…" offered, nothing changed; 框成一組收起來 makes "第 1 欄" folded; Ctrl+Z; 不用 hides the offer');
  console.log(`${step} checks passed.`);
} catch (error) {
  exitCode = 1;
  console.error(error);
  console.log('FAILED');
} finally {
  await app?.close().catch(() => undefined);
}
process.exit(exitCode);
