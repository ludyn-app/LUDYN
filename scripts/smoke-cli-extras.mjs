// Settings › MCP 和 skill: servers and skills copied from the user's own Claude Code and Codex to LUDYN's members, one
// written by hand, one of the same name, taken away again. The "user" is a temporary folder with made-up settings. What
// stands in for a key is put together while running: it must reach LUDYN's own folder, and be in no word on the screen, no
// answer, no log and no other file; and the user's files must be the same to the byte at the end. 1366 and 860 wide,
// light and dark, Chinese and English. The CLIs are stand-ins.
//
//   node scripts/smoke-cli-extras.mjs [--shots <folder>]

import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import os from 'node:os';
import path from 'node:path';
import { parseArgs } from 'node:util';
import { signedInFolder } from '../tests/fixtures/signed-in.mjs';
import { electron } from './lib/electron.mjs';

const root = path.resolve(import.meta.dirname, '..');
const { values: options } = parseArgs({ options: { shots: { type: 'string' } } });
const shotsDir = path.resolve(root, options.shots ?? path.join('out', 'shots', 'cli-extras'));
mkdirSync(shotsDir, { recursive: true });
const work = mkdtempSync(path.join(os.tmpdir(), 'ludyn-cli-extras-'));
let step = 0;
const passed = (text) => console.log(`  ok ${String(++step).padStart(2)}  ${text}`);

const value = ['pretend', 'value', String(process.pid), 'qq'].join('-');
const user = path.join(work, 'user');
for (const folder of ['Documents', 'Desktop', 'Downloads', 'AppData/Roaming', 'AppData/Local', '.claude/skills', '.codex', '.agents/skills']) mkdirSync(path.join(user, folder), { recursive: true });
const game = path.join(work, 'projects', '城堡遊戲');
mkdirSync(game, { recursive: true });
writeFileSync(path.join(user, '.claude.json'), JSON.stringify({ mcpServers: { 'issue-tracker': { type: 'http', url: 'https://tracker.example/mcp', headers: { 'X-Api-Key': value } }, notes: { command: 'npx', args: ['-y', 'notes-mcp'], env: { NOTES_TOKEN: value, NOTES_SPACE: 'game' } }, 'old-feed': { type: 'sse', url: 'https://feed.example/sse' } } }, null, 2));
writeFileSync(path.join(game, '.mcp.json'), JSON.stringify({ mcpServers: { 'level-files': { command: 'node', args: ['tools/levels.mjs'] } } }, null, 2));
writeFileSync(path.join(user, '.codex', 'config.toml'), `model = "gpt"\n\n[mcp_servers.browser]\ncommand = "npx"\nargs = ["browser-mcp"]\n`);
const skill = (folder, name, words) => {
  mkdirSync(path.join(folder, name), { recursive: true });
  writeFileSync(path.join(folder, name, 'SKILL.md'), `---\nname: ${name}\ndescription: ${words}\n---\n\n${words}\n`);
};
skill(path.join(user, '.claude', 'skills'), 'pixel-art', '畫 32×32 的像素角色，附上調色盤');
skill(path.join(user, '.claude', 'skills'), 'release-notes', '把這次改了什麼整理成玩家看得懂的更新說明');
skill(path.join(user, '.agents', 'skills'), 'balance-check', '檢查武器數值有沒有超出設計範圍');
writeFileSync(path.join(user, '.claude', 'CLAUDE.md'), '一律用繁體中文回覆\n');
/** Every file with its bytes. */
const picture = (folder) => readdirSync(folder, { recursive: true }).map((name) => path.join(folder, name)).filter((file) => statSync(file).isFile()).map((file) => [file, readFileSync(file, 'latin1'), statSync(file).mtimeMs]);
const theirs = () => [...['.claude', '.codex', '.agents'].flatMap((name) => picture(path.join(user, name))), [readFileSync(path.join(user, '.claude.json'), 'latin1')], [readFileSync(path.join(game, '.mcp.json'), 'latin1')]];
const before = theirs();

const profile = path.join(work, 'profile');
mkdirSync(profile);
const bin = path.join(work, 'bin');
mkdirSync(bin);
for (const file of ['claude', 'codex', 'agy']) writeFileSync(path.join(bin, `${file}.cmd`), ['@echo off', `set "FAKECLI_PERSONA=${file}"`, `set "FAKECLI_RECORD=${path.join(work, `started-${file}`)}"`, `"${process.execPath}" "${path.join(root, 'tests', 'fixtures', 'fake-cli.mjs')}" %*`, ''].join('\r\n'));
writeFileSync(path.join(profile, 'settings.jsonc'), JSON.stringify({ 'language.interface': 'zh-TW', 'appearance.splash': false, 'cli.claudeCodePath': path.join(bin, 'claude.cmd'), 'cli.codexPath': path.join(bin, 'codex.cmd'), 'cli.antigravityPath': path.join(bin, 'agy.cmd') }));

let app;
let page;
let access;
/** What the window was told and what LUDYN printed. */
const heard = [];
async function api(method, route, body) {
  const response = await fetch(access.baseUrl + route, { method, headers: { Authorization: `Bearer ${access.token}`, ...(body === undefined ? {} : { 'Content-Type': 'application/json' }) }, body: body === undefined ? undefined : JSON.stringify(body) });
  const text = await response.text();
  if (!response.ok) throw new Error(`${method} ${route} -> ${response.status} ${text}`);
  return text ? JSON.parse(text) : undefined;
}
const $ = (testId, within = page) => within.locator(`[data-testid="${testId}"]`);
const live = () => page.locator('[data-testid="connection"][data-state="live"][data-ready="true"]').waitFor({ timeout: 20_000 });
const until = async (read, what) => {
  for (const end = Date.now() + 15_000; Date.now() < end; await new Promise((resolve) => setTimeout(resolve, 100))) if (await read()) return;
  throw new Error(`timed out: ${what}`);
};
const size = async (width, height) => {
  await app.evaluate(({ BrowserWindow }, [w, h]) => BrowserWindow.getAllWindows()[0].setContentSize(w, h), [width, height]);
  await page.waitForTimeout(500);
};
const shot = async (name) => {
  await page.evaluate((user) => {
    const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
    for (let node = walker.nextNode(); node; node = walker.nextNode()) if (node.nodeValue.includes(user)) node.nodeValue = node.nodeValue.split(user).join('<user>');
  }, os.userInfo().username);
  await page.waitForTimeout(300);
  await page.screenshot({ path: path.join(shotsDir, `${name}.png`) });
};
const look = async (theme) => {
  await api('PATCH', '/settings?scope=global', { values: { 'appearance.theme': theme } });
  await until(async () => (await page.evaluate(() => document.documentElement.dataset.theme ?? 'light')) === theme, theme);
};
const both = async (name) => {
  await shot(`${name}-light`);
  await look('dark');
  await shot(`${name}-dark`);
  await look('light');
};
/** The made-up key stands nowhere in the page: no words, no fields, no attributes. */
const covered = async (where) => assert.equal(await page.evaluate((key) => document.documentElement.outerHTML.includes(key) || [...document.querySelectorAll('input, textarea')].some((one) => one.value.includes(key)), value), false, `not on the screen: ${where}`);
const found = (name) => page.locator(`[data-testid="found"][data-name="${name}"]`);
const has = (kind) => page.locator(`[data-testid="extras-${kind}"] [data-testid="extra"]`).evaluateAll((all) => all.map((one) => `${one.dataset.cli} ${one.dataset.name}`));
const noSideways = () => page.evaluate(() => [...document.querySelectorAll('[data-testid="cli-extras"], [data-testid="cli-extras"] *')].every((one) => one.scrollWidth <= one.clientWidth + 1 || ['visible', 'hidden'].includes(getComputedStyle(one).overflowX)) && document.documentElement.scrollWidth <= innerWidth);

try {
  const env = { ...process.env, LOCALAPPDATA: path.join(work, 'localappdata'), USERPROFILE: user, HOME: user };
  for (const name of ['ELECTRON_RENDERER_URL', 'CODEX_HOME', 'CLAUDE_CONFIG_DIR']) delete env[name];
  app = await electron.launch({ executablePath: createRequire(import.meta.url)('electron'), args: [root, `--profile=${profile}`], env, timeout: 60_000 });
  for (const stream of [app.process().stdout, app.process().stderr]) stream?.on('data', (data) => heard.push(String(data)));
  page = await app.firstWindow({ timeout: 30_000 });
  page.on('console', (message) => heard.push(message.text()));
  page.on('response', (response) => void response.text().then((text) => heard.push(text), () => {}));
  await live();
  await page.evaluate(() => document.fonts.ready);
  await size(1366, 768);
  access = await page.evaluate(() => window.ludynShell.getApiAccess());
  const project = await api('POST', '/projects', { folderPath: game });
  await api('PATCH', `/projects/${project.id}`, { isOpen: true });
  await api('PATCH', '/workspace', { activeProjectId: project.id });
  await page.reload();
  await live();
  const claudeHome = signedInFolder(profile, 'claude-code'), codexHome = signedInFolder(profile, 'codex');

  await $('open-settings').click();
  await $('settings-tab-cliExtras').click();
  await $('cli-extras').waitFor();
  assert.deepEqual([await has('servers'), await has('skills')], [[], []]);
  await $('extras-import').click();
  await $('extras-importing').waitFor();
  assert.equal(await $('found').count(), 0, 'nothing is read before the user says so');
  await $('extras-look').click();
  await found('notes').waitFor();
  assert.deepEqual(await $('found').evaluateAll((all) => all.map((one) => one.dataset.name)), ['issue-tracker', 'notes', 'old-feed', 'level-files', 'browser', 'pixel-art', 'release-notes', 'balance-check']);
  assert.match(await found('notes').innerText(), /stdio[\s\S]*帶有：NOTES_TOKEN、NOTES_SPACE（只顯示名稱）[\s\S]*來自你的 Claude Code/);
  assert.match(await found('old-feed').innerText(), /Codex 不支援 sse/);
  assert.match(await found('level-files').innerText(), /來自專案的 \.mcp\.json/);
  await covered('the list');
  assert.deepEqual(await has('servers'), []);
  for (const name of ['issue-tracker', 'notes', 'old-feed', 'browser', 'pixel-art', 'balance-check']) await $('found-pick', found(name)).check();
  await both('01-importing');
  await $('extras-bring').scrollIntoViewIfNeeded();
  assert.equal(await $('extras-keys-copied').innerText(), 'MCP 設定裡直接寫的金鑰也會複製一份到 LUDYN 專用登入的資料夾，只給 LUDYN 的隊員用。');
  // Read before the button is pressed: whole, in the same view as the button.
  const said = await $('extras-keys-copied').boundingBox(), go = await $('extras-bring').boundingBox();
  assert.ok(said.y > 0 && said.y + said.height <= go.y && go.y + go.height <= 768, JSON.stringify({ said, go }));
  await both('02-importing-end');
  passed('從我的 CLI 匯入: read only once asked; names, kinds and where from, and no value');

  await $('extras-bring').click();
  await $('extras-said').waitFor();
  assert.match(await $('extras-said').innerText(), /加了 6 個[\s\S]*沒有動：old-feed（Codex）/);
  await until(async () => (await has('servers')).length === 7, 'the servers listed');
  assert.deepEqual(await has('servers'), ['claude-code browser', 'codex browser', 'claude-code issue-tracker', 'codex issue-tracker', 'claude-code notes', 'codex notes', 'claude-code old-feed']);
  assert.deepEqual(await has('skills'), ['claude-code balance-check', 'codex balance-check', 'claude-code pixel-art', 'codex pixel-art']);
  await covered('what members have');
  await both('03-imported');
  assert.equal(JSON.parse(readFileSync(path.join(claudeHome, 'ludyn-mcp.json'), 'utf8')).mcpServers.notes.env.NOTES_TOKEN, value);
  assert.ok(readFileSync(path.join(codexHome, 'config.toml'), 'utf8').includes(value));
  for (const home of [claudeHome, codexHome]) assert.ok(existsSync(path.join(home, 'skills', 'pixel-art', 'SKILL.md')));
  passed('imported: in LUDYN\'s own folders for both CLIs, listed with where each came from; what Codex cannot use went to Claude Code only, and that is said');

  // The same name again: skipped unless the user says to replace it.
  await $('extras-import').click();
  await $('extras-look').click();
  await $('found-pick', found('pixel-art')).check();
  assert.equal(await $('found-over', found('pixel-art')).inputValue(), 'skip');
  await found('pixel-art').scrollIntoViewIfNeeded();
  await both('04-same-name');
  await $('extras-bring').click();
  await until(async () => /加了 0 個[\s\S]*沒有動：pixel-art（Claude Code、Codex）/.test(await $('extras-said').innerText().catch(() => '')), 'skipped');
  await $('extras-import').click();
  await $('extras-look').click();
  await $('found-pick', found('pixel-art')).check();
  await $('found-over', found('pixel-art')).selectOption('over');
  await $('extras-follow').check();
  await $('extras-bring').click();
  await until(async () => /加了 1 個/.test(await $('extras-said').innerText().catch(() => '')), 'replaced');
  await $('extras-follow-now').waitFor();
  assert.equal(readFileSync(path.join(claudeHome, 'CLAUDE.md'), 'utf8'), '@~/.claude/CLAUDE.md\n');
  passed('one of the same name is skipped, or replaced when the user says so; the usual CLAUDE.md only when ticked');

  // By hand, with a key; then away again.
  await $('extras-write').click();
  await $('write-name').fill('weather');
  await $('write-type').selectOption('http');
  await $('write-url').fill('https://weather.example/mcp');
  await $('write-keys').fill(`Authorization: Bearer ${value}`);
  await $('write-name').click();
  assert.equal(await $('write-keys').evaluate((one) => getComputedStyle(one).webkitTextSecurity), 'disc', 'covered once the field is left');
  await both('05-by-hand');
  await $('write-save').click();
  await until(async () => (await has('servers')).includes('codex weather'), 'weather');
  await covered('after writing one by hand');
  await page.locator('[data-testid="extra"][data-cli="codex"][data-name="weather"] [data-testid="extra-remove"]').click();
  await page.locator('[data-testid="ask-yes"]').click();
  await until(async () => !(await has('servers')).includes('codex weather'), 'weather gone');
  assert.ok((await has('servers')).includes('claude-code weather') && !readFileSync(path.join(codexHome, 'config.toml'), 'utf8').includes('weather'));
  passed('one written by hand, its key covered on the screen; removed from one CLI it stays with the other');

  // A member is started with them.
  const member = await api('POST', `/projects/${project.id}/members`, { roleId: 'engineer', cli: 'claude-code', name: '栩行' });
  await api('POST', `/members/${member.id}/sessions`, { mode: 'fresh' });
  const starts = () => readdirSync(work).filter((name) => name.startsWith('started-claude') && name.endsWith('.json')).map((name) => JSON.parse(readFileSync(path.join(work, name), 'utf8')));
  await until(() => starts().some((one) => one.args.includes('--session-id')), 'the member started');
  assert.ok(starts().find((one) => one.args.includes('--session-id')).args.includes(path.join(claudeHome, 'ludyn-mcp.json')));
  passed('a member starts with them');

  await size(860, 700);
  await $('open-settings').click().catch(() => {});
  if ((await $('cli-extras').count()) === 0) await $('settings-tab-cliExtras').click();
  await $('extras-import').click();
  await $('extras-look').click();
  await found('notes').waitFor();
  assert.ok(await noSideways(), 'nothing scrolls sideways at 860 wide');
  await both('06-importing-860');
  await size(1366, 768);
  await api('PATCH', '/settings?scope=global', { values: { 'language.interface': 'en' } });
  await page.waitForTimeout(600);
  assert.ok(await noSideways());
  await shot('07-english');
  if ((await $('extras-keys-copied').count()) === 0) {
    if ((await $('extras-importing').count()) === 0) await $('extras-import').click();
    await $('extras-look').click();
  }
  await $('extras-bring').scrollIntoViewIfNeeded();
  assert.match(await $('extras-keys-copied').innerText(), /^Keys written directly in an MCP server’s settings are copied too\./);
  assert.ok(await noSideways());
  await shot('08-english-end');
  await covered('at the end');
  passed('860 wide and English fit');

  assert.deepEqual(theirs(), before, 'the user\'s own files are the same to the byte');
  await app.close();
  assert.ok(!heard.join('\n').includes(value), 'in no answer to the window and nothing LUDYN printed');
  const holders = readdirSync(profile, { recursive: true }).map((name) => path.join(profile, name)).filter((file) => statSync(file).isFile() && readFileSync(file).includes(value));
  assert.deepEqual(holders.sort(), [path.join(claudeHome, 'ludyn-mcp.json'), path.join(codexHome, 'config.toml')].sort());
  passed(`the made-up key is in LUDYN's two settings files and nowhere else (${heard.length} answers and lines looked at); the user's files are the same to the byte`);
  console.log(`cli-extras: ${step} checks passed. Pictures: ${shotsDir}`);
} catch (error) {
  await page?.screenshot({ path: path.join(shotsDir, 'zz-failure.png'), timeout: 5000 }).catch(() => {});
  throw error;
} finally {
  await app?.close().catch(() => {});
  rmSync(work, { recursive: true, force: true, maxRetries: 5, retryDelay: 400 });
}
