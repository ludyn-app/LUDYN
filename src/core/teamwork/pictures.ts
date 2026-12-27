import { createHash } from 'node:crypto';
import { mkdirSync, readdirSync, readFileSync, realpathSync, rmSync, statSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import type { Language } from '../../shared/api-types.ts';

// A quest turned in must carry a picture. A file counts as a picture by what its first bytes say, never by its name:
// PNG, JPEG, GIF or WebP whose width and height can be read and are both at least 64 pixels, at most 16 MB. LUDYN does
// not look at what a picture shows, does not decode it and runs nothing in it.

export const PICTURE_MAX_BYTES = 16 * 1024 * 1024;
/** At most this many pictures are counted per turn-in; other files are only recorded by path. */
export const PICTURE_MAX_COUNT = 8;
export const PICTURE_MIN_SIDE = 64;
/** The profile folder that keeps the copy made when a quest is turned in. */
export const PICTURES_FOLDER = 'handover-pictures';

export type PictureFormat = 'png' | 'jpeg' | 'gif' | 'webp';
export const EXTENSION: Record<PictureFormat, string> = { png: 'png', jpeg: 'jpg', gif: 'gif', webp: 'webp' };

/** The format and size a file's first bytes give, or null when they are not one of the four kinds or give no size. */
export function readPictureHeader(bytes: Buffer): { format: PictureFormat; width: number; height: number } | null {
  const at = (offset: number, length: number) => bytes.length >= offset + length;
  // PNG: the signature, then the IHDR chunk with width and height (big-endian).
  if (at(0, 24) && bytes.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) {
    if (bytes.toString('latin1', 12, 16) !== 'IHDR') return null;
    return sized('png', bytes.readUInt32BE(16), bytes.readUInt32BE(20));
  }
  // GIF: the logical screen's width and height (little-endian).
  if (at(0, 10) && (bytes.toString('latin1', 0, 6) === 'GIF87a' || bytes.toString('latin1', 0, 6) === 'GIF89a')) {
    return sized('gif', bytes.readUInt16LE(6), bytes.readUInt16LE(8));
  }
  // WebP: RIFF....WEBP, then a VP8, VP8L or VP8X chunk.
  if (at(0, 16) && bytes.toString('latin1', 0, 4) === 'RIFF' && bytes.toString('latin1', 8, 12) === 'WEBP') {
    const chunk = bytes.toString('latin1', 12, 16);
    if (chunk === 'VP8 ' && at(20, 10) && bytes[23] === 0x9d && bytes[24] === 0x01 && bytes[25] === 0x2a) {
      return sized('webp', bytes.readUInt16LE(26) & 0x3fff, bytes.readUInt16LE(28) & 0x3fff);
    }
    if (chunk === 'VP8L' && at(20, 5) && bytes[20] === 0x2f) {
      const bits = bytes.readUInt32LE(21);
      return sized('webp', (bits & 0x3fff) + 1, ((bits >>> 14) & 0x3fff) + 1);
    }
    if (chunk === 'VP8X' && at(24, 6)) {
      return sized('webp', bytes.readUIntLE(24, 3) + 1, bytes.readUIntLE(27, 3) + 1);
    }
    return null;
  }
  // JPEG: FF D8 FF, then segments until a start-of-frame marker, which carries height and width (big-endian).
  if (at(0, 3) && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) {
    let offset = 2;
    while (at(offset, 4)) {
      if (bytes[offset] !== 0xff) return null;
      const marker = bytes[offset + 1]!;
      if (marker === 0xff) {
        offset += 1; // fill byte
        continue;
      }
      if (marker === 0xd8 || marker === 0x01 || (marker >= 0xd0 && marker <= 0xd7)) {
        offset += 2; // no length
        continue;
      }
      if (marker === 0xda || marker === 0xd9) return null; // image data or the end before any frame header
      const length = bytes.readUInt16BE(offset + 2);
      const isFrame = marker >= 0xc0 && marker <= 0xcf && marker !== 0xc4 && marker !== 0xc8 && marker !== 0xcc;
      if (isFrame) {
        if (!at(offset + 5, 4)) return null;
        return sized('jpeg', bytes.readUInt16BE(offset + 7), bytes.readUInt16BE(offset + 5));
      }
      offset += 2 + length;
    }
    return null;
  }
  return null;
}

function sized(format: PictureFormat, width: number, height: number): { format: PictureFormat; width: number; height: number } | null {
  return width > 0 && height > 0 ? { format, width, height } : null;
}

/** Why a turn-in carried no readable picture. `path` is the file as the member wrote it. */
export type PictureProblem =
  | { why: 'none' }
  | { why: 'not_picture' | 'empty' | 'not_found' | 'outside' | 'too_big' | 'too_small'; path: string };

/** The refusal a member gets, in the language it replies in (not one word changed). */
export const PICTURE_SAY: Record<Language, { refusal(why: string): string; why: Record<PictureProblem['why'], (path: string) => string> }> = {
  'zh-TW': {
    refusal: (why) => `交件要附至少一張圖（PNG、JPEG、GIF 或 WebP），放在 files 裡。這次沒有收到讀得出來的圖：${why}。差事還在你手上。`,
    why: {
      none: () => '沒有附任何檔案',
      not_picture: (file) => `「${file}」不是圖片`,
      empty: (file) => `「${file}」是空的`,
      not_found: (file) => `找不到「${file}」`,
      outside: (file) => `「${file}」不在專案資料夾裡。用 \`play_screenshot\` 拍的圖可以直接放進 files`,
      too_big: (file) => `「${file}」超過 16 MB`,
      too_small: (file) => `「${file}」太小（至少 64×64 像素）`,
    },
  },
  en: {
    refusal: (why) => `Turning in needs at least one picture (PNG, JPEG, GIF or WebP) in files. No readable picture came with this one: ${why}. The quest is still yours.`,
    why: {
      none: () => 'no file was listed',
      not_picture: (file) => `"${file}" is not a picture`,
      empty: (file) => `"${file}" is empty`,
      not_found: (file) => `"${file}" was not found`,
      outside: (file) => `"${file}" is not inside the project folder. A picture taken with \`play_screenshot\` can go into files as it is`,
      too_big: (file) => `"${file}" is larger than 16 MB`,
      too_small: (file) => `"${file}" is too small (at least 64×64 pixels)`,
    },
  },
};

/**
 * Whether some work may be turned in without a picture: the report at the end of a plan, and a summary, a document or an
 * analysis whose member says why (`no_picture`). Off: every turn-in needs one, as before. Everything that depends on it
 * asks here: what members are told, the tool's field, the refusal and the report.
 */
export const pictureRule = { exceptions: true };

/** The rule as every role states it, and what it says while there are exceptions. */
const RULE: Record<Language, { strict: string; open: string; refusal: string; files: [string, string] }> = {
  'zh-TW': {
    strict: '用 `hand_over` 交件（`kind` 為 `done`）時，一定要在 `files` 附至少一張圖（例如畫面截圖、把結果畫成的圖、測試輸出的圖）；沒有圖，LUDYN 會拒收。',
    open: '交件預設一定要附圖。用 `hand_over` 交件（`kind` 為 `done`）時，在 `files` 附至少一張圖（例如畫面截圖、測試輸出的圖），沒有圖 LUDYN 會拒收。真的沒有畫面可拍（總結、純文件、純分析）才可以不附，而且要在 `no_picture` 寫原因；不要為了交件另外畫一張圖。',
    refusal: '真的沒有畫面可拍（總結、純文件、純分析）才可以不附，而且要在 no_picture 寫原因。',
    files: ['', ''],
  },
  en: {
    strict: 'When you turn work in with `hand_over` (`kind` `"done"`), list at least one picture in `files` (a screenshot, a picture of the result, or of the test output); without one, LUDYN refuses it.',
    open: 'Turning work in needs a picture by default. With `hand_over` (`kind` `"done"`), list at least one picture in `files` (a screenshot, or a picture of the test output); without one, LUDYN refuses it. Only when there is really nothing to picture (a summary, a document, an analysis) may you leave it out, and then you must give the reason in `no_picture`. Do not draw one just to turn work in.',
    refusal: ' Only when there is really nothing to picture (a summary, a document, an analysis) may you leave it out, and then you must give the reason in no_picture.',
    files: ['When kind is "done", at least one', 'By default, when kind is "done", at least one'],
  },
};
/** A role's text with the rule as it is in force. */
export const withPictureRule = (text: string, language: Language): string => (pictureRule.exceptions ? text.replaceAll(RULE[language].strict, () => RULE[language].open) : text);
/** hand_over's sentence about the files. */
export const pictureInFiles = (): string => `${RULE.en.files[pictureRule.exceptions ? 1 : 0]} of these must be a picture (PNG, JPEG, GIF or WebP).`;

export function pictureRefusal(problem: PictureProblem, language: Language): string {
  const say = PICTURE_SAY[language];
  return say.refusal(say.why[problem.why](problem.why === 'none' ? '' : problem.path)) + (pictureRule.exceptions ? RULE[language].refusal : '');
}

/** Files that are words or tables: changing them changes nothing on the game's screen. */
const DOCUMENT = /\.(?:md|markdown|txt|rst|adoc|csv|tsv|pdf|docx?|xlsx?|odt|ods)$/i;
/** The first of `files` that is no document and no picture: with it, `no_picture` does not count. */
export const changesTheGame = (files: string[]): string | undefined => files.find((file) => !DOCUMENT.test(file) && !/\.(?:png|jpe?g|gif|webp)$/i.test(file));
/** Said to a member that wrote no_picture although it changed such a file. */
export const PICTURE_STILL: Record<Language, (file: string) => string> = {
  'zh-TW': (file) => `這件差事改了「${file}」，不是純文件，寫了原因也還是要附至少一張圖。差事還在你手上。`,
  en: (file) => `This quest changed "${file}", which is not a document, so it still needs at least one picture, whatever the reason. The quest is still yours.`,
};

/** A picture that passed, read whole once: the bytes that were checked are the bytes that are copied. */
export interface CheckedPicture {
  source: string;
  format: PictureFormat;
  width: number;
  height: number;
  bytes: Buffer;
  sha256: string;
}

/** True when `inner` (a real path) is `folder` (a real path) or inside it. */
function within(folder: string, inner: string): boolean {
  const relative = path.relative(folder, inner);
  return relative === '' || (!relative.startsWith('..') && !path.isAbsolute(relative));
}

const realOf = (file: string): string | null => {
  try {
    return realpathSync.native(file);
  } catch {
    return null;
  }
};

/** Checks one listed file. Its real place is resolved first (junctions and links included) and must be inside one of `roots`. */
function checkOne(file: string, projectFolder: string, roots: string[]): CheckedPicture | PictureProblem {
  const real = realOf(path.resolve(projectFolder, file));
  if (real === null) return { why: 'not_found', path: file };
  const realRoots = roots.map(realOf).filter((root): root is string => root !== null);
  if (!realRoots.some((root) => within(root, real))) return { why: 'outside', path: file };
  let size: number;
  try {
    const stat = statSync(real);
    if (!stat.isFile()) return { why: 'not_picture', path: file };
    size = stat.size;
  } catch {
    return { why: 'not_found', path: file };
  }
  if (size === 0) return { why: 'empty', path: file };
  if (size > PICTURE_MAX_BYTES) return { why: 'too_big', path: file };
  let bytes: Buffer;
  try {
    bytes = readFileSync(real);
  } catch {
    return { why: 'not_found', path: file };
  }
  if (bytes.length === 0) return { why: 'empty', path: file };
  if (bytes.length > PICTURE_MAX_BYTES) return { why: 'too_big', path: file };
  const header = readPictureHeader(bytes);
  if (header === null) return { why: 'not_picture', path: file };
  if (header.width < PICTURE_MIN_SIDE || header.height < PICTURE_MIN_SIDE) return { why: 'too_small', path: file };
  return { source: file, ...header, bytes, sha256: createHash('sha256').update(bytes).digest('hex') };
}

/**
 * The pictures among the listed files (at most PICTURE_MAX_COUNT, in the order listed), or why there is none: the first
 * listed file's problem, or "none" when nothing was listed.
 */
/** `ownFolder`: the folder of the quest's own branch, as good as the project's; a name is looked for there first. */
export function checkPictures(files: string[], projectFolder: string | undefined, profileFolder: string, ownFolder?: string): { pictures: CheckedPicture[] } | { problem: PictureProblem } {
  if (files.length === 0) return { problem: { why: 'none' } };
  const roots = [...(projectFolder ? [projectFolder] : []), ...(ownFolder ? [ownFolder] : []), profileFolder];
  const pictures: CheckedPicture[] = [];
  let first: PictureProblem | null = null;
  for (const file of files) {
    if (pictures.length >= PICTURE_MAX_COUNT) break;
    const result = projectFolder === undefined ? ({ why: 'outside', path: file } as const) : checkOne(file, ownFolder && realOf(path.resolve(ownFolder, file)) !== null ? ownFolder : projectFolder, roots);
    if ('why' in result) first ??= result;
    else pictures.push(result);
  }
  return pictures.length > 0 ? { pictures } : { problem: first ?? { why: 'none' } };
}

/** Deletes the copies of quests that no longer exist (removed with their project). Only folders named like a quest ID. */
export function sweepPictures(profileFolder: string, questExists: (questId: string) => boolean): void {
  const folder = path.join(profileFolder, PICTURES_FOLDER);
  let names: string[];
  try {
    names = readdirSync(folder);
  } catch {
    return;
  }
  for (const name of names) {
    if (!/^[A-Za-z0-9_-]+$/.test(name) || questExists(name)) continue;
    try {
      rmSync(path.join(folder, name), { recursive: true, force: true });
    } catch {
      // still open somewhere: tried again at the next start
    }
  }
}

/** Writes the copies into <profile>/handover-pictures/<quest>/<n>.<ext>, numbering on from what that quest already has. */
export function storePictures(profileFolder: string, questId: string, firstNumber: number, pictures: CheckedPicture[]): string[] {
  const folder = path.join(profileFolder, PICTURES_FOLDER, questId);
  mkdirSync(folder, { recursive: true });
  return pictures.map((picture, index) => {
    const relative = path.posix.join(PICTURES_FOLDER, questId, `${firstNumber + index}.${EXTENSION[picture.format]}`);
    writeFileSync(path.join(profileFolder, relative), picture.bytes);
    return relative;
  });
}
