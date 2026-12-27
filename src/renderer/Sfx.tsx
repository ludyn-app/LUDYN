/**
 * A comic sound word drawn as lettering, not typed text. Each character is its own glyph: tilted and shifted on its own, growing toward the end like a shout,
 * with a thick ink outline, an ivory rim inside it, a two-tone fill and a hard drop shadow; speed streaks behind.
 * System fonts only (no new font files). Purely decorative: always aria-hidden, the meaning is said elsewhere.
 */

const TONES: Record<number, [string, string]> = {
  1: ['var(--ivory)', 'var(--mint)'],
  2: ['var(--ivory)', 'var(--gold)'],
  3: ['var(--gold)', 'var(--coral)'],
  4: ['var(--coral)', 'var(--b-max)'],
};

/** Stable "random" numbers per character, so a word always looks the same. */
const wobble = (index: number, salt: number) => {
  const x = Math.sin((index + 1) * 12.9898 + salt * 78.233) * 43758.5453;
  return x - Math.floor(x);
};

export function Sfx({ text, level = 2, className }: { text: string; level?: number; className?: string }) {
  const chars = [...text];
  const loud = Math.max(1, Math.min(4, level));
  const [light, deep] = TONES[loud]!;
  const id = `sfx-${loud}-${chars.map((c) => c.codePointAt(0)).join('-')}`;
  const wide = (ch: string) => (/[!！?？~～—]/.test(ch) ? 0.5 : /[\x20-\x7e]/.test(ch) ? 0.72 : 1);
  let x = 10;
  const glyphs = chars.map((ch, index) => {
    const grow = 1 + (index / Math.max(1, chars.length - 1)) * 0.28 * (loud / 2);
    const punct = wide(ch) < 1 && /[!！?？]/.test(ch);
    const size = punct ? 40 : 50 * grow;
    const g = {
      ch,
      x: x + (size * wide(ch)) / 2,
      y: 58 - (wobble(index, loud) - 0.5) * 14 - index * 2,
      rotate: (index % 2 ? 9 : -11) + (wobble(index, 3) - 0.5) * 10,
      size,
      punct,
    };
    x += size * wide(ch) * 0.86;
    return g;
  });
  const width = x + 16;
  return (
    <svg className={`sfx${className ? ` ${className}` : ''}`} data-loud={loud} viewBox={`0 0 ${width.toFixed(0)} 92`} aria-hidden="true" focusable="false">
      <defs>
        <linearGradient id={id} x1="0" y1="0" x2="0" y2="1">
          <stop offset="0.45" style={{ stopColor: light }} />
          <stop offset="0.55" style={{ stopColor: deep }} />
        </linearGradient>
      </defs>
      <g className="sfx__streaks">
        {Array.from({ length: 3 + loud }, (_, index) => (
          <line key={index} x1={-6} y1={26 + index * (44 / (3 + loud))} x2={width * (0.35 + wobble(index, 9) * 0.4)} y2={22 + index * (44 / (3 + loud))} strokeWidth={2 + (index % 2) * 2} />
        ))}
      </g>
      {glyphs.map((g, index) => (
        <g key={index} className="sfx__glyph" transform={`translate(${g.x.toFixed(1)} ${g.y.toFixed(1)}) rotate(${g.rotate.toFixed(1)}) ${g.punct ? 'scale(0.8 1.1)' : 'skewX(-8)'}`} style={{ ['--i' as string]: index }}>
          <text className="sfx__shadow" x={4} y={5} fontSize={g.size}>{g.ch}</text>
          <text className="sfx__ink" fontSize={g.size}>{g.ch}</text>
          <text className="sfx__rim" fontSize={g.size}>{g.ch}</text>
          <text className="sfx__fill" fontSize={g.size} fill={`url(#${id})`}>{g.ch}</text>
        </g>
      ))}
    </svg>
  );
}
