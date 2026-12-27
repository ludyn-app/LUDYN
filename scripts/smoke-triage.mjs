// The assistant's triage: a member's slip handed to the resident assistant comes back as a letter (four points, one
// proposed working rule); leaving it changes nothing; taking it goes through wet ink and only then answers the slip and
// puts a lesson on the shelf; changing the call makes a round table of it with nothing taken; a big one suggests a
// round table whose form opens filled in, nothing done before. The stand-in CLI only.
//   node scripts/smoke-triage.mjs [--shots <folder>]
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import os from 'node:os';
import path from 'node:path';
import { parseArgs } from 'node:util';
import { electron } from './lib/electron.mjs';
import { pressDesk, setScope } from './lib/new-look.mjs';
import { enterIn } from './lib/terminal-keys.mjs';

const root = path.resolve(import.meta.dirname, '..');
const { values: options } = parseArgs({ options: { shots: { type: 'string' } } });
const work = mkdtempSync(path.join(os.tmpdir(), 'ludyn-triage-'));
const shotsDir = path.resolve(root, options.shots ?? path.join(work, 'shots'));
const profile = path.join(work, 'profile');
const game = path.join(work, 'game');
const bin = path.join(work, 'bin');
for (const folder of [shotsDir, profile, game, path.join(game, 'art'), bin, path.join(work, 'local')]) mkdirSync(folder, { recursive: true });
writeFileSync(path.join(game, 'art', 'hero.png'), 'x');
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
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
};
const shot = (name) => win.screenshot({ path: path.join(shotsDir, `${name}.png`) });
const size = (width, height) => app.evaluate(({ BrowserWindow }, [w, h]) => BrowserWindow.getAllWindows()[0].setContentSize(w, h), [width, height]);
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
  const wuli = await api('POST', `/projects/${project.id}/members`, { roleId: 'assistant', cli: 'claude-code', name: '霧莉' });
  const artist = await api('POST', `/projects/${project.id}/members`, { roleId: 'artist', cli: 'claude-code', name: '小薰' });
  const coder = await api('POST', `/projects/${project.id}/members`, { roleId: 'engineer', cli: 'claude-code', name: '阿澈' });
  for (const one of [wuli, artist, coder]) {
    await api('POST', `/members/${one.id}/sessions`, { mode: 'fresh' });
    await until(async () => (await api('GET', `/members/${one.id}`)).session?.state === 'running', `${one.name} running`);
  }
  await win.reload();
  await live();
  const say = async (member, text) => {
    // My Desk is a page over the crew column since the sticker look (2026-12-19): leave it first.
    if ((await $('desk-panel').count()) > 0) await $('desk-close').click();
    await win.locator(`[data-testid="lineup"] [data-member="${member.id}"] [data-testid="member-select"]`).click();
    const pane = win.locator(`[data-testid="pane"][data-member="${member.id}"]`);
    await pane.waitFor();
    await enterIn(win, pane, text);
  };
  const waiting = async () => (await api('GET', '/sheet/waiting')).items;
  const slipOf = async (question, member = artist) => (await waiting()).find((card) => card.memberId === member.id && card.item.questions?.[0]?.question === question);
  const openDesk = async () => {
    if ((await $('desk-panel').count()) === 0) await pressDesk(win);
    await $('tray').waitFor();
  };
  const lessons = async () => (await api("GET", `/projects/${project.id}/shelf`)).items;
  const wall = async () => (await api('GET', `/projects/${project.id}/decisions`)).items;
  const card = (id) => win.locator(`[data-testid="tray-card"][data-item="${id}"]`);
  const letterCard = () => win.locator('[data-testid="triage-slip"]').first();

  // 1. A small one: the user's click hands the slip to her; her letter comes back with the four points and one rule.
  await say(artist, 'ask-slip art');
  const first = await until(() => slipOf('立繪的檔名要不要統一？'), 'the slip');
  await openDesk();
  await card(first.item.id).locator('[data-testid="triage-ask"]').click();
  await card(first.item.id).locator('[data-testid="triage-with-her"]').waitFor();
  assert.equal(await card(first.item.id).locator('[data-testid="triage-with-her"]').innerText(), '霧莉在看這件事。');
  // Not handed in yet: the user can take it back.
  assert.equal(await card(first.item.id).locator('[data-testid="triage-take-back"]').innerText(), '收回');
  await letterCard().waitFor({ timeout: 20_000 });
  const letterText = await letterCard().innerText();
  assert.match(letterText, /信[^]*角色立繪的檔名要不要統一？[^]*霧莉寫的・\d\d:\d\d[^]*起因：小薰：立繪的檔名要不要統一？[^]*看那張請示單/);
  assert.match(letterText, /霧莉判斷[^]*影響小[^]*會動到的檔：0 個（舊檔不改名）[^]*會碰到的隊員：1 位（美術）[^]*能不能還原：能：之後到書架把這則心得退役[^]*額外花費：沒有/);
  assert.match(letterText, /LUDYN 找不到這些檔/);
  assert.match(letterText, /方針提案[^]*角色立繪的檔名一律小寫加底線，例如 wuli_01\.png。[^]*適用範圍：只在這個專案[^]*採用後會發生什麼：小薰的請示單會回覆：小寫加底線，角色立繪的檔名一律小寫加底線，例如 wuli_01\.png。 書架多一則心得「角色立繪的檔名一律小寫加底線，例如 wuli_01\.png。」 決策牆記一筆方針。/);
  assert.match(letterText, /沒回覆就不生效。小薰的請示單在你採用或自己回答之前，會一直等著。/);
  await letterCard().scrollIntoViewIfNeeded();
  await shot('01-letter-1366');
  passed('a slip handed to her by the user; her letter: the four points (a path outside the project not found), one rule, what taking it would do');

  // 2. Leave it: nothing changes; the slip still waits; the wall says Left.
  const before = (await lessons()).length;
  await letterCard().locator('[data-testid="triage-leave"]').click();
  await until(async () => (await $('tray-said').innerText()) === '沒有採用。小薰的請示單還在等你回答；這封信留在決策牆，蓋「不採用」。', 'the left line');
  assert.ok(await slipOf('立繪的檔名要不要統一？'), 'the slip still waits');
  assert.equal((await lessons()).length, before);
  const left = (await wall()).find((entry) => entry.source === 'rule');
  assert.equal(left.chosen, -1);
  passed('不採用: nothing took effect, the slip still waits, the decision wall has it stamped Left');

  // 3. Taken, changed first: wet ink, then the slip is answered with her pick and the rule, and the shelf has the lesson.
  await card(first.item.id).locator('[data-testid="triage-ask"]').click();
  await until(async () => (await letterCard().getAttribute('data-state')) === 'letter', 'the second letter', 20_000);
  await letterCard().locator('[data-testid="triage-edit"]').click();
  assert.equal(await letterCard().locator('[data-testid="triage-take"]').isDisabled(), true, 'no taking before 改好了');
  await letterCard().locator('[data-testid="triage-rule-edit"]').fill('角色立繪的檔名一律小寫加底線（含表情圖）。');
  await letterCard().locator('[data-testid="triage-done-editing"]').click();
  assert.match(await letterCard().locator('[data-testid="triage-rule"]').innerText(), /方針提案[^]*你改過[^]*角色立繪的檔名一律小寫加底線（含表情圖）。/);
  await letterCard().locator('[data-testid="triage-take"]').click();
  await letterCard().locator('[data-testid="triage-ink-left"]').waitFor();
  assert.ok(await slipOf('立繪的檔名要不要統一？'), 'nothing went while the ink is wet');
  await shot('02-wet-ink');
  await letterCard().locator('[data-testid="triage-withdraw"]').click();
  await new Promise((resolve) => setTimeout(resolve, 2000));
  assert.ok(await slipOf('立繪的檔名要不要統一？'), '收回: nothing went');
  assert.equal((await lessons()).length, before);
  await letterCard().locator('[data-testid="triage-take"]').click();
  await until(async () => /^已採用：小薰的請示單已回覆，書架多一則心得「角色立繪的檔名一律小寫加底線（含表情圖）。」$/.test(await $('tray-said').innerText()), 'the taken line', 10_000);
  await until(async () => !(await slipOf('立繪的檔名要不要統一？')), 'the slip answered', 10_000);
  const lesson = await until(async () => (await lessons()).find((one) => one.claim === '角色立繪的檔名一律小寫加底線（含表情圖）。'), 'the lesson');
  assert.equal(lesson.authorKind, 'rule');
  const taken = (await wall()).find((entry) => entry.source === 'rule' && entry.chosen === 0);
  assert.equal(taken.chosenText, '角色立繪的檔名一律小寫加底線（含表情圖）。');
  // The two letters with the same question say how each was settled.
  await until(async () => { const words = await $('tray-recent').innerText(); return words.includes('霧莉的信（採用）：') && words.includes('小薰：'); }, 'the taken letter and the answered slip in 剛批過');
  const recentLines = await $('tray-recent').locator('[data-testid="tray-recent-line"]').allInnerTexts();
  assert.ok(recentLines.some((line) => line.startsWith('霧莉的信（不採用）：')), JSON.stringify(recentLines));
  assert.ok(recentLines.some((line) => line.startsWith('小薰：')), JSON.stringify(recentLines));
  assert.equal(new Set(recentLines).size, recentLines.length, 'no line twice');
  await shot('03-taken');
  passed('採用 after 改一下: wet ink first (收回 sent nothing); then the slip answered, the shelf has the lesson from "a working rule you took", the wall has it');

  // 4. Change the call: the letter becomes a round-table suggestion; nothing is taken.
  await say(artist, 'ask-slip art');
  const second = await until(async () => (await waiting()).find((one) => one.memberId === artist.id && one.item.id !== first.item.id && !one.triage), 'another slip');
  await openDesk();
  await card(second.item.id).locator('[data-testid="triage-ask"]').click();
  const rejudgeCard = win.locator('[data-testid="triage-slip"][data-state="letter"]');
  await rejudgeCard.waitFor({ timeout: 20_000 });
  await rejudgeCard.locator('[data-testid="triage-to-table"]').click();
  assert.match(await $('triage-rejudge-dialog').innerText(), /霧莉會把這封信改成一場圓桌的建議，題目照這封信的題目。方針提案收回，不會生效。[^]*為什麼（可空），霧莉以後判斷時會參考/);
  await $('triage-why').fill('檔名會牽動整套美術流程');
  await $('triage-rejudge-send').click();
  const asTable = win.locator('[data-testid="triage-slip"][data-state="table"]');
  await asTable.waitFor();
  assert.match(await asTable.innerText(), /建議開圓桌[^]*你改判過[^]*建議的圓桌[^]*角色立繪的檔名要不要統一？[^]*在桌上：小薰/);
  assert.equal((await lessons()).length, before + 1, 'nothing more on the shelf');
  await asTable.scrollIntoViewIfNeeded();
  await shot('04-rejudged');
  await asTable.locator('[data-testid="triage-later"]').click();
  await $('triage-folded').waitFor();
  passed('改判：開圓桌: a round-table suggestion with the letter\'s question, marked 你改判過; the rule did not take effect; 先放著 folds it');

  // 5. A big one: a suggested round table; 開圓桌 opens the form filled in; nothing happens before it starts.
  // Another member: 小薰's CLI still waits on the slip turned into a round table.
  await say(coder, 'ask-slip save');
  const third = await until(() => slipOf('存檔要不要現在就支援雲端同步？', coder), 'the save slip');
  await openDesk();
  await card(third.item.id).locator('[data-testid="triage-ask"]').click();
  const big = win.locator('[data-testid="triage-slip"][data-state="table"]', { hasText: '存檔要不要支援雲端同步？' });
  await big.waitFor({ timeout: 20_000 });
  assert.match(await big.innerText(), /影響大[^]*能不能還原：不容易：存檔格式改了，舊存檔要轉換[^]*在桌上：小薰、霧莉 （可以在開會前改）[^]*開圓桌之前什麼都不會發生；阿澈的請示單照樣等你。/);
  assert.equal(await big.locator('[data-testid="triage-undo"] b').getAttribute('data-warn'), 'true');
  await big.scrollIntoViewIfNeeded();
  await shot('05-big');
  const tablesBefore = (await api('GET', `/projects/${project.id}/round-tables`)).items.length;
  await big.locator('[data-testid="triage-open-table"]').click();
  await $('rt-plan').waitFor();
  assert.equal(await $('rt-topic').inputValue(), '存檔要不要現在就支援雲端同步？');
  assert.deepEqual(await win.locator('[data-testid="rt-seat-form"] input.input').evaluateAll((inputs) => inputs.map((input) => input.value).filter(Boolean)), ['小薰', '霧莉']);
  await shot('06-table-form');
  await win.keyboard.press('Escape');
  await $('rt-plan').waitFor({ state: 'detached' });
  assert.equal((await api('GET', `/projects/${project.id}/round-tables`)).items.length, tablesBefore, 'no round table before it starts');
  assert.ok(await slipOf('存檔要不要現在就支援雲端同步？', coder), 'the slip still waits');
  passed('a big one: 建議開圓桌 (不容易 in the warning colour); 開圓桌 opens the form with the question and the seats filled in; closing it leaves nothing done');

  // 6. Narrow; and "send members' slips to her first" in the project's settings.
  await size(860, 540);
  await openDesk();
  await win.locator('[data-testid="triage-slip"][data-state="table"]', { hasText: '存檔要不要支援雲端同步？' }).scrollIntoViewIfNeeded();
  await shot('07-narrow');
  await size(1366, 768);
  await $('desk-close').click();
  await $('open-settings').click();
  await $('settings-tab-crew').click();
  await setScope(win, `project:${project.id}`);
  await $('triage-slips-first').check();
  await until(async () => (await api('GET', `/projects/${project.id}/triage`)).slipsFirst === true, 'the setting kept');
  await shot('08-setting');
  // 阿澈's CLI waits on the save slip: answered here, it goes on.
  await api('POST', `/sheet-items/${third.item.id}/answer`, { answers: { '存檔要不要現在就支援雲端同步？': '之後再說' } });
  await until(async () => !(await slipOf('存檔要不要現在就支援雲端同步？', coder)), 'the save slip answered', 10_000);
  await $('open-crew').click();
  await say(coder, 'ask-slip art');
  await until(async () => (await api('GET', `/projects/${project.id}/triage`)).open.some((one) => one.state === 'asking' || one.state === 'letter'), 'a new slip sent to her first', 20_000);
  passed('860×540 keeps the tray layout; with 隊員的請示單先交給霧莉看 on, a new slip goes to her by itself');
} catch (error) {
  exitCode = 1;
  console.error(error);
  await win?.screenshot({ path: path.join(shotsDir, 'zz-failure.png') }).catch(() => undefined);
} finally {
  await app.close().catch(() => undefined);
}
console.log(exitCode === 0 ? `\n${step} checks passed. Pictures: ${shotsDir}` : `\n${step} checks passed before the failure (${shotsDir}).\nFAILED`);
process.exit(exitCode);
