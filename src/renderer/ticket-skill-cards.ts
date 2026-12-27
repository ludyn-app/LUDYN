import type { SheetTurn } from '../shared/api-types.ts';
import type { SkillOpenView } from './api.ts';

// The worksheet ticket's 技能卡 row: which cards a round opened, and which version.

/**
 * The cards opened during one round (from its start to its end, or to now while it is open), each card once: its
 * latest opening, which is where its self-report is kept.
 */
export function opensOfRound(opens: SkillOpenView[], turn: Pick<SheetTurn, 'startedAt' | 'endedAt'>): SkillOpenView[] {
  const from = Date.parse(turn.startedAt);
  const to = turn.endedAt ? Date.parse(turn.endedAt) : Infinity;
  const latest = new Map<string, SkillOpenView>();
  for (const open of opens) {
    const at = Date.parse(open.at);
    if (at < from || at > to) continue;
    const known = latest.get(open.code);
    if (!known || Date.parse(known.at) <= at) latest.set(open.code, open);
  }
  return [...latest.values()].sort((a, b) => Date.parse(a.at) - Date.parse(b.at));
}
