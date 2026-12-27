import { useCallback, useEffect, useState } from 'react';
import type { ApiClient } from './api.ts';
import type { LiveData } from './data.ts';
import { t } from './i18n.ts';
import { shownAddress } from '../shared/play-places.ts';

// The play window's lines on My Desk: "需要你登入…" when a member reached a sign-in, and "{name}在等你打開試玩窗" when a
// member wants to operate a tab the boss does not have open. Either one opens the play window at that tab.

export interface PlayLine {
  kind: 'sign-in' | 'waiting';
  projectId: string;
  tabId: string;
  memberId: string;
  text: string;
  key: string;
}

export function usePlayDeskLines(client: ApiClient, data: LiveData): PlayLine[] {
  const [lines, setLines] = useState<PlayLine[]>([]);
  const shown = data.setting<boolean>('playWindow.shown');
  const load = useCallback(() => {
    if (!shown) return setLines([]);
    const nameOf = (memberId: string) => Object.values(data.members).flat().find((member) => member.id === memberId)?.name ?? '';
    void Promise.all([client.listAllPlaySignIns().catch(() => ({ items: [] })), client.listPlayWaiting().catch(() => ({ items: [] }))]).then(([signIns, waiting]) =>
      setLines([
        ...signIns.items.map((one) => ({ kind: 'sign-in' as const, projectId: one.projectId, tabId: one.tabId, memberId: one.memberId, text: t('say.play.signInNeeded', { name: nameOf(one.memberId), url: shownAddress(one.url) }), key: `s${one.id}` })),
        ...waiting.items.map((one) => ({ kind: 'waiting' as const, projectId: one.projectId, tabId: one.tabId, memberId: one.memberId, text: t('say.play.waitingForWindow', { name: one.memberName }), key: `w${one.tabId}` })),
      ]),
    );
  }, [client, data.members, shown]);
  useEffect(load, [load]);
  useEffect(() => data.onEvent((event) => (event.topic === 'play.waiting' || event.topic === 'desk.changed' || event.topic === 'play.changed' ? load() : undefined)), [data, load]);
  return lines;
}

export function PlayDeskLines({ lines, onOpenPlay }: { lines: PlayLine[]; onOpenPlay(place: { projectId: string; tabId: string }): void }) {
  return (
    <>
      {lines.map((line) => (
        <li key={line.key} className="desk__item" data-testid="desk-play" data-kind={line.kind}>
          <span className="desk__sign" aria-hidden="true">
            ▶
          </span>
          <button className="button button--quiet desk__wokeLink" data-testid="desk-play-open" onClick={() => onOpenPlay({ projectId: line.projectId, tabId: line.tabId })}>
            {line.text}
          </button>
        </li>
      ))}
    </>
  );
}
