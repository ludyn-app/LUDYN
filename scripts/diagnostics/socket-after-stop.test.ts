import { test } from 'node:test';
import { addMember, call, makeFakeClis, openTerminal, ptyHost, startTestCore } from '../../tests/core/helpers.ts';

// Diagnostic, run by hand: node --test scripts/diagnostics/socket-after-stop.test.ts The antigravity file failed
// after its last test ended with "This socket has been ended by the other party". Does a test's terminal WebSocket,
// with no 'error' listener, raise an uncaught error when the core goes away under it?

let uncaught = 0;
process.on('uncaughtException', (error) => {
  uncaught++;
  console.log(`[diag] uncaught after the test: ${error.message}`);
});

test('the core stops while a terminal connection is still open, then the client closes it', async () => {
  const clis = makeFakeClis(['claude']);
  const core = await startTestCore({ terminalHost: ptyHost(), env: clis.env });
  const project = (await call(core, '/projects', { method: 'POST', body: { folderPath: core.makeFolder('game') } })).body;
  const member = await addMember(core, project.id, { roleId: 'engineer', cli: 'claude-code' });
  const session = (await call(core, `/members/${member}/sessions`, { method: 'POST', body: {} })).body;
  const terminal = await openTerminal(core, session.id);
  await terminal.waitFor('READY');
  await core.stop();
  // The test would now close its client (or type), as the agy test's last lines do.
  terminal.type('hello\r');
  await Promise.race([terminal.close(), new Promise((resolve) => setTimeout(resolve, 3000))]);
  await new Promise((resolve) => setTimeout(resolve, 1000));
  console.log(`[diag] uncaught errors seen: ${uncaught}`);
});
