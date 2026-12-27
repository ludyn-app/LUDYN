import symbolSvg from '@assets/branding/ludyn-symbol-reverse.svg?raw';
import wordSvg from '@assets/branding/ludyn-wordmark-reverse.svg?raw';
import { type CSSProperties, useEffect, useState } from 'react';
import type { LiveData } from './data.ts';
import { t } from './i18n.ts';
import './splash.css';

// The opening: LUDYN's mark over the window when LUDYN is started, until everything is loaded and the mark has come in.
// It never holds anyone up: the first click or key sends it away, and does nothing else (what is under it cannot be
// seen yet). After three seconds it says what is being done. Once per start, not when the window only reloads.

/**
 * The book domino (splash.css): the letters drop from 1.30 s, each 0.07 s after the one before, each for 0.6 s; once
 * the last is down the whole grows to 103 % for 0.6 s. The opening stays at least until that grow is over, all worked
 * out from those numbers.
 */
const LETTERS_FROM_S = 1.3;
const LETTER_AFTER_S = 0.07;
const LETTER_S = 0.6;
const GROW_S = 0.6;
const FADE_MS = 250;
const SLOW_MS = 3000;
/** The setting as it was last time: at the start core has not been asked yet. */
const OFF_KEY = 'ludyn.splash.off';
const DONE_KEY = 'ludyn.splash.done';

const stored = (read: () => string | null): string | null => {
  try {
    return read();
  } catch {
    return null;
  }
};
const store = (write: () => void): void => {
  try {
    write();
  } catch {
    // Only a convenience: without it the opening shows.
  }
};

/**
 * The brand logo's pieces, read from its own files (nothing redrawn): the symbol's three books and the wordmark's five
 * letters, each with its fill, its place and lean in the logo, and its outline.
 */
interface Piece {
  fill: string;
  transform: string;
  d: string;
}
const piecesOf = (svg: string): Piece[] =>
  [...svg.matchAll(/<path ([^>]*)\/>/g)].map(([, attributes]) => {
    const value = (name: string) => new RegExp(`${name}="([^"]*)"`).exec(attributes!)?.[1] ?? '';
    return { fill: value('fill'), transform: value('transform'), d: value('d') };
  });
const BOOKS = piecesOf(symbolSvg);
const LETTERS = piecesOf(wordSvg);
/** The last letter is down (about 2.2 s), then the grow. */
const DOWN_S = LETTERS_FROM_S + (LETTERS.length - 1) * LETTER_AFTER_S + LETTER_S;
const SHOWN_MS = Math.round((DOWN_S + GROW_S) * 1000);
/** Where each letter turns: the middle its own lean in the wordmark turns about ("translate(x y) rotate(a cx cy)"). */
const middleOf = (piece: Piece) => {
  const [x = 0, y = 0] = /translate\(([-\d.]+) ([-\d.]+)\)/.exec(piece.transform)?.slice(1).map(Number) ?? [];
  const [cx = 0, cy = 0] = /rotate\([-\d.]+ ([-\d.]+) ([-\d.]+)\)/.exec(piece.transform)?.slice(1).map(Number) ?? [];
  return { '--cx': `${x + cx}px`, '--cy': `${y + cy}px` } as CSSProperties;
};

/** Decided once for this load of the page, not for each time this part is mounted (strict mode mounts it twice). */
let wantedHere = stored(() => sessionStorage.getItem(DONE_KEY)) === null && stored(() => localStorage.getItem(OFF_KEY)) === null;

export function Splash({ data }: { data: LiveData }) {
  const [phase, setPhase] = useState<'on' | 'leaving' | 'gone'>(wantedHere ? 'on' : 'gone');
  const [shownLong, setShownLong] = useState(false);
  const [slow, setSlow] = useState(false);
  useEffect(() => {
    store(() => sessionStorage.setItem(DONE_KEY, '1'));
    const timers = [setTimeout(() => setShownLong(true), SHOWN_MS), setTimeout(() => setSlow(true), SLOW_MS)];
    return () => timers.forEach(clearTimeout);
  }, []);

  const wanted = data.ready ? data.setting<boolean>('appearance.splash') : null;
  useEffect(() => {
    if (wanted === null) return;
    store(() => (wanted ? localStorage.removeItem(OFF_KEY) : localStorage.setItem(OFF_KEY, '1')));
  }, [wanted]);

  // Loaded and shown; or something went wrong, which must be seen; or turned off in the settings meanwhile.
  const over = (data.ready && shownLong) || data.connection === 'failed' || data.connection === 'lost' || wanted === false;
  useEffect(() => {
    if (phase === 'on' && over) setPhase('leaving');
  }, [phase, over]);
  useEffect(() => {
    if (phase === 'gone') {
      wantedHere = false;
      return;
    }
    const leave = () => setPhase('gone');
    if (phase === 'leaving') {
      const timer = setTimeout(leave, FADE_MS);
      return () => clearTimeout(timer);
    }
    const key = (event: KeyboardEvent) => {
      // A modifier alone is the start of a key, not one.
      if (['Control', 'Alt', 'Shift', 'Meta'].includes(event.key)) return;
      event.preventDefault();
      event.stopImmediatePropagation();
      leave();
    };
    window.addEventListener('keydown', key, true);
    return () => window.removeEventListener('keydown', key, true);
  }, [phase]);

  if (phase === 'gone') return null;
  const step = data.connection !== 'live' ? 1 : data.roles.length === 0 ? 2 : 3;
  return (
    <div className="splash" data-testid="splash" data-leaving={phase === 'leaving'} onClick={() => setPhase('gone')}>
      {/* The brand logo for a dark ground (assets/branding/kit, 2026-10-27), laid out as the kit's stacked reverse logo (420 ×
          430: the symbol at 0.86 from (56, 16), the wordmark at 0.685 from (36, 318)), in pieces for the book domino. */}
      <svg className="splash__logo" data-testid="splash-logo" viewBox="0 0 420 430" role="img" aria-label="LUDYN" style={{ animationDelay: `${DOWN_S}s`, animationDuration: `${GROW_S}s` }}>
        <g transform="translate(56 16) scale(0.86)">
          {BOOKS.map((piece, index) => (
            <g key={index} className={`splash__rise splash__rise--${index + 1}`}>
              <g className={`splash__book splash__book--${index + 1}`}>
                <path fill={piece.fill} fillRule="evenodd" transform={piece.transform} d={piece.d} />
              </g>
            </g>
          ))}
        </g>
        <g transform="translate(36 318) scale(0.6850393700787402)">
          {LETTERS.map((piece, index) => (
            <g key={index} className="splash__letter" style={{ ...middleOf(piece), animationDelay: `${LETTERS_FROM_S + index * LETTER_AFTER_S}s`, animationDuration: `${LETTER_S}s` }}>
              <path fill={piece.fill} fillRule="evenodd" transform={piece.transform} d={piece.d} />
            </g>
          ))}
        </g>
      </svg>
      <span className="splash__slow" role="status" data-shown={slow && !data.ready}>
        {slow && !data.ready && (
          <>
            <span data-testid="splash-step">{t(step === 1 ? 'state.splash.data' : step === 2 ? 'state.splash.projects' : 'state.splash.members')}</span>
            <span className="splash__bar">
              <i style={{ width: `${step * 30}%` }} />
            </span>
          </>
        )}
      </span>
    </div>
  );
}
