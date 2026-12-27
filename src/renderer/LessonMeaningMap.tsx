import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { Project } from '../shared/api-types.ts';
import { shareOf, type LessonMapData, type MeaningMapData, type Point } from '../shared/lesson-map-layout.ts';
import type { ApiClient } from './api.ts';
import type { LiveData } from './data.ts';
import { AskToFold } from './FoldPanel.tsx';
import { t, type MessageKey } from './i18n.ts';
import { along, glow, lamp, Names, paintSky, see, thread, tokenReader, useFlight, useSky } from './lesson-sky.ts';
import { usePanelColumn } from './PanelColumn.tsx';
import { failureText } from './ui.tsx';
import { useWheel, zoomed } from './wheel.ts';

// The lesson map by meaning: one mark per lesson, all the same size, close ones close in meaning. The shape is the
// lesson's state, always; the colour is what the user chose. Clicking one dims the rest and lists the closest by the
// vectors themselves, with a line to each. Drawn on the knowledge graph's night sky; the thin lines join what lies
// nearest on this picture, as the lines of a constellation do.

type Lesson = LessonMapData['lessons'][number];
type ColourBy = 'topic' | 'trust' | 'share';
interface View {
  x: number;
  y: number;
  zoom: number;
}

const TOPIC_TOKENS = ['--gold', '--mint', '--coral', '--graph-code', '--graph-mapnode', '--graph-topic'];
const OTHER_TOKEN = '--edge';
const TRUST_TOKENS: Record<string, string> = { confirmed: '--mint', new: '--gold', disputed: '--coral' };
const SHARE_TOKENS = { most: '--mint', half: '--gold', few: '--coral', none: '--edge' } as const;
const SHARES = ['most', 'half', 'few', 'none'] as const;
const TRUSTS = ['confirmed', 'new', 'disputed'] as const;
const SIZE = 5;
const PICK = 13;
/** Under this many lessons their names are written beside them. */
const NAMED = 120;
/** Each lesson has a thin line to its two nearest on the picture; with more than this many there are none. */
const JOINED = 600;
const FOUND_SHOWN = 6;
const NEAREST = 8;

/** Names that are the words, then start with them, then hold them; at most six. */
export function findLessons(lessons: Lesson[], words: string): Lesson[] {
  const wanted = words.trim().toLowerCase();
  if (wanted === '') return [];
  const rank = (lesson: Lesson) => {
    const claim = lesson.claim.toLowerCase();
    return claim === wanted ? 0 : claim.startsWith(wanted) ? 1 : claim.includes(wanted) ? 2 : 9;
  };
  return lessons
    .map((lesson) => ({ lesson, rank: rank(lesson) }))
    .filter((one) => one.rank < 9)
    .sort((a, b) => a.rank - b.rank || a.lesson.claim.length - b.lesson.claim.length)
    .slice(0, FOUND_SHOWN)
    .map((one) => one.lesson);
}

/** What each colour stands for: the six biggest topics, the rest together. */
export function topicColours(lessons: Lesson[], topics: LessonMapData['topics']): { of(topicId: string | null): string; legend: Array<{ name: string; token: string }>; others: boolean } {
  const counts = new Map<string, number>();
  for (const lesson of lessons) if (lesson.topicId) counts.set(lesson.topicId, (counts.get(lesson.topicId) ?? 0) + 1);
  const big = [...counts].sort((a, b) => b[1] - a[1] || (a[0] < b[0] ? -1 : 1)).slice(0, TOPIC_TOKENS.length).map(([id]) => id);
  const of = (topicId: string | null) => (topicId !== null && big.includes(topicId) ? TOPIC_TOKENS[big.indexOf(topicId)]! : OTHER_TOKEN);
  return { of, legend: big.map((id, index) => ({ name: topics.find((topic) => topic.id === id)?.name ?? '', token: TOPIC_TOKENS[index]! })), others: lessons.some((lesson) => lesson.topicId === null || !big.includes(lesson.topicId)) };
}

/** "Used 4 times, accepted 3": how often, never a percentage. */
export const usesText = (uses: Lesson['uses']) => (!uses ? t('say.uses.none') : uses.used === 1 ? t(uses.accepted === 1 ? 'say.uses.once' : 'say.uses.onceNot') : t('say.uses.count', { n: uses.used, m: uses.accepted }));

/** A mark as on the map, with an ink line so that a light one shows on paper. */
export function Dot({ token, trust = 'confirmed' }: { token: string; trust?: string }) {
  const look = { fill: `var(${token})`, stroke: 'var(--ink)', strokeWidth: 1.5 };
  return (
    <svg className="meaning__dot" viewBox="0 0 12 12" aria-hidden="true">
      {trust === 'new' ? <path d="M6 1.2 11 10.8H1Z" style={look} /> : trust === 'disputed' ? <rect x="1" y="1" width="10" height="10" style={look} /> : <circle cx="6" cy="6" r="5" style={look} />}
    </svg>
  );
}

export function LessonMeaningMap({ client, data, project, tools, fill, onUnfill, onOpenLesson, onIslands, basket, onBasket, onAsk }: {
  client: ApiClient;
  data: LiveData;
  project: Project;
  /** The switch between the two maps and the fill-the-window button, put in this one's row. */
  tools: { before: React.ReactNode; after: React.ReactNode };
  fill: boolean;
  onUnfill(): void;
  onOpenLesson(lessonId: string): void;
  onIslands(): void;
  basket: string[];
  onBasket(next: string[]): void;
  onAsk(): void;
}) {
  const column = usePanelColumn({ page: 'shelf', panel: 'graph.detail', side: 'right', name: t('name.panel.graphDetail'), fillMin: 360, gap: 10 });
  const [map, setMap] = useState<LessonMapData | null>(null);
  const [meaning, setMeaning] = useState<MeaningMapData | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const [by, setBy] = useState<ColourBy>('topic');
  const [words, setWords] = useState('');
  const [chosen, setChosen] = useState<string | null>(null);
  const [near, setNear] = useState<Array<{ id: string; score: number }>>([]);
  const [detail, setDetail] = useState('');
  const [boxMode, setBoxMode] = useState(false);
  const [lasso, setLasso] = useState<{ x0: number; y0: number; x1: number; y1: number } | null>(null);
  const [hover, setHover] = useState<{ x: number; y: number; text: string } | null>(null);
  const [view, setView] = useState<View>({ x: 0, y: 0, zoom: 1 });
  const flight = useFlight(setView);
  const [size, setSize] = useState({ width: 0, height: 0 });
  const [canvas, setCanvas] = useState<HTMLCanvasElement | null>(null);
  const drag = useRef<{ x: number; y: number; view: View; moved: boolean } | null>(null);
  const fitted = useRef(0);

  const load = useCallback(() => {
    Promise.all([client.lessonMap(project.id), client.meaningMap(project.id)]).then(
      ([lessons, places]) => {
        setMap(lessons);
        setMeaning(places);
      },
      (error: unknown) => setProblem(failureText(error)),
    );
  }, [client, project.id]);
  useEffect(load, [load, data.connection]);
  useEffect(() => data.onEvent((event) => (event.topic === 'shelf.changed' || event.topic === 'graph.changed') && event.id === project.id && load()), [data.onEvent, project.id, load]);

  useEffect(() => {
    if (!canvas) return;
    const observer = new ResizeObserver(() => setSize({ width: canvas.clientWidth, height: canvas.clientHeight }));
    observer.observe(canvas);
    return () => observer.disconnect();
  }, [canvas]);

  // A wide stage is used in its whole width: the picture is drawn that much wider than it is high. Left of, above and
  // nearer stay as they are.
  const wide = useMemo(() => {
    const all = Object.values(meaning?.points ?? {});
    if (all.length < 2 || size.width === 0) return 1;
    const [w, h] = [all.map((point) => point.x), all.map((point) => point.y)].map((list) => Math.max(...list) - Math.min(...list) + 1) as [number, number];
    return Math.min(2.4, Math.max(1, (size.width - 260) / w / ((size.height - 130) / h)));
  }, [meaning, size]);
  const points = useMemo(() => Object.fromEntries(Object.entries(meaning?.points ?? {}).map(([id, point]) => [id, { ...point, x: point.x * wide }])), [meaning, wide]);
  const drawn = useMemo(() => (map ? map.lessons.filter((lesson) => points[lesson.id]) : []), [map, points]);
  const colours = useMemo(() => topicColours(map?.lessons ?? [], map?.topics ?? []), [map]);
  const tokenOf = (lesson: Lesson) => (by === 'topic' ? colours.of(lesson.topicId) : by === 'share' ? SHARE_TOKENS[shareOf(lesson.uses) ?? 'none'] : (TRUST_TOKENS[lesson.trust] ?? OTHER_TOKEN));

  // All of them in sight the first time, and again when the stage takes another shape.
  useEffect(() => {
    const all = Object.values(points);
    if (fitted.current === wide || size.width === 0 || all.length === 0) return;
    fitted.current = wide;
    // One is chosen (its detail just took some of the stage): that one stays in the middle.
    const held = chosen === null ? undefined : points[chosen];
    if (held) {
      const zoom = Math.max(view.zoom, 1);
      return flight.to(view, { zoom, x: -held.x * zoom, y: -held.y * zoom });
    }
    const xs = all.map((point) => point.x);
    const ys = all.map((point) => point.y);
    // Room for names at the sides and for the legend below.
    const width = Math.max(...xs) - Math.min(...xs) + 1;
    const height = Math.max(...ys) - Math.min(...ys) + 1;
    const zoom = Math.min(3, Math.max(0.15, Math.min((size.width - 220) / width, (size.height - 130) / height)));
    setView({ zoom, x: (-(Math.max(...xs) + Math.min(...xs)) / 2) * zoom, y: (-(Math.max(...ys) + Math.min(...ys)) / 2) * zoom - 14 });
  }, [points, size, wide]);

  // The chosen one: its whole text and the closest.
  useEffect(() => {
    setNear([]);
    setDetail('');
    if (!chosen) return;
    let alive = true;
    client.lesson(chosen).then((found) => alive && setDetail(found.detail), () => undefined);
    client.nearestLessons(project.id, chosen).then((found) => alive && setNear(found), () => undefined);
    return () => {
      alive = false;
    };
  }, [client, project.id, chosen, meaning]);

  const screen = (point: Point) => ({ x: size.width / 2 + view.x + point.x * view.zoom, y: size.height / 2 + view.y + point.y * view.zoom });

  // The two nearest of each on the picture, each pair once.
  const joined = useMemo(() => {
    if (drawn.length > JOINED) return [];
    const pairs = new Map<string, [Lesson, Lesson]>();
    for (const one of drawn) {
      const from = points[one.id]!;
      const others = drawn
        .filter((other) => other !== one)
        .map((other) => ({ other, far: Math.hypot(points[other.id]!.x - from.x, points[other.id]!.y - from.y) }))
        .sort((a, b) => a.far - b.far)
        .slice(0, 2);
      for (const { other } of others) pairs.set([one.id, other.id].sort().join(), [one, other]);
    }
    return [...pairs.values()];
  }, [drawn, points]);

  const token = useMemo(tokenReader, []);
  useSky(canvas, (g, width, height, time) => {
    paintSky(g, width, height, token, view, time);
    const ivory = token('--graph-topic');
    const names = new Names(g, token('--graph-sky-deep'), width);
    const scores = new Map(near.map((one) => [one.id, one.score]));
    const focused = chosen !== null && points[chosen] !== undefined;
    const lit = (id: string) => (!focused || id === chosen || scores.has(id) ? 1 : 0.22);
    const colourOf = (lesson: Lesson) => token(tokenOf(lesson));
    const size = SIZE * Math.min(1.7, Math.max(0.8, view.zoom * 0.9));
    // Clouds of the marks' own colours, then the thin lines.
    for (const lesson of drawn) {
      const at = screen(points[lesson.id]!);
      glow(g, colourOf(lesson), at.x, at.y, Math.max(60, 80 * view.zoom), 0.1 * lit(lesson.id));
    }
    for (const [a, b] of joined) thread(g, screen(points[a.id]!), screen(points[b.id]!), colourOf(a), colourOf(b), focused ? 0.1 : 0.38, 1);
    // The closer, the thicker; lights go from the chosen one to each.
    if (focused) {
      const from = screen(points[chosen!]!);
      const best = Math.max(...scores.values(), 0.01);
      const least = Math.min(...scores.values());
      const gold = token('--gold');
      let index = 0;
      for (const [id, score] of scores) {
        if (!points[id]) continue;
        const to = screen(points[id]!);
        const wide = best === least ? 2 : 1 + (3 * (score - least)) / (best - least);
        thread(g, from, to, gold, gold, 0.18, wide * 3.2, 0.1);
        thread(g, from, to, gold, gold, 0.9, wide, 0.1);
        const part = (time * 0.35 + index++ * 0.21) % 1;
        const light = along(from, to, part, 0.1);
        glow(g, ivory, light.x, light.y, 9, Math.sin(part * Math.PI));
      }
    }
    for (const lesson of drawn) {
      const at = screen(points[lesson.id]!);
      lamp(g, lesson.trust, at, size, colourOf(lesson), lit(lesson.id), ivory);
      names.hold(at.x - size, at.y - size, size * 2, size * 2);
      if (!basket.includes(lesson.id)) continue;
      g.strokeStyle = token('--vermilion');
      g.lineWidth = 2.5;
      g.beginPath();
      g.arc(at.x, at.y, size + 6, 0, Math.PI * 2);
      g.stroke();
    }
    if (focused) {
      const at = screen(points[chosen!]!);
      g.strokeStyle = see(ivory, 0.9);
      g.lineWidth = 2;
      g.beginPath();
      g.arc(at.x, at.y, size + 9, 0, Math.PI * 2);
      g.stroke();
      g.strokeStyle = see(ivory, 0.35 + 0.25 * Math.sin(time * 2.4));
      g.lineWidth = 1;
      g.beginPath();
      g.arc(at.x, at.y, size + 14, 0, Math.PI * 2);
      g.stroke();
    }
    // Names: the chosen one and the closest first, then the others where there is room.
    const write = (lesson: Lesson, alpha: number, bold: boolean, letters: number) => {
      const at = screen(points[lesson.id]!);
      const text = [...lesson.claim];
      names.put(text.slice(0, letters).join('') + (text.length > letters ? '…' : ''), at.x + size + (bold ? 14 : 6), at.y + 4, ivory, alpha, { size: bold ? 13 : 12, bold });
    };
    if (focused) for (const id of [chosen!, ...scores.keys()]) {
      const lesson = drawn.find((one) => one.id === id);
      if (lesson) write(lesson, 1, true, 24);
    }
    if (drawn.length <= NAMED || view.zoom >= 2) for (const lesson of drawn) if (!focused || lit(lesson.id) < 1) write(lesson, focused ? 0.3 : 0.82, false, 16);
  });

  useWheel(canvas, (event) => {
    flight.stop();
    setView((before) => zoomed(before, event, canvas!, 0.15, 6));
  });
  const here = (event: { clientX: number; clientY: number }) => {
    const box = canvas!.getBoundingClientRect();
    return { x: event.clientX - box.left, y: event.clientY - box.top };
  };
  const at = (point: Point): Lesson | null => {
    let best: { lesson: Lesson; far: number } | null = null;
    for (const lesson of drawn) {
      const place = screen(points[lesson.id]!);
      const far = Math.hypot(place.x - point.x, place.y - point.y);
      if (far < PICK && (!best || far < best.far)) best = { lesson, far };
    }
    return best?.lesson ?? null;
  };
  /** To a lesson: the view moves to its mark and rings it. One with no mark yet only opens. */
  const go = (lesson: Lesson) => {
    setWords('');
    setChosen(lesson.id);
    const point = points[lesson.id];
    const zoom = Math.max(view.zoom, 1);
    if (point) flight.to(view, { zoom, x: -point.x * zoom, y: -point.y * zoom });
  };

  // Esc: the search first, then the detail, then the window back to its size.
  const escape = useRef<() => boolean>(() => false);
  escape.current = () => {
    if (words !== '') setWords('');
    else if (basket.length > 0 && lasso === null && chosen === null) onBasket([]);
    else if (chosen !== null) setChosen(null);
    else if (fill) onUnfill();
    else return false;
    return true;
  };
  useEffect(() => {
    const key = (event: KeyboardEvent) => {
      if (event.key !== 'Escape' || event.isComposing || event.defaultPrevented || document.querySelector('[role="dialog"]')) return;
      if (escape.current()) event.preventDefault();
    };
    window.addEventListener('keydown', key);
    return () => window.removeEventListener('keydown', key);
  }, []);

  const found = findLessons(map?.lessons ?? [], words);
  const chosenLesson = map?.lessons.find((lesson) => lesson.id === chosen) ?? null;
  const topicName = (id: string | null) => map?.topics.find((topic) => topic.id === id)?.name;
  const waiting = meaning?.waiting ?? 0;
  const off = meaning !== null && !meaning.ready;

  return (
    <div className="lessonmap meaning" data-testid="meaning-map" data-points={drawn.length}>
      <div className="board__row">
        {tools.before}
        {!off && (
          <>
            <span className="meaning__search">
              <input
                className="input"
                type="search"
                data-testid="meaning-search"
                placeholder={t('do.meaning.search')}
                aria-label={t('do.meaning.search')}
                value={words}
                onChange={(event) => setWords(event.target.value)}
                onKeyDown={(event) => {
                  if (event.key === 'Enter' && !event.nativeEvent.isComposing && found[0]) go(found[0]);
                }}
              />
              {found.length > 0 && (
                <span className="meaning__found" data-testid="meaning-found">
                  {found.map((lesson) => (
                    <button key={lesson.id} type="button" data-testid="meaning-found-one" onClick={() => go(lesson)}>
                      {lesson.claim}
                    </button>
                  ))}
                </span>
              )}
            </span>
            <label className="meaning__by">
              {t('name.meaning.by')}
              <select className="input" data-testid="meaning-by" value={by} onChange={(event) => setBy(event.target.value as ColourBy)}>
                <option value="topic">{t('name.graph.kind.topic')}</option>
                <option value="trust">{t('name.meaning.trust')}</option>
                <option value="share">{t('name.uses.share')}</option>
              </select>
            </label>
            <button type="button" className="button" data-testid="meaning-box" aria-pressed={boxMode} onClick={() => setBoxMode(!boxMode)}>
              {t('do.fold.boxSelect')}
            </button>
          </>
        )}
        {tools.after}
      </div>
      {problem && (
        <p className="board__problem" role="alert">
          {problem}
        </p>
      )}
      {off ? (
        <div className="board__none" data-testid="meaning-off">
          <p>{t('say.meaning.off')}</p>
          <button type="button" className="button" data-testid="meaning-islands" onClick={onIslands}>
            {t('do.meaning.islands')}
          </button>
        </div>
      ) : (
        <div className="graph__stage meaning__stage" ref={column.ref} style={column.style} data-panelcol="" data-stacked={column.stacked}>
          {chosenLesson && column.splitter}
          <div className="graph__canvasWrap" data-box-mode={boxMode}>
            <canvas
              ref={setCanvas}
              className="graph__canvas"
              data-testid="meaning-canvas"
              data-zoom={view.zoom}
              data-chosen={chosen ?? ''}
              data-lines={near.filter((one) => points[one.id]).length}
              data-x={chosen && points[chosen] ? Math.round(screen(points[chosen]!).x) : ''}
              data-y={chosen && points[chosen] ? Math.round(screen(points[chosen]!).y) : ''}
              onMouseDown={(event) => {
                if (event.button !== 0) return;
                flight.stop();
                if (event.shiftKey || boxMode) {
                  const p = here(event);
                  setLasso({ x0: p.x, y0: p.y, x1: p.x, y1: p.y });
                } else drag.current = { x: event.clientX, y: event.clientY, view, moved: false };
              }}
              onMouseMove={(event) => {
                const p = here(event);
                if (lasso) return setLasso({ ...lasso, x1: p.x, y1: p.y });
                const from = drag.current;
                if (from) {
                  if (Math.hypot(event.clientX - from.x, event.clientY - from.y) > 3) from.moved = true;
                  if (from.moved) setView({ ...from.view, x: from.view.x + event.clientX - from.x, y: from.view.y + event.clientY - from.y });
                  return;
                }
                const lesson = at(p);
                setHover(lesson ? { ...p, text: lesson.claim } : null);
              }}
              onMouseUp={(event) => {
                if (lasso) {
                  const [left, right, top, bottom] = [Math.min(lasso.x0, lasso.x1), Math.max(lasso.x0, lasso.x1), Math.min(lasso.y0, lasso.y1), Math.max(lasso.y0, lasso.y1)];
                  setLasso(null);
                  const inside = drawn.filter((lesson) => {
                    const p = screen(points[lesson.id]!);
                    return p.x >= left && p.x <= right && p.y >= top && p.y <= bottom && !basket.includes(lesson.id);
                  });
                  if (inside.length > 0) onBasket([...basket, ...inside.map((lesson) => lesson.id)]);
                  return;
                }
                const moved = drag.current?.moved ?? false;
                drag.current = null;
                if (moved) return;
                const lesson = at(here(event));
                if (lesson && (event.ctrlKey || event.metaKey)) onBasket(basket.includes(lesson.id) ? basket.filter((id) => id !== lesson.id) : [...basket, lesson.id]);
                else if (lesson) setChosen(lesson.id);
                else if (!event.ctrlKey) {
                  if (basket.length > 0) onBasket([]);
                  setChosen(null);
                }
              }}
              onMouseLeave={() => {
                drag.current = null;
                setLasso(null);
                setHover(null);
              }}
            />
            {waiting > 0 && (
              <p className="meaning__waiting" data-testid="meaning-waiting">
                {t('say.bench.meaningBuilding', { count: waiting })}
              </p>
            )}
            {map && map.lessons.length === 0 && <p className="meaning__waiting">{t('say.lessonMap.empty')}</p>}
            {lasso && <div className="lessonmap__box" style={{ left: Math.min(lasso.x0, lasso.x1), top: Math.min(lasso.y0, lasso.y1), width: Math.abs(lasso.x1 - lasso.x0), height: Math.abs(lasso.y1 - lasso.y0) }} />}
            {hover && !lasso && (
              <div className="lessonmap__tip" style={{ left: hover.x + 12, top: hover.y + 12 }}>
                {hover.text}
              </div>
            )}
            {basket.length > 0 && (
              <div className="lessonmap__basket" data-testid="meaning-basket">
                <span>{t('say.fold.mapCount', { count: basket.length })}</span>
                <AskToFold count={basket.length} onAsk={onAsk} testId="meaning-ask" />
              </div>
            )}
            <div className="meaning__legend" data-testid="meaning-legend">
              {by === 'topic' &&
                colours.legend.map((one) => (
                  <span key={one.name}>
                    <Dot token={one.token} />
                    {one.name}
                  </span>
                ))}
              {by === 'topic' && colours.others && (
                <span>
                  <Dot token={OTHER_TOKEN} />
                  {t('name.meaning.others')}
                </span>
              )}
              {by === 'share' &&
                SHARES.map((share) => (
                  <span key={share}>
                    <Dot token={SHARE_TOKENS[share]} />
                    {t(`name.uses.${share}`)}
                  </span>
                ))}
              {TRUSTS.map((trust) => (
                <span key={trust}>
                  <Dot trust={trust} token={by === 'trust' ? TRUST_TOKENS[trust]! : '--ivory'} />
                  {t(`name.shelf.trust.${trust}`)}
                </span>
              ))}
              {joined.length > 0 && (
                <span>
                  <i className="lessonmap__sign" data-sign="near" aria-hidden="true" />
                  {t('name.lessonMap.sign.near')}
                </span>
              )}
            </div>
          </div>
          {chosenLesson && (
            <aside className="graph__detail meaning__detail" data-testid="meaning-detail">
              <div className="meaning__head">
                <h4>{chosenLesson.claim}</h4>
                <button type="button" className="button" data-testid="meaning-close" onClick={() => setChosen(null)}>
                  {t('do.close')}
                </button>
              </div>
              <p className="board__small">{[t('name.graph.kind.lesson'), topicName(chosenLesson.topicId), t(`name.shelf.trust.${chosenLesson.trust}` as MessageKey)].filter(Boolean).join('・')}</p>
              <p className="board__small" data-testid="lesson-uses">{usesText(chosenLesson.uses)}</p>
              {detail && <p className="wiki__text">{detail}</p>}
              <button type="button" className="button" data-testid="meaning-open" onClick={() => onOpenLesson(chosenLesson.id)}>
                {t('do.meaning.open')}
              </button>
              {near.length > 0 && (
                <>
                  <h5 data-testid="meaning-nearest-title">{t('name.meaning.nearest', { n: near.length })}</h5>
                  <ul className="meaning__nearest">
                    {near.slice(0, NEAREST).map((one) => {
                      const lesson = map!.lessons.find((other) => other.id === one.id);
                      return lesson ? (
                        <li key={one.id}>
                          <button type="button" data-testid="meaning-nearest" onClick={() => go(lesson)}>
                            <Dot trust={lesson.trust} token={tokenOf(lesson)} />
                            <span>{lesson.claim}</span>
                            <code>{one.score.toFixed(2)}</code>
                          </button>
                        </li>
                      ) : null;
                    })}
                  </ul>
                </>
              )}
            </aside>
          )}
        </div>
      )}
    </div>
  );
}
