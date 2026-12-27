import { closeSync, existsSync, lstatSync, mkdirSync, openSync, readFileSync, readSync, readdirSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { randomBytes } from 'node:crypto';
import { checkMarks, share, whereOf, MARK_SAY, type ArtMark } from '../../shared/art-marks.ts';
import { FEEDBACK_MAX_BYTES, FROM_MAX, isPartCode, packSent } from '../../shared/fix-note-sent.ts';
import { FIX_REPLY_MAX, FIX_WORDS_MAX, withoutCovered, type CoveredPart, type FixFacts, type FixMark, type KeptFixNote, type ScreenPart } from '../../shared/fix-notes.ts';
import { ApiError, notFound, unprocessable } from '../errors.ts';

// Fix notes 回報: one folder a note in <home>/fix-notes/<n>, nothing in the database. The window has painted the covered
// parts over in both pictures before they come here, and no untouched one is kept. reply.md, if somebody leaves one,
// is read and shown, never acted on.

/** small.png: what is sent instead when picture.png is too large for it; empty when it is not. */
const FILES = ['clean.png', 'picture.png', 'small.png', 'note.md', 'note.json'] as const;
type FileName = (typeof FILES)[number];
type Stored = Omit<KeptFixNote, 'folder' | 'reply'>;

/** note.md's words. */
const SAY = {
  'zh-TW': { title: '回報 {n}', mark: '標記 {n}（{kind}，{where}）', parts: '畫面零件', words: '整體的意見', from: '稱呼', place: '位置', at: '時間', errors: '剛才的錯誤', none: '沒有', version: '版本', window: '視窗', stop: '：' },
  en: { title: 'Fix note {n}', mark: 'Mark {n} ({kind}, {where})', parts: 'Parts of the screen', words: 'Overall comment', from: 'Name', place: 'Place', at: 'Time', errors: 'Recent errors', none: 'None', version: 'Version', window: 'Window', stop: ': ' },
} as const;

const PLACE_MAX = 300;
const ERRORS_MAX = 20;
const COVERS_MAX = 100;
const PARTS_MAX = 3;

const bad = (what: string) => unprocessable('invalid_fix_note', `${what} is not right.`);
const asObject = (value: unknown): Record<string, unknown> => (value && typeof value === 'object' && !Array.isArray(value) ? (value as Record<string, unknown>) : {});
const placeOf = (value: unknown, what: string): CoveredPart => {
  const one = asObject(value);
  const [x, y, w, h] = ['x', 'y', 'w', 'h'].map((key) => {
    if (typeof one[key] !== 'number' || !Number.isFinite(one[key])) throw bad(what);
    return share(one[key]);
  }) as [number, number, number, number];
  return { x, y, w, h };
};

/** Only the fields there are, each in its own shape: nothing else the window may have sent is written down. */
function checked(raw: unknown, build: { version: string; commit: string }): Pick<Stored, 'words' | 'marks' | 'markNext' | 'covers' | 'facts' | 'from'> {
  const draft = asObject(raw);
  const given = asObject(draft['facts']);
  const size = asObject(given['window']);
  const number = (value: unknown, what: string, most: number): number => {
    if (typeof value !== 'number' || !Number.isFinite(value) || value < 0 || value > most) throw bad(what);
    return value;
  };
  const words = typeof draft['words'] === 'string' ? draft['words'].trim() : '';
  if (words.length > FIX_WORDS_MAX) throw bad('words');
  const from = typeof draft['from'] === 'string' ? draft['from'].replace(/[\s\u0000-\u001f\u007f]+/g, ' ').trim() : '';
  if (from.length > FROM_MAX) throw bad('from');
  const list = Array.isArray(draft['covers']) ? draft['covers'] : [];
  if (list.length > COVERS_MAX) throw bad('covers');
  const covers = list.map((one, index) => placeOf(one, `covers[${index}]`));
  let drawn: ArtMark[];
  try {
    drawn = checkMarks(draft['marks']);
  } catch (error) {
    throw unprocessable('invalid_fix_note', (error as Error).message);
  }
  const marks: FixMark[] = drawn.map((mark, index) => {
    const parts = asObject((draft['marks'] as unknown[])[index])['parts'];
    const kept: ScreenPart[] = [];
    for (const part of Array.isArray(parts) ? parts : []) {
      const code = asObject(part)['code'];
      if (kept.length < PARTS_MAX && isPartCode(code)) kept.push({ code, ...placeOf(part, `marks[${index}].parts`) });
    }
    return { ...mark, note: mark.note.trim(), parts: kept };
  });
  if (words === '' && marks.every((mark) => mark.note === '')) throw unprocessable('fix_note_empty', 'Write what should change, on a mark or for the whole.');
  const facts: FixFacts = {
    ...build,
    language: given['language'] === 'en' ? 'en' : 'zh-TW',
    window: { width: Math.round(number(size['width'], 'facts.window', 100_000)), height: Math.round(number(size['height'], 'facts.window', 100_000)) },
    scale: number(given['scale'], 'facts.scale', 20),
    place: typeof given['place'] === 'string' ? given['place'].replace(/[\s\u0000-\u001f\u007f]+/g, ' ').slice(0, PLACE_MAX) : '',
    errors: (Array.isArray(given['errors']) ? given['errors'] : []).filter((code): code is string => typeof code === 'string' && /^[a-z0-9_]{1,80}$/.test(code)).slice(0, ERRORS_MAX),
  };
  const markNext = Math.max(Number.isInteger(draft['markNext']) ? (draft['markNext'] as number) : 1, ...marks.map((mark) => mark.n + 1));
  return { words, marks: withoutCovered(marks, covers), markNext, covers, facts, from };
}

/** The same record for people and AIs to read: the marks first, the version and the window last. */
export function fixNoteText(note: Stored): string {
  const language = note.facts.language === 'en' ? 'en' : 'zh-TW';
  const say = SAY[language];
  const fill = (text: string, values: Record<string, string | number>) => text.replace(/\{(\w+)\}/g, (_all, key: string) => String(values[key] ?? ''));
  const under = (text: string) => text.replace(/\r?\n/g, '\n  ');
  return [
    `# ${fill(say.title, { n: note.n })}`,
    '',
    '![](picture.png)',
    '',
    ...note.marks.flatMap((mark) => [
      `- ${fill(say.mark, { n: mark.n, kind: MARK_SAY[language].kinds[mark.kind], where: whereOf(mark, language) })}${say.stop}${under(mark.note) || MARK_SAY[language].noNote}`,
      ...(mark.parts.length > 0 ? [`  - ${say.parts}${say.stop}${mark.parts.map((part) => `\`${part.code}\``).join(' › ')}`] : []),
    ]),
    ...(note.words ? [`- ${say.words}${say.stop}${under(note.words)}`] : []),
    ...(note.from ? [`- ${say.from}${say.stop}${note.from}`] : []),
    '',
    `- ${say.place}${say.stop}${note.facts.place}`,
    `- ${say.at}${say.stop}${note.at}`,
    `- ${say.errors}${say.stop}${note.facts.errors.join(' ') || say.none}`,
    `- ${say.version}${say.stop}${[note.facts.version, note.facts.commit].filter(Boolean).join(' · ')}`,
    `- ${say.window}${say.stop}${note.facts.window.width} × ${note.facts.window.height} · ${Math.round(note.facts.scale * 100)}% · ${note.facts.language}`,
    '',
  ].join('\n');
}

const isPng = (bytes: Uint8Array): boolean => bytes.length > 24 && Buffer.from(bytes.buffer, bytes.byteOffset, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]));
const notWritten = () => new ApiError(507, 'fix_note_not_written', 'The fix-notes folder could not be written to.');

export class FixNotes {
  readonly folder: string;
  readonly build: { version: string; commit: string };
  readonly #changed: () => void;

  constructor(options: { home: string; version: string; commit: string; changed?: () => void }) {
    this.folder = path.join(options.home, 'fix-notes');
    this.build = { version: options.version, commit: options.commit };
    this.#changed = options.changed ?? (() => {});
  }

  /** Newest first. A folder whose record cannot be read is left out, and left alone. */
  list(): KeptFixNote[] {
    this.#tidy();
    return this.#numbers()
      .map((n) => this.#read(n))
      .filter((note) => note !== null)
      .sort((a, b) => b.at.localeCompare(a.at) || b.n - a.n);
  }

  get(n: number): KeptFixNote {
    return this.#read(n) ?? this.#missing();
  }

  picture(n: number, which: 'clean' | 'picture'): Buffer {
    this.get(n);
    try {
      return readFileSync(this.#file(n, `${which}.png`));
    } catch {
      return this.#missing();
    }
  }

  /** What is sent of it: the picture as it is, or the smaller one when the note would be too large with it. */
  sentPicture(n: number): Buffer {
    const note = this.get(n);
    const picture = this.picture(n, 'picture');
    if (packSent(note, picture).length <= FEEDBACK_MAX_BYTES) return picture;
    try {
      const small = readFileSync(this.#file(n, 'small.png'));
      return isPng(small) ? small : picture;
    } catch {
      return picture;
    }
  }

  add(raw: unknown, clean: Uint8Array, picture: Uint8Array, small: Uint8Array): KeptFixNote {
    const draft = checked(raw, this.build);
    this.#checkPictures(clean, picture, small);
    const n = this.#next();
    const note: Stored = { n, at: new Date().toISOString(), state: 'open', ...draft, revision: 1 };
    this.#writing(() => {
      this.#staged(note, { 'clean.png': clean, 'picture.png': picture, 'small.png': small }, path.join(this.folder, String(n)));
      writeFileSync(path.join(this.folder, 'last-number.txt'), String(n));
    });
    this.#noEmptySmall(n);
    this.#changed();
    return this.get(n);
  }

  /** Written again as a whole. When and in what version it was first made stays. */
  change(n: number, raw: unknown, clean: Uint8Array, picture: Uint8Array, small: Uint8Array): KeptFixNote {
    const before = this.get(n);
    const draft = checked(raw, this.build);
    this.#checkPictures(clean, picture, small);
    // What was covered once stays so: the pictures without it are all there is.
    const covers = [...before.covers, ...draft.covers.filter((one) => !before.covers.some((old) => old.x === one.x && old.y === one.y && old.w === one.w && old.h === one.h))];
    const note: Stored = { n, at: before.at, state: before.state, words: draft.words, marks: withoutCovered(draft.marks, covers), markNext: draft.markNext, covers, facts: before.facts, from: draft.from, revision: before.revision + 1 };
    this.#writing(() => {
      this.#finish(n);
      this.#staged(note, { 'clean.png': clean, 'picture.png': picture, 'small.png': small }, this.#waiting(n));
    });
    this.#finish(n);
    this.#changed();
    return this.get(n);
  }

  setState(n: number, state: 'open' | 'done'): KeptFixNote {
    const { folder: _folder, reply: _reply, ...note } = this.get(n);
    this.#writing(() => {
      const file = this.#file(n, 'note.json');
      writeFileSync(`${file}.part`, JSON.stringify({ ...note, state }, null, 2));
      renameSync(`${file}.part`, file);
    });
    this.#changed();
    return this.get(n);
  }

  delete(n: number): void {
    this.get(n);
    const gone = path.join(this.folder, `.gone-${randomBytes(6).toString('hex')}`);
    try {
      renameSync(path.join(this.folder, String(n)), gone);
    } catch {
      throw new ApiError(507, 'fix_note_not_deleted', 'The folder of this fix note could not be deleted.');
    }
    for (const folder of [gone, this.#waiting(n)]) rmSync(folder, { recursive: true, force: true, maxRetries: 3 });
    this.#changed();
  }

  #missing(): never {
    throw notFound('fix_note_not_found', 'No such fix note.');
  }
  #numbers(): number[] {
    try {
      return readdirSync(this.folder, { withFileTypes: true }).filter((one) => one.isDirectory() && /^[1-9]\d{0,8}$/.test(one.name)).map((one) => Number(one.name));
    } catch {
      return [];
    }
  }
  /** A number is never given twice, also after the newest was deleted: somebody may have it written down. */
  #next(): number {
    let last = 0;
    try {
      last = Number(readFileSync(path.join(this.folder, 'last-number.txt'), 'utf8')) || 0;
    } catch {
      // The first one, or the file was lost: the folders say.
    }
    return Math.max(0, last, ...this.#numbers()) + 1;
  }
  #checkPictures(clean: Uint8Array, picture: Uint8Array, small: Uint8Array): void {
    if (!isPng(clean) || !isPng(picture) || (small.length > 0 && !isPng(small))) throw bad('A picture');
  }
  #writing(work: () => void): void {
    try {
      work();
    } catch {
      this.#tidy();
      throw notWritten();
    }
  }
  /** All of it beside, then one rename: a stop half way leaves no half a note. */
  #staged(note: Stored, pictures: Record<'clean.png' | 'picture.png' | 'small.png', Uint8Array>, to: string): void {
    const beside = path.join(this.folder, `.new-${randomBytes(6).toString('hex')}`);
    mkdirSync(beside, { recursive: true });
    const contents: Record<FileName, string | Uint8Array> = { ...pictures, 'note.md': fixNoteText(note), 'note.json': JSON.stringify(note, null, 2) };
    for (const name of FILES) writeFileSync(path.join(beside, name), contents[name]);
    renameSync(beside, to);
  }
  /** A change that is whole but has not all gone into the note's folder yet (a picture open in another program). */
  #waiting = (n: number): string => path.join(this.folder, `.edit-${n}`);
  #file(n: number, name: FileName): string {
    const newer = path.join(this.#waiting(n), name);
    return existsSync(newer) ? newer : path.join(this.folder, String(n), name);
  }
  /** An empty small.png takes the place of an older one while a change is under way; the folder itself needs none. */
  #noEmptySmall(n: number): void {
    const file = path.join(this.folder, String(n), 'small.png');
    if (statSync(file, { throwIfNoEntry: false })?.size === 0) rmSync(file, { force: true });
  }
  #finish(n: number): void {
    const from = this.#waiting(n);
    if (!existsSync(from)) return;
    try {
      for (const name of FILES) if (existsSync(path.join(from, name))) renameSync(path.join(from, name), path.join(this.folder, String(n), name));
      rmSync(from, { recursive: true, force: true });
      this.#noEmptySmall(n);
    } catch {
      // Read from where it is until then (#file); tried again the next time the list is read.
    }
  }
  /** What a stop half way left behind. */
  #tidy(): void {
    let names: string[] = [];
    try {
      names = readdirSync(this.folder);
    } catch {
      return;
    }
    for (const name of names) {
      const n = /^\.edit-(\d+)$/.exec(name)?.[1];
      if (n && existsSync(path.join(this.folder, n))) this.#finish(Number(n));
      else if (n || /^\.(new|gone)-[0-9a-f]{12}$/.test(name)) {
        try {
          rmSync(path.join(this.folder, name), { recursive: true, force: true });
        } catch {
          // Still open somewhere: the next time.
        }
      }
    }
  }
  #read(n: number): KeptFixNote | null {
    const folder = path.join(this.folder, String(n));
    try {
      const note = JSON.parse(readFileSync(this.#file(n, 'note.json'), 'utf8')) as Stored;
      if (note.n !== n || typeof note.at !== 'string' || typeof note.words !== 'string' || typeof note.facts?.window?.width !== 'number' || !Array.isArray(note.covers) || !Array.isArray(note.marks)) return null;
      if (note.marks.some((mark) => !Array.isArray(mark.parts) || typeof mark.note !== 'string')) return null;
      return { ...note, from: typeof note.from === 'string' ? note.from : '', state: note.state === 'done' ? 'done' : 'open', folder, reply: replyIn(folder) };
    } catch {
      return null;
    }
  }
}

/** Plain text, only a file of its own (no link to elsewhere), only its start. */
function replyIn(folder: string): string | null {
  const file = path.join(folder, 'reply.md');
  let open: number | null = null;
  try {
    if (!lstatSync(file).isFile()) return null;
    open = openSync(file, 'r');
    const bytes = Buffer.alloc(FIX_REPLY_MAX * 4);
    const text = bytes.toString('utf8', 0, readSync(open, bytes, 0, bytes.length, 0)).replace(/^\uFEFF/, '').trim();
    return text === '' ? null : text.slice(0, FIX_REPLY_MAX);
  } catch {
    return null;
  } finally {
    if (open !== null) closeSync(open);
  }
}
