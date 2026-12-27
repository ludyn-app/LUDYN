// Checks the napkin (手繪紙) with the mouse and keyboard: made from a pile's door, drawn on, saved by itself after a
// pause, a member's suggestion beside a box, adopted as writing on the napkin, a suggestion whose box was deleted
// gathered in the corner, the picture on the scrap, the .excalidraw export, and no request to any address but LUDYN's
// own the whole time.
//
//   node scripts/smoke-napkin.mjs [--shots <folder>]
//
// No CLI is used; the member's note goes through the development entry of the member tools.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import os from 'node:os';
import path from 'node:path';
import { parseArgs } from 'node:util';
import { electron } from './lib/electron.mjs';
import { skipsStepOnFormalBuild } from './lib/build-kind.mjs';
import { backToFirstScreen } from './lib/first-screen.mjs';
import { standInClis } from './lib/stand-ins.mjs';

const root = path.resolve(import.meta.dirname, '..');
const { values: options } = parseArgs({ options: { shots: { type: 'string' } } });
const shotsDir = path.resolve(root, options.shots ?? path.join(os.tmpdir(), 'ludyn-napkin'));
mkdirSync(shotsDir, { recursive: true });
const workDir = mkdtempSync(path.join(os.tmpdir(), 'smoke-napkin-'));
const profile = path.join(workDir, 'profile');
const projectDir = path.join(workDir, 'harbor-game');
const saveDir = path.join(workDir, 'saved');
mkdirSync(projectDir, { recursive: true });
mkdirSync(saveDir, { recursive: true });
spawnSync('git', ['init', '-q', '-b', 'main'], { cwd: projectDir });
mkdirSync(profile, { recursive: true });
standInClis(workDir, profile);
const env = { ...process.env, LOCALAPPDATA: path.join(workDir, 'localappdata'), LUDYN_TEST_SAVE_DIR: saveDir };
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

let app;
let exitCode = 0;
try {
  app = await electron.launch({ executablePath: createRequire(import.meta.url)('electron'), args: [root, `--profile=${profile}`], env, timeout: 60_000 });
  const page = await app.firstWindow({ timeout: 30_000 });
  // Every address the window asks for, the whole run.
  const asked = [];
  page.on('request', (request) => asked.push(request.url()));
  await page.locator('[data-testid="connection"][data-state="live"][data-ready="true"]').waitFor({ timeout: 20_000 });
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setBounds({ x: 20, y: 10, width: 1366, height: 768 }));
  const access = await page.evaluate(() => window.ludynShell.getApiAccess());
  const api = async (method, route, body) => (await fetch(access.baseUrl + route, { method, headers: { Authorization: `Bearer ${access.token}`, 'Content-Type': 'application/json' }, body: body ? JSON.stringify(body) : undefined })).json();
  const picture = (napkinId) => fetch(`${access.baseUrl}/napkins/${napkinId}/picture`, { headers: { Authorization: `Bearer ${access.token}` } });
  // The folder picker answers with the project; the save dialog answers with the test folder (a formal build has no
  // test save folder of its own).
  await app.evaluate(({ dialog }, { chosen, saved }) => {
    dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [chosen] });
    dialog.showSaveDialog = async (_window, options) => ({ canceled: false, filePath: `${saved}/${options.defaultPath}` });
  }, { chosen: projectDir, saved: saveDir.replaceAll('\\', '/') });
  await page.locator('[data-testid="add-project"]').click();
  await backToFirstScreen(page);
  const project = (await api('GET', '/projects')).items[0];
  await api('POST', `/projects/${project.id}/piles`, { name: '戰鬥系統' });
  const member = (await api('POST', `/projects/${project.id}/members`, { roleId: 'designer', name: '企劃', cli: 'claude-code' })).id;
  const napkinNow = async () => (await api('GET', `/projects/${project.id}/napkins`)).items[0];
  const full = async () => api('GET', `/napkins/${(await napkinNow()).id}`);
  const pile = page.locator('[data-testid="pile"][data-name="戰鬥系統"]');

  // 1. The door beside the pile's "+".
  await page.locator('[data-testid="open-bench"]').click();
  await pile.waitFor();
  const door = pile.locator('[data-testid="pile-new-napkin"]');
  assert.equal(await door.innerText(), '畫一張手繪紙');
  await door.click();
  await page.locator('[data-testid="napkin-page"] .excalidraw').waitFor({ timeout: 20_000 });
  const made = await until(napkinNow, Boolean, 'the napkin');
  assert.equal(made.title, '手繪紙');
  // No way to the online library: its button is not shown.
  assert.equal(await page.locator('[data-testid="napkin-page"] .default-sidebar-trigger').isVisible(), false, 'the library button hidden');
  passed('戰鬥系統 → 畫一張手繪紙: the napkin opens with the drawing component, and core has it; the online library\'s button is not shown');

  // 2. A box with writing in it, and a free line of writing; saved by itself after the pause.
  const paper = await page.locator('[data-testid="napkin-paper"] canvas.interactive').boundingBox();
  const at = (x, y) => ({ x: paper.x + x, y: paper.y + y });
  // A spot near the paper's bottom left, kept inside however tall the paper is: a notice at the top (such as a taken
  // shortcut key, which is LUDYN's own behaviour and stays) makes it shorter.
  const lowLeft = () => at(120, Math.min(560, paper.height - 30));
  await page.mouse.click(at(400, 300).x, at(400, 300).y);
  await page.keyboard.press('r');
  const from = at(260, 160);
  await page.mouse.move(from.x, from.y);
  await page.mouse.down();
  await page.mouse.move(from.x + 180, from.y + 90, { steps: 8 });
  await page.mouse.up();
  await page.keyboard.press('Enter');
  await page.keyboard.type('出牌');
  await page.keyboard.press('Escape');
  await page.keyboard.press('Escape');
  await page.keyboard.press('t');
  await page.mouse.click(at(560, 380).x, at(560, 380).y);
  await page.keyboard.type('記得洗牌');
  await page.keyboard.press('Escape');
  const typedAt = Date.now();
  await page.locator('[data-testid="napkin-state"][data-state="waiting"]').waitFor({ timeout: 3000 });
  await page.locator('[data-testid="napkin-state"][data-state="saved"]').waitFor({ timeout: 8000 });
  const savedAfter = Date.now() - typedAt;
  let napkin = await until(full, (one) => one.scene.elements.filter((element) => element.type === 'text').length === 2, 'two pieces of writing saved');
  const box = napkin.scene.elements.find((element) => element.type === 'rectangle');
  assert.ok(box, 'the box saved');
  assert.ok(napkin.scene.elements.some((element) => element.type === 'text' && element.text === '出牌' && element.containerId === box.id), 'the writing is in the box');
  assert.equal(napkin.version, 1);
  await until(() => picture(napkin.id).then((response) => response.status), (status) => status === 200, 'the picture');
  assert.ok(savedAfter >= 2000, `saved ${savedAfter} ms after the last key, not before the pause`);
  await page.screenshot({ path: path.join(shotsDir, '70-napkin-drawn.png') });
  passed(`a box with 出牌 in it and 記得洗牌 beside it: 停筆後就存, then 已存 (${savedAfter} ms after the last key); version 1; the picture is there`);

  // 3. A member reads it and sticks a suggestion beside the box; it shows beside the box once the napkin is opened again.
  const looked = (await api('POST', `/members/${member}/tools/look_at_napkin`, { ref: `napkin:${napkin.id}` })).result;
  assert.deepEqual(looked.shapes.map((shape) => shape.says), ['出牌']);
  const stuck = (await api('POST', `/members/${member}/tools/stick_note_on_napkin`, { ref: `napkin:${napkin.id}`, near_elements: [box.id], text: '出牌之後要不要先抽一張？' })).result;
  assert.equal(stuck.result, 'stuck', JSON.stringify(stuck));
  const sameScene = JSON.stringify((await full()).scene) === JSON.stringify(napkin.scene);
  assert.ok(sameScene, 'the scene is the same after the note');
  await page.locator('[data-testid="napkin-close"]').click();
  await pile.locator('[data-testid="scrap-napkin"]').click();
  const note = page.locator('[data-testid="napkin-note"]');
  await note.waitFor({ timeout: 20_000 });
  const noteBox = await note.boundingBox();
  assert.ok(noteBox.x >= from.x + 150 && Math.abs(noteBox.y - from.y) < 60, `beside the box: ${JSON.stringify(noteBox)} (box from ${JSON.stringify(from)})`);
  await page.screenshot({ path: path.join(shotsDir, '71-napkin-note.png') });
  passed('the member reads 出牌 in a box and sticks 出牌之後要不要先抽一張？ beside it; the scene is unchanged; opened again, the note is beside the box');

  // 4. Adopted: it becomes writing on the napkin; the note is gone.
  await note.locator('[data-testid="napkin-note-adopt"]').click();
  napkin = await until(full, (one) => one.scene.elements.some((element) => element.type === 'text' && element.text === '出牌之後要不要先抽一張？') && one.notes.length === 0, 'the adopted note written on the napkin');
  assert.equal(await note.count(), 0);
  passed('採納: the words are now writing on the napkin, and the note is settled');

  // 5. A note whose box is deleted: gathered in the corner.
  await api('POST', `/members/${member}/tools/stick_note_on_napkin`, { ref: `napkin:${napkin.id}`, near_elements: [box.id], text: '這格可以拿掉' });
  await page.locator('[data-testid="napkin-close"]').click();
  await pile.locator('[data-testid="scrap-napkin"]').click();
  await note.waitFor({ timeout: 20_000 });
  await page.mouse.click(from.x + 4, from.y + 45);
  await page.keyboard.press('Delete');
  await page.locator('[data-testid="napkin-orphans"] [data-testid="napkin-note"]').waitFor();
  await page.screenshot({ path: path.join(shotsDir, '72-napkin-orphan.png') });
  await page.locator('[data-testid="napkin-orphans"] [data-testid="napkin-note-drop"]').click();
  await until(full, (one) => one.notes.length === 0 && !one.scene.elements.some((element) => element.id === box.id), 'the box deleted and the note taken away');
  passed('the box deleted: its note moves to 原本指的東西已經刪掉的建議 in the corner; 拿掉 settles it');

  // 6. The export, then the picture on the scrap. The export needs the development build's test save folder (the formal
  // build asks where in the system's own dialog, which a smoke cannot answer).
  let exported = 'export skipped on the formal build';
  if (!skipsStepOnFormalBuild('6, 匯出 .excalidraw', 'the test save folder')) {
    await page.locator('[data-testid="napkin-export-file"]').click();
    const file = await until(() => { try { return JSON.parse(readFileSync(path.join(saveDir, '手繪紙.excalidraw'), 'utf8')); } catch { return null; } }, Boolean, 'the exported file');
    assert.equal(file.type, 'excalidraw');
    napkin = await full();
    assert.deepEqual(file.elements.map((element) => element.id).sort(), napkin.scene.elements.map((element) => element.id).sort());
    exported = `匯出 .excalidraw: a file of type excalidraw with the same ${file.elements.length} elements`;
  }
  await page.locator('[data-testid="napkin-close"]').click();
  await pile.locator('[data-testid="scrap-napkin-picture"]').waitFor();
  await page.screenshot({ path: path.join(shotsDir, '73-napkin-on-the-scrap.png') });
  passed(`${exported}; closed, the scrap in 戰鬥系統 shows the napkin's picture`);

  // 6b. Left from the side within a second of the last stroke, without 關閉: what was drawn is saved all the same, and
  // is there when the napkin is opened again.
  await pile.locator('[data-testid="scrap-napkin"]').click();
  await page.locator('[data-testid="napkin-page"] .excalidraw').waitFor({ timeout: 20_000 });
  await page.locator('[data-testid="napkin-state"][data-state="saved"]').waitFor();
  await page.mouse.click(lowLeft().x, lowLeft().y); // the keyboard to the paper, as in 2
  await page.keyboard.press('t');
  await page.mouse.click(at(300, 460).x, at(300, 460).y);
  await page.keyboard.type('換頁前');
  await page.keyboard.press('Escape');
  const leftAt = Date.now();
  await page.locator('[data-testid="napkin-state"][data-state="waiting"]').waitFor({ timeout: 3000 });
  await page.locator('[data-testid="open-crew"]').click();
  const leftAfter = Date.now() - leftAt;
  assert.ok(leftAfter < 1000, `left ${leftAfter} ms after the last key, within the second`);
  const hasIt = (one) => one.scene.elements.some((element) => element.type === 'text' && element.text === '換頁前' && !element.isDeleted);
  await until(full, hasIt, 'the writing made just before leaving, saved', 5000);
  await page.locator('[data-testid="open-bench"]').click();
  await pile.locator('[data-testid="scrap-napkin"]').click();
  await page.locator('[data-testid="napkin-page"] .excalidraw').waitFor({ timeout: 20_000 });
  await page.locator('[data-testid="napkin-state"][data-state="saved"]').waitFor();
  assert.ok(hasIt(await full()), 'still there after opening it again');
  await page.locator('[data-testid="napkin-close"]').click();
  passed(`換頁前 written, then 隊員 in the side ${leftAfter} ms later (no 關閉): saved as the page went away, and still there when opened again`);

  // 7. Nothing went anywhere but LUDYN's own window files and its local service.
  const outside = asked.filter((url) => !/^(ludyn-ui:\/\/app\/|http:\/\/127\.0\.0\.1:|ws:\/\/127\.0\.0\.1:|data:|blob:|devtools:|chrome-extension:)/.test(url));
  assert.deepEqual(outside, [], 'no outside address');
  passed(`${asked.length} requests the whole time, all to LUDYN's own files and service: none to a CDN or any other address`);

  // 8. The window closed within a second of the last stroke: main waits for the page to send it before core stops.
  // LUDYN is started again on the same data to look.
  await pile.locator('[data-testid="scrap-napkin"]').click();
  await page.locator('[data-testid="napkin-page"] .excalidraw').waitFor({ timeout: 20_000 });
  await page.locator('[data-testid="napkin-state"][data-state="saved"]').waitFor();
  await page.mouse.click(lowLeft().x, lowLeft().y); // the keyboard to the paper, as in 2
  await page.keyboard.press('t');
  await page.mouse.click(at(300, Math.min(520, paper.height - 60)).x, at(300, 520).y);
  await page.keyboard.type('關窗前');
  await page.keyboard.press('Escape');
  const closedAt = Date.now();
  await page.locator('[data-testid="napkin-state"][data-state="waiting"]').waitFor({ timeout: 3000 });
  const napkinId = (await napkinNow()).id;
  const ended = new Promise((resolve) => app.process().once('exit', resolve));
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].close());
  const closedAfter = Date.now() - closedAt;
  await ended;
  app = await electron.launch({ executablePath: createRequire(import.meta.url)('electron'), args: [root, `--profile=${profile}`], env, timeout: 60_000 });
  const again = await app.firstWindow({ timeout: 30_000 });
  await again.locator('[data-testid="connection"][data-state="live"][data-ready="true"]').waitFor({ timeout: 20_000 });
  const access2 = await again.evaluate(() => window.ludynShell.getApiAccess());
  const reopened = await (await fetch(`${access2.baseUrl}/napkins/${napkinId}`, { headers: { Authorization: `Bearer ${access2.token}` } })).json();
  assert.ok(reopened.scene.elements.some((element) => element.type === 'text' && element.text === '關窗前' && !element.isDeleted), 'written before the window closed, saved');
  passed(`關窗前 written, the window closed ${closedAfter} ms later: started again, the napkin has it`);
  console.log(`${step} checks passed.`);
} catch (error) {
  exitCode = 1;
  console.error(error);
  console.log('FAILED');
} finally {
  await app?.close().catch(() => undefined);
}
process.exit(exitCode);
