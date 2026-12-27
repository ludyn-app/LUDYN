// A CLI shown by its name instead of its maker's logo (src/renderer/cli-marks.ts), as when a company asks for its logo
// to be taken down. The setting is in the build, so each round runs a copy of the compiled app with that one line
// changed: first as it is (three logos), then each company alone by its name, then all three. In every place a logo
// stands: no logo of that company, its name readable and whole, the other companies' logos as before.
//
//   node scripts/smoke-cli-marks.mjs [--shots <folder>]

import assert from 'node:assert/strict';
import { cpSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import os from 'node:os';
import path from 'node:path';
import { parseArgs } from 'node:util';
import { electron } from './lib/electron.mjs';
import { toProjects } from './lib/new-look.mjs';

const root = path.resolve(import.meta.dirname, '..');
const { values: options } = parseArgs({ options: { shots: { type: 'string' } } });
const work = mkdtempSync(path.join(os.tmpdir(), 'ludyn-cli-marks-'));
const shotsDir = path.resolve(root, options.shots ?? path.join(os.tmpdir(), 'ludyn-cli-marks-shots'));
mkdirSync(shotsDir, { recursive: true });
let step = 0;
const passed = (text) => console.log(`  ok ${String(++step).padStart(2)}  ${text}`);

// The copy stands inside this checkout (out/), so it finds the same node_modules.
const copyHome = path.join(root, 'out');
mkdirSync(copyHome, { recursive: true });
const copy = mkdtempSync(path.join(copyHome, 'cli-marks-'));
for (const part of ['dist', 'assets', 'resources', 'package.json']) cpSync(path.join(root, part), path.join(copy, part), { recursive: true });
const bundles = path.join(copy, 'dist', 'renderer', 'assets');
const SETTING = /var CLI_MARK = \{\s*"claude-code": "logo",\s*codex: "logo",\s*antigravity: "logo"\s*\}/;
const holders = readdirSync(bundles).filter((file) => file.endsWith('.js') && SETTING.test(readFileSync(path.join(bundles, file), 'utf8')));
assert.equal(holders.length, 1, 'the setting stands once in the compiled page, with three logos');
const holder = path.join(bundles, holders[0]);
const asBuilt = readFileSync(holder, 'utf8');
const byName = (names) => writeFileSync(holder, asBuilt.replace(SETTING, `var CLI_MARK = ${JSON.stringify(Object.fromEntries(CLIS.map((cli) => [cli, names.includes(cli) ? 'name' : 'logo'])))}`));

const CLIS = ['claude-code', 'codex', 'antigravity'];
const WORD = { 'claude-code': 'Claude Code', codex: 'Codex', antigravity: 'Antigravity' };
const LETTERS = { 'claude-code': 'CC', codex: 'Cx', antigravity: 'AG' };
const fakeCli = path.join(root, 'tests', 'fixtures', 'fake-cli.mjs');
const bin = path.join(work, 'bin');
mkdirSync(bin);
for (const [file, persona] of [['claude', 'claude'], ['codex', 'codex'], ['agy', 'agy']]) writeFileSync(path.join(bin, `${file}.cmd`), ['@echo off', `set "FAKECLI_PERSONA=${persona}"`, `"${process.execPath}" "${fakeCli}" %*`, ''].join('\r\n'));

let app;
let page;
const $ = (testId) => page.locator(`[data-testid="${testId}"]`);
const live = () => page.locator('[data-testid="connection"][data-state="live"][data-ready="true"]').waitFor({ timeout: 20_000 });
const width = (wide, high = 768) => app.evaluate(({ BrowserWindow }, [w, h]) => BrowserWindow.getAllWindows()[0].setContentSize(w, h), [wide, high]);
const shot = async (name) => {
  // The user's name never goes into a picture.
  await page.evaluate((user) => {
    const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
    for (let node = walker.nextNode(); node; node = walker.nextNode()) if (node.nodeValue.includes(user)) node.nodeValue = node.nodeValue.split(user).join('<user>');
  }, os.userInfo().username);
  await page.mouse.move(0, 0);
  await page.waitForTimeout(400);
  await page.screenshot({ path: path.join(shotsDir, `${name}.png`) });
};

/** The marks on screen inside `inside`: for each CLI how many logos and words, and what is wrong with a word. */
const look = (inside = 'body') =>
  page.evaluate((inside) => {
    const shown = (one) => one.checkVisibility({ checkOpacity: true, checkVisibilityCSS: true }) && one.getBoundingClientRect().width > 0;
    const result = { logos: {}, words: {}, wrong: [], broken: [] };
    for (const home of document.querySelectorAll(inside)) {
      for (const img of home.querySelectorAll('img.cli-logo, img.office-board__logo')) {
        if (!shown(img)) continue;
        const cli = img.dataset.cli ?? img.closest('[data-cli]').dataset.cli;
        result.logos[cli] = (result.logos[cli] ?? 0) + 1;
        if (!img.complete || img.naturalWidth === 0) result.broken.push(cli);
      }
      for (const word of home.querySelectorAll('.cli-word, .cli-letters, .office-board__word')) {
        if (!shown(word)) continue;
        const cli = word.dataset.cli ?? word.closest('[data-cli]').dataset.cli;
        if (!word.matches('.cli-letters')) (result.words[cli] ??= []).push(word.textContent);
        const box = word.getBoundingClientRect();
        if (word.scrollWidth > word.clientWidth + 1 && getComputedStyle(word).display !== 'inline') result.wrong.push(`${cli}: cut off`);
        // The office's boards let the mouse through to the 3D picture under them: what is on top cannot be asked there.
        for (const at of word.matches('.office-board__word') ? [] : [box.x + 2, box.right - 2]) {
          const top = document.elementFromPoint(at, box.y + box.height / 2);
          if (box.y < innerHeight && box.x >= 0 && top && top !== word && !top.contains(word) && !word.contains(top)) result.wrong.push(`${cli}: "${word.textContent}" is covered by ${top.className || top.tagName}`);
        }
        // Readable: its colour against the first solid ground under it (4.5:1).
        const rgb = (colour) => {
          const paint = document.createElement('canvas').getContext('2d', { willReadFrequently: true });
          paint.fillStyle = colour;
          paint.fillRect(0, 0, 1, 1);
          return [...paint.getImageData(0, 0, 1, 1).data];
        };
        const light = ([r, g, b]) => [r, g, b].map((one) => one / 255).map((one) => (one <= 0.04045 ? one / 12.92 : ((one + 0.055) / 1.055) ** 2.4)).reduce((sum, one, index) => sum + one * [0.2126, 0.7152, 0.0722][index], 0);
        let ground = word;
        while (ground && rgb(getComputedStyle(ground).backgroundColor)[3] < 255) ground = ground.parentElement;
        const [dark, bright] = [light(rgb(getComputedStyle(word).color)), light(ground ? rgb(getComputedStyle(ground).backgroundColor) : [255, 255, 255])].sort((a, b) => a - b);
        if ((bright + 0.05) / (dark + 0.05) < 4.5) result.wrong.push(`${cli}: "${word.textContent}" is hard to read (${((bright + 0.05) / (dark + 0.05)).toFixed(1)}:1)`);
        // Inside what it belongs to: a card of 請人進來, a board of the office.
        const holder = word.closest('[data-testid^="cast-card-"], .office-board')?.getBoundingClientRect();
        if (holder && (box.x < holder.x || box.right > holder.right || box.y < holder.y || box.bottom > holder.bottom)) result.wrong.push(`${cli}: "${word.textContent}" sticks out`);
        if (box.x < 0 || box.right > innerWidth) result.wrong.push(`${cli}: "${word.textContent}" leaves the window`);
        // On a member's card the label may stand on the portrait, never on the member's own name.
        const name = word.closest('[data-testid="member-select"]')?.querySelector('[data-testid="member-name-label"]')?.getBoundingClientRect();
        if (name && box.x < name.right && name.x < box.right && box.y < name.bottom && name.y < box.bottom) result.wrong.push(`${cli}: "${word.textContent}" on the member's name`);
      }
    }
    return result;
  }, inside);

/** One place: the CLIs named get their word (or only lose the logo where the name stands beside it), the others keep the logo. */
async function check(where, inside, names, { beside = false, clis = CLIS } = {}) {
  const seen = await look(inside);
  for (const cli of clis) {
    if (names.includes(cli)) {
      assert.equal(seen.logos[cli] ?? 0, 0, `${where}: no logo of ${cli}: ${JSON.stringify(seen)}`);
      if (beside) assert.equal(seen.words[cli], undefined, `${where}: the name of ${cli} stands there already: ${JSON.stringify(seen)}`);
      else assert.ok(seen.words[cli]?.every((word) => word === WORD[cli]), `${where}: the name of ${cli}: ${JSON.stringify(seen)}`);
    } else {
      assert.ok(seen.logos[cli] > 0, `${where}: the logo of ${cli}: ${JSON.stringify(seen)}`);
      assert.equal(seen.words[cli], undefined, `${where}: no word for ${cli}: ${JSON.stringify(seen)}`);
    }
  }
  assert.deepEqual([seen.wrong, seen.broken], [[], []], where);
}

/** The top bar's rings: none is empty, each has its logo or its letters inside it, its rings when there are numbers, and its card on hover. */
async function rings(where, names, numbers) {
  const seen = await $('quota-bars').locator('.usage-quota').evaluateAll((all) => all.map((one) => {
    const ring = one.querySelector('.usage-ring').getBoundingClientRect();
    const inside = one.querySelector('.usage-ring__coin').firstElementChild;
    const box = inside?.getBoundingClientRect();
    return { cli: one.dataset.cli, letters: inside?.matches('.cli-letters') ? inside.textContent : null, logo: inside?.matches('img.cli-logo') === true && inside.naturalWidth > 0, inside: !!box && box.width > 5 && box.x >= ring.x + 5 && box.right <= ring.right - 5, meters: [...one.querySelectorAll('[role="meter"]')].filter((meter) => meter.checkVisibility() && meter.getBoundingClientRect().width > 20).length };
  }));
  assert.deepEqual(seen, CLIS.map((cli) => ({ cli, letters: names.includes(cli) ? LETTERS[cli] : null, logo: !names.includes(cli), inside: true, meters: numbers ? 2 : 0 })), `${where}: no ring is empty`);
  if (!numbers) return;
  for (const cli of CLIS) {
    const quota = page.locator(`[data-testid="quota"][data-cli="${cli}"]`);
    await quota.locator('.usage-ring').hover();
    await quota.locator('[data-testid="quota-card"]').waitFor({ state: 'visible', timeout: 3000 });
    assert.match(await quota.locator('[data-testid="quota-card"]').innerText(), new RegExp(`^${WORD[cli]}[^]*%`), `${where}: the card names ${cli} and has its numbers`);
  }
  await page.mouse.move(0, 0);
}

async function round(names, label, pictures, numbers = false) {
  byName(names);
  const home = path.join(work, label);
  const game = path.join(home, 'projects', '城堡遊戲');
  mkdirSync(game, { recursive: true });
  const hers = path.join(home, 'outside');
  mkdirSync(hers);
  const profile = path.join(home, 'profile');
  mkdirSync(profile);
  writeFileSync(path.join(profile, 'settings.jsonc'), JSON.stringify({ 'cli.claudeCodePath': path.join(bin, 'claude.cmd'), 'cli.codexPath': path.join(bin, 'codex.cmd'), 'cli.antigravityPath': path.join(bin, 'agy.cmd'), 'language.interface': 'zh-TW' }));
  const env = { ...process.env, LOCALAPPDATA: path.join(home, 'localappdata') };
  for (const name of Object.keys(env)) if (name.toUpperCase() === 'PATH') env.PATH = `${bin};${env[name]}`;
  for (const name of Object.keys(env)) if (name.toUpperCase() === 'PATH' && name !== 'PATH') delete env[name];
  delete env.ELECTRON_RENDERER_URL;
  app = await electron.launch({ executablePath: createRequire(import.meta.url)('electron'), args: [copy, `--profile=${profile}`], env, timeout: 60_000 });
  page = await app.firstWindow({ timeout: 30_000 });
  await live();
  await width(1366);
  const access = await page.evaluate(() => window.ludynShell.getApiAccess());
  const api = async (method, route, body) => {
    const response = await fetch(access.baseUrl + route, { method, headers: { Authorization: `Bearer ${access.token}`, 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
    assert.ok(response.ok, `${method} ${route}: ${response.status}`);
    return response.json();
  };
  const projectId = (await api('POST', '/projects', { folderPath: game })).id;
  for (const [roleId, cli, name] of [['assistant', 'claude-code', '小橘'], ['engineer', 'codex', '阿碼'], ['artist', 'antigravity', '彩芽']]) await api('POST', `/projects/${projectId}/members`, { roleId, cli, name });
  // Numbers for all three without a real CLI: the window is answered with them in place of LUDYN's own (empty) answer.
  if (numbers) await page.route(/\/usage$/, (route) => route.fulfill({ status: 200, contentType: 'application/json', headers: { 'Access-Control-Allow-Origin': '*' }, body: JSON.stringify({ projects: [], notices: [], quotas: CLIS.map((cli, index) => ({ cli, signIn: '', signInName: null, noQuota: false, at: new Date().toISOString(), fiveHour: { usedPercent: [35, 82, 60][index], resetsAt: new Date(Date.now() + 7_200_000).toISOString() }, sevenDay: { usedPercent: [12, 45, 70][index], resetsAt: new Date(Date.now() + 86_400_000).toISOString() } })) }) }));
  await page.reload();
  await live();
  if (!(await $('project-list-page').isVisible())) await toProjects(page);
  await page.locator('[data-testid="project-cards"] > li').filter({ hasText: '城堡遊戲' }).locator('[data-testid="open-project"]').click();
  await $('workspace').waitFor({ timeout: 20_000 });
  await page.evaluate(() => document.fonts.ready);
  await $('quota-bars').waitFor();
  await page.waitForTimeout(500);

  await check('the top bar', '[data-testid="quota-bars"]', names);
  await rings('the top bar', names, numbers);
  await check('the crew list', '[data-testid="member-select"]', names);
  for (const wide of pictures ? [1366, 1024, 860] : [1366]) {
    await width(wide);
    await page.waitForTimeout(400);
    await check(`the top bar at ${wide}`, '[data-testid="quota-bars"]', names);
    const bar = await page.evaluate(() => {
      const bar = document.querySelector('[data-testid="masthead"]');
      const quotas = [...bar.querySelectorAll('.usage-quota')].map((one) => one.getBoundingClientRect());
      const kept = [...bar.querySelectorAll('button')].filter((one) => one.checkVisibility()).map((one) => ({ id: one.dataset.testid, right: one.getBoundingClientRect().right }));
      return { inside: bar.scrollWidth <= bar.clientWidth + 1 && kept.every((one) => one.right <= innerWidth + 1), apart: quotas.every((one, index) => index === 0 || one.x >= quotas[index - 1].right), kept };
    });
    assert.ok(bar.inside && bar.apart, `the top bar at ${wide} holds everything: ${JSON.stringify(bar)}`);
    await rings(`the top bar at ${wide}`, names, numbers);
    if (pictures) await shot(`${label}-1-crew-${wide}`);
    if (pictures && wide === 1366) {
      const bar = await $('masthead').boundingBox();
      await page.screenshot({ path: path.join(shotsDir, `${label}-1-topbar.png`), clip: { x: bar.x + bar.width - 540, y: bar.y, width: 540, height: bar.height } });
      await page.locator('[data-testid="quota"][data-cli="codex"] .usage-ring').hover();
      await page.waitForTimeout(300);
      await page.screenshot({ path: path.join(shotsDir, `${label}-1-topbar-hover.png`), clip: { x: bar.x + bar.width - 540, y: bar.y, width: 540, height: 190 } });
      await page.mouse.move(0, 0);
    }
  }
  await width(1366);
  if (pictures) {
    for (const [values, name] of [[{ 'appearance.theme': 'dark' }, 'dark'], [{ 'appearance.theme': 'light', 'language.interface': 'en' }, 'en']]) {
      await api('PATCH', '/settings', { values });
      await page.waitForTimeout(700);
      await check(`the crew list, ${name}`, '[data-testid="member-select"]', names);
      await check(`the top bar, ${name}`, '[data-testid="quota-bars"]', names);
      await shot(`${label}-2-${name}`);
    }
    await api('PATCH', '/settings', { values: { 'language.interface': 'zh-TW' } });
  }

  await $('show-office').click();
  await $('office-board-usage').waitFor({ timeout: 20_000 });
  await page.getByText('辦公室載入中').first().waitFor({ state: 'hidden', timeout: 60_000 });
  await page.waitForTimeout(1500);
  const board = await $('office-board-usage').boundingBox();
  await page.mouse.move(board.x + board.width / 2, board.y + board.height / 2);
  await page.waitForTimeout(800);
  await check('the office board', '[data-testid="office-board-usage"]', names);
  const bars = await $('office-board-usage').evaluate((one) => [...one.querySelectorAll('.office-board__track')].map((track) => track.offsetWidth));
  assert.ok(bars.length === 3 && bars.every((wide) => wide >= 90), `the bars keep a length to read: ${bars.join(', ')}`);
  const apart = await $('office-board-usage').evaluate((one) => [...one.querySelectorAll('.office-board__word')].every((word) => word.scrollWidth <= word.clientWidth && word.getBoundingClientRect().right <= word.nextElementSibling.getBoundingClientRect().x));
  assert.ok(apart, 'the office board: each name ends before its bar');
  await page.screenshot({ path: path.join(shotsDir, `${label}-3-office-board.png`) });
  await page.mouse.move(0, 0);
  await $('show-roster').click();

  await $('invite').click();
  await $('cast').waitFor();
  const cast = await look('[data-testid="cast"]');
  for (const cli of names) assert.equal(cast.logos[cli] ?? 0, 0, `the cast cards: ${JSON.stringify(cast)}`);
  assert.deepEqual([cast.wrong, cast.broken], [[], []], 'the cast cards');
  if (pictures) await shot(`${label}-4-cast`);
  await $('cast-card-engineer').click();
  await $('cast-adjust').click();
  await $('cast-adjust-form').waitFor();
  await check('the choice of a CLI', '[data-testid="cast-adjust-form"]', names, { beside: true });
  await page.keyboard.press('Escape');
  await $('cast').waitFor({ state: 'detached' });

  await $('open-outside').click();
  await $('outside').waitFor();
  await check('the member outside, her portrait', '.outside__portrait', names, { clis: ['claude-code'] });
  if (pictures) await shot(`${label}-5-outside`);
  await $('open-settings').click();
  await $('settings-page').waitFor();
  await $('settings-tab-crew').click();
  await $('cli-found').waitFor();
  await check('settings', '[data-testid="cli-found"]', names, { beside: true });
  const lines = await $('cli-found').locator('li').allInnerTexts();
  assert.ok(lines.length === 3 && lines.every((line, index) => line.includes(['Claude Code', 'Codex', 'Antigravity CLI'][index])), 'settings: each line still names its CLI');
  if (pictures) await shot(`${label}-6-settings`);
  await app.close();
  app = undefined;
}

let exitCode = 0;
try {
  await round([], 'logos', false, true);
  passed('as built: three logos in the top bar, the crew list, the office board, the cast, the outside column and the settings');
  for (const cli of CLIS) {
    await round([cli], `only-${cli}`, false);
    passed(`${WORD[cli]} by its name alone: its logo is nowhere, its name is readable, the other two keep their logos`);
  }
  await round(CLIS, 'names', true, true);
  passed('all three by their names: no logo anywhere; whole and on nothing else at 1366, 1024 and 860, dark, light and in English; every usage ring keeps its rings, with CC, Cx or AG inside, and its card on hover');
  console.log(`${step} steps passed. Pictures: ${shotsDir}`);
} catch (error) {
  exitCode = 1;
  console.error(error);
  if (page) await page.screenshot({ path: path.join(shotsDir, 'zz-failure.png') }).catch(() => undefined);
  console.error('FAILED');
} finally {
  await app?.close().catch(() => undefined);
  for (const made of [work, copy]) rmSync(made, { recursive: true, force: true, maxRetries: 5, retryDelay: 500 });
}
process.exit(exitCode);
