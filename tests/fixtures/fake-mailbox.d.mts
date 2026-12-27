// Types for fake-mailbox.mjs.
export interface FakeMailbox {
  marker: 'LUDYN_FAKE_MAILBOX';
  url: string;
  dropped: Array<{ box: string; body: Buffer }>;
  requests: Array<{ method: string; path: string; authorization: string | null }>;
  /** Sees every letter dropped before it is kept; 'swallow' keeps it out of the box. */
  tap: ((drop: { box: string; body: Buffer }) => 'swallow' | void) | null;
  /** Letters are kept but their notice on the watch is not sent (a lost notice). */
  mute: boolean;
  /** Every watch is turned away with this answer (null: none is). */
  refuseWatches: { status: number; code: string } | null;
  /** How many watches (WebSockets) a box holds. */
  watchers(box: string): number;
  /** The id /v1/up gives. */
  readonly id: string;
  /** Another mailbox behind the same address: a new id at /v1/up, every box gone. */
  replaceStorage(): void;
  /** The box answers 401 wrong_key while hidden (kept, letters and all); hide(box, false) brings it back. */
  hide(box: string, hidden?: boolean): void;
  /** Every box route answers a bare 401 with no code, as something in between would. */
  plain401: boolean;
  /** A new box is answered only once this settles (null: at once). */
  holdOpens: Promise<unknown> | null;
  /** The mailbox loses a box: its watch is closed with 'box removed', its keys get 401 from then on. */
  remove(box: string): void;
  /** Closes a box's watch: '' as a dropped connection, 'replaced' as another watch opened with the same read key. */
  cut(box: string, reason?: '' | 'replaced'): void;
  /** Puts a letter in a box with no key, as only the mailbox itself could. */
  inject(box: string, body: Uint8Array): void;
  /** The slots put up and not expired. */
  slots(): string[];
  advance(ms: number): void;
  offline(value: boolean): void;
  held(box: string): number;
  close(): Promise<void>;
}
export function startFakeMailbox(options?: { lettersPerBox?: number; bytesPerBox?: number; dropKeysPerBox?: number; boxes?: number; lookupsPerAddressPerMinute?: number; lookupsPerAddressPerHour?: number; lookupsPerMinute?: number }): Promise<FakeMailbox>;
