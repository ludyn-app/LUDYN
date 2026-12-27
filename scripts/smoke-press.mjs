// A button shrinks to 0.86 while pressed, but what can be clicked stays its full size. Mouse down and mouse up are
// sent as separate events, 120 ms apart (longer than the 70 ms shrink), as a hand would. Clicks are caught at the
// window while measuring and stopped there, so no button does anything.
//
//   node scripts/smoke-press.mjs [--shots <folder>]
//
// Checks:
//   1. presses 1, 2, 3, 5 and 8 px inside the left edge and 2 and 5 px inside the top-left corner of an ordinary
//      button, a primary button, a small list button, a dialog button and the lobby's member card all click (the
//      card's corners outside its rounding are not part of it, pressed or not);
//   2. pressed on one button and released on the middle of the next one: neither clicks, as without LUDYN's styles;
//   3. the added layer is there only while pressed;
//      let go at any moment of the shrink, 1 px inside the left edge clicks too;
//   4. with motion off, and with the system's "reduce motion", nothing shrinks and nothing is added;
//   5. a button at the edge of a container that clips (overflow other than visible): measured when one is found on the
//      screens visited, otherwise said so.
// CLIs are stand-ins only.

import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import os from 'node:os';
import path from 'node:path';
import { parseArgs } from 'node:util';
import { electron } from './lib/electron.mjs';
import { backToFirstScreen } from './lib/first-screen.mjs';
import { toProject, toProjects } from './lib/new-look.mjs';

const root = path.resolve(import.meta.dirname, '..');
const { values: options } = parseArgs({ options: { shots: { type: 'string' } } });
const shotsDir = path.resolve(root, options.shots ?? path.join(os.tmpdir(), 'ludyn-press-shots'));
mkdirSync(shotsDir, { recursive: true });
const workDir = mkdtempSync(path.join(os.tmpdir(), 'smoke-press-'));
const profile = path.join(workDir, 'profile');
const projectDir = path.join(workDir, 'kite-game');
mkdirSync(projectDir, { recursive: true });
spawnSync('git', ['init', '-q', '-b', 'main'], { cwd: projectDir });
mkdirSync(profile, { recursive: true });
const fakeCli = path.join(root, 'tests', 'fixtures', 'fake-cli.mjs');
const bin = path.join(workDir, 'bin');
mkdirSync(bin);
writeFileSync(path.join(bin, 'claude.cmd'), ['@echo off', 'set "FAKECLI_PERSONA=claude"', `"${process.execPath}" "${fakeCli}" %*`, ''].join('\r\n'));
writeFileSync(path.join(profile, 'settings.jsonc'), JSON.stringify({ 'cli.claudeCodePath': path.join(bin, 'claude.cmd') }));
const env = { ...process.env, LOCALAPPDATA: path.join(workDir, 'localappdata') };
mkdirSync(env.LOCALAPPDATA, { recursive: true });
delete env.ELECTRON_RENDERER_URL;

let step = 0;
const passed = (condition, text) => console.log(`  ok ${String(++step).padStart(2)}  [${condition}] ${text}`);
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const SPOTS = [
  ['left 1px', 1, null], ['left 2px', 2, null], ['left 3px', 3, null], ['left 5px', 5, null], ['left 8px', 8, null],
  ['corner 2px', 2, 2], ['corner 5px', 5, 5],
];

let app;
let page;
let exitCode = 0;
try {
  app = await electron.launch({ executablePath: createRequire(import.meta.url)('electron'), args: [root, `--profile=${profile}`], env });
  page = await app.firstWindow();
  await page.locator('[data-testid="connection"][data-state="live"][data-ready="true"]').waitFor({ timeout: 20_000 });
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setBounds({ x: 20, y: 10, width: 1400, height: 1000 }));
  const access = await page.evaluate(() => window.ludynShell.getApiAccess());
  const api = async (method, route, body) => {
    const response = await fetch(access.baseUrl + route, { method, headers: { Authorization: `Bearer ${access.token}`, ...(body ? { 'Content-Type': 'application/json' } : {}) }, body: body ? JSON.stringify(body) : undefined });
    const text = await response.text();
    return text ? JSON.parse(text) : undefined;
  };
  await app.evaluate(({ dialog }, chosen) => {
    dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [chosen] });
  }, projectDir);
  await page.locator('[data-testid="add-project"]').click();
  await backToFirstScreen(page); // LUDYN seats a first member by itself: removed openly
// (scripts/lib/first-screen.mjs)
  const project = (await api('GET', '/projects')).items[0];
  await api('POST', `/projects/${project.id}/members`, { roleId: 'engineer', cli: 'claude-code', name: '風箏' });
  await api('POST', `/projects/${project.id}/run-sheet`, { name: 'build', command: 'echo ok' });

  await page.evaluate(() => {
    window.__clicks = [];
    window.addEventListener('click', (event) => {
      if (!window.__catching) return;
      window.__clicks.push(event.target.closest('[data-press-target]')?.getAttribute('data-press-target') ?? 'elsewhere');
      event.stopPropagation();
      event.preventDefault();
    }, true);
  });
  const catching = (on) => page.evaluate((value) => (window.__catching = value), on);
  const mark = (locator, name) => locator.evaluate((element, value) => element.setAttribute('data-press-target', value), name);
  const afterContent = (locator) => locator.evaluate((element) => getComputedStyle(element, '::after').content);

  /** Presses at (x, y), releases at (toX, toY), and says what was clicked and how the button looked while held. */
  const pressAt = async (locator, x, y, toX = x, toY = y) => {
    await page.evaluate(() => (window.__clicks = []));
    await page.mouse.move(x, y);
    await page.mouse.down();
    await sleep(120);
    const held = await locator.evaluate((element) => ({ transform: getComputedStyle(element).transform, after: getComputedStyle(element, '::after').content }));
    if (toX !== x || toY !== y) {
      await page.mouse.move(toX, toY, { steps: 4 });
      await sleep(40);
    }
    await page.mouse.up();
    await sleep(80);
    const clicks = await page.evaluate(() => window.__clicks);
    await page.mouse.move(5, 5);
    await sleep(350);
    return { clicks, held };
  };

  /** The moments of the shrink, 0 to 100% of it, at which the spot pressed is not the button. The shrink is made slow and set to each moment by hand. */
  const missedMidShrink = async (locator, x, y) => {
    await locator.evaluate((element) => (element.style.transitionDuration = '60s'));
    await page.mouse.move(x, y);
    await page.mouse.down();
    const missed = await locator.evaluate((element, [px, py]) => {
      const shrink = element.getAnimations().find((one) => one.transitionProperty === 'transform');
      if (!shrink) return ['no shrink'];
      shrink.pause();
      const at = [];
      for (let percent = 0; percent <= 100; percent += 5) {
        shrink.currentTime = 600 * percent;
        if (!element.contains(document.elementFromPoint(px, py))) at.push(percent);
      }
      shrink.cancel();
      element.style.transitionDuration = '';
      return at;
    }, [x, y]);
    await page.mouse.up();
    await page.mouse.move(5, 5);
    await sleep(350);
    return missed;
  };

  const rows = [];
  /** Every spot on one button must click. `outsideRounding` lists spots that are outside a rounded corner. */
  const edges = async (kind, locator, outsideRounding = []) => {
    await locator.waitFor({ timeout: 10_000 });
    await mark(locator, kind);
    await catching(true);
    const box = await locator.boundingBox();
    assert.equal(await afterContent(locator), 'none', `${kind}: no added layer before pressing`);
    const misses = [];
    for (const [where, dx, dy] of SPOTS) {
      const { clicks, held } = await pressAt(locator, box.x + dx, dy === null ? box.y + box.height / 2 : box.y + dy);
      const clicked = clicks.includes(kind);
      rows.push(`${kind} | ${Math.round(box.width)}x${Math.round(box.height)} | ${where} | ${clicked ? 'click' : 'NO CLICK'} | ${held.transform} | layer ${held.after}`);
      if (!clicked && !outsideRounding.includes(where)) misses.push(where);
    }
    const midShrink = await missedMidShrink(locator, box.x + 1, box.y + box.height / 2);
    rows.push(`${kind} | left 1px, let go during the shrink | missed at ${JSON.stringify(midShrink)} %`);
    assert.equal(await afterContent(locator), 'none', `${kind}: the added layer is gone after release`);
    await catching(false);
    assert.deepEqual(misses, [], `${kind}: presses that did not click`);
    assert.deepEqual(midShrink, [], `${kind}: let go at these % of the shrink, the left edge does not click`);
    return box;
  };

  // The commands page, opened whatever was open before (its sticker opens and closes it).
  const openDev = async () => {
    await toProject(page, 'kite-game');
    if (!(await page.locator('[data-testid="run-sheet-page"]').isVisible())) await page.locator('[data-testid="open-run-sheet"]').click();
    await page.locator('[data-testid="run-sheet-page"]').waitFor();
  };
  const kindsAndDrag = async (language) => {
    // ---- 1. the kinds of button --------------------------------------------------------------------------------------
    await openDev();
    await edges(`${language} primary button`, page.locator('[data-testid="run-sheet-add"]'));
    await edges(`${language} ordinary button`, page.locator('[data-testid="run-sheet-hand-over"]'));
    await edges(`${language} small button`, page.locator('[data-testid="run-sheet-run"]'));
    await page.locator('[data-testid="run-sheet-add"]').click();
    await page.locator('[data-testid="run-sheet-dialog"]').waitFor();
    await edges(`${language} dialog button`, page.locator('[data-testid="run-sheet-dialog"] [data-testid="run-sheet-save"]'));
    await page.keyboard.press('Escape');
    await page.locator('[data-testid="open-run-sheet"]').click();
    await toProjects(page);
    await page.locator('[data-testid="lobby-member"]').first().waitFor({ timeout: 10_000 });
    // The card's top-left corner 2px in is outside its rounded corner: not part of the card, pressed or not.
    await edges(`${language} member card`, page.locator('[data-testid="lobby-member"]').first(), ['corner 2px']);
    passed('press 1', `pressed 1-8 px inside the left edge and 2-5 px inside the corner, the primary, ordinary, small and dialog buttons and the member card all click (the card\'s corner outside its rounding excepted); the added layer is there only while pressed (${language})`);

    // ---- 2. pressed on one, released on the next: neither -------------------------------------------------------------
    await toProject(page, 'kite-game');
    await openDev();
    const run = page.locator('[data-testid="run-sheet-run"]');
    const edit = page.locator('[data-testid="run-sheet-edit"]');
    await mark(run, 'run');
    await mark(edit, 'edit');
    await catching(true);
    const a = await run.boundingBox();
    const b = await edit.boundingBox();
    const dragged = await pressAt(run, a.x + a.width / 2, a.y + a.height / 2, b.x + b.width / 2, b.y + b.height / 2);
    await catching(false);
    assert.deepEqual(dragged.clicks.filter((name) => name === 'run' || name === 'edit'), [], `pressed on 執行, released on 編輯: ${JSON.stringify(dragged.clicks)}`);
    passed('press 2', `pressed on "執行" and released on the middle of "編輯" (${Math.round(b.x - a.x - a.width)} px apart): neither clicks (${language})`);

  };
  const clipEdge = async (language) => {
    // ---- 5. a button at the edge of a clipping container ----------------------------------------------------------
    // Looked for on every top-bar page, the workspace and the lobby: a visible button whose left edge is within 2 px
    // of a container that clips (the left edge, as that is where the presses are made).
    const findClipped = () =>
      page.evaluate(() => {
        for (const old of document.querySelectorAll('[data-clip-found]')) old.removeAttribute('data-clip-found');
        for (const button of document.querySelectorAll('.button, .crewcard')) {
          const box = button.getBoundingClientRect();
          if (box.width === 0 || box.height === 0 || button.disabled) continue;
          for (let parent = button.parentElement; parent && parent !== document.body; parent = parent.parentElement) {
            const style = getComputedStyle(parent);
            if (style.overflowX === 'visible' && style.overflowY === 'visible') continue;
            const edge = parent.getBoundingClientRect();
            const gap = box.left - edge.left;
            if (gap >= 0 && gap <= 2 && box.top >= edge.top && box.bottom <= edge.bottom) {
              button.setAttribute('data-clip-found', '');
              return { button: button.getAttribute('data-testid') ?? button.className, container: parent.className, gap: Math.round(gap) };
            }
          }
        }
        return null;
      });
    const screens = [];
    let clipped = null;
    for (const sticker of ['open-progress', 'open-bench', 'open-shelf', 'open-team-board', 'open-git', 'open-run-sheet', 'open-quests', 'open-settings']) {
      const tab = page.locator(`[data-testid="${sticker}"]`);
      if ((await tab.count()) === 0) continue;
      if ((await tab.getAttribute('aria-current')) !== 'true') await tab.click();
      await sleep(800);
      screens.push(sticker);
      clipped = await findClipped();
      if (clipped) break;
      await tab.click();
      await sleep(500);
    }
    if (!clipped) {
      screens.push('workspace');
      clipped = await findClipped();
    }
    if (!clipped) {
      await toProjects(page);
      await sleep(800);
      screens.push('lobby');
      clipped = await findClipped();
    }
    if (clipped) {
      await edges(`${language} edge of a clipping container (${clipped.button})`, page.locator('[data-clip-found]').first());
      passed('press 1', `a button ${clipped.gap} px from the left edge of a clipping container (${clipped.container}) clicks at every spot (${language})`);
    } else {
      passed('press 1', `no visible button sits within 2 px of a clipping container's left edge on ${screens.join(', ')}: nothing of that kind to measure (${language})`);
    }

  };

  await kindsAndDrag('zh-TW');
  // ---- 4. motion off, and reduced motion ----------------------------------------------------------------------------
  const unchanged = async (label) => {
    const target = page.locator('[data-testid="run-sheet-hand-over"]');
    await mark(target, 'still');
    await catching(true);
    const box = await target.boundingBox();
    const inside = await pressAt(target, box.x + 3, box.y + box.height / 2);
    // Pressed inside, released 4 px outside the box: the browser's own behaviour is no click.
    const outside = await pressAt(target, box.x + 3, box.y + box.height / 2, box.x - 4, box.y + box.height / 2);
    await catching(false);
    assert.equal(inside.held.transform, 'none', `${label}: nothing shrinks`);
    assert.equal(inside.held.after, 'none', `${label}: nothing is added`);
    assert.ok(inside.clicks.includes('still'), `${label}: a press inside clicks`);
    assert.ok(!outside.clicks.includes('still'), `${label}: released outside the box, no click`);
  };
  await page.evaluate(() => (document.documentElement.dataset.motion = 'off'));
  await unchanged('motion off');
  await page.evaluate(() => delete document.documentElement.dataset.motion);
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await unchanged('reduced motion');
  await page.emulateMedia({ reducedMotion: 'no-preference' });
  passed('press 4', 'with motion off and with "reduce motion", a press neither shrinks nor adds anything: inside clicks, released 4 px outside does not');

  await clipEdge('zh-TW');

  // The same in English.
  await api('PATCH', '/settings?scope=global', { values: { 'language.interface': 'en' } });
  await page.waitForFunction(() => document.documentElement.lang === 'en', null, { timeout: 5000 });
  await sleep(500);
  await kindsAndDrag('en');
  await clipEdge('en');

  console.log('kind | size | where | click? | transform while held | added layer while held');
  for (const row of rows) console.log('  ' + row);
} catch (error) {
  exitCode = 1;
  console.error(error);
  await page?.screenshot({ path: path.join(shotsDir, 'failed.png') }).catch(() => undefined);
} finally {
  await app?.close().catch(() => undefined);
}
console.log(exitCode === 0 ? `All ${step} checks passed.` : 'FAILED');
process.exit(exitCode);
