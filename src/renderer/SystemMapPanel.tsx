import {
  applyNodeChanges,
  Background,
  BaseEdge,
  Controls,
  EdgeLabelRenderer,
  Handle,
  MarkerType,
  MiniMap,
  Position,
  ReactFlow,
  type Connection,
  type Edge,
  type EdgeProps,
  type Node,
  type NodeChange,
  type NodeProps,
  type ReactFlowInstance,
} from '@xyflow/react';
import '@xyflow/react/dist/style.css';
import { lazy, Suspense, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import type { Project } from '../shared/api-types.ts';
import { NODE_HEIGHT, nodeWidth } from '../shared/system-map-geometry.ts';
import type { MapNodeTalk, SystemMap, SystemMapChange, SystemMapEdge, SystemMapNode, SystemMapSummary, SystemMapTerm } from '../shared/system-map.ts';
import { layers } from '../shared/system-map-layout.ts';
import { gapCount, mapGaps, withNeighbours } from '../shared/system-map-check.ts';
import { findLoops, type Loop } from '../shared/system-map-loops.ts';
import type { ApiClient } from './api.ts';
import type { LiveData } from './data.ts';
import { t, type MessageKey } from './i18n.ts';
import { askFirst } from './Ask.tsx';
import { MoreMenu } from './MoreMenu.tsx';
import { Sticker, type StickerShape } from './stickers.tsx';
import { failureText } from './ui.tsx';
import { PasteNote } from './art/ArtBoard.tsx';
import { bringToWall, NapkinCardSide, NapkinCardView, NewWhiteboard, RefCardSide, RefCardView, refsOn, RefsTab, useWallDrops, WallContext, WhiteboardList, type Template, type WallLanding } from './whiteboard.tsx';
import { arrangeLevel, type ElkLike } from '../shared/system-map-elk.ts';
import type { NapkinSummary } from '../shared/napkin.ts';
import type { BenchBoard } from '../shared/bench.ts';
import './panels-pages.css';

// System maps on the Shelf (結構圖): sticky notes and texts, flow and influence edges, feedback loops drawn over the top
// with their badge, groups that fold into one node, names only when far, boards under nodes with a breadcrumb, undo and
// redo, and filling the window. Dragging a node pins it; "Auto-arrange" moves only nodes that are not pinned (dagre).
// What connects to what may be changed by members; groups, boards and positions are the person's.

// The drawing package comes with the napkin, loaded when one is opened (as on the Bench and the Shelf).
const NapkinPage = lazy(() => import('./NapkinPage.tsx').then((module) => ({ default: module.NapkinPage })));

/** Under this zoom only names are drawn (no notes, chips, edge words): the map read from afar. */
export const FAR_ZOOM = 0.6;
/** Padding of a group's frame around its nodes, and the height of its title bar. */
const FRAME_PAD = 22;
const FRAME_TITLE = 28;
/** A dragged node snaps to this grid, so nodes line up (batch 2). */
export const SNAP = 20;
/** The small map in the corner: small, as the canvas beside the side column can be narrow. */
const MINI_SIZE = { width: 180, height: 120 };
/** A card's drawn size (.wallcard: 140 px wide, about 170 tall with its picture). */
const CARD_BOX = { width: 152, height: 176 };
/** Fitting the map leaves this much free below it, so the small map does not cover a node. */
const FIT_PADDING = { top: '48px', left: '48px', right: '48px', bottom: '130px' } as const;
/** elkjs, loaded the first time a map is arranged (the bundled build, no worker). */
let elkLoading: Promise<ElkLike> | null = null;
const elk = (): Promise<ElkLike> => (elkLoading ??= import('elkjs/lib/elk.bundled.js').then((module) => new (module.default as unknown as new () => ElkLike)()));
/** A node's shapes (batch 2): a box for a step, a rounded pill for a start or an end, a diamond for a choice. */
const SHAPES = ['box', 'round', 'diamond', 'card'] as const;
/** The icon card's pictures (batch 2 rest): LUDYN's own sticker shapes, the core's list (MAP_ICONS). */
const ICONS: StickerShape[] = ['toolbox', 'book', 'signpost', 'tag', 'console', 'playWindow', 'badge', 'flow', 'skill', 'clipboard', 'tray', 'planSheet', 'artFrame', 'ideaScrap', 'shopBag', 'moreDots', 'gear'];
/** A column with more ungrouped nodes than this gets the offer to frame and fold it (batch 2 rest 1). */
export const CROWDED_COLUMN = 12;
/** The templates a new map can start from (batch 2 rest 3): nodes by word key, the flow between them, one change. */
const TEMPLATES: Record<Exclude<Template, 'blank'>, { nodes: Array<{ ref: string; word: string; shape?: string }>; edges: Array<{ from: string; to: string; word?: string; kind?: string; sign?: string }> }> = {
  loop: {
    nodes: [{ ref: 'act', word: 'name.sysmap.tpl.act' }, { ref: 'gain', word: 'name.sysmap.tpl.gain' }, { ref: 'grow', word: 'name.sysmap.tpl.grow' }],
    edges: [{ from: 'act', to: 'gain' }, { from: 'gain', to: 'grow' }, { from: 'grow', to: 'act', word: 'name.sysmap.tpl.again' }],
  },
  level: {
    nodes: [{ ref: 'enter', word: 'name.sysmap.tpl.enter' }, { ref: 'challenge', word: 'name.sysmap.tpl.challenge' }, { ref: 'pass', word: 'name.sysmap.tpl.pass', shape: 'diamond' }, { ref: 'win', word: 'name.sysmap.tpl.win' }, { ref: 'lose', word: 'name.sysmap.tpl.lose' }],
    edges: [{ from: 'enter', to: 'challenge' }, { from: 'challenge', to: 'pass' }, { from: 'pass', to: 'win' }, { from: 'pass', to: 'lose' }],
  },
  // A plain example in place of an economy's kinds of node.
  coins: {
    nodes: [{ ref: 'fight', word: 'name.sysmap.tpl.fight' }, { ref: 'coins', word: 'name.sysmap.tpl.coins' }, { ref: 'buy', word: 'name.sysmap.tpl.buy' }],
    edges: [{ from: 'fight', to: 'coins' }, { from: 'coins', to: 'buy' }, { from: 'buy', to: 'fight', kind: 'influence', sign: '+' }],
  },
};

/** A template as one change: its nodes already arranged (so one Ctrl+Z takes the whole of it away). */
export async function templateOps(template: Template): Promise<Array<Record<string, unknown>>> {
  if (template === 'blank') return [];
  const plan = TEMPLATES[template];
  const words = plan.nodes.map((node) => ({ ...node, label: t(node.word as MessageKey) }));
  const places = await arrangeLevel(await elk(), words.map((node) => ({ id: node.ref, label: node.label })), plan.edges.map((edge, index) => ({ id: `e${index}`, source: edge.from, target: edge.to })));
  return [
    ...words.map((node) => ({ op: 'add_node', ref: node.ref, label: node.label, ...(node.shape ? { shape: node.shape } : {}), x: places[node.ref]!.x, y: places[node.ref]!.y })),
    ...plan.edges.map((edge) => ({ op: 'add_edge', from: edge.from, to: edge.to, ...(edge.word ? { label: t(edge.word as MessageKey) } : {}), ...(edge.kind ? { kind: edge.kind, sign: edge.sign } : {}) })),
  ];
}

/** The right-click menu: where it opened, and on what. */
type MenuAt = { x: number; y: number } & ({ on: 'node'; id: string } | { on: 'edge'; id: string } | { on: 'pane'; flowAt: { x: number; y: number } });

// React Flow wants node data to be an open record.
type MapNodeData = SystemMapNode & Record<string, unknown> & { onEnter?: (mapId: string) => void; onAdopt?: (nodeId: string) => void; onDrop?: (nodeId: string) => void };
type FrameData = { groupId: string; label: string; collapsed: boolean; count: number; onToggle(groupId: string, collapsed: boolean): void } & Record<string, unknown>;

function MapNodeView({ data }: NodeProps<Node<MapNodeData>>) {
  if (data.shape === 'card') {
    // The icon card (batch 2 rest 5): a big icon over the name; the note is on the hover card.
    return (
      <div className={`sysmap__node sysmap__node--card${data.glow ? ' sysmap__node--glow' : ''}`} data-testid="map-node" data-id={data.id} data-kind="node" data-shape="card" data-icon={data.icon ?? ''} data-pinned={data.pinned} data-glow={data.glow}>
        <Handle type="target" position={Position.Left} />
        <span className="sysmap__cardIcon sysmap__detail" role="img" aria-label={data.icon ? t(`name.sysmap.icon.${data.icon}` as MessageKey) : undefined}>
          {data.icon && <Sticker shape={data.icon as StickerShape} w={44} h={36} fill="var(--ivory)" />}
        </span>
        <span className="sysmap__label">{data.label}</span>
        <Handle type="source" position={Position.Right} />
      </div>
    );
  }
  return (
    <div className={`sysmap__node sysmap__node--${data.shape ?? 'box'}${data.glow ? ' sysmap__node--glow' : ''}${data.pathMissing ? ' sysmap__node--missing' : ''}`} data-testid="map-node" data-id={data.id} data-kind="node" data-shape={data.shape ?? 'box'} data-pinned={data.pinned} data-glow={data.glow}>
      <Handle type="target" position={Position.Left} />
      <span className="sysmap__label">{data.label}</span>
      {data.tag && <span className="board__chip sysmap__detail">{data.tag}</span>}
      {data.note && <span className="sysmap__note sysmap__detail">{data.note}</span>}
      {data.pinned && (
        <svg className="sysmap__pin sysmap__detail" data-testid="map-node-pin" viewBox="0 0 12 12" width="12" height="12" role="img" aria-label={t('name.sysmap.pinned')}>
          <circle cx="6" cy="4" r="3" />
          <line x1="6" y1="7" x2="6" y2="12" />
        </svg>
      )}
      {data.pathMissing && <span className="board__chip board__chip--alert sysmap__detail" data-testid="map-node-missing">{t('name.sysmap.pathMissing')}</span>}
      {data.scrap && (
        <span className={`board__chip sysmap__detail sysmap__scrap${data.scrap.gone ? ' board__chip--alert' : ''}`} data-testid="map-node-scrap" data-gone={data.scrap.gone}>
          {data.scrap.gone ? t('say.wb.scrapGone') : t('say.wb.scrapLink', { name: data.scrap.title })}
        </span>
      )}
      {data.childMapId && (
        <button
          className="sysmap__enter nodrag"
          data-testid="map-node-enter"
          title={t('do.sysmap.enterBoard')}
          aria-label={t('do.sysmap.enterBoard')}
          onClick={(event) => {
            event.stopPropagation();
            data.onEnter?.(data.childMapId!);
          }}
        >
          ▦
        </button>
      )}
      <Handle type="source" position={Position.Right} />
    </div>
  );
}

function StickyView({ data }: NodeProps<Node<MapNodeData>>) {
  return (
    <div className={`sysmap__sticky${data.suggested ? ' sysmap__sticky--suggested' : ''}${data.glow ? ' sysmap__node--glow' : ''}`} data-testid="map-node" data-id={data.id} data-kind="sticky" data-suggested={data.suggested}>
      <Handle type="target" position={Position.Left} />
      {data.suggested && <span className="sysmap__suggestedBy" data-testid="map-sticky-by">{t('say.sysmap.suggestedBy', { name: data.byName || t('name.design.member') })}</span>}
      <span className="sysmap__label">{data.label}</span>
      {data.note && <span className="sysmap__note sysmap__detail">{data.note}</span>}
      {data.suggested && (
        <span className="board__row sysmap__suggestedActions nodrag">
          <button className="button" data-testid="map-sticky-adopt" onClick={(event) => { event.stopPropagation(); data.onAdopt?.(data.id); }}>{t('do.napkin.adopt')}</button>
          <button className="button button--quiet" data-testid="map-sticky-drop" onClick={(event) => { event.stopPropagation(); data.onDrop?.(data.id); }}>{t('do.napkin.dropNote')}</button>
        </span>
      )}
      <Handle type="source" position={Position.Right} />
    </div>
  );
}

function TextView({ data }: NodeProps<Node<MapNodeData>>) {
  return (
    <div className="sysmap__text" data-testid="map-node" data-id={data.id} data-kind="text">
      <Handle type="target" position={Position.Left} />
      <span className="sysmap__label">{data.label}</span>
      <Handle type="source" position={Position.Right} />
    </div>
  );
}

/** A group: its frame while open (behind its nodes), or the one node it folds into. */
function FrameView({ data }: NodeProps<Node<FrameData>>) {
  return (
    <div className={`sysmap__frame${data.collapsed ? ' sysmap__frame--folded' : ''}`} data-testid="map-group" data-group={data.groupId} data-collapsed={data.collapsed}>
      {data.collapsed && <Handle type="target" position={Position.Left} />}
      <div className="sysmap__frameTitle">
        <button className="sysmap__fold nodrag" data-testid="map-group-toggle" aria-expanded={!data.collapsed} title={data.collapsed ? t('do.sysmap.unfold') : t('do.sysmap.fold')} onClick={(event) => { event.stopPropagation(); data.onToggle(data.groupId, !data.collapsed); }}>
          {data.collapsed ? '▸' : '▾'}
        </button>
        <span className="sysmap__label">{data.label}</span>
        {data.collapsed && <small>{t('say.sysmap.folded', { count: data.count })}</small>}
      </div>
      {data.collapsed && <Handle type="source" position={Position.Right} />}
    </div>
  );
}

/** An edge that points back in a loop: an arc over the top of both ends, with the loop's badge on it. */
function LoopArc({ id, sourceX, sourceY, targetX, targetY, markerEnd, style, label, data }: EdgeProps<Edge<{ badge?: Loop['kind'] | null; sign?: string }>>) {
  const top = Math.min(sourceY, targetY) - 80;
  const path = `M ${sourceX} ${sourceY} C ${sourceX + 60} ${top}, ${targetX - 60} ${top}, ${targetX} ${targetY}`;
  const midX = (sourceX + targetX) / 2;
  const midY = top + 20;
  return (
    <>
      <BaseEdge id={id} path={path} markerEnd={markerEnd} style={style} />
      <EdgeLabelRenderer>
        <div className="sysmap__arcLabel nodrag nopan" style={{ transform: `translate(-50%, -50%) translate(${midX}px, ${midY}px)` }}>
          {data?.badge && (
            <span className="sysmap__badge" data-testid="map-loop-badge" data-kind={data.badge}>
              {t(`name.sysmap.loop.${data.badge}` as MessageKey)}
            </span>
          )}
          {data?.sign && <span className="sysmap__sign">{data.sign === '-' ? '−' : '+'}</span>}
          {label && <span className="sysmap__arcWords sysmap__detail">{label}</span>}
        </div>
      </EdgeLabelRenderer>
    </>
  );
}

type BentData = { bend: number; chosen: boolean; onBend(edgeId: string, bend: number): Promise<unknown>; toFlow(x: number, y: number): { x: number; y: number } };

/** A bend as saved: whole pixels, at most 400 either way (the core's limit). */
const clampBend = (bend: number) => Math.max(-400, Math.min(400, Math.round(bend)));

/** Where an edge bent by `bend` passes at its middle: that far from the straight line's middle, to the line's left. */
export function bentMiddle(sourceX: number, sourceY: number, targetX: number, targetY: number, bend: number): { x: number; y: number; nx: number; ny: number } {
  const dx = targetX - sourceX;
  const dy = targetY - sourceY;
  const length = Math.hypot(dx, dy) || 1;
  const nx = dy / length;
  const ny = -dx / length;
  return { x: (sourceX + targetX) / 2 + nx * bend, y: (sourceY + targetY) / 2 + ny * bend, nx, ny };
}

/**
 * An ordinary edge, straight or bent (batch 2). Chosen, a handle on its middle bends it: dragged, the edge follows, and
 * where it is let go is saved. The curve passes through that middle point (a quadratic with its control at twice the bend).
 */
function BentEdge({ id, sourceX, sourceY, targetX, targetY, markerEnd, style, label, data }: EdgeProps<Edge<BentData>>) {
  const [live, setLive] = useState<number | null>(null);
  const bend = live ?? data?.bend ?? 0;
  const middle = bentMiddle(sourceX, sourceY, targetX, targetY, bend);
  const control = bentMiddle(sourceX, sourceY, targetX, targetY, bend * 2);
  const path = `M ${sourceX} ${sourceY} Q ${control.x} ${control.y} ${targetX} ${targetY}`;
  const bendAt = (event: React.PointerEvent) => {
    const at = data!.toFlow(event.clientX, event.clientY);
    const straight = bentMiddle(sourceX, sourceY, targetX, targetY, 0);
    return (at.x - straight.x) * straight.nx + (at.y - straight.y) * straight.ny;
  };
  const grab = useRef<{ from: number; bend: number } | null>(null);
  return (
    <>
      <BaseEdge id={id} path={path} markerEnd={markerEnd} style={style} />
      <EdgeLabelRenderer>
        {label && (
          <div className="sysmap__edgeWords sysmap__detail nodrag nopan" style={{ transform: `translate(-50%, -50%) translate(${middle.x}px, ${middle.y}px)` }}>
            {label}
          </div>
        )}
        {data?.chosen && (
          <div
            className="sysmap__bend nodrag nopan"
            data-testid="map-edge-bend"
            role="slider"
            aria-label={t('name.sysmap.bend')}
            aria-valuenow={bend}
            aria-valuemin={-400}
            aria-valuemax={400}
            style={{ transform: `translate(-50%, -50%) translate(${middle.x}px, ${middle.y}px)` }}
            onPointerDown={(event) => {
              // The left button only: a right-click here opens the line's menu and bends nothing.
              if (event.button !== 0) return;
              event.stopPropagation();
              (event.target as HTMLElement).setPointerCapture(event.pointerId);
              // Moved by how far the pointer moves, not to where it is: pressing without moving changes nothing.
              grab.current = { from: bendAt(event), bend: data.bend };
              setLive(data.bend);
            }}
            onPointerMove={(event) => grab.current && setLive(clampBend(grab.current.bend + bendAt(event) - grab.current.from))}
            onPointerUp={(event) => {
              const held = grab.current;
              if (!held) return;
              grab.current = null;
              const final = clampBend(held.bend + bendAt(event) - held.from);
              if (final === data.bend) {
                setLive(null);
                return;
              }
              setLive(final);
              // Drawn where it was let go until the saved map comes back.
              void data.onBend(id, final).finally(() => setLive(null));
            }}
          />
        )}
      </EdgeLabelRenderer>
    </>
  );
}

/** What a node holds, while the pointer rests on it: only for a node (a sticky note or a text shows all it has). */
function HoverCard({ map, id, x, y }: { map: SystemMap; id: string; x: number; y: number }) {
  const one = map.nodes.find((item) => item.id === id);
  if (!one || one.kind !== 'node') return null;
  const lines = { in: map.edges.filter((edge) => edge.to === id).length, out: map.edges.filter((edge) => edge.from === id).length };
  return (
    <div className="sysmap__hover" data-testid="map-hover-card" data-id={id} role="tooltip" style={{ left: x, top: y }}>
      <strong className="sysmap__hoverName">{one.label}</strong>
      {one.tag && <span className="board__chip">{one.tag}</span>}
      {one.note && <p className="sysmap__hoverNote">{one.note}</p>}
      {one.paths.length > 0 && (
        <ul className="sysmap__hoverPaths">
          {one.paths.slice(0, 3).map((item) => (
            <li key={item}>{item}</li>
          ))}
        </ul>
      )}
      <span className="sysmap__hoverLines" data-testid="map-hover-lines">{t('name.sysmap.hover.lines', { in: String(lines.in), out: String(lines.out) })}</span>
      {(one.talk.count > 0 || one.talk.for > 0 || one.talk.against > 0) && (
        <span className="sysmap__hoverLines" data-testid="map-hover-talk">{t('say.sysmap.hover.talk', { n: one.talk.count, a: one.talk.for, b: one.talk.against })}</span>
      )}
      {termsIn(map.terms, `${one.label} ${one.note}`).length > 0 && (
        <dl className="sysmap__hoverTerms" data-testid="map-hover-terms">
          {termsIn(map.terms, `${one.label} ${one.note}`).map((term) => (
            <div key={term.id}>
              <dt>{term.word}</dt>
              <dd>{term.meaning}</dd>
            </div>
          ))}
        </dl>
      )}
    </div>
  );
}

/** The map's terms that a node's name or note uses (case does not count). */
const termsIn = (terms: SystemMapTerm[], text: string) => terms.filter((term) => text.toLowerCase().includes(term.word.toLowerCase()));

const nodeTypes = { map: MapNodeView, sticky: StickyView, text: TextView, frame: FrameView, ref: RefCardView, napkin: NapkinCardView };
const edgeTypes = { loop: LoopArc, bent: BentEdge };
/** Fitting a map never shrinks it below this, so labels stay readable (a map larger than the view scrolls). */
const FIT_MIN_ZOOM = 0.9;
/**
 * On the whiteboard page the side column is always open (300 px), so a map is fitted as with the column open before: it
 * may shrink down to where the words fold away (FAR_ZOOM) to stay in sight.
 */
const WALL_FIT_MIN_ZOOM = FAR_ZOOM;

export function SystemMapPanel({ client, data, project, openMapId, onOpenArtBoard }: { client: ApiClient; data: LiveData; project: Project; openMapId?: string | null; onOpenArtBoard?(boardId: string): void }) {
  const [maps, setMaps] = useState<SystemMapSummary[]>([]);
  const [napkins, setNapkins] = useState<NapkinSummary[]>([]);
  // What the whiteboard page shows: a map, with one of its napkins opened on it or not, or a napkin of its own;
  // nothing, and the Shelf tab is the list.
  const [open, setOpen] = useState<{ mapId: string | null; napkinId: string | null } | null>(openMapId ? { mapId: openMapId, napkinId: null } : null);
  const [making, setMaking] = useState(false);
  // A map just made from a template: its board puts the template on it as its first change (so Ctrl+Z there takes it away).
  const [starting, setStarting] = useState<{ mapId: string; template: Template } | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const load = useCallback(() => {
    void client.systemMaps(project.id).then(setMaps).catch((error) => setProblem(failureText(error)));
    void client.napkins(project.id).then((items) => setNapkins(items.filter((one) => one.noPictures))).catch(() => {});
  }, [client, project.id]);
  useEffect(load, [load]);
  useEffect(() => data.onEvent((event) => (event.topic === 'shelf.changed' || event.topic === 'bench.changed') && event.id === project.id && load()), [data, project.id, load]);
  // A board under a node is reached from that node (and left by the breadcrumb): the list holds the top ones.
  const top = maps.filter((map) => !map.parentMapId);
  const back = () => {
    setOpen(null);
    load();
  };
  return (
    <>
      {!open && <WhiteboardList client={client} maps={top} napkins={napkins} onOpenMap={(mapId) => setOpen({ mapId, napkinId: null })} onOpenNapkin={(napkinId) => setOpen({ mapId: null, napkinId })} onNew={() => setMaking(true)} />}
      {problem && <p className="board__problem" role="alert">{problem}</p>}
      {making && (
        <NewWhiteboard
          onCancel={() => setMaking(false)}
          onMap={async (name, template) => {
            try {
              const map = await client.createSystemMap(project.id, name);
              if (template !== 'blank') setStarting({ mapId: map.id, template });
              setMaking(false);
              setOpen({ mapId: map.id, napkinId: null });
              load();
            } catch (error) {
              setProblem(failureText(error));
            }
          }}
          onNapkin={async (name) => {
            try {
              const napkin = await client.newOwnWhiteboardNapkin(project.id, name);
              setMaking(false);
              setOpen({ mapId: null, napkinId: napkin.id });
              load();
            } catch (error) {
              setProblem(failureText(error));
            }
          }}
        />
      )}
      {open?.mapId && (
        <MapView
          key={open.mapId}
          client={client}
          data={data}
          project={project}
          mapId={open.mapId}
          napkinId={open.napkinId}
          onOpen={(mapId) => setOpen({ mapId, napkinId: null })}
          onOpenNapkin={(napkinId) => setOpen((now) => ({ mapId: now?.mapId ?? null, napkinId }))}
          onBack={back}
          onRemoved={back}
          onOpenArtBoard={onOpenArtBoard}
          startWith={starting?.mapId === open.mapId ? starting.template : null}
          onStarted={() => setStarting(null)}
        />
      )}
      {open && !open.mapId && open.napkinId && <NapkinOnWall client={client} projectId={project.id} napkinId={open.napkinId} crumbs={[]} onBack={back} />}
    </>
  );
}

/**
 * A napkin opened on the whiteboard page: one canvas at a time, the breadcrumb back to the map it is on (or the arrow
 * back to the Shelf). It takes no pictures: a picture dropped or pasted on it goes into art references first and onto
 * the map as a reference card; on a napkin of its own it goes into art references only.
 */
function NapkinOnWall({ client, projectId, napkinId, crumbs, onBack, onCrumb, onBring, notice }: { client: ApiClient; projectId: string; napkinId: string; crumbs: Array<{ name: string; onPick(): void }>; onBack(): void; onCrumb?(): void; onBring?(data: { files: File[]; html: string; text: string }): void; notice?: React.ReactNode }) {
  const [title, setTitle] = useState('');
  const [taken, setTaken] = useState(false);
  const page = useRef<HTMLElement>(null);
  const [landing, setLanding] = useState<WallLanding | null>(null);
  const [problem, setProblem] = useState('');
  // A napkin of its own: a picture goes into art references (the board used last), and the page says where.
  useWallDrops({
    page,
    napkinOpen: true,
    onReference: () => {},
    onBring: (dropped) => {
      if (onBring) return onBring(dropped);
      void bringToWall(client, projectId, dropped).then(setLanding).catch((error) => setProblem(failureText(error)));
    },
    onOver: () => {},
  });
  return (
    <section className="sysmap sysmap--fill sysmap--wall" data-testid="wall-napkin-page" ref={page}>
      <header className="board__row sysmap__tools">
        <button className="button sysmap__back" data-testid="system-map-back" aria-label={t('do.sysmap.back')} title={t('do.sysmap.back')} onClick={onBack}>
          ←
        </button>
        <span className="sysmap__title">{t('name.wb.tag')}</span>
        <nav className="sysmap__crumbs" aria-label={t('name.sysmap.crumbs')} data-testid="system-map-crumbs">
          {crumbs.map((crumb, index) => (
            <span key={index}>
              <button className="button button--quiet" data-testid="system-map-crumb" onClick={() => (onCrumb?.(), crumb.onPick())}>
                {crumb.name}
              </button>
              <span aria-hidden="true"> › </span>
            </span>
          ))}
          <strong data-testid="wall-napkin-crumb">{t('name.wb.napkinCrumb', { title })}</strong>
        </nav>
      </header>
      {notice}
      {taken && (
        <p className="wiki__notice" role="status" data-testid="wall-no-pictures">
          {t('say.wb.napkinNoPictures')}
          <button className="button button--quiet" onClick={() => setTaken(false)}>{t('do.dismiss')}</button>
        </p>
      )}
      {landing && !landing.board && <p className="wiki__notice" role="status" data-testid="wall-no-landing">{t('say.wb.noLanding')}</p>}
      {landing?.board && landing.refIds.length > 0 && <p className="wiki__notice" role="status" data-testid="wall-landed">{t('say.wb.landed', { board: landing.board.name })}</p>}
      {landing?.outcome && (landing.outcome.refused.length > 0 || landing.outcome.none?.why === 'too_many') && <PasteNote outcome={landing.outcome} onClose={() => setLanding(null)} />}
      {problem && <p className="board__problem" role="alert">{problem}</p>}
      <div className="sysmap__body sysmap__body--napkin">
        <Suspense fallback={null}>
          <NapkinPage client={client} napkinId={napkinId} onClose={() => (crumbs.length > 0 ? (onCrumb?.(), crumbs[crumbs.length - 1]!.onPick()) : onBack())} onPictureTaken={() => setTaken(true)} onTitle={setTitle} />
        </Suspense>
      </div>
    </section>
  );
}

function MapView({ client, data, project, mapId, napkinId, onOpen, onOpenNapkin, onBack, onRemoved, onOpenArtBoard, startWith, onStarted }: { client: ApiClient; data: LiveData; project: Project; mapId: string; napkinId: string | null; onOpen(mapId: string): void; onOpenNapkin(napkinId: string | null): void; onBack(): void; onRemoved(): void; onOpenArtBoard?(boardId: string): void; startWith: Template | null; onStarted(): void }) {
  const [map, setMap] = useState<SystemMap | null>(null);
  const [changes, setChanges] = useState<SystemMapChange[]>([]);
  const [selected, setSelected] = useState<{ kind: 'node' | 'edge'; id: string } | null>(null);
  const [picked, setPicked] = useState<string[]>([]);
  const [label, setLabel] = useState('');
  const [arranged, setArranged] = useState<number | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const [dragging, setDragging] = useState<Record<string, { x: number; y: number }>>({});
  const [zoom, setZoom] = useState(1);
  // The side column's tab: 檢查, 名詞, 參考, 變更.
  const [tab, setTab] = useState<'check' | 'terms' | 'refs' | 'changes'>('check');
  // What the last drop or paste brought in, a file dragged over the page (the gold dashed edge), and a stamp that goes
  // up when the person comes back from a napkin (its card's picture is read again).
  const [landing, setLanding] = useState<WallLanding | null>(null);
  const [over, setOver] = useState(false);
  const [napkinStamp, setNapkinStamp] = useState(0);
  const page = useRef<HTMLElement>(null);
  const wall = useMemo(() => ({ client, napkinStamp, onOpenNapkin: (id: string) => onOpenNapkin(id) }), [client, napkinStamp, onOpenNapkin]);
  // Columns the person said no to folding, in this window only (batch 2 rest 1).
  const [notFolding, setNotFolding] = useState<string[]>([]);
  const [menu, setMenu] = useState<MenuAt | null>(null);
  // The chosen node or line, and how to open its menu from the keyboard, for the key handler (set further down).
  const selectedRef = useRef<{ kind: 'node' | 'edge'; id: string } | null>(null);
  const openFromKeys = useRef<(chosen: { kind: 'node' | 'edge'; id: string }) => void>(() => {});
  selectedRef.current = selected;
  // The card shown while the pointer rests on a node (batch 2): where, in the canvas, and which node.
  const [hover, setHover] = useState<{ id: string; x: number; y: number } | null>(null);
  // The menu stays inside the canvas: opened near its lower or right edge, it opens up or to the left instead.
  const menuBox = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const box = menuBox.current;
    const area = canvas.current;
    if (!box || !area || !menu) return;
    const { offsetWidth: width, offsetHeight: height } = box;
    if (menu.x + width > area.clientWidth) box.style.left = `${Math.max(0, menu.x - width)}px`;
    if (menu.y + height > area.clientHeight) box.style.top = `${Math.max(0, menu.y - height)}px`;
    // Opened from the keyboard: the keyboard goes to its first item.
    if (menuFrom.current) box.querySelector<HTMLButtonElement>('[role="menuitem"]')?.focus();
  }, [menu]);
  // Where the keyboard was when a menu was opened with the menu key or Shift+F10; it goes back there when the menu closes.
  const menuFrom = useRef<HTMLElement | null>(null);
  const closeMenu = useCallback(() => {
    setMenu(null);
    const back = menuFrom.current;
    menuFrom.current = null;
    if (back && document.contains(back)) back.focus();
  }, []);
  const far = zoom < FAR_ZOOM;
  // Undo and redo in this window: the user's own changes made here (members' changes are not undone by Ctrl+Z).
  const undo = useRef<string[]>([]);
  const redo = useRef<string[]>([]);
  const [, setStacks] = useState(0);
  const flow = useRef<ReactFlowInstance<Node, Edge> | null>(null);
  const canvas = useRef<HTMLDivElement>(null);
  // Everything in sight, at most life size: on opening, after auto-arrange and when nodes come or go.
  const fit = useCallback((minZoom = WALL_FIT_MIN_ZOOM) => requestAnimationFrame(() => void flow.current?.fitView({ maxZoom: 1, minZoom, padding: FIT_PADDING })), []);
  // Whether the side column is open, for the canvas watcher below (set where it is worked out).
  const sideOpenRef = useRef(false);
  const nodeCount = map?.nodes.length ?? 0;
  useEffect(() => {
    if (nodeCount > 0) fit();
  }, [nodeCount, fit]);
  // The canvas grows or shrinks (the side column opens or closes, the window changes): when that leaves a node outside
  // what is in sight, everything is brought into sight again; a view the user moved with everything still in it stays.
  useEffect(() => {
    const area = canvas.current;
    if (!area || typeof ResizeObserver === 'undefined') return;
    let last = { width: area.clientWidth, height: area.clientHeight };
    const watch = new ResizeObserver(() => {
      const now = { width: area.clientWidth, height: area.clientHeight };
      if (now.width === last.width && now.height === last.height) return;
      last = now;
      const view = flow.current;
      if (!view) return;
      const { x, y, zoom: scale } = view.getViewport();
      const outside = view.getNodes().some((item) => {
        const left = item.position.x * scale + x;
        const top = item.position.y * scale + y;
        return left < 0 || top < 0 || left + (item.measured?.width ?? 0) * scale > now.width || top + (item.measured?.height ?? 0) * scale > now.height;
      });
      // With the side column open the canvas is narrow: there the map may shrink down to where the words fold away
      // (FAR_ZOOM) to stay in sight; otherwise fitting stops at FIT_MIN_ZOOM.
      if (outside) fit(sideOpenRef.current ? FAR_ZOOM : FIT_MIN_ZOOM);
    });
    watch.observe(area);
    return () => watch.disconnect();
  }, [fit, map !== null]);
  const load = useCallback(() => {
    void client.systemMap(mapId).then(setMap).catch((error) => setProblem(failureText(error)));
    void client.systemMapChanges(mapId).then(setChanges).catch(() => {});
  }, [client, mapId]);
  useEffect(load, [load]);
  useEffect(() => data.onEvent((event) => event.topic === 'shelf.changed' && event.id === project.id && load()), [data, project.id, load]);

  // Changes, undos and redos go out one after another: Ctrl+Z pressed while a change is still on its way undoes that
  // change, not the one before it (found by smoke-system-map-more).
  const queue = useRef<Promise<unknown>>(Promise.resolve());
  const inTurn = useCallback(<T,>(work: () => Promise<T>): Promise<T> => {
    const next = queue.current.then(work, work);
    queue.current = next.catch(() => {});
    return next;
  }, []);
  const change = useCallback((ops: Array<Record<string, unknown>>, why = '') => inTurn(async () => {
    setProblem(null);
    try {
      const answer = await client.changeSystemMap(mapId, { ops, why });
      setMap(answer.map);
      // An empty changeId: nothing changed, so there is no step to undo.
      if (answer.changeId) {
        undo.current.push(answer.changeId);
        redo.current = [];
        setStacks((n) => n + 1);
      }
      void client.systemMapChanges(mapId).then(setChanges).catch(() => {});
      return answer;
    } catch (error) {
      setProblem(failureText(error));
      return null;
    }
  }), [client, mapId, inTurn]);
  const step = useCallback((from: React.MutableRefObject<string[]>, to: React.MutableRefObject<string[]>) => inTurn(async () => {
    const last = from.current.pop();
    if (!last) return;
    try {
      const done = await client.revertMapChange(last);
      to.current.push(done.changeId);
    } catch (error) {
      setProblem(failureText(error));
    }
    setStacks((n) => n + 1);
    load();
  }), [client, load, inTurn]);
  // A map made from a template: the template goes on as this board's first change, once.
  const started = useRef(false);
  useEffect(() => {
    if (!startWith || !map || started.current) return;
    started.current = true;
    onStarted();
    void templateOps(startWith).then((ops) => (ops.length > 0 ? change(ops, 'template').then(() => fit()) : null));
  }, [startWith, map, change, onStarted, fit]);
  const adopt = useCallback((nodeId: string) => void change([{ op: 'adopt_sticky', id: nodeId }]), [change]);
  const dropSticky = useCallback((nodeId: string) => void change([{ op: 'remove_node', id: nodeId }]), [change]);
  const undoOne = useCallback(() => void step(undo, redo), [step]);
  const redoOne = useCallback(() => void step(redo, undo), [step]);

  // Keys: Ctrl+Z, Ctrl+Shift+Z or Ctrl+Y; Esc leaves the filled window. Not while typing in a field.
  useEffect(() => {
    const key = (event: KeyboardEvent) => {
      // An open right-click menu closes on Esc wherever the keyboard is (choosing a node may put it in the name field).
      if (event.key === 'Escape' && menu) {
        closeMenu();
        return;
      }
      // The menu key or Shift+F10 opens the menu of the node or line the keyboard is on, or else of the chosen one, as
      // a right-click does. In a text field they stay the field's own.
      if ((event.key === 'ContextMenu' || (event.shiftKey && event.key === 'F10')) && !menu) {
        const target = event.target as HTMLElement | null;
        if (target?.closest('input, textarea, select, [contenteditable="true"], .xterm') || !document.contains(canvas.current)) return;
        const onMap = target?.closest<HTMLElement>('.react-flow__node, .react-flow__edge');
        const id = onMap?.getAttribute('data-id');
        const chosen = id && !id.startsWith('group:') ? { kind: onMap!.classList.contains('react-flow__edge') ? ('edge' as const) : ('node' as const), id } : selectedRef.current;
        if (!chosen) return;
        event.preventDefault();
        if (chosen !== selectedRef.current) setSelected(chosen);
        openFromKeys.current(chosen);
        return;
      }
      const target = event.target as HTMLElement | null;
      if (target && (target.closest('input, textarea, select, [contenteditable="true"], .xterm') || !document.contains(canvas.current))) return;
      if (!(event.ctrlKey || event.metaKey)) return;
      const lower = event.key.toLowerCase();
      if (lower === 'z' && !event.shiftKey) {
        event.preventDefault();
        undoOne();
      } else if ((lower === 'z' && event.shiftKey) || lower === 'y') {
        event.preventDefault();
        redoOne();
      }
    };
    window.addEventListener('keydown', key);
    return () => window.removeEventListener('keydown', key);
  }, [undoOne, redoOne, menu, closeMenu]);

  // Which nodes are picked (Ctrl+click or Shift-drag), as React Flow reports them; one handler for good, and a new list
  // only when it really differs (a fresh handler or list each drawing made React Flow report again, round and round).
  const onSelectionChange = useCallback(({ nodes: chosen }: { nodes: Node[] }) => {
    const ids = chosen.map((one) => one.id).filter((id) => !id.startsWith('group:'));
    setPicked((current) => (current.length === ids.length && current.every((id) => ids.includes(id)) ? current : ids));
  }, []);
  const toggleGroup = useCallback((groupId: string, collapsed: boolean) => void change([{ op: 'update_group', id: groupId, collapsed }]), [change]);
  const bendEdge = useCallback((edgeId: string, bend: number) => Promise.resolve(change([{ op: 'update_edge', id: edgeId, bend }])), [change]);
  // Not snapped to the grid (React Flow snaps by default while the grid is on): a bend follows the pointer.
  const toFlow = useCallback((x: number, y: number) => flow.current?.screenToFlowPosition({ x, y }, { snapToGrid: false }) ?? { x, y }, []);

  // The drawing: groups open (a frame behind their nodes) or folded (one node instead of them); edges into a folded
  // group go to its node, edges inside it are not drawn.
  const drawing = useMemo(() => {
    if (!map) return { nodes: [] as Node[], edges: [] as Edge[], loops: [] as Loop[] };
    const folded = new Map(map.groups.filter((group) => group.collapsed).map((group) => [group.id, group]));
    const placeOf = (node: SystemMapNode) => dragging[node.id] ?? { x: node.x ?? 0, y: node.y ?? 0 };
    const sizeOf = (node: SystemMapNode) => ({ width: node.kind === 'text' ? nodeWidth(node.label) : nodeWidth(node.label), height: node.kind === 'sticky' ? NODE_HEIGHT + 24 : NODE_HEIGHT });
    const shown = map.nodes.filter((node) => !node.groupId || !folded.has(node.groupId));
    // A node chosen: it and those one line away stay lit, the rest fade (batch 2).
    // A card has no lines: choosing one fades nothing.
    const chosenKind = selected?.kind === 'node' ? map.nodes.find((one) => one.id === selected.id)?.kind : undefined;
    const near = selected?.kind === 'node' && chosenKind !== 'ref' && chosenKind !== 'napkin' ? withNeighbours(selected.id, map.edges) : null;
    const nodes: Node[] = [];
    for (const group of map.groups) {
      const inside = map.nodes.filter((node) => node.groupId === group.id);
      if (inside.length === 0) continue;
      const left = Math.min(...inside.map((node) => placeOf(node).x)) - FRAME_PAD;
      const topEdge = Math.min(...inside.map((node) => placeOf(node).y)) - FRAME_PAD - FRAME_TITLE;
      const right = Math.max(...inside.map((node) => placeOf(node).x + sizeOf(node).width)) + FRAME_PAD;
      const bottom = Math.max(...inside.map((node) => placeOf(node).y + sizeOf(node).height)) + FRAME_PAD;
      const frame: FrameData = { groupId: group.id, label: group.label, collapsed: group.collapsed, count: inside.length, onToggle: toggleGroup };
      nodes.push(
        group.collapsed
          ? { id: `group:${group.id}`, type: 'frame', position: { x: left, y: topEdge }, data: frame, draggable: false, selectable: false }
          : { id: `group:${group.id}`, type: 'frame', position: { x: left, y: topEdge }, data: frame, draggable: false, selectable: false, zIndex: -1, style: { width: right - left, height: bottom - topEdge } },
      );
    }
    for (const node of shown) {
      nodes.push({
        id: node.id,
        type: node.kind === 'sticky' ? 'sticky' : node.kind === 'text' ? 'text' : node.kind === 'ref' ? 'ref' : node.kind === 'napkin' ? 'napkin' : 'map',
        // A card is never joined by a line (card_no_edges): nothing to start one from.
        ...(node.kind === 'ref' || node.kind === 'napkin' ? { connectable: false } : {}),
        position: placeOf(node),
        ...(near && !near.has(node.id) ? { className: 'sysmap--dim' } : {}),
        // Which nodes are selected is React Flow's own (Ctrl+click adds, Shift-drag frames): not set here, or every drawing
        // would put it back to the one node clicked last.
        data: { ...node, onEnter: onOpen, onAdopt: adopt, onDrop: dropSticky } as MapNodeData,
      });
    }
    const endOf = (nodeId: string) => {
      const node = map.nodes.find((one) => one.id === nodeId);
      return node?.groupId && folded.has(node.groupId) ? `group:${node.groupId}` : nodeId;
    };
    const drawn: Array<SystemMapEdge & { source: string; target: string }> = [];
    for (const edge of map.edges) {
      const source = endOf(edge.from);
      const target = endOf(edge.to);
      if (source === target && source.startsWith('group:')) continue;
      if (drawn.some((one) => one.source === source && one.target === target && source.startsWith('group:') !== target.startsWith('group:') && (source.startsWith('group:') || target.startsWith('group:')))) continue;
      drawn.push({ ...edge, source, target });
    }
    const xOf = new Map(nodes.map((node) => [node.id, node.position.x]));
    const loops = findLoops([...xOf].map(([id, x]) => ({ id, x })), drawn.map((edge) => ({ id: edge.id, from: edge.source, to: edge.target, kind: edge.kind, sign: edge.sign })));
    const back = new Map<string, Loop>();
    for (const loop of loops) loop.back.forEach((edgeId) => back.set(edgeId, loop));
    const badged = new Set(loops.map((loop) => loop.back[0]));
    const edges: Edge[] = drawn.map((edge) => {
      const loop = back.get(edge.id);
      const signText = edge.kind === 'influence' && edge.sign ? (edge.sign === '-' ? '−' : '+') : '';
      const isSelected = selected?.kind === 'edge' && selected.id === edge.id;
      const className = [edge.glow ? 'sysmap__edge--glow' : '', edge.kind === 'influence' ? 'sysmap__edge--influence' : 'sysmap__edge--flow', loop ? 'sysmap__edge--loop' : '', near && !(near.has(edge.from) && near.has(edge.to) && (edge.from === selected?.id || edge.to === selected?.id)) ? 'sysmap--dim' : ''].filter(Boolean).join(' ');
      if (loop) {
        return { id: edge.id, source: edge.source, target: edge.target, type: 'loop', label: edge.label, className, markerEnd: { type: MarkerType.ArrowClosed }, selected: isSelected, data: { badge: badged.has(edge.id) ? loop.kind : null, sign: edge.kind === 'influence' ? edge.sign : '' } };
      }
      return { id: edge.id, source: edge.source, target: edge.target, type: 'bent', label: [signText, edge.label].filter(Boolean).join(' '), className, markerEnd: { type: MarkerType.ArrowClosed }, selected: isSelected, data: { bend: edge.bend ?? 0, chosen: isSelected, onBend: bendEdge, toFlow } };
    });
    return { nodes, edges, loops };
  }, [map, dragging, selected, onOpen, toggleGroup, bendEdge, toFlow, adopt, dropSticky]);

  // A crowded column (batch 2 rest 1): the first column of ungrouped nodes with more than CROWDED_COLUMN of them that the
  // person has not said no to. Only offered; the map changes only if they say so.
  const crowded = useMemo(() => {
    if (!map) return null;
    const plain = map.nodes.filter((item) => item.kind === 'node' && !item.groupId);
    if (plain.length <= CROWDED_COLUMN) return null;
    const ids = new Set(plain.map((item) => item.id));
    const columns = layers(plain, map.edges.filter((item) => ids.has(item.from) && ids.has(item.to)));
    const index = columns.findIndex((column, at) => column.length > CROWDED_COLUMN && !notFolding.includes(`${at + 1}:${column.length}`));
    return index < 0 ? null : { n: index + 1, ids: columns[index]! };
  }, [map, notFolding]);

  // React Flow keeps the sizes it measured on the nodes. The nodes live in state, and each new drawing keeps the sizes
  // measured so far: handing it brand-new node objects drops them, and a node without a size stays hidden until it is
  // measured again, which may never come (boxes vanished after a drag; the same fix as the stamp map's).
  const [nodes, setNodes] = useState<Node[]>([]);
  useEffect(() => {
    setNodes((previous) =>
      drawing.nodes.map((one) => {
        const old = previous.find((candidate) => candidate.id === one.id);
        // React Flow's own selection lives on the node objects too: kept across drawings like the sizes.
        return old && !one.id.startsWith('group:') ? { ...one, measured: old.measured, width: old.width, height: old.height, selected: old.selected } : one;
      }),
    );
  }, [drawing.nodes]);
  const onNodesChange = useCallback((changes: Array<NodeChange<Node>>) => setNodes((current) => applyNodeChanges(changes, current)), []);

  const onWall = refsOn(map);
  /** Where a card goes: where it was dropped, or the middle of what is in sight; down a step until the place is free. */
  const spotFor = (at: { x: number; y: number } | null, step = 0) => {
    const box = canvas.current?.getBoundingClientRect();
    const view = flow.current;
    const spot = view ? view.screenToFlowPosition(at ?? { x: (box?.left ?? 0) + (box?.width ?? 0) / 2, y: (box?.top ?? 0) + (box?.height ?? 0) / 2 }) : { x: 0, y: 0 };
    spot.x += step * 30;
    spot.y += step * 30;
    if (!at) {
      // By the drawn sizes (a card is much taller than a node), so a new card never lands on another.
      const taken = () =>
        (map?.nodes ?? []).some((one) => {
          const drawn = view?.getNode(one.id);
          const width = drawn?.measured?.width ?? nodeWidth(one.label);
          const height = drawn?.measured?.height ?? NODE_HEIGHT;
          const x = drawn?.position.x ?? one.x ?? 0;
          const y = drawn?.position.y ?? one.y ?? 0;
          return spot.x < x + width + SNAP && x < spot.x + CARD_BOX.width + SNAP && spot.y < y + height + SNAP && y < spot.y + CARD_BOX.height + SNAP;
        });
      for (let tries = 0; tries < 60 && taken(); tries++) spot.y += SNAP * 4;
    }
    return { x: Math.round(spot.x), y: Math.round(spot.y) };
  };
  /**
   * A reference onto this whiteboard as its card (once per whiteboard; core checks it is this project's). The side column
   * stays where it was, so several can be dragged one after another; the reference fades in the list.
   */
  const putRef = (refId: string, at: { x: number; y: number } | null, step = 0) => (onWall.has(refId) ? Promise.resolve(null) : change([{ op: 'add_node', ref: 'card', kind: 'ref', ref_id: refId, ...spotFor(at, step) }], 'reference'));
  /** A file or an address dropped or pasted here: into art references first, then its card here. */
  const bring = async (dropped: { files: File[]; html: string; text: string }, at: { x: number; y: number } | null) => {
    setLanding(null);
    try {
      const landed = await bringToWall(client, project.id, dropped);
      setLanding(landed);
      for (const [index, refId] of landed.refIds.entries()) await putRef(refId, at, index);
    } catch (error) {
      setProblem(failureText(error));
    }
  };
  useWallDrops({ page, napkinOpen: false, enabled: !napkinId, onReference: (refId, at) => void putRef(refId, at), onBring: (dropped, at) => void bring(dropped, at), onOver: setOver });
  /** ＋新增 → 手繪紙: a new napkin, a scrap in 點子 and a card here in one go; it opens on this page. */
  const addNapkin = async () => {
    setProblem(null);
    try {
      const made = await client.newWhiteboardNapkin(mapId, { title: t('name.wb.napkinDefault'), ...spotFor(null) });
      setMap(made.map);
      undo.current.push(made.changeId);
      redo.current = [];
      setStacks((n) => n + 1);
      onOpenNapkin(made.napkinId);
    } catch (error) {
      setProblem(failureText(error));
    }
  };

  if (!map) return <section className="sysmap sysmap--fill sysmap--wall" data-testid="system-map-loading" ref={page} />;
  const node = selected?.kind === 'node' ? map.nodes.find((item) => item.id === selected.id) : undefined;
  const edge = selected?.kind === 'edge' ? map.edges.find((item) => item.id === selected.id) : undefined;
  const realNodes = map.nodes.filter((item) => item.kind === 'node');
  const gaps = mapGaps(map.nodes, map.edges);
  const gapTotal = gapCount(gaps);
  const chosen = Boolean(node || edge);
  sideOpenRef.current = true;
  /** Chosen from the check list: chosen on the map and brought into view. */
  const goTo = (id: string) => {
    setSelected({ kind: 'node', id });
    const one = map.nodes.find((item) => item.id === id);
    if (one && flow.current) void flow.current.setCenter((one.x ?? 0) + nodeWidth(one.label) / 2, (one.y ?? 0) + NODE_HEIGHT / 2, { zoom: Math.max(zoom, 1), duration: 300 });
  };
  const opened = (event: React.MouseEvent, at: { on: 'node'; id: string } | { on: 'edge'; id: string } | { on: 'pane' }) => {
    event.preventDefault();
    const box = canvas.current?.getBoundingClientRect();
    if (!box) return;
    const place = { x: event.clientX - box.left, y: event.clientY - box.top };
    if (at.on === 'pane') setMenu({ ...place, on: 'pane', flowAt: flow.current?.screenToFlowPosition({ x: event.clientX, y: event.clientY }) ?? { x: 0, y: 0 } });
    else setMenu({ ...place, ...at });
    if (at.on !== 'pane') setSelected({ kind: at.on, id: at.id });
  };
  openFromKeys.current = (chosen) => {
    const box = canvas.current?.getBoundingClientRect();
    const view = flow.current;
    if (!box || !view) return;
    const middle = (id: string) => {
      const item = view.getNode(id);
      if (!item) return null;
      return { x: item.position.x + (item.measured?.width ?? 0) / 2, y: item.position.y + (item.measured?.height ?? 0) / 2 };
    };
    let at: { x: number; y: number } | null = null;
    if (chosen.kind === 'node') at = middle(chosen.id);
    else {
      const line = map.edges.find((item) => item.id === chosen.id);
      const from = line && middle(line.from);
      const to = line && middle(line.to);
      if (from && to) at = { x: (from.x + to.x) / 2, y: (from.y + to.y) / 2 };
    }
    if (!at) return;
    const screen = view.flowToScreenPosition(at);
    menuFrom.current = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    setMenu({ x: screen.x - box.left, y: screen.y - box.top, on: chosen.kind, id: chosen.id });
  };
  const menuItems = (): Array<{ testId: string; label: string; danger?: boolean; onPick(): void }> => {
    if (!menu) return [];
    if (menu.on === 'pane') {
      const at = { x: Math.round(menu.flowAt.x), y: Math.round(menu.flowAt.y) };
      return [
        { testId: 'map-menu-add-node', label: t('do.sysmap.addNode'), onPick: () => void addAt('node', at) },
        { testId: 'map-menu-add-sticky', label: t('do.sysmap.addSticky'), onPick: () => void addAt('sticky', at) },
        { testId: 'map-menu-add-text', label: t('do.sysmap.addText'), onPick: () => void addAt('text', at) },
        { testId: 'map-menu-arrange', label: t('do.sysmap.arrange'), onPick: () => void autoArrange() },
      ];
    }
    if (menu.on === 'edge') {
      const one = map.edges.find((item) => item.id === menu.id);
      if (!one) return [];
      const other = one.kind === 'flow' ? 'influence' : 'flow';
      return [
        { testId: 'map-menu-edge-kind', label: t('do.sysmap.makeKind', { kind: t(`name.sysmap.edgeKind.${other}` as MessageKey) }), onPick: () => void change([{ op: 'update_edge', id: one.id, kind: other, sign: other === 'flow' ? '' : one.sign }]) },
        // A branch: another line of the same kind from where this one starts, to a new node under the line's end (the
        // first free place going down, by the nodes' drawn sizes: a note shown in a node makes it wider than its name).
        {
          testId: 'map-menu-branch',
          label: t('do.sysmap.branch'),
          onPick: () =>
            void change([
              { op: 'add_node', ref: 'branch', label: t('name.sysmap.nodeDefault'), ...branchSpot(one.to) },
              { op: 'add_edge', from: one.from, to: 'branch', kind: one.kind, sign: one.sign },
            ]).then((done) => done && setSelected({ kind: 'node', id: done.created['branch']! })),
        },
        ...((one.bend ?? 0) !== 0 ? [{ testId: 'map-menu-straighten', label: t('do.sysmap.straighten'), onPick: () => void change([{ op: 'update_edge', id: one.id, bend: 0 }]) }] : []),
        { testId: 'map-menu-remove', label: t('do.sysmap.removeEdge'), danger: true, onPick: () => void change([{ op: 'remove_edge', id: one.id }]).then(() => setSelected(null)) },
      ];
    }
    const one = map.nodes.find((item) => item.id === menu.id);
    if (!one) return [];
    return [
      ...(one.kind === 'node' ? [{ testId: 'map-menu-board', label: one.childMapId ? t('do.sysmap.enterBoard') : t('do.sysmap.openBoard'), onPick: () => void client.openMapChild(one.id).then((done) => onOpen(done.mapId)).catch((error) => setProblem(failureText(error))) }] : []),
      ...(one.kind === 'node'
        ? SHAPES.filter((shape) => shape !== (one.shape ?? 'box')).map((shape) => ({ testId: `map-menu-shape-${shape}`, label: t('do.sysmap.makeKind', { kind: t(`name.sysmap.shape.${shape}`) }), onPick: () => void change([{ op: 'update_node', id: one.id, shape, ...(shape === 'card' && !one.icon ? { icon: ICONS[0] } : {}) }]) }))
        : []),
      ...(one.pinned ? [{ testId: 'map-menu-unpin', label: t('do.sysmap.unpin'), onPick: () => void change([{ op: 'place', positions: { [one.id]: { pinned: false } } }]) }] : []),
      { testId: 'map-menu-remove', label: t('do.sysmap.removeNode'), danger: true, onPick: () => void change([{ op: 'remove_node', id: one.id }]).then(() => setSelected(null)) },
    ];
  };

  const branchSpot = (under: string): { x: number; y: number } => {
    const drawn = (id: string) => {
      const item = flow.current?.getNode(id);
      const one = map.nodes.find((node) => node.id === id);
      return { x: item?.position.x ?? one?.x ?? 0, y: item?.position.y ?? one?.y ?? 0, width: item?.measured?.width ?? nodeWidth(one?.label ?? ''), height: item?.measured?.height ?? NODE_HEIGHT };
    };
    const end = drawn(under);
    const spot = { x: end.x, y: Math.ceil((end.y + end.height + SNAP * 2) / SNAP) * SNAP };
    const width = nodeWidth(t('name.sysmap.nodeDefault'));
    const taken = () => map.nodes.some((node) => {
      const box = drawn(node.id);
      return spot.x < box.x + box.width + SNAP && box.x < spot.x + width + SNAP && spot.y < box.y + box.height + SNAP && box.y < spot.y + NODE_HEIGHT + SNAP;
    });
    while (taken()) spot.y += SNAP * 4;
    return spot;
  };

  const autoArrange = async () => {
    const started = performance.now();
    // Sticky notes and texts stay where they were put: only the nodes take part in the layers. elkjs: pinned nodes
    // stay, the rest keep clear of them; cards, sticky notes and texts are not arranged.
    const places = await arrangeLevel(await elk(), realNodes.map((item) => ({ id: item.id, label: item.label, locked: item.pinned, ...(item.x !== null && item.y !== null ? { x: item.x, y: item.y } : {}) })), map.edges.filter((item) => realNodes.some((one) => one.id === item.from) && realNodes.some((one) => one.id === item.to)).map((item) => ({ id: item.id, source: item.from, target: item.to })));
    setArranged(Math.round(performance.now() - started));
    if (Object.keys(places).length > 0) await change([{ op: 'place', positions: places }], 'auto-arrange');
    fit();
  };
  /** A new node where the view's middle is (or where the user double-clicked), then open for editing. */
  const addAt = async (kind: 'node' | 'sticky' | 'text', at?: { x: number; y: number }) => {
    const box = canvas.current?.getBoundingClientRect();
    const spot = at ?? (box && flow.current ? flow.current.screenToFlowPosition({ x: box.left + box.width / 2, y: box.top + box.height / 2 }) : { x: 0, y: 0 });
    // Not on top of something already there: down a step until the place is free.
    if (!at) while (map.nodes.some((one) => Math.abs((one.x ?? 0) - spot.x) < 60 && Math.abs((one.y ?? 0) - spot.y) < 50)) spot.y += 80;
    const text = label.trim() || t(kind === 'sticky' ? 'name.sysmap.stickyDefault' : kind === 'text' ? 'name.sysmap.textDefault' : 'name.sysmap.nodeDefault');
    const done = await change([{ op: 'add_node', ref: 'new', label: text, kind, x: Math.round(spot.x), y: Math.round(spot.y) }]);
    if (done) {
      setLabel('');
      setSelected({ kind: 'node', id: done.created['new']! });
      setPicked([]);
    }
  };

  const crumbs = [...map.parents.map((parent) => ({ name: parent.name, onPick: () => onOpen(parent.mapId) }))];
  const notices = (
    <>
      {napkinId && problem && <p className="board__problem" role="alert" data-testid="system-map-problem">{problem}</p>}
      {landing && !landing.board && <p className="wiki__notice" role="status" data-testid="wall-no-landing">{t('say.wb.noLanding')}</p>}
      {landing?.board && landing.refIds.length > 0 && <p className="wiki__notice" role="status" data-testid="wall-landed">{t('say.wb.landed', { board: landing.board.name })}</p>}
      {landing?.outcome && (landing.outcome.refused.length > 0 || landing.outcome.none?.why === 'too_many') && <PasteNote outcome={landing.outcome} onClose={() => setLanding(null)} />}
    </>
  );
  if (napkinId) {
    return (
      <WallContext.Provider value={wall}>
        <NapkinOnWall
          client={client}
          projectId={project.id}
          napkinId={napkinId}
          crumbs={[...crumbs, { name: map.name, onPick: () => onOpenNapkin(null) }]}
          onBack={onBack}
          onCrumb={() => setNapkinStamp((n) => n + 1)}
          onBring={(dropped) => void bring(dropped, null)}
          notice={notices}
        />
      </WallContext.Provider>
    );
  }
  const card = node && (node.kind === 'ref' || node.kind === 'napkin') ? node : undefined;
  const chosenHead = card ? t(card.kind === 'ref' ? 'name.wb.refCard' : 'name.wb.napkin') : node ? t('name.wb.thisNode') : edge ? t('name.sysmap.edge') : '';
  return (
    <WallContext.Provider value={wall}>
      <section className={`sysmap sysmap--fill sysmap--wall${over ? ' sysmap--over' : ''}`} data-testid="system-map" data-version={map.version} ref={page}>
        <header className="board__row sysmap__tools">
          <button className="button sysmap__back" data-testid="system-map-back" aria-label={t('do.sysmap.back')} title={t('do.sysmap.back')} onClick={onBack}>
            ←
          </button>
          <span className="sysmap__title">{t('name.wb.tag')}</span>
          <nav className="sysmap__crumbs board__grow" aria-label={t('name.sysmap.crumbs')} data-testid="system-map-crumbs">
            {crumbs.map((crumb, index) => (
              <span key={index}>
                <button className="button button--quiet" data-testid="system-map-crumb" onClick={crumb.onPick}>
                  {crumb.name}
                </button>
                <span aria-hidden="true"> › </span>
              </span>
            ))}
            <strong data-testid="system-map-title">{map.name}</strong>
          </nav>
          <button className="button" data-testid="system-map-undo" data-steps={undo.current.length} disabled={undo.current.length === 0} title="Ctrl+Z" onClick={undoOne}>
            {t('do.sysmap.undo')}
          </button>
          <button className="button" data-testid="system-map-redo" disabled={redo.current.length === 0} title="Ctrl+Shift+Z" onClick={redoOne}>
            {t('do.sysmap.redo')}
          </button>
          <input className="input sysmap__name" data-testid="system-map-node-label" maxLength={80} placeholder={t('name.sysmap.newNode')} value={label} onChange={(event) => setLabel(event.target.value)} />
          <MoreMenu
            testId="system-map-add"
            label={t('do.sysmap.add')}
            items={[
              { testId: 'system-map-add-node', label: t('do.sysmap.addNode'), onPick: () => void (label.trim() === '' ? addAt('node') : change([{ op: 'add_node', label: label.trim() }]).then((done) => done && setLabel(''))) },
              { testId: 'system-map-add-sticky', label: t('do.sysmap.addSticky'), onPick: () => void addAt('sticky') },
              { testId: 'system-map-add-text', label: t('do.sysmap.addText'), onPick: () => void addAt('text') },
              'line' as const,
              { testId: 'system-map-add-napkin', label: t('name.wb.napkin'), onPick: () => void addNapkin() },
              { testId: 'system-map-add-ref', label: t('do.wb.fromArt'), onPick: () => (setSelected(null), setTab('refs')) },
            ]}
          />
          {picked.length >= 2 && (
            <button className="button" data-testid="system-map-group" onClick={() => void change([{ op: 'add_group', label: t('name.sysmap.groupDefault'), nodes: picked }]).then(() => setPicked([]))}>
              {t('do.sysmap.group')}
            </button>
          )}
          {arranged !== null && <span className="board__small" data-testid="system-map-arranged" data-ms={arranged}>{t('say.sysmap.arranged', { ms: arranged })}</span>}
          <button className="button button--primary" data-testid="system-map-arrange" onClick={() => void autoArrange()}>
            {t('do.sysmap.arrange')}
          </button>
          <MoreMenu
            testId="system-map-more"
            items={[{ testId: 'system-map-remove', label: t('do.sysmap.remove'), danger: true, onPick: () => askFirst(t('ask.sysmap.remove'), { yes: t('do.sysmap.remove'), danger: true }, () => client.removeSystemMap(mapId).then(onRemoved).catch((error) => setProblem(failureText(error)))) }]}
          />
        </header>
        {problem && <p className="board__problem" role="alert" data-testid="system-map-problem">{problem}</p>}
        {notices}
        {map.proposals.map((proposal) => (
          <p key={proposal.id} className="wiki__notice" data-testid="system-map-proposal">
            {t(`say.sysmap.proposal.${proposal.changes}`, { name: proposal.memberName, why: proposal.why })}
            <button className="button" onClick={() => void client.settleMapProposal(proposal.id, 'theirs').then(load).catch((error) => setProblem(failureText(error)))}>{t('do.wiki.useTheirs')}</button>
            <button className="button button--quiet" onClick={() => void client.settleMapProposal(proposal.id, 'keep').then(load).catch((error) => setProblem(failureText(error)))}>{t('do.wiki.keepMine')}</button>
          </p>
        ))}
        {crowded && (
          <p className="wiki__notice" data-testid="system-map-crowded" data-column={crowded.n}>
            {t('say.sysmap.crowded', { name: t('name.sysmap.column', { n: crowded.n }), count: crowded.ids.length })}
            <button className="button" data-testid="system-map-crowded-fold" onClick={() => void change([{ op: 'add_group', ref: 'column', label: t('name.sysmap.column', { n: crowded.n }), nodes: crowded.ids }, { op: 'update_group', id: 'column', collapsed: true }])}>{t('do.sysmap.foldColumn')}</button>
            <button className="button button--quiet" data-testid="system-map-crowded-no" onClick={() => setNotFolding((current) => [...current, `${crowded.n}:${crowded.ids.length}`])}>{t('do.sysmap.notNow')}</button>
          </p>
        )}
        <div className="sysmap__body">
          <div
            className="sysmap__canvas"
            data-testid="system-map-canvas"
            data-far={far}
            data-over={over}
            // Far away the names grow as the map shrinks, so they can still be read (office.css-style CSS variable).
            style={{ ['--map-zoom' as string]: String(Math.max(zoom, 0.2)) }}
            data-loops={drawing.loops.length}
            ref={canvas}
            onDoubleClick={(event) => {
              // A double click on empty space (the pane, not a node, an edge or the controls) adds a node there.
              if (!(event.target as HTMLElement).classList.contains('react-flow__pane') || !flow.current) return;
              void addAt('node', flow.current.screenToFlowPosition({ x: event.clientX, y: event.clientY }));
            }}
          >
            <ReactFlow
              nodes={nodes}
              onNodesChange={onNodesChange}
              edges={drawing.edges}
              nodeTypes={nodeTypes}
              edgeTypes={edgeTypes}
              fitView
              fitViewOptions={{ maxZoom: 1, minZoom: WALL_FIT_MIN_ZOOM, padding: FIT_PADDING }}
              onInit={(instance) => {
                flow.current = instance as unknown as ReactFlowInstance<Node, Edge>;
                setZoom(instance.getZoom());
                fit();
              }}
              onMove={(_event, viewport) => setZoom(viewport.zoom)}
              minZoom={0.2}
              zoomOnDoubleClick={false}
              proOptions={{ hideAttribution: true }}
              onNodeClick={(_event, item) => {
                setMenu(null);
                if (!item.id.startsWith('group:')) setSelected({ kind: 'node', id: item.id });
              }}
              onEdgeClick={(_event, item) => {
                setMenu(null);
                setSelected({ kind: 'edge', id: item.id });
              }}
              onSelectionChange={onSelectionChange}
              onPaneClick={() => {
                setSelected(null);
                setMenu(null);
              }}
              onNodeContextMenu={(event, item) => (item.id.startsWith('group:') ? event.preventDefault() : opened(event, { on: 'node', id: item.id }))}
              onEdgeContextMenu={(event, item) => opened(event, { on: 'edge', id: item.id })}
              onPaneContextMenu={(event) => opened(event as React.MouseEvent, { on: 'pane' })}
              onMoveStart={(event) => {
                setHover(null);
                // Only when the user moves the view: the view fitting again by itself (a right-click chooses the node, the
                // side column opens and the canvas narrows) must not close the menu it just opened.
                if (event) setMenu(null);
              }}
              onNodeMouseEnter={(event, item) => {
                const box = canvas.current?.getBoundingClientRect();
                const at = (event.currentTarget as HTMLElement).getBoundingClientRect();
                if (box && !item.id.startsWith('group:')) setHover({ id: item.id, x: at.left - box.left, y: at.bottom - box.top + 6 });
              }}
              onNodeMouseLeave={() => setHover(null)}
              onNodeDragStart={() => setHover(null)}
              snapToGrid
              snapGrid={[SNAP, SNAP]}
              onNodeDrag={(_event, item) => !item.id.startsWith('group:') && setDragging((current) => ({ ...current, [item.id]: item.position }))}
              onNodeDragStop={(_event, item) => {
                if (item.id.startsWith('group:')) return;
                // A node the user moved is pinned.
                void change([{ op: 'place', positions: { [item.id]: { x: Math.round(item.position.x), y: Math.round(item.position.y), pinned: true } } }], 'moved').then(() => setDragging((current) => {
                  const next = { ...current };
                  delete next[item.id];
                  return next;
                }));
              }}
              onConnect={(connection: Connection) => connection.source && connection.target && !connection.source.startsWith('group:') && !connection.target.startsWith('group:') && void change([{ op: 'add_edge', from: connection.source, to: connection.target }])}
            >
              <Background gap={SNAP} />
              <Controls showInteractive={false} />
              <MiniMap className="sysmap__minimap" style={{ width: MINI_SIZE.width, height: MINI_SIZE.height }} pannable zoomable ariaLabel={t('name.sysmap.minimap')} nodeClassName={(item) => (item.id.startsWith('group:') ? 'sysmap__mini--group' : `sysmap__mini--${(item.data as MapNodeData).kind}`)} />
            </ReactFlow>
            {hover && !menu && <HoverCard map={map} id={hover.id} x={hover.x} y={hover.y} />}
            {menu && (
              <div
                className="moremenu__list sysmap__menu"
                role="menu"
                data-testid="system-map-menu"
                data-on={menu.on}
                ref={menuBox}
                style={{ left: menu.x, top: menu.y }}
                onKeyDown={(event) => {
                  if (event.key !== 'ArrowDown' && event.key !== 'ArrowUp') return;
                  event.preventDefault();
                  const items = [...(menuBox.current?.querySelectorAll<HTMLButtonElement>('[role="menuitem"]') ?? [])];
                  const now = items.indexOf(document.activeElement as HTMLButtonElement);
                  const next = event.key === 'ArrowDown' ? (now + 1) % items.length : (now - 1 + items.length) % items.length;
                  items[next]?.focus();
                }}
              >
                {menuItems().map((item) => (
                  <button
                    key={item.testId}
                    type="button"
                    className={item.danger ? 'moremenu__danger' : undefined}
                    role="menuitem"
                    data-testid={item.testId}
                    onClick={() => {
                      closeMenu();
                      item.onPick();
                    }}
                  >
                    {item.label}
                  </button>
                ))}
              </div>
            )}
          </div>
          {/* The side column: four tabs; something chosen takes its place, with 回到清單 above it. */}
          <aside className="sysmap__side wallside__column">
            <div className="walltabs" role="tablist" aria-label={t('name.sysmap')}>
              {(
                [
                  ['check', 'system-map-check-toggle', `${t('name.wb.tab.check')} (${gapTotal})`],
                  ['terms', 'system-map-terms-toggle', t('name.sysmap.terms', { n: map.terms.length })],
                  ['refs', 'wall-tab-refs', t('name.wb.tab.refs')],
                  ['changes', 'system-map-changes-toggle', `${t('name.wb.tab.changes')} (${changes.length})`],
                ] as const
              ).map(([one, testId, words]) => (
                <button key={one} type="button" role="tab" className="walltabs__tab" data-testid={testId} aria-selected={!chosen && tab === one} onClick={() => (setSelected(null), setTab(one))}>
                  {words}
                </button>
              ))}
            </div>
            {chosen && (
              <div className="wallside__head">
                <h4>{chosenHead}</h4>
                <button type="button" className="button" data-testid="wall-back-to-list" onClick={() => setSelected(null)}>
                  {t('do.wb.backToList')}
                </button>
              </div>
            )}
            {card?.kind === 'ref' && <RefCardSide client={client} node={card} onOpenArt={() => card.card?.kind === 'ref' && card.card.boardId !== '' && onOpenArtBoard?.(card.card.boardId)} onTakeOff={() => void change([{ op: 'remove_node', id: card.id }]).then(() => setSelected(null))} />}
            {card?.kind === 'napkin' && card.napkinId && <NapkinCardSide client={client} node={card} onOpen={() => onOpenNapkin(card.napkinId)} onTakeOff={() => void change([{ op: 'remove_node', id: card.id }]).then(() => setSelected(null))} />}
            {node && !card && <NodeEditor key={`${node.id}-${map.version}`} client={client} projectId={project.id} node={node} onChange={change} onEnter={onOpen} onTopic={() => void client.makeTopicFromNode(node.id).then(load).catch((error) => setProblem(failureText(error)))} onProblem={setProblem} />}
            {node && node.kind === 'node' && <TalkSection key={`${node.id}-${node.talk.count}-${node.talk.for}-${node.talk.against}`} client={client} nodeId={node.id} onProblem={setProblem} />}
            {edge && (
              <div className="board__entryForm" data-testid="system-map-edge">
                <EdgeLabel key={`${edge.id}-${map.version}`} value={edge.label} onSave={(value) => void change([{ op: 'update_edge', id: edge.id, label: value }])} />
                <span className="board__row" role="group" aria-label={t('name.sysmap.edgeKind')}>
                  {(['flow', 'influence'] as const).map((kind) => (
                    <button key={kind} className="button" data-testid={`system-map-edge-${kind}`} aria-pressed={edge.kind === kind} onClick={() => void change([{ op: 'update_edge', id: edge.id, kind, sign: kind === 'flow' ? '' : edge.sign }])}>
                      {t(`name.sysmap.edgeKind.${kind}` as MessageKey)}
                    </button>
                  ))}
                </span>
                {edge.kind === 'influence' && (
                  <span className="board__row" role="group" aria-label={t('name.sysmap.sign')}>
                    {(['+', '-', ''] as const).map((sign) => (
                      <button key={sign || 'none'} className="button" data-testid={`system-map-sign-${sign === '+' ? 'plus' : sign === '-' ? 'minus' : 'none'}`} aria-pressed={edge.sign === sign} onClick={() => void change([{ op: 'update_edge', id: edge.id, sign }])}>
                        {t(sign === '+' ? 'name.sysmap.sign.plus' : sign === '-' ? 'name.sysmap.sign.minus' : 'name.sysmap.sign.none')}
                      </button>
                    ))}
                  </span>
                )}
                <button className="button button--quiet" onClick={() => void change([{ op: 'remove_edge', id: edge.id }]).then(() => setSelected(null))}>{t('do.sysmap.removeEdge')}</button>
              </div>
            )}
            {!chosen && tab === 'terms' && <TermsSection key={map.version} terms={map.terms} onChange={change} />}
            {!chosen && tab === 'refs' && <RefsTab client={client} projectId={project.id} onWall={onWall} onPut={(refId) => void putRef(refId, null)} />}
            {!chosen && tab === 'check' && (
              <div className="sysmap__check" data-testid="system-map-check">
                {gapTotal === 0 && <p className="board__small">{t('say.sysmap.checkNone')}</p>}
                {/* The one start and the one end are shown for the reader, not counted; the rest are gaps. */}
                {(['start', 'end', 'manyStarts', 'manyEnds', 'alone'] as const).map((part) =>
                  gaps[part].length === 0 ? null : (
                    <section key={part} data-testid={`system-map-check-${part}`} data-gap={part === 'start' || part === 'end' ? 'no' : 'yes'}>
                      <h4>{t(`name.sysmap.check.${part}` as MessageKey)}</h4>
                      <ul className="sysmap__checkList">
                        {gaps[part].map((id) => (
                          <li key={id}>
                            <button className="button button--quiet" data-testid="system-map-check-item" data-id={id} onClick={() => goTo(id)}>
                              {map.nodes.find((item) => item.id === id)?.label}
                            </button>
                          </li>
                        ))}
                      </ul>
                    </section>
                  ),
                )}
              </div>
            )}
            {!chosen && tab === 'changes' && (
              <ol className="board__history" data-testid="system-map-changes">
                {changes.map((item) => (
                  <li key={item.id} data-testid="system-map-change" data-author={item.authorKind}>
                    v{item.version} · {item.authorKind === 'member' ? item.authorName : t('name.team.you')} · {new Date(item.at).toLocaleString()} · {describe(item)}
                    {item.reverted ? (
                      <span className="board__small"> · {t('say.sysmap.reverted')}</span>
                    ) : (
                      <button className="button button--quiet" data-testid="system-map-revert" onClick={() => void client.revertMapChange(item.id).then(load).catch((error) => setProblem(failureText(error)))}>
                        {t('do.sysmap.revert')}
                      </button>
                    )}
                  </li>
                ))}
              </ol>
            )}
          </aside>
        </div>
      </section>
    </WallContext.Provider>
  );
}

/** "added 2 nodes, 1 edge" and the like, for the list of changes. */
function describe(change: SystemMapChange): string {
  if (change.why === 'auto-arrange') return t('say.sysmap.change.arranged');
  if (change.why === 'moved') return t('say.sysmap.change.moved');
  if (change.why === 'open a board under it') return t('say.sysmap.change.child');
  if (change.why === 'template') return t('say.sysmap.change.addNode', { count: change.ops.filter((item) => item.op === 'add_node').length });
  if (change.why.startsWith('revert v')) return t('say.sysmap.change.reverted', { version: change.why.slice(8) });
  const count = (op: string) => change.ops.filter((item) => item.op === op).length;
  const groups = count('add_group') + count('update_group') + count('remove_group') + count('restore_group');
  const terms = count('add_term') + count('update_term') + count('remove_term') + count('restore_term');
  const parts = [
    count('add_node') && t('say.sysmap.change.addNode', { count: count('add_node') }),
    count('add_edge') && t('say.sysmap.change.addEdge', { count: count('add_edge') }),
    count('update_node') + count('update_edge') + count('set_scrap') && t('say.sysmap.change.update', { count: count('update_node') + count('update_edge') + count('set_scrap') }),
    count('remove_node') + count('remove_edge') && t('say.sysmap.change.remove', { count: count('remove_node') + count('remove_edge') }),
    groups && t('say.sysmap.change.group', { count: groups }),
    terms && t('say.sysmap.change.term', { count: terms }),
    count('adopt_sticky') && t('say.sysmap.change.adopt', { count: count('adopt_sticky') }),
  ].filter(Boolean);
  return [parts.join('、'), change.why].filter(Boolean).join(' · ');
}

function EdgeLabel({ value, onSave }: { value: string; onSave(value: string): void }) {
  const [text, setText] = useState(value);
  return (
    <span className="board__row">
      <input className="input board__grow" maxLength={80} value={text} onChange={(event) => setText(event.target.value)} />
      <button className="button" disabled={text === value} onClick={() => onSave(text)}>{t('do.bench.save')}</button>
    </span>
  );
}

function NodeEditor({ client, projectId, node, onChange, onEnter, onTopic, onProblem }: { client: ApiClient; projectId: string; node: SystemMapNode; onChange(ops: Array<Record<string, unknown>>): Promise<unknown>; onEnter(mapId: string): void; onTopic(): void; onProblem(text: string): void }) {
  const [label, setLabel] = useState(node.label);
  const [tag, setTag] = useState(node.tag);
  const [note, setNote] = useState(node.note);
  const [paths, setPaths] = useState(node.paths.join(', '));
  return (
    <div className="board__entryForm" data-testid="system-map-node">
      <h4>{t(node.kind === 'sticky' ? 'name.sysmap.stickyDefault' : node.kind === 'text' ? 'name.sysmap.textDefault' : 'name.sysmap.node')}</h4>
      <input className="input" data-testid="system-map-edit-label" maxLength={80} value={label} autoFocus onChange={(event) => setLabel(event.target.value)} />
      {node.kind === 'node' && <input className="input" maxLength={40} placeholder={t('name.sysmap.tag')} value={tag} onChange={(event) => setTag(event.target.value)} />}
      {node.kind !== 'text' && <textarea className="input" rows={3} maxLength={1000} placeholder={t('name.sysmap.note')} value={note} onChange={(event) => setNote(event.target.value)} />}
      {node.kind === 'node' && <input className="input" placeholder={t('name.sysmap.paths')} value={paths} onChange={(event) => setPaths(event.target.value)} />}
      {node.shape === 'card' && (
        <div className="sysmap__icons" role="group" aria-label={t('name.sysmap.icon')} data-testid="system-map-icons">
          {ICONS.map((icon) => (
            <button key={icon} className="button button--quiet sysmap__iconPick" data-testid="system-map-icon" data-icon={icon} aria-pressed={node.icon === icon} title={t(`name.sysmap.icon.${icon}` as MessageKey)} aria-label={t(`name.sysmap.icon.${icon}` as MessageKey)} onClick={() => void onChange([{ op: 'update_node', id: node.id, icon }])}>
              <Sticker shape={icon} w={26} h={22} fill={node.icon === icon ? 'var(--gold)' : 'var(--ivory)'} />
            </button>
          ))}
        </div>
      )}
      <span className="board__row">
        <button className="button button--primary" data-testid="system-map-save-node" onClick={() => void onChange([{ op: 'update_node', id: node.id, label, tag, note, paths: paths.split(',').map((item) => item.trim()).filter(Boolean) }])}>{t('do.bench.save')}</button>
        {node.pinned && <button className="button button--quiet" data-testid="system-map-unpin" onClick={() => void onChange([{ op: 'place', positions: { [node.id]: { pinned: false } } }])}>{t('do.sysmap.unpin')}</button>}
        {node.kind === 'node' && !node.topicId && <button className="button button--quiet" data-testid="system-map-make-topic" onClick={onTopic}>{t('do.sysmap.makeTopic')}</button>}
        {node.kind === 'node' && (
          <button className="button button--quiet" data-testid="system-map-open-board" onClick={() => void client.openMapChild(node.id).then((done) => onEnter(done.mapId)).catch((error) => onProblem(failureText(error)))}>
            {node.childMapId ? t('do.sysmap.enterBoard') : t('do.sysmap.openBoard')}
          </button>
        )}
        <button className="button button--quiet" onClick={() => void onChange([{ op: 'remove_node', id: node.id }])}>{t('do.sysmap.removeNode')}</button>
      </span>
      {node.kind === 'node' && <ScrapLink client={client} projectId={projectId} node={node} onChange={onChange} onProblem={onProblem} />}
    </div>
  );
}

/**
 * A node's scrap link: "連到紙片…" picks one of this project's scraps in 點子 (the new Bench only); the link shows as
 * "紙片：{name}" with "拿掉紙片連結". Core checks the scrap is in this project.
 */
function ScrapLink({ client, projectId, node, onChange, onProblem }: { client: ApiClient; projectId: string; node: SystemMapNode; onChange(ops: Array<Record<string, unknown>>): Promise<unknown>; onProblem(text: string): void }) {
  const [piles, setPiles] = useState<BenchBoard['piles'] | null>(null);
  const pick = () => void client.bench(projectId).then((board) => setPiles(board.piles)).catch((error) => onProblem(failureText(error)));
  const choose = (scrapId: string) => {
    if (!scrapId) return;
    setPiles(null);
    void onChange([{ op: 'set_scrap', id: node.id, scrap_id: scrapId }]);
  };
  const scraps = piles?.flatMap((pile) => pile.scraps) ?? [];
  return (
    <div className="board__row" data-testid="wall-scrap-link">
      {node.scrap && (
        <span className={`board__chip${node.scrap.gone ? ' board__chip--alert' : ''}`} data-testid="wall-scrap-name">
          {node.scrap.gone ? t('say.wb.scrapGone') : t('say.wb.scrapLink', { name: node.scrap.title })}
        </span>
      )}
      {piles === null && (
        <button type="button" className="button button--quiet" data-testid="wall-link-scrap" onClick={pick}>
          {t('do.wb.linkScrap')}
        </button>
      )}
      {piles !== null && scraps.length === 0 && <span className="form__hint" data-testid="wall-no-scraps">{t('say.wb.noScraps')}</span>}
      {piles !== null && scraps.length > 0 && (
        <select className="input" data-testid="wall-scrap-pick" aria-label={t('name.wb.pickScrap')} defaultValue="" autoFocus onChange={(event) => choose(event.target.value)} onBlur={() => setPiles(null)}>
          <option value="" disabled>
            {t('name.wb.pickScrap')}
          </option>
          {piles.filter((pile) => pile.scraps.length > 0).map((pile) => (
            <optgroup key={pile.id} label={pile.name}>
              {pile.scraps.map((scrap) => (
                <option key={scrap.id} value={scrap.id} disabled={scrap.id === node.scrapId}>
                  {scrap.title || t('say.wb.untitledScrap')}
                </option>
              ))}
            </optgroup>
          ))}
        </select>
      )}
      {node.scrap && (
        <button type="button" className="button button--quiet" data-testid="wall-unlink-scrap" onClick={() => void onChange([{ op: 'set_scrap', id: node.id, scrap_id: null }])}>
          {t('do.wb.unlinkScrap')}
        </button>
      )}
    </div>
  );
}

/** Talk and votes on a node (batch 2 rest 2): not changes to the map, so not undone with Ctrl+Z. */
function TalkSection({ client, nodeId, onProblem }: { client: ApiClient; nodeId: string; onProblem(text: string): void }) {
  const [talk, setTalk] = useState<MapNodeTalk | null>(null);
  const [text, setText] = useState('');
  useEffect(() => void client.mapNodeTalk(nodeId).then(setTalk).catch((error) => onProblem(failureText(error))), [client, nodeId, onProblem]);
  if (!talk) return null;
  const mine = talk.votes.find((one) => one.voterKind === 'user')?.vote;
  const names = (vote: 'for' | 'against') => talk.votes.filter((one) => one.vote === vote).map((one) => (one.voterKind === 'user' ? t('name.team.you') : one.voterName)).join('、');
  const vote = (choice: 'for' | 'against') => void client.voteMapNode(nodeId, mine === choice ? 'none' : choice).then(setTalk).catch((error) => onProblem(failureText(error)));
  return (
    <section className="board__entryForm sysmap__talk" data-testid="system-map-talk">
      <h4>{t('name.sysmap.talk')}</h4>
      <span className="board__row" role="group" aria-label={t('name.sysmap.talk')}>
        {(['for', 'against'] as const).map((choice) => (
          <button key={choice} className="button" data-testid={`system-map-vote-${choice}`} aria-pressed={mine === choice} onClick={() => vote(choice)}>
            {t(choice === 'for' ? 'do.sysmap.voteFor' : 'do.sysmap.voteAgainst')} {talk.votes.filter((one) => one.vote === choice).length}
          </button>
        ))}
      </span>
      {names('for') && <p className="board__small" data-testid="system-map-voted-for">{t('say.sysmap.votedFor', { names: names('for') })}</p>}
      {names('against') && <p className="board__small" data-testid="system-map-voted-against">{t('say.sysmap.votedAgainst', { names: names('against') })}</p>}
      <ol className="sysmap__talkList">
        {talk.items.map((item) => (
          <li key={item.id} data-testid="system-map-talk-item" data-author={item.authorKind}>
            <span className="board__small">{item.authorKind === 'user' ? t('name.team.you') : item.authorName} · {new Date(item.at).toLocaleString()}</span>
            <p>{item.text}</p>
            {item.authorKind === 'user' && (
              <button className="button button--quiet" data-testid="system-map-talk-remove" onClick={() => void client.removeMapTalk(item.id).then(() => client.mapNodeTalk(nodeId)).then(setTalk).catch((error) => onProblem(failureText(error)))}>
                {t('do.delete')}
              </button>
            )}
          </li>
        ))}
      </ol>
      <textarea className="input" data-testid="system-map-talk-text" rows={2} maxLength={500} value={text} onChange={(event) => setText(event.target.value)} />
      <button className="button" data-testid="system-map-talk-send" disabled={text.trim() === ''} onClick={() => void client.addMapNodeTalk(nodeId, text.trim()).then((next) => { setText(''); setTalk(next); }).catch((error) => onProblem(failureText(error)))}>
        {t('do.message.send')}
      </button>
    </section>
  );
}

/** The map's terms (batch 2 rest 3): added, changed and removed as changes to the map, so Ctrl+Z takes them back. */
function TermsSection({ terms, onChange }: { terms: SystemMapTerm[]; onChange(ops: Array<Record<string, unknown>>): Promise<unknown> }) {
  const [word, setWord] = useState('');
  const [meaning, setMeaning] = useState('');
  const [editing, setEditing] = useState<{ id: string; word: string; meaning: string } | null>(null);
  return (
    <div className="sysmap__terms" data-testid="system-map-terms">
      <ul className="sysmap__checkList">
        {terms.map((term) =>
          editing?.id === term.id ? (
            <li key={term.id} className="board__entryForm">
              <input className="input" maxLength={40} aria-label={t('name.sysmap.term.word')} value={editing.word} onChange={(event) => setEditing({ ...editing, word: event.target.value })} />
              <textarea className="input" rows={2} maxLength={300} aria-label={t('name.sysmap.term.meaning')} value={editing.meaning} onChange={(event) => setEditing({ ...editing, meaning: event.target.value })} />
              <span className="board__row">
                <button className="button button--primary" data-testid="system-map-term-save" disabled={editing.word.trim() === ''} onClick={() => void onChange([{ op: 'update_term', id: term.id, word: editing.word.trim(), meaning: editing.meaning.trim() }]).then(() => setEditing(null))}>{t('do.bench.save')}</button>
                <button className="button button--quiet" onClick={() => setEditing(null)}>{t('do.wiki.cancel')}</button>
              </span>
            </li>
          ) : (
            <li key={term.id} data-testid="system-map-term" data-word={term.word}>
              <strong>{term.word}</strong> <span className="board__small">{term.meaning}</span>
              <span className="board__row">
                <button className="button button--quiet" data-testid="system-map-term-edit" onClick={() => setEditing({ id: term.id, word: term.word, meaning: term.meaning })}>{t('do.wiki.edit')}</button>
                <button className="button button--quiet" data-testid="system-map-term-remove" onClick={() => void onChange([{ op: 'remove_term', id: term.id }])}>{t('do.delete')}</button>
              </span>
            </li>
          ),
        )}
      </ul>
      <input className="input" data-testid="system-map-term-word" maxLength={40} placeholder={t('name.sysmap.term.word')} value={word} onChange={(event) => setWord(event.target.value)} />
      <textarea className="input" data-testid="system-map-term-meaning" rows={2} maxLength={300} placeholder={t('name.sysmap.term.meaning')} value={meaning} onChange={(event) => setMeaning(event.target.value)} />
      <button className="button" data-testid="system-map-term-add" disabled={word.trim() === ''} onClick={() => void onChange([{ op: 'add_term', word: word.trim(), meaning: meaning.trim() }]).then((done) => { if (done) { setWord(''); setMeaning(''); } })}>
        {t('do.sysmap.add')}
      </button>
    </div>
  );
}
