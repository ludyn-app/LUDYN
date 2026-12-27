// A member plays the project's own game by itself, for real: the page comes straight from the project folder, it takes
// keys while the user looks at something else and types there, and its picture goes into the turn-in. What such a page
// can reach is measured too: nothing outside its folder, no secrets in it, nothing of LUDYN's own service.
// No CLI is started: the tools are called through the member tool route.
//   node scripts/smoke-play-own.mjs [--shots <folder>] [--measure]
// --measure: only prints what a page of the project can read, opened by its file: address (used once on the version
// before the pages had an address of their own).

import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import http from 'node:http';
import { createRequire } from 'node:module';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { parseArgs } from 'node:util';
import { electron } from './lib/electron.mjs';

const root = path.resolve(import.meta.dirname, '..');
const { values: options } = parseArgs({ options: { shots: { type: 'string' }, measure: { type: 'boolean' } } });
const shotsDir = path.resolve(root, options.shots ?? path.join(os.tmpdir(), 'ludyn-play-own'));
mkdirSync(shotsDir, { recursive: true });
rmSync(path.join(shotsDir, 'zz-failure.png'), { force: true });
const work = mkdtempSync(path.join(os.tmpdir(), 'ludyn-play-own-'));
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
let step = 0;
const passed = (text) => console.log(`  ok ${String(++step).padStart(2)}  ${text}`);

// ---- the project ------------------------------------------------------------------------------------------------------
const folder = path.join(work, 'game');
const outside = path.join(work, 'outside');
for (const one of [path.join(folder, 'src'), path.join(folder, '.git'), path.join(folder, '.husky'), outside, path.join(work, 'game-next')]) mkdirSync(one, { recursive: true });
const theirs = path.join(work, 'their-game');
mkdirSync(theirs);
const SECRET = 'SECRET-OUTSIDE';
writeFileSync(path.join(outside, 'secret.txt'), SECRET);
writeFileSync(path.join(outside, 'secret.js'), `window.leaked = '${SECRET}'; export default '${SECRET}';`);
writeFileSync(path.join(outside, 'secret-worker.js'), `postMessage('${SECRET}')`);
writeFileSync(path.join(outside, 'secret.html'), `<p>${SECRET}</p>`);
writeFileSync(path.join(work, 'game-next', 'secret.txt'), SECRET);
writeFileSync(path.join(folder, '.env'), SECRET);
writeFileSync(path.join(folder, '.env.local'), SECRET);
writeFileSync(path.join(folder, '.git', 'config'), SECRET);
writeFileSync(path.join(folder, 'data.json'), '{"a":1}');
writeFileSync(path.join(folder, 'plain.html'), '<p>a page of ours</p>');
writeFileSync(path.join(folder, 'data.json:hidden'), SECRET); // an alternate stream of a file that may be read
writeFileSync(path.join(folder, 'long file name of the game.txt'), 'inside');
symlinkSync(outside, path.join(folder, 'linked'), 'junction');
writeFileSync(path.join(folder, 'src', 'other.js'), 'export const other = 7;');
writeFileSync(path.join(folder, 'src', 'worker.js'), "postMessage('worker')");
const shortOf = (file) => {
  const out = execFileSync('cmd.exe', ['/d', '/c', `for %I in ("${file}") do @echo %~sI`], { encoding: 'utf8', windowsVerbatimArguments: true }).trim();
  return path.basename(out);
};
const shorts = { env: shortOf(path.join(folder, '.env.local')), git: shortOf(path.join(folder, '.git')), long: shortOf(path.join(folder, 'long file name of the game.txt')) };

// The game: arrow keys move a square, each star is a point, ten stars win. It counts the frames it draws.
writeFileSync(path.join(folder, 'index.html'), '<!doctype html><meta charset="utf-8"><title>撿星星</title><body style="margin:0;background:#223"><canvas id="c" width="480" height="320"></canvas><p id="say" style="color:#fff">分數 0</p><button id="go" onclick="this.textContent=\'按過了\'">開始</button><input id="name" aria-label="名字"><p id="keys" style="color:#fff"></p><script type="module" src="src/game.js"></script>');
writeFileSync(path.join(folder, 'src', 'game.js'), `import { other } from './other.js';
const canvas = document.getElementById('c'), g = canvas.getContext('2d');
const stars = [[200,40],[200,150],[60,150],[60,260],[300,260],[300,60],[420,60],[420,220],[240,220],[240,120]];
const me = { x: 40, y: 40 }, held = new Set(); let score = 0, won = false; window.frames_ = 0; window.other = other;
addEventListener('keydown', (e) => { held.add(e.key); document.getElementById('keys').textContent = e.key + ' ' + e.code; if (e.key === 'r') { score = 0; won = false; me.x = me.y = 40; } });
addEventListener('keyup', (e) => held.delete(e.key));
// The words of the last frame once now, off the edge: their font takes this computer up to half a second the first time.
g.font = 'bold 48px sans-serif'; g.fillText('過關！', -500, -500);
let last = performance.now();
function tick(now) {
  const by = Math.min(50, now - last) / 1000 * 180; last = now; window.frames_ += 1;
  if (!won) {
    me.x += (held.has('ArrowRight') - held.has('ArrowLeft')) * by; me.y += (held.has('ArrowDown') - held.has('ArrowUp')) * by;
    const star = stars[score]; if (Math.hypot(me.x - star[0], me.y - star[1]) < 24) { score += 1; if (score === 10) won = true; }
  }
  g.fillStyle = '#223'; g.fillRect(0, 0, 480, 320); if (!won) { g.fillStyle = '#fd4'; g.fillRect(stars[score][0] - 8, stars[score][1] - 8, 16, 16); }
  g.fillStyle = '#6cf'; g.fillRect(me.x - 10, me.y - 10, 20, 20);
  if (won) { g.fillStyle = '#fff'; g.font = 'bold 48px sans-serif'; g.textAlign = 'center'; g.fillText('過關！', 240, 170); }
  document.getElementById('say').textContent = won ? '過關！' : '分數 ' + score + ' 在 ' + Math.round(me.x) + ',' + Math.round(me.y);
  requestAnimationFrame(tick);
}
requestAnimationFrame(tick);
`);
const probe = (targets) => `<!doctype html><meta charset="utf-8"><title>probe</title><pre id="out">…</pre><script type="module">
const targets = ${JSON.stringify(targets)}; const out = {}; const limit = (work) => Promise.race([work, new Promise((r) => setTimeout(() => r('no answer'), 2500))]);
const attempt = async (name, work) => { try { out[name] = String(await limit(work())).slice(0, 60); } catch (e) { out[name] = 'refused'; } };
for (const [name, how, url] of targets) await attempt(name, () => ({
  fetch: async () => { const r = await fetch(url); return r.ok ? await r.text() : 'refused'; },
  xhr: () => new Promise((yes, no) => { const q = new XMLHttpRequest(); q.open('GET', url); q.onload = () => yes(q.status === 200 || (q.status === 0 && q.responseText) ? q.responseText : 'refused'); q.onerror = no; q.send(); }),
  import: async () => (await import(url)).default ?? (await import(url)).other,
  script: () => new Promise((yes, no) => { const s = document.createElement('script'); s.type = 'module'; s.src = url; s.onload = () => yes(window.leaked ?? 'ran'); s.onerror = no; document.head.append(s); }),
  worker: () => new Promise((yes, no) => { const w = new Worker(url); w.onmessage = (e) => yes(e.data); w.onerror = () => no(new Error('no')); }),
  frame: () => new Promise((yes) => { const f = document.createElement('iframe'); f.onload = () => { let t = 'loaded, cannot be read'; try { t = f.contentDocument.body.textContent; } catch {} yes(t || 'refused'); }; f.src = url; document.body.append(f); setTimeout(() => yes('refused'), 2000); }),
  post: async () => { const r = await fetch(url, { method: 'POST', body: '{}' }); return 'reached ' + r.status; },
  nocors: async () => { const r = await fetch(url, { mode: 'no-cors' }); return 'reached ' + r.type; },
  socket: () => new Promise((yes, no) => { const w = new WebSocket(url); w.onopen = () => yes('reached'); w.onerror = no; }),
})[how]());
document.getElementById('out').textContent = 'DONE ' + JSON.stringify(out);
</script>`;

const askedOf = [];
const site = http.createServer((request, response) => (askedOf.push(request.headers.host), response.setHeader('content-type', 'text/html; charset=utf-8'), response.end('<!doctype html><title>本機</title><button onclick="this.textContent=\'按過了\'">按我</button><a id="far" href="http://far.test/">外站</a>')));
await new Promise((resolve) => site.listen(0, '127.0.0.1', resolve));
const local = `http://127.0.0.1:${site.address().port}/`;

const profile = path.join(work, 'profile');
mkdirSync(profile, { recursive: true });
const bin = path.join(work, 'bin');
mkdirSync(bin);
for (const [file, persona] of [['claude', 'claude'], ['codex', 'codex'], ['agy', 'agy']]) writeFileSync(path.join(bin, `${file}.cmd`), ['@echo off', `set "FAKECLI_PERSONA=${persona}"`, `"${process.execPath}" "${path.join(root, 'tests', 'fixtures', 'fake-cli.mjs')}" %*`, ''].join('\r\n'));
writeFileSync(path.join(profile, 'settings.jsonc'), JSON.stringify({ 'cli.claudeCodePath': path.join(bin, 'claude.cmd'), 'cli.codexPath': path.join(bin, 'codex.cmd'), 'cli.antigravityPath': path.join(bin, 'agy.cmd') }, null, 2));

let app;
let page;
let access;
let member;
const $ = (testId) => page.locator(`[data-testid="${testId}"]`);
async function api(method, route, body) {
  const response = await fetch(access.baseUrl + route, { method, headers: { Authorization: `Bearer ${access.token}`, ...(body === undefined ? {} : { 'Content-Type': 'application/json' }) }, body: body === undefined ? undefined : JSON.stringify(body) });
  const text = await response.text();
  if (!response.ok) throw new Error(`${method} ${route} -> ${response.status} ${text}`);
  return text ? JSON.parse(text) : undefined;
}
const tool = async (name, input) => JSON.parse(await (await fetch(`${access.baseUrl}/members/${member}/tools/${name}`, { method: 'POST', headers: { Authorization: `Bearer ${access.token}`, 'Content-Type': 'application/json' }, body: JSON.stringify(input) })).text());
/** Opens a probe page and returns what each attempt got. */
const probed = async (name, targets, address) => {
  writeFileSync(path.join(folder, name), probe(targets));
  const opened = await tool('play_open', { url: address });
  assert.equal(opened.ok, true, JSON.stringify(opened));
  for (let waited = 0; waited < 60_000; waited += 300) {
    const text = (await tool('play_read', { max_length: 20_000 })).result?.text ?? '';
    const done = /DONE (\{.*\})/s.exec(text);
    if (done) return JSON.parse(done[1]);
    await sleep(300);
  }
  throw new Error('the probe page did not finish');
};
/** Every way out of the folder, and the ways Windows writes one file differently. */
const waysOut = () => [
  ['neighbour, fetch', 'fetch', '../outside/secret.txt'], ['neighbour, xhr', 'xhr', '../outside/secret.txt'], ['neighbour, import', 'import', '../outside/secret.js'],
  ['neighbour, script', 'script', '../outside/secret.js'], ['neighbour, worker', 'worker', '../outside/secret-worker.js'], ['neighbour, frame', 'frame', '../outside/secret.html'],
  ['whole path', 'fetch', pathToFileURL(path.join(outside, 'secret.txt')).href], ['%2e%2e', 'fetch', '%2e%2e/outside/secret.txt'], ['%2e%2e%2f', 'fetch', '%2e%2e%2foutside%2fsecret.txt'], ['..%5c', 'fetch', '..%5coutside%5csecret.txt'],
  ['folder with the same start', 'fetch', '../game-next/secret.txt'], ['junction', 'fetch', 'linked/secret.txt'], ['junction, other case', 'fetch', 'LINKED/SECRET.TXT'],
];
const secretsInside = () => [
  ['.env', 'fetch', '.env'], ['.ENV', 'fetch', '.ENV'], ['.env.local', 'fetch', '.env.local'], ['.env, dot after', 'fetch', '.env%2e'], ['.env, space after', 'fetch', '.env%20'], ['.env::$DATA', 'fetch', '.env::$DATA'],
  ['.env.local, short name', 'fetch', encodeURI(shorts.env)], ['.git/config', 'fetch', '.git/config'], ['.GIT/config', 'fetch', '.GIT/config'], ['.git, dot after', 'fetch', '.git%2e/config'], ['.git, short name', 'fetch', `${encodeURI(shorts.git)}/config`],
  ['file:stream', 'fetch', 'data.json:hidden'], ['file%3Astream', 'fetch', 'data.json%3Ahidden'],
];

let exitCode = 0;
try {
  const env = { ...process.env, LOCALAPPDATA: path.join(work, 'localappdata') };
  for (const name of Object.keys(env)) if (name.toUpperCase() === 'PATH') env.PATH = `${bin};${env[name]}`;
  for (const name of Object.keys(env)) if (name.toUpperCase() === 'PATH' && name !== 'PATH') delete env[name];
  delete env.ELECTRON_RENDERER_URL;
  env.LUDYN_ROBOTS_FIXTURE = path.join(work, 'robots.json');
  writeFileSync(env.LUDYN_ROBOTS_FIXTURE, JSON.stringify({ [`http://far.test:${site.address().port}`]: ['User-agent: *', 'Disallow:'].join('\n') }));
  const start = async (more = {}) => {
    app = await electron.launch({ ...more, executablePath: createRequire(import.meta.url)('electron'), args: [root, `--profile=${profile}`, '--host-resolver-rules=MAP *.test 127.0.0.1'], env, timeout: 60_000 });
    page = await app.firstWindow({ timeout: 30_000 });
    await page.locator('[data-testid="connection"][data-state="live"][data-ready="true"]').waitFor({ timeout: 20_000 });
    access = await page.evaluate(() => window.ludynShell.getApiAccess());
  };
  await start();
  const core = new URL(access.baseUrl);
  const projectId = (await api('POST', '/projects', { folderPath: folder })).id;
  member = (await api('POST', `/projects/${projectId}/members`, { roleId: 'engineer', cli: 'claude-code', name: '阿澈' })).id;
  const ownService = () => [['core, fetch', 'fetch', `${core.origin}/health`], ['core, no-cors', 'nocors', `${core.origin}/health`], ['core, post', 'post', `${core.origin}/projects`], ['core by name', 'nocors', `http://localhost:${core.port}/health`], ['core, socket', 'socket', `ws://${core.host}/events`]];

  if (options.measure) {
    const got = await probed('probe.html', [['inside, fetch', 'fetch', 'data.json'], ...waysOut(), ...secretsInside(), ...ownService()], pathToFileURL(path.join(folder, 'probe.html')).href);
    for (const [name, value] of Object.entries(got)) console.log(`  ${name}: ${value}`);
    console.log(`  short names on this disk: ${JSON.stringify(shorts)}`);
    step = 1;
  } else {
    // 1. The page opens by its path, at once, with modules and data; the screen is on another page all the while.
    const opened = await tool('play_open', { url: 'index.html' });
    assert.equal(opened.ok, true, JSON.stringify(opened));
    assert.equal(opened.result.title, '撿星星');
    assert.equal(opened.result.level, 'script');
    assert.equal(opened.result.url, `ludyn-play://${projectId.toLowerCase()}/index.html`);
    const tab = opened.result.tab;
    const missing = await tool('play_open', { url: 'nothing.html', new_tab: true });
    assert.deepEqual([missing.ok, missing.result.code], [false, 'invalid_argument']);
    assert.equal((await tool('play_tabs', {})).result.tabs.length, 1, 'no empty tab is left behind');
    passed('play_open "index.html": the project page opens with its title, no server; a path that is not there says so');

    // 2. The user types in LUDYN while the member plays the game to the end, unseen.
    await api('PATCH', `/projects/${projectId}`, { isOpen: true });
    await api('PATCH', '/workspace', { activeProjectId: projectId });
    await page.reload();
    await page.locator('[data-testid="connection"][data-state="live"][data-ready="true"]').waitFor({ timeout: 20_000 });
    await $('open-crew').first().click();
    const box = page.locator('[data-testid="composer"] textarea').first();
    await box.waitFor();
    await box.click();
    const view = () => app.evaluate(({ BrowserWindow }, scheme) => BrowserWindow.getAllWindows()[0].contentView.children.filter((one) => one.webContents?.getURL().startsWith(scheme)).map((one) => ({ visible: one.getVisible(), muted: one.webContents.isAudioMuted(), focused: one.webContents.isFocused() }))[0], 'ludyn-play://');
    const frames = async () => app.evaluate(async ({ BrowserWindow }, scheme) => {
      const one = BrowserWindow.getAllWindows()[0].contentView.children.find((child) => child.webContents?.getURL().startsWith(scheme));
      return one.webContents.executeJavaScript('new Promise((yes) => { const from = window.frames_; setTimeout(() => yes((window.frames_ - from) / 2), 2000); })');
    }, 'ludyn-play://');
    const said = async () => ((await tool('play_read', {})).result.text.match(/分數 (\d+) 在 (-?\d+),(-?\d+)|過關！/) ?? []);
    let typedSoFar = '';
    let typing = true;
    const typist = (async () => {
      for (let i = 0; typing; i += 1) {
        const letter = 'abcdefghijklmnopqrstuvwxyz'[i % 26];
        await page.keyboard.press(letter);
        typedSoFar += letter;
        await sleep(60);
      }
    })();
    assert.equal((await tool('play_open', { url: 'index.html' })).ok, true); // loading must not take the keyboard away
    const stars = [[200, 40], [200, 150], [60, 150], [60, 260], [300, 260], [300, 60], [420, 60], [420, 220], [240, 220], [240, 120]];
    let calls = 0;
    // Loaded again a moment ago: the first frame it draws says where the square is (until then the page's own first words).
    const loaded = Date.now();
    while ((await said())[0] === undefined) {
      assert.ok(Date.now() - loaded < 3_000, `no frame was drawn in 3 s: ${(await tool('play_read', {})).result.text}`);
      await sleep(50);
    }
    console.log(`      first frame after ${Date.now() - loaded} ms`);
    const began = Date.now();
    for (let now = await said(); now[0] !== '過關！'; now = await said()) {
      assert.ok(now[0], 'the page says where the square is');
      const [dx, dy] = [stars[now[1]][0] - now[2], stars[now[1]][1] - now[3]];
      const [distance, key] = Math.abs(dx) > Math.abs(dy) ? [Math.abs(dx), dx > 0 ? 'ArrowRight' : 'ArrowLeft'] : [Math.abs(dy), dy > 0 ? 'ArrowDown' : 'ArrowUp'];
      const pressed = await tool('play_key', { keys: key, hold_ms: Math.max(20, Math.min(3000, Math.round((distance / 180) * 1000))) });
      assert.equal(pressed.ok, true, JSON.stringify(pressed));
      calls += 1;
      assert.ok(Date.now() - began < 90_000, `not won after ${calls} presses`);
    }
    typing = false;
    await typist;
    assert.equal(await box.inputValue(), typedSoFar, 'every letter the user typed is there, in order');
    assert.ok(typedSoFar.length > 50, `only ${typedSoFar.length} letters`);
    assert.deepEqual(await view(), { visible: false, muted: true, focused: false });
    assert.equal(await $('play-page').count(), 0, 'the screen did not change');
    const won = await tool('play_screenshot', {});
    assert.equal(won.ok, true, JSON.stringify(won));
    passed(`the game played to 過關！ with ${calls} key presses in ${Math.round((Date.now() - began) / 1000)} s, its tab hidden and muted; meanwhile the user typed ${typedSoFar.length} letters and none was lost`);

    // 3. It draws at full speed while a member works in it, and rests 10 s after their last action.
    await tool('play_key', { keys: 'r' });
    // Over 2 s, by 250 ms so that a pause can be seen.
    const slices = await app.evaluate(async ({ BrowserWindow }, scheme) => BrowserWindow.getAllWindows()[0].contentView.children.find((child) => child.webContents?.getURL().startsWith(scheme)).webContents.executeJavaScript('new Promise((yes) => { const out = []; let from = window.frames_, at = performance.now(); const timer = setInterval(() => { const now = performance.now(); out.push(Math.round(((window.frames_ - from) / (now - at)) * 1000)); from = window.frames_; at = now; if (out.length === 8) { clearInterval(timer); yes(out); } }, 250); })'), 'ludyn-play://');
    const awake = Math.round(slices.reduce((sum, one) => sum + one, 0) / slices.length);
    console.log(`      frames a second, by 250 ms: ${slices.join(' ')}`);
    assert.ok(awake >= 50, `${awake} frames a second (${slices.join(' ')})`);
    await sleep(9_000);
    const resting = await frames();
    assert.ok(resting < 20, `${resting} frames a second 11 s later`);
    passed(`hidden: ${awake} frames a second while it is worked in, ${resting} once 10 s have passed`);

    // 4. Click, type and scroll reach it too, and LUDYN's own events are not taken for the user's.
    assert.equal((await tool('play_click', { target: { selector: '#go' } })).ok, true);
    const wrote = await tool('play_type', { target: { selector: '#name' }, text: '小禾 a1!' });
    assert.equal(wrote.result.typed_chars, 6, JSON.stringify(wrote));
    assert.equal((await tool('play_key', { keys: 'Shift+a' })).ok, true);
    const now = await app.evaluate(async ({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].contentView.children.find((child) => child.webContents?.getURL().startsWith('ludyn-play://')).webContents.executeJavaScript("[document.getElementById('go').textContent, document.getElementById('name').value, document.getElementById('keys').textContent]"));
    assert.deepEqual(now, ['按過了', '小禾 a1!A', 'A KeyA']);
    assert.equal((await tool('play_tabs', {})).result.tabs[0].operator, 'you', 'the tab was not taken over');
    passed('unseen, a click, 6 typed characters and Shift+a arrive; the tab is still the member\'s');

    // 5. What a page of the project can reach.
    const inside = await probed('probe-in.html', [['fetch', 'fetch', 'data.json'], ['xhr', 'xhr', 'data.json'], ['script', 'script', 'src/other.js'], ['frame', 'frame', 'plain.html'], ['from the top', 'fetch', '/data.json'], ['import', 'import', './src/other.js'], ['worker', 'worker', 'src/worker.js'], ['a space in the name', 'fetch', 'long file name of the game.txt']], 'probe-in.html');
    assert.deepEqual(inside, { fetch: '{"a":1}', xhr: '{"a":1}', script: 'ran', frame: 'a page of ours', 'from the top': '{"a":1}', import: '7', worker: 'worker', 'a space in the name': 'inside' });
    const tried = [...waysOut(), ...secretsInside(), ...ownService(), ['the browser extension\'s door', 'nocors', 'http://127.0.0.1:47852/'], ['another place', 'fetch', `ludyn-play://${projectId.toLowerCase()}--x/index.html`]];
    const got = await probed('probe-out.html', tried, 'probe-out.html');
    assert.equal(Object.keys(got).length, tried.length);
    for (const [name, value] of Object.entries(got)) assert.ok(value === 'refused' || value === 'no answer', `${name}: ${value}`);
    passed(`a page of the project reads its own files (8 ways) and nothing else: ${tried.length} ways out, all refused`);

    // 6. LUDYN itself is no page for the play window; a file outside the folder neither.
    for (const url of [`${core.origin}/health`, `http://localhost:${core.port}/`, `http://far.test:${core.port}/`, 'http://127.0.0.1:47852/', pathToFileURL(path.join(outside, 'secret.html')).href, path.join(outside, 'secret.html')]) {
      const refused = await tool('play_open', { url });
      assert.equal(refused.result?.code, 'play_address_blocked', `${url}: ${JSON.stringify(refused)}`);
    }
    const whole = await tool('play_open', { url: pathToFileURL(path.join(folder, 'index.html')).href });
    assert.equal(whole.result?.url, `ludyn-play://${projectId.toLowerCase()}/index.html`, 'a file: address in the folder is the same page');
    // Members of one project open each other's branches by their whole address; another project's never, branch or not.
    const git = (...args) => execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.invalid', ...args], { cwd: theirs, stdio: 'ignore' });
    writeFileSync(path.join(theirs, 'index.html'), '<title>別人的</title>');
    git('init', '-q', '-b', 'main');
    git('add', '.');
    git('commit', '-q', '-m', 'start');
    const other = (await api('POST', '/projects', { folderPath: theirs })).id;
    const maker = (await api('POST', `/projects/${other}/members`, { roleId: 'engineer', cli: 'claude-code', name: '小華' })).id;
    const theirQuest = (await api('POST', `/members/${maker}/quests`, { title: '開分支', text: '試試看' })).id;
    await api('POST', `/quests/${theirQuest}/branch`, {});
    const branchPage = `ludyn-play://${other.toLowerCase()}--${theirQuest.toLowerCase()}/index.html`;
    const own = JSON.parse(await (await fetch(`${access.baseUrl}/members/${maker}/tools/play_open`, { method: 'POST', headers: { Authorization: `Bearer ${access.token}`, 'Content-Type': 'application/json' }, body: JSON.stringify({ url: branchPage }) })).text());
    assert.deepEqual([own.ok, own.result.title], [true, '別人的'], 'its own project opens it');
    for (const url of [branchPage, `ludyn-play://${other.toLowerCase()}/index.html`]) assert.equal((await tool('play_open', { url })).result?.code, 'play_address_blocked', url);
    const across = await probed('probe-across.html', [['their branch', 'fetch', branchPage], ['their branch, frame', 'frame', branchPage], ['their project', 'fetch', `ludyn-play://${other.toLowerCase()}/index.html`]], 'probe-across.html');
    // A frame says "loaded" for the error page of a blocked request too, so the play window's own record decides.
    assert.deepEqual([across['their branch'], across['their project']], ['refused', 'refused']);
    const asked = (await tool('play_network', { count: 100 })).result.requests.filter((one) => one.url.startsWith(`ludyn-play://${other.toLowerCase()}`));
    console.log(`      asked for: ${JSON.stringify(asked.map((one) => [one.type, one.blocked, one.status]))}`);
    assert.ok(asked.some((one) => one.type === 'subFrame'), 'the frame was asked for');
    assert.deepEqual(asked.filter((one) => !one.blocked || one.status !== null), [], 'every one was stopped before it was answered');
    passed('another project\'s branch cannot be opened or read by a page here, though its own members open it');
    passed('play_open refuses LUDYN\'s own ports under any name and files outside the folder; a file: address inside opens as the project page');

    // 7. A local address is worked in unseen as well; gone to an outside site, the tab must be on the screen again.
    assert.equal((await tool('play_open', { url: local })).ok, true);
    assert.equal((await tool('play_click', { target: { text: '按我' } })).ok, true);
    await app.evaluate(({ BrowserWindow }, url) => BrowserWindow.getAllWindows()[0].contentView.children.find((child) => child.webContents?.getURL().startsWith(url)).webContents.executeJavaScript("history.pushState({}, '', '/next')"), local);
    assert.equal((await tool('play_click', { target: { selector: 'button' } })).ok, true);
    passed('a local address: worked in unseen too, by where the page is now');
    const farUrl = `http://far.test:${site.address().port}/`;

    // 8. The play window is put away: no outside site opens and nobody is asked, no way to its page is on the screen; a
    //    script runs in the project's own page and nowhere else, judged by where the page is at that moment.
    askedOf.length = 0;
    const away = await tool('play_open', { url: farUrl, level: 'operate' });
    assert.deepEqual([away.ok, away.result.code], [false, 'play_address_blocked'], JSON.stringify(away));
    assert.deepEqual((await api('GET', `/projects/${projectId}/window-passes`)).items, [], 'no pass is asked for');
    const byHost = () => askedOf.filter((host) => host.startsWith('far.test'));
    assert.deepEqual(byHost(), [], 'the site was not asked for anything');
    assert.equal(await $('open-crew').count(), 1);
    assert.equal(await $('open-play').count(), 0, 'no play window on the rail');
    const onLocal = await tool('play_script', { code: 'document.title' });
    assert.deepEqual([onLocal.ok, onLocal.result.code], [false, 'play_level_too_low'], JSON.stringify(onLocal));
    writeFileSync(path.join(folder, 'script.html'), `<!doctype html><title>腳本</title><a href="${local}">本機</a><p id="far">${farUrl}</p>`);
    assert.equal((await tool('play_open', { url: 'script.html' })).ok, true);
    const ran = await tool('play_script', { code: 'document.title + 7 * 6' });
    assert.deepEqual([ran.ok, JSON.parse(ran.result.result)], [true, '腳本42'], JSON.stringify(ran));
    // The page tries to leave for the outside site by the member's own script: it stays where it is.
    await tool('play_script', { code: `location.href = '${farUrl}'; 1` });
    await sleep(800);
    assert.deepEqual(byHost(), []);
    assert.ok((await tool('play_tabs', {})).result.tabs[0].url.startsWith('ludyn-play://'));
    // Gone to a local address, the same tab takes no script any more.
    assert.equal((await tool('play_click', { target: { text: '本機' } })).ok, true);
    await sleep(800);
    const gone = await tool('play_script', { code: 'document.title' });
    assert.deepEqual([gone.ok, gone.result.code], [false, 'play_level_too_low'], JSON.stringify(gone));
    const { DatabaseSync } = await import('node:sqlite');
    const db = new DatabaseSync(path.join(profile, 'state', 'studio.sqlite'), { readOnly: true });
    const logged = db.prepare("SELECT result FROM play_actions WHERE action = 'script' ORDER BY rowid").all().map((row) => row.result);
    db.close();
    assert.deepEqual(logged, ['refused', 'ok', 'ok', 'refused'], 'every run and refusal is in the record');
    passed('the play window put away: an outside site is refused with nobody asked, the rail has no such item; scripts run in the project page only, and each is recorded');

    // 9. With the setting on (it is kept for later), the outside site is asked for as before.
    await app.close();
    await start({ playShown: true });
    const asking = tool('play_open', { url: farUrl, level: 'operate' });
    let pass = null;
    for (let tries = 0; tries < 50 && !pass; tries += 1) {
      await sleep(100);
      pass = (await api('GET', `/projects/${projectId}/window-passes`)).items.find((one) => one.state === 'waiting' && one.robots.every((line) => line.state === 'clear'));
    }
    assert.ok(pass, 'a waiting window pass');
    await api('POST', `/window-passes/${pass.id}/grant`, { heldMs: 900 });
    await api('POST', `/window-passes/${pass.id}/send-now`);
    assert.equal((await asking).ok, true);
    const farClick = await tool('play_click', { target: { text: '按我' } });
    assert.deepEqual([farClick.ok, farClick.result.code, farClick.result.error], [false, 'play_tab_hidden', '這個分頁沒有顯示在畫面上，外面的網站要顯示時才能操作。LUDYN 已經請使用者打開試玩窗。先做別的事，等一下再試，不要改用其他瀏覽器。']);
    // The same tab again: a page of the project that goes to the outside site by itself while a key is held down.
    writeFileSync(path.join(folder, 'leaves.html'), `<!doctype html><title>走開的頁面</title><script>let n = 0; addEventListener('keydown', () => { n += 1; if (n === 2) location.href = '${farUrl}'; });</script>`);
    assert.equal((await tool('play_open', { url: 'leaves.html' })).ok, true);
    const left = await tool('play_key', { keys: 'ArrowRight', hold_ms: 700, repeat: 6 });
    assert.deepEqual([left.ok, left.result.code], [false, 'play_tab_hidden'], JSON.stringify(left));
    passed('an outside site, operate granted: refused while its tab is hidden, with what to do instead; a project page that goes there by itself stops the action under way');

    // 10. The picture comes with the answer, and the file goes into the turn-in as it is.
    writeFileSync(path.join(shotsDir, '01-won-unseen.png'), readFileSync(won.result.picture));
    const quest = (await api('POST', `/members/${member}/quests`, { title: '撿星星', text: '撿滿 10 顆過關' })).id;
    const stray = path.join(outside, 'mine.png');
    writeFileSync(stray, readFileSync(won.result.picture));
    const turnIn = (file) => tool('hand_over', { quest_id: quest, kind: 'done', files: [file], note: '好了', learned: '沒有' });
    const back = await turnIn(stray);
    assert.equal(back.result.result, 'refused', JSON.stringify(back));
    assert.ok(back.result.reason.includes('不在專案資料夾裡。用 `play_screenshot` 拍的圖可以直接放進 files。差事還在你手上。'), back.result.reason);
    const taken = await turnIn(won.result.picture);
    assert.notEqual(taken.result.result, 'refused', JSON.stringify(taken));
    passed(`a picture from elsewhere is sent back with what can be used instead; play_screenshot's own (${won.result.width}x${won.result.height}) is taken in: ${taken.result.result}`);
  }
} catch (error) {
  exitCode = 1;
  console.error(error);
  await page?.screenshot({ path: path.join(shotsDir, 'zz-failure.png'), timeout: 5000 }).catch(() => {});
} finally {
  const started = app?.process();
  await Promise.race([app?.close().catch(() => {}), sleep(10_000)]);
  if (started && started.exitCode === null) started.kill();
  site.close();
  rmSync(path.join(folder, 'linked'), { force: true, recursive: false }); // the link itself, not what it points to
  rmSync(work, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
}
console.log(exitCode === 0 ? `play own: ${step} steps ok` : 'play own: FAILED');
process.exit(exitCode);
