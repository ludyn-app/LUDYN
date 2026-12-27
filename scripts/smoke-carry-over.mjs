// Carry-over notes: the 75% reminder, asking during a round, the note handed in with the member tool, changing a part,
// asking again, "New conversation, carry on" (the new conversation begins with the note; the quest keeps it), stopping
// waiting, LUDYN asking by itself at 90%, the CLI compacting by itself, and the narrow window. The stand-in CLI only;
// the context comes through LUDYN's statusLine.
//   node scripts/smoke-carry-over.mjs [--shots <folder>]
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import os from 'node:os';
import path from 'node:path';
import { parseArgs } from 'node:util';
import { electron } from './lib/electron.mjs';
import { latestStart } from './lib/stand-in-records.mjs';
import { enterIn } from './lib/terminal-keys.mjs';

const root = path.resolve(import.meta.dirname, '..');
const { values: options } = parseArgs({ options: { shots: { type: 'string' } } });
const work = mkdtempSync(path.join(os.tmpdir(), 'ludyn-carry-over-'));
const shotsDir = path.resolve(root, options.shots ?? path.join(work, 'shots'));
const profile = path.join(work, 'profile');
const game = path.join(work, 'game');
const bin = path.join(work, 'bin');
for (const folder of [shotsDir, profile, game, bin, path.join(work, 'local')]) mkdirSync(folder, { recursive: true });
const record = path.join(work, 'started-claude.json');
writeFileSync(path.join(bin, 'claude.cmd'), ['@echo off', 'set "FAKECLI_PERSONA=claude"', `set "FAKECLI_RECORD=${record}"`, `"${process.execPath}" "${path.join(root, 'tests', 'fixtures', 'fake-cli.mjs')}" %*`, ''].join('\r\n'));
writeFileSync(path.join(profile, 'settings.jsonc'), JSON.stringify({ 'cli.claudeCodePath': path.join(bin, 'claude.cmd'), 'language.interface': 'zh-TW' }));
const env = { ...process.env, LOCALAPPDATA: path.join(work, 'local') };
delete env.ELECTRON_RENDERER_URL;
const sample = (() => {
  const line = JSON.parse(readFileSync(path.join(root, 'tests/fixtures/cli-recordings/claude-statusline.jsonl'), 'utf8').trim().split('\n').at(-1));
  return line.status ?? line;
})();
let step = 0;
/** 換新對話接著做 and the line under it are whole and in view inside the panel, which is in the window; the parts scroll. */
const footInView = async (win) => {
  const box = await win.evaluate(() => {
    const panel = document.querySelector('[data-testid="carry-panel"]').getBoundingClientRect();
    const on = document.querySelector('[data-testid="carry-on"]').getBoundingClientRect();
    const said = document.querySelector('[data-testid="carry-foot"] .carry__go > small').getBoundingClientRect();
    return { panelBottom: panel.bottom, onTop: on.top, onBottom: on.bottom, saidBottom: said.bottom, panelTop: panel.top, height: innerHeight };
  });
  assert.ok(box.panelBottom <= box.height + 1, `panel inside the window ${JSON.stringify(box)}`);
  assert.ok(box.onTop >= box.panelTop && box.saidBottom <= box.panelBottom + 1, `the button and the line under it inside the panel ${JSON.stringify(box)}`);
};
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
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
};
const shot = (name) => win.screenshot({ path: path.join(shotsDir, `${name}.png`) });
const size = (width, height) => app.evaluate(({ BrowserWindow }, [w, h]) => BrowserWindow.getAllWindows()[0].setContentSize(w, h), [width, height]);
// One record per start (scripts/lib/stand-in-records.mjs); a step looks at the latest.
const started = () => latestStart(record);
/** LUDYN's statusLine for the member, run as Claude Code runs it: the context at this percent. */
const context = (percent) =>
  new Promise((resolve) => {
    const settings = JSON.parse(readFileSync(started().args[started().args.indexOf('--settings') + 1], 'utf8'));
    const child = spawn('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', settings.statusLine.command], { windowsHide: true });
    child.on('close', resolve);
    child.stdin.end(JSON.stringify({ ...sample, context_window: { ...sample.context_window, used_percentage: percent } }), 'utf8');
  });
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
  await api('PATCH', `/projects/${project.id}`, { name: '星塵小鎮', isOpen: true });
  const member = await api('POST', `/projects/${project.id}/members`, { roleId: 'engineer', cli: 'claude-code', name: '阿澈' });
  await api('POST', `/members/${member.id}/sessions`, { mode: 'fresh' });
  await until(async () => (await api('GET', `/members/${member.id}`)).session?.state === 'running', 'the member running');
  await win.reload();
  await live();
  await api('POST', `/members/${member.id}/quests`, { title: '存檔系統', text: '做存檔。' });
  await until(async () => (await api('GET', '/quests')).items.some((one) => one.holderMemberId === member.id && !one.upNext), 'the quest in hand');
  await until(async () => { const { now } = await api('GET', `/members/${member.id}`); return now.turn === null && now.finished; }, 'its first turn over');
  const carry = () => api('GET', `/members/${member.id}/carry-over`);
  const pane = win.locator(`[data-testid="pane"][data-member="${member.id}"]`);
  const typeIn = async (text) => {
    await enterIn(win, pane, text);
  };
  const turnIs = (on) => until(async () => ((await api('GET', `/members/${member.id}`)).now.turn !== null) === on, on ? 'a round under way' : 'the round over');
  await win.locator(`[data-testid="lineup"] [data-member="${member.id}"] [data-testid="member-select"]`).click();
  await pane.waitFor();

  // 1. 75%: the reminder; asked during a round, it waits for the round's end; the queued message waits for the note.
  await context(78);
  await $('carry-strip').waitFor();
  assert.equal(await $('carry-strip').getAttribute('data-level'), 'amber');
  assert.match(await $('carry-strip').innerText(), /context 用了 78%。這輪做完後，可以先請阿澈寫一張接續單，再換一段新對話接著做。[^]*現在請他寫接續單[^]*先不用/);
  await shot('01-amber-1366');
  await typeIn('start');
  await turnIs(true);
  await $('carry-ask').click();
  await $('carry-writing').waitFor();
  assert.equal((await carry()).note.sent, false, 'not sent in the middle of the round');
  await api('PUT', `/members/${member.id}/draft`, { text: '接著把讀檔做完', sendAfterTurn: true });
  assert.equal(await pane.locator('[data-testid="composer-box"]').getAttribute('placeholder'), '寫好接續單後才送');
  await shot('02-asking');
  await typeIn('finish');
  await until(async () => (await carry()).note?.state === 'ready', 'the note handed in', 20_000);
  await $('carry-on').waitFor();
  assert.match(await $('carry-panel').innerText(), /接續單[^]*阿澈寫的・\d\d:\d\d[^]*目前在做什麼[^]*做存檔系統的讀檔[^]*做到哪[^]*SaveSlot\.ts 寫好了，測試還沒過[^]*下一步[^]*修 load 的測試[^]*要注意什麼[^]*不要動 v1 的存檔格式[^]*換新對話後，這張會交給阿澈當第一句。也會留在差事「存檔系統」的紀錄裡。/);
  await new Promise((resolve) => setTimeout(resolve, 1500));
  assert.equal((await api('GET', `/members/${member.id}/draft`)).text, '接著把讀檔做完', 'the queued message waits for the note');
  await footInView(win);
  await shot('03-ready');
  passed('75%: the reminder; asked during a round it went in when the round ended; the note is in; the queued message waits');

  // 2. Change a part; ask again.
  await $('carry-edit').click();
  await $('carry-edit-next').fill('先修 load 的測試，再跑一次全部');
  assert.equal(await $('carry-on').isDisabled(), true);
  assert.equal(await $('carry-finish-editing').innerText(), '改好了才能換。');
  await $('carry-done-editing').click();
  await until(async () => (await carry()).note.edited.next === '先修 load 的測試，再跑一次全部', 'the change kept');
  await until(async () => /下一步[^]*你改過[^]*先修 load 的測試，再跑一次全部/.test(await $('carry-part-next').innerText()), 'the changed part shown');
  assert.equal((await carry()).note.written.next, '修 load 的測試', "the member's words kept");
  await shot('04-changed');
  await $('carry-ask-again').click();
  await $('carry-why').fill('把沒過的測試名字寫上');
  assert.match(await $('carry-ask-again-dialog').innerText(), /會再送一句給阿澈，多用一輪的額度。/);
  await $('carry-why-send').click();
  await until(async () => (await carry()).note?.written.progress === 'load 的測試 test_load_slot3 沒過', 'written again', 20_000);
  await until(async () => /test_load_slot3/.test(await $('carry-part-progress').innerText()), 'the new note shown');
  passed('改 marks the part 你改過 and holds back the switch until 改好了; 請他重寫… brings a new note');

  // 3. New conversation, carry on.
  const before = started().pid;
  await $('carry-on').click();
  await until(async () => started().pid !== before, 'a new CLI', 20_000);
  const firstMessage = started().args.find((argument) => argument.startsWith('［LUDYN］這是你上一段對話留下的接續單'));
  assert.ok(firstMessage, 'the new conversation begins with the note');
  assert.match(firstMessage, /做到哪：load 的測試 test_load_slot3 沒過 下一步：修 load 的測試 要注意什麼：/);
  await $('carry-handed').waitFor();
  assert.match(await $('carry-panel').innerText(), /已交回[^]*換了新對話，這張已經交給阿澈。新對話的第一句就是它。/);
  assert.equal(await $('carry-said').innerText(), '換好了：阿澈照接續單接著做。');
  await shot('05-handed');
  await until(async () => (await api('GET', `/members/${member.id}`)).session?.state === 'running', 'the new conversation running');
  await new Promise((resolve) => setTimeout(resolve, 1500));
  await typeIn('work');
  await until(async () => (await api('GET', `/members/${member.id}/draft`)).text === '', 'the queued message sent after the first round', 15_000);
  await $('carry-put-away').click();
  await $('open-quests').click();
  await win.locator('[data-testid="quest-row"]', { hasText: '存檔系統' }).first().locator('[data-testid="quest-open"]').click();
  await $('quest-carry-over').waitFor();
  assert.match(await $('quest-carry-over').innerText(), /接續單[^]*阿澈寫的[^]*已交回/);
  await shot('06-quest-record');
  passed('換新對話接著做: a new conversation whose first message is the note; 已交回; the queued message went after; the quest keeps the note');

  // 4. Stop waiting; the CLI compacting by itself; 90% asks by itself.
  await $('open-crew').click();
  await win.locator(`[data-testid="lineup"] [data-member="${member.id}"] [data-testid="member-select"]`).click();
  await context(80);
  await $('carry-strip').waitFor();
  await typeIn('start');
  await turnIs(true);
  await $('carry-ask').click();
  await $('carry-stop-waiting').waitFor();
  await api('PUT', `/members/${member.id}/draft`, { text: '先別管接續單', sendAfterTurn: true });
  await $('carry-stop-waiting').click();
  await until(async () => (await $('carry-said').innerText()) === '沒等接續單：你排著的話已經照順序送出，對話沒換。', 'the stop-waiting line');
  await typeIn('finish');
  await until(async () => (await api('GET', `/members/${member.id}/draft`)).text === '', 'the queued message sent', 15_000);
  assert.equal((await carry()).note, null);
  // Claude Code's PreCompact hook, as the CLI would call it.
  const settings = JSON.parse(readFileSync(started().args[started().args.indexOf('--settings') + 1], 'utf8'));
  const hook = settings.hooks.PreCompact[0].hooks[0];
  const answered = await fetch(hook.url, { method: 'POST', headers: { Authorization: `Bearer ${started().env.LUDYN_SIGNAL_TOKEN}`, 'Content-Type': 'application/json' }, body: JSON.stringify({ trigger: 'auto' }) });
  assert.equal(answered.status, 204);
  await until(async () => /自己壓縮了前文，接續單還沒寫。壓縮後一些細節可能已經不見了。/.test(await $('carry-strip').innerText()), 'the compacted strip');
  assert.equal(await $('carry-strip').getAttribute('data-level'), 'red');
  await shot('07-compacted');
  passed('不等了: the note called off, the queued message went in order, nothing switched; the CLI compacting by itself is said in red');

  // 5. A new conversation at 92%: LUDYN asks when the round ends.
  await api('DELETE', `/sessions/${(await api('GET', `/members/${member.id}`)).session.id}`);
  await until(async () => (await api('GET', `/members/${member.id}`)).session?.state !== 'running', 'ended');
  const pid = started().pid;
  await api('POST', `/members/${member.id}/sessions`, { mode: 'fresh' });
  await until(async () => started().pid !== pid && (await api('GET', `/members/${member.id}`)).session?.state === 'running', 'running again', 20_000);
  await new Promise((resolve) => setTimeout(resolve, 1500));
  await context(92);
  await until(async () => /context 用了 92%。這輪做完時 LUDYN 已經請阿澈寫接續單/.test(await $('carry-strip').innerText()), 'the red strip');
  await typeIn('work');
  await until(async () => (await carry()).note?.state === 'ready' && (await carry()).note.auto === true, 'asked by itself and handed in', 20_000);
  passed('92%: the red strip; when the round ended LUDYN asked by itself and the note came in');

  // 6. Narrow: the note takes the terminal's place; 先收起來 puts it back.
  await size(860, 540);
  await $('carry-panel').waitFor();
  assert.equal(await pane.locator('[data-testid="worksheet"]').isVisible(), false, 'the note in place of the work area');
  // 860×540: the buttons share a row; at least a few lines of the parts show before them.
  const narrowBox = await pane.evaluate((root) => {
    const box = (id) => root.querySelector(`[data-testid="${id}"]`).getBoundingClientRect();
    return { scroll: box('carry-scroll').height, edit: box('carry-edit').top, on: box('carry-on').top };
  });
  assert.ok(narrowBox.scroll >= 70, JSON.stringify(narrowBox));
  assert.ok(Math.abs(narrowBox.edit - narrowBox.on) < 4, `one row ${JSON.stringify(narrowBox)}`);
  await shot('08-narrow');
  await $('carry-put-away').click();
  await $('carry-see').waitFor();
  assert.equal(await pane.locator('[data-testid="worksheet"]').isVisible(), true);
  await shot('09-narrow-away');
  await size(1366, 768);
  passed('860×540: the note in place of the work area, 先收起來 brings it back with 看接續單 on the strip');
} catch (error) {
  exitCode = 1;
  console.error(error);
  await win?.screenshot({ path: path.join(shotsDir, 'zz-failure.png') }).catch(() => undefined);
} finally {
  await app.close().catch(() => undefined);
}
console.log(exitCode === 0 ? `\n${step} checks passed. Pictures: ${shotsDir}` : `\n${step} checks passed before the failure (${shotsDir}).\nFAILED`);
process.exit(exitCode);
