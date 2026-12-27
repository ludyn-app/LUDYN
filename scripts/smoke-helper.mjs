// A temporary helper: asked for by a member, allowed on a request slip in the waiting tray, gone when done. The
// stand-in CLI only.
//   node scripts/smoke-helper.mjs [--shots <folder>]
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync } from 'node:fs';
import { createRequire } from 'node:module';
import os from 'node:os';
import path from 'node:path';
import { parseArgs } from 'node:util';
import { electron } from './lib/electron.mjs';
import { standInClis } from './lib/stand-ins.mjs';
import { pressDesk, toProject } from './lib/new-look.mjs';

const root = path.resolve(import.meta.dirname, '..');
const { values: options } = parseArgs({ options: { shots: { type: 'string' } } });
const work = mkdtempSync(path.join(os.tmpdir(), 'ludyn-helper-'));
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
try {
  await launch();
  await api('PATCH', '/settings?scope=global', { values: { 'language.interface': 'zh-TW' } });
  const project = await api('POST', '/projects', { folderPath: game });
  await api('PATCH', `/projects/${project.id}`, { name: '星塵小鎮', isOpen: true });
  const member = await api('POST', `/projects/${project.id}/members`, { roleId: 'engineer', cli: 'codex', name: '阿澈', start: true });
  await win.reload();
  await live();
  await toProject(win);
  const tool = (memberId, name, body) => api('POST', `/members/${memberId}/tools/${name}`, body);
  await tool(member.id, 'ask_for_helper', { task: '把 120 種道具的價錢表從 CSV 轉成 JSON', note: '檔案是 prices.csv，欄位照原樣。' });

  await pressDesk(win);
  await $('helper-slip').waitFor({ timeout: 15_000 });
  assert.equal(await $('helper-what').innerText(), '阿澈想找一位臨時幫手：把 120 種道具的價錢表從 CSV 轉成 JSON');
  assert.match(await $('helper-slip').innerText(), /請示單[^]*prices.csv[^]*幫手用 Codex 的額度，做完自動收工；幫手不能再找幫手。/);
  await shot('01-slip');
  assert.equal((await api('GET', `/projects/${project.id}/members`)).items.length, 1, 'nothing starts before it is allowed');
  await $('helper-allow').click();
  await $('helper-slip').waitFor({ state: 'detached', timeout: 15_000 });
  const helper = (await api('GET', `/projects/${project.id}/members`)).items.find((one) => one.temporary);
  assert.equal(helper.name, '阿澈的幫手');
  await pressDesk(win);
  await $('member-temporary').waitFor({ timeout: 10_000 });
  await shot('02-helper');
  passed('a request slip says what, whose quota and that it leaves; allowed, a member marked 臨時 is on the roster');

  const part = (await api('GET', '/quests')).items.find((quest) => quest.holderMemberId === helper.id);
  await api('POST', `/quests/${part.id}/picture-waiver`, { reason: '沒有畫面' });
  await tool(helper.id, 'hand_over', { quest_id: part.id, kind: 'done', to: 'boss', note: '轉好了' });
  await win.locator(`[data-testid="member"][data-member="${helper.id}"]`).waitFor({ state: 'detached', timeout: 60_000 });
  assert.deepEqual((await api('GET', `/projects/${project.id}/members`)).items.map((one) => one.name), ['阿澈']);
  await shot('03-gone');
  passed('done: the piece goes back to the one who asked, and the helper leaves by itself');
} catch (error) {
  exitCode = 1;
  console.error(error);
  await shot('zz-failure').catch(() => undefined);
} finally {
  await app?.close().catch(() => undefined);
}
console.log(exitCode === 0 ? `\n${step} checks passed. Pictures: ${shotsDir}` : `\n${step} checks passed before the failure (${shotsDir}).\nFAILED`);
process.exit(exitCode);
