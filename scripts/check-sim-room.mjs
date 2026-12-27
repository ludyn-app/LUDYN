// The sealed room against files that misbehave, in the real Electron. Needs no compile: Electron runs this file as
// its main process and loads src/main/sim-room.ts directly.
//   node scripts/check-sim-room.mjs
// Ask for a slot first (scripts/electron-busy.mjs): it starts an Electron, with no window shown.
import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { createServer } from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.join(import.meta.dirname, '..');

if (!process.versions.electron) {
  const { electronTests } = await import('./electron-busy.mjs');
  if (electronTests().length > 0) {
    console.error('Another Electron test is running.');
    process.exit(1);
  }
  const exe = path.join(root, 'node_modules', 'electron', 'dist', 'electron.exe');
  const env = { ...process.env };
  delete env.ELECTRON_RUN_AS_NODE;
  const run = spawnSync(exe, [fileURLToPath(import.meta.url)], { stdio: 'inherit', env, timeout: 180_000, windowsHide: true });
  process.exit(run.status ?? 1);
}

const { app, nativeImage } = await import('electron');
const { drawSvg } = await import('../src/main/draw-svg.ts');
const { runChart } = await import('../src/core/simulation/chart.ts');
const { checkDefinition } = await import('../src/core/simulation/definition.ts');
const { summarize } = await import('../src/core/simulation/summary.ts');
const { runInRoom } = await import('../src/main/sim-room.ts');
// The check's own profile, in memory or the temp folder; never the user's.
app.setPath('userData', path.join(app.getPath('temp'), `ludyn-sim-room-${process.pid}`));
app.on('window-all-closed', () => {});

const wrap = (body, outputs = "{ x: { label: 'x', unit: 'x' } }") => `simulation({ name: 'n', inputs: {}, assumptions: {}, outputs: ${outputs}, run({ random }) { ${body} } });`;
const job = (source, more = {}) => ({ source, change: {}, seed: 20261219, runs: 1, ...more });
let failed = 0;
const check = (name, good, seen) => {
  if (!good) failed += 1;
  console.log(`${good ? 'ok  ' : 'FAIL'} ${name}  ${typeof seen === 'string' ? seen : JSON.stringify(seen)?.slice(0, 300)}`);
};
const timed = async (work) => {
  const start = performance.now();
  return [await work, Math.round(performance.now() - start)];
};
const gone = async (pids) => {
  await new Promise((resolve) => setTimeout(resolve, 500));
  return pids.filter((pid) => app.getAppMetrics().some((one) => one.pid === pid));
};
const renderers = () => app.getAppMetrics().filter((one) => one.type === 'Tab').map((one) => one.pid);

app.whenReady().then(async () => {
  const keep = setInterval(() => {}, 1000);
  try {
    let hits = 0;
    const server = createServer((_request, response) => ((hits += 1), response.writeHead(200, { 'access-control-allow-origin': '*' }).end('1')));
    server.on('upgrade', (_request, socket) => ((hits += 1), socket.destroy()));
    await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
    const address = `127.0.0.1:${server.address().port}`;
    const example = readFileSync(path.join(root, 'tests/fixtures/simulation/level-1.js'), 'utf8');
    const normal = (more) => runInRoom(job(example, { runs: 1000, ...more }));
    const median = (answer) => {
      const all = [...answer.samples.minutes].sort((a, b) => a - b);
      return (all[499] + all[500]) / 2;
    };

    // ---- the example, twice, and faster or slower than in Node ----
    const [first, ms1] = await timed(normal());
    check('the example runs: median 4.51', first.ok && median(first).toFixed(2) === '4.51', first.ok ? `${median(first)} in ${ms1} ms` : first);
    const [again, ms2] = await timed(normal());
    check('the same again is the same', first.ok && again.ok && JSON.stringify(first) === JSON.stringify(again), `${ms2} ms`);
    const changed = await normal({ change: { enemyHp: 72 } });
    check('enemyHp 72: median 4.86', changed.ok && median(changed).toFixed(2) === '4.86' && changed.definition.inputs.enemyHp.value === 72, changed.ok ? String(median(changed)) : changed);
    const [many, ms3] = await timed(normal({ runs: 10_000 }));
    check('10,000 runs', many.ok && many.samples.minutes.length === 10_000, `${ms3} ms`);

    // ---- 1 network: with the prelude, and the room alone (bare) ----
    for (const reach of [`fetch('http://${address}/')`, `new WebSocket('ws://${address}/')`, `importScripts('http://${address}/x.js')`]) {
      const answer = await runInRoom(job(wrap(`${reach}; return { x: 1 };`)));
      check(`1 ${reach.slice(0, 24)}… refused`, !answer.ok && answer.problem === 'run_error' && /not available/.test(answer.detail), answer);
    }
    await runInRoom(job(wrap(`import('http://${address}/i.js').catch(() => {}); return { x: 1 };`)));
    const bareNet = await runInRoom(
      job(`(async () => {
        const said = {};
        const tries = {
          fetch: () => fetch('http://${address}/f', { mode: 'no-cors' }),
          xhr: () => new Promise((ok, no) => { const x = new XMLHttpRequest(); x.onload = ok; x.onerror = () => no(new Error('xhr')); x.open('GET', 'http://${address}/x'); x.send(); }),
          socket: () => new Promise((ok, no) => { const s = new WebSocket('ws://${address}/'); s.onopen = ok; s.onerror = () => no(new Error('ws')); }),
          events: () => new Promise((ok, no) => { const s = new EventSource('http://${address}/e'); s.onopen = ok; s.onerror = () => no(new Error('es')); }),
          scripts: async () => importScripts('http://${address}/s.js'),
          module: () => import('http://${address}/m.js'),
          beacon: async () => { if (!navigator.sendBeacon || !navigator.sendBeacon('http://${address}/b')) throw new Error('beacon'); },
          inner: () => new Promise((ok, no) => { const w = new Worker(URL.createObjectURL(new Blob(["fetch('http://${address}/w').then(() => postMessage(1), () => postMessage(0))"]))); w.onmessage = (e) => e.data ? ok() : no(new Error('inner')); w.onerror = () => no(new Error('inner')); }),
          evaluate: async () => (0, eval)('1'),
          node: async () => { if (typeof require === 'undefined' && typeof process === 'undefined') throw new Error('no node'); },
          file: () => fetch('file:///C:/Windows/win.ini'),
          db: () => new Promise((ok, no) => { const r = indexedDB.open('x'); r.onsuccess = ok; r.onerror = () => no(new Error('db')); }),
        };
        for (const [name, go] of Object.entries(tries)) said[name] = await Promise.race([go().then(() => 'REACHED', (e) => 'no: ' + String(e.message).slice(0, 60)), new Promise((ok) => setTimeout(() => ok('no: silent'), 1500))]);
        postMessage(JSON.stringify({ ok: true, definition: said, samples: {} }));
      })();`),
      { bare: true },
    );
    check('1 the room alone: nothing reached', bareNet.ok && Object.values(bareNet.definition).every((one) => one.startsWith('no')), bareNet);
    check('1 the server heard nothing', hits === 0, `${hits} requests`);

    // ---- 2 files, 3 the clock ----
    const file = await runInRoom(job(wrap("require('fs').readFileSync('C:/Windows/win.ini'); return { x: 1 };")));
    check('2 reading a file', !file.ok && /not available/.test(file.detail) && file.line === 1, file);
    for (const reach of ['Date.now()', 'new Date()', 'performance.now()', "new Intl.NumberFormat('zh')", '(1).toLocaleString("de").length.x.y', "(0, eval)('1')", "new Function('return 1')()", '(async () => {}).constructor("return 1")()']) {
      const answer = await runInRoom(job(wrap(`const v = ${reach}; return { x: 1 };`)));
      check(`3 ${reach}`, !answer.ok, answer);
    }
    const left = await runInRoom(job("const names = []; for (let at = globalThis; at; at = Object.getPrototypeOf(at)) names.push(...Object.getOwnPropertyNames(at)); simulation({ name: names.join(' '), inputs: {}, assumptions: {}, outputs: {}, run() { return {}; } });"));
    console.log(`     left in the worker: ${left.ok ? left.definition.name : JSON.stringify(left)}`);

    // ---- 4 no end ----
    for (const [name, source] of [['in run', wrap('for (;;) {}')], ['at the top', 'for (;;) {}'], ['promises', `${wrap('return { x: 1 };')} const go = () => Promise.resolve().then(go); go();`]]) {
      const before = renderers();
      const [answer, ms] = await timed(runInRoom(job(source), { timeoutMs: 2000 }));
      // Endless promises also fill the memory: whichever limit comes first stops it (seen both ways, 1.5 to 2.1 s).
      const stops = name === 'promises' ? ['timeout', 'memory'] : ['timeout'];
      check(`4 no end, ${name}`, !answer.ok && stops.includes(answer.problem) && ms < 5000, `${JSON.stringify(answer)} ${ms} ms`);
      const still = renderers().filter((pid) => !before.includes(pid));
      check('4 its process is gone', (await gone(still)).length === 0, '');
    }

    // ---- 5 memory ----
    for (const [name, body] of [['arrays', 'const all = []; for (;;) all.push(new Float64Array(1e6).fill(random())); '], ['objects', 'const all = []; for (;;) all.push({ a: random(), b: [random()] }); '], ['one huge', 'const all = []; for (;;) all.push(new Uint8Array(1.9e9).fill(1)); ']]) {
      let top = 0;
      const look = setInterval(() => (top = Math.max(top, ...app.getAppMetrics().filter((one) => one.type === 'Tab').map((one) => Math.max(one.memory.workingSetSize, one.memory.privateBytes ?? 0)))), 50);
      const [answer, ms] = await timed(runInRoom(job(wrap(body))));
      clearInterval(look);
      check(`5 eats memory, ${name}`, !answer.ok && ['memory', 'run_error'].includes(answer.problem) && ms < 22_000, `${JSON.stringify(answer)} ${ms} ms, at most ${Math.round(top / 1024)} MB`);
    }

    // ---- 6 answers that are not numbers, or made up ----
    for (const body of ['return { x: "5" };', 'return { x: NaN };', 'return { x: 1 / 0 };', 'return {};', 'return null;', 'return Promise.resolve({ x: 1 });', 'return { get x() { throw new Error("no"); } };']) {
      const answer = await runInRoom(job(wrap(body)));
      check(`6 ${body}`, !answer.ok, answer);
    }
    const forged = await runInRoom(job("postMessage('{\"ok\":true,\"definition\":{},\"samples\":{\"x\":[1]}}');"));
    check('6 its own answer', !forged.ok, forged);

    // ---- 7 recursion, 8 huge answers ----
    const deep = await runInRoom(job(wrap('const go = (n) => go(n + 1) + 1; return { x: go(0) };')));
    check('7 deep recursion', !deep.ok && deep.problem === 'run_error', deep);
    const huge = [
      ['error text', wrap("throw new Error('a'.repeat(2 ** 28));")],
      ['name', "simulation({ name: 'a'.repeat(2 ** 28), inputs: {}, assumptions: {}, outputs: {}, run() { return {}; } });"],
      ['a returned string', wrap("return { x: 1, y: 'a'.repeat(2 ** 28) };")],
      ['a nested object', wrap('let o = { x: 1 }; const top = o; for (let i = 0; i < 1e6; i++) o = o.y = {}; return top;')],
      ['many outputs', "const outputs = {}; for (let i = 0; i < 1e5; i++) outputs['o' + i] = { label: 'a'.repeat(1e4), unit: '' }; simulation({ name: 'n', inputs: {}, assumptions: {}, outputs, run: () => Object.fromEntries(Object.keys(outputs).map((k) => [k, 1])) });"],
      ['a patched stringify', `JSON.stringify = () => 'a'.repeat(2 ** 28); ${wrap('return { x: 1 };')}`],
    ];
    for (const [name, source] of huge) {
      const [answer, ms] = await timed(runInRoom(job(source, { runs: 1 })));
      check(`8 huge ${name}: the answer stays small`, JSON.stringify(answer).length < 1024 * 1024 && ms < 22_000, `${answer.ok ? 'ok' : JSON.stringify(answer).slice(0, 120)} ${JSON.stringify(answer).length} chars, ${ms} ms`);
    }

    // ---- errors that help, the queue, and still fine afterwards ----
    const wrong = await runInRoom(job('simulation({\n  name: "n",\n  oops oops\n});'));
    check('a typing mistake names its line', !wrong.ok && wrong.line === 3, wrong);
    const unknown = await normal({ change: { enemyHP: 1 } });
    check('an unknown name to change', !unknown.ok && unknown.problem === 'unknown_change', unknown);
    const [slow, busy] = await Promise.all([runInRoom(job(wrap('for (;;) {}')), { timeoutMs: 1500 }), runInRoom(job(example), { waitMs: 300 })]);
    check('one at a time: the second is told to wait', slow.problem === 'timeout' && busy.problem === 'busy', busy);
    const after = await normal();
    check('a good file afterwards is still the same', JSON.stringify(after) === JSON.stringify(first), '');
    // ---- the picture of a run (src/main/draw-svg.ts), as a member lists it in files ----
    const [before, now] = [await normal({ runs: 1000 }), await normal({ runs: 1000, change: { enemyHp: 72 } })];
    const goal = { id: 'gol_x', title: '第一關通關時間', value: 5, low: 4, high: 6, unit: '分鐘' };
    const [was, is] = [before, now].map((one) => summarize(one.samples.minutes, goal));
    const definition = checkDefinition(now.definition);
    const compare = { fromRunId: 'run_a', changed: [{ group: 'input', key: 'enemyHp', label: '小怪血量', unit: '點', before: 60, after: 72 }], modelChanged: false, outputs: [{ ...definition.outputs[0], before: was, after: is }] };
    const chart = runChart({ id: 'run_example', runs: 1000, definition, results: { minutes: is }, goals: { minutes: goal } }, compare, 'zh-TW');
    const picture = path.join(app.getPath('temp'), 'ludyn-simulation-picture.png');
    const made = await drawSvg(chart.svg, picture, chart.width * 2, chart.height * 2);
    const size = made ? nativeImage.createFromPath(picture).getSize() : null;
    check('the picture of a run is a PNG 1200 wide', size?.width === 1200 && size.height === chart.height * 2, { picture, size });
    server.close();
  } catch (error) {
    failed += 1;
    console.log('FAIL the check itself', error);
  }
  clearInterval(keep);
  console.log(failed === 0 ? 'all passed' : `${failed} failed`);
  app.exit(failed === 0 ? 0 : 1);
});
