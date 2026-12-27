// Measurements and pictures for the desk pet. Reports only; the smallest character size is chosen from the pictures.
//
//   node scripts/diagnostics/desk-pet-measure.mjs [--scale 1.5] [--out <folder>]
//
//   1. With 4, 15 and 30 members (stand-ins, not started): the pet window's size, its share of the work area, whether
//      it scrolls, and the character size it chose; a picture each (open), and of the 30 scrolled to the end.
//   2. The look of every situation at 48, 40, 32, 24 and 20 px (the test tools' preview of looks), a picture each.
//   3. The light in its four colours, driven by a real (stand-in) member: nobody working, working, finished, asking.
//   4. CPU and memory over 60 s of the pet window's renderer and of the full-screen child: nobody running; 4 working;
//      30 working (each stand-in told "work 120").
// Only this run's own LUDYN, stand-ins and child are started and ended.

import { execFileSync, spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import os from 'node:os';
import path from 'node:path';
import { parseArgs } from 'node:util';
import { electron } from '../lib/electron.mjs';

const root = path.resolve(import.meta.dirname, '..', '..');
const { values: options } = parseArgs({ options: { scale: { type: 'string' }, out: { type: 'string' }, skip: { type: 'string' }, motion: { type: 'string' }, cases: { type: 'string' }, label: { type: 'string' } } });
const scale = options.scale ? Number(options.scale) : 1;
const outDir = path.resolve(root, options.out ?? path.join(os.tmpdir(), 'ludyn-desk-pet-measure'));
const shots = path.join(outDir, scale === 1 ? 'shots' : `shots-${scale * 100}`);
mkdirSync(shots, { recursive: true });
const skip = new Set((options.skip ?? '').split(',').filter(Boolean));
/** Which CPU cases to run (default all): idle, 4, 30. */
const cases = new Set((options.cases ?? 'idle,4,30').split(','));
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const lines = [];
const say = (line) => {
  lines.push(line);
  console.log(line);
};
async function until(read, accept, what, timeoutMs = 15_000) {
  const deadline = Date.now() + timeoutMs;
  let last;
  do {
    last = await read();
    if (accept(last)) return last;
    await sleep(100);
  } while (Date.now() < deadline);
  throw new Error(`Timed out waiting for ${what}. Last: ${JSON.stringify(last)?.slice(0, 200)}`);
}

const workDir = mkdtempSync(path.join(os.tmpdir(), 'ludyn-pet-measure-'));
const profile = path.join(workDir, 'profile');
const projectDir = path.join(workDir, 'lantern-game');
mkdirSync(projectDir, { recursive: true });
spawnSync('git', ['init', '-q', '-b', 'main'], { cwd: projectDir });
mkdirSync(profile, { recursive: true });
const bin = path.join(workDir, 'bin');
mkdirSync(bin);
writeFileSync(path.join(bin, 'claude.cmd'), ['@echo off', 'set "FAKECLI_PERSONA=claude"', `"${process.execPath}" "${path.join(root, 'tests', 'fixtures', 'fake-cli.mjs')}" %*`, ''].join('\r\n'));
writeFileSync(path.join(profile, 'settings.jsonc'), JSON.stringify({ 'cli.claudeCodePath': path.join(bin, 'claude.cmd') }));
const env = { ...process.env, LUDYN_TEST_TOOLS: '1', LOCALAPPDATA: path.join(workDir, 'localappdata') };
mkdirSync(env.LOCALAPPDATA, { recursive: true });
delete env.ELECTRON_RENDERER_URL;

const app = await electron.launch({ executablePath: createRequire(import.meta.url)('electron'), args: [root, `--profile=${profile}`, ...(scale !== 1 ? [`--force-device-scale-factor=${scale}`] : [])], env, timeout: 60_000 });
try {
  await app.firstWindow({ timeout: 30_000 });
  const page = await until(() => app.windows().find((one) => one.url().includes('index.html')), Boolean, 'the main window');
  await page.locator('[data-testid="connection"][data-state="live"][data-ready="true"]').waitFor({ timeout: 20_000 });
  const access = await page.evaluate(() => window.ludynShell.getApiAccess());
  const api = async (method, route, body) => {
    const response = await fetch(access.baseUrl + route, { method, headers: { Authorization: `Bearer ${access.token}`, ...(body ? { 'Content-Type': 'application/json' } : {}) }, body: body ? JSON.stringify(body) : undefined });
    const text = await response.text();
    if (!response.ok) throw new Error(`${method} ${route} -> ${response.status} ${text}`);
    return text ? JSON.parse(text) : undefined;
  };
  await app.evaluate(({ dialog }, chosen) => {
    dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [chosen] });
  }, projectDir);
  await page.locator('[data-testid="add-project"]').click();
  await page.locator('[data-testid="first-screen"]').waitFor();
  const project = (await api('GET', '/projects')).items[0];
  const roles = ['engineer', 'artist', 'designer', 'tester', 'balancer', 'tech-artist', 'assistant'];
  const members = [];
  const addMembers = async (count) => {
    while (members.length < count) {
      const index = members.length;
      members.push(await api('POST', `/projects/${project.id}/members`, { roleId: roles[index % roles.length], cli: 'claude-code', name: `隊員${index + 1}` }));
    }
  };
  const screenInfo = await app.evaluate(({ screen }) => ({ ...screen.getPrimaryDisplay().workArea, scaleFactor: screen.getPrimaryDisplay().scaleFactor, size: screen.getPrimaryDisplay().size }));
  say(`Screen: ${screenInfo.size.width}×${screenInfo.size.height} (DIP), work area ${screenInfo.width}×${screenInfo.height}, scale ${screenInfo.scaleFactor}`);
  await addMembers(4);
  /** Started (or already running): asks again while a stop is still under way. */
  const ensureRunning = (member) =>
    until(async () => {
      const now = await api('GET', `/members/${member.id}`);
      if (now.session?.state === 'running') return true;
      await api('POST', `/members/${member.id}/sessions`, { mode: 'fresh' }).catch(() => undefined);
      return false;
    }, Boolean, `${member.name} running`, 30_000);
  /** Stopped: ends the session (through the API, as the smokes do) until it is not running. */
  const ensureStopped = (member) =>
    until(async () => {
      const now = await api('GET', `/members/${member.id}`);
      if (now.session?.state !== 'running') return true;
      await api('DELETE', `/sessions/${now.session.id}`).catch(() => undefined);
      await sleep(400);
      return false;
    }, Boolean, `${member.name} stopped`, 30_000);
  for (const member of members) await ensureStopped(member);
  await page.locator('[data-testid="open-desk-pet"]').click();
  const pet = await until(() => app.windows().find((one) => one.url().includes('pet.html')), Boolean, 'the pet window');
  const petBounds = () => app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().find((one) => one.webContents.getURL().includes('pet.html'))?.getBounds() ?? null);
  const shotPet = (name) => pet.screenshot({ path: path.join(shots, `${name}.png`) });

  // ---- 1. sizes with 4, 15, 30 members ---------------------------------------------------------------------------
  if (!skip.has('sizes')) {
    say('');
    say('1. The open pet with N members (not started), default width');
    say('| N | window (DIP) | share of work area (w × h) | character px | scrolls |');
    say('|---|---|---|---|---|');
    for (const count of [4, 15, 30]) {
      await addMembers(count);
      await until(() => pet.locator('[data-testid="pet-member"]').count(), (n) => n === count, `${count} members on the pet`);
      await sleep(800);
      const bounds = await petBounds();
      const tables = await pet.locator('[data-testid="pet-tables"]').evaluate((element) => ({ scroll: element.scrollHeight, visible: element.clientHeight }));
      const size = await pet.locator('[data-testid="pet"]').getAttribute('data-size');
      say(`| ${count} | ${bounds.width}×${bounds.height} | ${((bounds.width / screenInfo.width) * 100).toFixed(1)}% × ${((bounds.height / screenInfo.height) * 100).toFixed(1)}% | ${size} | ${tables.scroll > tables.visible + 1 ? `yes (${tables.scroll} of ${tables.visible} px)` : 'no'} |`);
      await shotPet(`members-${count}`);
      if (count === 30) {
        // Narrowed to the least width (dragging the left edge): the characters shrink, and past the smallest it scrolls.
        await pet.evaluate(() => window.ludynPet.resizeBy(400));
        await sleep(800);
        const narrow = await petBounds();
        const narrowTables = await pet.locator('[data-testid="pet-tables"]').evaluate((element) => ({ scroll: element.scrollHeight, visible: element.clientHeight }));
        const narrowSize = await pet.locator('[data-testid="pet"]').getAttribute('data-size');
        say(`| 30, narrowed | ${narrow.width}×${narrow.height} | ${((narrow.width / screenInfo.width) * 100).toFixed(1)}% × ${((narrow.height / screenInfo.height) * 100).toFixed(1)}% | ${narrowSize} | ${narrowTables.scroll > narrowTables.visible + 1 ? `yes (${narrowTables.scroll} of ${narrowTables.visible} px)` : 'no'} |`);
        await shotPet('members-30-narrow');
        if (narrowTables.scroll > narrowTables.visible + 1) {
          await pet.locator('[data-testid="pet-tables"]').evaluate((element) => (element.scrollTop = element.scrollHeight));
          await sleep(300);
          await shotPet('members-30-narrow-scrolled');
          await pet.locator('[data-testid="pet-tables"]').evaluate((element) => (element.scrollTop = 0));
        }
        await pet.evaluate(() => window.ludynPet.resizeBy(-400));
        await sleep(500);
      }
      if (count === 30 && tables.scroll > tables.visible + 1) {
        await pet.locator('[data-testid="pet-tables"]').evaluate((element) => (element.scrollTop = element.scrollHeight));
        await sleep(300);
        await shotPet('members-30-scrolled');
      }
    }
  }

  // ---- 1b. two projects, two tables ------------------------------------------------------------------------------
  if (!skip.has('tables')) {
    const second = path.join(workDir, 'paper-cranes');
    mkdirSync(second, { recursive: true });
    spawnSync('git', ['init', '-q', '-b', 'main'], { cwd: second });
    const other = await api('POST', '/projects', { folderPath: second });
    if (!other.isOpen) await api('PATCH', `/projects/${other.id}`, { isOpen: true }).catch(() => undefined);
    for (const [index, roleId] of ['artist', 'tester', 'designer'].entries()) await api('POST', `/projects/${other.id}/members`, { roleId, cli: 'claude-code', name: `紙鶴${index + 1}` });
    await until(() => pet.locator('[data-testid="pet-table"]').count(), (n) => n === 2, 'two tables on the pet', 20_000);
    await sleep(800);
    await shotPet('two-tables');
    say('');
    say(`1b. Two projects: two-tables.png (${JSON.stringify(await petBounds())})`);
  }

  // ---- 2. every situation at each size (the preview of looks) -------------------------------------------------------
  if (!skip.has('looks')) {
    const base = pet.url().split('?')[0];
    const query = new URL(pet.url()).searchParams;
    for (const size of [48, 40, 32, 24, 20]) {
      query.set('preview', '1');
      query.set('size', String(size));
      await app.evaluate(({ BrowserWindow }, url) => BrowserWindow.getAllWindows().find((one) => one.webContents.getURL().includes('pet.html')).loadURL(url), `${base}?${query.toString()}`);
      await until(() => pet.locator('[data-testid="pet"]').getAttribute('data-size').catch(() => null), (value) => value === String(size), `size ${size}`);
      await pet.locator('[data-testid="pet-member"]').nth(6).waitFor();
      await sleep(400);
      await shotPet(`looks-${size}`);
    }
    say('');
    say('2. Looks at 48, 40, 32, 24, 20 px: looks-48.png … looks-20.png (working, asking, finished, crashed, break, fresh, away; the names are the situations)');
    query.delete('preview');
    query.delete('size');
    await app.evaluate(({ BrowserWindow }, url) => BrowserWindow.getAllWindows().find((one) => one.webContents.getURL().includes('pet.html')).loadURL(url), `${base}?${query.toString()}`);
    await pet.locator('[data-testid="pet-member"]').first().waitFor();
  }

  // ---- 3. the light's four colours ------------------------------------------------------------------------------------
  if (!skip.has('light')) {
    // Only one member left running for this: stop shows them all as not running.
    const one = members[0];
    const tell = (text) => api('POST', `/members/${one.id}/messages`, { text });
    await pet.locator('[data-testid="pet"] .pet__room').hover().catch(() => undefined);
    await pet.locator('[data-testid="pet-shrink"]').click();
    await pet.locator('[data-testid="pet-light"]').waitFor();
    const colour = () => pet.locator('[data-testid="pet-light"]').getAttribute('data-colour');
    const lightShot = async (name) => {
      await sleep(300);
      await shotPet(`light-${name}`);
    };
    await until(colour, (value) => value === 'edge', 'the light grey (nobody working)');
    await lightShot('edge');
    await ensureRunning(one);
    await sleep(1500);
    await tell('work 4');
    await until(colour, (value) => value === 'gold', 'gold (working)');
    await lightShot('gold');
    await until(colour, (value) => value === 'mint', 'mint (finished)', 15_000);
    await lightShot('mint');
    await tell('ask');
    await until(colour, (value) => value === 'vermilion', 'vermilion (asking)');
    await lightShot('vermilion');
    say('');
    say('3. The light: light-edge.png (nobody working), light-gold.png (working), light-mint.png (finished), light-vermilion.png (asking)');
    await pet.locator('[data-testid="pet-light"]').click();
    await pet.locator('[data-testid="pet-tables"]').waitFor();
    // Open again while that member still asks: "someone needs you" on the open pet.
    await sleep(500);
    await shotPet('needs-you-open');
  }

  // ---- 4. CPU and memory ------------------------------------------------------------------------------------------------
  if (!skip.has('cpu')) {
    const mainPid = await app.evaluate(() => process.pid);
    const child = () => {
      const out = execFileSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', `Get-CimInstance Win32_Process -Filter "ParentProcessId=${mainPid} AND Name='powershell.exe'" | ForEach-Object { $_.ProcessId }`], { encoding: 'utf8', windowsHide: true });
      return Number(out.trim().split(/\s+/)[0]);
    };
    const usageOf = (pid) => {
      const out = execFileSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', `$p = Get-Process -Id ${pid}; "$([int64]$p.TotalProcessorTime.TotalMilliseconds) $($p.WorkingSet64)"`], { encoding: 'utf8', windowsHide: true }).trim();
      const [cpu, working] = out.split(/\s+/).map(Number);
      return { cpu, working };
    };
    const petPid = await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().find((one) => one.webContents.getURL().includes('pet.html')).webContents.getOSProcessId());
    // The GPU process composites every window; work moved to the compositor shows up there, so it is reported too.
    const gpuPid = await app.evaluate(({ app: electronApp }) => electronApp.getAppMetrics().find((metric) => metric.type === 'GPU')?.pid ?? 0);
    const measure = async (label) => {
      const watchPid = child();
      const petBefore = usageOf(petPid);
      const watchBefore = usageOf(watchPid);
      const gpuBefore = gpuPid ? usageOf(gpuPid) : null;
      const started = Date.now();
      await sleep(60_000);
      const seconds = (Date.now() - started) / 1000;
      const petAfter = usageOf(petPid);
      const watchAfter = usageOf(watchPid);
      const gpuAfter = gpuPid ? usageOf(gpuPid) : null;
      const percent = (before, after) => (((after.cpu - before.cpu) / 1000 / seconds) * 100).toFixed(2);
      say(`| ${label} | ${percent(petBefore, petAfter)}% | ${(petAfter.working / 1048576).toFixed(0)} MB | ${percent(watchBefore, watchAfter)}% | ${(watchAfter.working / 1048576).toFixed(0)} MB | ${gpuBefore ? `${percent(gpuBefore, gpuAfter)}%` : '–'} |`);
    };
    const stopAll = async () => {
      for (const member of members) await ensureStopped(member);
    };
    const startAndWork = async (count) => {
      for (const member of members.slice(0, count)) await ensureRunning(member);
      // A stand-in that has just started may not take a message yet: anyone not working yet is told again (setup only).
      await until(async () => {
        const working = new Set(await pet.locator('[data-testid="pet-member"][data-situation="working"]').evaluateAll((elements) => elements.map((element) => element.getAttribute('data-member'))));
        if (working.size >= count) return true;
        const refused = new Map();
        for (const member of members.slice(0, count)) if (!working.has(member.id)) await api('POST', `/members/${member.id}/messages`, { text: 'work 120' }).catch((error) => refused.set(String(error.message).replace(/.*-> /, '').slice(0, 60), (refused.get(String(error.message).replace(/.*-> /, '').slice(0, 60)) ?? 0) + 1));
        console.log(`  setup: ${working.size} working; refused: ${JSON.stringify([...refused])}`);
        await sleep(2000);
        return false;
      }, Boolean, `${count} working on the pet`, 90_000);
    };
    say('');
    say(`4. CPU (share of one processor; ${os.cpus().length} logical processors) and memory (working set) over 60 s, ${members.length} members on the pet`);
    say('| case | pet renderer CPU | pet renderer memory | full-screen child CPU | full-screen child memory | GPU process CPU (all of LUDYN windows) |');
    say('|---|---|---|---|---|---|');
    // 30 on the pet whatever ran before (the size section may have been skipped).
    await addMembers(30);
    await until(() => pet.locator('[data-testid="pet-member"]').count(), (n) => n === 30, '30 members on the pet');
    if (options.motion === 'off') {
      await api('PATCH', '/settings?scope=global', { values: { 'appearance.motion': false } });
      say('(motion off: the setting 動態 turned off for this run)');
    }
    await stopAll();
    await sleep(3000);
    if (cases.has('idle')) await measure('nobody running');
    if (cases.has('4')) {
      await startAndWork(4);
      await measure('4 working');
    }
    if (cases.has('30')) {
      await startAndWork(30);
      await measure('30 working');
    }
    await stopAll();
  }
} finally {
  await app.close().catch(() => undefined);
}
writeFileSync(path.join(outDir, options.label ? `measure-${options.label}.txt` : scale === 1 ? 'measure.txt' : `measure-${scale * 100}.txt`), lines.join('\n') + '\n');
