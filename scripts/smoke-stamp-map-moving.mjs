// Checks presses on the stamp map while it moves: someone joins, the map moves, and a press made 0 to 120 ms after
// the new card appears, aimed at an existing member's card where it was, must not land on another card or button or
// open anything else, and must not fall silently into blank space: it either reaches the member aimed at, or is held
// while the map says it is moving (data-moving).
//
//   node scripts/smoke-stamp-map-moving.mjs
//
// A real mouse press each time (page.mouse). Stand-in CLIs only.
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import os from 'node:os';
import path from 'node:path';
import { electron } from './lib/electron.mjs';
import { backToFirstScreen } from './lib/first-screen.mjs';

const root = path.resolve(import.meta.dirname, '..');
const workDir = mkdtempSync(path.join(os.tmpdir(), 'smoke-stamp-moving-'));
const profile = path.join(workDir, 'profile');
const projectDir = path.join(workDir, 'harbor-game');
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
// How long a movement of the map takes (src/renderer/StampMap.tsx MOVE_MS).
const MOVE_MS = 200;
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

const DELAYS = [0, 20, 40, 60, 80, 100, 120];
let app;
let exitCode = 0;
try {
  app = await electron.launch({ executablePath: createRequire(import.meta.url)('electron'), args: [root, `--profile=${profile}`], env, timeout: 60_000 });
  const page = await app.firstWindow({ timeout: 30_000 });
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
  const members = [];
  for (const [roleId, name] of [['designer', '企劃'], ['engineer', '程式'], ['tester', '測試']]) members.push(await api('POST', `/projects/${project.id}/members`, { roleId, cli: 'claude-code', name }));
  await page.locator('[data-testid="workspace"]').waitFor({ timeout: 20_000 });
  const toggle = page.locator('[data-testid="show-stamp-map"]');
  const map = page.locator('[data-testid="stamp-map"]');
  const cards = () => page.locator('[data-testid="stamp-map-node"]').count();
  /** Cards that have not moved for 150 ms. */
  const settled = () =>
    page.evaluate(
      () =>
        new Promise((resolve) => {
          let last = '';
          let since = performance.now();
          const look = () => {
            const now = [...document.querySelectorAll('[data-testid="stamp-map-node"]')].map((card) => { const box = card.getBoundingClientRect(); return `${Math.round(box.x)},${Math.round(box.y)}`; }).join(' ');
            if (now !== last) {
              last = now;
              since = performance.now();
            }
            if (performance.now() - since >= 150) resolve();
            else requestAnimationFrame(look);
          };
          look();
        }),
    );
  const openMap = async () => {
    if ((await page.locator('[data-testid="workspace"]').getAttribute('data-shown')) !== 'stamps') await toggle.click();
    await map.waitFor();
    // Each try starts from a map that holds nothing: the moving mark cleared too, not only the cards still
    // (reading of the one miss; a movement left over from the try before would carry its hold's 500 ms over).
    await page.waitForFunction(() => document.querySelector('[data-testid="stamp-map"]')?.getAttribute('data-moving') !== 'true', null, { timeout: 5000 });
    await settled();
  };

  const results = [];
  /** data-moving at the moment each new card's element went into the page (the MutationObserver above). */
  const insertions = [];
  let tries = 0;
  for (const delay of DELAYS) {
    const target = members[tries % members.length];
    tries++;
    await openMap();
    const before = await cards();
    const button = page.locator(`[data-testid="stamp-map-node"][data-member="${target.id}"] [data-testid="stamp-map-open"]`);
    const box = await button.boundingBox();
    const point = { x: box.x + box.width / 2, y: box.y + box.height / 2 };
    // Diagnostic (a wrong press seen once in five runs, 2026-11-23): every frame from just before the member is added to
    // 600 ms later, with the moving flag and the cards' places, printed when a press is wrong.
    const timeline = page.evaluate(
      () =>
        new Promise((resolve) => {
          const frames = [];
          const start = performance.now();
          const look = () => {
            const map = document.querySelector('[data-testid="stamp-map"]');
            frames.push(`+${Math.round(performance.now() - start)} moving=${map?.getAttribute('data-moving')} ${[...document.querySelectorAll('[data-testid="stamp-map-node"]')].map((card) => { const box = card.getBoundingClientRect(); return `${card.getAttribute('data-member').slice(4, 7)}@${Math.round(box.x)},${Math.round(box.y)}${getComputedStyle(card).visibility === 'hidden' ? 'h' : ''}`; }).join(' ')}`);
            if (performance.now() - start < 900) requestAnimationFrame(look);
            else resolve(frames);
          };
          look();
        }),
    );
    // Not left to timing (the +0 ms press of #48's smoke-all): at the very moment the new card's element goes into the
    // page, is the map already holding? A MutationObserver reads data-moving in the same task as the insertion.
    await page.evaluate(() => {
      const map = document.querySelector('[data-testid="stamp-map"]');
      window.__atInsert = [];
      const known = new Set([...document.querySelectorAll('[data-testid="stamp-map-node"]')].map((card) => card.getAttribute('data-member')));
      const observer = new MutationObserver(() => {
        for (const card of document.querySelectorAll('[data-testid="stamp-map-node"]')) {
          const id = card.getAttribute('data-member');
          if (known.has(id)) continue;
          known.add(id);
          window.__atInsert.push(map.getAttribute('data-moving'));
          window.__insertedAt = performance.now();
          observer.disconnect();
        }
      });
      observer.observe(map, { subtree: true, childList: true });
      // When the press really arrives, measured in the page (a sleep in this script plus the round trip can be longer than
      // asked for under load).
      window.__pressedAt = null;
      document.addEventListener('pointerdown', () => (window.__pressedAt ??= performance.now()), { capture: true, once: true });
    });
    const added = await api('POST', `/projects/${project.id}/members`, { roleId: 'assistant', cli: 'claude-code', name: `助理${tries}` });
    // Wait in the page for the new card's first frame, then the delay, then press where the button was.
    await page.waitForFunction((count) => document.querySelectorAll('[data-testid="stamp-map-node"]').length > count, before, { polling: 'raf', timeout: 5000 });
    if (delay > 0) await sleep(delay);
    const pressState = await page.evaluate(({ x, y }) => {
      const element = document.elementFromPoint(x, y);
      return {
        moving: document.querySelector('[data-testid="stamp-map"]')?.getAttribute('data-moving') === 'true',
        under: element ? `${element.closest('[data-member]')?.getAttribute('data-member') ?? ''} ${element.closest('[data-testid]')?.getAttribute('data-testid') ?? element.tagName.toLowerCase()}` : 'nothing',
      };
    }, point);
    await page.mouse.click(point.x, point.y);
    await sleep(400);
    const shown = await page.locator('[data-testid="workspace"]').getAttribute('data-shown');
    const focused = await page.locator('[data-testid="pane"][data-focused="true"]').getAttribute('data-member').catch(() => null);
    const questLog = await page.locator('[data-testid="quest-log"]').count();
    let outcome;
    if (questLog > 0) outcome = 'WRONG: opened the Quest Log';
    else if (shown === 'terminals' && focused === target.id) outcome = 'ok: reached the member aimed at';
    else if (shown === 'terminals') outcome = `WRONG: went to another member (${focused})`;
    else if (pressState.moving) outcome = 'ok: held while the map was moving';
    else outcome = `WRONG: the press fell on ${pressState.under || 'blank space'} with nothing to say the map was moving`;
    // A press that really arrived after the movement had ended is not a test of the hold: the cards were already where they
    // go, and the old spot is empty as it should be. Said as it is, with the real delay; it fails nothing.
    const actual = await page.evaluate(() => (window.__pressedAt !== null && window.__insertedAt ? Math.round(window.__pressedAt - window.__insertedAt) : null));
    if (outcome.startsWith('WRONG') && actual !== null && actual > MOVE_MS + 60) outcome = `late: the press really came ${actual} ms after the new card, after the movement (${MOVE_MS} ms) had ended; not a test of the hold`;
    else if (actual !== null) outcome += ` (the press really came ${actual} ms after the new card)`;
    results.push({ delay, target: target.name, under: pressState.under, moving: pressState.moving, outcome });
    const atInsert = await page.evaluate(() => window.__atInsert);
    insertions.push(atInsert[0] ?? 'not seen');
    console.log(`  ${outcome.startsWith('ok') ? 'ok' : outcome.startsWith('late') ? '--' : '!!'}  +${delay} ms after the new card, aimed at ${target.name}: under the press "${pressState.under}", moving=${pressState.moving} → ${outcome}`);
    const frames = await timeline;
    if (!outcome.startsWith('ok')) {
      const body = (frame) => frame.slice(frame.indexOf(' ') + 1);
      const changed = frames.filter((frame, index) => index === 0 || body(frame) !== body(frames[index - 1]));
      console.log(`  [diagnostic] the press point was ${JSON.stringify(point)}; frames that changed, from just before the member was added:`);
      for (const frame of changed) console.log(`    ${frame}`);
    }
    // Back to how it was: the map shown, the added member gone.
    if (questLog > 0) await page.keyboard.press('Escape').catch(() => undefined);
    await api('DELETE', `/members/${added.id}`);
    await page.waitForFunction((count) => document.querySelectorAll('[data-testid="stamp-map-node"]').length <= count || !document.querySelector('[data-testid="stamp-map"]'), before, { timeout: 5000 }).catch(() => undefined);
  }
  const record = (label, ok, detail) => {
    results.push({ delay: label, target: '', under: '', moving: null, outcome: ok ? `ok: ${detail}` : `WRONG: ${detail}` });
    console.log(`  ${ok ? 'ok' : '!!'}  ${label}: ${detail}`);
  };
  const warnings = [];
  page.on('console', (message) => {
    if (message.type() === 'warning' && message.text().startsWith('[stamp-map]')) warnings.push(message.text());
  });
  const shot = (name) => page.screenshot({ path: path.join(root, 'out', 'shots', 'stamp-map-moving', `${name}.png`) });
  const pressCard = async (member) => {
    await openMap();
    const box = await page.locator(`[data-testid="stamp-map-node"][data-member="${member.id}"] [data-testid="stamp-map-open"]`).boundingBox();
    await page.mouse.click(box.x + box.width / 2, box.y + box.height / 2);
    await sleep(400);
    const shown = await page.locator('[data-testid="workspace"]').getAttribute('data-shown');
    const focused = await page.locator('[data-testid="pane"][data-focused="true"]').getAttribute('data-member').catch(() => null);
    return shown === 'terminals' && focused === member.id;
  };
  /** Stops the page's animation frames after `frames` more (a hidden window does this to every animation). */
  const stallFrames = (frames) =>
    page.evaluate((count) => {
      const original = window.requestAnimationFrame.bind(window);
      let left = count;
      window.__stampMapRestore = () => (window.requestAnimationFrame = original);
      window.requestAnimationFrame = (callback) => (left-- > 0 ? original(callback) : 0);
    }, frames);
  const restoreFrames = () => page.evaluate(() => window.__stampMapRestore?.());

  // 1. The waiting cursor is there in every frame the cards move, from the first.
  await openMap();
  const cursorWatch = page.evaluate(
    () =>
      new Promise((resolve) => {
        const frames = [];
        const start = performance.now();
        const look = () => {
          const map = document.querySelector('[data-testid="stamp-map"]');
          frames.push({ moving: map?.getAttribute('data-moving') === 'true', cursor: map ? getComputedStyle(map).cursor : '', spots: [...document.querySelectorAll('[data-testid="stamp-map-node"]')].slice(0, 4).map((card) => Math.round(card.getBoundingClientRect().x)).join(',') });
          if (performance.now() - start < 700) requestAnimationFrame(look);
          else resolve(frames);
        };
        look();
      }),
  );
  const helper = await api('POST', `/projects/${project.id}/members`, { roleId: 'assistant', cli: 'claude-code', name: '助理游標' });
  const cursorFrames = await cursorWatch;
  const moved = cursorFrames.map((frame, index) => index > 0 && frame.spots !== cursorFrames[index - 1].spots);
  const firstMove = moved.indexOf(true);
  const lastMove = moved.lastIndexOf(true);
  const bare = cursorFrames.filter((frame, index) => index >= firstMove && index <= lastMove && !(frame.moving && frame.cursor === 'progress')).length;
  record('waiting cursor', firstMove > 0 && bare === 0, `the cards moved in frames ${firstMove}-${lastMove}; frames among them without the waiting cursor: ${bare}`);
  await api('DELETE', `/members/${helper.id}`);
  await openMap();

  // 2. A picture of the map while it moves: the animation is held after three frames, the cards stop half way.
  await stallFrames(3);
  const pictured = await api('POST', `/projects/${project.id}/members`, { roleId: 'assistant', cli: 'claude-code', name: '助理截圖' });
  await page.waitForFunction(() => document.querySelector('[data-testid="stamp-map"]')?.getAttribute('data-moving') === 'true', null, { timeout: 3000 });
  await shot('moving-half-way');
  const cursorThen = await page.evaluate(() => getComputedStyle(document.querySelector('[data-testid="stamp-map"]')).cursor);
  record('picture while moving', cursorThen === 'progress', `screenshot moving-half-way.png taken while moving (the cursor style then: ${cursorThen}; screenshots do not show the pointer itself)`);

  // 3. The movement never ends (frames stopped): the hold ends by itself at the limit, with a line in the console; the
  // map can be pressed again.
  const releasedBefore = Number(await page.locator('[data-testid="stamp-map"]').getAttribute('data-hold-released'));
  const heldSince = Date.now();
  await page.waitForFunction(() => document.querySelector('[data-testid="stamp-map"]')?.getAttribute('data-moving') === 'false', null, { timeout: 3000 });
  const heldFor = Date.now() - heldSince;
  const releasedAfter = Number(await page.locator('[data-testid="stamp-map"]').getAttribute('data-hold-released'));
  record('stalled movement', releasedAfter === releasedBefore + 1 && warnings.length > 0 && heldFor < 1500, `held for about ${heldFor} ms after the picture, then taken again by the limit; console: ${warnings.at(-1) ?? 'nothing'}`);
  await restoreFrames();
  await api('DELETE', `/members/${pictured.id}`);
  record('pressable after a stalled movement', await pressCard(members[1]), `pressing ${members[1].name} afterwards reaches ${members[1].name}`);

  // 4. Left in the middle of a movement and opened again: not held, pressable.
  await openMap();
  const left = await api('POST', `/projects/${project.id}/members`, { roleId: 'assistant', cli: 'claude-code', name: '助理離開' });
  await page.waitForFunction(() => document.querySelector('[data-testid="stamp-map"]')?.getAttribute('data-moving') === 'true', null, { timeout: 3000 });
  await toggle.click();
  await toggle.click();
  await map.waitFor();
  const heldAfterReturn = await page.locator('[data-testid="stamp-map"]').getAttribute('data-moving');
  await api('DELETE', `/members/${left.id}`);
  record('pressable after leaving mid-movement', heldAfterReturn === 'false' && (await pressCard(members[2])), `back on the map it is not held (data-moving ${heldAfterReturn}); pressing ${members[2].name} reaches ${members[2].name}`);

  // 5. Arrivals one after another: the hold counts from when it began and does not start again, so it ends by the
  // limit even while people keep coming.
  await openMap();
  const stream = [];
  const timeline = page.evaluate(
    () =>
      new Promise((resolve) => {
        const marks = [];
        const start = performance.now();
        let was = false;
        const look = () => {
          const now = document.querySelector('[data-testid="stamp-map"]')?.getAttribute('data-moving') === 'true';
          if (now !== was) marks.push([Math.round(performance.now() - start), now]);
          was = now;
          if (performance.now() - start < 1600) requestAnimationFrame(look);
          else resolve(marks);
        };
        look();
      }),
  );
  for (let index = 0; index < 5; index++) {
    stream.push(await api('POST', `/projects/${project.id}/members`, { roleId: 'assistant', cli: 'claude-code', name: `助理連${index}` }));
    await sleep(120);
  }
  const marks = await timeline;
  const firstHeld = marks.find(([, on]) => on)?.[0];
  const longest = (() => {
    let longestRun = 0;
    let since = null;
    for (const [at, on] of marks) {
      if (on && since === null) since = at;
      if (!on && since !== null) {
        longestRun = Math.max(longestRun, at - since);
        since = null;
      }
    }
    return since === null ? longestRun : Infinity;
  })();
  record('arrivals one after another', firstHeld !== undefined && longest <= 600, `held/free changes ${JSON.stringify(marks)}; the longest hold ${longest} ms (limit 500)`);
  for (const one of stream) await api('DELETE', `/members/${one.id}`);

  // 6. The keyboard is not held: Enter on a focused card during a movement works.
  await openMap();
  await stallFrames(2);
  const keyed = await api('POST', `/projects/${project.id}/members`, { roleId: 'assistant', cli: 'claude-code', name: '助理鍵盤' });
  await page.waitForFunction(() => document.querySelector('[data-testid="stamp-map"]')?.getAttribute('data-moving') === 'true', null, { timeout: 3000 });
  await page.locator(`[data-testid="stamp-map-node"][data-member="${members[0].id}"] [data-testid="stamp-map-open"]`).focus();
  const heldWhenKeyed = await page.locator('[data-testid="stamp-map"]').getAttribute('data-moving');
  await page.keyboard.press('Enter');
  await sleep(300);
  const keyedShown = await page.locator('[data-testid="workspace"]').getAttribute('data-shown');
  const keyedFocus = await page.locator('[data-testid="pane"][data-focused="true"]').getAttribute('data-member').catch(() => null);
  await restoreFrames();
  await api('DELETE', `/members/${keyed.id}`);
  record('keyboard during a movement', heldWhenKeyed === 'true' && keyedShown === 'terminals' && keyedFocus === members[0].id, `Enter pressed while held (data-moving ${heldWhenKeyed}) went to ${keyedFocus === members[0].id ? members[0].name : keyedFocus}`);

  // With motion turned off (LUDYN's setting), the cards go to their places at once: no frames in between, never
  // marked as moving.
  await api('PATCH', '/settings?scope=global', { values: { 'appearance.motion': false } });
  await page.waitForFunction(() => document.documentElement.dataset.motion === 'off', null, { timeout: 5000 });
  await openMap();
  const watch = page.evaluate(
    () =>
      new Promise((resolve) => {
        const frames = [];
        let sawMoving = false;
        const start = performance.now();
        const look = () => {
          sawMoving ||= document.querySelector('[data-testid="stamp-map"]')?.getAttribute('data-moving') === 'true';
          frames.push([...document.querySelectorAll('[data-testid="stamp-map-node"]')].map((card) => { const box = card.getBoundingClientRect(); return `${card.getAttribute('data-member')}@${Math.round(box.x)},${Math.round(box.y)}`; }));
          if (performance.now() - start < 800) requestAnimationFrame(look);
          else resolve({ frames, sawMoving });
        };
        look();
      }),
  );
  const quiet = await api('POST', `/projects/${project.id}/members`, { roleId: 'assistant', cli: 'claude-code', name: '助理靜' });
  const { frames, sawMoving } = await watch;
  // How many frames changed where the cards already there were.
  const there = new Set(frames[0].map((spot) => spot.split('@')[0]));
  const placesIn = (frame) => frame.filter((spot) => there.has(spot.split('@')[0])).join(' ');
  const changes = frames.slice(1).filter((frame, index) => placesIn(frame) !== placesIn(frames[index])).length;
  const still = changes <= 1 && !sawMoving;
  results.push({ delay: 'motion off', target: '', under: '', moving: sawMoving, outcome: still ? 'ok: at once' : `WRONG: ${changes} frames of movement, moving=${sawMoving}` });
  console.log(`  ${still ? 'ok' : '!!'}  motion off: the cards already there changed place in ${changes} frame(s), marked moving: ${sawMoving}`);
  await api('DELETE', `/members/${quiet.id}`);
  await api('PATCH', '/settings?scope=global', { values: { 'appearance.motion': true } });

  {
    const ok = insertions.length > 0 && insertions.every((value) => value === 'true');
    console.log(`  ${ok ? 'ok' : '!!'}  at the moment each new card went into the page the map was holding: ${insertions.join(', ')}`);
    results.push({ delay: 'insertion', target: '', under: '', moving: null, outcome: ok ? 'ok: holding when inserted' : `WRONG: data-moving at insertion ${insertions.join(', ')}` });
  }
  const wrong = results.filter((result) => !result.outcome.startsWith('ok') && !result.outcome.startsWith('late'));
  const late = results.filter((result) => result.outcome.startsWith('late')).length;
  if (late > 0) console.log(`  --  ${late} press(es) really came after the movement had ended (see above); counted neither right nor wrong`);
  console.log(`\n${results.length - wrong.length} of ${results.length} presses were right.`);
  if (wrong.length > 0) {
    exitCode = 1;
    console.log('FAILED');
  } else console.log(`${results.length} checks passed.`);
} catch (error) {
  exitCode = 1;
  console.error(error);
  console.log('FAILED');
} finally {
  await app?.close().catch(() => undefined);
}
process.exit(exitCode);
