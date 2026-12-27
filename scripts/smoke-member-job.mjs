// Another job for a member and a copy of one, from the member's ⋯ in the window. The stand-in CLI only.
//   node scripts/smoke-member-job.mjs [--shots <folder>]
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync } from 'node:fs';
import { createRequire } from 'node:module';
import os from 'node:os';
import path from 'node:path';
import { parseArgs } from 'node:util';
import { electron } from './lib/electron.mjs';
import { standInClis } from './lib/stand-ins.mjs';
import { toProject } from './lib/new-look.mjs';

const root = path.resolve(import.meta.dirname, '..');
const { values: options } = parseArgs({ options: { shots: { type: 'string' } } });
const work = mkdtempSync(path.join(os.tmpdir(), 'ludyn-member-job-'));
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
const pick = async (name, item) => {
  await win.locator('[data-testid="pane"]', { hasText: name }).first().locator('[data-testid="member-more"]').click();
  await $(item).click();
};
try {
  await launch();
  await api('PATCH', '/settings?scope=global', { values: { 'language.interface': 'zh-TW' } });
  const project = await api('POST', '/projects', { folderPath: game });
  await api('PATCH', `/projects/${project.id}`, { name: '星塵小鎮', isOpen: true });
  const member = await api('POST', `/projects/${project.id}/members`, { roleId: 'tester', cli: 'claude-code', name: '小柚', start: true });
  const now = () => api('GET', `/members/${member.id}`);
  await win.reload();
  await live();
  await toProject(win);

  // 1. Another job.
  await pick('小柚', 'give-job');
  assert.equal(await $('job-save').isDisabled(), true, 'nothing to give while the job is the same');
  assert.match(await win.locator('[data-testid="job-role"][aria-checked="true"]').innerText(), /現在的/);
  await win.locator('[data-testid="job-role"][data-role="engineer"]').click();
  assert.match(await $('job-words').innerText(), /^（LUDYN）從現在起，你在這個專案的職務是「.+」。手上這件差事照舊做完；之後的差事照新職務的說明與 Skill 做。[^]+/);
  assert.match(await $('job-dialog').innerText(), /改的是名字、職務、說明與 Skill；CLI 與對話照常開著，這段話算一輪用量。[^]*要換 CLI 或模型不算改派職務，要重新叫起。/);
  const words = (await $('job-words').textContent()).trim();
  await shot('01-job');
  await $('job-save').click();
  await $('job-dialog').waitFor({ state: 'detached' });
  const changed = await until(async () => ((await now()).roleId === 'engineer' ? now() : null), 'the new job', 10_000);
  assert.deepEqual([changed.session.id, changed.session.state], [member.session.id, 'running']);
  assert.equal((await api('GET', `/members/${member.id}/draft`)).text, words, 'a CLI that has taken no turn gets no keys: the words wait in the box');
  await shot('02-job-given');
  passed('改派職務: the words are shown first; the job changes, the same CLI goes on, what could not be sent waits in the box');

  // 2. A copy.
  await pick(changed.name, 'duplicate-member');
  assert.notEqual(await $('duplicate-name').inputValue(), changed.name);
  await $('duplicate-name').fill('小柚二號');
  await shot('03-copy');
  await $('duplicate-save').click();
  await $('duplicate-dialog').waitFor({ state: 'detached' });
  const made = await until(async () => (await api('GET', `/projects/${project.id}/members`)).items.find((one) => one.name === '小柚二號'), 'the copy', 10_000);
  assert.deepEqual([made.roleId, made.cli, made.session.state], ['engineer', 'claude-code', 'running']);
  await win.locator('[data-testid="pane"]', { hasText: '小柚二號' }).first().waitFor({ timeout: 10_000 });
  await shot('04-copied');
  passed('複製這位隊員: the same job and CLI under a name of its own, started');

  // 3. A conversation from outside.
  await pick('小柚二號', 'pick-up');
  assert.match(await $('pick-up-dialog').innerText(), /會在小柚二號的終端機打開 Claude Code 自己的對話清單[^]*小柚二號現在這段會先結束[^]*照一般隊員的規則。/);
  await shot('05-pick-up');
  await $('pick-up-go').click();
  await until(async () => { const one = await api('GET', `/members/${made.id}`); return one.session.id !== made.session.id && one.session.state === 'running'; }, 'the CLI on its own list', 20_000);
  await win.locator('[data-testid="pane"]', { hasText: '小柚二號' }).first().locator('[data-testid="terminal"]').waitFor({ state: 'attached', timeout: 10_000 });
  await $('composer-on-list').waitFor({ timeout: 10_000 });
  assert.equal(await win.locator('[data-testid="composer-send"]').last().isDisabled(), true);
  await shot('06-list');
  passed("接手一段 CLI 對話: the CLI starts again on its own list, in the member's terminal");
} catch (error) {
  exitCode = 1;
  console.error(error);
  await shot('zz-failure').catch(() => undefined);
} finally {
  await app?.close().catch(() => undefined);
}
console.log(exitCode === 0 ? `\n${step} checks passed. Pictures: ${shotsDir}` : `\n${step} checks passed before the failure (${shotsDir}).\nFAILED`);
process.exit(exitCode);
