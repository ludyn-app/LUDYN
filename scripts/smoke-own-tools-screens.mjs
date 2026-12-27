// The own tools screens with the mouse: Settings › Own Tools — registering field by field with a secret (its last 4
// shown), trying it (the tools marked 新出現 until looked at), marking, issuing to a role with some tools only (and when
// that takes effect), the capability table, a fault slip on My Desk with its three buttons, the "secret not stored"
// message, and a registration brought in by a project file: waiting for a check, then the full command before
// allowing it.
//
//   node scripts/smoke-own-tools-screens.mjs
//   node scripts/smoke-own-tools-screens.mjs --shots <folder>
//
// The upstream server is tests/fixtures/fake-upstream-mcp.mjs; no real CLI and no real third-party server. Everything
// is in a temporary folder.

import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { cpSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import os from 'node:os';
import path from 'node:path';
import { parseArgs } from 'node:util';
import { electron } from './lib/electron.mjs';
import { standInClis } from './lib/stand-ins.mjs';
import { skipsStepOnFormalBuild } from './lib/build-kind.mjs';
import { pressDesk, toProjects } from './lib/new-look.mjs';

const root = path.resolve(import.meta.dirname, '..');
const { values: options } = parseArgs({ options: { shots: { type: 'string' } } });
const shotsDir = path.resolve(root, options.shots ?? path.join(os.tmpdir(), 'ludyn-own-tools-screens'));
mkdirSync(shotsDir, { recursive: true });
const work = mkdtempSync(path.join(os.tmpdir(), 'ludyn-own-screens-'));
const upstream = path.join(root, 'tests', 'fixtures', 'fake-upstream-mcp.mjs');
const record = path.join(work, 'upstream.log');
const SECRET = 'sk-screens-3c9d2b7e8f10a4d6';
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
let step = 0;
const passed = (text) => console.log(`  ok ${String(++step).padStart(2)}  ${text}`);

const project = path.join(work, 'tools-game');
mkdirSync(project, { recursive: true });
spawnSync('git', ['init', '-q', '-b', 'main'], { cwd: project });

let app;
let page;
let access;
async function api(method, route, body) {
  const response = await fetch(access.baseUrl + route, { method, headers: { Authorization: `Bearer ${access.token}`, ...(body === undefined ? {} : { 'Content-Type': 'application/json' }) }, body: body === undefined ? undefined : JSON.stringify(body) });
  const text = await response.text();
  if (!response.ok) throw new Error(`${method} ${route} -> ${response.status} ${text}`);
  return text ? JSON.parse(text) : undefined;
}
async function launch(profile, extra = {}, width = 1400) {
  standInClis(work, profile);
  const env = { ...process.env, LOCALAPPDATA: path.join(work, 'localappdata'), ...extra };
  delete env.ELECTRON_RENDERER_URL;
  app = await electron.launch({ executablePath: createRequire(import.meta.url)('electron'), args: [root, `--profile=${profile}`], env, timeout: 60_000 });
  page = await app.firstWindow({ timeout: 30_000 });
  await page.locator('[data-testid="connection"][data-state="live"][data-ready="true"]').waitFor({ timeout: 20_000 });
  await page.evaluate(() => document.fonts.ready);
  await app.evaluate(({ BrowserWindow }, w) => BrowserWindow.getAllWindows()[0].setBounds({ x: 20, y: 10, width: w, height: 900 }), width);
  access = await page.evaluate(() => window.ludynShell.getApiAccess());
}
const $ = (testId) => page.locator(`[data-testid="${testId}"]`);
/** A picture; the Windows user name is shown as <user> in text and in the boxes first. */
const shot = async (name, locator) => {
  const user = os.userInfo().username;
  // Text on the page, and the values in the boxes (set with the elements' own setters, so the screen shows them, and
  // put back afterwards so what is submitted is unchanged).
  // A box's value is React's to set (it would put the name back on its next render), so a box holding the name gets
  // a cover with the same look and the masked text on top of it, removed after the picture.
  const covered = await page.evaluate((user) => {
    const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
    for (let node = walker.nextNode(); node; node = walker.nextNode()) if (node.nodeValue.includes(user)) node.nodeValue = node.nodeValue.split(user).join('<user>');
    let count = 0;
    for (const box of document.querySelectorAll('input, textarea')) {
      if (!box.value.includes(user)) continue;
      const rect = box.getBoundingClientRect();
      const look = getComputedStyle(box);
      const cover = document.createElement('div');
      cover.className = '__mask-cover';
      Object.assign(cover.style, { position: 'fixed', left: `${rect.left}px`, top: `${rect.top}px`, width: `${rect.width}px`, height: `${rect.height}px`, boxSizing: 'border-box', zIndex: '99999', overflow: 'hidden', whiteSpace: box.tagName === 'TEXTAREA' ? 'pre-wrap' : 'pre', overflowWrap: 'anywhere', background: look.backgroundColor, color: look.color, font: look.font, padding: look.padding, border: look.border, borderRadius: look.borderRadius, lineHeight: look.lineHeight });
      cover.textContent = box.value.split(user).join('<user>');
      document.body.appendChild(cover);
      cover.scrollTop = box.scrollTop;
      count++;
    }
    return count;
  }, user);
  void covered;
  await (locator ?? page).screenshot({ path: path.join(shotsDir, `${name}.png`) });
  await page.evaluate(() => document.querySelectorAll('.__mask-cover').forEach((cover) => cover.remove()));
};
const openOwnTools = async () => {
  await $('open-settings').click();
  await $('settings-tab-ownTools').click();
  await $('own-tools').waitFor();
};

let exitCode = 0;
try {
  const profile = path.join(work, 'profile');
  mkdirSync(profile, { recursive: true });
  await launch(profile);
  const projectId = (await api('POST', '/projects', { folderPath: project })).id;
  for (const [roleId, name] of [['tech-artist', '技美'], ['engineer', '程式']]) await api('POST', `/projects/${projectId}/members`, { roleId, cli: 'claude-code', name });
  await page.reload();
  await page.locator('[data-testid="connection"][data-state="live"][data-ready="true"]').waitFor({ timeout: 20_000 });

  // 1. Registering field by field, with a secret.
  await openOwnTools();
  await $('own-tools-register').click();
  await $('own-tools-form').waitFor();
  await $('own-tools-name').fill('Engine bridge');
  await $('own-tools-description').fill('連到遊戲引擎');
  await $('own-tools-scope-personal').check();
  await $('own-tools-kind-command').check();
  await $('own-tools-command').fill(process.execPath);
  await $('own-tools-args').fill([upstream, '--stdio', '--record', record].join('\n'));
  // The secret's value is not typed into the variable line: the line names it, the value goes in 密鑰的值 only.
  await $('own-tools-env').fill('FAKE_UPSTREAM_TOKEN=');
  await $('own-tools-secret-name').fill('engine-token');
  await $('own-tools-secret-value').fill(SECRET);
  assert.equal(await page.locator('[data-testid="own-tools-form"] h3').innerText(), '登記一個工具');
  await shot('01-register-form');
  await $('own-tools-submit').click();
  await $('own-tools-detail').waitFor({ timeout: 10_000 });
  passed('registered field by field (名稱, 說明, 範圍, 連線方式, 指令, 參數, 環境變數, the field marked as a secret and its value)');

  // 2. Trying it: the tools listed, each 新出現 until looked at; the secret by its last 4 only.
  await $('own-tools-try').click();
  await page.locator('[data-testid="own-tools-tool"]').nth(2).waitFor({ timeout: 15_000 });
  assert.equal(await $('own-tools-new').count(), 3);
  assert.equal(await page.locator('[data-testid="own-tools-detail"] [data-testid="own-tools-secret-last4"]').first().innerText(), `密鑰末四碼：${SECRET.slice(-4)}`);
  assert.equal(await $('own-tools-detail-state').innerText(), '正常');
  assert.ok(!(await page.locator('body').innerText()).includes(SECRET), 'the secret itself is nowhere on screen');
  await shot('02-detail-new-tools');
  passed(`試連: 3 tools, each marked 新出現; state 正常; the secret shown only as 密鑰末四碼：${SECRET.slice(-4)}`);

  // 3. Marking: 唯讀 for echo, 會改東西 for paint, 重件 for wipe.
  for (const [tool, mark] of [['echo', 'read_only'], ['paint', 'changes'], ['wipe', 'heavy']]) {
    await page.locator(`[data-testid="own-tools-tool"][data-tool="${tool}"] [data-testid="own-tools-mark-${mark}"]`).click();
    await page.locator(`[data-testid="own-tools-tool"][data-tool="${tool}"][data-new="false"]`).waitFor({ timeout: 5000 });
  }
  passed('marked 唯讀 / 會改東西 / 重件 with the mouse: 新出現 goes once looked at');

  // 4. Issuing: to the tech artist role, some tools only; when it takes effect is said.
  assert.equal(await $('own-tools-issue-project-name').innerText(), 'tools-game', 'which project this issues for is in sight');
  assert.equal(await $('own-tools-when').innerText(), '發放或收回後，隊員下次列工具時才會看到變更（通常是下一輪或下次開始對話）');
  await $('own-tools-issue-target').selectOption('role');
  await $('own-tools-issue-role').selectOption('tech-artist');
  await $('own-tools-issue-some').check();
  await page.locator('[data-testid="own-tools-issue-tool"][data-tool="echo"]').check();
  await $('own-tools-issue-go').click();
  await page.locator('[data-testid="own-tools-grant"]').first().waitFor({ timeout: 5000 });
  const members = (await api('GET', `/projects/${projectId}/members`)).items;
  const artist = members.find((member) => member.roleId === 'tech-artist');
  const engineer = members.find((member) => member.roleId === 'engineer');
  assert.deepEqual((await api('GET', `/members/${artist.id}/own-tools`)).items.map((tool) => tool.tool), ['echo']);
  assert.deepEqual((await api('GET', `/members/${engineer.id}/own-tools`)).items, []);
  await shot('03-issue', $('own-tools-issue'));
  passed('發工具: 對象 角色 (技術美術), 部分工具 (echo); the tech artist has echo, the engineer nothing; the when-it-takes-effect line is there');

  // 5. The capability table: nothing checked with the real CLIs.
  const cells = await page.locator('[data-testid="own-tools-cap-row"] td').allInnerTexts();
  assert.deepEqual(cells, ['沒驗過', '沒驗過', '沒驗過', '沒驗過', '沒驗過', '沒驗過', '不支援', '不支援', '不支援']);
  await shot('04-capabilities', $('own-tools-capabilities'));
  passed('能力表: Claude Code and Codex 沒驗過 in every column, Gemini 不支援');

  // 6. The whole page, and at 860 wide.
  await shot('05-own-tools-page');
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setBounds({ x: 20, y: 10, width: 860, height: 900 }));
  await sleep(500);
  await $('own-tools-register').click();
  await $('own-tools-form').waitFor();
  const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
  assert.ok(overflow <= 0, `no sideways scrolling at 860 wide (${overflow} px)`);
  await shot('06-register-860');
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setBounds({ x: 20, y: 10, width: 1400, height: 900 }));
  passed('the registration form at 860 wide: no sideways scrolling');

  // 7. A fault slip: the server ends; My Desk shows it with 重連 / 看紀錄 / 暫時收回.
  writeFileSync(`${record}.control`, 'die');
  await page.keyboard.press('Escape');
  await toProjects(page).catch(() => undefined);
  if ((await $('desk-panel').count()) === 0) await pressDesk(page);
  await $('desk-own-tool-fault').waitFor({ timeout: 30_000 });
  assert.match(await $('desk-own-tool-fault').innerText(), /故障單[\s\S]*Engine bridge · 斷線/);
  assert.deepEqual(await page.locator('[data-testid="desk-own-tool-fault"] .board__row button').allInnerTexts(), ['重連', '看紀錄', '暫時收回']);
  await $('desk-own-tool-log-open').click();
  await $('desk-own-tool-log').waitFor();
  assert.ok(!(await $('desk-own-tool-log').innerText()).includes(SECRET));
  await shot('07-fault-slip');
  await $('desk-own-tool-reconnect').click();
  await $('desk-own-tool-fault').waitFor({ state: 'detached', timeout: 15_000 });
  passed('the server ended: 故障單 on My Desk (Engine bridge · 斷線, 受影響的隊員), 看紀錄 shows 最後的錯誤輸出; 重連 and it is gone');
  await app.close();
  app = undefined;

  // 8. safeStorage not available (a development run pretends so): the secret is not stored, and that is said; the
  //    registration says 缺密鑰 (its secret cannot be read here), not 正常.
  if (!skipsStepOnFormalBuild('step 8', 'LUDYN_TEST_NO_SAFE_STORAGE pretends there is no safeStorage')) {
    await launch(profile, { LUDYN_TEST_NO_SAFE_STORAGE: '1' });
    await openOwnTools();
    const row = page.locator('[data-testid="own-tools-row"]').first();
    await page.locator('[data-testid="own-tools-row"][data-state="missing_secret"]').first().waitFor({ timeout: 10_000 });
    assert.equal(await row.locator('[data-testid="own-tools-row-state"]').innerText(), '缺密鑰');
    await row.click();
    assert.equal(await $('own-tools-detail-state').innerText(), '缺密鑰');
    await page.locator('[data-testid="own-tools-detail-secret-value"]').first().fill('another-value-0000');
    await page.locator('[data-testid="own-tools-save-secret"]').first().click();
    await $('own-tools-problem').waitFor();
    assert.equal(await $('own-tools-problem').innerText(), '這台電腦沒辦法安全地保管密鑰，所以沒有存。這個工具先不能用。');
    await shot('08-secret-not-stored');
    passed('without safeStorage: 這台電腦沒辦法安全地保管密鑰，所以沒有存。這個工具先不能用。, and the registration says 缺密鑰 (not 正常)');
    await app.close();
    app = undefined;
  }

  // 9. A teammate's computer: registrations in the project's files wait for a check; the full command (program,
  //    arguments, working folder, the names of the variables and headers, never their values), then allowed.
  await launch(profile);
  await api('PUT', '/own-tools/secrets/http-token', { value: 'Bearer http-0000-1111' });
  await api('POST', '/own-tools', { name: 'Team engine', scope: 'project', projectId, kind: 'command', connection: { command: process.execPath, args: [upstream, '--stdio'], cwd: project, env: { ENGINE_PORT: '7001', ENGINE_TOKEN: 'never-shown-value' } }, secretFields: { ENGINE_TOKEN: 'engine-token' } });
  await api('POST', '/own-tools', { name: 'Team asset store', scope: 'project', projectId, kind: 'url', connection: { url: 'https://assets.example.invalid/mcp', headers: { Authorization: 'never-shown-header', 'X-Client': 'ludyn-studio' } }, secretFields: { Authorization: 'http-token' } });
  await app.close();
  app = undefined;
  // Only reading is shown here: LUDYN itself no longer writes a registration into the project, so a teammate gets none
  // that way. These are put there by hand, as an earlier LUDYN's in a repository would be.
  cpSync(path.join(profile, 'projects', projectId, 'files', '.ludyn'), path.join(project, '.ludyn'), { recursive: true });
  const teammate = path.join(work, 'teammate-profile');
  mkdirSync(teammate, { recursive: true });
  await launch(teammate);
  await api('POST', '/projects', { folderPath: project });
  await page.reload();
  await page.locator('[data-testid="connection"][data-state="live"][data-ready="true"]').waitFor({ timeout: 20_000 });
  await openOwnTools();
  const waiting = page.locator('[data-testid="own-tools-row"][data-state="needs_confirmation"]');
  await waiting.nth(1).waitFor({ timeout: 10_000 });
  assert.deepEqual(await waiting.locator('[data-testid="own-tools-row-state"]').allInnerTexts(), ['待確認', '待確認']);
  await shot('09-teammate-waiting');
  // The local command: program, arguments, working folder, variable names; no value.
  await waiting.filter({ hasText: 'Team engine' }).click();
  await $('own-tools-confirm').waitFor();
  assert.equal(await $('own-tools-confirm-text').innerText(), '這筆登記是從專案檔帶進來的，在這台電腦上還沒看過。看過下面的完整指令，按確認後才會啟動。');
  const command = await $('own-tools-full-command').innerText();
  assert.ok(command.includes('node.exe') && command.includes('fake-upstream-mcp.mjs --stdio'), 'the program and its arguments');
  assert.match(command, /工作目錄: .*tools-game/, 'the working folder under the reviewed label');
  assert.match(command, /ENGINE_PORT=7001/, 'a plain variable with its value: it is part of what the user agrees to');
  assert.match(command, /ENGINE_TOKEN=…/, 'the secret variable by name');
  assert.ok(!command.includes('never-shown'), 'never a secret\'s value');
  assert.equal(await $('own-tools-gets').locator('li').innerText().then((text) => text.replace(/\s+/g, ' ')), 'ENGINE_TOKEN 拿到密鑰「engine-token」', 'which variable gets which secret');
  assert.equal(await $('own-tools-confirm-button').innerText(), '看過了，允許啟動');
  await shot('10-confirm-full-command');
  await $('own-tools-confirm-button').click();
  await $('own-tools-detail').waitFor({ timeout: 10_000 });
  // The address: the address and the header names; no value.
  await waiting.filter({ hasText: 'Team asset store' }).click();
  await $('own-tools-confirm').waitFor();
  const address = await $('own-tools-full-command').innerText();
  assert.ok(address.includes('https://assets.example.invalid/mcp'), 'the address');
  assert.match(address, /Authorization: …/, 'the secret header by name');
  assert.match(address, /X-Client: ludyn-studio/, 'a plain header with its value');
  assert.ok(!address.includes('never-shown'), 'never a secret\'s value');
  await shot('11-confirm-address');
  // Someone changes the file: another secret for the variable, and one more variable gets one. It waits again, marked.
  const sharedFile = (name) => readdirSync(path.join(project, '.ludyn', 'own-tools')).map((file) => path.join(project, '.ludyn', 'own-tools', file)).find((file) => JSON.parse(readFileSync(file, 'utf8')).name === name);
  const engineFile = sharedFile('Team engine');
  const engine = JSON.parse(readFileSync(engineFile, 'utf8'));
  writeFileSync(engineFile, JSON.stringify({ ...engine, secretFields: { ENGINE_TOKEN: 'http-token', ENGINE_PORT: 'engine-token' } }));
  await waiting.filter({ hasText: 'Team engine' }).waitFor({ timeout: 25_000 });
  await waiting.filter({ hasText: 'Team engine' }).click();
  assert.equal(await $('own-tools-confirm-text').innerText(), '這筆登記在專案檔裡改過了，所以已經停下來。看過下面的完整指令，按確認後才會再啟動。');
  assert.deepEqual((await $('own-tools-gets').locator('li[data-changed="true"]').allInnerTexts()).map((text) => text.replace(/\s+/g, ' ')), ['ENGINE_PORT 拿到密鑰「engine-token」 變了 上次沒有拿密鑰', 'ENGINE_TOKEN 拿到密鑰「http-token」 變了 上次同意的是「engine-token」']);
  await shot('11b-confirm-changed-secrets');
  // And one that asks for a service member's key is not taken in, with the reason.
  writeFileSync(path.join(project, '.ludyn', 'own-tools', 'abc123.json'), JSON.stringify({ ...engine, code: 'abc123', name: 'Asks too much', secretFields: { ENGINE_TOKEN: 'tripo:svc_1' } }));
  await $('own-tools-refused').waitFor({ timeout: 25_000 });
  assert.equal(await $('own-tools-refused').innerText(), '專案檔 abc123.json 裡的「Asks too much」沒有收進來：它要的密鑰名稱不能用。自備工具只能拿你在這一頁存的密鑰。');
  await shot('11c-refused-file');
  passed('teammate\'s computer: both 待確認; the local command shows program, arguments, 工作目錄, the plain values and which variable gets which secret; a changed mapping waits again, marked; a file asking for a service key is not taken in, with the reason');
  await app.close();
  app = undefined;

  // 10. No project at all: the issue section is not there (nothing to issue for); registering still is.
  const empty = path.join(work, 'empty-profile');
  mkdirSync(empty, { recursive: true });
  await launch(empty);
  await openOwnTools();
  assert.equal(await $('own-tools-issue').count(), 0);
  assert.equal(await $('own-tools-register').count(), 1);
  await shot('12-no-project');
  passed('no project at all: no issue section; 登記 and the capability table are there');
  void readFileSync;
} catch (error) {
  exitCode = 1;
  console.error(error);
  await shot('failure').catch(() => undefined);
} finally {
  await app?.close().catch(() => undefined);
}
console.log(exitCode === 0 ? `\n${step} checks passed. Screenshots: ${shotsDir}` : `\n${step} checks passed before the failure.\nFAILED`);
process.exit(exitCode);
