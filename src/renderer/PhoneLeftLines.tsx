import { useCallback, useEffect, useState } from 'react';
import type { PhoneLeft } from '../shared/phone.ts';
import type { ApiClient } from './api.ts';
import { t } from './i18n.ts';

// My Desk's line for a phone that cancelled its pairing itself (docs/api/phone.md §3 leave): 「『{name}』取消了配對。」 with
// 知道了. The phone is already gone from Settings › 手機; the line stays until the user puts it away.

type Events = { onEvent(listener: (event: { topic: string }) => void): () => void };

/** The phones that left, read again whenever the phone side changes. */
export function usePhoneLeft(client: ApiClient, data: Events): PhoneLeft[] {
  const [left, setLeft] = useState<PhoneLeft[]>([]);
  const load = useCallback(() => void client.phone().then((state) => setLeft(state.left ?? [])).catch(() => setLeft([])), [client]);
  useEffect(load, [load]);
  useEffect(() => data.onEvent((event) => (event.topic === 'phone' ? load() : undefined)), [data, load]);
  return left;
}

export function PhoneLeftLines({ client, left, onFail }: { client: ApiClient; left: PhoneLeft[]; onFail(error: unknown): void }) {
  return (
    <>
      {left.map((one) => (
        <li key={one.id} className="desk__item workles__deskline" data-testid="desk-phone-left" data-left={one.id}>
          <span className="desk__sign" aria-hidden="true">
            ☏
          </span>
          <span className="workles__desktext" data-testid="desk-phone-left-text">
            {one.name ? t('say.phone.left', { name: one.name }) : t('say.phone.leftNoName')}
          </span>
          <button className="button button--quiet" data-testid="desk-phone-left-seen" onClick={() => void client.phoneLeftSeen(one.id).catch(onFail)}>
            {t('do.dismiss')}
          </button>
        </li>
      ))}
    </>
  );
}
