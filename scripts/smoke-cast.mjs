// Checks the cast screen in the window.
//
//   node scripts/smoke-cast.mjs                                         the compiled app in dist
//   node scripts/smoke-cast.mjs --exe out/LUDYN-win32-x64/LUDYN.exe     the packaged app
//   node scripts/smoke-cast.mjs --shots <folder>
//
// CLIs are stand-ins only, so no real Claude Code or Codex is started.

import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import os from 'node:os';
import path from 'node:path';
import { parseArgs } from 'node:util';
import { electron } from './lib/electron.mjs';
import { backToFirstScreen } from './lib/first-screen.mjs';

const root = path.resolve(import.meta.dirname, '..');
const { values: options } = parseArgs({ options: { exe: { type: 'string' }, shots: { type: 'string' } } });
const shotsDir = path.resolve(root, options.shots ?? path.join(os.tmpdir(), 'ludyn-cast-shots'));
mkdirSync(shotsDir, { recursive: true });
const workDir = mkdtempSync(path.join(os.tmpdir(), 'cast-smoke-'));
const profile = path.join(workDir, 'profile');
const projectDir = path.join(workDir, 'castle-game');
mkdirSync(projectDir, { recursive: true });
mkdirSync(profile, { recursive: true });

const fakeCli = path.join(root, 'tests', 'fixtures', 'fake-cli.mjs');
const bin = path.join(workDir, 'bin');
mkdirSync(bin);
// Only Claude Code is "installed" here: Codex is pointed at a file that does not exist.
writeFileSync(path.join(bin, 'claude.cmd'), ['@echo off', 'set "FAKECLI_PERSONA=claude"', `"${process.execPath}" "${fakeCli}" %*`, ''].join('\r\n'));
writeFileSync(path.join(profile, 'settings.jsonc'), JSON.stringify({ 'cli.claudeCodePath': path.join(bin, 'claude.cmd') }, null, 2));
const env = { ...process.env };
for (const name of Object.keys(env)) if (name.toUpperCase() === 'PATH') env.PATH = `${bin};${env[name]}`;
for (const name of Object.keys(env)) if (name.toUpperCase() === 'PATH' && name !== 'PATH') delete env[name];
env.LOCALAPPDATA = path.join(workDir, 'localappdata');
mkdirSync(env.LOCALAPPDATA, { recursive: true });
delete env.ELECTRON_RENDERER_URL;
const executablePath = options.exe ? path.resolve(root, options.exe) : createRequire(import.meta.url)('electron');
const args = [...(options.exe ? [] : [root]), `--profile=${profile}`];

let step = 0;
const passed = (condition, text) => console.log(`  ok ${String(++step).padStart(2)}  [${condition}] ${text}`);
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
async function until(read, accept, what, timeoutMs = 15_000) {
  const deadline = Date.now() + timeoutMs;
  let last;
  do {
    last = await read();
    if (accept(last)) return last;
    await sleep(150);
  } while (Date.now() < deadline);
  throw new Error(`Timed out waiting for ${what}. Last: ${JSON.stringify(last)?.slice(0, 400)}`);
}

let app;
let page;
let access;
const $ = (testId) => page.locator(`[data-testid="${testId}"]`);
const shot = (name) => page.screenshot({ path: path.join(shotsDir, `${name}.png`) });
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

let exitCode = 0;
try {
  app = await electron.launch({ executablePath, args, env });
  page = await app.firstWindow();
  await page.locator('[data-testid="connection"][data-state="live"][data-ready="true"]').waitFor({ timeout: 20_000 });
  await page.evaluate(() => document.fonts.ready);
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setBounds({ x: 20, y: 10, width: 1400, height: 1000 }));
  access = await page.evaluate(() => window.ludynShell.getApiAccess());
  await app.evaluate(({ dialog }, chosen) => {
    dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [chosen] });
  }, projectDir);
  await $('add-project').click();
  // The first screen seats a member by itself; it is removed so the first screen this smoke checks is back.
  await backToFirstScreen(page);
  const project = (await api('GET', '/projects')).items[0];
  // One member already, so the left column shows "請人進來".
  await api('POST', `/projects/${project.id}/members`, { roleId: 'assistant', cli: 'claude-code', name: '霧莉' });
  await $('invite').waitFor();

  console.log('The cast screen');
  let clicks = 0;
  await $('invite').click();
  clicks += 1;
  await $('cast').waitFor();
  const cards = await page.locator('[data-testid^="cast-card-"]').evaluateAll((all) => all.map((card) => card.getAttribute('data-testid').slice('cast-card-'.length)));
  assert.deepEqual(cards, ['assistant', 'designer', 'engineer', 'tech-artist', 'artist', 'balancer', 'tester', 'sound-designer', 'writer', 'localizer', 'producer', 'custom']);
  passed('cast 1', 'the preset cards and the blank one last');
  assert.match(await $('cast-card-engineer').innerText(), /栩行[\s\S]*程式[\s\S]*先讓它能跑[\s\S]*sonnet[\s\S]*高/);
  // The CLI is the maker's logo, its name as the image's alt.
  assert.equal(await $('cast-card-engineer').locator('[data-testid="cli-logo"]').getAttribute('alt'), 'Claude Code');
  assert.match(await $('cast-delivery').innerText(), /交件預設一定要附圖[\s\S]*才可以不附，而且要在 `?no_picture`? 寫原因/, 'the delivery rule as members are told it');
  passed('cast 1', 'a card shows the name, the job, the one-line specialty and the CLI, model and effort badges');
  await shot('01-cast-row');

  await $('cast-card-designer').click();
  const details = await $('cast-details').innerText();
  assert.match(details, /性格[\s\S]*待確認[\s\S]*好奇/);
  assert.match(details, /工作範圍[\s\S]*交件規定[\s\S]*怎麼用 LUDYN[\s\S]*Skill[\s\S]*內文之後補/);
  passed('cast 1', "the designer's personality shows its current value marked 待確認; scope, delivery, LUDYN and skills are there");
  await shot('02-designer-details');
  await $('cast-card-balancer').click();
  assert.match(await $('cast-look').innerText(), /外觀[\s\S]*待確認[\s\S]*算尺[\s\S]*#22493B/);
  passed('cast', 'the look is shown as data, marked 待確認; the portrait is the existing one');
  await shot('03-balancer-look');

  console.log('Take this one: three clicks');
  await $('cast-card-tester').click();
  clicks += 1;
  await $('cast-take').click();
  clicks += 1;
  await $('cast').waitFor({ state: 'detached' });
  const tester = await until(async () => (await api('GET', `/projects/${project.id}/members`)).items.find((member) => member.roleId === 'tester'), Boolean, 'the tester to be added');
  assert.equal(clicks, 3);
  assert.equal(tester.name, '千螢');
  assert.equal(tester.cli, 'claude-code');
  assert.equal(tester.model, 'sonnet');
  assert.equal(tester.effort, 'medium');
  passed('cast 2', `"Invite" → the tester's card → "Take this one" is ${clicks} clicks; 千螢 is added with the suggested CLI, model and effort`);
  await shot('04-after-take');

  console.log('The four newest members (05-roles 補記：四位成員)');
  const setWindow = (width, height) => app.evaluate(({ BrowserWindow }, size) => BrowserWindow.getAllWindows()[0].setBounds({ x: 0, y: 0, ...size }), { width, height });
  await setWindow(1366, 768);
  // Asked of the window itself: the page's outerWidth counts Windows' unseen frame too (1382).
  await until(() => app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].getBounds().width), (width) => width === 1366, 'the window at 1366 wide');
  let newClicks = 0;
  await $('invite').click();
  newClicks += 1;
  await $('cast').waitFor();
  const seen = await page.evaluate(() => {
    const dialog = document.querySelector('[data-testid="cast"]');
    const box = dialog.getBoundingClientRect();
    const inside = (element) => {
      const at = element.getBoundingClientRect();
      const top = document.elementFromPoint(at.x + at.width / 2, at.bottom - 4);
      return at.left >= box.left && at.right <= box.right && at.top >= Math.max(0, box.top) && at.bottom <= Math.min(window.innerHeight, box.bottom) && (element === top || element.contains(top));
    };
    const cards = [...document.querySelectorAll('[data-testid^="cast-card-"]')];
    const row = document.querySelector('[data-testid="cast-row"]');
    return { cards: cards.length, hidden: cards.filter((card) => !inside(card)).map((card) => card.dataset.testid), take: inside(document.querySelector('[data-testid="cast-take"]')), sideways: row.scrollWidth - row.clientWidth, scrolled: dialog.scrollTop };
  });
  await shot('05-cast-1366x768');
  assert.deepEqual(seen, { cards: cards.length, hidden: [], take: true, sideways: 0, scrolled: 0 });
  passed('cast 7.1-1', `at 1366×768 all ${seen.cards} cards and "Take this one" show without scrolling`);
  for (const [id, name, job] of [['sound-designer', '汐音', '音效'], ['writer', '文緒', '敘事'], ['localizer', '渡里', '在地化'], ['producer', '朔真', '製作']]) {
    const text = await $(`cast-card-${id}`).innerText();
    assert.deepEqual(text.split('\n').map((line) => line.trim()).filter(Boolean).slice(0, 2), [name, job], id);
    const face = $(`cast-card-${id}`).locator('.cast__face');
    assert.equal(await face.getAttribute('data-head'), id, `${id}: its own portrait`);
    assert.ok(await face.evaluate((img) => img.complete && img.naturalWidth === 512), `${id}: the picture is loaded`);
  }
  await $('cast-card-sound-designer').click();
  newClicks += 1;
  assert.match(await $('cast-details').innerText(), /性格[\s\S]*剛剛那聲不對[\s\S]*工作範圍[\s\S]*交件規定[\s\S]*怎麼用 LUDYN[\s\S]*外觀[\s\S]*音叉髮夾/);
  assert.equal(await $('cast-portrait-to-come').count(), 0, 'the portrait is there');
  assert.equal(await $('cast-details').locator('.cast__pending').count(), 0, 'nothing here waits for the user');
  await shot('06-sound-designer');
  await $('cast-take').click();
  newClicks += 1;
  await $('cast').waitFor({ state: 'detached' });
  const sound = await until(async () => (await api('GET', `/projects/${project.id}/members`)).items.find((member) => member.roleId === 'sound-designer'), Boolean, 'the sound designer to be added');
  assert.equal(newClicks, 3);
  assert.equal(sound.name, '汐音');
  passed('cast 3', `their own portraits, the name and the job, nothing still to come; 汐音 comes in with ${newClicks} clicks`);
  await shot('07-sound-designer-seated');
  await setWindow(1400, 1000);

  console.log('Adjust and save as my preset');
  await $('invite').click();
  await $('cast-card-balancer').click();
  await $('cast-adjust').click();
  await $('cast-adjust-form').waitFor();
  await $('cast-edit-scope').fill('只管金幣的產出與花費。');
  assert.equal(await $('cast-edit-personality').inputValue(), '', 'a preset with no character');
  await $('cast-edit-personality').fill('句子短。');
  await shot('08-adjust');
  await $('cast-save-mine').click();
  await $('cast-notice').waitFor();
  const saved = (await api('GET', '/roles')).items.find((role) => role.kind === 'custom' && role.listed);
  assert.ok(saved, 'a listed custom role');
  assert.equal(saved.scope, '只管金幣的產出與花費。');
  assert.equal(saved.personality, '句子短。');
  const after = await page.locator('[data-testid^="cast-card-"]').evaluateAll((all) => all.map((card) => card.getAttribute('data-testid').slice('cast-card-'.length)));
  assert.deepEqual(after.slice(-2), [saved.id, 'custom'], 'my preset after the presets, the blank one still last');
  passed('cast 3', 'every field can be changed; "Save as my preset" puts it after the presets and before the blank one');
  await shot('09-saved-preset');
  await $('cast-take').click();
  await $('cast').waitFor({ state: 'detached' });
  const counter = await until(async () => (await api('GET', `/projects/${project.id}/members`)).items.find((member) => member.roleId === saved.id), Boolean, 'the adjusted member');
  assert.equal(counter.name, '秤月');
  passed('cast 1', `the saved preset is taken as is: ${counter.name} uses it`);

  // A role of the user's own with the title of one of LUDYN's says whose it is, on its card and in the menus (gdo-integration).
  const sameName = await api('POST', '/roles', { title: '音效', specialty: '只做介面的聲音', instructions: '只做介面的聲音。', avatar: 'custom' });
  await $('invite').click();
  await $('cast').waitFor();
  await $(`cast-card-${sameName.id}`).scrollIntoViewIfNeeded();
  assert.equal((await $(`cast-card-${sameName.id}`).locator('.cast__job').innerText()).replace(/\s+/g, ''), '音效你的');
  const marked = await page.locator('[data-testid^="cast-card-"]').evaluateAll((all) => all.filter((card) => card.querySelector('[data-testid="role-yours"]')).map((card) => card.dataset.testid.slice('cast-card-'.length)));
  assert.deepEqual(marked.sort(), [saved.id, sameName.id].sort(), 'my 數值 saved above and my 音效; none of LUDYN\'s own');
  await shot('10-same-title');
  passed('同名職位', '「你的」 only on the user\'s own 數值 and 音效');

  // The same four in English, at the size of a small laptop.
  await page.keyboard.press('Escape');
  await $('cast').waitFor({ state: 'detached' });
  await setWindow(1366, 768);
  await api('PATCH', '/settings?scope=global', { values: { 'language.interface': 'en' } });
  await page.locator('html[lang="en"]').waitFor();
  await $('invite').click();
  await $('cast').waitFor();
  for (const [id, name, job] of [['sound-designer', 'Shione', 'Sound Designer'], ['writer', 'Fumio', 'Narrative Designer'], ['localizer', 'Watari', 'Localization'], ['producer', 'Sakuma', 'Producer']]) {
    await until(async () => (await $(`cast-card-${id}`).innerText()).split('\n').map((line) => line.trim()).filter(Boolean).slice(0, 2), (two) => two[0] === name && two[1] === job, `${name}, ${job}`);
    assert.equal(await $(`cast-card-${id}`).locator('.cast__face').getAttribute('data-head'), id, `${id}: its own portrait`);
    const cut = await $(`cast-card-${id}`).evaluate((card) => [...card.querySelectorAll('.cast__name, .cast__job')].some((line) => line.scrollWidth > line.clientWidth + 1));
    assert.equal(cut, false, `${id}: the name and the job are not cut`);
  }
  await $('cast-card-writer').click();
  assert.match(await $('cast-details').innerText(), /gentle, and keeps asking[\s\S]*wine-red hair/);
  await shot('11-english');
  passed('四位成員', 'in English: the names, the jobs and the portraits at 1366×768');
} catch (error) {
  exitCode = 1;
  console.error(error);
  await shot('failed').catch(() => undefined);
} finally {
  await app?.close().catch(() => undefined);
}
console.log(exitCode === 0 ? `All ${step} checks passed. Screenshots: ${shotsDir}` : 'FAILED');
process.exit(exitCode);
