import { useCallback, useEffect, useState } from 'react';
import type { DeskItem, DrawerNote, Line, Member, Quest } from '../shared/api-types.ts';
import type { LiveData } from './data.ts';
import type { WokeScrap } from '../shared/bench.ts';
import type { ShelfDeskLine } from '../shared/shelf.ts';

/** Everything about teamwork the screen shows, kept current by events. */
export interface TeamData {
  quests: Quest[];
  desk: DeskItem[];
  notes: DrawerNote[];
  /** Lines by project ID. */
  lines: Record<string, Line[]>;
  holdAll: boolean;
  /** Scraps set aside whose wake date came: one line each on My Desk. */
  woke: WokeScrap[];
  /** Knowledge lines for My Desk: the daily digest, backlog, held and doubted lessons. */
  shelfLines: ShelfDeskLine[];
  /** Reads the lines of a project if they are not there yet. */
  ensureLines(projectId: string): void;
  /**
   * How many times core said a quest changed (quest.changed), by quest ID. Every new stamp on its trail says so, also
   * when the summary stays the same (a refusal, a waiver): a quest's open detail is read again on it.
   */
  questTicks: Record<string, number>;
}

export function useTeam(data: LiveData): TeamData {
  const { client, onEvent, connection } = data;
  const [quests, setQuests] = useState<Quest[]>([]);
  const [desk, setDesk] = useState<DeskItem[]>([]);
  const [notes, setNotes] = useState<DrawerNote[]>([]);
  const [lines, setLines] = useState<Record<string, Line[]>>({});
  const [holdAll, setHoldAll] = useState(false);
  const [woke, setWoke] = useState<WokeScrap[]>([]);
  const [shelfLines, setShelfLines] = useState<ShelfDeskLine[]>([]);
  const [questTicks, setQuestTicks] = useState<Record<string, number>>({});

  const loadLines = useCallback(
    (projectId: string) => {
      if (!client) return;
      void client
        .listLines(projectId)
        .then((list) => setLines((current) => ({ ...current, [projectId]: list })))
        .catch(() => {});
    },
    [client],
  );

  // Loaded when the connection comes up (events sent while it was down are gone), then changed by events.
  useEffect(() => {
    if (!client || connection !== 'live') return;
    void client.listQuests().then(setQuests).catch(() => {});
    void client.listDesk().then(setDesk).catch(() => {});
    void client.listNotes().then(setNotes).catch(() => {});
    void client.getHoldAll().then((hold) => setHoldAll(hold.on)).catch(() => {});
    void client.listWoke().then(setWoke).catch(() => {});
    void client.shelfDesk().then(setShelfLines).catch(() => {});
    setLines({});
  }, [client, connection]);

  useEffect(
    () =>
      onEvent((event) => {
        if (!client) return;
        switch (event.topic) {
          case 'quest.changed': {
            const quest = event.data as Quest;
            setQuests((current) => (current.some((existing) => existing.id === quest.id) ? current.map((existing) => (existing.id === quest.id ? quest : existing)) : [...current, quest]));
            setQuestTicks((current) => ({ ...current, [quest.id]: (current[quest.id] ?? 0) + 1 }));
            break;
          }
          case 'desk.changed':
            void client.listDesk().then(setDesk).catch(() => {});
            void client.listWoke().then(setWoke).catch(() => {});
            void client.shelfDesk().then(setShelfLines).catch(() => {});
            break;
          case 'drawer.changed':
            void client.listNotes().then(setNotes).catch(() => {});
            break;
          case 'line.changed':
            loadLines((event.data as { projectId: string }).projectId);
            break;
          case 'hold.changed':
            setHoldAll((event.data as { on: boolean }).on);
            break;
          case 'project.removed':
          case 'member.removed':
            // Quests and desk items that went with them.
            void client.listQuests().then(setQuests).catch(() => {});
            void client.listDesk().then(setDesk).catch(() => {});
            void client.listNotes().then(setNotes).catch(() => {});
            break;
        }
      }),
    [client, onEvent, loadLines],
  );

  const ensureLines = useCallback(
    (projectId: string) => {
      if (!(projectId in lines)) loadLines(projectId);
    },
    [lines, loadLines],
  );

  return { quests, desk, notes, lines, holdAll, woke, shelfLines, ensureLines, questTicks };
}

/** Everything a member has, and what of theirs the user has to look at. */
export interface Hands {
  /** Being done: its words are in the terminal. More than one only when they were given before quests stood in line. */
  doing: Quest[];
  /** Sent back and not taken up again yet: goes before what stands in line. */
  back: Quest[];
  /** In line, in the quest log's order. */
  next: Quest[];
  /** The three above: what is in the member's hands. */
  count: number;
  /** With the user: handed in, or a question asked. Not in the member's hands. */
  yours: Array<{ quest: Pick<Quest, 'id' | 'title'>; at: string; asks: boolean }>;
}
export function handsOf(team: TeamData, member: Pick<Member, 'id'>): Hands {
  const mine = team.quests.filter((quest) => quest.holderMemberId === member.id && quest.acceptedAt === null).sort((a, b) => a.position - b.position || a.createdAt.localeCompare(b.createdAt));
  const waiting = mine.filter((quest) => quest.upNext);
  const yours = team.desk.flatMap((item) => {
    if (item.memberId !== member.id || (item.kind !== 'turned-in' && item.kind !== 'reply')) return [];
    const quest = team.quests.find((one) => one.id === item.questId);
    return quest && quest.acceptedAt === null && quest.holder.kind === 'boss' ? [{ quest, at: item.createdAt, asks: item.kind === 'reply' }] : [];
  });
  return {
    doing: mine.filter((quest) => !quest.upNext).sort((a, b) => b.heldSince.localeCompare(a.heldSince)),
    back: waiting.filter((quest) => quest.returned !== undefined),
    next: waiting.filter((quest) => quest.returned === undefined),
    count: mine.length,
    yours,
  };
}

/** Stamina as a fraction used, 0–1; null when the quest has no limit. */
export const staminaUsed = (quest: Quest): number | null => (quest.stamina.limitMs === null ? null : Math.min(1, quest.stamina.usedMs / quest.stamina.limitMs));
