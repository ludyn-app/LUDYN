// Checks the crew's teamwork in the window: the lineup's new parts, the Quest Log, My
// Desk, the drawer, the trail and the journal. The rules themselves are covered by
// tests/core/teamwork.test.ts, tools.test.ts and stops.test.ts; each check here names the
// condition it stands for ("2.3" = ability two, condition 3).
//
//   node scripts/smoke-teamwork.mjs                                    the compiled app in dist/
//   node scripts/smoke-teamwork.mjs --exe out/LUDYN-win32-x64/LUDYN.exe     the packaged app
//   node scripts/smoke-teamwork.mjs --shots <folder>
//
// Replaced, and nothing else: the folder picker; the CLIs (stand-ins); and what reaches the
// system (a notification) is recorded where it leaves LUDYN. The "test member" of the design
// is the development route POST /members/{id}/tools/{name}, the same code the tool server runs.

import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import os from 'node:os';
import path from 'node:path';
import { parseArgs } from 'node:util';
import { makePicture } from '../tests/fixtures/picture.mjs';
import { deskAgrees } from './lib/desk-agrees.mjs';
import { electron } from './lib/electron.mjs';
import { backToFirstScreen } from './lib/first-screen.mjs';
import { pressDesk } from './lib/new-look.mjs';
import { enterIn } from './lib/terminal-keys.mjs';

const root = path.resolve(import.meta.dirname, '..');
const { values: options } = parseArgs({ options: { exe: { type: 'string' }, shots: { type: 'string' } } });
// A formal build has neither the stand-in for notifications nor the test switches.
if (options.exe) {
  console.log('SKIPPED, nothing checked: it reads the calls, which only a development build gives. Run it without --exe.');
  process.exit(0);
}
const shotsDir = path.resolve(root, options.shots ?? path.join(os.tmpdir(), 'ludyn-teamwork-shots'));
mkdirSync(shotsDir, { recursive: true });
const workDir = mkdtempSync(path.join(os.tmpdir(), 'ludyn-teamwork-'));
const profile = path.join(workDir, 'home');
const projectDir = path.join(workDir, 'projects', 'castle-game');
mkdirSync(projectDir, { recursive: true });
// Every turn-in carries a picture: a 64×64 PNG written into the project folder.
const picture = makePicture(projectDir);

const fakeCli = path.join(root, 'tests', 'fixtures', 'fake-cli.mjs');
const bin = path.join(workDir, 'bin');
mkdirSync(bin);
for (const name of ['claude', 'codex']) {
  writeFileSync(path.join(bin, `${name}.cmd`), ['@echo off', `set "FAKECLI_PERSONA=${name}"`, `"${process.execPath}" "${fakeCli}" %*`, ''].join('\r\n'));
}
const env = { ...process.env };
for (const name of Object.keys(env)) if (name.toUpperCase() === 'PATH') delete env[name];
env.PATH = [bin, path.join(process.env.SystemRoot ?? 'C:\\Windows', 'System32'), path.dirname(process.execPath)].join(';');
env.LOCALAPPDATA = path.join(workDir, 'localappdata');
mkdirSync(env.LOCALAPPDATA, { recursive: true });
delete env.ELECTRON_RENDERER_URL;

const executablePath = options.exe ? path.resolve(root, options.exe) : createRequire(import.meta.url)('electron');
const args = [...(options.exe ? [] : [root]), `--profile=${profile}`];

let step = 0;
const passed = (condition, text) => console.log(`  ok ${String(++step).padStart(2)}  [${condition}] ${text}`);
const notChecked = [];
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
async function until(read, accept, what, timeoutMs = 10_000) {
  const deadline = Date.now() + timeoutMs;
  let last;
  do {
    last = await read();
    if (accept(last)) return last;
    await sleep(80);
  } while (Date.now() < deadline);
  throw new Error(`Timed out waiting for ${what}. Last: ${JSON.stringify(last)?.slice(0, 600)}`);
}

let app;
let page;
let access;
const shot = (name) => page.screenshot({ path: path.join(shotsDir, `${name}.png`) });
const $ = (testId) => page.locator(`[data-testid="${testId}"]`);

async function api(method, route, body) {
  const response = await fetch(access.baseUrl + route, {
    method,
    headers: { Authorization: `Bearer ${access.token}`, ...(body === undefined ? {} : { 'Content-Type': 'application/json' }) },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const text = await response.text();
  if (!response.ok) throw new Error(`${method} ${route} -> ${response.status} ${text}`);
  return text ? JSON.parse(text) : undefined;
}
/** The design's "test member": one tool, called by hand as a member. */
const tool = async (member, name, body) => (await api('POST', `/members/${member.id}/tools/${name}`, body)).result;
const quest = (id) => api('GET', `/quests/${id}`);
const desk = async () => (await api('GET', '/desk')).items;
const memberNow = async (member) => (await api('GET', `/members/${member.id}`)).now;

/** The text of a member's terminal, read from the window (the member is put in front first). */
async function terminalOf(member) {
  await leaveDesk();
  await page.locator(`[data-testid="lineup"] [data-member="${member.id}"] [data-testid="member-select"]`).click();
  await page.locator(`[data-testid="pane"][data-member="${member.id}"] [data-testid="terminal"]`).waitFor({ state: 'attached' });
  return page.evaluate((id) => {
    const terminal = document.querySelector(`[data-testid="pane"][data-member="${id}"] [data-testid="terminal"]`)?.terminal;
    if (!terminal) return '';
    const buffer = terminal.buffer.active;
    const lines = [];
    // A row the terminal wrapped continues the one before it (the work area is narrower beside the quest ticket since
    // the crew frame, so long lines wrap): read it as one line, as the CLI wrote it.
    for (let index = 0; index < buffer.length; index++) {
      const line = buffer.getLine(index);
      if (line.isWrapped && lines.length > 0) lines[lines.length - 1] += line.translateToString(true);
      else lines.push(line.translateToString(true));
    }
    return lines.join('\n');
  }, member.id);
}
/** The last rows as the terminal shows them, a wrapped line as the rows it takes: My Desk quotes them like that. */
const lastRowsOf = (member) =>
  page.evaluate((id) => {
    const buffer = document.querySelector(`[data-testid="pane"][data-member="${id}"] [data-testid="terminal"]`).terminal.buffer.active;
    return Array.from({ length: buffer.length }, (_, at) => buffer.getLine(at).translateToString(true).trimEnd()).filter((line) => line.trim() !== '');
  }, member.id);
/** What members still hold is handed in and taken in: a member is given the next one only with empty hands. */
async function emptyHands() {
  for (;;) {
    const held = (await api('GET', '/quests')).items.find((item) => item.holderMemberId && !item.acceptedAt);
    if (!held) return;
    assert.equal((await tool({ id: held.holderMemberId }, 'hand_over', { quest_id: held.id, kind: 'done', files: [picture], note: '做完了' })).result, 'on_boss_desk');
    await api('POST', `/desk/${(await desk()).find((item) => item.questId === held.id).id}/accept`, {});
  }
}
const terminalShows = (member, needle, timeoutMs = 10_000) => until(() => terminalOf(member), (text) => text.includes(needle), `${member.name}'s terminal to show ${needle}`, timeoutMs);
/**
 * A quest's text showing in a terminal is not the member taking it: LUDYN pastes it, presses Enter once the terminal
 * has been still (session-manager deliver), and only then does the CLI (the stand-in, like a real one) run its short
 * turn for it, about 200 ms after the text showed. Waits, with until's usual limit, until a turn has finished since
 * `since` and the member is between turns.
 */
const tookTheQuest = (member, since) =>
  until(() => memberNow(member), (now) => now.turn === null && now.finished !== null && Date.parse(now.finished.at) >= since, `${member.name} to take the quest and finish that turn`);
/** Types a line into a member's terminal in the window, as the user would. */
async function typeIn(member, text) {
  await terminalOf(member);
  await enterIn(page, page.locator(`[data-testid="pane"][data-member="${member.id}"]`), text);
}
const rowOf = (member) => page.locator(`[data-testid="lineup"] [data-member="${member.id}"]`);
/** My Desk is a page over the crew column since the sticker look (2026-12-19): left before a member is picked. */
const leaveDesk = async () => {
  if ((await $('desk-panel').count()) > 0) await $('desk-close').click();
};
const openDesk = async () => {
  if ((await $('desk-panel').count()) === 0) await pressDesk(page);
  await $('desk-panel').waitFor();
};
const closePanels = async () => {
  if ((await $('desk-panel').count()) > 0) await $('desk-close').click();
  if ((await $('drawer-panel').count()) > 0) await $('drawer-close').click();
};
const deskItem = (kind, member) => page.locator(`[data-testid="desk-item"][data-kind="${kind}"]${member ? `[data-member="${member.id}"]` : ''}`);
const openQuestLog = async () => {
  await closePanels();
  if ((await $('quest-log').count()) === 0) await $('open-quests').click();
  await $('quest-log').waitFor();
};
const leaveQuestLog = async () => {
  if ((await $('quest-log').count()) > 0) await $('open-quests').click();
};

console.log(`App:         ${options.exe ? executablePath : 'electron + dist/'}`);
console.log(`Screenshots: ${shotsDir}\n`);

let exitCode = 0;
try {
  app = await electron.launch({ executablePath, args, env });
  page = await app.firstWindow();
  await page.locator('[data-testid="connection"][data-state="live"][data-ready="true"]').waitFor({ timeout: 20_000 });
  await page.evaluate(() => document.fonts.ready);
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setBounds({ x: 30, y: 10, width: 1400, height: 1000 }));
  access = await page.evaluate(() => window.ludynShell.getApiAccess());
  // What reaches the system is recorded where it leaves LUDYN (a script cannot see a notification).
  await app.evaluate(({ app }) => {
    globalThis.__toasts = [];
    app.on('ludyn-toast-shown', (toast) => globalThis.__toasts.push({ title: toast.title, body: toast.body }));
  });
  const toasts = () => app.evaluate(() => globalThis.__toasts);

  // A project with three members, all at their desks.
  await app.evaluate(({ dialog }, chosen) => {
    dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [chosen] });
  }, projectDir);
  await $('add-project').click();
  await backToFirstScreen(page); // LUDYN seats a first member by itself: removed openly
// (scripts/lib/first-screen.mjs)
  const project = (await api('GET', '/projects')).items[0];
  const add = (roleId, cli, name) => api('POST', `/projects/${project.id}/members`, { roleId, cli, name });
  const planner = await add('designer', 'claude-code', '企劃');
  const coder = await add('engineer', 'claude-code', '程式');
  const tester = await add('tester', 'codex', '測試');
  // The member shown in front starts by itself; the others are started here.
  for (const member of [planner, coder, tester]) {
    if (!(await memberNow(member)).running) await api('POST', `/members/${member.id}/sessions`, {}).catch(() => {});
  }
  await until(async () => Promise.all([planner, coder, tester].map(memberNow)), (all) => all.every((now) => now.running && now.fresh), 'three members at their desks', 20_000);
  for (const member of [planner, coder, tester]) await terminalShows(member, 'READY');
  await sleep(1500);

  // ==========================================================================================
  console.log('Ability one: quests going from hand to hand');
  // 1.1: no line yet.
  const first = (await api('POST', `/members/${planner.id}/quests`, { title: '存檔系統', text: '規劃存檔系統' })).id;
  await terminalShows(planner, '規劃存檔系統');
  await sleep(1500);
  const coderBefore = await terminalOf(coder);
  const r11 = await tool(planner, 'hand_over', { quest_id: first, to: '程式', kind: 'pass', note: '規格在 docs/save.md，請照做' });
  assert.equal(r11.result, 'on_boss_desk');
  await until(() => $('desk-count').innerText(), (text) => text === '1', 'the desk count to be 1');
  await sleep(1000);
  assert.equal(await terminalOf(coder), coderBefore, "nothing new in 程式's terminal");
  await openDesk();
  await deskItem('gate').waitFor();
  assert.equal(await deskItem('gate').locator('[data-testid="desk-item-kind"]').innerText(), '企劃要交給程式，等你放行');
  assert.equal(await deskItem('gate').locator('[data-testid="desk-item-why"]').innerText(), '這條線還沒開');
  await shot('01-desk-gate');
  passed('1.1', 'no line from 企劃 to 程式: the tool answers on_boss_desk, 程式\'s terminal gets nothing, My Desk shows one item waiting to go through');

  // 1.2: let through & open line; the same hand-over again goes direct, with a paper plane.
  await deskItem('gate').locator('[data-testid="desk-item-open-line"]').click();
  await deskItem('gate').waitFor({ state: 'detached' });
  await terminalShows(coder, '規格在 docs/save.md，請照做');
  await closePanels();
  const second = (await api('POST', `/members/${planner.id}/quests`, { title: '讀檔', text: '規劃讀檔' })).id;
  await terminalShows(planner, '規劃讀檔');
  // 程式 took the first quest as a short turn; the next one is handed over once he is free again.
  await until(() => memberNow(coder), (now) => now.turn === null && now.finished !== null, '程式 to be free');
  await sleep(1500);
  // One in hand at a time: he hands in the first and it is taken in, so the next one can go straight to him.
  assert.equal((await tool(coder, 'hand_over', { quest_id: first, kind: 'done', note: '存檔好了', files: [picture] })).result, 'on_boss_desk');
  await api('POST', `/desk/${(await desk()).find((item) => item.questId === first).id}/accept`, {});
  // Watch for a paper plane before handing over: it is only on screen for a second.
  await page.evaluate(() => {
    window.__planes = 0;
    new MutationObserver(() => {
      if (document.querySelector('[data-testid="paper-plane"]')) window.__planes += 1;
    }).observe(document.body, { childList: true, subtree: true });
  });
  const sentAt = Date.now();
  const r12 = await tool(planner, 'hand_over', { quest_id: second, to: '程式', kind: 'pass', note: '讀檔第一行\n讀檔第二行' });
  assert.equal(r12.result, 'delivered');
  await terminalShows(coder, '讀檔第二行', 5000);
  const tookMs = Date.now() - sentAt;
  assert.ok((await page.evaluate(() => window.__planes)) > 0, 'a paper plane flew');
  assert.equal((await desk()).length, 0, 'nothing new on the desk');
  passed('1.2', `"let through & open line", then the same hand-over: the note reached 程式's terminal in ${tookMs} ms with a paper plane on screen; the desk got nothing`);
  // 程式 runs his short turn for it after LUDYN's Enter: done before he is sent another (1.3 would meet that turn).
  await tookTheQuest(coder, sentAt);

  // 1.3: the receiver is in a turn.
  await api('POST', `/members/${coder.id}/messages`, { text: 'work 6', images: [] });
  await until(() => memberNow(coder), (now) => now.turn !== null, '程式 to be in a turn');
  const third = (await api('POST', `/members/${planner.id}/quests`, { title: '設定頁', text: '規劃設定頁' })).id;
  await terminalShows(planner, '規劃設定頁');
  await sleep(1500);
  const r13 = await tool(planner, 'hand_over', { quest_id: third, to: '程式', kind: 'pass', note: '設定頁輪到你' });
  assert.equal(r13.result, 'queued');
  const handsOf = (member) => rowOf(member).locator('[data-testid="member-hands"]').innerText().then((text) => text.replace(/\s+/g, ' '));
  await until(() => handsOf(coder), (text) => text === '手上 2 件', 'the roster to say two in hand');
  await shot('02-lineup-in-line');
  assert.ok(!(await terminalOf(coder)).includes('設定頁輪到你'), 'not put in during the turn');
  await until(() => memberNow(coder), (now) => now.turn === null, 'the turn to end', 15_000);
  await sleep(2500);
  assert.ok(!(await terminalOf(coder)).includes('設定頁輪到你'), 'nor after it: the one before it is still in hand');
  const queuedFrom = Date.now();
  await api('POST', `/quests/${second}/move`, { memberId: planner.id });
  await terminalShows(coder, '設定頁輪到你', 15_000);
  await until(() => handsOf(coder), (text) => text === '手上 1 件', 'the roster to say one in hand');
  await tookTheQuest(coder, queuedFrom);
  passed('1.3', '程式 has one in hand: the next is queued and the roster says 手上 2 件; it goes in once the one before it is out of his hands, not when a turn ends');

  // 1.4: stamina used up (a 3-second limit stands for the design's one minute; the rule is the same).
  await api('PATCH', `/quests/${third}/stamina`, { limitMs: 3000 });
  await api('PUT', '/lines', { fromMemberId: coder.id, toMemberId: tester.id, mode: 'direct' });
  // (程式 took the quest as one short turn of its own first; the 4-second turn comes after.)
  await until(() => memberNow(coder), (now) => now.turn === null && now.finished !== null, '程式 to be free');
  await sleep(1500);
  await api('POST', `/members/${coder.id}/messages`, { text: 'work 4', images: [] });
  await until(async () => (await quest(third)).stamina.usedMs, (used) => used >= 3000, 'the 4-second turn to count against the quest', 15_000);
  // The quest in hand and its stamina are on the ticket beside the work area since the crew frame: go to 程式
  // and read it there.
  await rowOf(coder).locator('[data-testid="member-select"]').click();
  await page.locator(`[data-testid="pane"][data-member="${coder.id}"] [data-testid="quest-ticket"] [data-testid="stamina"][data-empty="true"]`).waitFor();
  const r14 = await tool(coder, 'hand_over', { quest_id: third, to: '測試', kind: 'pass', note: '設定頁請測' });
  assert.equal(r14.result, 'on_boss_desk');
  await openDesk();
  assert.match(await deskItem('gate').locator('[data-testid="desk-item-why"]').innerText(), /體力用完/);
  await shot('03-desk-stamina');
  const refilledAt = Date.now();
  await deskItem('gate').locator('[data-testid="desk-item-refill"]').click();
  // Read before 測試's short turn for the quest: that turn counts against it, so after it the stamina is no longer 0.
  // LUDYN presses Enter no sooner than 550 ms after the paste (250 ms, then 300 ms still), so the 0 is there to be seen.
  await until(async () => (await quest(third)).stamina.usedMs, (used) => used === 0, '"補滿" to empty the stamina');
  await terminalShows(tester, '設定頁請測');
  await tookTheQuest(tester, refilledAt);
  await closePanels();
  passed('1.4', 'a quest out of stamina does not go along an open direct line; it is on the desk marked "體力用完", and "補滿" sends it on');

  // 1.5: hold all.
  await $('hold-all').click();
  await until(() => api('GET', '/hold-all'), (hold) => hold.on, 'hold all to be on');
  await api('POST', `/members/${tester.id}/messages`, { text: 'work 4', images: [] });
  await until(() => memberNow(tester), (now) => now.turn !== null, '測試 to be working');
  await api('PUT', '/lines', { fromMemberId: tester.id, toMemberId: coder.id, mode: 'direct' });
  const r15 = await tool(tester, 'hand_over', { quest_id: third, to: '程式', kind: 'return', note: '設定頁有錯' });
  assert.equal(r15.result, 'on_boss_desk');
  assert.equal((await desk()).at(-1).reason, 'hold-all');
  await until(() => memberNow(tester), (now) => now.turn === null && now.finished !== null, "測試's turn to finish by itself", 15_000);
  await $('hold-all').click();
  await until(() => api('GET', '/hold-all'), (hold) => !hold.on, 'hold all to be off');
  await openDesk();
  await deskItem('gate').locator('[data-testid="desk-item-keep"]').click();
  await deskItem('gate').waitFor({ state: 'detached' });
  await closePanels();
  passed('1.5', 'with "hold all" on, a hand-over along a direct line lands on the desk; the turn 測試 was in ran on and finished');

  // 1.6: someone who does not hold it.
  const backAt = Date.now();
  await api('POST', `/quests/${second}/move`, { memberId: coder.id });
  await tookTheQuest(coder, backAt);
  const r16 = await tool(planner, 'hand_over', { quest_id: second, to: '測試', kind: 'pass', note: '我來交' });
  assert.equal(r16.result, 'refused');
  const second16 = await quest(second);
  assert.equal(second16.holderMemberId, coder.id);
  assert.equal(second16.trail.at(-1).kind, 'refused');
  passed('1.6', 'a member who does not hold the quest: refused, the holder stays, the trail gets a "被拒" stamp');

  // 1.7: the Quest Log: one group per quest; dragging one to another member.
  await openQuestLog();
  const placesOf = () =>
    page.locator('[data-testid="quest-group"]').evaluateAll((groups) =>
      groups.flatMap((group) => [...group.querySelectorAll('[data-testid="quest-row"]')].map((row) => [row.dataset.quest, group.dataset.group])),
    );
  const before17 = await placesOf();
  const ids17 = before17.map(([id]) => id);
  assert.equal(new Set(ids17).size, ids17.length, 'every quest in exactly one group');
  assert.deepEqual(new Set(ids17), new Set([first, second, third]));
  await shot('04-quest-log');
  await page.locator(`[data-testid="quest-row"][data-quest="${second}"]`).dragTo(page.locator(`[data-testid="quest-group"][data-group="${tester.id}"]`));
  await until(placesOf, (places) => places.some(([id, group]) => id === second && group === tester.id), 'the quest to move to 測試');
  // Since the crew frame what a member holds is on the ticket beside their work area, not on the card: go to 測試 and
  // read it there.
  await rowOf(tester).locator('[data-testid="member-select"]').click();
  await until(() => page.locator(`[data-testid="pane"][data-member="${tester.id}"] [data-testid="in-hand-title"]`).innerText().catch(() => ''), (text) => text === '讀檔', "測試's ticket to show it in hand");
  passed('1.7', 'in the Quest Log every quest is in exactly one group; dragged onto 測試 it moves group and 測試\'s ticket shows it in hand');

  // ==========================================================================================
  console.log('Ability two: My Desk');
  await leaveQuestLog();
  // 2.1: a member stops on a question (a confirmation the CLI reports).
  await api('POST', `/members/${coder.id}/messages`, { text: 'stuck', images: [] });
  await until(() => memberNow(coder), (now) => now.question !== null, '程式 to stop on a question');
  const stoppedAt = Date.now();
  await openDesk();
  await deskItem('stopped', coder).waitFor({ timeout: 10_000 });
  const shownAfter = Date.now() - stoppedAt;
  const snapshot = await deskItem('stopped', coder).locator('[data-testid="desk-item-text"]').innerText();
  await terminalOf(coder);
  const lastLines = await lastRowsOf(coder);
  if (snapshot !== lastLines.slice(-snapshot.split('\n').length).join('\n')) {
    // Logging first (one failure on 2026-11-17, cause unknown): both texts whole, and both widths.
    const session = (await api('GET', `/projects/${project.id}/members`)).items.find((item) => item.id === coder.id)?.session;
    const xtermCols = await page.evaluate(() => document.querySelector('.xterm-rows')?.parentElement?.getAttribute('data-cols') ?? null).catch(() => null);
    // Diagnostic: read again a moment later. Matching then means the window's terminal was behind when compared;
    // still different means the two really disagree.
    const readAt = Date.now() - stoppedAt;
    await sleep(1500);
    const again = await lastRowsOf(coder);
    const snapshotAgain = await deskItem('stopped', coder).locator('[data-testid="desk-item-text"]').innerText().catch(() => '(gone)');
    console.error(
      `--- [diagnostic] compared ${readAt} ms after the stop; 1.5 s later the window's terminal ${snapshot === again.slice(-snapshot.split('\n').length).join('\n') ? 'MATCHES' : 'still differs'}; the desk text ${snapshotAgain === snapshot ? 'is unchanged' : 'changed'} ---\n--- window terminal 1.5 s later (last 12 lines) ---\n${again.slice(-12).join('\n')}\n--- desk text 1.5 s later ---\n${snapshotAgain}`,
    );
    console.error('--- desk snapshot ---\n' + snapshot + '\n--- terminal in the window (non-empty lines) ---\n' + lastLines.join('\n') + `\n--- core session columns: ${session?.columns ?? '?'}, rows: ${session?.rows ?? '?'}; window terminal: ${xtermCols ?? 'not read'} ---`);
  }
  assert.equal(snapshot, lastLines.slice(-snapshot.split('\n').length).join('\n'), 'the same as the last lines of the terminal, word for word');
  await openDesk();
  assert.equal(await deskItem('stopped', coder).locator('[data-testid="desk-item-restate"]').isDisabled(), true, '"say it plainly" cannot be used on a confirmation');
  assert.match(await deskItem('stopped', coder).locator('[data-testid="desk-item-why"]').innerText(), /要按鍵回答的確認/);
  await shot('05-desk-stopped-confirm');
  passed('2.1', `a member stopped on a confirmation: on My Desk ${shownAfter} ms later, the text word for word the last lines of its terminal; "講白話" is shown but cannot be used, with the reason`);

  // 2.3: replying from the desk.
  await deskItem('stopped', coder).locator('[data-testid="desk-item-input"]').fill('y');
  await deskItem('stopped', coder).locator('[data-testid="desk-item-send"]').click();
  await deskItem('stopped', coder).waitFor({ state: 'detached' });
  await until(() => memberNow(coder), (now) => now.question === null && now.stoppedSince === null, "程式's stop clock to go");
  passed('2.3', 'replying in the desk\'s box: the keys go into 程式\'s terminal, the item goes away, and the lineup clock for 程式 is gone');
  await closePanels();
  await typeIn(coder, 'done');
  await until(() => memberNow(coder), (now) => now.turn === null, '程式 to be free', 15_000);

  // 2.2: a question asked in words, then "say it plainly".
  await closePanels();
  await api('POST', `/members/${tester.id}/messages`, { text: 'question 存檔要用 JSON 還是 SQLite？', images: [] });
  await openDesk();
  await deskItem('stopped', tester).waitFor({ timeout: 10_000 });
  assert.match(await deskItem('stopped', tester).locator('[data-testid="desk-item-why"]').innerText(), /看起來在問你/);
  await deskItem('stopped', tester).locator('[data-testid="desk-item-restate"]').click();
  await until(() => deskItem('stopped', tester).getAttribute('data-restated'), (value) => value === 'true', 'the item to be restated', 15_000);
  const restated = await deskItem('stopped', tester).locator('[data-testid="desk-item-text"]').innerText();
  assert.match(restated, /你不回的話我先做加密。要加密嗎？/);
  await openDesk();
  await shot('06-desk-restated');
  await closePanels();
  // Waited for, not read once: the terminal is drawn again after the desk was over it (2026-12-20: there on the 2nd read).
  await terminalShows(tester, '請用三行以內重講');
  passed('2.2', '"講白話" puts the fixed text into 測試\'s terminal; once it answered, the item shows the new last lines, marked "已重講"');

  // 2.5: answered in the terminal instead.
  await openDesk();
  await page.locator('[data-testid="pane"][data-member="' + tester.id + '"] .xterm-helper-textarea').count();
  await terminalOf(tester);
  await enterIn(page, page.locator(`[data-testid="pane"][data-member="${tester.id}"]`), 'work 1');
  const answeredAt = Date.now();
  await until(desk, (items) => !items.some((item) => item.kind === 'stopped' && item.memberId === tester.id), 'the item to go', 5000);
  passed('2.5', `answered in 測試's terminal instead: the desk item went away after ${Date.now() - answeredAt} ms`);
  await until(() => memberNow(tester), (now) => now.turn === null, '測試 to be free', 15_000);

  // 2.4: hand_over(kind=ask), answered on the desk.
  const askQuest = (await api('POST', `/members/${planner.id}/quests`, { title: '音效', text: '想音效' })).id;
  await terminalShows(planner, '想音效');
  await sleep(1500);
  assert.equal((await tool(planner, 'hand_over', { quest_id: askQuest, to: 'boss', kind: 'ask', note: '音效要 8-bit 還是管弦？' })).result, 'on_boss_desk');
  await openDesk();
  await deskItem('reply', planner).waitFor({ state: 'attached' });
  const onDesk = await deskAgrees(page);
  passed('2.4a', `the number beside My Desk (${onDesk}) is what the desk holds`);
  await deskItem('reply', planner).locator('[data-testid="desk-item-input"]').fill('8-bit');
  await deskItem('reply', planner).locator('[data-testid="desk-item-send"]').click();
  await deskItem('reply', planner).waitFor({ state: 'detached' });
  assert.equal((await quest(askQuest)).holderMemberId, planner.id);
  await terminalShows(planner, '8-bit');
  passed('2.4', 'hand_over(kind=ask) puts a reply item on the desk; answering it puts the quest back in 企劃\'s hands with the answer in the terminal');

  // 2.6: one list, in the order of the lineup, oldest first for the same member; each item says
  // what it is; no "accept all".
  await closePanels();
  // (程式, a Claude Code stand-in: the Codex stand-in has no way to report a question.)
  await emptyHands();
  const gaveSave = Date.now();
  const save = (await api('POST', `/members/${coder.id}/quests`, { title: '存檔的說明', text: '寫存檔的說明' })).id;
  await tookTheQuest(coder, gaveSave);
  await api('POST', `/members/${coder.id}/messages`, { text: 'stuck', images: [] });
  await until(() => memberNow(coder), (now) => now.question !== null, '程式 to stop');
  await sleep(800);
  assert.equal((await tool(coder, 'hand_over', { quest_id: save, kind: 'done', files: [picture], note: '存檔做完了' })).result, 'on_boss_desk');
  await sleep(800);
  await api('POST', `/members/${planner.id}/messages`, { text: 'stuck', images: [] });
  await until(() => memberNow(planner), (now) => now.question !== null, '企劃 to stop');
  await openDesk();
  await until(() => page.locator('[data-testid="desk-list"] [data-testid="desk-item"]').count(), (count) => count === 3, 'three items');
  const order = await page.locator('[data-testid="desk-list"] [data-testid="desk-item"]').evaluateAll((items) => items.map((item) => [item.dataset.member, item.dataset.kind]));
  assert.deepEqual(
    order,
    [
      [planner.id, 'stopped'],
      [coder.id, 'stopped'],
      [coder.id, 'turned-in'],
    ],
    '企劃 first (the lineup), then 程式\'s two in the order they came, although 企劃 stopped last',
  );
  const sentences = await page.locator('[data-testid="desk-list"] [data-testid="desk-item-kind"]').allInnerTexts();
  assert.deepEqual(sentences, ['企劃停在問題上', '程式停在問題上', '程式交差了']);
  // The desk's list is one list with no sections. The panel also holds the waiting tray above the list, with its own
  // title (an h3): that is the only heading in the panel, and none is inside the list.
  assert.equal(await page.locator('[data-testid="desk-list"] h3, [data-testid="desk-list"] h4').count(), 0, 'no sections in the list');
  assert.deepEqual(await page.locator('[data-testid="desk-panel"] h3').evaluateAll((headings) => headings.map((heading) => heading.className)), ['tray__title'], "the only heading is the waiting tray's title");
  assert.equal(await page.locator('[data-testid="desk-accept-all"]').count(), 0, 'no "accept all"');
  await shot('07-desk-one-list');
  await page.locator('[data-testid="desk-item"][data-kind="turned-in"] [data-testid="desk-item-accept"]').click();
  await page.locator('[data-testid="desk-item"][data-kind="turned-in"]').waitFor({ state: 'detached' });
  passed('2.6', 'My Desk is one list in the lineup\'s order (企劃 before 程式 although 企劃 stopped last; 程式\'s two in the order they came), each with a sentence saying what it is; no sections and no "accept all"; the turned-in quest is accepted on its own');

  // 2.7: the desk makes no member work. Watched for 20 s (the design says 10 minutes).
  for (const member of [planner, coder]) {
    await deskItem('stopped', member).locator('[data-testid="desk-item-input"]').fill('y');
    await deskItem('stopped', member).locator('[data-testid="desk-item-send"]').click();
  }
  await closePanels();
  for (const member of [planner, coder]) await typeIn(member, 'done');
  await sleep(2000);
  const startsBefore = await Promise.all([planner, coder, tester].map(async (member) => (await memberNow(member)).turn));
  await sleep(20_000);
  const startsAfter = await Promise.all([planner, coder, tester].map(async (member) => (await memberNow(member)).turn));
  assert.deepEqual(startsAfter, startsBefore);
  assert.ok(startsAfter.every((turn) => turn === null));
  notChecked.push('2.7 was watched for 20 seconds, not the 10 minutes the design names');
  passed('2.7', 'with the desk left alone (watched 20 s), no member started a turn');

  // ==========================================================================================
  console.log('Ability three: the drawer');
  await closePanels();
  // 3.1: the one-line box (the global key opens the same window; pressing the key in another program is not done here).
  // The drawer's count and its way in are on the quest log since the crew frame.
  await openQuestLog();
  const before31 = Number(await $('drawer-count').innerText());
  await page.evaluate(() => window.ludynShell.openQuickNote());
  const noteWindow = await until(() => app.windows().find((candidate) => candidate.url().includes('note.html')), Boolean, 'the note box');
  await noteWindow.locator('#line').waitFor();
  await noteWindow.screenshot({ path: path.join(shotsDir, '08-quick-note.png') });
  const typedAt = Date.now();
  await noteWindow.locator('#line').fill('@程式 整理存檔的錯誤訊息');
  await noteWindow.locator('#line').press('Enter');
  await until(() => $('drawer-count').innerText(), (text) => Number(text) === before31 + 1, 'the drawer to count one more', 2000);
  const tookNote = Date.now() - typedAt;
  await until(() => app.windows().some((candidate) => candidate.url().includes('note.html')), (open) => !open, 'the box to close');
  const note31 = (await api('GET', '/drawer')).items.at(-1);
  assert.deepEqual([note31.text, note31.targetMemberId], ['整理存檔的錯誤訊息', coder.id], '"@程式" names the member and is taken out of the text');
  notChecked.push('3.1: the box was opened the way the key opens it; pressing the key in another program, and the keyboard going back to that program, were not done');
  passed('3.1', `the one-line box: Enter put the note in the drawer ${tookNote} ms later (count +1) and the box closed; "@程式" named the member`);

  // 3.2: the note surfaces on 程式's row once he holds nothing and has been idle long enough (threshold 0 here).
  await api('PATCH', '/settings?scope=global', { values: { 'drawer.idleMinutes': 0 } });
  for (const id of [second, third]) {
    const held = await quest(id);
    if (held.holderMemberId === coder.id) await api('POST', `/quests/${id}/move`, { memberId: planner.id });
  }
  await until(async () => (await api('GET', '/quests')).items.filter((item) => item.holderMemberId === coder.id && !item.acceptedAt).length, (count) => count === 0, '程式 to hold nothing');
  const toastsBefore = (await toasts()).length;
  await rowOf(coder).locator('[data-testid="member-notes"]').waitFor();
  assert.match(await rowOf(coder).locator('[data-testid="member-notes"]').innerText(), /1/);
  assert.equal((await toasts()).length, toastsBefore, 'no notification');
  await shot('09-lineup-note-for-member');
  passed('3.2', 'a note "@程式": when 程式 holds no quest and is idle past the threshold, his row shows the drawer mark and "1"; no notification');

  // 3.3: "give to them".
  await openQuestLog();
  const drawerBefore = Number(await $('drawer-count').innerText());
  await rowOf(coder).locator('[data-testid="member-notes"]').click();
  await $('drawer-panel').waitFor();
  const gaveAt = Date.now();
  await page.locator('[data-testid="drawer-panel"] [data-testid="note-give"]').first().click();
  await terminalShows(coder, '整理存檔的錯誤訊息');
  const shownAt = Date.now();
  // Giving takes the user to 程式; the drawer's count is read on the quest log again.
  await openQuestLog();
  await until(() => $('drawer-count').innerText(), (text) => Number(text) === drawerBefore - 1, 'the drawer to count one fewer');
  assert.ok((await api('GET', '/quests')).items.some((item) => item.holderMemberId === coder.id && item.origin === 'drawer'));
  await closePanels();
  // 程式's short turn for the quest comes after LUDYN's Enter, about 200 ms after the text showed: 3.4's snapshot met it
  // when it was not waited for.
  await tookTheQuest(coder, gaveAt);
  passed('3.3', '"交給他": the note\'s text is in 程式\'s terminal, the Quest Log has a quest in his hands, and the drawer counts one fewer');

  // 3.4: a member drops a note. What is checked: the note starts nobody's turn.
  await until(() => Promise.all([planner, coder, tester].map(async (member) => (await memberNow(member)).turn)), (turns) => turns.every((turn) => turn === null), 'every member between turns', 20_000);
  const turnsBefore = await Promise.all([planner, coder, tester].map(async (member) => (await memberNow(member)).turn));
  const snapshotAt = Date.now();
  const dropped = await tool(tester, 'drawer_drop', { text: '登入頁有錯字' });
  assert.match(dropped.note_id, /^nte_/);
  await openQuestLog();
  await $('open-drawer').click();
  await page.locator('[data-testid="drawer-pile"]').first().locator('[data-testid="drawer-pile-toggle"]').click();
  await page.locator('[data-testid="note"][data-source="member"]', { hasText: '登入頁有錯字' }).waitFor();
  assert.match(await page.locator('[data-testid="note"][data-source="member"]', { hasText: '登入頁有錯字' }).locator('[data-testid="note-from"]').innerText(), /測試丟的/);
  await shot('10-drawer');
  await sleep(1500);
  const turnsAfter = await Promise.all([planner, coder, tester].map(async (member) => (await memberNow(member)).turn));
  if (JSON.stringify(turnsAfter) !== JSON.stringify(turnsBefore)) {
    // Only in the failure: when 程式's last turn started, against when the quest's text showed and the snapshot.
    const now = await memberNow(coder);
    const started = now.turn ? Date.parse(now.turn.startedAt) : now.finished?.tookMs != null ? Date.parse(now.finished.at) - now.finished.tookMs : null;
    assert.deepEqual(turnsAfter, turnsBefore, `nobody started working (give→text shown ${shownAt - gaveAt} ms; text shown→snapshot ${snapshotAt - shownAt} ms; text shown→程式's last turn start ${started === null ? '?' : started - shownAt} ms)`);
  }
  await closePanels();
  passed('3.4', 'drawer_drop: the note is in the drawer marked as dropped by 測試; no member started a turn');

  // 3.5: a reminder (5 seconds here, for the design's one minute).
  const toastCount = (await toasts()).length;
  await api('POST', '/drawer', { text: '記得備份', remindAt: new Date(Date.now() + 5000).toISOString() });
  // (Other notifications may come too, for members who stopped; the reminder is looked for among them.)
  await until(toasts, (list) => list.slice(toastCount).some((toast) => toast.title === '抽屜的提醒' && toast.body === '記得備份'), 'the reminder notification', 15_000);
  notChecked.push('3.5: the phone notification is part of P6; only the computer\'s was checked, and only as what LUDYN handed to the system');
  passed('3.5', 'a note with a reminder: when the time came, LUDYN handed a system notification to Windows');

  // 3.6: a note two weeks old.
  const old = await api('POST', '/drawer', { text: '想加成就系統' });
  await api('POST', `/drawer/${old.id}/backdate`, { createdAt: new Date(Date.now() - 15 * 86_400_000).toISOString() });
  await openDesk();
  await $('desk-stale').waitFor();
  assert.match(await $('desk-stale-toggle').innerText(), /抽屜裡有 1 張放超過兩週/);
  await $('desk-stale-toggle').click();
  await shot('11-desk-stale-notes');
  await page.locator('[data-testid="desk-stale"] [data-testid="note-keep"]').click();
  await $('desk-stale').waitFor({ state: 'detached' });
  await api('POST', `/drawer/${old.id}/backdate`, { createdAt: new Date(Date.now() - 15 * 86_400_000).toISOString() });
  await $('desk-stale-toggle').click();
  await page.locator('[data-testid="desk-stale"] [data-testid="note-toss"]').click();
  await $('desk-stale').waitFor({ state: 'detached' });
  await emptyHands();
  const giveMe = await api('POST', '/drawer', { text: '寫成就清單' });
  await api('POST', `/drawer/${giveMe.id}/backdate`, { createdAt: new Date(Date.now() - 15 * 86_400_000).toISOString() });
  await $('desk-stale-toggle').click();
  await page.locator('[data-testid="desk-stale"] [data-testid="note-member"]').selectOption(planner.id);
  await page.locator('[data-testid="desk-stale"] [data-testid="note-give"]').click();
  await $('desk-stale').waitFor({ state: 'detached' });
  await terminalShows(planner, '寫成就清單');
  await closePanels();
  passed('3.6', 'a note made 15 days old: My Desk shows "抽屜裡有 1 張放超過兩週"; "再放著", "丟掉" and "交給他" each work');

  // ==========================================================================================
  console.log('Ability four: splitting up');
  await until(() => Promise.all([planner, coder, tester].map(memberNow)), (all) => all.every((now) => now.turn === null && now.question === null), 'everyone free', 20_000);
  await emptyHands();
  const membersBefore = (await api('GET', `/projects/${project.id}/members`)).items.length;
  const main = (await api('POST', `/members/${planner.id}/quests`, { title: '戰鬥系統', text: '做戰鬥系統' })).id;
  await terminalShows(planner, '做戰鬥系統');
  await sleep(1500);
  await api('PUT', '/lines', { fromMemberId: planner.id, toMemberId: tester.id, mode: null });
  const split = await tool(planner, 'split_up', {
    quest_id: main,
    parts: [
      { to: '程式', title: '戰鬥程式', note: '寫戰鬥的程式' },
      { to: '測試', title: '戰鬥測試', note: '寫戰鬥的測試' },
    ],
  });
  assert.deepEqual(split.parts.map((part) => part.result), ['delivered', 'on_boss_desk']);
  await terminalShows(coder, '寫戰鬥的程式');
  passed('4.1', 'split_up to two members, one line direct and one not: 程式\'s terminal gets its part, the other is on the desk; the results say so');
  const [codePart, testPart] = split.parts.map((part) => part.part_id);
  await openDesk();
  await deskItem('gate').locator('[data-testid="desk-item-let-through"]').click();
  await terminalShows(tester, '寫戰鬥的測試');
  await closePanels();
  await sleep(1500);
  assert.equal((await tool(coder, 'split_up', { quest_id: codePart, parts: [{ to: '測試', title: 'x', note: 'y' }] })).result, 'refused');
  passed('4.2', 'a member holding a part calls split_up: refused');
  assert.equal((await tool(coder, 'hand_over', { quest_id: codePart, to: '測試', kind: 'pass', note: '給你' })).result, 'refused');
  passed('4.3', 'the holder of a part hands it to a third member (pass): refused');
  const early = await tool(planner, 'hand_over', { quest_id: main, kind: 'done', files: [picture], note: '好了' });
  assert.equal(early.result, 'refused');
  assert.match(early.reason, /^2 part/);
  passed('4.5', `turning in the main quest with parts out: refused, and the reason gives the count ("${early.reason.slice(0, 40)}…")`);
  // Each part goes straight back to 企劃 (now, or once he is free): no line is needed for that.
  for (const [member, part, note] of [[coder, codePart, '戰鬥程式好了'], [tester, testPart, '戰鬥測試好了']]) {
    assert.ok(['delivered', 'queued'].includes((await tool(member, 'hand_over', { quest_id: part, kind: 'done', files: [picture], note })).result));
  }
  await terminalShows(planner, 'All parts are back', 15_000);
  await openQuestLog();
  assert.match(await page.locator(`[data-testid="quest-row"][data-quest="${main}"] [data-testid="quest-parts"]`).innerText(), /分出 2，回來 2/);
  await shot('12-quest-log-parts');
  await leaveQuestLog();
  passed('4.6', 'when both parts are back, 企劃\'s terminal says all parts are back and the Quest Log shows "分出 2，回來 2"');
  assert.equal((await api('GET', `/projects/${project.id}/members`)).items.length, membersBefore);
  passed('4.7', 'the number of members is the same before and after');
  notChecked.push('4.4 (parts share the main quest\'s stamina) is checked in tests/core/teamwork.test.ts, not in the window');

  // ==========================================================================================
  console.log('Ability five: the trail');
  // 5.1: assign → hand over → let through → return → turn in → accept.
  await api('PUT', '/lines', { fromMemberId: planner.id, toMemberId: tester.id, mode: null });
  await api('PUT', '/lines', { fromMemberId: tester.id, toMemberId: planner.id, mode: 'direct' });
  await emptyHands();
  const trailQuest = (await api('POST', `/members/${planner.id}/quests`, { title: '主選單', text: '畫主選單' })).id;
  await terminalShows(planner, '畫主選單');
  await sleep(1500);
  await tool(planner, 'hand_over', { quest_id: trailQuest, to: '測試', kind: 'pass', note: '主選單請試玩' });
  await openDesk();
  await deskItem('gate').locator('[data-testid="desk-item-let-through"]').click();
  await terminalShows(tester, '主選單請試玩');
  await closePanels();
  await sleep(1500);
  await tool(tester, 'hand_over', { quest_id: trailQuest, to: '企劃', kind: 'return', note: '按鈕太小' });
  await terminalShows(planner, '按鈕太小');
  await sleep(1500);
  await tool(planner, 'hand_over', { quest_id: trailQuest, kind: 'done', files: [picture], note: '按鈕放大了' });
  await openDesk();
  await page.locator('[data-testid="desk-item"][data-kind="turned-in"]', { hasText: '按鈕放大了' }).locator('[data-testid="desk-item-accept"]').click();
  await closePanels();
  await openQuestLog();
  await page.locator(`[data-testid="quest-row"][data-quest="${trailQuest}"] [data-testid="quest-open"]`).click();
  await $('quest-detail').waitFor();
  const kinds = await page.locator('[data-testid="quest-detail"] [data-testid="stamp"]').evaluateAll((stamps) => stamps.map((stamp) => stamp.dataset.kind));
  assert.deepEqual(kinds, ['assigned', 'handed', 'let-through', 'returned', 'turned-in', 'accepted']);
  await shot('13-trail');
  passed('5.1', 'assign → hand over → let through → return → turn in → accept: the trail shows exactly those six stamps, in that order');

  // 5.2: the note on a stamp is what the terminal got.
  const returnedNote = await page.locator('[data-testid="quest-detail"] [data-testid="stamp"][data-kind="returned"] [data-testid="stamp-note"]').innerText();
  assert.equal(returnedNote, '按鈕太小');
  await leaveQuestLog();
  assert.ok((await terminalOf(planner)).includes(returnedNote));
  await openQuestLog();
  passed('5.2', 'the note on the "returned" stamp is word for word the text that reached 企劃\'s terminal');

  // 5.3: "went direct" against "let through by me".
  // (The Quest Log was opened again, so nothing is open in it: one click opens the quest.)
  await page.locator(`[data-testid="quest-row"][data-quest="${trailQuest}"] [data-testid="quest-open"]`).click();
  await $('quest-detail').waitFor();
  // The trail is read when the quest opens; wait until it is drawn.
  await until(() => page.locator('[data-testid="quest-detail"] [data-testid="stamp"]').count(), (count) => count === kinds.length, 'the trail to be drawn');
  const routes = await page.locator('[data-testid="quest-detail"] [data-testid="stamp"]').evaluateAll((stamps) =>
    stamps.map((stamp) => [stamp.dataset.kind, stamp.querySelector('[data-testid="stamp-route"]')?.textContent ?? '']),
  );
  assert.deepEqual(routes.find(([kind]) => kind === 'let-through'), ['let-through', '經我放行']);
  assert.deepEqual(routes.find(([kind]) => kind === 'returned'), ['returned', '自動直通']);
  assert.deepEqual(routes.find(([kind]) => kind === 'handed'), ['handed', ''], 'the stopped hand-over itself is neither');
  passed('5.3', 'the return along the open line is marked "自動直通", the release from the desk "經我放行"; nothing carries both');

  // 5.4: the journal's counts match counting the stamps.
  await $('quest-tab-journal').click();
  await $('journal').waitFor();
  const journal = await api('GET', `/journal?from=${encodeURIComponent(new Date(new Date().setHours(0, 0, 0, 0)).toISOString())}&until=${encodeURIComponent(new Date(new Date().setHours(24, 0, 0, 0)).toISOString())}`);
  const counted = { direct: journal.items.filter((stamp) => stamp.route === 'direct').length, letThrough: journal.items.filter((stamp) => stamp.kind === 'let-through').length };
  await until(() => $('journal-stamps').locator('[data-testid="stamp"]').count(), (count) => count === journal.items.length, 'the journal to list every stamp');
  assert.equal(await $('journal-stats').getAttribute('data-direct'), String(counted.direct));
  assert.equal(await $('journal-stats').getAttribute('data-let-through'), String(counted.letThrough));
  assert.match(await $('journal-stats').innerText(), new RegExp(`自動直通 ${counted.direct} 次.*經我放行 ${counted.letThrough} 次`, 's'));
  await shot('14-journal');
  passed('5.4', `today's journal lists all ${journal.items.length} stamps; its counts (${counted.direct} went direct, ${counted.letThrough} let through) match counting them`);

  // 5.6: quest_read gives the same number of stamps as the screen.
  const read = await tool(planner, 'quest_read', { quest_id: trailQuest });
  assert.equal(read.trail.length, kinds.length);
  passed('5.6', `quest_read returns ${read.trail.length} stamps, as many as the screen shows`);

  // 5.5: after reopening LUDYN the trail is all there, and nothing on screen edits or removes a stamp.
  await app.close();
  app = await electron.launch({ executablePath, args, env });
  page = await app.firstWindow();
  await page.locator('[data-testid="connection"][data-state="live"][data-ready="true"]').waitFor({ timeout: 20_000 });
  access = await page.evaluate(() => window.ludynShell.getApiAccess());
  await openQuestLog();
  await page.locator(`[data-testid="quest-row"][data-quest="${trailQuest}"] [data-testid="quest-open"]`).click();
  await $('quest-detail').waitFor();
  assert.deepEqual(await page.locator('[data-testid="quest-detail"] [data-testid="stamp"]').evaluateAll((stamps) => stamps.map((stamp) => stamp.dataset.kind)), kinds);
  // The one button allowed on the trail is a turn-in picture's thumbnail: it only opens the large view. It is left
  // out of the count by its own test id; every other button or field still counts.
  assert.equal(await page.locator('[data-testid="trail"] button:not([data-testid="handover-picture"]), [data-testid="trail"] input, [data-testid="trail"] textarea, [data-testid="trail"] [contenteditable]').count(), 0);
  const thumbs = page.locator('[data-testid="trail"] [data-testid="handover-picture"]');
  assert.ok((await thumbs.count()) > 0, 'the turn-in on this trail carried a picture, so its thumbnail is there');
  const stampsBefore = await page.locator('[data-testid="quest-detail"] [data-testid="stamp"]').evaluateAll((stamps) => stamps.map((stamp) => `${stamp.dataset.kind}|${stamp.textContent}`));
  await thumbs.first().click();
  await $('handover-picture-viewer').waitFor();
  const stampsWhileOpen = await page.locator('[data-testid="quest-detail"] [data-testid="stamp"]').evaluateAll((stamps) => stamps.map((stamp) => `${stamp.dataset.kind}|${stamp.textContent}`));
  await page.keyboard.press('Escape');
  await $('handover-picture-viewer').waitFor({ state: 'detached' });
  const stampsAfter = await page.locator('[data-testid="quest-detail"] [data-testid="stamp"]').evaluateAll((stamps) => stamps.map((stamp) => `${stamp.dataset.kind}|${stamp.textContent}`));
  assert.deepEqual(stampsWhileOpen, stampsBefore, 'opening the large view changes no stamp');
  assert.deepEqual(stampsAfter, stampsBefore, 'closing it changes no stamp either');
  assert.equal((await api('GET', `/quests/${trailQuest}`)).trail.length, kinds.length, 'the stored trail has the same stamps');
  passed('5.5', 'after closing and reopening LUDYN the trail is complete; it has no button or field that could change or remove a stamp (the turn-in thumbnail only opens the large view, and the stamps are the same before, during and after)');

  notChecked.push('With real Claude Code or Codex: none of this; the CLIs were stand-ins');
} catch (error) {
  exitCode = 1;
  console.error(`\nFAILED: ${error.stack ?? error}`);
  try {
    await shot('failure');
  } catch {
    // The window may be gone.
  }
} finally {
  await app?.close().catch(() => {});
  rmSync(workDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
}

if (exitCode === 0) console.log(`\n${step} checks passed.`);
console.log('\nNot checked here:');
for (const line of notChecked) console.log(`  - ${line}`);
process.exit(exitCode);
