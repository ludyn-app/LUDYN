import { execFileSync } from 'node:child_process';
import http from 'node:http';
import { test } from 'node:test';
import { call, startTestCore } from '../../tests/core/helpers.ts';

// Diagnostic, run by hand: node --test scripts/diagnostics/keep-alive-reset.test.ts Does a request after the test
// process was blocked by a synchronous child (as people-p5's gitIn does) meet ECONNRESET, and which side closed the
// connection? The core's server and the test's client share this one process.

test('a request right after the process was blocked about as long as the server keeps idle connections', async () => {
  const core = await startTestCore();
  const server = (core.core as unknown as { server?: http.Server }).server;
  console.log(`[diag] server keepAliveTimeout: ${server?.keepAliveTimeout ?? 'unknown (default 5000)'} ms; client agent keepAlive: ${http.globalAgent.options.keepAlive}`);
  const results: Record<string, { ok: number; reset: number }> = {};
  for (const blockMs of [4500, 4900, 5000, 5100, 5500]) {
    const tally = { ok: 0, reset: 0 };
    for (let round = 0; round < 6; round++) {
      await call(core, '/projects'); // leaves a kept-alive connection behind
      // Block this process the way a synchronous git call does: timers of the server cannot run meanwhile.
      execFileSync(process.execPath, ['-e', `const end = Date.now() + ${blockMs}; while (Date.now() < end) {}`]);
      try {
        await call(core, '/projects');
        tally.ok++;
      } catch (error) {
        if ((error as { code?: string }).code === 'ECONNRESET') tally.reset++;
        else throw error;
      }
    }
    results[`blocked ${blockMs} ms`] = tally;
  }
  console.log(`[diag] ${JSON.stringify(results)}`);
  await core.stop();
});
