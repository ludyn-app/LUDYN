import { createHold, HOLD_LIMIT_MS, type Hold } from './stamp-map-hold.ts';
import { applyNodeChanges, BaseEdge, Controls, getStraightPath, getViewportForBounds, Handle, Position, ReactFlow, useInternalNode, type Edge, type EdgeProps, type InternalNode, type Node, type NodeChange, type NodeProps, type ReactFlowInstance } from '@xyflow/react';
import '@xyflow/react/dist/style.css';
import logoUrl from '@assets/branding/logo.png';
import { memo, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import type { DeskItem, JournalStamp, Line, Member, Project, Quest, Role, ServiceMember, WaitingCard } from '../shared/api-types.ts';
import type { ApiClient } from './api.ts';
import type { LiveData } from './data.ts';
import { t, type MessageKey } from './i18n.ts';
import { MemberStamp } from './Lineup.tsx';
import { motionOff } from './motion.ts';
import { useSettledAfterRelease } from './pointer.ts';
import { deskOf, holderKey } from './quest-holder.ts';
import { ServiceFace } from './Service.tsx';
import { Face, formatDuration, shownSituation } from './ui.tsx';
import { BOSS, placesOf, STAMP_MAP_DAYS, tiesOf } from './stamp-map-data.ts';

/** How long the map takes to move when people come or go (measured). */
const MOVE_MS = 200;
/** Presses are held at most this long: a movement that never ends (a hidden window, a stream of arrivals) cannot keep
 * the map from being pressed. */

// The stamp map (#34): who has had dealings with whom, drawn from the stamps the quests already carry. You are in the
// middle, the members around you in the lineup's order; a line is the stamps between two people in the last 7 days.
// Built only from data the product already has: no new tracking. The name, decided on 2026-11-22, lives in this
// file's names, the stampmap CSS prefix, the stamp-map test ids and the name.stampMap* strings, so that it can be
// changed in a few places.

type NeedKind = 'question' | 'permission' | 'request' | 'reply' | 'gate' | 'turned-in';

interface PersonData extends Record<string, unknown> {
  member: Member | null;
  /** A service member: it holds quests like a member and has no terminal. Both null: you. */
  service: ServiceMember | null;
  avatar: string;
  /** The member's own picture key, for a face whose expression follows the member (none for you). */
  roleAvatar?: string;
  needs: Array<{ kind: NeedKind; since: string }>;
  quests: Quest[];
  now: number;
  onOpen(): void;
  onOpenQuest(questId: string): void;
}

const PersonNode = memo(function PersonNode({ data }: NodeProps<Node<PersonData>>) {
  const { member, service, needs, quests, now } = data;
  const name = (member ?? service)?.name;
  const situation = member ? shownSituation(member) : null;
  const turnMs = member?.now.turn ? now - Date.parse(member.now.turn.startedAt) : null;
  const first = needs[0];
  return (
    <div className="stampmap__person" data-testid="stamp-map-node" data-member={member?.id ?? service?.id ?? BOSS} data-needs={needs.length > 0} data-situation={situation ?? (service ? 'service' : 'boss')}>
      <Handle type="target" position={Position.Top} className="stampmap__handle" isConnectable={false} />
      <Handle type="source" position={Position.Bottom} className="stampmap__handle" isConnectable={false} />
      <button className="stampmap__open nodrag" data-testid="stamp-map-open" onClick={data.onOpen} aria-label={name !== undefined ? t('do.stampMap.open', { name }) : t('name.stampMap.you')}>
        {member ? <Face avatar={data.roleAvatar} situation={situation ?? undefined} className="stampmap__face" /> : service ? <ServiceFace service={service} /> : <img className="stampmap__face" src={data.avatar} alt="" />}
        <span className="stampmap__name">{name ?? t('name.stampMap.you')}</span>
        {service && (
          <span>
            <span className="svctag">{t('name.service.tag')}</span>
          </span>
        )}
        {member && situation && <MemberStamp situation={needs.length > 0 && situation !== 'asking' ? 'asking' : situation} name={member.name} />}
        {turnMs !== null && <span className="stampmap__time">{formatDuration(turnMs)}</span>}
        {first && (
          <span className="stampmap__need" data-testid="stamp-map-need" data-kind={first.kind}>
            {t(`say.stampMap.need.${first.kind}` as MessageKey)} · {formatDuration(now - Date.parse(first.since))}
          </span>
        )}
      </button>
      {quests.length > 0 && (
        <ul className="stampmap__quests" data-testid="stamp-map-quests">
          {quests.slice(0, 3).map((quest) => (
            <li key={quest.id}>
              <button className="stampmap__quest nodrag" data-testid="stamp-map-quest" data-quest={quest.id} title={quest.title} onClick={() => data.onOpenQuest(quest.id)}>
                {quest.title}
              </button>
            </li>
          ))}
          {quests.length > 3 && <li className="stampmap__more">{t('say.stampMap.more', { count: quests.length - 3 })}</li>}
        </ul>
      )}
    </div>
  );
});

const nodeTypes = { person: PersonNode };

/** Where the line from a node's centre towards a point leaves the node's box. */
function edgeOfBox(node: InternalNode, towards: { x: number; y: number }): { x: number; y: number } {
  const width = node.measured.width ?? 0;
  const height = node.measured.height ?? 0;
  const cx = node.internals.positionAbsolute.x + width / 2;
  const cy = node.internals.positionAbsolute.y + height / 2;
  const dx = towards.x - cx;
  const dy = towards.y - cy;
  if (dx === 0 && dy === 0) return { x: cx, y: cy };
  const scale = Math.min(width / 2 / Math.abs(dx || 1e-9), height / 2 / Math.abs(dy || 1e-9));
  return { x: cx + dx * scale, y: cy + dy * scale };
}

const centreOf = (node: InternalNode) => ({ x: node.internals.positionAbsolute.x + (node.measured.width ?? 0) / 2, y: node.internals.positionAbsolute.y + (node.measured.height ?? 0) / 2 });

/** The arrowhead (the direction must show at a glance at 100%): length, half width, gap. */
export const ARROW = { length: 16, halfWidth: 8, gap: 5 };

/**
 * A straight line from one person to the other, between the edges of their cards (no bent lines), ending in an
 * arrowhead drawn here: a fixed size, its tip a few pixels off the card it points at, so no card covers it.
 */
function TieEdge({ id, source, target, label, interactionWidth, style }: EdgeProps) {
  const from = useInternalNode(source);
  const to = useInternalNode(target);
  if (!from || !to) return null;
  const start = edgeOfBox(from, centreOf(to));
  const edge = edgeOfBox(to, centreOf(from));
  const length = Math.hypot(edge.x - start.x, edge.y - start.y) || 1;
  const ux = (edge.x - start.x) / length;
  const uy = (edge.y - start.y) / length;
  const tip = { x: edge.x - ux * ARROW.gap, y: edge.y - uy * ARROW.gap };
  const base = { x: tip.x - ux * ARROW.length, y: tip.y - uy * ARROW.length };
  const head = `M ${tip.x},${tip.y} L ${base.x - uy * ARROW.halfWidth},${base.y + ux * ARROW.halfWidth} L ${base.x + uy * ARROW.halfWidth},${base.y - ux * ARROW.halfWidth} Z`;
  const [path, labelX, labelY] = getStraightPath({ sourceX: start.x, sourceY: start.y, targetX: base.x, targetY: base.y });
  return (
    <>
      <BaseEdge id={id} path={path} labelX={labelX} labelY={labelY} label={label} interactionWidth={interactionWidth} style={style} />
      <path className="stampmap__arrow" data-testid="stamp-map-arrow" d={head} />
    </>
  );
}

const edgeTypes = { tie: TieEdge };

/** "Just now", "5 min ago", "3 h ago", "2 days ago". */
function agoText(ms: number): string {
  const minutes = Math.floor(ms / 60_000);
  if (minutes < 1) return t('say.stampMap.agoNow');
  if (minutes < 60) return t('say.stampMap.agoMinutes', { count: minutes });
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return t('say.stampMap.agoHours', { count: hours });
  return t('say.stampMap.agoDays', { count: Math.floor(hours / 24) });
}

interface Props {
  client: ApiClient;
  data: LiveData;
  project: Project;
  members: Member[];
  services: ServiceMember[];
  onOpenService(service: ServiceMember): void;
  roles: Role[];
  quests: Quest[];
  desk: DeskItem[];
  lines: Line[];
  now: number;
  /** Takes the user to a member: the same place as the member card in the lineup. */
  onGoTo(memberId: string): void;
  /** Opens the Quest Log at one quest. */
  onOpenQuest(questId: string): void;
}

export function StampMap({ client, data, project, members, services, onOpenService, roles, quests, desk, lines, now, onGoTo, onOpenQuest }: Props) {
  const [stamps, setStamps] = useState<JournalStamp[]>([]);
  const [waiting, setWaiting] = useState<WaitingCard[]>([]);
  const [openTie, setOpenTie] = useState<string | null>(null);

  // The stamps of the last 7 days, read again whenever a quest changes (a new stamp comes with that).
  useEffect(() => {
    let current = true;
    let timer: ReturnType<typeof setTimeout> | null = null;
    const load = () => {
      const until = new Date(Date.now() + 60_000).toISOString();
      const from = new Date(Date.now() - STAMP_MAP_DAYS * 86_400_000).toISOString();
      void client
        .getJournal(from, until)
        .then((journal) => current && setStamps(journal.items.filter((stamp) => stamp.projectId === project.id)))
        .catch(() => undefined);
      void client
        .listWaitingCards()
        .then((cards) => current && setWaiting(cards))
        .catch(() => undefined);
    };
    load();
    const stop = data.onEvent((event) => {
      if (event.topic !== 'quest.changed' && event.topic !== 'sheet.changed') return;
      if (timer) clearTimeout(timer);
      timer = setTimeout(load, 150);
    });
    return () => {
      current = false;
      if (timer) clearTimeout(timer);
      stop();
    };
  }, [client, data.onEvent, data.connection, project.id]);

  // Positions follow the member list only (then the service members), and never change under a held mouse button.
  const memberKey = useSettledAfterRelease([...members, ...services].map((one) => one.id).join(' '));
  const places = useMemo(() => placesOf(memberKey === '' ? [] : memberKey.split(' ')), [memberKey]);
  // Where each card is drawn now: on its place, or on the way there while the map moves.
  const [drawn, setDrawn] = useState<Map<string, { x: number; y: number }>>(() => new Map(places));

  const people = useMemo(() => new Set([BOSS, ...members.map((member) => member.id), ...services.map((service) => service.id)]), [members, services]);
  const ties = useMemo(() => tiesOf(stamps, people), [stamps, people]);

  const needsOf = (memberId: string): PersonData['needs'] => {
    const member = members.find((one) => one.id === memberId);
    const list: PersonData['needs'] = [];
    if (member?.now.question) list.push({ kind: 'question', since: member.now.question.since });
    for (const card of waiting) {
      if (card.memberId === memberId) list.push({ kind: card.item.kind === 'permission' ? 'permission' : 'request', since: card.item.createdAt });
    }
    for (const item of deskOf(desk, memberId)) list.push({ kind: item.kind as NeedKind, since: item.createdAt });
    return list;
  };
  const inHandOf = (id: string) => quests.filter((quest) => holderKey(quest) === id && quest.acceptedAt === null && quest.projectId === project.id);

  const computed: Array<Node<PersonData>> = [
    {
      id: BOSS,
      type: 'person',
      position: drawn.get(BOSS) ?? places.get(BOSS) ?? { x: 0, y: 0 },
      data: { member: null, service: null, avatar: logoUrl, needs: [], quests: inHandOf(BOSS), now, onOpen: () => undefined, onOpenQuest },
      draggable: false,
    },
    ...members.map((member) => ({
      id: member.id,
      type: 'person',
      position: drawn.get(member.id) ?? places.get(member.id) ?? { x: 0, y: 0 },
      data: {
        member,
        service: null,
        avatar: '',
        roleAvatar: roles.find((role) => role.id === member.roleId)?.avatar,
        needs: needsOf(member.id),
        quests: inHandOf(member.id),
        now,
        onOpen: () => onGoTo(member.id),
        onOpenQuest,
      },
      draggable: false,
    })),
    ...services.map((service) => ({
      id: service.id,
      type: 'person',
      position: drawn.get(service.id) ?? places.get(service.id) ?? { x: 0, y: 0 },
      data: { member: null, service, avatar: '', needs: needsOf(service.id), quests: inHandOf(service.id), now, onOpen: () => onOpenService(service), onOpenQuest },
      draggable: false,
    })),
  ];

  // React Flow measures the nodes and keeps the sizes on them: the nodes live in state, each new drawing keeps the sizes
  // measured so far (otherwise every redraw hides them until measured again).
  const [nodes, setNodes] = useState<Array<Node<PersonData>>>([]);
  const signature = JSON.stringify(computed.map((one) => [one.id, one.position, one.data.needs, one.data.quests.map((quest) => quest.id), one.data.member?.now, one.data.member?.name, one.data.service?.name, one.data.service?.role]));
  // A layout effect, not a passive one: a new card goes into the map in the same synchronous update as the hold that
  // its arrival starts (the movement's layout effect, below), so no click can be handled between the two (the +0 ms
  // press of #48's smoke-all).
  useLayoutEffect(() => {
    setNodes((previous) => computed.map((one) => {
      const old = previous.find((candidate) => candidate.id === one.id);
      return old ? { ...one, measured: old.measured, width: old.width, height: old.height } : one;
    }));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [signature, now]);
  const onNodesChange = (changes: Array<NodeChange<Node<PersonData>>>) => setNodes((current) => applyNodeChanges(changes, current));

  const nameOf = (id: string | null) => (id === null ? '' : id === BOSS ? t('name.stampMap.you') : ([...members, ...services].find((one) => one.id === id)?.name ?? id));
  const edges: Edge[] = ties.map((tie) => {
    const weight = tie.stamps.length >= 6 ? 3 : tie.stamps.length >= 3 ? 2 : 1;
    return {
      id: tie.key,
      source: tie.from,
      target: tie.to,
      type: 'tie',
      label: agoText(Math.max(0, now - Date.parse(tie.at))),
      ariaLabel: `${nameOf(tie.from)} → ${nameOf(tie.to)}`,
      className: `stampmap__tie stampmap__tie--${weight}${tie.key === openTie ? ' stampmap__tie--open' : ''}`,
      interactionWidth: 18,
      focusable: true,
    };
  });

  const tie = ties.find((one) => one.key === openTie) ?? null;
  // The view fits everyone again when people come or go (after a release) and when the stamps panel opens or closes.
  const flow = useRef<ReactFlowInstance<Node<PersonData>, Edge> | null>(null);
  const panelOpen = tie !== null;
  const flowRef = useRef<HTMLDivElement>(null);
  // While the map moves, presses on it are held: a press aimed at a card where it was must not land on another card or
  // button. The ref is read by the capture handlers; the state draws data-moving.
  const movingRef = useRef(false);
  const [moving, setMoving] = useState(false);
  const [released, setReleased] = useState(0);
  // One hold for an unbroken run of movements: a movement that begins while another is under way continues the same
  // count instead of starting again, so the limit counts from when holding began. The limit is a timer, and also
  // checked against the time that really passed whenever a press comes (stamp-map-hold.ts): a timer can fire late when
  // the page is busy, and a press must never wait longer than the limit.
  const hold = useRef<Hold | null>(null);
  if (!hold.current) {
    hold.current = createHold(
      { now: () => performance.now(), setTimer: (run, ms) => window.setTimeout(run, ms), clearTimer: (id) => window.clearTimeout(id), frame: (run) => requestAnimationFrame(run), cancelFrame: (id) => cancelAnimationFrame(id) },
      (holding) => {
        movingRef.current = holding;
        setMoving(holding);
      },
      () => {
        // The movement has not ended in time: presses are taken again; the movement itself goes on.
        setReleased((count) => count + 1);
        console.warn(`[stamp-map] presses were held for ${HOLD_LIMIT_MS} ms while the map moved and the movement had not ended; taken again`);
      },
    );
  }
  const beginHold = () => hold.current!.begin();
  const endHold = () => hold.current!.end();
  // Leaving the map ends any hold (a map mounted again starts free).
  useEffect(() => () => endHold(), []);
  const latestNodes = useRef(nodes);
  latestNodes.current = nodes;
  // People came or went: the cards' new places and the view that fits them are reached together, in one movement,
  // visible (b), or at once when motion is off. No separate fitView afterwards. A layout effect: the hold (and its
  // waiting cursor) is on in the first frame painted after the change.
  useLayoutEffect(() => {
    const instance = flow.current;
    const box = flowRef.current?.getBoundingClientRect();
    const from = new Map(drawn);
    const sizes = latestNodes.current.filter((node) => node.measured?.width && node.measured?.height).map((node) => ({ id: node.id, width: node.measured!.width!, height: node.measured!.height! }));
    const median = (values: number[], fallback: number) => (values.length ? [...values].sort((a, b) => a - b)[Math.floor(values.length / 2)]! : fallback);
    const usual = { width: median(sizes.map((size) => size.width), 140), height: median(sizes.map((size) => size.height), 90) };
    let target: { x: number; y: number; zoom: number } | null = null;
    if (instance && box && box.width > 0 && box.height > 0 && places.size > 0) {
      const spots = [...places].map(([id, place]) => ({ ...place, ...(sizes.find((size) => size.id === id) ?? usual) }));
      const left = Math.min(...spots.map((spot) => spot.x));
      const top = Math.min(...spots.map((spot) => spot.y));
      const right = Math.max(...spots.map((spot) => spot.x + spot.width));
      const bottom = Math.max(...spots.map((spot) => spot.y + spot.height));
      target = getViewportForBounds({ x: left, y: top, width: right - left, height: bottom - top }, box.width, box.height, 0.2, 1, 0.2);
    }
    const start = instance?.getViewport() ?? null;
    if (!instance || !target || !start || motionOff() || from.size === 0) {
      setDrawn(new Map(places));
      if (instance && target) void instance.setViewport(target);
      endHold();
      return;
    }
    beginHold();
    const began = performance.now();
    let frame = 0;
    const step = (at: number) => {
      const done = Math.min(1, (at - began) / MOVE_MS);
      const eased = 1 - (1 - done) ** 3;
      const between = (a: number, b: number) => a + (b - a) * eased;
      setDrawn(new Map([...places].map(([id, place]) => {
        const origin = from.get(id) ?? place;
        return [id, { x: between(origin.x, place.x), y: between(origin.y, place.y) }];
      })));
      void instance.setViewport({ x: between(start.x, target!.x), y: between(start.y, target!.y), zoom: between(start.zoom, target!.zoom) });
      if (done < 1) frame = requestAnimationFrame(step);
      // One more frame before presses are taken again, so the last position is drawn first.
      else frame = requestAnimationFrame(() => endHold());
    };
    frame = requestAnimationFrame(step);
    // A newer movement takes over from where the cards are; the hold carries on (see beginHold).
    return () => cancelAnimationFrame(frame);
    // drawn is read as the starting point only; places is what starts a movement.
  }, [places]);
  // The stamps panel opened or closed: the map is narrower or wider, the view fits again, in the same kind of movement.
  const firstPanel = useRef(true);
  useEffect(() => {
    if (firstPanel.current) {
      firstPanel.current = false;
      return;
    }
    const instance = flow.current;
    if (!instance) return;
    const off = motionOff();
    if (!off) beginHold();
    const timer = setTimeout(() => {
      void instance.fitView({ maxZoom: 1, padding: 0.2, duration: off ? 0 : MOVE_MS });
      if (!off) setTimeout(() => endHold(), MOVE_MS + 20);
    }, 0);
    return () => clearTimeout(timer);
  }, [panelOpen]);
  // Only the pointer is held: a key press goes to what has the focus, which a movement cannot change, so Enter
  // and Space work as always (a click made by a key has detail 0).
  const holdWhileMoving = (event: React.SyntheticEvent) => {
    if (!movingRef.current || !hold.current!.holds()) return;
    if (event.type === 'click' && (event.nativeEvent as MouseEvent).detail === 0) return;
    event.preventDefault();
    event.stopPropagation();
  };
  const lineText = (from: string, to: string) => {
    // Lines are between members only: the user needs none, and neither does handing to a service member.
    if (from === BOSS || to === BOSS || services.some((service) => service.id === from || service.id === to)) return null;
    const mode = lines.find((line) => line.fromMemberId === from && line.toMemberId === to)?.mode ?? 'none';
    return t(`say.stampMap.line.${mode === 'via-me' ? 'viaMe' : mode}` as MessageKey, { from: nameOf(from), to: nameOf(to) });
  };

  return (
    <div
      className={`stampmap${moving ? ' stampmap--moving' : ''}`}
      data-testid="stamp-map"
      data-ties={ties.length}
      data-moving={moving}
      data-hold-released={released}
      onPointerDownCapture={holdWhileMoving}
      onMouseDownCapture={holdWhileMoving}
      onClickCapture={holdWhileMoving}
    >
      <div className="stampmap__flow" ref={flowRef}>
        <ReactFlow
          nodes={nodes}
          onNodesChange={onNodesChange}
          edges={edges}
          nodeTypes={nodeTypes}
          edgeTypes={edgeTypes}
          onInit={(instance) => {
            flow.current = instance;
          }}
          fitView
          fitViewOptions={{ maxZoom: 1, padding: 0.2 }}
          nodesDraggable={false}
          nodesConnectable={false}
          elementsSelectable
          minZoom={0.2}
          onEdgeClick={(_, edge) => setOpenTie(edge.id === openTie ? null : edge.id)}
          onPaneClick={() => setOpenTie(null)}
          proOptions={{ hideAttribution: true }}
        >
          <Controls showInteractive={false} />
        </ReactFlow>
        {ties.length === 0 && <p className="stampmap__empty">{t('say.stampMap.empty', { days: STAMP_MAP_DAYS })}</p>}
      </div>
      {tie && (
        <aside className="stampmap__stamps" data-testid="stamp-map-stamps" aria-label={t('name.stampMap.stamps')}>
          <header className="stampmap__stampshead">
            <h3>{t('name.stampMap.stamps')}</h3>
            <button className="button button--quiet" data-testid="stamp-map-stamps-close" onClick={() => setOpenTie(null)}>
              {t('do.close')}
            </button>
          </header>
          <p className="stampmap__between">{`${t('say.stampMap.between', { a: nameOf(tie.a), b: nameOf(tie.b) })} ${t('say.stampMap.window', { days: STAMP_MAP_DAYS })}`}</p>
          {[lineText(tie.from, tie.to), lineText(tie.to, tie.from)].filter(Boolean).map((text) => (
            <p key={text} className="stampmap__line" data-testid="stamp-map-line">
              {text}
            </p>
          ))}
          <ol className="stampmap__list">
            {[...tie.stamps].reverse().map((stamp) => (
              <li key={stamp.number} data-testid="stamp-map-stamp" data-kind={stamp.kind}>
                <div className="stampmap__stampline">
                  <strong>{t(`name.stamp.${stamp.kind}` as MessageKey)}</strong> {nameOf(stamp.from)} → {nameOf(stamp.to)} · {stamp.questTitle}
                  <small> · {new Date(stamp.at).toLocaleString(undefined, { month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit' })}</small>
                </div>
                {stamp.note && <p className="stampmap__note">{stamp.note}</p>}
              </li>
            ))}
          </ol>
        </aside>
      )}
    </div>
  );
}
