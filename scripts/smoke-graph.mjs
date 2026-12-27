// Checks the knowledge graph in the window. The "close in meaning" edges are checked in
// tests/core/graph.test.ts and, with the real model, tests/core/embedder-model.test.ts.
//
//   node scripts/smoke-graph.mjs                                        the compiled app in dist/
//   node scripts/smoke-graph.mjs --exe out/LUDYN-win32-x64/LUDYN.exe    the packaged app
//   node scripts/smoke-graph.mjs --shots <folder>
//   node scripts/smoke-graph.mjs --model <folder of the embedding model>   also: real "close in meaning" edges,
//                                                                          their dashed lines, and the 40-question test
//
// LUDYN_TEST_TOOLS=1 gives the "make 300 nodes" test entry and the FPS overlay. "Offline" is the
// whole run: the window may only talk to LUDYN's own local server, and core gets a proxy that goes
// nowhere, so anything that tried the network would fail.

import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { createRequire } from 'node:module';
import os from 'node:os';
import path from 'node:path';
import { parseArgs } from 'node:util';
import { electron } from './lib/electron.mjs';
import { backToFirstScreen } from './lib/first-screen.mjs';
import { standInClis } from './lib/stand-ins.mjs';
import { toProject } from './lib/new-look.mjs';
import { skipOnFormalBuild } from './lib/build-kind.mjs';

skipOnFormalBuild('smoke-graph', 'the test entries: LUDYN_TEST_TOOLS');

const root = path.resolve(import.meta.dirname, '..');
const { values: options } = parseArgs({ options: { exe: { type: 'string' }, shots: { type: 'string' }, model: { type: 'string' } } });
const shotsDir = path.resolve(root, options.shots ?? path.join(os.tmpdir(), 'ludyn-graph-shots'));
mkdirSync(shotsDir, { recursive: true });
// A failure picture from an earlier run would look like this run failed: start without one.
rmSync(path.join(shotsDir, 'failure.png'), { force: true });
const workDir = mkdtempSync(path.join(os.tmpdir(), 'ludyn-graph-smoke-'));
const profile = path.join(workDir, 'profile');
const projectDir = path.join(workDir, 'castle-game');
mkdirSync(projectDir, { recursive: true });
mkdirSync(profile, { recursive: true });
standInClis(workDir, profile);
const env = { ...process.env, LUDYN_TEST_TOOLS: '1', HTTP_PROXY: 'http://127.0.0.1:9', HTTPS_PROXY: 'http://127.0.0.1:9', NO_PROXY: '127.0.0.1,localhost' };
env.LOCALAPPDATA = path.join(workDir, 'localappdata');
mkdirSync(env.LOCALAPPDATA, { recursive: true });
delete env.ELECTRON_RENDERER_URL;
if (options.model) env.LUDYN_EMBED_MODEL_DIR = path.resolve(options.model);
const executablePath = options.exe ? path.resolve(root, options.exe) : createRequire(import.meta.url)('electron');
const args = [...(options.exe ? [] : [root]), `--profile=${profile}`];

/** With the real model, vectors arrive while the run goes on and add "close in meaning" edges: wait until all are in. */
async function waitForVectors() {
  const started = Date.now();
  for (;;) {
    const now = await api('GET', '/knowledge/vectors');
    if (now.ready && now.waiting === 0) return Math.round((Date.now() - started) / 1000);
    if (Date.now() - started > 600_000) throw new Error(`vectors still waiting after 10 minutes: ${now.waiting}`);
    await sleep(2000);
  }
}
let vectorSeconds = 0;

let step = 0;
const passed = (condition, text) => console.log(`  ok ${String(++step).padStart(2)}  [${condition}] ${text}`);
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

let app;
let page;
let access;
const outside = [];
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
  page.on('request', (request) => {
    const url = request.url();
    if (!/^(https?:\/\/(127\.0\.0\.1|localhost)[:/]|ludyn-ui:|file:|data:|blob:|devtools:|chrome-extension:)/.test(url)) outside.push(url);
  });
  await page.locator('[data-testid="connection"][data-state="live"][data-ready="true"]').waitFor({ timeout: 20_000 });
  await page.evaluate(() => document.fonts.ready);
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setBounds({ x: 20, y: 10, width: 1400, height: 1000 }));
  access = await page.evaluate(() => window.ludynShell.getApiAccess());
}
async function openGraph() {
  await $('open-shelf').click();
  await $('shelf-tab-graph').click();
  await $('graph-canvas').waitFor();
}
/** Drags across the canvas for about a second, reading the FPS overlay at the end. */
async function dragAndMeasure() {
  const box = await $('graph-canvas').boundingBox();
  const cx = box.x + box.width / 2;
  const cy = box.y + box.height / 2;
  await page.mouse.move(cx, cy);
  await page.mouse.down();
  const until = Date.now() + 2600;
  let at = 0;
  while (Date.now() < until) {
    at++;
    await page.mouse.move(cx + Math.sin(at / 6) * 200, cy + Math.cos(at / 9) * 80);
    await sleep(16);
  }
  const fps = Number(await $('graph-perf').getAttribute('data-fps'));
  await page.mouse.up();
  return fps;
}

let exitCode = 0;
try {
  await launch();
  await app.evaluate(({ dialog }, chosen) => {
    dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [chosen] });
  }, projectDir);
  await $('add-project').click();
  await backToFirstScreen(page); // LUDYN seats a member by itself: removed openly (scripts/lib/first-screen.mjs)
  const project = (await api('GET', '/projects')).items[0];
  // A few things of my own, connected in each way, so the mind map has groups.
  const topic = await api('POST', `/projects/${project.id}/topics`, { nameZh: '存檔', nameEn: 'Saving' });
  for (const [nameZh, nameEn] of [['戰鬥', 'Combat'], ['關卡', 'Levels'], ['UI', 'UI'], ['音效', 'Audio'], ['網路', 'Networking']]) await api('POST', `/projects/${project.id}/topics`, { nameZh, nameEn });
  const pile = await api('POST', `/projects/${project.id}/piles`, { name: '點子' });
  for (const [body, topics] of [['存檔加密', ['存檔']], ['Boss 二階段', ['戰鬥']], ['第三關的捷徑', ['關卡']], ['主選單改成圓角', ['UI']], ['腳步聲和步伐同步', ['音效']]]) await api('POST', `/projects/${project.id}/scraps`, { pileId: pile.id, body, topics });
  for (const [titleZh, topicId] of [['存檔格式', topic.id], ['程式慣例', null]]) await api('POST', `/projects/${project.id}/wiki`, { titleZh, ...(topicId ? { topicId } : {}) });
  const lessonIds = [];
  for (const claim of ['存檔要在主執行緒外序列化', '存檔檔名帶版本號', '存檔每五分鐘自動一次']) {
    const answer = await api('POST', `/projects/${project.id}/lessons`, { claim, sources: [{ kind: 'user_said', ref: 'smoke' }], anchors: [{ type: 'topic', value: '存檔' }], ...(lessonIds.length ? { relates_to: [`lesson:${lessonIds[0]}`] } : {}) });
    lessonIds.push(answer.id ?? answer.lessonId);
  }
  assert.ok(topic.id);

  // ---- 300 nodes, FPS while dragging ---------------------------------------------------
  console.log('Knowledge graph: 300 nodes');
  await openGraph();
  await $('graph-test-nodes').click();
  await page.waitForFunction(() => Number(document.querySelector('[data-testid="graph"]')?.getAttribute('data-nodes')) >= 300, null, { timeout: 30_000 });
  const nodes = Number(await $('graph').getAttribute('data-nodes'));
  await sleep(1200);
  const fps = await dragAndMeasure();
  assert.ok(fps >= 30, `FPS ${fps}`);
  passed('graph 2-1', `${nodes} nodes: ${fps} FPS while dragging to turn (overlay of the test entry)`);
  await shot('71-graph-3d');
  if (options.model) {
    // The mind map's +N is compared with the graph: let the edges settle first.
    vectorSeconds = await waitForVectors();
    await page.reload();
    await page.locator('[data-testid="connection"][data-state="live"][data-ready="true"]').waitFor({ timeout: 20_000 });
    await openGraph();
    await sleep(1500);
  }

  // ---- the mind map ---------------------------------------------------------------------
  console.log('Knowledge graph: mind map');
  await $('graph-search').fill('存檔');
  await $('graph-result').first().waitFor();
  assert.equal(await $('graph-result').first().innerText(), '存檔', 'the exact name comes first');
  await $('graph-result').first().click();
  await $('graph-mind').waitFor();
  const graph = await api('GET', `/projects/${project.id}/graph`);
  const centerId = await $('graph-mind').getAttribute('data-center');
  const degree = (id) => graph.edges.filter((edge) => edge.from === id || edge.to === id).length;
  const groups = await $('graph-group').evaluateAll((list) => list.map((group) => ({ kind: group.getAttribute('data-kind'), total: Number(group.getAttribute('data-total')), items: [...group.querySelectorAll('[data-testid="graph-mind-node"]')].map((item) => ({ id: item.getAttribute('data-id'), more: Number(item.getAttribute('data-more')) })) })));
  for (const group of groups) {
    assert.ok(group.items.length <= 12, `${group.kind}: ${group.items.length}`);
    const expected = new Set(graph.edges.filter((edge) => edge.kind === group.kind && (edge.from === centerId || edge.to === centerId)).map((edge) => (edge.from === centerId ? edge.to : edge.from)));
    assert.equal(group.total, expected.size, `${group.kind} total`);
    for (const item of group.items) {
      assert.ok(expected.has(item.id), `${item.id} is related by ${group.kind}`);
      assert.equal(item.more, degree(item.id) - 1, `+N of ${item.id}`);
    }
  }
  assert.ok(groups.length >= 1 && (await $('graph-side-left').count()) === 1 && (await $('graph-side-right').count()) === 1);
  // One kind: its items split over both sides, at most 12 together, under one shared name in the middle.
  const perKind = new Map();
  for (const group of groups) perKind.set(group.kind, (perKind.get(group.kind) ?? 0) + group.items.length);
  for (const [kind, shown] of perKind) assert.ok(shown <= 12, `${kind}: ${shown} shown in all`);
  if (perKind.size === 1) assert.match(await $('graph-shared-group').innerText(), /12／共 \d+|12 of \d+/);
  passed('graph 2-2', `mind map around 「存檔」: ${groups.map((group) =>`${group.kind} ${group.items.length}/${group.total}`).join(', ')}, on both sides; every group at most 12, every +N matches the graph`);
  await shot('72-graph-mind');
  // A node of the mind map becomes the new center; the trail keeps it.
  const next = page.locator('[data-testid="graph-mind-node"]').first();
  const nextId = await next.getAttribute('data-id');
  await next.click();
  await page.locator(`[data-testid="graph-mind"][data-center="${nextId}"]`).waitFor();
  assert.equal(await $('graph-trail-item').count(), 2);
  await shot('73-graph-mind-next');
  await page.keyboard.press('Escape');
  await $('graph-mind').waitFor({ state: 'detached' });
  passed('graph 2-2', 'a node of the mind map becomes the center (the trail has 2); Esc goes back to 3D');

  // ---- kept places and offline ----------------------------------------------
  const before = (await api('GET', `/projects/${project.id}/graph`)).nodes.map((node) => [node.id, node.x, node.y, node.z]);
  await app.close();
  await launch();
  await toProject(page);
  await openGraph();
  await page.waitForFunction(() => Number(document.querySelector('[data-testid="graph"]')?.getAttribute('data-nodes')) >= 300, null, { timeout: 30_000 });
  const after = (await api('GET', `/projects/${project.id}/graph`)).nodes.map((node) => [node.id, node.x, node.y, node.z]);
  assert.deepEqual(after, before);
  passed('graph 2-4', `closed and opened again: all ${after.length} nodes in the same places`);
  assert.deepEqual(outside, [], 'the window asked nothing of the network');
  passed('graph 2-5', 'the window made no request outside LUDYN itself, and core ran with a proxy that goes nowhere: the graph opened');
  const vectors = await api('GET', '/knowledge/vectors');
  assert.equal(vectors.vectorIndex, true, 'sqlite-vec loaded: ' + vectors.vectorIndexProblem);
  passed('graph e', `sqlite-vec loaded in this build (${options.model ? 'with the real model' : 'no model here'}, so meaning search is ${vectors.ready ? 'on' : 'off'}; ${vectors.waiting} objects wait for vectors)`);
  await shot('74-graph-reopened');

  if (options.model) {
    // ---- the real model: every object gets a vector; real "close in meaning" edges; dashed lines -------
    console.log('Real embedding model');
    const seconds = vectorSeconds + (await waitForVectors());
    const done = await api('GET', '/knowledge/vectors');
    const graph = await api('GET', `/projects/${project.id}/graph`);
    const meaning = graph.edges.filter((edge) => edge.kind === 'meaning');
    assert.ok(meaning.length > 0, 'the real model gives some "close in meaning" edges');
    assert.ok(meaning.every((edge) => edge.score >= 0.55), JSON.stringify(meaning.find((edge) => edge.score < 0.55)));
    // The test entry's 300 lessons go straight into the database without the search index, so they have no vectors;
    // the edges come from the things this run made through the API (lessons, scraps, wiki pages, topics).
    passed('graph 2-3', `no object waits for vectors (${seconds} s of waiting, ready ${done.ready}); ${meaning.length} "close in meaning" edges among the objects made through the API (the test entry's 300 lessons have no vectors), every one at cosine >= 0.55`);
    await page.reload();
    await page.locator('[data-testid="connection"][data-state="live"][data-ready="true"]').waitFor({ timeout: 20_000 });
    await openGraph();
    await sleep(1500);
    await shot('75-graph-meaning');
    passed('graph', 'the 3D graph with the dashed "close in meaning" lines (picture 75)');
    // The 40-question search test from the settings page.
    await $('open-settings').click();
    await $('settings-tab-general').click();
    await $('search-probe-run').click();
    await $('search-probe-hybrid').waitFor({ timeout: 300_000 });
    const probeText = await $('search-probe-result').innerText();
    await $('search-probe').scrollIntoViewIfNeeded();
    await shot('76-search-probe');
    // Its words take what the button leaves, with the assistant's panel open or not.
    const probeWide = await page.evaluate(() => {
      const of = (selector) => document.querySelector(`[data-testid="search-probe"]${selector}`).getBoundingClientRect().width;
      return { card: of(''), words: of(' .setting__text'), button: of(' .button') };
    });
    assert.ok(probeWide.words >= probeWide.card - probeWide.button - 60, `the search test's words are squeezed: ${JSON.stringify(probeWide)}`);
    // Full text alone matches any word: the page must show that figure (21/40), not 0/40.
    const fullTextLine = probeText.split('\n').find((line) => /只用全文|Full text only/.test(line)) ?? '';
    assert.ok(!/：0\/40|: 0\/40/.test(fullTextLine), `full text alone on the page: ${fullTextLine}`);
    passed('graph c', `the 40-question test runs from the settings page: ${probeText.split('\n').slice(0, 2).join(' / ')}`);
    // "Building the meaning index: N left": thirty lessons at once through the API, the Bench straight after.
    for (let index = 1; index <= 30; index++) {
      await api('POST', `/projects/${project.id}/lessons`, { claim: `批次心得 ${index}：第 ${index} 關的敵人重生點離鏡頭邊緣至少 ${index} 格`, sources: [{ kind: 'user_said', ref: 'smoke' }] });
    }
    await $('open-bench').click();
    await $('bench-meaning-building').waitFor({ timeout: 20_000 });
    const building = await $('bench-meaning-building').innerText();
    await shot('77-meaning-building');
    passed('graph g', `the Bench says ${building} while the vectors of 30 new lessons are made`);
    await waitForVectors();
    await $('bench-meaning-building').waitFor({ state: 'detached', timeout: 60_000 });
    passed('graph g', 'the line goes away once every vector is made');
    await openGraph();
  }

  // The click-wobble test entry measures right. Twenty made-up clicks that each move 3 px while pressed
  // must read 3 px; real numbers need a person's own clicks.
  await $('graph-wobble').click();
  const target = await $('wobble-target').boundingBox();
  for (let click = 0; click < 20; click++) {
    const x = target.x + 40 + click * 4;
    const y = target.y + target.height / 2;
    await page.mouse.move(x, y);
    await page.mouse.down();
    await page.mouse.move(x + 3, y);
    await page.mouse.up();
  }
  const wobble = JSON.parse(await $('wobble-json').inputValue());
  assert.equal(wobble.clicks.length, 20);
  assert.equal(wobble.max, 3);
  assert.equal(wobble.median, 3);
  passed('graph 05', `the click-wobble entry measures made-up clicks right (moved 3 px → median ${wobble.median}, max ${wobble.max}); a person's own clicks are still to be measured`);
  await page.keyboard.press('Escape');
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
