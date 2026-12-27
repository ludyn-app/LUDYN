import { useCallback, useEffect, useRef, useState, type FormEvent } from 'react';
import type { Member, Project } from '../../shared/api-types.ts';
import { BOSS, canHandOut, workRows, type WorkRow } from '../../shared/work-list.ts';
import type { ApiClient } from '../api.ts';
import { ArtRelatedRow } from '../ArtRelated.tsx';
import { AdviceCast, AdviceLine, AdviceReminder, useAssignAdvice } from '../AssignAdvice.tsx';
import { CliLogo } from '../CliLogo.tsx';
import type { LiveData } from '../data.ts';
import { t } from '../i18n.ts';
import { JobTag } from '../JobTag.tsx';
import { useCoversPlay } from '../play-cover.ts';
import { heldLine, openLine } from '../progress/work-bits.tsx';
import { HandCount, nothingIn, QuestWords, titleOf } from '../QuestBits.tsx';
import { DoneAgain, QuestBand } from '../QuestCard.tsx';
import { handsOf, type TeamData } from '../team.ts';
import { CLI_NAME, Face, failureText, shownSituation } from '../ui.tsx';
import { closeAssign, pickAssignWork, useAssignAsk, useAssignWork, type AssignAsk } from './open.ts';
import './assign-panel.css';

// 交辦: what, to whom, and, when that member has something in hand, before or after it. The same panel from the member's
// page, the roster, the work board, the quest log and the numbers page; it lies beside the page and does not stop it, so a
// card can still be carried from the board onto a member while it is open.

const READ_AFTER_MS = 200;
const EMPTY = { title: '', text: '' };
type Words = typeof EMPTY;

interface Props {
  client: ApiClient;
  data: LiveData;
  team: TeamData;
  /** The project in front: the panel goes when another one comes. */
  projectId: string | null;
}

export function AssignPanel({ client, data, team, projectId }: Props) {
  const ask = useAssignAsk();
  const project = data.projects.find((one) => one.id === ask?.projectId);
  const members = ask ? (data.members[ask.projectId] ?? []) : [];
  const stays = ask !== null && project !== undefined && members.length > 0 && ask.projectId === projectId;
  useEffect(() => {
    if (ask && !stays) closeAssign();
  }, [ask, stays]);
  if (!stays) return null;
  return <Panel key={ask.projectId} client={client} data={data} team={team} project={project} members={members} ask={ask} />;
}

function Panel({ client, data, team, project, members, ask }: Omit<Props, 'projectId'> & { project: Project; members: Member[]; ask: AssignAsk }) {
  useCoversPlay();
  const picked = useAssignWork();
  const [way, setWay] = useState<'own' | 'board'>(ask.workId ? 'board' : 'own');
  const [own, setOwn] = useState<Words>(ask.initial ?? EMPTY);
  /** The picked card's words, as the user changed them; null: as the card has them. */
  const [changed, setChanged] = useState<Words | null>(null);
  const [chosen, setChosen] = useState<string | null>(ask.memberId ?? null);
  const [order, setOrder] = useState<'last' | 'first'>('last');
  const [artRelated, setArtRelated] = useState<boolean | undefined>(undefined);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [rows, setRows] = useState<WorkRow[] | null>(null);
  const panel = useRef<HTMLElement | null>(null);

  const reload = useCallback(() => void client.workList(project.id).then((list) => setRows(workRows(list))).catch(() => setRows((now) => now ?? [])), [client, project.id]);
  const { onEvent } = data;
  useEffect(() => {
    reload();
    let timer: ReturnType<typeof setTimeout> | undefined;
    const stop = onEvent((event) => {
      if (!event.topic.startsWith('work.') && !event.topic.startsWith('quest.')) return;
      timer ??= setTimeout(() => {
        timer = undefined;
        reload();
      }, READ_AFTER_MS);
    });
    return () => {
      stop();
      clearTimeout(timer);
    };
  }, [onEvent, reload]);

  // Asked again while open: what is given takes its place, the rest (words being written, too) stays.
  const asked = useRef(ask);
  useEffect(() => {
    if (asked.current === ask) return;
    asked.current = ask;
    if (ask.memberId) setChosen(ask.memberId);
    if (ask.workId) (setWay('board'), setChanged(null));
    else if (ask.initial) (setWay('own'), setOwn(ask.initial));
    setOrder('last');
    setError(null);
  }, [ask]);

  const nameOf = (id: string | null) => (id === BOSS ? t('name.boss') : id?.startsWith('service:') ? id.slice(8) : (members.find((one) => one.id === id)?.name ?? ''));
  const open = (rows ?? []).filter(canHandOut);
  const row = way === 'board' ? (open.find((one) => one.id === picked) ?? null) : null;
  const cardWords = row ? { title: row.title, text: [row.about, openLine(row, nameOf)].filter(Boolean).join('\n') } : EMPTY;
  const words = way === 'own' ? own : (changed ?? cardWords);
  const setWords = (next: Words) => (way === 'own' ? setOwn(next) : setChanged(next));

  // Nobody named: whom the card is meant for, or else who has the least in hand.
  const freest = () => members.reduce((best, one) => (handsOf(team, one).count < handsOf(team, best).count ? one : best));
  const guess = useRef<string | null>(null);
  const meant = members.find((one) => one.id === row?.memberId);
  const member = members.find((one) => one.id === chosen) ?? meant ?? members.find((one) => one.id === (guess.current ??= freest().id)) ?? members[0]!;
  const hands = handsOf(team, member);
  const doing = hands.doing[0] ?? null;

  const advising = useAssignAdvice({ client, data, project, members, memberId: member.id, title: words.title, text: words.text, onMember: (one) => setChosen(one.id) });

  const send = async (scopeConfirmed: boolean) => {
    setBusy(true);
    setError(null);
    try {
      const quest = { title: titleOf(words.title, words.text), text: words.text, ...(artRelated === undefined ? {} : { artRelated }), ...(order === 'first' && hands.count > 0 ? { first: true } : {}), scopeConfirmed };
      await (row ? client.handOutWork(project.id, [{ id: row.id, memberId: member.id, ...quest }]) : client.assignQuest(member.id, quest));
      ask.onSent?.();
      closeAssign();
    } catch (failure) {
      setError(failureText(failure));
      setBusy(false);
    }
  };
  const ready = !busy && !nothingIn(words.title, words.text) && (way === 'own' || row !== null);
  const submit = (event: FormEvent) => {
    event.preventDefault();
    if (ready) void advising.check(send);
  };

  // The keyboard goes to what is left to do: the words, or, with those there, the button that sends.
  useEffect(() => {
    if (ask.workId && ask.memberId) advising.sendButton.current?.focus();
    else if (ask.workId) panel.current?.querySelector<HTMLElement>('[data-testid="assign-who"][aria-pressed="true"]')?.focus();
    else panel.current?.querySelector<HTMLElement>('[data-testid="assign-title"]')?.focus();
  }, [ask]);
  // Esc closes it from inside, or with the keyboard nowhere: a terminal beside it keeps its own Esc.
  const inviting = advising.inviting !== null;
  useEffect(() => {
    const key = (event: KeyboardEvent) => {
      if (event.key !== 'Escape' || event.defaultPrevented || inviting || document.querySelector('[role="dialog"][aria-modal="true"]')) return;
      const at = document.activeElement;
      if (at && at !== document.body && !panel.current?.contains(at)) return;
      closeAssign();
    };
    window.addEventListener('keydown', key);
    return () => window.removeEventListener('keydown', key);
  }, [inviting]);
  // A card opened with is brought into sight among the others, once.
  const seen = useRef<string | null>(null);
  useEffect(() => {
    if (!row || seen.current === row.id) return;
    seen.current = row.id;
    panel.current?.querySelector('.qc[data-picked="true"]')?.scrollIntoView({ block: 'nearest' });
  }, [row]);

  const roleOf = (one: Member) => data.roles.find((role) => role.id === one.roleId);
  const opener = members.find((one) => one.id === ask.memberId)?.name ?? '';

  return (
    <>
      <div className="assign__veil" aria-hidden="true" />
      <aside className="assign" role="dialog" aria-label={t('name.quest.assignTo', { name: member.name })} data-testid="assign-dialog" data-from={ask.from} data-member={member.id} ref={panel}>
        <header className="assign__head">
          <h2 className="assign__tag">{t('do.quest.assign')}</h2>
          <span className="assign__from" data-testid="assign-from">
            {t(`say.assign.from.${ask.from}`, { name: opener })}
          </span>
          <button type="button" className="assign__x" data-testid="assign-close" aria-label={t('do.close')} title={t('do.close')} onClick={closeAssign}>
            ✕
          </button>
        </header>
        <form id="assign-form" className="assign__scroll" data-testid="assign-scroll" onSubmit={submit}>
          <h3 className="assign__step assign__step--ways">
            <i>1</i>
            {t('name.assign.what')}
          <span className="assign__ways" role="group" aria-label={t('name.assign.what')}>
            <button type="button" data-testid="assign-way-own" aria-pressed={way === 'own'} onClick={() => setWay('own')}>
              {t('do.assign.write')}
            </button>
            <button type="button" data-testid="assign-way-board" aria-pressed={way === 'board'} onClick={() => setWay('board')}>
              {t('do.assign.pick')}
            </button>
          </span>
          </h3>
          {way === 'own' ? (
            <QuestWords title={own.title} text={own.text} onTitle={(title) => setOwn({ ...own, title })} onText={(text) => setOwn({ ...own, text })} />
          ) : (
            <>
              {rows !== null && open.length === 0 && (
                <p className="form__hint" data-testid="assign-board-none">
                  {t('say.assign.boardNone')}
                </p>
              )}
              {open.length > 0 && (
                <div className="assign__board" data-testid="assign-board">
                  {open.map((one) => (
                    <article key={one.id} className="qc" data-look="open" data-picked={one.id === row?.id}>
                      <QuestBand look="open" label={one.memberId ? t('say.work.meantFor', { name: nameOf(one.memberId) }) : t('state.assign.open')} />
                      <span className="qc__body">
                        <button type="button" className="qc__title" data-testid="assign-card" data-card-id={one.id} aria-pressed={one.id === row?.id} title={one.title} onClick={() => (setChanged(null), pickAssignWork(one.id))}>
                          {one.title}
                        </button>
                      </span>
                      {one.id === row?.id && (
                        <span className="qc__check" aria-hidden="true">
                          ✓
                        </span>
                      )}
                    </article>
                  ))}
                </div>
              )}
              {row && (
                <>
                  {row.waitsOpen.length > 0 && (
                    <p className="assign__said" data-testid="assign-held">
                      {heldLine(row, nameOf)}
                    </p>
                  )}
                  <details className="assign__words" key={row.id}>
                    <summary data-testid="assign-see-words">
                      {t('do.assign.seeWords')} <small>{t('say.work.noUndo')}</small>
                    </summary>
                    <QuestWords title={words.title} text={words.text} onTitle={(title) => setWords({ ...words, title })} onText={(text) => setWords({ ...words, text })} />
                  </details>
                </>
              )}
            </>
          )}

          <h3 className="assign__step">
            <i>2</i>
            {t('name.assign.who')}
          </h3>
          <div className="assign__who" role="group" aria-label={t('name.assign.who')}>
            {members.map((one) => {
              const has = handsOf(team, one);
              return (
                <button key={one.id} type="button" className="assign__member" data-testid="assign-who" data-member={one.id} aria-pressed={one.id === member.id} onClick={() => setChosen(one.id)}>
                  <Face avatar={roleOf(one)?.avatar} situation={shownSituation(one)} className="assign__face" />
                  <span className="assign__main">
                    <span className="assign__name">
                      <span>{one.name}</span>
                      <JobTag role={roleOf(one)} />
                      <span className="assign__cli">
                        <CliLogo cli={one.cli} size={12} named />
                        {CLI_NAME[one.cli]}
                      </span>
                    </span>
                    <span className="assign__doing" title={has.doing[0]?.title}>
                      <span>{has.doing[0] ? `▶ ${t('say.assign.doing', { title: has.doing[0].title })}` : has.yours.length > 0 ? t('say.assign.yours', { n: has.yours.length }) : has.count > 0 ? t('say.assign.inLine', { n: has.count }) : t('say.assign.free')}</span>
                      {has.doing[0]?.returned !== undefined && <DoneAgain />}
                    </span>
                  </span>
                  <span className="hands">
                    {has.count > 0 ? <HandCount n={has.count} /> : <span className="hands__none">{t('state.assign.empty')}</span>}
                  </span>
                </button>
              );
            })}
          </div>
          <AdviceLine advising={advising} />
          {member.toolsMissing && (
            <p className="form__hint" data-testid="assign-no-tools" role="status">
              {t(`say.quest.noTools.${member.toolsMissing}`, { name: member.name })}
            </p>
          )}
          <ArtRelatedRow client={client} projectId={project.id} memberId={member.id} value={artRelated} onChange={setArtRelated} />

          {hands.count > 0 ? (
            <div className="assign__when">
              <h3 className="assign__step">
                <i>3</i>
                {t('name.assign.order')}
              </h3>
              <p className="assign__has" data-testid="assign-has">
                {doing ? t('say.assign.has', { name: member.name, n: hands.count, title: doing.title }) : t('say.assign.hasWaiting', { name: member.name, n: hands.count })}
              </p>
              <fieldset className="assign__orders" aria-label={t('name.assign.order')}>
                {(['last', 'first'] as const).map((one) => (
                  <label key={one} className="assign__order">
                    <input type="radio" name="assign-order" data-testid={`assign-order-${one}`} checked={order === one} onChange={() => setOrder(one)} />
                    <span>
                      <b>{t(`do.assign.${one}`)}</b>
                      <small>{one === 'last' ? t('say.assign.last', { n: hands.next.length + 1 }) : t(doing ? 'say.assign.first' : 'say.assign.firstNext')}</small>
                    </span>
                  </label>
                ))}
              </fieldset>
            </div>
          ) : (
            <p className="form__hint">{t('say.quest.assignHow', { name: member.name })}</p>
          )}
        </form>
        <footer className="assign__end">
          {error && (
            <p className="form__error" role="alert">
              {error}
            </p>
          )}
          <AdviceReminder advising={advising} send={send} />
          <div className="assign__buttons">
            {/* Where it goes stays in sight when the choice itself is scrolled away. */}
            {hands.count > 0 && !advising.stopped && (
              <span className="assign__goes" data-testid="assign-goes">
                {order === 'first' ? t('do.assign.first') : t('state.hand.next', { n: hands.next.length + 1 })}
              </span>
            )}
            <button className="button" type="button" data-testid="assign-cancel" onClick={closeAssign}>
              {t('do.cancel')}
            </button>
            {!advising.stopped && (
              <button className="button button--primary" type="submit" form="assign-form" data-testid="assign-send" ref={advising.sendButton} disabled={!ready}>
                {t('name.quest.assignTo', { name: member.name })}
              </button>
            )}
          </div>
        </footer>
      </aside>
      <AdviceCast advising={advising} />
    </>
  );
}
