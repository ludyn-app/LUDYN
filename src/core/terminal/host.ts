// core decides what to run; whoever owns the operating-system side runs it.
// In the desktop app that is main, using node-pty (src/main/pty-host.ts), reached through
// the process channel (src/core/process-entry.ts). Tests plug in a host directly.

export interface TerminalSpawn {
  file: string;
  /** An array is quoted by the host; a string is the raw command line (Windows). */
  args: string[] | string;
  cwd: string;
  env: Record<string, string>;
  columns: number;
  rows: number;
}

export interface TerminalProcess {
  write(data: string): void;
  resize(columns: number, rows: number): void;
  /** Ends the program and everything it started. */
  kill(): void;
  onData(listener: (data: string) => void): void;
  /** Called once. A program that could not be started also ends up here. */
  onExit(listener: (exitCode: number) => void): void;
  /** Called once with the program's process ID, when the host knows it (agy's seats, adapters/agy-tools-relay.ts). */
  onStarted?(listener: (pid: number) => void): void;
}

export interface TerminalHost {
  spawn(options: TerminalSpawn): TerminalProcess;
}

/** Used when nobody provided a host: every start fails with a clear message. */
export const noTerminalHost: TerminalHost = {
  spawn() {
    throw new Error('No terminal host is connected.');
  },
};
