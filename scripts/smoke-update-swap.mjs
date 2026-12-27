// Swaps the files of an installed LUDYN for real, on a test package of its own and only there:
//   1. builds LUDYN with this run's update key and a stand-in for GitHub on 127.0.0.1 built in, as the update test
//      package (its own name LUDYN-UPDATE-TEST and app id; a formal build cannot be one);
//   2. puts version 0.1.0 together in a new temporary folder from Electron's own files already in node_modules (nothing
//      is downloaded), and 0.1.1's files into a zip the fake server offers, signed;
//   3. starts 0.1.0 on a temporary profile, adds a project, answers the question about 0.1.1 with 更新 and presses 重開並更新;
//   4. the update program swaps the files and starts 0.1.1, which writes that it started and then closes (this run asks
//      it to); then 0.1.1 is started again: its version and the project are there.
// It touches nothing but its own temporary folder and the processes it started (the one it waits for is named by the
// process id that version wrote). The development build in dist/ is built again at the end.
//
//   node scripts/smoke-update-swap.mjs
//   node scripts/smoke-update-swap.mjs --shots <folder>

import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { cpSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { parseArgs } from 'node:util';
import { createPackageWithOptions, extractFile } from '@electron/asar';
import { startFakeGithub } from '../tests/fixtures/fake-github.mjs';
import { electron } from './lib/electron.mjs';
import { isFormalBuild } from './lib/build-kind.mjs';
// The build in dist/ before this run (it builds its test package there): put back as it was at the end, so the smokes
// after this one in a formal run still run on the formal build.
const formalBefore = isFormalBuild();
import { backToFirstScreen } from './lib/first-screen.mjs';
import { pressDesk, toProjects } from './lib/new-look.mjs';

const root = path.resolve(import.meta.dirname, '..');
const { values: options } = parseArgs({ options: { shots: { type: 'string' }, rollback: { type: 'boolean' }, stuck: { type: 'boolean' }, form: { type: 'string' } } });
// good: 0.1.1 starts; --rollback: it ends at once; --stuck: it starts and never says so (the behavior today).
const mode = options.stuck ? 'stuck' : options.rollback ? 'rollback' : 'good';
const rollback = mode === 'rollback';
// asar: the formal package's form (default); folder: an app folder.
const form = options.form === 'folder' ? 'folder' : 'asar';
const shotsDir = path.resolve(root, options.shots ?? path.join(os.tmpdir(), 'ludyn-update-swap-shots'));
mkdirSync(shotsDir, { recursive: true });
const work = mkdtempSync(path.join(os.tmpdir(), 'ludyn-update-swap-'));
const EXE = 'LUDYN-UPDATE-TEST.exe';
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
let step = 0;
const passed = (text) => console.log(`  ok ${String(++step).padStart(2)}  ${text}`);
/** A picture of the window (`page`, set below); the Windows user name in any text on screen is shown as <user> first. */
const shot = async (name) => {
  await page.evaluate((user) => {
    const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
    for (let node = walker.nextNode(); node; node = walker.nextNode()) if (node.nodeValue.includes(user)) node.nodeValue = node.nodeValue.split(user).join('<user>');
  }, os.userInfo().username);
  await page.screenshot({ path: path.join(shotsDir, `${name}.png`) });
};
const until = async (what, check, timeoutMs) => {
  for (const end = Date.now() + timeoutMs; Date.now() < end; await sleep(250)) if (await check()) return;
  throw new Error(`waited ${timeoutMs} ms for ${what}`);
};
/** A file's text; empty while it is missing or being written by the update program. */
const textOf = (file) => {
  try {
    return readFileSync(file, 'utf8');
  } catch {
    return '';
  }
};
/** The process id a version wrote into its started file (0 while the file is still being written). */
const pidIn = (file) => {
  try {
    return Number.parseInt(readFileSync(file, 'utf8').split(/\r?\n/)[0] ?? '', 10) || 0;
  } catch {
    return 0;
  }
};
const alive = (pid) => {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
};

/** Copies only what LUDYN needs at run time from node_modules (as scripts/package-app.mjs ships it). */
function copyModules(appDir) {
  const from = (...parts) => path.join(root, 'node_modules', ...parts);
  const to = (...parts) => path.join(appDir, 'node_modules', ...parts);
  const copy = (...parts) => existsSync(from(...parts)) && cpSync(from(...parts), to(...parts), { recursive: true, filter: (file) => !file.endsWith('.pdb') });
  copy('node-pty', 'package.json');
  copy('node-pty', 'LICENSE');
  copy('node-pty', 'lib');
  copy('node-pty', 'prebuilds', 'win32-x64');
  copy('node-pty', 'build', 'Release');
  for (const name of ['package.json', 'index.cjs']) copy('sqlite-vec', name);
  for (const name of ['package.json', 'vec0.dll']) copy('sqlite-vec-windows-x64', name);
  copy('onnxruntime-node', 'package.json');
  copy('onnxruntime-node', 'dist');
  for (const name of ['onnxruntime.dll', 'onnxruntime_binding.node']) copy('onnxruntime-node', 'bin', 'napi-v6', 'win32', 'x64', name);
  copy('onnxruntime-common', 'package.json');
  copy('onnxruntime-common', 'dist');
}

/** LUDYN's own files for one version: package.json with that version, the build, the native modules. */
function appFiles(appDir, version) {
  const manifest = JSON.parse(readFileSync(path.join(root, 'package.json'), 'utf8'));
  mkdirSync(appDir, { recursive: true });
  writeFileSync(path.join(appDir, 'package.json'), JSON.stringify({ name: manifest.name, productName: 'LUDYN-UPDATE-TEST', version, type: manifest.type, main: manifest.main }, null, 2));
  for (const part of ['main', 'preload', 'renderer']) cpSync(path.join(root, 'dist', part), path.join(appDir, 'dist', part), { recursive: true });
  copyModules(appDir);
}

// The native modules stay outside the archive, as in the formal package (scripts/package-app.mjs).
const UNPACK = '{node_modules/node-pty,node_modules/onnxruntime-node,node_modules/onnxruntime-common,node_modules/sqlite-vec,node_modules/sqlite-vec-windows-x64}';

/**
 * One version's files into a resources folder: app.asar plus app.asar.unpacked (the formal package's form, the default)
 * or an app folder (--form folder). `variant` changes 0.1.1's main for --rollback and --stuck.
 */
async function resourcesFor(version, resources, variant) {
  const appDir = path.join(work, `build-${version}`);
  appFiles(appDir, version);
  const mainFile = path.join(appDir, 'dist', 'main', 'index.cjs');
  // A version that ends at once, before it can say it started.
  if (variant === 'rollback') writeFileSync(mainFile, "require('electron').app.exit(1);\n");
  // A version that starts but never says so and never ends (no window); it writes its process id for this test only.
  if (variant === 'stuck')
    writeFileSync(
      mainFile,
      [
        "const fs = require('node:fs');",
        "const path = require('node:path');",
        "const profile = (process.argv.find((arg) => arg.startsWith('--profile=')) ?? '').slice('--profile='.length);",
        "fs.writeFileSync(path.join(profile, 'state', 'updates', 'stuck-pid'), String(process.pid));",
        'setInterval(() => {}, 1000);',
        '',
      ].join('\n'),
    );
  mkdirSync(resources, { recursive: true });
  if (form === 'folder') cpSync(appDir, path.join(resources, 'app'), { recursive: true });
  else await createPackageWithOptions(appDir, path.join(resources, 'app.asar'), { unpackDir: UNPACK });
  rmSync(appDir, { recursive: true, force: true });
}

/** The version in a resources folder, whichever form it is in. */
function versionIn(resources) {
  const archive = path.join(resources, 'app.asar');
  const text = existsSync(archive) ? extractFile(archive, 'package.json').toString('utf8') : readFileSync(path.join(resources, 'app', 'package.json'), 'utf8');
  return JSON.parse(text).version;
}

const server = await startFakeGithub();
let app;
let page;
let exitCode = 0;
const launched = [];
/** --stuck: an unrelated program with the same name, from another folder, that the update program must not touch. */
let decoy = null;
try {
  // 1. The build, with this run's key and server built in, as the update test package.
  const env = { ...process.env, LUDYN_UPDATE_TEST_PACKAGE: '1', LUDYN_BUILD_UPDATE_PUBLIC_KEY: server.publicKey, LUDYN_BUILD_TEST_GITHUB: server.url };
  delete env.LUDYN_FORMAL_BUILD;
  const built = spawnSync('npx electron-vite build', { cwd: root, env, shell: true, encoding: 'utf8' });
  assert.equal(built.status, 0, built.stderr || built.stdout);
  const mainCode = readFileSync(path.join(root, 'dist', 'main', 'index.cjs'), 'utf8');
  assert.ok(mainCode.includes(server.url), 'the stand-in for GitHub built in');

  // 2. Version 0.1.0 installed in the temporary folder; 0.1.1 in a signed zip.
  const install = path.join(work, 'install');
  cpSync(path.join(root, 'node_modules', 'electron', 'dist'), install, { recursive: true });
  renameSync(path.join(install, 'electron.exe'), path.join(install, EXE));
  rmSync(path.join(install, 'resources', 'default_app.asar'), { force: true });
  await resourcesFor('0.1.0', path.join(install, 'resources'), 'good');
  const stage = path.join(work, 'stage-0.1.1');
  await resourcesFor('0.1.1', stage, mode);
  const zip = path.join(work, 'update-0.1.1.zip');
  const packed = spawnSync(path.join(process.env.SystemRoot ?? 'C:\\Windows', 'System32', 'tar.exe'), ['-a', '-c', '-f', zip, '-C', stage, ...readdirSync(stage)], { encoding: 'utf8' });
  assert.equal(packed.status, 0, packed.stderr);
  const bytes = readFileSync(zip);
  server.publish({ version: '0.1.1', file: bytes, minElectron: process.versions.electron ?? '1.0.0' });
  passed(`the test package (${form === 'asar' ? 'app.asar + app.asar.unpacked, as the formal package' : 'app folder'}): ${EXE} 0.1.0 in a temporary folder; 0.1.1 as a signed zip of ${(bytes.length / 1e6).toFixed(1)} MB on the fake server`);
  if (mode === 'stuck') {
    // The unrelated stand-in: Electron's own files again in another folder, the program named like the test package,
    // running an app that only waits. Anything that looked programs up by name would find it too.
    const other = path.join(work, 'unrelated');
    cpSync(path.join(root, 'node_modules', 'electron', 'dist'), other, { recursive: true });
    renameSync(path.join(other, 'electron.exe'), path.join(other, EXE));
    rmSync(path.join(other, 'resources', 'default_app.asar'), { force: true });
    mkdirSync(path.join(other, 'resources', 'app'), { recursive: true });
    writeFileSync(path.join(other, 'resources', 'app', 'package.json'), JSON.stringify({ name: 'unrelated-stand-in', version: '1.0.0', main: 'main.js' }));
    writeFileSync(path.join(other, 'resources', 'app', 'main.js'), "require('electron').app.setPath('userData', require('node:path').join(__dirname, 'data'));\nsetInterval(() => {}, 1000);\n");
    decoy = spawn(path.join(other, EXE), [], { stdio: 'ignore' });
    launched.push(decoy.pid);
    await until('the unrelated stand-in to run', () => alive(decoy.pid), 10_000);
  }

  // 3. 0.1.0 on a temporary profile: a project, then the update line and 重開並更新.
  const profile = path.join(work, 'profile');
  const project = path.join(work, 'swap-game');
  mkdirSync(profile, { recursive: true });
  // The stand-in Claude Code, so 0.1.1 can start a member (node-pty loads from app.asar.unpacked then).
  const bin = path.join(work, 'bin');
  mkdirSync(bin, { recursive: true });
  writeFileSync(path.join(bin, 'claude.cmd'), ['@echo off', 'set "FAKECLI_PERSONA=claude"', `"${process.execPath}" "${path.join(root, 'tests', 'fixtures', 'fake-cli.mjs')}" %*`, ''].join('\r\n'));
  writeFileSync(path.join(profile, 'settings.jsonc'), JSON.stringify({ 'cli.claudeCodePath': path.join(bin, 'claude.cmd') }));
  mkdirSync(project, { recursive: true });
  spawnSync('git', ['init', '-q', '-b', 'main'], { cwd: project });
  const runEnv = { ...process.env, LOCALAPPDATA: path.join(work, 'localappdata'), LUDYN_UPDATE_TEST_QUIT_AFTER_START: '0.1.1' };
  delete runEnv.ELECTRON_RENDERER_URL;
  mkdirSync(runEnv.LOCALAPPDATA, { recursive: true });
  const start = async (extra = {}) => {
    app = await electron.launch({ executablePath: path.join(install, EXE), args: [`--profile=${profile}`], env: { ...runEnv, ...extra }, timeout: 60_000 });
    launched.push(app.process().pid);
    page = await app.firstWindow({ timeout: 30_000 });
    await page.locator('[data-testid="connection"][data-state="live"][data-ready="true"]').waitFor({ timeout: 30_000 });
    await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setBounds({ x: 20, y: 10, width: 1300, height: 860 }));
  };
  const $ = (testId) => page.locator(`[data-testid="${testId}"]`);
  await start();
  // The id main itself wrote (the one the update program waits for); Playwright's own process id may be another.
  const firstMarker = path.join(profile, 'state', 'updates', 'started-0.1.0');
  await until('0.1.0 to write its started file', () => pidIn(firstMarker) > 0, 15_000);
  const firstPid = pidIn(firstMarker);
  launched.push(firstPid);
  console.log(`       (0.1.0: main's process id ${firstPid}; the id Playwright started ${app.process().pid})`);
  assert.equal(await app.evaluate(({ app: electronApp }) => electronApp.getVersion()), '0.1.0');
  assert.equal(await app.evaluate(({ app: electronApp }) => electronApp.getName()), 'LUDYN-UPDATE-TEST');
  await app.evaluate(({ dialog }, chosen) => {
    dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [chosen] });
  }, project);
  await $('add-project').click();
  // The first screen seats a member by itself; it is removed so the first screen this smoke checks is back.
  await backToFirstScreen(page);
  await until(
    'the update line',
    async () => {
      if ((await $('desk-panel').count()) === 0) await pressDesk(page);
      if ((await $('update-download').count()) > 0) await $('update-download').click();
      return (await $('desk-update').count()) > 0;
    },
    90_000,
  );
  await shot('01-v0.1.0-update-ready');
  const closed = new Promise((resolve) => app.process().once('exit', resolve));
  await $('update-restart').click();
  await Promise.race([closed, sleep(30_000).then(() => Promise.reject(new Error('0.1.0 did not close')))]);
  app = undefined;
  passed('0.1.0 (named LUDYN-UPDATE-TEST): a project added; the update line came; 重開並更新 pressed with nobody running: it closed without asking');

  const updates = path.join(profile, 'state', 'updates');
  const backups = path.join(profile, 'state', 'backups');
  const versionNow = () => versionIn(path.join(install, 'resources'));
  const masked = (text) => text.split(os.userInfo().username).join('<user>');
  if (mode === 'stuck') {
    // 4''. 0.1.1 starts and never says so, never ends. The update program ends that one process (it started it and
    // holds its id), puts the old files back and starts 0.1.0. A stand-in with the same program name, started by this
    // test from another folder, must be left alone.
    const logFile = path.join(updates, 'apply-log.txt');
    const stuckFile = path.join(updates, 'stuck-pid');
    await until('the stuck 0.1.1 to start', () => pidIn(stuckFile) > 0, 120_000);
    const stuckPid = pidIn(stuckFile);
    launched.push(stuckPid);
    await until('the update program to give up waiting', () => textOf(logFile).includes('did not start in 90 s'), 150_000);
    const oldMarker = path.join(updates, 'started-0.1.0');
    await until('the update program to finish', () => textOf(logFile).includes('the old version started again') || textOf(logFile).includes('stayed in use'), 90_000);
    await until('0.1.0 to start again', () => pidIn(oldMarker) > 0 && pidIn(oldMarker) !== firstPid, 30_000);
    const againPid = pidIn(oldMarker);
    launched.push(againPid);
    const log = textOf(logFile);
    writeFileSync(path.join(shotsDir, `apply-log-stuck-${form}.txt`), masked(log));
    assert.ok(!alive(stuckPid), `the stuck 0.1.1 (process ${stuckPid}) was ended`);
    assert.match(log, new RegExp(`the new version \\(process ${stuckPid}\\) is still running; ending that one process`));
    assert.match(log, /the old files put back[\s\S]*the old version started again/);
    assert.equal(versionNow(), '0.1.0');
    assert.equal(versionIn(path.join(install, 'resources-failed')), '0.1.1');
    assert.equal(textOf(path.join(updates, 'result-0.1.1.txt')).trim(), 'rolled-back');
    assert.ok(alive(decoy.pid), `the unrelated stand-in with the same program name (process ${decoy.pid}) is still running`);
    passed(`the stuck 0.1.1: the update program ended that one process (${stuckPid}), put the old files back and started 0.1.0 (${againPid}); result rolled-back; the unrelated ${EXE} from another folder (${decoy.pid}) untouched`);
    // The 0.1.0 started again, closed by its id.
    spawnSync('taskkill.exe', ['/PID', String(againPid)]);
    await until('0.1.0 to close', () => !alive(againPid), 10_000).catch(() => process.kill(againPid));
    await until('0.1.0 to end', () => !alive(againPid), 10_000);
  } else if (rollback) {
    // 4'. 0.1.1 ends at once without saying it started: after 90 s the old files come back and 0.1.0 is started.
    const logFile = path.join(updates, 'apply-log.txt');
    await until('the update program to give up on 0.1.1', () => textOf(logFile).includes('did not start in 90 s'), 150_000);
    const oldMarker = path.join(updates, 'started-0.1.0');
    await until('0.1.0 to start again', () => pidIn(oldMarker) > 0 && pidIn(oldMarker) !== firstPid, 30_000);
    const againPid = pidIn(oldMarker);
    launched.push(againPid);
    assert.equal(versionNow(), '0.1.0');
    assert.equal(versionIn(path.join(install, 'resources-failed')), '0.1.1', 'the failed files kept aside');
    assert.ok(!existsSync(path.join(updates, 'started-0.1.1')));
    const log = readFileSync(logFile, 'utf8');
    await until('the update program to say the old version started', () => textOf(logFile).includes('the old version started again'), 15_000);
    assert.match(textOf(logFile), /files swapped[\s\S]*did not start in 90 s; putting the old one back[\s\S]*the old files put back[\s\S]*the old version started again/);
    assert.equal(textOf(path.join(updates, 'result-0.1.1.txt')).trim(), 'rolled-back', 'how it ended, for LUDYN to read');
    writeFileSync(path.join(shotsDir, `apply-log-rollback-${form}.txt`), masked(textOf(logFile)));
    passed('0.1.1 that never says it started: after 90 s the old files put back (the new kept in resources-failed) and 0.1.0 started again');
    // That 0.1.0 is the one this run's update program started: closed by its process id.
    // Asked to close (as its window would be), by that id only; ended only if it does not.
    spawnSync('taskkill.exe', ['/PID', String(againPid)]);
    await until('0.1.0 to close', () => !alive(againPid), 15_000).catch(() => process.kill(againPid));
    await until('0.1.0 to end', () => !alive(againPid), 10_000);
    // Its profile is free once Chromium's lock file there is gone (otherwise the next start finds it taken and quits).
    await until('the profile to be let go', () => !existsSync(path.join(profile, 'lockfile')), 15_000);
    await start({ LUDYN_UPDATE_TEST_QUIT_AFTER_START: '' });
    assert.equal(await app.evaluate(({ app: electronApp }) => electronApp.getVersion()), '0.1.0');
    await toProjects(page);
    assert.ok((await page.locator('[data-testid="project-name"]').allInnerTexts()).includes('swap-game'));
    // LUDYN read the result: the failed 0.1.1 is remembered and its downloaded file removed (never prepared again).
    assert.ok(!existsSync(path.join(updates, '0.1.1')), "0.1.1's downloaded file removed");
    passed('0.1.0 started again by hand: the project still there; LUDYN read result-0.1.1.txt (rolled-back): the 0.1.1 file removed, not prepared again');
    // My Desk says so once, with 知道了.
    if ((await $('desk-panel').count()) === 0) await pressDesk(page);
    await $('desk-update-failed').waitFor({ timeout: 10_000 });
    assert.equal(await $('desk-update-failed').getAttribute('data-reason'), 'rolled-back');
    assert.equal(await page.locator('[data-testid="desk-update-failed"] .board__grow').innerText(), '新版 0.1.1 沒有順利開起來，已經換回原本的版本；這一版不會再自動安裝');
    assert.equal(await $('update-failed-dismiss').innerText(), '知道了');
    assert.equal(await $('desk-update').count(), 0, 'the failed version is not offered again');
    await shot('03-rollback-desk-line');
    await $('update-failed-dismiss').click();
    await $('desk-update-failed').waitFor({ state: 'detached', timeout: 10_000 });
    passed('My Desk: 新版 0.1.1 沒有順利開起來，已經換回原本的版本；這一版不會再自動安裝 with 知道了 (gone after it); no ready line for 0.1.1');
  } else {
  // 4. The update program swaps the files and starts 0.1.1, which says it started.
  const marker = path.join(updates, 'started-0.1.1');
  await until('0.1.1 to say it started', () => pidIn(marker) > 0, 120_000);
  const pid = pidIn(marker);
  assert.ok(pid > 0);
  launched.push(pid);
  await until('0.1.1 to close again (as this run asked)', () => !alive(pid), 30_000);
  await until('the update program to remove the old files', () => !existsSync(path.join(install, 'resources-old')), 30_000);
  assert.equal(versionNow(), '0.1.1');
  const log = readFileSync(path.join(updates, 'apply-log.txt'), 'utf8');
  assert.match(log, /LUDYN closed[\s\S]*files swapped[\s\S]*the new version started; the old files removed/);
  assert.ok(existsSync(backups), 'the database backed up first');
  passed('the update program waited for 0.1.0 by its process id, swapped the files, started 0.1.1 (it wrote started-0.1.1), removed the old files');

  // 5. 0.1.1 started again: the new version, with the project as it was.
  await start({ LUDYN_UPDATE_TEST_QUIT_AFTER_START: '' });
  assert.equal(await app.evaluate(({ app: electronApp }) => electronApp.getVersion()), '0.1.1');
  await toProjects(page);
  const names = await page.locator('[data-testid="project-name"]').allInnerTexts();
  assert.ok(names.includes('swap-game'), names.join(', '));
  await shot('02-v0.1.1-after-update');
  // A member in 0.1.1: its terminal runs, so the native module outside the archive loads in the new version.
  await page.locator('[data-testid="project-name"]', { hasText: 'swap-game' }).first().click();
  await page.locator('[data-testid="first-screen"] [data-cli="claude-code"] [data-testid="applicant-come-in"]').click();
  // Coming in starts no CLI; the member is started with its pane's own 啟動, as the user would without a message.
  await page.locator('[data-testid="pane"] [data-testid="start-session"]').first().click();
  await until(
    'the stand-in CLI in 0.1.1',
    async () => {
      const text = await page
        .locator('[data-testid="terminal"]')
        .first()
        .evaluate((element) => {
          const buffer = element.terminal?.buffer.active;
          const lines = [];
          for (let index = 0; buffer && index < buffer.length; index++) lines.push(buffer.getLine(index).translateToString(true));
          return lines.join('\n');
        })
        .catch(() => '');
      return text.includes('READY');
    },
    30_000,
  );
  await shot('03-v0.1.1-member-running');
  passed(`0.1.1 (${form}): a member started; its terminal shows the stand-in CLI (node-pty loaded from ${form === 'asar' ? 'app.asar.unpacked' : 'the app folder'})`);
  passed('0.1.1 started again: version 0.1.1, the project swap-game still there');
  writeFileSync(path.join(shotsDir, 'apply-log.txt'), masked(log));
  }
} catch (error) {
  exitCode = 1;
  console.error(error);
  await shot('failure').catch(() => undefined);
} finally {
  await app?.close().catch(() => undefined);
  await server.close();
  // Only the processes this run started, by their ids.
  for (const pid of launched) if (alive(pid)) process.kill(pid);
  await sleep(1500);
  const logFile = path.join(work, 'profile', 'state', 'updates', 'apply-log.txt');
  if (exitCode !== 0) console.log(existsSync(logFile) ? `apply-log.txt:\n${readFileSync(logFile, 'utf8')}` : 'no apply-log.txt: the update program never wrote');
  // Kept after a failure, to look into.
  for (let attempt = 0; exitCode === 0 && attempt < 10 && existsSync(work); attempt++) {
    try {
      rmSync(work, { recursive: true, force: true });
    } catch {
      await sleep(1000);
    }
  }
  if (existsSync(work)) console.log(`(the temporary folder stayed: ${work})`);
  // The build that was in dist/ before this run, again (this run built the test package there): the formal compile if it
  // was formal, else the development build.
  const cleanEnv = { ...process.env, LUDYN_UPDATE_TEST_PACKAGE: '', LUDYN_BUILD_UPDATE_PUBLIC_KEY: '', LUDYN_BUILD_TEST_GITHUB: '' };
  const rebuilt = spawnSync(formalBefore ? 'node scripts/compile-formal.mjs' : 'npx electron-vite build', { cwd: root, shell: true, encoding: 'utf8', env: cleanEnv });
  if (rebuilt.status !== 0) console.log(`the ${formalBefore ? 'formal' : 'development'} build did not rebuild: run ${formalBefore ? 'npm run build' : 'npm run compile'}`);
  else console.log(`(dist/ rebuilt as the ${formalBefore ? 'formal' : 'development'} build it was before this run)`);
}
console.log(exitCode === 0 ? `\n${step} checks passed. Screenshots: ${shotsDir}` : `\n${step} checks passed before the failure.\nFAILED`);
process.exit(exitCode);
