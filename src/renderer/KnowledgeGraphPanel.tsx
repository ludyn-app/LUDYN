import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { Project } from '../shared/api-types.ts';
import type { GraphEdge, GraphEdgeKind, GraphNode, GraphNodeKind, KnowledgeGraph } from '../shared/graph.ts';
import type { ApiClient } from './api.ts';
import type { LiveData } from './data.ts';
import { t, type MessageKey } from './i18n.ts';
import { failureText, HelpNote } from './ui.tsx';
import { ClickWobble } from './ClickWobble.tsx';
import { usePanelColumn } from './PanelColumn.tsx';
import './panels-pages.css';
import './meaning-map.css';
import './fill-window.css';
import { FIRST_VIEW } from '../shared/graph.ts';
import { shareOf } from '../shared/lesson-map-layout.ts';
import { usesText } from './LessonMeaningMap.tsx';
import { useWheel } from './wheel.ts';
import { useFillWindow } from './fill-window.ts';
import { FillButton } from './LessonMaps.tsx';
import { MEANING_SEARCH } from './meaning.ts';

// The knowledge graph (知識圖譜): a 3D force layout drawn with the canvas 2D API (no 3D engine), on a
// near-black sky with an amber nebula; nodes glow brighter when near; edges are curved gradients,
// "close in meaning" dashed. Choosing a node opens a 2D mind map above the 3D view.

const KINDS: GraphNodeKind[] = ['lesson', 'wiki', 'mapnode', 'topic', 'scrap', 'quest', 'code'];
const EDGE_KINDS: GraphEdgeKind[] = ['explicit', 'topic', 'work', ...(MEANING_SEARCH ? (['meaning'] as const) : []), 'code'];
/** Each kind of line by colour and by how it is drawn. */
const EDGE_TOKEN: Record<GraphEdgeKind, string> = { work: '--mint', meaning: '--gold', topic: '--ivory', explicit: '--coral', code: '--graph-code' };
const EDGE_DASH: Record<GraphEdgeKind, number[]> = { work: [], meaning: [4, 4], topic: [], explicit: [8, 3, 2, 3], code: [] };
const LEGEND = (['work', 'meaning', 'topic', 'explicit', 'code'] as const).filter((kind) => EDGE_KINDS.includes(kind));
const CODE_POLL_MS = 500;
// Colours are tokens (src/renderer/tokens.css, derived from LUDYN's palette by
// scripts/derive-colors.mjs): a petrol-to-ink sky, gold stars and nebula, one colour per kind of node.
const TOKEN: Record<GraphNodeKind, string> = { lesson: '--graph-lesson', wiki: '--graph-wiki', mapnode: '--graph-mapnode', topic: '--graph-topic', scrap: '--graph-scrap', quest: '--mint', code: '--graph-code' };
type Colours = Record<GraphNodeKind | `edge-${GraphEdgeKind}` | 'sky' | 'skyDeep' | 'star' | 'label', string> & { ring: Record<'most' | 'half' | 'few' | 'none', string> };
function readColours(): Colours {
  const css = getComputedStyle(document.documentElement);
  const token = (name: string) => css.getPropertyValue(name).trim();
  return { lesson: token(TOKEN.lesson), wiki: token(TOKEN.wiki), mapnode: token(TOKEN.mapnode), topic: token(TOKEN.topic), scrap: token(TOKEN.scrap), quest: token(TOKEN.quest), ring: { most: token('--mint'), half: token('--gold'), few: token('--coral'), none: token('--ivory') }, code: token(TOKEN.code), 'edge-work': token(EDGE_TOKEN.work), 'edge-meaning': token(EDGE_TOKEN.meaning), 'edge-topic': token(EDGE_TOKEN.topic), 'edge-explicit': token(EDGE_TOKEN.explicit), 'edge-code': token(EDGE_TOKEN.code), sky: token('--graph-sky'), skyDeep: token('--graph-sky-deep'), star: token('--graph-star'), label: token('--graph-topic') };
}
/** A token colour (#rrggbb) at an opacity, as #rrggbbaa. */
const see = (colour: string, alpha: number) => colour.slice(0, 7) + Math.round(Math.max(0, Math.min(1, alpha)) * 255).toString(16).padStart(2, '0');
const STARS = 320;
const PITCH_LIMIT = 1.45;
const TURN_PER_PIXEL = 0.008;
/**
 * A press that moves less than this is a click, not a turn: half the radius within which a click
 * picks a node (PICK_RADIUS), so a click that stays on the node it meant cannot turn the view.
 */
const PICK_RADIUS = 14;
const CLICK_MOVE = PICK_RADIUS / 2;
const GROUP_MAX = 12;
const TRAIL_MAX = 6;
const FOCAL = 900;

type Projected = { node: GraphNode; sx: number; sy: number; depth: number; scale: number };

/** Exact name first, then names that start with the words, then names that contain them. */
export function searchNodes(nodes: GraphNode[], query: string): GraphNode[] {
  const q = query.trim().toLowerCase();
  if (!q) return [];
  const rank = (node: GraphNode) => {
    const label = node.label.toLowerCase();
    if (label === q) return 0;
    if (label.startsWith(q)) return 1;
    if (label.includes(q)) return 2;
    if (node.text.toLowerCase().includes(q)) return 3;
    return 9;
  };
  return nodes.map((node) => ({ node, rank: rank(node) })).filter((item) => item.rank < 9).sort((a, b) => a.rank - b.rank || a.node.label.length - b.node.label.length).slice(0, 20).map((item) => item.node);
}

/** The 2D mind map around one node: relations grouped by kind, at most 12 a group, split left and right. */
export function mindMap(graph: KnowledgeGraph, centerId: string) {
  const degree = new Map<string, number>();
  for (const edge of graph.edges) {
    degree.set(edge.from, (degree.get(edge.from) ?? 0) + 1);
    degree.set(edge.to, (degree.get(edge.to) ?? 0) + 1);
  }
  const groups = EDGE_KINDS.map((kind) => {
    const others = graph.edges.filter((edge) => edge.kind === kind && (edge.from === centerId || edge.to === centerId)).map((edge) => (edge.from === centerId ? edge.to : edge.from));
    const unique = [...new Set(others)];
    return {
      kind,
      total: unique.length,
      // "+N": the other relations each one has, besides the one to the center.
      items: unique.slice(0, GROUP_MAX).map((id) => ({ node: graph.nodes.find((node) => node.id === id)!, more: Math.max(0, (degree.get(id) ?? 0) - 1) })).filter((item) => item.node),
    };
  }).filter((group) => group.items.length > 0);
  const left: typeof groups = [];
  const right: typeof groups = [];
  // One kind only: its (at most 12) items are split between the two sides, under one name shown
  // once in the middle, so it does not look like two groups.
  if (groups.length === 1 && groups[0]!.items.length > 1) {
    const only = groups[0]!;
    const half = Math.ceil(only.items.length / 2);
    return { left: [{ ...only, items: only.items.slice(0, half) }], right: [{ ...only, items: only.items.slice(half) }], shared: only };
  }
  let leftCount = 0;
  let rightCount = 0;
  for (const group of groups) {
    if (leftCount <= rightCount) {
      left.push(group);
      leftCount += group.items.length;
    } else {
      right.push(group);
      rightCount += group.items.length;
    }
  }
  return { left, right, shared: null as (typeof groups)[number] | null };
}

export function KnowledgeGraphPanel({ client, data, project, testTools, onOpenLesson, onOpenQuest }: { client: ApiClient; data: LiveData; project: Project; testTools: boolean; onOpenLesson(lessonId: string): void; onOpenQuest?(questId: string): void }) {
  const [fill, setFill] = useFillWindow();
  // A resizable side column (resizable panels, batch 2).
  const panelCol = usePanelColumn({ page: 'shelf', panel: 'graph.detail', side: 'right', name: t('name.panel.graphDetail'), fillMin: 360, gap: 10 });
  const [graph, setGraph] = useState<KnowledgeGraph | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const [shown, setShown] = useState<Set<GraphNodeKind>>(new Set(KINDS.filter((kind) => kind !== 'code')));
  // The code layer (priority 9): nothing is read until it is ticked. Folders opened one by one when there are many files.
  const codeOn = shown.has('code');
  const [openFolders, setOpenFolders] = useState<string[]>([]);
  const [codeLeft, setCodeLeft] = useState<number | null>(null);
  const [query, setQuery] = useState('');
  const [chosen, setChosen] = useState<string | null>(null);
  const [mind, setMind] = useState<string | null>(null);
  const [trail, setTrail] = useState<string[]>([]);
  const [fps, setFps] = useState(0);
  const [wobble, setWobble] = useState(false);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const [wheelOn, setWheelOn] = useState<HTMLCanvasElement | null>(null);
  const takeCanvas = useCallback((element: HTMLCanvasElement | null) => {
    canvasRef.current = element;
    setWheelOn(element);
  }, []);
  useWheel(wheelOn, (event) => (view.current.zoom = Math.max(0.3, Math.min(4, view.current.zoom * (event.deltaY > 0 ? 0.9 : 1.1)))));
  const fitted = useRef(false);
  const view = useRef({ ...FIRST_VIEW, zoom: 1, dragging: false, lastX: 0, lastY: 0, moved: 0 });
  const projected = useRef<Projected[]>([]);

  const load = useCallback((relayout = false) => void client.graph(project.id, relayout, codeOn ? openFolders : null).then(setGraph).catch((error) => setProblem(failureText(error))), [client, project.id, codeOn, openFolders]);
  useEffect(() => {
    if (!codeOn) return;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let gone = false;
    const look = () =>
      void client.codeMap(project.id).then(
        (now) => {
          if (gone) return;
          setCodeLeft(now.state === 'reading' ? now.left : null);
          if (now.state === 'reading') timer = setTimeout(look, CODE_POLL_MS);
        },
        () => !gone && setCodeLeft(null),
      );
    look();
    return () => {
      gone = true;
      clearTimeout(timer);
      setCodeLeft(null);
      void client.stopCodeMap(project.id).catch(() => undefined);
    };
  }, [client, project.id, codeOn]);
  useEffect(() => load(), [load]);
  useEffect(() => data.onEvent((event) => event.topic === 'graph.changed' && event.id === project.id && load()), [data, project.id, load]);

  const visible = useMemo(() => {
    if (!graph) return { nodes: [] as GraphNode[], edges: [] as GraphEdge[] };
    const nodes = graph.nodes.filter((node) => shown.has(node.kind));
    const ids = new Set(nodes.map((node) => node.id));
    return { nodes, edges: graph.edges.filter((edge) => ids.has(edge.from) && ids.has(edge.to)) };
  }, [graph, shown]);

  // The sky: stars and an amber nebula, drawn once per size.
  const colours = useMemo(readColours, []);
  const sky = useRef<{ width: number; height: number; image: HTMLCanvasElement } | null>(null);
  // About 320 stars on a shell around the graph; they turn with the view.
  const stars = useMemo(() => {
    const golden = Math.PI * (3 - Math.sqrt(5));
    return Array.from({ length: STARS }, (_, index) => {
      const y = 1 - (index / (STARS - 1)) * 2;
      const ring = Math.sqrt(1 - y * y);
      const shell = 1400 + ((index * 7919) % 600);
      return { x: Math.cos(index * golden) * ring * shell, y: y * shell, z: Math.sin(index * golden) * ring * shell, size: index % 9 === 0 ? 2 : 1 };
    });
  }, []);
  const skyFor = (width: number, height: number) => {
    if (sky.current && sky.current.width === width && sky.current.height === height) return sky.current.image;
    const image = document.createElement('canvas');
    image.width = width;
    image.height = height;
    const g = image.getContext('2d')!;
    const deep = g.createLinearGradient(0, 0, 0, height);
    deep.addColorStop(0, colours.sky);
    deep.addColorStop(1, colours.skyDeep);
    g.fillStyle = deep;
    g.fillRect(0, 0, width, height);
    for (const [x, y, r, a] of [[0.32, 0.42, 0.45, 0.16], [0.7, 0.62, 0.36, 0.11], [0.55, 0.28, 0.24, 0.08]] as const) {
      const gradient = g.createRadialGradient(width * x, height * y, 0, width * x, height * y, Math.max(width, height) * r);
      gradient.addColorStop(0, see(colours.star, a));
      gradient.addColorStop(0.55, see(colours.star, a / 4));
      gradient.addColorStop(1, see(colours.star, 0));
      g.fillStyle = gradient;
      g.fillRect(0, 0, width, height);
    }
    sky.current = { width, height, image };
    return image;
  };

  // Drawing, every frame while the 3D view is open (FPS is measured here).
  useEffect(() => {
    let frame = 0;
    let frames = 0;
    let since = performance.now();
    const draw = () => {
      frame = requestAnimationFrame(draw);
      const canvas = canvasRef.current;
      if (!canvas) return;
      const width = canvas.clientWidth;
      const height = canvas.clientHeight;
      if (canvas.width !== width || canvas.height !== height) {
        canvas.width = width;
        canvas.height = height;
      }
      const g = canvas.getContext('2d')!;
      g.drawImage(skyFor(width, height), 0, 0);
      // The first time there is something to show, all of it is in sight, clear of the legend.
      if (!fitted.current && visible.nodes.length > 0 && width > 0 && height > 0) {
        fitted.current = true;
        const [fy, gy, fp, gp] = [Math.cos(view.current.yaw), Math.sin(view.current.yaw), Math.cos(view.current.pitch), Math.sin(view.current.pitch)];
        let wide = 1;
        let tall = 1;
        for (const node of visible.nodes) {
          const z1 = node.x * gy + node.z * fy;
          const scale = FOCAL / (FOCAL + node.y * gp + z1 * fp + 500);
          wide = Math.max(wide, Math.abs(node.x * fy - node.z * gy) * scale);
          tall = Math.max(tall, Math.abs(node.y * fp - z1 * gp) * scale);
        }
        view.current.zoom = Math.max(0.3, Math.min(1, (width / 2 - 40) / wide, (height / 2 - 70) / tall));
        canvas.dataset['zoom'] = view.current.zoom.toFixed(2);
      }
      const { yaw, pitch, zoom } = view.current;
      const cy = Math.cos(yaw);
      const sy = Math.sin(yaw);
      const cp = Math.cos(pitch);
      const sp = Math.sin(pitch);
      const turn = (p: { x: number; y: number; z: number }) => {
        const x1 = p.x * cy - p.z * sy;
        const z1 = p.x * sy + p.z * cy;
        return { x: x1, y: p.y * cp - z1 * sp, z: p.y * sp + z1 * cp };
      };
      for (const star of stars) {
        const p = turn(star);
        if (p.z < -FOCAL) continue;
        const scale = FOCAL / (FOCAL + p.z + 500);
        g.fillStyle = see(colours.star, Math.max(0.15, Math.min(0.8, scale)));
        g.fillRect(width / 2 + p.x * scale, height / 2 + p.y * scale, star.size, star.size);
      }
      const points = new Map<string, Projected>();
      for (const node of visible.nodes) {
        const x1 = node.x * cy - node.z * sy;
        const z1 = node.x * sy + node.z * cy;
        const y2 = node.y * cp - z1 * sp;
        const z2 = node.y * sp + z1 * cp;
        const scale = (FOCAL / (FOCAL + z2 + 500)) * zoom;
        points.set(node.id, { node, sx: width / 2 + x1 * scale, sy: height / 2 + y2 * scale, depth: z2, scale });
      }
      const depths = [...points.values()].map((point) => point.depth);
      const near = Math.min(...depths);
      const far = Math.max(...depths);
      const light = (depth: number) => (far === near ? 1 : 1 - ((depth - near) / (far - near)) * 0.75);
      // Edges: curved, a gradient between the two ends' colors; "close in meaning" dashed.
      for (const edge of visible.edges) {
        const a = points.get(edge.from);
        const b = points.get(edge.to);
        if (!a || !b) continue;
        const touchesChosen = chosen !== null && (edge.from === chosen || edge.to === chosen);
        const alpha = touchesChosen ? 1 : 0.35 * Math.min(light(a.depth), light(b.depth));
        g.strokeStyle = see(colours[`edge-${edge.kind}`], alpha);
        g.lineWidth = touchesChosen ? 2.5 : edge.kind === 'code' ? 1.5 : 1;
        g.setLineDash(EDGE_DASH[edge.kind]);
        const mx = (a.sx + b.sx) / 2;
        const my = (a.sy + b.sy) / 2;
        const bend = 0.18;
        // "Used in work" is two lines side by side.
        const length = Math.hypot(b.sx - a.sx, b.sy - a.sy) || 1;
        for (const apart of edge.kind === 'work' ? [-1.6, 1.6] : [0]) {
          const ox = (-(b.sy - a.sy) / length) * apart;
          const oy = ((b.sx - a.sx) / length) * apart;
          g.beginPath();
          g.moveTo(a.sx + ox, a.sy + oy);
          g.quadraticCurveTo(mx - (b.sy - a.sy) * bend + ox, my + (b.sx - a.sx) * bend + oy, b.sx + ox, b.sy + oy);
          g.stroke();
        }
      }
      g.setLineDash([]);
      // Nodes, far ones first; each glows, the near ones brighter.
      const beside = new Set(chosen === null ? [] : [chosen, ...visible.edges.flatMap((edge) => (edge.from === chosen ? [edge.to] : edge.to === chosen ? [edge.from] : []))]);
      const order = [...points.values()].sort((a, b) => b.depth - a.depth);
      const labels: Array<{ x: number; y: number; text: string; alpha: number; first: boolean }> = [];
      for (const point of order) {
        const colour = colours[point.node.kind];
        // The chosen one and what it is joined to are as bright as can be.
        const bright = beside.has(point.node.id) ? 1 : light(point.depth);
        const size = (point.node.kind === 'topic' ? 7 : 4.5) * point.scale * 1.4;
        const glow = g.createRadialGradient(point.sx, point.sy, 0, point.sx, point.sy, size * 4);
        glow.addColorStop(0, see(colour, 0.55 * bright));
        glow.addColorStop(1, see(colour, 0));
        // Glows add up where nodes crowd together (additive blending).
        g.globalCompositeOperation = 'lighter';
        g.fillStyle = glow;
        g.beginPath();
        g.arc(point.sx, point.sy, size * 4, 0, Math.PI * 2);
        g.fill();
        g.globalCompositeOperation = 'source-over';
        g.fillStyle = see(colour, 0.35 + 0.65 * bright);
        g.beginPath();
        // A quest is a diamond, a program file a square.
        if (point.node.kind === 'quest') {
          const r = size * 1.4;
          g.moveTo(point.sx, point.sy - r);
          g.lineTo(point.sx + r, point.sy);
          g.lineTo(point.sx, point.sy + r);
          g.lineTo(point.sx - r, point.sy);
          g.closePath();
        } else if (point.node.kind === 'code') {
          const r = point.node.folder ? size * 1.5 : size;
          g.rect(point.sx - r, point.sy - r, r * 2, r * 2);
        } else g.arc(point.sx, point.sy, size, 0, Math.PI * 2);
        g.fill();
        // The ring: the share of the quests it was used in that were accepted, its length as it is (priority 10).
        const share = shareOf(point.node.uses);
        if (share && point.node.uses) {
          const radius = size + 3;
          g.lineWidth = 2;
          g.strokeStyle = see(colours.ring.none, 0.3 * bright);
          g.beginPath();
          g.arc(point.sx, point.sy, radius, 0, Math.PI * 2);
          g.stroke();
          if (point.node.uses.accepted > 0) {
            g.strokeStyle = see(colours.ring[share], 0.35 + 0.65 * bright);
            g.beginPath();
            g.arc(point.sx, point.sy, radius, -Math.PI / 2, -Math.PI / 2 + (Math.PI * 2 * point.node.uses.accepted) / point.node.uses.used);
            g.stroke();
          }
        }
        if (point.node.id === chosen) {
          g.strokeStyle = colours.label;
          g.lineWidth = 2;
          g.beginPath();
          g.arc(point.sx, point.sy, size + 7, 0, Math.PI * 2);
          g.stroke();
        }
        if (point.node.kind === 'topic' || point.node.kind === 'quest' || point.node.id === chosen || (bright > 0.8 && visible.nodes.length <= 120)) labels.push({ x: point.sx + size + 4, y: point.sy + 4, text: point.node.label.slice(0, 24), alpha: 0.5 + 0.5 * bright, first: point.node.id === chosen || point.node.kind === 'topic' });
      }
      // Labels keep out of each other's way: the chosen node and topics first, then the nearest.
      g.font = '12px system-ui, sans-serif';
      const placed: Array<{ x: number; y: number; w: number; h: number }> = [];
      const wanted = [...labels].reverse().sort((a, b) => Number(b.first) - Number(a.first));
      for (const label of wanted) {
        const w = g.measureText(label.text).width;
        const box = { x: label.x, y: label.y - 11, w, h: 14 };
        if (placed.some((other) => box.x < other.x + other.w + 4 && other.x < box.x + box.w + 4 && box.y < other.y + other.h && other.y < box.y + box.h)) continue;
        placed.push(box);
        g.fillStyle = see(colours.label, label.alpha);
        g.fillText(label.text, label.x, label.y);
      }
      projected.current = order;
      frames++;
      const now = performance.now();
      if (now - since >= 1000) {
        setFps(Math.round((frames * 1000) / (now - since)));
        frames = 0;
        since = now;
      }
    };
    frame = requestAnimationFrame(draw);
    return () => cancelAnimationFrame(frame);
  }, [visible, chosen, stars]);

  const pick = (event: React.MouseEvent<HTMLCanvasElement>) => {
    const box = event.currentTarget.getBoundingClientRect();
    const x = event.clientX - box.left;
    const y = event.clientY - box.top;
    let best: Projected | null = null;
    let bestDistance = PICK_RADIUS;
    for (const point of projected.current) {
      const distance = Math.hypot(point.sx - x, point.sy - y);
      if (distance < bestDistance) {
        best = point;
        bestDistance = distance;
      }
    }
    return best?.node ?? null;
  };

  const open = (nodeId: string) => {
    // A folder of files shown as one: opened into its files.
    const folder = graph?.nodes.find((node) => node.id === nodeId)?.folder;
    if (folder) return setOpenFolders((before) => [...before, folder.path]);
    setChosen(nodeId);
    setMind(nodeId);
    setTrail((before) => [...before.filter((id) => id !== nodeId), nodeId].slice(-TRAIL_MAX));
  };

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== 'Escape' || event.isComposing || event.defaultPrevented || document.querySelector('[role="dialog"]')) return;
      // The mind map first, as before; then the search, the detail, and last the window back to its size.
      if (mind) setMind(null);
      else if (query !== '') setQuery('');
      else if (chosen !== null) setChosen(null);
      else if (fill) setFill(false);
      else return;
      event.preventDefault();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [mind, query, chosen, fill, setFill]);

  if (!graph) return <section className="graph" data-testid="graph">{problem && <p className="board__problem">{problem}</p>}</section>;
  const nodeOf = (id: string) => graph.nodes.find((node) => node.id === id);
  const chosenNode = chosen ? nodeOf(chosen) : undefined;
  const relations = chosen ? graph.edges.filter((edge) => edge.from === chosen || edge.to === chosen) : [];
  const results = searchNodes(visible.nodes, query);
  const map = mind ? mindMap({ ...graph, nodes: visible.nodes, edges: visible.edges }, mind) : null;

  return (
    <section className="graph" data-testid="graph" data-nodes={visible.nodes.length} data-edges={visible.edges.length}>
      <div className="board__row">
        <input className="input board__grow" type="search" data-testid="graph-search" placeholder={t('do.graph.search')} value={query} onChange={(event) => setQuery(event.target.value)} />
        {KINDS.map((kind) => (
          <label key={kind} className="graph__filter">
            <input type="checkbox" data-testid="graph-filter" data-kind={kind} checked={shown.has(kind)} onChange={() => setShown((before) => { const next = new Set(before); if (next.has(kind)) next.delete(kind); else next.add(kind); return next; })} />
            <span className="graph__swatch" style={{ background: `var(${TOKEN[kind]})` }} /> {t(`name.graph.kind.${kind}` as MessageKey)}
          </label>
        ))}
        <button className="button button--quiet" data-testid="graph-relayout" onClick={() => load(true)}>{t('do.graph.relayout')}</button>
        {testTools && <button className="button button--quiet" data-testid="graph-test-nodes" onClick={() => void client.seedTestLessons(project.id, 300).then(() => load()).catch((error) => setProblem(failureText(error)))}>{t('do.graph.testNodes')}</button>}
        {testTools && <button className="button button--quiet" data-testid="graph-wobble" onClick={() => setWobble(true)}>{t('do.wobble')}</button>}
        <FillButton on={fill} set={setFill} />
        {wobble && <ClickWobble onClose={() => setWobble(false)} />}
      </div>
      <HelpNote testId="graph-help">
        {t('say.graph.about')}
        {MEANING_SEARCH && ` ${graph.meaningReady ? t('say.graph.meaningOn', { min: graph.meaningMin, top: graph.meaningTop }) : t('say.graph.meaningOff')}`}
      </HelpNote>
      {MEANING_SEARCH && !graph.meaningReady && <p className="board__small" data-testid="graph-meaning-off">{t('say.graph.meaningOffShort')}</p>}
      {results.length > 0 && (
        <div className="graph__results" data-testid="graph-results">
          {results.map((node) => (
            <button key={node.id} className="button button--quiet" data-testid="graph-result" onClick={() => { open(node.id); setQuery(''); }}>{node.label}</button>
          ))}
        </div>
      )}
      <div className="graph__stage" ref={panelCol.ref} style={panelCol.style} data-panelcol="" data-stacked={panelCol.stacked}>
        {chosenNode && panelCol.splitter}
        <div className="graph__canvasWrap">
          <canvas
            ref={takeCanvas}
            className="graph__canvas"
            data-testid="graph-canvas"
            onMouseDown={(event) => Object.assign(view.current, { dragging: true, lastX: event.clientX, lastY: event.clientY, moved: 0 })}
            onMouseMove={(event) => {
              const v = view.current;
              if (!v.dragging) return;
              v.yaw += (event.clientX - v.lastX) * TURN_PER_PIXEL;
              v.pitch = Math.max(-PITCH_LIMIT, Math.min(PITCH_LIMIT, v.pitch + (event.clientY - v.lastY) * TURN_PER_PIXEL));
              v.moved += Math.abs(event.clientX - v.lastX) + Math.abs(event.clientY - v.lastY);
              v.lastX = event.clientX;
              v.lastY = event.clientY;
            }}
            onMouseUp={(event) => {
              const v = view.current;
              v.dragging = false;
              if (v.moved < CLICK_MOVE) {
                const node = pick(event);
                if (node) open(node.id);
              }
            }}
            onMouseLeave={() => (view.current.dragging = false)}
          />
          {codeOn && codeLeft !== null && codeLeft > 0 && (
            <p className="meaning__waiting" role="status" data-testid="graph-code-reading">
              {t('say.graph.codeReading', { n: codeLeft })}
            </p>
          )}
          <div className="meaning__legend" data-testid="graph-legend">
            {LEGEND.filter((kind) => kind !== 'code' || codeOn).map((kind) => (
              <span key={kind}>
                <svg width="24" height="8" aria-hidden="true" style={{ stroke: `var(${EDGE_TOKEN[kind]})` }} strokeWidth="2" strokeDasharray={EDGE_DASH[kind].join(' ')}>
                  {kind === 'work' ? <path d="M0 2.5H24M0 5.5H24" strokeWidth="1.2" /> : <path d="M0 4H24" />}
                </svg>
                {t(`name.graph.edge.${kind}` as MessageKey)}
              </span>
            ))}
            <span data-testid="graph-ring-legend">
              <svg width="24" height="12" aria-hidden="true" fill="none" strokeWidth="2">
                <circle cx="12" cy="6" r="5" style={{ stroke: 'var(--edge)' }} />
                <path d="M12 1a5 5 0 1 1-5 5" style={{ stroke: 'var(--mint)' }} />
              </svg>
              {t('name.uses.ring')}
            </span>
          </div>
          {testTools && <div className="graph__perf" data-testid="graph-perf" data-fps={fps}>{t('say.graph.perf', { fps, nodes: visible.nodes.length })}</div>}
          {map && mind && (
            <div className="graph__mind" data-testid="graph-mind" data-center={mind}>
              <div className="graph__trail" data-testid="graph-trail">
                {trail.map((id) => (
                  <button key={id} className="button button--quiet" data-testid="graph-trail-item" aria-current={id === mind} onClick={() => open(id)}>{nodeOf(id)?.label ?? id}</button>
                ))}
                <button className="button" data-testid="graph-back-3d" onClick={() => setMind(null)}>{t('do.graph.back3d')}</button>
              </div>
              <div className="graph__mindBody">
                {[map.left, map.right].map((side, at) => (
                  <div key={at} className={`graph__side graph__side--${at === 0 ? 'left' : 'right'}`} data-testid={`graph-side-${at === 0 ? 'left' : 'right'}`}>
                    {side.map((group) => (
                      <div key={group.kind} className="graph__group" data-testid="graph-group" data-kind={group.kind} data-total={group.total} data-shared={map.shared !== null}>
                        {!map.shared && <h5>{t(`name.graph.edge.${group.kind}` as MessageKey)} <span className="board__small">{t('say.graph.groupShown', { shown: group.items.length, total: group.total })}</span></h5>}
                        {group.items.map((item) => (
                          <button key={item.node.id} className="graph__mindNode" data-testid="graph-mind-node" data-id={item.node.id} data-more={item.more} onClick={() => open(item.node.id)}>
                            <span className="graph__swatch" style={{ background: `var(${TOKEN[item.node.kind]})` }} />
                            {item.node.label}
                            {item.more > 0 && <span className="graph__more">+{item.more}</span>}
                          </button>
                        ))}
                      </div>
                    ))}
                  </div>
                ))}
                <div className="graph__middle">
                  {map.shared && (
                    <h5 className="graph__sharedName" data-testid="graph-shared-group">
                      {t(`name.graph.edge.${map.shared.kind}` as MessageKey)} <span className="board__small">{t('say.graph.groupShown', { shown: map.shared.items.length, total: map.shared.total })}</span>
                    </h5>
                  )}
                  <div className="graph__center" data-testid="graph-mind-center">
                    <span className="graph__swatch" style={{ background: `var(${TOKEN[nodeOf(mind)?.kind ?? 'lesson']})` }} />
                    {nodeOf(mind)?.label}
                  </div>
                </div>
              </div>
            </div>
          )}
        </div>
        {chosenNode && (
          <aside className="graph__detail" data-testid="graph-detail">
            <h4>{chosenNode.kind === 'code' ? chosenNode.id.slice('code:'.length) : chosenNode.label}</h4>
            <p className="board__small">{t(`name.graph.kind.${chosenNode.kind}` as MessageKey)}</p>
            {chosenNode.text && <p className="wiki__text graph__text">{chosenNode.text}</p>}
            {chosenNode.kind === 'lesson' && <p className="board__small" data-testid="lesson-uses">{usesText(chosenNode.uses)}</p>}
            {chosenNode.kind === 'lesson' && (
              <button type="button" className="button" data-testid="graph-open-lesson" onClick={() => onOpenLesson(chosenNode.id.slice('lesson:'.length))}>
                {t('do.meaning.open')}
              </button>
            )}
            {chosenNode.kind === 'quest' && onOpenQuest && (
              <button type="button" className="button" data-testid="graph-open-quest" onClick={() => onOpenQuest(chosenNode.id.slice('quest:'.length))}>
                {t('do.graph.openQuest')}
              </button>
            )}
            {chosenNode.code && (
              <>
                <h5>{t('name.graph.functions', { n: chosenNode.code.functions.length })}</h5>
                <ul className="graph__code" data-testid="graph-functions">
                  {chosenNode.code.functions.map((name) => (
                    <li key={name}>
                      <code>{name}</code>
                    </li>
                  ))}
                </ul>
                <h5>{t('name.graph.calls', { n: chosenNode.code.calls.length })}</h5>
                <ul className="graph__code" data-testid="graph-calls">
                  {chosenNode.code.calls.map((call) => {
                    // The file's own mark, or the folder it is in.
                    const to = nodeOf(`code:${call.path}`) ?? graph.nodes.find((node) => node.folder && node.folder.path === call.path.slice(0, Math.max(0, call.path.lastIndexOf('/'))));
                    return (
                      <li key={`${call.path} ${call.name}`}>
                        <button type="button" className="button button--quiet" title={call.path} data-testid="graph-call" disabled={!to} onClick={() => to && open(to.id)}>
                          <code>{call.name}</code>
                        </button>
                      </li>
                    );
                  })}
                </ul>
              </>
            )}
            <h5>{t('name.graph.relations', { count: relations.length })}</h5>
            <ul className="graph__relations">
              {relations.map((edge, index) => {
                const other = nodeOf(edge.from === chosen ? edge.to : edge.from);
                return other ? (
                  <li key={index} className="graph__relation">
                    {/* The name may be cut short; the whole of it is in the title (mouse) and the accessible name (keyboard, screen readers). */}
                    <button className="button button--quiet graph__relationName" data-testid="graph-relation" title={other.label} aria-label={t('name.withNote', { main: other.label, note: t(`name.graph.edge.${edge.kind}` as MessageKey) })} onClick={() => open(other.id)}>{other.label}</button>
                    <span className="graph__relationKind board__small">{t(`name.graph.edge.${edge.kind}` as MessageKey)}{edge.score !== undefined ? ` ${edge.score}` : ''}</span>
                  </li>
                ) : null;
              })}
            </ul>
          </aside>
        )}
      </div>
    </section>
  );
}
