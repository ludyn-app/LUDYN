// Checks updates in the window: 更新 under 設定 › LUDYN › 關於 with every reason nothing is known, 「有新版 X，要更新嗎？」 there and on
// My Desk with what the version changes and the user's own fix notes that are done in it, 更新 and 先不要, the one
// notification for a version, and the first start asking for no account. Then the same in English and dark at the
// narrowest window; and that this LUDYN connected to nothing but the stand-in.
//
//   node scripts/smoke-update-about.mjs
//   node scripts/smoke-update-about.mjs --shots <folder>
//
// A stand-in for GitHub on 127.0.0.1 with a key made for this run (tests/fixtures/fake-github.mjs), handed over through the
// environment of this unpackaged development run, which a formal build cannot do. The real GitHub is never asked, no
// browser is opened (shell.openExternal is listened to) and no Windows notification is shown (src/main/call-toast.ts says
// it on `app` instead). Everything is in a temporary folder.

import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import os from 'node:os';
import path from 'node:path';
import { parseArgs } from 'node:util';
import { startFakeGithub } from '../tests/fixtures/fake-github.mjs';
import { makePicture } from '../tests/fixtures/picture.mjs';
import { FixNotes } from '../src/core/fix-notes/fix-notes.ts';
import { electron } from './lib/electron.mjs';
import { skipOnFormalBuild } from './lib/build-kind.mjs';
import { netLogArgs, watchNetwork } from './lib/net-watch.mjs';

skipOnFormalBuild('smoke-update-about', 'a stand-in for GitHub and a test key: LUDYN_TEST_UPDATE_*');

const root = path.resolve(import.meta.dirname, '..');
const { values: options } = parseArgs({ options: { shots: { type: 'string' } } });
const workDir = mkdtempSync(path.join(os.tmpdir(), 'ludyn-update-about-'));
const shotsDir = path.resolve(root, options.shots ?? path.join(workDir, 'shots'));
mkdirSync(shotsDir, { recursive: true });
const profile = path.join(workDir, 'profile');
mkdirSync(profile, { recursive: true });
const bin = path.join(workDir, 'bin');
mkdirSync(bin);
writeFileSync(path.join(bin, 'claude.cmd'), ['@echo off', 'set "FAKECLI_PERSONA=claude"', `"${process.execPath}" "${path.join(root, 'tests', 'fixtures', 'fake-cli.mjs')}" %*`, ''].join('\r\n'));
writeFileSync(path.join(profile, 'settings.jsonc'), JSON.stringify({ 'language.interface': 'zh-TW', 'appearance.splash': false, 'cli.claudeCodePath': path.join(bin, 'claude.cmd') }));

const appVersion = JSON.parse(readFileSync(path.join(root, 'package.json'), 'utf8')).version;
const after = (n) => appVersion.replace(/\d+$/, (last) => String(Number(last) + n));
// Two fix notes of the user that were sent: one is done in the next version, one in a later one.
const words = '開桌面的時候會停一下';
const picture = readFileSync(path.join(workDir, makePicture(workDir, 'window.png')));
const notesOfTheUser = new FixNotes({ home: profile, version: appVersion, commit: 'abcd1234' });
for (const text of [words, '想要更大的字']) notesOfTheUser.add({ words: text, marks: [], markNext: 1, covers: [], from: '', facts: { version: appVersion, commit: 'abcd1234', language: 'zh-TW', window: { width: 1366, height: 768 }, scale: 1, place: '我的桌面', errors: [] } }, picture, picture, new Uint8Array());
writeFileSync(path.join(profile, 'fix-notes-sending.json'), JSON.stringify({ told: true, from: '', notes: Object.fromEntries([1, 5].map((later, i) => [i + 1, { id: `note-${i}`, receipt: `receipt-${i}`, sending: 'sent', stopped: null, fixedIn: after(later) }])) }));
const github = await startFakeGithub();
github.publish({ version: appVersion, file: randomBytes(1000) });
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
let step = 0;
const passed = (text) => console.log(`  ok ${String(++step).padStart(2)}  ${text}`);

const netLog = path.join(workDir, 'net-log.json');
let app;
let page;
let watch;
async function launch() {
  const env = { ...process.env, LOCALAPPDATA: path.join(workDir, 'localappdata'), LUDYN_TEST_UPDATE_PUBLIC_KEY: github.publicKey, LUDYN_TEST_UPDATE_GITHUB: github.url, LUDYN_TEST_UPDATE_FIRST_MS: '3600000' };
  mkdirSync(env.LOCALAPPDATA, { recursive: true });
  delete env.ELECTRON_RENDERER_URL;
  app = await electron.launch({ executablePath: createRequire(import.meta.url)('electron'), args: [root, `--profile=${profile}`, ...netLogArgs(netLog)], env, timeout: 60_000 });
  watch = watchNetwork(app.process().pid, netLog);
  page = await app.firstWindow({ timeout: 30_000 });
  await app.evaluate(({ app: electronApp, shell, BrowserWindow }) => {
    globalThis.told = [];
    globalThis.opened = [];
    electronApp.on('ludyn-toast-shown', (toast) => globalThis.told.push(toast));
    shell.openExternal = async (url) => void globalThis.opened.push(url);
    BrowserWindow.getAllWindows()[0].setBounds({ x: 20, y: 10, width: 1366, height: 860 });
  });
  await page.locator('[data-testid="connection"][data-state="live"][data-ready="true"]').waitFor({ timeout: 20_000 });
  await page.evaluate(() => void document.fonts.ready.catch(() => undefined));
}
const $ = (testId) => page.locator(`[data-testid="${testId}"]`);
const opened = () => app.evaluate(() => globalThis.opened.splice(0));
const told = () => app.evaluate(() => globalThis.told.map(({ title, body }) => ({ title, body })));
const shot = (name) => page.screenshot({ path: path.join(shotsDir, `${name}.png`) });
const settle = () => page.waitForFunction(() => document.querySelector('[data-testid="update-check"]')?.dataset.checking === 'false');
async function toAbout() {
  if ((await $('settings-tab-about').count()) === 0) await $('open-settings').first().click();
  await $('settings-tab-about').click();
  await $('about-update').waitFor();
}
async function check() {
  await $('update-check-now').click();
  await sleep(100);
  await settle();
}
/** Nothing past the window's edge, no button with its words cut off, and words that stand out from what is behind them. */
async function looks(id) {
  const wrong = await page.evaluate((testId) => {
    const root = document.querySelector(`[data-testid="${testId}"]`);
    const box = (one) => one.getBoundingClientRect();
    const out = [...root.querySelectorAll('*')].filter((one) => box(one).width > 0 && (box(one).right > innerWidth + 1 || box(one).left < -1 || (one.tagName === 'BUTTON' && one.scrollWidth > one.clientWidth + 2))).map((one) => `cut off: ${one.textContent.slice(0, 30)}`);
    const numbers = (colour) => (colour.match(/[\d.]+/g) ?? [0, 0, 0, 0]).map(Number);
    const light = ([r, g, b]) => [r, g, b].map((v) => ((v /= 255) <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4)).reduce((sum, v, i) => sum + v * [0.2126, 0.7152, 0.0722][i], 0);
    const behind = (one) => {
      for (let at = one; at; at = at.parentElement) {
        const style = getComputedStyle(at);
        const colour = numbers(style.backgroundColor);
        if (/gradient/.test(style.backgroundImage) && at.tagName === 'BUTTON') return null;
        if (colour.length < 4 || colour[3] > 0.99) return colour;
      }
      return [255, 255, 255];
    };
    for (const one of root.querySelectorAll('p, b, strong, h3, button, span')) {
      if (!one.textContent.trim() || one.disabled || !box(one).width) continue;
      const ground = behind(one);
      if (!ground) continue;
      const [a, b] = [light(numbers(getComputedStyle(one).color)), light(ground)].sort((x, y) => y - x);
      if ((a + 0.05) / (b + 0.05) < 4.5) out.push(`too faint (${((a + 0.05) / (b + 0.05)).toFixed(1)}): ${one.textContent.slice(0, 30)}`);
    }
    return out;
  }, id);
  assert.deepEqual(wrong, [], id);
}

/** Closed; what it connected to beside this computer (a proxy looked for as Windows is set to is said in 關於). */
async function close() {
  await app.close();
  app = undefined;
  const hosts = await watch.stop();
  assert.deepEqual(hosts.filter((one) => !/^(127\.|::1|localhost|wpad(\.|$))/.test(one.host)), [], 'connected elsewhere');
}

let exitCode = 0;
try {
  await launch();
  // 1. The first start asks for nothing.
  await $('add-project').waitFor();
  assert.equal(await page.locator('.dialog, .backdrop').count(), 0);
  assert.ok(!/GitHub|登入|試用|序號/.test(await page.locator('.page--lobby').innerText()));
  await shot('01-first-start');
  await toAbout();
  await check();
  await $('update-newest').waitFor();
  assert.match(await $('update-newest').innerText(), /^已是最新版（.+ 檢查）$/);
  await $('about-privacy-github').waitFor();
  assert.ok(!/登入|測試版/.test(await $('about').innerText()));
  await looks('about-update');
  await shot('02-about-newest');
  passed('the first start asks for no account, key or trial; 關於: 已是最新版 with the time, 現在檢查, and what GitHub sees');

  // 2. Every reason nothing is known: different words, none of them "the newest", nothing on My Desk, no notification.
  const desk = () => $('open-desk').first().getAttribute('data-count');
  const before = await desk();
  const said = new Set();
  for (const [problem, arrange] of [
    ['offline', () => (github.offline = true)],
    ['not_there', () => (Object.assign(github, { offline: false }), github.unpublish())],
    ['not_usable', () => (github.publish({ version: after(1), file: randomBytes(1000) }), github.tamper('"size"', '"sizes"'))],
  ]) {
    arrange();
    await check();
    assert.equal(await $('update-check').getAttribute('data-problem'), problem);
    const text = await $('update-check').innerText();
    assert.ok(text.split('\n').filter(Boolean).length >= 2, `the reason and what to do: ${text}`);
    assert.ok(!text.includes('已是最新版'));
    said.add(text.split('\n')[0]);
    assert.equal(await desk(), before);
    await looks('about-update');
    await shot(`03-${problem.replace(/_/g, '-')}`);
  }
  assert.equal(said.size, 3);
  assert.deepEqual(await told(), []);
  passed('no network, nothing there, files that do not check out: each its own reason and what to do, none called the newest');

  // 3. A new version: asked about, told of once, nothing downloaded; 先不要 takes it off My Desk and leaves it here.
  const notes = { 'zh-TW': '・工作看板可以照負責人分欄\n・<b>打開桌面</b>時不再停頓\n・新的圖示<img src=x onerror="globalThis.ranFromNotes=1"><script>globalThis.ranFromNotes=2</script>', en: '・The work board can show a column for each person\n・The desk opens without a pause' };
  github.publish({ version: after(1), file: randomBytes(60_000), notes });
  await check();
  const offer = () => page.locator('[data-testid="about-update"] [data-testid="desk-update-offer"]');
  await offer().waitFor();
  assert.equal(await offer().locator('.board__grow').innerText(), `有新版 ${after(1)}，要更新嗎？`);
  await page.waitForTimeout(500);
  assert.deepEqual(await told(), [{ title: `有新版 ${after(1)}，要更新嗎？`, body: '' }]);
  assert.equal(await desk(), String(Number(before ?? 0) + 1));
  assert.equal(await $('update-newest').count(), 0);
  await looks('about-update');
  await shot('04-asked-in-about');
  await check();
  assert.equal((await told()).length, 1, 'checking again tells nothing again');
  await app.evaluate(() => globalThis.told[0].emit('click'));
  await $('desk-panel').waitFor();
  await page.waitForTimeout(600);
  assert.equal(await $('desk-panel').locator('[data-testid="update-notes-first"]').innerText(), '・工作看板可以照負責人分欄\n・打開桌面時不再停頓\n・新的圖示');
  // The paper is as tall as what is on it.
  const spare = await $('desk-panel').locator('[data-testid="desk-update-offer"]').evaluate((paper) => paper.getBoundingClientRect().bottom - Math.max(...[...paper.children].map((one) => one.getBoundingClientRect().bottom)));
  assert.ok(spare > 0 && spare < 60, `room under the buttons: ${spare}`);
  const under = () => $('desk-panel').locator('[data-testid="desk-update-offer"]').evaluate((paper) => {
    const text = paper.querySelector('.update__first').getBoundingClientRect();
    return [...paper.querySelectorAll('button')].every((one) => one.getBoundingClientRect().top >= text.bottom);
  });
  assert.ok(await under(), 'the buttons are under the words');
  await shot('05-asked-on-my-desk');
  const view = $('desk-panel').locator('.deskpage__view');
  await view.getByText('清單', { exact: true }).click();
  await page.waitForTimeout(400);
  assert.ok(await under(), 'as a list too');
  await shot('05-asked-in-the-list');
  await view.getByText('桌面', { exact: true }).click();
  await $('desk-panel').locator('[data-testid="update-notes-open"]').click();
  await $('update-notes').waitFor();
  assert.equal(await $('update-notes-text').innerText(), '・工作看板可以照負責人分欄\n・打開桌面時不再停頓\n・新的圖示', 'plain text, without the marks');
  assert.deepEqual([await $('update-notes').locator('b, img, script').count(), await page.evaluate(() => globalThis.ranFromNotes ?? null)], [0, null], 'nothing in it is made into a page');
  assert.equal(await $('update-notes-yours').innerText(), `回報 1・${words}`, 'the user’s own fix note that is done in it, and not the one that is done in a later one');
  assert.deepEqual([await $('update-notes-go').innerText(), await $('update-notes-close').innerText()], ['更新', '先不要']);
  // Pressed while the desk was still coming back from the list: it comes to rest behind the dialog all the same.
  await page.waitForFunction(() => {
    const paper = document.querySelector('[data-testid="desk-panel"] [data-spot="front"]');
    return document.querySelector('.deskpage canvas') && paper && paper.getAnimations().every((one) => one.playState === 'finished');
  }, undefined, { timeout: 10_000 });
  await page.waitForTimeout(600);
  const [paper, room] = await page.evaluate(() => ['[data-testid="desk-panel"] [data-spot="front"]', '.deskpage__room'].map((one) => document.querySelector(one).getBoundingClientRect().toJSON()));
  assert.ok(Math.abs(paper.x + paper.width / 2 - room.x - room.width / 2) < 2, 'the paper is in the middle');
  await shot('06-what-it-changes');
  await $('update-notes-close').click();
  await page.locator('[data-testid="desk-panel"] [data-testid="desk-update-offer"]').waitFor({ state: 'detached' });
  assert.deepEqual(github.ranges, [], 'nothing of it was downloaded');
  assert.ok(!existsSync(path.join(profile, 'state', 'updates', after(1))));
  passed(`有新版 ${after(1)}，要更新嗎？: under 關於, on My Desk and in one notification; 這一版改了什麼 as plain text; 先不要 takes it off My Desk; nothing downloaded`);

  // 4. Started twice more: not asked again on My Desk, not told again; still there under 關於, and 更新 downloads it.
  for (let start = 0; start < 2; start++) {
    await close();
    await launch();
    await page.waitForTimeout(1200);
    assert.deepEqual(await told(), []);
  }
  await toAbout();
  await check();
  await offer().waitFor();
  assert.equal(await offer().locator('[data-testid="update-later"]').count(), 0);
  assert.equal(await desk(), before);
  await offer().locator('[data-testid="update-download"]').click();
  await page.locator('[data-testid="about-update"] [data-testid="desk-update"]').waitFor();
  assert.equal(await page.locator('[data-testid="about-update"] [data-testid="desk-update"] .board__grow').innerText(), `新版 ${after(1)} 已準備好，重開 LUDYN 就會更新`);
  assert.equal(github.ranges.length, 1);
  await page.waitForTimeout(500);
  assert.deepEqual(await told(), [], 'the same version is not told of twice');
  await looks('about-update');
  await shot('07-ready');
  passed('after two more starts it is still under 關於 only; 更新 there downloads it once, and it is ready to restart');

  // 5. The next version needs another Electron.
  github.publish({ version: after(2), file: randomBytes(60_000), notes, minElectron: '99.0.0' });
  await check();
  await $('desk-update-reinstall').waitFor();
  await page.waitForTimeout(500);
  assert.deepEqual((await told()).map((one) => one.title), [`新版 ${after(2)} 需要重新下載`]);
  await $('update-page').first().click();
  assert.deepEqual(await opened(), [`${github.releases}/latest`]);
  await shot('08-needs-a-whole-download');
  passed(`${after(2)} needs another Electron: told once, 打開下載頁 opens its page`);

  // 6. English, dark, the narrowest window.
  const access = await page.evaluate(() => window.ludynShell.getApiAccess());
  const patch = (values) => fetch(`${access.baseUrl}/settings?scope=global`, { method: 'PATCH', headers: { Authorization: `Bearer ${access.token}`, 'Content-Type': 'application/json' }, body: JSON.stringify({ values }) }).then((answer) => assert.equal(answer.status, 200));
  await patch({ 'language.interface': 'en', 'appearance.theme': 'dark' });
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setBounds({ width: 860, height: 700 }));
  await page.waitForFunction(() => /Updates/.test(document.querySelector('[data-testid="about-update"]')?.textContent ?? ''));
  github.publish({ version: after(3), file: randomBytes(60_000), notes });
  await check();
  await offer().waitFor();
  await looks('about-update');
  await shot('09-english-dark-asked');
  github.offline = true;
  await check();
  await looks('about-update');
  await shot('10-english-dark-offline');
  passed('English, dark, 860 × 700: nothing cut off, every word at least 4.5: 1');

  // 7. Who was asked, and with what.
  await close();
  assert.deepEqual([...github.brought], ['user-agent: LUDYN']);
  passed(`in every start: connected to nothing but this computer; GitHub's stand-in was asked ${github.asks.length} times and learned only that LUDYN asked`);
} catch (error) {
  exitCode = 1;
  console.error(error);
  await page?.screenshot({ path: path.join(shotsDir, 'failure.png') }).catch(() => undefined);
} finally {
  await app?.close().catch(() => undefined);
  await watch?.stop().catch(() => undefined);
  await github.close();
  if (exitCode === 0 && options.shots) rmSync(workDir, { recursive: true, force: true, maxRetries: 10, retryDelay: 300 });
}
console.log(exitCode === 0 ? `\n${step} checks passed. Screenshots: ${shotsDir}` : `\n${step} checks passed before the failure (${shotsDir}).\nFAILED`);
process.exit(exitCode);
