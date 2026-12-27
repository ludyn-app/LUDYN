import { useEffect, useRef, useState, type PointerEvent as ReactPointerEvent } from 'react';
import { motionOff } from './motion.ts';

// Dragging a scrap: past 6 px it is lifted, tilted and larger, with a dashed hole where it would go; let go, it slides
// into the hole and bounces. With motion off it neither tilts nor slides. The browser's own drag cannot tilt what it
// carries, so this is made of pointer events; "⋯" stays the way without a mouse.

const START_PX = 6;
const SLIDE_MS = 140;
const LANDED_MS = 220;
const EDGE_PX = 48;
const SCROLL_PX = 14;

export interface ScrapDrag {
  id: string;
  height: number;
  pileId: string;
  /** The hole is before this scrap; null: last in the pile. */
  beforeId: string | null;
}

const still = () => motionOff();

export function useScrapDrag(drop: (to: ScrapDrag) => Promise<unknown>) {
  const [drag, setDrag] = useState<ScrapDrag | null>(null);
  const [landed, setLanded] = useState<string | null>(null);
  const now = useRef<ScrapDrag | null>(null);
  const latestDrop = useRef(drop);
  latestDrop.current = drop;
  const stop = useRef<() => void>(() => undefined);
  useEffect(() => () => stop.current(), []);

  const onPointerDown = (down: ReactPointerEvent<HTMLElement>) => {
    const target = down.target as HTMLElement;
    const card = target.closest<HTMLElement>('[data-testid="scrap"][data-aside="false"]');
    if (!card || down.button !== 0 || !down.isPrimary || target.closest('input, .bench__menuWrap, .scraptag--maybe')) return;
    const id = card.dataset['id']!;
    const box = down.currentTarget;
    const from = card.getBoundingClientRect();
    let lift: HTMLElement | null = null;
    let at = { x: down.clientX, y: down.clientY };
    let scroll: ReturnType<typeof setInterval> | undefined;

    const set = (next: ScrapDrag | null) => {
      now.current = next;
      setDrag(next);
    };
    const look = () => {
      const under = document.elementFromPoint(at.x, at.y);
      const pile = under?.closest<HTMLElement>('[data-testid="pile"]');
      if (!pile || under?.closest('[data-scrap-hole]')) return;
      const over = under!.closest<HTMLElement>('[data-testid="scrap"][data-aside="false"]');
      const pileId = pile.dataset['pile']!;
      let beforeId: string | null = null;
      if (over) {
        const place = over.getBoundingClientRect();
        if (at.y <= place.top + place.height / 2) beforeId = over.dataset['id']!;
        else {
          const cards = [...pile.querySelectorAll<HTMLElement>('[data-testid="scrap"][data-aside="false"]')].filter((one) => one.dataset['id'] !== id);
          beforeId = cards[cards.indexOf(over) + 1]?.dataset['id'] ?? null;
        }
      }
      const before = now.current!;
      if (before.pileId !== pileId || before.beforeId !== beforeId) set({ ...before, pileId, beforeId });
    };
    const begin = () => {
      lift = card.cloneNode(true) as HTMLElement;
      for (const named of [lift, ...lift.querySelectorAll<HTMLElement>('[data-testid]')]) named.removeAttribute('data-testid');
      lift.classList.add('bench__lift');
      lift.setAttribute('aria-hidden', 'true');
      lift.style.width = `${from.width}px`;
      (card.closest('.shell__main') ?? document.body).append(lift);
      // Where it is now is where it would go.
      const pile = card.closest<HTMLElement>('[data-testid="pile"]')!;
      const cards = [...pile.querySelectorAll<HTMLElement>('[data-testid="scrap"][data-aside="false"]')];
      set({ id, height: from.height, pileId: pile.dataset['pile']!, beforeId: cards[cards.indexOf(card) + 1]?.dataset['id'] ?? null });
      scroll = setInterval(() => {
        const edge = box.getBoundingClientRect();
        box.scrollBy(at.x < edge.left + EDGE_PX ? -SCROLL_PX : at.x > edge.right - EDGE_PX ? SCROLL_PX : 0, at.y < edge.top + EDGE_PX ? -SCROLL_PX : at.y > edge.bottom - EDGE_PX ? SCROLL_PX : 0);
      }, 30);
    };
    const move = (event: PointerEvent) => {
      at = { x: event.clientX, y: event.clientY };
      if (!lift) {
        if (Math.hypot(at.x - down.clientX, at.y - down.clientY) < START_PX) return;
        begin();
      }
      event.preventDefault();
      lift!.style.left = `${from.left + at.x - down.clientX}px`;
      lift!.style.top = `${from.top + at.y - down.clientY}px`;
      look();
    };
    const end = () => {
      window.removeEventListener('pointermove', move);
      window.removeEventListener('pointerup', up);
      window.removeEventListener('pointercancel', cancel);
      window.removeEventListener('keydown', key, true);
      clearInterval(scroll);
    };
    const clear = () => {
      end();
      lift?.remove();
      set(null);
    };
    const cancel = () => clear();
    const key = (event: KeyboardEvent) => {
      if (event.key !== 'Escape' || !lift) return;
      event.preventDefault();
      event.stopImmediatePropagation();
      clear();
    };
    const up = () => {
      end();
      const to = now.current;
      if (!lift || !to) return clear();
      // The click that ends a drag opens nothing.
      const swallow = (event: MouseEvent) => (event.stopPropagation(), event.preventDefault());
      window.addEventListener('click', swallow, { capture: true, once: true });
      setTimeout(() => window.removeEventListener('click', swallow, true), 0);
      const place = () =>
        void latestDrop.current(to).finally(() => {
          lift?.remove();
          set(null);
          setLanded(id);
          setTimeout(() => setLanded((one) => (one === id ? null : one)), LANDED_MS);
        });
      const hole = document.querySelector('[data-scrap-hole]')?.getBoundingClientRect();
      if (still() || !hole) return place();
      lift.animate([{}, { left: `${hole.left}px`, top: `${hole.top}px`, transform: 'rotate(0) scale(1)' }], { duration: SLIDE_MS, easing: 'ease-out', fill: 'forwards' });
      setTimeout(place, SLIDE_MS);
    };
    stop.current = clear;
    window.addEventListener('pointermove', move);
    window.addEventListener('pointerup', up);
    window.addEventListener('pointercancel', cancel);
    window.addEventListener('keydown', key, true);
  };
  return { drag, landed, onPointerDown };
}

const FLY_MS = 620;
const APART_MS = 70;

/** Work begins: each scrap's shadow jumps and flies into the quest log on the rail, whose count bounces. The scraps stay. */
export function flyToQuests(scrapIds: string[]): void {
  const to = document.querySelector<HTMLElement>('[data-testid="open-quests"]');
  if (!to) return;
  const bump = () => to.querySelector<HTMLElement>('.rail__count')?.animate(still() ? [{ opacity: 0 }, { opacity: 1 }] : [{ transform: 'scale(1)' }, { transform: 'scale(1.5)' }, { transform: 'scale(1)' }], { duration: 260, easing: 'ease-out' });
  if (still()) return void bump();
  const goal = to.getBoundingClientRect();
  const cards = scrapIds.map((id) => document.querySelector<HTMLElement>(`[data-testid="scrap"][data-id="${id}"]`)).filter((card): card is HTMLElement => card !== null);
  cards.forEach((card, index) => {
    const from = card.getBoundingClientRect();
    const shadow = card.cloneNode(true) as HTMLElement;
    for (const named of [shadow, ...shadow.querySelectorAll<HTMLElement>('[data-testid]')]) named.removeAttribute('data-testid');
    shadow.classList.add('bench__fly');
    shadow.setAttribute('aria-hidden', 'true');
    Object.assign(shadow.style, { width: `${from.width}px`, left: `${from.left}px`, top: `${from.top}px` });
    (card.closest('.shell__main') ?? document.body).append(shadow);
    const x = goal.left + goal.width / 2 - (from.left + from.width / 2);
    const y = goal.top + goal.height / 2 - (from.top + from.height / 2);
    const flight = shadow.animate(
      [
        { transform: 'none', opacity: 1 },
        { transform: 'translate(0, -26px)', opacity: 1, offset: 0.25 },
        { transform: `translate(${x}px, ${y}px) rotate(200deg) scale(0.08)`, opacity: 0.6 },
      ],
      { duration: FLY_MS, delay: index * APART_MS, easing: 'ease-in', fill: 'both' },
    );
    flight.onfinish = flight.oncancel = () => {
      shadow.remove();
      if (index === cards.length - 1) bump();
    };
  });
}
