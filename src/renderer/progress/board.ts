import type { Links } from '../../shared/work-list.ts';
import { motionOff } from '../motion.ts';

// The board's hands: lifting a card, carrying it and putting it down, and the lines between cards that wait for each
// other. Both write to the page directly: while a card is carried nothing is drawn again by React, so a full board
// (200 cards) keeps up with the pointer.

/** Five columns of 200px, the gaps and the page's own padding: with less, the crew column folds by itself. */
export const BOARD_WIDE = 1076;

// ---- carrying a card --------------------------------------------------------------------------------------------------
/** This far with the button down is a drag and no longer a press. */
const LIFT = 6;
const EDGE = 52;
const FASTEST = 16;
const SETTLE_MS = 160;

export interface Carry {
  /** Which columns take it. Asked once, as it is lifted. */
  lift(id: string): Record<string, boolean>;
  /** Let go over a column that takes it. True: the card is drawn at its new place now. False: a window asks first. */
  drop(id: string, column: string, before: string | null): boolean;
  /** Let go elsewhere, or over a column that does not take it. */
  back(id: string, column: string | null): void;
  over?(): void;
  /** The crew beside the board: a card let go over a member goes to them. Asked once, as it is lifted; null: this one cannot. */
  people?(id: string): { says(memberId: string): string; drop(memberId: string): void } | null;
}
/** A member's card in the crew column, or the face in the folded one. */
const PERSON = ':is([data-testid="lineup"], [data-testid="crew-strip"]) [data-member]';

const cardAt = (root: HTMLElement, id: string) => root.querySelector<HTMLElement>(`[data-card="${CSS.escape(id)}"]`);

/** Starts watching one press on a card; everything after it is this function's. */
export function carry(event: PointerEvent, root: HTMLElement, card: HTMLElement, host: Carry): void {
  const id = card.dataset['card']!;
  const from = { x: event.clientX, y: event.clientY };
  const at = { ...from };
  const calm = motionOff();
  let ghost: HTMLElement | null = null;
  let frame = 0;
  let takes: Record<string, boolean> = {};
  let grip = { x: 0, y: 0 };
  let lean = 0, lastX = from.x;
  const mark = document.createElement('div');
  mark.className = 'wmark';
  mark.setAttribute('aria-hidden', 'true');
  const scroller = root.querySelector<HTMLElement>('.wboard__cols')!;
  type Column = { key: string; box: HTMLElement; list: HTMLElement; left: number; right: number; top: number; bottom: number; cards: Array<{ id: string; top: number; height: number }> | null };
  let columns: Column[] = [];
  let shift = 0;
  let over: Column | null = null;
  let before: string | null = null;
  let people: ReturnType<NonNullable<Carry['people']>> = null;
  let person: HTMLElement | null = null;
  const says = document.createElement('div');
  says.className = 'givesay';
  says.dataset['testid'] = 'work-give-says';
  const aim = (next: HTMLElement | null) => {
    if (next === person) return;
    person?.removeAttribute('data-give');
    person = next;
    // The card carried lets the member under it be seen.
    if (ghost) ghost.style.opacity = next ? '0.65' : '';
    if (!next || !people) return says.remove();
    next.dataset['give'] = 'yes';
    says.textContent = people.says(next.dataset['member']!);
    const box = next.getBoundingClientRect();
    document.body.append(says);
    says.style.top = `${box.bottom - 10}px`;
    says.style.left = `${Math.max(says.offsetWidth / 2 + 4, box.left + box.width / 2)}px`;
  };

  const measure = () => {
    shift = scroller.scrollLeft;
    columns = [...root.querySelectorAll<HTMLElement>('[data-col]')].map((box) => {
      const { left, right } = box.getBoundingClientRect();
      const list = box.querySelector<HTMLElement>('.wcol__list')!;
      const { top, bottom } = list.getBoundingClientRect();
      return { key: box.dataset['col']!, box, list, left, right, top, bottom, cards: null };
    });
  };
  const lift = () => {
    const box = card.getBoundingClientRect();
    grip = { x: from.x - box.left, y: from.y - box.top };
    takes = host.lift(id);
    people = host.people?.(id) ?? null;
    measure();
    ghost = card.cloneNode(true) as HTMLElement;
    ghost.removeAttribute('data-card');
    ghost.classList.add('wcard--ghost');
    ghost.style.width = `${box.width}px`;
    ghost.style.height = `${box.height}px`;
    ghost.setAttribute('aria-hidden', 'true');
    document.body.append(ghost);
    card.dataset['lifted'] = 'true';
    document.documentElement.dataset['dragging'] = 'work';
    frame = requestAnimationFrame(step);
  };
  const point = () => {
    const moved = scroller.scrollLeft - shift;
    const under = document.elementFromPoint(at.x, at.y);
    aim(people ? (under?.closest<HTMLElement>(PERSON) ?? null) : null);
    // What lies over the board (the assign panel) is not the column under it.
    const covered = under?.closest('[data-testid="assign-dialog"]') != null;
    const column = person || covered ? null : (columns.find((one) => at.x >= one.left - moved && at.x < one.right - moved) ?? null);
    if (column !== over) {
      over?.box.removeAttribute('data-over');
      over = column;
      if (column) column.box.dataset['over'] = takes[column.key] ? 'yes' : 'no';
      if (!column || !takes[column.key]) mark.remove();
    }
    if (!column || !takes[column.key]) return;
    // Places inside the scrolled list: measured once per column, they do not change while a card is carried.
    column.cards ??= [...column.list.querySelectorAll<HTMLElement>('[data-card]')].filter((one) => one !== card).map((one) => ({ id: one.dataset['card']!, top: one.offsetTop, height: one.offsetHeight }));
    const y = at.y - column.top + column.list.scrollTop;
    const next = column.cards.find((one) => y < one.top + one.height / 2);
    const last = column.cards.at(-1);
    before = next?.id ?? null;
    if (mark.parentElement !== column.list) column.list.append(mark);
    mark.style.transform = `translateY(${next ? next.top - 6 : last ? last.top + last.height + 2 : 2}px)`;
  };
  const pull = (distance: number) => Math.ceil(FASTEST * Math.min(1, Math.max(0, 1 - distance / EDGE)));
  const step = () => {
    frame = requestAnimationFrame(step);
    if (!ghost) return;
    const edge = scroller.getBoundingClientRect();
    if (at.x < edge.left + EDGE) scroller.scrollLeft -= pull(at.x - edge.left);
    else if (at.x > edge.right - EDGE) scroller.scrollLeft += pull(edge.right - at.x);
    if (over && at.y < over.top + EDGE) over.list.scrollTop -= pull(at.y - over.top);
    else if (over && at.y > over.bottom - EDGE) over.list.scrollTop += pull(over.bottom - at.y);
    // It leans the way it is carried, and comes back to its small tilt when held still.
    lean += (Math.max(-7, Math.min(7, (at.x - lastX) * 0.5)) - lean) * 0.2;
    lastX = at.x;
    ghost.style.transform = `translate3d(${at.x - grip.x}px, ${at.y - grip.y}px, 0)${calm ? '' : ` rotate(${(2 + lean).toFixed(2)}deg) scale(1.03)`}`;
    point();
  };
  const end = () => {
    cancelAnimationFrame(frame);
    removeEventListener('pointermove', move);
    removeEventListener('pointerup', up);
    removeEventListener('pointercancel', stop);
    removeEventListener('blur', stop);
    removeEventListener('keydown', key, true);
    mark.remove();
    aim(null);
    over?.box.removeAttribute('data-over');
    delete document.documentElement.dataset['dragging'];
  };
  /** The carried card goes to where the real one now lies, and is gone. */
  const settle = (home: HTMLElement | null, landed: boolean) => {
    const carried = ghost;
    ghost = null;
    delete card.dataset['lifted'];
    if (!carried) return;
    const box = home?.getBoundingClientRect();
    if (calm || !home || !box || box.width === 0) return carried.remove();
    home.dataset['landing'] = 'true';
    const done = () => {
      carried.remove();
      delete home.dataset['landing'];
      if (!landed) return;
      home.dataset['landed'] = 'true';
      setTimeout(() => delete home.dataset['landed'], 260);
    };
    const flight = carried.animate([{ transform: carried.style.transform }, { transform: `translate3d(${box.left}px, ${box.top}px, 0)` }], { duration: SETTLE_MS, easing: 'cubic-bezier(0.2, 0.8, 0.3, 1)' });
    flight.onfinish = flight.oncancel = done;
  };
  const move = (next: PointerEvent) => {
    if (next.pointerId !== event.pointerId) return;
    at.x = next.clientX;
    at.y = next.clientY;
    if (!ghost && Math.hypot(at.x - from.x, at.y - from.y) > LIFT) lift();
    if (ghost) next.preventDefault();
  };
  const up = (next: PointerEvent) => {
    if (next.pointerId !== event.pointerId) return;
    if (!ghost) return end();
    move(next);
    point();
    const column = over;
    const to = person?.dataset['member'];
    end();
    // The press that ends a drag is not a press on the card.
    const eat = (click: MouseEvent) => (click.stopPropagation(), click.preventDefault());
    addEventListener('click', eat, { capture: true, once: true });
    setTimeout(() => removeEventListener('click', eat, true), 0);
    if (to) {
      // The panel asks the rest: the card stays where it is until it is sent.
      host.back(id, null);
      people?.drop(to);
      settle(cardAt(root, id), false);
    } else if (column && takes[column.key]) {
      const landed = host.drop(id, column.key, before);
      settle(cardAt(root, id), landed);
    } else {
      host.back(id, column?.key ?? null);
      settle(cardAt(root, id), false);
    }
  };
  const stop = () => {
    const was = ghost !== null;
    end();
    if (was) host.back(id, null);
    settle(cardAt(root, id), false);
  };
  const key = (press: KeyboardEvent) => {
    if (press.key !== 'Escape' || !ghost) return;
    press.preventDefault();
    press.stopPropagation();
    stop();
  };
  addEventListener('pointermove', move);
  addEventListener('pointerup', up);
  addEventListener('pointercancel', stop);
  addEventListener('blur', stop);
  addEventListener('keydown', key, true);
}

// ---- the lines -------------------------------------------------------------------------------------------------------
export interface LineWords {
  waits: string;
  held: string;
  more(side: 'up' | 'down' | 'left' | 'right', n: number): string;
}
const SVG = 'http://www.w3.org/2000/svg';
/** How far a line between two cards of one column swings out beside them. */
const ROUND = 24;

/** Draws what stands around one card into `layer` (over the board, takes no presses), and marks the cards; null: nothing. */
export function drawLinks(root: HTMLElement, layer: HTMLElement, id: string | null, links: Links | null, words: LineWords, fresh: boolean): void {
  const about = id !== null && links !== null && links.edges.length > 0;
  for (const one of root.querySelectorAll<HTMLElement>('[data-link]')) if (!about) delete one.dataset['link'];
  root.dataset['linked'] = String(about);
  if (!about) return void (layer.firstChild && layer.replaceChildren());
  const cards = new Map([...root.querySelectorAll<HTMLElement>('[data-card]')].map((one) => [one.dataset['card']!, one]));
  for (const [key, card] of cards) {
    const link = key === id ? 'self' : links.waits.includes(key) ? 'waits' : links.holds.includes(key) ? 'holds' : 'none';
    if (card.dataset['link'] !== link) card.dataset['link'] = link;
  }
  const home = root.getBoundingClientRect();
  const frame = root.querySelector('.wboard__cols')!.getBoundingClientRect();
  const off = new Map<string, { x: number; y: number; side: 'up' | 'down' | 'left' | 'right'; n: number }>();
  const place = (key: string) => {
    const card = cards.get(key);
    if (!card) return null;
    const box = card.getBoundingClientRect();
    const list = card.closest('.wcol__list')!.getBoundingClientRect();
    const middle = box.top + Math.min(box.height / 2, 30);
    const side: 'up' | 'down' | 'left' | 'right' | null = box.right < frame.left + 24 ? 'left' : box.left > frame.right - 24 ? 'right' : middle < list.top ? 'up' : middle > list.bottom ? 'down' : null;
    const spot = { left: Math.max(box.left, frame.left) - home.left, right: Math.min(box.right, frame.right) - home.left, top: box.top - home.top, y: Math.max(list.top, Math.min(list.bottom, middle)) - home.top, column: list.left, side };
    if (side === 'left') spot.left = spot.right = frame.left - home.left;
    if (side === 'right') spot.left = spot.right = frame.right - home.left;
    return spot;
  };
  const spots = new Map([id!, ...links.waits, ...links.holds].map((key) => [key, place(key)]));
  for (const [key, spot] of spots) {
    if (!spot?.side || key === id) continue;
    const across = spot.side === 'up' || spot.side === 'down';
    const where = across ? `${spot.side}${spot.column}` : spot.side;
    const had = off.get(where);
    if (had) had.n += 1;
    else off.set(where, { x: across ? (spot.left + spot.right) / 2 : spot.left, y: spot.y, side: spot.side, n: 1 });
  }
  const svg = document.createElementNS(SVG, 'svg');
  svg.setAttribute('aria-hidden', 'true');
  svg.dataset['fresh'] = String(fresh && !motionOff());
  for (const [a, b] of links.edges) {
    const from = spots.get(a), to = spots.get(b);
    if (!from || !to) continue;
    let path: string, tip: { x: number; y: number; turn: number };
    if (Math.abs(from.column - to.column) < 4 && from.side !== 'left' && from.side !== 'right') {
      // In one column: round the left side, or the right one where the board's edge would cut it off.
      const round = Math.min(from.left, to.left) - (frame.left - home.left) >= ROUND ? -1 : 1;
      const start = round < 0 ? from.left : from.right, end = round < 0 ? to.left : to.right;
      const bend = start + round * ROUND;
      tip = { x: end + round * 3, y: to.y, turn: round < 0 ? 0 : 180 };
      path = `M${start} ${from.y} C${bend} ${from.y} ${bend} ${to.y} ${tip.x + round * 7} ${to.y}`;
    } else {
      const right = to.left >= from.right - 8;
      const start = right ? from.right : from.left;
      tip = { x: right ? to.left - 3 : to.right + 3, y: to.y, turn: right ? 0 : 180 };
      const stop = tip.x + (right ? -7 : 7);
      const pull = Math.max(22, Math.abs(stop - start) * 0.45) * (right ? 1 : -1);
      path = `M${start} ${from.y} C${start + pull} ${from.y} ${stop - pull} ${to.y} ${stop} ${to.y}`;
    }
    const group = document.createElementNS(SVG, 'g');
    group.dataset['kind'] = b === id ? 'waits' : 'holds';
    group.dataset['from'] = a;
    group.dataset['to'] = b;
    for (const name of ['edge', 'line']) {
      const line = document.createElementNS(SVG, 'path');
      line.setAttribute('class', `wlinks__${name}`);
      line.setAttribute('d', path);
      line.setAttribute('pathLength', '1');
      group.append(line);
    }
    const dot = document.createElementNS(SVG, 'circle');
    const [, sx, sy] = /^M([-\d.]+) ([-\d.]+)/.exec(path)!;
    for (const [name, value] of [['cx', sx!], ['cy', sy!], ['r', '4.5'], ['class', 'wlinks__dot']] as const) dot.setAttribute(name, value);
    const head = document.createElementNS(SVG, 'path');
    head.setAttribute('class', 'wlinks__head');
    head.setAttribute('d', 'M-11 -7 L1 0 L-11 7 Z');
    head.setAttribute('transform', `translate(${tip.x} ${tip.y}) rotate(${tip.turn})`);
    group.append(dot, head);
    svg.append(group);
  }
  const said: HTMLElement[] = [];
  const say = (text: string, kind: string, x: number, y: number) => {
    const tag = document.createElement('span');
    tag.className = 'wlinks__tag';
    tag.dataset['kind'] = kind;
    tag.textContent = text;
    tag.style.left = `${x}px`;
    tag.style.top = `${y}px`;
    said.push(tag);
  };
  for (const key of links.waits) if (spots.get(key) && !spots.get(key)!.side) say(words.waits, 'waits', spots.get(key)!.right - 8, spots.get(key)!.top);
  for (const key of links.holds) if (spots.get(key) && !spots.get(key)!.side) say(words.held, 'holds', spots.get(key)!.right - 8, spots.get(key)!.top);
  for (const one of off.values()) say(words.more(one.side, one.n), one.side, one.x, one.y);
  layer.replaceChildren(svg, ...said);
}
