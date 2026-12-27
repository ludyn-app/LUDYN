import { useEffect, useLayoutEffect, useRef, useState, type CSSProperties } from 'react';
import { EXPRESSIONS, expressionShown, headSet, type Expression, type HeadSize } from './head-set.ts';

export { EXPRESSIONS, type Expression, type HeadSize };

// The default members' heads (assets/heads): one per expression, or only `fresh`, which then stands for the ones not
// drawn (head-set.ts). A picture put there or exchanged needs no change here. safe/ (256 px) keeps the whole head
// inside the inscribed circle and hexagon, for masked places; full/ (512 px) is the same head larger, for unmasked
// places and the casting screen. Each picture is shown whole (object-fit: contain): nothing is trimmed, enlarged or
// shifted.

const heads = headSet(import.meta.glob<string>('@assets/heads/*/*/*.png', { eager: true, query: '?url', import: 'default' }));

/** The built-in keys that have a head. */
export const HEAD_KEYS = Object.keys(heads);

/**
 * The heads drawn as busts (the user's v2 set, 2026-12-13: 霧莉, 祈澄, 霧荊 from the shoulders up). They stand on the frame's
 * lower edge (object-position: center bottom): the frame's lower edge covers the shoulders and the bust's straight lower
 * cut, the top of the head stays whole. The others are heads only and stay centred. The user's manifest has no field for
 * this, so it is kept here; a new bust is added to this list.
 */
export const BUST_KEYS: readonly string[] = ['assistant', 'designer', 'tech-artist'];

/** Every drawn picture's URL, to its key: so a place that only has the URL can still say how the picture stands. */
const keyByUrl = new Map<string, string>();
for (const [key, set] of Object.entries(heads)) for (const size of ['safe', 'full'] as const) for (const url of Object.values(set[size])) keyByUrl.set(url, key);

/** The attributes an <img> of a face carries: a drawn head (contain, smooth), whose (data-head), and, for a bust, standing on the lower edge. */
export function headAttrs(url: string): { 'data-art'?: 'expressions'; 'data-anchor'?: 'bottom'; 'data-head'?: string } {
  const key = keyByUrl.get(url);
  if (!key) return {};
  return BUST_KEYS.includes(key) ? { 'data-art': 'expressions', 'data-anchor': 'bottom', 'data-head': key } : { 'data-art': 'expressions', 'data-head': key };
}

/** Whether this avatar value is one of the drawn heads (a data: URL or the custom picture is not). */
export const hasExpressions = (avatar: string | undefined): boolean => avatar !== undefined && HEAD_KEYS.includes(avatar);

/** The expression a head shows in a situation: fresh when that one has no picture. */
export const expressionOf = (avatar: string, situation: string | undefined): Expression => expressionShown(heads, avatar, situation);

/** The picture for a head and expression; any situation without its own picture (away, or not drawn) shows fresh. */
export function headUrl(avatar: string, expression: string | undefined, size: HeadSize): string {
  return heads[avatar]![size][expressionOf(avatar, expression)]!;
}

// Each picture is fetched and decoded once; a change of expression waits for the new one, so nothing is drawn half-loaded.
const decoded = new Map<string, Promise<void>>();
export function decode(url: string): Promise<void> {
  let ready = decoded.get(url);
  if (!ready) {
    const picture = new Image();
    picture.src = url;
    ready = picture.decode().catch(() => undefined);
    decoded.set(url, ready);
  }
  return ready;
}

/** All the drawn expressions of a head, fetched ahead, so the first change of expression does not wait. */
export function preloadHead(avatar: string | undefined, size: HeadSize): void {
  if (!hasExpressions(avatar)) return;
  for (const expression of EXPRESSIONS) void decode(headUrl(avatar!, expression, size));
}

/** How long the old face takes to fade away. */
export const FADE_MS = 180;
const stillPreferred = () => typeof matchMedia === 'function' && matchMedia('(prefers-reduced-motion: reduce)').matches;

/**
 * A face that cross-fades when its picture changes: the new picture is decoded first, then put in place, and the old one,
 * laid exactly over it, fades out. Same element, same box: nothing jumps. With reduced motion the picture is simply swapped.
 */
export function FaceImage({ src, className, art, expression, testId, style }: { src: string; className?: string; art?: boolean; expression?: string; testId?: string; style?: CSSProperties }) {
  const [shown, setShown] = useState(src);
  const [leaving, setLeaving] = useState<{ src: string; box: CSSProperties; key: number } | null>(null);
  const face = useRef<HTMLImageElement>(null);
  const ghost = useRef<HTMLImageElement>(null);

  useEffect(() => {
    if (src === shown) return;
    let alive = true;
    void decode(src).then(() => {
      if (!alive) return;
      const element = face.current;
      if (element && element.offsetParent && !stillPreferred()) {
        setLeaving({
          src: shown,
          key: Date.now(),
          box: { position: 'absolute', left: element.offsetLeft, top: element.offsetTop, width: element.offsetWidth, height: element.offsetHeight, margin: 0, boxSizing: 'border-box' },
        });
      }
      setShown(src);
    });
    return () => {
      alive = false;
    };
  }, [src, shown]);

  // The old face starts opaque and fades on the next frame; its own animations (typing) go on while it fades.
  useLayoutEffect(() => {
    if (!leaving) return;
    const frame = requestAnimationFrame(() => {
      if (ghost.current) ghost.current.style.opacity = '0';
    });
    const done = setTimeout(() => setLeaving(null), FADE_MS + 40);
    return () => {
      cancelAnimationFrame(frame);
      clearTimeout(done);
    };
  }, [leaving]);

  return (
    <>
      <img ref={face} className={className} src={shown} alt="" data-art={art ? 'expressions' : undefined} {...headAttrs(shown)} data-expression={shown === src ? expression : undefined} data-testid={testId} style={style} />
      {leaving && (
        <img
          key={leaving.key}
          ref={ghost}
          className={className}
          src={leaving.src}
          alt=""
          aria-hidden="true"
          data-art={art ? 'expressions' : undefined}
          {...headAttrs(leaving.src)}
          data-leaving="true"
          style={{ ...style, ...leaving.box, opacity: 1, transition: `opacity ${FADE_MS}ms ease-out`, pointerEvents: 'none' }}
        />
      )}
    </>
  );
}
