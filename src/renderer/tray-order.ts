import type { Quest, WaitingCard } from '../shared/api-types.ts';

// The order of the waiting tray: the user's own quest order, not how long anyone has waited. Projects in the order of
// the lineup; inside a project the quest order; several slips of one quest in the order they came; slips with no quest
// after all the others, in the order they came. How long a slip waited is only shown, never used to order.

type Key = [group: number, project: number, position: number, came: string, id: string];

function keyOf(card: WaitingCard, quests: ReadonlyMap<string, Quest>, projects: ReadonlyMap<string, number>): Key {
  const quest = card.questId === null ? undefined : quests.get(card.questId);
  if (!quest || quest.acceptedAt !== null) return [1, 0, 0, card.item.createdAt, card.item.id];
  return [0, projects.get(quest.projectId) ?? Number.MAX_SAFE_INTEGER, quest.position, card.item.createdAt, card.item.id];
}

function compare(a: Key, b: Key): number {
  for (let index = 0; index < a.length; index += 1) {
    const x = a[index]!;
    const y = b[index]!;
    if (x < y) return -1;
    if (x > y) return 1;
  }
  return 0;
}

/** The entries in tray order. `projectOrder`: the project ids as the lineup shows them. */
export function trayOrder<T extends { card: WaitingCard }>(entries: readonly T[], quests: readonly Quest[], projectOrder: readonly string[]): T[] {
  const byId = new Map(quests.map((quest) => [quest.id, quest]));
  const projects = new Map(projectOrder.map((id, index) => [id, index]));
  return entries
    .map((entry) => ({ entry, key: keyOf(entry.card, byId, projects) }))
    .sort((a, b) => compare(a.key, b.key))
    .map(({ entry }) => entry);
}
