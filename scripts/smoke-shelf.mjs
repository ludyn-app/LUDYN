// Checks the second version of the Shelf in the window: the project wiki, the lesson map and the
// system map. The rules are covered by tests/core/wiki.test.ts and
// tests/core/lesson-map.test.ts; this checks what the pages show and that their buttons do it.
//
//   node scripts/smoke-shelf.mjs                                     the compiled app
//   node scripts/smoke-shelf.mjs --exe out/LUDYN-win32-x64/LUDYN.exe     the packaged app
//   node scripts/smoke-shelf.mjs --shots <folder>
//
// LUDYN is started with LUDYN_TEST_TOOLS=1 (the lesson map's test entry and performance overlay).
// Replaced: the folder picker. CLIs are stand-ins only, so no real Claude Code or Codex is started;
// "a member" writing is the member tool called through LUDYN's development entry.

import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import os from 'node:os';
import path from 'node:path';
import { parseArgs } from 'node:util';
import { electron } from './lib/electron.mjs';
import { backToFirstScreen } from './lib/first-screen.mjs';
import { pressDesk } from './lib/new-look.mjs';
import { lessonOnScreen } from './lib/lesson-map.mjs';
import { skipOnFormalBuild } from './lib/build-kind.mjs';

skipOnFormalBuild('smoke-shelf', 'the test entries: LUDYN_TEST_TOOLS');

const root = path.resolve(import.meta.dirname, '..');
const { values: options } = parseArgs({ options: { exe: { type: 'string' }, shots: { type: 'string' } } });
const shotsDir = path.resolve(root, options.shots ?? path.join(os.tmpdir(), 'ludyn-shelf-shots'));
mkdirSync(shotsDir, { recursive: true });
const workDir = mkdtempSync(path.join(os.tmpdir(), 'ludyn-shelf-smoke-'));
const profile = path.join(workDir, 'profile');
const projectDir = path.join(workDir, 'castle-game');
mkdirSync(path.join(projectDir, 'Assets', 'Scripts', 'Save'), { recursive: true });
mkdirSync(profile, { recursive: true });
const git = (...args) => execFileSync('git', args, { cwd: projectDir, encoding: 'utf8' }).trim();
const saveLines = (changed) => Array.from({ length: 80 }, (_, index) => (index === 49 && changed ? '// line 50: serialize on the main thread again' : `// SaveSystem line ${index + 1}`)).join('\n') + '\n';
git('init', '-q', '-b', 'main');
git('config', 'user.name', 'smoke');
git('config', 'user.email', 'smoke@example.invalid');
writeFileSync(path.join(projectDir, 'Assets', 'Scripts', 'Save', 'SaveSystem.cs'), saveLines(false));
git('add', '.');
git('commit', '-q', '-m', 'save system');

const fakeCli = path.join(root, 'tests', 'fixtures', 'fake-cli.mjs');
const bin = path.join(workDir, 'bin');
mkdirSync(bin);
for (const name of ['claude', 'codex']) {
  writeFileSync(path.join(bin, `${name}.cmd`), ['@echo off', `set "FAKECLI_PERSONA=${name}"`, `"${process.execPath}" "${fakeCli}" %*`, ''].join('\r\n'));
}
writeFileSync(path.join(profile, 'settings.jsonc'), JSON.stringify({ 'cli.claudeCodePath': path.join(bin, 'claude.cmd'), 'cli.codexPath': path.join(bin, 'codex.cmd') }, null, 2));
const env = { ...process.env, LUDYN_TEST_TOOLS: '1' };
for (const name of Object.keys(env)) if (name.toUpperCase() === 'PATH') env.PATH = `${bin};${env[name]}`;
for (const name of Object.keys(env)) if (name.toUpperCase() === 'PATH' && name !== 'PATH') delete env[name];
env.LOCALAPPDATA = path.join(workDir, 'localappdata');
mkdirSync(env.LOCALAPPDATA, { recursive: true });
delete env.ELECTRON_RENDERER_URL;
const executablePath = options.exe ? path.resolve(root, options.exe) : createRequire(import.meta.url)('electron');
const args = [...(options.exe ? [] : [root]), `--profile=${profile}`];

let step = 0;
const passed = (condition, text) => console.log(`  ok ${String(++step).padStart(2)}  [${condition}] ${text}`);
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
async function until(read, accept, what, timeoutMs = 15_000) {
  const deadline = Date.now() + timeoutMs;
  let last;
  do {
    last = await read();
    if (accept(last)) return last;
    await sleep(100);
  } while (Date.now() < deadline);
  throw new Error(`Timed out waiting for ${what}. Last: ${JSON.stringify(last)?.slice(0, 400)}`);
}

let app;
let page;
let access;
const $ = (testId) => page.locator(`[data-testid="${testId}"]`);
const shot = (name) => page.screenshot({ path: path.join(shotsDir, `${name}.png`) });
async function api(method, route, body) {
  const response = await fetch(access.baseUrl + route, {
    method,
    headers: { Authorization: `Bearer ${access.token}`, ...(body === undefined ? {} : { 'Content-Type': 'application/json' }) },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const text = await response.text();
  if (!response.ok) throw new Error(`${method} ${route} -> ${response.status} ${text}`);
  return text ? JSON.parse(text) : undefined;
}
async function launch() {
  app = await electron.launch({ executablePath, args, env });
  page = await app.firstWindow();
  await page.locator('[data-testid="connection"][data-state="live"][data-ready="true"]').waitFor({ timeout: 20_000 });
  await page.evaluate(() => document.fonts.ready);
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setBounds({ x: 20, y: 10, width: 1400, height: 1000 }));
  access = await page.evaluate(() => window.ludynShell.getApiAccess());
}
const block = (text) => page.locator('[data-testid="wiki-block"]', { hasText: text });

let exitCode = 0;
try {
  await launch();
  await app.evaluate(({ dialog }, chosen) => {
    dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [chosen] });
  }, projectDir);
  await $('add-project').click();
  // The first screen seats a member by itself; it is removed so the first screen this smoke checks is back.
  await backToFirstScreen(page);
  const project = (await api('GET', '/projects')).items[0];
  const coder = await api('POST', `/projects/${project.id}/members`, { roleId: 'engineer', cli: 'claude-code', name: '程式' });
  const amend = async (body) => {
    const answer = await api('POST', `/members/${coder.id}/tools/amend_on_shelf`, body);
    assert.equal(answer.ok, true, JSON.stringify(answer));
    return answer.result;
  };

  // ---- the wiki ------------------------------------------------------------------------
  console.log('Shelf: the wiki');
  await $('open-shelf').click();
  await $('shelf').waitFor();
  await $('shelf-tab-wiki').click();
  await $('wiki').waitFor();
  await $('wiki-new-title').fill('存檔系統');
  await $('wiki-add-page').click();
  await $('wiki-page-title').filter({ hasText: '存檔系統' }).waitFor();
  await $('wiki-add-block').click();
  await $('wiki-new-block-text').fill('存檔流程：\n- 先序列化成 **JSON**\n- 再用 `File.WriteAllBytesAsync` 寫入');
  await $('wiki-new-block-save').click();
  await block('存檔流程').waitFor();
  assert.equal(await block('存檔流程').locator('strong', { hasText: 'JSON' }).count(), 1);
  assert.equal(await block('存檔流程').locator('code', { hasText: 'File.WriteAllBytesAsync' }).count(), 1);
  assert.equal(await block('存檔流程').locator('li').count(), 2);
  assert.match(await block('存檔流程').locator('[data-testid="wiki-sources-badge"]').innerText(), /無出處/);
  passed('shelf 3.7', 'the user adds a page and a block; bold, code and the list show; a user block without a source says "no source"');

  const page1 = (await api('GET', `/projects/${project.id}/wiki`)).items[0];
  const added = await amend({ ref: `wiki-page:${page1.id}`, change: { add_block: { content: '序列化在背景執行緒做，主執行緒只等結果。' } }, sources: [{ kind: 'file', ref: 'Assets/Scripts/Save/SaveSystem.cs#L40-L72' }], why: '記下存檔的做法' });
  assert.equal(added.result, 'in_force');
  await block('序列化在背景執行緒').waitFor();
  assert.match(await block('序列化在背景執行緒').innerText(), /隊員新增/);
  await shot('41-wiki-page');
  passed('shelf 3.7', 'a member’s block appears, marked "added by a member", with its source');

  writeFileSync(path.join(projectDir, 'Assets', 'Scripts', 'Save', 'SaveSystem.cs'), saveLines(true));
  git('commit', '-q', '-am', 'line 50');
  const committed = Date.now();
  await page.locator('[data-testid="wiki-block"][data-state="changed"]').waitFor({ timeout: 10_000 });
  const seconds = ((Date.now() - committed) / 1000).toFixed(1);
  await $('wiki-sources-changed').waitFor();
  await shot('42-source-changed');
  passed('shelf 3.7-1', `line 50 of SaveSystem.cs changed and committed: the block says "source changed" after ${seconds} s (≤ 10 s), and the page says so at the top`);

  // Acceptances 3 and 4: the user changes the member's block; the member's next change is a proposal.
  await block('序列化在背景執行緒').locator('[data-testid="wiki-edit-block"]').click();
  await $('wiki-block-text').fill('序列化在背景執行緒做，主執行緒只等結果；存檔中不能關遊戲。');
  await $('wiki-save-block').click();
  await block('存檔中不能關遊戲').waitFor();
  const userBlock = (await api('GET', `/wiki/${page1.id}`)).blocks.find((item) => item.content.includes('存檔中不能關遊戲'));
  const proposed = await amend({ ref: `wiki-block:${userBlock.id}`, base_version: userBlock.version, change: { content: '序列化改在主執行緒，比較好除錯。' }, sources: [{ kind: 'user_said', ref: '2026-11-17 會議' }], why: '方便除錯' });
  assert.equal(proposed.result, 'proposed');
  await block('存檔中不能關遊戲').locator('[data-testid="wiki-block-proposal"]').click();
  await $('wiki-proposal').waitFor();
  assert.match(await $('wiki-three-base').innerText(), /存檔中不能關遊戲/);
  assert.match(await $('wiki-three-current').innerText(), /存檔中不能關遊戲/);
  assert.match(await $('wiki-three-theirs').innerText(), /比較好除錯/);
  await shot('43-three-way');
  passed('shelf 3.7-3', 'a block the user changed is not overwritten: the member’s change is a proposal, and the three columns show the text read, the text now and the member’s text');
  await $('wiki-merge').click();
  await $('wiki-merge-text').fill('序列化在背景執行緒做；除錯時可以切到主執行緒。');
  await $('wiki-merge-save').click();
  await block('除錯時可以切到主執行緒').waitFor();
  const merged = (await api('GET', `/wiki/${page1.id}`)).blocks.find((item) => item.id === userBlock.id);
  assert.equal(merged.lastAuthorKind, 'user');
  assert.equal(merged.version, userBlock.version + 1);
  passed('shelf 3.7-4', `"merge myself": the block is the user’s, version ${userBlock.version} → ${merged.version}`);

  // Typing in a block when a member sends a change.
  await block('除錯時可以切到主執行緒').locator('[data-testid="wiki-edit-block"]').click();
  await $('wiki-block-text').click();
  await $('wiki-block-text').press('End');
  await page.keyboard.type('（我正在打）');
  const whileEditing = await amend({ ref: `wiki-block:${userBlock.id}`, base_version: merged.version, change: { content: '隊員想改的內容' }, sources: [{ kind: 'user_said', ref: 'x' }], why: 'x' });
  assert.equal(whileEditing.result, 'proposed');
  await sleep(500);
  assert.match(await $('wiki-block-text').inputValue(), /我正在打/);
  await page.locator('[data-testid="wiki-block-editor"] button', { hasText: '取消' }).click();
  passed('shelf 3.7-7', 'while the user types in a block, the member’s change is a proposal and what the user is typing stays');

  // Timeline: compare the first version with the last.
  await $('wiki-timeline').click();
  await $('wiki-timeline-dialog').waitFor();
  await $('wiki-compare').click();
  await $('version-diff').waitFor();
  await shot('44-timeline');
  const timeline = await api('GET', `/wiki/${page1.id}/timeline`);
  passed('shelf 3.7-5', `the page has ${timeline.items.length} versions; the first and the last are compared side by side`);
  await page.keyboard.press('Escape');

  // ---- the lesson map --------------------------------------------------------------------
  console.log('Shelf: the lesson map');
  await $('shelf-tab-map').click();
  await $('lesson-map').waitFor();
  await $('lesson-map-empty').waitFor();
  passed('shelf 3.2', 'no lessons yet: the map says islands grow once a member notes the first lesson');
  for (const [zh, en, paths] of [['存檔', 'Saving', ['Assets/Scripts/Save/**']], ['戰鬥', 'Combat', ['Assets/Combat/**']], ['UI', 'UI', ['Assets/UI/**']], ['音效', 'Audio', []], ['關卡', 'Levels', []]]) {
    await api('POST', `/projects/${project.id}/topics`, { nameZh: zh, nameEn: en, paths });
  }
  await $('lesson-map-seed').click();
  await until(async () => (await api('GET', `/projects/${project.id}/lesson-map`)).lessons.length, (count) => count >= 300, '300 test lessons');
  await page.locator('[data-testid="lesson-map-canvas"][data-houses="300"]').waitFor({ timeout: 20_000 });
  const firstPlaces = (await api('GET', `/projects/${project.id}/lesson-map`)).places;
  assert.equal(Object.keys(firstPlaces.houses).length, 300);
  // Cold open: away and back; the performance overlay times it from the click.
  await $('shelf-tab-lessons').click();
  await $('shelf-tab-map').click();
  const perf = await until(async () => (await $('lesson-map-perf').count()) && (await $('lesson-map-perf').getAttribute('data-shown-ms')), (value) => value && value !== '', 'the overlay to show the time');
  const longest = Number(await $('lesson-map-perf').getAttribute('data-longest-task'));
  await shot('45-lesson-map');
  passed('shelf 3', `300 lessons: opened again, drawn in ${perf} ms (≤ 3000) with the places kept; longest main-thread task ${longest} ms`);
  assert.ok(Number(perf) <= 3000, `drawn in ${perf} ms`);
  const again = (await api('GET', `/projects/${project.id}/lesson-map`)).places;
  assert.deepEqual(again, firstPlaces);
  // Hover a house: its claim; click: the lesson opens.
  const map = await api('GET', `/projects/${project.id}/lesson-map`);
  const lesson = map.lessons.find((item) => map.places.houses[item.id]);
  const at = await lessonOnScreen(page, map, lesson.id);
  await page.mouse.move(at.x, at.y);
  await $('lesson-map-tip').waitFor();
  assert.equal(await $('lesson-map-tip').innerText(), lesson.claim);
  await page.mouse.down();
  await page.mouse.up();
  await $('lesson-panel').waitFor();
  passed('shelf 3.2', 'hovering a house shows its claim; clicking it opens the lesson');

  // The lesson's 觸發 with its match, and 試試看 (case and ./ do not matter; a delete is held). Since the writer
  // (2026-12-19) the match is a sentence to fill in, there only for a pitfall: the commands in one field (cut at 、 or a
  // comma), the paths behind ⇄, and one 儲存 for all of it.
  await $('lesson-writer').scrollIntoViewIfNeeded();
  const kind = (one) => page.locator(`[data-testid="lesson-kind"][data-kind="${one}"]`);
  const fillMatch = async (which, text) => {
    if ((await $(`lesson-match-${which}`).count()) === 0) await $('lesson-when-swap').first().click();
    await $(`lesson-match-${which}`).fill(text);
  };
  // The seeded lesson is not a pitfall: no one is reminded, so there is no match to fill in and nothing to try.
  assert.equal(await kind('pitfall').getAttribute('aria-checked'), 'false', 'the seeded lesson should not be a pitfall');
  assert.equal(await $('lesson-match-commands').count() + (await $('lesson-match-paths').count()) + (await $('lesson-match-try').count()), 0, 'not a pitfall: no match, no 試試看');
  await shot('45a-lesson-trigger-not-pitfall');
  // Made a pitfall and the match saved: the same line is held once, with the saved match; ls Library does not meet.
  await kind('pitfall').click();
  await fillMatch('commands', 'rm、Remove-Item');
  await fillMatch('paths', 'Library/**');
  await $('lesson-match-try-line').fill('rm -rf ./library/cache');
  await $('lesson-match-try').click();
  await page.locator('[data-testid="lesson-match-tried"][data-result="held"][data-unsaved="true"]').waitFor({ timeout: 10_000 });
  await $('lesson-save').click();
  await page.locator('[data-testid="lesson-save"]:disabled').waitFor({ timeout: 10_000 });
  const keptMatch = await api('GET', `/lessons/${lesson.id}`);
  assert.deepEqual([keptMatch.kind, keptMatch.triggerMatch], ['pitfall', { commands: ['rm', 'Remove-Item'], paths: ['Library/**'] }]);
  await $('lesson-match-try-line').fill('ls Library');
  await $('lesson-match-try').click();
  await page.locator('[data-testid="lesson-match-tried"][data-result="none"]').waitFor({ timeout: 10_000 });
  await $('lesson-match-try-line').fill('rm -rf ./library/cache');
  await $('lesson-match-try').click();
  await page.locator('[data-testid="lesson-match-tried"][data-result="held"][data-unsaved="false"]').waitFor({ timeout: 10_000 });
  assert.equal((await $('lesson-match-tried').innerText()).trim(), '（用已存的條件）比對到：這個指令會刪除或覆蓋資料，隊員送出時會先擋一次。');
  await $('lesson-match-try').scrollIntoViewIfNeeded();
  await shot('45b-lesson-trigger-try');
  // Met, but nothing deleted is held the first time in a session too.
  await fillMatch('commands', 'npm test');
  await fillMatch('paths', '');
  await $('lesson-match-try-line').fill('npm test');
  await $('lesson-match-try').click();
  await page.locator('[data-testid="lesson-match-tried"][data-result="heldOnce"]').waitFor({ timeout: 10_000 });
  assert.equal((await $('lesson-match-tried').innerText()).trim(), '（用還沒存的條件）比對到：這個指令不會刪資料，隊員在同一場裡第一次送出時會先擋一次，之後只附註。');
  await shot('45c-lesson-trigger-held-once');
  // Only paths, and a command that only reads: noted.
  await fillMatch('commands', '');
  await fillMatch('paths', 'Library/**');
  await $('lesson-match-try-line').fill('ls Library');
  await $('lesson-match-try').click();
  await page.locator('[data-testid="lesson-match-tried"][data-result="noted"]').waitFor({ timeout: 10_000 });
  assert.equal((await $('lesson-match-tried').innerText()).trim(), '（用還沒存的條件）比對到：這個指令只是讀取，只附註，不擋。');
  await shot('45d-lesson-trigger-noted');
  passed('shelf 8.7-8', 'the lesson panel has the match only for a pitfall; 試試看 on rm -rf ./library/cache: made a pitfall and saved, (用已存的條件) met and held once; ls Library not met; npm test met, held the first time in a session');
  await $('lesson-close').click();

  // ---- system maps -----------------------------------------------------------------------
  console.log('Shelf: system maps');
  await $('shelf-tab-system-map').click();
  await $('system-maps').waitFor();
  // The tab is a list; 新的白板 asks for the name and opens the whiteboard page.
  await $('wall-new-button').click();
  await $('system-map-new-name').fill('遊戲系統');
  await $('wall-new-make').click();
  await $('system-map-title').filter({ hasText: '遊戲系統' }).waitFor();
  const sysmap = (await api('GET', `/projects/${project.id}/system-maps`)).items[0];
  const labels = ['存檔', '戰鬥', '經濟', '商店', '背包', 'UI'];
  const made = await api('POST', `/system-maps/${sysmap.id}/changes`, {
    ops: [
      ...labels.map((label, index) => ({ op: 'add_node', ref: `n${index}`, label, x: index * 40, y: index * 30 })),
      { op: 'add_edge', from: 'n0', to: 'n1' },
      { op: 'add_edge', from: 'n1', to: 'n2' },
      { op: 'add_edge', from: 'n2', to: 'n3' },
      { op: 'add_edge', from: 'n2', to: 'n4' },
      { op: 'add_edge', from: 'n4', to: 'n5' },
    ],
  });
  const nodeA = made.created.n2;
  await page.locator('[data-testid="map-node"]').nth(5).waitFor();
  // Drag 經濟: it is pinned.
  const handle = page.locator(`.react-flow__node[data-id="${nodeA}"]`);
  const box = await handle.boundingBox();
  await page.mouse.move(box.x + 30, box.y + 20);
  await page.mouse.down();
  await page.mouse.move(box.x + 130, box.y + 220, { steps: 8 });
  await page.mouse.up();
  await page.locator(`[data-testid="map-node"][data-id="${nodeA}"][data-pinned="true"]`).waitFor();
  await page.locator(`[data-testid="map-node"][data-id="${nodeA}"] [data-testid="map-node-pin"]`).waitFor();
  const pinnedAt = (await api('GET', `/system-maps/${sysmap.id}`)).nodes.find((item) => item.id === nodeA);
  const before = (await api('GET', `/system-maps/${sysmap.id}`)).nodes;
  await $('system-map-arrange').click();
  await until(async () => (await api('GET', `/system-maps/${sysmap.id}/changes`)).items.some((item) => item.why === 'auto-arrange'), Boolean, 'the arrangement to be kept');
  const after = (await api('GET', `/system-maps/${sysmap.id}`)).nodes;
  const a2 = after.find((item) => item.id === nodeA);
  assert.deepEqual([a2.x, a2.y], [pinnedAt.x, pinnedAt.y]);
  const moved = after.filter((item) => item.id !== nodeA && before.find((old) => old.id === item.id && (old.x !== item.x || old.y !== item.y)));
  assert.ok(moved.length >= 4, `${moved.length} nodes moved`);
  const width = (label) => Math.min(240, Math.max(96, 22 + [...label].reduce((sum, character) => sum + (/[　-鿿]/.test(character) ? 14 : 8), 0)));
  for (const item of after.filter((other) => other.id !== nodeA)) {
    const clear = item.x + width(item.label) <= a2.x || a2.x + width(a2.label) <= item.x || item.y + 46 <= a2.y || a2.y + 46 <= item.y;
    assert.ok(clear, `${item.label} overlaps the pinned node`);
  }
  passed('shelf 3.6-1', `the dragged node is pinned; "Auto-arrange" leaves it at (${a2.x}, ${a2.y}) to the pixel, moves ${moved.length} others, none on top of it`);

  // A member adds 2 nodes and 1 edge: they glow; taking that change back puts the map back.
  const version = (await api('GET', `/system-maps/${sysmap.id}`)).version;
  const memberChange = await amend({ ref: `system-map:${sysmap.id}`, base_version: version, change: { ops: [{ op: 'add_node', ref: 'c', label: '寶箱', near: nodeA }, { op: 'add_node', ref: 'd', label: '掉落表' }, { op: 'add_edge', from: 'c', to: 'd', label: '查表' }] }, why: '補上寶箱' });
  assert.equal(memberChange.result, 'in_force');
  await until(async () => page.locator('[data-testid="map-node"][data-glow="true"]').count(), (count) => count === 2, 'two glowing nodes');
  await shot('46-system-map-glow');
  passed('shelf 3.6-3', 'a member’s 2 nodes and 1 edge appear with a glow, beside the node it named');
  // The list of changes is folded by default (the map gets the room): opened first, as the user would. The side
  // column's 變更 tab (the whiteboard page).
  if ((await $('system-map-changes-toggle').getAttribute('aria-selected')) !== 'true') await $('system-map-changes-toggle').click();
  await page.locator('[data-testid="system-map-change"][data-author="member"] [data-testid="system-map-revert"]').click();
  await until(async () => (await api('GET', `/system-maps/${sysmap.id}`)).nodes.length, (count) => count === labels.length, 'the map back as it was');
  await until(async () => page.locator('[data-testid="map-node"]').count(), (count) => count === labels.length, 'the page to show six nodes');
  passed('shelf 3.6-3', 'taking the member’s change back from "Changes to this map" puts the map back as it was');

  // 50 nodes: auto-arrange within a second.
  const big = await api('POST', `/projects/${project.id}/system-maps`, { name: '五十個節點' });
  await api('POST', `/system-maps/${big.id}/changes`, { ops: [...Array.from({ length: 50 }, (_, index) => ({ op: 'add_node', ref: `m${index}`, label: `節點 ${index}`, x: (index % 10) * 30, y: Math.floor(index / 10) * 30 })), ...Array.from({ length: 49 }, (_, index) => ({ op: 'add_edge', from: `m${Math.floor(index / 3)}`, to: `m${index + 1}` }))] });
  await $('system-map-back').click();
  await page.locator('[data-testid="wall-list-map"]', { hasText: '五十個節點' }).locator('[data-testid="system-map-link"]').click();
  await page.locator('[data-testid="system-map-title"]', { hasText: '五十個節點' }).waitFor();
  await page.locator('[data-testid="map-node"]').nth(49).waitFor();
  const clicked = Date.now();
  await $('system-map-arrange').click();
  await $('system-map-arranged').waitFor();
  const ms = Number(await $('system-map-arranged').getAttribute('data-ms'));
  await until(async () => (await api('GET', `/system-maps/${big.id}/changes`)).items.some((item) => item.why === 'auto-arrange'), Boolean, 'the 50-node arrangement to be kept');
  await shot('47-system-map-50');
  assert.ok(ms < 1000, `${ms} ms`);
  passed('shelf 3.6-7', `50 nodes arranged in ${ms} ms (layout) and kept ${Date.now() - clicked} ms after the click`);

  // ---- back in the wiki: an embedded map, a source opened in the editor, export -------------------
  console.log('Shelf: wiki extras');
  await $('system-map-back').click();
  await $('shelf-tab-wiki').click();
  await $('wiki-add-block').click();
  await page.locator('[data-testid="wiki-new-block"] select').first().selectOption('embed');
  await $('wiki-embed-pick').selectOption({ label: '遊戲系統' });
  await $('wiki-new-block-save').click();
  await $('wiki-embed').waitFor();
  assert.match(await $('wiki-embed').innerText(), /遊戲系統/);
  await $('wiki-embed').click();
  await page.locator('[data-testid="system-map-title"]', { hasText: '遊戲系統' }).waitFor();
  passed('shelf 3.6', 'a wiki block embeds a system map as a card with its name and size; clicking it opens the map');

  // The source opens in "the editor": a stand-in that writes down what it was given.
  const editorLog = path.join(workDir, 'editor-opened.txt');
  const editorScript = path.join(workDir, 'editor.mjs');
  writeFileSync(editorScript, `import { writeFileSync } from 'node:fs';\nwriteFileSync(${JSON.stringify(editorLog)}, JSON.stringify(process.argv.slice(2)));\n`);
  writeFileSync(path.join(bin, 'fake-editor.cmd'), `@echo off\r\n"${process.execPath}" "${editorScript}" %*\r\n`);
  await api('PATCH', '/settings?scope=global', { values: { 'editor.open': 'custom', 'editor.command': `"${path.join(bin, 'fake-editor.cmd')}" --goto "{file}:{line}"` } });
  await amend({ ref: `wiki-page:${page1.id}`, change: { add_block: { content: '存檔檔頭的格式見 SaveSystem.cs。' } }, sources: [{ kind: 'file', ref: 'Assets/Scripts/Save/SaveSystem.cs#L40-L45' }], why: '記下檔頭' });
  await $('system-map-back').click();
  await $('shelf-tab-wiki').click();
  const quoting = block('存檔檔頭的格式');
  await quoting.waitFor();
  await quoting.locator('[data-testid="wiki-sources-badge"]').click();
  await quoting.locator('[data-testid="wiki-open-source"]').click();
  const opened = await until(() => (existsSync(editorLog) ? JSON.parse(readFileSync(editorLog, 'utf8')) : null), Boolean, 'the editor to be started');
  assert.deepEqual(opened, ['--goto', `${path.join(projectDir, 'Assets', 'Scripts', 'Save', 'SaveSystem.cs')}:40`]);
  passed('shelf 3.7-6', 'the source badge opens SaveSystem.cs at line 40 in the editor set in Settings (a stand-in editor here)');

  // Export as Markdown into a folder the user picks.
  const exportDir = path.join(workDir, 'exported');
  mkdirSync(exportDir);
  await app.evaluate(({ dialog }, chosen) => {
    dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [chosen] });
  }, exportDir);
  await $('wiki-export-md').click();
  await $('wiki-exported').waitFor();
  const exportedFiles = readdirSync(exportDir);
  assert.ok(exportedFiles.includes('index.md') && exportedFiles.some((name) => name.startsWith('存檔系統')), exportedFiles.join(', '));
  passed('shelf 3.7', `exported as Markdown: ${exportedFiles.length} files (index.md and the page)`);

  // ---- My Desk: the wiki's open proposals ------------------------------------------------
  await pressDesk(page);
  await page.locator('[data-testid="desk-shelf"][data-kind="wiki"]').waitFor();
  await shot('48-desk-proposals');
  await page.locator('[data-testid="desk-shelf"][data-kind="wiki"] [data-testid="desk-shelf-open"]').click();
  await $('wiki').waitFor();
  passed('shelf 3.7-3', 'My Desk has a line for the wiki’s open proposals, and it opens the wiki');
} catch (error) {
  exitCode = 1;
  console.error(error);
  try {
    await shot('failure');
  } catch {
    // The window may be gone.
  }
} finally {
  await app?.close().catch(() => {});
  try {
    if (exitCode === 0) rmSync(workDir, { recursive: true, force: true });
    else console.error('kept for a look: ' + workDir);
  } catch {
    // A program may still hold a file for a moment.
  }
}
console.log(exitCode === 0 ? `\n${step} checks passed.` : '\nFAILED');
process.exit(exitCode);
