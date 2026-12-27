// The browser extension and LUDYN's one local entrance for it. Shared by core (the entrance, pairing), the window (the
// settings tab) and the tests. The extension itself (resources/browser-extension/) is plain JavaScript and repeats the
// few values it needs; tests/core/browser-ext.test.ts checks they agree.

/**
 * The entrance's port on 127.0.0.1: fixed so the extension finds LUDYN without the user typing anything.
 */
export const BROWSER_GATE_PORT = 47852;
/**
 * The extension's id, the same on every computer: derived from the public key in its manifest (`key`), checked by
 * tests/core/browser-ext.test.ts. The entrance compares the Origin header with exactly this.
 */
export const BROWSER_EXT_ID = 'adflbpnlhilfbkejenfmhkjpfobhkcle';
export const BROWSER_EXT_ORIGIN = `chrome-extension://${BROWSER_EXT_ID}`;

/** Pairing codes: 8 characters none of 0 O 1 I L, shown 4-4; once, 10 minutes, 5 wrong tries. */
export const PAIR_CODE_ALPHABET = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789';
export const PAIR_CODE_LENGTH = 8;
export const PAIR_CODE_MINUTES = 10;
export const PAIR_CODE_TRIES = 5;

/** Limits. */
export const GATE_BODY_MAX_BYTES = 28 * 1024 * 1024;
export const GATE_PAIR_BODY_MAX_BYTES = 4 * 1024;
export const GATE_TITLE_MAX = 300;
export const GATE_URL_MAX = 2048;
export const GATE_TAKE_MAX = 500;
export const GATE_PER_SECOND = 1;
export const GATE_PER_MINUTE = 30;
/** A request that takes longer than this is cut. */
export const GATE_REQUEST_MS = 15_000;
/** Connections open at once. */
export const GATE_CONNECTIONS_MAX = 4;

/** The two languages the entrance may name: nothing else is ever sent. */
export type GateLanguage = 'zh-TW' | 'en';
export type GateBrowser = 'Chrome' | 'Edge';

/**
 * Everything the entrance can answer besides a success: the extension maps each to its own words.
 * `pair_first` is the same answer to every request without a pairing, whatever it asked.
 */
export type GateRefusal = 'refused' | 'pair_first' | 'pair_cancelled' | 'unsupported' | 'bad_code' | 'too_big' | 'unreadable' | 'too_fast' | 'no_project' | 'invalid';

/** A code as the user may type it: case, the dash and spaces do not matter. */
export function normalizeCode(raw: string): string {
  return raw.replace(/[\s-]/g, '').toUpperCase();
}

/** A code for showing: 4-4. */
export function showCode(code: string): string {
  return `${code.slice(0, 4)}-${code.slice(4)}`;
}

/** The language the extension is told: "system" follows the same rule as the window (Chinese, else English). */
export function gateLanguage(setting: string | undefined, systemLocale: string): GateLanguage {
  if (setting === 'zh-TW' || setting === 'en') return setting;
  return systemLocale.toLowerCase().startsWith('zh') ? 'zh-TW' : 'en';
}
