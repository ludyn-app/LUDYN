// The model and effort picker in the real window, in all three places: pointing at a model only shows it, a click chooses
// it with a short burst and no sideways bar; the 1M context, fast mode by version, a name that moved to a newer version,
// what the CLI is really started with, the job beside each name, and everything at rest under reduced motion.
//
//   node scripts/smoke-model-picker.mjs [--shots <folder>]
//
// The CLIs are stand-ins that LUDYN really starts; what Claude Code reports is said for it by this script. The home folder
// is a temporary one, and its Claude Code settings are looked at before and after.

import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import os from 'node:os';
import path from 'node:path';
import { parseArgs } from 'node:util';
import { electron } from './lib/electron.mjs';

const root = path.resolve(import.meta.dirname, '..');
const { values: options } = parseArgs({ options: { shots: { type: 'string' } } });
const shotsDir = path.resolve(root, options.shots ?? path.join(os.tmpdir(), 'ludyn-model-picker'));
mkdirSync(shotsDir, { recursive: true });
rmSync(path.join(shotsDir, 'zz-failure.png'), { force: true });
const work = mkdtempSync(path.join(os.tmpdir(), 'ludyn-model-picker-'));
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
let step = 0;
const passed = (text) => console.log(`  ok ${String(++step).padStart(2)}  ${text}`);

const folder = path.join(work, '城堡遊戲');
mkdirSync(folder);
const profile = path.join(work, 'profile');
mkdirSync(profile);
const claudeHome = path.join(work, 'claude-home');
mkdirSync(claudeHome);
const own = path.join(claudeHome, 'settings.json');
writeFileSync(own, '{\n  "theme": "dark"\n}\n');
const bin = path.join(work, 'bin');
mkdirSync(bin);
const started = path.join(work, 'started');
for (const [file, persona] of [['claude', 'claude'], ['codex', 'codex'], ['agy', 'agy']]) writeFileSync(path.join(bin, `${file}.cmd`), ['@echo off', `set "FAKECLI_PERSONA=${persona}"`, `set "FAKECLI_RECORD=${started}-${persona}"`, `"${process.execPath}" "${path.join(root, 'tests', 'fixtures', 'fake-cli.mjs')}" %*`, ''].join('\r\n'));
writeFileSync(path.join(profile, 'settings.jsonc'), JSON.stringify({ 'language.interface': 'zh-TW', 'appearance.splash': false, 'cli.claudeCodePath': path.join(bin, 'claude.cmd'), 'cli.codexPath': path.join(bin, 'codex.cmd'), 'cli.antigravityPath': path.join(bin, 'agy.cmd') }, null, 2));
const lastStart = () => {
  const files = readdirSync(work).filter((name) => name.startsWith('started-claude.') && name.endsWith('.json')).sort();
  return files.length === 0 ? null : JSON.parse(readFileSync(path.join(work, files.at(-1)), 'utf8'));
};
const settingsOf = (args) => JSON.parse(readFileSync(args[args.indexOf('--settings') + 1], 'utf8'));

let app;
let page;
let access;
const $ = (testId, within = page) => within.locator(`[data-testid="${testId}"]`);
async function api(method, route, body) {
  const response = await fetch(access.baseUrl + route, { method, headers: { Authorization: `Bearer ${access.token}`, ...(body === undefined ? {} : { 'Content-Type': 'application/json' }) }, body: body === undefined ? undefined : JSON.stringify(body) });
  const text = await response.text();
  if (!response.ok) throw new Error(`${method} ${route} -> ${response.status} ${text}`);
  return text ? JSON.parse(text) : undefined;
}
const until = async (read, what, ms = 15_000) => {
  for (const end = Date.now() + ms; ; await sleep(80)) {
    const got = await read();
    if (got) return got;
    if (Date.now() > end) throw new Error(`timed out: ${what}`);
  }
};
const size = async (width, height) => {
  await app.evaluate(({ BrowserWindow }, [w, h]) => BrowserWindow.getAllWindows()[0].setContentSize(w, h), [width, height]);
  await sleep(500);
};
const shot = async (name) => {
  await sleep(700); // the burst is over
  await page.screenshot({ path: path.join(shotsDir, `${name}.png`) });
};
const pressed = (testId) => $(testId).getAttribute('aria-pressed');
const board = () => $('model-board').innerText();
/** The widest any box inside the card reaches past its own width, watched while something happens. */
const sideways = async (act) => {
  await page.evaluate(() => {
    window.widest = 0;
    window.watching = true;
    const look = () => {
      for (const one of document.querySelectorAll('.modelcard__scroll, .dialog')) window.widest = Math.max(window.widest, one.scrollWidth - one.clientWidth);
      if (window.watching) requestAnimationFrame(look);
    };
    look();
  });
  await act();
  await sleep(900);
  return page.evaluate(() => ((window.watching = false), window.widest));
};

let exitCode = 0;
try {
  const env = { ...process.env, LOCALAPPDATA: path.join(work, 'localappdata'), CLAUDE_CONFIG_DIR: claudeHome };
  delete env.ELECTRON_RENDERER_URL;
  app = await electron.launch({ executablePath: createRequire(import.meta.url)('electron'), args: [root, `--profile=${profile}`], env, timeout: 60_000 });
  page = await app.firstWindow({ timeout: 30_000 });
  const live = () => page.locator('[data-testid="connection"][data-state="live"][data-ready="true"]').waitFor({ timeout: 20_000 });
  await live();
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setPosition(20, 10));
  await size(1366, 768);
  access = await page.evaluate(() => window.ludynShell.getApiAccess());
  const projectId = (await api('POST', '/projects', { folderPath: folder })).id;
  const add = async (name, roleId, cli = 'claude-code', more = {}) => (await api('POST', `/projects/${projectId}/members`, { roleId, cli, name, ...more })).id;
  const member = await add('栩行', 'engineer');
  await add('霧荊', 'tech-artist', 'antigravity');
  const coder = await add('語緹', 'assistant', 'codex');
  const blank = await add('無名', 'custom');
  await api('PATCH', `/projects/${projectId}`, { isOpen: true });
  await api('PATCH', '/workspace', { activeProjectId: projectId });
  await page.reload();
  await live();
  const go = async (name) => {
    await $('open-crew').click();
    await $('member-select').filter({ hasText: name }).first().click();
    await sleep(400);
  };
  const memberNow = () => api('GET', `/members/${member}`);

  // 1. The job at the lower right of the name, smaller; none for the blank role; a long one breaks nothing.
  await go('栩行');
  const tags = await page.locator('[data-testid="member"]').evaluateAll((cards) =>
    cards.map((card) => {
      const name = card.querySelector('[data-testid="member-name-label"]');
      const tag = card.querySelector('[data-testid="job-tag"]');
      const [a, b, c] = [name, tag, card.querySelector('.member__select')].map((one) => one?.getBoundingClientRect());
      return { name: name.textContent.trim(), job: tag?.lastChild.textContent.trim() ?? null, smaller: !tag || parseFloat(getComputedStyle(tag).fontSize) < parseFloat(getComputedStyle(name).fontSize), below: !tag || (b.bottom >= a.bottom - 4 && b.right > a.left), inside: !tag || b.right <= c.right + 1 };
    }),
  );
  assert.deepEqual(tags.map((one) => [one.name, one.job]), [['栩行', '程式'], ['霧荊', '技術美術'], ['語緹', '常駐助理'], ['無名', null]], JSON.stringify(tags));
  assert.ok(tags.every((one) => one.smaller && one.below && one.inside), JSON.stringify(tags));
  assert.equal(await $('terminal-header').locator('[data-testid="job-tag"]').count(), 1);
  await shot('01-jobs');
  passed('the job hangs at the lower right of each name, smaller, inside its card, and in the head; the blank role has none');

  // 2. The head's card: pointing only shows, a click chooses; no sideways bar; the tiles stay where they are.
  await $('model-pick').first().click();
  await $('model-card').waitFor();
  assert.equal(await $('model-source').getAttribute('data-source'), 'builtin');
  assert.equal(await pressed('model-default'), 'true');
  const tops = () => page.locator('.zsel__tile').evaluateAll((all) => all.map((one) => Math.round(one.getBoundingClientRect().top)));
  const before = await tops();
  await $('model-opus').hover();
  assert.match(await board(), /看看而已[\s\S]*opus\s*5\.6/);
  assert.equal(await $('model-board').getAttribute('data-peek'), 'true');
  assert.equal(await pressed('model-opus'), 'false', 'not chosen by pointing');
  await $('model-fable').hover();
  assert.deepEqual(await tops(), before, 'no tile moved while pointing');
  // At the very edge of a tile, moving a pixel at a time, the board does not flicker between two models.
  const edge = await $('model-haiku').boundingBox();
  await page.mouse.move(edge.x + edge.width / 2, edge.y + edge.height - 1);
  await page.evaluate(() => {
    window.changes = 0;
    window.eye = new MutationObserver((all) => (window.changes += all.length));
    window.eye.observe(document.querySelector('.zsel__stage'), { childList: true, subtree: true });
  });
  await sleep(700);
  assert.ok((await page.evaluate(() => (window.eye.disconnect(), window.changes))) <= 2, 'the board keeps still at the edge of a tile');
  await shot('02-pointing-light');
  let bursts = 0;
  const wide = await sideways(async () => {
    await $('model-opus').click();
    bursts = await $('model-burst').count();
  });
  assert.equal(bursts, 1, 'a burst with its sound word');
  assert.equal(wide, 0, 'never wider than the card');
  assert.equal(await pressed('model-opus'), 'true');
  await $('power-effort').press('End');
  assert.equal(await $('power-face').getAttribute('data-face'), 'crashed');
  await shot('03-opus-max-light');
  passed('the head: pointing only shows, a click chooses with a burst, nothing gets wider than the card and no tile moves; the face follows the effort');

  // 3. The 1M context: kept from opus to sonnet, off and gray on haiku.
  await $('ctx-1m').click();
  await $('model-sonnet').click();
  assert.equal(await pressed('ctx-1m'), 'true');
  await $('model-haiku').click();
  assert.equal(await pressed('ctx-1m'), 'false');
  assert.ok(await $('ctx-1m').isDisabled());
  await $('model-opus').click();
  await $('ctx-1m').click();
  await $('model-save').click();
  await $('model-card').waitFor({ state: 'detached' });
  assert.deepEqual([(await memberNow()).model, (await memberNow()).effort], ['opus[1m]', 'max']);
  const start = async () => {
    await api('POST', `/members/${member}/sessions`, { mode: 'fresh' });
    const id = (await memberNow()).session.id;
    return until(() => (lastStart()?.env.LUDYN_SESSION_ID === id ? lastStart() : null), 'the stand-in to start');
  };
  const end = async () => {
    await api('DELETE', `/sessions/${(await memberNow()).session.id}`);
    await until(async () => !(await memberNow()).now.running, 'ended');
  };
  const first = await start();
  assert.equal(first.args[first.args.indexOf('--model') + 1], 'opus[1m]');
  assert.equal(first.args[first.args.indexOf('--effort') + 1], 'max');
  assert.equal(settingsOf(first.args).fastMode, false);
  passed('1M: opus and sonnet keep it, haiku has none; the CLI is started with opus[1m]');

  // 4. A member's Claude Code reports a newer version behind the name: marked new, with what it was.
  const report = async (at, body) => {
    const relay = Buffer.from(/-EncodedCommand (\S+)/.exec(settingsOf(at.args).statusLine.command)[1], 'base64').toString('utf16le');
    assert.equal((await fetch(/Create\('([^']+)'\)/.exec(relay)[1], { method: 'POST', headers: { Authorization: /'(Bearer [^']+)'/.exec(relay)[1], 'Content-Type': 'application/json' }, body: JSON.stringify(body) })).status, 204);
  };
  await report(first, { model: { id: 'claude-opus-5-6', display_name: 'Opus 5.6' } });
  await end();
  const second = await start();
  await report(second, { model: { id: 'claude-opus-5-7', display_name: 'Opus 5.7' } });
  await end();
  await $('model-pick').first().click();
  await $('model-card').waitFor();
  await page.locator('[data-testid="model-source"][data-source="members"]').waitFor({ timeout: 5000 });
  await $('model-new').waitFor();
  assert.match(await board(), /opus\s*5\.7[\s\S]*新[\s\S]*現在是 Opus 5\.7/);
  assert.equal(await $('model-new').getAttribute('title'), '上次是 Opus 5.6');
  await shot('04-a-new-version-light');
  passed('a name that moved to a newer version: 新, 「現在是 Opus 5.7」, and what it was');

  // 5. Fast mode: by version; the CLI gets it for that start only, with the version that has it.
  assert.match(await $('fast-why').innerText(), /^Opus 5\.7 還不能用快速模式，開了會改用 Opus 5\.5。輸出最多快 2\.5 倍，比較貴；訂閱方案會從用量點數另外扣。$/);
  for (const [model, why] of [['model-haiku', '這個模型不能用快速模式。'], ['model-sonnet', '這個模型不能用快速模式。'], ['model-fable', 'Fable 5.2 要在終端機打 /fast 才會開，這裡開不了。']]) {
    await $(model).click();
    assert.ok(await $('fast-mode').isDisabled(), model);
    await page.mouse.move(5, 5);
    assert.equal(await $('fast-why').innerText(), why);
    if (model === 'model-fable') await shot('04b-fable-fast-only-in-the-terminal');
  }
  await $('model-opus').click();
  await $('fast-mode').click();
  assert.equal(await pressed('fast-mode'), 'true');
  await shot('05-fast-light');
  await $('model-save').click();
  await $('model-card').waitFor({ state: 'detached' });
  const fast = await start();
  assert.equal(fast.args[fast.args.indexOf('--model') + 1], 'claude-opus-5-5');
  assert.equal(settingsOf(fast.args).fastMode, true);
  assert.equal(readFileSync(own, 'utf8'), '{\n  "theme": "dark"\n}\n', "the user's own Claude Code settings are as they were");
  assert.deepEqual(readdirSync(claudeHome).filter((name) => name.startsWith('settings')), ['settings.json']);
  // While it runs: "switch now" starts it again.
  await $('model-pick').first().click();
  await $('model-card').waitFor();
  assert.equal(await $('model-new').count(), 0, 'seen once the card was closed');
  await $('fast-mode').click();
  await $('model-now').click();
  const off = await until(() => (lastStart().env.LUDYN_SESSION_ID !== fast.env.LUDYN_SESSION_ID ? lastStart() : null), 'started again');
  assert.equal(settingsOf(off.args).fastMode, false);
  assert.equal(off.args[off.args.indexOf('--model') + 1], 'opus');
  await until(async () => (await memberNow()).now.running, 'runs');
  await end();
  passed('fast mode: gray where there is none and on fable, with why; on, the start gets fastMode and the version that has it; off again, opus; the user\'s own settings file is not touched');

  // 6. The two other places are the same picker; Codex has no fast mode and no 1M.
  await go('語緹');
  await $('member-more').first().click();
  await $('edit-member').click();
  await $('member-dialog').waitFor();
  assert.equal(await $('model-select').count(), 1);
  assert.deepEqual([await $('fast-mode').count(), await $('ctx-1m').count()], [0, 0]);
  await $('power-effort').press('End');
  await $('model-gpt-6.2-sol').click();
  await shot('06-edit-codex-light');
  await $('member-save').click();
  await $('member-dialog').waitFor({ state: 'detached' });
  const edited = await api('GET', `/members/${coder}`);
  assert.deepEqual([edited.model, edited.effort, edited.fastMode], ['gpt-6.2-sol', 'ultra', false]);
  await $('invite').first().click();
  await $('cast').waitFor();
  await $('cast-adjust').click();
  await $('cast-adjust-form').waitFor();
  await $('model-opus').click();
  await $('fast-mode').click();
  await $('model-select').scrollIntoViewIfNeeded();
  await shot('07-invite-light');
  await $('cast-take-adjusted').click();
  await $('cast').waitFor({ state: 'detached' });
  const all = (await api('GET', `/projects/${projectId}/members`)).items;
  const invited = all.find((one) => ![member, coder, blank].includes(one.id) && one.cli === 'claude-code');
  assert.deepEqual([invited.model, invited.fastMode], ['opus', true]);
  passed('請人進來 › 調整 and 編輯隊員 have the same picker; Codex shows neither fast mode nor 1M');

  // 7. Dark, smaller windows, English: the effort stays on screen, nothing is wider than its box.
  await go('栩行');
  for (const [name, width, height, theme, language] of [['08-dark-1366', 1366, 768, 'dark', 'zh-TW'], ['09-light-860x700', 860, 700, 'light', 'zh-TW'], ['10-dark-860x700', 860, 700, 'dark', 'zh-TW'], ['11-english-1366', 1366, 768, 'light', 'en']]) {
    await size(width, height);
    await api('PATCH', '/settings', { values: { 'appearance.theme': theme, 'language.interface': language } });
    await sleep(400);
    await $('model-pick').first().click();
    await $('model-card').waitFor();
    await $('model-opus').click();
    await shot(name);
    const fits = await $('model-card').evaluate((card) => {
      const box = card.getBoundingClientRect();
      const scroll = card.querySelector('.modelcard__scroll');
      const labels = card.querySelector('.zap__labels').getBoundingClientRect();
      const bubble = card.querySelector('.zap__bubble')?.getBoundingClientRect();
      return { effort: innerHeight < 720 || labels.bottom <= scroll.getBoundingClientRect().bottom, bubble: !bubble || bubble.right <= box.right, right: box.right <= innerWidth, bottom: box.bottom <= innerHeight, wide: scroll.scrollWidth - scroll.clientWidth };
    });
    assert.deepEqual(fits, { effort: true, bubble: true, right: true, bottom: true, wide: 0 }, name);
    await page.keyboard.press('Escape');
    await $('model-card').waitFor({ state: 'detached' });
  }
  await api('PATCH', '/settings', { values: { 'appearance.theme': 'light', 'language.interface': 'zh-TW' } });
  await size(1366, 768);
  passed('dark, 860x700 and English hold');

  // 7b. In the dark, chosen and not chosen are told apart at a glance; left to the CLI, the slider has no handle.
  await api('PATCH', '/settings', { values: { 'appearance.theme': 'dark' } });
  await $('model-pick').first().click();
  await $('model-card').waitFor();
  await $('model-opus').click();
  const grounds = () => page.evaluate(() => Object.fromEntries(['pick-effort-default', 'ctx-standard', 'ctx-1m'].map((id) => [id, getComputedStyle(document.querySelector(`[data-testid="${id}"]`)).backgroundColor])));
  await sleep(300);
  const none = 'rgba(0, 0, 0, 0)';
  const notChosen = await grounds();
  assert.deepEqual([notChosen['pick-effort-default'], notChosen['ctx-1m'], notChosen['ctx-standard'] !== none], [none, none, true], JSON.stringify(notChosen));
  assert.equal(await page.locator('.zap__knob').count(), 1);
  await shot('12-dark-effort-chosen');
  await $('pick-effort-default').click();
  await sleep(300);
  assert.notEqual((await grounds())['pick-effort-default'], none);
  assert.equal(await page.locator('.zap__knob').count(), 0, 'no handle: the slider says nothing');
  assert.equal(await page.locator('.zap__fill').evaluate((fill) => fill.getBoundingClientRect().width), 0);
  await shot('13-dark-left-to-the-cli');
  await page.keyboard.press('Escape');
  await $('model-card').waitFor({ state: 'detached' });
  await api('PATCH', '/settings', { values: { 'appearance.theme': 'light' } });
  passed('in the dark what is not chosen has no ground; left to the CLI, the slider has neither handle nor filling');

  // 8. Reduced motion: no burst, no flash, no smoke, and nothing in the card has an animation.
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await $('model-pick').first().click();
  await $('model-card').waitFor();
  await $('model-fable').click();
  await $('model-opus').click();
  if ((await pressed('fast-mode')) !== 'true') await $('fast-mode').click();
  await $('power-effort').press('Home');
  await $('power-effort').press('End');
  assert.deepEqual([await $('model-burst').count(), await page.locator('.zfast__flash, .zap__smoke, .zap__rush').count()], [0, 0]);
  assert.deepEqual(await $('model-card').evaluate((card) => card.getAnimations({ subtree: true }).map((one) => one.animationName ?? one.transitionProperty)), []);
  await page.keyboard.press('Escape');
  passed('reduced motion: everything stands still');
} catch (error) {
  exitCode = 1;
  console.error(error);
  await page?.screenshot({ path: path.join(shotsDir, 'zz-failure.png'), timeout: 5000 }).catch(() => {});
} finally {
  await app?.close().catch(() => {});
  if (existsSync(work)) rmSync(work, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
}
console.log(exitCode === 0 ? `model picker: ${step} steps ok; pictures in ${shotsDir}` : 'model picker: FAILED');
process.exit(exitCode);
