// When a scheduled thing comes round: every day, every week on a day, or once, at a time of day on this computer's
// clock.

export type ScheduleRule = { rule: 'daily'; time: string } | { rule: 'weekly'; weekday: number; time: string } | { rule: 'once'; date: string; time: string };

export interface Schedule {
  id: string;
  projectId: string;
  kind: 'quest' | 'command';
  /** Whose quest (kind "quest"); null when that member is gone. */
  memberId: string | null;
  /** Which run sheet entry (kind "command"). */
  commandId: string | null;
  title: string;
  when: ScheduleRule;
  /** When it comes next; null: it does not (done once). */
  nextAt: string | null;
  /** When it should have run while LUDYN was closed, until the user has seen it. */
  missedAt: string | null;
  /** What came of it last time: null when it has not run, '' when it ran, else why it could not. */
  lastProblem: string | null;
  lastAt: string | null;
}

/** "HH:MM", 24-hour. */
export const isTime = (time: string): boolean => /^([01]\d|2[0-3]):[0-5]\d$/.test(time);

const at = (year: number, month: number, day: number, time: string) => new Date(year, month, day, Number(time.slice(0, 2)), Number(time.slice(3)));

/** A real date written YYYY-MM-DD, or null. */
export function dateOf(date: string): { year: number; month: number; day: number } | null {
  const parts = /^(\d{4})-(\d{2})-(\d{2})$/.exec(date);
  if (!parts) return null;
  const [year, month, day] = [Number(parts[1]), Number(parts[2]) - 1, Number(parts[3])];
  const real = new Date(year, month, day);
  return real.getFullYear() === year && real.getMonth() === month && real.getDate() === day ? { year, month, day } : null;
}

/** The first time it comes round after `now`; null when it never does again. */
export function nextAfter(when: ScheduleRule, now: Date): Date | null {
  if (when.rule === 'once') {
    const date = dateOf(when.date);
    const then = date && at(date.year, date.month, date.day, when.time);
    return then && then > now ? then : null;
  }
  for (let days = 0; days <= 8; days++) {
    const then = at(now.getFullYear(), now.getMonth(), now.getDate() + days, when.time);
    if (then > now && (when.rule === 'daily' || then.getDay() === when.weekday)) return then;
  }
  return null;
}

/** The last time it should have come round, from `first` (which it was) up to `now`. */
export function lastDue(when: ScheduleRule, first: Date, now: Date): Date {
  let last = first;
  for (;;) {
    const then = nextAfter(when, last);
    if (!then || then > now) return last;
    last = then;
  }
}
