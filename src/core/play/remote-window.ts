import { randomUUID } from 'node:crypto';
import type { MessageFromCore, PlayOp } from '../process-protocol.ts';
import type * as args from './args.ts';
import { PlayWindowError, type PlayWindow, type WindowCode } from './tools.ts';

// Core's handle on the play window: the pages live in main (WebContentsView is a main API); core decides (the fence,
// passes, levels) and asks main to carry out one page action over the process channel, the same question-and-answer as
// the vault. main answers with the result, or with one of the window's own refusal codes, which come back here as
// PlayWindowError.

/** How long core waits for main to answer one page action before the call fails (typing a long text is the slowest). */
export const PLAY_REQUEST_TIMEOUT_MS = 120_000;

const WINDOW_CODES: ReadonlySet<string> = new Set<WindowCode>(['play_password_field', 'play_sensitive_refused', 'play_target_not_found', 'play_target_covered', 'play_file_input', 'play_devtools_open', 'play_page_gone', 'play_tab_hidden', 'play_no_ai', 'play_script_not_local', 'play_script_failed']);

export class RemotePlayWindow implements PlayWindow {
  #send: (message: MessageFromCore) => void;
  #projectOf: (tabId: string) => string | undefined;
  #waiting = new Map<string, { resolve(value: unknown): void; reject(error: Error): void; timer: ReturnType<typeof setTimeout>; projectId: string; tabId: string }>();
  #onAnswer: ((answer: { projectId: string; tabId: string; ok: boolean; code?: string }) => void) | undefined;

  /**
   * `projectOf` names the project of a play tab (core's tab table): main keeps pages per project session. `onAnswer`
   * hears how each action ended (the desk's "waiting for you to open the play window" line).
   */
  constructor(send: (message: MessageFromCore) => void, projectOf: (tabId: string) => string | undefined, onAnswer?: (answer: { projectId: string; tabId: string; ok: boolean; code?: string }) => void) {
    this.#send = send;
    this.#projectOf = projectOf;
    this.#onAnswer = onAnswer;
  }

  /** main's answer to a request; unknown ids (answered after the time ran out) are dropped. */
  reply(message: { requestId: string; ok: boolean; value?: unknown; code?: string; target?: string; error?: string }): void {
    const waiting = this.#waiting.get(message.requestId);
    if (!waiting) return;
    this.#waiting.delete(message.requestId);
    clearTimeout(waiting.timer);
    this.#onAnswer?.({ projectId: waiting.projectId, tabId: waiting.tabId, ok: message.ok, ...(message.code ? { code: message.code } : {}) });
    if (message.ok) waiting.resolve(message.value);
    else if (message.code && WINDOW_CODES.has(message.code)) waiting.reject(new PlayWindowError(message.code as WindowCode, message.target ?? ''));
    else waiting.reject(new Error(message.error ?? 'The play window failed.'));
  }

  #ask<T>(op: PlayOp, tabId: string, input: Record<string, unknown>): Promise<T> {
    const projectId = this.#projectOf(tabId);
    if (!projectId) return Promise.reject(new PlayWindowError('play_page_gone'));
    return new Promise<T>((resolve, reject) => {
      const requestId = randomUUID();
      const timer = setTimeout(() => {
        this.#waiting.delete(requestId);
        reject(new Error('The play window did not answer in time.'));
      }, PLAY_REQUEST_TIMEOUT_MS);
      timer.unref?.();
      this.#waiting.set(requestId, { resolve: resolve as (value: unknown) => void, reject, timer, projectId, tabId });
      this.#send({ type: 'play.request', requestId, projectId, tabId, op, args: input });
    });
  }

  open(tabId: string, url: string, byBoss = false) {
    return this.#ask<{ url: string; title: string }>('open', tabId, { url, ...(byBoss ? { byBoss } : {}) });
  }
  read(tabId: string) {
    return this.#ask<{ url: string; title: string; text: string; hiddenSkipped: number; controls: Array<{ role: string; text: string }> }>('read', tabId, {});
  }
  click(tabId: string, target: args.Target, options: { button: 'left' | 'right'; double: boolean; cleared?: boolean }) {
    return this.#ask<{ clicked: { tag: string; role: string; text: string; x: number; y: number }; matches: number; urlAfter: string }>('click', tabId, { target, ...options });
  }
  type(tabId: string, target: args.Target | null, text: string, submit: boolean, cleared = false) {
    return this.#ask<{ typedChars: number; into: { tag: string; text: string } }>('type', tabId, { target, text, submit, cleared });
  }
  key(tabId: string, press: args.KeyPress, holdMs: number, repeat: number, cleared = false) {
    return this.#ask<void>('key', tabId, { press, holdMs, repeat, cleared });
  }
  scroll(tabId: string, target: args.Target | null, by: { dx: number; dy: number }) {
    return this.#ask<{ scrollX: number; scrollY: number }>('scroll', tabId, { target, by });
  }
  async screenshot(tabId: string) {
    const shot = await this.#ask<{ png: string; seen: string | null; width: number; height: number; url: string }>('screenshot', tabId, {});
    const png = new Uint8Array(Buffer.from(shot.png, 'base64'));
    return { png, seen: shot.seen === null ? png : new Uint8Array(Buffer.from(shot.seen, 'base64')), width: shot.width, height: shot.height, url: shot.url };
  }
  console(tabId: string, count: number, onlyErrors: boolean) {
    return this.#ask<Array<{ at: string; level: string; text: string; source: string; line: number }>>('console', tabId, { count, onlyErrors });
  }
  network(tabId: string, count: number, onlyFailed: boolean) {
    return this.#ask<Array<{ at: string; method: string; url: string; type: string; status: number | null; fromCache: boolean; error: string | null; blocked: boolean }>>('network', tabId, { count, onlyFailed });
  }
  viewport(tabId: string, preset: args.ViewportPreset) {
    return this.#ask<{ width: number; height: number }>('viewport', tabId, { preset });
  }
  script(tabId: string, code: string, ownPage: boolean) {
    return this.#ask<unknown>('script', tabId, { code, ownPage });
  }
  fields(tabId: string) {
    return this.#ask<{ sensitive: boolean }>('fields', tabId, {});
  }
}
