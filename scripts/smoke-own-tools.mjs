// Own tools in the real app: the secret kept with Electron's safeStorage in main (encrypted on disk, never in clear), a
// server registered field by field, issued to one role, and the stand-in Claude Code calling its tool over the real MCP
// path. There are no screens yet (their sentences wait for review), so this drives the API the window would use.
//
//   node scripts/smoke-own-tools.mjs
//
// The upstream is tests/fixtures/fake-upstream-mcp.mjs; the member is the stand-in CLI. Everything is in a temporary
// folder; no real CLI and no real third-party server.

import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import os from 'node:os';
import path from 'node:path';
import WebSocket from 'ws';
import { electron } from './lib/electron.mjs';

const root = path.resolve(import.meta.dirname, '..');
const work = mkdtempSync(path.join(os.tmpdir(), 'ludyn-own-tools-'));
const profile = path.join(work, 'profile');
const bin = path.join(work, 'bin');
mkdirSync(profile, { recursive: true });
mkdirSync(bin, { recursive: true });
const fakeCli = path.join(root, 'tests', 'fixtures', 'fake-cli.mjs');
writeFileSync(path.join(bin, 'claude.cmd'), ['@echo off', 'set "FAKECLI_PERSONA=claude"', `"${process.execPath}" "${fakeCli}" %*`, ''].join('\r\n'));
writeFileSync(path.join(profile, 'settings.jsonc'), JSON.stringify({ 'cli.claudeCodePath': path.join(bin, 'claude.cmd') }));
const project = path.join(work, 'own-tools-game');
mkdirSync(project, { recursive: true });
spawnSync('git', ['init', '-q', '-b', 'main'], { cwd: project });
const upstream = path.join(root, 'tests', 'fixtures', 'fake-upstream-mcp.mjs');
const record = path.join(work, 'upstream.log');
const shotsDir = path.join(root, 'out', 'shots', 'own-tools');
const SECRET = 'sk-smoke-5b8e1d9f0a2c7744';

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
let step = 0;
const passed = (text) => console.log(`  ok ${String(++step).padStart(2)}  ${text}`);
async function until(what, check, timeoutMs) {
  for (const end = Date.now() + timeoutMs; Date.now() < end; await sleep(250)) {
    const value = await check();
    if (value) return value;
  }
  throw new Error(`waited ${timeoutMs} ms for ${what}`);
}

let app;
let access;
async function api(method, route, body) {
  const response = await fetch(access.baseUrl + route, { method, headers: { Authorization: `Bearer ${access.token}`, ...(body === undefined ? {} : { 'Content-Type': 'application/json' }) }, body: body === undefined ? undefined : JSON.stringify(body) });
  const text = await response.text();
  if (!response.ok) throw new Error(`${method} ${route} -> ${response.status} ${text}`);
  return text ? JSON.parse(text) : undefined;
}
/** Which definition of a tool the page shows now: a mark is given for that one. */
const definitionOf = async (id, tool) => (await api('GET', `/own-tools/${id}`)).tools.find((one) => one.name === tool).definition;

let exitCode = 0;
try {
  const env = { ...process.env, LOCALAPPDATA: path.join(work, 'localappdata') };
  delete env.ELECTRON_RENDERER_URL;
  app = await electron.launch({ executablePath: createRequire(import.meta.url)('electron'), args: [root, `--profile=${profile}`], env, timeout: 60_000 });
  const page = await app.firstWindow({ timeout: 30_000 });
  await page.locator('[data-testid="connection"][data-state="live"][data-ready="true"]').waitFor({ timeout: 20_000 });
  access = await page.evaluate(() => window.ludynShell.getApiAccess());

  // 1. The secret, through main's safeStorage.
  const available = await app.evaluate(({ safeStorage }) => safeStorage.isEncryptionAvailable());
  assert.equal(available, true, 'safeStorage is available on this computer');
  const stored = await api('PUT', '/own-tools/secrets/engine-token', { value: SECRET });
  assert.deepEqual(stored, { name: 'engine-token', last4: SECRET.slice(-4) });
  const secretsDir = path.join(profile, 'state', 'secrets');
  const files = readdirSync(secretsDir);
  assert.equal(files.length, 1);
  const onDisk = readFileSync(path.join(secretsDir, files[0]));
  assert.ok(!onDisk.includes(SECRET), 'what is on disk is not the value');
  const decrypted = await app.evaluate(({ safeStorage }, bytes) => safeStorage.decryptString(Buffer.from(bytes, 'base64')), onDisk.toString('base64'));
  assert.equal(decrypted, SECRET, 'it is the value, encrypted by safeStorage');
  passed(`the secret is kept by safeStorage in main: ${path.join('state', 'secrets', files[0])} (${onDisk.length} bytes, not the value in clear); the API shows only its last 4`);

  // 2. A server registered field by field; tried; marked; issued to the tech artist role.
  const projectId = (await api('POST', '/projects', { folderPath: project })).id;
  const artist = (await api('POST', `/projects/${projectId}/members`, { roleId: 'tech-artist', cli: 'claude-code', name: '技美' })).id;
  const server = await api('POST', '/own-tools', {
    name: 'Engine bridge',
    scope: 'personal',
    kind: 'command',
    connection: { command: process.execPath, args: [upstream, '--stdio', '--record', record], env: { FAKE_UPSTREAM_TOKEN: SECRET } },
    secretFields: { FAKE_UPSTREAM_TOKEN: 'engine-token' },
  });
  assert.equal(server.connection.env.FAKE_UPSTREAM_TOKEN, '', 'the registration keeps no secret value');
  const tried = await api('POST', `/own-tools/${server.id}/try`);
  assert.deepEqual(tried.tools.map((tool) => tool.name).sort(), ['echo', 'paint', 'wipe']);
  await api('PUT', `/own-tools/${server.id}/tools/echo`, { mark: 'read_only', seen: await definitionOf(server.id, 'echo') });
  await api('POST', `/projects/${projectId}/own-tool-grants`, { serverId: server.id, target: 'role', targetId: 'tech-artist', tools: ['echo'] });
  passed(`registered field by field (no secret value in it), tried (3 tools), echo marked read-only and issued to the tech artist role`);

  // 2b. A project-scope registration: the file LUDYN writes into the project, kept as an example for the review.
  const shared = await api('POST', '/own-tools', { name: 'Shared engine', description: 'The team engine bridge', scope: 'project', projectId, kind: 'command', connection: { command: 'engine-bridge.exe', args: ['--port', '7001'], env: { ENGINE_TOKEN: SECRET } }, secretFields: { ENGINE_TOKEN: 'engine-token' } });
  const sharedFile = path.join(profile, 'projects', projectId, 'files', '.ludyn', 'own-tools', `${shared.code}.json`);
  const sharedText = readFileSync(sharedFile, 'utf8');
  assert.ok(!sharedText.includes(SECRET));
  mkdirSync(shotsDir, { recursive: true });
  writeFileSync(path.join(shotsDir, 'example-project-file.json'), sharedText);
  passed(`a project-scope registration writes .ludyn/own-tools/${shared.code}.json (LUDYN's own fields, the secret by name only)`);

  // 3. The member's stand-in CLI lists and calls it over MCP; the secret reached the server through LUDYN only.
  const session = await api('POST', `/members/${artist}/sessions`, {});
  const socket = new WebSocket(`${access.baseUrl.replace('http', 'ws')}/sessions/${session.id}/terminal`, ['ludyn.terminal'], { headers: { Authorization: `Bearer ${access.token}` }, origin: 'ludyn-ui://app' });
  let screen = '';
  socket.on('message', (raw) => {
    const message = JSON.parse(raw.toString());
    if (message.type === 'output' || message.type === 'replay') screen += message.data ?? '';
  });
  await until('the stand-in CLI', () => screen.includes('READY'), 20_000);
  socket.send(JSON.stringify({ type: 'input', data: 'tools\r' }));
  await until('the tool list', () => /tools: .*own_/.test(screen), 10_000);
  socket.send(JSON.stringify({ type: 'input', data: `call own_${server.code}_echo {"text":"from the window"}\r` }));
  await until('the call', () => screen.includes('echo: from the window (with the token)'), 15_000);
  passed('the stand-in Claude Code listed own_…_echo and called it over the real MCP path; the server received the secret through LUDYN');

  // 3b. A heavy tool: recalled while its slip waits, then allowed. Nothing is sent, and the card says so in both languages.
  await api('PUT', `/own-tools/${server.id}/tools/wipe`, { mark: 'heavy', seen: await definitionOf(server.id, 'wipe') });
  await api('POST', `/projects/${projectId}/own-tool-grants`, { serverId: server.id, target: 'member', targetId: artist, tools: ['wipe'] });
  await api('PATCH', `/projects/${projectId}`, { isOpen: true });
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setBounds({ x: 20, y: 10, width: 1400, height: 900 }));
  socket.send(JSON.stringify({ type: 'input', data: `call own_${server.code}_wipe {}\r` }));
  const slip = await until('the slip', async () => (await api('GET', '/sheet/waiting')).items[0]?.item, 10_000);
  await api('POST', `/own-tools/${server.id}/recall`);
  await api('POST', `/sheet-items/${slip.id}/answer`, { behavior: 'allow', heldMs: 900 });
  await until('the member being told', () => screen.includes('放行單作廢'), 15_000);
  assert.ok(!readFileSync(record, 'utf8').includes('call wipe'), 'nothing was sent');
  mkdirSync(shotsDir, { recursive: true });
  for (const [language, words] of [['zh-TW', '准了，但沒有送出：這個工具已經收回，放行單作廢'], ['en', 'allowed, but not sent: this tool was taken back, so the slip is void']]) {
    await api('PATCH', '/settings?scope=global', { values: { 'language.interface': language } });
    await page.reload();
    await page.locator('[data-testid="connection"][data-state="live"][data-ready="true"]').waitFor({ timeout: 20_000 });
    await page.locator(`[data-testid="lineup"] [data-member="${artist}"] [data-testid="member-select"]`).click();
    const strip = page.locator(`[data-testid="ruling-strip"][data-item="${slip.id}"]`);
    await strip.waitFor({ timeout: 15_000 });
    assert.ok((await strip.innerText()).includes(words), await strip.innerText());
    await page.evaluate(() => document.fonts.ready);
    await page.locator(`[data-testid="worksheet"][data-member="${artist}"]`).screenshot({ path: path.join(shotsDir, `allowed-not-sent-${language}.png`) });
  }
  socket.close();
  passed('a heavy tool recalled while its slip waited, then allowed: nothing sent, and the card says why (zh-TW and en)');

  // 4. The secret is nowhere in clear: profile (database included) and project folder, read once LUDYN has closed (so no
  //    file is held open).
  await app.close();
  app = undefined;
  const hits = [];
  let searched = 0;
  const walk = (dir) => {
    for (const name of readdirSync(dir)) {
      const full = path.join(dir, name);
      if (statSync(full).isDirectory()) walk(full);
      else {
        searched++;
        if (readFileSync(full).includes(SECRET)) hits.push(path.relative(work, full));
      }
    }
  };
  walk(profile);
  walk(project);
  assert.deepEqual(hits, [], `found in: ${hits.join(', ')}`);
  passed(`after closing, searched all ${searched} files of the profile (database included) and the project folder: the value is in none of them`);
} catch (error) {
  exitCode = 1;
  console.error(error);
} finally {
  await app?.close().catch(() => undefined);
}
console.log(exitCode === 0 ? `\n${step} checks passed.` : `\n${step} checks passed before the failure.\nFAILED`);
process.exit(exitCode);
