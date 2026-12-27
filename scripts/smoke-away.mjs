// "I'm away for a while": marking it always takes an end time and the top bar says until when; meanwhile members at
// work may open round tables (one at a time, up to the total) and put drafts in the drawer, while slips wait and
// nothing is approved; "Don't tell me" holds a muted member's call and a crash still calls; coming back shows the
// report, ordered by urgency, every line going back to where it is; when the time runs out the report waits. The
// stand-in CLI only.
//   node scripts/smoke-away.mjs [--shots <folder>]
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import os from 'node:os';
import path from 'node:path';
import { parseArgs } from 'node:util';
import { electron } from './lib/electron.mjs';
import { deskAsList, pressDesk } from './lib/new-look.mjs';
import { terminalText as textInTerminal } from './lib/terminal-keys.mjs';

const root = path.resolve(import.meta.dirname, '..');
const { values: options } = parseArgs({ options: { shots: { type: 'string' } } });
const work = mkdtempSync(path.join(os.tmpdir(), 'ludyn-away-'));
const shotsDir = path.resolve(root, options.shots ?? path.join(work, 'shots'));
const profile = path.join(work, 'profile');
const game = path.join(work, 'game');
const bin = path.join(work, 'bin');
for (const folder of [shotsDir, profile, game, bin, path.join(work, 'local')]) mkdirSync(folder, { recursive: true });
writeFileSync(path.join(bin, 'claude.cmd'), ['@echo off', 'set "FAKECLI_PERSONA=claude"', `"${process.execPath}" "${path.join(root, 'tests', 'fixtures', 'fake-cli.mjs')}" %*`, ''].join('\r\n'));
writeFileSync(path.join(profile, 'settings.jsonc'), JSON.stringify({ 'cli.claudeCodePath': path.join(bin, 'claude.cmd'), 'language.interface': 'zh-TW' }));
const env = { ...process.env, LOCALAPPDATA: path.join(work, 'local') };
delete env.ELECTRON_RENDERER_URL;
let step = 0;
const passed = (text) => console.log(`  ok ${String(++step).padStart(2)}  ${text}`);
let exitCode = 0;
const app = await electron.launch({ executablePath: createRequire(import.meta.url)('electron'), args: [root, `--profile=${profile}`], env, timeout: 60_000 });
let win;
const $ = (id) => win.locator(`[data-testid="${id}"]`);
const until = async (read, what, ms = 20_000) => {
  const end = Date.now() + ms;
  for (;;) {
    const got = await read().catch(() => null);
    if (got) return got;
    if (Date.now() > end) throw new Error(`timed out: ${what}`);
    await new Promise((resolve) => setTimeout(resolve, 150));
  }
};
const shot = (name) => win.screenshot({ path: path.join(shotsDir, `${name}.png`) });
const size = (width, height) => app.evaluate(({ BrowserWindow }, [w, h]) => BrowserWindow.getAllWindows()[0].setContentSize(w, h), [width, height]);
const hhmm = (date) => `${String(date.getHours()).padStart(2, '0')}:${String(date.getMinutes()).padStart(2, '0')}`;
try {
  win = await app.firstWindow({ timeout: 30_000 });
  const live = () => win.locator('[data-testid="connection"][data-state="live"][data-ready="true"]').waitFor({ timeout: 30_000 });
  await live();
  await size(1366, 768);
  const access = await win.evaluate(() => window.ludynShell.getApiAccess());
  const api = async (method, route, body) => {
    const response = await fetch(access.baseUrl + route, { method, headers: { Authorization: `Bearer ${access.token}`, 'Content-Type': 'application/json' }, body: body === undefined ? undefined : JSON.stringify(body) });
    const text = await response.text();
    if (!response.ok) throw new Error(`${method} ${route} -> ${response.status} ${text}`);
    return text ? JSON.parse(text) : null;
  };
  const project = await api('POST', '/projects', { folderPath: game });
  await api('PATCH', `/projects/${project.id}`, { name: '城堡遊戲', isOpen: true });
  const designer = await api('POST', `/projects/${project.id}/members`, { roleId: 'designer', cli: 'claude-code', name: '企劃' });
  const engineer = await api('POST', `/projects/${project.id}/members`, { roleId: 'engineer', cli: 'claude-code', name: '程式' });
  const artist = await api('POST', `/projects/${project.id}/members`, { roleId: 'artist', cli: 'claude-code', name: '美術' });
  for (const one of [designer, engineer, artist]) {
    await api('POST', `/members/${one.id}/sessions`, { mode: 'fresh' });
    await until(async () => (await api('GET', `/members/${one.id}`)).session?.state === 'running', `${one.name} running`);
  }
  await win.reload();
  await live();
  // What leaves LUDYN towards the system: notifications and the flashing taskbar button.
  await app.evaluate(({ app }) => {
    const seen = (globalThis.__seen = { shown: [] });
    // A smoke's LUDYN shows no Windows notification: it says what it would show (src/main/call-toast.ts).
    app.on('ludyn-toast-shown', (toast) => seen.shown.push({ title: toast.title, body: toast.body }));
  });
  const shown = () => app.evaluate(() => globalThis.__seen.shown);
  const tell = (member, text) => api('POST', `/members/${member.id}/messages`, { text, images: [] });
  const paneText = async (member) => {
    await win.locator(`[data-testid="lineup"] [data-member="${member.id}"] [data-testid="member-select"]`).click();
    return textInTerminal(win.locator(`[data-testid="pane"][data-member="${member.id}"]`));
  };
  const tables = async () => (await api('GET', `/projects/${project.id}/round-tables`)).items;
  const waiting = async () => (await api('GET', '/sheet/waiting')).items;

  // 1. Marking away takes an end time; the top bar says until when.
  assert.equal(await $('away-chip').getAttribute('data-state'), 'off');
  assert.equal(await $('away-chip').innerText(), '我暫時不在');
  await $('away-chip').click();
  const setup = $('away-setup');
  await setup.waitFor();
  assert.equal(await setup.locator('[data-testid^="away-long-"]').count(), 5);
  assert.equal(await setup.locator('[data-testid^="away-long-"][aria-pressed="true"]').count(), 1);
  const setupText = await setup.innerText();
  for (const words of ['照手上的差事繼續做', '開圓桌討論：一次一場，這段時間最多', '不會叫醒沒在跑的隊員', '全場喊停', '收下交差、放行重件', '回答請示單、採用方針', '合併、推送、刪除', '常准規則照舊']) assert.ok(setupText.includes(words), words);
  assert.equal(await setup.locator('[data-testid^="away-quiet-"]:not([data-testid="away-quiet-member"])').count(), 6);
  assert.deepEqual(await setup.locator('[data-testid^="away-quiet-"]:not([data-testid="away-quiet-member"])').evaluateAll((boxes) => boxes.filter((box) => box.getAttribute('aria-pressed') === 'true').map((box) => box.dataset.testid)), ['away-quiet-handover', 'away-quiet-tables', 'away-quiet-drafts', 'away-quiet-letters']);
  await $('away-long-set').click();
  await $('away-go').click();
  await $('away-problem').waitFor();
  // A sentence, not the field's name; a time already past today is said to be tomorrow's.
  assert.equal(await $('away-problem').innerText(), '請填回來的時間。');
  const earlier = new Date(Date.now() - 60 * 60_000);
  if (earlier.getDate() === new Date().getDate()) {
    await $('away-time').fill(hhmm(earlier));
    assert.equal(await $('away-time-tomorrow').innerText(), '這個時間今天已經過了，算明天。');
  }
  const back = new Date(Date.now() + 90 * 60_000);
  await $('away-time').fill(hhmm(back));
  while (Number(await $('away-table-limit').getAttribute('data-value')) > 1) await $('away-table-less').click();
  await setup.locator(`[data-testid="away-quiet-member"][data-member="${artist.id}"]`).click();
  await shot('01-setup-1366');
  await $('away-go').click();
  await setup.waitFor({ state: 'detached' });
  await until(async () => (await $('away-chip').getAttribute('data-state')) === 'away', 'the chip says away');
  assert.equal(await $('away-chip').innerText(), `不在・到 ${hhmm(back)}・我回來了`);
  const state = await api('GET', '/away');
  assert.equal(state.now.tableLimit, 1);
  assert.deepEqual(state.now.quietMembers, [artist.id]);
  await until(async () => (await paneText(designer)).includes(`使用者暫時不在，到 ${hhmm(back)}`), 'the member at work was told');
  await pressDesk(win);
  await $('away-card').waitFor();
  assert.match(await $('away-card').innerText(), new RegExp(`你標了「我暫時不在」，到 ${hhmm(back)}。[^]*隊員照常做事；要你決定的都先留著。[^]*改時間或「不用告訴我」[^]*目前留著的：等你決定 0・做了 0`));
  await shot('02-away');
  await $('desk-close').click();
  passed('marking away needs an end time (a custom time left empty is refused); the top bar says until when; members at work were told; My desk says so');

  // 2. Meanwhile: a member at work opens a round table; the next one past the total is not opened; a draft in the drawer;
  //    a slip waits; nothing is approved.
  await tell(designer, 'raise-table tutorial e');
  await until(async () => (await tables()).length === 1, 'a round table opened');
  const [table] = await tables();
  assert.equal(table.topic, '第一關要不要教學？');
  assert.deepEqual(table.seats.map((seat) => seat.name), ['企劃', '程式']);
  await until(async () => /"result": ?"opened"/.test(await paneText(designer)), 'the member was told it opened');
  await until(async () => (await tables())[0].state !== 'running', 'the round table is over', 90_000);
  await tell(engineer, 'raise-table savepoints d');
  const soFar = async () => api('GET', `/away/${state.now.id}/report`);
  await until(async () => [...(await soFar()).done, ...(await soFar()).held].some((line) => line.kind === 'tableRefused' && line.why === 'limit'), 'the second one was not opened');
  assert.equal((await tables()).length, 1, 'no second round table');
  await tell(designer, 'drop-draft');
  await until(async () => (await soFar()).done.some((line) => line.kind === 'draft'), 'the draft in the drawer');
  // The muted member works a round: told apart in the report.
  await tell(artist, 'work');
  await until(async () => (await soFar()).held.some((line) => line.kind === 'rounds' && line.memberId === artist.id), 'the muted member\'s round, held');
  passed('a member at work opened a round table (seats from the names it gave); past the total of 1 none was opened; a draft went in the drawer');

  // 3. "Don't tell me": with LUDYN not in front, the muted member's slip calls no one; a crash still calls.
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].minimize());
  const before = (await shown()).length;
  await tell(artist, 'ask-slip art');
  await until(async () => (await waiting()).some((card) => card.memberId === artist.id), 'the slip waits');
  await new Promise((resolve) => setTimeout(resolve, 3500));
  assert.equal((await shown()).length, before, 'no call about the muted member');
  await tell(engineer, 'crash');
  await until(async () => (await shown()).length > before, 'the crash called', 15_000);
  assert.match((await shown()).at(-1).title, /程式/);
  await app.evaluate(({ BrowserWindow }) => {
    const window = BrowserWindow.getAllWindows()[0];
    window.restore();
    window.focus();
  });
  assert.ok((await waiting()).some((card) => card.memberId === artist.id), 'the slip still waits: nobody answered it');
  passed('"Don\'t tell me": the muted member\'s slip called no one and still waits; the crash called anyway');

  // 4. Back: the report. What waits by urgency, crash first; what was done; what was held; every line goes back.
  await $('away-chip').click();
  const report = $('away-report');
  await report.waitFor();
  await until(async () => (await report.locator('[data-testid="away-line"]').count()) > 0, 'the report lines');
  const urgencies = await report.locator('[data-testid="away-sec-waiting"] [data-testid="away-line"]').evaluateAll((lines) => lines.map((line) => line.dataset.urgency));
  assert.equal(urgencies[0], '3', 'the crash first');
  assert.deepEqual(urgencies, [...urgencies].sort((a, b) => Number(b) - Number(a)));
  const reportText = await report.innerText();
  assert.match(reportText, /你不在的時候[^]*\d\d:\d\d–\d\d:\d\d，\d+ 分[^]*等你決定 \d+[^]*做了 \d+[^]*沒告訴你的 \d+[^]*用了額度：估計 US\$\d+\.\d\d/);
  assert.match(reportText, /程式的 CLI 結束了（退出碼 3）[^]*美術問：立繪的檔名要不要統一？/);
  assert.ok(!/美術停在問題上/.test(reportText), 'the slip says it once');
  assert.match(reportText, /已經做了[^]*沒有任何東西被收下、放行、採用、合併、推送或刪除[^]*企劃開了圓桌「第一關要不要教學？」，散會了[^]*程式想開圓桌「存檔點放幾個？」，已經到你設的 1 場，沒有開/);
  assert.match(reportText, /企劃把「教學可以跳過：第一關加一顆「跳過」」建成差事草稿，放在抽屜[^]*先沒告訴你的[^]*美術做完 \d+ 輪/);
  const buttons = await report.locator('button').allInnerTexts();
  assert.ok(!buttons.some((text) => /^(收下|准|採用|合併|推送|刪除)/.test(text.trim())), 'nothing in the report approves');
  await shot('03-report-1366');
  await report.locator('[data-testid="away-line"][data-kind="slip"]').click();
  await report.waitFor({ state: 'detached' });
  await $('tray').waitFor();
  assert.ok(await win.locator('[data-testid="tray-card"]').first().isVisible());
  await deskAsList(win);
  await $('desk-away-open').click();
  await report.waitFor();
  await $('away-later').click();
  await until(async () => (await paneText(designer)).includes('使用者回來了'), 'told on coming back');
  await pressDesk(win);
  passed('back: the report says how long, what waits (the crash first, then the slip), what was done (the round table, the one not opened), what was held (rounds of the muted member); no line approves; a line goes back to the tray; it stays on My desk; members were told');

  // 5. Narrow.
  await size(860, 540);
  await $('desk-away-open').click();
  await report.waitFor();
  // The foot's note comes with the report itself, which is read after the dialog opens.
  await report.locator('.awayreport__foot > .away__note').waitFor();
  // 等一下再看 and the line beside it in view without scrolling; the lines scroll above
  // them.
  const reportBox = await win.evaluate(() => {
    const later = document.querySelector('[data-testid="away-later"]').getBoundingClientRect();
    const note = document.querySelector('.awayreport__foot > .away__note').getBoundingClientRect();
    return { later: later.bottom, note: note.bottom, height: innerHeight };
  });
  assert.ok(reportBox.later <= reportBox.height && reportBox.note <= reportBox.height, JSON.stringify(reportBox));
  await shot('04-report-860');
  await $('away-later').click();
  await $('away-chip').click();
  await setup.waitFor();
  await shot('05-setup-860');
  passed('860×540: the report and the setup fit (the setup box scrolls)');

  // 6. The time runs out: away ends by itself, the report waits.
  await $('away-long-set').click();
  const soon = new Date(Date.now() + 60_000);
  await $('away-time').fill(hhmm(soon));
  await $('away-go').click();
  await setup.waitFor({ state: 'detached' });
  await size(1366, 768);
  await until(async () => (await $('away-chip').getAttribute('data-state')) === 'timeUp', 'the time ran out', 130_000);
  assert.equal(await $('away-chip').innerText(), '時間到了・看總彙報');
  await pressDesk(win);
  await $('away-card').waitFor();
  assert.match(await $('away-card').innerText(), /時間到了（\d\d:\d\d），你還沒回來。[^]*隊員照一般的規則繼續做；總彙報留著，等你回來再看。[^]*看總彙報/);
  await shot('06-time-up');
  await $('away-see-report').click();
  await report.waitFor();
  await $('away-later').click();
  await until(async () => (await $('away-chip').getAttribute('data-state')) === 'off', 'seen: the chip is back to mark away');
  passed('when the time ran out away ended by itself; the top bar and My desk say the report waits; once seen, the chip is back');
} catch (error) {
  exitCode = 1;
  console.error(error);
  await win?.screenshot({ path: path.join(shotsDir, 'zz-failure.png') }).catch(() => undefined);
} finally {
  await app.close().catch(() => undefined);
}
console.log(exitCode === 0 ? `\n${step} checks passed. Pictures: ${shotsDir}` : `\n${step} checks passed before the failure (${shotsDir}).\nFAILED`);
process.exit(exitCode);
