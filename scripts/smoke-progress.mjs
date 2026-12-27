// 進度 (the two acceptances): how far a project is and what to do next, in the real window. An empty project; a project
// with only a design doc, whose first step is the art style; three chapters of two quests, three taken in, one waiting,
// one sent back; a milestone; LUDYN closed and opened again with the same numbers. Every step and every stuck quest is
// pressed and lands where it is dealt with. 1366x768 and 860x540, a picture each.
//
//   node scripts/smoke-progress.mjs --shots <folder>
//   node scripts/smoke-progress.mjs --demo        stays open with the project for the user to try
//
// The CLIs are stand-ins; no member is started and no model is called. The project is a temporary folder.

import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import os from 'node:os';
import path from 'node:path';
import { parseArgs } from 'node:util';
import { makePicture } from '../tests/fixtures/picture.mjs';
import { electron } from './lib/electron.mjs';

const root = path.resolve(import.meta.dirname, '..');
const { values: options } = parseArgs({ options: { shots: { type: 'string' }, demo: { type: 'boolean' } } });
const shotsDir = path.resolve(root, options.shots ?? path.join(os.tmpdir(), 'ludyn-progress-screens'));
mkdirSync(shotsDir, { recursive: true });
rmSync(path.join(shotsDir, 'zz-failure.png'), { force: true });
const work = mkdtempSync(path.join(os.tmpdir(), 'ludyn-progress-'));
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
let step = 0;
const passed = (text) => console.log(`  ok ${String(++step).padStart(2)}  ${text}`);

const folder = path.join(work, '城堡遊戲');
mkdirSync(folder, { recursive: true });
const profile = path.join(work, 'profile');
mkdirSync(profile, { recursive: true });
const fakeCli = path.join(root, 'tests', 'fixtures', 'fake-cli.mjs');
const bin = path.join(work, 'bin');
mkdirSync(bin);
for (const persona of ['claude', 'codex', 'agy']) writeFileSync(path.join(bin, `${persona}.cmd`), ['@echo off', `set "FAKECLI_PERSONA=${persona}"`, `"${process.execPath}" "${fakeCli}" %*`, ''].join('\r\n'));
writeFileSync(path.join(profile, 'settings.jsonc'), JSON.stringify({ 'language.interface': 'zh-TW', 'cli.claudeCodePath': path.join(bin, 'claude.cmd'), 'cli.codexPath': path.join(bin, 'codex.cmd'), 'cli.antigravityPath': path.join(bin, 'agy.cmd') }, null, 2));

let app;
let page;
let access;
async function api(method, route, body) {
  const response = await fetch(access.baseUrl + route, { method, headers: { Authorization: `Bearer ${access.token}`, ...(body === undefined ? {} : { 'Content-Type': 'application/json' }) }, body: body === undefined ? undefined : JSON.stringify(body) });
  const text = await response.text();
  if (!response.ok) throw new Error(`${method} ${route} -> ${response.status} ${text}`);
  return text ? JSON.parse(text) : undefined;
}
const $ = (testId) => page.locator(`[data-testid="${testId}"]`);
const size = async (width, height) => {
  await app.evaluate(({ BrowserWindow }, [w, h]) => BrowserWindow.getAllWindows()[0].setContentSize(w, h), [width, height]);
  await sleep(500);
};
const shot = async (name) => {
  const user = os.userInfo().username;
  await page.evaluate((user) => {
    const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
    for (let node = walker.nextNode(); node; node = walker.nextNode()) if (node.nodeValue.includes(user)) node.nodeValue = node.nodeValue.split(user).join('<user>');
  }, user);
  await page.screenshot({ path: path.join(shotsDir, `${name}.png`) });
};
const live = () => page.locator('[data-testid="connection"][data-state="live"][data-ready="true"]').waitFor({ timeout: 20_000 });
const dismissNotice = async () => {
  if ((await $('notice').count()) > 0) await $('notice').locator('.button--quiet').click();
};
async function start() {
  const env = { ...process.env, LOCALAPPDATA: path.join(work, 'localappdata') };
  const names = Object.keys(env).filter((name) => name.toUpperCase() === 'PATH');
  const was = env[names[0]];
  for (const name of names) delete env[name];
  env.PATH = `${bin};${was}`;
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
/** The page, read again from core. */
async function open() {
  if ((await $('desk-close').count()) > 0) await $('desk-close').click();
  await $('open-crew').click();
  await $('open-progress').click();
  await page.locator('[data-testid="progress-page"][data-ready="true"]').waitFor({ timeout: 15_000 });
}
/** What the page says, as the user reads it. */
const said = () =>
  page.evaluate(() => {
    const summary = document.querySelector('[data-testid="progress-summary"]');
    const all = (id, read) => [...document.querySelectorAll(`[data-testid="${id}"]`)].map(read);
    return {
      counted: [summary?.dataset.accepted, summary?.dataset.total],
      chapters: all('progress-chapter', (one) => `${one.querySelector('.prog__chapname').textContent} ${one.dataset.done}/${one.dataset.total}`),
      stuck: all('stuck-quest', (one) => `${one.querySelector('b').textContent} ${one.dataset.standing}`),
      first: document.querySelector('[data-testid="next-first"]')?.dataset.rule ?? null,
      steps: all('next-step', (one) => one.dataset.rule),
      milestone: document.querySelector('[data-testid="next-milestone"] b')?.textContent ?? null,
    };
  });
/** Nothing cut or pushed sideways, button heights of the layout rules, one main button. */
async function tidy(name) {
  const found = await page.evaluate(() => {
    const box = document.querySelector('[role="dialog"]') ?? document.querySelector('[data-testid="progress-page"]');
    const buttons = [...box.querySelectorAll('.button')].filter((one) => one.getBoundingClientRect().height > 0);
    return { sideways: box.scrollWidth - box.clientWidth, heights: [...new Set(buttons.map((one) => Math.round(one.getBoundingClientRect().height)))], main: buttons.filter((one) => one.classList.contains('button--primary')).length, small: [...box.querySelectorAll('button')].filter((one) => one.getBoundingClientRect().height > 0 && one.getBoundingClientRect().height < 24).length };
  });
  assert.ok(found.sideways <= 1, `${name}: no sideways scroll ${JSON.stringify(found)}`);
  assert.ok(found.heights.every((height) => [44, 36, 28].includes(height)), `${name}: button heights ${JSON.stringify(found.heights)}`);
  assert.ok(found.main <= 1, `${name}: one main button`);
  assert.equal(found.small, 0, `${name}: nothing to press under 24 px`);
}

// Where a step lands, by what is there after the press.
const LANDS = { desk: '[data-testid="desk-panel"]', quests: '[data-testid="quest-log"]', doc: '[data-testid="planning-tab-doc"][aria-selected="true"]', art: '[data-testid="planning-tab-art"][aria-selected="true"]', store: '[data-testid="planning-tab-store"][aria-selected="true"]', invite: '[role="dialog"]', runSheet: '[data-testid="run-sheet-page"]', git: '[data-testid="git-page"]', shelf: '[data-testid="shelf"]' };
const landOf = (target) => LANDS[target.page === 'planning' ? target.tab : target.page];
const pressed = new Set();
/** Every step the list has now is pressed and lands; back on the page each time. */
async function pressAll(projectId) {
  const { items } = await api('GET', `/projects/${projectId}/next-steps`);
  for (const [index, item] of items.entries()) {
    await open();
    if (index === 0) await $('next-first-go').click();
    else {
      if ((await $('next-more').count()) > 0 && (await $('next-more').getAttribute('aria-expanded')) === 'false') await $('next-more').click();
      for (const many of await $('next-many').all()) if ((await many.getAttribute('aria-expanded')) === 'false' && (await many.getAttribute('data-rule')) === item.rule) await many.click();
      const same = items.slice(1, index).filter((one) => one.rule === item.rule).length;
      await page.locator(`[data-testid="next-step"][data-rule="${item.rule}"]`).nth(same).click();
    }
    await page.locator(landOf(item.target)).first().waitFor({ timeout: 10_000 });
    if (item.target.page === 'desk' && item.target.itemId) await page.waitForFunction((id) => document.activeElement?.dataset.item === id, item.target.itemId, { timeout: 5000 });
    if (item.target.page === 'invite') await page.keyboard.press('Escape');
    pressed.add(item.rule);
  }
  return items;
}

let exitCode = 0;
try {
  await start();

  // 1. An empty project: one card, one button, to the Drafting table.
  const projectId = (await api('POST', '/projects', { folderPath: folder })).id;
  await api('PATCH', `/projects/${projectId}`, { isOpen: true });
  await api('PATCH', '/workspace', { activeProjectId: projectId });
  await page.reload();
  await live();
  await dismissNotice();
  await open();
  await $('progress-bare').waitFor();
  await tidy('an empty project');
  await shot('01-empty-1366');
  await $('next-first-go').click();
  await page.locator(LANDS.doc).waitFor({ timeout: 10_000 });
  passed('an empty project: one card, 從企劃書開始, whose button opens the design doc');

  // The rail at 768 high: nothing cut, nothing to scroll, nothing folded.
  const rail = await page.evaluate(() => {
    const box = document.querySelector('[data-testid="rail"]');
    return { folded: box.dataset.folded, over: [box, ...box.querySelectorAll('.rail__part')].map((one) => one.scrollHeight - one.clientHeight), last: [...box.querySelectorAll('.rail__item')].at(-1).getBoundingClientRect().bottom, inner: innerHeight };
  });
  assert.ok(rail.inner === 768 && rail.folded === '0' && rail.over.every((one) => one <= 0) && rail.last <= rail.inner, JSON.stringify(rail));
  passed('the window 768 high: every item on the rail shown whole, nothing folded or scrolled');

  // 2. Only a design doc: the first step is the art style.
  const doc = await api('POST', `/projects/${projectId}/design-doc`, { inProject: true, title: '城堡', chapters: [{ title: '核心循環' }, { title: '操作與手感' }, { title: '關卡與內容' }, { title: '新手引導' }] });
  const chapters = doc.chapters.map((one) => one.chapterId);
  for (const { chapterId, file } of doc.chapters) {
    const text = readFileSync(path.join(folder, 'design-doc', file), 'utf8');
    await api('PUT', `/projects/${projectId}/design-doc/chapters/${chapterId}/text`, { text: `${text}\n第一段要做的事。\n\n第二段要做的事。\n` });
  }
  await api('PATCH', `/projects/${projectId}/design-doc/chapters/${chapters[3]}/flags`, { ready: true });
  await open();
  assert.equal((await said()).first, 'set_art_style');
  assert.match(await $('next-first').innerText(), /定美術風格/);
  await shot('02-doc-only-1366');
  await tidy('only a design doc');
  await pressAll(projectId);
  passed('only a design doc: the first step is 定美術風格, and every step lands where it is done');

  // 3. "This game does not need it", and back.
  await open();
  await $('next-first').locator('[data-testid="next-skip"]').click();
  await $('next-skipped').waitFor();
  assert.notEqual((await said()).first, 'set_art_style');
  await $('next-skipped').locator('button').click();
  await page.locator('[data-testid="next-first"][data-rule="set_art_style"]').waitFor();
  passed('這款不需要 puts the art style away; 放回來 brings it back first');

  // 4. Three chapters of two quests: three taken in, one sent back, one waiting, one being worked on.
  const member = (await api('POST', `/projects/${projectId}/members`, { roleId: 'engineer', cli: 'claude-code', name: '程式' })).id;
  const titles = ['揮劍扣體力', '撿到寶石會飛', '移動與跳躍', '落地的縮放', '第一關的地形', '三種敵人'];
  const quests = [];
  for (const [index, title] of titles.entries()) {
    const link = await api('POST', `/projects/${projectId}/design-links`, { chapterId: chapters[Math.floor(index / 2)], passage: index % 2 === 0 ? '第一段要做的事。' : '第二段要做的事。' });
    const quest = await api('POST', `/members/${member}/quests`, { title, text: title });
    await api('POST', `/design-links/${link.linkId}/attach`, { questId: quest.id });
    quests.push(quest.id);
  }
  const itemOf = async (questId) => (await api('GET', '/desk')).items.find((one) => one.questId === questId).id;
  for (const index of [0, 1, 2, 3, 4]) {
    const answer = await api('POST', `/members/${member}/tools/hand_over`, { quest_id: quests[index], to: 'boss', kind: 'done', note: '做好了', files: [makePicture(folder)] });
    assert.ok(answer.ok && answer.result.result !== 'refused', JSON.stringify(answer.result));
  }
  for (const index of [0, 1, 2]) await api('POST', `/desk/${await itemOf(quests[index])}/accept`, {});
  await api('POST', `/desk/${await itemOf(quests[3])}/send-back`, { text: '落地太慢，縮短到 0.1 秒', note: '落地太慢，縮短到 0.1 秒' });
  await open();
  const now = await said();
  assert.deepEqual(now.counted, ['3', '6']);
  assert.deepEqual(now.chapters, ['核心循環 2/2', '操作與手感 1/2', '關卡與內容 0/2', '新手引導 0/0']);
  assert.deepEqual(now.stuck, ['第一關的地形 waits_for_you', '落地的縮放 sent_back']);
  assert.equal(now.first, 'desk_item');
  await tidy('three of six');
  await shot('03-going-1366');
  passed('three of six taken in: 3／6, each chapter its own number, the waiting and the sent back ones listed as stuck');

  // 5. Every step and every stuck quest is pressed.
  await pressAll(projectId);
  for (const questId of [quests[4], quests[3]]) {
    await open();
    await page.locator(`[data-testid="stuck-quest"][data-quest="${questId}"]`).click();
    await page.locator(questId === quests[4] ? LANDS.desk : LANDS.quests).waitFor({ timeout: 10_000 });
  }
  await open();
  await page.locator('[data-testid="progress-chapter"] button.prog__chapname').first().click();
  await page.locator(LANDS.doc).waitFor({ timeout: 10_000 });
  passed(`every step and stuck quest pressed lands where it is dealt with (${[...pressed].join(', ')})`);

  // 6. The stamp card's legend: only the sent back ones, and everything again.
  await open();
  await page.locator('[data-testid="legend"][data-standing="sent_back"]').click();
  assert.deepEqual(await $('chapter-quest').evaluateAll((all) => all.map((one) => one.dataset.standing)), ['sent_back']);
  await page.locator('[data-testid="legend"][data-standing="sent_back"]').click();
  assert.equal(await $('progress-chapter').count(), 4);
  passed('a standing picked on the legend lists only its quests; pressed again, every chapter');

  // 7. A milestone: added, changed, deleted only after asking.
  await $('milestone-add').click();
  await $('milestone-dialog').waitFor();
  await tidy('the milestone dialog');
  assert.equal(await $('milestone-save').isDisabled(), true, 'nothing named or ticked yet');
  await $('milestone-name').fill('第一個可玩版本');
  for (const id of chapters) await page.locator(`[data-testid="milestone-pick"][data-id="${id}"] input`).check();
  await shot('04-milestone-dialog-1366');
  await $('milestone-save').click();
  await $('next-milestone').waitFor();
  assert.match(await $('next-milestone').innerText(), /第一個可玩版本[^]*還差 3 件；1 章還沒開差事/);
  await $('next-milestone').click();
  await $('milestone').waitFor();
  await tidy('the milestone list');
  await shot('05-milestone-1366');
  await $('milestone-edit').click();
  await page.locator(`[data-testid="milestone-pick"][data-id="${chapters[3]}"] input`).uncheck();
  await $('milestone-save').click();
  await page.waitForFunction(() => !document.querySelector('[data-testid="next-milestone"]').textContent.includes('章還沒開差事'));
  await $('milestone-remove').click();
  await $('milestone-remove-ask').waitFor();
  await page.keyboard.press('Escape');
  assert.equal(await $('milestone').count(), 1, 'Escape deletes nothing');
  passed('a milestone: named, its chapters ticked, what is left said beside the count; changed; deleting asks first');

  // 8. 860x540: one column, nothing sideways.
  const fresh = await said();
  await size(860, 540);
  await tidy('860 wide');
  await shot('06-going-860');
  await size(1366, 768);
  passed('860x540: one column, no sideways scroll');

  // 9. Closed and opened again: the same numbers.
  await app.close();
  await start();
  await open();
  assert.deepEqual(await said(), fresh);
  await shot('07-reopened-1366');
  passed('LUDYN closed and opened again: every number, chapter, stuck quest, step and the milestone the same');

  // 10. The last part of the round: everything taken in, files not committed, nothing tried yet.
  const answer = await api('POST', `/members/${member}/tools/hand_over`, { quest_id: quests[3], to: 'boss', kind: 'done', note: '縮短了', files: [makePicture(folder)] });
  assert.ok(answer.ok && answer.result.result !== 'refused');
  await api('POST', `/members/${member}/tools/hand_over`, { quest_id: quests[5], to: 'boss', kind: 'done', note: '好了', files: [makePicture(folder)] });
  for (const index of [3, 4, 5]) await api('POST', `/desk/${await itemOf(quests[index])}/accept`, {});
  assert.equal(spawnSync('git', ['init', '-q', '-b', 'main'], { cwd: folder }).status, 0);
  await open();
  await page.locator('[data-testid="progress-summary"][data-accepted="6"]').waitFor();
  await shot('08-all-taken-in-1366');
  await pressAll(projectId);
  assert.ok(['build_game', 'commit_work', 'store_items', 'keep_lessons'].every((rule) => pressed.has(rule)), [...pressed].join(', '));
  assert.ok(!pressed.has('try_the_game'), 'the play window is put away');
  passed('everything taken in: the stuck box is empty; 建置, commit, 上架 and 書架 are listed and land');

  // The build: marked on the run sheet by the user, run there; once it finished well the step is gone.
  await $('open-run-sheet').click();
  await $('run-sheet-add').click();
  await $('run-sheet-name').fill('打包');
  await $('run-sheet-command').fill('exit /b 3');
  await $('run-sheet-build').check();
  await shot('09-build-dialog-1366');
  await $('run-sheet-save').click();
  await $('run-sheet-is-build').waitFor();
  const build = (await api('GET', `/projects/${projectId}/run-sheet`)).items[0].id;
  const ended = async (state) => {
    await api('POST', `/run-sheet/${build}/run`);
    await page.locator(`[data-testid="run-sheet-item"][data-state="${state}"]`).waitFor({ timeout: 15_000 });
  };
  // The step may be under 還有 N 項.
  const unfold = async () => {
    if ((await $('next-more').count()) > 0 && (await $('next-more').getAttribute('aria-expanded')) === 'false') await $('next-more').click();
  };
  await ended('failed');
  await open();
  await unfold();
  await page.locator('[data-rule="build_game"]', { hasText: '打包' }).waitFor();
  await page.locator('[data-rule="build_game"]').getByText(/結束代碼 3/).waitFor();
  await api('PATCH', `/run-sheet/${build}`, { command: 'echo ok' });
  await $('open-run-sheet').click();
  await ended('exited');
  await open();
  await unfold();
  assert.equal(await page.locator('[data-rule="build_game"]').count(), 0);
  passed('the build command marked on the run sheet: a failed run keeps the step with its exit code, a good one ends it');

  // One chapter that needs no quest: put away by itself, and brought back; then a quest from it the user drops.
  // 新手引導 is ready without a quest too: back to a draft, so that the only chapter asked about is the new one.
  await api('PATCH', `/projects/${projectId}/design-doc/chapters/${chapters[3]}/flags`, { ready: false });
  await api('POST', `/projects/${projectId}/design-doc/chapters`, { title: '一句話賣點' });
  const pitch = (await api('GET', `/projects/${projectId}/design-doc`)).chapters.find((one) => one.title === '一句話賣點');
  const pitchUrl = `/projects/${projectId}/design-doc/chapters/${pitch.chapterId}`;
  await api('PUT', `${pitchUrl}/text`, { text: `${readFileSync(path.join(folder, 'design-doc', pitch.file), 'utf8')}\n一座會長大的城堡。\n` });
  await api('PATCH', `${pitchUrl}/flags`, { ready: true });
  await open();
  await unfold();
  const skipChapter = page.locator('[data-testid="next-skip"][data-rule="chapter_without_quest"]');
  await skipChapter.click();
  const away = page.locator(`[data-testid="next-skipped"] [data-chapter="${pitch.chapterId}"]`);
  await away.waitFor();
  assert.equal(await skipChapter.count(), 0);
  await tidy('a chapter put away');
  await shot('12-chapter-put-away-1366');
  await away.locator('button').click();
  await skipChapter.waitFor({ state: 'attached' });
  const link = await api('POST', `/projects/${projectId}/design-links`, { chapterId: pitch.chapterId, passage: '一座會長大的城堡。' });
  const unwanted = (await api('POST', `/members/${member}/quests`, { title: '片頭動畫', text: '片頭動畫' })).id;
  await api('POST', `/design-links/${link.linkId}/attach`, { questId: unwanted });
  await $('open-quests').click();
  const unwantedRow = page.locator(`[data-testid="quest-row"][data-quest="${unwanted}"]`);
  await unwantedRow.locator('[data-testid="quest-actions"]').click();
  await $('quest-drop').click();
  await $('quest-drop-reason').fill('第一版先不做');
  await shot('13-drop-ask-1366');
  await page.keyboard.press('Escape');
  await $('quest-drop-dialog').waitFor({ state: 'detached' });
  assert.equal((await api('GET', `/quests/${unwanted}`)).droppedAt, null, 'Escape drops nothing');
  await unwantedRow.locator('[data-testid="quest-actions"]').click();
  await $('quest-drop').click();
  await $('quest-drop-reason').fill('第一版先不做');
  await $('quest-drop-yes').click();
  await page.locator(`[data-group="dropped"] [data-quest="${unwanted}"] [data-kind="dropped"]`).waitFor();
  await unwantedRow.locator('[data-testid="quest-open"]').click();
  await page.locator('[data-testid="stamp"][data-kind="dropped"]').getByText('第一版先不做').waitFor();
  await shot('14-dropped-in-the-log-1366');
  await open();
  await page.locator('[data-testid="progress-summary"][data-accepted="6"][data-total="6"]').waitFor();
  await page.locator('[data-testid="progress-chapter"]', { hasText: '一句話賣點' }).getByText(/不做了 1 件/).waitFor();
  assert.equal(await page.locator('[data-rule="chapter_without_quest"]').count(), 0);
  await shot('15-dropped-in-progress-1366');
  passed('a chapter that needs no quest put away and brought back; a quest dropped: its own group in the log, not in the count, and its chapter says so');

  // 11. English.
  await api('PATCH', '/settings?scope=global', { values: { 'language.interface': 'en' } });
  await sleep(500);
  await open();
  await tidy('English');
  await shot('10-english-1366');
  await size(860, 540);
  await tidy('English, 860 wide');
  await shot('11-english-860');
  assert.equal(/[一-鿿]/.test(await $('progress-next').locator('h2').innerText()), false);
  passed('English: no sideways scroll at 1366 and 860');

  if (options.demo) {
    await api('PATCH', '/settings?scope=global', { values: { 'language.interface': 'zh-TW' } });
    await size(1366, 768);
    await open();
    console.log(`The project stays open to try (${folder}); close the window to end.`);
    await page.waitForEvent('close', { timeout: 0 });
  }
} catch (error) {
  exitCode = 1;
  console.error(error);
  try {
    await shot('zz-failure');
  } catch {
    // no window
  }
} finally {
  await app?.close().catch(() => {});
}
console.log(exitCode === 0 ? `progress: ${step} steps ok; pictures in ${shotsDir}` : 'progress: FAILED');
process.exit(exitCode);
