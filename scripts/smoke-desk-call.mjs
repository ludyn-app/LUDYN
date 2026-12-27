// The telephone on My Desk: the tab beside the paper comes out once the paper has come to rest and goes away when it is
// turned; a call is answered by a copy of the sender's conversation, and hung up nothing of it is left; who cannot be called
// is said. Light and dark, at 1366 and 860. Only stand-in CLIs.
//
//   node scripts/smoke-desk-call.mjs [--shots <folder>]

import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import os from 'node:os';
import path from 'node:path';
import { parseArgs } from 'node:util';
import { makePicture } from '../tests/fixtures/picture.mjs';
import { electron } from './lib/electron.mjs';
import { choose, openProjectMenu, openProjectsNow, projectInFront, toProject } from './lib/new-look.mjs';

const root = path.resolve(import.meta.dirname, '..');
const { values: options } = parseArgs({ options: { shots: { type: 'string' } } });
const shotsDir = path.resolve(root, options.shots ?? path.join(os.tmpdir(), 'ludyn-desk-call-shots'));
const work = mkdtempSync(path.join(os.tmpdir(), 'ludyn-desk-call-'));
const [profile, bin, castle, tower] = ['home', 'bin', 'castle-game', 'tower-demo'].map((name) => path.join(work, name));
for (const folder of [shotsDir, profile, bin, castle, tower, path.join(work, 'local')]) mkdirSync(folder, { recursive: true });
const picture = makePicture(castle);
for (const name of ['claude', 'codex', 'agy']) writeFileSync(path.join(bin, `${name}.cmd`), ['@echo off', `set "FAKECLI_PERSONA=${name}"`, `set "FAKECLI_RECORD=${path.join(work, 'started')}"`, 'set "FAKECLI_KEEPS=1"', 'set "FAKECLI_CALL_LEAVES=1"', 'set "FAKECLI_CALL_DELAY_MS=700"', `"${process.execPath}" "${path.join(root, 'tests', 'fixtures', 'fake-cli.mjs')}" %*`, ''].join(os.EOL));
writeFileSync(path.join(profile, 'settings.jsonc'), JSON.stringify({ 'cli.claudeCodePath': path.join(bin, 'claude.cmd'), 'cli.codexPath': path.join(bin, 'codex.cmd'), 'cli.antigravityPath': path.join(bin, 'agy.cmd'), 'language.interface': 'zh-TW', 'appearance.splash': false }));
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
  const hire = (roleId, name, cli) => api('POST', `/projects/${game.id}/members`, { roleId, cli, name });
  const coder = await hire('engineer', '栩行', 'claude-code'), planner = await hire('designer', '祈澄', 'codex'), other = await hire('tester', '千螢', 'antigravity');
  for (const one of [coder, planner]) {
    await api('POST', `/members/${one.id}/sessions`, { mode: 'fresh' });
    await until(() => api('GET', `/members/${one.id}`), (member) => member.now?.running === true, `${one.name} running`, 20_000);
  }
  const giveQuest = async (member, title, text) => {
    await api('POST', `/members/${member.id}/quests`, { title, text });
    return (await api('GET', `/quests?projectId=${game.id}`)).items.find((quest) => quest.title === title).id;
  };
  const save = await giveQuest(coder, '存檔不要寫到一半就壞掉', '先寫暫存檔，再換名字。');
  const music = await giveQuest(planner, '決定主選單的音樂', '要 8-bit 還是管弦？');
  await sleep(1500);
  await tool(coder, 'hand_over', { quest_id: save, kind: 'done', files: [picture], note: '先寫暫存檔，寫完才換名字。' });
  await tool(planner, 'hand_over', { quest_id: music, to: 'boss', kind: 'ask', note: '8-bit 還是管弦？' });
  const jump = await giveQuest(other, '試玩第一關', '照著走一次。');
  await tool(other, 'hand_over', { quest_id: jump, to: 'boss', kind: 'ask', note: '要不要連 Boss 一起試？' });
  for (const one of [coder, planner]) await until(() => api('GET', `/members/${one.id}/call`), (check) => check.can === true, `${one.name} can be called`, 20_000);
  // What the two used by themselves, so that the calls are a part of the sums: US$0.45 and 18,400 tokens.
  const start = readdirSync(work).filter((name) => /^started\..*\.json$/.test(name)).map((name) => JSON.parse(readFileSync(path.join(work, name), 'utf8'))).find((one) => one.persona === 'claude' && one.args.includes('--settings'));
  const statusLine = (cost) => new Promise((done) => {
    const command = JSON.parse(readFileSync(start.args[start.args.indexOf('--settings') + 1], 'utf8')).statusLine.command;
    const child = spawn('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', command], { windowsHide: true });
    child.on('close', done);
    child.stdin.end(JSON.stringify({ cost: { total_cost_usd: cost } }), 'utf8');
  });
  const turnOver = async (one, words, during) => {
    await api('POST', `/members/${one.id}/messages`, { text: words });
    await until(() => api('GET', `/members/${one.id}`), (member) => member.now?.turn !== null, `${one.name} at it`);
    await during?.();
    await until(() => api('GET', `/members/${one.id}`), (member) => member.now?.turn === null, `${one.name} done`, 20_000);
  };
  await statusLine(0.1);
  await turnOver(coder, 'work 6', () => statusLine(0.55));
  const today = new Date(), day = [today.getFullYear(), today.getMonth() + 1, today.getDate()].map((part) => String(part).padStart(2, '0'));
  const thread = path.join(profile, 'sign-ins', 'sin_testcodex', 'sessions', ...day, 'rollout-now-fake-thread-0001.jsonl');
  mkdirSync(path.dirname(thread), { recursive: true });
  writeFileSync(thread, JSON.stringify({ type: 'event_msg', payload: { type: 'token_count', info: { last_token_usage: { input_tokens: 18_000, output_tokens: 400, total_tokens: 18_400 }, model_context_window: 272_000 } } }) + '\n');
  await turnOver(planner, 'work 2');
  // At work now: what the copy knows ends where the record does.
  await api('POST', `/members/${coder.id}/messages`, { text: 'work 600' });
  await until(() => api('GET', `/members/${coder.id}`), (member) => member.now?.turn !== null, 'at work');
  await page.reload();
  await live();
  await toProject(page, '城堡遊戲');
  const signIns = path.join(profile, 'sign-ins');
  /** Every conversation in LUDYN's sign-ins. One that is being removed just now is not there. */
  const kept = () =>
    Object.fromEntries(
      readdirSync(signIns, { recursive: true }).map(String).filter((one) => /\.jsonl$/.test(one)).sort().flatMap((one) => {
        try {
          return [[one, readFileSync(path.join(signIns, one), 'utf8')]];
        } catch (error) {
          if (error.code === 'ENOENT') return [];
          throw error;
        }
      }),
    );
  const before = kept();
  assert.ok(Object.keys(before).length >= 2, JSON.stringify(Object.keys(before)));

  // ---- 1. the tab waits for the paper --------------------------------------------------------------------------------------
  // Everything about the tab and the paper, every frame, from before the desk is opened.
  const watch = () => page.evaluate(() => {
    window.__seen = [];
    const look = () => {
      const tab = document.querySelector('[data-testid="desk-call-start"]');
      const paper = document.querySelector('[data-testid="desk-panel"] [data-spot="front"]');
      const flying = paper ? paper.getAnimations().some((one) => one.playState === 'running' && one.effect.getTiming().fill === 'backwards' && one.effect.getTiming().duration === 420) : null;
      const now = JSON.stringify([tab !== null, paper?.dataset.item ?? null, flying]);
      if (window.__seen.at(-1) !== now) window.__seen.push(now);
      window.__look = requestAnimationFrame(look);
    };
    look();
  });
  const watched = async () => (await page.evaluate(() => (cancelAnimationFrame(window.__look), window.__seen))).map((one) => JSON.parse(one));
  const front = page.locator('[data-testid="desk-panel"] [data-spot="front"]');
  const inFront = async (member) => {
    for (let n = 0; n < 8; n++) {
      if ((await front.count()) === 1 && (await front.getAttribute('data-member')) === member.id) return;
      await $('desk-next').click();
      await sleep(700);
    }
    throw new Error(`no paper of ${member.name}`);
  };
  await watch();
  await $('open-desk').click();
  await page.locator('[data-testid="desk-panel"][data-view="desk"]').waitFor();
  await page.locator('[data-testid="desk-glass"][data-ready="true"]').waitFor({ timeout: 30_000 });
  await inFront(coder);
  await $('desk-call-start').waitFor();
  await $('desk-next').click();
  await sleep(1500);
  const seen = await watched();
  assert.deepEqual(seen.filter(([tab, , flying]) => tab && flying), [], 'never beside a paper that is still on its way');
  assert.ok(seen.some(([tab]) => tab) && seen.some(([tab], at) => !tab && at > 0 && seen[at - 1][0]), `out, and away when the paper is turned: ${JSON.stringify(seen)}`);
  // A window whose animations do not move at all: the tab comes all the same.
  await page.evaluate(() => { window.__animate = Element.prototype.animate; Element.prototype.animate = function (...given) { const one = window.__animate.apply(this, given); one.pause(); return one; }; });
  await $('desk-next').click();
  await sleep(200);
  assert.equal(await $('desk-call-start').count(), 0, 'away at once');
  await $('desk-call-start').waitFor({ timeout: 5000 });
  await page.evaluate(() => { Element.prototype.animate = window.__animate; });
  // Motion off: no waiting.
  await setting('appearance.motion', false);
  await sleep(300);
  await $('desk-next').click();
  await $('desk-call-start').waitFor({ timeout: 2000 });
  await setting('appearance.motion', true);
  passed('the tab comes out only when the paper has come to rest, is gone when it is turned, and comes also when the animation never moves or motion is off');

  /** The 3D telephone on the desk, pressed where it stands. */
  const phone3d = async () => {
    await page.mouse.move(5, 400);
    const tag = await $('desk-phone-tag').locator('i').boundingBox();
    const at = [tag.x + tag.width / 2, tag.y + tag.height + 70];
    assert.equal(await page.evaluate(([x, y]) => document.elementFromPoint(x, y)?.tagName, at), 'CANVAS');
    await page.mouse.move(...at);
    await sleep(250);
    const cursor = await page.evaluate(() => document.querySelector('.deskpage__picture canvas').style.cursor);
    await page.mouse.click(...at);
    await sleep(1200);
    return { cursor, calls: await $('desk-call').count() };
  };

  // ---- 2. a call to a member at work ------------------------------------------------------------------------------------------
  await inFront(coder);
  await $('desk-call-start').waitFor();
  assert.match(await $('desk-call-start').innerText(), /打給栩行/);
  assert.equal(await $('desk-call-start').getAttribute('aria-disabled'), 'false');
  const right = await $('desk-call-start').boundingBox();
  assert.ok(right.x + right.width <= 1366, JSON.stringify(right));
  await four('01-tab', async () => { await inFront(coder); await $('desk-call-start').waitFor(); const box = await $('desk-call-start').boundingBox(); assert.ok(box.x + box.width <= (await page.evaluate(() => innerWidth)), JSON.stringify(box)); });
  const turns = (await api('GET', `/members/${coder.id}/sheet`)).items.length;
  await $('desk-call-start').click();
  await page.locator('[data-testid="desk-call"][data-state="on"]').waitFor();
  assert.match(await $('desk-call').innerText(), /會用到一點額度[\s\S]*他正在做，副本只知道到 \d\d:\d\d 為止的進度/);
  await $('desk-call-opener-files').click();
  await $('desk-call-answer').first().waitFor();
  await $('desk-call-input').fill('要多久？');
  await $('desk-call-input').press('Control+Enter');
  await $('desk-call-answer').nth(1).waitFor();
  assert.match(await $('desk-call-answer').nth(1).innerText(), /第 2 個回答：你問的是「要多久？」/);
  assert.equal(await page.locator('[data-testid="desk-call"] [role="alert"]').count(), 0);
  // The paper and the call beside each other, nothing over the other.
  await four('02-call', async () => {
    await sleep(500);
    const [paper, call] = [await front.boundingBox(), await $('desk-call').boundingBox()];
    assert.ok(paper.x + paper.width <= call.x + 1 && call.x + call.width <= (await page.evaluate(() => innerWidth)), JSON.stringify({ paper, call }));
    for (const id of ['desk-call-input', 'desk-call-send', 'desk-call-end']) assert.ok((await $(id).boundingBox()).height > 20, id);
  });
  assert.equal(Object.keys(kept()).length, Object.keys(before).length + 1, 'this stand-in leaves a file of the copy on purpose');
  await $('desk-next').click();
  await sleep(900);
  assert.equal(await $('desk-call').count(), 1, 'the call goes on while papers are turned');
  await $('desk-call-end').click();
  await $('desk-call').waitFor({ state: 'detached' });
  await until(() => Object.keys(kept()).length, (n) => n === Object.keys(before).length, 'the copy is gone');
  assert.deepEqual(kept(), before, 'the member\'s conversation is the same to the byte');
  assert.equal((await api('GET', `/members/${coder.id}/sheet`)).items.length, turns, 'the member was told nothing');
  assert.notEqual((await api('GET', `/members/${coder.id}`)).now.turn, null, 'and is still at it');
  passed('a call to a member at work: two questions answered, said up to when the copy knows; hung up, nothing of the copy is left and the member goes on');

  // ---- 3. Codex; leaving the desk hangs up ----------------------------------------------------------------------------------------
  await inFront(planner);
  await $('desk-call-start').click();
  await page.locator('[data-testid="desk-call"][data-state="on"]').waitFor();
  assert.equal(await $('desk-call-until').count(), 0, 'not at work: nothing said about it');
  for (const [n, words] of [[0, '為什麼？'], [1, '那要多久？']]) {
    await $('desk-call-input').fill(words);
    await $('desk-call-send').click();
    await $('desk-call-answer').nth(n).waitFor();
  }
  assert.match(await $('desk-call-answer').nth(1).innerText(), /第 2 個回答/);
  await $('desk-close').click();
  await until(() => Object.keys(kept()).length, (n) => n === Object.keys(before).length, 'the copies are gone');
  assert.deepEqual(kept(), before);
  passed('a call to a Codex member; the desk left, it is hung up and nothing is left');

  // ---- 4. who cannot be called, and why -------------------------------------------------------------------------------------------
  await $('open-desk').click();
  await page.locator('[data-testid="desk-panel"][data-view="desk"]').waitFor();
  await inFront(other);
  const tab = $('desk-call-start');
  await tab.waitFor();
  assert.equal(await tab.getAttribute('aria-disabled'), 'true');
  // Told apart from one that can be pressed without pointing at it: another ground, a dashed edge, no shadow, a struck handset.
  const look = await tab.evaluate((one) => { const of = getComputedStyle(one), probe = document.createElement('i'); probe.style.color = 'var(--vermilion)'; one.append(probe); const vermilion = getComputedStyle(probe).color; probe.remove(); return { same: of.backgroundColor === vermilion, edge: of.borderTopStyle, shadow: of.boxShadow, slash: getComputedStyle(one.querySelector('.icon'), '::after').content }; });
  assert.deepEqual(look, { same: false, edge: 'dashed', shadow: 'none', slash: '""' });
  await page.mouse.move(5, 400);
  await four('03-off-not-pointed-at', async () => { await inFront(other); await tab.waitFor(); await page.mouse.move(5, 400); });
  assert.equal(await $('desk-call-why').isVisible(), false);
  await tab.hover();
  await until(() => $('desk-call-why').isVisible(), Boolean, 'the reason');
  assert.equal(await $('desk-call-why').innerText(), '這位用的 CLI 還不能打電話');
  await four('03-not-this-cli', async () => { await inFront(other); await tab.waitFor(); await tab.hover(); await sleep(200); const box = await $('desk-call-why').boundingBox(), at = await tab.boundingBox();
    // Above the tab, and over nothing that can be written in or pressed on the paper.
    assert.ok(box.y + box.height <= at.y, JSON.stringify({ box, at }));
    for (const field of await front.locator('textarea, input, button').all()) { const its = await field.boundingBox(); assert.ok(!its || its.x + its.width <= box.x || its.x >= box.x + box.width || its.y + its.height <= box.y || its.y >= box.y + box.height, JSON.stringify({ box, its })); }
    assert.ok(box.x >= 0 && box.y >= 0 && box.x + box.width <= (await page.evaluate(() => innerWidth)), JSON.stringify(box)); });
  await tab.click({ force: true });
  await sleep(400);
  assert.equal(await $('desk-call').count(), 0, 'pressed, nothing starts');
  // Nor on the 3D telephone: no hand, the reason on its tag, nothing on a press. The same spot calls whoever can be called.
  await page.mouse.move(5, 400);
  assert.equal(await $('desk-phone-why').innerText(), '這位用的 CLI 還不能打電話');
  const [sign, tray, paper] = [await $('desk-phone-tag').locator('i').boundingBox(), await page.locator('.deskpage__tag[data-pile="papers"] i').boundingBox(), await front.boundingBox()];
  assert.ok(sign.x >= tray.x + tray.width && sign.x + sign.width <= paper.x, `its tag covers nothing: ${JSON.stringify({ sign, tray, paper })}`);
  assert.deepEqual(await phone3d(), { cursor: '', calls: 0 });
  await inFront(planner);
  await tab.waitFor();
  assert.equal(await $('desk-phone-why').count(), 0);
  assert.deepEqual(await phone3d(), { cursor: 'pointer', calls: 1 });
  await $('desk-call-end').click();
  await $('desk-call').waitFor({ state: 'detached' });
  // Nothing was ever said to this one.
  const fresh = await hire('artist', '彩芽', 'claude-code');
  assert.deepEqual(await api('GET', `/members/${fresh.id}/call`), { can: false, why: 'nothing' });
  const draw = await giveQuest(fresh, '畫主選單的背景', '夜晚的城堡。');
  await tool(fresh, 'hand_over', { quest_id: draw, to: 'boss', kind: 'ask', note: '要不要月亮？' }).catch(() => undefined);
  if ((await page.locator(`[data-testid="desk-panel"] [data-member="${fresh.id}"]`).count()) > 0) {
    await inFront(fresh);
    await tab.waitFor();
    await tab.hover();
    if ((await api('GET', `/members/${fresh.id}/call`)).can === false) {
      assert.equal(await $('desk-call-why').innerText(), '他還沒開始做，先跟他說一句話');
      await shot('04-nothing-yet');
    }
  }
  passed('a member whose CLI cannot, and one nothing was said to: neither the tab nor the 3D telephone does anything, and both say why; the same telephone calls one who can be called');

  // ---- 5. what it used -----------------------------------------------------------------------------------------------------------------
  await $('desk-close').click();
  await $('open-settings').click();
  await $('usage-calls-row').first().waitFor();
  const rows = await $('usage-calls-row').allInnerTexts();
  assert.equal(rows.length, 2, JSON.stringify(rows));
  for (const row of rows) assert.match(row, /其中通話[\s\S]*2 問/);
  // The sums hold the calls: what the members used themselves and the calls together.
  const sums = await $('usage-project-row').allInnerTexts();
  assert.match(sums.join('\n'), /US\$0\.49（\d+ 輪）/);
  assert.match(rows.join('\n'), /US\$0\.04（2 問）/);
  assert.match(sums.join('\n'), /20,960 token（\d+ 輪）/);
  assert.match(rows.join('\n'), /2,560 token（2 問）/);
  await $('usage-calls-row').first().scrollIntoViewIfNeeded();
  await shot('05-usage');
  await setting('language.interface', 'en');
  await sleep(600);
  await $('usage-calls-row').first().scrollIntoViewIfNeeded();
  await shot('06-usage-en');
  await $('open-desk').click();
  await inFront(coder);
  await $('desk-call-start').click();
  await page.locator('[data-testid="desk-call"][data-state="on"]').waitFor();
  await $('desk-call-opener-files').click();
  await $('desk-call-answer').first().waitFor();
  await shot('07-call-en');
  // The window loaded again in the middle of a call: hung up as well.
  await page.reload();
  await live();
  await until(() => Object.keys(kept()).length, (n) => n === Object.keys(before).length, 'hung up when the window went away');
  assert.ok(existsSync(signIns));
  passed('what the calls used stands under its project, marked as calls; a window loaded again hangs up');
  console.log(`smoke-desk-call: ${count} checks passed. Pictures: ${shotsDir}`);
} catch (error) {
  exitCode = 1;
  console.error(error);
  await page?.screenshot({ path: path.join(shotsDir, 'zz-failure.png'), timeout: 5000 }).catch(() => {});
  console.error('FAILED');
} finally {
  await app.close().catch(() => {});
}
process.exit(exitCode);
