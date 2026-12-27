import { useEffect, useState } from 'react';
import { TurnInAccept } from './art/StyleBookDesk.tsx';
import { StyleCompare } from './art/StyleCompare.tsx';
import { onDesk, UpdateLines } from './UpdateLine.tsx';
import { OwnToolFaultLines } from './OwnToolsPanel.tsx';
import { ProofDeskLines } from './ProofTicket.tsx';
import { useDeskPile } from './desk-count.ts';
import { WaitingTray } from './WaitingTray.tsx';
import { AwayDeskCard, AwayDeskLine } from './Away.tsx';
import { YoloDeskLine } from './Yolo.tsx';
import { EngineDeskLines } from './EnginePanel.tsx';
import { PlayDeskLines } from './PlayDeskLines.tsx';
import type { YoloState } from '../shared/api-types.ts';
import type { AwayState, CallCheck, DeskItem, DrawerNote, Member, Project, QuotaNotice, ServiceMember, SheetTurn } from '../shared/api-types.ts';
import { AssetReview, useAssetReview } from './AssetOrders.tsx';
import { useServicesOf } from './Service.tsx';
import type { ApiClient } from './api.ts';
import type { LiveData } from './data.ts';
import type { TablePlan } from './RoundTablePanel.tsx';
import { getLocale, t, type MessageKey } from './i18n.ts';
import { lineupOf } from './Lineup.tsx';
import type { TeamData } from './team.ts';
import { reasonText } from './Trail.tsx';
import { shownAnswer } from '../shared/crew-pick.ts';
import { Face, formatDuration, shownSituation } from './ui.tsx';
import { QuotaNoticeLine } from './Usage.tsx';
import { MovedPaper, OwnSignInPaper } from './OwnSignIn.tsx';
import type { HandoverPicture } from '../shared/api-types.ts';
import { picturesOfLatestTurnIn } from './handover-pictures.ts';
import { PictureStrip } from './HandoverPictures.tsx';
import { HandedFiles } from './HandedFiles.tsx';
import { SlipDesignPart } from './design/BuiltDifferently.tsx';
import { QuestSimulations } from './numbers/QuestSimulations.tsx';
import { TurnInText } from './game-text/TurnInText.tsx';
import { addKeptLines, EstimateGapLines, KeptLines, NO_SEND_BACK_CHOICE, sayKept, SendBackLessons, TurnInFindings, useEstimateGaps, type FindingChoice, type KeptLine, type SendBackChoice } from './LessonsFromWork.tsx';
import type { SentBack, TakenIn } from '../shared/lessons-from-work.ts';
import { PhoneLeftLines, usePhoneLeft } from './PhoneLeftLines.tsx';
import { DeskGlass } from './desk/DeskGlass.tsx';
import { DeskCall, type Called } from './desk/DeskCall.tsx';
import { DeskStage, type FrontPaper } from './desk/DeskStage.tsx';

interface Props {
  client: ApiClient;
  data: LiveData;
  team: TeamData;
  now: number;
  onClose(): void;
  onGoTo(place: { projectId: string; memberId: string }): void;
  onAddMember(project: Project): void;
  /** Counts F8 presses: each one moves the keyboard to the next slip in the waiting tray. */
  trayFocus?: number;
  /** An item to bring into sight (the progress page). */
  itemFocus?: { itemId: string; at: number } | null;
  /** A scrap set aside woke up: open it on the Bench. */
  onOpenScrap(woke: { scrapId: string; projectId: string }): void;
  /** A knowledge line: open the Shelf on those lessons. */
  onOpenShelf(line: { projectId: string; kind: 'digest' | 'backlog' | 'doubted' | 'held' | 'awaiting' | 'flopped' | 'heard' | 'lesson' | 'wiki' | 'sysmap' | 'roundtable' | 'tidy' | 'fold'; lessonId?: string; mapId?: string }): void;
  onFail(error: unknown): void;
  /** A studio lesson doubted in 2 or more projects: settings → 工作室書架. */
  onOpenStudio?(): void;
  /** Limits at 95%. */
  quotaNotices: QuotaNotice[];
  /** A play window line (a sign-in, a member waiting for the play window): open the play window at that tab. */
  onOpenPlay?(place: { projectId: string; tabId: string }): void;
  /** The resident assistant's suggested round table: the bench's form, filled in. */
  onOpenTablePlan?(plan: TablePlan): void;
  /** "I'm away for a while": its card on top, the last report under Other. */
  away?: AwayState | null;
  onAwayChange?(): void;
  onAwayReport?(spellId: string): void;
  /** YOLO's last summary under Other, until the next YOLO. */
  yolo?: YoloState | null;
  onYoloSummary?(): void;
}

/** One sign per kind, as a character: told apart by shape, not by colour. */
const SIGN: Record<DeskItem['kind'] | 'stale', string> = { reply: '✉', stopped: '?', gate: '⇢', 'turned-in': '✓', stale: '▤' };

/**
 * My Desk: one list of what waits for the user, in the order of the user's own lineup, and for
 * the same member oldest first. Each item says what it is with a sign and one sentence.
 * Turned-in work is accepted one by one. The desk never makes a member work; only what is
 * pressed here does.
 */
export function DeskPanel({ client, data, team, now, onClose, onGoTo, trayFocus = 0, itemFocus = null, onAddMember, onOpenScrap, onOpenShelf, onFail, onOpenStudio, quotaNotices, onOpenPlay, onOpenTablePlan, away = null, onAwayChange, onAwayReport, yolo = null, onYoloSummary }: Props) {
  const everyone = lineupOf(data).flatMap(({ members }) => members);
  // Service members can be who a hand-over goes to, and who turned something in.
  const services = useServicesOf(client, data, [...new Set(team.desk.flatMap((item) => (item.projectId ? [item.projectId] : [])))].sort());
  const order =(item: DeskItem) => {
    const at = everyone.findIndex((member) => member.id === item.memberId);
    return at < 0 ? everyone.length : at;
  };
  // One list for the desk and for the number on the rail (desk-count.ts).
  const pile = useDeskPile(client, data, team, quotaNotices);
  const { stale, update, faults, proofs, playLines, engineNow, gaps, phonesLeft, ownSignIn } = pile;
  const items = [...pile.items].sort((a, b) => order(a) - order(b) || a.createdAt.localeCompare(b.createdAt));
  const run = (action: Promise<unknown>) => void action.catch(onFail);
  // Lessons kept from the work: a line for each lesson just kept here.
  const [kept, setKept] = useState<KeptLine[]>([]);

  const addKept = (lines: KeptLine[]) => setKept(addKeptLines(lines));

  // The telephone: it calls whoever sent the paper in front; a call goes on while other papers are turned.
  const [inFront, setInFront] = useState<FrontPaper | null>(null);
  const [called, setCalled] = useState<Called | null>(null);
  const sentBy = everyone.find((member) => member.id === inFront?.memberId);
  const onPhone = everyone.find((member) => member.id === called?.memberId);
  const [check, setCheck] = useState<{ memberId: string; is: CallCheck } | null>(null);
  const [asked, setAsked] = useState(0);
  const turnOf = sentBy?.now.turn?.startedAt ?? null;
  useEffect(() => {
    if (!sentBy) return;
    let here = true;
    const { id } = sentBy;
    // Not known: it can be tried, and the call says what is wrong.
    client.canCall(id).then((is) => here && setCheck({ memberId: id, is }), () => here && setCheck({ memberId: id, is: { can: true, knowsUntil: null } }));
    return () => void (here = false);
  }, [client, sentBy?.id, sentBy?.cli, turnOf, asked]);
  const known = check !== null && check.memberId === sentBy?.id ? check.is : null;

  return (
    <DeskStage
      onFront={setInFront}
      phone={{
        name: sentBy?.name ?? null,
        ready: known !== null,
        why: known === null || known.can ? null : t(known.why === 'cli' ? 'say.deskcall.notThisCli' : 'say.deskcall.nothingYet'),
        call: () => inFront && sentBy && known?.can && !called && setCalled(inFront),
        panel: called && onPhone ? <DeskCall client={client} called={called} member={onPhone} role={data.roles.find((role) => role.id === onPhone.roleId)} onEnd={() => (setCalled(null), setAsked((n) => n + 1))} /> : null,
      }}
      onClose={onClose}
      trayFocus={trayFocus}
      itemFocus={itemFocus}
      glass={<DeskGlass members={everyone} now={now} />}
    >
      {onAwayChange && onAwayReport && <AwayDeskCard client={client} data={data} state={away} onChange={onAwayChange} onReport={onAwayReport} />}
      <WaitingTray client={client} data={data} quests={team.quests} now={now} onGoTo={onGoTo} {...(onOpenTablePlan ? { onOpenTablePlan } : {})} />
      {pile.count === 0 && kept.length === 0 && !(onAwayReport && away && !away.now && away.last?.endedAt) && <p className="desk__none">{t('say.desk.empty')}</p>}
      <ul className="desk__list" data-testid="desk-list">
        {ownSignIn?.items.map((one) => <OwnSignInPaper key={one.cli} client={client} data={data} own={one} />)}
        {ownSignIn?.moved && <MovedPaper client={client} names={ownSignIn.moved} />}
        {items.map((item) => (
          <Item key={item.id} client={client} data={data} item={item} members={everyone} services={services} projects={data.projects} now={now} onGoTo={onGoTo} onAddMember={onAddMember} run={run} since={team.quests.find((quest) => quest.id === item.questId)?.createdAt} onKept={addKept} />
        ))}
        <KeptLines lines={kept} onOpen={(line) => onOpenShelf({ projectId: line.projectId, kind: 'lesson', lessonId: line.lessonId })} onDismiss={(key) => setKept((now) => now.filter((line) => line.key !== key))} />
        <PhoneLeftLines client={client} left={phonesLeft} onFail={onFail} />
        <EstimateGapLines client={client} gaps={gaps} onKept={(line) => addKept([{ key: `gap${line.lessonId}`, projectId: line.projectId, lessonId: line.lessonId, text: t('say.workLesson.kept', { title: line.title }) }])} onFail={onFail} />
        {stale.length > 0 && <StaleNotes client={client} notes={stale} members={everyone} run={run} />}
        {team.woke.map((woke) => (
          <li key={woke.scrapId} className="desk__item" data-testid="desk-woke">
            <span className="desk__sign" aria-hidden="true">
              ☼
            </span>
            <button className="button button--quiet desk__wokeLink" data-testid="desk-woke-open" onClick={() => onOpenScrap(woke)}>
              {t('say.desk.woke', { title: woke.title, project: data.projects.find((project) => project.id === woke.projectId)?.name ?? '' })}
            </button>
          </li>
        ))}
        <UpdateLines client={client} view={onDesk(update)} desk onFail={onFail} />
        <OwnToolFaultLines client={client} data={data} faults={faults} onFail={onFail} />
        <ProofDeskLines client={client} data={data} slips={proofs} onFail={onFail} onGoTo={onGoTo} />
        <EngineDeskLines data={data} now={engineNow} />
        {onOpenPlay && <PlayDeskLines lines={playLines} onOpenPlay={onOpenPlay} />}
        {quotaNotices.map((notice) => (
          <QuotaNoticeLine key={`${notice.cli}${notice.signIn}${notice.window}`} notice={notice} onDismiss={() => run(client.dismissUsageNotice(notice.cli, notice.window, notice.signIn))} />
        ))}
        {onAwayReport && <AwayDeskLine state={away} onReport={onAwayReport} />}
        {onYoloSummary && <YoloDeskLine state={yolo} onOpen={onYoloSummary} />}
        {team.shelfLines.map((line) => line.kind === 'studio_doubted' ? (
          // Doubted in 2 or more projects: the user decides whether to draw its reach back.
          <li key={`studio${line.lessonId}`} className="desk__item" data-testid="desk-shelf" data-kind="studio_doubted">
            <span className="desk__sign" aria-hidden="true">
              ❖
            </span>
            <button className="button button--quiet desk__wokeLink" data-testid="desk-studio-open" onClick={() => onOpenStudio?.()}>
              {t('say.desk.shelf.studio_doubted', { claim: line.claim, count: line.count })}
            </button>
          </li>
        ) : line.kind === 'heard' && 'lessonId' in line && line.lessonId ? (
          // A rule put in force by the boss's own words: the boss is told, and can undo it.
          <li key={`heard${line.lessonId}`} className="desk__item" data-testid="desk-shelf" data-kind="heard">
            <span className="desk__sign" aria-hidden="true">
              ❖
            </span>
            <button className="button button--quiet desk__wokeLink" data-testid="desk-shelf-open" onClick={() => onOpenShelf(line)}>
              {t('say.desk.shelf.heard', { claim: line.claim ?? '', project: data.projects.find((project) => project.id === line.projectId)?.name ?? '' })}
            </button>
            <button className="button button--quiet" data-testid="desk-heard-undo" onClick={() => run(client.setLessonTrust(line.lessonId!, 'retired'))}>
              {t('name.desk.shelf.heardUndo')}
            </button>
          </li>
        ) : (
          <li key={`${line.projectId}${line.kind}`} className="desk__item" data-testid="desk-shelf" data-kind={line.kind}>
            <span className="desk__sign" aria-hidden="true">
              ❖
            </span>
            <button className="button button--quiet desk__wokeLink" data-testid="desk-shelf-open" onClick={() => onOpenShelf(line)}>
              {t(`say.desk.shelf.${line.kind}` as MessageKey, { count: line.count, project: data.projects.find((project) => project.id === line.projectId)?.name ?? '' })}
            </button>
          </li>
        ))}
      </ul>
    </DeskStage>
  );
}

interface ItemProps {
  client: ApiClient;
  item: DeskItem;
  members: Member[];
  services: ServiceMember[];
  data: LiveData;
  projects: Project[];
  now: number;
  onGoTo(place: { projectId: string; memberId: string }): void;
  onAddMember(project: Project): void;
  run(action: Promise<unknown>): void;
  /** When the quest was made: what the member wrote on the Shelf and the Bench since then. */
  since?: string;
  /** Lessons kept by sending back or taking it: a line each on the desk. */
  onKept?(lines: KeptLine[]): void;
}

function Item({ client, data, item, members, services, projects, now, onGoTo, onAddMember, run, since, onKept }: ItemProps) {
  const [text, setText] = useState('');
  const [choice, setChoice] = useState<SendBackChoice>(NO_SEND_BACK_CHOICE);
  const [findings, setFindings] = useState<FindingChoice>(new Map());
  const [other, setOther] = useState('');
  const review = useAssetReview(client, data, item.kind === 'turned-in' && item.serviceId !== null ? item.questId : null);
  const [pictures, setPictures] = useState<HandoverPicture[]>([]);
  const turnedIn = item.kind === 'turned-in' ? item.questId : null;
  useEffect(() => void (turnedIn && client.getQuest(turnedIn).then((quest) => setPictures(picturesOfLatestTurnIn(quest.pictures))).catch(() => {})), [client, turnedIn]);
  const meantFor = item.targetMemberId ?? item.targetServiceId;
  const target = [...members, ...services].find((one) => one.id === meantFor);
  const project = projects.find((candidate) => candidate.id === item.projectId);
  const mates = [...members, ...services].filter((one) => one.projectId === item.projectId && one.id !== (item.memberId ?? item.serviceId));
  const send = (action: 'reply' | 'send-back') => {
    if (text.trim() === '') return;
    if (action === 'reply') {
      run(client.deskAction(item.id, action, { text }).then(() => setText('')));
      return;
    }
    // 退回再做: with 記住 and the lessons the boss names; the reason is the same words.
    const body = { text, ...(choice.remember ? { remember: choice.remember } : {}), ...(choice.blame.length > 0 ? { blame: choice.blame } : {}) };
    run(
      client.deskAction(item.id, action, body).then((answer) => {
        setText('');
        setChoice(NO_SEND_BACK_CHOICE);
        keptFrom(answer as SentBack);
      }),
    );
  };
  const keptFrom = (answer: Partial<SentBack & TakenIn>) => {
    if (onKept && item.projectId) sayKept(client, item.projectId, item.id, answer, onKept);
  };
  const sender = members.find((one) => one.id === item.memberId);
  const who = item.memberName || t('name.boss');
  const sentence =
    item.kind === 'reply'
      ? t('say.desk.kind.reply', { name: who })
      : item.kind === 'stopped'
        ? t('say.desk.kind.stopped', { name: who })
        : item.kind === 'gate'
          ? target
            ? t('say.desk.kind.gate', { name: who, target: target.name })
            : t('say.desk.kind.gateNobody', { name: who })
          : t('say.desk.kind.turnedIn', { name: who });
  // Work done by hand is taken in on its asset order: its files, what it cost and their rights, in one press.
  if (review !== null) {
    return (
      <li className="deskitem" data-testid="desk-item" data-kind={item.kind} data-reason={item.reason ?? ''} data-member="" data-restated={item.restated}>
        <p className="deskitem__head">
          <span className="deskitem__sign" aria-hidden="true">
            {SIGN[item.kind]}
          </span>
          <strong data-testid="desk-item-kind">{sentence}</strong>
          {item.questTitle && <span className="deskitem__quest">{item.questTitle}</span>}
          <span className="deskitem__age">{formatDuration(now - Date.parse(item.createdAt))}</span>
        </p>
        {item.questId && <SlipDesignPart client={client} questId={item.questId} memberId={null} nameOf={(id) => members.find((member) => member.id === id)?.name ?? ''} />}
        {item.questId && <StyleCompare client={client} questId={item.questId} />}
        {review?.inbox && <AssetReview client={client} order={review} inbox={review.inbox} mates={mates} {...(onKept ? { onKept } : {})} />}
      </li>
    );
  }

  return (
    <li className="deskitem" data-testid="desk-item" data-item={item.id} tabIndex={-1} data-kind={item.kind} data-reason={item.reason ?? ''} data-member={item.memberId ?? ''} data-restated={item.restated}>
      <p className="deskitem__head">
        {sender && <Face avatar={data.roles.find((role) => role.id === sender.roleId)?.avatar} situation={shownSituation(sender)} className="tray__face" />}
        <span className="deskitem__sign" aria-hidden="true">
          {SIGN[item.kind]}
        </span>
        <strong data-testid="desk-item-kind">{sentence}</strong>
        {item.questTitle && <span className="deskitem__quest">{item.questTitle}</span>}
        <span className="deskitem__age">{formatDuration(now - Date.parse(item.createdAt))}</span>
      </p>
      {item.kind === 'gate' && (
        <p className="deskitem__why" data-testid="desk-item-why">
          {item.reason && reasonText(item.reason)}
        </p>
      )}
      {item.kind === 'stopped' && (
        <p className="deskitem__why" data-testid="desk-item-why">
          {item.reason === 'confirm' ? t('say.desk.confirm') : t('say.desk.looksLikeQuestion')}
          {item.restated && (
            <span className="deskitem__restated" data-testid="desk-item-restated">
              {t('state.desk.restated')}
            </span>
          )}
        </p>
      )}
      {item.snapshot && (
        <pre className="deskitem__text" data-testid="desk-item-text">
          {item.snapshot}
        </pre>
      )}
      <HandedFiles files={item.files} pictures={pictures} className="stamp__files" />

      {(item.kind === 'reply' || item.kind === 'stopped' || item.kind === 'turned-in') && (
        <form
          className="deskitem__reply"
          onSubmit={(event) => {
            event.preventDefault();
            send(item.kind === 'turned-in' ? 'send-back' : 'reply');
          }}
        >
          <input
            className="input"
            data-testid="desk-item-input"
            placeholder={item.kind === 'turned-in' ? t('say.desk.whyAgain') : item.reason === 'confirm' ? t('say.desk.typeKeys') : t('say.desk.typeReply')}
            value={text}
            onChange={(event) => setText(event.target.value)}
          />
          {item.kind !== 'turned-in' && (
            <button className="button button--primary" type="submit" data-testid="desk-item-send" disabled={text.trim() === ''}>
              {t('name.desk.reply')}
            </button>
          )}
          {item.kind === 'turned-in' && (
            <button className="button" type="submit" data-testid="desk-item-send-back" disabled={text.trim() === ''}>
              {t('do.desk.sendBack')}
            </button>
          )}
        </form>
      )}
      {item.kind === 'turned-in' && item.questId && <SendBackLessons client={client} questId={item.questId} reason={text} value={choice} onChange={setChoice} />}
      {item.kind === 'turned-in' && item.questId && <TurnInFindings client={client} questId={item.questId} value={findings} onChange={setFindings} />}

      {item.kind === 'turned-in' && item.memberId && since && <Written client={client} memberId={item.memberId} since={since} />}
      {/* What was played and assumed, or that nothing was handed in with it. */}
      {item.kind === 'turned-in' && item.questId && <QuestSimulations client={client} questId={item.questId} onAsk={setText} />}
      {item.kind === 'turned-in' && item.questId && <TurnInText client={client} questId={item.questId} />}
      {/* The pictures the quest was turned in with this time: above the tickets. */}
      {item.kind === 'turned-in' && item.questId && <PictureStrip client={client} pictures={pictures} />}
      {item.kind === 'turned-in' && item.memberId && since && <Tickets client={client} memberId={item.memberId} since={since} />}
      {/* The design doc passages of this quest, under what was handed in. */}
      {item.kind === 'turned-in' && item.questId && <SlipDesignPart client={client} questId={item.questId} memberId={item.memberId ?? null} nameOf={(id) => members.find((member) => member.id === id)?.name ?? ''} />}
      {item.kind === 'turned-in' && item.questId && <StyleCompare client={client} questId={item.questId} />}
      <div className="deskitem__actions">
        {item.kind === 'turned-in' && <TurnInAccept client={client} item={item} run={run} body={findings.size > 0 ? { keep_findings: [...findings].map(([number, kind]) => ({ number, kind })) } : {}} onTaken={(answer) => keptFrom(answer as TakenIn)} />}
        {/* What a service member made goes on from here (the model to the programmer): taken, then given with its files. */}
        {item.kind === 'turned-in' && item.serviceId !== null && mates.length > 0 && (
          <>
            <select className="input" data-testid="desk-item-accept-to" aria-label={t('do.desk.acceptAndGive')} value={other} onChange={(event) => setOther(event.target.value)}>
              <option value="">{t('do.desk.acceptAndGive')}</option>
              {mates.map((one) => (
                <option key={one.id} value={one.id}>
                  {one.name}
                </option>
              ))}
            </select>
            {other !== '' && (
              <button className="button" data-testid="desk-item-accept-give" onClick={() => run(client.deskAction(item.id, 'accept', { to: other }))}>
                {t('do.desk.give')}
              </button>
            )}
          </>
        )}
        {item.kind === 'stopped' && (
          <>
            <button
              className="button"
              data-testid="desk-item-restate"
              disabled={item.reason === 'confirm'}
              title={item.reason === 'confirm' ? t('say.desk.confirm') : undefined}
              onClick={() => run(client.deskAction(item.id, 'restate', { language: getLocale() }))}
            >
              {t('do.desk.restate')}
            </button>
            {item.memberId && item.projectId && (
              <button className="button" data-testid="desk-item-go" onClick={() => onGoTo({ projectId: item.projectId!, memberId: item.memberId! })}>
                {t('do.desk.goToTerminal')}
              </button>
            )}
            {item.reason !== 'confirm' && (
              <button className="button button--quiet" data-testid="desk-item-dismiss" onClick={() => run(client.deskAction(item.id, 'dismiss'))}>
                {t('do.desk.notAQuestion')}
              </button>
            )}
          </>
        )}
        {item.kind === 'reply' && project && (
          <button className="button" data-testid="desk-item-add-member" onClick={() => onAddMember(project)}>
            {t('do.desk.addMember')}
          </button>
        )}
        {item.kind === 'gate' && (
          <>
            {target && item.reason !== 'stamina' && (
              <button className="button button--primary" data-testid="desk-item-let-through" onClick={() => run(client.deskAction(item.id, 'let-through'))}>
                {t('do.desk.letThrough')}
              </button>
            )}
            {target && (item.reason === 'no-line' || item.reason === 'via-me') && (
              <button className="button" data-testid="desk-item-open-line" onClick={() => run(client.deskAction(item.id, 'let-through', { openLine: true }))}>
                {t('do.desk.letThroughAndOpen')}
              </button>
            )}
            {target && item.reason === 'stamina' && (
              <button className="button button--primary" data-testid="desk-item-refill" onClick={() => run(client.deskAction(item.id, 'let-through', { refill: true }))}>
                {t('do.quest.refill')}
              </button>
            )}
            <select className="input" data-testid="desk-item-other" aria-label={t('do.desk.giveToOther')} value={other} onChange={(event) => setOther(event.target.value)}>
              <option value="">{t('do.desk.giveToOther')}</option>
              {mates
                .filter((member) => member.id !== meantFor)
                .map((member) => (
                  <option key={member.id} value={member.id}>
                    {member.name}
                  </option>
                ))}
            </select>
            {other !== '' && (
              <button className="button" data-testid="desk-item-redirect" onClick={() => run(client.deskAction(item.id, 'let-through', { to: other }))}>
                {t('do.desk.give')}
              </button>
            )}
            <button className="button button--quiet" data-testid="desk-item-keep" onClick={() => run(client.deskAction(item.id, 'keep'))}>
              {t('do.desk.keep')}
            </button>
          </>
        )}
      </div>
    </li>
  );
}

/** One line for all the notes that have sat in the drawer for more than two weeks; each can be given, kept or tossed. */
function StaleNotes({ client, notes, members, run }: { client: ApiClient; notes: DrawerNote[]; members: Member[]; run(action: Promise<unknown>): void }) {
  const [open, setOpen] = useState(false);
  return (
    <li className="deskitem" data-testid="desk-stale">
      <button className="deskitem__stale" data-testid="desk-stale-toggle" aria-expanded={open} onClick={() => setOpen(!open)}>
        <span className="deskitem__sign" aria-hidden="true">
          {SIGN.stale}
        </span>
        {t('say.desk.staleNotes', { count: notes.length })}
      </button>
      {open && (
        <ul className="desk__list">
          {notes.map((note) => (
            <NoteActions key={note.id} client={client} note={note} members={members} run={run} />
          ))}
        </ul>
      )}
    </li>
  );
}

/** A card's title has at most 120 characters; the whole note goes with it. */
const firstLine = (text: string) => text.split('\n')[0]!.trim().slice(0, 120);

/** A drawer note with its choices: give it to a member, put it on the work board, keep it for later, toss it. */
export function NoteActions({ client, note, members, run }: { client: ApiClient; note: DrawerNote; members: Member[]; run(action: Promise<unknown>): void }) {
  const candidates = note.projectId ? members.filter((member) => member.projectId === note.projectId) : members;
  const [memberId, setMemberId] = useState(note.targetMemberId ?? '');
  return (
    <li className="noteitem" data-testid="note" data-note={note.id} data-source={note.source === 'boss' ? 'boss' : 'member'}>
      <p className="noteitem__text" data-testid="note-text">
        {note.text}
      </p>
      {note.source !== 'boss' && (
        <p className="noteitem__from" data-testid="note-from">
          {t('say.note.from', { name: note.sourceName })}
        </p>
      )}
      <div className="deskitem__actions">
        <select className="input" data-testid="note-member" aria-label={t('do.note.give')} value={memberId} onChange={(event) => setMemberId(event.target.value)}>
          <option value="">{t('say.note.pickMember')}</option>
          {candidates.map((member) => (
            <option key={member.id} value={member.id}>
              {member.name}
            </option>
          ))}
        </select>
        <button className="button button--primary" data-testid="note-give" disabled={memberId === ''} onClick={() => run(client.noteAction(note.id, 'give', { memberId }))}>
          {t('do.note.give')}
        </button>
        {note.projectId && (
          <button className="button" data-testid="note-to-work" onClick={() => run(client.addWork(note.projectId!, { titles: [firstLine(note.text)], about: note.text, noteId: note.id, ...(note.targetMemberId ? { memberId: note.targetMemberId } : {}) }))}>
            {t('do.note.toWork')}
          </button>
        )}
        <button className="button" data-testid="note-keep" onClick={() => run(client.noteAction(note.id, 'keep'))}>
          {t('do.note.keep')}
        </button>
        <button className="button button--quiet" data-testid="note-toss" onClick={() => run(client.noteAction(note.id, 'toss'))}>
          {t('do.note.toss')}
        </button>
      </div>
    </li>
  );
}

/** "This time: N lessons, M scraps" on a turned-in quest. */
function Written({ client, memberId, since }: { client: ApiClient; memberId: string; since: string }) {
  const [written, setWritten] = useState<{ lessons: number; scraps: number; wikiBlocks: number } | null>(null);
  useEffect(() => void client.writtenSince(memberId, since).then(setWritten).catch(() => {}), [client, memberId, since]);
  if (!written || written.lessons + written.scraps + written.wikiBlocks === 0) return null;
  return (
    <p className="board__small" data-testid="desk-item-written">
      {t('say.desk.written', { lessons: written.lessons, scraps: written.scraps, wiki: written.wikiBlocks })}
    </p>
  );
}

/**
 * The tickets of the rounds since the quest began, joined to the turn-in (#13 "每輪票根接到交件"): each round's report, its
 * rulings and its changed files, as the worksheet keeps them.
 */
function Tickets({ client, memberId, since }: { client: ApiClient; memberId: string; since: string }) {
  const [turns, setTurns] = useState<SheetTurn[]>([]);
  useEffect(() => void client.listSheet(memberId).then(setTurns).catch(() => {}), [client, memberId, since]);
  const mine = turns.filter((turn) => turn.endedAt !== null && turn.startedAt >= since);
  if (mine.length === 0) return null;
  return (
    <details className="desk__tickets" data-testid="desk-item-tickets" open>
      <summary>{t('say.desk.tickets', { count: mine.length })}</summary>
      <ol>
        {mine.map((turn) => {
          const files = [...new Set(turn.items.filter((item) => item.kind === 'change').map((item) => item.path ?? ''))].filter(Boolean);
          const rulings = turn.items.filter((item) => item.kind === 'question').map((item) => Object.values(item.result?.answers ?? item.answer?.answers ?? {}).map(shownAnswer).join('；')).filter(Boolean);
          return (
            <li key={turn.id} data-testid="desk-ticket">
              <p>{turn.report || t('say.sheet.noReport')}</p>
              {rulings.length > 0 && <p className="board__small">{t('name.sheet.rulings')}：{rulings.join('／')}</p>}
              {files.length > 0 && <p className="board__small">{t('name.sheet.changes')}：{files.join('、')}</p>}
            </li>
          );
        })}
      </ol>
    </details>
  );
}
