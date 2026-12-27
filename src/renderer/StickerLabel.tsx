import { createContext, useContext } from 'react';
import { Sticker, type StickerShape } from './stickers.tsx';

/**
 * The top bar has no room for the stickers' words: every sticker shows its shape alone, at its smallest size;
 * the words stay for screen readers and as the tooltip. Set by App from measured widths.
 */
export const CompactStickers = createContext(false);

/** A sticker's width when only its shape shows (the top bar at 860). */
const COMPACT_WIDTH = 64;

/** Where the words sit on each shape: the middle of its body, as shares of the sticker. */
const TEXT_AT: Record<StickerShape, { x: number; y: number }> = {
  toolbox: { x: 0.5, y: 0.66 },
  book: { x: 0.5, y: 0.52 },
  signpost: { x: 0.42, y: 0.32 },
  clipboard: { x: 0.5, y: 0.58 },
  console: { x: 0.5, y: 0.62 },
  playWindow: { x: 0.54, y: 0.62 },
  stampCard: { x: 0.5, y: 0.5 },
  tag: { x: 0.58, y: 0.5 },
  gear: { x: 0.5, y: 0.5 },
  badge: { x: 0.5, y: 0.6 },
  flow: { x: 0.4, y: 0.5 },
  skill: { x: 0.5, y: 0.45 },
  tray: { x: 0.5, y: 0.72 },
  planSheet: { x: 0.5, y: 0.6 },
  ideaScrap: { x: 0.5, y: 0.6 },
  shopBag: { x: 0.5, y: 0.66 },
  artFrame: { x: 0.5, y: 0.5 },
  moreDots: { x: 0.5, y: 0.5 },
};

/** About how wide 14px bold words are: a Chinese character is 14px, a Latin letter about 8.5. */
function wordsWidth(text: string): number {
  let width = 0;
  for (const character of text) width += /[⺀-￿]/.test(character) ? 14 : character === ' ' ? 4 : /[A-Z]/.test(character) ? 10 : 8.5;
  return Math.ceil(width) + 6;
}

/** A top-bar tab as a sticker with its words printed on it: gold for the page you are on. */
export function StickerLabel({ shape, active, text }: { shape: StickerShape; active: boolean; text: string }) {
  const compact = useContext(CompactStickers);
  const round = shape === 'gear';
  // Big enough for 14px words, and wider for longer words, as in English.
  const words = compact ? 0 : wordsWidth(text);
  const h = round ? 46 : 36;
  // Shapes only (860): narrower, so the project in front keeps room for its name.
  const w = round ? Math.max(46, words + 14) : compact ? COMPACT_WIDTH : Math.max(80, words + 28);
  const at = TEXT_AT[shape];
  // The art has room around the shape (as in Sticker): place the words in the shape, not in that room.
  const pad = Math.ceil(10 * (h / 64)) + 4;
  const x = ((pad + at.x * w) / (w + pad * 2)) * 100;
  const y = ((pad + at.y * h) / (h + pad * 2)) * 100;
  return (
    <span className="sticker" data-shape={shape} data-active={active} data-compact={compact} title={compact ? text : undefined} data-backdrop={active ? '--gold' : '--ivory'} style={{ ['--text-x' as string]: `${x}%`, ['--text-y' as string]: `${y}%` }}>
      <Sticker shape={shape} w={w} h={h} fill={active ? 'var(--gold)' : 'var(--paper)'} />
      <span className="sticker__text" style={{ background: active ? 'var(--gold)' : 'var(--paper)' }}>
        {text}
      </span>
    </span>
  );
}
