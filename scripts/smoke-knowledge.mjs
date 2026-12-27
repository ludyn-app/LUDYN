// The lesson map by meaning, and the knowledge graph's quests and code (handover priorities 5-1, 5-2, 9). No model: the
// vectors are written into the database, as a model would have left them.
//   node scripts/smoke-knowledge.mjs [--shots <folder>]
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { parseArgs } from 'node:util';
import { electron } from './lib/electron.mjs';
import { standInClis } from './lib/stand-ins.mjs';
import { mapStill } from './lib/lesson-map.mjs';
import { toProject } from './lib/new-look.mjs';

const root = path.resolve(import.meta.dirname, '..');
const { values: options } = parseArgs({ options: { shots: { type: 'string' } } });
const work = mkdtempSync(path.join(os.tmpdir(), 'ludyn-knowledge-'));
const shotsDir = path.resolve(root, options.shots ?? path.join(work, 'shots'));
const profile = path.join(work, 'profile');
const game = path.join(work, 'game');
for (const folder of [shotsDir, profile, game, path.join(work, 'local')]) mkdirSync(folder, { recursive: true });
standInClis(work, profile);
const env = { ...process.env, LOCALAPPDATA: path.join(work, 'local') };
delete env.ELECTRON_RENDERER_URL;
let step = 0;
const passed = (text) => console.log(`  ok ${String(++step).padStart(2)}  ${text}`);
let exitCode = 0;
let app;
let win;
let api;
const $ = (id) => win.locator(`[data-testid="${id}"]`);
const shot = (name) => win.screenshot({ path: path.join(shotsDir, `${name}.png`) });
const until = async (read, what, ms) => {
  const end = Date.now() + ms;
  for (;;) {
    const got = await read();
    if (got) return got;
    if (Date.now() > end) throw new Error(`timed out: ${what}`);
    await new Promise((resolve) => setTimeout(resolve, 200));
  }
};
const live = () => win.locator('[data-testid="connection"][data-state="live"][data-ready="true"]').waitFor({ timeout: 30_000 });
async function launch() {
  app = await electron.launch({ executablePath: createRequire(import.meta.url)('electron'), args: [root, `--profile=${profile}`], env, timeout: 60_000 });
  win = await app.firstWindow({ timeout: 30_000 });
  await live();
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setContentSize(1366, 768));
  const access = await win.evaluate(() => window.ludynShell.getApiAccess());
  api = async (method, route, body) => {
    const response = await fetch(access.baseUrl + route, { method, headers: { Authorization: `Bearer ${access.token}`, 'Content-Type': 'application/json' }, body: body === undefined ? undefined : JSON.stringify(body) });
    const text = await response.text();
    if (!response.ok) throw new Error(`${method} ${route} -> ${response.status} ${text}`);
    return text ? JSON.parse(text) : null;
  };
}
const size = async (width, height) => {
  await app.evaluate(({ BrowserWindow }, [w, h]) => BrowserWindow.getAllWindows()[0].setContentSize(w, h), [width, height]);
  await new Promise((resolve) => setTimeout(resolve, 500));
};
const SPACE = 'qwen3-embedding-0.6b|int8|1024|last-token-l2';
const vector = (g, n) => {
  const out = new Float32Array(1024);
  out[g] = 1;
  out[100 + g * 40 + (n % 40)] = 0.35;
  const length = Math.hypot(...out);
  return new Uint8Array(out.map((value) => value / length).buffer);
};
const fills = () => win.evaluate(() => ({ rail: getComputedStyle(document.querySelector('.rail')).display, top: Boolean(document.querySelector('.holdall')?.offsetParent), width: document.querySelector('.graph__canvasWrap, .lessonmap__stage').getBoundingClientRect().width }));
try {
  const put = (name, text) => {
    mkdirSync(path.join(game, path.dirname(name)), { recursive: true });
    writeFileSync(path.join(game, name), text);
  };
  put('Save/SaveManager.cs', 'public class SaveManager {\n  public void Save() { Toast.Show(); }\n  public void Load(int slot) { SaveData.FromJson(); }\n}\n');
  put('Save/SaveData.cs', 'public class SaveData {\n  public static void FromJson() {}\n}\n');
  put('UI/Toast.cs', 'public class Toast {\n  public static void Show() {}\n}\n');
  put('made/Gone.cs', 'public class Gone {}\n');
  put('.gitignore', 'made/\n');
  execFileSync('git', ['init', '-q'], { cwd: game });
  await launch();
  await api('PATCH', '/settings?scope=global', { values: { 'language.interface': 'zh-TW' } });
  const project = await api('POST', '/projects', { folderPath: game });
  await api('PATCH', `/projects/${project.id}`, { name: '星塵小鎮', isOpen: true });
  const member = await api('POST', `/projects/${project.id}/members`, { roleId: 'engineer', cli: 'claude-code', name: '阿澈' });
  const open = async (tab) => {
    await toProject(win);
    await $('open-shelf').click();
    await $(`shelf-tab-${tab}`).click();
  };
  const names = ['存檔', '戰鬥', '關卡', '音效', '介面', '網路', '天氣'];
  for (const nameZh of names) await api('POST', `/projects/${project.id}/topics`, { nameZh, nameEn: nameZh });
  for (let n = 0; n < 42; n++) await api('POST', `/projects/${project.id}/lessons`, { claim: `${names[n % 7]}的眉角 ${n}`, detail: n === 0 ? '見 SaveManager.cs 的 Save。' : `第 ${n} 則的全文。`, anchors: [{ type: 'topic', value: names[n % 7] }], sources: [{ kind: 'user_said', ref: 'x' }] });
  const lessons = (await api('GET', `/projects/${project.id}/lesson-map`)).lessons;
  assert.equal(lessons.length, 42);
  await win.reload();
  await live();

  // 1. No model and no vectors.
  await open('map');
  await $('lesson-map-meaning').click();
  await $('meaning-off').waitFor({ timeout: 10_000 });
  await $('meaning-islands').click();
  await $('lesson-map-canvas').waitFor();
  passed('no model: 依意思排 says why and leads back to the islands');

  // 2. With vectors (all but one).
  await app.close();
  const db = new DatabaseSync(path.join(profile, 'state', 'studio.sqlite'));
  const insert = db.prepare("INSERT INTO embeddings (entity, entity_id, project_id, chunk, text, text_hash, space, vector) VALUES ('lesson', ?, ?, 0, '', '', ?, ?)");
  const numberOf = (lesson) => Number(lesson.claim.split(' ').at(-1));
  for (const lesson of lessons) if (numberOf(lesson) !== 41) insert.run(lesson.id, project.id, SPACE, vector(numberOf(lesson) % 7, numberOf(lesson)));
  const quest = { id: 'qst_smoke000000000000000' };
  db.prepare("INSERT INTO quests (id, project_id, title, about, origin, holder_member_id, stamina_ms, held_since, created_at, position) VALUES (?, ?, '弓箭手攻擊手感', '', 'assigned', ?, NULL, ?, ?, 1)").run(quest.id, project.id, member.id, new Date().toISOString(), new Date().toISOString());
  for (const n of [1, 8, 15, 22]) db.prepare("INSERT INTO knowledge_uses (quest_id, project_id, entity, entity_id, at) VALUES (?, ?, 'lesson', ?, ?)").run(quest.id, project.id, lessons.find((one) => numberOf(one) === n).id, new Date().toISOString());
  // What came of it (priority 10): that quest was sent back; another that used 戰鬥的眉角 8 was accepted.
  db.prepare("INSERT INTO stamps (quest_id, at, kind, actor, actor_name, note, files, via) VALUES (?, ?, 'sent-back', 'boss', 'boss', '', '[]', 'desktop')").run(quest.id, new Date().toISOString());
  db.prepare("INSERT INTO quests (id, project_id, title, about, origin, holder_member_id, stamina_ms, held_since, created_at, accepted_at, position) VALUES ('qst_smoke200000000000000', ?, '戰鬥數值', '', 'assigned', NULL, NULL, ?, ?, ?, 2)").run(project.id, ...Array(3).fill(new Date().toISOString()));
  db.prepare("INSERT INTO knowledge_uses (quest_id, project_id, entity, entity_id, at) VALUES ('qst_smoke200000000000000', ?, 'lesson', ?, ?)").run(project.id, lessons.find((one) => numberOf(one) === 8).id, new Date().toISOString());
  db.prepare("INSERT INTO knowledge_uses (quest_id, project_id, entity, entity_id, at) VALUES ('qst_smoke200000000000000', ?, 'lesson', ?, ?)").run(project.id, lessons.find((one) => numberOf(one) === 29).id, new Date().toISOString());
  db.close();
  await launch();
  await open('map');
  const islands = await until(async () => { const n = await $('lesson-map-canvas').getAttribute('data-houses'); return n !== '0' && n; }, 'the houses', 10_000);
  await $('lesson-map-meaning').click();
  await win.locator('[data-testid="meaning-map"][data-points="41"]').waitFor({ timeout: 10_000 });
  assert.equal(await $('meaning-waiting').innerText(), '（語意索引建立中：剩 1 則）');
  assert.match((await $('meaning-legend').innerText()).replace(/\s+/g, ' '), /其他 已確認 新 有爭議/);
  await $('meaning-search').fill('戰鬥的眉角 8');
  await $('meaning-found-one').first().waitFor();
  assert.equal(await $('meaning-found-one').first().innerText(), '戰鬥的眉角 8', 'the name itself first');
  await $('meaning-search').press('Enter');
  await win.locator('[data-testid="meaning-canvas"][data-lines="8"]').waitFor({ timeout: 10_000 });
  await mapStill(win, 'meaning-canvas');
  const ring = await $('meaning-canvas').evaluate((canvas) => ({ x: Number(canvas.dataset.x) - canvas.clientWidth / 2, y: Number(canvas.dataset.y) - canvas.clientHeight / 2 }));
  assert.ok(Math.abs(ring.x) < 4 && Math.abs(ring.y) < 4, JSON.stringify(ring));
  assert.equal(await $('meaning-nearest-title').innerText(), '最相近的 8 則');
  const scores = (await $('meaning-nearest').locator('code').allInnerTexts()).map(Number);
  assert.deepEqual([...scores].sort((a, b) => b - a), scores);
  assert.deepEqual(new Set((await $('meaning-nearest').locator('span').allInnerTexts()).slice(0, 5).map((one) => one.split('的')[0])), new Set(['戰鬥']));
  assert.equal(await $('lesson-uses').innerText(), '用過 2 次，1 次收下');
  await shot('01-meaning');
  await $('meaning-by').selectOption('share');
  assert.ok((await $('meaning-legend').innerText()).startsWith(['多半收下', '一半一半', '多半退回', '還沒用過'].join(String.fromCharCode(10))));
  await shot('08-share');
  // The wheel turns the map, not the page, and at its limit nothing moves.
  const box = await $('meaning-canvas').boundingBox();
  await win.mouse.move(box.x + box.width / 2 + 60, box.y + box.height / 2 - 40);
  for (let n = 0; n < 25; n++) await win.mouse.wheel(0, -120);
  await until(async () => (await $('meaning-canvas').getAttribute('data-zoom')) === '6', 'the closest', 5000);
  const spot = () => $('meaning-canvas').evaluate((canvas) => [canvas.dataset.x, canvas.dataset.y]);
  const before = await spot();
  for (let n = 0; n < 10; n++) await win.mouse.wheel(0, -120);
  await win.waitForTimeout(200);
  assert.deepEqual(await spot(), before);
  const scrolled = () => win.evaluate(() => document.querySelector('.page.shelf, .shelf').scrollTop);
  const top = await scrolled();
  for (let n = 0; n < 6; n++) await win.mouse.wheel(0, 120);
  await win.waitForTimeout(200);
  assert.equal(await scrolled(), top);
  // The legend is in sight.
  assert.ok(await $('meaning-legend').evaluate((el) => el.getBoundingClientRect().bottom <= innerHeight));
  await $('meaning-by').selectOption('trust');
  assert.equal((await $('meaning-legend').innerText()).replace(/\s+/g, ' '), '已確認 新 有爭議 細線＝在圖上靠得近');
  // One without a vector: opened, with no mark and no list.
  await $('meaning-search').fill('眉角 41');
  await $('meaning-search').press('Enter');
  await until(async () => (await $('meaning-detail').locator('h4').innerText()).includes('41'), 'the one without a mark', 5000);
  await new Promise((resolve) => setTimeout(resolve, 500));
  assert.equal(await $('meaning-nearest').count(), 0);
  passed('依意思排: a search moves to the mark and rings it; its eight closest from near to far, each with a line; the legend follows the colour');

  // 3. The whole window.
  await $('fill-window').click();
  const filled = await fills();
  assert.ok(filled.rail === 'none' && filled.top, JSON.stringify(filled));
  await $('meaning-search').fill('關卡');
  await shot('02-filled');
  await $('meaning-search').focus();
  await win.keyboard.press('Escape');
  assert.equal(await $('meaning-search').inputValue(), '');
  assert.equal(await $('meaning-detail').count(), 1);
  await win.keyboard.press('Escape');
  await $('meaning-detail').waitFor({ state: 'detached' });
  assert.equal((await fills()).rail, 'none');
  await win.keyboard.press('Escape');
  await until(async () => (await fills()).rail !== 'none', 'back to its size', 5000);
  await $('lesson-map-islands').click();
  await until(async () => (await $('lesson-map-canvas').getAttribute('data-houses')) === islands, 'the islands again', 5000);
  passed('佔滿視窗: only the top bar stays; Esc clears the search, then closes the detail, then goes back; the islands are as they were');

  // 4. The graph: the quest and what it used.
  await $('shelf-tab-graph').click();
  await $('graph-legend').waitFor({ timeout: 10_000 });
  assert.equal((await $('graph-legend').innerText()).replace(/\s+/g, ' '), '工作用到 語意相近 同一主題 明示的關聯 外圈：收下的比例');
  await win.waitForTimeout(400);
  await shot('03a-graph-opened');
  assert.ok(Number(await win.locator('.graph__canvas').getAttribute('data-zoom')) <= 1);
  await $('graph-search').fill('弓箭手');
  await $('graph-result').first().click();
  await $('graph-back-3d').click();
  assert.equal(await $('graph-relation').count(), 4);
  // The four lessons it used are four marks.
  const at = await api('GET', `/projects/${project.id}/graph`);
  const ends = at.edges.filter((edge) => edge.kind === 'work' && edge.from === 'quest:' + quest.id).map((edge) => at.nodes.find((node) => node.id === edge.to));
  assert.equal(ends.length, 4);
  for (const a of ends) for (const b of ends) if (a !== b) assert.ok(Math.hypot(a.x - b.x, a.y - b.y, a.z - b.z) >= 38, JSON.stringify([a, b]));
  await shot('03-quest');
  // The rings, closer: accepted (29), half (8), sent back (1, 15, 22), and the ones not used, with none.
  const sky = await win.locator('.graph__canvas').boundingBox();
  await win.mouse.move(sky.x + sky.width / 2, sky.y + sky.height / 2);
  for (let n = 0; n < 8; n++) await win.mouse.wheel(0, -120);
  await win.waitForTimeout(400);
  await shot('11-rings');
  await $('graph-open-quest').click();
  await win.locator('.questlog__detail').waitFor({ timeout: 10_000 });
  assert.equal(await $('quest-detail-title').innerText(), '弓箭手攻擊手感');
  await open('graph');
  passed('the graph: the quest, with a double line to each of the four lessons it used, opens from there');

  // 5. The code.
  assert.equal(await win.locator('[data-testid="graph-filter"][data-kind="code"]').isChecked(), false);
  await win.locator('[data-testid="graph-filter"][data-kind="code"]').check();
  await until(async () => (await api('GET', `/projects/${project.id}/graph?code=1`)).nodes.filter((node) => node.kind === 'code').length === 3, 'three files', 15_000);
  await until(async () => /呼叫或引用/.test(await $('graph-legend').innerText()), 'the fifth line', 5000);
  await $('graph-search').fill('SaveManager.cs');
  await $('graph-result').first().click();
  await $('graph-back-3d').click();
  assert.equal(await $('graph-detail').locator('h4').innerText(), 'Save/SaveManager.cs');
  assert.deepEqual(await $('graph-functions').locator('code').allInnerTexts(), ['Save()', 'Load(slot)']);
  assert.deepEqual(await $('graph-calls').locator('code').allInnerTexts(), ['SaveData.FromJson()', 'Toast.Show()']);
  assert.ok((await $('graph-detail').innerText()).includes('存檔的眉角 0'), 'the lesson that names the file');
  await shot('04-code');
  await $('fill-window').click();
  await shot('05-graph-filled');
  await win.keyboard.press('Escape');
  await win.keyboard.press('Escape');
  await $('graph-call').count();
  await size(860, 540);
  await shot('06-graph-860');
  await $('fill-window').click();
  await win.waitForTimeout(400);
  await shot('09-graph-860-filled');
  await win.keyboard.press('Escape');
  await $('shelf-tab-map').click();
  await $('lesson-map-meaning').click();
  await win.locator('[data-testid="meaning-map"][data-points="41"]').waitFor({ timeout: 10_000 });
  await shot('07-meaning-860');
  assert.equal(await win.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth), true);
  passed('程式碼: off until ticked; a square for each file git keeps, its functions and what it calls, and the lesson that names it');

  // 6. Every lesson has its vector: laid out, and kept.
  await app.close();
  const last = new DatabaseSync(path.join(profile, 'state', 'studio.sqlite'));
  last.prepare("INSERT INTO embeddings (entity, entity_id, project_id, chunk, text, text_hash, space, vector) VALUES ('lesson', ?, ?, 0, '', '', ?, ?)").run(lessons.find((one) => numberOf(one) === 41).id, project.id, SPACE, vector(41 % 7, 41));
  last.close();
  await launch();
  await open('map');
  await $('lesson-map-meaning').click();
  await win.locator('[data-testid="meaning-map"][data-points="42"]').waitFor({ timeout: 10_000 });
  assert.equal(await $('meaning-waiting').count(), 0);
  await win.waitForTimeout(400);
  await shot('10-meaning-all');
  passed('every lesson laid out by meaning');
} catch (error) {
  exitCode = 1;
  console.error(error);
  await shot('zz-failure').catch(() => undefined);
} finally {
  await app?.close().catch(() => undefined);
}
console.log(exitCode === 0 ? `\n${step} checks passed. Pictures: ${shotsDir}` : `\n${step} checks passed before the failure (${shotsDir}).\nFAILED`);
process.exit(exitCode);
