import { useRef, useState } from 'react';
import { t } from './i18n.ts';
import { Dialog } from './ui.tsx';

// A test entry (LUDYN_TEST_TOOLS=1): how far the pointer really moves while a person clicks, so the
// knowledge graph's "a click, not a turn" threshold comes from measurement. For each click, the farthest
// the pointer got from where the button went down, until it came up.

const CLICKS = 20;

export interface WobbleResult {
  pointer: string;
  clicks: number[];
  median: number;
  p95: number;
  max: number;
}

export function summarize(pointer: string, clicks: number[]): WobbleResult {
  const sorted = [...clicks].sort((a, b) => a - b);
  const at = (share: number) => sorted[Math.min(sorted.length - 1, Math.ceil(share * sorted.length) - 1)] ?? 0;
  const round = (value: number) => Math.round(value * 10) / 10;
  return { pointer, clicks: clicks.map(round), median: round(at(0.5)), p95: round(at(0.95)), max: round(sorted.at(-1) ?? 0) };
}

export function ClickWobble({ onClose }: { onClose(): void }) {
  const [clicks, setClicks] = useState<number[]>([]);
  const [pointer, setPointer] = useState('');
  const down = useRef<{ x: number; y: number; far: number } | null>(null);
  const result = clicks.length >= CLICKS ? summarize(pointer, clicks) : null;
  return (
    <Dialog title={t('name.wobble')} onClose={onClose} testId="wobble">
      <p className="board__small">{t('say.wobble.about', { count: CLICKS })}</p>
      <button
        className="wobble__target"
        data-testid="wobble-target"
        disabled={result !== null}
        onPointerDown={(event) => {
          down.current = { x: event.clientX, y: event.clientY, far: 0 };
          setPointer(event.pointerType);
        }}
        onPointerMove={(event) => {
          const start = down.current;
          if (start) start.far = Math.max(start.far, Math.hypot(event.clientX - start.x, event.clientY - start.y));
        }}
        onPointerUp={(event) => {
          const start = down.current;
          if (!start) return;
          const far = Math.max(start.far, Math.hypot(event.clientX - start.x, event.clientY - start.y));
          down.current = null;
          setClicks((before) => [...before, far]);
        }}
      >
        {t('say.wobble.count', { done: Math.min(clicks.length, CLICKS), count: CLICKS })}
      </button>
      {result && (
        <>
          <p data-testid="wobble-result">{t('say.wobble.result', { pointer: result.pointer, median: result.median, p95: result.p95, max: result.max })}</p>
          <textarea className="input" readOnly rows={4} data-testid="wobble-json" value={JSON.stringify(result)} onFocus={(event) => event.currentTarget.select()} />
          <button className="button" onClick={() => setClicks([])}>
            {t('do.wobble.again')}
          </button>
        </>
      )}
    </Dialog>
  );
}
