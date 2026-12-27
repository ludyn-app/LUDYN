// Messages between main and the core process. Main starts core as a child process and
// hands it its settings over the process channel, so the token never appears in argv or env.
// The same channel carries terminal traffic: core decides what to run, main runs it (node-pty).

import type { RoomAnswer, RoomJob } from './simulation/room-code.ts';

export interface CoreStartMessage {
  type: 'start';
  /** LUDYN's home folder (see core/config.ts). */
  home: string;
  /** The user's Documents folder, as Windows says it (it may have been moved). */
  documents?: string;
  token: string;
  allowedOrigins: string[];
  appVersion: string;
  resourcesDir: string;
  /** LUDYN's own skill cards. */
  skillsBuiltinDir: string;
  /**
   * This profile's device keys for teams (serialized DeviceKeys), opened by main with Windows' protection. Like the
   * token it travels only over this channel. null: not readable in this run.
   */
  deviceKeys: string | null;
  keysProtected: boolean;
  /** Updating LUDYN itself: the built-in key and address, chosen by main. */
  update?: import('./update/update.ts').UpdateConfig;
  /**
   * The browser extension's local entrance: its fixed port and the extension folder shipped with LUDYN (shown in
   * Settings). Absent in tests and a bare core: no entrance is opened.
   */
  browserGate?: { port: number; extensionFolder: string; extensionFolderInstalled: boolean };
  /** The phone's mailbox, chosen by main. Absent: no mailbox, the phone is off. */
  phone?: { mailbox: string };
  /** Fix notes 回報: the receiving service's address and the developer's key ('' on everybody else's computer). */
  feedback?: { url: string; key: string; devEveryMs?: number };
  /** A stand-in for Tripo on 127.0.0.1, for a smoke of a development run; core refuses any other address. */
  tripoTestBase?: string;
  /**
   * For a smoke of a development run: a file that answers for the market's sources, one for robots.txt, one that says whether
   * a repository is public, a program for the Unity CLI.
   */
  marketStandIn?: string;
  robotsStandIn?: string;
  publicRepoStandIn?: string;
  unityCli?: { command: string; prefix?: string[] };
}

export type MessageToCore =
  | CoreStartMessage
  | { type: 'stop' }
  /**
   * LUDYN's window is gone or loading again (crashed, reloaded): what lived only while a dialog of it was open ends
   * now, the browser extension's pairing code.
   */
  | { type: 'window.reset' }
  | { type: 'terminal.data'; terminalId: string; data: string }
  | { type: 'terminal.exit'; terminalId: string; exitCode: number }
  | { type: 'terminal.started'; terminalId: string; pid: number }
  /** The answer to a thumbnail request (the GDD's art pages): whether the picture was made. */
  | { type: 'image.reply'; requestId: string; ok: boolean; error?: string }
  /** The answer to a simulation played in main's sealed room. */
  | { type: 'sim.reply'; requestId: string; answer: RoomAnswer }
  /** The answer to a vault request (own tools' secrets, kept by main with safeStorage). */
  | { type: 'vault.reply'; requestId: string; ok: boolean; value?: string | boolean | null; error?: string; notKept?: true }
  /** The play window: main's answer to one page action core asked for. */
  | { type: 'play.reply'; requestId: string; ok: boolean; value?: unknown; code?: string; target?: string; error?: string }
  /** The play window: something happened in a tab that core keeps track of (the boss's own input, a page moving). */
  | { type: 'play.event'; event: PlayWindowEvent }
  /** The play window: main asks whether a tab may go to an address (the second check after core's). */
  | { type: 'play.navcheck'; requestId: string; projectId: string; tabId: string; url: string }
  /** The play window: which file one of the project's own addresses means. */
  | { type: 'play.filecheck'; requestId: string; projectId: string; url: string };

/** What main tells core about a play window tab. */
export type PlayWindowEvent =
  | { kind: 'boss-input'; projectId: string; tabId: string }
  | { kind: 'page'; projectId: string; tabId: string; url: string; title: string }
  | { kind: 'blocked'; projectId: string; tabId: string; url: string; why: 'navigation' | 'new-window' | 'download' }
  | { kind: 'fields'; projectId: string; tabId: string; sensitive: boolean }
  /** HTTP authentication came up during a member's action and was cancelled: the boss signs in. */
  | { kind: 'http-auth'; projectId: string; tabId: string; url: string }
  /** The stop key was pressed: every tab a member is operating stops. */
  | { kind: 'stop-key' };

export type MessageFromCore =
  | { type: 'ready'; port: number }
  /** "Restart and update": main swaps the files once LUDYN has closed. */
  | { type: 'update.apply'; version: string; zip: string }
  /** Own tools' secrets: main keeps them with safeStorage. */
  | { type: 'vault.request'; requestId: string; op: 'available' | 'put' | 'get' | 'remove' | 'keys-kept'; name?: string; value?: string }
  // 'keys-kept': whether the device keys are on disk and will open again; answered once that is known.
  /** `copyFailed`: the copy before an upgrade could not be made (CopyFailedError); main says so in the user's language. */
  | { type: 'failed'; message: string; copyFailed?: { folder: string; reason: string } }
  /**
   * A thumbnail for the GDD's art pages (PNG, the longer side 480 px): core has no picture library, main has Electron's
   * nativeImage.
   */
  | { type: 'image.thumb'; requestId: string; source: string; target: string; size: number }
  /** The picture of a simulation: an SVG core wrote, made a PNG at target; answered with image.reply. */
  | { type: 'image.draw'; requestId: string; svg: string; target: string; width: number; height: number }
  /** A member's simulation file to play in the sealed room; answered with sim.reply. */
  | { type: 'sim.run'; requestId: string; job: RoomJob }
  /** The play window: one page action for main to carry out in a play tab of a project. */
  | { type: 'play.request'; requestId: string; projectId: string; tabId: string; op: PlayOp; args: Record<string, unknown> }
  /** The answer to play.navcheck. */
  | { type: 'play.navanswer'; requestId: string; allowed: boolean }
  /** The ports LUDYN listens on: nothing in the play window may reach them. */
  | { type: 'play.ports'; ports: number[] }
  /** The answer to play.filecheck: the file's real place, or null when there is none to give. */
  | { type: 'play.fileanswer'; requestId: string; file: string | null }
  /** Stop or take-over on a tab: main drops what it is still sending there for a member, at once. */
  | { type: 'play.abort'; projectId: string; tabId: string }
  /** A play tab was closed in core: main drops its page. */
  | { type: 'play.close'; projectId: string; tabId: string }
  /** A project was removed: main closes its play tabs and clears its session's sign-ins and storage. */
  | { type: 'play.forget'; projectId: string }
  /** Whether the boss holds a play tab now (taken over; only then may HTTP authentication ask). */
  | { type: 'play.held'; projectId: string; tabId: string; held: boolean }
  /** Whether some member is operating the play window (the stop key is registered only then). */
  | { type: 'play.operating'; operating: boolean; stopKey: string }
  | {
      type: 'terminal.spawn';
      terminalId: string;
      file: string;
      args: string[] | string;
      cwd: string;
      env: Record<string, string>;
      columns: number;
      rows: number;
    }
  | { type: 'terminal.write'; terminalId: string; data: string }
  | { type: 'terminal.resize'; terminalId: string; columns: number; rows: number }
  | { type: 'terminal.kill'; terminalId: string };

/** The page actions of the play window that core asks main for (the PlayWindow interface, src/core/play/tools.ts). */
export type PlayOp = 'open' | 'read' | 'click' | 'type' | 'key' | 'scroll' | 'screenshot' | 'console' | 'network' | 'viewport' | 'script' | 'fields';
