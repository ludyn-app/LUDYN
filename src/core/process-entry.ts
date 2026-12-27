// Entry point when core runs as a child process of the desktop shell (Electron utility process).

import { randomUUID } from 'node:crypto';
import { CopyFailedError } from './db/database.ts';
import { keysNotKept } from './errors.ts';
import { startCore, type RunningCore } from './index.ts';
import { getPlainly } from './plain-get.ts';
import type { MessageFromCore, MessageToCore } from './process-protocol.ts';
import type { RoomAnswer, RoomJob } from './simulation/room-code.ts';
import type { TerminalHost, TerminalProcess } from './terminal/host.ts';

interface ParentPort {
  on(event: 'message', listener: (event: { data: unknown }) => void): void;
  postMessage(message: MessageFromCore): void;
}

const parentPort = (process as unknown as { parentPort?: ParentPort }).parentPort;
if (!parentPort) {
  console.error('[core] There is no channel to a parent process. LUDYN starts core itself; it is not meant to be run on its own.');
  process.exit(1);
}

// ---- terminals run in main; this is core's handle on them ---------------------------------

interface RemoteTerminal {
  onData: Array<(data: string) => void>;
  onExit: Array<(exitCode: number) => void>;
  onStarted: Array<(pid: number) => void>;
}
const terminals = new Map<string, RemoteTerminal>();

const remoteTerminalHost: TerminalHost = {
  spawn(options): TerminalProcess {
    const terminalId = randomUUID();
    const terminal: RemoteTerminal = { onData: [], onExit: [], onStarted: [] };
    terminals.set(terminalId, terminal);
    parentPort.postMessage({ type: 'terminal.spawn', terminalId, ...options });
    return {
      write: (data) => parentPort.postMessage({ type: 'terminal.write', terminalId, data }),
      resize: (columns, rows) =>
        parentPort.postMessage({ type: 'terminal.resize', terminalId, columns, rows }),
      kill: () => parentPort.postMessage({ type: 'terminal.kill', terminalId }),
      onData: (listener) => terminal.onData.push(listener),
      onExit: (listener) => terminal.onExit.push(listener),
      onStarted: (listener) => terminal.onStarted.push(listener),
    };
  },
};

// ---- own tools' secrets live in main (safeStorage); this is core's handle on them ------------

const vaultWaiting = new Map<string, { resolve(value: unknown): void; reject(error: Error): void }>();
const askVault = (op: 'available' | 'put' | 'get' | 'remove' | 'keys-kept', name?: string, value?: string) =>
  new Promise<unknown>((resolve, reject) => {
    const requestId = randomUUID();
    vaultWaiting.set(requestId, { resolve, reject });
    parentPort.postMessage({ type: 'vault.request', requestId, op, ...(name !== undefined ? { name } : {}), ...(value !== undefined ? { value } : {}) });
  });
const remoteVault = {
  available: async () => (await askVault('available')) === true,
  put: async (name: string, value: string) => void (await askVault('put', name, value)),
  get: async (name: string) => {
    const value = await askVault('get', name);
    return typeof value === 'string' ? value : undefined;
  },
  remove: async (name: string) => void (await askVault('remove', name)),
};

// ---- thumbnails are made in main (nativeImage); this is core's handle on them ------------------

const thumbWaiting = new Map<string, (made: boolean) => void>();
const makeThumb = (source: string, target: string, size: number) =>
  new Promise<boolean>((resolve) => {
    const requestId = randomUUID();
    thumbWaiting.set(requestId, resolve);
    parentPort.postMessage({ type: 'image.thumb', requestId, source, target, size });
  });

// ---- pictures of simulations, and the sealed room they are played in, are main's too ----------

const drawSvg = (svg: string, target: string, width: number, height: number) =>
  new Promise<boolean>((resolve) => {
    const requestId = randomUUID();
    thumbWaiting.set(requestId, resolve);
    parentPort.postMessage({ type: 'image.draw', requestId, svg, target, width, height });
  });

const roomWaiting = new Map<string, (answer: RoomAnswer) => void>();
const runInRoom = (job: RoomJob) =>
  new Promise<RoomAnswer>((resolve) => {
    const requestId = randomUUID();
    roomWaiting.set(requestId, resolve);
    parentPort.postMessage({ type: 'sim.run', requestId, job });
  });

// ---- the play window's pages live in main; this is core's line to them -------

const playListeners: Array<(message: MessageToCore) => void> = [];
const playChannel = {
  send: (message: MessageFromCore) => parentPort.postMessage(message),
  listen: (handler: (message: MessageToCore) => void) => void playListeners.push(handler),
};

// ---- lifecycle ----------------------------------------------------------------------------

let running: RunningCore | null = null;
let starting = false;

parentPort.on('message', (event) => {
  const message = event.data as MessageToCore;

  switch (message.type) {
    case 'terminal.data':
      for (const listener of terminals.get(message.terminalId)?.onData ?? []) listener(message.data);
      return;

    case 'terminal.started':
      for (const listener of terminals.get(message.terminalId)?.onStarted ?? []) listener(message.pid);
      return;

    case 'terminal.exit': {
      const terminal = terminals.get(message.terminalId);
      terminals.delete(message.terminalId);
      for (const listener of terminal?.onExit ?? []) listener(message.exitCode);
      return;
    }

    case 'vault.reply': {
      const waiting = vaultWaiting.get(message.requestId);
      vaultWaiting.delete(message.requestId);
      if (!waiting) return;
      if (message.ok) waiting.resolve(message.value ?? null);
      else waiting.reject(message.notKept ? keysNotKept() : new Error(message.error ?? 'The vault refused.'));
      return;
    }

    case 'image.reply': {
      const waiting = thumbWaiting.get(message.requestId);
      thumbWaiting.delete(message.requestId);
      waiting?.(message.ok);
      return;
    }

    case 'sim.reply': {
      const waiting = roomWaiting.get(message.requestId);
      roomWaiting.delete(message.requestId);
      waiting?.(message.answer);
      return;
    }

    case 'window.reset':
      running?.windowReset();
      return;

    case 'play.reply':
    case 'play.event':
    case 'play.navcheck':
    case 'play.filecheck':
      for (const listener of playListeners) listener(message);
      return;

    case 'start':
      if (running || starting) return;
      starting = true;
      startCore({
        ...message,
        terminalHost: remoteTerminalHost,
        ownToolsVault: remoteVault,
        keepDeviceKeys: () => void askVault('keys-kept').catch(() => {}),
        publicGet: getPlainly,
        makeThumb,
        drawSvg,
        runInRoom,
        playChannel,
        ...(message.update ? { update: { ...message.update, apply: (info) => parentPort.postMessage({ type: 'update.apply', ...info }) } } : {}),
      }).then(
        (core) => {
          running = core;
          parentPort.postMessage({ type: 'ready', port: core.port });
        },
        (error: unknown) => {
          console.error('[core] failed to start', error);
          parentPort.postMessage({
            type: 'failed',
            message: error instanceof Error ? error.message : String(error),
            ...(error instanceof CopyFailedError ? { copyFailed: { folder: error.folder, reason: error.reason } } : {}),
          });
        },
      );
      return;

    case 'stop': {
      const stopping = running ? running.close() : Promise.resolve();
      void stopping.finally(() => process.exit(0));
      return;
    }
  }
});
