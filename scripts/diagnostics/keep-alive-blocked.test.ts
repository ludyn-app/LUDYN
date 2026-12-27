// Diagnostic: a kept-alive connection idles up to near the server's keepAliveTimeout (Node's default, 5 s), then the
// client's process is held by a synchronous busy loop for 300-1500 ms, as a synchronous git call or a heavy test step
// would, and the connection is used again at once. Once with the core in the same process as the client (as in the core
// tests), once with the core in a process of its own (as the window and the CLIs are).
//   node --test scripts/diagnostics/keep-alive-blocked.test.ts
import { spawn } from 'node:child_process';
import http from 'node:http';
import path from 'node:path';
import { createInterface } from 'node:readline';
import { test } from 'node:test';
import { call, startTestCore } from '../../tests/core/helpers.ts';

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
const hold = (ms: number) => {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    // the client's own event loop cannot run
  }
};
const IDLE = [4400, 4700, 4900];
const HOLD = [300, 800, 1500];
const ROUNDS = 4;

/** One kept-alive GET at a time, through one agent, as the test client does. */
function getter(baseUrl: string, token: string) {
  const agent = new http.Agent({ keepAlive: true, maxSockets: 1 });
  return () =>
    new Promise<void>((resolve, reject) => {
      const request = http.request(`${baseUrl}/projects`, { agent, headers: { Authorization: `Bearer ${token}` } }, (response) => {
        response.resume();
        response.on('end', () => resolve());
      });
      request.on('error', reject);
      request.end();
    });
}

async function tally(get: () => Promise<void>): Promise<Record<string, { ok: number; reset: number }>> {
  const results: Record<string, { ok: number; reset: number }> = {};
  for (const idle of IDLE) {
    for (const held of HOLD) {
      const count = { ok: 0, reset: 0 };
      for (let round = 0; round < ROUNDS; round++) {
        await get();
        await sleep(idle);
        hold(held);
        try {
          await get();
          count.ok++;
        } catch (error) {
          if ((error as { code?: string }).code === 'ECONNRESET') count.reset++;
          else throw error;
        }
      }
      results[`idle ${idle} + held ${held}`] = count;
    }
  }
  return results;
}

test('core in the same process as the client', { timeout: 900_000 }, async () => {
  const core = await startTestCore();
  const results = await tally(() => call(core, '/projects').then(() => undefined));
  console.log(`[diag] same process: ${JSON.stringify(results)}`);
  await core.stop();
});

test('core in a process of its own', { timeout: 900_000 }, async () => {
  const child = spawn(process.execPath, [path.join(import.meta.dirname, 'core-alone.ts')], { stdio: ['pipe', 'pipe', 'inherit'] });
  const first = await new Promise<string>((resolve) => createInterface({ input: child.stdout! }).once('line', resolve));
  const { baseUrl, token } = JSON.parse(first) as { baseUrl: string; token: string };
  const results = await tally(getter(baseUrl, token));
  console.log(`[diag] own process: ${JSON.stringify(results)}`);
  child.stdin!.end();
  await new Promise((resolve) => child.on('close', resolve));
});
