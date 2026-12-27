// A packaged LUDYN used as a friend uses it the first time: opened, a project added, a member invited and written to, the
// work board, a fix note, the team board, My Desk, closed and opened again. With the mouse and keyboard, in Chinese.
//
//   node scripts/smoke-walk.mjs --exe <folder>/LUDYN.exe --shots <folder>
//   --no-updates   this build has no key for new versions: 關於 must say so
//
// The CLIs are stand-ins and everything is in a temporary folder. It also looks at what LUDYN leaves outside its own
// folder: the Start menu must be as it was, and nothing may be in %LOCALAPPDATA% (a temporary one here).

import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import os from 'node:os';
import path from 'node:path';
import { parseArgs } from 'node:util';
import { electron } from './lib/electron.mjs';

const root = path.resolve(import.meta.dirname, '..');
const { values: options } = parseArgs({ options: { exe: { type: 'string' }, shots: { type: 'string' }, 'no-updates': { type: 'boolean' } } });
const work = mkdtempSync(path.join(os.tmpdir(), 'ludyn-walk-'));
const shots = path.resolve(root, options.shots ?? path.join(work, 'shots'));
const [profile, bin, game, local] = ['data', 'bin', '我的遊戲', 'local'].map((name) => path.join(work, name));
for (const folder of [shots, profile, bin, game, local]) mkdirSync(folder, { recursive: true });
for (const name of ['claude', 'codex', 'agy']) writeFileSync(path.join(bin, `${name}.cmd`), ['@echo off', `set "FAKECLI_PERSONA=${name}"`, `"${process.execPath}" "${path.join(root, 'tests', 'fixtures', 'fake-cli.mjs')}" %*`, ''].join('\r\n'));
writeFileSync(path.join(profile, 'settings.jsonc'), JSON.stringify({ 'language.interface': 'zh-TW', 'outside.folder': path.join(work, 'outside'), 'cli.claudeCodePath': path.join(bin, 'claude.cmd'), 'cli.codexPath': path.join(bin, 'codex.cmd') }));
const git = (...args) => execFileSync('git', args, { cwd: game, stdio: ['ignore', 'pipe', 'ignore'] });
git('init', '-q', '-b', 'main');
git('config', 'user.name', 'walk');
git('config', 'user.email', 'walk@example.invalid');
writeFileSync(path.join(game, 'README.md'), '# 我的遊戲\n');
git('add', '.');
git('commit', '-q', '-m', 'start');

const env = { ...process.env, LOCALAPPDATA: local };
for (const name of Object.keys(env)) if (/^LUDYN_|^ELECTRON_RENDERER_URL$/.test(name)) delete env[name];
const pathName = Object.keys(env).find((name) => name.toUpperCase() === 'PATH');
env[pathName] = `${bin};${env[pathName]}`;

/** Every shortcut in the user's Start menu, by its content. Only names and hashes: nothing is opened. */
const startMenu = () => {
  const folder = path.join(process.env.APPDATA, 'Microsoft', 'Windows', 'Start Menu', 'Programs');
  return readdirSync(folder, { recursive: true }).filter((name) => statSync(path.join(folder, name)).isFile()).sort().map((name) => `${name} ${createHash('sha256').update(readFileSync(path.join(folder, name))).digest('hex')}`);
};
const menuBefore = startMenu();

let step = 0;
const passed = (text) => console.log(`  ok ${String(++step).padStart(2)}  ${text}`);
async function until(read, what, timeoutMs = 20_000) {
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
let api;
const $ = (id) => page.locator(`[data-testid="${id}"]`);
const shot = async (name) => (await page.waitForTimeout(500), await page.screenshot({ path: path.join(shots, `${name}.png`) }));
async function open() {
  app = await electron.launch({ executablePath: options.exe ? path.resolve(root, options.exe) : createRequire(import.meta.url)('electron'), args: [...(options.exe ? [] : [root]), `--profile=${profile}`], env, timeout: 60_000 });
  page = await app.firstWindow({ timeout: 30_000 });
  await page.locator('[data-testid="connection"][data-state="live"][data-ready="true"]').waitFor({ timeout: 30_000 });
  await $('splash').waitFor({ state: 'detached', timeout: 15_000 });
  const access = await page.evaluate(() => window.ludynShell.getApiAccess());
  // Only to look at what the clicks did.
  api = async (route) => (await fetch(access.baseUrl + route, { headers: { Authorization: `Bearer ${access.token}` } })).json();
}

let failed = null;
try {
  await open();
  await $('add-project').waitFor();
  await shot('01-first-opening');
  passed('opened for the first time: no question, no key, a button to add a project');

  await app.evaluate(({ dialog }, folder) => void (dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [folder] })), game);
  await $('add-project').click();
  await $('workspace').waitFor();
  const project = (await api('/projects')).items[0];
  passed(`the project 「${project.name}」 added`);

  await $('invite').first().click();
  await $('cast').waitFor();
  await $('cast-card-artist').click();
  await shot('02-choosing-a-member');
  await $('cast-take').click();
  await $('cast').waitFor({ state: 'detached' });
  const artist = await until(async () => (await api(`/projects/${project.id}/members`)).items.find((one) => one.roleId === 'artist'), 'the artist');
  await page.locator(`[data-testid="lineup"] [data-member="${artist.id}"] [data-testid="member-select"]`).click();
  const pane = page.locator(`[data-testid="pane"][data-member="${artist.id}"]`);
  await pane.locator('[data-testid="composer-box"]').fill('先看一下專案');
  await pane.locator('[data-testid="composer-send"]').click();
  await until(async () => (await api(`/members/${artist.id}`)).now.running, 'the member to start');
  await pane.getByText('FAKE claude', { exact: false }).first().waitFor({ timeout: 20_000 });
  await shot('03-a-member-at-work');
  passed(`${artist.name} invited, written to, and started (a stand-in CLI)`);

  await $('open-progress').click();
  await $('progress-tab-work').click();
  await page.locator('[data-testid="progress-page"][data-tab="work"][data-ready="true"]').waitFor();
  await $('work-col-add').first().click();
  await $('work-add-text').fill('箱子打開的聲音');
  await $('work-add-send').click();
  const card = () => page.locator('[data-testid="work-card"]', { hasText: '箱子打開的聲音' }).first();
  await card().waitFor();
  await $('work-add-text').press('Escape');
  await shot('04-work-board');
  passed('a card on the work board');

  await page.keyboard.press('F9');
  await $('fix-note-view').waitFor({ timeout: 10_000 });
  await $('fix-note-layer').focus();
  for (const key of ['ArrowLeft', 'ArrowUp', 'Enter', 'ArrowRight', 'ArrowRight', 'ArrowDown', 'ArrowDown', 'Enter']) await page.keyboard.press(key);
  await $('fix-note-mark-words').waitFor();
  await page.keyboard.type('這裡的字可以再大一點');
  assert.equal(await $('fix-note-send').count(), 0, 'nowhere to send it, so no 送出');
  await shot('05-fix-note');
  await $('fix-note-keep').click();
  await $('fix-note-said').waitFor();
  assert.match(await $('fix-note-said').innerText(), /存在這台電腦/);
  passed('a fix note taken with F9: no 送出, and it says it is kept on this computer');

  await $('open-team-board').click();
  await $('team-my-name').fill('阿明');
  await $('team-found-button').click();
  await until(async () => (await api(`/projects/${project.id}/team`)).me.joined, 'the team', 30_000);
  await $('team-list').or($('team-board')).first().waitFor();
  await shot('06-team-board');
  passed('a team started on the team board');

  await $('open-desk').click();
  await page.waitForTimeout(3000);
  await shot('07-my-desk');
  passed('My Desk opened');

  await $('open-settings').first().click();
  await $('settings-tab-about').click();
  await $('about').waitFor();
  assert.equal(await $('settings-tab-phone').count(), 0);
  if (options['no-updates']) assert.match(await $('about-no-updates').innerText(), /不會檢查新版/);
  await shot('08-about');
  await $('settings-tab-fixNotes').click();
  await page.getByText('只存在這台電腦', { exact: false }).first().waitFor();
  await shot('09-fix-notes');
  passed('關於 and the list of fix notes say what this copy does not do');

  await app.close();
  await open();
  const again = $('open-project').first();
  await again.or($('workspace')).first().waitFor();
  if (await again.isVisible()) await again.click();
  await $('workspace').waitFor();
  assert.ok((await api(`/projects/${project.id}/members`)).items.some((one) => one.id === artist.id));
  await $('open-progress').click();
  await $('progress-tab-work').click();
  await card().waitFor();
  await $('open-team-board').click();
  await $('team-board').waitFor();
  await until(async () => (await api(`/projects/${project.id}/team`)).me.joined, 'the team', 30_000);
  // Who ran and stopped is seen at once: their own face, grey and faint, inside the frame; nobody's is an empty square.
  const faceOf = () => page.evaluate((id) => {
    const inside = [...document.querySelectorAll(`[data-testid="lineup"] [data-member="${id}"] :is(img.pose__face, .member__art img)`)].filter((one) => one.checkVisibility({ visibilityProperty: true }) && one.complete && one.naturalWidth > 0 && one.getBoundingClientRect().width > 20);
    const looks = inside.map((one) => [one, one.parentElement].map((each) => getComputedStyle(each)));
    return { pictures: inside.length, head: inside[0]?.dataset.head ?? null, grey: looks.length > 0 && looks.every((both) => both.some((each) => each.filter.includes('grayscale'))), faint: looks.length > 0 && looks.every((both) => both.some((each) => each.filter.includes('contrast'))) };
  }, artist.id);
  await page.locator(`[data-testid="lineup"] [data-member="${artist.id}"] [data-situation="away"]`).first().waitFor();
  await until(async () => (await faceOf()).pictures > 0, 'the face of the member who ran before').catch(() => undefined);
  const { pictures, ...look } = await faceOf();
  assert.ok(pictures > 0, 'a picture in the frame of a member who ran and stopped');
  assert.deepEqual(look, { head: 'artist', grey: true, faint: true });
  await shot('10-opened-again');
  await app.close();
  passed('closed and opened again: the project, the member (their own face, grey and faint), the card and the team are there');

  assert.deepEqual(startMenu(), menuBefore);
  assert.deepEqual(readdirSync(local).filter((name) => /ludyn/i.test(name)), []);
  assert.equal(existsSync(path.join(work, 'outside')), false);
  passed('outside its own folder: the Start menu is as it was, nothing of LUDYN is in %LOCALAPPDATA%');
  console.log(`In its folder: ${readdirSync(profile).sort().join(', ')}`);
  console.log(`In the project: ${readdirSync(game).sort().join(', ')}; git: ${git('for-each-ref', '--format=%(refname)').toString().trim().split('\n').join(', ')}; not committed: ${git('status', '--short').toString().trim() || 'nothing'}`);
} catch (error) {
  failed = error;
  console.error(error);
  await page?.screenshot({ path: path.join(shots, 'failed.png') }).catch(() => undefined);
  await app?.close().catch(() => undefined);
}
if (!failed) rmSync(work, { recursive: true, force: true, maxRetries: 5 });
console.log(failed ? `FAILED (kept: ${work})` : `${step} steps passed. Pictures: ${shots}`);
process.exit(failed ? 1 : 0);
