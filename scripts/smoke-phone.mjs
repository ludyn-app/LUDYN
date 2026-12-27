// The phone: Settings › 手機 in the real window, at 1366x768, 860x540 and 1920x1080, with a local fake mailbox and a
// fake phone (tests/fixtures) standing in for the product's mailbox and the phone app.
//   - Nothing paired: opening Settings › 手機 brings the QR code up by itself (1366 and 860, light and dark); closed,
//     it stays closed.
//   - No phone: 配對一支手機, the mailbox reached, what a phone can do.
//   - The QR code with the 5x4 code and its ten minutes; the fake phone types that code (the typed path).
//   - The yes: the check code (the same six digits the phone shows) and the phone's fingerprint; then the paired row
//     with the notes it sent; 取消配對 asks first.
//   - The dialog has only 不同意 and 一樣，同意; the person's yes leaves no session mark on the row.
//   - The session's yes: the small 「我是代按的 session…」 link, what it is for, back, then the second press; the row
//     says a session pressed it. A code typed wrong 5 times (void).
//   - The drawer's phone pile (AV105-AV107): 「手機記的 n 張」, 「手機・時間」 on each, 改, 放到點子頁… (a scrap in a
//     pile), and 「交給隊員」: given to a member, who is handed its words.
//   - The watch that will not open: 等信的連線開不起來, gold, not 連不上; back when it opens. The watch replaced: a
//     faint line.
//   - The box the mailbox no longer finds: 信箱找不到你的資料, the phones kept; 配對一支手機 asks first (重設並開新的 QR); then a phone
//     pairs at a new box. A code that cannot be made: 準備中 while waiting, then the error in the dialog and 再試一次,
//     which asks again with the reset.
//   - The mailbox gone (連不上, 再試一次, red); then started again with no mailbox (nothing about a phone).
//
//   node scripts/smoke-phone.mjs --shots <folder>
//
// Needs the development build (npm run compile): the window reaches the fake mailbox through LUDYN_TEST_MAILBOX, which
// a formal build does not have. Before running: no other LUDYN checkout's electron.exe may be running (the brief's rule).

import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import os from 'node:os';
import path from 'node:path';
import { parseArgs } from 'node:util';
import { skipOnFormalBuild } from './lib/build-kind.mjs';
import { electron } from './lib/electron.mjs';
import { startFakeMailbox } from '../tests/fixtures/fake-mailbox.mjs';
import { FakePhone } from '../tests/fixtures/fake-phone.ts';
import { pressDesk } from './lib/new-look.mjs';

skipOnFormalBuild('smoke-phone', 'the fake mailbox comes in through LUDYN_TEST_MAILBOX');

const root = path.resolve(import.meta.dirname, '..');
const { values: options } = parseArgs({ options: { shots: { type: 'string' } } });
const shotsDir = path.resolve(root, options.shots ?? path.join(os.tmpdir(), 'ludyn-phone'));
mkdirSync(shotsDir, { recursive: true });
rmSync(path.join(shotsDir, 'zz-failure.png'), { force: true });
const work = mkdtempSync(path.join(os.tmpdir(), 'ludyn-phone-'));
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
let step = 0;
const passed = (text) => console.log(`  ok ${String(++step).padStart(2)}  ${text}`);
const SIZES = [
  [1366, 768],
  [860, 540],
  [1920, 1080],
];

const project = path.join(work, '城堡遊戲');
mkdirSync(project, { recursive: true });
const profile = path.join(work, 'profile');
mkdirSync(profile, { recursive: true });
const fakeCli = path.join(root, 'tests', 'fixtures', 'fake-cli.mjs');
const bin = path.join(work, 'bin');
mkdirSync(bin);
for (const [file, persona] of [['claude', 'claude'], ['codex', 'codex'], ['agy', 'agy']]) writeFileSync(path.join(bin, `${file}.cmd`), ['@echo off', `set "FAKECLI_PERSONA=${persona}"`, `"${process.execPath}" "${fakeCli}" %*`, ''].join('\r\n'));
writeFileSync(path.join(profile, 'settings.jsonc'), JSON.stringify({ 'cli.claudeCodePath': path.join(bin, 'claude.cmd'), 'cli.codexPath': path.join(bin, 'codex.cmd'), 'cli.antigravityPath': path.join(bin, 'agy.cmd'), 'language.interface': 'zh-TW' }, null, 2));

// One address (127.0.0.1) pairs about a dozen times here within two minutes: more than the 10 a minute one address is
// allowed (tests/core/phone-mailbox.test.ts checks those numbers), so this run allows more.
const mailbox = await startFakeMailbox({ lookupsPerAddressPerMinute: 100, lookupsPerAddressPerHour: 1000 });
const phones = [];
const newPhone = (name) => {
  const one = new FakePhone(name);
  phones.push(one);
  return one;
};
let app;
let page;
let access;
let exitCode = 0;
async function api(method, route, body) {
  const response = await fetch(access.baseUrl + route, { method, headers: { Authorization: `Bearer ${access.token}`, ...(body === undefined ? {} : { 'Content-Type': 'application/json' }) }, body: body === undefined ? undefined : JSON.stringify(body) });
  const text = await response.text();
  if (!response.ok) throw new Error(`${method} ${route} -> ${response.status} ${text}`);
  return text ? JSON.parse(text) : undefined;
}
const $ = (testId) => page.locator(`[data-testid="${testId}"]`);
const shot = async (name, locator) => {
  const user = os.userInfo().username;
  await page.evaluate((user) => {
    const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
    for (let node = walker.nextNode(); node; node = walker.nextNode()) if (node.nodeValue.includes(user)) node.nodeValue = node.nodeValue.split(user).join('<user>');
  }, user);
  const file = path.join(shotsDir, `${name}.png`);
  await (locator ?? page).screenshot({ path: file });
  // Each whole-page picture is as wide as the size asked for (a window has been seen to drift in size off the screen).
  if (!locator && wanted) {
    const [inner, ratio] = await page.evaluate(() => [window.innerWidth, window.devicePixelRatio]);
    const pixels = readFileSync(file).readUInt32BE(16);
    assert.equal(inner, wanted[0], `${name}: the page is ${inner} wide, not ${wanted[0]}`);
    assert.equal(pixels, Math.round(wanted[0] * ratio), `${name}: the picture is ${pixels} pixels wide`);
  }
};
let wanted = null;
const size = async ([width, height]) => {
  wanted = [width, height];
  await app.evaluate(({ BrowserWindow }, [w, h]) => BrowserWindow.getAllWindows()[0].setContentSize(w, h), [width, height]);
  await sleep(400);
};
const toPhone = async () => {
  if ((await $('phone-settings').count()) > 0) return;
  await $('open-settings').click();
  await $('settings-tab-phone').click();
  await $('phone-settings').waitFor({ timeout: 10_000 });
};
const until = async (read, ok, what, ms = 10_000) => {
  const end = Date.now() + ms;
  for (;;) {
    const value = await read();
    if (ok(value)) return value;
    if (Date.now() > end) throw new Error(`timed out waiting for ${what}: ${JSON.stringify(value).slice(0, 300)}`);
    await sleep(150);
  }
};
const look = async (theme) => {
  await api('PATCH', '/settings', { values: { 'appearance.theme': theme } });
  await until(() => page.evaluate(() => document.documentElement.dataset.theme ?? 'light'), (now) => now === theme, `the ${theme} look`);
  await sleep(300);
};
/** The page opened anew, as when the user comes to it: the window reloaded, then Settings › 手機. */
const reopenPhone = async () => {
  await page.reload();
  await page.locator('[data-testid="connection"][data-state="live"][data-ready="true"]').waitFor({ timeout: 20_000 });
  if ((await $('notice').count()) > 0) await $('notice').locator('.button--quiet').first().click();
  await toPhone();
};
/** The QR dialog: already up by itself when nothing is paired, else opened with 配對一支手機. */
const openCode = async () => {
  if ((await $('phone-qr').count()) === 0) await $('phone-pair').click();
  await $('phone-qr').waitFor({ timeout: 10_000 });
};
const removeAllPhones = async () => {
  for (const device of (await api('GET', '/phone')).devices) await api('DELETE', `/phone/devices/${device.id}`);
};

/** Opens the QR dialog and has a new fake phone type the code shown; returns the phone, waiting for the yes. */
async function pairByTypedCode(name) {
  await openCode();
  const code = (await $('phone-code-value').innerText()).trim();
  assert.match(code, /^[0-9A-Z]{4}(-[0-9A-Z]{4}){4}$/, 'the code is 5 groups of 4');
  const phone = newPhone(name);
  await phone.type(mailbox.url, code.toLowerCase());
  await phone.until('waiting');
  await $('phone-ask').waitFor({ timeout: 10_000 });
  return phone;
}

/** Starts the window on the profile; with the fake mailbox, or with none (a build whose mailbox is not set yet). */
async function launch(withMailbox) {
  const env = { ...process.env, LOCALAPPDATA: path.join(work, 'localappdata'), ...(withMailbox ? { LUDYN_TEST_MAILBOX: mailbox.url } : {}) };
  if (!withMailbox) delete env.LUDYN_TEST_MAILBOX;
  for (const name of Object.keys(env)) if (name.toUpperCase() === 'PATH') env.PATH = `${bin};${env[name]}`;
  for (const name of Object.keys(env)) if (name.toUpperCase() === 'PATH' && name !== 'PATH') delete env[name];
  delete env.ELECTRON_RENDERER_URL;
  app = await electron.launch({ executablePath: createRequire(import.meta.url)('electron'), args: [root, `--profile=${profile}`], env, timeout: 60_000 });
  page = await app.firstWindow({ timeout: 30_000 });
  await page.locator('[data-testid="connection"][data-state="live"][data-ready="true"]').waitFor({ timeout: 20_000 });
  await page.evaluate(() => document.fonts.ready);
  // At a normal place: off the screen (x -20000) the page came out 16x8 larger than the size asked for and would not
  // be resized. To keep the window out of the user's way, run it with scripts/aside.mjs.
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setPosition(20, 10));
  access = await page.evaluate(() => window.ludynShell.getApiAccess());
}

try {
  await launch(true);
  const projectId = (await api('POST', '/projects', { folderPath: project })).id;
  await api('PATCH', `/projects/${projectId}`, { isOpen: true });
  await api('PATCH', '/workspace', { activeProjectId: projectId });
  await page.reload();
  await page.locator('[data-testid="connection"][data-state="live"][data-ready="true"]').waitFor({ timeout: 20_000 });
  if ((await $('notice').count()) > 0) await $('notice').locator('.button--quiet').first().click();

  // 0. Nothing paired: the page brings the QR code up by itself, once each time it opens; closed, it stays closed (the
  // offer cancelled is news the page reloads on, and still it does not come back).
  for (const [width, height] of SIZES.slice(0, 2)) {
    await removeAllPhones();
    await size([width, height]);
    await reopenPhone();
    await $('phone-qr').waitFor({ timeout: 10_000 });
    await until(async () => await $('phone-code-left').innerText(), (text) => /還剩 (9:5\d|10:00)/.test(text), 'the countdown');
    for (const theme of ['light', 'dark']) {
      await look(theme);
      await shot(`${width}-00-qr-by-itself-${theme}`);
    }
    await look('light');
    await $('phone-code-cancel').click();
    await until(async () => await $('phone-code').count(), (count) => count === 0, 'the dialog closed');
    await sleep(2500);
    assert.equal(await $('phone-code').count(), 0, 'closed, it does not come up again');
    await $('phone-none').waitFor({ timeout: 10_000 });
    passed(`${width}x${height}: nothing paired, the QR code comes up by itself (light and dark); closed, it stays closed`);
  }

  // 1-3. The same steps at each size.
  for (const [width, height] of SIZES) {
    const tag = `${width}`;
    await removeAllPhones();
    await size([width, height]);
    await toPhone();
    await $('phone-none').waitFor({ timeout: 10_000 });
    await page.locator('[data-testid="phone-mailbox"][data-link="up"]').waitFor({ timeout: 10_000 });
    assert.match(await $('phone-mailbox').innerText(), /連得上・\d\d:\d\d 收過一次/);
    await shot(`${tag}-01-no-phone`);

    const phone = await pairByTypedCode('Pixel 8');
    // (The QR dialog is replaced by the yes once the phone has finished the handshake: shoot the QR first next time.)
    assert.equal((await $('phone-ask-words').innerText()).replace(' ', ''), phone.words, 'the check code is the phone\'s');
    assert.match(await $('phone-ask-fingerprint').innerText(), /^[0-9A-F]{4}( [0-9A-F]{4}){3}$/);
    // Two buttons, and the session's way in only as a small link.
    assert.deepEqual(await $('phone-ask').locator('.dround__end button').allInnerTexts(), ['不同意', '一樣，同意']);
    assert.equal(await $('phone-ask-yes-session').count(), 0, 'the session button is not on the dialog until the link is pressed');
    assert.equal((await $('phone-ask-session-link').innerText()).trim(), '我是代按的 session…');
    assert.ok((await $('phone-ask-session-link').boundingBox()).height >= 32, 'the link is at least 32px high');
    await shot(`${tag}-03-ask-yes`);
    // Opened in place: the words take the focus, the two buttons stay; 收起 gives it back to the link.
    await $('phone-ask-session-link').click();
    await $('phone-ask-session').waitFor();
    assert.equal(await page.evaluate(() => document.activeElement?.getAttribute('data-testid')), 'phone-ask-session-how');
    assert.deepEqual(await $('phone-ask').locator('.dround__end button').allInnerTexts(), ['不同意', '一樣，同意']);
    assert.deepEqual(await $('phone-ask-session').locator('button').allInnerTexts(), ['收起', '確認代按']);
    assert.ok(!(await $('phone-ask-yes-session').getAttribute('class')).includes('button--primary'), '確認代按 is a plain button');
    await shot(`${tag}-03b-ask-session-open`);
    await $('phone-ask-session-back').click();
    await $('phone-ask-session-link').waitFor();
    assert.equal(await page.evaluate(() => document.activeElement?.getAttribute('data-testid')), 'phone-ask-session-link');
    await $('phone-ask-yes').click();
    await phone.until('paired');
    await $('phone-row').waitFor({ timeout: 10_000 });
    assert.equal(await $('phone-proxy').count(), 0, 'the person\'s yes leaves no session mark');
    await phone.writeNote('關卡二的 Boss 開場太長\n大概砍到 5 秒，先播一次就好');
    await phone.writeNote('存檔欄位要能改名');
    await until(async () => await $('phone-row').innerText(), (text) => text.includes('送來 2 張速記'), 'the row counting 2 notes');
    assert.match(await $('phone-said').innerText(), /配對好了：Pixel 8/);
    await shot(`${tag}-04-paired`);

    // The QR dialog on its own (a second code; nobody types it).
    await openCode();
    await until(async () => await $('phone-code-left').innerText(), (text) => /還剩 (9:5\d|10:00)/.test(text), 'the countdown');
    await shot(`${tag}-02-qr-code`);
    await $('phone-code-cancel').click();

    await $('phone-unpair').click();
    await $('phone-unpair-ask').waitFor();
    assert.match(await $('phone-unpair-ask').innerText(), /取消和「Pixel 8」的配對？/);
    await shot(`${tag}-05-unpair-asks`);
    await $('phone-unpair-keep').click();
    await phone.stop();
    passed(`${width}x${height}: no phone, the QR code with the 5x4 code, the yes with check code and fingerprint, the paired row with 2 notes, unpair asks`);
  }

  await size(SIZES[0]);
  // 4. A yes a session pressed on the user's word: the row says so.
  await removeAllPhones();
  await $('phone-none').waitFor({ timeout: 10_000 });
  await openCode();
  const proxyCode = (await $('phone-code-value').innerText()).trim();
  const proxied = newPhone('美術組借用測試機・SM-S928B_Galaxy_S24_Ultra_00042');
  await proxied.type(mailbox.url, proxyCode);
  await proxied.until('waiting');
  await $('phone-ask').waitFor({ timeout: 10_000 });
  await shot('1366-06-ask-long-name');
  // The link, what it is for, back (nothing sent), then again and the second press.
  await $('phone-ask-session-link').click();
  await $('phone-ask-session').waitFor();
  assert.match(await $('phone-ask-session').innerText(), /給代按的 session：只有在使用者於對話中打出手機上的 6 位數、而且和這裡的確認碼一致，使用者也說了同意，才按「確認代按」。/);
  await $('phone-ask-session-back').click();
  await $('phone-ask-session-link').waitFor();
  assert.equal((await api('GET', '/phone')).devices.find((device) => device.state === 'waiting') !== undefined, true, 'going back sends nothing');
  await $('phone-ask-session-link').click();
  await shot('1366-06b-session-explains', $('phone-ask'));
  await $('phone-ask-yes-session').click();
  await proxied.until('paired');
  await page.locator('[data-testid="phone-proxy"]').waitFor({ timeout: 10_000 });
  assert.match(await $('phone-proxy').innerText(), /由 session 依你在對話中的同意代按・\d+\/\d+ \d\d:\d\d/);
  await shot('1366-07-session-pressed');
  passed('the session\'s yes: a small link, what it is for, back sends nothing, a second press; the row says a session pressed it; a 40-character name wraps');

  // 5. Typed wrong 5 times: the code is void.
  await openCode();
  const real = (await $('phone-code-value').innerText()).replace(/-/g, '');
  for (let i = 0; i < 5; i++) {
    const wrong = newPhone(`Wrong ${i}`);
    await wrong.type(mailbox.url, real.slice(0, 8) + (real.slice(8, 19) + (real[19] === '0' ? '1' : '0')));
    await wrong.until('failed');
  }
  const sixth = newPhone('Sixth');
  await sixth.type(mailbox.url, real);
  await $('phone-code-dead').waitFor({ timeout: 30_000 });
  assert.match(await $('phone-code-dead').innerText(), /錯 5 次/);
  await shot('1366-08-code-void', $('phone-code'));
  await $('phone-code-cancel').click();
  passed('five wrong tries: the dialog says the code is void and offers a new one');

  // 6. The drawer's phone pile: 「手機記的 n 張」, the time on each, 改, 放到點子頁…, and 「交給隊員」.
  const memberId = (await api('POST', `/projects/${projectId}/members`, { roleId: 'assistant', cli: 'claude-code' })).id;
  const benchPile = await api('POST', `/projects/${projectId}/piles`, { name: '戰鬥' });
  const note = await proxied.writeNote('水面反光可以參考 pixel water shader 那篇');
  assert.equal(note.status, 200);
  const parry = await proxied.writeNote('格擋判定 6 格');
  assert.equal(parry.status, 200);
  if ((await $('quest-log').count()) === 0) await $('open-quests').click();
  await $('quest-log').waitFor({ timeout: 10_000 });
  await $('open-drawer').click();
  await $('drawer-panel').waitFor();
  const pile = page.locator('[data-testid="drawer-pile"][data-source="phone"]');
  await pile.locator('[data-testid="drawer-pile-toggle"]').click();
  assert.match(await pile.locator('[data-testid="drawer-pile-toggle"]').innerText(), /手機記的 \d+ 張/);
  for (const from of await pile.locator('[data-testid="note-from"]').allInnerTexts()) assert.match(from.trim(), /^手機・(\d+\/\d+ )?\d\d:\d\d$/);
  for (const [width, height] of SIZES) {
    await size([width, height]);
    await pile.locator('[data-testid="drawer-pile-toggle"]').scrollIntoViewIfNeeded();
    await shot(`${width}-09-drawer-phone-pile`);
  }
  await size(SIZES[0]);
  // 改: the computer's text, against the revision it read.
  const noteCard = page.locator(`[data-testid="note"][data-note="${(await api('GET', '/drawer')).items.find((item) => item.text === '格擋判定 6 格').id}"]`);
  await noteCard.locator('[data-testid="phone-note-edit"]').click();
  await noteCard.locator('[data-testid="phone-note-edit-text"]').fill('格擋判定 8 格，完美格擋 2 格');
  // While a draft is open, 放到點子頁… is off (it would drop the draft unseen).
  assert.equal(await noteCard.locator('[data-testid="phone-note-to-bench"]').isDisabled(), true);
  // Halfway through, the phone sends its own change: saving is refused, the text now is shown, and the user
  // chooses; nothing is written over unseen.
  const fromPhone = await proxied.writeNote('格擋判定 7 格', parry.body.id, parry.body.textRev);
  assert.equal(fromPhone.status, 200, JSON.stringify(fromPhone.body));
  await until(async () => (await api('GET', '/drawer')).items.find((item) => item.text.startsWith('格擋判定'))?.text, (text) => text === '格擋判定 7 格', 'the phone\'s change here');
  await noteCard.locator('[data-testid="phone-note-save"]').click();
  await noteCard.locator('[data-testid="phone-note-clash"]').waitFor({ timeout: 10_000 });
  assert.equal((await noteCard.locator('[data-testid="phone-note-clash-now"]').innerText()).trim(), '格擋判定 7 格');
  assert.equal((await api('GET', '/drawer')).items.find((item) => item.text.startsWith('格擋判定')).text, '格擋判定 7 格', 'the phone\'s change is not written over');
  await noteCard.scrollIntoViewIfNeeded();
  await shot('1366-09c-edit-clash');
  await noteCard.locator('[data-testid="phone-note-clash-overwrite"]').click();
  await until(async () => (await api('GET', '/drawer')).items.find((item) => item.text.startsWith('格擋判定'))?.text, (text) => text === '格擋判定 8 格，完美格擋 2 格', 'the changed text');
  // 放到點子頁…: which project, which pile; it becomes a scrap there and leaves the drawer.
  const changedCard = pile.locator('[data-testid="note"]', { hasText: '完美格擋' });
  await changedCard.locator('[data-testid="phone-note-to-bench"]').click();
  await changedCard.locator(`[data-testid="phone-bench-pile"][data-pile="${benchPile.id}"]`).waitFor({ timeout: 10_000 });
  await changedCard.locator('[data-testid="phone-bench-pick"]').scrollIntoViewIfNeeded();
  await shot('1366-09a-to-bench-pick');
  await changedCard.locator(`[data-testid="phone-bench-pile"][data-pile="${benchPile.id}"]`).click();
  const board = await until(() => api('GET', `/projects/${projectId}/bench`), (one) => one.piles.find((p) => p.id === benchPile.id).scraps.length === 1, 'the scrap on the Ideas page');
  const scrap = board.piles.find((p) => p.id === benchPile.id).scraps[0];
  assert.deepEqual([scrap.body, scrap.origin.kind], ['格擋判定 8 格，完美格擋 2 格', 'drawer']);
  await changedCard.waitFor({ state: 'detached', timeout: 10_000 });
  assert.deepEqual((await proxied.ask('GET', `/phone/notes?ids=${parry.body.id}`)).body.notes, [{ id: parry.body.id, stamp: 'arrived' }]);
  const card = pile.locator('[data-testid="note"]', { hasText: '水面反光' });
  await card.locator('[data-testid="note-member"]').selectOption(memberId);
  await shot('1366-09b-drawer-pile-give');
  await card.locator('[data-testid="note-give"]').click();
  const given = await until(async () => (await api('GET', '/drawer')).items.find((item) => item.text.startsWith('水面反光')), (item) => item?.questId, 'the note given');
  const quest = await api('GET', `/quests/${given.questId}`);
  assert.deepEqual([quest.holderMemberId, quest.origin], [memberId, 'drawer']);
  assert.ok(quest.about.includes('水面反光'));
  await page.locator('[data-testid="drawer-given"]', { hasText: '水面反光' }).waitFor({ timeout: 10_000 });
  await shot('1366-10-drawer-given');
  assert.deepEqual((await proxied.ask('GET', `/phone/notes?ids=${note.body.id}`)).body.notes, [{ id: note.body.id, stamp: 'arrived' }]);
  passed('the drawer\'s phone pile: 手機記的 n 張, 手機・time on each, 改 (the phone\'s change meanwhile is shown, not written over), 放到點子頁… makes a scrap in the pile; a note given to a member (quest from the drawer, its words); the phone sees only that they arrived');

  // The drawer from step 6 is a side panel over the page: closed, or it covers Settings › Phone.
  if ((await $('drawer-panel').count()) > 0) await $('drawer-close').click();
  await $('drawer-panel').waitFor({ state: 'detached', timeout: 5000 });

  // 6b. This computer's name, under the pairing on Settings › 手機; and a phone's own 取消配對 (a sealed leave): it
  // leaves the list, and My Desk says 『{name}』取消了配對。 until 知道了.
  await toPhone();
  await size(SIZES[0]);
  const nameField = page.locator('[data-testid="setting"][data-key="phone.computerName"]');
  await nameField.waitFor({ timeout: 10_000 });
  assert.match(await nameField.innerText(), /電腦的名稱/);
  await nameField.locator('input').fill('書房的桌機');
  await nameField.locator('input').press('Tab');
  await until(async () => (await api('GET', '/settings')).items?.find?.((item) => item.key === 'phone.computerName')?.value ?? null, (value) => value === '書房的桌機', 'the name saved');
  await nameField.scrollIntoViewIfNeeded();
  await shot('1366-06c-computer-name', nameField);
  const leaving = await pairByTypedCode('小明的手機');
  await $('phone-ask-yes').click();
  await leaving.until('paired');
  assert.equal(leaving.deskName, '書房的桌機', 'the welcome carried the name');
  await page.locator('[data-testid="phone-row"]', { hasText: '小明的手機' }).waitFor({ timeout: 10_000 });
  await page.locator('[data-testid="phone-said"]', { hasText: '配對好了：小明的手機' }).waitFor({ timeout: 10_000 });
  await leaving.leave();
  await page.locator('[data-testid="phone-row"]', { hasText: '小明的手機' }).waitFor({ state: 'detached', timeout: 10_000 });
  // 「配對好了：小明的手機」 goes with it: it would contradict the desk line.
  await $('phone-said').waitFor({ state: 'detached', timeout: 10_000 });
  await shot('1366-06e-phone-after-leave');
  await pressDesk(page);
  await $('desk-phone-left').waitFor({ timeout: 10_000 });
  assert.equal((await $('desk-phone-left-text').innerText()).trim(), '『小明的手機』取消了配對。');
  for (const [width, height] of SIZES) {
    await size([width, height]);
    await $('desk-phone-left').scrollIntoViewIfNeeded();
    await shot(`${width}-06d-desk-phone-left`);
  }
  await size(SIZES[0]);
  await $('desk-phone-left-seen').click();
  await $('desk-phone-left').waitFor({ state: 'detached', timeout: 10_000 });
  await $('desk-close').click();
  passed('this computer\'s name on Settings › 手機 reaches the phone in its welcome; a phone\'s own leave takes it off the list and its 配對好了 line goes, and My Desk says 『小明的手機』取消了配對。 until 知道了');
  await toPhone();
  await size(SIZES[0]);
  const keeper = await pairByTypedCode('Galaxy');
  await $('phone-ask-yes').click();
  await keeper.until('paired');
  // By its device: step 4's long name has Galaxy in it too (as in step 8).
  await page.locator(`[data-testid="phone-row"][data-device="${keeper.device}"]`).waitFor({ timeout: 10_000 });
  if ((await $('phone-said').count()) > 0) await $('phone-said').locator('.button--quiet').click();

  let refusedColor = '';
  // 7. The watch will not open while the mailbox and the box answer: 等信的連線開不起來 (why unknown), not 連不上.
  mailbox.refuseWatches = { status: 429, code: 'too_many_watches' };
  mailbox.cut(keeper.deskBox);
  for (const [width, height] of SIZES) {
    await size([width, height]);
    await page.locator('[data-testid="phone-mailbox"][data-link="nowatch"]').waitFor({ timeout: 40_000 });
    const text = await $('phone-mailbox').innerText();
    assert.match(text, /等信的連線開不起來・從 \d\d:\d\d 起/);
    assert.match(text, /分不出原因/);
    assert.doesNotMatch(text, /連不上|信箱拒絕/);
    assert.equal(await $('phone-offline').count(), 0, 'not 「沒有網路」');
    assert.equal(await $('phone-pair').isDisabled(), false, 'pairing needs no watch');
    refusedColor = await page.evaluate(() => getComputedStyle(document.querySelector('[data-testid="phone-mailbox-nowatch"]')).backgroundColor);
    await shot(`${width}-11a-mailbox-nowatch`);
  }
  mailbox.refuseWatches = null;
  await page.locator('[data-testid="phone-mailbox"][data-link="up"]').waitFor({ timeout: 40_000 });
  // Replaced: another holds the read key. A faint line, and the watch taken back later (30 s).
  mailbox.cut(keeper.deskBox, 'replaced');
  await $('phone-replaced').waitFor({ timeout: 10_000 });
  assert.match(await $('phone-replaced').innerText(), /有別的地方用這台電腦的鑰匙在等信/);
  await shot('1366-11b-replaced', $('phone-mailbox'));
  passed('the watch that will not open: 等信的連線開不起來 since when, why unknown, gold, not 連不上; pairing stays on; replaced: a faint line');

  // 8. The mailbox no longer finds the box: noted, the phones kept; the user's new QR code resets, after asking.
  // First the window not yet knowing: the core answers the plain code 409 phone_reset_needed; the pairing dialog
  // turns into the same question instead of an error.
  const offers = (url) => new URL(url).pathname === '/phone/offers';
  let asked409 = 0;
  await page.route(offers, (route) => {
    if (route.request().method() !== 'POST') return route.continue();
    asked409 += 1;
    return route.fulfill({ status: 409, contentType: 'application/json', body: JSON.stringify({ code: 'phone_reset_needed', message: 'reset needed' }) });
  }, { times: 1 });
  await $('phone-pair').click();
  await $('phone-reset-ask').waitFor({ timeout: 10_000 });
  assert.equal(asked409, 1, 'the dialog asked, and was told 409');
  assert.equal(await $('phone-qr').count(), 0, 'no code shown');
  assert.equal(await page.locator('[data-testid="phone-settings"] .notice[data-kind="error"]').count(), 0, 'not said as an error');
  await $('phone-reset-keep').click();
  await page.unroute(offers);
  assert.equal(keeper.state, 'paired');
  mailbox.hide(keeper.deskBox);
  await $('phone-box-lost').waitFor({ timeout: 90_000 });
  for (const [width, height] of SIZES) {
    await size([width, height]);
    assert.match(await $('phone-box-lost').innerText(), /信箱找不到你的資料.*什麼都沒有刪/s);
    await page.locator(`[data-testid="phone-row"][data-device="${keeper.device}"]`).waitFor({ timeout: 10_000 });
    assert.equal(keeper.state, 'paired', 'the phone was told nothing');
    // One state, the gravest: 找不到資料 in the banner's amber, not the green of 連得上; no faint 被取代 line (step 7
    // replaced the watch less than a minute ago, so without the rule it would be there).
    assert.equal(await page.locator('[data-testid="phone-mailbox"] .phone__pill').count(), 1, 'one label');
    assert.equal(await $('phone-mailbox-lost').getAttribute('data-why'), 'missing');
    assert.match(await $('phone-mailbox-lost').innerText(), /找不到資料・從 \d\d:\d\d 起/);
    const [pillColor, bannerEdge, okGreen] = await page.evaluate(() => {
      const ok = document.createElement('span');
      ok.className = 'phone__pill';
      ok.dataset.ok = '1';
      document.querySelector('[data-testid="phone-mailbox"]').append(ok);
      const green = getComputedStyle(ok).backgroundColor;
      ok.remove();
      return [getComputedStyle(document.querySelector('[data-testid="phone-mailbox-lost"]')).backgroundColor, getComputedStyle(document.querySelector('[data-testid="phone-box-lost"]')).borderLeftColor, green];
    });
    assert.equal(pillColor, bannerEdge, 'the banner\'s amber');
    assert.notEqual(pillColor, okGreen, 'not the green of 連得上');
    assert.equal(await $('phone-replaced').count(), 0, 'no faint 被取代 line under 找不到資料');
    await shot(`${width}-11c-box-missing`);
  }
  await size(SIZES[0]);
  await $('phone-pair').click();
  await $('phone-reset-ask').waitFor();
  const pairedRows = await $('phone-row').count();
  assert.match(await $('phone-reset-ask').innerText(), new RegExp(`重設這台電腦的信箱，開新的 QR？已配對的 ${pairedRows} 支手機會被移除`));
  assert.equal(await page.evaluate(() => document.activeElement?.getAttribute('data-testid')), 'phone-reset-keep', '留著 has the focus');
  await shot('1366-11d-reset-asks');
  await $('phone-reset-keep').click();
  assert.equal(keeper.state, 'paired', '留著 changes nothing');
  // The code after the yes cannot be made (502, after a while): 準備中 while waiting, then the error in the dialog
  // with 再試一次, which asks again with the reset (no second question).
  const asks = [];
  const seeAsk = (request) => void (request.method() === 'POST' && offers(request.url()) && asks.push(request.postData() ?? ''));
  page.on('request', seeAsk);
  await page.route(offers, async (route) => {
    if (route.request().method() !== 'POST') return route.continue();
    await new Promise((resolve) => setTimeout(resolve, 1500));
    return route.fulfill({ status: 502, contentType: 'application/json', body: JSON.stringify({ code: 'mailbox_unreachable', message: 'The mailbox could not be reached.' }) });
  }, { times: 1 });
  await $('phone-pair').click();
  await $('phone-reset-yes').click();
  await $('phone-code-preparing').waitFor({ timeout: 1000 });
  assert.match(await $('phone-code-preparing').innerText(), /準備中/);
  // No empty QR box, no empty 配對碼.
  const noCode = async (when) => {
    assert.equal(await page.locator('[data-testid="phone-code"] .phone__qrbox').count(), 0, `no QR box ${when}`);
    assert.equal(await $('phone-code-value').count(), 0, `no 配對碼 ${when}`);
  };
  await noCode('while 準備中');
  await shot('1366-11e1-code-preparing', $('phone-code'));
  await $('phone-code-failed').waitFor({ timeout: 10_000 });
  assert.match(await $('phone-code-failed').innerText(), /連不上信箱，請稍後再試。/);
  await $('phone-code-retry').waitFor();
  await noCode('after the failure');
  assert.equal(await page.locator('[data-testid="phone-settings"] .notice[data-kind="error"]').count(), 0, 'said in the dialog, not above it');
  assert.equal(keeper.state, 'paired', 'the failed ask reset nothing');
  await shot('1366-11e2-code-failed', $('phone-code'));
  await page.unroute(offers);
  await $('phone-code-retry').click();
  await keeper.until('removed', 20_000);
  page.off('request', seeAsk);
  assert.equal(asks.length, 2, 'the failed ask and 再試一次');
  for (const body of asks) assert.deepEqual(JSON.parse(body), { reset: true }, 'both with the reset');
  assert.equal(await $('phone-reset-ask').count(), 0, 'not asked twice');
  assert.equal(keeper.removedWhy, 'reset');
  await $('phone-qr').waitFor({ timeout: 10_000 });
  const code = (await $('phone-code-value').innerText()).trim();
  const again = newPhone('Galaxy（重新配對）');
  await again.type(mailbox.url, code.toLowerCase());
  await again.until('waiting');
  await $('phone-ask').waitFor({ timeout: 10_000 });
  assert.notEqual(again.deskBox, keeper.deskBox, 'a new box');
  await $('phone-ask-yes').click();
  await again.until('paired');
  await $('phone-box-lost').waitFor({ state: 'detached', timeout: 10_000 });
  await page.locator('[data-testid="phone-row"]', { hasText: '重新配對' }).waitFor({ timeout: 10_000 });
  assert.equal((await again.writeNote('新信箱的第一張速記')).status, 200);
  await shot('1366-11e-paired-again');
  passed('the box not found: 信箱找不到你的資料, one amber label (not 連得上, no 被取代 line), nothing removed; 配對一支手機 asks first (留著 changes nothing); a code that fails says so in the dialog (準備中, then 再試一次 with the reset); the reset tells the old phone and a phone pairs at a new box');

  // 9. The mailbox gone: 連不上, why, 再試一次; pairing is off.
  for (const one of phones) await one.stop();
  await mailbox.close();
  await toPhone();
  for (const [width, height] of SIZES) {
    await size([width, height]);
    // 再試一次 is there only once the mailbox is known to be down.
    if ((await $('phone-retry').count()) > 0) await $('phone-retry').click();
    await page.locator('[data-testid="phone-mailbox"][data-link="down"]').waitFor({ timeout: 40_000 });
    assert.match(await $('phone-mailbox').innerText(), /連不上・從 \d\d:\d\d 起/);
    assert.equal(await $('phone-pair').isDisabled(), true);
    await shot(`${width}-11-mailbox-down`);
  }
  const red = await page.evaluate(() => getComputedStyle(document.querySelector('[data-testid="phone-mailbox"] .phone__pill')).color);
  const redBackground = await page.evaluate(() => getComputedStyle(document.querySelector('[data-testid="phone-mailbox"] .phone__pill')).backgroundColor);
  assert.notEqual(refusedColor, redBackground, '等信的連線開不起來 is not the red of 連不上');
  passed('the mailbox gone: it comes first, says since when and why, offers 再試一次; pairing is off');

  // 10. Started again with no mailbox (a build made without one, as the one for friends): the settings and 關於 say nothing
  // about a phone, although this computer had one paired.
  await app.close();
  await launch(false);
  assert.equal((await api('GET', '/phone')).link, 'off');
  await $('open-settings').click();
  await $('settings-tab-about').click();
  await $('about-privacy-used').waitFor();
  await sleep(500); // long enough for the answer that would bring the tab
  for (const [width, height] of SIZES) {
    await size([width, height]);
    assert.equal(await $('settings-tab-phone').count(), 0);
    assert.doesNotMatch(await $('settings-page').innerText(), /手機/);
    await shot(`${width}-12-no-mailbox`);
  }
  await $('settings-search').fill('手機');
  await $('settings-empty').waitFor();
  passed('no mailbox: no 手機 in the settings, in what a search finds there, or in the privacy text');
} catch (error) {
  exitCode = 1;
  console.error(error);
  // What the mailbox and core saw, to find out why.
  console.error('mailbox requests (last 25):', JSON.stringify(mailbox.requests.slice(-25).map((r) => [r.method, r.path, r.status ?? ''])));
  try {
    const state = await api('GET', '/phone');
    console.error('core:', JSON.stringify({ link: state.link, refused: state.refused, checkedAt: state.checkedAt, downWhy: state.downWhy, devices: state.devices.length }));
  } catch (inner) {
    console.error('core state unreadable', inner);
  }
  try {
    await shot('zz-failure');
  } catch {
    // no window
  }
} finally {
  for (const one of phones) await one.stop().catch(() => undefined);
  await app?.close().catch(() => undefined);
  await mailbox.close().catch(() => undefined);
  rmSync(work, { recursive: true, force: true, maxRetries: 5, retryDelay: 300 });
}
if (exitCode === 0) console.log(`phone: ${step} steps ok; pictures in ${shotsDir}`);
process.exit(exitCode);
