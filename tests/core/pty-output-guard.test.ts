// node-pty's output thread: the error listener LUDYN adds takes only the write-after-close kind and records it;
// anything else is thrown on; a node-pty without that private field changes nothing.
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { test } from 'node:test';
import * as pty from 'node-pty';
import { guardOutputThread, outputThreadErrors, tidyAfterExit } from '../../src/main/pty-host.ts';

const windowsOnly = { skip: process.platform !== 'win32' ? 'ConPTY only' : false };

function shortTerminal(): pty.IPty {
  return pty.spawn(process.env['ComSpec'] ?? 'cmd.exe', ['/d', '/c', 'exit 0'], { cols: 80, rows: 20, cwd: process.cwd(), env: process.env as Record<string, string> });
}
const ended = (terminal: pty.IPty) =>
  new Promise<void>((resolve) =>
    terminal.onExit(() => {
      tidyAfterExit(terminal);
      resolve();
    }),
  );
const workerOf = (terminal: pty.IPty) =>
  (terminal as unknown as { _agent: { _conoutSocketWorker: { _worker: { emit(event: string, error: Error): boolean } } } })._agent._conoutSocketWorker._worker;

test('node-pty 1.1.0 has the output thread where LUDYN looks for it', windowsOnly, async () => {
  const version = createRequire(import.meta.url)('node-pty/package.json').version;
  assert.equal(version, '1.1.0', 'node-pty changed: check guardOutputThread and tidyAfterExit against the new version');
  const terminal = shortTerminal();
  const exit = ended(terminal);
  const missingBefore = outputThreadErrors.missing;
  assert.equal(guardOutputThread(terminal, () => null), true);
  assert.equal(outputThreadErrors.missing, missingBefore);
  await exit;
});

test('a write after the pipe closed (EPIPE, either wording) is taken and recorded with its timing; anything else is thrown on', windowsOnly, async () => {
  const terminal = shortTerminal();
  const exit = ended(terminal);
  const exitedAt = Date.now() - 40;
  guardOutputThread(terminal, () => exitedAt);
  const worker = workerOf(terminal);
  const before = outputThreadErrors.count;
  const ended1 = Object.assign(new Error('This socket has been ended by the other party'), { code: 'EPIPE' });
  const ended2 = Object.assign(new Error('write EPIPE'), { code: 'EPIPE' });
  assert.doesNotThrow(() => worker.emit('error', ended1));
  assert.doesNotThrow(() => worker.emit('error', ended2));
  assert.equal(outputThreadErrors.count, before + 2);
  assert.equal(outputThreadErrors.last?.message, 'write EPIPE');
  assert.ok((outputThreadErrors.last?.msAfterExit ?? -1) >= 40, 'the time since the exit is recorded');
  const other = Object.assign(new Error('something else'), { code: 'EACCES' });
  assert.throws(() => worker.emit('error', other), /something else/);
  assert.throws(() => worker.emit('error', new Error('no code at all')), /no code at all/);
  assert.equal(outputThreadErrors.count, before + 2, 'other errors are not counted as taken');
  await exit;
});

test('without the private field (another node-pty), nothing fails: it is recorded and the terminal works as before', () => {
  const missingBefore = outputThreadErrors.missing;
  const fake = { _agent: {} } as unknown as pty.IPty;
  const expected = process.platform === 'win32';
  assert.equal(guardOutputThread(fake, () => null), false);
  assert.equal(outputThreadErrors.missing, missingBefore + (expected ? 1 : 0));
  assert.equal(guardOutputThread({} as unknown as pty.IPty, () => null), false);
});
