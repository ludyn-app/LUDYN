import { useId } from 'react';
import { stickerParts } from './icons.tsx';

// Sticker buttons: a button is a cut-out sticker in the shape of a thing, drawn in four layers — hard
// shadow, ink outline, ivory cut edge, coloured body (with halftone dots, inner lines and a shine) — and the
// words printed on it. The colours are the tokens (CSS variables), the shine is ivory, and the line widths
// scale with the sticker's height (they are given for one 64 px high).

type Point = [number, number];
const P = (points: Point[], w: number, h: number) => 'M' + points.map(([x, y]) => `${(x * w).toFixed(1)} ${(y * h).toFixed(1)}`).join('L') + 'Z';

export const SHAPES = {
  toolbox: (w: number, h: number) => P([[0, 0.3], [0.28, 0.3], [0.32, 0.04], [0.68, 0.04], [0.72, 0.3], [1, 0.3], [1, 1], [0, 1]], w, h),
  book: (w: number, h: number) => P([[0, 0.08], [0.46, 0], [0.5, 0.06], [0.54, 0], [1, 0.08], [1, 1], [0.54, 0.92], [0.5, 0.98], [0.46, 0.92], [0, 1]], w, h),
  signpost: (w: number, h: number) => P([[0, 0.06], [0.8, 0.06], [1, 0.31], [0.8, 0.56], [0.6, 0.56], [0.6, 1], [0.4, 1], [0.4, 0.56], [0, 0.56]], w, h),
  // A luggage tag on its side, for the Git page: the point on the left, a hole near it.
  tag: (w: number, h: number) => P([[0, 0.5], [0.16, 0.04], [1, 0.04], [1, 0.96], [0.16, 0.96]], w, h),
  // A small terminal window, for the run sheet entries (#31): a title bar on top, the body below.
  console: (w: number, h: number) => P([[0, 0.04], [1, 0.04], [1, 0.96], [0, 0.96]], w, h),
  // A window with a play mark, for the play window: the same body as the console sticker, drawn inside with a solid
  // title bar and a triangle.
  playWindow: (w: number, h: number) => P([[0, 0.04], [1, 0.04], [1, 0.96], [0, 0.96]], w, h),
  // The left rail's new shapes (drawn by the implementer): a name badge for the crew (a card with a clip on top and a
  // face drawn inside), a flow (an arrow going right, with a notch at its tail), a skill (a bookmark with a notch at
  // the bottom). The run sheet keeps the console window.
  badge: (w: number, h: number) => P([[0.08, 0.14], [0.36, 0.14], [0.4, 0.02], [0.6, 0.02], [0.64, 0.14], [0.92, 0.14], [0.92, 1], [0.08, 1]], w, h),
  flow: (w: number, h: number) => P([[0, 0.24], [0.6, 0.24], [0.6, 0.02], [1, 0.5], [0.6, 0.98], [0.6, 0.76], [0, 0.76], [0.14, 0.5]], w, h),
  skill: (w: number, h: number) => P([[0.16, 0], [0.84, 0], [0.84, 1], [0.5, 0.78], [0.16, 1]], w, h),
  clipboard: (w: number, h: number) => P([[0.06, 0.12], [0.3, 0.12], [0.34, 0], [0.66, 0], [0.7, 0.12], [0.94, 0.12], [0.94, 1], [0.06, 1]], w, h),
  // My Desk on the rail (drawn by the implementer): an in-tray, a sheet sticking out of it.
  tray: (w: number, h: number) => P([[0.3, 0], [0.7, 0], [0.7, 0.42], [1, 0.42], [0.92, 1], [0.08, 1], [0, 0.42], [0.3, 0.42]], w, h),
  // 企劃室 on the rail and the 企劃書 tab (drawn by the implementer): a sheet with its top right corner folded; a red
  // bookmark and two lines are drawn inside.
  planSheet: (w: number, h: number) => P([[0.14, 0], [0.7, 0], [0.86, 0.2], [0.86, 1], [0.14, 1]], w, h),
  // The 美術參考 tab (same source): a frame, a mountain and a sun drawn inside.
  artFrame: (w: number, h: number) => P([[0, 0.04], [1, 0.04], [1, 0.96], [0, 0.96]], w, h),
  // 點子 on the rail and its page title (the draft ideaArt redrawn by the implementer in the sticker way): a scrap of
  // paper, turned a little, with a bulb drawn on it.
  ideaScrap: (w: number, h: number) => P([[0.12, 0.1], [0.84, 0.02], [0.92, 0.9], [0.2, 0.98]], w, h),
  // 上架準備, 企劃室's third tab: a bag with its handle drawn inside.
  shopBag: (w: number, h: number) => P([[0.1, 0.3], [0.9, 0.3], [0.82, 1], [0.18, 1]], w, h),
  // 進度 on the rail (drawn by the implementer): a stamp card, six places, three stamped.
  stampCard: (w: number, h: number) => P([[0, 0.06], [1, 0.06], [1, 0.94], [0, 0.94]], w, h),
  // 更多 on the rail (drawn by the implementer): a tag with three dots, like the other items.
  moreDots: (w: number, h: number) => P([[0.06, 0.12], [0.94, 0.12], [0.94, 0.88], [0.06, 0.88]], w, h),
  gear: (w: number, h: number) => {
    const points: Point[] = [];
    const teeth = 8;
    for (let index = 0; index < teeth; index++) {
      const angle = (index / teeth) * Math.PI * 2;
      const half = Math.PI / teeth;
      for (const [offset, radius] of [[-half * 0.55, 0.78], [-half * 0.32, 1], [half * 0.32, 1], [half * 0.55, 0.78]] as const) points.push([0.5 + 0.5 * radius * Math.cos(angle + offset), 0.5 + 0.5 * radius * Math.sin(angle + offset)]);
    }
    return P(points, w, h);
  },
};
export type StickerShape = keyof typeof SHAPES;

/** Inner lines that make the silhouette read as the thing (thin ink, not competing with the words). */
function Detail({ shape, w, h }: { shape: StickerShape; w: number; h: number }) {
  if (shape === 'toolbox') {
    return (
      <>
        <rect x={w * 0.4} y={h * 0.13} width={w * 0.2} height={h * 0.12} rx={2} style={{ fill: 'var(--ink)' }} />
        <rect x={0} y={h * 0.62} width={w} height={2} style={{ fill: 'var(--ink)' }} opacity={0.5} />
      </>
    );
  }
  if (shape === 'tag') return <circle cx={w * 0.13} cy={h * 0.5} r={Math.max(2, h * 0.08)} style={{ fill: 'var(--ink)' }} opacity={0.8} />;
  // The title bar's line and three dots, above the words.
  if (shape === 'console') {
    return (
      <>
        <rect x={0} y={h * 0.26} width={w} height={2} style={{ fill: 'var(--ink)' }} opacity={0.6} />
        {[0.07, 0.13, 0.19].map((x) => (
          <circle key={x} cx={w * x} cy={h * 0.15} r={Math.max(1.5, h * 0.05)} style={{ fill: 'var(--ink)' }} opacity={0.8} />
        ))}
      </>
    );
  }
  // A solid title bar on top and a play triangle at the left, beside the words.
  if (shape === 'playWindow') {
    return (
      <>
        <rect x={0} y={h * 0.04} width={w} height={h * 0.2} style={{ fill: 'var(--ink)' }} opacity={0.85} />
        <path d={`M${w * 0.06} ${h * 0.42} L${w * 0.13} ${h * 0.62} L${w * 0.06} ${h * 0.82} Z`} style={{ fill: 'var(--ink)' }} opacity={0.85} />
      </>
    );
  }
  // The crew's badge: a face (a circle and shoulders) in the card, and the clip's hole.
  if (shape === 'badge') {
    return (
      <>
        <rect x={w * 0.44} y={h * 0.05} width={w * 0.12} height={h * 0.06} rx={1} style={{ fill: 'var(--ink)' }} opacity={0.8} />
        <circle cx={w * 0.5} cy={h * 0.45} r={Math.min(w, h) * 0.15} style={{ fill: 'var(--ink)' }} opacity={0.85} />
        <path d={`M${w * 0.24} ${h * 0.92} Q${w * 0.5} ${h * 0.56} ${w * 0.76} ${h * 0.92} Z`} style={{ fill: 'var(--ink)' }} opacity={0.85} />
      </>
    );
  }
  // The flow's shaft line, through the arrow's body.
  if (shape === 'flow') return <rect x={w * 0.18} y={h * 0.47} width={w * 0.5} height={2} style={{ fill: 'var(--ink)' }} opacity={0.6} />;
  // The skill's bookmark: a star near the top.
  if (shape === 'skill') {
    const [cx, cy, r] = [w * 0.5, h * 0.36, Math.min(w, h) * 0.2];
    const star = Array.from({ length: 10 }, (_, n) => {
      const angle = -Math.PI / 2 + (n * Math.PI) / 5;
      const radius = n % 2 === 0 ? r : r * 0.45;
      return `${(cx + radius * Math.cos(angle)).toFixed(1)} ${(cy + radius * Math.sin(angle)).toFixed(1)}`;
    });
    return <path d={`M${star.join('L')}Z`} style={{ fill: 'var(--ink)' }} opacity={0.8} />;
  }
  // The sheet's red bookmark hanging from the top edge, the fold's line, two lines of writing.
  if (shape === 'planSheet') {
    return (
      <>
        <path d={`M${w * 0.28} 0 V${h * 0.5} L${w * 0.35} ${h * 0.42} L${w * 0.42} ${h * 0.5} V0 Z`} style={{ fill: 'var(--vermilion)' }} />
        <path d={`M${w * 0.7} 0 V${h * 0.2} H${w * 0.86}`} style={{ stroke: 'var(--ink)', fill: 'none' }} strokeWidth={1.5} opacity={0.7} />
        <rect x={w * 0.24} y={h * 0.64} width={w * 0.5} height={1.6} style={{ fill: 'var(--ink)' }} opacity={0.7} />
        <rect x={w * 0.24} y={h * 0.8} width={w * 0.38} height={1.6} style={{ fill: 'var(--ink)' }} opacity={0.7} />
      </>
    );
  }
  if (shape === 'stampCard') {
    return (
      <>
        {[0, 1, 2, 3, 4, 5].map((n) => (
          <rect key={n} x={w * (0.12 + (n % 3) * 0.28)} y={h * (n < 3 ? 0.2 : 0.56)} width={w * 0.2} height={h * 0.25} style={{ fill: n < 3 ? 'var(--ink)' : 'none', stroke: 'var(--ink)' }} strokeWidth={1.2} opacity={0.85} />
        ))}
      </>
    );
  }
  // A mountain and a sun inside the frame.
  if (shape === 'artFrame') {
    return (
      <>
        <rect x={w * 0.1} y={h * 0.16} width={w * 0.8} height={h * 0.68} style={{ fill: 'none', stroke: 'var(--ink)' }} strokeWidth={1.4} opacity={0.7} />
        <circle cx={w * 0.68} cy={h * 0.36} r={Math.min(w, h) * 0.09} style={{ fill: 'var(--ink)' }} opacity={0.85} />
        <path d={`M${w * 0.14} ${h * 0.8} L${w * 0.38} ${h * 0.42} L${w * 0.56} ${h * 0.7} L${w * 0.66} ${h * 0.58} L${w * 0.86} ${h * 0.8} Z`} style={{ fill: 'var(--ink)' }} opacity={0.85} />
      </>
    );
  }
  // The bulb on the scrap: an ink outline with a light inside, so it reads on the gold of the page you are on as well
  // as on ivory (the draft's gold bulb vanished on the gold ground); its base, and three short rays.
  if (shape === 'ideaScrap') {
    const cx = w * 0.52;
    const cy = h * 0.42;
    const r = Math.min(w, h) * 0.2;
    return (
      <>
        <path
          d={`M${cx - r * 0.55} ${cy + r * 0.8} A${r} ${r} 0 1 1 ${cx + r * 0.55} ${cy + r * 0.8} V${cy + r * 1.15} H${cx - r * 0.55} Z`}
          style={{ fill: 'var(--ivory)', stroke: 'var(--ink)' }}
          strokeWidth={1.6}
          strokeLinejoin="round"
        />
        <rect x={cx - r * 0.5} y={cy + r * 1.3} width={r} height={Math.max(1.6, r * 0.22)} style={{ fill: 'var(--ink)' }} />
        <path d={`M${cx} ${cy - r * 1.35} V${cy - r * 1.7} M${cx - r * 1.25} ${cy - r * 0.6} L${cx - r * 1.55} ${cy - r * 0.85} M${cx + r * 1.25} ${cy - r * 0.6} L${cx + r * 1.55} ${cy - r * 0.85}`} style={{ stroke: 'var(--ink)' }} strokeWidth={1.4} strokeLinecap="round" />
      </>
    );
  }
  // The bag's handle, above its body.
  if (shape === 'shopBag') return <path d={`M${w * 0.34} ${h * 0.36} V${h * 0.2} A${w * 0.16} ${h * 0.16} 0 0 1 ${w * 0.66} ${h * 0.2} V${h * 0.36}`} style={{ fill: 'none', stroke: 'var(--ink)' }} strokeWidth={1.8} />;
  // 更多's three dots.
  if (shape === 'moreDots') return <>{[0.3, 0.5, 0.7].map((x) => <circle key={x} cx={w * x} cy={h * 0.5} r={Math.max(1.6, h * 0.09)} style={{ fill: 'var(--ink)' }} />)}</>;
  // The tray's rim, under the sheet.
  if (shape === 'tray') return <rect x={w * 0.04} y={h * 0.56} width={w * 0.92} height={2} style={{ fill: 'var(--ink)' }} opacity={0.6} />;
  if (shape === 'clipboard') return <rect x={w * 0.34} y={h * 0.02} width={w * 0.32} height={h * 0.12} rx={2} style={{ fill: 'var(--ink)' }} opacity={0.8} />;
  // The spine shows only above and below the words, so it does not cut through them.
  if (shape === 'book') return <path d={`M${w / 2} ${h * 0.06} V${h * 0.2} M${w / 2} ${h * 0.84} V${h * 0.96}`} style={{ stroke: 'var(--ink)' }} strokeWidth={2} />;
  return null;
}

/**
 * A sticker with no words on it (the rail) needs its icon drawn strongly enough to be told apart at 26×20: the run
 * sheet's ">_" and the play window's play triangle.
 */
function Mark({ shape, w, h }: { shape: StickerShape; w: number; h: number }) {
  const line = Math.max(2, h * 0.11);
  if (shape === 'console') {
    return (
      <path
        d={`M${w * 0.16} ${h * 0.42} L${w * 0.32} ${h * 0.6} L${w * 0.16} ${h * 0.78} M${w * 0.42} ${h * 0.8} H${w * 0.68}`}
        style={{ stroke: 'var(--ink)', fill: 'none' }}
        strokeWidth={line}
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    );
  }
  if (shape === 'playWindow') return <path d={`M${w * 0.4} ${h * 0.38} L${w * 0.66} ${h * 0.6} L${w * 0.4} ${h * 0.84} Z`} style={{ fill: 'var(--ink)' }} />;
  return null;
}

/** On the rail: the drawn icon of each shape, with the sticker's layers around its body. */
const DRAWN: Partial<Record<StickerShape, string>> = {
  badge: 'rail/crew',
  stampCard: 'rail/progress',
  ideaScrap: 'rail/bench',
  planSheet: 'rail/planning',
  book: 'rail/shelf',
  signpost: 'rail/board',
  tag: 'rail/git',
  console: 'rail/run-sheet',
  playWindow: 'rail/play',
  tray: 'rail/desk',
  clipboard: 'rail/quests',
  gear: 'rail/settings',
  moreDots: 'rail/more',
};

function DrawnSticker({ parts, h, fill, id }: { parts: NonNullable<ReturnType<typeof stickerParts>>; h: number; fill: string; id: string }) {
  const [x, y, wide, high] = parts.box;
  const pad = 6;
  // As tall as the sticker drawn here would be, so that the rail keeps its rhythm.
  const height = h + (Math.ceil((10 * h) / 64) + 4) * 2;
  const width = (height * (wide + pad * 2)) / (high + pad * 2);
  const ink = { fill: 'var(--ink)', stroke: 'var(--ink)' };
  return (
    <svg className="sticker__art" width={width} height={height} viewBox={`${x - pad} ${y - pad} ${wide + pad * 2} ${high + pad * 2}`} aria-hidden="true" focusable="false">
      <defs>
        <pattern id={`${id}p`} width={5} height={5} patternUnits="userSpaceOnUse">
          <circle cx={2.5} cy={2.5} r={0.9} style={{ fill: 'var(--ink)' }} opacity={0.16} />
        </pattern>
      </defs>
      {/* 1. hard shadow  2. ink outline  3. ivory cut edge  4. coloured body  5. dots  6. the drawn lines  7. outline */}
      <path d={parts.body} transform="translate(3 3.5)" style={ink} strokeWidth={7} strokeLinejoin="round" />
      <path d={parts.body} style={ink} strokeWidth={7} strokeLinejoin="round" />
      <path d={parts.body} style={{ fill: 'var(--ivory)', stroke: 'var(--ivory)' }} strokeWidth={4.4} strokeLinejoin="round" />
      <path d={parts.body} style={{ fill }} />
      <path d={parts.body} fill={`url(#${id}p)`} />
      <g style={{ color: 'var(--ink)' }} dangerouslySetInnerHTML={{ __html: parts.inner }} />
      <path d={parts.body} fill="none" style={{ stroke: 'var(--ink)' }} strokeWidth={2.5} strokeLinejoin="round" />
    </svg>
  );
}

/** One sticker; the words go on top of it (see .sticker in look.css). `drawn`: with its drawn icon, where there is one. */
export function Sticker({ shape, w, h, fill, mark, drawn = false }: { shape: StickerShape; w: number; h: number; fill: string; mark?: boolean; drawn?: boolean }) {
  const id = useId().replace(/:/g, '');
  const name = drawn ? DRAWN[shape] : undefined;
  const parts = name ? stickerParts(name) : null;
  if (parts) return <DrawnSticker parts={parts} h={h} fill={fill} id={id} />;
  const scale = h / 64;
  const pad = Math.ceil(10 * scale) + 4;
  const d = SHAPES[shape](w, h);
  const ink = { fill: 'var(--ink)', stroke: 'var(--ink)' };
  return (
    <svg className="sticker__art" width={w + pad * 2} height={h + pad * 2} viewBox={`${-pad} ${-pad} ${w + pad * 2} ${h + pad * 2}`} aria-hidden="true" focusable="false">
      <defs>
        <clipPath id={`${id}c`}>
          <path d={d} />
        </clipPath>
        <pattern id={`${id}p`} width={5} height={5} patternUnits="userSpaceOnUse">
          <circle cx={2.5} cy={2.5} r={0.9} style={{ fill: 'var(--ink)' }} opacity={0.16} />
        </pattern>
      </defs>
      {/* 1. hard shadow  2. ink outline  3. ivory cut edge  4. coloured body */}
      <path d={d} transform={`translate(${4.5 * scale + 1} ${5 * scale + 1})`} style={ink} strokeWidth={13 * scale} strokeLinejoin="round" />
      <path d={d} style={ink} strokeWidth={13 * scale} strokeLinejoin="round" />
      <path d={d} style={{ fill: 'var(--ivory)', stroke: 'var(--ivory)' }} strokeWidth={8.5 * scale} strokeLinejoin="round" />
      <path d={d} style={{ fill }} />
      <path d={d} fill={`url(#${id}p)`} />
      <g clipPath={`url(#${id}c)`}>
        <Detail shape={shape} w={w} h={h} />
        {mark && <Mark shape={shape} w={w} h={h} />}
      </g>
      <path d={d} fill="none" style={{ stroke: 'var(--ink)' }} strokeWidth={Math.max(1.4, 2.6 * scale)} strokeLinejoin="round" />
      <g clipPath={`url(#${id}c)`}>
        <ellipse cx={w * 0.28} cy={h * 0.16} rx={w * 0.26} ry={h * 0.08} style={{ fill: 'var(--ivory)' }} opacity={0.35} transform={`rotate(-18 ${w * 0.28} ${h * 0.16})`} />
      </g>
    </svg>
  );
}
