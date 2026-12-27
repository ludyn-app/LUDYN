// The project folder stays clean 專案資料夾保持乾淨, in the real window: a new project in git, and everything LUDYN does with it
// (members, quests, a pasted picture, a turn-in, a fix note, the board, a team, work handed out by role, the design doc,
// the GDD, the game's text, art references) from the first member until LUDYN is closed. Before and after, the folder's
// files, git status and .git/info/exclude are the same. Then a Codex member, who is asked first; what an earlier LUDYN
// left, listed and moved when the user presses; and a project removed.
//
//   node scripts/smoke-clean-project.mjs --shots <folder>
//
// The CLIs are stand-ins that LUDYN really starts. No model is called. Everything is in a temporary folder.

import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { parseArgs } from 'node:util';
import { makePicture } from '../tests/fixtures/picture.mjs';
import { electron } from './lib/electron.mjs';

const root = path.resolve(import.meta.dirname, '..');
const { values: options } = parseArgs({ options: { shots: { type: 'string' }, demo: { type: 'boolean' } } });
const shotsDir = path.resolve(root, options.shots ?? path.join(os.tmpdir(), 'ludyn-clean-screens'));
mkdirSync(shotsDir, { recursive: true });
rmSync(path.join(shotsDir, 'zz-failure.png'), { force: true });
const work = mkdtempSync(path.join(os.tmpdir(), 'ludyn-clean-smoke-'));
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
let step = 0;
const passed = (text) => console.log(`  ok ${String(++step).padStart(2)}  ${text}`);

const folder = path.join(work, '城堡遊戲');
mkdirSync(folder, { recursive: true });
makePicture(folder, 'proof.png');
const profile = path.join(work, 'profile');
mkdirSync(profile);
const bin = path.join(work, 'bin');
mkdirSync(bin);
writeFileSync(path.join(bin, 'claude.cmd'), ['@echo off', 'set "FAKECLI_PERSONA=claude"', `"${process.execPath}" "${path.join(root, 'tests', 'fixtures', 'fake-cli.mjs')}" %*`, ''].join('\r\n'));
writeFileSync(path.join(bin, 'codex.cmd'), ['@echo off', 'set "FAKECLI_PERSONA=codex"', `"${process.execPath}" "${path.join(root, 'tests', 'fixtures', 'fake-cli.mjs')}" %*`, ''].join('\r\n'));
writeFileSync(path.join(profile, 'settings.jsonc'), JSON.stringify({ 'language.interface': 'zh-TW', 'appearance.splash': false, 'cli.claudeCodePath': path.join(bin, 'claude.cmd'), 'cli.codexPath': path.join(bin, 'codex.cmd') }, null, 2));

// Git here, LUDYN's own included, knows nothing of the user's: no settings, no credential helper, no question for a
// password, and no protocol but a folder on this disk, so nothing can reach a real remote.
for (const name of ['GIT_ASKPASS', 'SSH_ASKPASS', 'GIT_SSH', 'GIT_SSH_COMMAND']) delete process.env[name];
Object.assign(process.env, { GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: 'NUL', GIT_TERMINAL_PROMPT: '0', GCM_INTERACTIVE: 'never', GIT_ALLOW_PROTOCOL: 'file' });

let app;
let page;
let access;
let projectId;
async function api(method, route, body) {
  const response = await fetch(access.baseUrl + route, { method, headers: { Authorization: `Bearer ${access.token}`, ...(body === undefined ? {} : { 'Content-Type': 'application/json' }) }, body: body === undefined ? undefined : JSON.stringify(body) });
  const text = await response.text();
  if (!response.ok) throw new Error(`${method} ${route} -> ${response.status} ${text}`);
  return text ? JSON.parse(text) : undefined;
}
const $ = (testId, within = page) => within.locator(`[data-testid="${testId}"]`);
const until = async (read, what, ms = 10_000) => {
  const end = Date.now() + ms;
  for (;;) {
    const got = await read();
    if (got) return got;
    if (Date.now() > end) throw new Error(`timed out: ${what}\n${await shape().catch(() => '')}`);
    await sleep(80);
  }
};
const size = async (width, height) => {
  await app.evaluate(({ BrowserWindow }, [w, h]) => BrowserWindow.getAllWindows()[0].setContentSize(w, h), [width, height]);
  await sleep(500);
};
const shot = async (name) => {
  await sleep(250);
  await page.screenshot({ path: path.join(shotsDir, `${name}.png`) });
};
const live = () => page.locator('[data-testid="connection"][data-state="live"][data-ready="true"]').waitFor({ timeout: 20_000 });
const dismissNotice = async () => {
  if ((await $('notice').count()) > 0) await $('notice').locator('.button--quiet').click();
};
async function start() {
  const env = { ...process.env, LOCALAPPDATA: path.join(work, 'localappdata') };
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
const toBoard = async () => {
  if ((await $('desk-close').count()) > 0) await $('desk-close').click();
  await $('open-crew').click();
  await $('open-progress').click();
  await $('progress-tab-work').click();
  await page.locator('[data-testid="progress-page"][data-tab="work"][data-ready="true"]').waitFor({ timeout: 15_000 });
};

const shape = () => page.locator('body').innerText().then((text) => text.slice(0, 1500));
const git = (cwd, ...args) => execFileSync('git', ['-c', 'credential.helper=', '-c', 'core.askPass=', '-c', 'user.name=t', '-c', 'user.email=t@example.com', ...args], { cwd, encoding: 'utf8', windowsHide: true });
/** Every file and folder of the project but git's own, what git says, and git's list of what to leave out. */
const looks = (at) => {
  const walk = (inside) => readdirSync(path.join(at, inside), { withFileTypes: true }).flatMap((one) => (inside === '' && one.name === '.git' ? [] : one.isDirectory() ? [`${path.join(inside, one.name)}\\`, ...walk(path.join(inside, one.name))] : [path.join(inside, one.name)]));
  const exclude = path.join(at, '.git', 'info', 'exclude');
  return { files: walk('').sort(), status: git(at, 'status', '--porcelain', '-uall'), exclude: existsSync(exclude) ? readFileSync(exclude, 'utf8') : '', branches: git(at, 'branch', '-a').trim() };
};
const report = [];
const same = (what, at, before) => {
  const now = looks(at);
  report.push(`== ${what}`, ...now.files, `git status: ${now.status.trim() || '(nothing)'}`, '');
  assert.deepEqual(now, before, what);
};
const member = {};
const quests = async () => (await api('GET', `/quests?projectId=${projectId}`)).items;
const turnIn = async (title, note) => {
  const quest = await until(async () => (await quests()).find((one) => one.title === title && !one.upNext && one.holderMemberId), `${title} reached its member`, 30_000);
  return (await api('POST', `/members/${quest.holderMemberId}/tools/hand_over`, { quest_id: quest.id, kind: 'done', note, files: ['proof.png'] })).result.result;
};
const openMember = async (name) => {
  if ((await $('open-crew').count()) > 0) await $('open-crew').click();
  await $('member-select').filter({ hasText: name }).first().click();
  await $('composer').waitFor();
};
/** A picture pasted into the message box, as from a screenshot. */
const paste = () =>
  page.evaluate((base64) => {
    const bytes = Uint8Array.from(atob(base64), (one) => one.charCodeAt(0));
    const clipboardData = new DataTransfer();
    clipboardData.items.add(new File([bytes], '截圖.png', { type: 'image/png' }));
    document.querySelector('[data-testid="composer"] textarea').dispatchEvent(new ClipboardEvent('paste', { clipboardData, bubbles: true, cancelable: true }));
  }, readFileSync(path.join(work, 'shot.png')).toString('base64'));

let exitCode = 0;
try {
  makePicture(work, 'shot.png');
  const bare = path.join(work, 'game.git');
  git(work, 'init', '-q', '--bare', '-b', 'main', bare);
  git(folder, 'init', '-q', '-b', 'main');
  mkdirSync(path.join(folder, 'src'));
  writeFileSync(path.join(folder, 'src', 'main.js'), '// 遊戲\n');
  git(folder, 'add', '-A');
  git(folder, 'commit', '-qm', 'first');
  git(folder, 'remote', 'add', 'origin', bare);
  git(folder, 'push', '-q', '-u', 'origin', 'main');
  const before = looks(folder);
  report.push('== before', ...before.files, `git status: ${before.status.trim() || '(nothing)'}`, '');

  await start();
  projectId = (await api('POST', '/projects', { folderPath: folder })).id;
  await api('PATCH', `/projects/${projectId}`, { name: '城堡遊戲', isOpen: true });
  await api('PATCH', '/workspace', { activeProjectId: projectId });
  for (const [name, roleId] of [['朔真', 'producer'], ['祈澄', 'designer'], ['栩行', 'engineer'], ['千螢', 'tester']]) member[name] = (await api('POST', `/projects/${projectId}/members`, { roleId, cli: 'claude-code', name })).id;
  await page.reload();
  await live();
  await dismissNotice();
  same('members invited', folder, before);

  // ---- a quest, a pasted picture, a turn-in ----
  await api('POST', `/members/${member['栩行']}/sessions`, { mode: 'fresh' });
  await openMember('栩行');
  await paste();
  await page.locator('[data-testid="composer"] img, [data-testid="composer-image"]').first().waitFor();
  const draft = await until(async () => ((one) => (one.images.length > 0 ? one : null))(await api('GET', `/members/${member['栩行']}/draft`)), 'the picture in the draft');
  assert.ok(draft.images[0].path.toLowerCase().startsWith(profile.toLowerCase()), draft.images[0].path);
  await page.locator('[data-testid="composer"] textarea').fill('照這張圖做門。');
  await shot('01-a-pasted-picture');
  await api('POST', `/members/${member['栩行']}/quests`, { title: '門會開', text: '按 E 打開。' });
  assert.equal(await turnIn('門會開', '好了'), 'on_boss_desk');
  same('a quest, a pasted picture and a turn-in', folder, before);
  passed('members, a quest, a picture pasted for a member and a turn-in: the project is as it was');

  // ---- a fix note about LUDYN itself ----
  await page.keyboard.press('F9');
  await $('fix-note-layer').waitFor({ timeout: 10_000 });
  await page.mouse.move(400, 300);
  await page.mouse.down();
  await page.mouse.move(600, 400, { steps: 5 });
  await page.mouse.up();
  await $('fix-note-mark-words').waitFor();
  await page.keyboard.type('too small');
  await $('fix-note-keep').click();
  await $('fix-note-said').waitFor({ timeout: 10_000 });
  assert.equal((await api('GET', '/fix-notes')).items.length, 1);
  same('a fix note', folder, before);
  passed('a fix note with a picture of the window: kept in the profile');

  // ---- the board and work handed out by role ----
  await api('PATCH', `/settings?scope=project:${projectId}`, { values: { 'dispatch.mode': 'auto' } });
  const { ids } = await api('POST', `/projects/${projectId}/work-items`, { titles: ['做一間商店'], about: '可以買道具。' });
  await api('POST', `/work-items/${ids[0]}/run`, {});
  await api('POST', `/members/${member['朔真']}/tools/work_propose`, { work_id: ids[0], parts: [{ title: '寫商店規則', role: 'designer', accept: '寫明價錢。' }] });
  assert.equal(await turnIn('寫商店規則', '一把劍 50 元。'), 'delivered');
  assert.equal(await turnIn('總結：做一間商店', '做好了。'), 'on_boss_desk');
  same('the board and work handed out by role', folder, before);
  passed('the work board and a plan handed out by role: the same');

  // ---- the design doc, the GDD, the game's text, art references: kept by LUDYN unless ticked ----
  await $('open-planning').click();
  await $('planning-tab-gdd').click();
  await $('gdd-create-open').click();
  await $('keep-where').waitFor();
  assert.equal(await $('keep-in-project').isChecked(), false);
  await shot('02-asked-where-to-keep-it');
  await $('gdd-create-go').click();
  await $('gdd-create').waitFor({ state: 'detached' });
  await api('POST', `/projects/${projectId}/design-doc`, { title: '城堡', chapters: [{ title: '商店' }] });
  await api('POST', `/projects/${projectId}/game-text`, { source: 'zh-TW', languages: ['en'] });
  const board = await api('POST', `/projects/${projectId}/art-boards`, { name: '角色', inProject: false });
  await api('POST', `/art-boards/${board.id}/refs`, { path: path.join(work, 'shot.png') });
  const kept = (await api('GET', `/projects/${projectId}/places`)).places.filter((one) => one.choosable && one.kind !== 'skills' && one.kind !== 'own-tools');
  assert.deepEqual(kept.map((one) => [one.kind, one.inProject, one.files > 0]), [['design-doc', false, true], ['gdd', false, true], ['game-text', false, true], ['art-reference', false, true]]);
  await sleep(2500);
  same('design doc, GDD, game text and art references', folder, before);
  passed('the design doc, the GDD, the game text and art references: made, and the project is as it was');

  // ---- a team ----
  await api('POST', `/projects/${projectId}/team/found`, { name: '阿明', send: true });
  await api('POST', `/projects/${projectId}/team/entries`, { kind: 'rule', title: '貼圖命名', text: '貼圖檔名一律 T_ 開頭' });
  const shared = path.join(profile, 'projects', projectId, 'shared', 'team');
  await until(() => existsSync(path.join(shared, 'common-ground.md')) && /T_/.test(readFileSync(path.join(shared, 'common-ground.md'), 'utf8')), 'the team files for members');
  same('a team', folder, before);
  passed('a team with a rule: members read it outside the project; the records are in a ref of their own, in no branch list');

  // ---- closed and opened ----
  await app.close();
  same('LUDYN closed', folder, before);
  await start();
  same('opened again', folder, before);
  assert.equal(await $('places-earlier').count(), 0, 'nothing to ask about');
  passed('closed and opened: not one file, no line in git status or .git/info/exclude');

  // ---- Codex: asked first ----
  member['卡珂'] = (await api('POST', `/projects/${projectId}/members`, { roleId: 'artist', cli: 'codex', name: '卡珂' })).id;
  await api('POST', `/members/${member['卡珂']}/sessions`, { mode: 'fresh' });
  await openMember('卡珂');
  await $('project-files-quiet').waitFor();
  await shot('03-codex-is-not-asked-about-hooks');
  await paste();
  await $('codex-ask').waitFor();
  await shot('04-codex-asked-first');
  same('a Codex member, before an answer', folder, before);
  await $('codex-ask-no').click();
  await $('codex-ask').waitFor({ state: 'detached' });
  same('a Codex member, after 先不要', folder, before);
  await paste();
  await $('codex-ask-yes').click();
  const forCodex = await until(async () => ((one) => (one.images.length > 0 ? one : null))(await api('GET', `/members/${member['卡珂']}/draft`)), 'the picture for Codex');
  assert.ok(forCodex.images[0].path.toLowerCase().startsWith(path.join(folder, '.ludyn', 'shared').toLowerCase()));
  assert.equal(looks(folder).status, '', 'out of git');
  await api('PUT', `/projects/${projectId}/places/codex`, { yes: false });
  same('the copies for Codex removed', folder, before);
  passed('a Codex member: asked before anything goes into the project; out of git after a yes; removed whole');

  // ---- what an earlier LUDYN left ----
  const old = path.join(work, '舊專案');
  mkdirSync(path.join(old, 'message-pictures'), { recursive: true });
  mkdirSync(path.join(old, '.ludyn', 'team'), { recursive: true });
  mkdirSync(path.join(old, 'art-reference'));
  git(old, 'init', '-q', '-b', 'main');
  makePicture(path.join(old, 'message-pictures'), '20261201120000-abcdef.png');
  makePicture(path.join(old, 'message-pictures'), '我的照片.png');
  writeFileSync(path.join(old, '.ludyn', 'team', 'roster.md'), '# Team list\n');
  writeFileSync(path.join(old, '.git', 'info', 'exclude'), '/message-pictures/\n/.ludyn/\n');
  writeFileSync(path.join(old, '.gitignore'), '/art-reference/\n');
  mkdirSync(path.join(old, '.ludyn', 'own-tools'));
  writeFileSync(path.join(old, '.ludyn', 'own-tools', 'a1b2c3.json'), JSON.stringify({ format: 'ludyn-own-tool/1', code: 'a1b2c3', name: 'Engine', description: '', kind: 'command', connection: { command: 'engine-bridge.exe', args: [], cwd: '', env: {} }, secretFields: {} }));
  makePicture(path.join(old, 'art-reference'), 'sources.png');
  writeFileSync(path.join(old, 'art-reference', 'sources.md'), '# Art references\n');
  projectId = (await api('POST', '/projects', { folderPath: old })).id;
  await api('PATCH', `/projects/${projectId}`, { name: '舊專案', isOpen: true });
  await api('PATCH', '/workspace', { activeProjectId: projectId });
  // As the upgrade marks a project that was in LUDYN before.
  await app.close();
  const db = new DatabaseSync(path.join(profile, 'state', 'studio.sqlite'));
  db.prepare("INSERT INTO project_places (project_id, kind, in_project) VALUES (?, 'earlier', 1)").run(projectId);
  db.close();
  await start();
  await $('places-earlier').waitFor();
  report.push('== an earlier project, before', ...looks(old).files, '');
  assert.equal(await page.locator('[data-testid="places-earlier-one"][data-kind="own-tools"] input').isChecked(), false, 'teammates have the tools from the repository: not ticked beforehand');
  assert.equal(await page.locator('[data-testid="places-earlier-one"][data-kind="pictures"] input').isChecked(), true);
  await shot('05-what-an-earlier-one-left');
  assert.ok(existsSync(path.join(old, 'message-pictures', '20261201120000-abcdef.png')), 'nothing moved by itself');
  await $('places-move').click();
  await $('places-moved').waitFor();
  await shot('06-moved');
  await $('places-later').click();
  const after = looks(old);
  report.push('== an earlier project, after the press', ...after.files, '');
  assert.deepEqual(after.files, ['.gitignore', '.ludyn\\', '.ludyn\\own-tools\\', '.ludyn\\own-tools\\a1b2c3.json', 'art-reference\\', 'art-reference\\sources.png', 'message-pictures\\', 'message-pictures\\我的照片.png']);
  assert.ok(existsSync(path.join(profile, 'projects', projectId, 'shared', 'message-pictures', '20261201120000-abcdef.png')));
  passed('what an earlier LUDYN left is listed, moves only when pressed, and files it does not know stay');

  await $('open-settings').click();
  await $('settings-scope-kind').getByText('這個專案').click();
  await $('settings-scope').selectOption({ label: '城堡遊戲' });
  await $('places-settings').waitFor();
  await $('places-settings').scrollIntoViewIfNeeded();
  await shot('07-where-things-are');
  await $('settings-tab-skills').click();
  await $('cabinet-add').click();
  await $('keep-in-project').check();
  await shot('09-a-card-to-share');
  await $('settings-tab-ownTools').click();
  await $('own-tools-register').click();
  await $('own-tools-scope-project').check();
  // This project has a tool already, in its folder: said, not asked again.
  await $('keep-said').waitFor();
  await shot('10-a-tool-goes-where-the-others-are');
  await $('settings-tab-general').click();
  await $('settings-scope-kind').getByText('這個專案').click();
  await $('settings-scope').selectOption({ label: '城堡遊戲' });
  await $('places-settings').waitFor();
  await size(1280, 720);
  await api('PATCH', '/settings', { values: { 'language.interface': 'en', 'appearance.theme': 'dark' } });
  await $('places-settings').getByText('Where this project').waitFor();
  await $('places-settings').scrollIntoViewIfNeeded();
  await shot('08-where-things-are-english-dark-1280');
  passed('English and dark: the window goes on');
} catch (error) {
  exitCode = 1;
  console.error(error);
  await page?.screenshot({ path: path.join(shotsDir, 'zz-failure.png') }).catch(() => undefined);
} finally {
  await app?.close().catch(() => undefined);
}
writeFileSync(path.join(shotsDir, 'before-and-after.txt'), report.join('\n'), 'utf8');
console.log(exitCode === 0 ? `\nAll ${step} steps passed. Screens and the two lists in ${shotsDir}` : '\nFAILED');
process.exit(exitCode);
