// The work board 工作看板 in the real window, with the real pointer and keyboard: written, lined up, handed out, turned in
// and taken in; what waits for what, also round in a circle; parts; a member's proposal; what a member splits up; from
// the drawer; the keyboard alone; the same after LUDYN was closed and opened; 200 cards with 50 waits. 1366x768 and
// 1280x720, light and dark, Chinese and English.
//
//   node scripts/smoke-board.mjs --shots <folder>
//   node scripts/smoke-board.mjs --demo        stays open with the project for the user to try
//
// The CLIs are stand-ins; no member is started and no model is called. The project is a temporary folder.

import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import os from 'node:os';
import path from 'node:path';
import { parseArgs } from 'node:util';
import { makePicture } from '../tests/fixtures/picture.mjs';
import { electron } from './lib/electron.mjs';

const root = path.resolve(import.meta.dirname, '..');
const { values: options } = parseArgs({ options: { shots: { type: 'string' }, demo: { type: 'boolean' } } });
const shotsDir = path.resolve(root, options.shots ?? path.join(os.tmpdir(), 'ludyn-board-screens'));
mkdirSync(shotsDir, { recursive: true });
rmSync(path.join(shotsDir, 'zz-failure.png'), { force: true });
const work = mkdtempSync(path.join(os.tmpdir(), 'ludyn-board-smoke-'));
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
let step = 0;
const passed = (text) => console.log(`  ok ${String(++step).padStart(2)}  ${text}`);

const folder = path.join(work, '城堡遊戲');
mkdirSync(folder, { recursive: true });
makePicture(folder, 'proof.png');
const profile = path.join(work, 'profile');
mkdirSync(profile);
const bin = path.join(work, 'bin');
mkdirSync(bin);
writeFileSync(path.join(bin, 'claude.cmd'), ['@echo off', 'set "FAKECLI_PERSONA=claude"', `"${process.execPath}" "${path.join(root, 'tests', 'fixtures', 'fake-cli.mjs')}" %*`, ''].join('\r\n'));
writeFileSync(path.join(profile, 'settings.jsonc'), JSON.stringify({ 'language.interface': 'zh-TW', 'appearance.splash': false, 'cli.claudeCodePath': path.join(bin, 'claude.cmd') }, null, 2));

let app;
let page;
let access;
let projectId;
async function api(method, route, body) {
  const response = await fetch(access.baseUrl + route, { method, headers: { Authorization: `Bearer ${access.token}`, ...(body === undefined ? {} : { 'Content-Type': 'application/json' }) }, body: body === undefined ? undefined : JSON.stringify(body) });
  const text = await response.text();
  if (!response.ok) throw new Error(`${method} ${route} -> ${response.status} ${text}`);
  return text ? JSON.parse(text) : undefined;
}
const $ = (testId, within = page) => within.locator(`[data-testid="${testId}"]`);
const until = async (read, what, ms = 10_000) => {
  const end = Date.now() + ms;
  for (;;) {
    const got = await read();
    if (got) return got;
    if (Date.now() > end) throw new Error(`timed out: ${what}\n${await shape().catch(() => '')}`);
    await sleep(80);
  }
};
const size = async (width, height) => {
  await app.evaluate(({ BrowserWindow }, [w, h]) => BrowserWindow.getAllWindows()[0].setContentSize(w, h), [width, height]);
  await sleep(500);
};
const shot = async (name) => {
  await sleep(250);
  await page.screenshot({ path: path.join(shotsDir, `${name}.png`) });
};
const live = () => page.locator('[data-testid="connection"][data-state="live"][data-ready="true"]').waitFor({ timeout: 20_000 });
const dismissNotice = async () => {
  if ((await $('notice').count()) > 0) await $('notice').locator('.button--quiet').click();
};
async function start() {
  const env = { ...process.env, LOCALAPPDATA: path.join(work, 'localappdata') };
  delete env.ELECTRON_RENDERER_URL;
  app = await electron.launch({ executablePath: createRequire(import.meta.url)('electron'), args: [root, `--profile=${profile}`], env, timeout: 60_000 });
  page = await app.firstWindow({ timeout: 30_000 });
  await live();
  await page.evaluate(() => document.fonts.ready);
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setPosition(20, 10));
  await size(1366, 768);
  access = await page.evaluate(() => window.ludynShell.getApiAccess());
  await sleep(300);
  await dismissNotice();
}
const toBoard = async () => {
  if ((await $('desk-close').count()) > 0) await $('desk-close').click();
  await $('open-crew').click();
  await $('open-progress').click();
  await $('progress-tab-work').click();
  await page.locator('[data-testid="progress-page"][data-tab="work"][data-ready="true"]').waitFor({ timeout: 15_000 });
};

// ---- what is on the board ------------------------------------------------------------------------------------------
const quoted = (title) => `[data-testid="work-card"]:has([data-testid="work-open"]:text-is("${title}"))`;
const card = (title) => page.locator(quoted(title)).first();
const lane = (key) => page.locator(`[data-testid="work-column"][data-col="${key}"]`);
const order = (key) => $('work-open', lane(key)).allTextContents();
// Read in one go: a card that moves by itself is taken away and drawn again in between.
const colOf = (title) => page.evaluate((title) => [...document.querySelectorAll('[data-testid="work-column"] [data-testid="work-open"]')].find((one) => one.textContent === title)?.closest('[data-col]').dataset.col ?? null, title);
const textOf = (title) => page.evaluate((title) => ([...document.querySelectorAll('[data-testid="work-column"] [data-testid="work-open"]')].find((one) => one.textContent === title)?.closest('[data-card]').innerText ?? '').replace(/\s+/g, ' '), title);
const bar = async () => ((await $('work-bar').count()) === 0 ? '' : (await $('work-bar').innerText()).replace(/\s+/g, ' '));
const shape = () => page.evaluate(() => [...document.querySelectorAll('[data-testid="work-column"]')].map((one) => `${one.dataset.col}: ${[...one.querySelectorAll('[data-testid="work-open"]')].map((each) => each.textContent).join(', ')}`).join(' | '));
const inCol = (title, key) => until(async () => (await colOf(title)) === key, `${title} in ${key}`);
const records = async () => (await api('GET', `/projects/${projectId}/work-list`)).records;
const idOf = async (title) => (await records()).find((one) => one.title === title).id;
const quests = async () => (await api('GET', `/quests?projectId=${projectId}`)).items;
const questOf = async (title) => (await quests()).find((one) => one.title === title && !one.droppedAt);
const turnIn = async (title) => {
  const quest = await questOf(title);
  const done = await api('POST', `/members/${quest.holderMemberId ?? quest.holder.id}/tools/hand_over`, { quest_id: quest.id, kind: 'done', note: '好了', files: ['proof.png'] });
  assert.equal(done.result.result, 'on_boss_desk', JSON.stringify(done));
};
const accept = async (title) => {
  const row = (await records()).find((one) => one.title === title && one.quest);
  await api('POST', `/desk/${row.quest.deskItemId}/accept`, {});
};
/** Carries a card with the pointer: over a column, above `before` or under everything, and lets go. */
let seen = {};
async function drag(title, key, { before, esc = false } = {}) {
  await card(title).scrollIntoViewIfNeeded();
  const from = await $('work-open', card(title)).boundingBox();
  await page.mouse.move(from.x + 12, from.y + 8);
  await page.mouse.down();
  await page.mouse.move(from.x + 24, from.y + 18, { steps: 3 });
  const list = await lane(key).locator('.wcol__list').boundingBox();
  let y = list.y + list.height - 20;
  if (before) y = (await card(before).boundingBox()).y + 3;
  else if ((await order(key)).length > 0) y = Math.min(y, await lane(key).locator('[data-card]').last().evaluate((one) => one.getBoundingClientRect().bottom + 4));
  await page.mouse.move(list.x + list.width / 2, y, { steps: 8 });
  await sleep(120);
  seen = await page.evaluate((over) => ({ ghost: document.querySelector('.wcard--ghost') !== null, lines: document.querySelector('.wlinks path') !== null, takes: Object.fromEntries([...document.querySelectorAll('[data-testid="work-column"]')].map((one) => [one.dataset.col, one.dataset.takes])), hint: document.querySelector(`[data-col="${over}"] [data-testid="work-hint"]`)?.textContent ?? '' }), key);
  if (esc) await page.keyboard.press('Escape');
  await page.mouse.up();
  await sleep(350);
}
const add = async (key, words) => {
  await $('work-col-add', lane(key)).click();
  await $('work-add-text').fill(words);
  await $('work-add-send').click();
  await until(async () => (await $('work-add-text').inputValue()) === '', 'written');
  await $('work-add-text').press('Escape');
  await $('work-add-box').waitFor({ state: 'detached' });
};
const openCard = async (title) => {
  if ((await card(title).getAttribute('data-current')) !== 'true') await $('work-open', card(title)).click();
  await page.locator(`[data-testid="work-detail"][aria-label="${title}"]`).waitFor();
};
const setWaits = async (title, ...on) => {
  await openCard(title);
  await $('work-set-waits').click();
  for (const one of on) await page.locator(`[data-testid="work-wait-option"]:has(b:text-is("${one}"))`).click();
  const circle = (await $('work-circle').count()) > 0 ? await $('work-circle').innerText() : '';
  if (circle !== '') await page.keyboard.press('Escape');
  else await $('work-wait-keep').click();
  await $('work-wait-picker').waitFor({ state: 'detached' });
  return circle;
};
const view = async (value) => {
  await $('work-view').locator(`input[value="${value}"]`).check({ force: true });
  await until(async () => (await $('progress-page').getAttribute('data-view')) === value, value);
};
const focused = () => page.evaluate(() => ({ text: document.activeElement?.textContent ?? '', id: document.activeElement?.dataset.testid ?? '', col: document.activeElement?.closest('[data-col]')?.dataset.col ?? '' }));
/** A card's title is pressed anywhere on its card: there the card is measured. */
async function tidy(name) {
  const found = await page.evaluate(() => {
    const box = document.querySelector('[role="dialog"]') ?? document.querySelector('[data-testid="progress-page"]');
    return { sideways: box.scrollWidth - box.clientWidth, page: document.documentElement.scrollWidth - innerWidth, small: [...box.querySelectorAll('button')].filter((one) => ((height) => height > 0 && height < 24)((one.matches('.wcard__title') ? one.closest('[data-card]') : one).getBoundingClientRect().height)).map((one) => one.textContent || one.dataset.testid) };
  });
  assert.ok(found.sideways <= 1 && found.page <= 1, `${name}: nothing pushed sideways ${JSON.stringify(found)}`);
  assert.deepEqual(found.small, [], `${name}: nothing to press under 24 px`);
}

let exitCode = 0;
try {
  await start();
  projectId = (await api('POST', '/projects', { folderPath: folder })).id;
  await api('PATCH', `/projects/${projectId}`, { name: '城堡遊戲', isOpen: true });
  await api('PATCH', '/workspace', { activeProjectId: projectId });
  const member = {};
  for (const [name, roleId] of [['程式', 'engineer'], ['美術', 'artist'], ['測試', 'tester']]) member[name] = (await api('POST', `/projects/${projectId}/members`, { roleId, cli: 'claude-code', name })).id;
  for (const other of ['美術', '測試']) await api('PUT', '/lines', { fromMemberId: member['程式'], toMemberId: member[other], mode: 'direct' });
  await page.reload();
  await live();
  await dismissNotice();

  // 1. Written, lined up, handed out (asked first), turned in, taken in: one card, all by pointer.
  await toBoard();
  assert.equal(await $('progress-tab-work').innerText(), '工作看板');
  assert.deepEqual(await $('work-column').evaluateAll((all) => all.map((one) => one.dataset.col)), ['wanted', 'linedUp', 'underWay', 'toCheck', 'done']);
  await shot('01-empty-1366');
  await add('wanted', '門會開');
  await add('wanted', '甲\n- 乙\n2. 丙\n丁');
  assert.deepEqual(await order('wanted'), ['甲', '乙', '丙', '丁', '門會開']);
  await drag('門會開', 'linedUp');
  await inCol('門會開', 'linedUp');
  await $('work-undo').click();
  await inCol('門會開', 'wanted');
  await drag('門會開', 'linedUp');
  await inCol('門會開', 'linedUp');
  passed('five columns; one written and four pasted lines as four cards; dragged to 排好了, 復原, and again');

  await drag('門會開', 'underWay');
  assert.deepEqual([seen.ghost, seen.lines, seen.takes.underWay, seen.takes.toCheck], [true, false, 'yes', 'no'], JSON.stringify(seen));
  await $('work-start').waitFor();
  assert.equal(await colOf('門會開'), 'linedUp');
  await shot('02-start-asks-1366');
  await $('work-start-cancel').click();
  assert.equal((await quests()).length, 0, 'letting go over 在做 sends nothing');
  await drag('門會開', 'underWay');
  await $('work-start-hand').click();
  await $('assign-dialog').waitFor();
  assert.match(await $('assign-dialog').innerText(), /不能復原/);
  await $('assign-who').filter({ hasText: '程式' }).click();
  await $('assign-see-words').click();
  await $('assign-text').fill('按 E 打開。');
  await shot('03-hand-out-1366');
  await $('assign-send').click();
  await inCol('門會開', 'underWay');
  assert.deepEqual((await quests()).map((one) => [one.title, one.holder?.name]), [['門會開', '程式']]);
  await turnIn('門會開');
  await inCol('門會開', 'toCheck');
  await accept('門會開');
  await inCol('門會開', 'done');
  passed('1, 2: letting go over 在做 only asks, nothing is sent when cancelled; handed out, turned in and taken in, the one card moves by itself');

  // 2. The user's own work, and a member's that is not the user's to finish.
  await drag('丁', 'underWay');
  await $('work-start-mine').click();
  await inCol('丁', 'underWay');
  await drag('丁', 'done');
  await inCol('丁', 'done');
  await api('POST', `/members/${member['美術']}/quests`, { title: '主角配色', text: '兩版' });
  await inCol('主角配色', 'underWay');
  await drag('主角配色', 'done');
  assert.equal(await colOf('主角配色'), 'underWay');
  assert.match(await bar(), /美術/);
  await drag('主角配色', 'linedUp', { esc: true });
  assert.equal(await $('work-take-back').count(), 0);
  await drag('主角配色', 'linedUp');
  await $('work-take-back').locator('textarea').fill('先做別的');
  await shot('04-take-back-1366');
  await $('work-take-back-yes').click();
  await inCol('主角配色', 'linedUp');
  assert.ok((await quests()).filter((one) => one.title === '主角配色').every((one) => one.droppedAt), 'the quest ended');
  passed('6: 我自己做 goes to 做好了 at once; a member’s card does not, and the bar says why; taken back it is asked, the quest ends and the card stays');

  // 3. Waits: said on the card, lines, a circle refused by name, and free once the first is taken in.
  await setWaits('乙', '甲');
  await until(async () => (await textOf('乙')).includes('〈甲〉'), '乙 says what it waits for');
  await setWaits('丙', '乙');
  assert.match(await setWaits('甲', '丙'), /甲[\s\S]*丙[\s\S]*乙|甲[\s\S]*乙[\s\S]*丙/);
  assert.equal((await records()).find((one) => one.title === '甲').id !== undefined && (await api('GET', `/projects/${projectId}/work-list`)).waits.length, 2);
  await $('work-detail-close').click();
  await $('work-holds', card('甲')).click();
  await $('work-pinned').waitFor();
  await until(async () => (await page.locator('.wlinks .wlinks__line').count()) === 2, 'two lines');
  await shot('05-lines-1366');
  await page.keyboard.press('Escape');
  await $('work-pinned').waitFor({ state: 'detached' });
  await api('POST', `/projects/${projectId}/work-items/hand-out`, { items: [{ id: await idOf('甲'), memberId: member['程式'] }] });
  await inCol('甲', 'underWay');
  await turnIn('甲');
  await inCol('甲', 'toCheck');
  await accept('甲');
  await until(async () => !(await textOf('乙')).includes('〈甲〉'), '乙 waits no more');
  await until(async () => (await $('work-freed').count()) > 0, 'the bar says what can start');
  const steps = (await api('GET', `/projects/${projectId}/next-steps`)).items;
  const freed = steps.find((one) => one.rule === 'work_freed');
  assert.deepEqual(freed?.target, { page: 'progress', workId: await idOf('乙') }, JSON.stringify(steps));
  await $('progress-tab-overview').click();
  const more = $('next-more');
  if ((await more.count()) > 0 && (await more.getAttribute('aria-expanded')) === 'false') await more.click();
  await shot('06-next-steps-1366');
  if (steps[0].rule === 'work_freed') await $('next-first-go').click();
  else await page.locator('[data-testid="next-step"][data-rule="work_freed"]').first().click();
  await page.locator('[data-testid="work-detail"][aria-label="乙"]').waitFor();
  await $('work-detail-close').click();
  passed('3, 4: 在等〈甲〉 and lines; a circle of three refused by name; taken in, 乙 can start and 下一步 leads to its card');

  // 4. Three parts for three members, by person, done once all are taken in.
  await add('linedUp', '商店能買東西');
  await openCard('商店能買東西');
  await $('work-add-parts').click();
  await $('work-add-text').fill('價錢\n圖示\n流程');
  await $('work-add-send').click();
  await until(async () => (await $('work-kid').count()) === 3, 'three parts');
  for (const [index, name] of ['程式', '美術', '測試'].entries()) {
    await $('work-kid').nth(index).locator('[data-testid="work-kid-member"]').selectOption(member[name]);
    await until(async () => (await records()).find((one) => one.title === ['價錢', '圖示', '流程'][index]).memberId === member[name], name);
  }
  await shot('07-parts-1366');
  await $('work-hand-parts').click();
  await $('work-hand-dialog').waitFor();
  assert.equal(await $('work-hand-pick').count(), 3);
  await shot('08-hand-out-many-1366');
  await $('work-hand-send').click();
  await inCol('商店能買東西', 'underWay');
  await $('work-detail-close').click();
  await view('person');
  for (const [title, name] of [['價錢', '程式'], ['圖示', '美術'], ['流程', '測試']]) assert.equal(await colOf(title), `who:${member[name]}`);
  await shot('09-by-person-1366');
  await view('progress');
  for (const title of ['價錢', '圖示', '流程']) {
    assert.equal(await colOf('商店能買東西'), 'underWay');
    await turnIn(title);
    await until(async () => /1 件等你收/.test(await textOf('商店能買東西')), `${title} said on the whole`);
    await accept(title);
    await until(async () => !/件等你收/.test(await textOf('商店能買東西')), `${title} taken in`);
  }
  await inCol('商店能買東西', 'done');
  passed('5: a card with three parts for three members, each in their own column by person; done once all three are taken in');

  // 5. A member's proposal: waiting can be put away; handed in it changes nothing until 放進看板.
  await openCard('乙');
  const ask = async () => {
    await $('work-ask-split').click();
    await $('work-ask-member').filter({ hasText: '程式' }).click();
    await $('work-proposal-wait').waitFor();
  };
  await ask();
  await $('work-proposal-drop').click();
  await $('work-proposal-wait').waitFor({ state: 'detached' });
  await ask();
  await shot('10-proposal-waits-1366');
  const had = [(await records()).length, (await quests()).length];
  await api('POST', `/members/${member['程式']}/tools/work_propose`, { work_id: await idOf('乙'), parts: [{ title: '想清楚', member: '測試' }, { title: '寫出來', member: '程式', waits_for: [1] }] });
  await until(async () => (await $('work-proposal-part').count()) === 2, 'the proposal');
  assert.deepEqual([(await records()).length, (await quests()).length], had);
  await shot('11-proposal-1366');
  await $('work-proposal-put-in').click();
  await until(async () => (await $('work-kid').count()) === 2, 'the parts put in');
  assert.equal((await quests()).length, had[1], 'nothing is sent by putting it in');
  await $('work-detail-close').click();
  passed('7: a proposal can be waited for or put away; it changes nothing until put in, and putting it in sends nothing');

  // 6. What a member splits up is in its card; a note goes from the drawer onto the board.
  await api('POST', `/members/${member['程式']}/quests`, { title: 'Boss 血條', text: '兩色' });
  await inCol('Boss 血條', 'underWay');
  await api('POST', `/members/${member['程式']}/tools/split_up`, { quest_id: (await questOf('Boss 血條')).id, parts: [{ to: '美術', title: '紅色版', note: '畫' }, { to: '測試', title: '藍色版', note: '畫' }] });
  await until(async () => /2 件/.test(await textOf('Boss 血條')), 'the parts in its card');
  passed('8: what a member splits up is in its card');

  // A note of the project in the drawer: 放進工作看板 takes it out of the drawer and makes it a card with all its words.
  const note = await api('POST', '/drawer', { text: '門的聲音\n打開和關上各一個', projectId });
  await $('open-quests').click();
  await $('open-drawer').click();
  await $('drawer-panel').waitFor();
  const there = page.locator(`[data-testid="note"][data-note="${note.id}"]`);
  await there.waitFor();
  await shot('11b-note-1366');
  await there.locator('[data-testid="note-to-work"]').click();
  await there.waitFor({ state: 'detached' });
  const noted = (await records()).find((one) => one.title === '門的聲音');
  assert.deepEqual([noted.about, noted.place, (await api('GET', '/drawer')).items.some((one) => one.id === note.id)], ['門的聲音\n打開和關上各一個', 'wanted', false]);
  if ((await $('drawer-close').count()) > 0) await $('drawer-close').click();
  await toBoard();
  await inCol('門的聲音', 'wanted');
  passed('a note in the drawer put on the board: out of the drawer, a card with all its words');

  // 7. The keyboard alone, from the card to done.
  await add('wanted', '只用鍵盤');
  await $('work-open', card('只用鍵盤')).focus();
  await page.keyboard.press('ArrowDown');
  assert.equal((await focused()).text, (await order('wanted'))[1]);
  await page.keyboard.press('ArrowUp');
  await page.keyboard.press('Alt+ArrowDown');
  await until(async () => (await order('wanted'))[1] === '只用鍵盤', 'Alt+Down moves it');
  assert.equal((await focused()).text, '只用鍵盤');
  const menuTo = async (key) => {
    await page.keyboard.press('Tab');
    assert.equal((await focused()).id, 'work-card-more');
    await page.keyboard.press('Enter');
    await $('work-move-menu').waitFor();
    for (let n = 0; n < 12; n += 1) {
      if (await page.evaluate((to) => document.activeElement?.dataset.to === to, key)) break;
      await page.keyboard.press('ArrowDown');
    }
    const refused = await page.evaluate(() => document.activeElement.getAttribute('aria-disabled') === 'true' && document.activeElement.innerText);
    await page.keyboard.press(refused ? 'Escape' : 'Enter');
    return refused;
  };
  assert.equal(await menuTo('linedUp'), false);
  await inCol('只用鍵盤', 'linedUp');
  await until(async () => (await focused()).text === '只用鍵盤', 'the keyboard stays with the card');
  assert.match(await menuTo('toCheck'), /等你收/);
  await $('work-open', card('只用鍵盤')).focus();
  await menuTo('underWay');
  await $('work-start').waitFor();
  assert.equal(await page.evaluate(() => document.querySelector('[data-testid="work-start"]').contains(document.activeElement)), true);
  await page.keyboard.press('Enter');
  await $('assign-dialog').waitFor();
  // The card's words come a moment after the panel; until then there is nothing to send, and Tab passes the button by.
  await page.locator('[data-testid="assign-send"]:enabled').waitFor();
  for (let n = 0; n < 25 && (await focused()).id !== 'assign-send'; n += 1) await page.keyboard.press('Tab');
  await page.keyboard.press('Enter');
  await inCol('只用鍵盤', 'underWay');
  await turnIn('只用鍵盤');
  await inCol('只用鍵盤', 'toCheck');
  await accept('只用鍵盤');
  await inCol('只用鍵盤', 'done');
  passed('9: by the keyboard alone: walked, moved, 移到…, why not where it cannot go, and handed out');

  // 8. Narrow, English and dark; then LUDYN closed and opened: the same board.
  await openCard('乙');
  await tidy('1366');
  await shot('12-detail-1366');
  await size(1280, 720);
  await tidy('1280');
  await shot('13-detail-1280');
  await $('work-detail-close').click();
  await api('PATCH', '/settings', { values: { 'appearance.theme': 'dark' } });
  await sleep(500);
  await shot('14-dark-1280');
  await api('PATCH', '/settings', { values: { 'language.interface': 'en' } });
  await until(async () => (await $('progress-tab-work').innerText()) === 'Work board', 'English');
  await tidy('English');
  await shot('15-english-dark-1280');
  await api('PATCH', '/settings', { values: { 'language.interface': 'zh-TW', 'appearance.theme': 'light' } });
  await until(async () => (await $('progress-tab-work').innerText()) === '工作看板', 'Chinese again');
  const before = [await shape(), JSON.stringify(await api('GET', `/projects/${projectId}/work-list`))];
  await app.close();
  await start();
  await toBoard();
  await until(async () => (await shape()) !== '', 'cards');
  assert.deepEqual([await shape(), JSON.stringify(await api('GET', `/projects/${projectId}/work-list`))], before);
  await shot('16-opened-again-1366');
  passed('10: closed and opened: every card, its place, its waits and parts as they were; 1280 wide, dark and English hold');

  // 9. 200 cards with 50 waits: opened in under a second, carried at 50 frames a second or more.
  const count = (await records()).length;
  const { ids } = await api('POST', `/projects/${projectId}/work-items`, { titles: Array.from({ length: 100 }, (_, n) => `項目 ${n + 1}`) });
  await api('POST', `/projects/${projectId}/work-items`, { titles: Array.from({ length: 100 - count }, (_, n) => `排好 ${n + 1}`), place: 'linedUp' });
  const waits = (await api('GET', `/projects/${projectId}/work-list`)).waits.length;
  for (let n = 1; n <= 50 - waits; n += 1) await api('PUT', `/work-items/${ids[n]}/waits`, { on: [ids[n + 1]] });
  await $('progress-tab-overview').click();
  await sleep(800);
  const opening = await page.evaluate(async () => {
    const from = performance.now();
    document.querySelector('[data-testid="progress-tab-work"]').click();
    while (document.querySelectorAll('[data-testid="work-card"]').length < 150) await new Promise((done) => requestAnimationFrame(done));
    await new Promise((done) => requestAnimationFrame(done));
    return performance.now() - from;
  });
  assert.ok(opening < 1000, `opened in ${opening} ms`);
  const all = await api('GET', `/projects/${projectId}/work-list`);
  assert.deepEqual([all.records.length, all.waits.length], [200, 50]);
  await page.evaluate(() => {
    window.__frames = [];
    const tick = (at) => (window.__frames.push(at), (window.__ticking = requestAnimationFrame(tick)));
    window.__ticking = requestAnimationFrame(tick);
  });
  const from = await $('work-open', card('項目 3')).boundingBox();
  await page.mouse.move(from.x + 12, from.y + 8);
  await page.mouse.down();
  for (let n = 0; n < 240; n += 1) {
    await page.mouse.move(from.x + 250 + Math.sin(n / 12) * 220, from.y + 160 + Math.cos(n / 9) * 120);
    await sleep(8);
  }
  const frames = await page.evaluate(() => (cancelAnimationFrame(window.__ticking), window.__frames));
  await shot('17-200-cards-carried-1366');
  await page.keyboard.press('Escape');
  await page.mouse.up();
  const fps = ((frames.length - 1) * 1000) / (frames.at(-1) - frames[0]);
  assert.ok(fps >= 50, `${fps} frames a second`);
  passed(`11: 200 cards and 50 waits opened in ${Math.round(opening)} ms, carried at ${Math.round(fps)} frames a second`);

  if (options.demo) {
    console.log('\nLUDYN stays open with this project. Close its window when done.');
    await new Promise((resolve) => app.process().once('exit', resolve));
  }
} catch (error) {
  exitCode = 1;
  console.error(error);
  await page?.screenshot({ path: path.join(shotsDir, 'zz-failure.png') }).catch(() => undefined);
} finally {
  await app?.close().catch(() => undefined);
}
console.log(exitCode === 0 ? `\nAll ${step} steps passed. Screens in ${shotsDir}` : '\nFAILED');
process.exit(exitCode);
