import { useEffect, useState, type DragEvent, type KeyboardEvent, type ReactNode } from 'react';
import type { Member, Quest } from '../shared/api-types.ts';
import type { ApiClient } from './api.ts';
import type { LiveData } from './data.ts';
import { t } from './i18n.ts';
import { Icon } from './icons.tsx';
import { partDone } from './quest-holder.ts';
import { StaminaBar } from './QuestBits.tsx';
import { QuestBand, type QuestLook } from './QuestCard.tsx';
import { handsOf, type TeamData } from './team.ts';
import { failureText, formatDuration } from './ui.tsx';

// "手上的差事": everything the member has, on a ticket at the right of the work area when one member is in front, or on one
// line under each head side by side. Four zones, top to bottom: what is being done, what the user sent back, what stands
// in line (dragged into another order, the same order as the quest log's), and what the user has to look at, which is not
// in the member's hands any more. The checklist is the quest's parts; "files changed" is what LUDYN recorded this member
// changing, so it says nothing a turn did not really touch.

const partsOf = (team: TeamData, quest: Quest) => team.quests.filter((one) => one.parentId === quest.id);
const timeOf = (iso: string) => {
  const at = new Date(iso);
  return `${String(at.getHours()).padStart(2, '0')}:${String(at.getMinutes()).padStart(2, '0')}`;
};

/** The files LUDYN recorded this member changing that are still uncommitted, read again when a turn ends. */
function useMemberFiles(client: ApiClient, data: LiveData, member: Member): string[] {
  const [files, setFiles] = useState<string[]>([]);
  const turnOpen = member.now.turn !== null;
  useEffect(() => {
    let alive = true;
    const load = () =>
      void client
        .gitGroups(member.projectId)
        .then((groups) => alive && setFiles(groups.members.find((one) => one.memberId === member.id)?.paths ?? []))
        .catch(() => alive && setFiles([]));
    load();
    const off = data.onEvent((event) => {
      if (event.topic === 'sheet.changed' && event.id === member.id) load();
    });
    return () => {
      alive = false;
      off();
    };
    // data.onEvent, not data: the LiveData object is new on many renders, and each new one would read git again.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [client, data.onEvent, member.id, member.projectId, turnOpen]);
  return files;
}

interface TicketProps {
  client: ApiClient;
  data: LiveData;
  team: TeamData;
  member: Member;
  now: number;
  onOpenQuest?(questId: string): void;
}

/** The ticket at the right of one member's work area. */
export function QuestTicket({ client, data, team, member, now, onOpenQuest }: TicketProps) {
  const { count, doing, back, next, yours } = handsOf(team, member);
  const files = useMemberFiles(client, data, member);
  const [dragged, setDragged] = useState<string | null>(null);
  const [marker, setMarker] = useState<{ id: string; side: 'before' | 'after' } | null>(null);
  const [said, setSaid] = useState('');
  const place = (id: string, where: { before: string } | { after: string }) => client.placeQuest(id, where).catch((error: unknown) => setSaid(failureText(error)));
  const endDrag = () => (setDragged(null), setMarker(null));

  const over = (quest: Quest, event: DragEvent<HTMLLIElement>) => {
    if (dragged === null || dragged === quest.id) return setMarker(null);
    event.preventDefault();
    const box = event.currentTarget.getBoundingClientRect();
    const side = event.clientY < box.top + box.height / 2 ? 'before' : 'after';
    if (marker?.id !== quest.id || marker.side !== side) setMarker({ id: quest.id, side });
  };
  const drop = (quest: Quest, event: DragEvent<HTMLLIElement>) => {
    if (dragged === null || dragged === quest.id) return;
    event.preventDefault();
    const side = marker?.id === quest.id ? marker.side : 'before';
    void place(dragged, side === 'before' ? { before: quest.id } : { after: quest.id });
    endDrag();
  };
  const byKey = (quest: Quest, event: KeyboardEvent) => {
    if (!event.altKey || (event.key !== 'ArrowUp' && event.key !== 'ArrowDown')) return;
    event.preventDefault();
    const at = next.indexOf(quest) + (event.key === 'ArrowUp' ? -1 : 1);
    const other = next[at];
    if (other) void place(quest.id, event.key === 'ArrowUp' ? { before: other.id } : { after: other.id }).then(() => setSaid(t('say.quest.movedTo', { place: at + 1 })));
  };

  const card = (quest: Pick<Quest, 'id' | 'title'>, look: QuestLook, label: string, more: ReactNode, also: { sign?: string; time?: string; large?: boolean; again?: boolean; line?: Quest } = {}) => (
    <li
      key={quest.id}
      className="qc"
      data-testid="ticket-quest"
      data-quest={quest.id}
      data-look={look}
      data-size={also.large ? 'large' : undefined}
      data-dragging={dragged === quest.id}
      data-drop={also.line && marker?.id === quest.id ? marker.side : undefined}
      {...(also.line
        ? {
            draggable: true,
            onDragStart: (event: DragEvent<HTMLLIElement>) => {
              setDragged(quest.id);
              event.dataTransfer.effectAllowed = 'move';
            },
            onDragEnd: endDrag,
            onDragOver: (event: DragEvent<HTMLLIElement>) => over(also.line!, event),
            onDrop: (event: DragEvent<HTMLLIElement>) => drop(also.line!, event),
          }
        : {})}
    >
      <QuestBand look={look} label={label} again={also.again === true} {...(also.sign ? { sign: also.sign } : {})} {...(also.time ? { time: also.time } : {})} />
      <span className="qc__body">
        <button
          type="button"
          className="qc__title"
          data-testid={look === 'yours' ? 'open-yours' : 'open-in-hand'}
          title={`${quest.title}\n${t(also.line ? 'say.quest.lineHint' : 'do.graph.openQuest')}`}
          aria-keyshortcuts={also.line ? 'Alt+ArrowUp Alt+ArrowDown' : undefined}
          onClick={() => onOpenQuest?.(quest.id)}
          onKeyDown={also.line && ((event) => byKey(also.line!, event))}
        >
          <span data-testid={look === 'doing' ? 'in-hand-title' : undefined}>{quest.title}</span>
        </button>
        {more}
      </span>
    </li>
  );
  const why = (quest: Quest) =>
    quest.returned && (
      <span className="qc__meta qc__meta--back" data-testid="ticket-returned">
        {t('say.quest.youReturned', { note: quest.returned })}
      </span>
    );

  return (
    <aside className="questticket" data-testid="quest-ticket" data-count={count} aria-label={t('name.quest.inHandTicket')}>
      <h3 className="questticket__label">
        {t('name.quest.inHandTicket')} <b>{count}</b>
      </h3>
      <span className="wsaid" role="status" data-testid="ticket-said">
        {said}
      </span>
      {count === 0 && (
        <p className="questticket__none" data-testid="quest-ticket-none">
          {t('say.quest.noneInHand')}
        </p>
      )}
      <ul className="questticket__zones" data-testid="ticket-zones">
        {doing.map((quest, at) => {
          const parts = partsOf(team, quest);
          return card(
            quest,
            'doing',
            t('state.hand.doing'),
            <>
              <StaminaBar quest={quest} />
              {why(quest)}
              {parts.length > 0 && (
                <ul className="questticket__parts" data-testid="quest-ticket-parts">
                  {parts.map((part) => (
                    <li key={part.id} data-done={partDone(part)}>
                      <span className="questticket__box" aria-hidden="true" />
                      <span>{part.title}</span>
                    </li>
                  ))}
                </ul>
              )}
              {at === 0 && files.length > 0 && (
                <details className="questticket__more-files" data-testid="quest-ticket-files">
                  <summary>{t('say.quest.filesChanged', { n: files.length })}</summary>
                  <ul className="questticket__files">
                    {files.map((file) => (
                      <li key={file}>{file}</li>
                    ))}
                  </ul>
                </details>
              )}
            </>,
            { large: true, again: quest.returned !== undefined, ...(at === 0 && member.now.turn ? { time: formatDuration(now - Date.parse(member.now.turn.startedAt)) } : {}) },
          );
        })}
        {back.map((quest) => card(quest, 'back', t('state.hand.back'), why(quest)))}
        {next.map((quest, at) =>
          card(
            quest,
            'next',
            t('state.hand.next', { n: at + 1 }),
            <>
              <span className="qc__meta">{t('state.hand.notBegun')}</span>
              <span className="qc__grip" aria-hidden="true">
                <Icon name="action/drag" size={16} else="⋮⋮" />
              </span>
            </>,
            { sign: String(at + 1), line: quest },
          ),
        )}
        {yours.map(({ quest, at, asks }) =>
          card(quest, 'yours', t(asks ? 'state.hand.asks' : 'state.hand.yours'), <span className="qc__meta">{t(asks ? 'say.quest.askedAt' : 'say.quest.handedAt', { time: timeOf(at) })}</span>, asks ? { sign: '？' } : {}),
        )}
      </ul>
      {count + yours.length > 0 && <p className="questticket__foot">{t(next.length > 1 ? 'say.quest.ticketHowDrag' : 'say.quest.ticketHow')}</p>}
    </aside>
  );
}

/** Side by side: one line under each head, "手上的差事 N：{title} {done}/{total}", and how many stand in line. */
export function InHandStrip({ team, member, onOpenQuest }: { team: TeamData; member: Member; onOpenQuest?(questId: string): void }) {
  const { count, doing, back, next } = handsOf(team, member);
  const first = doing[0] ?? back[0] ?? next[0];
  const parts = first ? partsOf(team, first) : [];
  return (
    <p className="inhandstrip" data-testid="in-hand-strip" data-count={count}>
      {first ? (
        <>
          <span className="inhandstrip__label">
            {t('name.quest.inHandTicket')} {count}：
          </span>
          <span className="inhandstrip__title" data-testid="in-hand-title" title={first.title}>
            {onOpenQuest ? (
              <button type="button" className="openquest" data-testid="open-in-hand" title={`${first.title}\n${t('do.graph.openQuest')}`} onClick={() => onOpenQuest(first.id)}>
                {first.title}
              </button>
            ) : (
              first.title
            )}
          </span>
          {parts.length > 0 && (
            <span className="inhandstrip__count">
              {parts.filter(partDone).length}/{parts.length}
            </span>
          )}
          {next.length > 0 && first !== next[0] && (
            <span className="inhand__next" data-testid="up-next">
              {t('name.quest.upNext')} {next.length}
            </span>
          )}
        </>
      ) : (
        <span className="inhandstrip__none">{t('say.quest.noneInHand')}</span>
      )}
    </p>
  );
}
