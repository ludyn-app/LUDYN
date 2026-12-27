// Pasting pictures onto an art reference board. Shared by LUDYN's window (checks before anything is sent) and core (the
// same checks again before a file is written). Pure: no files, no decoding.

/** One picture at most (20 MB, the file as saved). */
export const PASTE_MAX_BYTES = 20 * 1024 * 1024;
/** One side at most. */
export const PASTE_MAX_SIDE = 16384;
/**
 * All the pixels of one picture at most, read from its header before it is decoded (the number is the implementer's):
 * 100 million, about 400 MB once decoded. An 8K picture is 33 million.
 */
export const PASTE_MAX_PIXELS = 100_000_000;
/** Pictures in one paste at most; more adds none. */
export const PASTE_MAX_COUNT = 20;
/**
 * Strings read from the clipboard are cut to these lengths before anything looks at them. The HTML: only the first 64
 * KB is looked at for the page address and the first picture.
 */
export const CLIP_HTML_MAX = 64 * 1024;
/** Only the first 4 KB of CF_HTML can be its header. */
const CLIP_HEADER_MAX = 4096;
export const CLIP_TEXT_MAX = 64 * 1024;
/** An address or a page title kept with a reference. */
export const CLIP_URL_MAX = 2048;
export const CLIP_TITLE_MAX = 300;

/**
 * 3D files art references take (Wavefront OBJ, drawn by LUDYN itself): one list for the art page, the whiteboard page
 * and core (a 3D file dropped on a whiteboard is taken the same as on the art page).
 */
export const ART_MODEL_EXTENSIONS = ['.obj'] as const;
export type ArtModelExtension = (typeof ART_MODEL_EXTENSIONS)[number];
/** Whether a file's name (or path) is a 3D file art references take. */
export const isArtModel = (name: string): boolean => ART_MODEL_EXTENSIONS.some((extension) => name.toLowerCase().endsWith(extension));

export type PictureType = 'png' | 'jpeg' | 'webp' | 'gif' | 'avif' | 'bmp';
export const PICTURE_EXTENSION: Record<PictureType, string> = { png: '.png', jpeg: '.jpg', webp: '.webp', gif: '.gif', avif: '.avif', bmp: '.bmp' };

/** What a picture's first bytes say: its type and size, or null when it is none of the six (SVG and the rest). */
export function pictureFacts(bytes: Uint8Array): { type: PictureType; width: number; height: number } | null {
  const at = (index: number) => bytes[index] ?? 0;
  const u16be = (index: number) => (at(index) << 8) | at(index + 1);
  const u16le = (index: number) => at(index) | (at(index + 1) << 8);
  const u32be = (index: number) => ((at(index) << 24) >>> 0) + (at(index + 1) << 16) + (at(index + 2) << 8) + at(index + 3);
  const i32le = (index: number) => at(index) | (at(index + 1) << 8) | (at(index + 2) << 16) | (at(index + 3) << 24);
  const ascii = (index: number, length: number) => String.fromCharCode(...bytes.subarray(index, index + length));
  if (bytes.length >= 24 && at(0) === 0x89 && ascii(1, 3) === 'PNG' && ascii(12, 4) === 'IHDR') return { type: 'png', width: u32be(16), height: u32be(20) };
  if (bytes.length >= 10 && /^GIF8[79]a$/.test(ascii(0, 6))) return { type: 'gif', width: u16le(6), height: u16le(8) };
  if (bytes.length >= 26 && ascii(0, 2) === 'BM') {
    // BITMAPINFOHEADER and later: width and height (height negative for a top-down picture). The older core header has
    // 16-bit sizes.
    const header = i32le(14);
    if (header === 12) return { type: 'bmp', width: u16le(18), height: u16le(20) };
    if (header >= 40 && bytes.length >= 26) return { type: 'bmp', width: Math.abs(i32le(18)), height: Math.abs(i32le(22)) };
    return null;
  }
  if (bytes.length >= 30 && ascii(0, 4) === 'RIFF' && ascii(8, 4) === 'WEBP') {
    const chunk = ascii(12, 4);
    if (chunk === 'VP8X') return { type: 'webp', width: 1 + (at(24) | (at(25) << 8) | (at(26) << 16)), height: 1 + (at(27) | (at(28) << 8) | (at(29) << 16)) };
    if (chunk === 'VP8L' && at(20) === 0x2f) {
      const bits = at(21) | (at(22) << 8) | (at(23) << 16) | (at(24) << 24);
      return { type: 'webp', width: (bits & 0x3fff) + 1, height: ((bits >>> 14) & 0x3fff) + 1 };
    }
    if (chunk === 'VP8 ' && at(23) === 0x9d && at(24) === 0x01 && at(25) === 0x2a) return { type: 'webp', width: u16le(26) & 0x3fff, height: u16le(28) & 0x3fff };
    return null;
  }
  if (bytes.length >= 12 && ascii(4, 4) === 'ftyp' && /^avi[fs]$/.test(ascii(8, 4))) {
    // The first 'ispe' property (image spatial extents) in the first 64 KB: version and flags, then width and height.
    const limit = Math.min(bytes.length - 16, 65536);
    for (let index = 12; index <= limit; index += 1) {
      if (at(index) === 0x69 && ascii(index, 4) === 'ispe') return { type: 'avif', width: u32be(index + 8), height: u32be(index + 12) };
    }
    return null;
  }
  if (bytes.length >= 4 && at(0) === 0xff && at(1) === 0xd8) {
    // JPEG: walk the segments to the first start of frame (SOF0-SOF15, not DHT C4, JPG C8, DAC CC).
    let index = 2;
    while (index + 9 < bytes.length) {
      if (at(index) !== 0xff) return null;
      const marker = at(index + 1);
      if (marker === 0xff) {
        index += 1;
        continue;
      }
      if (marker === 0xd8 || marker === 0x01 || (marker >= 0xd0 && marker <= 0xd7)) {
        index += 2;
        continue;
      }
      if (marker >= 0xc0 && marker <= 0xcf && marker !== 0xc4 && marker !== 0xc8 && marker !== 0xcc) return { type: 'jpeg', width: u16be(index + 7), height: u16be(index + 5) };
      index += 2 + u16be(index + 2);
    }
    return null;
  }
  return null;
}

/** Why a picture is not taken (the window has a sentence for each). */
export type PasteRefusal =
  | { why: 'too_big'; size: number }
  | { why: 'too_wide'; width: number; height: number }
  | { why: 'too_many_pixels'; width: number; height: number }
  | { why: 'format'; type: string }
  | { why: 'unreadable' };

/**
 * The checks before a picture is decoded or saved: its size, its type by its first bytes (never by its name), its sides
 * and pixels from its header. `typeName` is what to call an unknown type (the file's extension or the clipboard's type).
 */
export function checkPicture(bytes: Uint8Array, typeName: string): { ok: true; type: PictureType; width: number; height: number } | ({ ok: false } & PasteRefusal) {
  if (bytes.length > PASTE_MAX_BYTES) return { ok: false, why: 'too_big', size: bytes.length };
  const facts = pictureFacts(bytes);
  if (!facts) {
    if (looksLikeSvg(bytes, typeName)) return { ok: false, why: 'format', type: 'SVG' };
    // Named as one of the six but not one by its bytes: a broken picture. Named as something else: that type.
    if (typeName === '' || TAKEN_NAMES.test(typeName)) return { ok: false, why: 'unreadable' };
    return { ok: false, why: 'format', type: typeName };
  }
  if (facts.width <= 0 || facts.height <= 0) return { ok: false, why: 'unreadable' };
  if (facts.width > PASTE_MAX_SIDE || facts.height > PASTE_MAX_SIDE) return { ok: false, why: 'too_wide', width: facts.width, height: facts.height };
  if (facts.width * facts.height > PASTE_MAX_PIXELS) return { ok: false, why: 'too_many_pixels', width: facts.width, height: facts.height };
  return { ok: true, ...facts };
}

/**
 * The sides and pixels again with the size the picture really decoded to: an AVIF's first 'ispe' can be a thumbnail's
 * and a GIF's frames can be larger than its screen, so the header alone is not trusted. Null when within.
 */
export function checkDecodedSize(width: number, height: number): PasteRefusal | null {
  if (width <= 0 || height <= 0) return { why: 'unreadable' };
  if (width > PASTE_MAX_SIDE || height > PASTE_MAX_SIDE) return { why: 'too_wide', width, height };
  if (width * height > PASTE_MAX_PIXELS) return { why: 'too_many_pixels', width, height };
  return null;
}

/** The six types by MIME type or extension. */
const TAKEN_NAMES = /^(image\/(png|jpeg|jpg|webp|gif|avif|bmp|x-ms-bmp)|\.?(png|jpe?g|webp|gif|avif|bmp)|PNG|JPEG|WebP|GIF|AVIF|BMP)$/i;

/** What to call a file's type: its extension in capitals ("TIFF"), or its MIME type, or nothing. */
export function typeNameOf(fileName: string, mime: string): string {
  const extension = /\.([A-Za-z0-9]{1,8})$/.exec(fileName)?.[1];
  if (extension) return extension.toUpperCase();
  return mime.slice(0, 60);
}

function looksLikeSvg(bytes: Uint8Array, typeName: string): boolean {
  if (/svg/i.test(typeName)) return true;
  const head = new TextDecoder('utf-8', { fatal: false }).decode(bytes.subarray(0, 512)).trimStart().toLowerCase();
  return head.startsWith('<svg') || (head.startsWith('<?xml') && head.includes('<svg'));
}

/** An http or https address of at most CLIP_URL_MAX characters, as written; anything else is no address. */
export function webAddress(raw: string | null | undefined): string | null {
  const value = (raw ?? '').trim();
  if (value === '' || value.length > CLIP_URL_MAX || /\s/.test(value)) return null;
  try {
    const url = new URL(value);
    return url.protocol === 'http:' || url.protocol === 'https:' ? url.href : null;
  } catch {
    return null;
  }
}

/**
 * The page address Windows keeps in the clipboard's HTML (CF_HTML, "HTML Format"): its header has "SourceURL:" when the
 * program that copied knew the page. Only the header (before the HTML starts) is read; only an http or https address.
 */
export function sourceOfClipboardHtml(raw: string): string | null {
  const text = raw.slice(0, CLIP_HEADER_MAX);
  const start = /^StartHTML:(\d+)/m.exec(text);
  const header = start ? text.slice(0, Math.min(Number(start[1]), CLIP_HEADER_MAX)) : text;
  const line = /^SourceURL:(.*)$/m.exec(header);
  return line ? webAddress(line[1]) : null;
}

/**
 * What the clipboard's HTML fragment says, read as data only (never shown or run, nothing fetched): the first picture's
 * address (`<img src>`) and the page title (`<title>`) when there is one.
 */
export function factsOfClipboardHtml(raw: string): { picture: string | null; title: string | null } {
  return scanClipboardHtml(raw.slice(0, CLIP_HTML_MAX));
}

/**
 * The scan behind factsOfClipboardHtml, with no length cut (exported for the test). One pass, no regular expression
 * that can backtrack: every search goes forward from where the last one stopped, so the time grows with the length of
 * the HTML, never with its square.
 */
export function scanClipboardHtml(html: string): { picture: string | null; title: string | null } {
  // ASCII letters to lower case, one character for one, so the positions stay the same.
  const lower = html.replace(/[A-Z]+/g, (letters) => letters.toLowerCase());
  const decode = (value: string) => value.replace(/&amp;/g, '&').replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&lt;/g, '<').replace(/&gt;/g, '>');
  const source = firstImageSource(html, lower);
  const title = firstTitle(html, lower);
  const titleText = title === null ? '' : decode(title).replace(/\s+/g, ' ').trim().slice(0, CLIP_TITLE_MAX);
  return { picture: source === null ? null : webAddress(decode(source)), title: titleText === '' ? null : titleText };
}

const isWord = (char: string | undefined) => char !== undefined && /[0-9A-Za-z_]/.test(char);
const isSpace = (char: string | undefined) => char !== undefined && /\s/.test(char);

/** The src of the first <img> tag that has one (quoted with " or ', or bare up to a space or >). */
function firstImageSource(html: string, lower: string): string | null {
  // A quote with no closing one after some point has none after any later point either.
  const unclosed: Record<string, number> = { '"': Infinity, "'": Infinity };
  let from = 0;
  for (;;) {
    const tag = lower.indexOf('<img', from);
    if (tag < 0) return null;
    if (isWord(lower[tag + 4])) {
      from = tag + 4;
      continue;
    }
    const end = lower.indexOf('>', tag + 4);
    // No end: no tag here or later.
    if (end < 0) return null;
    let at = tag + 4;
    for (;;) {
      const name = lower.indexOf('src', at);
      if (name < 0 || name >= end) break;
      at = name + 3;
      if (isWord(lower[name - 1])) continue;
      let index = name + 3;
      while (isSpace(lower[index])) index += 1;
      if (lower[index] !== '=') continue;
      index += 1;
      while (isSpace(lower[index])) index += 1;
      const quote = html[index];
      if ((quote === '"' || quote === "'") && index < unclosed[quote]!) {
        const close = html.indexOf(quote, index + 1);
        if (close >= 0) return html.slice(index + 1, close);
        unclosed[quote] = index;
      }
      let stop = index;
      while (stop < html.length && html[stop] !== '>' && !isSpace(html[stop])) stop += 1;
      if (stop > index) return html.slice(index, stop);
    }
    from = end + 1;
  }
}

/** The text of the first <title …>text</title>. */
function firstTitle(html: string, lower: string): string | null {
  let gt = -1;
  let lt = -1;
  for (let tag = lower.indexOf('<title'); tag >= 0; tag = lower.indexOf('<title', tag + 6)) {
    // The first > after the tag name and the first < after that are shared by every <title before that >.
    if (gt < tag + 6) {
      gt = lower.indexOf('>', tag + 6);
      if (gt < 0) return null;
      lt = lower.indexOf('<', gt + 1);
    }
    if (lt < 0) return null;
    if (lower.startsWith('</title>', lt)) return html.slice(gt + 1, lt);
  }
  return null;
}

/**
 * A page's own title as written into a file (sources.md, exports): data, not an instruction. On one line, without the
 * characters Markdown acts on, at most CLIP_TITLE_MAX characters. The label says the page wrote it.
 */
export const PAGE_TITLE_LABEL = 'page title, written by the page / 網頁標題（網頁自己寫的）';
export function pageTitleForFile(raw: string): string {
  return raw
    .replace(/[\u0000-\u001f\u007f\u2028\u2029]+/g, ' ')
    .replace(/[\\`*_[\]()#>|!~<{}]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, CLIP_TITLE_MAX);
}

/** The first address in plain text that is only an address (one line, nothing else), or null. */
export function addressOfText(raw: string): string | null {
  const text = raw.slice(0, CLIP_TEXT_MAX).trim();
  return /^\S+$/.test(text) ? webAddress(text) : null;
}

/** The saved name of a pasted picture: clip-YYYYMMDD-HHMMSS(-n).ext. */
export function clipName(when: Date, index: number, type: PictureType): string {
  const two = (value: number) => String(value).padStart(2, '0');
  const stamp = `${when.getFullYear()}${two(when.getMonth() + 1)}${two(when.getDate())}-${two(when.getHours())}${two(when.getMinutes())}${two(when.getSeconds())}`;
  return `clip-${stamp}${index > 1 ? `-${index}` : ''}${PICTURE_EXTENSION[type]}`;
}

/** A file name cleaned of what Windows does not allow and of control characters. */
export function cleanFileName(raw: string, fallback: string): string {
  const base = raw.replace(/^.*[\\/]/, '').replace(/[<>:"/\\|?*\u0000-\u001f\u007f]/g, '_').replace(/[. ]+$/, '').trim().slice(0, 120);
  const reserved = /^(con|prn|aux|nul|com\d|lpt\d)(\..*)?$/i;
  return base === '' || reserved.test(base) ? fallback : base;
}
