// Marks on an art reference's picture. LUDYN's own layer over the picture, never written into its file: five shapes,
// each with a number that is never reused and a note, every position a share of the picture's width and height (0 to 1,
// four decimals). Shared by core (checks, what members read) and the window (drawing).

export type MarkKind = 'box' | 'circle' | 'arrow' | 'brush' | 'pin';
export type MarkColour = 'red' | 'gold' | 'white';
export const MARK_KINDS: readonly MarkKind[] = ['box', 'circle', 'arrow', 'brush', 'pin'];
export const MARK_COLOURS: readonly MarkColour[] = ['red', 'gold', 'white'];

/** A point, in shares of the picture (x of its width, y of its height). */
export type MarkPoint = [number, number];

export interface ArtMark {
  /** Never reused on this picture: after 2 is deleted the next is still one past the highest ever given. */
  n: number;
  kind: MarkKind;
  colour: MarkColour;
  /** box and circle: the top left corner and the size. */
  x?: number;
  y?: number;
  w?: number;
  h?: number;
  /** arrow: from the first point to the second; brush: the stroke; pin: one point. */
  points?: MarkPoint[];
  note: string;
}

/** Limits. */
export const MARKS_MAX = 50;
export const MARK_NOTE_MAX = 500;
export const BRUSH_POINTS_MAX = 200;
/** Smaller than this is a slip and not kept: a box or circle under 2% wide or high, an arrow under 3% long. */
export const MARK_MIN_SIDE = 0.02;
export const MARK_MIN_ARROW = 0.03;

/** A share rounded to four decimals and kept inside the picture. */
export const share = (value: number): number => Math.round(Math.min(1, Math.max(0, value)) * 10000) / 10000;

/** Whether a drawn mark is big enough to keep (the window drops a slip before it becomes a mark). */
export function bigEnough(mark: Pick<ArtMark, 'kind' | 'w' | 'h' | 'points'>): boolean {
  if (mark.kind === 'box' || mark.kind === 'circle') return (mark.w ?? 0) >= MARK_MIN_SIDE && (mark.h ?? 0) >= MARK_MIN_SIDE;
  if (mark.kind === 'arrow') {
    const [a, b] = mark.points ?? [];
    return a !== undefined && b !== undefined && Math.hypot(b[0] - a[0], b[1] - a[1]) >= MARK_MIN_ARROW;
  }
  if (mark.kind === 'brush') return (mark.points?.length ?? 0) >= 2;
  return (mark.points?.length ?? 0) === 1;
}

/**
 * Checks and cleans a list of marks as the window sends it: shapes, counts and lengths; numbers unique, whole and at least
 * 1. Throws an Error with a plain sentence when something is wrong (core turns it into its own error).
 */
export function checkMarks(input: unknown): ArtMark[] {
  if (!Array.isArray(input)) throw new Error('marks must be a list.');
  if (input.length > MARKS_MAX) throw new Error(`A picture has at most ${MARKS_MAX} marks.`);
  const seen = new Set<number>();
  return input.map((raw, index) => {
    const one = (raw ?? {}) as Record<string, unknown>;
    const n = one['n'];
    if (typeof n !== 'number' || !Number.isInteger(n) || n < 1 || n > 100000 || seen.has(n)) throw new Error(`marks[${index}].n must be a new whole number from 1.`);
    seen.add(n);
    const kind = one['kind'] as MarkKind;
    if (!MARK_KINDS.includes(kind)) throw new Error(`marks[${index}].kind is one of ${MARK_KINDS.join(', ')}.`);
    const colour = (MARK_COLOURS as readonly string[]).includes(one['colour'] as string) ? (one['colour'] as MarkColour) : 'red';
    const note = typeof one['note'] === 'string' ? one['note'].slice(0, MARK_NOTE_MAX) : '';
    const number = (value: unknown, what: string) => {
      if (typeof value !== 'number' || !Number.isFinite(value)) throw new Error(`marks[${index}].${what} must be a number from 0 to 1.`);
      return share(value);
    };
    const points = (min: number, max: number): MarkPoint[] => {
      const list = one['points'];
      if (!Array.isArray(list) || list.length < min || list.length > max) throw new Error(`marks[${index}].points must hold ${min === max ? min : `${min} to ${max}`} points.`);
      return list.map((point, at) => {
        if (!Array.isArray(point) || point.length !== 2) throw new Error(`marks[${index}].points[${at}] must be [x, y].`);
        return [number(point[0], `points[${at}][0]`), number(point[1], `points[${at}][1]`)];
      });
    };
    if (kind === 'box' || kind === 'circle') {
      const x = number(one['x'], 'x');
      const y = number(one['y'], 'y');
      return { n, kind, colour, x, y, w: Math.min(number(one['w'], 'w'), share(1 - x)), h: Math.min(number(one['h'], 'h'), share(1 - y)), note };
    }
    if (kind === 'arrow') return { n, kind, colour, points: points(2, 2), note };
    if (kind === 'brush') return { n, kind, colour, points: points(2, BRUSH_POINTS_MAX), note };
    return { n, kind, colour, points: points(1, 1), note };
  });
}

/** A mark's centre, for its place in the nine squares. */
export function centreOf(mark: ArtMark): MarkPoint {
  if (mark.kind === 'box' || mark.kind === 'circle') return [(mark.x ?? 0) + (mark.w ?? 0) / 2, (mark.y ?? 0) + (mark.h ?? 0) / 2];
  const points = mark.points ?? [[0, 0]];
  const xs = points.map((point) => point[0]);
  const ys = points.map((point) => point[1]);
  return [(Math.min(...xs) + Math.max(...xs)) / 2, (Math.min(...ys) + Math.max(...ys)) / 2];
}

/** Members' words. */
export const MARK_SAY = {
  'zh-TW': {
    how: '標記的位置照圖的寬和高算，左上角是 0%，右下角是 100%。',
    mark: '標記 {n}（{kind}，{where}）：{note}',
    noNote: '（沒寫筆記）',
    kinds: { box: '框', circle: '圓', arrow: '箭頭', brush: '筆刷', pin: '釘點' },
    squares: ['左上', '上方中間', '右上', '左邊中間', '中間', '右邊中間', '左下', '下方中間', '右下'],
    fromTo: '從{a}指向{b}',
    noAiPage: '這張的頁面不同意 AI 使用：不給隊員看圖，只給出處和你寫的筆記。',
    noAiSite: '這個網站預設不同意 AI 使用：不給隊員看圖，只給出處和你寫的筆記。',
    // The pictures are still in the project's folder, where a member could open them.
    noAiFolder: 'art-reference 資料夾裡標成不同意 AI 使用的圖，不要打開。',
  },
  en: {
    how: 'Mark positions are shares of the picture\'s width and height: 0% is the top left, 100% the bottom right.',
    mark: 'Mark {n} ({kind}, {where}): {note}',
    noNote: '(no note)',
    kinds: { box: 'box', circle: 'circle', arrow: 'arrow', brush: 'brush', pin: 'pin' },
    squares: ['top left', 'top middle', 'top right', 'middle left', 'middle', 'middle right', 'bottom left', 'bottom middle', 'bottom right'],
    fromTo: 'from {a} to {b}',
    noAiPage: 'This page does not agree to AI use: members get the source and your notes, not the picture.',
    noAiSite: 'This site is taken as not agreeing to AI use: members get the source and your notes, not the picture.',
    noAiFolder: 'Do not open the pictures in the art-reference folder that are marked as not agreeing to AI use.',
  },
} as const;

const fill = (text: string, values: Record<string, string | number>) => text.replace(/\{(\w+)\}/g, (_, key: string) => String(values[key] ?? `{${key}}`));
const percent = (value: number) => `${Math.round(value * 100)}%`;
const square = (point: MarkPoint, language: 'zh-TW' | 'en') => MARK_SAY[language].squares[Math.min(2, Math.floor(point[1] * 3)) * 3 + Math.min(2, Math.floor(point[0] * 3))]!;

/** Where a mark is, in members' words: the square of its centre, then its numbers. */
export function whereOf(mark: ArtMark, language: 'zh-TW' | 'en'): string {
  const say = MARK_SAY[language];
  const comma = language === 'zh-TW' ? '，' : ', ';
  const point = (p: MarkPoint) => `(${percent(p[0])}, ${percent(p[1])})`;
  if (mark.kind === 'box' || mark.kind === 'circle') {
    const x = mark.x ?? 0;
    const y = mark.y ?? 0;
    return `${square(centreOf(mark), language)}${comma}x ${percent(x)}–${percent(x + (mark.w ?? 0))}${comma}y ${percent(y)}–${percent(y + (mark.h ?? 0))}`;
  }
  if (mark.kind === 'arrow') {
    const [a, b] = mark.points as [MarkPoint, MarkPoint];
    return `${fill(say.fromTo, { a: square(a, language), b: square(b, language) })}${comma}${point(a)} → ${point(b)}`;
  }
  if (mark.kind === 'pin') return `${square(mark.points![0]!, language)}${comma}${point(mark.points![0]!)}`;
  const xs = mark.points!.map((p) => p[0]);
  const ys = mark.points!.map((p) => p[1]);
  return `${square(centreOf(mark), language)}${comma}x ${percent(Math.min(...xs))}–${percent(Math.max(...xs))}${comma}y ${percent(Math.min(...ys))}–${percent(Math.max(...ys))}`;
}

/** The lines members read for a picture's marks (nothing when it has none), notes as the user wrote them. */
export function markLines(marks: readonly ArtMark[], language: 'zh-TW' | 'en', indent = '  '): string[] {
  if (marks.length === 0) return [];
  const say = MARK_SAY[language];
  return [say.how, ...[...marks].sort((a, b) => a.n - b.n).map((mark) => `${indent}${fill(say.mark, { n: mark.n, kind: say.kinds[mark.kind], where: whereOf(mark, language), note: mark.note.trim() === '' ? say.noNote : mark.note.trim().replace(/\s+/g, ' ') })}`)];
}

/** Reads the marks kept with a reference (JSON); anything broken reads as none. */
export function readMarks(raw: string): ArtMark[] {
  try {
    return checkMarks(JSON.parse(raw));
  } catch {
    return [];
  }
}

/**
 * The palette's colours as plain values, for files LUDYN writes outside the window (an exported HTML page, a marked copy):
 * the same as tokens.css (--vermilion, --gold, --ivory, --ink), which those files cannot read.
 */
export const MARK_FILE_COLOURS: Record<MarkColour | 'ink', string> = { red: '#ee5638', gold: '#f2c879', white: '#fbf6ec', ink: '#0d0c0b' };

/** How thick a mark is drawn on a picture of this size in a file (a share of its shorter side, at least 2 px). */
export const markLineFor = (width: number, height: number): number => Math.max(2, Math.round(Math.min(width, height) / 220));

/**
 * The marks as SVG markup over a picture of width × height pixels (the exported HTML page): an ink edge, the colour on
 * top, the number in a badge. Only numbers go into it (notes are listed as text below the picture, escaped there).
 */
export function marksSvg(marks: readonly ArtMark[], width: number, height: number): string {
  const line = markLineFor(width, height);
  const edge = line * 2.4;
  const badge = Math.max(10, line * 5);
  const parts: string[] = [];
  const num = (value: number) => Math.round(value * 10) / 10;
  for (const mark of [...marks].sort((a, b) => a.n - b.n)) {
    const colour = MARK_FILE_COLOURS[mark.colour];
    const p = (point: MarkPoint) => [num(point[0] * width), num(point[1] * height)] as const;
    const shape = (stroke: string, strokeWidth: number) => {
      const common = `fill="none" stroke="${stroke}" stroke-width="${num(strokeWidth)}" stroke-linecap="round" stroke-linejoin="round"`;
      if (mark.kind === 'box') return `<rect x="${num((mark.x ?? 0) * width)}" y="${num((mark.y ?? 0) * height)}" width="${num((mark.w ?? 0) * width)}" height="${num((mark.h ?? 0) * height)}" ${common}/>`;
      if (mark.kind === 'circle') return `<ellipse cx="${num(((mark.x ?? 0) + (mark.w ?? 0) / 2) * width)}" cy="${num(((mark.y ?? 0) + (mark.h ?? 0) / 2) * height)}" rx="${num(((mark.w ?? 0) / 2) * width)}" ry="${num(((mark.h ?? 0) / 2) * height)}" ${common}/>`;
      if (mark.kind === 'arrow') {
        const [a, b] = (mark.points ?? []).map(p) as [readonly [number, number], readonly [number, number]];
        const angle = Math.atan2(b[1] - a[1], b[0] - a[0]);
        const head = line * 5;
        const wing = (turn: number) => `${num(b[0] - head * Math.cos(angle + turn))},${num(b[1] - head * Math.sin(angle + turn))}`;
        return `<path d="M${a[0]},${a[1]} L${b[0]},${b[1]} M${wing(0.5)} L${b[0]},${b[1]} L${wing(-0.5)}" ${common}/>`;
      }
      if (mark.kind === 'brush') return `<polyline points="${(mark.points ?? []).map((point) => p(point).join(',')).join(' ')}" ${common}/>`;
      return '';
    };
    const anchor = mark.kind === 'box' || mark.kind === 'circle' ? [num((mark.x ?? 0) * width), num((mark.y ?? 0) * height)] : p((mark.points ?? [[0, 0]])[0]!);
    parts.push(
      `<g>${shape(MARK_FILE_COLOURS.ink, edge)}${shape(colour, line)}<circle cx="${anchor[0]}" cy="${anchor[1]}" r="${num(badge)}" fill="${colour}" stroke="${MARK_FILE_COLOURS.ink}" stroke-width="${num(line)}"/><text x="${anchor[0]}" y="${anchor[1]}" text-anchor="middle" dominant-baseline="central" font-family="sans-serif" font-weight="900" font-size="${num(badge * 1.1)}" fill="${MARK_FILE_COLOURS.ink}">${Math.floor(mark.n)}</text></g>`,
    );
  }
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${width} ${height}" preserveAspectRatio="xMidYMid meet">${parts.join('')}</svg>`;
}
