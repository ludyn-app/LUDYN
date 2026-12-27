import type { DeskItem, Quest } from '../shared/api-types.ts';

// Who has a quest, as the screens ask it: a member, a service member, or the user only when `holder.kind` is "boss".
// `holderMemberId` is null for a service member too, so no screen tests that for "with the user". No React here, so
// that it can be tested on its own.

type Held = Pick<Quest, 'holder'>;

/** Whether it is in the user's own hands. */
export const withUser = (quest: Held): boolean => quest.holder.kind === 'boss';

/** The ID of whoever has it; "boss" for the user. */
export const holderKey = (quest: Held): string => quest.holder.id ?? 'boss';

/** Whether this service member has it, unfinished. */
export const heldByService = (quest: Pick<Quest, 'holder' | 'acceptedAt'>, serviceId: string): boolean => quest.acceptedAt === null && quest.holder.kind === 'service' && quest.holder.id === serviceId;

/** Which stamp a quest wears: dropped, accepted, back on your desk to accept, or being worked on. */
export function questStamp(quest: Pick<Quest, 'holder' | 'acceptedAt' | 'droppedAt'>): 'dropped' | 'accepted' | 'to-accept' | 'working' {
  if (quest.droppedAt !== null) return 'dropped';
  if (quest.acceptedAt !== null) return 'accepted';
  return withUser(quest) ? 'to-accept' : 'working';
}

/** Whether a part is ticked on its whole quest's ticket: it came back; a dropped one did not. */
export const partDone = (part: Pick<Quest, 'acceptedAt' | 'droppedAt'>): boolean => part.acceptedAt !== null && part.droppedAt === null;

/** Whether an idea is done: something started from it was taken in, and nothing started from it is still going. */
export const ideaDone = (stamps: ReadonlyArray<{ state: string }>): boolean =>
  stamps.some((stamp) => stamp.state === 'finished') && stamps.every((stamp) => stamp.state === 'finished' || stamp.state === 'dropped' || stamp.state === 'removed');

/** What a design doc link says of who has its work (core's LinkWithWork). */
interface LinkWork {
  drawerNoteId: string | null;
  holderMemberId: string | null;
  finished: boolean;
  dropped?: boolean;
  turnedInBy?: string | null;
  serviceName?: string | null;
  waitingForUser?: boolean;
  doneBy?: string | null;
}

/**
 * How a link's work stands and whose name goes with it: kept in the drawer, dropped, finished, handed in and waiting on the user's
 * desk, or being worked on; by a member or by a service member.
 */
export function linkWork(link: LinkWork, nameOf: (memberId: string) => string): { state: 'in-drawer' | 'dropped' | 'finished' | 'turned-in' | 'working'; name: string } {
  const byMember = link.holderMemberId ?? link.turnedInBy ?? link.doneBy ?? null;
  const name = byMember !== null ? nameOf(byMember) : (link.serviceName ?? '');
  if (link.drawerNoteId) return { state: 'in-drawer', name: link.holderMemberId ? nameOf(link.holderMemberId) : '' };
  if (link.dropped) return { state: 'dropped', name };
  if (link.finished) return { state: 'finished', name };
  const handedIn = link.waitingForUser === true || (!link.holderMemberId && Boolean(link.turnedInBy));
  return { state: handedIn ? 'turned-in' : 'working', name };
}

/** What on the user's desk came from this member or service member (a stop has its own sign). */
export const deskOf = (desk: readonly DeskItem[], id: string): DeskItem[] => desk.filter((item) => (item.memberId ?? item.serviceId) === id && item.kind !== 'stopped');
