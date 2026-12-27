// Service members: adding one takes the user's own tick on the terms and shows the key only as its last four; a member
// writes a send card, the user sees the estimate, balance and spent, and only the user's Send (after 3 s of wet ink;
// withdrawing sends nothing) makes one call; what comes back has a picture and waits in LUDYN's holding folder until
// accepted; sending back, a next step the service asks for and being away send nothing. The service is
// tests/fixtures/fake-upstream-mcp.mjs; the CLI is the stand-in.
//   node scripts/smoke-service.mjs [--shots <folder>]
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import os from 'node:os';
import path from 'node:path';
import { parseArgs } from 'node:util';
import { electron } from './lib/electron.mjs';
import { makePicture } from '../tests/fixtures/picture.mjs';
import { pressDesk } from './lib/new-look.mjs';
import { terminalText as textInTerminal } from './lib/terminal-keys.mjs';

const root = path.resolve(import.meta.dirname, '..');
const { values: options } = parseArgs({ options: { shots: { type: 'string' } } });
const work = mkdtempSync(path.join(os.tmpdir(), 'ludyn-service-'));
const shotsDir = path.resolve(root, options.shots ?? path.join(work, 'shots'));
const profile = path.join(work, 'profile');
const game = path.join(work, 'game');
const bin = path.join(work, 'bin');
const record = path.join(work, 'upstream.log');
const SECRET = 'sk-smoke-5d61a07e93c48f2c';
for (const folder of [shotsDir, profile, game, bin, path.join(work, 'local')]) mkdirSync(folder, { recursive: true });
writeFileSync(path.join(bin, 'claude.cmd'), ['@echo off', 'set "FAKECLI_PERSONA=claude"', `"${process.execPath}" "${path.join(root, 'tests', 'fixtures', 'fake-cli.mjs')}" %*`, ''].join('\r\n'));
writeFileSync(path.join(profile, 'settings.jsonc'), JSON.stringify({ 'cli.claudeCodePath': path.join(bin, 'claude.cmd'), 'language.interface': 'zh-TW' }));
makePicture(path.join(game, 'Assets', 'Concept'), 'guard_front.png', 128, 96);
const env = { ...process.env, LOCALAPPDATA: path.join(work, 'local') };
delete env.ELECTRON_RENDERER_URL;
let step = 0;
const passed = (text) => console.log(`  ok ${String(++step).padStart(2)}  ${text}`);
const callsTo = (tool) => (existsSync(record) ? readFileSync(record, 'utf8').split('\n').filter((line) => line.startsWith(`call ${tool} `)).length : 0);
const pause = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
let exitCode = 0;
const app = await electron.launch({ executablePath: createRequire(import.meta.url)('electron'), args: [root, `--profile=${profile}`], env, timeout: 60_000 });
let win;
const $ = (id) => win.locator(`[data-testid="${id}"]`);
const until = async (read, what, ms = 20_000) => {
  const end = Date.now() + ms;
  for (;;) {
    const got = await read().catch(() => null);
    if (got) return got;
    if (Date.now() > end) throw new Error(`timed out: ${what}`);
    await pause(150);
  }
};
const shot = (name) => win.screenshot({ path: path.join(shotsDir, `${name}.png`) });
const size = (width, height) => app.evaluate(({ BrowserWindow }, [w, h]) => BrowserWindow.getAllWindows()[0].setContentSize(w, h), [width, height]);
try {
  win = await app.firstWindow({ timeout: 30_000 });
  const live = () => win.locator('[data-testid="connection"][data-state="live"][data-ready="true"]').waitFor({ timeout: 30_000 });
  await live();
  await size(1366, 768);
  const access = await win.evaluate(() => window.ludynShell.getApiAccess());
  const api = async (method, route, body) => {
    const response = await fetch(access.baseUrl + route, { method, headers: { Authorization: `Bearer ${access.token}`, 'Content-Type': 'application/json' }, body: body === undefined ? undefined : JSON.stringify(body) });
    const text = await response.text();
    if (!response.ok) throw new Error(`${method} ${route} -> ${response.status} ${text}`);
    return text ? JSON.parse(text) : null;
  };
  /** Which definition of a tool the page shows now: a mark is given for that one. */
  const definitionOf = async (id, tool) => (await api('GET', `/own-tools/${id}`)).tools.find((one) => one.name === tool).definition;
  const project = await api('POST', '/projects', { folderPath: game });
  await api('PATCH', `/projects/${project.id}`, { name: '城堡遊戲', isOpen: true });
  const artist = await api('POST', `/projects/${project.id}/members`, { roleId: 'artist', cli: 'claude-code', name: '美術' });
  await api('POST', `/members/${artist.id}/sessions`, { mode: 'fresh' });
  await until(async () => (await api('GET', `/members/${artist.id}`)).session?.state === 'running', 'the artist running');
  // The user's own tool: the stand-in paid service, its key through main's safeStorage.
  assert.equal(await app.evaluate(({ safeStorage }) => safeStorage.isEncryptionAvailable()), true);
  await api('PUT', '/own-tools/secrets/model-key', { value: SECRET });
  const server = await api('POST', '/own-tools', {
    name: 'model-gen',
    scope: 'personal',
    kind: 'command',
    connection: { command: process.execPath, args: [path.join(root, 'tests', 'fixtures', 'fake-upstream-mcp.mjs'), '--stdio', '--record', record], env: { FAKE_UPSTREAM_TOKEN: SECRET, FAKE_UPSTREAM_SERVICE: '1' } },
    secretFields: { FAKE_UPSTREAM_TOKEN: 'model-key' },
  });
  await api('POST', `/own-tools/${server.id}/try`);
  await win.reload();
  await live();
  const tell = (text) => api('POST', `/members/${artist.id}/messages`, { text, images: [] });
  const paneText = async () => {
    await win.locator(`[data-testid="lineup"] [data-member="${artist.id}"] [data-testid="member-select"]`).click();
    return textInTerminal(win.locator(`[data-testid="pane"][data-member="${artist.id}"]`));
  };

  // 1. Adding one: three steps; the key shows as its last four; the terms need the user's own tick.
  await $('service-add').click();
  const register = $('service-register');
  await register.waitFor();
  assert.equal(await $('service-step').innerText(), '第 1 步，共 3 步');
  await $('service-name').fill('立體工坊');
  await $('service-role').fill('3D 模型');
  await $('service-server').selectOption(server.id);
  await $('service-call-tool').selectOption('make_model');
  await $('service-estimate-tool').selectOption('estimate');
  await $('service-balance-tool').selectOption('balance');
  assert.match(await $('service-last4').innerText(), /不交給任何 CLI 隊員。/);
  assert.equal(await $('service-last4-key').innerText(), '金鑰末四碼 8f2c'); // as the pack writes it
  await shot('01-register-1366');
  await $('service-next').click();
  assert.equal(await $('service-step').innerText(), '第 2 步，共 3 步');
  assert.equal(await $('service-next').isDisabled(), true, 'no next step before the tick');
  await $('service-terms-url').fill('https://example.test/terms');
  assert.ok((await register.innerText()).includes('LUDYN 不替你同意，也不替你讀。'));
  await shot('02-register-terms');
  await $('service-agree').check();
  await $('service-next').click();
  await $('service-out-folder').fill('Assets/Models');
  await $('service-join').click();
  await register.waitFor({ state: 'detached' });
  const item = win.locator('[data-testid="service-member"]');
  await item.waitFor();
  assert.match(await item.innerText(), /立體工坊\s*服務/);
  assert.equal(await item.getAttribute('data-status'), 'none');
  // The key is in none of the project's files, and members never get the own tool relayed (even issued to the team).
  for (const tool of ['make_model', 'estimate', 'balance']) await api('PUT', `/own-tools/${server.id}/tools/${tool}`, { mark: 'read_only', seen: await definitionOf(server.id, tool) });
  await api('POST', `/projects/${project.id}/own-tool-grants`, { serverId: server.id, target: 'team' });
  assert.deepEqual((await api('GET', `/members/${artist.id}/own-tools`)).items, []);
  const files = readdirSync(game, { recursive: true, withFileTypes: true }).filter((entry) => entry.isFile());
  assert.ok(!files.some((entry) => readFileSync(path.join(entry.parentPath, entry.name)).includes(SECRET)), 'the key is not in the project');
  passed('adding a service member: name and role, an own tool, the key only as its last four; no next step without the user\'s own tick on the terms; it joins the lineup with the 服務 tag; members never get its own tool, the key is not in the project');

  // 2. A member writes a send card; the user sees what goes, the estimate, balance and spent; nothing was sent.
  await tell('call draft_service_call {"service":"立體工坊","text":"低多邊形的城堡守衛，拿長槍，正面站姿，約 3000 面","pictures":["Assets/Concept/guard_front.png"]}');
  await until(async () => (await item.getAttribute('data-status')) === 'ready', 'the lineup says ready to send');
  assert.ok((await item.innerText()).includes('等你送出'));
  await item.locator('button').click();
  const page = $('service-page');
  await page.waitFor();
  const card = page.locator('[data-testid="service-card"]').first();
  await until(async () => (await card.innerText()).includes('預估：30 點（約 US$0.30）'), 'the estimate');
  const cardText = await card.innerText();
  for (const words of ['要送給立體工坊：低多邊形的城堡守衛', '會花錢', '美術幫你寫好的；送出前可以改。', '附圖：Assets/Concept/guard_front.png', '只有你按送出才會送；隊員不能替你按，你不在的時候也一樣。', '送出（花 30 點（約 US$0.30））']) assert.ok(cardText.includes(words), words);
  await until(async () => (await page.innerText()).includes('餘額：1,180 點'), 'the balance');
  assert.ok((await page.innerText()).includes('這個月已花：120 點'));
  assert.ok(await card.locator('img.svc__thumb').isVisible(), 'the picture to send shows as a thumbnail');
  assert.match(await page.locator('[data-testid="service-connection"]').innerText(), /連線：自備工具「model-gen」・金鑰末四碼 8f2c・條款：你在 \d+\/\d+ 同意/);
  assert.equal(callsTo('make_model'), 0);
  await shot('03-call-1366');
  passed('a member wrote the send card: what goes (text and the project picture), who wrote it, the estimate in gold, balance and spent as the service gives them; the lineup says 等你送出; nothing was sent');

  // 3. Send: 3 s of wet ink; withdrawing sends nothing; the second press makes one call; the hand-in has a picture.
  await card.locator('[data-testid="service-send"]').click();
  await $('service-ink').waitFor();
  await shot('04-ink');
  await win.keyboard.press('Escape');
  await $('service-ink').waitFor({ state: 'detached' });
  await pause(3500);
  assert.equal(callsTo('make_model'), 0, 'withdrawn: nothing was sent');
  await card.locator('[data-testid="service-send"]').click();
  await until(async () => (await card.getAttribute('data-state')) === 'handed_in', 'the hand-in', 15_000);
  assert.equal(callsTo('make_model'), 1);
  const handIn = await card.innerText();
  for (const words of ['立體工坊交件：低多邊形的城堡守衛', '檔案：guard_v1.glb', '服務回報：2,940 面・1 張貼圖', '這次花了：30 點', '你收下才搬進去', '退回再做要再送一次，會再花錢']) assert.ok(handIn.includes(words), words);
  await card.locator('img.svc__pic').waitFor();
  assert.equal(await item.getAttribute('data-status'), 'handedIn');
  await shot('05-handin-1366');
  passed('Send waits 3 s of wet ink (Esc withdrew it and nothing reached the service); the next press made one call; the hand-in shows the picture, the file, the report and what it cost, and waits in the holding folder');

  // 4. Sending back sends nothing; writing it again waits for the press; a next step the service asks for waits too.
  await card.locator('[data-testid="service-send-back"]').click();
  await until(async () => (await card.getAttribute('data-state')) === 'returned', 'sent back');
  assert.ok((await card.innerText()).includes('已退回。要再做，請在下面改好內容，再按一次送出；不按就不會送。'));
  await card.locator('[data-testid="service-again"]').click();
  const again = page.locator('[data-testid="service-card"][data-state="draft"]').first();
  await again.waitFor();
  await again.locator('[data-testid="service-change"]').click();
  await again.locator('[data-testid="service-compose-text"]').fill('低多邊形的城堡守衛，拿長槍，約 3000 面。做完請說下一步 NEXT（SLOW）');
  await again.locator('[data-testid="service-compose-save"]').click();
  await until(async () => (await again.innerText()).includes('預估：30 點'), 'the new estimate');
  await pause(1000);
  assert.equal(callsTo('make_model'), 1, 'sent back and written again: nothing sent');
  await again.locator('[data-testid="service-send"]').click();
  // The moment it is with the service (this one is answered after 4 s).
  const working = page.locator('[data-testid="service-card"][data-state="running"]');
  await working.waitFor({ timeout: 10_000 });
  assert.ok((await working.innerText()).includes('已送出，服務在做'), await working.innerText());
  await shot('04b-working');
  await until(async () => (await page.locator('[data-testid="service-card"][data-state="handed_in"]').count()) === 1, 'the second hand-in', 15_000);
  const nextStep = page.locator('[data-testid="service-card"][data-state="draft"]').first();
  await until(async () => (await nextStep.innerText()).includes('立體工坊說還要再做下一步；你按送出才會送。'), 'the next-step card');
  await pause(1000);
  assert.equal(callsTo('make_model'), 2, 'the next step was not sent by itself');
  passed('sending back sent nothing; 改內容再送… made a new card that waited for the press; the service asked for a next step and that is a new card that waits too');

  // 5. Away: nothing goes; then accept from My desk's tray; a file by the same name is asked about first.
  await $('away-chip').click();
  await $('away-setup').waitFor();
  await $('away-long-30').click();
  await $('away-go').click();
  await $('away-setup').waitFor({ state: 'detached' });
  await pause(4000);
  assert.equal(callsTo('make_model'), 2, 'away: nothing was sent');
  assert.equal(await nextStep.getAttribute('data-state'), 'draft');
  mkdirSync(path.join(game, 'Assets', 'Models'), { recursive: true });
  writeFileSync(path.join(game, 'Assets', 'Models', 'guard_v1.glb'), 'older');
  await $('service-close').click();
  await pressDesk(win);
  const tray = $('service-tray');
  await tray.waitFor();
  // The service member's cards are the tray's: inside it, and counted in its number.
  assert.equal(await $('tray').locator('[data-testid="service-tray"]').count(), 1, 'the service cards sit in the tray');
  const waitingServiceCards = await tray.locator('[data-testid="service-card"]').count();
  await until(async () => Number(await $('tray').getAttribute('data-count')) >= waitingServiceCards, 'the tray counts the service cards');
  assert.ok(waitingServiceCards >= 1);
  assert.equal(await $('tray').locator('.tray__empty').count(), 0, 'not "nothing waits" while a card waits');
  const trayHandIn = tray.locator('[data-testid="service-card"][data-state="handed_in"]');
  await trayHandIn.locator('[data-testid="service-accept"]').click();
  await trayHandIn.locator('[data-testid="service-clash"]').waitFor();
  assert.ok((await trayHandIn.innerText()).includes('那個資料夾裡已經有 guard_v1.glb。要取代嗎？'));
  assert.equal(readFileSync(path.join(game, 'Assets', 'Models', 'guard_v1.glb'), 'utf8'), 'older');
  await trayHandIn.locator('[data-testid="service-replace"]').scrollIntoViewIfNeeded();
  await shot('06-desk-clash');
  await trayHandIn.locator('[data-testid="service-replace"]').click();
  await until(async () => readFileSync(path.join(game, 'Assets', 'Models', 'guard_v1.glb'), 'utf8') === 'glTF-fake-model', 'the file moved in');
  // The service's preview picture stays out of the project; only the files move in.
  assert.ok(!existsSync(path.join(game, 'Assets', 'Models', 'picture-2.png')));
  assert.ok(!readdirSync(path.join(game, 'Assets', 'Models')).some((name) => /^preview/i.test(name)));
  await $('desk-close').click();
  await item.locator('button').click();
  const accepted = page.locator('[data-testid="service-card"][data-state="accepted"]');
  await accepted.waitFor();
  assert.ok((await accepted.innerText()).includes('已收下：檔案搬進 Assets/Models/，差事「低多邊形的城堡守衛'));
  await shot('07-accepted');
  await until(async () => (await paneText()).includes('使用者收下了立體工坊交的'), 'the artist was told where the files are');
  await item.locator('button').click();
  passed('while away nothing was sent; the hand-in waits in My desk\'s tray; a file by the same name was asked about first, then it moved into Assets/Models; the card says 已收下 and the member who wrote it was told where the files are');

  // 6. A service that gives no balance; narrow window.
  await $('service-settings').click();
  await $('service-register').waitFor();
  await $('service-balance-tool').selectOption('');
  await $('service-next').click();
  await $('service-next').click();
  await $('service-join').click();
  await $('service-register').waitFor({ state: 'detached' });
  await until(async () => (await page.innerText()).includes('這個服務不提供餘額'), 'no balance');
  await size(860, 540);
  await pause(400);
  const box = await page.boundingBox();
  assert.ok(box && box.width <= 860, 'the page fits');
  await shot('08-narrow-860');
  passed('a service that gives no balance says so (the estimate still shows); 860×540 fits');
  console.log(`\n${step} checks passed. Pictures: ${shotsDir}`);
} catch (error) {
  exitCode = 1;
  console.error(error);
  await win?.screenshot({ path: path.join(shotsDir, 'zz-failure.png') }).catch(() => undefined);
} finally {
  await app.close().catch(() => undefined);
  process.exit(exitCode);
}
