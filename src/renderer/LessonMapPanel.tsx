import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import type { Project } from '../shared/api-types.ts';
import { ISLAND_ROOM, islandRadius, SEA, type LessonMapData, type Point } from '../shared/lesson-map-layout.ts';
import type { ApiClient } from './api.ts';
import type { LiveData } from './data.ts';
import { t } from './i18n.ts';
import { Dot } from './LessonMeaningMap.tsx';
import { along, glow, lamp, mark, Names, paintSky, see, thread, tokenReader, useFlight, useSky } from './lesson-sky.ts';
import { failureText } from './ui.tsx';
import type { FoldProposal } from '../shared/fold.ts';
import { AskToFold } from './FoldPanel.tsx';
import { useWheel, zoomed } from './wheel.ts';

// The lesson map (心得地圖). Islands are topics, marks are lessons, bridges are lessons that relate across islands, fog
// marks topics that change a lot with few lessons. Layout runs in a Web Worker; this only draws. Drawn on the knowledge
// graph's night sky: an island is a ring of light with its topic in the middle, and a lesson has the same mark as on
// the map by meaning. Islands keep their kept places; while they are small, they and what is on them are drawn larger
// (`spread`), all by the same amount, so that they fill the room every island has. Picking lessons to fold together:
// Shift+drag, or drag with "Box select" on, draws a box; the marks whose centres are in it go into the fold basket
// (added, not replacing). Ctrl+click puts one in or takes it out; Esc, or a click on open water, empties the basket.
// Picked houses are ringed; a fold proposal's groups are joined by dashes.

const ISLAND_TOKENS = ['--gold', '--mint', '--coral', '--graph-code', '--graph-mapnode', '--graph-topic'];
/** Under this many lessons their names are written beside them. */
const NAMED = 120;
/** A mark under the pointer, in pixels. */
const PICK = 13;
const MANY = 300;
const SHOWN_ISLANDS = 40;

interface View {
  x: number;
  y: number;
  zoom: number;
}

export function LessonMapPanel({
  client,
  data,
  project,
  testTools,
  onOpenLesson,
  basket,
  onBasket,
  onAsk,
  proposal,
  tools,
}: {
  client: ApiClient;
  data: LiveData;
  project: Project;
  testTools: boolean;
  onOpenLesson(lessonId: string): void;
  basket: string[];
  onBasket(next: string[]): void;
  onAsk(): void;
  proposal: FoldProposal | null;
  /** The switch between the two maps and the fill-the-window button, put in this one's row. */
  tools?: { before: ReactNode; after: ReactNode };
}) {
  const [boxMode, setBoxMode] = useState(false);
  /** The box being drawn, in the stage's own pixels. */
  const [lasso, setLasso] = useState<{ x0: number; y0: number; x1: number; y1: number } | null>(null);
  const [map, setMap] = useState<LessonMapData | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const [until, setUntil] = useState<number | null>(null);
  const [hover, setHover] = useState<{ x: number; y: number; text: string } | null>(null);
  const [perf, setPerf] = useState<{ shownMs: number | null; longestTask: number; layoutMs: number | null } | null>(null);
  const [view, setView] = useState<View>({ x: 0, y: 0, zoom: 1 });
  const [wheelOn, setWheelOn] = useState<HTMLCanvasElement | null>(null);
  const takeCanvas = useCallback((element: HTMLCanvasElement | null) => {
    canvas.current = element;
    setWheelOn(element);
  }, []);
  useWheel(wheelOn, (event) => {
    flight.stop();
    setView((before) => zoomed(before, event, wheelOn!, 0.15, 6));
  });
  const canvas = useRef<HTMLCanvasElement | null>(null);
  /** The island under the pointer: its own lines stay bright. */
  const [over, setOver] = useState<string | null>(null);
  const flight = useFlight(setView);
  const opened = useRef(performance.now());
  const longest = useRef(0);
  const drag = useRef<{ x: number; y: number; view: View } | null>(null);
  const fitted = useRef(0);
  // The performance overlay's longest main-thread task (test tools only).
  useEffect(() => {
    if (!testTools || typeof PerformanceObserver === 'undefined') return;
    const observer = new PerformanceObserver((list) => {
      for (const entry of list.getEntries()) longest.current = Math.max(longest.current, entry.duration);
      setPerf((current) => ({ shownMs: current?.shownMs ?? null, layoutMs: current?.layoutMs ?? null, longestTask: Math.round(longest.current) }));
    });
    try {
      observer.observe({ type: 'longtask', buffered: false });
    } catch {
      // Not supported here.
    }
    return () => observer.disconnect();
  }, [testTools]);

  const load = useCallback(async () => {
    try {
      const next = await client.lessonMap(project.id);
      const missing = next.topics.some((topic) => !next.places.islands[topic.id]) || next.lessons.some((lesson) => !next.places.houses[lesson.id]) || (next.lessons.some((lesson) => lesson.topicId === null) && !next.places.islands[SEA]);
      if (!missing) {
        setMap(next);
        return;
      }
      // New things get places in a worker; the places are kept, so they never move again.
      const worker = new Worker(new URL('./lesson-map.worker.ts', import.meta.url), { type: 'module' });
      const result = await new Promise<{ places: LessonMapData['places']; ms: number }>((resolve, reject) => {
        worker.onmessage = (event) => resolve(event.data as { places: LessonMapData['places']; ms: number });
        worker.onerror = (event) => reject(new Error(event.message));
        worker.postMessage({ topics: next.topics.map((topic) => ({ id: topic.id, count: topic.count })), lessons: next.lessons, places: next.places });
      });
      worker.terminate();
      setPerf((current) => ({ shownMs: current?.shownMs ?? null, longestTask: current?.longestTask ?? 0, layoutMs: Math.round(result.ms) }));
      void client.keepLessonMapPlaces(project.id, result.places).catch(() => {});
      setMap({ ...next, places: { islands: { ...next.places.islands, ...result.places.islands }, houses: { ...next.places.houses, ...result.places.houses } } });
    } catch (error) {
      setProblem(failureText(error));
    }
  }, [client, project.id]);
  useEffect(() => void load(), [load]);
  useEffect(() => data.onEvent((event) => event.topic === 'shelf.changed' && event.id === project.id && void load()), [data, project.id, load]);

  const times = useMemo(() => (map ? map.lessons.map((lesson) => Date.parse(lesson.createdAt)).sort((a, b) => a - b) : []), [map]);
  const shownLessons = useMemo(() => (map ? map.lessons.filter((lesson) => until === null || Date.parse(lesson.createdAt) <= until) : []), [map, until]);
  const shownTopics = useMemo(() => {
    if (!map) return [];
    const counts = new Map<string, number>();
    for (const lesson of shownLessons) if (lesson.topicId) counts.set(lesson.topicId, (counts.get(lesson.topicId) ?? 0) + 1);
    return [...map.topics].map((topic) => ({ ...topic, count: counts.get(topic.id) ?? 0 })).sort((a, b) => b.count - a.count);
  }, [map, shownLessons]);

  // How much larger the islands are drawn than they are kept: the largest fills most of the room every island has. From all
  // lessons, not from the day chosen, so that nothing grows while the day is moved.
  const spread = useMemo(() => {
    if (!map) return 1;
    const most = Math.max(0, map.lessons.filter((lesson) => lesson.topicId === null).length, ...map.topics.map((topic) => topic.count));
    return Math.min(3.4, Math.max(1, (ISLAND_ROOM * 0.78) / islandRadius(most)));
  }, [map]);
  // A wide stage is used in its whole width: the islands stand that much farther apart to the sides (the kept places are not
  // touched, and the islands stay round).
  const [stage, setStage] = useState({ width: 0, height: 0 });
  useEffect(() => {
    const element = canvas.current;
    if (!element) return;
    const observer = new ResizeObserver(() => setStage({ width: element.clientWidth, height: element.clientHeight }));
    observer.observe(element);
    return () => observer.disconnect();
  }, []);
  const wide = useMemo(() => {
    const centres = Object.values(map?.places.islands ?? {});
    if (centres.length < 2 || stage.width === 0) return 1;
    const radius = islandRadius(Math.max(0, ...map!.topics.map((topic) => topic.count))) * spread;
    const [w, h] = [centres.map((one) => one.x), centres.map((one) => one.y)].map((list) => Math.max(...list) - Math.min(...list)) as [number, number];
    // At the zoom the height gives, the centres may stand this far apart.
    const zoom = Math.min(2, (stage.height - 116) / (h + radius * 2));
    return Math.min(2.4, Math.max(1, ((stage.width - 320) / zoom - radius * 2) / Math.max(1, w)));
  }, [map, stage, spread]);
  const islandAtPlace = (id: string): Point | undefined => {
    const place = map?.places.islands[id];
    return place && { x: place.x * wide, y: place.y };
  };
  /** Where a lesson is drawn, in map coordinates. */
  const placeOf = (lesson: LessonMapData['lessons'][number]): Point | null => {
    const place = map?.places.houses[lesson.id];
    const centre = map?.places.islands[lesson.topicId ?? SEA];
    return place && centre ? { x: centre.x * wide + (place.x - centre.x) * spread, y: centre.y + (place.y - centre.y) * spread } : (place ?? null);
  };
  const toScreen = (point: Point): Point => ({ x: (canvas.current?.clientWidth ?? 0) / 2 + view.x + point.x * view.zoom, y: (canvas.current?.clientHeight ?? 0) / 2 + view.y + point.y * view.zoom });

  /** All islands in sight (the first time the map is drawn, and with "back to the middle"), clear of the legend. */
  const fit = (data: LessonMapData, fly = false) => {
    const element = canvas.current;
    if (!element || element.clientWidth === 0) return false;
    const counts = new Map<string, number>(data.topics.map((topic) => [topic.id, topic.count]));
    counts.set(SEA, data.lessons.filter((lesson) => lesson.topicId === null).length);
    const islands = Object.entries(data.places.islands).map(([id, centre]) => ({ centre: { x: centre.x * wide, y: centre.y }, radius: islandRadius(counts.get(id) ?? 0) * spread }));
    if (islands.length === 0) return false;
    const [left, right] = [Math.min(...islands.map((one) => one.centre.x - one.radius)), Math.max(...islands.map((one) => one.centre.x + one.radius))];
    const [top, bottom] = [Math.min(...islands.map((one) => one.centre.y - one.radius)), Math.max(...islands.map((one) => one.centre.y + one.radius))];
    const zoom = Math.min(2, Math.max(0.15, Math.min((element.clientWidth - 160) / (right - left), (element.clientHeight - 116) / (bottom - top))));
    const goal = { zoom, x: (-(left + right) / 2) * zoom, y: (-(top + bottom) / 2) * zoom - 8 };
    if (fly) flight.to(view, goal);
    else setView(goal);
    return true;
  };
  useEffect(() => {
    if (map && stage.width > 0 && fitted.current !== wide && Object.keys(map.places.islands).length > 0 && fit(map)) fitted.current = wide;
  });

  const token = useMemo(tokenReader, []);
  const painted = useRef(false);
  useSky(wheelOn, (g, width, height, time) => {
    paintSky(g, width, height, token, view, time);
    if (!map) return;
    const ivory = token('--graph-topic');
    const ink = token('--graph-sky-deep');
    const { zoom } = view;
    const visible = shownTopics.slice(0, SHOWN_ISLANDS);
    const colourOf = new Map<string, string>(visible.map((topic, index) => [topic.id, token(ISLAND_TOKENS[index % ISLAND_TOKENS.length]!)]));
    colourOf.set(SEA, token('--graph-wiki'));
    const names = new Names(g, ink, width);
    const centres = new Map<string, Point>([...colourOf.keys()].flatMap((id) => (islandAtPlace(id) ? [[id, toScreen(islandAtPlace(id)!)] as const] : [])));
    const loose = shownLessons.filter((lesson) => lesson.topicId === null);
    const radiusOf = new Map<string, number>(visible.map((topic) => [topic.id, islandRadius(topic.count) * spread * zoom]));
    radiusOf.set(SEA, islandRadius(loose.length) * spread * zoom);
    // With an island under the pointer, what has nothing to do with it steps back.
    const beside = new Set(over === null ? [] : [over, ...map.bridges.flatMap((bridge) => (bridge.a === over ? [bridge.b] : bridge.b === over ? [bridge.a] : []))]);
    const lit = (id: string) => (over === null || beside.has(id) ? 1 : 0.3);

    // The islands' light, under everything.
    for (const topic of visible) {
      const at = centres.get(topic.id);
      const radius = radiusOf.get(topic.id)!;
      if (!at) continue;
      const colour = colourOf.get(topic.id)!;
      glow(g, colour, at.x, at.y, radius * 1.75, 0.24 * lit(topic.id));
      if (topic.fog) for (let puff = 0; puff < 7; puff++) {
        const turn = (puff / 7) * Math.PI * 2 + time * 0.05;
        glow(g, token('--graph-wiki'), at.x + Math.cos(turn) * radius * 0.95, at.y + Math.sin(turn) * radius * 0.8, radius * 0.62, 0.26 * lit(topic.id));
      }
    }
    // Bridges: thicker with more lessons across, on a log scale so that a strong one does not hide the islands; lights go along.
    map.bridges.forEach((bridge, index) => {
      const a = centres.get(bridge.a);
      const b = centres.get(bridge.b);
      if (!a || !b) return;
      const touches = over !== null && (bridge.a === over || bridge.b === over);
      const alpha = over === null ? 0.5 : touches ? 0.95 : 0.12;
      const wide = Math.min(5, 1 + Math.log2(1 + bridge.strength));
      thread(g, a, b, colourOf.get(bridge.a)!, colourOf.get(bridge.b)!, alpha * 0.3, wide * 2.6);
      thread(g, a, b, colourOf.get(bridge.a)!, colourOf.get(bridge.b)!, alpha, wide * 0.7);
      for (let light = 0; light < Math.min(3, bridge.strength); light++) {
        const part = (time * 0.07 + light / 3 + index * 0.37) % 1;
        const at = along(a, b, part);
        glow(g, ivory, at.x, at.y, 7, alpha * Math.sin(part * Math.PI));
      }
    });
    // Each island: its ground, its ring, the topic in the middle with a line to each lesson.
    const detailed = shownLessons.length <= MANY || zoom >= 1.1;
    const size = 5 * Math.min(1.7, Math.max(0.75, zoom));
    if (detailed) {
      for (const lesson of shownLessons) {
        const key = lesson.topicId ?? SEA;
        const centre = centres.get(key);
        const place = placeOf(lesson);
        if (centre && place && lesson.topicId) thread(g, centre, toScreen(place), colourOf.get(key)!, colourOf.get(key)!, 0.26 * lit(key), 1, 0.08);
      }
    }
    for (const id of [...visible.map((topic) => topic.id), ...(loose.length > 0 || centres.has(SEA) ? [SEA] : [])]) {
      const at = centres.get(id);
      const radius = radiusOf.get(id)!;
      if (!at) continue;
      const colour = colourOf.get(id)!;
      g.fillStyle = see(colour, 0.07 * lit(id));
      g.strokeStyle = see(colour, (over === id ? 0.95 : 0.5) * lit(id));
      g.lineWidth = over === id ? 2 : 1.2;
      g.setLineDash(id === SEA ? [5, 6] : []);
      g.beginPath();
      g.arc(at.x, at.y, radius, 0, Math.PI * 2);
      g.fill();
      g.stroke();
      // A thin second ring with a light going round it.
      if (id !== SEA) {
        g.setLineDash([2, 7]);
        g.strokeStyle = see(colour, 0.35 * lit(id));
        g.lineWidth = 1;
        g.beginPath();
        g.arc(at.x, at.y, radius + 9, 0, Math.PI * 2);
        g.stroke();
        const turn = time * 0.22;
        glow(g, colour, at.x + Math.cos(turn) * (radius + 9), at.y + Math.sin(turn) * (radius + 9), 8, 0.9 * lit(id));
        glow(g, colour, at.x, at.y, size * 6, 0.5 * lit(id));
        g.setLineDash([]);
        g.fillStyle = see(ivory, 0.95 * lit(id));
        g.beginPath();
        g.arc(at.x, at.y, size * 0.8, 0, Math.PI * 2);
        g.fill();
      }
      g.setLineDash([]);
    }
    // Island names first: they always show.
    for (const topic of visible) {
      const at = centres.get(topic.id);
      if (at) names.put(`${topic.name}　${topic.count}`, at.x, at.y - radiusOf.get(topic.id)! - 18, ivory, lit(topic.id), { size: 15, bold: true, middle: true, must: true });
    }
    const sea = centres.get(SEA);
    if (sea) names.put(t('name.lessonMap.bottles'), sea.x, sea.y - radiusOf.get(SEA)! - 12, token('--graph-wiki'), lit(SEA), { size: 13, bold: true, middle: true, must: true });
    if (shownTopics.length > SHOWN_ISLANDS) names.put(t('name.lessonMap.otherSeas', { count: shownTopics.length - SHOWN_ISLANDS }), width / 2, 24, token('--graph-wiki'), 1, { size: 13, middle: true, must: true });
    if (detailed) {
      const picked = new Set(basket);
      const points: Array<{ lesson: LessonMapData['lessons'][number]; at: Point; key: string }> = [];
      for (const lesson of shownLessons) {
        const key = lesson.topicId ?? SEA;
        const place = placeOf(lesson);
        if (!place || !centres.has(key)) continue;
        const at = toScreen(place);
        points.push({ lesson, at, key });
        lamp(g, lesson.trust, at, size, colourOf.get(key)!, lit(key), ivory);
        names.hold(at.x - size, at.y - size, size * 2, size * 2);
        // The fold basket: a ring round each picked one.
        if (picked.has(lesson.id)) {
          g.strokeStyle = token('--vermilion');
          g.lineWidth = 2.5;
          g.beginPath();
          g.arc(at.x, at.y, size + 6, 0, Math.PI * 2);
          g.stroke();
        }
      }
      if (points.length <= NAMED || zoom >= 1.6) for (const { lesson, at, key } of points) names.put([...lesson.claim].slice(0, 16).join('') + ([...lesson.claim].length > 16 ? '…' : ''), at.x + size + 6, at.y + 4, ivory, 0.82 * lit(key), { size: 12 });
      // A fold proposal: each group joined by a dashed line, with a light under it.
      if (proposal && proposal.state === 'ready') {
        proposal.groups.forEach((group, index) => {
          const places = group.originals.map((original) => points.find((one) => one.lesson.id === original.id)?.at).filter((place): place is Point => !!place);
          if (places.length < 2) return;
          const tint = token(ISLAND_TOKENS[(index + 1) % ISLAND_TOKENS.length]!);
          g.setLineDash([6, 5]);
          g.strokeStyle = tint;
          g.lineWidth = 2;
          g.beginPath();
          places.forEach((place, at) => (at === 0 ? g.moveTo(place.x, place.y) : g.lineTo(place.x, place.y)));
          g.stroke();
          g.setLineDash([]);
          for (const place of places) {
            g.lineWidth = 1.5;
            mark(g, 'confirmed', place.x, place.y, size + 8);
            g.stroke();
          }
        });
      }
    }
    if (!painted.current) {
      painted.current = true;
      setPerf((current) => ({ shownMs: Math.round(performance.now() - opened.current), longestTask: current?.longestTask ?? Math.round(longest.current), layoutMs: current?.layoutMs ?? null }));
    }
  });

  /** Which lesson is under the pointer. */
  const houseAt = (clientX: number, clientY: number) => {
    const element = canvas.current;
    if (!element || !map) return null;
    const box = element.getBoundingClientRect();
    let best: { lesson: LessonMapData['lessons'][number]; far: number } | null = null;
    for (const lesson of shownLessons) {
      const place = placeOf(lesson);
      if (!place) continue;
      const at = toScreen(place);
      const far = Math.hypot(at.x - clientX + box.left, at.y - clientY + box.top);
      if (far < PICK && (!best || far < best.far)) best = { lesson, far };
    }
    return best?.lesson ?? null;
  };
  /** Which island is under the pointer. */
  const islandAt = (clientX: number, clientY: number): string | null => {
    const element = canvas.current;
    if (!element || !map) return null;
    const box = element.getBoundingClientRect();
    const shown = [...shownTopics.slice(0, SHOWN_ISLANDS).map((topic) => ({ id: topic.id, count: topic.count })), { id: SEA, count: shownLessons.filter((lesson) => lesson.topicId === null).length }];
    for (const one of shown) {
      const place = islandAtPlace(one.id);
      if (!place) continue;
      const at = toScreen(place);
      if (Math.hypot(at.x - clientX + box.left, at.y - clientY + box.top) < islandRadius(one.count) * spread * view.zoom + 10) return one.id;
    }
    return null;
  };
  /** A press on an island's ground: the view goes there. */
  const goTo = (id: string | null) => {
    const element = canvas.current;
    const place = id === null ? null : islandAtPlace(id);
    if (!element || !place) return;
    const count = id === SEA ? shownLessons.filter((lesson) => lesson.topicId === null).length : (shownTopics.find((topic) => topic.id === id)?.count ?? 1);
    const zoom = Math.min(4, (Math.min(element.clientWidth, element.clientHeight) - 130) / 2 / (islandRadius(count) * spread));
    flight.to(view, { zoom, x: -place.x * zoom, y: -place.y * zoom });
  };

  /** Lessons whose marks are inside the box (stage pixels). */
  const housesIn = (area: { x0: number; y0: number; x1: number; y1: number }) => {
    const [left, right] = [Math.min(area.x0, area.x1), Math.max(area.x0, area.x1)];
    const [top, bottom] = [Math.min(area.y0, area.y1), Math.max(area.y0, area.y1)];
    return shownLessons
      .filter((lesson) => {
        const place = placeOf(lesson);
        if (!place) return false;
        const { x, y } = toScreen(place);
        return x >= left && x <= right && y >= top && y <= bottom;
      })
      .map((lesson) => lesson.id);
  };
  const stagePoint = (event: { clientX: number; clientY: number }) => {
    const rect = canvas.current!.getBoundingClientRect();
    return { x: event.clientX - rect.left, y: event.clientY - rect.top };
  };

  const seed = () => void client.seedTestLessons(project.id, 300).then(() => void load()).catch((error) => setProblem(failureText(error)));

  return (
    <div className="lessonmap" data-testid="lesson-map">
      <div className="board__row">
        {tools?.before}
        {times.length > 1 && (
          <label className="lessonmap__time">
            <span>{t('name.lessonMap.time')}</span>
            <input type="range" data-testid="lesson-map-time" min={times[0]} max={times.at(-1)} value={until ?? times.at(-1)} onChange={(event) => setUntil(Number(event.target.value) >= times.at(-1)! ? null : Number(event.target.value))} />
            <span className="board__small">{new Date(until ?? times.at(-1)!).toLocaleDateString()}</span>
          </label>
        )}
        <button className="button" onClick={() => map && fit(map, true)}>{t('do.lessonMap.centre')}</button>
        <button className="button" data-testid="lesson-map-box" aria-pressed={boxMode} onClick={() => setBoxMode(!boxMode)}>
          {t('do.fold.boxSelect')}
        </button>
        {testTools && (
          <button className="button" data-testid="lesson-map-seed" onClick={seed}>
            {t('do.lessonMap.seed')}
          </button>
        )}
        {tools?.after}
      </div>
      {problem && <p className="board__problem" role="alert">{problem}</p>}
      <div
        className="lessonmap__stage"
        data-box-mode={boxMode}
        tabIndex={-1}
        onKeyDown={(event) => {
          if (event.key === 'Escape' && basket.length > 0) {
            event.stopPropagation();
            onBasket([]);
          }
        }}
      >
        <canvas
          ref={takeCanvas}
          className="lessonmap__canvas"
          data-testid="lesson-map-canvas"
          data-islands={map ? Object.keys(map.places.islands).length : 0}
          data-houses={map ? Object.keys(map.places.houses).length : 0}
          data-zoom={view.zoom}
          data-pan-x={view.x}
          data-pan-y={view.y}
          data-picked={basket.length}
          data-shown={shownLessons.length}
          data-spread={spread}
          data-wide={wide}
          onMouseDown={(event) => {
            // The stage takes the keyboard, so Esc empties the basket.
            (event.currentTarget.parentElement as HTMLElement | null)?.focus({ preventScroll: true });
            if (event.button !== 0) return;
            flight.stop();
            if (event.shiftKey || boxMode) {
              const at = stagePoint(event);
              setLasso({ x0: at.x, y0: at.y, x1: at.x, y1: at.y });
              return;
            }
            drag.current = { x: event.clientX, y: event.clientY, view };
          }}
          onMouseUp={(event) => {
            if (lasso) {
              const area = { ...lasso, ...{ x1: stagePoint(event).x, y1: stagePoint(event).y } };
              setLasso(null);
              const inside = housesIn(area).filter((id) => !basket.includes(id));
              if (inside.length > 0) onBasket([...basket, ...inside]);
              return;
            }
            const moved = drag.current && Math.hypot(event.clientX - drag.current.x, event.clientY - drag.current.y) > 3;
            drag.current = null;
            if (!moved) {
              const house = houseAt(event.clientX, event.clientY);
              if (house && (event.ctrlKey || event.metaKey)) onBasket(basket.includes(house.id) ? basket.filter((id) => id !== house.id) : [...basket, house.id]);
              else if (house) onOpenLesson(house.id);
              else if (!event.ctrlKey && basket.length > 0) onBasket([]);
              else if (!event.ctrlKey) goTo(islandAt(event.clientX, event.clientY));
            }
          }}
          onMouseLeave={() => {
            drag.current = null;
            setLasso(null);
            setHover(null);
            setOver(null);
          }}
          onMouseMove={(event) => {
            if (lasso) {
              const at = stagePoint(event);
              setLasso({ ...lasso, x1: at.x, y1: at.y });
              return;
            }
            if (drag.current) {
              const start = drag.current;
              setView({ ...start.view, x: start.view.x + event.clientX - start.x, y: start.view.y + event.clientY - start.y });
              return;
            }
            const house = houseAt(event.clientX, event.clientY);
            const box = event.currentTarget.getBoundingClientRect();
            setHover(house ? { x: event.clientX - box.left, y: event.clientY - box.top, text: house.claim } : null);
            setOver(house ? (house.topicId ?? SEA) : islandAt(event.clientX, event.clientY));
          }}
        />
        {lasso && (
          <div
            className="lessonmap__box"
            data-testid="lesson-map-boxing"
            style={{ left: Math.min(lasso.x0, lasso.x1), top: Math.min(lasso.y0, lasso.y1), width: Math.abs(lasso.x1 - lasso.x0), height: Math.abs(lasso.y1 - lasso.y0) }}
          />
        )}
        {map && map.lessons.length === 0 && (
          <p className="lessonmap__empty" data-testid="lesson-map-empty">
            {t('say.lessonMap.empty')}
          </p>
        )}
        {/* The basket lies on the map while something is being picked. */}
        {(basket.length > 0 || boxMode) && (
          <div className="lessonmap__basket" data-testid="lesson-map-basket">
            <span data-testid="lesson-map-count">{t('say.fold.mapCount', { count: basket.length })}</span>
            <AskToFold count={basket.length} onAsk={onAsk} testId="lesson-map-ask" />
          </div>
        )}
        {map && map.lessons.length > 0 && (
          <div className="meaning__legend" data-testid="lesson-map-legend">
            {(['confirmed', 'new', 'disputed'] as const).map((trust) => (
              <span key={trust}>
                <Dot trust={trust} token="--ivory" />
                {t(`name.shelf.trust.${trust}`)}
              </span>
            ))}
            {(['island', 'bridge', 'fog'] as const).map((one) => (
              <span key={one}>
                <i className="lessonmap__sign" data-sign={one} aria-hidden="true" />
                {t(`name.lessonMap.sign.${one}`)}
              </span>
            ))}
          </div>
        )}
        {hover && (
          <div className="lessonmap__tip" data-testid="lesson-map-tip" style={{ left: hover.x + 12, top: hover.y + 12 }}>
            {hover.text}
          </div>
        )}
        {testTools && perf && (
          <div className="lessonmap__perf" data-testid="lesson-map-perf" data-shown-ms={perf.shownMs ?? ''} data-longest-task={perf.longestTask}>
            {t('say.lessonMap.perf', { shown: perf.shownMs ?? '…', longest: perf.longestTask, layout: perf.layoutMs ?? 0 })}
          </div>
        )}
      </div>
    </div>
  );
}
