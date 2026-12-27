// 交辦 and 手上的差事 in the real window: one panel from the member's page, the roster, the work board, a card carried onto a
// member and the quest log; everything a member has on the ticket in four zones, and how many on the roster; quests stand in
// line, "do this first" goes before them, and dragging on the ticket changes the order they go into the terminal in. At
// 1366 and 860 wide, light and dark.
//
//   node scripts/smoke-assign-panel.mjs [--shots <folder>]
//
// The CLIs are stand-ins; no model is called. The project is a temporary folder.

import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import os from 'node:os';
import path from 'node:path';
import { parseArgs } from 'node:util';
import { makePicture } from '../tests/fixtures/picture.mjs';
import { electron } from './lib/electron.mjs';

const root = path.resolve(import.meta.dirname, '..');
const { values: options } = parseArgs({ options: { shots: { type: 'string' } } });
const shotsDir = path.resolve(root, options.shots ?? path.join(os.tmpdir(), 'ludyn-assign-screens'));
mkdirSync(shotsDir, { recursive: true });
const work = mkdtempSync(path.join(os.tmpdir(), 'ludyn-assign-'));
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
for (const [file, persona] of [['claude', 'claude'], ['codex', 'codex']]) writeFileSync(path.join(bin, `${file}.cmd`), ['@echo off', `set "FAKECLI_PERSONA=${persona}"`, `"${process.execPath}" "${path.join(root, 'tests', 'fixtures', 'fake-cli.mjs')}" %*`, ''].join('\r\n'));
writeFileSync(path.join(profile, 'settings.jsonc'), JSON.stringify({ 'language.interface': 'zh-TW', 'appearance.splash': false, 'cli.claudeCodePath': path.join(bin, 'claude.cmd'), 'cli.codexPath': path.join(bin, 'codex.cmd') }));

let app;
let page;
let access;
async function api(method, route, body) {
  const response = await fetch(access.baseUrl + route, { method, headers: { Authorization: `Bearer ${access.token}`, ...(body === undefined ? {} : { 'Content-Type': 'application/json' }) }, body: body === undefined ? undefined : JSON.stringify(body) });
  const text = await response.text();
  if (!response.ok) throw new Error(`${method} ${route} -> ${response.status} ${text}`);
  return text ? JSON.parse(text) : undefined;
}
const $ = (testId, within = page) => within.locator(`[data-testid="${testId}"]`);
const until = async (read, what, ms = 20_000) => {
  const end = Date.now() + ms;
  let last;
  for (;;) {
    last = await read();
    if (last) return last;
    if (Date.now() > end) throw new Error(`timed out: ${what}`);
    await sleep(80);
  }
};
const size = async (width, height) => {
  await app.evaluate(({ BrowserWindow }, [w, h]) => BrowserWindow.getAllWindows()[0].setContentSize(w, h), [width, height]);
  await until(async () => (await page.evaluate(() => innerWidth)) === width, `${width} wide`);
  await sleep(400);
};
const shot = async (name) => {
  await sleep(300);
  await page.screenshot({ path: path.join(shotsDir, `${name}.png`) });
};
const look = async (theme) => {
  await api('PATCH', '/settings', { values: { 'appearance.theme': theme } });
  await until(async () => (await page.evaluate(() => document.documentElement.dataset.theme ?? 'light')) === theme, `the ${theme} look`);
};
const both = async (name) => {
  await shot(`${name}-light`);
  await look('dark');
  await shot(`${name}-dark`);
  await look('light');
};
const panel = () => $('assign-dialog');
const opened = async (from, who) => {
  await panel().waitFor();
  assert.equal(await panel().getAttribute('data-from'), from);
  if (who) assert.equal(await panel().getAttribute('data-member'), who.id);
};
const gone = () => panel().waitFor({ state: 'detached' });
/** Whether what matters of the panel can be pressed: its buttons lie in the window with nothing over them. */
const pressable = async (testId) =>
  $(testId, panel()).evaluate((one) => {
    const box = one.getBoundingClientRect();
    const top = document.elementFromPoint(box.x + box.width / 2, box.y + box.height / 2);
    return box.x >= 0 && box.right <= innerWidth && box.y >= 0 && box.bottom <= innerHeight && (top === one || one.contains(top));
  });
const zones = () => $('ticket-quest', $('quest-ticket')).evaluateAll((all) => all.map((one) => `${one.dataset.look} ${one.querySelector('.qc__title').textContent}`));
/** What stands in the terminal of the member in front, its wrapped lines joined. */
const terminal = (member) =>
  page.evaluate((id) => {
    const buffer = document.querySelector(`[data-testid="pane"][data-member="${id}"] [data-testid="terminal"]`)?.terminal?.buffer.active;
    let text = '';
    for (let at = 0; buffer && at < buffer.length; at += 1) text += `${buffer.getLine(at).isWrapped ? '' : '\n'}${buffer.getLine(at).translateToString(true)}`;
    return text;
  }, member.id);
const card = (title) => page.locator('[data-testid="work-card"]', { has: page.locator(`[data-testid="work-open"]:text-is("${title}")`) }).first();
const onRoster = (member) => page.locator(`[data-testid="lineup"] [data-member="${member.id}"]`);
const toBoard = async () => {
  await $('open-progress').click();
  await $('progress-tab-work').click();
  await page.locator('[data-testid="progress-page"][data-tab="work"][data-ready="true"]').waitFor();
};
/** Carries a board card to a place with the pointer; `at`: before it is let go. */
const carry = async (title, to, at) => {
  await card(title).scrollIntoViewIfNeeded();
  const from = await $('work-open', card(title)).boundingBox();
  await page.mouse.move(from.x + 12, from.y + 8);
  await page.mouse.down();
  await page.mouse.move(from.x + 24, from.y + 18, { steps: 3 });
  await page.mouse.move(to.x, to.y, { steps: 10 });
  await sleep(150);
  await at?.();
  await page.mouse.up();
  // The card flies home first: it cannot be pressed until it is there.
  await until(async () => (await page.locator('.wcard--ghost').count()) === 0, 'the card to be back');
};
const middle = async (locator) => {
  const box = await locator.boundingBox();
  return { x: box.x + box.width / 2, y: box.y + box.height / 2 };
};

try {
  const env = { ...process.env, LOCALAPPDATA: path.join(work, 'localappdata') };
  delete env.ELECTRON_RENDERER_URL;
  app = await electron.launch({ executablePath: createRequire(import.meta.url)('electron'), args: [root, `--profile=${profile}`], env, timeout: 60_000 });
  page = await app.firstWindow({ timeout: 30_000 });
  await page.locator('[data-testid="connection"][data-state="live"][data-ready="true"]').waitFor({ timeout: 20_000 });
  await page.evaluate(() => document.fonts.ready);
  access = await page.evaluate(() => window.ludynShell.getApiAccess());
  const project = await api('POST', '/projects', { folderPath: folder });
  const add = (roleId, name, cli = 'claude-code') => api('POST', `/projects/${project.id}/members`, { roleId, name, cli });
  const coder = await add('engineer', '層太');
  const planner = await add('designer', '祈澄');
  const artist = await add('artist', '彩芽');
  const number = await add('balancer', '矩嗣', 'codex');
  const tester = await add('tester', '千螢');
  await api('PATCH', `/projects/${project.id}`, { isOpen: true });
  await size(1366, 768);
  await page.reload();
  await page.locator('[data-testid="connection"][data-state="live"][data-ready="true"]').waitFor({ timeout: 20_000 });
  await onRoster(coder).waitFor();
  const notice = $('notice').locator('.button--quiet');
  if ((await notice.count()) > 0) await notice.click();
  await onRoster(coder).locator('[data-testid="member-select"]').click();
  await $('quest-ticket-none').waitFor();
  await until(async () => (await $('member-hands', onRoster(coder)).innerText()) === '手上沒有差事', 'an empty hand on the roster');
  await api('POST', `/members/${coder.id}/sessions`, { mode: 'fresh' });
  await until(async () => (await api('GET', `/projects/${project.id}/members`)).items.find((one) => one.id === coder.id).now.running, '層太 to be in');

  // ---- the member's page ----
  await $('assign-quest').first().click();
  await opened('member', coder);
  assert.equal(await $('assign-has').count(), 0, 'nothing in hand: no question about the order');
  assert.equal(await $('assign-from').innerText(), '從「層太」的隊員頁打開');
  await $('assign-title').fill('存檔欄位可以改名');
  await $('assign-text').fill('每個存檔多一個名字，最多 12 個字');
  await $('assign-send').click();
  await gone();
  await until(async () => (await zones()).join() === 'doing 存檔欄位可以改名', 'the first quest on the ticket');
  passed('＋ 交辦 on the member’s page opens the panel; with nothing in hand it asks no order, and the quest is on the ticket as 正在做');

  // ---- the roster, and the line ----
  await onRoster(coder).hover();
  await $('member-assign', onRoster(coder)).click();
  await opened('roster', coder);
  assert.match(await $('assign-has').innerText(), /層太手上已經有 1 件，正在做「存檔欄位可以改名」/);
  assert.equal(await $('assign-order-last').isChecked(), true, 'behind the others unless said otherwise');
  await $('assign-title').fill('讀檔畫面加上存檔縮圖');
  await $('assign-send').click();
  await gone();
  await until(async () => (await zones()).length === 2, 'the second quest on the ticket');
  assert.deepEqual(await zones(), ['doing 存檔欄位可以改名', 'next 讀檔畫面加上存檔縮圖']);
  passed('＋ 交辦 on a roster card, while it is pointed at: he has one, so it says what he is doing and asks where this one goes; it stands in line');

  // ---- the quest log ----
  await $('open-quests').click();
  await $('quest-log-assign').click();
  await opened('log');
  assert.notEqual(await panel().getAttribute('data-member'), coder.id, 'nobody named: somebody with less in hand is picked first');
  await page.locator(`[data-testid="assign-who"][data-member="${coder.id}"]`).click();
  await $('assign-title').fill('存檔畫面可以只用鍵盤操作');
  await $('assign-order-first').check();
  await $('assign-send').click();
  await gone();
  await $('open-crew').click();
  await until(async () => (await zones()).length === 3, 'three on the ticket');
  assert.deepEqual(await zones(), ['doing 存檔欄位可以改名', 'next 存檔畫面可以只用鍵盤操作', 'next 讀檔畫面加上存檔縮圖']);
  passed('＋ 交辦 in the quest log: 先做這件 goes before what already waits, and does not break off the one in hand');

  // ---- the order on the ticket is the order they go in ----
  const lines = $('ticket-quest', $('quest-ticket')).filter({ has: page.locator('.qc__grip') });
  await lines.nth(1).dragTo(lines.nth(0), { targetPosition: { x: 60, y: 6 } });
  await until(async () => (await zones())[1] === 'next 讀檔畫面加上存檔縮圖', 'the order changed by dragging');
  await lines.nth(0).locator('.qc__title').press('Alt+ArrowDown');
  await until(async () => (await zones())[1] === 'next 存檔畫面可以只用鍵盤操作', 'the order changed by the keyboard');
  await lines.nth(1).dragTo(lines.nth(0), { targetPosition: { x: 60, y: 6 } });
  await until(async () => (await zones())[1] === 'next 讀檔畫面加上存檔縮圖', 'dragged again');
  passed('What stands in line is put in another order on the ticket, by dragging and with Alt+↑／↓');

  const idOf = async (title) => (await api('GET', `/quests?projectId=${project.id}`)).items.find((one) => one.title === title);
  await until(async () => (await terminal(coder).catch(() => '')).includes('最多 12 個字'), 'the first quest in the terminal', 40_000);
  await sleep(2_500);
  assert.ok(!(await terminal(coder)).includes('讀檔畫面加上存檔縮圖'), 'the second one is not in the terminal while the first is in hand');
  const turnIn = async (title, note) => {
    const quest = await idOf(title);
    const done = await api('POST', `/members/${quest.holderMemberId}/tools/hand_over`, { quest_id: quest.id, kind: 'done', note, files: ['proof.png'] });
    assert.equal(done.result.result, 'on_boss_desk', JSON.stringify(done));
  };
  await turnIn('存檔欄位可以改名', '欄位改好了');
  await until(async () => (await terminal(coder)).includes('讀檔畫面加上存檔縮圖'), 'the next one in the terminal once the first is handed in', 40_000);
  assert.ok(!(await terminal(coder)).includes('存檔畫面可以只用鍵盤操作'), 'and only that one');
  await until(async () => (await zones()).join() === ['doing 讀檔畫面加上存檔縮圖', 'next 存檔畫面可以只用鍵盤操作', 'yours 存檔欄位可以改名'].join(), 'the ticket after the first was handed in');
  passed('The second quest goes into the terminal only when the first is handed in, in the order the ticket shows');

  // ---- all four zones ----
  const item = (await api('GET', '/desk')).items.find((one) => one.questTitle === '存檔欄位可以改名');
  await api('POST', `/desk/${item.id}/send-back`, { text: '改名後要按兩次才會存' });
  await api('POST', `/members/${coder.id}/quests`, { title: '鐵門的動畫改成 0.8 秒', text: '', first: true });
  // Four in hand and one with the user: the quest in hand is handed in with another behind it.
  await turnIn('讀檔畫面加上存檔縮圖', '縮圖做好了');
  await until(async () => (await zones()).filter((one) => one.startsWith('yours')).length === 1, 'one for the user to check');
  for (const title of ['城門開啟的動畫', '把存檔畫面的按鈕放大']) await api('POST', `/members/${coder.id}/quests`, { title, text: '' });
  // The next one goes in once his terminal is still: until then none is in hand.
  const doing = await until(async () => {
    const now = (await api('GET', `/quests?projectId=${project.id}`)).items.filter((one) => one.holderMemberId === coder.id && !one.upNext);
    return now.length > 0 && now;
  }, 'the next one in hand');
  assert.equal(doing.length, 1, 'one in hand at a time');
  await turnIn(doing[0].title, '好了');
  const second = (await api('GET', '/desk')).items.find((one) => one.questTitle === doing[0].title);
  await until(async () => (await zones()).some((one) => one.startsWith('doing')), 'the next one in hand');
  await api('POST', `/desk/${second.id}/send-back`, { text: '開門時角色會卡在門框上' });
  const has = await until(async () => {
    const now = await zones();
    return ['doing', 'back', 'next', 'yours'].every((zone) => now.some((one) => one.startsWith(zone))) && now;
  }, 'all four zones');
  assert.deepEqual([...new Set(has.map((one) => one.split(' ')[0]))], ['doing', 'back', 'next', 'yours'], 'from top to bottom');
  const inHand = has.filter((one) => !one.startsWith('yours')).length;
  assert.equal(await $('quest-ticket').getAttribute('data-count'), String(inHand));
  assert.match(await $('ticket-returned', $('quest-ticket')).first().innerText(), /^你退回：/);
  assert.match((await $('member-hands', onRoster(coder)).innerText()).replace(/\s+/g, ' '), new RegExp(`手上 ${inHand} 件 等你看 1 退回 ${has.filter((one) => one.startsWith('back')).length}$`));
  assert.match(await $('member-doing', onRoster(coder)).innerText(), /^▶/);
  await both('01-ticket-1366');
  passed(`Four zones on the ticket, top to bottom: ${has.length} quests, ${inHand} in hand; the roster says 手上 ${inHand} 件, and 等你看 1 and 退回 1 apart from it`);

  // ---- one quest that was sent back and is being done again: the same words in four places ----
  const again = has[0].slice('doing '.length);
  const four = [];
  const place = async (caption, locator) => {
    await locator.scrollIntoViewIfNeeded();
    await page.waitForTimeout(250);
    const words = (await locator.innerText()).replace(/\s+/g, ' ');
    assert.match(words, /正在做/, `${caption}: ${words}`);
    assert.match(words, /退回過/, `${caption}: ${words}`);
    assert.ok(await locator.evaluate((one) => [...one.querySelectorAll('.qc__kind, .assign__doing > span, [data-testid="done-again"]')].every((word) => word.scrollWidth <= word.clientWidth + 1)), `${caption}: nothing of it is cut off`);
    assert.doesNotMatch(words, /被退回/, `${caption}: ${words}`);
    four.push({ caption, picture: (await locator.screenshot()).toString('base64') });
  };
  /** The four pictures beside each other, with where each is from. */
  const beside = async (name) => {
    await page.evaluate((all) => {
      const box = document.createElement('div');
      box.id = 'beside';
      box.style.cssText = 'position:fixed;inset:0;z-index:99999;display:grid;grid-template-columns:1fr 1fr;gap:24px 32px;padding:28px;background:var(--ground, var(--page));color:var(--ivory);align-content:center;font-weight:900';
      box.append(...all.map((one) => {
        const cell = document.createElement('figure');
        cell.style.margin = '0';
        const image = Object.assign(document.createElement('img'), { src: `data:image/png;base64,${one.picture}` });
        image.style.cssText = 'display:block;margin-top:8px;max-width:100%';
        cell.append(one.caption, image);
        return cell;
      }));
      document.body.append(box);
      return Promise.all([...box.querySelectorAll('img')].map((image) => image.decode()));
    }, four);
    await shot(name);
    await page.evaluate(() => document.querySelector('#beside').remove());
    four.length = 0;
  };
  for (const theme of ['light', 'dark']) {
    await look(theme);
    await $('open-crew').click();
    await place('隊員頁：手上的差事', $('ticket-quest', $('quest-ticket')).filter({ hasText: again }).first());
    await toBoard();
    await place('工作看板', card(again));
    await $('open-crew').click();
    await onRoster(coder).hover();
    await $('member-assign', onRoster(coder)).click();
    await place('交辦側欄：交給誰', page.locator(`[data-testid="assign-who"][data-member="${coder.id}"]`));
    await $('assign-close').click();
    await gone();
    await $('open-quests').click();
    await place('差事簿', page.locator('[data-testid="quest-row"]').filter({ hasText: again }).first());
    await beside(`09-again-in-four-places-${theme}`);
  }
  await look('light');
  await $('open-crew').click();
  passed(`「${again}」 was sent back and is being done again: 正在做 and 退回過 on the ticket, the board, the panel and in the quest log, and 被退回 nowhere`);

  await $('ticket-quest', $('quest-ticket')).last().locator('.qc__title').click();
  await page.locator('[data-testid="quest-log"]').waitFor();
  assert.equal(await page.locator('[data-testid="quest-row"][data-open="true"]').count(), 1);
  passed('A click on the ticket opens that quest');

  // ---- the work board ----
  await api('POST', `/projects/${project.id}/work-items`, { titles: ['第一關的金幣數量'], about: '玩家 8 分鐘內要能買到第一把武器' });
  await api('POST', `/projects/${project.id}/work-items`, { titles: ['牆上的火把', '暫停選單的音效', '城堡大廳的吊燈'] });
  await toBoard();
  await card('牆上的火把').waitFor();
  await $('work-card-give', card('牆上的火把')).click();
  await opened('board');
  await until(async () => (await card('牆上的火把').getAttribute('data-picked')) === 'true', 'the card marked on the board');
  assert.equal(await $('assign-way-board').getAttribute('aria-pressed'), 'true');
  assert.equal(await page.locator('[data-testid="assign-card"][aria-pressed="true"]').innerText(), '牆上的火把');
  await page.locator(`[data-testid="assign-who"][data-member="${coder.id}"]`).click();
  await $('assign-has').waitFor();
  assert.ok((await pressable('assign-send')) && (await pressable('assign-cancel')), 'both buttons in reach');
  // Nothing scrolled: the two choices of the order are whole, with nothing over them.
  const choices = await $('assign-scroll').evaluate((area) => {
    const frame = area.getBoundingClientRect();
    return { scrolled: area.scrollTop, all: [...area.querySelectorAll('.assign__order')].map((one) => {
      const box = one.getBoundingClientRect();
      const seen = [[box.x + 4, box.y + 4], [box.right - 4, box.bottom - 4]].every(([x, y]) => one.contains(document.elementFromPoint(x, y)));
      return seen && box.top >= frame.top && box.bottom <= frame.bottom + 1;
    }) };
  });
  assert.deepEqual(choices, { scrolled: 0, all: [true, true] }, '1366×768: both choices in sight without scrolling');
  await both('02-panel-1366');
  await page.locator(`[data-testid="assign-who"][data-member="${artist.id}"]`).click();
  await $('assign-send').click();
  await gone();
  await until(async () => (await card('牆上的火把').getAttribute('data-column')) === 'underWay', 'the card with the artist');
  passed('交辦給… on a board card opens the panel with that card picked, marks it on the board, and the card goes to the one chosen');

  // ---- carried onto a member ----
  const target = page.locator(`:is([data-testid="lineup"], [data-testid="crew-strip"]) [data-member="${number.id}"]`);
  await carry('第一關的金幣數量', await middle(target), async () => {
    assert.equal(await $('work-give-says').innerText(), '放開就交辦給矩嗣');
    assert.equal(await target.getAttribute('data-give'), 'yes');
    await both('03-carried-1366');
  });
  await opened('drag', number);
  assert.equal(await page.locator('[data-testid="assign-card"][aria-pressed="true"]').innerText(), '第一關的金幣數量');
  assert.equal(await $('work-give-says').count(), 0);
  assert.equal(await card('第一關的金幣數量').getAttribute('data-state'), 'ready', 'nothing is handed out by letting go');
  passed('A board card carried onto a member: a dashed frame says whom it goes to; let go, the panel opens with both filled in and nothing sent');

  // With the panel open: over it a card goes nowhere, and onto another member it takes the place of the first.
  await carry('暫停選單的音效', await middle($('assign-scroll')), async () => assert.equal(await page.locator('[data-testid="work-column"][data-over]').count(), 0, 'the column under the panel is not lit'));
  assert.equal(await panel().getAttribute('data-member'), number.id);
  await carry('暫停選單的音效', await middle(page.locator(`:is([data-testid="lineup"], [data-testid="crew-strip"]) [data-member="${tester.id}"]`)));
  await until(async () => (await panel().getAttribute('data-member')) === tester.id, 'the panel for the other member');
  assert.equal(await page.locator('[data-testid="assign-card"][aria-pressed="true"]').innerText(), '暫停選單的音效');
  await $('assign-send').click();
  await gone();
  await until(async () => (await card('暫停選單的音效').getAttribute('data-column')) === 'underWay', 'the card with the tester');
  await both('04-board-1366');
  passed('While the panel is open cards can still be carried: over the panel nothing happens, onto another member the panel changes');

  // ---- the short cards of the other pages ----
  await $('open-git').click();
  await onRoster(coder).waitFor();
  assert.match(await $('member-hands', onRoster(coder)).innerText(), /手上\s*\d\s*件/);
  await onRoster(artist).hover();
  await $('member-assign', onRoster(artist)).waitFor();
  await both('08-short-cards');
  await $('member-assign', onRoster(artist)).click();
  await opened('roster', artist);
  await $('assign-close').click();
  await gone();
  await toBoard();
  passed('On the other pages the small cards say the same, and ＋ 交辦 opens the same panel there');

  // ---- 860 wide ----
  await size(860, 700);
  await carry('第一關的金幣數量', await middle(page.locator(`:is([data-testid="lineup"], [data-testid="crew-strip"]) [data-member="${coder.id}"]`)));
  await opened('drag', coder);
  const sides = await page.evaluate(() => {
    const crew = document.querySelector('[data-testid="crew-frame"], [data-testid="crew-strip"]').getBoundingClientRect();
    const box = document.querySelector('[data-testid="assign-dialog"]').getBoundingClientRect();
    const scroll = document.querySelector('[data-testid="assign-scroll"]');
    return { crew: crew.right, left: box.left, right: box.right, width: box.width, sideways: scroll.scrollWidth - scroll.clientWidth, page: document.documentElement.scrollWidth - innerWidth };
  });
  assert.ok(sides.left >= sides.crew - 1 && sides.right <= 860 && sides.width <= 460 && sides.sideways <= 0 && sides.page <= 0, JSON.stringify(sides));
  assert.ok((await pressable('assign-send')) && (await pressable('assign-cancel')), 'the buttons stay at the foot');
  await both('05-panel-860');
  await $('assign-order-first').scrollIntoViewIfNeeded();
  assert.ok((await pressable('assign-order-first')) && (await pressable('assign-send')), 'scrolled to its end, the buttons are still there');
  await page.keyboard.press('Escape');
  await gone();
  passed('860 wide: the panel covers no part of the crew column, its content scrolls, and the two buttons stay at its foot; Esc closes it');
  await $('open-crew').click();
  await onRoster(coder).waitFor().catch(() => {});
  await both('06-member-860');

  await size(1366, 768);
  await api('PATCH', '/settings', { values: { 'language.interface': 'en' } });
  await sleep(600);
  await shot('07-ticket-en');
  void planner;
  console.log(`smoke-assign-panel: ${step} checks passed; pictures in ${shotsDir}`);
} catch (error) {
  await page?.screenshot({ path: path.join(shotsDir, 'zz-failure.png') }).catch(() => {});
  throw error;
} finally {
  await app?.close().catch(() => {});
  rmSync(work, { recursive: true, force: true, maxRetries: 5, retryDelay: 300 });
}
