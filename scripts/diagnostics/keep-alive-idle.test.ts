// Diagnostic: every reset seen in full runs was on a reused connection idle for more than 5 s, and the server's
// keepAliveTimeout is Node's default of 5 s. Here a kept-alive connection really sits idle (no blocking) for times
// around 5 s before it is used again, many times, and the resets are counted.
//   node --test scripts/diagnostics/keep-alive-idle.test.ts
// Under load: node scripts/diagnostics/test-with-load.mjs 11 scripts/diagnostics/keep-alive-idle.test.ts
import http from 'node:http';
import { test } from 'node:test';
import { call, startTestCore } from '../../tests/core/helpers.ts';

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

test('a kept-alive connection used again after sitting idle around the server keepAliveTimeout', { timeout: 600_000 }, async () => {
  const core = await startTestCore();
  console.log(`[diag] client agent keepAlive: ${http.globalAgent.options.keepAlive}`);
  const results: Record<string, { ok: number; reset: number }> = {};
  for (const idleMs of [4800, 4950, 5000, 5050, 5150, 5400]) {
    const tally = { ok: 0, reset: 0 };
    for (let round = 0; round < 8; round++) {
      await call(core, '/projects');
      await sleep(idleMs);
      try {
        await call(core, '/projects');
        tally.ok++;
      } catch (error) {
        if ((error as { code?: string }).code === 'ECONNRESET') tally.reset++;
        else throw error;
      }
    }
    results[`idle ${idleMs} ms`] = tally;
  }
  console.log(`[diag] ${JSON.stringify(results)}`);
  await core.stop();
});
