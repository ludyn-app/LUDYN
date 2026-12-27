import { useEffect, useMemo, useRef, useState } from 'react';
import type { CliQuota, Member, Quest, Role } from '../shared/api-types.ts';
import { keepFailure } from './failure.tsx';
import { getLocale, t, useLocale } from './i18n.ts';
import { jobOf } from './JobTag.tsx';
import { useFillWindow } from './fill-window.ts';
import './fill-window.css';
import { membersBoard, questBoard, seats, usageBoard, wallLists, type OfficeMember } from './office-model.ts';
import type { mountOffice } from './office/office-scene.ts';
import { lightOf, roomOf, useOfficeLook, type OfficeLook } from './office/office-look.ts';
import { OfficeArrange } from './office/OfficeArrange.tsx';
import { OfficeGear } from './office/OfficeGear.tsx';
import { arrange, fits, MOST_EXTRAS, nearest, ROOMS, type Kind, type Piece } from './office/office-plan.ts';
import { shownSituation } from './ui.tsx';

// The crew page's office ("名冊／辦公室" on the crew page; the same scene as the desk pet, large). The scene draws itself
// (office/office-scene.ts); this part hands it the project's members, quests and quotas and holds the right-click menu
// (鏡頭 — 等距, CAM 1, CAM 2, CAM 3 — and 像素風 on/off), the gear (how it is drawn, how large it is, how the desks stand,
// what hangs on the walls), the bar for moving the furniture, and the ways to see it larger.

interface Props {
  members: Member[];
  roles: Role[];
  quests: Quest[];
  quotas: CliQuota[];
  now: number;
  /** LUDYN's motion setting is off: nobody moves (the system's reduced motion is read by the scene itself). */
  still?: boolean;
  /** A character was clicked: go to that member. */
  onGoTo(memberId: string): void;
}

type Scene = ReturnType<typeof mountOffice>;
/** A turned piece, or a new one, may step aside this far (metres) to find room. */
const ASIDE = 1.5;

/** `roles`: given, each one's job goes with the name (the office; the desk's glass wall and the pet show names only). */
export function officeMembers(members: Member[], roles: Role[] = []): OfficeMember[] {
  return members.map((member) => ({ id: member.id, name: member.name, job: jobOf(roles.find((role) => role.id === member.roleId)), situation: shownSituation(member), position: member.position }));
}

export function OfficeView({ members, roles, quests, quotas, now, still = false, onGoTo }: Props) {
  const hostRef = useRef<HTMLDivElement>(null);
  const sceneRef = useRef<Scene | null>(null);
  const goTo = useRef(onGoTo);
  goTo.current = onGoTo;
  const [failed, setFailed] = useState<string | null>(null);
  useEffect(() => void (failed && keepFailure(failed)), [failed]);
  const [menu, setMenu] = useState<{ x: number; y: number } | null>(null);
  const [, setShown] = useState(0);

  // The scene, three.js and the two models load only when the office is first shown (a separate chunk of about 7 MB).
  const [loaded, setLoaded] = useState(false);
  // Until the characters are in (the chunk, three.js and both models: seconds the first time), a line says it is loading;
  // how long it took is kept on the element, for the checks.
  const [readyMs, setReadyMs] = useState<number | null>(null);
  useEffect(() => {
    const host = hostRef.current!;
    const started = performance.now();
    let scene: Scene | null = null;
    let gone = false;
    void import('./office/office-scene.ts').then(({ mountOffice }) => {
      if (gone) return;
      scene = mountOffice(host, {
        still,
        onPick: (memberId: string) => goTo.current(memberId),
        onError: setFailed,
        onReady: () => setReadyMs(Math.round(performance.now() - started)),
        onChange: () => setShown((n) => n + 1),
        onHold: (id: string | null) => setHeldId(id),
        onPieces: (pieces: Piece[] | null) => moving.current.put(pieces),
        onEditKey: (key: string) => moving.current.key(key),
      });
      sceneRef.current = scene;
      (window as unknown as { ludynOffice?: Scene }).ludynOffice = scene;
      setLoaded(true);
    }, (error: unknown) => setFailed(String(error)));
    return () => {
      gone = true;
      sceneRef.current = null;
      scene?.dispose();
    };
  }, [still]);

  // How it is drawn and lit (the gear), kept on this computer; `clock` follows the time of day.
  const [look, changeLook] = useOfficeLook();
  const light = lightOf(look.time, new Date(now));
  useEffect(() => sceneRef.current?.setLook(look, light), [look, light, loaded]);

  // The room itself: how large, what stands where, which boards hang.
  const roomKey = JSON.stringify([look.size, look.plan, look.pieces, look.walls]);
  // eslint-disable-next-line react-hooks/exhaustive-deps
  const room = useMemo(() => roomOf(look), [roomKey]);
  /** A piece just brought in is held as soon as it stands in the room. */
  const holdNext = useRef<string | null>(null);
  useEffect(() => {
    sceneRef.current?.setRoom(room);
    if (holdNext.current) sceneRef.current?.holdPiece(holdNext.current);
    holdNext.current = null;
  }, [room, loaded]);

  // Moving the furniture. Each step can be taken back until the moving is over.
  const [editing, setEditing] = useState(false);
  const [heldId, setHeldId] = useState<string | null>(null);
  const [said, setSaid] = useState<string | null>(null);
  const [steps, setSteps] = useState<Array<Piece[] | null>>([]);
  const held = room.pieces.find((piece) => piece.id === heldId) ?? null;
  useEffect(() => sceneRef.current?.setEditing(editing), [editing, loaded]);
  useEffect(() => setSaid(null), [heldId]);
  const put = (pieces: Piece[] | null) => {
    if (!pieces) return setSaid(t('say.office.taken'));
    setSaid(null);
    setSteps((list) => [...list, look.pieces]);
    changeLook({ pieces });
  };
  /** Where it is if it fits there, else the nearest place that is not too far off. */
  const settle = (piece: Piece, far: number): Piece | null => {
    if (fits(piece, room.pieces, room)) return piece;
    const there = nearest(piece, room.pieces, room);
    return there && Math.hypot(there.x - piece.x, there.z - piece.z) <= far ? there : null;
  };
  const turn = () => {
    if (!held || held.kind === 'plant' || held.kind === 'lamp') return;
    const turned = settle({ ...held, turn: ((held.turn + 1) % 4) as Piece['turn'] }, ASIDE);
    put(turned && room.pieces.map((piece) => (piece.id === held.id ? turned : piece)));
  };
  const putAway = () => {
    if (held && held.kind !== 'desk') put(room.pieces.filter((piece) => piece.id !== held.id));
  };
  const add = (kind: Kind) => {
    if (room.pieces.length - ROOMS[room.size].desks >= MOST_EXTRAS) return setSaid(t('say.office.full', { count: MOST_EXTRAS }));
    let number = 1;
    while (room.pieces.some((piece) => piece.id === `${kind}${number}`)) number++;
    const piece = settle({ id: `${kind}${number}`, kind, x: 0, z: 0.5, turn: 0 }, Infinity);
    if (!piece) return setSaid(t('say.office.noSpace'));
    holdNext.current = piece.id;
    put([...room.pieces, piece]);
  };
  const undo = () => {
    if (steps.length === 0) return;
    changeLook({ pieces: steps.at(-1)! });
    setSteps(steps.slice(0, -1));
    setSaid(null);
  };
  const start = () => {
    setSteps([]);
    setEditing(true);
    hostRef.current?.focus({ preventScroll: true });
  };
  const done = () => {
    setEditing(false);
    setSaid(null);
    hostRef.current?.focus({ preventScroll: true });
  };
  const moving = useRef({ put, key: (_key: string): boolean => false });
  moving.current = {
    put,
    key: (key) => {
      if (key === 'r' || key === 'R') turn();
      else if (key === 'Delete' || key === 'Backspace') putAway();
      else if (key === 'Escape') {
        if (heldId) sceneRef.current?.holdPiece(null);
        else done();
      } else return false;
      return true;
    },
  };

  // Seen larger: over the whole window, or nearer.
  const [fill, setFill] = useFillWindow();
  useEffect(() => {
    if (!fill) return;
    const key = (event: KeyboardEvent) => {
      if (event.key !== 'Escape' || event.defaultPrevented || document.querySelector('[role="dialog"]')) return;
      setFill(false);
      event.preventDefault();
    };
    window.addEventListener('keydown', key);
    return () => window.removeEventListener('keydown', key);
  }, [fill, setFill]);

  const crew = useMemo(() => officeMembers(members, roles), [members, roles]);
  // The day of "今天收下" changes with the clock; the rest with the data.
  const locale = useLocale();
  const day = new Date(now).toDateString();
  const minute = Math.floor(now / 60_000);
  useEffect(() => {
    sceneRef.current?.setData({
      seats: seats(crew, ROOMS[room.size].desks),
      quest: questBoard(quests, crew, new Date()),
      members: membersBoard(crew),
      usage: usageBoard(quotas),
      walls: room.walls,
      lists: wallLists(quests, members, new Date(now), getLocale(), look.note),
      locale,
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [crew, quests, quotas, day, minute, room, look.note, locale, loaded]);

  useEffect(() => {
    if (!menu) return;
    const close = (event: Event) => {
      if (event instanceof KeyboardEvent && event.key !== 'Escape') return;
      setMenu(null);
    };
    window.addEventListener('pointerdown', close);
    window.addEventListener('keydown', close);
    return () => {
      window.removeEventListener('pointerdown', close);
      window.removeEventListener('keydown', close);
    };
  }, [menu]);

  const scene = sceneRef.current;
  const choose = (action: () => void) => {
    action();
    setMenu(null);
    // Back to the scene, so Esc (back to the isometric view) and Q / E (turn) reach it.
    hostRef.current?.focus({ preventScroll: true });
  };
  return (
    <div className="office-view" data-testid="office-view" data-ready-ms={readyMs ?? undefined} data-editing={editing}>
      <div
        ref={hostRef}
        className="office-view__scene"
        tabIndex={0}
        aria-label={t('name.office.office')}
        onContextMenu={(event) => {
          event.preventDefault();
          if (editing) return;
          const box = event.currentTarget.getBoundingClientRect();
          // Kept inside the scene (about 180 x 230 px), so its lower items are not cut off at the bottom or the right.
          setMenu({ x: Math.min(event.clientX - box.left, box.width - 180), y: Math.min(event.clientY - box.top, box.height - 230) });
        }}
      />
      {scene && !editing && <OfficeGear look={look} change={(change: Partial<OfficeLook>) => changeLook(change)} view={scene.view} cameras={scene.cameras()} onView={(view) => scene.setView(view)} onArrange={start} />}
      {scene && (
        <div className="officezoom" role="group" aria-label={t('name.office.zoom')}>
          {([['nearer', () => scene.zoomBy(1.25), 'M12 5v14M5 12h14'], ['farther', () => scene.zoomBy(1 / 1.25), 'M5 12h14'], ['whole', () => scene.fit(), 'M4 9.5V4h5.5M14.5 4H20v5.5M20 14.5V20h-5.5M9.5 20H4v-5.5'], ['fill', () => setFill(!fill), fill ? 'M9.5 4v5.5H4M20 9.5h-5.5V4M14.5 20v-5.5H20M4 14.5h5.5V20' : 'M3.5 5h17v14h-17zM12.5 9H17v4.5M17 9l-5.5 5.5']] as const).map(([name, act, path]) => {
            const says = t(name === 'fill' ? (fill ? 'do.fill.back' : 'do.fill.window') : `do.office.${name}`);
            return (
              <button key={name} type="button" aria-label={says} title={says} aria-pressed={name === 'fill' ? fill : undefined} data-testid={`office-${name}`} onClick={act}>
                <svg viewBox="0 0 24 24" width="22" height="22" fill="none" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                  <path d={path} />
                </svg>
              </button>
            );
          })}
        </div>
      )}
      {scene && editing && (
        <OfficeArrange
          held={held}
          said={said}
          canUndo={steps.length > 0}
          moved={look.pieces !== null && JSON.stringify(look.pieces) !== JSON.stringify(arrange(look.size, look.plan))}
          onTurn={turn}
          onPutAway={putAway}
          onAdd={add}
          onUndo={undo}
          onPlain={() => {
            setSteps((list) => [...list, look.pieces]);
            changeLook({ pieces: null });
          }}
          onDone={done}
        />
      )}
      {readyMs === null && !failed && (
        <p className="office-loading" role="status" data-testid="office-loading">
          {t('say.office.loading')}
        </p>
      )}
      {failed && (
        <p className="office-view__failed" role="alert" data-testid="office-failed">
          {t('say.office.loadFailed')}
        </p>
      )}
      {menu && scene && (
        <div className="office-menu" role="menu" data-testid="office-menu" style={{ left: menu.x, top: menu.y }} onPointerDown={(event) => event.stopPropagation()}>
          <p className="office-menu__head">{t('name.office.camera')}</p>
          {['iso', ...scene.cameras()].map((view, index) => (
            <button key={view} role="menuitemradio" aria-checked={scene.view === view} data-testid={`office-view-${view}`} onClick={() => choose(() => scene.setView(view))}>
              {view === 'iso' ? t('name.office.iso') : `CAM ${index}`}
            </button>
          ))}
          <hr />
          <button role="menuitemcheckbox" aria-checked={look.draw !== 'smooth'} data-testid="office-pixel" onClick={() => choose(() => changeLook({ draw: look.draw === 'smooth' ? 'pixel' : 'smooth' }))}>
            {t('name.office.pixel')}
          </button>
        </div>
      )}
    </div>
  );
}
