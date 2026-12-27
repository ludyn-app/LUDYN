import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { findGitBash, readStatusLineSettings, relayStatusLine } from '../../src/core/adapters/claude-statusline.ts';

// LUDYN's statusLine for Claude Code: forwards the JSON, then prints the user's own line.

const json = JSON.stringify({ session_id: 's1', model: { id: 'claude-sonnet-5-5', display_name: 'Sonnet 5.5' }, cwd: 'C:\\專案\\城堡' });

/** A local stand-in for LUDYN's status endpoint. */
async function receiver(): Promise<{ url: string; got: Array<{ auth: string | undefined; body: string }>; close: () => Promise<void> }> {
  const got: Array<{ auth: string | undefined; body: string }> = [];
  const server = http.createServer((request, response) => {
    let body = '';
    request.setEncoding('utf8');
    request.on('data', (chunk) => (body += chunk));
    request.on('end', () => {
      got.push({ auth: request.headers.authorization, body });
      response.writeHead(204).end();
    });
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const port = (server.address() as { port: number }).port;
  return { url: `http://127.0.0.1:${port}/sessions/s1/status`, got, close: () => new Promise((resolve) => server.close(() => resolve())) };
}

/** Runs LUDYN's statusLine command the way Claude Code does on Windows: in Git Bash, or in PowerShell. */
// Not spawnSync: the stand-in server runs in this process and must answer meanwhile.
function runIn(shell: 'bash' | 'powershell', command: string, bash: string | null): Promise<{ status: number | null; stdout: string; stderr: string }> {
  const [file, args] = shell === 'bash' ? [bash!, ['-c', command]] : ['powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', command]];
  return new Promise((resolve) => {
    const child = spawn(file, args, { windowsHide: true });
    let stdout = '';
    let stderr = '';
    child.stdout.setEncoding('utf8').on('data', (chunk) => (stdout += chunk));
    child.stderr.setEncoding('utf8').on('data', (chunk) => (stderr += chunk));
    child.on('close', (status) => resolve({ status, stdout, stderr }));
    child.stdin.end(json, 'utf8');
  });
}

// The user's own statusLine: echoes its stdin back (node is on PATH where these tests run).
const userCommand = 'node -e "process.stdin.pipe(process.stdout)"';
const gitBash = findGitBash(process.env);

for (const shell of ['bash', 'powershell'] as const) {
  test(`in ${shell}: the JSON reaches LUDYN with the status token, and the user's own line is printed as it prints`, { skip: shell === 'bash' && !gitBash ? 'no Git Bash on this computer' : false }, async () => {
    const ludyn = await receiver();
    try {
      for (const runner of [gitBash, null]) {
        if (shell === 'bash' && runner === null) continue; // Claude Code uses PowerShell only without Git Bash
        const setting = relayStatusLine({ statusUrl: ludyn.url, statusToken: 'stat-tok', user: { command: userCommand }, gitBash: runner });
        const result = await runIn(shell, String(setting['command']), gitBash);
        assert.equal(result.status, 0, result.stderr);
        assert.equal(result.stdout, json, `the user's line, unchanged (user command run by ${runner ? 'Git Bash' : 'PowerShell'})`);
      }
      assert.ok(ludyn.got.length >= 1);
      for (const item of ludyn.got) {
        assert.equal(item.auth, 'Bearer stat-tok');
        assert.equal(item.body, json, 'forwarded as it came, Chinese included');
      }
    } finally {
      await ludyn.close();
    }
  });
}

test('with no statusLine of the user\'s own, nothing is printed; with LUDYN not answering, the user\'s line still shows', async () => {
  const ludyn = await receiver();
  try {
    const quiet = await runIn('powershell', String(relayStatusLine({ statusUrl: ludyn.url, statusToken: 't', user: null, gitBash }).command), gitBash);
    assert.equal(quiet.status, 0, quiet.stderr);
    assert.equal(quiet.stdout, '');
    assert.equal(ludyn.got.length, 1);
  } finally {
    await ludyn.close();
  }
  // Nothing listens on this port.
  const started = Date.now();
  const down = await runIn('powershell', String(relayStatusLine({ statusUrl: 'http://127.0.0.1:9/x', statusToken: 't', user: { command: userCommand }, gitBash: null }).command), gitBash);
  assert.equal(down.stdout, json);
  assert.ok(Date.now() - started < 15_000);
});

test('the command has no quotes at its start and no back slashes, so neither shell splits it', () => {
  const command = String(relayStatusLine({ statusUrl: 'http://127.0.0.1:1/s', statusToken: 't', user: { command: 'C:\\x y\\a.exe "q"' }, gitBash: 'C:\\Program Files\\Git\\bin\\bash.exe' }).command);
  assert.match(command, /^powershell -NoProfile -NonInteractive -EncodedCommand [A-Za-z0-9+/=]+$/);
});

test('the user\'s statusLine is read, never written, in Claude Code\'s order; padding and refreshInterval are kept', () => {
  const root = mkdtempSync(path.join(os.tmpdir(), 'statusline-settings-'));
  const project = path.join(root, 'game');
  const config = path.join(root, 'config');
  mkdirSync(path.join(project, '.claude'), { recursive: true });
  mkdirSync(config, { recursive: true });
  const env = { CLAUDE_CONFIG_DIR: config, ProgramFiles: path.join(root, 'none') };
  assert.deepEqual(readStatusLineSettings(project, env), { user: null, managed: false });
  writeFileSync(path.join(config, 'settings.json'), JSON.stringify({ statusLine: { type: 'command', command: 'user-line', padding: 2 }, env: { SECRET: 'x' } }));
  assert.deepEqual(readStatusLineSettings(project, env).user, { command: 'user-line', padding: 2 });
  writeFileSync(path.join(project, '.claude', 'settings.json'), JSON.stringify({ statusLine: { type: 'command', command: 'project-line', refreshInterval: 5 } }));
  assert.deepEqual(readStatusLineSettings(project, env).user, { command: 'project-line', refreshInterval: 5 });
  writeFileSync(path.join(project, '.claude', 'settings.local.json'), JSON.stringify({ statusLine: { type: 'command', command: 'local-line' } }));
  assert.deepEqual(readStatusLineSettings(project, env).user, { command: 'local-line' });
  mkdirSync(path.join(root, 'none', 'ClaudeCode'), { recursive: true });
  writeFileSync(path.join(root, 'none', 'ClaudeCode', 'managed-settings.json'), JSON.stringify({ statusLine: { type: 'command', command: 'admin' } }));
  assert.equal(readStatusLineSettings(project, env).managed, true);
});
