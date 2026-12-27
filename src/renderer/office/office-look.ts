import { useEffect, useState } from 'react';
import { recall, remember } from '../memory.ts';
import { arrange, PLAIN_WALLS, PLANS, readPieces, SHOWS, SIZES, type Piece, type Plan, type Room, type Show, type Size, type SlotId } from './office-plan.ts';

// How the office is drawn, what time it is in there, how large it is, what stands where and what hangs on its walls.
// One office for every project, kept on this computer. The one behind My Desk's glass takes the light, the floor and
// the effects; its desks stand beside the paper whatever the room's plan.

export const DRAWS = ['pixel', 'smooth', 'retro'] as const;
export const GRAINS = ['fine', 'medium', 'coarse'] as const;
export const TIMES = ['day', 'dusk', 'night', 'clock'] as const;
export const EFFECTS = ['shadow', 'glow', 'dust', 'grade'] as const;
export const FLOORS = ['carpet', 'wood', 'tile', 'green', 'navy'] as const;
export const WALLS = ['sand', 'white', 'plum', 'teal', 'brick'] as const;
export const SOFAS = ['plum', 'teal', 'red', 'sand'] as const;
/** The two sliders: 1 is as drawn. */
export const REACH = { bright: [0.6, 1.4], colour: [0, 1.6] } as const;
export const NOTE_MAX = 60;

export interface OfficeLook {
  /** pixel: as it was; smooth: the screen's own pixels; retro: per-vertex light, snapped corners, few colours. */
  draw: (typeof DRAWS)[number];
  /** The size of one pixel of the picture; not used by `smooth`. */
  grain: (typeof GRAINS)[number];
  /** `clock`: as the computer's clock says. */
  time: (typeof TIMES)[number];
  shadow: boolean;
  glow: boolean;
  dust: boolean;
  /** The film look: grain, a darker edge and toned colours. */
  grade: boolean;
  floor: (typeof FLOORS)[number];
  wall: (typeof WALLS)[number];
  sofa: (typeof SOFAS)[number];
  bright: number;
  colour: number;
  size: Size;
  plan: Plan;
  /** Where the user put things; null: as the plan has it. */
  pieces: Piece[] | null;
  /** What the user had arranged before choosing another size or plan, to take back. */
  before: { size: Size; plan: Plan; pieces: Piece[] } | null;
  walls: Record<SlotId, Show>;
  /** The user's own words for a board. */
  note: string;
}
/** What "as it was" puts back on the first page of the gear. */
export const PLAIN_PAINT = { draw: 'pixel', grain: 'fine', time: 'day', shadow: true, glow: true, dust: true, grade: true, floor: 'carpet', wall: 'sand', sofa: 'plum', bright: 1, colour: 1 } as const;
export const PLAIN_LOOK: OfficeLook = { ...PLAIN_PAINT, size: 'small', plan: 'rows', pieces: null, before: null, walls: PLAIN_WALLS, note: '' };

const KEY = 'office-look';
const CHANGED = 'ludyn-office-look';

export function readLook(): OfficeLook {
  let kept: Partial<OfficeLook>;
  try {
    kept = JSON.parse(recall(KEY) ?? '{}') as Partial<OfficeLook>;
  } catch {
    return PLAIN_LOOK;
  }
  // Each part by itself: one that is not known is as it was.
  const one = <T extends string>(values: readonly T[], value: unknown, plain: T): T => (values.includes(value as T) ? (value as T) : plain);
  const flag = (value: unknown, plain: boolean) => (typeof value === 'boolean' ? value : plain);
  const within = (value: unknown, [least, most]: readonly [number, number]) => (typeof value === 'number' && Number.isFinite(value) ? Math.min(most, Math.max(least, value)) : 1);
  const size = one(SIZES, kept.size, 'small');
  const before = kept.before && SIZES.includes(kept.before.size) && PLANS.includes(kept.before.plan) ? readPieces(kept.before.pieces, kept.before.size) : null;
  return {
    draw: one(DRAWS, kept.draw, 'pixel'),
    grain: one(GRAINS, kept.grain, 'fine'),
    time: one(TIMES, kept.time, 'day'),
    shadow: flag(kept.shadow, true),
    glow: flag(kept.glow, true),
    dust: flag(kept.dust, true),
    grade: flag(kept.grade, true),
    floor: one(FLOORS, kept.floor, 'carpet'),
    wall: one(WALLS, kept.wall, 'sand'),
    sofa: one(SOFAS, kept.sofa, 'plum'),
    bright: within(kept.bright, REACH.bright),
    colour: within(kept.colour, REACH.colour),
    size,
    plan: one(PLANS, kept.plan, 'rows'),
    pieces: readPieces(kept.pieces, size),
    before: before ? { size: kept.before!.size, plan: kept.before!.plan, pieces: before } : null,
    walls: Object.fromEntries(Object.entries(PLAIN_WALLS).map(([slot, plain]) => [slot, one(SHOWS, kept.walls?.[slot as SlotId], plain)])) as Record<SlotId, Show>,
    note: typeof kept.note === 'string' ? kept.note.slice(0, NOTE_MAX) : '',
  };
}
/** The room as the scene takes it. */
export const roomOf = (look: OfficeLook): Room & { pieces: Piece[] } => ({ size: look.size, walls: look.walls, pieces: look.pieces ?? arrange(look.size, look.plan) });

export function useOfficeLook(): [OfficeLook, (change: Partial<OfficeLook>) => void] {
  const [look, setLook] = useState(readLook);
  useEffect(() => {
    const read = () => setLook(readLook());
    window.addEventListener(CHANGED, read);
    return () => window.removeEventListener(CHANGED, read);
  }, []);
  return [
    look,
    (change) => {
      remember(KEY, JSON.stringify({ ...readLook(), ...change }));
      window.dispatchEvent(new Event(CHANGED));
    },
  ];
}

/** The light to draw: the clock gives day from 6, dusk from 16, night from 19. */
export function lightOf(time: OfficeLook['time'], now: Date): 'day' | 'dusk' | 'night' {
  if (time !== 'clock') return time;
  const hour = now.getHours();
  return hour >= 6 && hour < 16 ? 'day' : hour >= 16 && hour < 19 ? 'dusk' : 'night';
}
