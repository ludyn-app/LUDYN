import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { SIGNED_IN, signedInFolder } from '../fixtures/signed-in.mjs';
import { addMember, call, makeFakeClis, openTerminal, ptyHost, startTestCore, untilState } from './helpers.ts';

// Usage through LUDYN with stand-in CLIs: the real statusLine command LUDYN writes for Claude Code is run the way
// Claude Code runs it, with a saved real report; Codex's numbers come from a session file.

const root = path.resolve(import.meta.dirname, '..', '..');
const sample = (() => {
  const lines = readFileSync(path.join(root, 'tests/fixtures/cli-recordings/claude-statusline.jsonl'), 'utf8').trim().split('\n');
  const record = JSON.parse(lines.at(-1)!);
  return (record.status ?? record) as Record<string, any>;
})();

/** Runs LUDYN's statusLine as Claude Code does without Git Bash (PowerShell), with this JSON on stdin. */
function runStatusLine(command: string, body: unknown): Promise<string> {
  return new Promise((resolve) => {
    const child = spawn('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', command], { windowsHide: true });
    let out = '';
    child.stdout.setEncoding('utf8').on('data', (chunk) => (out += chunk));
    child.on('close', () => resolve(out));
    child.stdin.end(JSON.stringify(body), 'utf8');
  });
}

async function until<T>(read: () => Promise<T | null | undefined>, what: string, ms = 20_000): Promise<T> {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    const value = await read();
    if (value) return value;
    await new Promise((resolve) => setTimeout(resolve, 200));
  }
  throw new Error(`Timed out waiting for ${what}`);
}

test('Claude Code: the statusLine fills the badges, context and limits; a turn gets its estimated cost; the end clears it', async () => {
  const clis = makeFakeClis(['claude']);
  const core = await startTestCore({ terminalHost: ptyHost(), env: clis.env });
  try {
    const project = (await call(core, '/projects', { method: 'POST', body: { folderPath: core.makeFolder('game') } })).body;
    const member = await addMember(core, project.id, { roleId: 'engineer', cli: 'claude-code' });
    await call(core, `/members/${member}`, { method: 'PATCH', body: { effort: 'high' } });
    const session = (await call(core, `/members/${member}/sessions`, { method: 'POST', body: {} })).body;
    const terminal = await openTerminal(core, session.id);
    await terminal.waitFor('READY');
    const started = clis.record('claude');
    assert.deepEqual(started.args.slice(started.args.indexOf('--effort'), started.args.indexOf('--effort') + 2), ['--effort', 'high']);
    const settings = JSON.parse(readFileSync(started.args[started.args.indexOf('--settings') + 1]!, 'utf8'));
    const command: string = settings.statusLine.command;
    assert.match(command, /^powershell -NoProfile -NonInteractive -EncodedCommand /);

    assert.equal((await call(core, `/members/${member}`)).body.usage.model, null, 'nothing reported yet');
    await runStatusLine(command, { ...sample, cost: { ...sample.cost, total_cost_usd: 0.1 } });
    const usage = await until(async () => {
      const found = (await call(core, `/members/${member}`)).body.usage;
      return found?.model ? found : null;
    }, 'the badges');
    assert.deepEqual(usage.model, { name: 'Sonnet 5.5', full: 'claude-sonnet-5-5' });
    assert.equal(usage.effort, 'high');
    assert.equal(usage.context.usedPercent, 5);
    assert.equal(usage.context.parts.reduce((sum: number, part: { tokens: number }) => sum + part.tokens, 0), usage.context.usedTokens);
    const overview = (await call(core, '/usage')).body;
    assert.deepEqual(overview.quotas.find((quota: { cli: string }) => quota.cli === 'claude-code').fiveHour.usedPercent, 50);

    // One turn: 0.10 → 0.15.
    terminal.type('start\r');
    await untilState(core, member, 'working');
    await runStatusLine(command, { ...sample, cost: { ...sample.cost, total_cost_usd: 0.15 } });
    terminal.type('finish\r');
    await untilState(core, member, 'finished');
    const lastTurn = await until(async () => (await call(core, `/members/${member}`)).body.usage?.lastTurn, 'the turn ticket', 10_000);
    assert.ok(Math.abs(lastTurn.costUsd - 0.05) < 1e-9, JSON.stringify(lastTurn));
    const perProject = (await call(core, '/usage')).body.projects.find((row: { projectId: string }) => row.projectId === project.id);
    assert.equal(perProject.today.turns, 1);
    assert.ok(Math.abs(perProject.today.costUsd - 0.05) < 1e-9);

    // The session ends: nothing old stays.
    terminal.type('quit\r');
    await terminal.waitForExit();
    await until(async () => ((await call(core, `/members/${member}`)).body.usage === null ? true : null), 'the snapshot to clear');
    await terminal.close();
  } finally {
    await core.stop();
  }
});

test('a limit at 95% puts one line on 我的桌面; put away, it does not come back in the same window', async () => {
  const clis = makeFakeClis(['claude']);
  const core = await startTestCore({ terminalHost: ptyHost(), env: clis.env });
  try {
    const project = (await call(core, '/projects', { method: 'POST', body: { folderPath: core.makeFolder('game') } })).body;
    const member = await addMember(core, project.id, { roleId: 'engineer', cli: 'claude-code' });
    const session = (await call(core, `/members/${member}/sessions`, { method: 'POST', body: {} })).body;
    const terminal = await openTerminal(core, session.id);
    await terminal.waitFor('READY');
    const command: string = JSON.parse(readFileSync(clis.record('claude').args[clis.record('claude').args.indexOf('--settings') + 1]!, 'utf8')).statusLine.command;
    const high = { ...sample, rate_limits: { five_hour: { used_percentage: 96, resets_at: 1795242600 }, seven_day: { used_percentage: 7, resets_at: 1795593600 } } };
    await runStatusLine(command, high);
    const notices = await until(async () => {
      const found = (await call(core, '/usage')).body.notices;
      return found.length > 0 ? found : null;
    }, 'the 95% line');
    assert.deepEqual(notices.map((notice: { cli: string; window: string }) => `${notice.cli}:${notice.window}`), ['claude-code:fiveHour']);
    assert.equal((await call(core, '/usage/notices/dismiss', { method: 'POST', body: { cli: 'claude-code', window: 'fiveHour', signIn: SIGNED_IN['claude-code'] } })).status, 204);
    await runStatusLine(command, { ...high, rate_limits: { ...high.rate_limits, five_hour: { used_percentage: 98, resets_at: 1795242600 } } });
    await new Promise((resolve) => setTimeout(resolve, 1500));
    assert.deepEqual((await call(core, '/usage')).body.notices, [], 'same window: not again');
    terminal.type('quit\r');
    await terminal.waitForExit();
    await terminal.close();
  } finally {
    await core.stop();
  }
});

test('Codex: after a finished turn, model, effort, context, tokens and limits come from its session file', async () => {
  const clis = makeFakeClis(['codex']);
  const core = await startTestCore({ terminalHost: ptyHost(), env: { ...clis.env, CODEX_HOME: path.join(os.tmpdir(), 'the-users-own') } });
  const codexHome = signedInFolder(core.dataDir, 'codex');
  const now = new Date();
  const day = path.join(codexHome, 'sessions', String(now.getFullYear()), String(now.getMonth() + 1).padStart(2, '0'), String(now.getDate()).padStart(2, '0'));
  mkdirSync(day, { recursive: true });
  // The stand-in's notify says thread "fake-thread-0001".
  writeFileSync(
    path.join(day, 'rollout-2026-11-21T10-00-00-fake-thread-0001.jsonl'),
    [
      JSON.stringify({ type: 'turn_context', payload: { model: 'gpt-6.1-sol', effort: 'low' } }),
      JSON.stringify({ type: 'event_msg', payload: { type: 'token_count', info: { last_token_usage: { input_tokens: 9500, cached_input_tokens: 9000, output_tokens: 20, total_tokens: 9520 }, model_context_window: 475_000 }, rate_limits: { primary: { used_percent: 41, window_minutes: 300 }, secondary: { used_percent: 22, window_minutes: 10080 } } } }),
    ].join('\n') + '\n',
  );
  try {
    const project = (await call(core, '/projects', { method: 'POST', body: { folderPath: core.makeFolder('game') } })).body;
    const member = await addMember(core, project.id, { roleId: 'engineer', cli: 'codex' });
    await call(core, `/members/${member}`, { method: 'PATCH', body: { effort: 'low' } });
    const session = (await call(core, `/members/${member}/sessions`, { method: 'POST', body: {} })).body;
    const terminal = await openTerminal(core, session.id);
    await terminal.waitFor('READY');
    assert.ok(clis.record('codex').args.includes('model_reasoning_effort="low"'));
    terminal.type('start\r');
    terminal.type('finish\r');
    const usage = await until(async () => (await call(core, `/members/${member}`)).body.usage?.lastTurn && (await call(core, `/members/${member}`)).body.usage, 'the Codex numbers');
    assert.deepEqual(usage.model, { name: 'gpt-6.1-sol', full: 'gpt-6.1-sol' });
    assert.equal(usage.effort, 'low');
    assert.equal(usage.lastTurn.tokens, 9520);
    assert.equal(usage.lastTurn.costUsd, null, 'Codex reports no amount');
    assert.ok(Math.abs(usage.context.usedPercent - (9500 / 475_000) * 100) < 1e-9);
    const quota = (await call(core, '/usage')).body.quotas.find((item: { cli: string }) => item.cli === 'codex');
    assert.equal(quota.fiveHour.usedPercent, 41);
    assert.equal(quota.sevenDay.usedPercent, 22);
    terminal.type('quit\r');
    await terminal.waitForExit();
    await terminal.close();
  } finally {
    await core.stop();
  }
});
