// The window pass on screen: the waiting tray only takes it to the work area; the work area lowers the level,
// picks the end, holds "准" 0.8 s, then 3 s of wet ink. Opens LUDYN window and takes pictures. The CLIs are
// stand-ins; no member is started.
//
// No member can ask for a pass in a running LUDYN yet: play_open is not wired in core until the window part (main)
// exists. So this script writes two waiting passes straight into this run's own database (test data, in the temporary
// profile only), then everything after that goes through the window and core's routes.

import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { parseArgs } from 'node:util';
import { electron } from './lib/electron.mjs';
import { pressDesk } from './lib/new-look.mjs';

const root = path.resolve(import.meta.dirname, '..');
const { values: options } = parseArgs({ options: { shots: { type: 'string' } } });
const shotsDir = path.resolve(root, options.shots ?? path.join(os.tmpdir(), 'ludyn-play-pass-screens'));
mkdirSync(shotsDir, { recursive: true });
const work = mkdtempSync(path.join(os.tmpdir(), 'ludyn-play-pass-'));
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
let step = 0;
const passed = (text) => console.log(`  ok ${String(++step).padStart(2)}  ${text}`);
const measures = {};

const folder = path.join(work, '城堡遊戲');
mkdirSync(folder, { recursive: true });
const profile = path.join(work, 'profile');
mkdirSync(profile, { recursive: true });
const fakeCli = path.join(root, 'tests', 'fixtures', 'fake-cli.mjs');
const bin = path.join(work, 'bin');
mkdirSync(bin);
for (const [file, persona] of [['claude', 'claude'], ['codex', 'codex'], ['agy', 'agy']]) writeFileSync(path.join(bin, `${file}.cmd`), ['@echo off', `set "FAKECLI_PERSONA=${persona}"`, `"${process.execPath}" "${fakeCli}" %*`, ''].join('\r\n'));
writeFileSync(path.join(profile, 'settings.jsonc'), JSON.stringify({ 'cli.claudeCodePath': path.join(bin, 'claude.cmd'), 'cli.codexPath': path.join(bin, 'codex.cmd'), 'cli.antigravityPath': path.join(bin, 'agy.cmd') }, null, 2));

let app;
let page;
let access;
async function api(method, route, body) {
  const response = await fetch(access.baseUrl + route, { method, headers: { Authorization: `Bearer ${access.token}`, ...(body === undefined ? {} : { 'Content-Type': 'application/json' }) }, body: body === undefined ? undefined : JSON.stringify(body) });
  const text = await response.text();
  if (!response.ok) throw new Error(`${method} ${route} -> ${response.status} ${text}`);
  return text ? JSON.parse(text) : undefined;
}
const size = (width, height) => app.evaluate(({ BrowserWindow }, [w, h]) => BrowserWindow.getAllWindows()[0].setContentSize(w, h), [width, height]);
const $ = (testId) => page.locator(`[data-testid="${testId}"]`);
const shot = async (name, locator) => {
  const user = os.userInfo().username;
  await page.evaluate((user) => {
    const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
    for (let node = walker.nextNode(); node; node = walker.nextNode()) if (node.nodeValue.includes(user)) node.nodeValue = node.nodeValue.split(user).join('<user>');
  }, user);
  await (locator ?? page).screenshot({ path: path.join(shotsDir, `${name}.png`) });
};
const holdOn = async (locator, ms) => {
  await locator.scrollIntoViewIfNeeded();
  const box = await locator.boundingBox();
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
  await page.mouse.down();
  await sleep(ms);
  await page.mouse.up();
};

let exitCode = 0;
try {
  const env = { ...process.env, LOCALAPPDATA: path.join(work, 'localappdata') };
  for (const name of Object.keys(env)) if (name.toUpperCase() === 'PATH') env.PATH = `${bin};${env[name]}`;
  for (const name of Object.keys(env)) if (name.toUpperCase() === 'PATH' && name !== 'PATH') delete env[name];
  delete env.ELECTRON_RENDERER_URL;
  app = await electron.launch({ playShown: true, executablePath: createRequire(import.meta.url)('electron'), args: [root, `--profile=${profile}`], env, timeout: 60_000 });
  page = await app.firstWindow({ timeout: 30_000 });
  await page.locator('[data-testid="connection"][data-state="live"][data-ready="true"]').waitFor({ timeout: 20_000 });
  await page.evaluate(() => document.fonts.ready);
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setPosition(20, 10));
  await size(1366, 768);
  access = await page.evaluate(() => window.ludynShell.getApiAccess());

  const projectId = (await api('POST', '/projects', { folderPath: folder })).id;
  const member = (await api('POST', `/projects/${projectId}/members`, { roleId: 'designer', cli: 'codex', name: '阿澈' })).id;
  await api('PATCH', `/projects/${projectId}`, { isOpen: true });
  await api('PATCH', '/workspace', { activeProjectId: projectId });
  // The work area (the worksheet) is there while the member runs; a pass only comes from a running member anyway.
  await api('POST', `/members/${member}/sessions`, { mode: 'fresh' });

  // The test data: two waiting passes of this member, one asking to operate with five sites read this turn, one asking
  // only to view (so "可操作" cannot be picked).
  const db = new DatabaseSync(path.join(profile, 'state', 'studio.sqlite'));
  db.exec('PRAGMA busy_timeout = 5000;');
  const now = new Date().toISOString();
  const insert = db.prepare("INSERT INTO window_passes (id, project_id, member_id, quest_id, turn_id, sites, level_asked, state, asked_at, taint) VALUES (?, ?, ?, NULL, NULL, ?, ?, 'waiting', ?, ?)");
  insert.run('wps_operate', projectId, member, JSON.stringify(['https://docs.example.org']), 'operate', now, JSON.stringify(['docs.example.org', 'forum.example.net', 'wiki.example.com', 'blog.example.io', 'cdn.example.dev']));
  insert.run('wps_view', projectId, member, JSON.stringify(['https://shop.example.com']), 'view', now, JSON.stringify([]));
  db.close();
  await page.reload();
  await page.locator('[data-testid="connection"][data-state="live"][data-ready="true"]').waitFor({ timeout: 20_000 });

  // 1. The waiting tray: the pass with its title, the ask, the "read this turn" line (3 named, 另外 2 個), only
  //    到工作區批 and the line under it; no allow of any kind here.
  if ((await $('desk-panel').count()) === 0) await pressDesk(page);
  await $('desk-panel').waitFor();
  const trayPass = page.locator('[data-testid="tray-card"] [data-testid="pass-slip"][data-pass="wps_operate"]');
  await trayPass.waitFor({ timeout: 10_000 });
  const tray = await trayPass.evaluate((node) => ({
    title: node.querySelector('.pass__title').textContent,
    ask: node.querySelector('[data-testid="pass-ask"]').textContent,
    taint: node.querySelector('[data-testid="pass-taint"]').textContent,
    buttons: [...node.querySelectorAll('button')].map((button) => button.textContent),
    primaries: [...node.querySelectorAll('.button--primary')].map((button) => button.textContent),
    hint: node.textContent.includes('借窗單要到工作區按住「准」才能准。'),
  }));
  measures.tray = tray;
  assert.equal(tray.title, '借窗單');
  assert.equal(tray.ask, '阿澈 想在試玩窗用「https://docs.example.org」（可操作），到 這件差事結束時');
  assert.equal(tray.taint, '本輪讀過：docs.example.org、forum.example.net、wiki.example.com 另外 2 個');
  assert.deepEqual(tray.buttons, ['到工作區批'], 'nothing else in the tray');
  assert.equal(tray.hint, true);
  await shot('01-tray-pass');
  passed('tray: 借窗單, the ask, 本輪讀過 three sites and 另外 2 個, only 到工作區批 with the line under it');

  // 2. To the work area: level and end as segments, 不准 and the held 准 with its line.
  await trayPass.locator('[data-testid="pass-to-work"]').click();
  const workPass = page.locator('[data-testid="worksheet"] [data-testid="pass-slip"][data-pass="wps_operate"]');
  await workPass.waitFor({ timeout: 10_000 });
  // Codex asks once whether LUDYN may put its file in the project; not now (it is not what this script looks at).
  const notNow = page.getByRole('button', { name: '先不要' });
  if ((await notNow.count()) > 0) {
    await notNow.first().click();
    await notNow.first().waitFor({ state: 'detached', timeout: 5000 });
  }
  await workPass.scrollIntoViewIfNeeded();
  const viewPass = page.locator('[data-testid="worksheet"] [data-testid="pass-slip"][data-pass="wps_view"]');
  assert.equal(await viewPass.locator('[data-testid="pass-level-operate"]').isDisabled(), true, 'asked only to view: 可操作 cannot be picked');
  assert.equal(await viewPass.locator('[data-testid="pass-level-operate"]').getAttribute('title'), '只能降，不能比隊員要的高');
  const workMeasures = await workPass.evaluate((node) => ({
    level: [...node.querySelectorAll('[data-testid^="pass-level-"]')].map((button) => [button.textContent, button.getAttribute('aria-pressed')]),
    expires: [...node.querySelectorAll('[data-testid^="pass-expires-"]')].map((button) => [button.textContent, button.getAttribute('aria-pressed')]),
    holdLine: node.querySelector('[data-testid="pass-hold-line"]').textContent,
    primaries: [...node.querySelectorAll('.button--primary')].map((button) => button.textContent),
  }));
  measures.work = workMeasures;
  assert.deepEqual(workMeasures.level, [['只看', 'false'], ['可操作', 'true']]);
  assert.deepEqual(workMeasures.expires, [['這件差事結束時', 'true'], ['30 分鐘', 'false'], ['2 小時', 'false']]);
  assert.equal(workMeasures.holdLine, '按住「准」0.8 秒。');
  assert.deepEqual(workMeasures.primaries, ['准']);
  await shot('02-work-pass');
  passed('work area: 等級 只看/可操作 (可操作 off with its reason when only view was asked), 到期 with the quest end first, 不准 and 准, 按住「准」0.8 秒。');

  // 3. Let go too early: nothing happens, the line stands out; held long enough: wet ink, 3 s, take back or send.
  await workPass.locator('[data-testid="pass-expires-30m"]').click();
  await workPass.locator('[data-testid="pass-level-view"]').click();
  await holdOn(workPass.locator('[data-testid="pass-allow"]'), 250);
  await workPass.locator('[data-testid="pass-hold-line"][data-flash="true"]').waitFor({ timeout: 2000 });
  assert.equal((await api('GET', `/projects/${projectId}/window-passes`)).items.find((one) => one.id === 'wps_operate').ink, undefined, 'too short: nothing sent');
  await shot('03-work-too-short');
  await holdOn(workPass.locator('[data-testid="pass-allow"]'), 1000);
  await workPass.locator('[data-testid="pass-ink"]').waitFor({ timeout: 5000 });
  assert.ok((await workPass.locator('[data-testid="pass-ink"]').innerText()).includes('借窗單：准了'));
  await shot('04-work-ink');
  await workPass.locator('[data-testid="pass-withdraw"]').click();
  await workPass.locator('[data-testid="pass-allow"]').waitFor({ timeout: 5000 });
  assert.equal((await api('GET', `/projects/${projectId}/window-passes`)).items.find((one) => one.id === 'wps_operate').state, 'waiting', 'taken back: waiting again');
  passed('too short: nothing sent, the line stands out; held: 借窗單：准了 in wet ink; 收回 brings it back to waiting');

  // 4. Held again and sent at once: granted at the lowered level and the chosen end; 已准 and 收回.
  await holdOn(workPass.locator('[data-testid="pass-allow"]'), 1000);
  await workPass.locator('[data-testid="pass-send-now"]').click();
  // Answered, it asks for nothing: it folds to its line, and opens there.
  await page.locator('[data-testid="slip-bar"][data-slip="wps_operate"] [data-testid="slip-open"][aria-expanded="false"]').click({ timeout: 5000 });
  await workPass.locator('[data-testid="pass-granted"]').waitFor({ timeout: 5000 });
  const granted = (await api('GET', `/projects/${projectId}/window-passes`)).items.find((one) => one.id === 'wps_operate');
  assert.deepEqual([granted.state, granted.levelGranted, granted.expires], ['granted', 'view', '30m']);
  assert.ok((await workPass.locator('[data-testid="pass-ask"]').innerText()).includes('（只看），到 30 分鐘'));
  await shot('05-work-granted');
  await workPass.locator('[data-testid="pass-revoke"]').click();
  await workPass.waitFor({ state: 'detached', timeout: 5000 });
  passed('sent at once: granted 只看 for 30 分鐘, 已准 with 收回; 收回 takes it back and the slip leaves');

  // 5. 不准 goes through wet ink as well; when it dries the slip leaves the work area and the tray.
  await viewPass.locator('[data-testid="pass-refuse"]').click();
  await viewPass.locator('[data-testid="pass-ink"]').waitFor({ timeout: 5000 });
  assert.ok((await viewPass.locator('[data-testid="pass-ink"]').innerText()).includes('借窗單：不准'));
  await viewPass.waitFor({ state: 'detached', timeout: 8000 });
  passed('不准: 借窗單：不准 in wet ink, and the slip leaves once it dries');

  // 6. At 860 x 540 the work area pass still fits (a new one, written the same way).
  const db2 = new DatabaseSync(path.join(profile, 'state', 'studio.sqlite'));
  db2.exec('PRAGMA busy_timeout = 5000;');
  db2.prepare("INSERT INTO window_passes (id, project_id, member_id, quest_id, turn_id, sites, level_asked, state, asked_at, taint) VALUES ('wps_small', ?, ?, NULL, NULL, ?, 'operate', 'waiting', ?, ?)").run(projectId, member, JSON.stringify(['https://docs.example.org', 'https://api.example.org']), new Date().toISOString(), JSON.stringify(['docs.example.org']));
  db2.close();
  await size(860, 540);
  await page.reload();
  await page.locator('[data-testid="connection"][data-state="live"][data-ready="true"]').waitFor({ timeout: 20_000 });
  if ((await $('desk-panel').count()) === 0) await pressDesk(page);
  const small = page.locator('[data-testid="tray-card"] [data-testid="pass-slip"][data-pass="wps_small"]');
  await small.waitFor({ timeout: 10_000 });
  const smallTray = await small.evaluate((node) => ({ sideways: node.scrollWidth > node.clientWidth, width: Math.round(node.getBoundingClientRect().width) }));
  measures.tray860 = smallTray;
  assert.equal(smallTray.sideways, false);
  await shot('06-tray-pass-860');
  await small.locator('[data-testid="pass-to-work"]').click();
  const smallWork = page.locator('[data-testid="worksheet"] [data-testid="pass-slip"][data-pass="wps_small"]');
  await smallWork.waitFor({ timeout: 10_000 });
  await smallWork.scrollIntoViewIfNeeded();
  const work860 = await smallWork.evaluate((node) => ({ sideways: node.scrollWidth > node.clientWidth, width: Math.round(node.getBoundingClientRect().width) }));
  measures.work860 = work860;
  assert.equal(work860.sideways, false);
  await shot('07-work-pass-860');
  passed(`860x540: the tray pass (${smallTray.width}px) and the work area pass (${work860.width}px) fit with no sideways scroll`);

  writeFileSync(path.join(shotsDir, 'measures.json'), JSON.stringify(measures, null, 2));
} catch (error) {
  exitCode = 1;
  console.error(error);
  try {
    await shot('zz-failure');
  } catch {
    // no window
  }
} finally {
  await app?.close().catch(() => {});
}
console.log(exitCode === 0 ? `play pass screens: ${step} steps ok; pictures in ${shotsDir}` : 'play pass screens: FAILED');
process.exit(exitCode);
