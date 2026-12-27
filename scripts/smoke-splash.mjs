// The opening: the mark as LUDYN starts, gone by itself, never in the way, off in the settings. Stand-in CLIs.
//   node scripts/smoke-splash.mjs [--shots <folder>]
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import os from 'node:os';
import path from 'node:path';
import { parseArgs } from 'node:util';
import { electron } from './lib/electron.mjs';
import { standInClis } from './lib/stand-ins.mjs';

const root = path.resolve(import.meta.dirname, '..');
const { values: options } = parseArgs({ options: { shots: { type: 'string' } } });
const work = mkdtempSync(path.join(os.tmpdir(), 'ludyn-splash-'));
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
let seen = async () => undefined;
async function launch() {
  app = await electron.launch({ executablePath: createRequire(import.meta.url)('electron'), args: [root, `--profile=${profile}`], env, timeout: 60_000 });
  win = await app.firstWindow({ timeout: 30_000 });
  await seen();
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
try {
  // The first start of all meets the licence's welcome, and the launcher's press on it skips the opening.
  await launch();
  await app.close();
  seen = () => $('splash').waitFor({ timeout: 30_000 });
  await launch();
  await $('splash').waitFor({ state: 'detached', timeout: 10_000 });
  assert.equal(await win.evaluate(() => getComputedStyle(document.body).pointerEvents), 'auto');
  // A reload is not a start.
  await win.reload();
  await live();
  assert.equal(await $('splash').count(), 0);
  passed('started: the mark shows and goes by itself; not on a reload');

  // Held: core's answers take long, so it says what it is doing after three seconds.
  await win.evaluate(() => sessionStorage.clear());
  await win.addInitScript(() => {
    const real = window.fetch;
    window.fetch = async (...args) => {
      if (String(args[0]).includes('/roles')) await new Promise((resolve) => setTimeout(resolve, 9000));
      return real(...args);
    };
  });
  await win.reload();
  await $('splash-step').waitFor({ timeout: 10_000 });
  assert.equal(await $('splash-step').innerText(), await win.evaluate(() => (document.documentElement.lang.startsWith('zh') ? '載入專案…' : 'Loading projects…')));
  await shot('01-slow');
  /** The logo as it is now against the kit's stacked reverse logo at the same size. */
  const matchKit = async (when) => {
    const logo = win.locator('.splash__logo');
    const box = await logo.boundingBox();
    const ours = (await logo.screenshot()).toString('base64');
    const stacked = readFileSync(path.join(root, 'assets', 'branding', 'kit', 'svg', 'ludyn-stacked-reverse.svg'), 'utf8');
    await win.evaluate(([left, top, width, height, svg]) => {
      const kit = Object.assign(document.createElement('div'), { id: 'kit-check' });
      kit.style.cssText = `position:fixed;left:${left}px;top:${top}px;width:${width}px;height:${height}px;z-index:2000;background:var(--ink)`;
      const img = Object.assign(document.createElement('img'), { src: `data:image/svg+xml;base64,${btoa(unescape(encodeURIComponent(svg)))}` });
      img.style.cssText = 'display:block;width:100%;height:100%';
      kit.append(img);
      document.body.append(kit);
      return img.decode();
    }, [box.x, box.y, box.width, box.height, stacked]);
    const theirs = (await win.locator('#kit-check').screenshot()).toString('base64');
    await win.evaluate(() => document.querySelector('#kit-check').remove());
    // Pixels that differ, with the kit's picture moved by up to 2 px each way: the least must be at no move (a piece put a
    // pixel off would line up better moved), and small (only edge smoothing differs at this size).
    const shifts = await win.evaluate(async ([a, b]) => {
      const pixels = async (data) => {
        const image = new Image();
        image.src = `data:image/png;base64,${data}`;
        await image.decode();
        const canvas = Object.assign(document.createElement('canvas'), { width: image.width, height: image.height });
        const context = canvas.getContext('2d');
        context.drawImage(image, 0, 0);
        return { width: image.width, height: image.height, data: context.getImageData(0, 0, image.width, image.height).data };
      };
      const [one, two] = await Promise.all([pixels(a), pixels(b)]);
      const out = [];
      for (let dy = -2; dy <= 2; dy++) {
        for (let dx = -2; dx <= 2; dx++) {
          let off = 0;
          let all = 0;
          for (let y = 2; y < one.height - 2; y++) {
            for (let x = 2; x < one.width - 2; x++) {
              const i = (y * one.width + x) * 4;
              const j = ((y + dy) * one.width + x + dx) * 4;
              all += 1;
              if (Math.abs(one.data[i] - two.data[j]) + Math.abs(one.data[i + 1] - two.data[j + 1]) + Math.abs(one.data[i + 2] - two.data[j + 2]) > 96) off += 1;
            }
          }
          out.push({ dx, dy, off: off / all });
        }
      }
      return out.sort((p, q) => p.off - q.off);
    }, [ours, theirs]);
    const differ = shifts.find((one) => one.dx === 0 && one.dy === 0).off;
    console.log(`      ${when}: logo against the kit's stacked reverse: ${(differ * 100).toFixed(2)} % of pixels differ; best at a move of ${shifts[0].dx}, ${shifts[0].dy}; next ${(shifts[1].off * 100).toFixed(2)} %`);
    assert.deepEqual([shifts[0].dx, shifts[0].dy], [0, 0], 'put together where the kit puts the pieces');
    assert.ok(differ < 0.03, `the same picture apart from edge smoothing (${(differ * 100).toFixed(2)} % differ)`);
  };
  // The logo in pieces for the book domino: three books and five letters, read once.
  assert.equal(await win.locator('.splash').getByRole('img').count(), 1, 'the name is read once');
  assert.equal(await win.locator('.splash').getByRole('img').getAttribute('aria-label'), 'LUDYN');
  assert.deepEqual(await win.evaluate(() => [document.querySelectorAll('.splash__book path').length, document.querySelectorAll('.splash__letter path').length]), [3, 5]);
  // No glow and nothing bursting; the grow starts as the last letter is down, worked out from the animation's own
  // numbers.
  assert.equal(await win.evaluate(() => document.querySelectorAll('.splash circle, .splash radialGradient, .splash filter').length), 0, 'no glow');
  assert.deepEqual(await win.evaluate(() => { const one = getComputedStyle(document.querySelector('.splash__logo')); const last = getComputedStyle([...document.querySelectorAll('.splash__letter')].at(-1)); return [one.animationName, one.animationDelay, one.animationDuration, last.animationDelay, last.animationDuration]; }), ['splash-grow', '2.18s', '0.6s', '1.58s', '0.6s']);
  await matchKit('after the animation');
  await shot('02-end-1366');
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setContentSize(860, 540));
  await new Promise((resolve) => setTimeout(resolve, 300));
  await shot('03-end-860');
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setContentSize(1366, 768));
  await $('splash').waitFor({ state: 'detached', timeout: 15_000 });
  // Halfway, each frame set exactly: every animation of the logo held at that time from the start.
  await win.evaluate(() => sessionStorage.clear());
  await win.reload();
  await $('splash').waitFor();
  const frameAt = (ms) => win.evaluate((at) => {
    for (const one of document.getAnimations()) {
      if (!one.effect?.target?.closest?.('.splash__logo')) continue;
      one.pause();
      one.currentTime = at;
    }
  }, ms);
  const pose = () => win.evaluate(() => ({
    fall: getComputedStyle(document.querySelector('.splash__book--3')).transform,
    letters: [...document.querySelectorAll('.splash__letter')].map((one) => Number(getComputedStyle(one).opacity)),
  }));
  const angle = (matrix) => (matrix === 'none' ? 0 : Math.round((Math.atan2(...matrix.slice(7, -1).split(',').slice(0, 2).map(Number).reverse()) * 180) / Math.PI * 10) / 10);
  await frameAt(900);
  const at09 = await pose();
  await shot('04-domino-0.9s');
  await frameAt(1500);
  const at15 = await pose();
  await shot('05-domino-1.5s');
  await frameAt(10_000);
  await shot('06-domino-end');
  await matchKit('the last frame');
  console.log(`      0.9 s: the vermilion book turned ${angle(at09.fall)}° from its place, letters ${at09.letters.join(' ')}; 1.5 s: ${angle(at15.fall)}°, letters ${at15.letters.map((one) => one.toFixed(2)).join(' ')}`);
  assert.ok(angle(at09.fall) > 0 && angle(at09.fall) < 12, 'at 0.9 s the vermilion book is falling toward the second');
  assert.deepEqual(at09.letters, [0, 0, 0, 0, 0], 'no letter yet at 0.9 s');
  assert.ok(at15.letters[0] > 0 && at15.letters[4] === 0, 'at 1.5 s the letters are coming down one by one');
  passed('the book domino: at 0.9 s the vermilion book falls toward the second, at 1.5 s the letters drop one by one; the last frame and the finished opening are the kit\'s stacked reverse logo');
  await $('splash').waitFor({ state: 'detached', timeout: 15_000 });
  // The first click or key sends it away and does nothing else.
  await win.evaluate(() => sessionStorage.clear());
  await win.reload();
  await $('splash').waitFor();
  // What reaches the page under it: nothing.
  const listen = () => win.evaluate(() => {
    window.reached = [];
    window.addEventListener('keydown', (event) => window.reached.push(event.key));
    document.querySelector('.masthead').addEventListener('click', () => window.reached.push('click'));
  });
  const place = await $('connection').boundingBox();
  await listen();
  // Halfway through the domino.
  assert.equal(await win.evaluate(() => document.getAnimations().some((one) => one.effect?.target?.closest?.('.splash__logo') && one.playState === 'running')), true, 'the domino is playing');
  await win.keyboard.press('a');
  await $('splash').waitFor({ state: 'detached', timeout: 1000 });
  assert.deepEqual(await win.evaluate(() => window.reached), []);
  await win.keyboard.press('b');
  assert.deepEqual(await win.evaluate(() => window.reached), ['b']);
  await win.evaluate(() => sessionStorage.clear());
  await win.reload();
  await $('splash').waitFor();
  await listen();
  assert.equal(await win.evaluate(() => document.getAnimations().some((one) => one.effect?.target?.closest?.('.splash__logo') && one.playState === 'running')), true, 'the domino is playing');
  await win.mouse.click(place.x + 2, place.y + 2);
  await $('splash').waitFor({ state: 'detached', timeout: 1000 });
  assert.deepEqual(await win.evaluate(() => window.reached), []);
  passed('after three seconds it says what is being done; the first click or key only sends it away');

  // Reduced motion: nothing moves; the first frame is the finished logo.
  await win.emulateMedia({ reducedMotion: 'reduce' });
  await win.evaluate(() => sessionStorage.clear());
  await win.reload();
  await $('splash').waitFor();
  assert.equal(await win.evaluate(() => document.getAnimations().filter((one) => one.effect?.target?.closest?.('.splash__logo')).length), 0, 'no animation');
  await shot('07-reduced-motion');
  await matchKit('reduced motion, first frame');
  passed('reduced motion: nothing moves; the first frame is the finished logo');

  // Off in the settings: the next start has none.
  await live();
  await api('PATCH', '/settings?scope=global', { values: { 'appearance.splash': false } });
  await until(() => win.evaluate(() => localStorage.getItem('ludyn.splash.off') === '1'), 'the setting kept', 5000);
  await app.close();
  let shown = false;
  seen = async () => {
    shown = (await $('splash').count()) > 0;
  };
  await launch();
  assert.equal(shown || (await $('splash').count()) > 0, false);
  passed('turned off: the next start has none');
} catch (error) {
  exitCode = 1;
  console.error(error);
  await shot('zz-failure').catch(() => undefined);
} finally {
  await app?.close().catch(() => undefined);
}
console.log(exitCode === 0 ? `\n${step} checks passed. Pictures: ${shotsDir}` : `\n${step} checks passed before the failure (${shotsDir}).\nFAILED`);
process.exit(exitCode);
