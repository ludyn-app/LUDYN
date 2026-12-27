// Fix notes 回報: a picture of LUDYN's own window, marked, with a line about what to change. Shared by the window
// (marking) and core (checks, files). The marks are the art reference's own (art-marks.ts); covering is extra: it has
// no number and is painted into the pictures before they leave the window.
import type { ArtMark } from './art-marks.ts';
import type { SentNote } from './fix-note-sent.ts';

export interface CoveredPart {
  x: number;
  y: number;
  w: number;
  h: number;
}
/** A part of the screen a mark points at: only its code, never the words on it, and where it is in the picture. */
export interface ScreenPart extends CoveredPart {
  code: string;
}
export interface FixMark extends ArtMark {
  parts: ScreenPart[];
}
/** What is kept with a note without the user writing it. Version and commit are core's own. */
export interface FixFacts {
  version: string;
  commit: string;
  language: string;
  window: { width: number; height: number };
  scale: number;
  /** One line, in LUDYN's own names only: 書架 › 心得 › 寫心得. */
  place: string;
  errors: string[];
}
/** As it is in its folder. */
export interface KeptFixNote {
  n: number;
  at: string;
  state: 'open' | 'done';
  words: string;
  marks: FixMark[];
  markNext: number;
  covers: CoveredPart[];
  facts: FixFacts;
  /** What the user wants to be called by the developer, or ''. */
  from: string;
  folder: string;
  /** reply.md, if whoever made the change left one; shown only, never acted on. */
  reply: string | null;
  /** Changes with the pictures, so a screen knows to read them again. */
  revision: number;
}
/** Only here; wanted to go, not there yet; with the developer's service; being taken back, not confirmed yet. */
export type FixSending = 'here' | 'waiting' | 'sent' | 'withdrawing';
/** Why it has not gone. */
export interface FixStopped {
  code: 'feedback_offline' | 'feedback_too_fast' | 'feedback_too_large' | 'feedback_refused';
  /** When it goes on by itself (too fast). */
  until?: string;
  /** In MB (too large). */
  size?: number;
  most?: number;
}
/** It goes by itself later; for the others the user has to do something. */
export const goesByItself = (stopped: FixStopped | null): boolean => stopped?.code === 'feedback_offline' || stopped?.code === 'feedback_too_fast';
/** One with what became of it. A sent one's state is the developer's: done when this version has the change. */
export interface FixNote extends KeptFixNote {
  sending: FixSending;
  stopped: FixStopped | null;
  /** The version it is done in, as the developer said. */
  fixedIn: string | null;
}
export interface FixSendingSetup {
  /** This build knows a receiving service. Without one there is no 送出 and nothing about it. */
  service: boolean;
  /** What sending means was read once. */
  told: boolean;
  /** What the user was called the last time. */
  from: string;
  /** The developer's own computer: 收到的回報 is here too. */
  developer: boolean;
}
/** One that somebody else sent, on the developer's computer. */
export interface ReceivedNote extends SentNote {
  n: number;
  fixedIn: string | null;
  folder: string;
}
export interface ReceivedNotes {
  items: ReceivedNote[];
  folder: string;
  stopped: 'feedback_offline' | 'feedback_bad_key' | null;
}
/** What the window sends beside the pictures. */
export interface FixNoteDraft {
  words: string;
  marks: FixMark[];
  markNext: number;
  covers: CoveredPart[];
  facts: FixFacts;
  from: string;
  /** 送出 was pressed, not 只存在這台電腦. */
  send?: boolean;
}

export const FIX_WORDS_MAX = 2000;
/** The longest reply.md that is shown, in characters. */
export const FIX_REPLY_MAX = 2000;
/** The pictures and the text of one note together, as sent to core (a full 4K window is about 2 × 15 MB). */
export const FIX_NOTE_MAX_BYTES = 64 * 1024 * 1024;

const meets = (a: CoveredPart, b: CoveredPart): boolean => a.x < b.x + b.w && b.x < a.x + a.w && a.y < b.y + b.h && b.y < a.y + a.h;
/** The marks without every part that something covered lies on: such a part is not kept at all. */
export const withoutCovered = (marks: readonly FixMark[], covers: readonly CoveredPart[]): FixMark[] => marks.map((mark) => ({ ...mark, parts: mark.parts.filter((one) => !covers.some((cover) => meets(one, cover))) }));

/**
 * One note as one body (application/octet-stream): the lengths of the text and of the first two pictures, four bytes each,
 * then the text (JSON), the picture without marks, the one with them, and a smaller copy of that when it is too large to
 * be sent (or nothing). So that all of it arrives, or nothing does.
 */
export function packFixNote(draft: FixNoteDraft, clean: Uint8Array, picture: Uint8Array, goes: Uint8Array): Uint8Array<ArrayBuffer> {
  const text = new TextEncoder().encode(JSON.stringify(draft));
  const parts = [text, clean, picture, goes];
  const all = new Uint8Array(12 + parts.reduce((sum, one) => sum + one.length, 0));
  const lengths = new DataView(all.buffer);
  let at = 12;
  parts.forEach((one, index) => {
    if (index < 3) lengths.setUint32(index * 4, one.length);
    all.set(one, at);
    at += one.length;
  });
  return all;
}
/** The other way round; null when it is not such a body. */
export function unpackFixNote(body: Uint8Array): { draft: unknown; clean: Uint8Array; picture: Uint8Array; goes: Uint8Array } | null {
  if (body.length < 12) return null;
  const lengths = new DataView(body.buffer, body.byteOffset, body.length);
  const text = 12 + lengths.getUint32(0);
  const clean = text + lengths.getUint32(4);
  const picture = clean + lengths.getUint32(8);
  if (picture > body.length) return null;
  try {
    return { draft: JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(body.subarray(12, text))), clean: body.subarray(text, clean), picture: body.subarray(clean, picture), goes: body.subarray(picture) };
  } catch {
    return null;
  }
}
