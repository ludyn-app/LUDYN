// The LUDYN folder put back on another Windows (「重灌 Windows 或換電腦之前」): what is still there, and what has to be typed
// again. Every claim of that section is checked here.
//
//   node scripts/smoke-moved.mjs
//   node scripts/smoke-moved.mjs --shots <folder>
//
// Real Electron and real safeStorage. Another Windows is played by the same one: the folder is copied to another place, and
// the key Windows protects for its user is changed so that Windows refuses it, as it does a key of another Windows. Tripo
// is a stand-in on 127.0.0.1, the keys are made up, and everything is in a temporary folder.

import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { cpSync, mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import os from 'node:os';
import path from 'node:path';
import { parseArgs } from 'node:util';
import { startFakeTripo } from '../tests/fixtures/fake-tripo.mjs';
import { electron } from './lib/electron.mjs';
import { skipOnFormalBuild } from './lib/build-kind.mjs';

skipOnFormalBuild('smoke-moved', 'the stand-ins for GitHub and Tripo: LUDYN_TEST_UPDATE_*, LUDYN_TEST_TRIPO');

const root = path.resolve(import.meta.dirname, '..');
const { values: options } = parseArgs({ options: { shots: { type: 'string' } } });
const work = mkdtempSync(path.join(os.tmpdir(), 'ludyn-moved-'));
const shots = path.resolve(root, options.shots ?? path.join(work, 'shots'));
mkdirSync(shots, { recursive: true });
const bin = path.join(work, 'bin');
mkdirSync(bin);
for (const name of ['claude', 'codex', 'agy']) writeFileSync(path.join(bin, `${name}.cmd`), ['@echo off', `set "FAKECLI_PERSONA=${name}"`, `"${process.execPath}" "${path.join(root, 'tests', 'fixtures', 'fake-cli.mjs')}" %*`, ''].join('\r\n'));

const KEY = 'tsk_smoke-only-5d1e90ab77c3';
const tripo = await startFakeTripo(KEY);
const env = { ...process.env, LOCALAPPDATA: path.join(work, 'localappdata'), LUDYN_TEST_TRIPO: tripo.base };
mkdirSync(env.LOCALAPPDATA, { recursive: true });
const pathName = Object.keys(env).find((name) => name.toUpperCase() === 'PATH');
env[pathName] = `${bin};${env[pathName]}`;
delete env.ELECTRON_RENDERER_URL;

let step = 0;
const passed = (text) => console.log(`  ok ${String(++step).padStart(2)}  ${text}`);
async function until(read, what, timeoutMs = 20_000) {
  const end = Date.now() + timeoutMs;
  for (;;) {
    const got = await read();
    if (got) return got;
    if (Date.now() > end) throw new Error(`Timed out waiting for ${what}.`);
    await new Promise((done) => setTimeout(done, 100));
  }
}
const git = (cwd, ...args) => execFileSync('git', args, { cwd, encoding: 'utf8' }).trim();

let app;
let page;
let api;
async function open(profile) {
  app = await electron.launch({ executablePath: createRequire(import.meta.url)('electron'), args: [root, `--profile=${profile}`], env, timeout: 60_000 });
  page = await app.firstWindow();
  await app.evaluate(({ shell }) => void (shell.openExternal = async () => undefined));
  await page.locator('[data-testid="connection"][data-state="live"][data-ready="true"]').waitFor({ timeout: 20_000 });
  const access = await page.evaluate(() => window.ludynShell.getApiAccess());
  api = async (method, route, body) => {
    const response = await fetch(access.baseUrl + route, { method, headers: { Authorization: `Bearer ${access.token}`, ...(body ? { 'Content-Type': 'application/json' } : {}) }, body: body ? JSON.stringify(body) : undefined });
    const text = await response.text();
    if (!response.ok) throw new Error(`${method} ${route} -> ${response.status} ${text}`);
    return text ? JSON.parse(text) : undefined;
  };
}

const before = path.join(work, 'before', 'LUDYN');
const after = path.join(work, 'after', 'LUDYN');
const game = path.join(work, 'game');
const other = path.join(work, 'other-game');
mkdirSync(before, { recursive: true });
writeFileSync(path.join(before, 'settings.jsonc'), JSON.stringify({ 'language.interface': 'zh-TW', 'drawer.key': '', 'appearance.theme': 'dark', 'cli.claudeCodePath': path.join(bin, 'claude.cmd'), 'cli.codexPath': path.join(bin, 'codex.cmd') }));
for (const folder of [game, other]) {
  mkdirSync(folder);
  git(folder, 'init', '-q', '-b', 'main');
  git(folder, 'config', 'user.name', 'smoke');
  git(folder, 'config', 'user.email', 'smoke@example.invalid');
  writeFileSync(path.join(folder, 'README.md'), '# game\n');
  git(folder, 'add', '.');
  git(folder, 'commit', '-q', '-m', 'start');
}

let failed = null;
try {
  // ---- before: some work, a team, and each kind of thing that is locked for this Windows user ---------------------------------
  await open(before);
  const project = await api('POST', '/projects', { folderPath: game });
  const second = await api('POST', '/projects', { folderPath: other });
  const member = await api('POST', `/projects/${project.id}/members`, { roleId: 'engineer', cli: 'claude-code', name: '燈籠' });
  await api('POST', '/drawer', { text: '箱子打開的聲音太小' });
  await api('POST', `/projects/${project.id}/team/found`, { name: '阿明', title: '' });
  await api('POST', `/projects/${project.id}/team/entries`, { kind: 'rule', title: '貼圖命名', text: '一律 T_ 開頭' });
  await api('POST', '/own-tools', { name: 'Smoke', scope: 'personal', kind: 'command', connection: { command: process.execPath, args: [path.join(root, 'tests', 'fixtures', 'fake-upstream-mcp.mjs')], env: { TOKEN: '' } }, secretFields: { TOKEN: 'SMOKE_KEY' } });
  await api('PUT', '/own-tools/secrets/SMOKE_KEY', { value: 'smoke-value-1234' });
  const service = await api('POST', `/projects/${project.id}/services`, { name: '小三', role: '3D 模型', way: 'api', termsAgreed: true, plan: 'paid', outFolder: 'Assets/Tripo' });
  await api('PUT', `/services/${service.id}/key`, { key: KEY });
  await app.close();
  // The same folder on the same Windows first: all of it is there, so what is gone below is gone because of the move.
  await open(before);
  assert.equal((await api('GET', `/services/${service.id}/account`)).lastFour, KEY.slice(-4));
  assert.notEqual((await api('GET', '/own-tools')).items[0].state, 'missing_secret');
  await until(async () => (await api('GET', `/projects/${project.id}/team`)).me.joined, 'the team');
  await app.close();
  passed('on the same Windows: the project, the team, the secret and the Tripo key are all there at the next start');

  // ---- the move ------------------------------------------------------------------------------------------------------------
  cpSync(before, after, { recursive: true });
  renameSync(before, `${before}-away`);
  const stateFile = path.join(after, 'browser', 'Local State');
  const state = JSON.parse(readFileSync(stateFile, 'utf8'));
  const locked = Buffer.from(state.os_crypt.encrypted_key, 'base64');
  for (let at = 60; at < 90; at++) locked[at] ^= 255;
  state.os_crypt.encrypted_key = locked.toString('base64');
  writeFileSync(stateFile, JSON.stringify(state));
  const moved = path.join(work, 'other-place');
  renameSync(other, moved);

  await open(after);
  const projects = (await api('GET', '/projects')).items;
  assert.deepEqual(projects.map((one) => [one.id, one.folderMissing]).sort(), [[project.id, false], [second.id, true]].sort());
  assert.deepEqual((await api('GET', `/projects/${project.id}/members`)).items.filter((one) => one.id === member.id).map((one) => one.name), ['燈籠']);
  assert.ok(JSON.stringify(await api('GET', '/drawer')).includes('箱子打開的聲音太小'));
  assert.equal(await page.evaluate(() => document.documentElement.dataset.theme), 'dark');
  passed('moved: the settings, projects, members and notes are there; a project in the same place opens, one in another place is asked for');

  await api('PATCH', `/projects/${second.id}`, { folderPath: moved });
  assert.equal((await api('GET', '/projects')).items.find((one) => one.id === second.id).folderMissing, false);
  passed('the project in another place is there again once its folder is pointed at');

  assert.equal((await api('GET', '/own-tools')).items[0].state, 'missing_secret');
  assert.equal((await api('GET', `/services/${service.id}/account`)).lastFour, null);
  const team = await until(async () => { const now = await api('GET', `/projects/${project.id}/team`); return now.me.onlyMember && now; }, 'the team');
  assert.equal(team.me.joined, false);
  assert.deepEqual(team.entries.flatMap((entry) => entry.current.map((version) => version.title)), ['貼圖命名']);
  passed('to do again: the secrets of own tools, the Tripo key, and the team has to know this computer');

  await api('PUT', '/own-tools/secrets/SMOKE_KEY', { value: 'smoke-value-5678' });
  await api('PUT', `/services/${service.id}/key`, { key: KEY });
  await api('POST', `/projects/${project.id}/team/go-on`, {});
  await app.close();
  await open(after);
  assert.equal((await api('GET', `/services/${service.id}/account`)).lastFour, KEY.slice(-4));
  assert.notEqual((await api('GET', '/own-tools')).items[0].state, 'missing_secret');
  await until(async () => (await api('GET', `/projects/${project.id}/team`)).me.joined, 'the team');
  await page.locator('[data-testid="open-project-button"], [data-testid="open-team-board"]').first().waitFor();
  await page.screenshot({ path: path.join(shots, 'done-again.png') });
  await app.close();
  passed('done again once, all of it stays');
} catch (error) {
  failed = error;
  console.error(error);
  await page?.screenshot({ path: path.join(shots, 'failed.png') }).catch(() => undefined);
  await app?.close().catch(() => undefined);
} finally {
  await tripo.close?.();
  if (!failed) rmSync(work, { recursive: true, force: true, maxRetries: 5 });
}
process.exit(failed ? 1 : 0);
