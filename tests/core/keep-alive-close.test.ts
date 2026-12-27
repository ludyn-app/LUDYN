import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { test } from 'node:test';
import { KEEP_ALIVE_MS } from '../../src/core/http/server.ts';
import { startTestCore } from './helpers.ts';

// Idle kept-alive connections stay open for 10 minutes, and closing core still closes them at once: closing takes as
// long with one idle connection as with none. Each step's time comes from core's own closing log.

/** Opens one kept-alive connection, makes one request on it and leaves it idle; returns its agent. */
async function idleConnection(baseUrl: string, token: string): Promise<http.Agent> {
  const agent = new http.Agent({ keepAlive: true, maxSockets: 1 });
  await new Promise<void>((resolve, reject) => {
    http
      .get(`${baseUrl}/projects`, { agent, headers: { Authorization: `Bearer ${token}` } }, (response) => {
        response.resume();
        response.on('end', () => resolve());
      })
      .on('error', reject);
  });
  return agent;
}

/** Closes a core and returns how long the last step (the server and the database) took, and the whole. */
async function closeTimed(core: Awaited<ReturnType<typeof startTestCore>>): Promise<{ totalMs: number; serverStepMs: number }> {
  const started = Date.now();
  await core.core.close();
  const totalMs = Date.now() - started;
  const log = readFileSync(path.join(core.dataDir, 'state', 'closing-log.txt'), 'utf8');
  const at = (step: string) => Number(new RegExp(`\\+(\\d+)ms core: ${step}`).exec(log)?.[1]);
  return { totalMs, serverStepMs: at('server and database closed') - at('sessions told to end') };
}

test('the server keeps idle connections for 10 minutes, and closing does not wait for them', async () => {
  assert.equal(KEEP_ALIVE_MS, 600_000);
  const env = { ...process.env, LUDYN_LOG_CLOSING: '1' };
  const plain = await startTestCore({ env });
  const withNone = await closeTimed(plain);
  await plain.reopen();
  await plain.stop();

  const busy = await startTestCore({ env });
  const agent = await idleConnection(busy.core.baseUrl, busy.token);
  const sockets = Object.values(agent.freeSockets).flat();
  assert.equal(sockets.length, 1, 'one idle kept-alive connection');
  const ended = new Promise<number>((resolve) => sockets[0]!.once('close', () => resolve(Date.now())));
  const withOne = await closeTimed(busy);
  const closedAt = await ended;
  console.log(`[measure] closing with no idle connection: ${withNone.totalMs} ms (server step ${withNone.serverStepMs} ms); with one: ${withOne.totalMs} ms (server step ${withOne.serverStepMs} ms)`);
  assert.ok(withOne.serverStepMs < 1000, `the server step does not wait for the idle connection: ${withOne.serverStepMs} ms`);
  assert.ok(withOne.serverStepMs - withNone.serverStepMs < 500, 'about the same as with none');
  assert.ok(closedAt > 0, 'the idle connection was closed by the server');
  agent.destroy();
  await busy.reopen();
  await busy.stop();
});
