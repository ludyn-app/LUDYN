import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import { Printer, type Shown } from '../../src/renderer/show-printed.ts';

// A terminal opened while the program in it keeps printing. The stand-in takes every write in, in order, and says it is
// done a moment later, as xterm does.

class Screen implements Shown {
  cols = 80;
  rows = 24;
  /** What was taken in, in order: text, or a size in brackets. */
  took: string[] = [];
  writes = 0;
  #waiting: Array<{ data: string; done: (() => void) | undefined }> = [];
  #timer: NodeJS.Immediate | null = null;

  resize(columns: number, rows: number): void {
    // A size may never overtake text that is not taken in yet.
    assert.equal(this.#waiting.length, 0, 'a size changed with text still waiting');
    [this.cols, this.rows] = [columns, rows];
    this.took.push(`[${columns}x${rows}]`);
  }

  write(data: string, done?: () => void): void {
    this.writes += 1;
    this.#waiting.push({ data, done });
    this.#timer ??= setImmediate(() => {
      this.#timer = null;
      for (const one of this.#waiting.splice(0)) {
        this.took.push(one.data);
        one.done?.();
      }
    });
  }

  get text(): string {
    return this.took.join('');
  }
}
const turn = () => new Promise<void>((done) => setImmediate(done));
const pieces = Array.from({ length: 3000 }, (_, n) => `line ${n + 1}\r\n`);
const before = 'before\r\n';
const start = [{ at: 0, columns: 100, rows: 30 }];

describe('what is printed while a terminal is shown again', () => {
  test('three thousand pieces at once: every character, in order, in a handful of writes, and normal again', async () => {
    const counts: number[] = [];
    for (const much of [300, 3000]) {
      const screen = new Screen();
      let after = 0;
      const printer = new Printer(screen, () => (after += 1));
      printer.show(before, start);
      for (const piece of pieces.slice(0, much)) printer.show(piece);
      while (printer.busy) await turn();
      await turn();
      assert.equal(screen.text, '[100x30]' + before + pieces.slice(0, much).join(''));
      assert.equal(after, 1);
      counts.push(screen.writes);
    }
    assert.equal(counts[0], counts[1], `the number of writes does not grow with the pieces: ${counts.join(', ')}`);
    assert.ok(counts[1]! <= 3, `${counts[1]} writes`);
  });

  test('pieces that never stop coming: it is normal again long before they end', async () => {
    const screen = new Screen();
    let after = -1;
    let sent = 0;
    const printer = new Printer(screen, () => (after = sent));
    printer.show(before, start);
    // Ten pieces before the screen is done with each write, three thousand in all: there is always more waiting.
    for (const piece of pieces) {
      printer.show(piece);
      sent += 1;
      if (sent % 10 === 0) await turn();
    }
    await turn();
    await turn();
    assert.ok(after >= 0 && after <= 100, `normal again after ${after} pieces`);
    assert.equal(printer.busy, false);
    assert.equal(screen.text, '[100x30]' + before + pieces.join(''));
  });

  test('a size in between stays where it was: nothing is put together across it', async () => {
    const screen = new Screen();
    const printer = new Printer(screen, () => undefined);
    printer.show('a', start);
    printer.show('b');
    printer.show('c');
    printer.show('de', [{ at: 0, columns: 90, rows: 20 }, { at: 1, columns: 70, rows: 10 }]);
    printer.show('f');
    printer.show('g');
    while (printer.busy) await turn();
    await turn();
    assert.deepEqual(screen.took, ['[100x30]', 'a', 'bc', '[90x20]', 'd', '[70x10]', 'e', 'fg']);
  });

  test('sizes that come while the last of the rest is being shown, or after everything was shown, wait their turn', async () => {
    const screen = new Screen();
    let after = 0;
    const printer = new Printer(screen, () => (after += 1));
    printer.show('a', start);
    printer.show('b');
    await turn();
    printer.show('c');
    printer.show('d', [{ at: 0, columns: 90, rows: 20 }]);
    while (printer.busy) await turn();
    printer.show('e');
    printer.show('f', [{ at: 0, columns: 60, rows: 15 }]);
    while (printer.busy) await turn();
    await turn();
    assert.equal(screen.text, '[100x30]abc[90x20]de[60x15]f');
    assert.equal(after, 2);
  });

  test('stopped half way: nothing is written any more and nobody is told', async () => {
    const screen = new Screen();
    let after = 0;
    const printer = new Printer(screen, () => (after += 1));
    printer.show('ab', [{ at: 0, columns: 100, rows: 30 }, { at: 1, columns: 90, rows: 20 }]);
    for (const piece of pieces.slice(0, 100)) printer.show(piece);
    while (screen.writes === 0) await Promise.resolve();
    printer.stop();
    const writes = screen.writes;
    printer.show('later');
    for (let n = 0; n < 10; n += 1) await turn();
    printer.show('later still', start);
    for (let n = 0; n < 10; n += 1) await turn();
    assert.equal(screen.writes, writes);
    assert.equal(after, 0);
  });
});
