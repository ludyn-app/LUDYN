// The decision wall: stamped slips on the bookshelf's 決策牆 tab, the filters and find, the options of the time,
// overturning through a new slip on My Desk, the narrow window's filters. The stand-in CLI only.
//   node scripts/smoke-wall.mjs [--shots <folder>]
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import os from 'node:os';
import path from 'node:path';
import { parseArgs } from 'node:util';
import { electron } from './lib/electron.mjs';
import { pressDesk } from './lib/new-look.mjs';

const root = path.resolve(import.meta.dirname, '..');
const { values: options } = parseArgs({ options: { shots: { type: 'string' } } });
const work = mkdtempSync(path.join(os.tmpdir(), 'ludyn-wall-'));
const shotsDir = path.resolve(root, options.shots ?? path.join(work, 'shots'));
const profile = path.join(work, 'profile');
const game = path.join(work, 'game');
const bin = path.join(work, 'bin');
for (const folder of [shotsDir, profile, game, bin, path.join(work, 'local')]) mkdirSync(folder, { recursive: true });
writeFileSync(path.join(bin, 'claude.cmd'), ['@echo off', 'set "FAKECLI_PERSONA=claude"', `"${process.execPath}" "${path.join(root, 'tests', 'fixtures', 'fake-cli.mjs')}" %*`, ''].join(os.EOL));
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
const entries = () => win.locator('[data-testid="wall-entry"]');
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
  // A second member: the stand-in stays in its turn after a slip, so the second slip is another member's.
  const artist = await api('POST', `/projects/${project.id}/members`, { roleId: 'artist', cli: 'claude-code', name: '小薰' });
  for (const one of [member, artist]) {
    await api('POST', `/members/${one.id}/sessions`, { mode: 'fresh' });
    await until(async () => (await api('GET', `/members/${one.id}`)).session?.state === 'running', 'the member running');
  }
  await win.reload();
  await live();
  const quest = await api('POST', `/members/${member.id}/quests`, { title: '存檔系統', text: '做存檔。' });
  await until(async () => (await api('GET', '/quests')).items.some((one) => one.holderMemberId === member.id && !one.upNext), 'the quest in hand');
  await until(async () => { const { now } = await api('GET', `/members/${member.id}`); return now.turn === null && now.finished; }, 'its first turn over');
  const wall = () => api('GET', `/projects/${project.id}/decisions`).then((body) => body.items);

  // Two slips stamped on My Desk: an option, then words of the user's own (親批).
  await api('POST', `/members/${member.id}/messages`, { text: 'ask-card' });
  await pressDesk(win);
  const card = win.locator('[data-testid="tray-card"]');
  await card.waitFor({ timeout: 20_000 });
  await card.locator('[data-testid="request-option"]').nth(1).click();
  await card.locator('[data-testid="request-stamp"]').click();
  await until(async () => (await wall()).length === 1, 'the first on the wall once the ink is dry');
  await api('POST', `/members/${artist.id}/messages`, { text: 'ask-card' });
  const second = await until(async () => (await api('GET', '/sheet/waiting')).items.find((one) => one.memberId === artist.id && one.item.kind === 'question'), 'a second slip');
  await api('POST', `/sheet-items/${second.item.id}/answer`, { answers: {}, note: '都不要，用金色' });
  await until(async () => (await wall()).length === 2, 'the second on the wall');
  // A helper asked for, and refused.
  await api('POST', `/members/${member.id}/tools/ask_for_helper`, { task: '把價目表轉成 JSON', note: '讀 prices.csv，寫 prices.json。' });
  const helper = await until(async () => (await api('GET', '/sheet/waiting')).items.find((one) => one.helper), 'the helper slip');
  await api('POST', `/helpers/${helper.helper.id}`, { allow: false });
  await until(async () => (await wall()).length === 3, 'the helper slip on the wall');
  await $('desk-close').click();

  // 1. The wall.
  await $('open-shelf').click();
  await $('shelf-tab-wall').click();
  await until(async () => (await entries().count()) === 3, 'three entries');
  const blueId = (await wall()).find((entry) => entry.chosenText === 'Blue').id;
  const first = win.locator(`[data-entry="${blueId}"]`);
  assert.equal(await entries().nth(2).getAttribute('data-entry'), blueId, 'the oldest at the bottom');
  assert.match(await first.innerText(), /照這個[^]*Which color\?[^]*選了[^]*Blue[^]*請示單[^]*提的[^]*阿澈[^]*差事「存檔系統」/);
  assert.match(await entries().nth(1).innerText(), /選了[^]*都不要，用金色[^]*提的[^]*小薰[^]*沒有掛在差事上/);
  assert.match(await entries().nth(0).innerText(), /阿澈想找一位臨時幫手：把價目表轉成 JSON[^]*選了[^]*不准/);
  assert.equal(await $('wall-count').innerText(), '3 則');
  const labels = await win.locator('[data-testid="decision-wall"] button').allInnerTexts();
  assert.equal(labels.some((one) => /^(改|編輯|撤回|刪)/.test(one.trim())), false, 'no button edits, withdraws or deletes');
  assert.match(await $('decision-wall').innerText(), /牆上的決定不能改，也不能撤回。/);
  await shot('01-wall-1366');
  passed('決策牆: stamped slips with what was chosen, who raised it, the date and the quest; nothing edits or withdraws');

  // 2. Find, the quest filter, the options of the time.
  await $('wall-find').fill('價目表');
  await until(async () => (await entries().count()) === 1, 'found by a word');
  await $('wall-find').fill('不存在的字');
  await $('wall-no-match').waitFor();
  assert.match(await $('wall-no-match').innerText(), /沒有符合的決定。[^]*清除篩選/);
  await $('wall-clear').click();
  await $('wall-quest').selectOption(quest.id);
  await until(async () => (await entries().count()) === 2, 'the quest filter');
  await first.locator('[data-testid="wall-toggle-options"]').click();
  assert.match(await first.locator('[data-testid="wall-options"]').innerText(), /Red[^]*阿澈提的[^]*Blue[^]*阿澈提的/);
  assert.equal(await first.locator('[data-testid="wall-options"] li[data-on="true"]').innerText().then((text) => text.startsWith('Blue')), true);
  // Measured — the one chosen is bold, the others are not.
  const weights = await first.locator('[data-testid="wall-options"] li').evaluateAll((items) => items.map((item) => `${item.dataset.on}:${getComputedStyle(item).fontWeight}`));
  console.log(`  (option weights: ${weights.join(', ')})`);
  assert.deepEqual(weights.map((one) => one.split(':')[1]).sort(), ['400', '700']);
  assert.ok(weights.includes('true:700'), weights.join());
  await shot('02-wall-options');
  await $('wall-quest').selectOption('');
  await until(async () => (await entries().count()) === 3, 'all again');
  passed('找 by a word, 沒有符合 with 清除篩選, the quest filter, 當時的選項 with who proposed each and the chosen one marked');

  // 3. Overturn: a new slip on My Desk, the wall unchanged until it is stamped.
  await first.locator('[data-testid="wall-overturn"]').click();
  await $('wall-overturn-dialog').waitFor();
  assert.match(await $('wall-overturn-dialog').innerText(), /會開一張新的請示單放在我的桌面[^]*原本這則留在牆上/);
  await $('wall-overturn-text').fill('改用金色');
  await $('wall-overturn-why').fill('跟商店的招牌一樣');
  await shot('03-overturn');
  await $('wall-overturn-send').click();
  await $('wall-said').waitFor();
  assert.equal(await $('wall-said').innerText(), '請示單在我的桌面，蓋了章才會上牆。');
  assert.equal(await entries().count(), 3, 'the wall did not change');
  assert.equal(await first.locator('[data-testid="wall-overturn"]').isDisabled(), true);
  await pressDesk(win);
  const slip = $('overturn-slip');
  await slip.waitFor({ timeout: 10_000 });
  assert.match(await slip.innerText(), /要不要推翻 [0-9/]+ 的「Which color\?」？[^]*跟商店的招牌一樣[^]*照新的：改用金色[^]*維持原本：Blue/);
  await $('overturn-slip-new').click();
  await $('overturn-slip-stamp').click();
  await $('overturn-ink-left').waitFor();
  await shot('04-overturn-slip-ink');
  await until(async () => (await wall()).length === 4, 'stamped once the ink is dry', 10_000);
  await $('desk-close').click();
  await until(async () => (await entries().count()) === 4, 'the new entry on the wall');
  const newest = entries().nth(0);
  assert.match(await newest.innerText(), /要不要推翻[^]*選了[^]*照新的：改用金色[^]*推翻了：[0-9/]+「Which color\?」[^]*看舊的/);
  // Opened from the wall: no way back to show, and no line saying so.
  assert.equal(await newest.locator('[data-testid="wall-back"]').count(), 0);
  assert.ok(!(await newest.innerText()).includes('沒有別的地方可以回去'));
  const old = win.locator(`[data-testid="wall-entry"][data-gone="true"]`);
  assert.match(await old.innerText(), /後來推翻了：[0-9/]+「照新的：改用金色」[^]*看新的/);
  assert.equal(await old.locator('[data-testid="wall-overturn"]').count(), 0, 'an overturned one cannot be overturned again');
  await old.locator('[data-testid="wall-see-new"]').click();
  await win.locator('[data-testid="wall-entry"][data-hit="true"][data-kind="overturn"]').waitFor();
  await shot('05-overturned');
  // The old one too — struck, 後來推翻了：…, 看新的.
  await old.scrollIntoViewIfNeeded();
  await shot('05b-overturned-old');
  passed('要推翻…: a slip on My Desk (wall unchanged), stamped in wet ink, then a new entry; the old one struck, 看新的／看舊的');

  // 4. Back to where it was made.
  await old.locator('[data-testid="wall-back"]').click();
  await $('decision-wall').waitFor({ state: 'detached', timeout: 10_000 });
  await win.locator(`[data-testid="member-card"][data-member="${member.id}"], [data-member="${member.id}"]`).first().waitFor({ timeout: 10_000 });
  await shot('06-back-to-member');
  await $('open-shelf').click();
  await $('shelf-tab-wall').click();
  await entries().first().waitFor();
  passed('回到這張請示單 goes to the member who raised it');

  // 5. Narrow: the filters fold into 篩選（n）.
  await size(860, 540);
  await $('wall-filters').waitFor();
  await $('wall-filters').click();
  await $('wall-drawer').waitFor();
  await $('wall-who').selectOption('');
  await shot('07-narrow-filters');
  await $('wall-apply').click();
  await until(async () => (await entries().count()) === 1, 'raised by you only');
  assert.equal(await $('wall-filters').innerText(), '篩選（1）');
  await shot('08-narrow');
  await size(1366, 768);
  passed('860×540: 篩選（n） opens the filters over a veil, 套用 closes them');

  // 6. A round table's decision and a slip answered in the terminal, as the wall shows them.
  const topic = '存檔要用 JSON 還是二進位？';
  const seats = [{ name: '企劃', cli: 'claude-code', stance: '企劃' }, { name: '程式', cli: 'claude-code', stance: '程式' }];
  const tableId = (await api('POST', `/projects/${project.id}/round-tables`, { topic, seats, byStep: false, budget: { rounds: 1 } })).id;
  await until(async () => (await api('GET', `/round-tables/${tableId}`)).state === 'done', 'the round table', 60_000);
  await api('POST', `/round-tables/${tableId}/close`, { slips: [{ text: '第一版用 JSON' }] });
  const tableSlip = await until(async () => (await api('GET', '/sheet/waiting')).items.find((one) => one.tableSlip), 'the round table slip');
  await api('POST', `/round-table-slips/${tableSlip.tableSlip.id}`, { take: true });
  await until(async () => (await wall()).length === 5, 'the round table decision on the wall');
  // 小薰's earlier turn is still open (her slip was answered in words); a fresh conversation to ask in.
  await api('DELETE', `/sessions/${(await api('GET', `/members/${artist.id}`)).session.id}`);
  await until(async () => (await api('GET', `/members/${artist.id}`)).session?.state !== 'running', '小薰 stopped');
  await api('POST', `/members/${artist.id}/sessions`, { mode: 'fresh' });
  await until(async () => { const one = await api('GET', `/members/${artist.id}`); return one.session?.state === 'running' && one.now.turn === null; }, '小薰 running again', 20_000);
  // Its CLI takes words once it is at its prompt.
  await until(() => api('POST', `/members/${artist.id}/messages`, { text: 'ask-card' }).then(() => true, () => false), '小薰 takes a line');
  await until(async () => (await api('GET', '/sheet/waiting')).items.find((one) => one.memberId === artist.id && one.item.kind === 'question'), 'a slip of 小薰');
  const artistSession = (await api('GET', `/members/${artist.id}`)).session.id;
  await api('DELETE', `/sessions/${artistSession}`);
  await until(async () => (await wall()).length === 6, 'the slip gone to the terminal on the wall', 20_000);
  await $('wall-who').selectOption('*');
  await until(async () => (await entries().count()) === 6, 'all six');
  const tableEntry = win.locator('[data-testid="wall-entry"][data-kind="table"]');
  const terminalEntry = win.locator('[data-testid="wall-entry"][data-kind="terminal"]');
  assert.match(await tableEntry.innerText(), /第一版用 JSON[^]*回到圓桌「存檔要用 JSON 還是二進位？」/);
  assert.match(await terminalEntry.innerText(), /Which color\?[^]*在終端機回答，LUDYN 沒有記到選了什麼[^]*小薰/);
  await shot('09-table-and-terminal');
  passed('a round table decision (回到圓桌「…」) and a slip answered in the terminal (LUDYN did not see what was chosen) on the wall');
} catch (error) {
  exitCode = 1;
  console.error(error);
  await win?.screenshot({ path: path.join(shotsDir, 'zz-failure.png') }).catch(() => undefined);
} finally {
  await app.close().catch(() => undefined);
}
console.log(exitCode === 0 ? `\n${step} checks passed. Pictures: ${shotsDir}` : `\n${step} checks passed before the failure (${shotsDir}).\nFAILED`);
process.exit(exitCode);
