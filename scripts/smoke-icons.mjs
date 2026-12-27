// The drawn icons in their places: the rail's stickers, the buttons, the desk card's big sign whole inside its band, the
// small quest cards' signs; and the job beside a name in the folded strip's tip and on the office's boards, in Chinese
// and English. At 1366 and 860 wide, light and dark.
//
//   node scripts/smoke-icons.mjs [--shots <folder>]

import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import os from 'node:os';
import path from 'node:path';
import { parseArgs } from 'node:util';
import { makePicture } from '../tests/fixtures/picture.mjs';
import { electron } from './lib/electron.mjs';
import { choose, openProjectMenu, openProjectsNow, projectInFront, toProject } from './lib/new-look.mjs';

const root = path.resolve(import.meta.dirname, '..');
const { values: options } = parseArgs({ options: { shots: { type: 'string' } } });
const shotsDir = path.resolve(root, options.shots ?? path.join(os.tmpdir(), 'ludyn-icons-shots'));
const work = mkdtempSync(path.join(os.tmpdir(), 'ludyn-icons-'));
const [profile, bin, castle, tower] = ['home', 'bin', 'castle-game', 'tower-demo'].map((name) => path.join(work, name));
for (const folder of [shotsDir, profile, bin, castle, tower, path.join(work, 'local')]) mkdirSync(folder, { recursive: true });
const picture = makePicture(castle);
for (const name of ['claude', 'codex']) writeFileSync(path.join(bin, `${name}.cmd`), ['@echo off', `set "FAKECLI_PERSONA=${name}"`, `"${process.execPath}" "${path.join(root, 'tests', 'fixtures', 'fake-cli.mjs')}" %*`, ''].join(os.EOL));
writeFileSync(path.join(profile, 'settings.jsonc'), JSON.stringify({ 'cli.claudeCodePath': path.join(bin, 'claude.cmd'), 'cli.codexPath': path.join(bin, 'codex.cmd'), 'language.interface': 'zh-TW', 'appearance.splash': false }));
const env = { ...process.env, LOCALAPPDATA: path.join(work, 'local') };
delete env.ELECTRON_RENDERER_URL;

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
async function until(read, accept, what, timeoutMs = 10_000) {
  const deadline = Date.now() + timeoutMs;
  let last;
  do {
    last = await read();
    if (accept(last)) return last;
    await sleep(80);
  } while (Date.now() < deadline);
  throw new Error(`Timed out waiting for ${what}. Last: ${JSON.stringify(last)?.slice(0, 400)}`);
}
let count = 0;
const passed = (text) => console.log(`  ok ${String(++count).padStart(2)}  ${text}`);
let exitCode = 0;
let page;
const app = await electron.launch({ executablePath: createRequire(import.meta.url)('electron'), args: [root, `--profile=${profile}`], env, timeout: 60_000, colorScheme: null }); // null: the window hears Windows, not Playwright
try {
  page = await app.firstWindow({ timeout: 30_000 });
  const $ = (id) => page.locator(`[data-testid="${id}"]`);
  const shot = async (name) => {
    await sleep(700);
    await page.screenshot({ path: path.join(shotsDir, `${name}.png`) });
  };
  await page.locator('[data-testid="connection"][data-state="live"][data-ready="true"]').waitFor({ timeout: 30_000 });
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setBounds({ x: 10, y: 10, width: 1366, height: 768 }));
  const access = await page.evaluate(() => window.ludynShell.getApiAccess());
  const api = async (method, route, body) => {
    const response = await fetch(access.baseUrl + route, { method, headers: { Authorization: `Bearer ${access.token}`, 'Content-Type': 'application/json' }, body: body === undefined ? undefined : JSON.stringify(body) });
    const text = await response.text();
    if (!response.ok) throw new Error(`${method} ${route} -> ${response.status} ${text}`);
    return text ? JSON.parse(text) : null;
  };
  const tool = async (member, name, body) => (await api('POST', `/members/${member.id}/tools/${name}`, body)).result;
  const setting = (key, value) => api('PATCH', '/settings?scope=global', { values: { [key]: value } });
  // ---- the scene ---------------------------------------------------------------------------------------------------------
  const size = async (wide, high) => {
    await app.evaluate(({ BrowserWindow }, [w, h]) => BrowserWindow.getAllWindows()[0].setContentSize(w, h), [wide, high]);
    await until(() => page.evaluate(() => innerWidth), (now) => now === wide, `${wide} wide`);
    await sleep(500);
  };
  const live = () => page.locator('[data-testid="connection"][data-state="live"][data-ready="true"]').waitFor({ timeout: 30_000 });
  /** Light and dark, at both sizes. */
  const four = async (name, before) => {
    for (const [wide, high] of [[1366, 768], [860, 700]]) {
      await size(wide, high);
      for (const theme of ['light', 'dark']) {
        await setting('appearance.theme', theme);
        await until(() => page.evaluate(() => document.documentElement.dataset.theme), (now) => now === theme, theme);
        await before?.(wide);
        await shot(`${name}-${wide}-${theme}`);
      }
    }
    await setting('appearance.theme', 'light');
    await size(1366, 768);
  };
  const game = await api('POST', '/projects', { folderPath: castle });
  await api('PATCH', `/projects/${game.id}`, { name: '城堡遊戲', isOpen: true });
  for (const one of (await api('GET', `/projects/${game.id}/members`)).items) await api('DELETE', `/members/${one.id}`);
  const hire = (roleId, name, cli = 'claude-code') => api('POST', `/projects/${game.id}/members`, { roleId, cli, name });
  const coder = await hire('engineer', '栩行'), planner = await hire('designer', '祈澄'), artist = await hire('tech-artist', '霧荊'), helper = await hire('assistant', '霧莉');
  const team = [coder, planner, artist, helper];
  for (const one of team) {
    await api('POST', `/members/${one.id}/sessions`, { mode: 'fresh' });
    await until(() => api('GET', `/members/${one.id}`), (member) => member.now?.running === true, `${one.name} running`, 20_000);
  }
  const giveQuest = async (member, title, text) => {
    await api('POST', `/members/${member.id}/quests`, { title, text });
    return (await api('GET', `/quests?projectId=${game.id}`)).items.find((quest) => quest.title === title).id;
  };
  const done = await giveQuest(coder, '存檔不要寫到一半就壞掉', '先寫暫存檔，再換名字。');
  const asked = await giveQuest(planner, '決定主選單的音樂', '要 8-bit 還是管弦？');
  await giveQuest(coder, '跳躍手感', '落地前 0.1 秒也收得到跳躍鍵。');
  await sleep(1500);
  assert.equal((await tool(coder, 'hand_over', { quest_id: done, kind: 'done', files: [picture], note: '先寫暫存檔，寫完才換名字。' })).result, 'on_boss_desk');
  assert.equal((await tool(planner, 'hand_over', { quest_id: asked, to: 'boss', kind: 'ask', note: '8-bit 還是管弦？' })).result, 'on_boss_desk');
  await api('POST', `/members/${artist.id}/messages`, { text: 'permission-edit src/shop.js' });
  await api('POST', `/members/${helper.id}/messages`, { text: 'ask' });
  await api('POST', `/projects/${game.id}/work-items`, { titles: ['牆上的火把'] });
  await page.reload();
  await live();
  await toProject(page, '城堡遊戲');

  // ---- 1. where each icon stands -----------------------------------------------------------------------------------------
  const icon = (name, inside = page) => inside.locator(`[data-icon="${name}"]`);
  const drawnIn = async (list) => {
    for (const [name, inside] of list) {
      const one = icon(name, inside).first();
      await one.waitFor({ timeout: 10_000 });
      // Both read in one go: some of them lean or move a little when pointed at.
      const [box, holder] = await one.evaluate((el) => [el, el.parentElement.closest('button, .stamp, .qc__band, .headctx, .usage-badge, .hands__n, .situation__clock')].map((at) => { const box = at.getBoundingClientRect(); return { x: box.x, y: box.y, right: box.right, bottom: box.bottom, width: box.width, height: box.height }; }));
      assert.ok(box.width >= 10 && box.height >= 10, `${name}: ${JSON.stringify(box)}`);
      assert.ok(box.x >= holder.x - 1 && box.y >= holder.y - 1 && box.right <= holder.right + 1 && box.bottom <= holder.bottom + 1, `${name} sticks out: ${JSON.stringify({ box, holder })}`);
    }
  };
  await page.locator('[data-testid="member-select"]').filter({ hasText: '栩行' }).first().click();
  await $('assign-quest').waitFor();
  // The drawn stickers are wider than high, as their drawings are; the round one is as wide as high.
  const rail = await page.locator('.rail__item').evaluateAll((all) => all.map((one) => { const art = one.querySelector('.sticker__art'); return art && [one.dataset.testid, art.getAttribute('viewBox')]; }).filter(Boolean));
  assert.deepEqual([...new Set(rail.map(([, box]) => box))].sort(), ['-6 -6 60 60', '-6 -6 76 60'], JSON.stringify(rail));
  assert.equal(await page.locator('[data-testid="open-play"]').count(), 0, 'the play window has no way in');
  assert.equal(await icon('state/working').count() + (await icon('state/fresh').count()), 0, 'no state mark on a portrait\'s corner');
  await drawnIn([
    ['action/search', $('open-palette')], ['action/away', $('away-chip')], ['action/report', $('fix-note-take')], ['action/chevron-down', $('fix-note-list-open')], ['badge/yolo', page.locator('.yoloswitch')],
    ['action/collapse', $('crew-fold')], ['action/add', $('invite')], ['action/add', $('service-add')], ['action/assign', $('assign-quest')], ['action/more', $('member-more')], ['action/send', $('composer-send')], ['action/terminal', $('terminal-drawer-toggle').first()],
    ['badge/model', $('badge-model')], ['action/chevron-down', $('model-pick')], ['badge/count', $('member-hands').first()], ['state/needs-you', page.locator('[data-testid="member-stamp"][data-kind="needs-you"]').first()], ['sign/doing', $('ticket-quest')], ['sign/review', $('quest-ticket')],
  ]);
  await four('01-member');
  await $('member-more').click();
  await drawnIn([['action/edit', $('edit-member')], ['action/delete', $('remove-member')]]);
  await shot('02-more');
  await page.keyboard.press('Escape');
  await page.locator('[data-testid="member-select"]').filter({ hasText: '霧荊' }).first().click();
  await drawnIn([['action/approve', $('clearance-allow').first()], ['action/deny', $('clearance-deny').first()]]);
  await shot('03-allow');
  await $('open-progress').click();
  await $('progress-tab-work').click();
  await page.locator('[data-testid="progress-page"][data-tab="work"][data-ready="true"]').waitFor({ timeout: 15_000 });
  await drawnIn([['action/add', $('work-add')], ['action/add', $('work-col-add').first()], ['sign/open', $('work-card').filter({ hasText: '牆上的火把' })]]);
  await four('04-board');
  passed(`the icons stand in their places, none past the edge of what holds it; ${rail.length} drawn stickers on the rail; no way into the play window, no state mark on a portrait`);

  // ---- 2. the desk card's big sign ---------------------------------------------------------------------------------------
  await $('open-desk').click();
  await page.locator('[data-testid="desk-panel"][data-view="desk"]').waitFor();
  await page.locator('[data-testid="desk-glass"][data-ready="true"]').waitFor({ timeout: 30_000 });
  await drawnIn([['action/back', $('desk-previous')], ['action/next', $('desk-next')]]);
  const kinds = {};
  const front = page.locator('[data-testid="desk-panel"] [data-spot="front"]');
  const papers = Number(await page.locator('[data-testid="desk-panel"] [data-spot]:not([data-note])').count());
  for (let at = 0; at < papers; at++) {
    await until(() => front.count(), (n) => n === 1, 'one paper in front');
    await sleep(1200);
    const seen = await front.evaluate((card) => {
      const head = card.querySelector(':scope > :is(.tray__who, .deskitem__head, .svc__head)');
      const sign = getComputedStyle(head, '::before');
      return { kind: card.dataset.kind, band: head.offsetHeight, wide: sign.width, high: sign.height, mask: sign.maskImage, colour: sign.backgroundColor, words: sign.content };
    });
    assert.deepEqual([seen.wide, seen.high], ['86px', '86px'], JSON.stringify(seen));
    assert.ok(seen.band >= 96 && /^url\(/.test(seen.mask), JSON.stringify(seen));
    if (!kinds[seen.kind]) {
      kinds[seen.kind] = seen.mask;
      await four(`05-desk-${seen.kind}`);
    }
    await $('desk-next').click();
    await sleep(600);
  }
  assert.ok(Object.keys(kinds).length >= 3 && kinds.permission, JSON.stringify(kinds));
  assert.equal(new Set(Object.values(kinds)).size, Object.keys(kinds).length, 'each kind its own sign');
  passed(`My Desk: the sign of each kind (${Object.keys(kinds).join(', ')}) is 86 px in a band of 96, at 1366 and 860`);

  // ---- 3. the job beside the name -----------------------------------------------------------------------------------------
  const jobs = { 'zh-TW': ['程式', '企劃', '技術美術', '常駐助理'], en: ['Engineer', 'Game Designer', 'Technical Artist', 'Resident Assistant'] };
  for (const language of ['zh-TW', 'en']) {
    await setting('language.interface', language);
    await until(() => page.evaluate(() => document.documentElement.lang), (now) => now.startsWith(language.slice(0, 2)), language);
    await size(1366, 768);
    if (await $('desk-close').count()) await $('desk-close').click();
    await $('open-crew').click();
    const wanted = jobs[language];
    await $('crew-fold').click();
    const strip = $('crew-strip-member');
    for (const [at, one] of team.entries()) {
      const face = page.locator(`[data-testid="crew-strip-member"][data-member="${one.id}"]`);
      await face.hover();
      const tip = face.locator('[data-testid="crew-strip-tip"]');
      await tip.waitFor();
      assert.match(await tip.innerText(), new RegExp(`${one.name}[\\s\\S]*${wanted[at]}`));
      const box = await tip.boundingBox(), its = await face.boundingBox(), tag = await tip.locator('[data-testid="job-tag"]').boundingBox();
      assert.ok(box.x >= its.x + its.width && box.x + box.width <= 1366 && box.y >= 0 && box.y + box.height <= 768, JSON.stringify(box));
      assert.ok(tag.x + tag.width <= box.x + box.width + 2, JSON.stringify({ tag, box }));
      assert.match(await face.getAttribute('aria-label'), new RegExp(`^${one.name}(，|, )${wanted[at]}`));
      if (at === 2) await shot(`06-strip-${language}`);
    }
    assert.equal(await strip.count(), 4);
    await $('crew-unfold').click();
    await $('show-office').click();
    await page.locator('.office-tag__job').nth(3).waitFor({ timeout: 40_000 });
    const lines = await page.locator('.office-board__member').evaluateAll((all) => all.map((one) => { const name = one.querySelector('.office-board__name'), job = one.querySelector('.office-board__job'); const board = one.closest('.office-board'), state = one.querySelector('.office-board__state'); return { words: name.textContent, whole: job.scrollWidth <= job.clientWidth + 1, clear: job.offsetLeft + job.offsetWidth <= state.offsetLeft + 1, inside: one.offsetTop + one.offsetHeight <= board.clientHeight }; }));
    assert.deepEqual(lines.map((one) => one.words).sort(), team.map((one, at) => one.name + wanted[at]).sort());
    assert.ok(lines.every((one) => one.whole && one.clear && one.inside), JSON.stringify(lines));
    assert.deepEqual((await page.locator('.office-tag__job').allTextContents()).sort(), [...wanted].sort());
    await sleep(1500);
    if (language === 'en') await shot('07-office-en');
    else await four('07-office');
    // The board from near: the wall turned to the eye is small, so its own drawing is shown large by pointing at it.
    const board = page.locator('.office-board').filter({ has: page.locator('.office-board__member') });
    await board.hover({ force: true });
    await sleep(900);
    await shot(`08-members-board-${language}`);
    await page.mouse.move(5, 5);
    await $('show-roster').click();
  }
  passed('the job stands with the name in the folded strip\'s tip, on the office\'s name tags and on its members board, whole, in Chinese and in English');
  console.log(`smoke-icons: ${count} checks passed. Pictures: ${shotsDir}`);
} catch (error) {
  exitCode = 1;
  console.error(error);
  await page?.screenshot({ path: path.join(shotsDir, 'zz-failure.png'), timeout: 5000 }).catch(() => {});
  console.error('FAILED');
} finally {
  await app.close().catch(() => {});
}
process.exit(exitCode);
