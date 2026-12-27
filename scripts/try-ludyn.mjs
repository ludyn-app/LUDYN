// For a person to try LUDYN by hand: one command opens LUDYN with a made-up project and a crew of stand-ins
// that answer slowly and stop for clearances. Always the same at the start; everything is in a temporary folder and is
// taken away when LUDYN is closed. No real CLI is started, the user's own LUDYN is not touched, no shortcut is written.
// 送出 goes to the receiving service run by this script on 127.0.0.1, in memory, and this LUDYN is its developer's as well,
// so what is sent comes in under 收到的回報 a few seconds later. A tag on the window says so all the time.
//
//   node scripts/try-ludyn.mjs             the build made last (made now if there is none)
//   node scripts/try-ludyn.mjs --build     makes it again from this checkout (it goes through dist/)
//
// It is the compiled app without LUDYN_FORMAL_BUILD: a formal build sends to an https address only, and that is not
// loosened for this. Only the switches for tests differ (scripts/check-formal-build.mjs lists them).
// The build is kept apart in out/try/, so working on LUDYN meanwhile does not change what is being tried. LUDYN is
// started as it would be by hand; this script only talks to it while the scene is put up, and then lets go of the
// window, so that the keyboard and the input method are the real ones.

import { spawn, spawnSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { cpSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { parseArgs } from 'node:util';
import { chromium } from 'playwright-core';
import { startLocalFeedback } from '../cloud/feedback/src/local.ts';
import { devElectron } from './dev-electron.mjs';
import { withoutRealClis } from './lib/electron.mjs';

const root = path.resolve(import.meta.dirname, '..');
const { values: options } = parseArgs({ options: { build: { type: 'boolean' }, check: { type: 'boolean' } } });
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const build = path.join(root, 'out', 'try');
const git = (...args) => spawnSync('git', args, { cwd: root, encoding: 'utf8' }).stdout.trim();

if (options.build || !existsSync(path.join(build, 'made-from.txt'))) {
  console.log('正在做試用版，不到一分鐘…');
  if (spawnSync('npm run compile', { cwd: root, shell: true, stdio: ['ignore', 'ignore', 'inherit'] }).status !== 0) process.exit(1);
  rmSync(build, { recursive: true, force: true });
  for (const one of ['dist', 'assets', 'resources', 'package.json']) cpSync(path.join(root, one), path.join(build, one), { recursive: true });
  // Said on the window itself, in the copy only.
  const html = path.join(build, 'dist', 'renderer', 'index.html');
  const tag = '<div data-testid="try-tag" style="position:fixed;left:50%;transform:translateX(-50%);bottom:0;z-index:2147483647;pointer-events:none;padding:2px 10px;border-radius:8px 8px 0 0;white-space:nowrap;background:#1c1c1c;color:#fff;font:700 12px sans-serif">試用：送出只會到這台電腦的測試服務</div>';
  const before = readFileSync(html, 'utf8');
  if (!before.includes('</body>')) throw new Error('index.html has no </body> to put the tag before');
  writeFileSync(html, before.replace('</body>', () => tag + '</body>'));
  writeFileSync(path.join(build, 'made-from.txt'), `${git('log', '-1', '--format=%h %s')}${git('diff', 'HEAD', '--numstat', '--', 'src') === '' ? '' : '（加上還沒 commit 的修改）'}\n`);
}

// What an earlier try left behind (closed with the terminal), unless it is still open.
const PREFIX = 'ludyn-try-';
const clear = (folder) => {
  try {
    rmSync(folder, { recursive: true, force: true, maxRetries: 20, retryDelay: 250 });
    return true;
  } catch {
    return false;
  }
};
for (const name of readdirSync(os.tmpdir())) {
  if (!name.startsWith(PREFIX)) continue;
  const pid = Number(existsSync(path.join(os.tmpdir(), name, 'pid')) ? readFileSync(path.join(os.tmpdir(), name, 'pid'), 'utf8') : 0);
  let open = false;
  try {
    open = pid > 0 && process.kill(pid, 0);
  } catch {
    open = false;
  }
  if (!open) clear(path.join(os.tmpdir(), name));
}

const work = mkdtempSync(path.join(os.tmpdir(), PREFIX));
const [profile, bin, game, local] = ['profile', 'bin', '城堡遊戲', 'local'].map((name) => path.join(work, name));
for (const folder of [profile, bin, path.join(game, 'src'), local]) mkdirSync(folder, { recursive: true });
writeFileSync(path.join(game, 'README.md'), '# 城堡遊戲\n\n給人試用 LUDYN 的示範專案，關掉就會刪除。\n');
writeFileSync(path.join(game, 'src', 'player.js'), 'export function jump(player) {\n  if (player.onGround) player.speedY = 12;\n}\n');
for (const args of [['init', '-q', '-b', 'main'], ['add', '.'], ['-c', 'user.name=demo', '-c', 'user.email=demo@example.invalid', 'commit', '-qm', 'demo']]) spawnSync('git', args, { cwd: game });
for (const persona of ['claude', 'codex']) {
  writeFileSync(path.join(bin, `${persona}.cmd`), ['@echo off', 'set "FAKECLI_DEMO=1"', 'set "FAKECLI_TRANSCRIPT=1"', `set "FAKECLI_PERSONA=${persona}"`, `"${process.execPath}" "${path.join(root, 'tests', 'fixtures', 'fake-cli.mjs')}" %*`, ''].join('\r\n'));
}
writeFileSync(path.join(profile, 'settings.jsonc'), JSON.stringify({ 'cli.claudeCodePath': path.join(bin, 'claude.cmd'), 'cli.codexPath': path.join(bin, 'codex.cmd'), 'language.interface': 'zh-TW', 'appearance.splash': false, 'drawer.key': '' }));

const KEY = randomBytes(24).toString('base64url');
const service = await startLocalFeedback({ developerKey: KEY });
const args = [`--profile=${profile}`];
// The stand-ins write their records here, and LUDYN looks here for them: never in the user's own.
const env = withoutRealClis({ ...process.env, LOCALAPPDATA: local, CLAUDE_CONFIG_DIR: path.join(work, 'claude'), CODEX_HOME: path.join(work, 'codex'), LUDYN_TEST_FEEDBACK_URL: service.url, LUDYN_TEST_FEEDBACK_EVERY_MS: '3000', LUDYN_FEEDBACK_KEY: KEY }, args);
delete env.ELECTRON_RENDERER_URL;
delete env.ELECTRON_RUN_AS_NODE;
const ludyn = spawn(await devElectron(), [build, ...args, '--remote-debugging-port=0'], { cwd: build, env, stdio: ['ignore', 'ignore', 'pipe'] });
writeFileSync(path.join(work, 'pid'), String(ludyn.pid));
const closed = new Promise((resolve) => ludyn.on('exit', resolve));
const address = new Promise((resolve, reject) => {
  let said = '';
  ludyn.stderr.on('data', (part) => {
    said += part;
    const found = /DevTools listening on (ws:\S+)/.exec(said);
    if (found) resolve(found[1]);
  });
  ludyn.on('exit', () => reject(new Error(`LUDYN 沒有打開：${said.slice(-400)}`)));
  ludyn.on('error', reject);
});
for (const signal of ['SIGINT', 'SIGTERM']) process.on(signal, () => ludyn.kill());

let failed = false;
try {
  const browser = await chromium.connectOverCDP(await address);
  let page;
  for (let tries = 0; !page && tries < 150; tries++, await sleep(200)) page = browser.contexts()[0]?.pages().find((one) => one.url().startsWith('ludyn-ui://'));
  if (!page) throw new Error('找不到 LUDYN 的視窗');
  await page.locator('[data-testid="connection"][data-state="live"][data-ready="true"]').waitFor({ timeout: 30_000 });
  const access = await page.evaluate(() => window.ludynShell.getApiAccess());
  const api = async (method, route, body) => {
    const response = await fetch(access.baseUrl + route, { method, headers: { Authorization: `Bearer ${access.token}`, 'Content-Type': 'application/json' }, body: body === undefined ? undefined : JSON.stringify(body) });
    const text = await response.text();
    if (!response.ok) throw new Error(`${method} ${route}: ${response.status} ${text}`);
    return text ? JSON.parse(text) : null;
  };
  const project = await api('POST', '/projects', { folderPath: game });
  await api('PATCH', `/projects/${project.id}`, { name: '城堡遊戲', isOpen: true });
  for (const one of (await api('GET', `/projects/${project.id}/members`)).items) await api('DELETE', `/members/${one.id}`);
  const crew = {};
  for (const [name, roleId, cli] of [['程式', 'engineer', 'claude-code'], ['企劃', 'designer', 'claude-code'], ['美術', 'artist', 'claude-code'], ['測試', 'tester', 'codex']]) {
    const member = (crew[name] = await api('POST', `/projects/${project.id}/members`, { roleId, cli, name }));
    await api('POST', `/members/${member.id}/sessions`, { mode: 'fresh' });
    for (let tries = 0; (await api('GET', `/members/${member.id}`)).now?.running !== true; tries++, await sleep(150)) if (tries > 130) throw new Error(`${name}沒有開始`);
  }
  for (const [name, title, text] of [['程式', '跳躍手感', '落地前 0.1 秒也收得到跳躍鍵。'], ['企劃', '決定主選單的音樂', '要 8-bit 還是管弦？']]) await api('POST', `/members/${crew[name].id}/quests`, { title, text });
  const pile = await api('POST', `/projects/${project.id}/piles`, { name: '戰鬥' });
  for (const body of ['頭目二階段換招', '破防時慢動作 0.2 秒']) await api('POST', `/projects/${project.id}/scraps`, { pileId: pile.id, body });
  await api('POST', `/projects/${project.id}/lessons`, { claim: '存檔要在主執行緒外序列化', kind: 'pitfall', sources: [{ kind: 'user_said', ref: '示範' }] });
  for (const name of ['程式', '美術']) await api('POST', `/members/${crew[name].id}/messages`, { text: '要放行：先跑一次建置' });
  await page.reload();
  await page.locator('[data-testid="connection"][data-state="live"][data-ready="true"]').waitFor({ timeout: 30_000 });
  // --check: what a person would see, looked at once, and closed again.
  if (options.check) {
    await sleep(6000);
    const $ = (id) => page.locator(`[data-testid="${id}"]`);
    const shot = (name) => page.screenshot({ path: path.join(root, 'out', `try-check-${name}.png`) });
    await shot('1-open');
    console.log(`等你處理的：${await $('desk-count').innerText()}`);
    if (!(await $('try-tag').isVisible())) throw new Error('畫面上沒有「試用」的標示');
    // Sent, come in, marked done, and seen done by the one who wrote it.
    await page.keyboard.press('F9');
    await $('fix-note-layer').waitFor({ timeout: 10_000 });
    await sleep(300);
    const box = await $('fix-note-layer').boundingBox();
    await page.mouse.move(box.x + box.width * 0.3, box.y + box.height * 0.3);
    await page.mouse.down();
    await page.mouse.move(box.x + box.width * 0.5, box.y + box.height * 0.5, { steps: 6 });
    await page.mouse.up();
    await $('fix-note-mark-words').fill('這裡太擠');
    await shot('2-mark');
    await $('fix-note-send').click();
    await $('fix-note-first').waitFor({ timeout: 5000 });
    await shot('3-first');
    await $('fix-note-first-yes').click();
    await $('fix-note-view').waitFor({ state: 'detached', timeout: 10_000 });
    console.log(`送出後：${await $('fix-note-said').innerText()}`);
    await $('fix-note-list-open').click();
    await page.locator('[data-testid="fix-note-side"] >> text=收到的回報').first().click();
    const came = $('fix-received-row').first();
    await came.waitFor({ timeout: 15_000 });
    await page.locator('.fixcard__thumb img').first().waitFor({ timeout: 10_000 });
    await shot('4-received');
    await came.locator('[data-testid="fix-received-fixed"]').click();
    await $('fix-received-version').fill(JSON.parse(readFileSync(path.join(build, 'package.json'), 'utf8')).version);
    await $('fix-received-fixed-yes').click();
    await page.locator('[data-testid="fix-note-side"] >> text=我寫的').first().click();
    await page.locator('[data-testid="fix-note-sending"]', { hasText: '這一版改好了' }).waitFor({ timeout: 15_000 });
    await shot('5-done');
    console.log('送出、收到、標成改好了、寫的人看到：都走過一次。');
  }
  await browser.close(); // only lets go of the window
  console.log(`LUDYN 已打開（${readFileSync(path.join(build, 'made-from.txt'), 'utf8').trim()}）。

可以試：
  1. 回報：按 F9，在畫面上拖一個框，寫一句話，按「送出」。約 3 秒後到右上「回報」旁的小箭頭 ›「收到的回報」，就會看到它。
     在那裡按「標成『改好了』」，版本填 ${JSON.parse(readFileSync(path.join(build, 'package.json'), 'utf8')).version}，再到「我寫的」看它變成「這一版改好了」。
     這是測試：只送到這台電腦，畫面下方有標示。關掉就不見。
  2. 工作看板：左邊「進度」›「工作看板」。按「＋ 加一件」寫幾件事，拖到別欄；拖到「在做」會先問要交給誰。在卡片的詳細裡按「要等…」，看連線。
  3. 三個換頁：點一位隊員，中間那一欄最上面換頁。「對話」看他中途說的話，「過程」看步驟，「手邊資料」看他讀了什麼，也可以搜尋。
  4. 換模型：按隊員名字下面的模型，換模型或推理程度。
  5. 終端機：讓隊員多做幾件事，來回切換幾位隊員，看畫面是不是馬上出來。
  6. 按 F8：我的桌面，上面有兩張要放行的單子。
  7. 在訊息框打一句話送出：他會慢慢回，每兩句會停下來要放行一次。
  8. 注音：在訊息框打注音，還沒選字就按 F8；再按 Esc，看字在不在、能不能接著打。在終端機再做一次。

關掉 LUDYN 的視窗就結束，示範資料會自動刪除。`);
  if (options.check) ludyn.kill();
} catch (error) {
  failed = true;
  console.error(`示範沒有準備好：${error.message}`);
  ludyn.kill();
}
await closed;
await service.close();
console.log(clear(work) ? '已收乾淨。' : `這個資料夾還有程式開著，下次執行會再刪：${work}`);
process.exit(failed ? 1 : 0);
