import { useLayoutEffect, useRef, useState } from 'react';
import { ruler, type Mark, type RulerRow } from '../../shared/number-ruler.ts';

// One number's ruler in the window: the same marks as the picture of a turn-in, in the window's own colours and as wide
// as there is room for.

const draw = (one: Mark, key: number) => {
  const tone = `ruler__${one.tone}`;
  switch (one.is) {
    case 'rect':
      return <rect key={key} className={`${tone} ${one.hollow ? 'ruler__hollow' : 'ruler__solid'}`} x={one.x} y={one.y} width={one.width} height={one.height} rx={one.tone === 'band' ? 0 : 3} />;
    case 'line':
      return <line key={key} className={`${tone} ruler__line`} x1={one.x1} y1={one.y1} x2={one.x2} y2={one.y2} strokeWidth={one.width} />;
    case 'dot':
      return <circle key={key} className={`${tone} ruler__solid`} cx={one.x} cy={one.y} r={one.r} />;
    case 'text':
      return (
        <text key={key} className={`${tone} ruler__solid`} x={one.x} y={one.y} fontSize={one.size} textAnchor={one.anchor} fontWeight={one.bold ? 700 : 400}>
          {one.text}
        </text>
      );
  }
};

export function NumberRuler({ rows, unit }: { rows: RulerRow[]; unit: string }) {
  const box = useRef<HTMLDivElement>(null);
  const [width, setWidth] = useState(560);
  useLayoutEffect(() => {
    const element = box.current;
    if (!element) return;
    const look = () => setWidth(Math.max(280, Math.min(760, Math.floor(element.clientWidth))));
    look();
    const watch = new ResizeObserver(look);
    watch.observe(element);
    return () => watch.disconnect();
  }, []);
  const drawn = ruler(rows, unit, width);
  return (
    <div className="ruler" ref={box}>
      <svg width={drawn.width} height={drawn.height} role="img" aria-label={rows.map((row) => `${row.label} ${row.text} ${unit}`).join('; ')} data-testid="number-ruler">
        {drawn.marks.map(draw)}
      </svg>
    </div>
  );
}
