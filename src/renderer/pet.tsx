import { StrictMode, useEffect, useMemo, useRef, useState } from 'react';
import { createRoot } from 'react-dom/client';
import type { DeskPetApi, DeskPetMenuItem } from '../shared/shell-api.ts';
import { useLiveData } from './data.ts';
import { getLocale, t, type MessageKey } from './i18n.ts';
import { membersBoard, petProject, questBoard, seats, SHORT_BOARDS_UNDER, usageBoard } from './office-model.ts';
import type { mountOffice } from './office/office-scene.ts';
import { officeMembers } from './OfficeView.tsx';
import { useTeam } from './team.ts';
import { shownSituation, type Situation } from './ui.tsx';
import { useUsage } from './Usage.tsx';
import './tokens.css';
import './office.css';
import './pet.css';

// The desk pet's page (桌寵). It is the 3D office: one project's office at a time, the one in front in the main window,
// or with none in front the one that needs the user most; under 560 px wide the boards keep only what can be read. It
// never takes the keyboard; it shows and goes (a click on a member or its name asks main to go there; nothing here
// answers, approves, sends or writes to a terminal); it shrinks to a light whose colour counts every open project; the
// transparent parts let the mouse through.

const pet = (window as unknown as { ludynPet: DeskPetApi }).ludynPet;
/** Height over width: the whole room fits (the scene fits the room's corners into 92 % of the window). */
const ASPECT = 0.68;
const PET_WIDTH = { min: 280, max: 720 } as const;

type Scene = ReturnType<typeof mountOffice>;

/** Needs the user, as #5 counts it: asking, finished (not on a break), crashed. */
const needsYou = (situation: Situation) => situation === 'asking' || situation === 'finished' || situation === 'crashed';

/** The light's one colour: the one that needs looking at most (revision 2), from the roster stamps' palette. */
export function lightOf(situations: Situation[]): 'vermilion' | 'mint' | 'gold' | 'edge' {
  if (situations.some((situation) => situation === 'asking' || situation === 'crashed')) return 'vermilion';
  if (situations.includes('finished')) return 'mint';
  if (situations.includes('working')) return 'gold';
  return 'edge';
}

function PetApp() {
  const data = useLiveData();
  const team = useTeam(data);
  const usage = useUsage(data.client, data);
  const [light, setLight] = useState(false);
  const [front, setFront] = useState<string | null>(null);
  const [hover, setHover] = useState<{ text: string; x: number; y: number } | null>(null);
  const host = useRef<HTMLDivElement>(null);
  const sceneRef = useRef<Scene | null>(null);
  const [loaded, setLoaded] = useState(false);
  const [failed, setFailed] = useState<string | null>(null);
  /** Until the characters are in, a line says it is loading; how long it took is kept on the element, for the checks. */
  const [readyMs, setReadyMs] = useState<number | null>(null);

  useEffect(() => pet.onLight(setLight), []);
  useEffect(() => pet.onFront(setFront), []);
  // A project opened after the pet was: its members are loaded too (the main window loads them as it needs them).
  useEffect(() => {
    for (const project of data.projects) if (project.isOpen) void data.ensureMembers(project.id).catch(() => {});
  }, [data.projects, data.ensureMembers]); // eslint-disable-line react-hooks/exhaustive-deps
  const motionOn = data.ready ? data.setting<boolean>('appearance.motion') : true;
  useEffect(() => {
    document.documentElement.lang = getLocale() === 'zh-TW' ? 'zh-Hant-TW' : 'en';
    document.documentElement.dataset['motion'] = motionOn ? 'on' : 'off';
  }, [motionOn]);

  // Clicks go through the transparent parts: only the things marked solid take the mouse.
  useEffect(() => {
    let solid = false;
    const move = (event: MouseEvent) => {
      const now = event.target instanceof Element && event.target.closest('[data-solid]') !== null;
      if (now !== solid) {
        solid = now;
        void pet.setSolid(now);
      }
    };
    const leave = () => {
      if (solid) {
        solid = false;
        void pet.setSolid(false);
      }
      setHover(null);
    };
    document.addEventListener('mousemove', move);
    document.addEventListener('mouseleave', leave);
    return () => {
      document.removeEventListener('mousemove', move);
      document.removeEventListener('mouseleave', leave);
    };
  }, []);

  // The height follows the width, so the whole room fits whatever the width (the wheel, the left edge).
  useEffect(() => {
    if (light) return;
    const fit = () => void pet.fit(Math.round(window.innerWidth * ASPECT));
    fit();
    window.addEventListener('resize', fit);
    return () => window.removeEventListener('resize', fit);
  }, [light]);

  const project = petProject(data.projects, (id) => (data.members[id] ?? []).filter((member) => needsYou(shownSituation(member))).length, front);
  const projectRef = useRef(project);
  projectRef.current = project;

  // The scene loads only while the pet is open, not while it is a light.
  useEffect(() => {
    if (light) return;
    const element = host.current!;
    const started = performance.now();
    setReadyMs(null);
    let scene: Scene | null = null;
    let gone = false;
    void import('./office/office-scene.ts').then(({ mountOffice }) => {
      if (gone) return;
      scene = mountOffice(element, {
        pet: true,
        still: !motionOn,
        shortUnder: SHORT_BOARDS_UNDER,
        moveBy: (dx: number, dy: number) => void pet.moveBy(dx, dy),
        dragEnd: () => void pet.dragEnd(),
        // The wheel: wider or narrower, the right edge staying put (main keeps 280 to 720 px).
        resizeBy: (factor: number) => {
          const width = Math.round(Math.min(PET_WIDTH.max, Math.max(PET_WIDTH.min, window.innerWidth * factor)));
          void pet.resizeBy(window.innerWidth - width);
        },
        onPick: (memberId: string) => {
          const shown = projectRef.current;
          if (shown) void pet.goTo({ projectId: shown.id, memberId });
        },
        onHover: (member: { name: string; situation: Situation } | null, x: number, y: number) =>
          setHover(member ? { text: t('say.pet.member', { name: member.name, situation: t(`state.member.${member.situation}` as MessageKey) }), x, y } : null),
        onError: setFailed,
        onReady: () => setReadyMs(Math.round(performance.now() - started)),
      });
      sceneRef.current = scene;
      (window as unknown as { ludynOffice?: Scene }).ludynOffice = scene;
      setLoaded(true);
    }, (error: unknown) => setFailed(String(error)));
    return () => {
      gone = true;
      sceneRef.current = null;
      setLoaded(false);
      scene?.dispose();
    };
  }, [light, motionOn]);

  const crew = useMemo(() => officeMembers(project ? (data.members[project.id] ?? []) : []), [project, data.members]);
  const quests = useMemo(() => team.quests.filter((quest) => quest.projectId === project?.id), [team.quests, project]);
  const quotas = usage?.quotas;
  useEffect(() => {
    sceneRef.current?.setData({ seats: seats(crew), quest: questBoard(quests, crew, new Date()), members: membersBoard(crew), usage: usageBoard(quotas ?? []) });
  }, [crew, quests, quotas, loaded]);

  // The right-click menu (不照舊 the old settings): camera, pixel look, shrink to a light, close.
  const openMenu = async (event: React.MouseEvent) => {
    event.preventDefault();
    const scene = sceneRef.current;
    if (!scene) return;
    const items: DeskPetMenuItem[] = [
      { kind: 'heading', label: t('name.office.camera') },
      ...['iso', ...scene.cameras()].map((view, index): DeskPetMenuItem => ({ kind: 'item', id: `view:${view}`, label: view === 'iso' ? t('name.office.iso') : `CAM ${index}`, checked: scene.view === view })),
      { kind: 'separator' },
      { kind: 'item', id: 'pixel', label: t('name.office.pixel'), checked: scene.pixel },
      { kind: 'separator' },
      { kind: 'item', id: 'light', label: t('do.pet.light') },
      { kind: 'item', id: 'close', label: t('do.close') },
    ];
    const chosen = await pet.menu(items);
    if (chosen?.startsWith('view:')) scene.setView(chosen.slice(5));
    else if (chosen === 'pixel') scene.setPixel(!scene.pixel);
    else if (chosen === 'light') void pet.setLight(true);
    else if (chosen === 'close') void pet.close();
  };

  // The light counts every open project's members (the colour is the whole picture, the office is one project).
  const situations = data.projects.filter((one) => one.isOpen).flatMap((one) => (data.members[one.id] ?? []).map((member) => shownSituation(member)));
  const colour = lightOf(situations);
  const lightText = situations.some(needsYou) ? t('say.pet.needYou', { count: situations.filter(needsYou).length }) : situations.includes('working') ? t('say.pet.working', { count: situations.filter((one) => one === 'working').length }) : t('say.pet.quiet');

  if (light) {
    return (
      <div className="pet pet--light">
        <button className="pet__light" data-solid data-testid="pet-light" data-colour={colour} aria-label={lightText} onPointerDown={drag('move', () => void pet.setLight(false))} onMouseEnter={(event) => setHover({ text: lightText, x: event.clientX, y: event.clientY })} onMouseLeave={() => setHover(null)} />
        {hover && <Tip {...hover} />}
      </div>
    );
  }

  return (
    <div className="pet pet--office" data-testid="pet" data-project={project?.id ?? ''} data-ready-ms={readyMs ?? undefined}>
      <div ref={host} className="pet__office" data-solid data-testid="pet-office" onContextMenu={(event) => void openMenu(event)} />
      <div className="pet__edge" data-solid data-testid="pet-edge" onPointerDown={drag('resize')} />
      {project && (
        <span className="pet__name" data-testid="pet-project">
          {project.name}
        </span>
      )}
      {/* Over the top right corner, 縮成燈 and 關閉 show. */}
      <div className="pet__bar" data-solid>
        <button className="pet__button" data-testid="pet-shrink" title={t('do.pet.light')} aria-label={t('do.pet.light')} onClick={() => void pet.setLight(true)}>
          ●
        </button>
        <button className="pet__button" data-testid="pet-close" title={t('do.close')} aria-label={t('do.close')} onClick={() => void pet.close()}>
          ×
        </button>
      </div>
      {readyMs === null && !failed && (
        <p className="office-loading office-loading--small" role="status" data-testid="office-loading">
          {t('say.office.loading')}
        </p>
      )}
      {failed && <p className="pet__failed">{t('say.office.loadFailed')}</p>}
      {hover && <Tip {...hover} />}
    </div>
  );
}

/** Dragging (the light) and widening (the left edge): the window moves with the mouse. A press that does not move is a click. */
function drag(kind: 'move' | 'resize', onClick?: () => void) {
  return (event: React.PointerEvent<HTMLElement>) => {
    if (event.button !== 0) return;
    const target = event.currentTarget;
    target.setPointerCapture(event.pointerId);
    let lastX = event.screenX;
    let lastY = event.screenY;
    let moved = 0;
    const move = (next: PointerEvent) => {
      const dx = next.screenX - lastX;
      const dy = next.screenY - lastY;
      if (dx === 0 && dy === 0) return;
      moved += Math.abs(dx) + Math.abs(dy);
      lastX = next.screenX;
      lastY = next.screenY;
      if (kind === 'move') void pet.moveBy(dx, dy);
      else void pet.resizeBy(dx);
    };
    const up = () => {
      target.removeEventListener('pointermove', move);
      target.removeEventListener('pointerup', up);
      if (moved > 3) void pet.dragEnd();
      else onClick?.();
    };
    target.addEventListener('pointermove', move);
    target.addEventListener('pointerup', up);
  };
}

function Tip({ text, x, y }: { text: string; x: number; y: number }) {
  const left = Math.min(x + 10, window.innerWidth - 180);
  return (
    <div className="pet__tip" data-testid="pet-tip" style={{ left: Math.max(4, left), top: Math.max(4, y - 30) }}>
      {text}
    </div>
  );
}

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <PetApp />
  </StrictMode>,
);
