import { useEffect, useState } from 'react';
import type { ApiClient } from '../api.ts';
import { t } from '../i18n.ts';
import type { DeskItem } from '../../shared/api-types.ts';

// The desk's answer to a turn-in (art references, third version): a style book draft takes effect only where its
// difference is seen, so for its turn-in 收下 is 到美術參考看差異, which opens 企劃室's art references at that board's style book.
// Core refuses the desk's accept for it too (style_book_take_in_planning). 退回再做 stays on the desk.

/** The window event App listens to, to open 企劃室 at a board's style book. */
export const OPEN_STYLE_BOOK = 'ludyn:open-style-book';

/** The window event App listens to, to open 企劃室's store prep at an item (a member's store text draft, batch 3). */
export const OPEN_STORE_ITEM = 'ludyn:open-store-item';
export const openStoreItem = (projectId: string, itemId: string) => window.dispatchEvent(new CustomEvent(OPEN_STORE_ITEM, { detail: { projectId, itemId } }));

/** Asks App to open 企劃室 at a board's style book (with 看和上一版的差異 on, from a quest). */
export const openStyleBook = (projectId: string, boardId: string, compare = false) => window.dispatchEvent(new CustomEvent(OPEN_STYLE_BOOK, { detail: { projectId, boardId, compare } }));

export function TurnInAccept({ client, item, run, body = {}, onTaken }: { client: ApiClient; item: DeskItem; run(action: Promise<unknown>): void; body?: Record<string, unknown>; onTaken?(answer: unknown): void }) {
  // undefined while asking; null: not a style book's turn-in.
  const [boardId, setBoardId] = useState<string | null | undefined>(undefined);
  // The same for a store text draft (batch 3): taken in only on the store page, after 看改稿.
  const [storeItem, setStoreItem] = useState<{ projectId: string; itemId: string } | null | undefined>(undefined);
  useEffect(() => {
    if (!item.questId) return (setBoardId(null), setStoreItem(null));
    void client
      .questStyleBook(item.questId)
      .then((read) => setBoardId(read.boardId))
      .catch(() => setBoardId(null));
    void client
      .questStoreDraft(item.questId)
      .then((read) => setStoreItem(read.draft))
      .catch(() => setStoreItem(null));
  }, [client, item.questId]);
  // While asking whether it is a style book's or a store draft's turn-in: 收下 drawn plain and disabled (a click waits),
  // and data-ready says when the answer is in (the desk's one vermilion is drawn only then).
  if (boardId === undefined || storeItem === undefined) {
    return (
      <span style={{ display: 'contents' }} data-testid="desk-item-answer" data-ready="false">
        <button className="button" disabled data-testid="desk-item-accept">
          {t('do.desk.accept')}
        </button>
      </span>
    );
  }
  if (storeItem !== null) {
    return (
      <span style={{ display: 'contents' }} data-testid="desk-item-answer" data-ready="true">
        <button className="button button--primary" data-testid="desk-item-see-store-draft" onClick={() => openStoreItem(storeItem.projectId, storeItem.itemId)}>
          {t('do.store.seeDraft')}
        </button>
      </span>
    );
  }
  if (boardId !== null) {
    return (
      <span style={{ display: 'contents' }} data-testid="desk-item-answer" data-ready="true">
        <button className="button button--primary" data-testid="desk-item-see-style-book" onClick={() => item.projectId && openStyleBook(item.projectId, boardId)}>
          {t('do.sb.seeDiff')}
        </button>
      </span>
    );
  }
  return (
    <span style={{ display: 'contents' }} data-testid="desk-item-answer" data-ready="true">
      <button className="button button--primary" data-testid="desk-item-accept" onClick={() => run(client.deskAction(item.id, 'accept', body).then((answer) => onTaken?.(answer)))}>
        {t('do.desk.accept')}
      </button>
    </span>
  );
}
