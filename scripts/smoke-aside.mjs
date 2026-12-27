// The desktop of its own that other smokes can run on (aside.mjs): a window there has the size it was given, exit code
// and output come back, and nothing is left running after a time-out, a kill, or a script that left something behind.
// It always runs on such a desktop itself.
//
//   node scripts/smoke-aside.mjs

import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import os from 'node:os';
import path from 'node:path';
import { aside } from './aside.mjs';
import { electron } from './lib/electron.mjs';

if (!process.env.ASIDE_DESKTOP) process.exit(await aside([process.execPath, import.meta.filename]).ended);

const root = path.resolve(import.meta.dirname, '..');
const work = mkdtempSync(path.join(os.tmpdir(), 'ludyn-aside-'));
let step = 0;
const passed = (text) => console.log(`  ok ${String(++step).padStart(2)}  ${text}`);
const pause = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
async function until(read, what, timeoutMs = 20_000) {
  const end = Date.now() + timeoutMs;
  for (;;) {
    const seen = await read();
    if (seen) return seen;
    if (Date.now() > end) throw new Error(`Timed out: ${what}`);
    await pause(50);
  }
}
const alive = (pid) => {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    if (error.code === 'ESRCH') return false;
    throw error;
  }
};
/** Runs a script through the command line, as anybody would. */
const run = (args) => {
  const child = spawn(process.execPath, [path.join(root, 'scripts', 'aside.mjs'), ...args], { cwd: work, stdio: ['ignore', 'pipe', 'pipe'] });
  const said = { out: '', err: '' };
  child.stdout.setEncoding('utf8').on('data', (text) => (said.out += text));
  child.stderr.setEncoding('utf8').on('data', (text) => (said.err += text));
  return { child, said, ended: new Promise((resolve) => child.once('close', resolve)) };
};
const script = (name, text) => {
  writeFileSync(path.join(work, name), text);
  return path.join(work, name);
};

const electronExe = createRequire(import.meta.url)('electron');
let app;
try {
  // ---- LUDYN's own window, at its normal place ----
  const profile = path.join(work, 'profile');
  mkdirSync(profile);
  const cli = Object.fromEntries([['claude', 'cli.claudeCodePath'], ['codex', 'cli.codexPath'], ['agy', 'cli.antigravityPath']].map(([name, key]) => [key, script(`${name}.cmd`, ['@echo off', `set "FAKECLI_PERSONA=${name}"`, `"${process.execPath}" "${path.join(root, 'tests', 'fixtures', 'fake-cli.mjs')}" %*`, ''].join('\r\n'))]));
  writeFileSync(path.join(profile, 'settings.jsonc'), JSON.stringify(cli));
  const env = { ...process.env, LOCALAPPDATA: path.join(work, 'localappdata') };
  delete env.ELECTRON_RENDERER_URL;
  app = await electron.launch({ executablePath: electronExe, args: [root, `--profile=${profile}`], env, timeout: 60_000 });
  const page = await app.firstWindow();
  await page.waitForLoadState('domcontentloaded');
  const sizes = [];
  let before = await page.evaluate(() => `${innerWidth}x${innerHeight}`);
  for (const how of ['setContentSize', 'setBounds']) {
    for (const [wide, high] of [[860, 700], [1366, 768]]) {
      const asked = `${wide}x${high}`;
      // Not only in the end: on the way the page must never have been any other size than the one before.
      await page.evaluate(() => {
        window.__sizes = [];
        addEventListener('resize', () => window.__sizes.push(`${innerWidth}x${innerHeight}`));
      });
      const real = await app.evaluate(({ BrowserWindow }, [way, w, h]) => {
        const [one] = BrowserWindow.getAllWindows();
        if (way === 'setBounds') one.setBounds({ x: 20, y: 10, width: w, height: h });
        else one.setContentSize(w, h);
        return { inner: one.getContentBounds(), shown: one.isVisible() };
      }, [how, wide, high]);
      await until(() => page.evaluate((size) => `${innerWidth}x${innerHeight}` === size, asked), `${how} ${asked}; the window says ${JSON.stringify(real.inner)}`);
      await pause(500);
      const seen = await page.evaluate(async () => {
        const drawn = await new Promise((resolve) => requestAnimationFrame(() => resolve(true)));
        return { now: `${innerWidth}x${innerHeight}`, all: window.__sizes, visible: document.visibilityState, drawn };
      });
      assert.deepEqual([seen.now, seen.visible, seen.drawn, real.shown], [asked, 'visible', true, true]);
      assert.deepEqual(seen.all.filter((size) => size !== asked && size !== before), [], `${how} ${asked}: another size on the way`);
      before = asked;
      sizes.push(`${how} ${asked}`);
    }
  }
  await app.close();
  app = undefined;
  passed(`The page is exactly as large as asked, and drawn: ${sizes.join(', ')}`);

  // ---- output, arguments and exit code ----
  const says = script('says.mjs', "console.log(JSON.stringify([process.argv.slice(2), process.cwd(), process.env.ASIDE_DESKTOP])); console.error('旁邊'); process.exit(Number(process.argv[2]));");
  const desktops = new Set([process.env.ASIDE_DESKTOP]);
  for (const code of [0, 1, 7]) {
    const one = run([says, String(code), '兩個 字', 'a"b', 'c:\\d e\\']);
    assert.equal(await one.ended, code, one.said.err);
    const [args, cwd, desktop] = JSON.parse(one.said.out);
    assert.deepEqual(args, [String(code), '兩個 字', 'a"b', 'c:\\d e\\']);
    assert.equal(cwd.toLowerCase(), process.cwd() && path.resolve(work).toLowerCase());
    assert.match(one.said.err, /^旁邊\r?\n$/);
    desktops.add(desktop);
  }
  assert.equal(desktops.size, 4, 'a new desktop every time');
  assert.equal(await run(['no-such-script']).ended, 125);
  passed('Exit codes 0, 1 and 7 come back, with what was printed and every argument as given, each time on another desktop');

  // ---- nothing stays behind ----
  const pids = path.join(work, 'pids.json');
  // A window, and a process that was let go on purpose (detached), as a real program leaves one.
  mkdirSync(path.join(work, 'window'));
  script('window/package.json', '{"main":"main.cjs"}');
  script('window/main.cjs', "const { app, BrowserWindow } = require('electron'); app.setPath('userData', __dirname + '/data'); app.whenReady().then(() => { new BrowserWindow().loadURL('about:blank').then(() => require('node:fs').writeFileSync(__dirname + '/ready', '')); });");
  const leaves = script(
    'leaves.mjs',
    `import { spawn } from 'node:child_process'; import { existsSync, writeFileSync } from 'node:fs';
const quiet = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], { detached: true, stdio: 'ignore' }); quiet.unref();
const window = spawn(${JSON.stringify(electronExe)}, [${JSON.stringify(path.join(work, 'window'))}], { detached: true, stdio: 'ignore' }); window.unref();
while (!existsSync(${JSON.stringify(path.join(work, 'window', 'ready'))})) await new Promise((resolve) => setTimeout(resolve, 50));
writeFileSync(${JSON.stringify(pids)}, JSON.stringify([process.pid, quiet.pid, window.pid]));
if (process.argv[2] === 'stay') setInterval(() => {}, 1000);`,
  );
  const started = async () => {
    await until(() => existsSync(pids), 'the processes to be started');
    await pause(50);
    return JSON.parse(readFileSync(pids, 'utf8'));
  };
  const again = () => {
    rmSync(pids, { force: true });
    rmSync(path.join(work, 'window', 'ready'), { force: true });
  };

  const late = run(['--limit', '12', leaves, 'stay']);
  const lateOnes = await started();
  assert.ok(lateOnes.every(alive), 'they run until the time is up');
  assert.equal(await late.ended, 124, late.said.err);
  assert.match(late.said.err, /timed out after 12 s/);
  assert.deepEqual(lateOnes.filter(alive), []);
  passed(`Time up: exit code 124, and the script, its window and the process it had let go are all gone (${late.said.err.trim()})`);

  again();
  const left = run([leaves]);
  const leftOnes = await started();
  assert.equal(await left.ended, 0, left.said.err);
  assert.match(left.said.err, /still running after the command ended/);
  assert.deepEqual(leftOnes.filter(alive), []);
  passed('A script that ends and leaves a window and a process behind: its own exit code, and both are ended');

  again();
  const killed = run([leaves, 'stay']);
  const killedOnes = await started();
  assert.ok(killedOnes.every(alive));
  killed.child.kill('SIGKILL');
  await until(() => !killedOnes.some(alive), 'everything to end after aside.mjs itself was killed', 10_000);
  passed('aside.mjs itself killed: everything it had started ends too');
  console.log(`smoke-aside: ${step} checks passed`);
} finally {
  await app?.close().catch(() => {});
  // Windows lets go of a folder some 10 ms after the last process that stood in it is gone, and rmSync does not wait for
  // that, whatever maxRetries says (measured: EPERM after 1 ms).
  for (const end = Date.now() + 5000; ; await pause(50)) {
    try {
      rmSync(work, { recursive: true, force: true });
      break;
    } catch (error) {
      if (Date.now() > end) throw error;
    }
  }
}
