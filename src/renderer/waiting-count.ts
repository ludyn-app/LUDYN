import { useEffect, useState } from 'react';
import type { DeskItem, WaitingCard } from '../shared/api-types.ts';
import type { ApiClient } from './api.ts';
import type { LiveData } from './data.ts';

/** The desk's items without the ones a slip in the waiting tray already is: what stopped a member, asked once, not twice. */
export const deskWithout = (desk: DeskItem[], asking: ReadonlySet<string>): DeskItem[] => desk.filter((item) => !(item.kind === 'stopped' && item.reason === 'confirm' && item.memberId !== null && asking.has(item.memberId)));

/** Whether a slip asks what stopped its member: the others (a pass, a helper, a table's, a skill card's) are about something else. */
export const asksMember = (card: WaitingCard): boolean => !card.helper && !card.windowPass && !card.tableSlip && !card.overturnSlip && !card.writeUp;

/**
 * The slips waiting for the user in the waiting tray (pass slips and payment page slips), as My Desk's count uses them:
 * how many, and which members they are from. Read again whenever the worksheet changes.
 */
export function useWaitingSlips(client: ApiClient | null, data: LiveData): { count: number; members: Set<string>; asking: Set<string> } {
  const [slips, setSlips] = useState<{ count: number; members: Set<string>; asking: Set<string> }>({ count: 0, members: new Set(), asking: new Set() });
  useEffect(() => {
    if (!client) return;
    let alive = true;
    // A service member's send cards and hand-ins wait in the tray too.
    const load = () =>
      void Promise.all([client.listWaitingCards(), client.serviceWaiting().catch(() => []), client.assetWaiting().catch(() => [])])
        .then(([cards, services, orders]) => alive && setSlips({ count: cards.length + services.length + orders.length, members: new Set(cards.map((card) => card.memberId)), asking: new Set(cards.filter(asksMember).map((card) => card.memberId)) }))
        .catch(() => undefined);
    load();
    const stop = data.onEvent((event) => (event.topic === 'sheet.changed' || event.topic === 'service.changed' ? load() : undefined));
    return () => {
      alive = false;
      stop();
    };
    // data.onEvent, not data: the LiveData object is new on many renders, and a fetch must not be dropped by them.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [client, data.onEvent]);
  return slips;
}
