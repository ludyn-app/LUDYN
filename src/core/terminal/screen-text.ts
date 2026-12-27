import os from 'node:os';
import * as headless from '@xterm/headless';
import type { Terminal } from '@xterm/headless';
import { behindPseudoconsole, KEEP_LINES } from '../../shared/terminal-sizes.ts';

// What a terminal shows, as plain text (assumption 9). Core keeps what a CLI printed as raw
// output, control sequences included. To know what is on the screen (a full-screen interface
// redraws itself over and over), that output has to go through a terminal. This is xterm.js
// without a display, the same terminal the window uses, so the text matches what the user sees
// there.

type TerminalClass = new (options: Record<string, unknown>) => Terminal;
// The package is CommonJS: depending on how it is loaded the class is on the module or on its default.
const TerminalImpl: TerminalClass =
  (headless as unknown as { Terminal?: TerminalClass }).Terminal ?? (headless as unknown as { default: { Terminal: TerminalClass } }).default.Terminal;

/** How many lines of history are kept for reading back. The tail only needs the last few. */
const HISTORY_LINES = 300;

export class ScreenText {
  #terminal: Terminal;

  constructor(columns: number, rows: number) {
    this.#terminal = new TerminalImpl({ cols: columns, rows, scrollback: HISTORY_LINES, allowProposedApi: true, ...KEEP_LINES, ...behindPseudoconsole(os.release()) });
  }

  write(data: string): void {
    this.#terminal.write(data);
  }

  resize(columns: number, rows: number): void {
    this.#terminal.resize(columns, rows);
  }

  dispose(): void {
    this.#terminal.dispose();
  }

  /**
   * The last `count` lines that have something on them, as text: no colours, no cursor
   * movements, no characters that do not print. Resolves once everything written so far has
   * been taken in.
   */
  tail(count: number): Promise<string> {
    return new Promise((resolve) => {
      this.#terminal.write('', () => {
        const buffer = this.#terminal.buffer.active;
        const lines: string[] = [];
        for (let index = 0; index < buffer.length; index++) lines.push(buffer.getLine(index)?.translateToString(true) ?? '');
        while (lines.length > 0 && lines.at(-1)!.trim() === '') lines.pop();
        const kept = lines
          .slice(-count)
          // eslint-disable-next-line no-control-regex
          .map((line) => line.replace(/[\u0000-\u0008\u000b-\u001f\u007f]/g, '').trimEnd());
        while (kept.length > 0 && kept[0]!.trim() === '') kept.shift();
        resolve(kept.join('\n'));
      });
    });
  }
}
