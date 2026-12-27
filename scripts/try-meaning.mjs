// Opens a development build of LUDYN that has search by meaning, to try it by hand (the LUDYN that is given out has
// none). The model is the folder already on this computer; nothing is downloaded. What is made is kept in a folder of
// its own, never in %LOCALAPPDATA%\LUDYN.
//
//   npm run try:rag
//   npm run try:rag -- --model <folder> --profile <folder>
//   node scripts/try-meaning.mjs --check <folder for pictures>    the same LUDYN on a temporary folder, looked at by a program:
//                                                                 five lessons, a question in other words, the maps, the 40 questions
//
// The build is kept apart in out/try-meaning/ and made again when the checkout has another commit or changes in src.

import { spawn, spawnSync } from 'node:child_process';
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { parseArgs } from 'node:util';
import { modelFiles } from '../src/core/knowledge/model-files.ts';
import { devElectron } from './dev-electron.mjs';
import { modelFolder } from './lib/model-folder.ts';
import { netLogArgs, watchNetwork } from './lib/net-watch.mjs';

const root = path.resolve(import.meta.dirname, '..');
const { values: options } = parseArgs({
  options: {
    model: { type: 'string', default: modelFolder() },
    profile: { type: 'string', default: path.join(os.homedir(), 'LUDYN-rag-test', 'data') },
    check: { type: 'string' },
  },
});
const model = path.resolve(options.model);
if (!modelFiles(model)) {
  console.error(`找不到模型：${model}\n這個資料夾裡要有 model_int8.onnx（或放在 onnx 裡）、tokenizer.json、tokenizer_config.json。`);
  process.exit(1);
}
const work = options.check ? mkdtempSync(path.join(os.tmpdir(), 'ludyn-meaning-')) : null;
const profile = work ? path.join(work, 'data') : path.resolve(options.profile);
if (!work && process.env.LOCALAPPDATA && profile.toLowerCase().startsWith(path.join(process.env.LOCALAPPDATA, 'LUDYN').toLowerCase())) {
  console.error('這個測試入口不能用你平常的 LUDYN 資料夾。');
  process.exit(1);
}

const git = (...args) => spawnSync('git', args, { cwd: root, encoding: 'utf8', windowsHide: true }).stdout.trim();
const build = path.join(root, 'out', 'try-meaning');
const madeFrom = path.join(build, 'made-from.txt');
const now = `${git('rev-parse', 'HEAD')} ${git('diff', 'HEAD', '--', 'src', 'assets', 'electron.vite.config.ts').length}`;
if (!existsSync(madeFrom) || readFileSync(madeFrom, 'utf8') !== now) {
  console.log('正在做測試版，不到一分鐘…');
  // A development build into dist/ first, as every build is made; then its copy, so that later builds do not change it.
  const env = Object.fromEntries(Object.entries(process.env).filter(([name]) => !/^LUDYN_/i.test(name)));
  if (spawnSync('npm run compile', { cwd: root, env, shell: true, stdio: ['ignore', 'ignore', 'inherit'] }).status !== 0) process.exit(1);
  rmSync(build, { recursive: true, force: true });
  for (const one of ['dist', 'assets', 'resources', 'package.json']) cpSync(path.join(root, one), path.join(build, one), { recursive: true });
  writeFileSync(madeFrom, now);
}

mkdirSync(profile, { recursive: true });
// The drawer's key is system-wide and may belong to another LUDYN that is open.
const settings = path.join(profile, 'settings.jsonc');
if (!existsSync(settings)) writeFileSync(settings, JSON.stringify({ 'drawer.key': '', ...(work ? { 'language.interface': 'zh-TW', 'appearance.splash': false } : {}) }));
const env = Object.fromEntries(Object.entries(process.env).filter(([name]) => !/^LUDYN_/i.test(name) && name !== 'ELECTRON_RENDERER_URL' && name !== 'ELECTRON_RUN_AS_NODE'));
env.LUDYN_EMBED_MODEL_DIR = model;
if (work) env.LOCALAPPDATA = path.join(work, 'local');
console.log(`模型：${model}\n這次的資料：${profile}`);
const ludyn = spawn(await devElectron(), [build, `--profile=${profile}`, ...(work ? ['--remote-debugging-port=0', ...netLogArgs(path.join(work, 'net-log.json'))] : [])], { cwd: build, env, stdio: ['ignore', 'ignore', work ? 'pipe' : 'ignore'] });
const closed = new Promise((resolve) => ludyn.on('exit', resolve));
if (!work) {
  console.log('LUDYN 打開了。用完把它關掉就好；資料會留著，下次接著用。');
  await closed;
  process.exit(0);
}

// ---- looked at by a program ------------------------------------------------------------------------------------------------
const { default: assert } = await import('node:assert/strict');
const { chromium } = await import('playwright-core');
const shots = path.resolve(root, options.check);
mkdirSync(shots, { recursive: true });
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const watch = watchNetwork(ludyn.pid, path.join(work, 'net-log.json'));
const address = new Promise((resolve, reject) => {
  let said = '';
  ludyn.stderr.on('data', (part) => {
    said += part;
    const found = /DevTools listening on (ws:\S+)/.exec(said);
    if (found) resolve(found[1]);
  });
  void closed.then(() => reject(new Error(`LUDYN closed: ${said.slice(-400)}`)));
});
let failed = null;
try {
  const browser = await chromium.connectOverCDP(await address);
  let page;
  for (let tries = 0; !page && tries < 150; tries++, await sleep(200)) page = browser.contexts()[0]?.pages().find((one) => one.url().startsWith('ludyn-ui://'));
  await page.locator('[data-testid="connection"][data-state="live"][data-ready="true"]').waitFor({ timeout: 30_000 });
  const access = await page.evaluate(() => window.ludynShell.getApiAccess());
  const api = async (method, route, body) => {
    const response = await fetch(access.baseUrl + route, { method, headers: { Authorization: `Bearer ${access.token}`, 'Content-Type': 'application/json' }, body: body === undefined ? undefined : JSON.stringify(body) });
    const text = await response.text();
    if (!response.ok) throw new Error(`${method} ${route} -> ${response.status} ${text}`);
    return text ? JSON.parse(text) : null;
  };
  const $ = (id) => page.locator(`[data-testid="${id}"]`);
  const shot = async (name) => (await sleep(700), await page.screenshot({ path: path.join(shots, `${name}.png`) }));
  const game = path.join(work, '測試專案');
  mkdirSync(game);
  const project = await api('POST', '/projects', { folderPath: game });
  await api('PATCH', `/projects/${project.id}`, { isOpen: true });
  const claims = ['存檔要在背景執行緒序列化，不然畫面會卡住半秒。', '主選單的按鈕要支援手把，用十字鍵移動。', '敵人的血量照關卡成長，每關多一成。', '背景音樂切換時要淡出，不然會有爆音。', '跳躍要有土狼時間，離開平台後一小段時間還能跳。'];
  for (const claim of claims) await api('POST', `/projects/${project.id}/lessons`, { claim, detail: claim, sources: [{ kind: 'user_said', ref: 'check' }] });
  const began = Date.now();
  for (;;) {
    const map = await api('GET', `/projects/${project.id}/lesson-map/meaning`);
    if (Object.keys(map.points).length === claims.length) break;
    if (Date.now() - began > 300_000) throw new Error('no vectors after 5 minutes');
    await sleep(500);
  }
  console.log(`  ok  ${claims.length} 則心得的向量 ${((Date.now() - began) / 1000).toFixed(1)} 秒算好`);
  const question = '為什麼按儲存的時候遊戲會頓一下';
  const asked = Date.now();
  const found = await api('GET', `/projects/${project.id}/shelf?q=${encodeURIComponent(question)}`);
  assert.equal((found.lessons ?? found.items)[0]?.claim, claims[0]);
  console.log(`  ok  換句話問「${question}」：第 1 名「${claims[0]}」（${Date.now() - asked} ms）`);

  await page.reload();
  await page.locator('[data-testid="connection"][data-state="live"][data-ready="true"]').waitFor({ timeout: 30_000 });
  if ((await $('open-project').count()) > 0) await $('open-project').first().click();
  await $('open-bench').click();
  await $('bench-help').waitFor();
  assert.equal(await $('bench-meaning-off').count(), 0, 'the bench does not say that search by meaning is off');
  await shot('01-bench');
  await $('open-shelf').click();
  await page.locator('[data-testid^="shelf"]').first().waitFor();
  const search = page.locator('[data-testid="shelf-search"]').first();
  await search.fill(question);
  await page.getByText(claims[0]).first().waitFor({ timeout: 20_000 });
  await shot('02-shelf-asked-in-other-words');

  await $('open-settings').first().click();
  await $('settings-tab-general').click();
  await $('search-probe-run').scrollIntoViewIfNeeded();
  await $('search-probe-run').click();
  await $('search-probe-hybrid').waitFor({ timeout: 300_000 });
  await $('search-probe').scrollIntoViewIfNeeded();
  await shot('03-forty-questions');
  // The assistant's panel beside it: the words keep all but the button's width.
  await $('open-outside').click();
  await $('outside').waitFor();
  await $('search-probe').scrollIntoViewIfNeeded();
  await shot('04-with-the-assistant');
  const wide = await page.evaluate(() => {
    const of = (selector) => document.querySelector(`[data-testid="search-probe"]${selector}`).getBoundingClientRect().width;
    return { card: of(''), words: of(' .setting__text'), button: of(' .button') };
  });
  assert.ok(wide.words >= wide.card - wide.button - 60, JSON.stringify(wide));
  console.log(`  ok  助理面板打開時，卡片 ${Math.round(wide.card)} px 寬，字佔 ${Math.round(wide.words)} px`);
  const said = (await $('search-probe-result').innerText()).split('\n').filter(Boolean);
  console.log(`  ok  搜尋品質測試：\n${said.map((line) => `        ${line}`).join('\n')}`);
  const probe = await api('POST', '/knowledge/probe');
  writeFileSync(path.join(shots, 'forty-questions.json'), `${JSON.stringify({ questions: probe.questions, fullText: probe.fullText, hybrid: probe.hybrid, byKind: probe.byKind, crossLanguage: probe.crossLanguage, embedMsPerChunk: probe.embedMsPerChunk, misses: probe.misses }, null, 2)}\n`);
  assert.ok(probe.hybrid.hits > probe.fullText.hits);
  // onnxruntime counts its own use for Microsoft unless it is told not to (embedder.ts): it keeps the counts in a
  // database of its own and sends them now and then.
  await sleep(90_000);
  const looks = watch.looks();
  assert.equal(existsSync(path.join(env.LOCALAPPDATA, 'Microsoft', 'DeveloperTools')), false, 'onnxruntime keeps no counts');
  await page.evaluate(() => window.close());
  await browser.close();
  await Promise.race([closed, sleep(15_000)]);
  const hosts = (await watch.stop()).filter((one) => !/^wpad(\.|$)/.test(one.host));
  assert.deepEqual(hosts, [], 'connected to no host');
  assert.equal(existsSync(path.join(env.LOCALAPPDATA, 'Microsoft', 'DeveloperTools')), false, 'nor after it closed');
  console.log(`  ok  onnxruntime 沒有建自己的資料庫；模型用完再等 90 秒、到關掉為止沒有連到任何網址（看了 ${looks} 次）`);
} catch (error) {
  failed = error;
  console.error(error);
}
await watch.stop().catch(() => undefined);
// With every process it started, so that nothing holds its folder any more.
spawnSync('taskkill', ['/PID', String(ludyn.pid), '/T', '/F'], { windowsHide: true, stdio: 'ignore' });
await Promise.race([closed, sleep(15_000)]);
if (!failed) rmSync(work, { recursive: true, force: true, maxRetries: 10, retryDelay: 300 });
console.log(failed ? `FAILED (kept: ${work})` : `通過。截圖：${shots}`);
process.exit(failed ? 1 : 0);
