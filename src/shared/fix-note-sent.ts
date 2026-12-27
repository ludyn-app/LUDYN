// What of a fix note 回報 goes to LUDYN's developer. One place says it for all three: the sender's LUDYN (what is sent,
// what 會附上什麼 lists), the receiving service (cloud/feedback, which takes nothing else) and the developer's LUDYN
// (which checks again what it fetched). Nothing is imported here but types: the service bundles this file.
import type { FixFacts } from './fix-notes.ts';

/** A mark as it is sent: its place and colour are in the picture already, so only what 會附上什麼 lists goes along. */
export interface SentMark {
  n: number;
  note: string;
  parts: Array<{ code: string }>;
}
export interface SentNote {
  at: string;
  words: string;
  marks: SentMark[];
  facts: FixFacts;
  /** What the sender wants to be called, or ''. Never filled in by LUDYN. */
  from: string;
}

export const FROM_MAX = 40;
export const SENT_WORDS_MAX = 2000;
export const SENT_MARKS_MAX = 50;
const PLACE_MAX = 300;
const ERRORS_MAX = 20;
const PARTS_MAX = 3;
/** The largest one note may be, the text and the picture together. */
export const FEEDBACK_MAX_BYTES = 4 * 1024 * 1024;
/** A picture larger than this on a side is not one of a LUDYN window. */
export const SENT_SIDE_MAX = 10_000;

/** A code from LUDYN's source: no words of the screen, and no id of a member, a project or anything else. */
export const isPartCode = (code: unknown): code is string => typeof code === 'string' && /^(data-testid=|\.)[A-Za-z][\w.-]{0,79}$/.test(code) && !/_[0-9a-z]{20}/.test(code);
export const isVersion = (text: unknown): text is string => typeof text === 'string' && /^\d{1,4}\.\d{1,4}\.\d{1,4}$/.test(text);
/** "0.10.1" is later than "0.9.9". */
export const versionAtLeast = (mine: string, wanted: string): boolean => {
  const [a, b] = [mine, wanted].map((one) => one.split('.').map((part) => Number.parseInt(part, 10) || 0)) as [number[], number[]];
  for (let at = 0; at < 3; at++) if ((a[at] ?? 0) !== (b[at] ?? 0)) return (a[at] ?? 0) > (b[at] ?? 0);
  return true;
};

/** Exactly what is sent beside the picture. 會附上什麼 shows every field of it; a check holds the two together. */
export const whatGoes = ({ at, words, marks, facts, from }: SentNote): SentNote => ({
  at,
  words,
  marks: marks.map(({ n, note, parts }) => ({ n, note, parts: parts.map(({ code }) => ({ code })) })),
  facts: {
    version: facts.version,
    commit: facts.commit,
    language: facts.language,
    window: { width: facts.window.width, height: facts.window.height },
    scale: facts.scale,
    place: facts.place,
    errors: [...facts.errors],
  },
  from,
});

const record = (value: unknown, keys: readonly string[]): Record<string, unknown> | null => {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
  const given = Object.keys(value);
  return given.length === keys.length && given.every((key) => keys.includes(key)) ? (value as Record<string, unknown>) : null;
};
const text = (value: unknown, most: number): value is string => typeof value === 'string' && value.length <= most;
const line = (value: unknown, most: number): value is string => text(value, most) && !/[\u0000-\u001f\u007f\u2028\u2029]/.test(value);
const number = (value: unknown, most: number): value is number => typeof value === 'number' && Number.isFinite(value) && value >= 0 && value <= most;

/** The note when it is one: these fields, each in its shape, and no other field. Null otherwise. */
export function checkSent(raw: unknown): SentNote | null {
  const note = record(raw, ['at', 'words', 'marks', 'facts', 'from']);
  const facts = record(note?.['facts'], ['version', 'commit', 'language', 'window', 'scale', 'place', 'errors']);
  const size = record(facts?.['window'], ['width', 'height']);
  if (!note || !facts || !size) return null;
  const { at, words, marks, from } = note;
  if (typeof at !== 'string' || !/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z$/.test(at) || Number.isNaN(Date.parse(at))) return null;
  if (!text(words, SENT_WORDS_MAX) || !line(from, FROM_MAX) || !Array.isArray(marks) || marks.length > SENT_MARKS_MAX) return null;
  for (const raw of marks) {
    const mark = record(raw, ['n', 'note', 'parts']);
    if (!mark || !Number.isInteger(mark['n']) || (mark['n'] as number) < 1 || (mark['n'] as number) > 9999 || !text(mark['note'], SENT_WORDS_MAX)) return null;
    if (!Array.isArray(mark['parts']) || mark['parts'].length > PARTS_MAX || !mark['parts'].every((part) => isPartCode(record(part, ['code'])?.['code']))) return null;
  }
  if (!isVersion(facts['version']) || typeof facts['commit'] !== 'string' || !/^[0-9a-f]{0,40}$/.test(facts['commit']) || (facts['language'] !== 'zh-TW' && facts['language'] !== 'en')) return null;
  if (!number(size['width'], 100_000) || !number(size['height'], 100_000) || !number(facts['scale'], 20) || !line(facts['place'], PLACE_MAX)) return null;
  if (!Array.isArray(facts['errors']) || facts['errors'].length > ERRORS_MAX || !facts['errors'].every((code) => typeof code === 'string' && /^[a-z0-9_]{1,80}$/.test(code))) return null;
  return whatGoes(raw as SentNote);
}

/** PNG or JPEG by the file's own first bytes, with its size in pixels; null for anything else. */
export function pictureKind(bytes: Uint8Array): { kind: 'png' | 'jpeg'; width: number; height: number } | null {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const right = (kind: 'png' | 'jpeg', width: number, height: number) => (width > 0 && height > 0 && width <= SENT_SIDE_MAX && height <= SENT_SIDE_MAX ? { kind, width, height } : null);
  if (bytes.length >= 33 && view.getUint32(0) === 0x89504e47 && view.getUint32(4) === 0x0d0a1a0a) {
    return view.getUint32(8) === 13 && view.getUint32(12) === 0x49484452 ? right('png', view.getUint32(16), view.getUint32(20)) : null;
  }
  if (bytes.length < 4 || view.getUint16(0) !== 0xffd8) return null;
  // JPEG: from block to block to the one that says the size.
  for (let at = 2; at + 9 < bytes.length; ) {
    if (bytes[at] !== 0xff) return null;
    const mark = bytes[at + 1]!;
    if (mark === 0xff) at++;
    else if (mark >= 0xc0 && mark <= 0xcf && ![0xc4, 0xc8, 0xcc].includes(mark)) return right('jpeg', view.getUint16(at + 7), view.getUint16(at + 5));
    else if (mark === 0xda || mark === 0xd9 || view.getUint16(at + 2) < 2) return null;
    else at += 2 + view.getUint16(at + 2);
  }
  return null;
}

/** One note as one body: the length of the text, four bytes, then the text (JSON) and the picture. */
export function packSent(note: SentNote, picture: Uint8Array): Uint8Array<ArrayBuffer> {
  const words = new TextEncoder().encode(JSON.stringify(whatGoes(note)));
  const all = new Uint8Array(4 + words.length + picture.length);
  new DataView(all.buffer).setUint32(0, words.length);
  all.set(words, 4);
  all.set(picture, 4 + words.length);
  return all;
}
/** The other way round, checked; which of the two is wrong when it is not such a body. */
export function unpackSent(body: Uint8Array): { note: SentNote; picture: Uint8Array; kind: 'png' | 'jpeg' } | 'bad_note' | 'not_a_picture' {
  if (body.length < 4) return 'bad_note';
  const end = 4 + new DataView(body.buffer, body.byteOffset, body.byteLength).getUint32(0);
  if (end > body.length) return 'bad_note';
  let note: SentNote | null = null;
  try {
    note = checkSent(JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(body.subarray(4, end))));
  } catch {
    // Not JSON.
  }
  if (!note) return 'bad_note';
  const picture = body.subarray(end);
  const kind = pictureKind(picture)?.kind;
  return kind ? { note, picture, kind } : 'not_a_picture';
}
