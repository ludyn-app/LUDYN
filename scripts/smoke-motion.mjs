// The look's states and motion:
//   - three members, one each working, needing you and done: each shows its stamp (這輪在做／需要你／這輪完成),
//     only "needs you" has the vermilion dot, and the one who needs you gives one small shake;
//   - a stamp lands (scale and turn) when a state changes, with a small thud of the screen;
//   - with the system's reduced motion, and with the "蓋章與彈跳" setting off: no scaling, springing or
//     shaking; the stamp only fades in, buttons do not spring.
// Pictures of the lineup and the lobby at 1024, 1366 and 1920 pixels wide.
//
//   node scripts/smoke-motion.mjs                                        the compiled app in dist/
//   node scripts/smoke-motion.mjs --shots <folder>
//
// CLIs are stand-ins only (paths set in the profile, first on PATH).

import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import os from 'node:os';
import path from 'node:path';
import { parseArgs } from 'node:util';
import { electron } from './lib/electron.mjs';
import { backToFirstScreen } from './lib/first-screen.mjs';
import { ALLOWED_ENGLISH, pageTextForLanguageCheck } from './english-allowlist.mjs';
import { toProject, toProjects } from './lib/new-look.mjs';
import { enterIn } from './lib/terminal-keys.mjs';

const root = path.resolve(import.meta.dirname, '..');
const { values: options } = parseArgs({ options: { exe: { type: 'string' }, shots: { type: 'string' } } });
const shotsDir = path.resolve(root, options.shots ?? path.join(os.tmpdir(), 'ludyn-motion-shots'));
mkdirSync(shotsDir, { recursive: true });
rmSync(path.join(shotsDir, 'failure.png'), { force: true });
const workDir = mkdtempSync(path.join(os.tmpdir(), 'ludyn-motion-smoke-'));
const profile = path.join(workDir, 'profile');
const projectDir = path.join(workDir, '城堡遊戲');
mkdirSync(projectDir, { recursive: true });
mkdirSync(profile, { recursive: true });
const fakeCli = path.join(root, 'tests', 'fixtures', 'fake-cli.mjs');
const bin = path.join(workDir, 'bin');
mkdirSync(bin);
for (const name of ['claude', 'codex']) {
  writeFileSync(path.join(bin, `${name}.cmd`), ['@echo off', `set "FAKECLI_PERSONA=${name}"`, `"${process.execPath}" "${fakeCli}" %*`, ''].join('\r\n'));
}
writeFileSync(path.join(profile, 'settings.jsonc'), JSON.stringify({ 'cli.claudeCodePath': path.join(bin, 'claude.cmd'), 'cli.codexPath': path.join(bin, 'codex.cmd') }, null, 2));
const env = { ...process.env };
for (const name of Object.keys(env)) if (name.toUpperCase() === 'PATH') env.PATH = `${bin};${env[name]}`;
for (const name of Object.keys(env)) if (name.toUpperCase() === 'PATH' && name !== 'PATH') delete env[name];
env.LOCALAPPDATA = path.join(workDir, 'localappdata');
mkdirSync(env.LOCALAPPDATA, { recursive: true });
delete env.ELECTRON_RENDERER_URL;
const executablePath = options.exe ? path.resolve(root, options.exe) : createRequire(import.meta.url)('electron');
const args = [...(options.exe ? [] : [root]), `--profile=${profile}`];

let app;
let page;
let access;

// Judged, not only photographed: on the lineup and in the lobby, a stamp does not cover the member's name, the name is
// not squeezed away, the stamp is inside its card, and nothing scrolls sideways.
const judgeStamps = (where) =>
  page.evaluate((where) => {
    const [area, card, nameOf] = where === 'lobby' ? ['[data-testid="lobby-crew"]', '[data-testid="lobby-member"]', '.crewcard__name'] : ['[data-testid="lineup"]', '[data-testid="member"]', '.member__name'];
    const root = document.querySelector(area);
    if (!root) return { missing: area };
    const boxes = [root, ...root.querySelectorAll('*')].filter((box) => box === box.closest('aside') || ['auto', 'scroll'].includes(getComputedStyle(box).overflowX));
    const cards = [...root.querySelectorAll(card)];
    const wordsOf = (element) => {
      const range = document.createRange();
      range.selectNodeContents(element);
      return range.getBoundingClientRect();
    };
    const overlap = (a, b) => a.left < b.right - 1 && b.left < a.right - 1 && a.top < b.bottom - 1 && b.top < a.bottom - 1;
    let covered = 0, tiny = 0, outside = 0, stamps = 0;
    for (const one of cards) {
      const stamp = [...one.querySelectorAll('.stamp')].find((each) => each.getClientRects().length > 0);
      const label = one.querySelector(nameOf);
      if (!stamp || !label) continue;
      stamps++;
      const stampBox = stamp.getBoundingClientRect();
      const words = wordsOf(label);
      if (overlap(stampBox, words)) covered++;
      // The name's box is narrower than its whole words and than 40px (about two to three characters): squeezed away.
      if (label.getBoundingClientRect().width < Math.min(words.width, 40) - 1) tiny++;
      const cardBox = one.getBoundingClientRect();
      // A slanted stamp may stick out a little; more than 12 px past the card is cut off or lost.
      if (stampBox.left < cardBox.left - 12 || stampBox.right > cardBox.right + 12 || stampBox.top < cardBox.top - 12 || stampBox.bottom > cardBox.bottom + 12) outside++;
    }
    return { cards: cards.length, stamps, sideways: Math.max(0, ...boxes.map((box) => box.scrollWidth - box.clientWidth)), covered, tiny, outside };
  }, where);
const stampsFit = (result) => result.stamps > 0 && result.sideways <= 1 && result.covered === 0 && result.tiny === 0 && result.outside === 0;
let step = 0;
const passed = (what) => console.log(`  ok ${++step} - ${what}`);
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const $ = (testId) => page.locator(`[data-testid="${testId}"]`);
async function until(read, accept, what, timeoutMs = 10_000) {
  const deadline = Date.now() + timeoutMs;
  let last;
  do {
    last = await read();
    if (accept(last)) return last;
    await sleep(100);
  } while (Date.now() < deadline);
  throw new Error(`Timed out waiting for ${what}. Last: ${JSON.stringify(last)}`);
}
async function api(method, route, body) {
  const response = await fetch(access.baseUrl + route, {
    method,
    headers: { Authorization: `Bearer ${access.token}`, ...(body === undefined ? {} : { 'Content-Type': 'application/json' }) },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const text = await response.text();
  if (!response.ok) throw new Error(`${method} ${route} -> ${response.status} ${text}`);
  return text ? JSON.parse(text) : undefined;
}
const row = (name) => page.locator('[data-testid="group"][data-front="true"] [data-testid="member"]', { hasText: name });
const terminalText = () =>
  page.evaluate(() => {
    const terminal = document.querySelector('[data-testid="terminal"]')?.terminal;
    if (!terminal) return '';
    const buffer = terminal.buffer.active;
    const lines = [];
    for (let index = 0; index < buffer.length; index++) lines.push(buffer.getLine(index).translateToString(true));
    return lines.join('\n');
  });
async function select(name) {
  await row(name).locator('[data-testid="member-select"]').click();
  const id = await row(name).getAttribute('data-member');
  await until(() => page.evaluate(() => document.activeElement?.closest('[data-testid="pane"]')?.getAttribute('data-member') ?? null), (focused) => focused === id, `${name}'s pane`);
  await until(terminalText, (text) => text.includes('READY'), `${name}'s CLI to be ready`, 20_000);
}
async function type(text) {
  await enterIn(page, page.locator('[data-testid="pane"][data-focused="true"]'), text);
}
const situation = (name) => row(name).getAttribute('data-situation');
const becomes = (name, wanted) => until(() => situation(name), (now) => now === wanted, `${name} to be ${wanted}`);

/** Listens in the page for stamps landing and the screen's thud, from now on. */
const listen = () =>
  page.evaluate(() => {
    window.__motion = { stamps: [], thuds: 0 };
    window.__motionObserver?.disconnect();
    const observer = new MutationObserver((records) => {
      for (const record of records) {
        const target = record.target;
        if (record.attributeName === 'data-thud' && target === document.documentElement && target.dataset.thud === 'on') window.__motion.thuds++;
        const stamps = [];
        if (record.type === 'attributes' && target instanceof Element && target.classList.contains('stamp--fresh')) stamps.push(target);
        for (const node of record.addedNodes ?? []) if (node instanceof Element) stamps.push(...node.querySelectorAll?.('.stamp--fresh') ?? [], ...(node.classList?.contains('stamp--fresh') ? [node] : []));
        for (const stamp of stamps) {
          const style = getComputedStyle(stamp);
          window.__motion.stamps.push({ cls: stamp.className, animation: style.animationName });
        }
      }
    });
    observer.observe(document.documentElement, { attributes: true, subtree: true, childList: true, attributeFilter: ['class', 'data-thud'] });
    window.__motionObserver = observer;
  });
const heard = () => page.evaluate(() => window.__motion);
/** What the motion of the lineup is now: the asker's animation, a button's transition. */
const lineupMotion = () =>
  page.evaluate(() => {
    const asker = document.querySelector('[data-testid="group"][data-front="true"] [data-testid="member"][data-situation="asking"]');
    const button = document.querySelector('.button');
    return {
      askerAnimation: asker ? getComputedStyle(asker).animationName : null,
      buttonTransition: button ? getComputedStyle(button).transitionDuration : null,
    };
  });

let exitCode = 0;
try {
  app = await electron.launch({ executablePath, args, env });
  page = await app.firstWindow();
  await page.locator('[data-testid="connection"][data-state="live"][data-ready="true"]').waitFor({ timeout: 20_000 });
  access = await page.evaluate(() => window.ludynShell.getApiAccess());
  await app.evaluate(({ dialog }, chosen) => {
    dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [chosen] });
  }, projectDir);
  await $('add-project').click();
  await backToFirstScreen(page); // LUDYN seats a first member by itself: removed openly
// (scripts/lib/first-screen.mjs)
  const project = (await api('GET', '/projects')).items[0];
  for (const [roleId, name] of [['engineer', '程式'], ['designer', '企劃'], ['tester', '測試']]) await api('POST', `/projects/${project.id}/members`, { roleId, cli: 'claude-code', name, start: true });
  await row('測試').waitFor();
  const tester = (await api('GET', `/projects/${project.id}/members`)).items.find((member) => member.name === '測試');
  await api('POST', `/members/${tester.id}/quests`, { title: '存檔讀取的回歸測試', text: '三個存檔欄位都要試' });
  assert.equal(await page.evaluate(() => document.documentElement.dataset.motion), 'on');
  passed('motion is on by default (html[data-motion="on"])');

  // ---- three states; a stamp lands on each change --------------------------------------------------
  await select('測試');
  await type('start');
  await becomes('測試', 'working');
  await listen();
  await type('finish');
  await becomes('測試', 'finished');
  // The reward for a finished round is the head's "這輪完成！" banner: it comes in with its motion and goes again.
  const banner = page.locator('[data-testid="turn-done-banner"]');
  await banner.waitFor({ timeout: 5000 });
  const bannerMotion = await banner.evaluate((element) => ({ animation: getComputedStyle(element).animationName, words: element.textContent.trim() }));
  assert.equal(bannerMotion.animation, 'turndone', JSON.stringify(bannerMotion));
  assert.equal(bannerMotion.words, '這輪完成！');
  let motion = await heard();
  assert.ok(motion.thuds > 0, 'the screen thuds as the round is done');
  await banner.waitFor({ state: 'detached', timeout: 4000 });
  passed('a finished round: "這輪完成！" comes in on the head (turndone) with a thud of the screen, and goes again by itself');

  await select('程式');
  await type('start');
  await becomes('程式', 'working');
  await select('企劃');
  await type('start');
  await listen();
  await type('ask');
  await becomes('企劃', 'asking');
  await row('企劃').locator('.stamp--needs-you').waitFor();
  motion = await lineupMotion();
  assert.equal(motion.askerAnimation, 'member-shake');
  passed('the member who needs you gives one small shake (member-shake)');

  // The card shows only the needs-you stamp: working and done are said by the line under the name (and done by the
  // head's banner above). Only stamps really shown are counted.
  const stamps = await page.evaluate(() =>
    [...document.querySelectorAll('[data-testid="group"][data-front="true"] [data-testid="member"]')].map((member) => {
      const stamp = [...member.querySelectorAll('.stamp')].find((one) => one.getClientRects().length > 0) ?? null;
      return { situation: member.dataset.situation, stamp: stamp?.className.match(/stamp--(working|needs-you|done)/)?.[1] ?? null, words: stamp?.textContent.trim() ?? null, dot: !!stamp?.querySelector('.stamp__dot'), sentence: member.querySelector('[data-testid="member-sentence"]')?.textContent.trim() ?? '' };
    }),
  );
  const by = Object.fromEntries(stamps.map((s) => [s.situation, s]));
  assert.equal(by.asking?.stamp, 'needs-you');
  assert.match(by.asking.words, /需要你/);
  assert.equal(by.asking.dot, true);
  assert.equal(by.working?.stamp, null, 'no stamp shown on a working card');
  assert.equal(by.finished?.stamp, null, 'no stamp shown on a finished card');
  assert.ok(by.working.sentence !== '' && by.finished.sentence !== '', JSON.stringify(stamps));
  passed(`the card shows only 需要你 (with the red dot); working and done are the line under the name (${by.working.sentence}; ${by.finished.sentence})`);

  // A member's stamp is about this turn, a quest's about the quest: no shared words.
  await $('open-quests').click();
  // Since the ticket look (2026-12-19) a quest under way has no stamp on it, only results do: its state is the row's own,
  // and the ticket uses none of the member stamps' words.
  const ticket = page.locator('[data-testid="quest-row"][data-stamp="working"]').first();
  await ticket.waitFor();
  assert.equal(await ticket.locator('[data-testid="quest-stamp"]').count(), 0);
  const questWords = (await ticket.innerText()).trim();
  assert.ok(!stamps.some((s) => s.words && questWords.includes(s.words)), JSON.stringify({ questWords, stamps }));
  await page.screenshot({ path: path.join(shotsDir, '1366-member-and-quest-stamps.png') });
  await toProject(page);
  await row('測試').waitFor();
  passed('the quest of a member whose turn is done is still under way, with none of the words the member stamps use');

  // Pictures: the lineup and the lobby at the three widths, the shake caught mid-way at 1366.
  const judged = [];
  const judgeAt = async (width, language) => {
    await app.evaluate(({ BrowserWindow }, size) => BrowserWindow.getAllWindows()[0].setContentSize(size.width, size.height), { width, height: 900 });
    await page.waitForTimeout(400);
    const lineup = await judgeStamps('lineup');
    await page.screenshot({ path: path.join(shotsDir, `${width}-lineup-stamps${language === 'en' ? '-en' : ''}.png`) });
    await toProjects(page);
    await $('lobby-crew').waitFor();
    await page.waitForTimeout(300);
    const lobby = await judgeStamps('lobby');
    await page.screenshot({ path: path.join(shotsDir, `${width}-lobby-stamps${language === 'en' ? '-en' : ''}.png`) });
    await toProject(page);
    await page.locator('[data-testid="group"][data-front="true"] [data-testid="member"]').first().waitFor();
    judged.push(`${language} ${width}: lineup ${JSON.stringify(lineup)}, lobby ${JSON.stringify(lobby)}`);
    assert.ok(stampsFit(lineup), `${language} ${width} lineup: ${JSON.stringify(lineup)}`);
    assert.ok(stampsFit(lobby), `${language} ${width} lobby: ${JSON.stringify(lobby)}`);
  };
  for (const width of [1024, 1366, 1920]) await judgeAt(width, 'zh-TW');
  const asker = row('企劃');
  await page.evaluate(() => {
    const member = document.querySelector('[data-testid="member"][data-situation="asking"]');
    member.style.animation = 'none';
    void member.offsetWidth;
    member.style.animation = '';
  });
  await page.waitForTimeout(110);
  await asker.screenshot({ path: path.join(shotsDir, '1366-needs-you-shake.png') });
  passed(`zh-TW at 1024, 1366 and 1920, judged on the lineup and in the lobby: no stamp covers a name, no name squeezed away, every stamp inside its card, nothing scrolls sideways (${judged.join('; ')})`);

  // ---- the system asks for reduced motion -----------------------------------------------------------
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await page.waitForTimeout(100);
  motion = await lineupMotion();
  assert.equal(motion.askerAnimation, 'none');
  assert.match(motion.buttonTransition, /^0s/);
  await select('測試');
  await listen();
  await type('start');
  await becomes('測試', 'working');
  await type('finish');
  await becomes('測試', 'finished');
  // The round-done banner still says so, without moving; the screen does not thud.
  await banner.waitFor({ timeout: 5000 });
  assert.equal(await banner.evaluate((element) => getComputedStyle(element).animationName), 'none');
  motion = await heard();
  assert.equal(motion.thuds, 0);
  passed('reduced motion: no shake, buttons do not spring, "這輪完成！" shows without moving and the screen does not thud');
  await page.emulateMedia({ reducedMotion: 'no-preference' });

  // ---- the "蓋章與彈跳" setting off ------------------------------------------------------------------
  await api('PATCH', '/settings?scope=global', { values: { 'appearance.motion': false } });
  await until(() => page.evaluate(() => document.documentElement.dataset.motion), (value) => value === 'off', 'html[data-motion="off"]');
  motion = await lineupMotion();
  assert.equal(motion.askerAnimation, 'none');
  assert.match(motion.buttonTransition, /^0s/);
  await listen();
  await type('start');
  await becomes('測試', 'working');
  await type('finish');
  await becomes('測試', 'finished');
  await banner.waitFor({ timeout: 5000 });
  assert.equal(await banner.evaluate((element) => getComputedStyle(element).animationName), 'none');
  motion = await heard();
  assert.equal(motion.thuds, 0);
  passed('the "蓋章與彈跳" setting off does the same as reduced motion');
  await api('PATCH', '/settings?scope=global', { values: { 'appearance.motion': true } });
  await until(() => page.evaluate(() => document.documentElement.dataset.motion), (value) => value === 'on', 'motion back on');
  motion = await lineupMotion();
  assert.equal(motion.askerAnimation, 'member-shake');
  passed('turned back on, the motion returns');

  // The setting is on the settings page, under 外觀.
  await page.locator('[data-testid="open-settings"]').click();
  await $('settings-tab-appearance').click();
  const setting = page.locator('[data-testid="setting"][data-key="appearance.motion"]');
  await setting.waitFor();
  assert.match(await setting.innerText(), /蓋章與彈跳/);
  await setting.scrollIntoViewIfNeeded();
  await page.screenshot({ path: path.join(shotsDir, '1920-setting-motion.png') });
  // The appearance tab (smoke-look opens only the settings' first tab) has no English beyond the allowed names.
  const english = (await page.evaluate(pageTextForLanguageCheck)).replace(ALLOWED_ENGLISH, ' ').match(/[A-Za-z]{3,}/g) ?? [];
  assert.deepEqual(english, [], 'English on the appearance tab: ' + english.join(' '));
  passed('the "蓋章與彈跳" setting is on the settings page, and the appearance tab has no stray English');

  // The English interface: the three stamps are one series about the turn, the setting says what LUDYN
  // does.
  await api('PATCH', '/settings?scope=global', { values: { 'language.interface': 'en' } });
  await until(() => setting.innerText(), (text) => text.includes('Stamps and springs'), 'the English setting name');
  // The long explanation is behind its own button since the settings' frames (2026-12-19).
  await setting.locator('.setting__more').click();
  assert.match(await setting.innerText(), /Animation effects/);
  await page.screenshot({ path: path.join(shotsDir, '1920-setting-motion-en.png') });
  await toProject(page);
  await row('測試').waitFor();
  const englishStamps = await page.evaluate(() =>
    Object.fromEntries([...document.querySelectorAll('[data-testid="group"][data-front="true"] [data-testid="member"]')].map((member) => [member.dataset.situation, member.querySelector('.stamp')?.textContent.trim() ?? null])),
  );
  assert.match(englishStamps.working ?? '', /Round running/, JSON.stringify(englishStamps));
  assert.match(englishStamps.asking ?? '', /Your turn/, JSON.stringify(englishStamps));
  assert.match(englishStamps.finished ?? '', /Round done/, JSON.stringify(englishStamps));
  const fits = await page.evaluate(() => {
    const boxes = [...document.querySelectorAll('[data-testid="lineup"], [data-testid="lineup"] *')].filter((box) => box === box.closest('aside') || ['auto', 'scroll'].includes(getComputedStyle(box).overflowX));
    const covered = [...document.querySelectorAll('[data-testid="member"]')].filter((member) => {
      const stamp = member.querySelector('.stamp')?.getBoundingClientRect();
      const label = member.querySelector('.member__name');
      const words = document.createRange();
      if (label) words.selectNodeContents(label);
      const name = label ? words.getBoundingClientRect() : null;
      return stamp && name && stamp.left < name.right - 1 && name.left < stamp.right - 1 && stamp.top < name.bottom - 1 && name.top < stamp.bottom - 1;
    }).length;
    const tiny = [...document.querySelectorAll('[data-testid="member"] .member__name')].filter((name) => {
      // The name's box is narrower than its whole words and than 40px (about two to three characters): squeezed away.
      const words = document.createRange();
      words.selectNodeContents(name);
      return name.getBoundingClientRect().width < Math.min(words.getBoundingClientRect().width, 40) - 1;
    }).length;
    return { sideways: Math.max(...boxes.map((box) => box.scrollWidth - box.clientWidth)), covered, tiny };
  });
  assert.ok(fits.sideways <= 1 && fits.covered === 0 && fits.tiny === 0, JSON.stringify(fits));
  await page.screenshot({ path: path.join(shotsDir, '1920-lineup-stamps-en.png') });
  passed('English: Round running, Your turn, Round done fit beside the names; the setting is "Stamps and springs"');
  judged.length = 0;
  for (const width of [1024, 1366, 1920]) await judgeAt(width, 'en');
  passed(`English at 1024, 1366 and 1920, judged the same way on the lineup and in the lobby (${judged.join('; ')})`);
  console.log(`\n${step} checks passed. Pictures in ${shotsDir}`);
} catch (error) {
  exitCode = 1;
  console.error(error);
  await page?.screenshot({ path: path.join(shotsDir, 'failure.png') }).catch(() => {});
} finally {
  await app?.close().catch(() => {});
  try {
    if (exitCode === 0) rmSync(workDir, { recursive: true, force: true });
  } catch {
    // A program may still hold a file for a moment.
  }
}
process.exit(exitCode);
