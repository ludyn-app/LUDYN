// Checks the stamp map (#34) in the real app: the entry pressed with a real mouse in both languages, a hand-over drawn
// as a line within a second, the stamps of a line, a member who needs you, a split, a new member, you in the middle
// with straight lines, and no re-layout under a held mouse button. Members' tool calls go through the development route
// (the same tools the CLIs call). CLIs are stand-ins only.
//
//   node scripts/smoke-stamp-map.mjs [--shots <folder>]

import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import os from 'node:os';
import path from 'node:path';
import { parseArgs } from 'node:util';
import { electron } from './lib/electron.mjs';
import { backToFirstScreen } from './lib/first-screen.mjs';

const root = path.resolve(import.meta.dirname, '..');
const { values: options } = parseArgs({ options: { shots: { type: 'string' } } });
const shotsDir = path.resolve(root, options.shots ?? path.join(os.tmpdir(), 'ludyn-stamp-map-shots'));
mkdirSync(shotsDir, { recursive: true });
const workDir = mkdtempSync(path.join(os.tmpdir(), 'smoke-stamp-map-'));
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

let step = 0;
const passed = (condition, text) => console.log(`  ok ${String(++step).padStart(2)}  [${condition}] ${text}`);
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
async function until(read, accept, what, timeoutMs = 10_000) {
  const deadline = Date.now() + timeoutMs;
  let last;
  do {
    last = await read();
    if (accept(last)) return last;
    await sleep(50);
  } while (Date.now() < deadline);
  throw new Error(`Timed out waiting for ${what}. Last: ${JSON.stringify(last)}`);
}

let app;
let page;
let exitCode = 0;
try {
  app = await electron.launch({ executablePath: createRequire(import.meta.url)('electron'), args: [root, `--profile=${profile}`], env, timeout: 60_000 });
  page = await app.firstWindow({ timeout: 30_000 });
  await page.locator('[data-testid="connection"][data-state="live"][data-ready="true"]').waitFor({ timeout: 20_000 });
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setBounds({ x: 20, y: 10, width: 1400, height: 1000 }));
  const access = await page.evaluate(() => window.ludynShell.getApiAccess());
  const api = async (method, route, body) => {
    const response = await fetch(access.baseUrl + route, { method, headers: { Authorization: `Bearer ${access.token}`, ...(body ? { 'Content-Type': 'application/json' } : {}) }, body: body ? JSON.stringify(body) : undefined });
    const text = await response.text();
    return text ? JSON.parse(text) : undefined;
  };
  const tool = async (member, name, body) => (await api('POST', `/members/${member.id}/tools/${name}`, body)).result;
  await app.evaluate(({ dialog }, chosen) => {
    dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [chosen] });
  }, projectDir);
  await page.locator('[data-testid="add-project"]').click();
  await backToFirstScreen(page); // LUDYN seats a first member by itself: removed openly
// (scripts/lib/first-screen.mjs)
  const project = (await api('GET', '/projects')).items[0];
  const planner = await api('POST', `/projects/${project.id}/members`, { roleId: 'designer', cli: 'claude-code', name: '企劃' });
  const coder = await api('POST', `/projects/${project.id}/members`, { roleId: 'engineer', cli: 'claude-code', name: '程式' });
  const tester = await api('POST', `/projects/${project.id}/members`, { roleId: 'tester', cli: 'claude-code', name: '測試' });
  await page.locator('[data-testid="workspace"]').waitFor({ timeout: 20_000 });
  await api('PUT', '/lines', { fromMemberId: planner.id, toMemberId: coder.id, mode: 'direct' });
  await api('PUT', '/lines', { fromMemberId: planner.id, toMemberId: tester.id, mode: 'direct' });
  const first = await api('POST', `/members/${planner.id}/quests`, { title: '存檔系統', text: '做存檔' });

  /**
   * Waits until no card has moved for 150 ms and every card can be seen: measure and press only on a map that is
   * still. A card React Flow has not measured yet is hidden, and its position then is not where it will be shown
   * (follow-up correction: that is what step 2 once measured).
   */
  const settled = () =>
    page.evaluate(
      () =>
        new Promise((resolve) => {
          let last = '';
          let since = performance.now();
          const began = performance.now();
          const look = () => {
            const cards = [...document.querySelectorAll('[data-testid="stamp-map-node"]')];
            const now = cards.map((card) => { const box = card.getBoundingClientRect(); return `${Math.round(box.x)},${Math.round(box.y)}`; }).join(' ');
            // No cards (the map not open yet) is nothing to wait for; cards that are there must all be seen.
            const allSeen = cards.every((card) => getComputedStyle(card).visibility !== 'hidden');
            if (now !== last) {
              last = now;
              since = performance.now();
            }
            // At most 5 s: a map that never settles fails at the step after, with its own message, instead of hanging.
            if ((allSeen && performance.now() - since >= 150) || performance.now() - began > 5000) resolve();
            else requestAnimationFrame(look);
          };
          look();
        }),
    );
  /** A real mouse press in the middle of an element, once the map is still. */
  const press = async (locator) => {
    await settled();
    const box = await locator.boundingBox();
    await page.mouse.click(box.x + box.width / 2, box.y + box.height / 2);
  };
  /** A real mouse press on a line itself, a third of the way from its end (a box's middle may be near another line). */
  const pressLine = async (locator) => {
    await settled();
    const point = await locator.locator('path.react-flow__edge-interaction').evaluate((line) => {
      const at = line.getPointAtLength(line.getTotalLength() * 0.66);
      const screen = new DOMPoint(at.x, at.y).matrixTransform(line.getScreenCTM());
      return { x: screen.x, y: screen.y };
    });
    await page.mouse.click(point.x, point.y);
  };
  const map = page.locator('[data-testid="stamp-map"]');
  const node = (member) => map.locator(`[data-testid="stamp-map-node"][data-member="${member}"]`);
  const edge = (from, to) => map.locator(`.react-flow__edge[aria-label="${from} → ${to}"]`);

  // ---- the entry, pressed with a real mouse --------------------------------------------------------------------------
  console.log('The entry');
  assert.equal(await page.locator('[data-testid="show-stamp-map"]').innerText(), '足跡圖');
  await press(page.locator('[data-testid="show-stamp-map"]'));
  await map.waitFor({ timeout: 5000 });
  assert.equal(await page.locator('[data-testid="workspace"]').getAttribute('data-shown'), 'stamps');
  await until(() => map.locator('[data-testid="stamp-map-node"]').count(), (count) => count === 4, 'you and three members');
  passed('stamp-map 3', 'pressing "足跡圖" with a real mouse shows the stamp map: you and the three members');

  // ---- you in the middle, members around you, straight lines -----------------------------------------------------------
  const centre = async (locator) => {
    const box = await locator.boundingBox();
    return { x: box.x + box.width / 2, y: box.y + box.height / 2 };
  };
  // The view fits everyone a moment after it opens: measure once no card has moved for 150 ms.
  await settled();
  const you = await centre(node('boss'));
  const around = await Promise.all([planner, coder, tester].map((member) => centre(node(member.id))));
  const xs = around.map((point) => point.x);
  const ys = around.map((point) => point.y);
  const inMiddle = you.x > Math.min(...xs) && you.x < Math.max(...xs) && you.y > Math.min(...ys) && you.y < Math.max(...ys);
  if (!inMiddle) {
    // Diagnostic (seen once in 11 runs): do the cards settle a moment later, and how?
    const frames = await page.evaluate(
      () =>
        new Promise((resolve) => {
          const list = [];
          const start = performance.now();
          const look = () => {
            list.push([Math.round(performance.now() - start), [...document.querySelectorAll('[data-testid="stamp-map-node"]')].map((card) => { const box = card.getBoundingClientRect(); return `${card.getAttribute('data-member').slice(0, 8)}@${Math.round(box.x + box.width / 2)},${Math.round(box.y + box.height / 2)}`; }).join(' ')]);
            if (performance.now() - start < 1500) requestAnimationFrame(look);
            else resolve(list);
          };
          look();
        }),
    );
    const changes = frames.filter((frame, index) => index === 0 || frame[1] !== frames[index - 1][1]);
    console.log(`[diagnostic] "you" not in the middle when measured; the cards over the next 1.5 s (only frames that changed):\n${changes.map(([t, spots]) => `  +${t} ms ${spots}`).join('\n')}`);
  }
  assert.ok(inMiddle, `you in the middle: ${JSON.stringify({ you, around })}`);
  assert.ok(around[0].y < you.y && Math.abs(around[0].x - you.x) < 4, 'the first member straight above you');
  passed('stamp-map 2', 'you in the middle, the first member straight above, the others around you');

  // ---- a hand-over is a line within a second ------------------------------------------------------------
  console.log('Lines');
  const handedAt = Date.now();
  await tool(planner, 'hand_over', { quest_id: first.id, to: '程式', kind: 'pass', note: '規格在 docs/save.md\n請照做' });
  await edge('企劃', '程式').waitFor({ timeout: 5000 });
  const tookMs = Date.now() - handedAt;
  assert.ok(tookMs < 1000, `drawn within a second (${tookMs} ms)`);
  const d = await edge('企劃', '程式').locator('path.react-flow__edge-path').getAttribute('d', { timeout: 3000 });
  assert.match(d, /^M[\d.\s,-]+L[\d.\s,-]+$/, `a straight line, not a bent one: ${d}`);
  passed('stamp-map 1', `企劃 hands a quest to 程式: a straight line 企劃 → 程式 appears in ${tookMs} ms`);

  // The direction at a glance: the arrowhead is at least 12 px each way at 100%, no card covers any part of it, and the
  // point under its middle is the arrow itself.
  const arrow = await edge('企劃', '程式').locator('[data-testid="stamp-map-arrow"]').evaluate((head) => {
    const box = head.getBoundingClientRect();
    const cards = [...document.querySelectorAll('[data-testid="stamp-map-node"]')].map((card) => card.getBoundingClientRect());
    const overlaps = cards.filter((card) => box.left < card.right && card.left < box.right && box.top < card.bottom && card.top < box.bottom).length;
    // The triangle's centroid (its box's middle may fall outside a slanted triangle), in screen pixels.
    const corners = head.getAttribute('d').match(/-?[\d.]+,-?[\d.]+/g).map((pair) => pair.split(',').map(Number));
    const matrix = head.getScreenCTM();
    const centroid = new DOMPoint(corners.reduce((sum, [x]) => sum + x, 0) / 3, corners.reduce((sum, [, y]) => sum + y, 0) / 3).matrixTransform(matrix);
    const under = document.elementFromPoint(centroid.x, centroid.y);
    const zoom = document.querySelector('.react-flow__viewport')?.style.transform ?? '';
    return { width: Math.round(box.width), height: Math.round(box.height), overlaps, underIsArrow: under === head || head.contains(under), zoom };
  });
  assert.match(arrow.zoom, /scale\(1\)/, `measured at 100%: ${arrow.zoom}`);
  assert.ok(Math.max(arrow.width, arrow.height) >= 12 && Math.min(arrow.width, arrow.height) >= 8, `big enough: ${JSON.stringify(arrow)}`);
  assert.equal(arrow.overlaps, 0, `no card covers it: ${JSON.stringify(arrow)}`);
  assert.ok(arrow.underIsArrow, 'the point at its centroid is the arrow');
  await page.screenshot({ path: path.join(shotsDir, '00-arrow-zh.png') });
  passed('stamp-map', `the arrowhead at 100% is ${arrow.width}×${arrow.height} px (at least 12 by 8), no card covers it, and its middle is the arrow itself`);

  // The stamps of that line.
  await pressLine(edge('企劃', '程式'));
  const panel = page.locator('[data-testid="stamp-map-stamps"]');
  await panel.waitFor({ timeout: 3000 });
  assert.equal(await panel.locator('h3').innerText(), '足跡');
  assert.match(await panel.locator('.stampmap__between').innerText(), /企劃和程式之間|程式和企劃之間/);
  assert.match(await panel.innerText(), /規格在 docs\/save\.md\s+請照做/);
  assert.match(await panel.locator('[data-testid="stamp-map-line"]').first().innerText(), /有直通線/);
  await page.screenshot({ path: path.join(shotsDir, '01-stamps-zh.png') });
  passed('stamp-map 3', 'pressing the line opens "足跡": the hand-over with its full note, and that 企劃 → 程式 has a direct line');

  // ---- a member who needs you ---------------------------------------------------------------------------
  await tool(coder, 'hand_over', { quest_id: first.id, to: 'boss', kind: 'ask', note: '存檔要加密嗎？' });
  await until(() => node(coder.id).getAttribute('data-needs'), (value) => value === 'true', '程式 needing you', 3000);
  assert.equal(await node(coder.id).locator('[data-testid="stamp-map-need"]').getAttribute('data-kind'), 'reply');
  await edge('程式', '你').waitFor({ timeout: 3000 });
  await page.screenshot({ path: path.join(shotsDir, '02-needs-you-zh.png') });
  passed('stamp-map 2', '程式 asks you: its node is marked "需要你 / 等你回話", and a line 程式 → 你 appears');

  // A quest ticket opens the Quest Log at that quest. After 程式 asked you, the quest is in your
  // hands: its ticket hangs on you.
  await press(node('boss').locator(`[data-testid="stamp-map-quest"][data-quest="${first.id}"]`));
  await page.locator('[data-testid="quest-detail"]').waitFor({ timeout: 5000 });
  assert.equal(await page.locator('[data-testid="quest-detail-title"]').innerText(), '存檔系統');
  assert.equal(await page.locator(`[data-testid="quest-row"][data-quest="${first.id}"]`).getAttribute('data-open'), 'true');
  assert.ok(await page.locator(`[data-testid="quest-row"][data-quest="${first.id}"]`).isVisible(), 'its row is in view');
  await page.locator('[data-testid="open-crew"]').click();
  await map.waitFor({ timeout: 5000 });
  passed('stamp-map', 'pressing the ticket "存檔系統" (now in your hands) opens the Quest Log with that quest open and in view; closing it comes back to the map');

  // ---- a split, a new member ------------------------------------------------------------------
  const second = await api('POST', `/members/${planner.id}/quests`, { title: '設定頁', text: '做設定頁' });
  const splitAt = Date.now();
  await tool(planner, 'split_up', { quest_id: second.id, parts: [{ to: '程式', title: '設定頁畫面', note: '畫面' }, { to: '測試', title: '設定頁測試', note: '測試' }] });
  await edge('企劃', '測試').waitFor({ timeout: 3000 });
  const splitMs = Date.now() - splitAt;
  assert.ok(splitMs < 1000, `the split drawn within a second (${splitMs} ms)`);
  passed('stamp-map 3a', `企劃 splits a quest to 程式 and 測試: the lines appear in ${splitMs} ms`);

  const positions = () => map.locator('[data-testid="stamp-map-node"]').evaluateAll((nodes) => nodes.map((one) => { const r = one.getBoundingClientRect(); return `${one.dataset.member}@${Math.round(r.x)},${Math.round(r.y)}`; }).sort());
  // A member added while the mouse is held on the map: nothing moves until the release.
  const before = await positions();
  const pane = await map.locator('.react-flow__pane').boundingBox();
  await page.mouse.move(pane.x + 20, pane.y + pane.height - 20);
  await page.mouse.down();
  const addedAt = Date.now();
  const artist = await api('POST', `/projects/${project.id}/members`, { roleId: 'artist', cli: 'claude-code', name: '美術' });
  await sleep(1200);
  const held = await positions();
  await page.mouse.up();
  await node(artist.id).waitFor({ timeout: 3000 });
  const addedMs = Date.now() - addedAt;
  assert.deepEqual(held.filter((entry) => !entry.startsWith(artist.id)), before, 'nothing moved while the mouse was held');
  passed('stamp-map 2', 'a member added while the mouse is held on the map: no node moves until the release');
  // And without holding: the new member appears within a second.
  const another = Date.now();
  const writer = await api('POST', `/projects/${project.id}/members`, { roleId: 'assistant', cli: 'claude-code', name: '助理' });
  await node(writer.id).waitFor({ timeout: 3000 });
  const anotherMs = Date.now() - another;
  assert.ok(anotherMs < 1000, `new member within a second (${anotherMs} ms)`);
  passed('stamp-map 3b', `a new member appears as a node in ${anotherMs} ms (the held one appeared after the release, ${addedMs} ms in all)`);

  // ---- pressing the member who needs you goes to them -------------------------------------------------------------
  // Diagnostic: where the press landed and what was there, in case it misses.
  const opener = node(coder.id).locator('[data-testid="stamp-map-open"]');
  await settled();
  const pressBox = await opener.boundingBox();
  const pressPoint = { x: pressBox.x + pressBox.width / 2, y: pressBox.y + pressBox.height / 2 };
  const underBefore = await page.evaluate(({ x, y }) => {
    const element = document.elementFromPoint(x, y);
    return element ? `${element.tagName.toLowerCase()} ${element.getAttribute('data-testid') ?? ''} ${(element.closest('[data-member]')?.getAttribute('data-member')) ?? ''}`.trim() : 'nothing';
  }, pressPoint);
  const pressedAt = Date.now();
  await page.mouse.click(pressPoint.x, pressPoint.y);
  try {
    await until(() => page.locator('[data-testid="workspace"]').getAttribute('data-shown'), (value) => value === 'terminals', 'back to the terminals', 3000);
  } catch (error) {
    const boxNow = await opener.boundingBox().catch(() => null);
    console.log(
      [
        '[diagnostic] the press did not go back to the terminals:',
        `  pressed at ${JSON.stringify(pressPoint)} (the button's box then ${JSON.stringify(pressBox)}); under that point just before: ${underBefore}`,
        `  the button's box ${Date.now() - pressedAt} ms later: ${JSON.stringify(boxNow)}`,
        `  view now: ${await page.locator('[data-testid="workspace"]').getAttribute('data-shown')}; focus on: ${await page.evaluate(() => `${document.activeElement?.tagName.toLowerCase()} ${document.activeElement?.getAttribute('data-testid') ?? ''}`)}`,
        `  selected member now: ${await page.evaluate(() => document.querySelector('[data-testid="lineup"] [aria-current="true"], [data-testid="lineup"] [data-focused="true"]')?.closest('[data-member]')?.getAttribute('data-member') ?? 'none seen')} (程式 is ${coder.id})`,
      ].join('\n'),
    );
    throw error;
  }
  await page.locator(`[data-testid="pane"][data-member="${coder.id}"]`).waitFor({ timeout: 5000 });
  passed('stamp-map 2', 'pressing 程式 on the map goes to 程式 in the workspace, as the lineup card does');

  // ---- English -------------------------------------------------------------------------------------------------------
  await api('PATCH', '/settings?scope=global', { values: { 'language.interface': 'en' } });
  await page.waitForFunction(() => document.documentElement.lang === 'en', null, { timeout: 5000 });
  assert.equal(await page.locator('[data-testid="show-stamp-map"]').innerText(), 'Stamp Map');
  await press(page.locator('[data-testid="show-stamp-map"]'));
  await map.waitFor({ timeout: 5000 });
  await pressLine(edge('企劃', '測試'));
  await panel.waitFor({ timeout: 3000 });
  assert.equal(await panel.locator('h3').innerText(), 'Stamps');
  await page.screenshot({ path: path.join(shotsDir, '03-stamps-en.png') });
  passed('stamp-map 3', 'in English the entry "Stamp Map" pressed with a real mouse shows the map; the line\'s panel is "Stamps"');
} catch (error) {
  exitCode = 1;
  console.error(error);
  console.error('edges at failure:', await page?.locator('.react-flow__edge').evaluateAll((all) => all.map((g) => g.getAttribute('aria-label') + ' ' + g.querySelectorAll('path').length)).catch(() => 'n/a'));
  await page?.screenshot({ path: path.join(shotsDir, 'failed.png') }).catch(() => undefined);
} finally {
  await app?.close().catch(() => undefined);
}
console.log(exitCode === 0 ? `All ${step} checks passed. Screenshots: ${shotsDir}` : 'FAILED');
process.exit(exitCode);
