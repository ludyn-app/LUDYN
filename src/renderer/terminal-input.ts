/**
 * What is typed into a terminal before its connection is open. A newly opened terminal gets the
 * keyboard at once, but its WebSocket may still be connecting; input from that moment waits here
 * and goes out, in order, as soon as the connection opens. If the connection never opens, it is
 * dropped and the terminal says so.
 */
export const WAITING_INPUT_LIMIT = 4096;

/** The part of a WebSocket this needs; tests pass a stand-in. */
export interface InputSocket {
  readonly readyState: number;
  send(data: string, source?: string): void;
}

export interface InputTexts {
  /** Some input did not fit while waiting. */
  dropped(count: number): string;
  /** The connection never opened. */
  notConnected(count: number): string;
}

const CONNECTING = 0;
const OPEN = 1;

export class TerminalInput {
  #socket: InputSocket;
  #waiting: Array<{ data: string; source: string | undefined }> = [];
  #waitingLength = 0;
  #dropped = 0;
  #say: (line: string) => void;
  #texts: InputTexts;

  constructor(socket: InputSocket, say: (line: string) => void, texts: InputTexts) {
    this.#socket = socket;
    this.#say = say;
    this.#texts = texts;
  }

  /** Characters waiting for the connection. */
  get waiting(): number {
    return this.#waitingLength;
  }

  /** Sends now when the connection is open; keeps it while it is still connecting; else drops it. */
  input(data: string, source?: string): void {
    if (this.#socket.readyState === OPEN) {
      this.#socket.send(data, source);
      return;
    }
    if (this.#socket.readyState !== CONNECTING) return;
    const room = WAITING_INPUT_LIMIT - this.#waitingLength;
    const kept = data.slice(0, Math.max(0, room));
    if (kept.length > 0) {
      this.#waiting.push({ data: kept, source });
      this.#waitingLength += kept.length;
    }
    this.#dropped += data.length - kept.length;
  }

  /** The connection opened: what waited goes out in order. */
  opened(): void {
    for (const { data, source } of this.#waiting) this.#socket.send(data, source);
    this.#waiting = [];
    this.#waitingLength = 0;
    if (this.#dropped > 0) this.#say(this.#texts.dropped(this.#dropped));
    this.#dropped = 0;
  }

  /** The connection failed or closed before opening: what waited is dropped, and the terminal says so. */
  failed(): void {
    const lost = this.#waitingLength + this.#dropped;
    this.#waiting = [];
    this.#waitingLength = 0;
    this.#dropped = 0;
    if (lost > 0) this.#say(this.#texts.notConnected(lost));
  }
}
