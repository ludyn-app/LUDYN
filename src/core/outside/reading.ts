import { closeSync, fstatSync, openSync, readdirSync, readSync, realpathSync, statSync } from 'node:fs';
import path from 'node:path';
import { conflict, notFound, unprocessable } from '../errors.ts';

// Reading a project's files for the member outside every project, only once the user has allowed it.

export const LIMITS = { fileBytes: 256 * 1024, charsAtOnce: 12_000, entries: 500, depth: 8, consentMs: 30 * 60_000 } as const;

/**
 * The user's "let her read it this once": one conversation, one project. Whatever ends it closes it for good: the turn
 * ending, the next one starting (pressing Esc ends a turn without saying so), the conversation ending, the project
 * going, another working folder, half an hour. It lives in memory only, so it never outlives LUDYN.
 */
export class ReadConsent {
  #grant: { sessionId: string; projectId: string; until: number } | null = null;
  #clock: () => number;

  constructor(clock: () => number = Date.now) {
    this.#clock = clock;
  }

  grant(sessionId: string, projectId: string): void {
    this.#grant = { sessionId, projectId, until: this.#clock() + LIMITS.consentMs };
  }

  close(): void {
    this.#grant = null;
  }

  /** The project that may be read now in this conversation, or null. Asked again at every read. */
  projectFor(sessionId: string | null): string | null {
    if (this.#grant && this.#clock() >= this.#grant.until) this.#grant = null;
    return this.#grant && sessionId !== null && this.#grant.sessionId === sessionId ? this.#grant.projectId : null;
  }
}

const DEVICE = /^(con|prn|aux|nul|com[0-9¹²³]|lpt[0-9¹²³]|conin\$|conout\$)(\..*)?$/i;
/** Files that hold keys and passwords, by name. */
const SECRET = [/^\.env(\..*)?$/i, /\.(pem|key|p12|pfx|jks|keystore|kdbx|ppk)$/i, /^id_(rsa|dsa|ecdsa|ed25519)/i, /^\.(npmrc|netrc|pypirc|git-credentials)$/i, /^credentials(\..*)?$/i];

/** A name no path may go through: version control's own folder, a device, a stream, a name Windows reads as another. */
export const refusedName = (name: string) => name === '' || name === '.' || name === '..' || name.toLowerCase() === '.git' || /[:\u0000-\u001f<>"|?*]/.test(name) || /[. ]$/.test(name) || DEVICE.test(name);
export const secretName = (name: string) => SECRET.some((pattern) => pattern.test(name));
const refused = () => unprocessable('path_not_allowed', 'This path cannot be read.');

function segmentsOf(relative: string): string[] {
  if (/^[\\/]/.test(relative) || path.isAbsolute(relative)) throw refused();
  const names = relative.split(/[\\/]/).filter((name, index, all) => !(name === '' && index === all.length - 1));
  if (names.some(refusedName)) throw refused();
  return names;
}

/** Where a path inside the project really is. It must really be inside, and no part of where it really is may be refused. */
function locate(root: string, relative: string): { realRoot: string; real: string } {
  const names = segmentsOf(relative);
  let realRoot: string;
  let real: string;
  try {
    realRoot = realpathSync.native(root);
    real = realpathSync.native(path.join(realRoot, ...names));
  } catch {
    throw notFound('file_not_found', 'There is no such file in this project.');
  }
  const within = path.relative(realRoot, real);
  if (within !== '' && (within.startsWith('..') || path.isAbsolute(within))) throw refused();
  if (within !== '' && within.split(path.sep).some(refusedName)) throw refused();
  return { realRoot, real };
}

/** One part of a text file, at most LIMITS.charsAtOnce characters from `from`. */
export function readProjectFile(root: string, relative: string, from = 0): { path: string; text: string; from: number; to: number; total: number } {
  const { realRoot, real } = locate(root, relative);
  const shown = path.relative(realRoot, real).split(path.sep).join('/');
  if (shown === '' || secretName(path.basename(real))) throw refused();
  let handle: number;
  try {
    handle = openSync(real, 'r');
  } catch {
    throw notFound('file_not_found', 'There is no such file in this project.');
  }
  try {
    const opened = fstatSync(handle, { bigint: true });
    if (!opened.isFile()) throw unprocessable('not_a_file', 'This is not a file.');
    // A second name of one file may be a file from anywhere on the disk.
    if (opened.nlink > 1n) throw refused();
    if (opened.size > BigInt(LIMITS.fileBytes)) throw unprocessable('file_too_big', `Files over ${LIMITS.fileBytes / 1024} KB are not read.`);
    // What was opened is what was looked at: nothing was put in its place in between.
    const again = statSync(real, { bigint: true });
    if (realpathSync.native(real) !== real || again.ino !== opened.ino || again.dev !== opened.dev) throw refused();
    const bytes = Buffer.alloc(Number(opened.size));
    let got = 0;
    while (got < bytes.length) {
      const count = readSync(handle, bytes, got, bytes.length - got, got);
      if (count === 0) break;
      got += count;
    }
    const content = bytes.subarray(0, got);
    if (content.includes(0)) throw unprocessable('not_text', 'This is not a text file.');
    const text = content.toString('utf8');
    const start = Math.min(Math.max(0, Math.floor(Number.isFinite(from) ? from : 0)), text.length);
    // As it goes to her, inside JSON, where a quote or a line break takes two: never more than that either. A longer
    // answer would be put in a file she cannot read.
    let to = Math.min(text.length, start + LIMITS.charsAtOnce);
    for (let over = JSON.stringify(text.slice(start, to)).length - 2 - LIMITS.charsAtOnce; over > 0 && to > start + 1; over = JSON.stringify(text.slice(start, to)).length - 2 - LIMITS.charsAtOnce) to = Math.max(start + 1, to - Math.ceil(over / 6));
    // Never half of a character.
    if (to < text.length && to - 1 > start && (text.charCodeAt(to - 1) & 0xfc00) === 0xd800) to--;
    return { path: shown, text: text.slice(start, to), from: start, to, total: text.length };
  } finally {
    closeSync(handle);
  }
}

/** The files under a folder of the project, nearest first. Links are not followed and not listed. */
export function listProjectFiles(root: string, relative = ''): { files: string[]; more: boolean } {
  const { realRoot, real } = locate(root, relative);
  if (!statSync(real).isDirectory()) throw unprocessable('not_a_folder', 'This is not a folder.');
  const files: string[] = [];
  const waiting: Array<{ folder: string; depth: number }> = [{ folder: real, depth: 1 }];
  let more = false;
  while (waiting.length > 0) {
    const { folder, depth } = waiting.shift()!;
    let entries;
    try {
      entries = readdirSync(folder, { withFileTypes: true });
    } catch {
      continue;
    }
    for (const entry of entries.sort((a, b) => a.name.localeCompare(b.name))) {
      if (entry.isSymbolicLink() || refusedName(entry.name) || secretName(entry.name)) continue;
      const full = path.join(folder, entry.name);
      if (entry.isDirectory()) {
        if (depth < LIMITS.depth) waiting.push({ folder: full, depth: depth + 1 });
        else more = true;
      } else if (entry.isFile()) {
        if (files.length >= LIMITS.entries) return { files, more: true };
        files.push(path.relative(realRoot, full).split(path.sep).join('/'));
      }
    }
  }
  return { files, more };
}

/** The refusal when nothing was allowed (or no longer is). */
export const notAllowed = () => conflict('reading_not_allowed', 'The user has not allowed reading this project in this turn. Ask with ask_to_read_project.');
