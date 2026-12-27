import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { test } from 'node:test';
import { Printer, type Shown } from '../../src/renderer/show-printed.ts';
import { allowedSize, KEEP_LINES } from '../../src/shared/terminal-sizes.ts';

// A terminal shown again, in xterm without a screen.

const { Terminal } = createRequire(import.meta.url)('@xterm/headless') as { Terminal: new (options: object) => Shown & { buffer: { active: { length: number; getLine(at: number): { translateToString(trim: boolean): string } | undefined } } } };
const make = () => new Terminal({ cols: 80, rows: 24, scrollback: 10_000, allowProposedApi: true, ...KEEP_LINES });
const words = (terminal: ReturnType<typeof make>) => Array.from({ length: terminal.buffer.active.length }, (_, at) => terminal.buffer.active.getLine(at)!.translateToString(true));
const lines = Array.from({ length: 9000 }, (_, n) => `line ${n + 1}\r\n`).join('');
const forged = (columns: number, rows: number) => `\x1b]7770;ludyn-size;${columns};${rows}\x07`;

/** Shown, and everything taken in. */
async function shown(feed: (printer: Printer) => void): Promise<{ text: string[]; sizes: string[]; ms: number }> {
  const terminal = make();
  const sizes: string[] = [];
  const resize = terminal.resize.bind(terminal);
  terminal.resize = (columns, rows) => {
    sizes.push(`${columns}x${rows}`);
    resize(columns, rows);
  };
  const began = Date.now();
  await new Promise<void>((done) => {
    const printer = new Printer(terminal, () => undefined);
    feed(printer);
    const look = () => (printer.busy ? setTimeout(look, 5) : terminal.write('', done));
    look();
  });
  return { text: words(terminal), sizes, ms: Date.now() - began };
}
const whole = (text: string[]) => assert.deepEqual(text.filter((line) => line.startsWith('line ')), Array.from({ length: 9000 }, (_, n) => `line ${n + 1}`));

test('speed: a program that prints something like a size changes nothing: once, two thousand times, in two parts, before or now', async () => {
  const once = lines + forged(2, 1) + 'end';
  const often = lines + Array.from({ length: 2000 }, (_, n) => forged(80 + (n % 2), 24)).join('') + 'end';
  for (const data of [once, often]) {
    const again = await shown((printer) => printer.show(data, [{ at: 0, columns: 80, rows: 24 }]));
    whole(again.text);
    assert.deepEqual(again.sizes, []);
    assert.ok(again.ms < 5000, `${again.ms} ms`);
    const now = await shown((printer) => printer.show(data));
    whole(now.text);
    assert.deepEqual(now.sizes, []);
  }
  const mark = forged(2, 1);
  const parts = await shown((printer) => {
    printer.show(lines + mark.slice(0, 9));
    printer.show(mark.slice(9) + 'end');
  });
  whole(parts.text);
  assert.deepEqual(parts.sizes, []);
});

test('a size that really changed is shown, with every line of the history; what comes meanwhile comes after', async () => {
  const half = lines.indexOf('line 5000\r');
  const again = await shown((printer) => {
    printer.show(lines, [{ at: 0, columns: 100, rows: 30 }, { at: half, columns: 100, rows: 5 }]);
    printer.show('later');
  });
  whole(again.text);
  assert.deepEqual(again.sizes, ['100x30', '100x5']);
  assert.equal(again.text.filter(Boolean).at(-1), 'later');
});

test('opened while a line is half printed, in a narrower pane: the line keeps its end', async () => {
  const start = '[quest] ' + 'x'.repeat(100) + ' ';
  const terminal = make();
  await new Promise<void>((done) => new Printer(terminal, done).show(start + '寫戰鬥的測', [{ at: 0, columns: 120, rows: 30 }]));
  terminal.resize(113, 5);
  await new Promise<void>((done) => terminal.write('試', done));
  assert.ok(words(terminal).join('').includes('寫戰鬥的測試'), words(terminal).join(''));
});

test('a pane too small for a terminal gets the smallest a terminal may have', () => {
  assert.deepEqual(allowedSize(113, 3), { columns: 113, rows: 5 });
  assert.deepEqual(allowedSize(7, 900), { columns: 20, rows: 200 });
  assert.deepEqual(allowedSize(90, 24), { columns: 90, rows: 24 });
});
