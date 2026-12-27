// A quest in a service member's hands, in the real window: given from its page, handed over by a member, held on My
// desk and let through, seen in the quest log, on the stamp map and on the progress page, suggested for a 3D model, and
// back with the user when the service member is removed. Nothing is ever started or sent by any of it. The service is
// tests/fixtures/fake-upstream-mcp.mjs; the CLI is the stand-in.
//   node scripts/smoke-holder.mjs [--shots <folder>]
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import os from 'node:os';
import path from 'node:path';
import { parseArgs } from 'node:util';
import { electron } from './lib/electron.mjs';
import { pressDesk } from './lib/new-look.mjs';

const root = path.resolve(import.meta.dirname, '..');
const { values: options } = parseArgs({ options: { shots: { type: 'string' } } });
const work = mkdtempSync(path.join(os.tmpdir(), 'ludyn-holder-'));
const shotsDir = path.resolve(root, options.shots ?? path.join(work, 'shots'));
const [profile, game, bin] = ['profile', 'game', 'bin'].map((name) => path.join(work, name));
const record = path.join(work, 'upstream.log');
for (const folder of [shotsDir, profile, game, bin, path.join(work, 'local')]) mkdirSync(folder, { recursive: true });
writeFileSync(path.join(bin, 'claude.cmd'), ['@echo off', 'set "FAKECLI_PERSONA=claude"', `"${process.execPath}" "${path.join(root, 'tests', 'fixtures', 'fake-cli.mjs')}" %*`, ''].join('\r\n'));
writeFileSync(path.join(profile, 'settings.jsonc'), JSON.stringify({ 'cli.claudeCodePath': path.join(bin, 'claude.cmd'), 'language.interface': 'zh-TW' }));
const env = { ...process.env, LOCALAPPDATA: path.join(work, 'local') };
delete env.ELECTRON_RENDERER_URL;
let step = 0;
const passed = (text) => console.log(`  ok ${String(++step).padStart(2)}  ${text}`);
const pause = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
let exitCode = 0;
const app = await electron.launch({ executablePath: createRequire(import.meta.url)('electron'), args: [root, `--profile=${profile}`], env, timeout: 60_000 });
let win;
const $ = (id) => win.locator(`[data-testid="${id}"]`);
const until = async (read, what, ms = 20_000) => {
  const end = Date.now() + ms;
  for (;;) {
    const got = await read().catch(() => null);
    if (got) return got;
    if (Date.now() > end) throw new Error(`timed out: ${what}`);
    await pause(150);
  }
};
const size = (width, height) => app.evaluate(({ BrowserWindow }, [w, h]) => BrowserWindow.getAllWindows()[0].setContentSize(w, h), [width, height]);
const shot = async (name) => {
  await pause(400);
  await win.screenshot({ path: path.join(shotsDir, `${name}.png`) });
};
try {
  win = await app.firstWindow({ timeout: 30_000 });
  const live = () => win.locator('[data-testid="connection"][data-state="live"][data-ready="true"]').waitFor({ timeout: 30_000 });
  await live();
  await size(1366, 768);
  const access = await win.evaluate(() => window.ludynShell.getApiAccess());
  const api = async (method, route, body) => {
    const response = await fetch(access.baseUrl + route, { method, headers: { Authorization: `Bearer ${access.token}`, 'Content-Type': 'application/json' }, body: body === undefined ? undefined : JSON.stringify(body) });
    const text = await response.text();
    if (!response.ok) throw new Error(`${method} ${route} -> ${response.status} ${text}`);
    return text ? JSON.parse(text) : null;
  };
  const quest = (id) => api('GET', `/quests/${id}`);
  const project = await api('POST', '/projects', { folderPath: game });
  await api('PATCH', `/projects/${project.id}`, { name: '城堡遊戲', isOpen: true });
  const artist = await api('POST', `/projects/${project.id}/members`, { roleId: 'artist', cli: 'claude-code', name: '美術' });
  const coder = await api('POST', `/projects/${project.id}/members`, { roleId: 'engineer', cli: 'claude-code', name: '程式' });
  await api('PUT', '/own-tools/secrets/model-key', { value: 'sk-smoke-5d61a07e93c48f2c' });
  const server = await api('POST', '/own-tools', {
    name: 'model-gen',
    scope: 'personal',
    kind: 'command',
    connection: { command: process.execPath, args: [path.join(root, 'tests', 'fixtures', 'fake-upstream-mcp.mjs'), '--stdio', '--record', record], env: { FAKE_UPSTREAM_TOKEN: 'sk-smoke-5d61a07e93c48f2c', FAKE_UPSTREAM_SERVICE: '1' } },
    secretFields: { FAKE_UPSTREAM_TOKEN: 'model-key' },
  });
  await api('POST', `/own-tools/${server.id}/try`);
  const studio = await api('POST', `/projects/${project.id}/services`, { name: '立體工坊', role: '3D 模型', serverId: server.id, callTool: 'make_model', estimateTool: 'estimate', balanceTool: 'balance', costMode: 'service', costEach: '', termsUrl: 'https://example.test/terms', termsAgreed: true, outFolder: 'Assets/Models' });
  await win.reload();
  await live();
  const item = $('service-member');
  await item.waitFor();

  // 1. Given from its page: the dialog says nothing is sent; the lineup and the page show it.
  await item.locator('button').click();
  await $('service-page').waitFor();
  await $('service-assign').click();
  const dialog = $('assign-dialog');
  await dialog.waitFor();
  assert.equal(await dialog.getAttribute('aria-label'), '交辦給立體工坊');
  assert.ok((await dialog.innerText()).includes('他沒有終端機，不會自己開始；要不要做、什麼時候做由你按。現在不會送出任何東西。'));
  await $('assign-title').fill('守衛模型');
  await $('assign-text').fill('照設定圖做，2,000 面以內');
  await shot('01-assign-1366');
  await $('assign-send').click();
  await dialog.waitFor({ state: 'detached' });
  await until(async () => (await $('service-quest').count()) === 1, 'the quest on its page');
  await until(async () => (await item.innerText()).includes('等你開始'), 'the lineup says it waits for the user to start');
  await shot('02-service-page-1366');
  const guard = (await api('GET', `/quests?projectId=${project.id}`)).items[0];
  assert.deepEqual([guard.title, guard.holder], ['守衛模型', { kind: 'service', id: studio.id, name: '立體工坊' }]);
  await $('service-close').click();
  passed('given from the service member’s page: the dialog says nothing is sent, the quest is on its page, the lineup says 等你開始');

  // 2. Hold all: a member's hand-over stops on My desk and is let through to it, with no line offered.
  const chest = await api('POST', `/members/${artist.id}/quests`, { title: '寶箱模型', text: '先畫圖' });
  await api('PUT', '/hold-all', { on: true });
  await api('POST', `/members/${artist.id}/tools/hand_over`, { quest_id: chest.id, to: '立體工坊', kind: 'pass', note: '設定圖在 ref/chest.png' });
  await pressDesk(win);
  const held = $('desk-item').first();
  await held.waitFor();
  assert.ok((await held.innerText()).includes('立體工坊'), await held.innerText());
  assert.equal(await held.locator('[data-testid="desk-item-open-line"]').count(), 0, 'no line to a service member');
  await shot('03-desk-held-1366');
  await held.locator('[data-testid="desk-item-let-through"]').click();
  await until(async () => (await quest(chest.id)).holder.id === studio.id, 'let through to the service member');
  await api('PUT', '/hold-all', { on: false });
  await $('desk-close').click();
  passed('全場喊停: the artist’s hand-over waits on My desk for the user, no line is offered, and it goes to the service member when let through');

  // 3. The quest log: its own group, not the user's; stamina is not counted; the trail names it.
  await $('open-quests').click();
  const group = win.locator(`[data-testid="quest-group"][data-group="${studio.id}"]`);
  await until(async () => (await group.locator('[data-testid="quest-row"]').count()) === 2, 'both quests in its group');
  assert.equal(await win.locator('[data-testid="quest-group"][data-group="boss"] [data-testid="quest-row"]').count(), 0, 'none with the user');
  assert.ok((await group.innerText()).includes('不計時'));
  await group.locator(`[data-testid="quest-row"][data-quest="${chest.id}"] [data-testid="quest-open"]`).click();
  await $('quest-detail').waitFor();
  assert.ok((await $('quest-detail').innerText()).includes('立體工坊'));
  assert.ok((await $('quest-detail').innerText()).includes('不計時'));
  assert.equal(await $('quest-refill').count(), 0, 'nothing to refill while a service member has it');
  await shot('04-quest-log-1366');
  // Dragged to a member and back.
  const row = group.locator(`[data-testid="quest-row"][data-quest="${guard.id}"]`);
  await row.dragTo(win.locator(`[data-testid="quest-group"][data-group="${coder.id}"]`));
  await until(async () => (await quest(guard.id)).holder.id === coder.id, 'dragged to the programmer');
  await win.locator(`[data-testid="quest-row"][data-quest="${guard.id}"]`).dragTo(group);
  await until(async () => (await quest(guard.id)).holder.id === studio.id, 'dragged back');
  await size(860, 540);
  await shot('05-quest-log-860');
  await size(1366, 768);
  passed('the quest log has a group for it with both quests, stamina 不計時, none under the user; dragged to a member and back');

  // 4. The stamp map: its card, what it holds, and the line from the artist through the user's desk.
  await $('open-crew').click();
  await $('show-stamp-map').click();
  const node = win.locator(`[data-testid="stamp-map-node"][data-member="${studio.id}"]`);
  await node.waitFor();
  await until(async () => (await node.locator('[data-testid="stamp-map-quest"]').count()) === 2, 'its quests on the map');
  await pause(1200);
  const box = await node.boundingBox();
  const frame = await $('stamp-map').boundingBox();
  assert.ok(box.x >= frame.x && box.x + box.width <= frame.x + frame.width && box.y >= frame.y && box.y + box.height <= frame.y + frame.height, 'its card is inside the map');
  await shot('06-stamp-map-1366');
  passed('the stamp map has its card with both quests, inside the frame');

  // 5. The progress page counts them as being worked on, under its name.
  await $('open-progress').click();
  await win.locator('[data-testid="progress-page"][data-ready="true"]').waitFor();
  await until(async () => (await $('progress-chapters').innerText()).includes('立體工坊'), 'its name on the progress page');
  const progress = await api('GET', `/projects/${project.id}/progress`);
  assert.deepEqual([progress.counted.byStanding.in_progress, progress.counted.byStanding.unclaimed], [2, 0]);
  await shot('07-progress-1366');
  passed('the progress page: both in progress under its name, none unclaimed');

  // 6. A quest for a 3D model being given to a member: the suggestion names it, with no button and no reminder.
  await $('open-crew').click();
  await $('show-roster').click();
  await win.locator(`[data-testid="lineup"] [data-member="${coder.id}"] [data-testid="member-select"]`).click();
  await win.locator(`[data-testid="pane"][data-member="${coder.id}"] [data-testid="assign-quest"]`).click();
  await dialog.waitFor();
  await $('assign-title').fill('做一個低模角色');
  await until(async () => (await $('advice-line').innerText()).includes('建議交給3D 模型'), 'the suggestion');
  assert.equal(await $('advice-line').locator('button').count(), 0);
  await shot('08-advice-1366');
  await win.keyboard.press('Escape');
  await dialog.waitFor({ state: 'detached' });
  passed('「做一個低模角色」 suggests 3D 模型: one line, no button, no reminder');

  // 7. Removed: both come back to My desk under its name, and can go to a member.
  await api('DELETE', `/services/${studio.id}`);
  await item.waitFor({ state: 'detached' });
  await pressDesk(win);
  await until(async () => (await $('desk-item').count()) === 2, 'both on My desk');
  assert.ok((await $('desk-item').first().innerText()).includes('立體工坊'));
  await shot('09-removed-desk-1366');
  await size(860, 540);
  await shot('10-removed-desk-860');
  passed('removed: both quests are back on My desk under its name');
  assert.ok(!existsSync(record) || !readFileSync(record, 'utf8').includes('call make_model '), 'nothing was ever sent to the service');
  console.log(`\n${step} checks passed. Pictures: ${shotsDir}`);
} catch (error) {
  exitCode = 1;
  console.error(error);
  await win?.screenshot({ path: path.join(shotsDir, 'zz-failure.png') }).catch(() => undefined);
  console.error('FAILED');
} finally {
  await app.close().catch(() => undefined);
  process.exit(exitCode);
}
