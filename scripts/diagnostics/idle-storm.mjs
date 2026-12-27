// What keeps LUDYN busy while nothing happens: opens it (stand-in CLI only), step by step (no project, a project, one
// member running), and at each step counts for 5 s: every process's CPU (cores), the window's fetches and WebSocket
// frames by kind, and the window's render/frame callbacks. Nothing is asserted.
//   node scripts/diagnostics/idle-storm.mjs
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import os from 'node:os';
import path from 'node:path';
import { electron } from '../lib/electron.mjs';

const root = path.resolve(import.meta.dirname, '..', '..');
const work = mkdtempSync(path.join(os.tmpdir(), 'ludyn-idle-storm-'));
const profile = path.join(work, 'profile');
const project = path.join(work, 'game');
const bin = path.join(work, 'bin');
for (const folder of [profile, project, bin, path.join(work, 'local')]) mkdirSync(folder, { recursive: true });
writeFileSync(path.join(bin, 'claude.cmd'), ['@echo off', 'set "FAKECLI_PERSONA=claude"', `"${process.execPath}" "${path.join(root, 'tests', 'fixtures', 'fake-cli.mjs')}" %*`, ''].join(os.EOL));
writeFileSync(path.join(profile, 'settings.jsonc'), JSON.stringify({ 'cli.claudeCodePath': path.join(bin, 'claude.cmd') }));
const env = { ...process.env, LOCALAPPDATA: path.join(work, 'local') };
delete env.ELECTRON_RENDERER_URL;
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const app = await electron.launch({ executablePath: createRequire(import.meta.url)('electron'), args: [root, `--profile=${profile}`], env, timeout: 60_000 });
const cores = os.cpus().length;
try {
  await app.firstWindow({ timeout: 30_000 });
  const page = app.windows().find((one) => one.url().includes('index.html'));
  await page.locator('[data-testid="connection"][data-state="live"][data-ready="true"]').waitFor({ timeout: 30_000 });
  const cdp = await page.context().newCDPSession(page);
  await cdp.send('Network.enable');
  await cdp.send('Performance.enable');
  let counts = {};
  const count = (key) => (counts[key] = (counts[key] ?? 0) + 1);
  const urls = new Map();
  cdp.on('Network.webSocketCreated', (e) => urls.set(e.requestId, e.url.replace(/^.*?:\d+/, '')));
  cdp.on('Network.webSocketFrameReceived', (e) => {
    let kind = '';
    try {
      const m = JSON.parse(e.response.payloadData);
      kind = m.topic ?? m.type ?? '';
    } catch {
      kind = 'binary';
    }
    count(`ws<- ${kind}`);
  });
  cdp.on('Network.webSocketFrameSent', (e) => count(`ws-> ${e.response.payloadData.slice(0, 40)}`));
  cdp.on('Network.requestWillBeSent', (e) => count(`${e.request.method} ${e.request.url.replace(/^.*?:\d+/, '').replace(/[a-z]{3}_[a-z0-9]{20}/g, '<id>').slice(0, 60)}`));
  const access = await page.evaluate(() => window.ludynShell.getApiAccess());
  const api = async (method, route, body) => {
    const text = await (await fetch(access.baseUrl + route, { method, headers: { Authorization: `Bearer ${access.token}`, 'Content-Type': 'application/json' }, body: body === undefined ? undefined : JSON.stringify(body) })).text();
    return text ? JSON.parse(text) : null;
  };
  const metric = async () => Object.fromEntries((await cdp.send('Performance.getMetrics')).metrics.map((m) => [m.name, m.value]));
  const look = async (what) => {
    await sleep(4000);
    await app.evaluate(({ app: a }) => a.getAppMetrics().length);
    const before = await metric();
    counts = {};
    await sleep(5000);
    const after = await metric();
    const cpu = await app.evaluate(({ app: a }) => a.getAppMetrics().map((one) => [`${one.type}${one.name ? `(${one.name})` : ''}`, one.cpu.percentCPUUsage]));
    console.log(`\n== ${what}`);
    console.log(`  cores busy: ${cpu.map(([n, v]) => `${n} ${((v * cores) / 100).toFixed(2)}`).join(', ')}`);
    console.log(`  window in 5 s: script ${(after.ScriptDuration - before.ScriptDuration).toFixed(2)}s, layout ${(after.LayoutCount - before.LayoutCount)} times ${(after.LayoutDuration - before.LayoutDuration).toFixed(2)}s, style ${(after.RecalcStyleCount - before.RecalcStyleCount)} times ${(after.RecalcStyleDuration - before.RecalcStyleDuration).toFixed(2)}s, tasks ${(after.TaskDuration - before.TaskDuration).toFixed(2)}s`);
    for (const [k, n] of Object.entries(counts).sort((a, b) => b[1] - a[1]).slice(0, 12)) console.log(`  ${String(n).padStart(6)}  ${k}`);
  };
  await look('no project');
  const made = await api('POST', '/projects', { folderPath: project });
  await page.reload();
  await page.locator('[data-testid="connection"][data-state="live"][data-ready="true"]').waitFor({ timeout: 30_000 });
  await look('one project (reloaded)');
  const id = (await api('POST', `/projects/${made.id}/members`, { roleId: 'engineer', cli: 'claude-code', name: '甲' })).id;
  await api('POST', `/members/${id}/sessions`, { mode: 'fresh' });
  await look('a member running, idle');
} finally {
  await Promise.race([app.close().catch(() => undefined), sleep(10_000)]);
  process.exit(0);
}
