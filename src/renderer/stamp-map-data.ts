import type { JournalStamp } from '../shared/api-types.ts';

// The stamp map's data (#34): ties from the quests' stamps and where everyone stands. No React here, so that it can be
// tested on its own.

/** Only the last 7 days are drawn (a constant until it has been used for a while). */
export const STAMP_MAP_DAYS = 7;
export const BOSS = 'boss';

/** One line between two people: its stamps, newest last, and which way the newest went. */
export interface Tie {
  key: string;
  a: string;
  b: string;
  stamps: JournalStamp[];
  from: string;
  to: string;
  at: string;
}

/** The ties among these people, from the stamps that went from one of them to another. */
export function tiesOf(stamps: readonly JournalStamp[], people: ReadonlySet<string>): Tie[] {
  const ties = new Map<string, Tie>();
  for (const stamp of [...stamps].sort((x, y) => x.at.localeCompare(y.at) || x.number - y.number)) {
    const from = stamp.from;
    const to = stamp.to;
    if (!from || !to || from === to || !people.has(from) || !people.has(to)) continue;
    const [a, b] = from < to ? [from, to] : [to, from];
    const key = `${a}|${b}`;
    const tie = ties.get(key) ?? { key, a, b, stamps: [], from, to, at: stamp.at };
    tie.stamps.push(stamp);
    tie.from = from;
    tie.to = to;
    tie.at = stamp.at;
    ties.set(key, tie);
  }
  return [...ties.values()];
}

/** Where everyone stands: you in the middle, the members on a circle from the top, clockwise, in lineup order. */
export function placesOf(memberIds: readonly string[]): Map<string, { x: number; y: number }> {
  const places = new Map<string, { x: number; y: number }>([[BOSS, { x: 0, y: 0 }]]);
  const radius = Math.max(240, memberIds.length * 70);
  memberIds.forEach((id, index) => {
    const angle = -Math.PI / 2 + (2 * Math.PI * index) / Math.max(1, memberIds.length);
    places.set(id, { x: Math.round(radius * Math.cos(angle)), y: Math.round(radius * Math.sin(angle)) });
  });
  return places;
}

