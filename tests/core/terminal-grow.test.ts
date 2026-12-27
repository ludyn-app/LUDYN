import assert from 'node:assert/strict';
import os from 'node:os';
import { createRequire } from 'node:module';
import { test } from 'node:test';
import { NodePtyHost } from '../../src/main/pty-host.ts';
import { behindPseudoconsole, KEEP_LINES } from '../../src/shared/terminal-sizes.ts';

// Windows' own pseudoconsole and xterm, set up as LUDYN sets them up.

interface Screen {
  write(data: string, done?: () => void): void;
  resize(columns: number, rows: number): void;
  dispose(): void;
  buffer: { active: { length: number; getLine(at: number): { translateToString(trim: boolean): string } | undefined } };
}
const { Terminal } = createRequire(import.meta.url)('@xterm/headless') as { Terminal: new (options: object) => Screen };
const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

for (const heights of [[30, 40], [30, 20, 30], [30, 5, 30]]) {
  test(`a terminal made ${heights.join(', then ')} lines tall keeps every line of its history`, async () => {
    const screen = new Terminal({ cols: 80, rows: heights[0], scrollback: 1000, allowProposedApi: true, ...KEEP_LINES, ...behindPseudoconsole(os.release()) });
    const program = "for (let n = 1; n <= 100; n++) console.log('row ' + n); setTimeout(() => {}, 60000);";
    const pty = new NodePtyHost().spawn({ file: process.execPath, args: ['-e', program], cwd: process.cwd(), env: process.env as Record<string, string>, columns: 80, rows: heights[0]! });
    const ended = new Promise((resolve) => pty.onExit(resolve));
    let heard = Date.now();
    pty.onData((data) => {
      heard = Date.now();
      screen.write(data);
    });
    const rows = () => Array.from({ length: screen.buffer.active.length }, (_, at) => screen.buffer.active.getLine(at)!.translateToString(true)).filter((line) => line.startsWith('row '));
    const quiet = async () => {
      const from = Date.now();
      while (Date.now() - Math.max(heard, from) < 700) await sleep(50);
      await new Promise<void>((done) => screen.write('', done));
    };
    const whole = Array.from({ length: 100 }, (_, n) => `row ${n + 1}`);
    try {
      for (const deadline = Date.now() + 15_000; !rows().includes('row 100') && Date.now() < deadline; ) await sleep(50);
      await quiet();
      assert.deepEqual(rows(), whole, 'printed');
      for (const height of heights.slice(1)) {
        pty.resize(80, height);
        screen.resize(80, height);
        await quiet();
        assert.deepEqual(rows(), whole, `${height} lines tall`);
      }
    } finally {
      pty.kill();
      await ended;
      screen.dispose();
    }
  });
}

test('the build number comes from the system version', () => {
  assert.deepEqual(behindPseudoconsole('10.0.26200'), { windowsPty: { backend: 'conpty', buildNumber: 26200 } });
  assert.deepEqual(behindPseudoconsole(''), {});
});
