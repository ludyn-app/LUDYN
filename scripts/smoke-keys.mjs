// What this computer signs team records with, and secrets, whatever happens to LUDYN in its first seconds and when they
// cannot be opened: LUDYN always opens, and no box is shown. Real Electron, real safeStorage; every profile is a
// temporary one, and nothing of the user's is opened.
//
//   node scripts/smoke-keys.mjs                         all of it, some six minutes
//   node scripts/smoke-keys.mjs --times 1,3 --each 1    only some of the killing
//   node scripts/smoke-keys.mjs --exe out/x/LUDYN.exe   a packaged build
//   node scripts/smoke-keys.mjs --shots <folder>

import assert from 'node:assert/strict';
import { execFileSync, spawn, spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import os from 'node:os';
import path from 'node:path';
import { parseArgs } from 'node:util';
import { electron, withoutRealClis } from './lib/electron.mjs';

const root = path.resolve(import.meta.dirname, '..');
const { values: options } = parseArgs({ options: { exe: { type: 'string' }, shots: { type: 'string' }, times: { type: 'string', default: '1,3,6,9,12' }, each: { type: 'string', default: '3' } } });
const work = mkdtempSync(path.join(os.tmpdir(), 'ludyn-keys-smoke-'));
const shots = path.resolve(root, options.shots ?? path.join(work, 'shots'));
mkdirSync(shots, { recursive: true });
const executablePath = options.exe ? path.resolve(root, options.exe) : createRequire(import.meta.url)('electron');
const env = { ...process.env, LOCALAPPDATA: path.join(work, 'localappdata') };
mkdirSync(env.LOCALAPPDATA, { recursive: true });
// Stand-in CLIs only, as in smoke-people: their paths are in every profile, and they come first on PATH.
const bin = path.join(work, 'bin');
mkdirSync(bin);
for (const name of ['claude', 'codex', 'agy']) writeFileSync(path.join(bin, `${name}.cmd`), ['@echo off', `set "FAKECLI_PERSONA=${name}"`, `"${process.execPath}" "${path.join(root, 'tests', 'fixtures', 'fake-cli.mjs')}" %*`, ''].join('\r\n'));
const pathName = Object.keys(env).find((name) => name.toUpperCase() === 'PATH');
env[pathName] = `${bin};${env[pathName]}`;
delete env.ELECTRON_RENDERER_URL;

const sleep = (ms) => new Promise((done) => setTimeout(done, ms));
let step = 0;
const passed = (text) => console.log(`  ok ${String(++step).padStart(2)}  ${text}`);
async function until(read, what, timeoutMs = 20_000) {
  const end = Date.now() + timeoutMs;
  for (;;) {
    const got = await read();
    if (got) return got;
    if (Date.now() > end) throw new Error(`Timed out waiting for ${what}.`);
    await sleep(100);
  }
}

const newProfile = (name) => {
  const profile = path.join(work, name);
  mkdirSync(profile, { recursive: true });
  writeFileSync(path.join(profile, 'settings.jsonc'), JSON.stringify({ 'drawer.key': '', 'cli.claudeCodePath': path.join(bin, 'claude.cmd'), 'cli.codexPath': path.join(bin, 'codex.cmd') }));
  return profile;
};
const argsFor = (profile, more = []) => [...(options.exe ? [] : [root]), `--profile=${profile}`, ...more];
const keyFile = (profile) => path.join(profile, 'people', 'device-key.protected');
const stateFile = (profile) => path.join(profile, 'browser', 'Local State');
const unlockOnDisk = (profile) => existsSync(stateFile(profile)) && Boolean(JSON.parse(readFileSync(stateFile(profile), 'utf8')).os_crypt?.encrypted_key);

/** What this script started: nothing of it stays on the user's screen when a step fails. */
const started = new Set();
/** LUDYN started as a user starts it, with nothing attached. */
const raw = (profile, more) => {
  const child = spawn(executablePath, argsFor(profile, more), { env: withoutRealClis({ ...env }, argsFor(profile)), stdio: 'ignore' });
  child.over = new Promise((done) => child.once('exit', done));
  started.add(child);
  return child;
};
/** Ends exactly the process this script started, and what it started, at once. */
const kill = async (child) => {
  spawnSync('taskkill', ['/PID', String(child.pid), '/T', '/F'], { stdio: 'ignore' });
  await child.over;
};

/** LUDYN started and used; throws when it does not get to its window. */
async function open(profile) {
  const app = await electron.launch({ executablePath, args: argsFor(profile), env });
  started.add(app.process());
  const page = await app.firstWindow();
  await page.locator('[data-testid="connection"][data-state="live"][data-ready="true"]').waitFor({ timeout: 20_000 });
  const access = await page.evaluate(() => window.ludynShell.getApiAccess());
  const api = async (method, route, body) => {
    const response = await fetch(access.baseUrl + route, { method, headers: { Authorization: `Bearer ${access.token}`, ...(body ? { 'Content-Type': 'application/json' } : {}) }, body: body ? JSON.stringify(body) : undefined });
    const text = await response.text();
    if (!response.ok) throw new Error(`${method} ${route} -> ${response.status} ${text}`);
    return text ? JSON.parse(text) : undefined;
  };
  return { app, page, api };
}

const dialogOf = (child, more = []) => {
  const { status, stdout, stderr } = spawnSync('powershell.exe', ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', path.join(root, 'scripts', 'lib', 'native-dialog.ps1'), '-Pids', String(child.pid), ...more], { encoding: 'utf8' });
  if (status !== 0 && status !== 3) throw new Error(stderr);
  return status === 0 ? JSON.parse(stdout) : null;
};
const noBox = (child, when) => assert.equal(dialogOf(child), null, `a message box ${when}`);
const sides = (profile) => readdirSync(path.dirname(keyFile(profile))).filter((name) => name.includes('.old-')).length;
const board = async (page) => {
  // The project opened last is open again at the next start.
  const project = page.locator('[data-testid="open-project-button"]').first();
  const button = page.locator('[data-testid="open-team-board"]').first();
  await project.or(button).first().waitFor();
  if (await project.isVisible()) await project.click();
  await button.click();
  await page.locator('[data-testid="team-board"]').waitFor();
};
const breakUnlock = (profile) => {
  const state = JSON.parse(readFileSync(stateFile(profile), 'utf8'));
  const key = Buffer.from(state.os_crypt.encrypted_key, 'base64');
  for (let at = 60; at < 90; at++) key[at] ^= 255;
  state.os_crypt.encrypted_key = key.toString('base64');
  writeFileSync(stateFile(profile), JSON.stringify(state));
};
const git = (cwd, ...args) => execFileSync('git', args, { cwd, encoding: 'utf8' }).trim();
const projectFolder = (name) => {
  const folder = path.join(work, name);
  mkdirSync(folder);
  git(folder, 'init', '-q', '-b', 'main');
  git(folder, 'config', 'user.name', 'smoke');
  git(folder, 'config', 'user.email', 'smoke@example.invalid');
  writeFileSync(path.join(folder, 'README.md'), '# game\n');
  git(folder, 'add', '.');
  git(folder, 'commit', '-q', '-m', 'start');
  return folder;
};

let failed = null;
try {
  // ---- killed in the first seconds --------------------------------------------------------------------------------------
  for (const seconds of options.times.split(',').map(Number)) {
    const left = [];
    for (let round = 1; round <= Number(options.each); round++) {
      const profile = newProfile(`killed-${seconds}-${round}`);
      const child = raw(profile);
      await sleep(seconds * 1000);
      await kill(child);
      const unlock = unlockOnDisk(profile);
      const keys = existsSync(keyFile(profile));
      assert.ok(!keys || unlock, 'the keys are on disk and what opens them is not');
      left.push(keys ? 'both' : unlock ? 'the unlocking key' : 'neither');
      const { app } = await open(profile);
      await app.close();
    }
    passed(`killed ${seconds} s after the first start, ${options.each} times: every next start opens (on disk by then: ${left.join(', ')})`);
  }

  /** Registers an own tool that uses the secret, and agrees to its command. */
  const withOwnTool = async () => {
    await api('POST', '/own-tools', { name: 'Smoke', scope: 'personal', kind: 'command', connection: { command: process.execPath, args: [path.join(root, 'tests', 'fixtures', 'fake-upstream-mcp.mjs')], env: { TOKEN: '' } }, secretFields: { TOKEN: 'SMOKE_KEY' } });
  };

  // ---- a team founded in the first seconds, LUDYN killed at once --------------------------------------------------------------
  const profile = newProfile('team');
  const folder = projectFolder('game');
  let { app, api, page } = await open(profile);
  const project = await api('POST', '/projects', { folderPath: folder });
  assert.equal(existsSync(keyFile(profile)), false, 'too slow a computer for this step: the keys were on disk already');
  const pid = app.process();
  await api('POST', `/projects/${project.id}/team/found`, { name: '阿明', title: '' });
  await api('POST', `/projects/${project.id}/team/entries`, { kind: 'rule', title: '貼圖命名', text: '一律 T_ 開頭' });
  spawnSync('taskkill', ['/PID', String(pid.pid), '/T', '/F'], { stdio: 'ignore' });
  await until(() => pid.exitCode !== null || pid.signalCode !== null, 'LUDYN to end');
  const teamOf = async () => await api('GET', `/projects/${project.id}/team`);
  const titles = (team) => team.entries.flatMap((entry) => entry.current.map((version) => version.title));

  /** The only full member on a computer the team does not know: every record is there, and "that is me" goes on. */
  const goOn = async (shot) => {
    await until(async () => (await teamOf()).me.onlyMember === '阿明', 'the team to be read');
    assert.deepEqual(titles(await teamOf()), ['貼圖命名']);
    await board(page);
    await page.locator('[data-testid="team-only-member"]').waitFor();
    await page.locator('[data-testid="team-entry"]', { hasText: '貼圖命名' }).waitFor();
    await page.screenshot({ path: path.join(shots, `${shot}.png`) });
    await page.locator('[data-testid="team-go-on"]').click();
    await page.locator('[data-testid="team-only-member"]').waitFor({ state: 'detached', timeout: 30_000 });
    const team = await teamOf();
    assert.equal(team.me.joined, true);
    assert.equal(team.me.name, '阿明');
    assert.deepEqual(titles(team), ['貼圖命名']);
    return team;
  };
  ({ app, api, page } = await open(profile));
  await goOn('after-a-kill');
  passed('a team founded in the first seconds, killed as soon as it answered: "that is me", and everything is there');
  await withOwnTool();
  await api('PUT', '/own-tools/secrets/SMOKE_KEY', { value: 'smoke-value-1234' });
  const me = (await teamOf()).me;
  await app.close();

  const quick = newProfile('quit');
  ({ app, api } = await open(quick));
  const putting = api('PUT', '/own-tools/secrets/SMOKE_KEY', { value: 'smoke-value-1234' }).catch(() => undefined);
  await sleep(300);
  await app.close();
  // The answer itself may not reach a window that is closing.
  await putting;
  assert.equal(readdirSync(path.join(quick, 'state', 'secrets')).length, 1);
  assert.ok(unlockOnDisk(quick));
  ({ app, api } = await open(quick));
  assert.deepEqual((await api('GET', '/own-tools/secrets')).items.map((one) => one.last4), ['1234']);
  await withOwnTool();
  assert.notEqual((await api('GET', '/own-tools')).items[0].state, 'missing_secret');
  await app.close();
  passed('a secret typed in the first seconds, LUDYN closed at once: it is stored before LUDYN ends');

  // ---- the file is in use ----------------------------------------------------------------------------------------------------
  const before = readFileSync(keyFile(profile));
  const locker = spawn('powershell.exe', ['-NoProfile', '-Command', `$f=[IO.File]::Open('${keyFile(profile)}','Open','Read','None'); 'held'; [void][Console]::In.ReadLine(); $f.Close()`], { stdio: ['pipe', 'pipe', 'inherit'] });
  started.add(locker);
  await new Promise((done) => locker.stdout.once('data', done));
  ({ app, api, page } = await open(profile));
  noBox(app.process(), 'with the file in use');
  await until(async () => titles(await teamOf()).length > 0, 'the team to be read');
  assert.equal((await teamOf()).me.readOnly, true);
  await board(page);
  await page.locator('[data-testid="team-read-only"]').waitFor();
  await page.locator('[data-testid="team-entry"]', { hasText: '貼圖命名' }).waitFor();
  await page.screenshot({ path: path.join(shots, 'in-use.png') });
  await assert.rejects(api('POST', `/projects/${project.id}/team/entries`, { kind: 'rule', title: '寫不了', text: '' }), /read_only_now/);
  await app.close();
  locker.stdin.write('\n');
  await new Promise((done) => locker.once('exit', done));
  assert.deepEqual(readFileSync(keyFile(profile)), before);
  assert.equal(sides(profile), 0);
  ({ app, api } = await open(profile));
  await until(async () => (await teamOf()).me.joined, 'the same person as before');
  assert.equal((await teamOf()).me.keyId, me.keyId);
  await app.close();
  passed('the key file in use: LUDYN opens, the records can be read and not written; the next start is as before');

  // ---- what opens them is broken ------------------------------------------------------------------------------------------------
  breakUnlock(profile);
  ({ app, api, page } = await open(profile));
  noBox(app.process(), 'with a broken unlocking key');
  const now = await goOn('cannot-open');
  assert.notEqual(now.me.keyId, me.keyId);
  assert.equal(sides(profile), 2);
  await page.screenshot({ path: path.join(shots, 'cannot-open-after.png') });
  passed('the unlocking key broken: no box, LUDYN opens with a new key, the two old files are kept, and the person goes on');
  assert.equal((await api('GET', '/own-tools')).items[0].state, 'missing_secret');
  await api('PUT', '/own-tools/secrets/SMOKE_KEY', { value: 'smoke-value-5678' });
  assert.notEqual((await api('GET', '/own-tools')).items[0].state, 'missing_secret');
  await app.close();
  ({ app, api } = await open(profile));
  await until(async () => (await teamOf()).me.joined, 'the new key to be there');
  assert.equal((await teamOf()).me.keyId, now.me.keyId);
  await app.close();
  passed('the own tool whose secret cannot be opened says 缺密鑰; typed again it works, and the new key is there at the next start');

  // ---- the unlocking key in a form Chromium does not know ---------------------------------------------------------------------------
  const state = JSON.parse(readFileSync(stateFile(profile), 'utf8'));
  state.os_crypt.encrypted_key = Buffer.from('not a key').toString('base64');
  writeFileSync(stateFile(profile), JSON.stringify(state));
  const child = raw(profile, ['--lang=zh-TW']);
  await until(() => child.exitCode !== null || child.signalCode !== null, 'LUDYN to start anew', 30_000);
  const noted = path.join(profile, 'state', 'main-process.txt');
  const numbered = () => Number(/\d+/.exec(existsSync(noted) ? readFileSync(noted, 'utf8') : '')?.[0] ?? 0);
  const again = await until(() => (numbered() !== child.pid && numbered()) || 0, 'the LUDYN it started');
  await until(() => existsSync(keyFile(profile)), 'the new keys on disk', 30_000);
  spawnSync('taskkill', ['/PID', String(again), '/T', '/F'], { stdio: 'ignore' });
  await sleep(1000);
  ({ app } = await open(profile));
  await app.close();
  passed('a key in a form Chromium does not know: LUDYN starts anew by itself once, with no box, and opens from then on');
  console.log(`\nAll ${step} steps passed. Pictures: ${shots}`);
} catch (error) {
  failed = error;
  console.error(error);
  process.exitCode = 1;
} finally {
  for (const one of started) if (one.exitCode === null && one.signalCode === null) spawnSync('taskkill', ['/PID', String(one.pid), '/T', '/F'], { stdio: 'ignore' });
  if (failed || options.shots) console.log(`Kept: ${work}`);
  else rmSync(work, { recursive: true, force: true, maxRetries: 5 });
}
