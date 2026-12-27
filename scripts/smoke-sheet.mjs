// Checks the worksheet's second version in the real app (questions 4, 6, 7): heavy items, wet ink, the waiting tray
// and the quest order it follows.
//
//   node scripts/smoke-sheet.mjs [--shots <folder>]
//
// CLIs are stand-ins only: the fake Claude Code holds a permission request until LUDYN answers, as the real one does.

import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import os from 'node:os';
import path from 'node:path';
import { parseArgs } from 'node:util';
import { electron } from './lib/electron.mjs';
import { backToFirstScreen } from './lib/first-screen.mjs';
import { deskAsList } from './lib/new-look.mjs';
import { enterIn } from './lib/terminal-keys.mjs';

const root = path.resolve(import.meta.dirname, '..');
const { values: options } = parseArgs({ options: { shots: { type: 'string' } } });
const shotsDir = path.resolve(root, options.shots ?? path.join(os.tmpdir(), 'ludyn-sheet-shots'));
mkdirSync(shotsDir, { recursive: true });
const workDir = mkdtempSync(path.join(os.tmpdir(), 'smoke-sheet-'));
const profile = path.join(workDir, 'profile');
const projectDir = path.join(workDir, 'lantern-game');
mkdirSync(projectDir, { recursive: true });
spawnSync('git', ['init', '-q', '-b', 'main'], { cwd: projectDir });
writeFileSync(path.join(projectDir, 'package.json'), JSON.stringify({ scripts: { build: 'tsc' } }));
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
    await sleep(120);
  } while (Date.now() < deadline);
  throw new Error(`Timed out waiting for ${what}. Last: ${JSON.stringify(last)}`);
}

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
  // The first screen seats a member by itself; it is removed so the first screen this smoke checks is back.
  await backToFirstScreen(page);
  const project = (await api('GET', '/projects')).items[0];
  const member = await api('POST', `/projects/${project.id}/members`, { roleId: 'engineer', cli: 'claude-code', name: '燈籠', start: true });
  const pane = page.locator(`[data-testid="pane"][data-member="${member.id}"]`);
  await pane.locator('.xterm-helper-textarea').waitFor({ state: 'attached', timeout: 20_000 });
  const terminalText = () =>
    pane.locator('[data-testid="terminal"]').evaluate((element) => {
      const buffer = element.terminal.buffer.active;
      const lines = [];
      for (let index = 0; index < buffer.length; index++) lines.push(buffer.getLine(index).translateToString(true));
      return lines.join('\n');
    });
  await until(terminalText, (text) => text.includes('READY'), 'the stand-in CLI to be ready', 20_000);
  const typeInTerminal = async (line) => {
    await enterIn(page, pane, line);
  };

  // ---- heavy items ---------------------------------------------------------------------------------------------------
  console.log('Heavy items');
  await typeInTerminal('start');
  await typeInTerminal('permission rm -rf build');
  const slip = pane.locator('[data-testid="clearance-slip"][data-heavy="true"]');
  await slip.waitFor({ timeout: 10_000 });
  assert.equal(await slip.locator('[data-testid="clearance-heavy"]').innerText(), '重件');
  assert.match(await slip.locator('[data-testid="clearance-heavy-why"]').innerText(), /會刪掉東西/);
  assert.equal(await slip.locator('[data-testid="clearance-allow"]').innerText(), '長按批准');
  await page.screenshot({ path: path.join(shotsDir, '01-heavy-slip.png') });
  passed('sheet 2', 'a delete is a heavy item: marked "重件" with its reason, and the button says "長按批准"');

  const allow = slip.locator('[data-testid="clearance-allow"]');
  const box = await allow.boundingBox();
  const middle = [box.x + box.width / 2, box.y + box.height / 2];
  // A short press, and a click: nothing is allowed; a line says how it works.
  await page.mouse.move(...middle);
  await page.mouse.down();
  await sleep(300);
  await page.mouse.up();
  await allow.click();
  await slip.locator('[data-testid="clearance-allow-hint"]').waitFor({ timeout: 3000 });
  await sleep(600);
  const after = await allow.boundingBox();
  assert.deepEqual([after.x, after.y], [box.x, box.y], 'the line does not push the button from under the pointer');
  assert.equal(await slip.count(), 1, 'still waiting after a short press and a click');
  assert.ok(!(await terminalText()).includes('permission -> allow'));
  // Enter tapped on the focused button: nothing either.
  await allow.focus();
  await page.keyboard.press('Enter');
  await sleep(600);
  assert.equal(await slip.count(), 1, 'still waiting after Enter was tapped');
  passed('sheet 2', 'a short press, a click and a tapped Enter do not allow a heavy item; a line says it is held for 0.8 s');

  // Held with the mouse for a second: allowed.
  await page.mouse.move(...middle);
  await page.mouse.down();
  await sleep(1000);
  await page.mouse.up();
  await until(terminalText, (text) => text.includes('permission -> allow'), 'the CLI to be told allow', 8000);
  await pane.locator('[data-testid="ruling-strip"][data-kind="permission"]').first().waitFor({ timeout: 5000 });
  passed('sheet 2', 'held with the mouse for a second, the heavy item is allowed and the CLI is told so');

  // Held with Enter: allowed as well.
  await typeInTerminal('permission git push --force');
  const second = pane.locator('[data-testid="clearance-slip"][data-heavy="true"]');
  await second.waitFor({ timeout: 10_000 });
  assert.match(await second.locator('[data-testid="clearance-heavy-why"]').innerText(), /強制推送/);
  await second.locator('[data-testid="clearance-allow"]').focus();
  await page.keyboard.down('Enter');
  await sleep(1000);
  await page.keyboard.up('Enter');
  await until(terminalText, (text) => text.split('permission -> allow').length - 1 === 2, 'the second allow', 8000);
  passed('sheet 2', 'a forced push is heavy too ("強制推送"); held with Enter for a second, it is allowed');

  // ---- wet ink ------------------------------------------------------------------------------------------------------
  console.log('Wet ink');
  const allows = async () => (await terminalText()).split('permission -> allow').length - 1;
  const denies = async () => (await terminalText()).split('permission -> deny').length - 1;
  await typeInTerminal('permission npm run build');
  const inkCard = pane.locator('[data-testid="clearance-slip"][data-heavy="false"]');
  await inkCard.waitFor({ timeout: 10_000 });
  const allowedBefore = await allows();
  await inkCard.locator('[data-testid="clearance-allow"]').click();
  const ink = pane.locator('[data-testid="ink-slip"]');
  await ink.waitFor({ timeout: 3000 });
  assert.match(await ink.locator('[data-testid="ink-left"]').innerText(), /還有 1\.\d 秒可以收回/);
  assert.equal(await page.evaluate(() => document.activeElement?.getAttribute('data-testid')), 'ink-slip', 'the keyboard is on the stamped slip');
  await page.screenshot({ path: path.join(shotsDir, '02-wet-ink.png') });
  await page.keyboard.press('Escape');
  await inkCard.waitFor({ timeout: 3000 });
  await sleep(2000);
  assert.equal(await allows(), allowedBefore, 'taken back with Esc: nothing went to the CLI, even after the ink would have dried');
  passed('sheet 3', 'stamped: "墨未乾" with about 1.5 s left and the keyboard on the slip; Esc takes it back and nothing reaches the CLI');

  await inkCard.locator('[data-testid="clearance-deny"]').click();
  await ink.waitFor({ timeout: 3000 });
  const pressedAt = Date.now();
  await page.keyboard.press('Enter');
  await until(denies, (count) => count === 1, 'the deny sent at once', 3000);
  const tookMs = Date.now() - pressedAt;
  assert.ok(tookMs < 1200, `sent at once with Enter (${tookMs} ms)`);
  passed('sheet 3', `Enter on the stamped slip sends it at once (the CLI had it ${tookMs} ms later, before the ink would have dried)`);

  await typeInTerminal('permission npm run build');
  await inkCard.waitFor({ timeout: 10_000 });
  const before = await allows();
  const clickedAt = Date.now();
  await inkCard.locator('[data-testid="clearance-allow"]').click();
  await until(allows, (count) => count === before + 1, 'the allow after the ink dried', 5000);
  const dryMs = Date.now() - clickedAt;
  assert.ok(dryMs >= 1400, `sent when the ink was dry (${dryMs} ms)`);
  passed('sheet 3', `left alone, it goes to the CLI when the ink is dry (${dryMs} ms after the click)`);

  await typeInTerminal('permission rm -rf old');
  const heavyInk = pane.locator('[data-testid="clearance-slip"][data-heavy="true"]');
  await heavyInk.waitFor({ timeout: 10_000 });
  // The card stands above the message box, its button in sight wherever the page above is scrolled to (the conversation
  // pages); the terminal lifted covers it: then the tab says that it waits, and takes the user to its button.
  const tab = pane.locator('[data-testid="waiting-tab"]');
  const buttonInView = () => heavyInk.locator('[data-testid="clearance-allow"]').evaluate((button) => {
    const box = button.getBoundingClientRect();
    if (box.width === 0) return false;
    const there = document.elementFromPoint(box.left + box.width / 2, box.top + box.height / 2);
    return box.bottom <= innerHeight && (there === button || button.contains(there));
  }).catch(() => false);
  for (const end of ['top', 'bottom']) {
    await pane.locator('[data-testid="talk"]').evaluate((list, to) => (list.scrollTop = to === 'top' ? 0 : list.scrollHeight), end);
    await sleep(200);
    assert.equal(await buttonInView(), true, `the button in view with the page at its ${end}`);
  }
  assert.equal(await tab.count(), 0, 'in sight: no tab');
  await pane.locator('[data-testid="terminal-drawer-toggle"]').click();
  await tab.waitFor({ timeout: 3000 });
  assert.equal(await buttonInView(), false, 'covered by the terminal');
  await page.screenshot({ path: path.join(shotsDir, '02b-waiting-tab.png') });
  await tab.click();
  await until(buttonInView, (shown) => shown, 'the button in view', 3000);
  await tab.waitFor({ state: 'detached', timeout: 3000 });
  passed('sheet', 'a waiting card stays in view above the message box; covered by the lifted terminal the waiting tab shows; clicked, the button is in view and the tab is gone');
  // Nothing on the worksheet scrolls by itself, and a press by position does not scroll either.
  await heavyInk.locator('[data-testid="clearance-allow"]').scrollIntoViewIfNeeded();
  const heavyBox = await heavyInk.locator('[data-testid="clearance-allow"]').boundingBox();
  await page.mouse.move(heavyBox.x + heavyBox.width / 2, heavyBox.y + heavyBox.height / 2);
  await page.mouse.down();
  await sleep(1000);
  await page.mouse.up();
  await ink.waitFor({ timeout: 3000 });
  assert.match(await ink.locator('[data-testid="ink-left"]').innerText(), /還有 2\.\d 秒可以收回/);
  passed('sheet 3', 'a heavy item\'s wet ink lasts 3 s');
  await page.keyboard.press('Escape');
  await heavyInk.waitFor({ timeout: 3000 });
  await heavyInk.locator('[data-testid="clearance-deny"]').click();
  await ink.waitFor({ timeout: 3000 });
  await page.keyboard.press('Enter');
  await until(denies, (count) => count === 2, 'the heavy deny', 3000);

  // ---- the waiting tray ----------------------------------------------------------------------------------------------
  console.log('The waiting tray');
  await typeInTerminal('finish');
  // Two more members, typed into through their terminal sockets (the window stays on the first one).
  const { WebSocket } = await import('ws');
  const connect = async (who) => {
    const started = await api('POST', `/members/${who.id}/sessions`, {});
    const sessionId = started?.id ?? (await api('GET', `/members/${who.id}`)).session.id;
    const socket = new WebSocket(`${access.baseUrl.replace(/^http/, 'ws')}/sessions/${sessionId}/terminal`, ['ludyn.terminal'], { headers: { Authorization: `Bearer ${access.token}` } });
    const seen = { text: '' };
    socket.on('message', (raw) => {
      const message = JSON.parse(String(raw));
      if (message.type === 'output') seen.text += message.data;
    });
    await new Promise((resolve, reject) => {
      socket.once('open', resolve);
      socket.once('error', reject);
    });
    await until(() => seen.text, (text) => text.includes('READY'), `${who.name}'s CLI`, 20_000);
    return { socket, text: () => seen.text, type: (line) => socket.send(JSON.stringify({ type: 'input', data: `${line}\r` })) };
  };
  const kite = await api('POST', `/projects/${project.id}/members`, { roleId: 'designer', cli: 'claude-code', name: '紙鳶' });
  const kiteTerm = await connect(kite);
  const mill = await api('POST', `/projects/${project.id}/members`, { roleId: 'tester', cli: 'claude-code', name: '風車' });
  const millTerm = await connect(mill);
  const secondText = kiteTerm.text;
  const typeSecond = kiteTerm.type;

  // One quest each, made in the order 1, 2, 3 (a new quest goes last in the quest order), and delivered.
  const echoes = (text) => text.split('echo:[LUDYN quest').length - 1;
  const firstEchoes = echoes(await terminalText());
  const q1 = await api('POST', `/members/${member.id}/quests`, { title: '一 存檔', text: '做存檔' });
  await until(async () => echoes(await terminalText()), (count) => count > firstEchoes, 'quest 1 delivered', 10_000);
  const q2 = await api('POST', `/members/${kite.id}/quests`, { title: '二 圖示', text: '畫圖示' });
  await until(kiteTerm.text, (text) => echoes(text) > 0, 'quest 2 delivered', 10_000);
  const q3 = await api('POST', `/members/${mill.id}/quests`, { title: '三 測試', text: '寫測試' });
  await until(millTerm.text, (text) => echoes(text) > 0, 'quest 3 delivered', 10_000);

  // The slips come in the order 3, 2, 1.
  const waitingCount = async () => (await api('GET', '/sheet/waiting')).items.length;
  millTerm.type('start');
  millTerm.type('permission npm run build');
  await until(waitingCount, (count) => count === 1, 'the slip of quest 3', 10_000);
  await sleep(300);
  kiteTerm.type('start');
  kiteTerm.type('permission npm run build');
  await until(waitingCount, (count) => count === 2, 'the slip of quest 2', 10_000);
  await sleep(300);
  await typeInTerminal('start');
  await typeInTerminal('permission npm run build');
  await until(waitingCount, (count) => count === 3, 'the slip of quest 1', 10_000);

  // F8 from anywhere (the keyboard is in the first member's message box): My Desk opens on the first slip in that order.
  await pane.locator('[data-testid="composer-box"]').focus().catch(() => undefined);
  await page.keyboard.press('F8');
  const tray = page.locator('[data-testid="tray"]');
  await tray.waitFor({ timeout: 5000 });
  const trayCards = tray.locator('[data-testid="tray-card"][data-phase="live"]');
  const trayOrder = () => trayCards.evaluateAll((cards) => cards.map((card) => card.getAttribute('data-member')));
  await until(() => trayCards.count(), (count) => count === 3, 'three slips in the tray');
  assert.deepEqual(await trayOrder(), [member.id, kite.id, mill.id], 'quest order 1, 2, 3, not the order they came in (3, 2, 1)');
  assert.match(await tray.locator('.tray__hint').innerText(), /照差事簿的順序/, 'the hint says the order is the Quest Log order');
  const focusedMember = () => page.evaluate(() => document.activeElement?.closest('[data-testid="tray-card"]')?.getAttribute('data-member') ?? null);
  await until(focusedMember, (id) => id === member.id, 'the keyboard on the first slip in quest order', 3000);
  await page.keyboard.press('F8');
  await until(focusedMember, (id) => id === kite.id, 'F8 again: the next slip', 3000);
  await page.screenshot({ path: path.join(shotsDir, '03-tray.png') });
  passed('sheet', 'slips came 3, 2, 1; the tray shows 1, 2, 3 (the quest order); F8 opens it on quest 1\'s slip, F8 again moves to quest 2\'s');

  // The desk covers what was being typed into: keys pressed now are told to have gone nowhere, and Esc gives the
  // keyboard back to that box.
  const typingIn = () => page.evaluate(() => document.activeElement?.closest('[data-testid="composer-box"]')?.value ?? null);
  await page.keyboard.press('x');
  assert.equal(await page.locator('[data-testid="desk-lost-keys"]').innerText(), '這裡不能打字，剛才的字沒有打進去。按 Esc 回去繼續。');
  await page.screenshot({ path: path.join(shotsDir, '03-lost-keys.png') });
  await page.keyboard.press('Escape');
  await until(typingIn, (text) => text === '', 'the keyboard back in the message box, nothing typed into it', 3000);
  // The same when the desk was opened with its button, and left with Esc.
  await page.locator('[data-testid="open-desk"]').first().click();
  await tray.waitFor({ timeout: 5000 });
  await page.keyboard.press('Escape');
  await until(typingIn, (text) => text === '', 'the keyboard back in the message box after the button', 3000);
  passed('2026-12-20', 'a key pressed while My Desk covers the message box is told to have gone nowhere; Esc gives the keyboard back to the box, whether the desk was opened with F8 or its button');

  // Change the order in the Quest Log ("in order" view): drag quest 3 above quest 1. The tray follows.
  await page.locator('[data-testid="open-quests"]').click();
  await page.locator('[data-testid="quest-view-order"]').click();
  await page.locator('[data-testid="quest-order-hint"]').waitFor({ timeout: 3000 });
  const row = (quest) => page.locator(`[data-testid="quest-row"][data-quest="${quest.id}"]`);
  const questOrder = () => page.locator('[data-testid="quest-row"]').evaluateAll((rows) => rows.map((one) => one.getAttribute('data-quest')));
  assert.deepEqual(await questOrder(), [q1.id, q2.id, q3.id]);
  // Held over the top half of quest 1: only a line shows where it would go; no row moves until the release.
  const boxes = () => page.locator('[data-testid="quest-row"]').evaluateAll((rows) => rows.map((one) => { const r = one.getBoundingClientRect(); return `${one.getAttribute('data-quest')}@${r.x},${r.y},${r.width},${r.height}`; }));
  const boxesBefore = await boxes();
  const from = await row(q3).boundingBox();
  const target = await row(q1).boundingBox();
  await page.mouse.move(from.x + 40, from.y + from.height / 2);
  await page.mouse.down();
  await page.mouse.move(target.x + 40, target.y + target.height / 2, { steps: 6 });
  await page.mouse.move(target.x + 40, target.y + Math.max(2, target.height / 4), { steps: 4 });
  await until(() => row(q1).getAttribute('data-drop'), (side) => side === 'before', 'the insertion line before quest 1', 3000);
  assert.deepEqual(await boxes(), boxesBefore, 'while the button is held, every row stays exactly where it was');
  assert.deepEqual(await questOrder(), [q1.id, q2.id, q3.id], 'and the order has not changed yet');
  await page.mouse.up();
  passed('sheet', 'while quest 3 is held over the top half of quest 1, only the insertion line shows; every row keeps its exact place and the order is unchanged until the release');
  await until(questOrder, (ids) => ids.join() === [q3.id, q1.id, q2.id].join(), 'quest 3 first in the Quest Log', 5000);
  assert.deepEqual((await api('GET', `/quests/${q2.id}`)).holderMemberId, kite.id, 'dragging in the "in order" view did not hand anything over');
  await page.screenshot({ path: path.join(shotsDir, '04-quest-order.png') });
  await page.keyboard.press('F8');
  await until(() => trayCards.count(), (count) => count === 3, 'the tray again');
  await until(trayOrder, (ids) => ids.join() === [mill.id, member.id, kite.id].join(), 'the tray in the new order', 5000);
  passed('sheet', 'dragging quest 3 above quest 1 in the Quest Log ("照順序"): the tray now shows 3, 1, 2; nobody was handed anything');

  // With the keyboard: Alt+Down moves quest 3 one place down. My Desk is a page over the Quest Log since the sticker look
  // (2026-12-19), so it is left for the keys and opened again.
  await page.locator('[data-testid="desk-close"]').click();
  await row(q3).locator('[data-testid="quest-open"]').focus();
  await page.keyboard.press('Alt+ArrowDown');
  await until(questOrder, (ids) => ids.join() === [q1.id, q3.id, q2.id].join(), 'quest 3 second', 5000);
  assert.equal(await page.evaluate(() => document.activeElement?.closest('[data-testid="quest-row"]')?.getAttribute('data-quest')), q3.id, 'the keyboard stays on quest 3');
  assert.equal(await page.locator('[data-testid="quest-said"]').innerText(), '已移到第 2 位');
  await page.keyboard.press('F8');
  await until(trayOrder, (ids) => ids.join() === [member.id, mill.id, kite.id].join(), 'the tray following the keyboard', 5000);
  // The order may also change while the tray is open (a phone, another window): the tray follows at once, and the slips
  // that changed place refuse clicks for a moment (they moved because of LUDYN, not under the user's hand).
  await page.evaluate((id) => {
    window.__settled = false;
    const card = document.querySelector(`[data-testid="tray-card"][data-member="${id}"]`);
    new MutationObserver(() => {
      if (card.getAttribute('data-settling') === 'true') window.__settled = true;
    }).observe(card, { attributes: true, attributeFilter: ['data-settling'] });
  }, mill.id);
  await api('POST', `/quests/${q3.id}/place`, { after: q2.id });
  await until(trayOrder, (ids) => ids.join() === [member.id, kite.id, mill.id].join(), 'the open tray following', 5000);
  assert.equal(await page.evaluate(() => window.__settled), true, 'the slip that moved refused clicks for a moment');
  await api('POST', `/quests/${q3.id}/place`, { after: q1.id });
  await until(trayOrder, (ids) => ids.join() === [member.id, mill.id, kite.id].join(), 'the open tray back', 5000);
  for (const one of [member, mill, kite]) await until(() => tray.locator(`[data-testid="tray-card"][data-member="${one.id}"]`).getAttribute('data-settling'), (value) => value !== 'true', 'the moved slips to settle', 3000);
  passed('sheet', 'Alt+↓ on quest 3: the Quest Log and the tray both show 1, 3, 2; the keyboard stays on quest 3, a screen reader hears "已移到第 2 位"; the open tray follows a change made elsewhere');

  // Answered in the tray: the first member gets it once the ink is dry.
  const firstAllows = await allows();
  await tray.locator(`[data-testid="tray-card"][data-member="${member.id}"] [data-testid="clearance-allow"]`).click();
  await until(allows, (count) => count === firstAllows + 1, "the first member's CLI to be told allow", 5000);
  passed('sheet 4', 'allowed in the tray, without leaving: the first member\'s CLI got it when the ink was dry');

  // The slip below moves up; while it is moving, a press on it does nothing.
  const secondCard = tray.locator(`[data-testid="tray-card"][data-member="${mill.id}"]`);
  await until(() => secondCard.getAttribute('data-settling'), (value) => value === 'true', 'the next slip to move up', 5000);
  const secondAllow = secondCard.locator('[data-testid="clearance-allow"]');
  const moving = await secondAllow.boundingBox();
  await page.mouse.click(moving.x + moving.width / 2, moving.y + moving.height / 2);
  // It comes flying from the pile, and a press goes through it: the pile under it must not take the press as "next slip".
  const pile = await page.locator('.deskpage__tag[data-pile="papers"] i').boundingBox();
  await page.mouse.click(pile.x + pile.width / 2, pile.y + pile.height / 2);
  assert.equal(await secondCard.getAttribute('data-settling'), 'true', 'both presses came while it was still moving');
  await sleep(700);
  assert.equal(await secondCard.getAttribute('data-spot'), 'front', 'the slip that was moving is still the one in front');
  assert.equal(await secondCard.locator('[data-testid="ink-slip"]').count(), 0, 'no stamp from a press while it moved');
  assert.ok(!millTerm.text().includes('permission -> '), 'nothing went to that member');
  passed('sheet 4', 'the slip that moved up took no click while it was moving');
  await until(() => secondCard.getAttribute('data-settling'), (value) => value === 'false', 'the movement to end', 3000);
  await secondAllow.click();
  await until(millTerm.text, (text) => text.includes('permission -> allow'), "the third member's CLI", 5000);
  // On the desk it is the mint tray (這次辦完); the words are in the list.
  await deskAsList(page);
  await tray.locator('[data-testid="tray-recent"]').waitFor({ timeout: 3000 });
  passed('sheet 4', 'after it settled, one click allowed it; "剛批過" lists what was answered');
  const kiteCard = tray.locator(`[data-testid="tray-card"][data-member="${kite.id}"]`);
  await until(() => kiteCard.getAttribute('data-settling'), (value) => value === 'false', 'the last slip to settle', 3000);
  await kiteCard.locator('[data-testid="clearance-allow"]').click();
  await until(secondText, (text) => text.includes('permission -> allow'), "the second member's CLI", 5000);

  // A heavy item in the tray: no "allow" there, only "go to the workspace"; "deny" works.
  typeSecond('permission rm -rf assets');
  const heavyTray = tray.locator(`[data-testid="tray-card"][data-member="${kite.id}"]`);
  await heavyTray.locator('[data-testid="clearance-go-allow"]').waitFor({ timeout: 10_000 });
  assert.equal(await heavyTray.locator('[data-testid="clearance-allow"]').count(), 0, 'no allow for a heavy item in the tray');
  await heavyTray.locator('[data-testid="clearance-deny"]').click();
  await until(secondText, (text) => text.includes('permission -> deny'), 'the heavy deny', 5000);
  passed('sheet 4', 'a heavy item in the tray offers only "到工作區批" for allowing; denying it there works');

  // A question the tray cannot answer (no slip; the CLI asks in its terminal): one line, no answer buttons.
  typeSecond('stuck');
  const terminalRow = tray.locator(`[data-testid="tray-terminal"][data-member="${kite.id}"]`);
  await terminalRow.waitFor({ timeout: 10_000 });
  assert.equal(await terminalRow.locator('[data-testid="clearance-allow"], [data-testid="clearance-deny"], [data-testid="request-stamp"]').count(), 0);
  assert.match(await terminalRow.innerText(), /請到終端機回答/);
  passed('sheet 4', 'a question asked only in the terminal shows as one line, "請到終端機回答", with no answer buttons');

  // Dragging onto another member in the "by member" view still hands the quest over, as before the quest order.
  await page.locator('[data-testid="desk-close"]').click();
  await page.locator('[data-testid="quest-view-groups"]').click();
  const kiteGroup = page.locator(`[data-testid="quest-group"][data-group="${kite.id}"]`);
  await row(q1).dragTo(kiteGroup.locator('.questgroup__title'));
  await until(async () => (await api('GET', `/quests/${q1.id}`)).holderMemberId, (id) => id === kite.id, 'quest 1 handed to 紙鳶', 5000);
  assert.deepEqual(await questOrder().then((ids) => ids.filter((id) => [q1.id, q2.id, q3.id].includes(id)).length), 3);
  assert.deepEqual((await api('GET', `/quests?projectId=${project.id}`)).items.filter((quest) => quest.acceptedAt === null).sort((a, b) => a.position - b.position).map((quest) => quest.id), [q1.id, q3.id, q2.id], 'handing over did not change the order');
  passed('sheet', 'in the "分組" view, dragging quest 1 onto 紙鳶\'s group still hands it to 紙鳶, and the order stays 1, 3, 2');

  // Two quests in 紙鳶's group now: dropping one on the top half of the other reorders inside the group, hands nothing over.
  const kiteRows = () => kiteGroup.locator('[data-testid="quest-row"]').evaluateAll((rows) => rows.map((one) => one.getAttribute('data-quest')));
  assert.deepEqual(await kiteRows(), [q1.id, q2.id]);
  const top = await row(q1).boundingBox();
  await row(q2).dragTo(row(q1), { targetPosition: { x: 40, y: Math.max(2, top.height / 4) } });
  await until(kiteRows, (ids) => ids.join() === [q2.id, q1.id].join(), 'quest 2 above quest 1 in 紙鳶\'s group', 5000);
  assert.equal((await api('GET', `/quests/${q2.id}`)).holderMemberId, kite.id);
  passed('sheet', 'in the "分組" view, dropping quest 2 on quest 1 inside 紙鳶\'s group puts it first; still 紙鳶\'s');
  kiteTerm.socket.close();
  millTerm.socket.close();
  // Back to the workspace: since the left rail (2026-12-05) that is 隊員 (pressing the page you are on keeps it).
  await page.locator('[data-testid="open-crew"]').click();

  // A command the project knows: an ordinary slip, one click.
  await typeInTerminal('permission npm run build');
  const ordinary = pane.locator('[data-testid="clearance-slip"][data-heavy="false"]');
  await ordinary.waitFor({ timeout: 10_000 });
  assert.equal(await ordinary.locator('[data-testid="clearance-heavy"]').count(), 0);
  const allowedSoFar = await allows();
  await ordinary.locator('[data-testid="clearance-allow"]').click();
  await until(allows, (count) => count === allowedSoFar + 1, 'one more allow', 8000);
  passed('sheet 2', 'the project\'s own "npm run build" is an ordinary slip: no mark, one click allows it');
} catch (error) {
  exitCode = 1;
  console.error(error);
  await page?.screenshot({ path: path.join(shotsDir, 'failed.png') }).catch(() => undefined);
} finally {
  await app?.close().catch(() => undefined);
}
console.log(exitCode === 0 ? `All ${step} checks passed. Screenshots: ${shotsDir}` : 'FAILED');
process.exit(exitCode);
