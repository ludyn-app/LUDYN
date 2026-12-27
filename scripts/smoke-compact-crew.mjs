// Many members in the crew column: each is the same sticker card as when they are few (leaning, a big face, the maker's
// mark, the job, the sentence, the context bar), the list scrolls with the two "add" cards at its end, and the member
// with the keyboard is always brought into view, by a click elsewhere or by Ctrl+Tab.
//
//   node scripts/smoke-compact-crew.mjs --shots <folder>
//
// Light and dark, Chinese and English, a long name, the column at its usual and at its narrowest width, a low window. What
// is on the screen is asked of the page point by point (elementsFromPoint), not read from the styles. The CLIs are stand-ins.

import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import os from 'node:os';
import path from 'node:path';
import { parseArgs } from 'node:util';
import { electron } from './lib/electron.mjs';

const root = path.resolve(import.meta.dirname, '..');
const { values: options } = parseArgs({ options: { shots: { type: 'string' } } });
const work = mkdtempSync(path.join(os.tmpdir(), 'ludyn-compact-'));
const shots = path.resolve(root, options.shots ?? path.join(work, 'shots'));
const [profile, bin, game, local] = ['profile', 'bin', '我的遊戲', 'local'].map((name) => path.join(work, name));
for (const folder of [shots, profile, bin, game, local]) mkdirSync(folder, { recursive: true });
for (const name of ['claude', 'codex']) writeFileSync(path.join(bin, `${name}.cmd`), ['@echo off', `set "FAKECLI_PERSONA=${name}"`, `"${process.execPath}" "${path.join(root, 'tests', 'fixtures', 'fake-cli.mjs')}" %*`, ''].join('\r\n'));
writeFileSync(path.join(profile, 'settings.jsonc'), JSON.stringify({ 'language.interface': 'zh-TW', 'appearance.splash': false, 'appearance.motion': 'off', 'cli.claudeCodePath': path.join(bin, 'claude.cmd'), 'cli.codexPath': path.join(bin, 'codex.cmd') }));
const env = { ...process.env, LOCALAPPDATA: local };
delete env.ELECTRON_RENDERER_URL;

let step = 0;
const passed = (text) => console.log(`  ok ${String(++step).padStart(2)}  ${text}`);
async function until(read, what, timeoutMs = 15_000) {
  const end = Date.now() + timeoutMs;
  for (;;) {
    const got = await read();
    if (got) return got;
    if (Date.now() > end) throw new Error(`Timed out waiting for ${what}.`);
    await new Promise((done) => setTimeout(done, 100));
  }
}
let app;
let page;
let access;
const $ = (id) => page.locator(`[data-testid="${id}"]`);
async function api(method, route, body) {
  const response = await fetch(access.baseUrl + route, { method, headers: { Authorization: `Bearer ${access.token}`, ...(body ? { 'Content-Type': 'application/json' } : {}) }, body: body && JSON.stringify(body) });
  const text = await response.text();
  if (!response.ok) throw new Error(`${method} ${route} -> ${response.status} ${text}`);
  return text ? JSON.parse(text) : undefined;
}
const live = () => page.locator('[data-testid="connection"][data-state="live"][data-ready="true"]').waitFor({ timeout: 30_000 });
const size = (width, height) =>
  app.evaluate(({ BrowserWindow }, [w, h]) => {
    const window = BrowserWindow.getAllWindows()[0];
    if (window.isMaximized()) window.unmaximize();
    window.setContentSize(w, h);
  }, [width, height]);

/** What is wrong with the cards, in words; and how tall the lowest one is and how wide the narrowest name. */
const wrong = (portrait) =>
  page.evaluate(async (portrait) => {
    const problems = [];
    const heights = [];
    const names = [];
    const list = document.querySelector('.lineup__list');
    const cards = [...document.querySelectorAll('[data-testid="lineup"] [data-testid="member"]')];
    for (const card of cards) {
      card.scrollIntoView({ block: 'center' });
      await new Promise((done) => requestAnimationFrame(done));
      const frame = list.getBoundingClientRect();
      const label = card.querySelector('.member__name');
      const who = label.textContent;
      const style = getComputedStyle(card);
      const turned = new DOMMatrix(style.transform === 'none' ? undefined : style.transform);
      const tilt = Math.abs((Math.atan2(turned.b, turned.a) * 180) / Math.PI) + Math.abs(parseFloat(style.rotate) || 0);
      if (tilt < 0.3) problems.push(`${who}: does not lean`);
      if (parseFloat(style.borderTopWidth) < 2 || style.boxShadow === 'none') problems.push(`${who}: no ink line or no shadow`);
      for (const [name, selector, width] of [['face', '.pose', portrait], ['maker\'s mark', '[data-testid="member-tool"]', 12], ['name', '.member__name', 20], ['job', '[data-testid="job-tag"]', 20], ['sentence', '[data-testid="member-sentence"]', 20], ['context bar', '.cardctx', 20]]) {
        const part = card.querySelector(selector);
        const box = part?.getBoundingClientRect();
        if (!part || !part.checkVisibility({ visibilityProperty: true }) || box.width < width) {
          problems.push(`${who}: no ${name} to be seen (${Math.round(box?.width ?? 0)} px)`);
          continue;
        }
        if (box.left < frame.left - 1 || box.right > frame.right + 1) problems.push(`${who}: the ${name} goes past the column's edge`);
        const top = document.elementsFromPoint(box.left + box.width / 2, box.top + box.height / 2).find((one) => getComputedStyle(one).pointerEvents !== 'none');
        if (!card.contains(top)) problems.push(`${who}: something lies over the ${name}`);
      }
      const job = card.querySelector('[data-testid="job-tag"]');
      const control = card.querySelector('.member__shown')?.getBoundingClientRect();
      for (const [name, part] of [['name', label], ['job', job], ['sentence', card.querySelector('[data-testid="member-sentence"]')]]) {
        const box = part?.getBoundingClientRect();
        if (!control || !box) continue;
        const [w, h] = [Math.min(box.right, control.right) - Math.max(box.left, control.left), Math.min(box.bottom, control.bottom) - Math.max(box.top, control.top)];
        if (w > 3 && h > 3) problems.push(`${who}: the "on screen" switch covers ${Math.round(w)} × ${Math.round(h)} px of the ${name}`);
      }
      if (job && job.scrollWidth > job.clientWidth + 1) problems.push(`${who}: the job is cut`);
      if (card.dataset.situation === 'asking' && !card.querySelector('.stamp')?.checkVisibility()) problems.push(`${who}: needs you, and no mark says so`);
      if (label.scrollWidth > label.clientWidth && label.clientWidth < 40) problems.push(`${who}: only ${label.clientWidth} px of the name`);
      names.push(label.clientWidth);
      heights.push(card.offsetHeight);
    }
    const order = [...document.querySelectorAll('.lineup-group__members > li')].map((one) => one.querySelector('button')?.dataset.testid);
    if (order.at(-2) !== 'invite' || order.at(-1) !== 'service-add') problems.push(`the list ends with ${order.slice(-2)}`);
    list.scrollTop = list.scrollHeight;
    // With the line that says somebody waits above, which comes a moment later and makes the list lower.
    await new Promise((done) => setTimeout(done, 300));
    const last = document.querySelector('[data-testid="service-add"]').getBoundingClientRect();
    if (last.bottom > list.getBoundingClientRect().bottom + 1) problems.push('the last card cannot be scrolled to');
    const scrolls = list.scrollHeight > list.clientHeight;
    list.scrollTop = 0;
    return { problems, cards: cards.length, lowest: Math.min(...heights), narrowestName: Math.min(...names), scrolls };
  }, portrait);

/** The card of the member with the keyboard, and whether the whole of it is in the list's view. */
const chosen = () =>
  page.evaluate(() => {
    const card = document.querySelector('[data-testid="lineup"] [data-testid="member"][data-selected="true"]');
    const [box, frame] = [card, document.querySelector('.lineup__list')].map((one) => one?.getBoundingClientRect());
    return card ? { id: card.dataset.member, seen: box.top >= frame.top - 6 && box.bottom <= frame.bottom + 6 } : null;
  });

let failed = null;
try {
  app = await electron.launch({ executablePath: createRequire(import.meta.url)('electron'), args: [root, `--profile=${profile}`], env, timeout: 60_000 });
  page = await app.firstWindow({ timeout: 30_000 });
  await live();
  access = await page.evaluate(() => window.ludynShell.getApiAccess());
  await size(1366, 900);
  const projectId = (await api('POST', '/projects', { folderPath: game })).id;
  for (const one of (await api('GET', `/projects/${projectId}/members`)).items) await api('DELETE', `/members/${one.id}`);
  const add = async (roleId, name, cli = 'claude-code') => (await api('POST', `/projects/${projectId}/members`, { roleId, cli, name, start: false })).id;
  const now = async (id) => (await api('GET', `/members/${id}`)).now;
  const asks = await add('designer', '祈澄');
  const asksLong = await add('tester', '負責關卡平衡與新手教學的千螢');
  const done = await add('artist', '彩芽');
  const off = await add('assistant', 'Alexandria the level designer', 'codex');
  for (const [roleId, name, cli] of [['engineer', '栩行'], ['tech-artist', '霧荊', 'codex'], ['balancer', '秤月'], ['sound-designer', '汐音'], ['writer', '文緒', 'codex'], ['localizer', '渡里'], ['producer', '朔真'], ['engineer', 'Bo']]) await add(roleId, name, cli);
  await api('PATCH', '/settings', { values: { 'drawer.idleMinutes': 0 } });
  await api('POST', '/drawer', { text: '門的聲音太小', memberId: off });
  await api('POST', `/projects/${projectId}/services`, { name: '立體工坊', role: '3D 模型', way: 'api', termsAgreed: true, plan: 'paid', outFolder: 'Assets/Models' });
  for (const id of [asks, asksLong, done, off]) await api('POST', `/members/${id}/sessions`, {});
  const load = async () => {
    await page.reload();
    await live();
    if ((await $('lineup').count()) === 0) await $('open-project').first().click();
    await $('open-crew').click();
    await $('lineup').waitFor();
  };
  await load();
  for (const [id, words, then] of [[asks, 'stuck', 'question'], [asksLong, 'stuck', 'question'], [done, 'work 1', 'finished']]) {
    await page.locator(`[data-testid="lineup"] [data-member="${id}"] [data-testid="member-select"]`).click();
    const pane = page.locator(`[data-testid="pane"][data-member="${id}"]`);
    await pane.getByText('FAKE claude READY').first().waitFor({ state: 'attached' });
    await pane.locator('[data-testid="composer-box"]').fill(words);
    await pane.locator('[data-testid="composer-send"]').click();
    await until(async () => (await now(id))[then], then);
  }
  const session = (await api('GET', `/members/${off}/sessions`)).items[0];
  await api('DELETE', `/sessions/${session.id}`);
  await until(async () => !(await now(off)).running, 'the member to stop');

  // The portrait: large in the usual column, a size smaller in the narrowest one and in a low window.
  const check = async (where, portrait = 60) => {
    const { problems, ...found } = await wrong(portrait);
    assert.deepEqual(problems, [], where);
    assert.equal(found.cards, 12, where);
    assert.ok(found.lowest >= 80, `${where}: a card as when they are few, not ${found.lowest} px high`);
    assert.ok(found.scrolls, `${where}: the list scrolls`);
    return found;
  };
  const widen = async (key, width) => {
    await page.locator('[data-testid="splitter"][data-panel="crew"] [data-testid="splitter-hit"]').focus();
    await page.keyboard.press(key);
    await page.locator(`[data-testid="crew-frame"][data-width="${width}"]`).waitFor();
    await page.waitForTimeout(400);
  };
  const asUsual = async () => {
    await page.locator('[data-testid="splitter"][data-panel="crew"] [data-testid="splitter-hit"]').dblclick();
    await page.locator('[data-testid="crew-frame"][data-width="240"]').waitFor();
    await page.mouse.move(700, 500);
    await page.waitForTimeout(400);
  };
  for (const [theme, language] of [['light', 'zh-TW'], ['dark', 'zh-TW'], ['light', 'en'], ['dark', 'en']]) {
    await api('PATCH', '/settings', { values: { 'appearance.theme': theme, 'language.interface': language } });
    await load();
    await page.locator(`[data-testid="lineup"] [data-member="${done}"] [data-testid="member-select"]`).click();
    await until(() => page.evaluate((theme) => document.documentElement.dataset.theme === theme, theme), `${theme}, ${language}`);
    await asUsual();
    await page.locator('[data-testid="crew-frame"]').screenshot({ path: path.join(shots, `${theme}-${language}.png`) });
    const { lowest, narrowestName } = await check(`${theme}, ${language}`);
    if (language === 'zh-TW') {
      for (const [key, width] of [['Home', 180], ['End', 360]]) {
        await widen(key, width);
        await page.locator('[data-testid="crew-frame"]').screenshot({ path: path.join(shots, `${theme}-${language}-${width}.png`) });
        await check(`${theme}, ${language}, ${width} px wide`, width === 180 ? 44 : 60);
      }
    }
    passed(`${theme}, ${language}: twelve members, each a sticker card with its job; the lowest ${lowest} px, the narrowest name ${narrowestName} px`);
  }
  // The pictures of the whole window; then the keyboard through everyone.
  for (const [name, theme, width, height] of [['1366-light', 'light', 1366, 768], ['1366-dark', 'dark', 1366, 768], ['1920-light', 'light', 1920, 1080]]) {
    await api('PATCH', '/settings', { values: { 'appearance.theme': theme, 'language.interface': 'zh-TW' } });
    await size(width, height);
    await load();
    await asUsual();
    await page.screenshot({ path: path.join(shots, `window-${name}.png`) });
    if (name !== '1366-light') continue;
    await page.evaluate(() => { const list = document.querySelector('.lineup__list'); list.scrollTop = list.scrollHeight; });
    await page.waitForTimeout(400);
    await page.screenshot({ path: path.join(shots, 'window-1366-light-end.png') });
  }
  await size(1366, 768);
  await load();
  const met = new Set();
  await page.locator(`[data-testid="lineup"] [data-member="${asks}"] [data-testid="member-select"]`).click();
  // The board opens on whoever stopped first (another one while that one is chosen), so one Tab more each time, twice
  // round, goes to everyone.
  for (let n = 1; n <= 24 && met.size < 12; n++) {
    const now = await until(async () => { const one = await chosen(); return one?.seen ? one : null; }, 'the member with the keyboard to be in view');
    met.add(now.id);
    await page.keyboard.down('Control');
    for (let tab = 0; tab < n; tab++) await page.keyboard.press('Tab');
    await page.keyboard.up('Control');
    await page.waitForTimeout(250);
  }
  assert.ok(met.size >= 12, `Ctrl+Tab went through ${met.size} members`);
  passed('Ctrl+Tab through all twelve, each brought into view');
  await api('PATCH', '/settings', { values: { 'appearance.theme': 'light', 'language.interface': 'zh-TW' } });
  await size(1100, 640);
  await load();
  await asUsual();
  if ((await $('crew-frame').count()) > 0) await page.locator('[data-testid="crew-frame"]').screenshot({ path: path.join(shots, 'low-window.png') });
  await check('1100 × 640', 48);
  passed('the same in a low window, 1100 × 640');
} catch (error) {
  failed = error;
  console.error(error);
  await page?.screenshot({ path: path.join(shots, 'failed.png') }).catch(() => undefined);
}
await app?.close().catch(() => undefined);
if (!failed) rmSync(work, { recursive: true, force: true, maxRetries: 5 });
console.log(failed ? `FAILED (kept: ${work})` : `${step} steps passed. Pictures: ${shots}`);
process.exit(failed ? 1 : 0);
