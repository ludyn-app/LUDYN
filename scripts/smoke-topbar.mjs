// The top bar's folding order: its cases worked out on the real bar, in both languages, at window widths 1366, 1280,
// 1024 and 860, with one, two and four projects; then at 860 with away, YOLO and Stop all on (on, they always have
// words). Each case checks the step, that the tabs are on the strip or the menu as the step says, that nothing leaves
// the window, and that a narrower window or more projects never steps back. Runs on both builds (no development-only
// switch).
//   node scripts/smoke-topbar.mjs [--shots <folder>]
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import os from 'node:os';
import path from 'node:path';
import { parseArgs } from 'node:util';
import { electron } from './lib/electron.mjs';
import { openProjectsNow, toProject } from './lib/new-look.mjs';

const root = path.resolve(import.meta.dirname, '..');
const { values: options } = parseArgs({ options: { shots: { type: 'string' } } });
const work = mkdtempSync(path.join(os.tmpdir(), 'ludyn-topbar-'));
const shotsDir = path.resolve(root, options.shots ?? path.join(work, 'shots'));
const profile = path.join(work, 'profile');
// The same names each time, so the widths compare.
const NAMES = ['recipe-site', 'space-game', 'paper-cranes', '城堡遊戲'];
const bin = path.join(work, 'bin');
for (const folder of [shotsDir, profile, bin, path.join(work, 'local'), ...NAMES.map((name) => path.join(work, name))]) mkdirSync(folder, { recursive: true });
// No member is started; the stand-in CLI keeps the real ones out of reach all the same (scripts/lib/electron.mjs).
writeFileSync(path.join(bin, 'claude.cmd'), ['@echo off', 'set "FAKECLI_PERSONA=claude"', `"${process.execPath}" "${path.join(root, 'tests', 'fixtures', 'fake-cli.mjs')}" %*`, ''].join(os.EOL));
writeFileSync(path.join(profile, 'settings.jsonc'), JSON.stringify({ 'cli.claudeCodePath': path.join(bin, 'claude.cmd'), 'language.interface': 'zh-TW' }));
const env = { ...process.env, LOCALAPPDATA: path.join(work, 'local') };
delete env.ELECTRON_RENDERER_URL;
const pause = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
let count = 0;
const passed = (text) => console.log(`  ok ${String(++count).padStart(2)}  ${text}`);
let exitCode = 0;
let win;
const app = await electron.launch({ executablePath: createRequire(import.meta.url)('electron'), args: [root, `--profile=${profile}`], env, timeout: 60_000 });
try {
  win = await app.firstWindow({ timeout: 30_000 });
  await win.locator('[data-testid="connection"][data-state="live"][data-ready="true"]').waitFor({ timeout: 30_000 });
  const access = await win.evaluate(() => window.ludynShell.getApiAccess());
  const api = async (method, route, body) => {
    const response = await fetch(access.baseUrl + route, { method, headers: { Authorization: `Bearer ${access.token}`, 'Content-Type': 'application/json' }, body: body === undefined ? undefined : JSON.stringify(body) });
    const text = await response.text();
    if (!response.ok) throw new Error(`${method} ${route} -> ${response.status} ${text}`);
    return text ? JSON.parse(text) : null;
  };
  const projects = [];
  for (const name of NAMES) projects.push(await api('POST', '/projects', { folderPath: path.join(work, name) }));
  let listed = 0;
  const openOnly = async (howMany) => {
    for (const [index, project] of projects.entries()) await api('PATCH', `/projects/${project.id}`, { isOpen: index < howMany });
    // The first project in front (the design's bars all have one).
    await width(1920);
    await toProject(win);
    assert.deepEqual((await openProjectsNow(win)).filter((one) => one.current).length, 1, 'one project marked as in front in the menu');
    listed = (await openProjectsNow(win)).length;
    assert.equal(listed, howMany, 'every open project is in the menu');
  };
  async function width(w) {
    await app.evaluate(({ BrowserWindow }, value) => BrowserWindow.getAllWindows()[0].setBounds({ x: 20, y: 10, width: value, height: 760 }), w);
    await pause(700);
  }
  const language = async (code) => {
    await api('PATCH', '/settings?scope=global', { values: { 'language.interface': code } });
    await pause(600);
  };
  const read = () =>
    win.evaluate(() => {
      const head = document.querySelector('[data-testid="masthead"]');
      const box = (element) => element.getBoundingClientRect();
      const right = head.querySelector('.masthead__right');
      const style = getComputedStyle(head);
      const inner = box(head).right - parseFloat(style.paddingRight);
      const strip = head.querySelector('.tabs');
      const menuName = head.querySelector('[data-testid="tab-project-menu"] .tab__name');
      return {
        step: Number(head.getAttribute('data-step')),
        menu: head.querySelector('[data-testid="tab-project-menu"]') !== null,
        word: head.querySelector('.masthead__name') ? getComputedStyle(head.querySelector('.masthead__name')).display !== 'none' : false,
        rightInside: box(right).right <= inner + 1 && right.scrollWidth <= right.clientWidth + 1,
        stripWhole: !strip || strip.scrollWidth <= strip.clientWidth + 1,
        nameWhole: !menuName || menuName.scrollWidth <= menuName.clientWidth + 1,
        away: head.querySelector('[data-testid="away-chip"]')?.textContent ?? '',
        yolo: head.querySelector('[data-testid="yolo-switch"]')?.textContent ?? '',
        hold: head.querySelector('[data-testid="hold-all"]')?.textContent ?? '',
        holdLabel: head.querySelector('[data-testid="hold-all"]')?.getAttribute('aria-label') ?? head.querySelector('[data-testid="hold-all"]')?.textContent ?? '',
        awayLabel: head.querySelector('[data-testid="away-chip"]')?.getAttribute('aria-label') ?? head.querySelector('[data-testid="away-chip"]')?.textContent ?? '',
      };
    });
  const strip = async (label) => {
    const bar = await win.locator('[data-testid="masthead"]').boundingBox();
    await win.screenshot({ path: path.join(shotsDir, `${label}.png`), clip: { x: 0, y: 0, width: bar.width, height: bar.height } });
  };
  // What the bar should show at each step.
  const shape = (bar, label) => {
    assert.ok(bar.rightInside && bar.stripWhole && bar.nameWhole, `${label}: everything inside, the strip not scrolling, the project's name whole`);
    assert.equal(bar.word, bar.step < 2, `${label}: the word LUDYN shown only before step 2`);
    // The sticker look (2026-12-19): the projects are in one menu at every step, so the strip never folds.
    assert.ok(bar.menu, `${label}: the projects' menu button at every step`);
  };

  // ---- 1. the folding table (as measured since the usage rings), everything off -----------------------------------
  // Window width → [1 project, 2 projects, 4 projects]. Measured again 2026-12-19 with the projects in one menu (the
  // sticker look): how many are open no longer takes room, so the three numbers are the same. And 2026-12-20 with the
  // fix-note button in the right group: 1366 and 1280 as before, 1024 folds further.
  const TABLE = {
    'zh-TW': { 1366: [0, 0, 0], 1280: [0, 0, 0], 1024: [2, 2, 2], 860: [3, 3, 3] },
    en: { 1366: [0, 0, 0], 1280: [0, 0, 0], 1024: [3, 3, 3], 860: [3, 3, 3] },
  };
  const results = [];
  const differs = [];
  for (const code of ['zh-TW', 'en']) {
    await language(code);
    for (const [index, howMany] of [1, 2, 4].entries()) {
      await openOnly(howMany);
      let before = -1;
      for (const w of [1366, 1280, 1024, 860]) {
        await width(w);
        const bar = await read();
        const label = `${code} ${w} ${howMany}p`;
        shape(bar, label);
        assert.ok(bar.step >= before, `${label}: a narrower window never steps back (${before} → ${bar.step})`);
        before = bar.step;
        const wanted = TABLE[code][w][index];
        results.push(`${label} ${bar.step}`);
        if (bar.step !== wanted) differs.push(`${label}: step ${bar.step}, the table ${wanted}`);
        await strip(`topbar-${code}-${w}-${howMany}p`);
      }
    }
  }
  console.log(`  table: ${results.join('; ')}`);
  assert.deepEqual(differs, [], 'every cell is the step in the table');
  // More projects never step back either.
  for (const code of ['zh-TW', 'en'])
    for (const w of [1366, 1280, 1024, 860]) {
      const steps = [1, 2, 4].map((howMany) => Number(results.find((one) => one.startsWith(`${code} ${w} ${howMany}p `)).split(' ').pop()));
      assert.ok(steps[0] <= steps[1] && steps[1] <= steps[2], `${code} ${w}: more projects never step back (${steps.join(', ')})`);
    }
  passed(`the folding table in both languages (step for 1, 2, 4 projects at 1366, 1280, 1024, 860): ${results.join('; ')}`);

  // Between those widths too (the fix-note button, 2026-12-20): nothing cut off at any width from 1280 down to 1000.
  for (const code of ['zh-TW', 'en']) {
    await language(code);
    await openOnly(4);
    let before = -1;
    const steps = [];
    for (let w = 1280; w >= 1000; w -= 20) {
      await width(w);
      const bar = await read();
      shape(bar, `${code} ${w} 4p`);
      assert.ok(bar.step >= before, `${code} ${w}: a narrower window never steps back (${before} → ${bar.step})`);
      before = bar.step;
      steps.push(`${w} ${bar.step}`);
      await strip(`between-${code}-${w}`);
    }
    passed(`every 20 px from 1280 to 1000, ${code}: everything inside the bar (${steps.join('; ')})`);
  }

  // ---- 2. step 3: off, the switches are signs, their names kept for the pointer and screen readers -------------------
  await language('zh-TW');
  await openOnly(1);
  await width(860);
  let bar = await read();
  assert.equal(bar.step, 3);
  assert.equal(bar.away, '', 'away off at step 3: the moon only');
  assert.equal(bar.awayLabel, '我暫時不在', 'its name for screen readers');
  assert.equal(bar.hold, '', 'Stop all off at step 3: the box only');
  assert.equal(bar.holdLabel, '全場喊停', 'its name for screen readers');
  assert.equal(bar.yolo, 'YOLO', 'YOLO keeps its name');
  passed('step 3 at 860 with one project: away a moon, Stop all a box, both named for screen readers; YOLO keeps its word');

  // ---- 3. on: away, YOLO and Stop all always have words -----------------------------------------------------------
  // In the product Stop all ends YOLO (endedBy stop-all) and away pauses it, so the three are never on at once as the
  // design's "-all" bars are drawn: each is checked on its own at every width and project count it is drawn in.
  const onResults = [];
  const eachCase = async (name, check) => {
    for (const howMany of [1, 2, 4]) {
      await openOnly(howMany);
      for (const w of [1366, 860]) {
        await width(w);
        bar = await read();
        const label = `${name} ${w} ${howMany}p`;
        shape(bar, label);
        check(bar, label);
        onResults.push(`${label} step ${bar.step}`);
        await strip(`topbar-${name}-${w}-${howMany}p`);
      }
    }
  };
  // YOLO on: short from step 3, its whole words on hover.
  await api('POST', '/yolo', { length: '2h' });
  await win.locator('[data-testid="yolo-switch"][data-state="on"]').waitFor({ timeout: 10_000 });
  await eachCase('yolo-on', (one, label) => {
    if (one.step >= 3) assert.match(one.yolo, /^剩 \S/, `${label}: YOLO short, "剩 …"`);
    else assert.match(one.yolo, /^YOLO・剩 \S/, `${label}: YOLO with its whole words`);
  });
  assert.match(await win.locator('[data-testid="yolo-switch"]').getAttribute('title'), /^YOLO・剩 .+・/, 'the whole words on hover');
  // Away on, YOLO paused meanwhile (its words stay).
  await api('POST', '/away', { until: new Date(Date.now() + 60 * 60_000).toISOString() });
  await win.locator('[data-testid="yolo-switch"][data-state="paused"]').waitFor({ timeout: 10_000 });
  await eachCase('away-on', (one, label) => {
    if (one.step >= 3) assert.match(one.away, /^到 \d\d:\d\d$/, `${label}: away short, "到 18:00"`);
    else assert.match(one.away, /^不在・到 \d\d:\d\d・我回來了$/, `${label}: away with its whole words`);
    if (one.step >= 3) assert.match(one.awayLabel, /^不在・到 \d\d:\d\d・我回來了$/, `${label}: the whole words for screen readers`);
    assert.ok(one.yolo.length > 0, `${label}: YOLO paused keeps its words`);
  });
  await api('POST', '/away/back');
  // Stop all on: words at every step, never the box alone; it ends YOLO.
  await win.locator('[data-testid="hold-all"]').click();
  await win.locator('[data-testid="hold-all"][aria-checked="true"]').waitFor({ timeout: 10_000 });
  // Stop all ended YOLO: its summary comes up; closed as the user would.
  await win.locator('[data-testid="yolo-summary"]').waitFor({ timeout: 10_000 });
  await win.keyboard.press('Escape');
  await win.locator('[data-testid="yolo-summary"]').waitFor({ state: 'detached', timeout: 10_000 });
  await eachCase('hold-on', (one, label) => assert.equal(one.hold, one.step >= 3 ? '喊停中' : '全場喊停中', `${label}: Stop all on keeps words`));
  passed(`YOLO, away and Stop all on, each on its own: words at every step, short from step 3, the project's name whole: ${onResults.join('; ')}`);
  await win.locator('[data-testid="hold-all"]').click();
  console.log(`smoke-topbar: ${count} passed (shots in ${shotsDir})`);
} catch (error) {
  exitCode = 1;
  await win?.screenshot({ path: path.join(shotsDir, 'failed.png') }).catch(() => undefined);
  console.error(error);
} finally {
  await app.close().catch(() => undefined);
}
process.exit(exitCode);
