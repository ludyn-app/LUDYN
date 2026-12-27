import { randomBytes } from 'node:crypto';
import type { UpdateConfig } from '../core/update/update.ts';
import { NotKept, type VaultOps } from './secret-vault.ts';
import path from 'node:path';
import { app, utilityProcess, type UtilityProcess } from 'electron';
import type { MessageFromCore, MessageToCore } from '../core/process-protocol.ts';
import type { RoomAnswer, RoomJob } from '../core/simulation/room-code.ts';
import type { ApiAccess } from '../shared/shell-api.ts';
import { closingLog } from '../core/closing-log.ts';
import { NodePtyHost } from './pty-host.ts';
import { StartFailure, type CopyFailed } from './start-failure.ts';
import { TerminalBridge } from './terminal-bridge.ts';

const START_TIMEOUT_MS = 15_000;
// Core writes automatic shift notes and tries to push them for up to 5 seconds before it exits.
const STOP_TIMEOUT_MS = 8_000;

export interface CoreHostOptions {
  /** LUDYN's home folder (core/config.ts). */
  home: string;
  allowedOrigins: string[];
  appVersion: string;
  /** Folder with the third-party notices and provenance record shown on the About page. */
  resourcesDir: string;
  skillsBuiltinDir: string;
  /**
   * The browser extension's local entrance: its fixed port and the extension folder shipped with LUDYN (shown in
   * Settings). Absent in tests and a bare core: no entrance is opened.
   */
  browserGate?: { port: number; extensionFolder: string; extensionFolderInstalled: boolean };
  /** The phone's mailbox address. Absent: none in this build. */
  phoneMailbox?: string;
  /** Fix notes 回報: the receiving service's address and the developer's key ('' on everybody else's computer). */
  feedback?: { url: string; key: string; devEveryMs?: number };
  /** Development runs only: a stand-in for Tripo on 127.0.0.1. */
  tripoTestBase?: string;
  /** Development runs only: a file that answers for the market's sources, one for robots.txt, a program for the Unity CLI. */
  marketStandIn?: string;
  robotsStandIn?: string;
  publicRepoStandIn?: string;
  unityCli?: { command: string; prefix?: string[] };
  /** This profile's device keys for teams, already opened (device-keys.ts); null: they cannot be read in this run. */
  deviceKeys: string | null;
  keysProtected: boolean;
  /** Whether those keys are on disk and will open again (device-keys.ts): waits until that is known. */
  kept(): Promise<boolean>;
  /** Updating LUDYN itself: the built-in key and address. */
  update: UpdateConfig;
  /** "Restart and update": core hands over the checked file; main swaps the files once LUDYN has closed. */
  onUpdateApply(info: { version: string; zip: string }): void;
  /** Own tools' secrets: safeStorage, in main only. */
  vault: VaultOps;
  /** A PNG thumbnail of a picture, the longer side at most `size` px (the GDD's art pages); false when it cannot be read. */
  makeThumb?(source: string, target: string, size: number): boolean;
  /** An SVG core wrote, as a PNG file (draw-svg.ts). */
  drawSvg?(svg: string, target: string, width: number, height: number): Promise<boolean>;
  /** Plays a member's simulation file in the sealed room (sim-room.ts); never throws. */
  runInRoom?(job: RoomJob): Promise<RoomAnswer>;
  /** The play window's messages from core; true when it took the message. */
  onPlay?(message: MessageFromCore): boolean;
  /** Called when core ends while the app is still supposed to be running. */
  onUnexpectedExit(code: number): void;
}

/** Owns the core child process: starts it, knows how to reach it, stops it. */
export class CoreHost {
  #options: CoreHostOptions;
  #child: UtilityProcess | null = null;
  #access: ApiAccess | null = null;
  #stopping = false;
  /** What core waits for to be kept on disk. */
  #keeping = new Set<Promise<void>>();
  #ptyHost = new NodePtyHost();

  constructor(options: CoreHostOptions) {
    this.#options = options;
  }

  get access(): ApiAccess {
    if (!this.#access) throw new Error('core has not started yet.');
    return this.#access;
  }

  #askVault(op: 'available' | 'put' | 'get' | 'remove' | 'keys-kept', name: string, value: string): Promise<string | boolean | undefined | void> {
    const { vault } = this.#options;
    if (op === 'keys-kept') return this.#options.kept();
    if (op === 'available') return vault.available();
    if (op === 'get') return vault.get(name);
    return op === 'put' ? vault.put(name, value) : vault.remove(name);
  }

  /**
   * In the first seconds of a first start, a team being founded or a secret just typed may still wait to be kept
   * (unlock-key.ts): closing lets that end first. With nothing waiting there is nothing to write: keys nobody outside this
   * run knows of are simply made again at the next start.
   */
  async kept(): Promise<void> {
    await Promise.allSettled(this.#keeping);
  }

  start(): Promise<ApiAccess> {
    // A fresh token for every launch. It only ever lives in memory.
    const token = randomBytes(32).toString('base64url');
    const child = utilityProcess.fork(path.join(__dirname, 'core-process.cjs'), [], {
      serviceName: 'LUDYN core',
      stdio: 'inherit',
    });
    this.#child = child;
    const terminals = new TerminalBridge(this.#ptyHost, (message) => child.postMessage(message));

    return new Promise<ApiAccess>((resolve, reject) => {
      let settled = false;
      const fail = (message: string, copyFailed: CopyFailed | null = null) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        reject(new StartFailure(message, copyFailed));
      };
      const timer = setTimeout(
        () => fail('core did not report ready in time.'),
        START_TIMEOUT_MS,
      );

      child.once('spawn', () => {
        const start: MessageToCore = {
          type: 'start',
          home: this.#options.home,
          documents: app.getPath('documents'),
          token,
          allowedOrigins: this.#options.allowedOrigins,
          appVersion: this.#options.appVersion,
          resourcesDir: this.#options.resourcesDir,
          skillsBuiltinDir: this.#options.skillsBuiltinDir,
          deviceKeys: this.#options.deviceKeys,
          keysProtected: this.#options.keysProtected,
          update: this.#options.update,
          ...(this.#options.browserGate ? { browserGate: this.#options.browserGate } : {}),
          ...(this.#options.phoneMailbox ? { phone: { mailbox: this.#options.phoneMailbox } } : {}),
          ...(this.#options.feedback ? { feedback: this.#options.feedback } : {}),
          ...(this.#options.tripoTestBase ?{ tripoTestBase: this.#options.tripoTestBase } : {}),
          ...(this.#options.marketStandIn ? { marketStandIn: this.#options.marketStandIn } : {}),
          ...(this.#options.robotsStandIn ? { robotsStandIn: this.#options.robotsStandIn } : {}),
          ...(this.#options.publicRepoStandIn ? { publicRepoStandIn: this.#options.publicRepoStandIn } : {}),
          ...(this.#options.unityCli ? { unityCli: this.#options.unityCli } : {}),
        };
        child.postMessage(start);
      });

      child.on('message', (message: MessageFromCore) => {
        if (terminals.handle(message)) return;
        if (this.#options.onPlay?.(message)) return;
        if (message.type === 'ready' && !settled) {
          settled = true;
          clearTimeout(timer);
          this.#access = { baseUrl: `http://127.0.0.1:${message.port}`, token };
          resolve(this.#access);
        } else if (message.type === 'failed') {
          fail(message.message, message.copyFailed);
        } else if (message.type === 'update.apply') {
          this.#options.onUpdateApply({ version: message.version, zip: message.zip });
        } else if (message.type === 'image.thumb') {
          let made = false;
          let problem: string | undefined;
          try {
            made = this.#options.makeThumb?.(message.source, message.target, message.size) ?? false;
          } catch (error) {
            problem = error instanceof Error ? error.message : String(error);
          }
          child.postMessage({ type: 'image.reply', requestId: message.requestId, ok: made, ...(problem ? { error: problem } : {}) });
        } else if (message.type === 'image.draw') {
          const { requestId } = message;
          const reply = (made: boolean, problem?: string) => void (this.#child === child && child.postMessage({ type: 'image.reply', requestId, ok: made, ...(problem ? { error: problem } : {}) }));
          const drawing = this.#options.drawSvg?.(message.svg, message.target, message.width, message.height) ?? Promise.resolve(false);
          drawing.then(reply, (error: unknown) => reply(false, error instanceof Error ? error.message : String(error)));
        } else if (message.type === 'sim.run') {
          const { requestId } = message;
          const playing: Promise<RoomAnswer> = this.#options.runInRoom?.(message.job) ?? Promise.resolve({ ok: false, problem: 'room_broke', detail: '' });
          void playing.then((answer) => void (this.#child === child && child.postMessage({ type: 'sim.reply', requestId, answer })));
        } else if (message.type === 'vault.request') {
          const { requestId, op, name = '', value = '' } = message;
          const reply = (answer: object) => void (this.#child === child && child.postMessage({ type: 'vault.reply', requestId, ...answer }));
          const answered = this.#askVault(op, name, value).then(
            (found) => reply({ ok: true, value: found ?? null }),
            (error: unknown) => reply({ ok: false, error: error instanceof Error ? error.message : String(error), ...(error instanceof NotKept ? { notKept: true } : {}) }),
          );
          if (op === 'put' || op === 'keys-kept') {
            this.#keeping.add(answered);
            void answered.finally(() => this.#keeping.delete(answered));
          }
        }
      });

      child.once('exit', (code) => {
        this.#child = null;
        // Whatever core was running must not outlive it.
        this.#ptyHost.killAll();
        if (!settled) {
          fail(`core exited with code ${code} before it was ready.`);
        } else if (!this.#stopping) {
          this.#options.onUnexpectedExit(code);
        }
      });
    });
  }

  /** One message to core (the play window's answers and events). Dropped when core is not running. */
  send(message: MessageToCore): void {
    this.#child?.postMessage(message);
  }

  /** Asks core to close the database and exit; kills it if it does not. */
  stop(): Promise<void> {
    const child = this.#child;
    if (!child) return Promise.resolve();
    this.#stopping = true;
    const log = closingLog(this.#options.home, process.env, 'main');
    log.step('asking core to stop');

    return new Promise<void>((resolve) => {
      const timer = setTimeout(() => {
        log.step('core did not exit in time: killed');
        child.kill();
        resolve();
      }, STOP_TIMEOUT_MS);
      child.once('exit', () => {
        clearTimeout(timer);
        log.step('core exited');
        resolve();
      });
      const stop: MessageToCore = { type: 'stop' };
      child.postMessage(stop);
    });
  }
}
