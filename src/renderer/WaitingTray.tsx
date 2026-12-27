import { useEffect, useRef, useState } from 'react';
import type { Member, Quest, WaitingCard } from '../shared/api-types.ts';
import type { ApiClient } from './api.ts';
import type { LiveData } from './data.ts';
import { t, type MessageKey } from './i18n.ts';
import { Face, formatDuration, shownSituation } from './ui.tsx';
import { Card } from './Worksheet.tsx';
import { TableSlip } from './TableSlip.tsx';
import { OverturnSlip } from './OverturnSlip.tsx';
import { WriteUpSlip } from './WriteUpSlip.tsx';
import { HelperSlip } from './HelperSlip.tsx';
import { PassSlip } from './PassSlip.tsx';
import { lineupOf } from './Lineup.tsx';
import { afterRelease } from './pointer.ts';
import { trayOrder } from './tray-order.ts';
import { asksMember } from './waiting-count.ts';
import { TriageAsk, useTriageOpen } from './TriageAsk.tsx';
import { TriageSlip } from './TriageSlip.tsx';
import { AssetTray } from './AssetOrders.tsx';
import { ServiceTray } from './Service.tsx';
import type { TablePlan } from './RoundTablePanel.tsx';

// The waiting tray (候批匣): every slip of every member that waits for the user, in My Desk, in the user's quest order
// (quest order; tray-order.ts). Slips are answered where they are; a heavy item's "allow" is only in the member's
// workspace. Opening the tray never takes the keyboard (F8 does, on purpose).

/** How long an answered slip stays where it was, shrunk to a strip, before the ones below move up. */
const STRIP_MS = 500;
/** How long the slips that moved up refuse clicks: a press must not land on a slip that slid under the pointer. */
const SETTLE_MS = 400;

interface Shown {
  card: WaitingCard;
  /** live: waiting or in wet ink; leaving: answered, shown as a strip until the others move up. */
  phase: 'live' | 'leaving';
  /** Moved up a moment ago: no clicks until the movement is over. */
  settling: boolean;
}

export function WaitingTray({ client, data, quests, now, onGoTo, onOpenTablePlan }: { client: ApiClient; data: LiveData; quests: Quest[]; now: number;onGoTo(place: { projectId: string; memberId: string }): void; onOpenTablePlan?(plan: TablePlan): void }) {
  // What taking or leaving the assistant's letter did: a line at the top of the tray for a while.
  const [said, setSaid] = useState<string | null>(null);
  useEffect(() => {
    if (!said) return;
    const timer = setTimeout(() => setSaid(null), 8000);
    return () => clearTimeout(timer);
  }, [said]);
  const [shown, setShown] = useState<Shown[]>([]);
  // The list as last set, so that what follows a fetch or a timer is worked out from the newest one.
  const shownRef = useRef<Shown[]>([]);
  const commit = (next: Shown[]) => {
    shownRef.current = next;
    setShown(next);
  };
  // What was just settled; a triage letter says how it was settled once that is read (two letters with the same
  // title, one left and one taken, read as the same line twice).
  const [recent, setRecent] = useState<Array<{ card: WaitingCard; how: string | null }>>([]);
  const [sendCards, setSendCards] = useState(0);
  const [orders, setOrders] = useState(0);
  const serviceCount = sendCards + orders;
  const timers = useRef(new Set<ReturnType<typeof setTimeout>>());
  const later = (ms: number, action: () => void) => {
    const timer = setTimeout(() => {
      timers.current.delete(timer);
      action();
    }, ms);
    timers.current.add(timer);
  };
  useEffect(() => () => timers.current.forEach(clearTimeout), []);

  // The quest order, read when the list is put in order (quest order).
  const projectOrder = lineupOf(data).map(({ project }) => project.id);
  const order = useRef({ quests, projectOrder });
  order.current = { quests, projectOrder };
  // Puts the list in tray order. A slip that changed place because of LUDYN (a new slip came in above it, the order
  // changed) refuses clicks while it settles, like the ones that move up after an answer.
  const arrange = (next: Shown[], before: Shown[]): Shown[] => {
    const sorted = trayOrder(next, order.current.quests, order.current.projectOrder);
    let moved = false;
    const result = sorted.map((entry, index) => {
      const was = before.findIndex((one) => one.card.item.id === entry.card.item.id);
      if (was === -1 || was === index || entry.phase !== 'live') return entry;
      moved = true;
      return { ...entry, settling: true };
    });
    if (moved) later(SETTLE_MS, () => commit(shownRef.current.map((one) => ({ ...one, settling: false }))));
    return result;
  };
  const orderKey = quests.map((quest) => `${quest.id}:${quest.position}:${quest.acceptedAt ?? ''}`).join(' ') + '|' + projectOrder.join(' ');
  useEffect(() => {
    // Nothing moves under a held mouse button: the new order waits for the release.
    return afterRelease(() => commit(arrange(shownRef.current, shownRef.current)));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [orderKey]);

  useEffect(() => {
    let current = true;
    const load = () =>
      client
        .listWaitingCards()
        .then((cards) => {
          if (!current) return;
          afterRelease(() => current && apply(cards));
        })
        .catch(() => undefined);
    const apply = (cards: WaitingCard[]) => {
      const before = shownRef.current;
      const fresh = new Map(cards.map((card) => [card.item.id, card]));
      const next: Shown[] = [];
      const leaving: WaitingCard[] = [];
      for (const entry of before) {
        const card = fresh.get(entry.card.item.id);
        if (card) next.push({ ...entry, card, phase: 'live' });
        else if (entry.phase === 'live') {
          // Answered: a strip where it was; the slips below move up only after a moment.
          next.push({ ...entry, phase: 'leaving' });
          leaving.push(entry.card);
        } else next.push(entry);
      }
      for (const card of cards) if (!before.some((entry) => entry.card.item.id === card.item.id)) next.push({ card, phase: 'live', settling: false });
      commit(arrange(next, before));
      for (const gone of leaving) {
        later(STRIP_MS, () => {
          setRecent((list) => [{ card: gone, how: null }, ...list].slice(0, 3));
          if (gone.triage) {
            void client
              .getTriage(gone.triage.id)
              .then((matter) => setRecent((list) => list.map((entry) => (entry.card.item.id === gone.item.id ? { ...entry, how: matter.state } : entry))))
              .catch(() => undefined);
          }
          const now = shownRef.current;
          const at = now.findIndex((one) => one.card.item.id === gone.item.id);
          if (at === -1) return;
          commit(now.filter((_, index) => index !== at).map((one, index) => (index >= at ? { ...one, settling: true } : one)));
          later(SETTLE_MS, () => commit(shownRef.current.map((one) => ({ ...one, settling: false }))));
        });
      }
    };
    void load();
    const stop = data.onEvent((event) => {
      if (event.topic === 'sheet.changed') void load();
    });
    return () => {
      current = false;
      stop();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [client, data.onEvent]);

  // F8 is carried out by the desk these slips lie on (desk/DeskStage.tsx), and only there: when both moved the
  // keyboard, a press could end on the second slip.

  const members: Member[] = Object.values(data.members).flat();
  // Members whose CLI stopped on a question LUDYN cannot answer (no slip for it): only a line, no buttons.
  const terminalOnly = members.filter((member) => member.now.question !== null && !shown.some((entry) => entry.card.memberId === member.id && asksMember(entry.card)));
  // YOLO's pick in wet ink is not counted: it is on its way unless taken back.
  const live = shown.filter((entry) => entry.phase === 'live' && !(entry.card.item.state === 'stamped' && entry.card.item.yolo?.state === 'picked')).length + serviceCount;
  const triageOpen = useTriageOpen(client, data, shown.map((entry) => members.find((one) => one.id === entry.card.memberId)?.projectId ?? ''));

  return (
    <section className="tray" data-testid="tray" data-count={live} aria-label={t('name.tray')}>
      <h3 className="tray__title">
        {t('name.tray')} <span className="tray__count">{live}</span>
      </h3>
      <p className="tray__hint">{t('say.tray.hint')}</p>
      {said && (
        <p className="tray__said" role="status" data-testid="tray-said">
          {said}
        </p>
      )}
      {shown.length === 0 && terminalOnly.length === 0 && serviceCount === 0 && <p className="tray__empty">{t('say.tray.empty')}</p>}
      <ul className="tray__list">
        {shown.map(({ card, phase, settling }) => {
          const member = members.find((one) => one.id === card.memberId);
          const tableSlip = card.tableSlip;
          const overturnSlip = card.overturnSlip;
          if (!member && !tableSlip && !overturnSlip) return null;
          const quest = card.questId === null ? undefined : quests.find((one) => one.id === card.questId);
          const role = data.roles.find((one) => one.id === member?.roleId);
          return (
            <li key={card.item.id} className="tray__card" data-testid="tray-card" data-item={card.item.id} data-kind={tableSlip || overturnSlip ? 'table' : card.windowPass ? 'permission' : card.triage ? 'letter' : card.writeUp ? 'report' : card.helper ? 'helper' : card.item.kind} data-member={member?.id ?? ''} data-phase={phase} data-settling={settling} tabIndex={-1}>
              <header className="tray__who">
                {member && <Face avatar={role?.avatar} situation={shownSituation(member)} className="tray__face" />}
                <strong>{member?.name ?? data.projects.find((project) => project.id === (tableSlip?.projectId ?? overturnSlip?.projectId))?.name}</strong>
                {quest && <span className="tray__quest">{card.item.kind === 'question' ? t('say.decision.on', { quest: quest.title }) : quest.title}</span>}
                <span className="tray__since">{formatDuration(now - Date.parse(card.item.createdAt))}</span>
              </header>
              {phase === 'leaving' ? (
                <p className="tray__strip" data-testid="tray-strip">
                  {card.item.summary ?? card.item.questions?.[0]?.question ?? ''}
                </p>
              ) : (
                <>
                  {card.item.kind === 'question' && card.soFar.length > 0 && (
                    <div className="tray__soFar">
                      <small>{t('say.tray.soFar')}</small>
                      <ul>
                        {card.soFar.map((line, index) => (
                          <li key={index}>{line}</li>
                        ))}
                      </ul>
                    </div>
                  )}
                  {/* A window pass: only taken to the work area from here, never allowed. */}
                  {tableSlip || overturnSlip || !member ? (
                    tableSlip ? <TableSlip client={client} slip={tableSlip} /> : overturnSlip && <OverturnSlip client={client} slip={overturnSlip} />
                  ) : card.windowPass ? (
                    <PassSlip client={client} pass={card.windowPass} memberName={member.name} inTray={{ onGoTo: () => onGoTo({ projectId: member.projectId, memberId: member.id }) }} />
                  ) : card.triage ? (
                    <TriageSlip
                      client={client}
                      matter={card.triage}
                      onSeeSlip={() => card.triage!.raisedBy && onGoTo({ projectId: card.triage!.projectId, memberId: card.triage!.raisedBy })}
                      onOpenTable={(plan) => onOpenTablePlan?.(plan)}
                      onSaid={setSaid}
                    />
                  ) : card.writeUp ? (
                    <WriteUpSlip client={client} writeUp={card.writeUp} memberName={member.name} />
                  ) : card.helper ? (
                    <HelperSlip client={client} helper={card.helper} memberName={member.name} />
                  ) : (
                    <Card decision={card.item.kind === 'question' && quest !== undefined} client={client} member={member} item={card.item} now={now} onToTerminal={() => onGoTo({ projectId: member.projectId, memberId: member.id })} inTray={{ onGoTo: () => onGoTo({ projectId: member.projectId, memberId: member.id }) }} />
                  )}
                  {/* Ask the project's resident assistant first: only a member's own waiting slip. */}
                  {member && !card.triage && !card.windowPass && !card.writeUp && !card.helper && card.item.kind === 'question' && card.item.state === 'waiting' && <TriageAsk client={client} data={data} projectId={member.projectId} source="slip" sourceRef={card.item.id} asker={member} open={triageOpen} />}
                  {/* A slip that hangs on a quest is a decision: the quest waits with it. */}
                  {card.item.kind === 'question' && quest && !overturnSlip && !card.triage && (
                    <p className="tray__hint" data-testid="tray-decision">
                      {t('say.decision.waits')}
                    </p>
                  )}
                </>
              )}
            </li>
          );
        })}
        {terminalOnly.map((member) => (
          <li key={`terminal-${member.id}`} className="tray__card tray__card--terminal" data-testid="tray-terminal" data-kind="stopped" data-member={member.id}>
            <header className="tray__who">
              <Face avatar={data.roles.find((role) => role.id === member.roleId)?.avatar} situation={shownSituation(member)} className="tray__face" />
              <strong>{member.name}</strong>
            </header>
            <p className="tray__stuck">{t('say.tray.toTerminal')}</p>
            <button className="button button--primary" onClick={() => onGoTo({ projectId: member.projectId, memberId: member.id })}>
              {t('do.tray.goTo')}
            </button>
          </li>
        ))}
      </ul>
      {/* A service member's send cards and hand-ins are the tray's too. */}
      <ServiceTray client={client} data={data} onCount={setSendCards} />
      {/* Work done by hand that waits for "start" or a picture. */}
      <AssetTray client={client} data={data} onCount={setOrders} />
      {recent.length > 0 && (
        <div className="tray__recent" data-testid="tray-recent">
          <small>{t('name.tray.recent')}</small>
          <ul>
            {recent.map(({ card, how }) => {
              const name = members.find((one) => one.id === card.memberId)?.name ?? (card.tableSlip ? t('name.rt') : card.overturnSlip ? t('name.shelf.wall') : '');
              const what = card.item.summary ?? card.item.questions?.[0]?.question ?? '';
              return (
                <li key={card.item.id} data-testid="tray-recent-line">
                  {card.triage ? t('say.tray.recentLetter', { name, how: how && ['taken', 'left', 'opened', 'withdrawn', 'answered'].includes(how) ? t(`name.tray.how.${how}` as MessageKey) : '…', title: what }) : `${name}：${what}`}
                </li>
              );
            })}
          </ul>
        </div>
      )}
    </section>
  );
}
