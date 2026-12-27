// Portraits that lean out of their frame, and opening the quest in hand (handover priorities 11, 12). The timeline is
// checked in smoke-worksheet.mjs. Stand-in CLIs only.

import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync } from 'node:fs';
import { createRequire } from 'node:module';
import os from 'node:os';
import path from 'node:path';
import { parseArgs } from 'node:util';
import { pngBytes } from '../tests/fixtures/picture.mjs';
import { electron } from './lib/electron.mjs';
import { standInClis } from './lib/stand-ins.mjs';
import { pressDesk, toProject } from './lib/new-look.mjs';

const root = path.resolve(import.meta.dirname, '..');
const { values: options } = parseArgs({ options: { shots: { type: 'string' } } });
const work = mkdtempSync(path.join(os.tmpdir(), 'ludyn-crew-feel-'));
const shotsDir = path.resolve(root, options.shots ?? path.join(work, 'shots'));
const profile = path.join(work, 'profile');
const game = path.join(work, 'game');
for (const folder of [shotsDir, profile, game, path.join(work, 'local')]) mkdirSync(folder, { recursive: true });
standInClis(work, profile);
const env = { ...process.env, LOCALAPPDATA: path.join(work, 'local') };
delete env.ELECTRON_RENDERER_URL;
let step = 0;
const passed = (text) => console.log(`  ok ${String(++step).padStart(2)}  ${text}`);
let exitCode = 0;
let app;
let win;
let api;
const $ = (id) => win.locator(`[data-testid="${id}"]`);
const shot = (name) => win.screenshot({ path: path.join(shotsDir, `${name}.png`) });
const until = async (read, what, ms) => {
  const end = Date.now() + ms;
  for (;;) {
    const got = await read();
    if (got) return got;
    if (Date.now() > end) throw new Error(`timed out: ${what}`);
    await new Promise((resolve) => setTimeout(resolve, 200));
  }
};
const live = () => win.locator('[data-testid="connection"][data-state="live"][data-ready="true"]').waitFor({ timeout: 30_000 });
async function launch() {
  app = await electron.launch({ executablePath: createRequire(import.meta.url)('electron'), args: [root, `--profile=${profile}`], env, timeout: 60_000 });
  win = await app.firstWindow({ timeout: 30_000 });
  await live();
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setContentSize(1366, 768));
  const access = await win.evaluate(() => window.ludynShell.getApiAccess());
  api = async (method, route, body) => {
    const response = await fetch(access.baseUrl + route, { method, headers: { Authorization: `Bearer ${access.token}`, 'Content-Type': 'application/json' }, body: body === undefined ? undefined : JSON.stringify(body) });
    const text = await response.text();
    if (!response.ok) throw new Error(`${method} ${route} -> ${response.status} ${text}`);
    return text ? JSON.parse(text) : null;
  };
}
try {
  await launch();
  await api('PATCH', '/settings?scope=global', { values: { 'language.interface': 'zh-TW' } });
  const project = await api('POST', '/projects', { folderPath: game });
  await api('PATCH', `/projects/${project.id}`, { name: '星塵小鎮', isOpen: true });
  const members = [];
  // The seven default heads are cut out (assets/heads, 2026-12-13): all lean out. A picture with a background of its own (an
  // opaque picture the user put in, here a custom role's) stays in its frame.
  const boxed = await api('POST', '/roles', { title: '音效', avatar: `data:image/png;base64,${pngBytes(64, 64).toString('base64')}` });
  for (const [roleId, name] of [['engineer', '程式'], ['artist', '美術'], [boxed.id, '音效'], ['tester', '測試']]) members.push(await api('POST', `/projects/${project.id}/members`, { roleId, cli: 'claude-code', name, start: true }));
  const quest = await api('POST', `/members/${members[0].id}/quests`, { title: '存檔不要寫到一半就壞掉', text: '先寫暫存檔' });
  await win.reload();
  await live();
  await toProject(win);
  await $('member-hair').first().waitFor();

  for (const [width, height] of [[1366, 768], [1366, 1000], [1000, 640]]) {
    await app.evaluate(({ BrowserWindow }, size) => BrowserWindow.getAllWindows()[0].setContentSize(...size), [width, height]);
    await win.waitForTimeout(700);
    const seen = await win.locator('[data-testid="lineup"] .member:has(.member__face)').evaluateAll((list) =>
      list.map((card) => {
        const box = (el) => el && el.getBoundingClientRect();
        const hair = box(card.querySelector('.member__hair'));
        return { name: card.querySelector('[data-testid="member-name-label"]').textContent.trim(), hair: hair && { top: hair.top, right: hair.right }, face: box(card.querySelector('.pose')).top, words: box(card.querySelector('.member__text')).left, column: box(card.closest('.lineup__list')).top, before: box(card.previousElementSibling?.querySelector?.('.member__text'))?.bottom ?? 0 };
      }),
    );
    if (seen.length === 0) throw new Error('no cards at ' + width);
    for (const one of seen) {
      // 音效's picture has a background of its own: it stays in the frame.
      assert.equal(one.hair !== null, one.name !== '音效', JSON.stringify(one));
      if (!one.hair) continue;
      assert.ok(one.hair.top < one.face - 8, 'leans out of the top: ' + JSON.stringify(one));
      assert.ok(one.hair.right <= one.words + 4, 'covers no words: ' + JSON.stringify(one));
      assert.ok(one.hair.top >= one.before - 2, 'clear of the words of the card above: ' + JSON.stringify(one));
    }
    assert.ok(seen[0].hair.top >= seen[0].column, 'not cut by the column: ' + JSON.stringify(seen[0]));
    await shot(`faces-${width}x${height}`);
    passed(`${width}×${height}: hair leans out of the frame, is not cut, covers no words; a picture with a background stays in`);
  }
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setContentSize(1366, 768));
  await win.locator(`[data-testid="lineup"] [data-testid="member-select"]`).first().click();
  await $('open-in-hand').first().click();
  await win.locator('[data-testid="quest-row"][data-open="true"]').waitFor();
  assert.equal(await win.locator('[data-testid="quest-row"][data-open="true"]').getAttribute('data-quest'), quest.id);
  passed('the quest in hand opens when its title is clicked');

  // The terminal lifted: the worksheet is a strip of 48px.
  await toProject(win);
  await $('rail-crew').click().catch(() => undefined);
  await win.locator('[data-testid="lineup"] [data-testid="member-select"]').first().click();
  await $('terminal-drawer-toggle').first().click();
  // Every notice put away first: the floor is 19 lines at 1366×768.
  for (let n = 0; n < 5 && (await win.getByRole('button', { name: '知道了' }).count()) > 0; n++) {
    await win.getByRole('button', { name: '知道了' }).first().click();
    await win.waitForTimeout(300);
  }
  for (const [width, height, rows] of [[860, 540, 7], [1366, 768, 19]]) {
    await app.evaluate(({ BrowserWindow }, size) => BrowserWindow.getAllWindows()[0].setContentSize(...size), [width, height]);
    await win.waitForTimeout(900);
    const lifted = await win.evaluate(() => ({ sheet: document.querySelector('.pane .sheet').getBoundingClientRect().height, rows: document.querySelectorAll('.xterm-rows > div').length }));
    console.log(`      lifted at ${width}×${height}: ${JSON.stringify(lifted)}`);
    assert.ok(lifted.sheet === 48 && lifted.rows >= rows, JSON.stringify(lifted));
    await shot(`lifted-${width}`);
  }
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setContentSize(1366, 768));
  await $('terminal-drawer-toggle').first().click();
  passed('the terminal lifted takes all but a strip of 48px of the worksheet');
  // Sent back and then accepted (priority 10): asked once whether to write it up.
  await api('POST', '/quests/' + quest.id + '/picture-waiver', { reason: 'smoke' });
  for (const then of ['send-back', 'accept']) {
    await api('POST', '/members/' + members[0].id + '/tools/hand_over', { quest_id: quest.id, kind: 'done', note: '好了' });
    const item = await until(async () => (await api('GET', '/desk')).items.find((one) => one.questId === quest.id), 'on the desk', 5000);
    await api('POST', '/desk/' + item.id + '/' + then, then === 'accept' ? {} : { text: '再做一次' });
  }
  await pressDesk(win);
  await $('write-up-slip').waitFor();
  assert.match(await $('write-up-slip').innerText(), /「存檔不要寫到一半就壞掉」退回 1 次後收下了。要請程式把做法寫成一張技能卡的草稿嗎？/);
  await shot('write-up-slip');
  await $('write-up-not').click();
  await $('write-up-slip').waitFor({ state: 'detached' });
  passed('a quest sent back and then accepted: asked once whether its member should write a skill card');
} catch (error) {
  exitCode = 1;
  console.error(error);
  await shot('zz-failure').catch(() => undefined);
} finally {
  await app?.close().catch(() => undefined);
}
console.log(exitCode === 0 ? `\n${step} checks passed. Pictures: ${shotsDir}` : `\n${step} checks passed before the failure (${shotsDir}).\nFAILED`);
process.exit(exitCode);
