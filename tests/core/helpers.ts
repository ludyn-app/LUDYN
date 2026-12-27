import { spawnSync } from 'node:child_process';
import { signedIn } from '../fixtures/signed-in.mjs';
import { runningGitProcesses } from '../../src/core/people/git.ts';
import { randomBytes } from 'node:crypto';
import { appendFileSync, existsSync, mkdtempSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { WebSocket } from 'ws';
import { startCore, type CoreOptions, type RunningCore } from '../../src/core/index.ts';
import type { EventMessage } from '../../src/shared/api-types.ts';

// Diagnostic ('socket ended by the other party'): the error's text names no socket, so the whole stack is printed when
// one reaches the top. A monitor only looks: the error still fails the file as before.
process.on('uncaughtExceptionMonitor', (error, origin) => {
  console.log(`[uncaught] ${origin}: ${error instanceof Error ? error.stack : String(error)}`);
});

export const RENDERER_ORIGIN = 'ludyn-ui://app';

export interface TestCore {
  core: RunningCore;
  token: string;
  dataDir: string;
  /** Creates an empty folder that can be registered as a project. */
  makeFolder(name: string): string;
  /** Stops core and starts it again on the same data folder. */
  restart(): Promise<void>;
  /** Starts core again after the test closed it itself (`core.close()`), optionally with other options. */
  reopen(overrides?: Partial<CoreOptions>): Promise<void>;
  stop(): Promise<void>;
}

/**
 * An environment without the ways to a Claude Code, Codex or agy installed on this computer, whatever the test gave: a test
 * without stand-ins finds none, and never runs a real one. A stand-in is one under the temporary folder. With nothing to
 * take out it is the same object: a test may change what it gave while LUDYN runs.
 */
export function withoutRealClis(given: NodeJS.ProcessEnv, root: string): NodeJS.ProcessEnv {
  const temporary = `${path.resolve(os.tmpdir()).toLowerCase()}${path.sep}`;
  const real = (folder: string) => folder !== '' && !path.resolve(folder).toLowerCase().startsWith(temporary) && ['claude', 'codex', 'agy'].some((name) => ['.exe', '.cmd', '.bat'].some((end) => existsSync(path.join(folder, name + end))));
  const env: NodeJS.ProcessEnv = {};
  for (const [name, value] of Object.entries(given)) {
    if (/^path$/i.test(name)) env[name] = (value ?? '').split(path.delimiter).filter((folder) => !real(folder)).join(path.delimiter);
    // The makers' own install folders are under these two: this computer's are not handed on.
    else if (/^(USERPROFILE|LOCALAPPDATA)$/i.test(name) && value?.toLowerCase() === process.env[name.toUpperCase()]?.toLowerCase()) env[name] = path.join(root, 'nobody', name.toLowerCase());
    else env[name] = value;
  }
  return Object.keys(given).every((name) => env[name] === given[name]) ? given : env;
}

export async function startTestCore({ asksWhere, ...overrides }: Partial<CoreOptions> & { asksWhere?: boolean } = {}): Promise<TestCore> {
  const root = mkdtempSync(path.join(os.tmpdir(), 'ludyn-test-'));
  const dataDir = path.join(root, 'data');
  const token = randomBytes(32).toString('base64url');
  const options: CoreOptions = {
    home: dataDir,
    token,
    allowedOrigins: [RENDERER_ORIGIN],
    // Tests never read a real robots.txt; a test hands its own reader in to check window passes against one.
    robotsFetch: null,
    // Nor asks a git host whether a repository is public; a test that is about that answers itself.
    askPublic: async () => 'not-public',
    ...overrides,
    env: withoutRealClis(overrides.env ?? process.env, root),
  };

  // The user of a test has signed in to Claude Code and Codex in LUDYN, unless the test is about that.
  if (asksWhere !== true) signedIn(dataDir);

  const testCore: TestCore = {
    core: await startCore(options),
    token,
    dataDir,
    makeFolder(name) {
      const folder = path.join(root, 'folders', name);
      mkdirSync(folder, { recursive: true });
      return folder;
    },
    async restart() {
      await testCore.core.close();
      testCore.core = await startCore(options);
    },
    async reopen(more = {}) {
      testCore.core = await startCore({ ...options, ...more, env: withoutRealClis(more.env ?? options.env!, root) });
    },
    async stop() {
      await testCore.core.close();
      // Diagnostic: did closing leave git processes of the roster running (their working folder is a project)?
      const stillRunning = runningGitProcesses();
      if (stillRunning.length > 0) console.log(`[stop] git still running after the core closed: ${stillRunning.join(', ')}`);
      const closingLogFile = path.join(dataDir, 'state', 'closing-log.txt');
      if (stillRunning.length > 0 && existsSync(closingLogFile)) {
        const all = readFileSync(closingLogFile, 'utf8');
        console.log(`[stop] its closing log:\n${all.slice(all.lastIndexOf('close started')).trim()}`);
      }
      // Past its budget, closing leaves a running git to finish by itself; its working folder is a project folder
      // the test is about to remove, so wait for it to end.
      await untilGitEnds();
      // Closing tells the CLIs to end and does not wait for them (taskkill /T in the background); their working folder
      // is a project folder about to be removed, so wait until every terminal this core started has ended (tools.test
      // 1.3 under load, 2026-12-16: the folder was still held after 6 s of retries).
      await untilTerminalsEnd(options.terminalHost);
      // A program that was just told to end may hold its folder open for a moment.
      for (let attempt = 0; attempt < 40; attempt++) {
        try {
          rmSync(root, { recursive: true, force: true });
          return;
        } catch {
          await new Promise((resolve) => setTimeout(resolve, 150));
        }
      }
      const terminals = runningTerminals(options.terminalHost);
      throw new Error(`Could not remove ${root}: a started program is probably still running.${terminals.length > 0 ? ` Terminals still running: ${terminals.join(', ')}` : ''}`);
    },
  };
  return testCore;
}

/** The process IDs of the terminals a test core's host still has running (node-pty's host says; others: none). */
const runningTerminals = (host: unknown): number[] => (host as { runningPids?: () => number[] } | undefined)?.runningPids?.() ?? [];

/**
 * Waits until every terminal of `host` has ended (its process ended and node-pty said so), the same way as
 * untilGitEnds: only processes known to be running, at most `limitMs`; past that it fails and names them.
 */
export async function untilTerminalsEnd(host: unknown, limitMs = 30_000): Promise<void> {
  const started = Date.now();
  while (runningTerminals(host).length > 0) {
    if (Date.now() - started > limitMs) {
      throw new Error(`terminals still running ${limitMs} ms after closing: ${runningTerminals(host).join(', ')}`);
    }
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
}

/**
 * Waits until no git started by LUDYN is running (closing past its budget leaves one to finish by itself). It
 * only waits for processes known to be running, at most `limitMs`; past that it fails and names them.
 */
export async function untilGitEnds(limitMs = 30_000): Promise<void> {
  const started = Date.now();
  while (runningGitProcesses().length > 0) {
    if (Date.now() - started > limitMs) {
      throw new Error(`git still running ${limitMs} ms after closing: ${runningGitProcesses().join(', ')}`);
    }
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
}

export interface TestResponse {
  status: number;
  headers: http.IncomingHttpHeaders;
  /** Parsed JSON, or undefined when the body is empty. */
  body: any;
}

export interface CallOptions {
  method?: string;
  /** undefined → the correct token; null → no Authorization header. */
  token?: string | null;
  headers?: Record<string, string>;
  body?: unknown;
  /** Sent as-is instead of JSON-encoding `body` (bytes for the octet-stream routes). */
  rawBody?: string | Buffer;
}

/** When each kept-alive connection last got an answer (for the ECONNRESET diagnostic). */
const lastAnswered = new WeakMap<object, number>();

/** Plain node:http so tests can set Host and Origin, which fetch() does not allow. */
export function call(test: TestCore, pathname: string, options: CallOptions = {}): Promise<TestResponse> {
  const headers: Record<string, string> = { ...options.headers };
  const token = options.token === undefined ? test.token : options.token;
  if (token !== null) headers['Authorization'] = `Bearer ${token}`;

  let payload: string | Buffer | undefined = options.rawBody;
  if (options.body !== undefined) payload = JSON.stringify(options.body);
  if (payload !== undefined && headers['Content-Type'] === undefined) {
    headers['Content-Type'] = 'application/json';
  }
  // node:http adds Content-Length for POST, PUT and PATCH bodies but not for DELETE: an unframed DELETE body stays on
  // the kept-alive connection and is read as the start of the next request (an ECONNRESET). Always framed here.
  if (payload !== undefined && headers['Content-Length'] === undefined) {
    headers['Content-Length'] = String(Buffer.byteLength(payload));
  }

  return new Promise((resolve, reject) => {
    const request = http.request(
      {
        host: '127.0.0.1',
        port: test.core.port,
        path: pathname,
        method: options.method ?? 'GET',
        headers,
      },
      (response) => {
        const chunks: Buffer[] = [];
        response.on('data', (chunk: Buffer) => chunks.push(chunk));
        response.on('end', () => {
          if (request.socket) lastAnswered.set(request.socket, Date.now());
          const text = Buffer.concat(chunks).toString('utf8');
          resolve({
            status: response.statusCode ?? 0,
            headers: response.headers,
            body: text === '' ? undefined : JSON.parse(text),
          });
        });
      },
    );
    request.on('error', (error: NodeJS.ErrnoException) => {
      // Diagnostic: was it a kept-alive connection reused after lying idle, and for how long?
      if (error.code === 'ECONNRESET') {
        const answered = request.socket ? lastAnswered.get(request.socket) : undefined;
        console.log(`[call] ECONNRESET on ${options.method ?? 'GET'} ${pathname}: reused connection ${request.reusedSocket}, idle ${answered ? Date.now() - answered : '?'} ms, port ${test.core.port}`);
      }
      reject(error);
    });
    request.end(payload);
  });
}

export interface EventStream {
  socket: WebSocket;
  /** Resolves with the next event that has not been handed out yet. */
  next(timeoutMs?: number): Promise<EventMessage>;
  received: EventMessage[];
  close(): Promise<void>;
}

export interface OpenEventsOptions {
  headers?: Record<string, string>;
  protocols?: string[];
  origin?: string;
}

function connect(test: TestCore, options: OpenEventsOptions): WebSocket {
  return new WebSocket(`ws://127.0.0.1:${test.core.port}/events`, options.protocols ?? [], {
    headers: options.headers,
    origin: options.origin,
  });
}

export function openEvents(test: TestCore, options?: OpenEventsOptions): Promise<EventStream> {
  const socket = connect(
    test,
    options ?? { headers: { Authorization: `Bearer ${test.token}` } },
  );
  const received: EventMessage[] = [];
  const waiting: Array<(event: EventMessage) => void> = [];
  let handedOut = 0;

  socket.on('message', (raw) => {
    const event = JSON.parse(raw.toString()) as EventMessage;
    received.push(event);
    const waiter = waiting.shift();
    if (waiter) {
      handedOut += 1;
      waiter(event);
    }
  });

  const stream: EventStream = {
    socket,
    received,
    next(timeoutMs = 2000) {
      if (handedOut < received.length) return Promise.resolve(received[handedOut++]!);
      return new Promise((resolve, reject) => {
        const timer = setTimeout(
          () => reject(new Error(`No event arrived within ${timeoutMs} ms.`)),
          timeoutMs,
        );
        waiting.push((event) => {
          clearTimeout(timer);
          resolve(event);
        });
      });
    },
    close() {
      return new Promise((resolve) => {
        if (socket.readyState === socket.CLOSED) return resolve();
        socket.once('close', () => resolve());
        socket.close();
      });
    },
  };

  return new Promise((resolve, reject) => {
    socket.once('open', () => resolve(stream));
    socket.once('error', reject);
  });
}

/** Resolves with the HTTP status the server answered the handshake with when it refuses. */
export function refusedHandshakeStatus(test: TestCore, options: OpenEventsOptions): Promise<number> {
  return new Promise((resolve, reject) => {
    const socket = connect(test, options);
    socket.once('unexpected-response', (_request, response) => {
      response.resume();
      resolve(response.statusCode ?? 0);
    });
    socket.once('open', () => {
      socket.close();
      reject(new Error('The handshake was accepted.'));
    });
    socket.once('error', () => {
      // 'unexpected-response' carries the answer; other errors surface through the test timeout.
    });
  });
}

// Fake CLIs, terminals, waiting ------------------------------------------------------

import { fileURLToPath } from 'node:url';
import { TERMINAL_SUBPROTOCOL, type Member, type TerminalServerMessage } from '../../src/shared/api-types.ts';
import { NodePtyHost } from '../../src/main/pty-host.ts';

const FAKE_CLI = fileURLToPath(new URL('../fixtures/fake-cli.mjs', import.meta.url));

export interface FakeClis {
  /** Pass as `env` to startTestCore: PATH contains only the fake CLIs and Windows itself. */
  env: NodeJS.ProcessEnv;
  /** What the fake CLI wrote down about how it was last started (throws when it has not been started yet). */
  record(name: 'claude' | 'codex' | 'agy'): FakeCliRecord;
  /**
   * Every start's record, oldest first. To find one start, look for its session (env.LUDYN_SESSION_ID): Windows hands a
   * PID out again, so a PID does not tell a new start from an old one (yolo-cli-args hang, 2026-12-15).
   */
  records(name: 'claude' | 'codex' | 'agy'): FakeCliRecord[];
}

export interface FakeCliRecord {
  persona: string;
  pid: number;
  args: string[];
  cwd: string;
  env: Record<string, string>;
  isTerminal: boolean;
  columns: number;
  rows: number;
}

/**
 * Puts batch files named like the real CLIs into a private folder. They start
 * tests/fixtures/fake-cli.mjs, so tests exercise the real launch path without a real CLI.
 */
export function makeFakeClis(names: Array<'claude' | 'codex' | 'agy'>): FakeClis {
  const root = mkdtempSync(path.join(os.tmpdir(), 'ludyn-fakecli-'));
  const bin = path.join(root, 'bin');
  mkdirSync(bin, { recursive: true });
  // The stand-in writes <this>.<when>-<pid>.json, one file per start (tests/fixtures/fake-cli.mjs).
  const recordFile = (name: string) => path.join(root, `started-${name}`);
  const records = (name: string): FakeCliRecord[] =>
    readdirSync(root)
      .filter((file) => file.startsWith(`started-${name}.`) && file.endsWith('.json'))
      .sort()
      .map((file) => JSON.parse(readFileSync(path.join(root, file), 'utf8')) as FakeCliRecord);
  for (const name of names) {
    writeFileSync(
      path.join(bin, `${name}.cmd`),
      [
        '@echo off',
        `set "FAKECLI_PERSONA=${name}"`,
        `set "FAKECLI_RECORD=${recordFile(name)}"`,
        ...(process.env['FAKECLI_HOOK_LOG'] ? [`set "FAKECLI_HOOK_LOG=${process.env['FAKECLI_HOOK_LOG']}"`] : []),
        `"${process.execPath}" "${FAKE_CLI}" %*`,
        '',
      ].join('\r\n'),
    );
  }
  const systemRoot = process.env['SystemRoot'] ?? 'C:\Windows';
  return {
    env: {
      SystemRoot: systemRoot,
      ComSpec: process.env['ComSpec'] ?? path.join(systemRoot, 'System32', 'cmd.exe'),
      PATH: [bin, path.join(systemRoot, 'System32')].join(path.delimiter),
      // Point the "vendor install folders" somewhere empty, so a real CLI is never found.
      USERPROFILE: path.join(root, 'home'),
      LOCALAPPDATA: path.join(root, 'local'),
      TEMP: process.env['TEMP'] ?? os.tmpdir(),
      // What every Windows program has; without them Windows takes seconds to list its programs (agy's relay).
      ...Object.fromEntries(['USERNAME', 'USERDOMAIN', 'SystemDrive', 'windir'].flatMap((name) => (process.env[name] ? [[name, process.env[name]]] : []))),
      // Things a CLI started by LUDYN must not inherit (asserted in the tests).
      CLAUDECODE: '1',
      CLAUDE_CODE_ENTRYPOINT: 'outer',
      ELECTRON_RUN_AS_NODE: '1',
    },
    record: (name) => {
      const all = records(name);
      if (all.length === 0) throw new Error(`${name} has not been started`);
      return all.at(-1)!;
    },
    records,
  };
}

export const ptyHost = () => new NodePtyHost();

/**
 * Waits while there is progress: until `accept` holds, failing only when `progress` (a number that grows with each
 * step, such as the output's length) has not grown for `idleMs`. For checks of "nothing is lost", not of speed: a real
 * stall and a real loss both stop the progress, so neither gets through. The test's own time limit still bounds it.
 * Never for a check whose spec gives a time ("within 2 s").
 */
export async function untilProgressStops<T>(
  read: () => Promise<T> | T,
  accept: (value: T) => boolean,
  progress: (value: T) => number,
  what: string,
  idleMs = 8000,
): Promise<T> {
  let last = await read();
  let seen = progress(last);
  let movedAt = Date.now();
  // For the wait log: the longest stretch with no progress, the figure idleMs limits.
  let longestStill = 0;
  while (!accept(last)) {
    if (Date.now() - movedAt > idleMs) {
      logWait('progress', what, Date.now() - movedAt, idleMs, false);
      throw new Error(`No progress for ${idleMs} ms waiting for ${what}. Last: ${JSON.stringify(last)?.slice(-400)}`);
    }
    await new Promise((resolve) => setTimeout(resolve, 50));
    last = await read();
    const now = progress(last);
    if (now > seen) {
      longestStill = Math.max(longestStill, Date.now() - movedAt);
      seen = now;
      movedAt = Date.now();
    }
  }
  logWait('progress', what, Math.max(longestStill, Date.now() - movedAt), idleMs, true);
  return last;
}

export async function until<T>(
  read: () => Promise<T> | T,
  accept: (value: T) => boolean,
  what: string,
  timeoutMs = 8000,
): Promise<T> {
  const started = Date.now();
  const deadline = started + timeoutMs;
  let last: T;
  do {
    last = await read();
    if (accept(last)) {
      logWait('until', what, Date.now() - started, timeoutMs, true);
      return last;
    }
    await new Promise((resolve) => setTimeout(resolve, 50));
  } while (Date.now() < deadline);
  logWait('until', what, Date.now() - started, timeoutMs, false);
  throw new Error(`Timed out waiting for ${what}. Last value: ${JSON.stringify(last)}`);
}

/**
 * Diagnostic (ConPTY waits near their limits, 2026-12-15): with LUDYN_WAIT_LOG=<file>, every until() and
 * untilProgressStops() adds one JSON line there: the test file, the line that waited, what for, how long it took, its
 * limit and whether it was met. Nothing is written without the variable; no limit changes.
 */
function logWait(kind: 'until' | 'progress', what: string, ms: number, limitMs: number, met: boolean): void {
  const file = process.env['LUDYN_WAIT_LOG'];
  if (!file) return;
  const at = new Error().stack?.split('\n').slice(3).find((line) => !line.includes('helpers.ts') && line.includes('.test.ts'))?.trim().replace(/^at\s+(?:.*\()?(?:file:\/\/\/)?/, '').replace(/\)$/, '') ?? '';
  const testFile = process.argv.find((argument) => argument.endsWith('.test.ts')) ?? '';
  try {
    appendFileSync(file, `${JSON.stringify({ t: Date.now(), testFile: path.basename(testFile), at: path.basename(at), kind, what, ms, limitMs, met })}\n`);
  } catch {
    // A log that cannot be written changes nothing.
  }
}

export const memberOf = async (test: TestCore, memberId: string): Promise<Member> =>
  (await call(test, `/members/${memberId}`)).body;

/** The facts that hold for a member, as words in a fixed order; "away" when no CLI runs and nothing else holds. */
export const factsOf = (member: Member): string => {
  const { now } = member;
  const words = [
    now.running ? 'running' : now.crashedAt ? 'crashed' : 'away',
    now.fresh && 'fresh',
    now.turn && 'working',
    now.question && 'asking',
    now.finished && 'finished',
    now.onBreak && 'break',
  ];
  return words.filter(Boolean).join(' ');
};

/**
 * Waits until one thing is true of the member:
 * working (in a turn, not asking), asking, finished (its turn ended, no new one), quiet
 * (running and neither in a turn nor finished), away (no CLI), crashed.
 */
export const untilState = (test: TestCore, memberId: string, state: 'working' | 'asking' | 'finished' | 'quiet' | 'away' | 'crashed', timeoutMs?: number) =>
  until(
    () => memberOf(test, memberId),
    ({ now }) =>
      state === 'working'
        ? now.turn !== null && now.question === null
        : state === 'asking'
          ? now.question !== null
          : state === 'finished'
            ? now.finished !== null && now.turn === null
            : state === 'quiet'
              ? now.running && !now.turn && !now.finished
              : state === 'crashed'
                ? now.crashedAt !== null
                : !now.running && now.crashedAt === null,
    `member to be ${state}`,
    timeoutMs,
  );

/**
 * A new project has nobody in it. Most tests want one member to work with: this adds one
 * (the assistant role on Claude Code unless told otherwise) and returns its ID.
 */
export async function addMember(test: TestCore, projectId: string, body: Record<string, unknown> = {}): Promise<string> {
  const response = await call(test, `/projects/${projectId}/members`, { method: 'POST', body: { roleId: 'assistant', cli: 'claude-code', ...body } });
  if (response.status !== 201) throw new Error(`could not add a member: ${JSON.stringify(response.body)}`);
  return response.body.id as string;
}

export interface TerminalClient {
  messages: TerminalServerMessage[];
  /** Everything printed so far. */
  text(): string;
  type(data: string): void;
  resize(columns: number, rows: number): void;
  waitFor(needle: string | RegExp, timeoutMs?: number): Promise<string>;
  /** Waits for `needle` while output keeps coming; fails after `idleMs` with no new output. */
  waitForWhileOutputGrows(needle: string | RegExp, idleMs?: number): Promise<string>;
  waitForExit(timeoutMs?: number): Promise<TerminalServerMessage & { type: 'exit' }>;
  close(): Promise<void>;
}

export function openTerminal(test: TestCore, sessionId: string): Promise<TerminalClient> {
  return openTerminalAt(test, `/sessions/${sessionId}/terminal`, sessionId);
}

/** A terminal WebSocket at any path: a member's session, or a run sheet entry (`/run-sheet/{id}/terminal`). */
export function openTerminalAt(test: TestCore, pathname: string, sessionId: string): Promise<TerminalClient> {
  const socket = new WebSocket(
    `ws://127.0.0.1:${test.core.port}${pathname}`,
    [TERMINAL_SUBPROTOCOL],
    { headers: { Authorization: `Bearer ${test.token}` } },
  );
  const messages: TerminalServerMessage[] = [];
  socket.on('message', (raw) => messages.push(JSON.parse(raw.toString()) as TerminalServerMessage));
  // Diagnostic: say which connection an error came from, then let it go on as before (an error with no listener is
  // thrown; this keeps that, with a name on it).
  socket.on('error', (error) => {
    console.log(`[ws] terminal of ${sessionId}, state ${socket.readyState}: ${error.message}`);
    throw error;
  });

  const text = () =>
    messages.map((message) => (message.type === 'output' ? message.data : '')).join('');
  const client: TerminalClient = {
    messages,
    text,
    type: (data) => socket.send(JSON.stringify({ type: 'input', data })),
    resize: (columns, rows) => socket.send(JSON.stringify({ type: 'resize', columns, rows })),
    waitFor: (needle, timeoutMs = 8000) =>
      until(
        text,
        (printed) => (typeof needle === 'string' ? printed.includes(needle) : needle.test(printed)),
        `terminal to print ${needle}`,
        timeoutMs,
      ),
    waitForWhileOutputGrows: (needle, idleMs = 8000) =>
      untilProgressStops(
        text,
        (printed) => (typeof needle === 'string' ? printed.includes(needle) : needle.test(printed)),
        (printed) => printed.length,
        `terminal to print ${needle}`,
        idleMs,
      ),
    waitForExit: async (timeoutMs = 8000) =>
      (await until(
        () => messages.find((message) => message.type === 'exit'),
        (found) => found !== undefined,
        'terminal to report the end of the session',
        timeoutMs,
      )) as TerminalServerMessage & { type: 'exit' },
    close: () =>
      new Promise((resolve) => {
        if (socket.readyState === socket.CLOSED) return resolve();
        socket.once('close', () => resolve());
        socket.close();
      }),
  };
  return new Promise((resolve, reject) => {
    socket.once('open', () => resolve(client));
    socket.once('error', reject);
    socket.once('unexpected-response', (_request, response) =>
      reject(new Error(`terminal handshake refused with ${response.statusCode}`)),
    );
  });
}

/**
 * Removes a test's folder. When something still holds it (EPERM/EBUSY, seen once for people-p5 in a full run), first
 * lists the processes whose command line mentions the folder, so the holder is known the next time.
 */
export function removeFolder(folder: string): void {
  try {
    rmSync(folder, { recursive: true, force: true });
  } catch (error) {
    const code = (error as { code?: string }).code;
    if (code === 'EPERM' || code === 'EBUSY') {
      const needle = path.basename(folder);
      const found = spawnSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', `Get-CimInstance Win32_Process | Where-Object { $_.CommandLine -like '*${needle}*' } | ForEach-Object { "$($_.ProcessId) $($_.Name) $($_.CommandLine)" }`], { encoding: 'utf8', timeout: 20_000 });
      console.log(`[removeFolder] ${code} on ${folder}; processes mentioning it:\n${found.stdout || '(none)'}`);
      // A child of this test process (a git still running in a project folder, say) has the folder as its working
      // directory, which no command line shows: list this process's descendants too.
      const tree = spawnSync(
        'powershell.exe',
        ['-NoProfile', '-NonInteractive', '-Command', `$all = Get-CimInstance Win32_Process; $todo = @(${process.pid}); while ($todo.Count -gt 0) { $parent = $todo[0]; $todo = @($todo | Select-Object -Skip 1); foreach ($p in ($all | Where-Object { $_.ParentProcessId -eq $parent })) { "$($p.ProcessId) (parent $parent) $($p.Name) $($p.CommandLine)"; $todo += $p.ProcessId } }`],
        { encoding: 'utf8', timeout: 20_000 },
      );
      console.log(`[removeFolder] this test process (${process.pid}) still has these descendants:\n${tree.stdout || '(none)'}`);
    }
    throw error;
  }
}

/**
 * Tests that build on each other, each with its own time limit: once one fails, the later ones say so and are skipped
 * instead of failing for no clear reason (one long test is split where the time goes).
 */
export function chainedSteps(): (name: string, body: () => Promise<void>) => void {
  let brokenAt: string | null = null;
  return (name, body) =>
    test(name, async (context) => {
      if (brokenAt) {
        context.skip(`skipped because an earlier step failed: ${brokenAt}`);
        return;
      }
      try {
        await body();
      } catch (error) {
        brokenAt = `${name}: ${error instanceof Error ? error.message.split('\n')[0] : String(error)}`;
        throw error;
      }
    });
}
