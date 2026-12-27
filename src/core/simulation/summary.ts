import { createHash } from 'node:crypto';
import type { SimGoal, SimSummary } from '../../shared/simulation.ts';

// From every play's numbers to what is kept. Worked out here, not in the room: the room only plays.

const BINS = 20;

/** The value under which a share `p` of a sorted list lies (linear between neighbours). */
function at(sorted: number[], p: number): number {
  const place = (sorted.length - 1) * p;
  const low = Math.floor(place);
  const high = Math.min(low + 1, sorted.length - 1);
  return sorted[low]! + (sorted[high]! - sorted[low]!) * (place - low);
}

export function summarize(samples: number[], goal: Pick<SimGoal, 'low' | 'high'> | null): SimSummary {
  const sorted = [...samples].sort((a, b) => a - b);
  const min = sorted[0]!;
  const max = sorted.at(-1)!;
  const bins = Array.from({ length: BINS }, () => 0);
  for (const value of sorted) {
    const bin = max === min ? 0 : Math.min(BINS - 1, Math.floor(((value - min) / (max - min)) * BINS));
    bins[bin] = bins[bin]! + 1;
  }
  const ranged = goal !== null && (goal.low !== null || goal.high !== null);
  const inside = ranged ? sorted.filter((value) => (goal.low === null || value >= goal.low) && (goal.high === null || value <= goal.high)).length : 0;
  return {
    median: at(sorted, 0.5),
    p10: at(sorted, 0.1),
    p90: at(sorted, 0.9),
    mean: sorted.reduce((sum, value) => sum + value / sorted.length, 0),
    min,
    max,
    inGoal: ranged ? inside / sorted.length : null,
    varies: min !== max,
    bins,
  };
}

/**
 * The hash of every play's outputs. Nine significant digits: plain arithmetic is the same everywhere, but the last
 * digit of Math.sin and its like may differ from one engine version to the next.
 */
export function resultHash(samples: Record<string, number[]>): string {
  const hash = createHash('sha256');
  for (const key of Object.keys(samples).sort()) hash.update(`${key}:${samples[key]!.map((value) => value.toPrecision(9)).join(',')};`);
  return hash.digest('hex');
}
