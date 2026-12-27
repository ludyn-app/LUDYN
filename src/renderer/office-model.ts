// What the office shows, worked out from LUDYN's own data (the office and desk pet). Pure: no drawing here. The 3D
// scene (office-scene.ts) and the desk pet take this and draw it.

import type { CliId, CliQuota, Member, Project, Quest } from '../shared/api-types.ts';

/** A member's situation as the window works it out (ui.tsx shownSituation). */
export type Situation = 'working' | 'asking' | 'finished' | 'crashed' | 'away' | 'fresh' | 'break';

/** How a member is acted out at a desk. */
export interface Act {
  /** The model's animation: the two characters carry Drink, Idle, SitBlock, SitType, SitWait, Walk. */
  clip: 'SitType' | 'SitWait' | 'SitBlock' | 'Walk' | 'Idle' | null;
  /** Off to the tea corner along the walkway, then drinks (a member on a break). */
  tea: boolean;
  /** The sign over the head. */
  sign: 'busy' | 'ask' | 'done' | 'crash' | null;
  /** Counts as waiting for the user (stopped on a question, round done, crashed). */
  needsYou: boolean;
  /** Drawn a little faded (just arrived, nothing done yet). */
  faded: boolean;
  /** Not in the room at all: the desk stays empty. */
  absent: boolean;
}

export function actOf(situation: Situation): Act {
  const base: Act = { clip: null, tea: false, sign: null, needsYou: false, faded: false, absent: false };
  switch (situation) {
    case 'working':
      return { ...base, clip: 'SitType', sign: 'busy' };
    case 'asking':
      return { ...base, clip: 'SitWait', sign: 'ask', needsYou: true };
    case 'finished':
      return { ...base, clip: 'SitWait', sign: 'done', needsYou: true };
    case 'crashed':
      return { ...base, clip: 'SitBlock', sign: 'crash', needsYou: true };
    case 'break':
      return { ...base, clip: 'Walk', tea: true };
    case 'fresh':
      return { ...base, clip: 'SitWait', faded: true };
    case 'away':
      return { ...base, absent: true };
  }
}

export interface OfficeMember {
  id: string;
  name: string;
  /** What they do, as words; none for a role without one. */
  job?: string;
  situation: Situation;
  /** Position in the lineup (smaller first). */
  position: number;
}

/** The smallest room has four desks; the larger ones more (office/office-plan.ts). */
export const DESKS = 4;

/**
 * Who sits at the desks: those waiting for the user first, then those working, then the rest who are in the room; a
 * member who is away is never seated. The chosen ones keep their lineup order from desk 0, so a desk does not change
 * hands just because someone's situation changed order among the seated.
 */
export function seats(members: readonly OfficeMember[], desks = DESKS): Array<OfficeMember | null> {
  const rank = (one: OfficeMember) => (actOf(one.situation).needsYou ? 0 : one.situation === 'working' ? 1 : 2);
  const chosen = members
    .filter((one) => !actOf(one.situation).absent)
    .sort((a, b) => rank(a) - rank(b) || a.position - b.position)
    .slice(0, desks)
    .sort((a, b) => a.position - b.position);
  return Array.from({ length: desks }, (_, index) => chosen[index] ?? null);
}

/** The quests board: counts from the quest log and the members. */
export interface QuestBoard {
  working: number;
  needsYou: number;
  toAccept: number;
  away: number;
  acceptedToday: number;
}

/** Same stamps as the Quest Log (QuestLog.tsx questStamp): dropped, accepted, back on the desk to accept, being worked on. */
function stampOf(quest: Quest): 'dropped' | 'accepted' | 'to-accept' | 'working' {
  if (quest.droppedAt !== null) return 'dropped';
  if (quest.acceptedAt !== null) return 'accepted';
  if (quest.holder.kind === 'boss') return 'to-accept';
  return 'working';
}

const sameDay = (iso: string, now: Date) => {
  const at = new Date(iso);
  return at.getFullYear() === now.getFullYear() && at.getMonth() === now.getMonth() && at.getDate() === now.getDate();
};

export function questBoard(quests: readonly Quest[], members: readonly OfficeMember[], now: Date): QuestBoard {
  const main = quests.filter((quest) => quest.parentId === null);
  return {
    working: main.filter((quest) => stampOf(quest) === 'working').length,
    // "Needs you" is the members waiting for the user, as on the members board and the lamp.
    needsYou: members.filter((one) => actOf(one.situation).needsYou).length,
    toAccept: main.filter((quest) => stampOf(quest) === 'to-accept').length,
    away: members.filter((one) => one.situation === 'away').length,
    acceptedToday: main.filter((quest) => stampOf(quest) === 'accepted' && sameDay(quest.acceptedAt!, now)).length,
  };
}

/** The members board (F4): at most four lines, the rest as "還有 {count} 位". */
export interface MembersBoard {
  total: number;
  lines: Array<{ id: string; name: string; job?: string; situation: Situation; needsYou: boolean }>;
  more: number;
}

export function membersBoard(members: readonly OfficeMember[], lines = 4): MembersBoard {
  const ordered = [...members].sort((a, b) => a.position - b.position);
  const shown = ordered.slice(0, lines);
  return {
    total: members.length,
    lines: shown.map((one) => ({ id: one.id, name: one.name, ...(one.job ? { job: one.job } : {}), situation: one.situation, needsYou: actOf(one.situation).needsYou })),
    more: Math.max(0, ordered.length - shown.length),
  };
}

/** The usage board (F5): the same quota data as the top bar, one bar per CLI; the larger window's share used. */
export interface UsageBar {
  cli: CliId;
  usedPercent: number | null;
}

export function usageBoard(quotas: readonly CliQuota[]): UsageBar[] {
  const order: CliId[] = ['claude-code', 'codex', 'antigravity'];
  return order.map((cli) => {
    // With more than one sign-in: the fullest.
    const used = quotas
      .filter((one) => one.cli === cli && !one.noQuota)
      .flatMap((quota) => [quota.fiveHour, quota.sevenDay])
      .filter((window) => window !== null).map((window) => window.usedPercent);
    return { cli, usedPercent: used.length > 0 ? Math.max(...used) : null };
  });
}

/** A line of a wall board's list. */
export interface WallLine {
  title: string;
  side: string;
}
/** What the boards the user can choose show, from the same quests and members as the page. */
export interface WallLists {
  doing: WallLine[];
  waiting: WallLine[];
  accepted: WallLine[];
  /** How full each one's context is, the fullest first. */
  context: Array<{ name: string; percent: number }>;
  clock: { time: string; day: string };
  note: string;
}
export function wallLists(quests: readonly Quest[], members: readonly Member[], now: Date, locale: string, note: string): WallLists {
  const main = quests.filter((quest) => quest.parentId === null).sort((a, b) => a.position - b.position);
  const time = (at: Date) => new Intl.DateTimeFormat(locale, { hour: '2-digit', minute: '2-digit', hour12: false }).format(at);
  const day = (at: Date) => new Intl.DateTimeFormat(locale, { month: 'numeric', day: 'numeric' }).format(at);
  return {
    doing: main.filter((quest) => stampOf(quest) === 'working').map((quest) => ({ title: quest.title, side: quest.holder.kind === 'boss' ? '' : quest.holder.name })),
    waiting: main.filter((quest) => stampOf(quest) === 'to-accept').map((quest) => ({ title: quest.title, side: '' })),
    accepted: main
      .filter((quest) => stampOf(quest) === 'accepted')
      .sort((a, b) => (a.acceptedAt! < b.acceptedAt! ? 1 : -1))
      .map((quest) => ({ title: quest.title, side: sameDay(quest.acceptedAt!, now) ? time(new Date(quest.acceptedAt!)) : day(new Date(quest.acceptedAt!)) })),
    context: members
      .flatMap((member) => (typeof member.usage?.context?.usedPercent === 'number' ? [{ name: member.name, percent: member.usage.context.usedPercent }] : []))
      .sort((a, b) => b.percent - a.percent),
    clock: { time: time(now), day: new Intl.DateTimeFormat(locale, { month: 'long', day: 'numeric', weekday: 'long' }).format(now) },
    note,
  };
}

/** Under this width the desk pet's boards show only what can be read. */
export const SHORT_BOARDS_UNDER = 560;
/** The desk pet's width range for the wheel. */
export const PET_WIDTH = { min: 280, max: 720 } as const;

/**
 * Which project's office the desk pet shows: the one in front in the main window; with none in front, the open project
 * with the most members waiting for the user (the project list's order breaks a tie); else the first open one.
 */
export function petProject(projects: readonly Project[], waiting: (projectId: string) => number, front: string | null): Project | null {
  const open = projects.filter((project) => project.isOpen);
  const inFront = open.find((project) => project.id === front);
  if (inFront) return inFront;
  let best: Project | null = null;
  for (const project of open) if (best === null || waiting(project.id) > waiting(best.id)) best = project;
  return best;
}
