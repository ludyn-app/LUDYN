// How long My Desk holds the page up the first time it is opened after LUDYN starts: LUDYN is started again for every
// round, the desk opened with F8, and the longest stretch the page's main thread was busy is read, from the key press
// until the room behind the glass is drawn.
//
//   npm run compile:formal && node scripts/desk-open.mjs [--rounds 10] [--limit 100] [--profile] [--shots <folder>] [--fresh] [--parts] [--gpu]
//
// --profile prints where the last round's time went. Uses a profile of its own; nobody's CLI is started.
// --fresh takes a new profile for every round, so that no shader is kept from the round before; --parts says how long the
// page waited inside the graphics calls, by kind, and how many shader programs were made after the room was first drawn.
// --gpu records Chromium's own trace and prints what the graphics process was doing during its longest pieces of work.

import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync } from 'node:fs';
import { createRequire } from 'node:module';
import os from 'node:os';
import path from 'node:path';
import { parseArgs } from 'node:util';
import { _electron } from 'playwright-core';

const root = path.resolve(import.meta.dirname, '..');
const { values: options } = parseArgs({
  options: { rounds: { type: 'string', default: '10' }, limit: { type: 'string', default: '100' }, profile: { type: 'boolean' }, shots: { type: 'string' }, fresh: { type: 'boolean' }, parts: { type: 'boolean' }, gpu: { type: 'boolean' } },
});
const workDir = mkdtempSync(path.join(os.tmpdir(), 'desk-open-'));
const projectDir = path.join(workDir, 'lantern-game');
mkdirSync(projectDir);
spawnSync('git', ['init', '-q', '-b', 'main'], { cwd: projectDir });
const env = { ...process.env, LOCALAPPDATA: path.join(workDir, 'localappdata') };
mkdirSync(env.LOCALAPPDATA);
delete env.ELECTRON_RENDERER_URL;
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

let profileDir = path.join(workDir, 'profile');
async function start() {
  const app = await _electron.launch({ executablePath: createRequire(import.meta.url)('electron'), args: [root, `--profile=${profileDir}`], env });
  const page = await app.firstWindow();
  await page.locator('[data-testid="connection"][data-state="live"][data-ready="true"]').waitFor({ timeout: 20_000 });
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setBounds({ x: 20, y: 10, width: 1400, height: 1000 }));
  return { app, page };
}

// A project with four members, one to every desk of the room.
async function prepare() {
  const { app, page } = await start();
  const access = await page.evaluate(() => window.ludynShell.getApiAccess());
  const api = async (method, route, body) => {
    const response = await fetch(access.baseUrl + route, { method, headers: { Authorization: `Bearer ${access.token}`, 'Content-Type': 'application/json' }, body: body && JSON.stringify(body) });
    if (!response.ok) throw new Error(`${route}: ${response.status} ${await response.text()}`);
    return response.json();
  };
  await app.evaluate(({ dialog }, chosen) => void (dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [chosen] })), projectDir);
  await page.locator('[data-testid="splash"]').waitFor({ state: 'detached', timeout: 10_000 });
  await page.locator('[data-testid="add-project"]').click();
  let project;
  for (let i = 0; i < 50 && !project; i++, await sleep(200)) project = (await api('GET', '/projects')).items[0];
  for (const name of ['紙鳶', '燈籠', '風箏', '竹筏']) await api('POST', `/projects/${project.id}/members`, { roleId: 'engineer', cli: 'claude-code', name, start: false });
  await app.close();
}
if (!options.fresh) await prepare();

const longest = [];
for (let round = 1; round <= Number(options.rounds); round++) {
  if (options.fresh) {
    profileDir = path.join(workDir, `profile-${round}`);
    await prepare();
  }
  const { app, page } = await start();
  if (options.parts) {
    await page.addInitScript(watchCalls);
    await page.reload();
    await page.locator('[data-testid="connection"][data-state="live"][data-ready="true"]').waitFor({ timeout: 20_000 });
  }
  await sleep(3000); // what starting LUDYN itself does is over
  const cdp = options.profile && round === Number(options.rounds) ? await page.context().newCDPSession(page) : null;
  if (cdp) {
    await cdp.send('Profiler.enable');
    await cdp.send('Profiler.setSamplingInterval', { interval: 500 });
    await cdp.send('Profiler.start');
  }
  await page.evaluate(() => {
    window.busy = [];
    // How long the picture on screen stood still: the graphics card can hold a frame up with the page itself free.
    window.still = 0;
    let before = performance.now();
    const tick = (now) => ((window.still = Math.max(window.still, window.pressed ? now - before : 0)), (before = now), requestAnimationFrame(tick));
    requestAnimationFrame(tick);
    new PerformanceObserver((list) => list.getEntries().forEach((one) => window.busy.push([Math.round(one.startTime), Math.round(one.duration)]))).observe({ type: 'longtask' });
    addEventListener('keydown', () => (window.pressed = performance.now()), { capture: true, once: true });
  });
  // Over the debugging protocol, which gives JSON (Electron's own contentTracing writes another format).
  const tracing = options.gpu ? await page.context().newCDPSession(page) : null;
  const traced = [];
  if (tracing) {
    tracing.on('Tracing.dataCollected', ({ value }) => traced.push(...value));
    await tracing.send('Tracing.start', { transferMode: 'ReportEvents', traceConfig: { includedCategories: ['gpu', 'gpu.angle', 'viz', 'toplevel', 'disabled-by-default-gpu.service', 'disabled-by-default-gpu.decoder'] } });
  }
  await page.keyboard.press('F8');
  await page.locator('[data-testid="desk-glass"][data-ready="true"]').waitFor({ timeout: 30_000 });
  const ready = await page.evaluate(() => Math.round(performance.now() - window.pressed));
  await sleep(2000); // the fade, and whatever is still drawn for the first time
  const busy = await page.evaluate(() => window.busy.map(([at, took]) => [at - Math.round(window.pressed), took]));
  const still = await page.evaluate(() => Math.round(window.still));
  if (tracing) {
    const complete = new Promise((resolve) => tracing.once('Tracing.tracingComplete', resolve));
    await tracing.send('Tracing.end');
    await complete;
    graphics(traced);
  }
  if (options.parts) console.log(`  parts: ${await page.evaluate(() => window.partsSaid())}`);
  if (cdp) {
    const { profile } = await cdp.send('Profiler.stop');
    report(profile);
  }
  if (options.shots && round === 1) await page.screenshot({ path: path.join(options.shots, 'desk-first-open.png') });
  longest.push(Math.max(0, ...busy.map(([, took]) => took)));
  console.log(`round ${round}: longest ${longest.at(-1)} ms, the longest wait for a frame ${still} ms, the room there after ${ready} ms; over 50 ms: ${busy.map(([at, took]) => `${took} at ${at}`).join(', ') || 'none'}`);
  await app.close();
}
const over = longest.filter((one) => one > Number(options.limit)).length;
console.log(`${over === 0 ? 'ok' : 'FAILED'}: ${longest.join(' ')} ms; limit ${options.limit} ms`);
process.exitCode = over === 0 ? 0 : 1;

/** In the page, before anything else: times every call to the graphics card and to a 2D canvas' pixels. */
function watchCalls() {
  const KINDS = {
    shaders: ['compileShader', 'linkProgram', 'getProgramParameter', 'getShaderParameter', 'getProgramInfoLog', 'getShaderInfoLog', 'getActiveUniform', 'getActiveAttrib', 'getUniformLocation', 'useProgram'],
    sending: ['texImage2D', 'texSubImage2D', 'texStorage2D', 'generateMipmap', 'bufferData', 'bufferSubData'],
    drawing: ['drawElements', 'drawArrays', 'drawElementsInstanced', 'drawArraysInstanced', 'clear'],
    reading: ['readPixels'],
  };
  const sum = {};
  const links = [];
  const time = (proto, names, kind) => {
    for (const name of names) {
      const was = proto[name];
      if (!was) continue;
      proto[name] = function (...given) {
        const from = performance.now();
        try {
          return was.apply(this, given);
        } finally {
          const took = performance.now() - from;
          const one = (sum[kind] ??= { ms: 0, most: 0, calls: 0 });
          one.ms += took;
          one.most = Math.max(one.most, took);
          one.calls++;
          if (name === 'linkProgram') links.push([performance.now(), this.canvas]);
        }
      };
    }
  };
  for (const [kind, names] of Object.entries(KINDS)) time(WebGL2RenderingContext.prototype, names, kind);
  time(CanvasRenderingContext2D.prototype, ['getImageData', 'putImageData', 'drawImage'], 'reading');
  time(HTMLCanvasElement.prototype, ['toDataURL'], 'reading');
  // A picture on the screen itself (no frame buffer bound): from then on no shader should still have to be made.
  const bind = WebGL2RenderingContext.prototype.bindFramebuffer;
  const draw = WebGL2RenderingContext.prototype.drawElements;
  WebGL2RenderingContext.prototype.bindFramebuffer = function (target, buffer) {
    this.onScreen = buffer === null;
    return bind.call(this, target, buffer);
  };
  WebGL2RenderingContext.prototype.drawElements = function (...given) {
    if (this.onScreen !== false) this.canvas.firstShown ??= performance.now();
    return draw.apply(this, given);
  };
  window.partsSaid = () =>
    Object.entries(sum).map(([kind, one]) => `${kind} ${Math.round(one.ms)} ms (longest call ${Math.round(one.most)}, ${one.calls} calls)`).join('; ') +
    `; programs ${links.length}, made after that canvas was first drawn ${links.filter(([at, canvas]) => canvas.firstShown && at > canvas.firstShown).length}` +
    `; KHR_parallel_shader_compile ${document.createElement('canvas').getContext('webgl2')?.getExtension('KHR_parallel_shader_compile') ? 'there' : 'MISSING'}`;
}

/** The longest pieces of work on the graphics process' threads, and what was inside each, longest first. */
function graphics(traceEvents) {
  const named = (what) => new Map(traceEvents.filter((one) => one.name === what).map((one) => [what === 'process_name' ? one.pid : `${one.pid}/${one.tid}`, one.args.name]));
  const processes = named('process_name');
  const threads = named('thread_name');
  const done = [];
  const open = new Map();
  for (const one of traceEvents.filter((event) => /gpu/i.test(processes.get(event.pid) ?? '')).sort((a, b) => a.ts - b.ts)) {
    const thread = `${one.pid}/${one.tid}`;
    if (one.ph === 'X') done.push({ thread, name: one.name, from: one.ts, to: one.ts + one.dur });
    else if (one.ph === 'B') open.set(thread, [...(open.get(thread) ?? []), { thread, name: one.name, from: one.ts }]);
    else if (one.ph === 'E') {
      const last = open.get(thread)?.pop();
      if (last) done.push({ ...last, to: one.ts });
    }
  }
  const start = Math.min(...done.map((one) => one.from));
  const ms = (one) => Math.round((one.to - one.from) / 1000);
  // Pieces that are not inside another piece on the same thread.
  const outer = [];
  const until = new Map();
  for (const one of done.toSorted((a, b) => a.from - b.from || b.to - a.to)) {
    if (one.from < (until.get(one.thread) ?? 0)) continue;
    until.set(one.thread, one.to);
    outer.push(one);
  }
  for (const piece of outer.filter((one) => ms(one) >= 30).sort((a, b) => ms(b) - ms(a)).slice(0, 6)) {
    const inside = new Map();
    for (const one of done) if (one.thread === piece.thread && one !== piece && one.from >= piece.from && one.to <= piece.to) inside.set(one.name, [(inside.get(one.name)?.[0] ?? 0) + (one.to - one.from) / 1000, (inside.get(one.name)?.[1] ?? 0) + 1]);
    const top = [...inside].sort((a, b) => b[1][0] - a[1][0]).slice(0, 10).map(([name, [took, times]]) => `${name} ${Math.round(took)} ms ×${times}`);
    console.log(`  graphics: ${ms(piece)} ms at ${Math.round((piece.from - start) / 1000)} on ${threads.get(piece.thread) ?? piece.thread}: ${piece.name}; inside: ${top.join(' | ') || '(nothing named)'}`);
  }
}

/** Self time by function, and the stretches of work one after another with what they were mostly. */
function report({ nodes, samples, timeDeltas }) {
  const by = new Map(nodes.map((one) => [one.id, one]));
  for (const one of nodes) for (const child of one.children ?? []) by.get(child).parent = one;
  const name = (one) => `${one.callFrame.functionName || '(anonymous)'}:${one.callFrame.lineNumber + 1}`;
  const idle = (one) => ['(idle)', '(program)'].includes(one.callFrame.functionName);
  const self = new Map();
  samples.forEach((id, i) => {
    const one = by.get(id);
    if (!idle(one)) self.set(name(one), (self.get(name(one)) ?? 0) + timeDeltas[i] / 1000);
  });
  const top = (map, n) => [...map].sort((a, b) => b[1] - a[1]).slice(0, n).map(([k, ms]) => `${Math.round(ms)} ${k}`).join(' | ');
  console.log('self time, ms:', top(self, 30));
  let now = 0;
  let run = null;
  const end = () => {
    if (run && now - run.at > 30) console.log(`  busy ${Math.round(now - run.at)} ms at ${Math.round(run.at)}:`, top(run.in, 12));
    run = null;
  };
  samples.forEach((id, i) => {
    const one = by.get(id);
    const ms = timeDeltas[i] / 1000;
    if (one.callFrame.functionName === '(idle)') end();
    else {
      run ??= { at: now, in: new Map() };
      const seen = new Set();
      for (let up = one; up; up = up.parent) {
        if (seen.has(name(up))) continue;
        seen.add(name(up));
        run.in.set(name(up), (run.in.get(name(up)) ?? 0) + ms);
      }
    }
    now += ms;
  });
  end();
}
