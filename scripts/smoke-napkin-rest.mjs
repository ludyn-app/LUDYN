// Checks the napkin's remaining three with the mouse and keyboard: renamed on its page in the middle of drawing, every
// save going through and the scrap following the name; a system map grown from it through the side seat (the stand-in
// CLI), previewed, then made and opened on the Shelf; and the napkin embedded in a wiki block, chosen from the picker,
// shown with its picture, opened from there, and said to be gone once deleted.
//
//   node scripts/smoke-napkin-rest.mjs [--shots <folder>]
//
// Only the stand-in CLI is used (scripts/lib/stand-ins.mjs); no real CLI, no quota.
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
const shotsDir = path.resolve(root, options.shots ?? path.join(os.tmpdir(), 'ludyn-napkin-rest'));
mkdirSync(shotsDir, { recursive: true });
const workDir = mkdtempSync(path.join(os.tmpdir(), 'smoke-napkin-rest-'));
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
const until = async (read, accept, what, ms = 8000) => {
  let last;
  for (const end = Date.now() + ms; Date.now() < end; await sleep(150)) if (accept((last = await read()))) return last;
  throw new Error(`Timed out waiting for ${what}. Last: ${JSON.stringify(last)?.slice(0, 600)}`);
};

// A drawing made through the API (the drawing component fills in what an element leaves out when it loads one).
const element = (fields) => ({ angle: 0, strokeColor: '#1e1e1e', backgroundColor: 'transparent', fillStyle: 'solid', strokeWidth: 2, roughness: 1, opacity: 100, groupIds: [], seed: 1, version: 1, versionNonce: 1, isDeleted: false, boundElements: null, updated: 1, link: null, locked: false, width: 160, height: 80, x: 0, y: 0, ...fields });
const box = (id, x, y, textId, arrowId) => element({ id, type: 'rectangle', x, y, boundElements: [{ id: textId, type: 'text' }, { id: arrowId, type: 'arrow' }] });
const words = (id, text, containerId, x, y) => element({ id, type: 'text', text, originalText: text, containerId, x: x + 30, y: y + 28, width: 100, height: 25, fontSize: 20, fontFamily: 5, textAlign: 'center', verticalAlign: 'middle', lineHeight: 1.25 });
const arrow = (id, from, to, x, y, length) => element({ id, type: 'arrow', x, y, width: length, height: 0, points: [[0, 0], [length, 0]], startBinding: { elementId: from, focus: 0, gap: 4 }, endBinding: { elementId: to, focus: 0, gap: 4 } });

let app;
let failedPage;
let exitCode = 0;
try {
  app = await electron.launch({ executablePath: createRequire(import.meta.url)('electron'), args: [root, `--profile=${profile}`], env, timeout: 60_000 });
  const page = await app.firstWindow({ timeout: 30_000 });
  failedPage = page;
  await page.locator('[data-testid="connection"][data-state="live"][data-ready="true"]').waitFor({ timeout: 20_000 });
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setBounds({ x: 20, y: 10, width: 1366, height: 768 }));
  const access = await page.evaluate(() => window.ludynShell.getApiAccess());
  const api = async (method, route, body) => {
    const response = await fetch(access.baseUrl + route, { method, headers: { Authorization: `Bearer ${access.token}`, 'Content-Type': 'application/json' }, body: body ? JSON.stringify(body) : undefined });
    return response.status === 204 ? null : response.json();
  };
  await app.evaluate(({ dialog }, chosen) => {
    dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [chosen] });
  }, projectDir);
  await page.locator('[data-testid="add-project"]').click();
  await backToFirstScreen(page);
  const project = (await api('GET', '/projects')).items[0];
  const pileId = (await api('POST', `/projects/${project.id}/piles`, { name: '戰鬥系統' })).id;
  const made = await api('POST', `/projects/${project.id}/napkins`, { title: '回合', pileId });
  await api('PUT', `/napkins/${made.id}`, {
    base_revision: 0,
    scene: { type: 'excalidraw', version: 2, source: 'smoke', elements: [box('s', 120, 120, 's-t', 'ar'), words('s-t', '開始回合', 's', 120, 120), box('p', 420, 120, 'p-t', 'ar'), words('p-t', '出牌', 'p', 420, 120), arrow('ar', 's', 'p', 284, 160, 132)], appState: {}, files: {} },
  });
  const full = () => api('GET', `/napkins/${made.id}`);
  const pile = page.locator('[data-testid="pile"][data-name="戰鬥系統"]');
  // Every save of the drawing the page sends, with its answer.
  const saves = [];
  page.on('response', (response) => {
    if (response.request().method() === 'PUT' && new URL(response.url()).pathname === `/napkins/${made.id}`) saves.push(response.status());
  });

  // 1. Drawn on, renamed at once (the stroke still waiting), drawn on again: every save goes through.
  await page.locator('[data-testid="open-bench"]').click();
  await pile.locator('[data-testid="scrap-napkin"]').click();
  await page.locator('[data-testid="napkin-page"] .excalidraw').waitFor({ timeout: 20_000 });
  await page.locator('[data-testid="napkin-state"][data-state="saved"]').waitFor();
  const paper = await page.locator('[data-testid="napkin-paper"] canvas.interactive').boundingBox();
  const at = (x, y) => ({ x: paper.x + x, y: paper.y + y });
  const write = async (x, y, text) => {
    await page.mouse.click(at(800, 80).x, at(800, 80).y); // the keyboard to the paper (clear of the tool and style panels)
    await page.keyboard.press('t');
    await page.mouse.click(at(x, y).x, at(x, y).y);
    await page.keyboard.type(text);
    await page.keyboard.press('Escape');
  };
  await write(420, 440, '先抽一張');
  await page.locator('[data-testid="napkin-state"][data-state="waiting"]').waitFor({ timeout: 3000 });
  await page.locator('[data-testid="napkin-title"]').click();
  const field = page.locator('[data-testid="napkin-title-input"]');
  assert.equal(await field.getAttribute('placeholder'), '手繪紙的名稱');
  await field.fill('回合流程');
  await page.screenshot({ path: path.join(shotsDir, '80-napkin-rename-field.png') });
  await field.press('Enter');
  await page.locator('[data-testid="napkin-title"]').filter({ hasText: '回合流程' }).waitFor();
  await page.locator('[data-testid="napkin-state"][data-state="saved"]').waitFor({ timeout: 8000 });
  await write(680, 440, '棄一張');
  await page.locator('[data-testid="napkin-state"][data-state="waiting"]').waitFor({ timeout: 3000 });
  await page.locator('[data-testid="napkin-state"][data-state="saved"]').waitFor({ timeout: 8000 });
  let napkin = await until(full, (one) => one.scene.elements.some((e) => e.type === 'text' && e.text === '棄一張'), 'the third stroke saved');
  const texts = napkin.scene.elements.filter((e) => e.type === 'text' && !e.isDeleted).map((e) => e.text).sort();
  assert.equal(napkin.title, '回合流程');
  assert.deepEqual(texts, ['先抽一張', '出牌', '棄一張', '開始回合'].sort());
  assert.ok(saves.length >= 2 && saves.every((status) => status === 200), `every save went through: ${JSON.stringify(saves)}`);
  await page.screenshot({ path: path.join(shotsDir, '81-napkin-renamed.png') });
  passed(`先抽一張 written, renamed 回合流程 while it waited, 棄一張 written: ${saves.length} saves (the first stroke went with the name), all 200, none behind; the napkin has the name and all four pieces of writing`);

  // 2. The scrap in the pile shows the new name.
  await page.locator('[data-testid="napkin-close"]').click();
  await until(() => pile.innerText(), (text) => text.includes('回合流程'), 'the scrap renamed');
  passed('closed: the scrap in 戰鬥系統 says 回合流程');

  // 3. "Grow a system map": the stand-in Claude Code reads the writing and proposes; the preview, then made and opened.
  await pile.locator('[data-testid="scrap-napkin"]').click();
  await page.locator('[data-testid="napkin-page"] .excalidraw').waitFor({ timeout: 20_000 });
  await page.locator('[data-testid="napkin-grow"]').click();
  const panel = page.locator('[data-testid="napkin-grow-panel"]');
  await panel.waitFor();
  await until(() => panel.innerText(), (text) => text.includes('Claude Code') && text.includes('額度'), 'the ask, with the CLI and its quota');
  // The Antigravity CLI is listed but cannot be chosen, with the reason (the side seat must be read-only).
  assert.equal(await panel.locator('[data-testid="napkin-grow-cli-antigravity"]').isDisabled(), true);
  assert.match(await panel.locator('[data-testid="napkin-grow-no-antigravity"]').innerText(), /不能當臨時席/);
  await page.screenshot({ path: path.join(shotsDir, '82-napkin-grow-ask.png') });
  await panel.locator('[data-testid="napkin-grow-start"]').click();
  await page.locator('[data-testid="napkin-grow-panel"][data-state="ready"]').waitFor({ timeout: 30_000 });
  const listed = await panel.locator('[data-testid="napkin-grow-nodes"] li').allInnerTexts();
  assert.deepEqual([...listed].sort(), texts);
  assert.match(await panel.locator('[data-testid="napkin-grow-edges"]').innerText(), /開始回合 → 出牌/);
  assert.equal(await panel.locator('[data-testid="napkin-grow-sketch"] rect').count(), listed.length, 'the small picture has every node');
  assert.equal(await panel.locator('[data-testid="napkin-grow-sketch"] line').count(), 1);
  assert.equal((await api('GET', `/projects/${project.id}/system-maps`)).items.length, 0, 'nothing made yet');
  await page.screenshot({ path: path.join(shotsDir, '83-napkin-grow-preview.png') });
  passed(`長出結構圖 → Antigravity listed but not choosable, with the reason → Claude Code (stand-in) → 開始: the preview names ${listed.length} nodes and 開始回合 → 出牌, with the small picture laid out as it will be; no map made yet`);

  await panel.locator('[data-testid="napkin-grow-build"]').click();
  await page.locator('[data-testid="shelf-tab-system-map"][aria-current="true"]').waitFor({ timeout: 10_000 });
  const maps = await until(() => api('GET', `/projects/${project.id}/system-maps`), (body) => body.items.length === 1, 'the map made');
  const map = await api('GET', `/system-maps/${maps.items[0].id}`);
  assert.equal(map.name, '回合流程的結構');
  assert.deepEqual(map.nodes.map((node) => node.label).sort(), texts);
  assert.equal(map.edges.length, 1);
  const changes = (await api('GET', `/system-maps/${map.id}/changes`)).items;
  assert.deepEqual(changes.map((change) => change.authorKind), ['user'], 'one change, by the person');
  await page.locator('.react-flow__node').first().waitFor({ timeout: 10_000 });
  await sleep(600);
  await page.screenshot({ path: path.join(shotsDir, '84-napkin-grown-map.png') });
  passed(`建成結構圖: the Shelf opens 結構圖 on 回合流程的結構 with ${map.nodes.length} nodes and 1 edge, one change by the person`);

  // 4. A wiki block: the napkin chosen from the picker, its picture and name; it opens the napkin.
  const wikiPage = (await api('POST', `/projects/${project.id}/wiki`, { titleZh: '戰鬥', titleEn: 'Combat' })).id;
  // The map opened on the whiteboard page, over the Shelf: ← back to it first.
  await page.locator('[data-testid="system-map-back"]').click();
  await page.locator('[data-testid="shelf-tab-wiki"]').click();
  await page.locator('[data-testid="wiki-page-link"]').filter({ hasText: '戰鬥' }).click();
  await page.locator('[data-testid="wiki-add-block"]').click();
  const adding = page.locator('[data-testid="wiki-new-block"]');
  await adding.locator('select').first().selectOption('embed');
  const groups = () => adding.locator('[data-testid="wiki-embed-pick"] optgroup').evaluateAll((all) => all.map((group) => group.label));
  await until(groups, (labels) => JSON.stringify(labels) === JSON.stringify(['結構圖', '手繪紙']), 'the picker with 結構圖 and 手繪紙');
  await adding.locator('[data-testid="wiki-embed-pick"]').selectOption(`napkin:${made.id}`);
  await adding.locator('[data-testid="wiki-new-block-save"]').click();
  const embedded = page.locator('[data-testid="wiki-embed-napkin"]');
  await embedded.locator('img').waitFor({ timeout: 10_000 });
  assert.match(await embedded.innerText(), /手繪紙：回合流程/);
  await page.screenshot({ path: path.join(shotsDir, '85-wiki-napkin-embed.png') });
  passed('百科 戰鬥 → 新增區塊 → 嵌入: the picker has 結構圖 and 手繪紙; the block shows the napkin\'s picture and 手繪紙：回合流程');

  await embedded.click();
  await page.locator('[data-testid="napkin-page"] .excalidraw').waitFor({ timeout: 20_000 });
  assert.equal(await page.locator('[data-testid="napkin-title"]').innerText(), '回合流程');
  await page.locator('[data-testid="napkin-close"]').click();
  await embedded.waitFor();
  passed('clicked: the napkin opens over the Shelf; 關閉 goes back to the wiki page');

  // 5. The napkin deleted: the block says so.
  await api('DELETE', `/napkins/${made.id}`);
  await page.locator('[data-testid="shelf-tab-lessons"]').click();
  await page.locator('[data-testid="shelf-tab-wiki"]').click();
  await page.locator('[data-testid="wiki-page-link"]').filter({ hasText: '戰鬥' }).click();
  await page.locator('[data-testid="wiki-embed-napkin-gone"]').waitFor({ timeout: 10_000 });
  assert.equal(await page.locator('[data-testid="wiki-embed-napkin-gone"]').innerText(), '這張手繪紙已經刪掉了');
  await page.screenshot({ path: path.join(shotsDir, '86-wiki-napkin-gone.png') });
  passed('the napkin deleted: the block says 這張手繪紙已經刪掉了');
  console.log(`${step} checks passed.`);
} catch (error) {
  exitCode = 1;
  console.error(error);
  await failedPage?.screenshot({ path: path.join(shotsDir, 'failed.png') }).catch(() => undefined);
  console.log('FAILED');
} finally {
  await app?.close().catch(() => undefined);
}
process.exit(exitCode);
