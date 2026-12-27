import { useCallback, useEffect, useState } from 'react';
import type { Project } from '../shared/api-types.ts';
import type { TeamBoard as Board } from '../shared/team-board.ts';
import { ApiCallError, type ApiClient } from './api.ts';
import type { LiveData } from './data.ts';
import { getLocale, t, type MessageKey } from './i18n.ts';
import { HelpNote, failureText } from './ui.tsx';
import { Commissions, ShiftNotes, type CommissionPrefill } from './TeamHandover.tsx';

/**
 * How long ago: just now, minutes, hours, then days from 24 hours on, the same line at which a
 * work notice turns from in progress to set aside.
 */
function agoText(ms: number): string {
  const minutes = Math.floor(ms / 60_000);
  const hours = Math.floor(minutes / 60);
  const say = (unit: 'minutes' | 'hours' | 'days', count: number) => t(count === 1 ? `say.team.ago.${unit}.one` : `say.team.ago.${unit}.other`, { count });
  if (minutes < 1) return t('say.team.ago.now');
  if (minutes < 60) return say('minutes', minutes);
  if (hours < 24) return say('hours', hours);
  return say('days', Math.floor(hours / 24));
}

// The 佈告欄: the human team of one project. Four parts: the team list (名冊), the site map with
// work notices (工地圖), the common ground (共識簿) and the outbox. Nothing here is live
// presence: every time shown is how long ago something was written.

interface Props {
  client: ApiClient;
  data: LiveData;
  project: Project;
  now: number;
}

type Entry = Board['entries'][number];
type Version = Entry['current'][number];
const within = (inner: string, outer: string) => outer === '' || inner === outer || inner.startsWith(`${outer}/`);
/** One folder is the other, or holds it ('' is the whole project), as the core counts a clash. */
const meets = (a: string, b: string) => within(a, b) || within(b, a);
const KINDS = ['rule', 'decision', 'dead-end', 'term'] as const;

export function TeamBoard({ client, data, project, now }: Props) {
  const [board, setBoard] = useState<Board | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [prefill, setPrefill] = useState<CommissionPrefill | null>(null);
  const [writingCommission, setWritingCommission] = useState(false);

  const load = useCallback(() => {
    void client.teamBoard(project.id).then(setBoard).catch((error) => setProblem(failureText(error)));
  }, [client, project.id]);
  useEffect(load, [load]);
  useEffect(
    () =>
      data.onEvent((event) => {
        if (event.topic === 'team.changed' && event.id === project.id) load();
      }),
    [data, project.id, load],
  );

  const act = async (route: string, body: Record<string, unknown> = {}) => {
    setBusy(true);
    setProblem(null);
    try {
      setBoard(await client.teamAction(project.id, route, body));
      return true;
    } catch (error) {
      // Anyone can see the repository: the board asks about it where the button was, so it is not a failure.
      if (error instanceof ApiCallError && error.code === 'repository_public') load();
      else setProblem(failureText(error));
      return false;
    } finally {
      setBusy(false);
    }
  };

  if (!board) {
    return (
      <main className="page board" data-testid="team-board">
        {problem ? <p className="board__problem">{problem}</p> : <p className="empty">{t('say.team.loading')}</p>}
      </main>
    );
  }

  const age = (iso: string) => agoText(Math.max(0, now + board.clockOffsetMs - Date.parse(iso)));
  const full = board.me.joined && board.me.standing === 'member';
  const canSync = board.repository !== 'none' && board.repository !== 'no-remote';
  // Somebody the team knows who cannot write just now: everything is there to read, and nothing can be sent.
  const writes = board.me.joined && !board.me.readOnly;
  const held = busy || !writes;

  return (
    <main className="page board" data-testid="team-board" aria-busy={busy}>
      <header className="board__head">
        <h2>
          {t('name.team.board')} <span className="board__project">{project.name}</span>
        </h2>
        {/* Without git or origin there is nothing to sync: "cannot sync yet", not "failed". */}
        <p className="board__sync" data-testid="team-sync-state" data-state={canSync ? board.sync.state : 'unavailable'}>
          {canSync ? t(`say.team.sync.${board.sync.state}` as MessageKey, { time: board.sync.at ? age(board.sync.at) : '' }) : t('say.team.sync.unavailable')}
          {board.sync.refMode === 'branch' && <span className="board__chip">{t('say.team.sync.branchMode')}</span>}
        </p>
        {/* No git, or no origin: syncing can only fail, so the button waits, saying why. */}
        <button className="button button--primary" data-testid="team-sync" disabled={busy || board.sync.state === 'syncing' || !canSync} aria-describedby={canSync ? undefined : 'team-sync-why'} onClick={() => void act('sync')}>
          {t('do.team.syncNow')}
        </button>
      </header>
      {board.sync.state === 'failed' && board.sync.code === 'ref-refused' && (
        <div className="board__problem" data-testid="team-ref-refused">
          <span>{t('say.team.refRefused')}</span>{' '}
          <button className="button" data-testid="team-use-branch" disabled={busy} onClick={() => void act('use-branch')}>
            {t('do.team.useBranch')}
          </button>
        </div>
      )}
      {/* A failure the repository line does not already explain: worded here; the raw message only under "details". */}
      {board.sync.state === 'failed' && board.sync.code === 'failed' && (
        <div className="board__problem" data-testid="team-sync-error">
          <span>{t('say.team.syncFailed')}</span>
          {board.sync.message && (
            <details className="board__details">
              <summary>{t('name.details')}</summary>
              <code>{board.sync.message}</code>
            </details>
          )}
        </div>
      )}
      {problem && (
        <p className="board__problem" role="alert" data-testid="team-problem">
          {problem}
        </p>
      )}
      {board.warnings.map((warning) => (
        <p key={warning.id} className="board__warning" data-testid={`team-warning-${warning.kind}`}>
          <span>{t(`say.team.warning.${warning.kind}` as MessageKey, { time: age(warning.at) })}</span>
          <button className="button button--quiet" onClick={() => void act(`warnings/${warning.id}/dismiss`)}>
            {t('do.dismiss')}
          </button>
        </p>
      ))}
      {!board.keysProtected && <p className="board__note">{t('say.team.keysUnprotected')}</p>}
      {board.me.joined && board.visibility.waiting && (
        <div className="board__warning" role="alert" data-testid="team-now-public">
          <span>{t('say.team.nowPublic')}</span>
          <span className="board__row">
            {!board.visibility.saidNo && (
              <button className="button" data-testid="team-public-wait" disabled={busy} onClick={() => void act('send-to-public', { send: false })}>
                {t('do.team.notYetSend')}
              </button>
            )}
            <button className="button button--quiet" data-testid="team-public-send" disabled={busy} onClick={() => void act('send-to-public', { send: true })}>
              {t('do.team.sendAnyway')}
            </button>
          </span>
        </div>
      )}

      {board.me.readOnly ? (
        <p className="board__warning" data-testid="team-read-only">
          {t('say.team.readOnly')}
        </p>
      ) : !board.team.exists || !board.me.joined ? (
        <Joining board={board} busy={busy} act={act} />
      ) : null}

      {board.team.exists && board.me.reads && (
        <>
          <TeamList board={board} full={full} busy={held} act={act} age={age} />
          <SiteMap board={board} busy={held} act={act} age={age} />
          <CommonGround board={board} full={full} busy={held} act={act} age={age} />
          <Commissions
            board={board}
            members={data.members[project.id] ?? []}
            busy={held}
            act={act}
            age={age}
            prefill={prefill}
            setPrefill={setPrefill}
            writing={writingCommission}
            setWriting={setWritingCommission}
          />
          <ShiftNotes
            board={board}
            members={data.members[project.id] ?? []}
            busy={held}
            act={act}
            age={age}
            client={client}
            projectId={project.id}
            onAsk={(next) => {
              setPrefill(next);
              setWritingCommission(true);
              document.querySelector('[data-testid="team-commissions"]')?.scrollIntoView({ block: 'start' });
            }}
          />
          <Outbox board={board} full={full} busy={held} act={act} age={age} />
          <Risks />
        </>
      )}
    </main>
  );
}

type Act = (route: string, body?: Record<string, unknown>) => Promise<boolean>;
interface PartProps {
  board: Board;
  busy: boolean;
  act: Act;
  age(iso: string): string;
}

function Phrase({ phrase, testId }: { phrase: { words: string[]; numbers: number[] }; testId: string }) {
  return (
    <span className="board__phrase" data-testid={testId}>
      <strong>{phrase.words.join(' ')}</strong>
      {getLocale() !== 'zh-TW' && <span className="board__numbers">({phrase.numbers.join(' · ')})</span>}
    </span>
  );
}

/** Starting a team, or knocking on one, and what to do while waiting. */
function Joining({ board, busy, act }: { board: Board; busy: boolean; act: Act }) {
  const [name, setName] = useState(board.me.name);
  const [title, setTitle] = useState(board.me.title);
  const [notMe, setNotMe] = useState(false);
  // What was pressed; asked about before it is done when anyone can see the repository.
  const [wanted, setWanted] = useState<{ route: 'found' | 'knock' | 'go-on'; body: Record<string, unknown> } | null>(null);
  const start = (route: 'found' | 'knock' | 'go-on', body: Record<string, unknown>) => {
    setWanted({ route, body });
    if (!board.visibility.waiting) void act(route, body);
  };
  const waits = busy || board.visibility.asking;
  if (board.visibility.waiting && wanted) {
    return (
      <section className="board__section" role="alertdialog" aria-labelledby="team-public-title" data-testid="team-public">
        <h3 id="team-public-title">{t('say.team.publicRepo')}</h3>
        <p>{t('say.team.public')}</p>
        <div className="board__row">
          <button className="button" autoFocus data-testid="team-public-no" onClick={() => setWanted(null)}>
            {t('do.team.notYet')}
          </button>
          <button className="button button--quiet" data-testid="team-public-yes" disabled={busy} onClick={() => void act(wanted.route, { ...wanted.body, evenIfPublic: true })}>
            {t(`do.team.publicAnyway.${wanted.route}`)}
          </button>
        </div>
      </section>
    );
  }
  const unsure = board.visibility.answer === 'unknown' && (
    <p className="board__note" data-testid="team-public-unknown">
      {t('say.team.publicUnknown')}
    </p>
  );
  // The reason "sync now" waits (its aria-describedby), with the steps behind a "?".
  if (board.repository === 'none')
    return (
      <div className="board__syncWhy">
        <p className="board__note" id="team-sync-why" data-testid="team-sync-why">{t('say.team.notRepository')}</p>
        <HelpNote testId="team-git-help">{t('say.team.howToGit')}</HelpNote>
      </div>
    );
  const fields = (
    <div className="board__row">
      <label className="board__field">
        <span>{t('name.team.myName')}</span>
        <input className="input" data-testid="team-my-name" value={name} maxLength={40} onChange={(event) => setName(event.target.value)} />
      </label>
      <label className="board__field">
        <span>{t('name.team.myTitle')}</span>
        <input className="input" data-testid="team-my-title" value={title} maxLength={40} onChange={(event) => setTitle(event.target.value)} />
      </label>
    </div>
  );
  if (!board.team.exists) {
    return (
      <section className="board__section" data-testid="team-found">
        <h3>{t('name.team.noTeam')}</h3>
        {board.team.earlier && <p data-testid="team-earlier">{t('say.team.earlier')}</p>}
        <p>{t('say.team.found')}</p>
        <p>{t('say.team.foundWhere')}</p>
        {unsure}
        {board.repository === 'no-remote' && (
          <div className="board__syncWhy">
            <p className="board__note" id="team-sync-why" data-testid="team-sync-why">{t('say.team.noRemote')}</p>
            <HelpNote testId="team-git-help">{t('say.team.howToRemote')}</HelpNote>
          </div>
        )}
        {fields}
        <button className="button button--primary" data-testid="team-found-button" disabled={waits || name.trim() === ''} onClick={() => start('found', { name, title })}>
          {t(board.team.earlier ? 'do.team.foundAgain' : 'do.team.found')}
        </button>
      </section>
    );
  }
  if (!board.me.knocked && !notMe && board.me.onlyMember !== null) {
    return (
      <section className="board__section" data-testid="team-only-member">
        <h3>{t('say.team.isItYou', { name: board.me.onlyMember })}</h3>
        <p>{t('say.team.onlyMember')}</p>
        <div className="board__row">
          <button className="button button--primary" data-testid="team-go-on" disabled={waits} onClick={() => start('go-on', {})}>
            {t('do.team.goOn')}
          </button>
          <button className="button button--quiet" data-testid="team-not-me" disabled={busy} onClick={() => setNotMe(true)}>
            {t('do.team.notMe')}
          </button>
        </div>
      </section>
    );
  }
  if (!board.me.knocked && board.me.wasHere !== null && board.me.onlyMember === null) {
    return (
      <section className="board__section" data-testid="team-not-known">
        <h3>{t('name.team.notKnown')}</h3>
        <p>{t('say.team.notKnown', { name: board.me.wasHere })}</p>
        <div className="board__row">
          <button className="button button--primary" data-testid="team-ask-teammate" disabled={waits} onClick={() => start('knock', { asBefore: true })}>
            {t('do.team.askTeammate')}
          </button>
        </div>
      </section>
    );
  }
  return (
    <section className="board__section" data-testid="team-knock">
      <h3>{t('name.team.hasTeam')}</h3>
      {board.me.former && (
        <p className="board__note" data-testid="team-former">
          {t('say.team.former')}
        </p>
      )}
      {board.me.knocked ? (
        <>
          <p>{t('say.team.knocked')}</p>
          <p className="board__phraseLine">
            {t('name.team.checkPhrase')}: <Phrase phrase={board.me.phrase} testId="team-my-phrase" />
          </p>
        </>
      ) : (
        <>
          <p>{t('say.team.knock')}</p>
          {unsure}
          {fields}
          <button className="button button--primary" data-testid="team-knock-button" disabled={waits || name.trim() === ''} onClick={() => start('knock', { name, title })}>
            {t('do.team.knock')}
          </button>
        </>
      )}
    </section>
  );
}

/** 名冊: the team photo, people knocking, records held for review. */
function TeamList({ board, full, busy, act, age }: PartProps & { full: boolean }) {
  const [removing, setRemoving] = useState<string | null>(null);
  const [typed, setTyped] = useState('');
  const [removed, setRemoved] = useState<string | null>(null);
  const [standing, setStanding] = useState<Record<string, { guest: boolean; until: string }>>({});
  return (
    <section className="board__section" data-testid="team-list">
      <h3>
        {t('name.team.list')} <span className="questgroup__count">{t('say.team.count', { count: board.team.people, limit: board.team.limit })}</span>
      </h3>
      {board.team.split && <p className="board__warning">{t('say.team.split')}</p>}
      <ul className="board__photo">
        {board.team.members.map((person) => (
          <li key={person.keyId} className="board__person" data-testid="team-person" data-standing={person.standing}>
            <span className="board__face" aria-hidden="true">
              {[...person.name][0] ?? '?'}
            </span>
            <strong>
              {person.name}
              {person.me && <span className="board__chip">{t('name.team.you')}</span>}
              {person.mineToo && person.saysItIs === null && <span className="board__chip">{t('name.team.yourOther')}</span>}
            </strong>
            {person.saysItIs && (
              <span className="board__small board__late" data-testid="team-says-it-is">
                {person.saysItIs === 'me' ? t('say.team.saysItIsYou') : t('say.team.saysItIs', { name: person.name })}
              </span>
            )}
            {person.title && <span>{person.title}</span>}
            <span className="board__small">{t(`name.team.standing.${person.standing}`)}</span>
            {person.vouchedBy && <span className="board__small">{t('say.team.vouchedBy', { name: person.vouchedBy })}</span>}
            {(() => {
              const note = board.notes.latest.find((candidate) => candidate.author === person.keyId);
              return note ? (
                <span className="board__small board__seatNote" data-testid="team-seat-note">
                  {t('say.team.note.latestOf', { time: age(note.createdAt) })}
                </span>
              ) : null;
            })()}
            {person.guestUntil && (
              <span className={`board__small${person.guestExpired ? ' board__late' : ''}`} data-testid={person.guestExpired ? 'team-guest-expired' : undefined}>
                {t(person.guestExpired ? 'say.team.guestExpired' : 'say.team.guestUntil', { date: person.guestUntil })}
              </span>
            )}
            {full && !person.me && (
              <button className="button button--quiet" data-testid="team-remove" disabled={busy} onClick={() => (setRemoving(person.keyId), setTyped(''))}>
                {t('do.team.remove')}
              </button>
            )}
            {removing === person.keyId && (
              <span className="board__confirm">
                <span>{t('say.team.removeConfirm', { name: person.name })}</span>
                <input className="input" data-testid="team-remove-name" value={typed} onChange={(event) => setTyped(event.target.value)} />
                <button
                  className="button button--danger"
                  data-testid="team-remove-confirm"
                  disabled={busy || typed.trim() !== person.name}
                  onClick={() =>
                    void act('remove', { keyId: person.keyId, confirmName: typed }).then((done) => {
                      if (done) setRemoved(person.name);
                      setRemoving(null);
                    })
                  }
                >
                  {t('do.team.remove')}
                </button>
                <button className="button button--quiet" onClick={() => setRemoving(null)}>
                  {t('do.cancel')}
                </button>
              </span>
            )}
          </li>
        ))}
      </ul>
      {removed && (
        <p className="board__warning" data-testid="team-removed-reminder">
          {t('say.team.removedReminder', { name: removed })}
        </p>
      )}
      {board.team.ignoredRoster > 0 && (
        <p className="board__note" data-testid="team-ignored-roster">
          {t('say.team.ignoredRoster', { count: board.team.ignoredRoster })}
        </p>
      )}

      {board.team.knocks.length > 0 && (
        <div className="board__knocks" data-testid="team-knocks">
          <h4>{t('name.team.knocks')}</h4>
          {board.team.knocks.map((knock) => {
            const choice = standing[knock.keyId] ?? { guest: false, until: '' };
            const set = (next: Partial<typeof choice>) => setStanding({ ...standing, [knock.keyId]: { ...choice, ...next } });
            return (
              <div key={knock.keyId} className="board__knock" data-testid="team-knock-row">
                <span>
                  {t('name.team.checkPhrase')}: <Phrase phrase={knock.phrase} testId="team-knock-phrase" /> · {age(knock.createdAt)}
                </span>
                {knock.saysItWas !== null && (
                  <strong data-testid="team-knock-was">{knock.saysItWasMe ? t('say.team.knockWasYou') : t('say.team.knockWas', { name: knock.saysItWas })}</strong>
                )}
                <p className="board__small">{t(knock.saysItWas === null ? 'say.team.compare' : 'say.team.compareSame')}</p>
                {knock.saysItWas !== null && full ? (
                  !knock.saysItWasMe && (
                    <span className="board__row">
                      <button className="button button--primary" data-testid="team-confirm-same" disabled={busy} onClick={() => void act('confirm-same', { keyId: knock.keyId })}>
                        {t('do.team.confirmSame')}
                      </button>
                    </span>
                  )
                ) : full ? (
                  <span className="board__row">
                    <label>
                      <input type="checkbox" data-testid="team-vouch-guest" checked={choice.guest} onChange={(event) => set({ guest: event.target.checked })} /> {t('name.team.standing.guest')}
                    </label>
                    {choice.guest && <input className="input" type="date" data-testid="team-vouch-until" value={choice.until} onChange={(event) => set({ until: event.target.value })} />}
                    <button
                      className="button button--primary"
                      data-testid="team-vouch"
                      disabled={busy || board.team.people >= board.team.limit}
                      onClick={() => void act('vouch', { keyId: knock.keyId, standing: choice.guest ? 'guest' : 'member', guestUntil: choice.guest ? choice.until : '' })}
                    >
                      {t('do.team.vouch')}
                    </button>
                  </span>
                ) : (
                  <p className="board__small">{t('say.team.guestCannot')}</p>
                )}
              </div>
            );
          })}
        </div>
      )}

      {board.team.held.length > 0 && (
        <div className="board__held" data-testid="team-held">
          <h4>{t('name.team.held')}</h4>
          <p className="board__small">{t('say.team.held')}</p>
          {board.team.held.map((record) => (
            <div key={record.file} className="board__knock" data-testid="team-held-row">
              <span>
                {record.author} · {t(`name.team.record.${record.type}` as MessageKey)} · {record.summary} · {age(record.createdAt)}
              </span>
              {full && (
                <span className="board__row">
                  <button className="button" data-testid="team-held-admit" disabled={busy} onClick={() => void act('held/admit', { file: record.file })}>
                    {t('do.team.admit')}
                  </button>
                  <button className="button button--quiet" data-testid="team-held-discard" disabled={busy} onClick={() => void act('held/discard', { file: record.file })}>
                    {t('do.team.discard')}
                  </button>
                </span>
              )}
            </div>
          ))}
        </div>
      )}
    </section>
  );
}

/** 工地圖: the folders with notices (a cone) and LFS locks, then the notices themselves. */
function SiteMap({ board, busy, act, age }: PartProps) {
  const [open, setOpen] = useState<string | null>(null);
  const [paths, setPaths] = useState('');
  const [intent, setIntent] = useState('');
  const byId = new Map(board.notices.map((notice) => [notice.noticeId, notice]));
  const shown = (folder: string) => (folder === '' ? t('name.team.wholeProject') : `${folder}/`);
  return (
    <section className="board__section" data-testid="team-site-map">
      <h3>{t('name.team.siteMap')}</h3>
      <p className="board__small">{board.lfs.available ? t('say.team.lfsOn') : t('say.team.lfsOff')}</p>
      {board.siteMap.length === 0 && <p className="board__none">{t('say.team.noNotices')}</p>}
      <ul className="board__tree">
        {board.siteMap.map((spot) => {
          const here = spot.notices.map((id) => byId.get(id)!).filter(Boolean);
          const exclusive = here.some((notice) => notice.exclusive.some((folder) => folder === spot.path));
          // Only where someone else's notice really reaches this folder, not every folder of a notice that clashes somewhere.
          const overlap = here.some((notice) => board.notices.some((other) => other.author !== notice.author && other.paths.some((folder) => meets(folder, spot.path))));
          return (
            <li key={spot.path} data-testid="team-spot" data-path={spot.path}>
              <button className="board__spot" aria-expanded={open === spot.path} onClick={() => setOpen(open === spot.path ? null : spot.path)}>
                <span className="board__folder">{shown(spot.path)}</span>
                {here.map((notice) => (
                  <span key={notice.noticeId} className={`board__cone${exclusive ? ' board__cone--exclusive' : ''}`} title={notice.authorName} data-testid="team-cone">
                    ▲ {notice.authorName}
                  </span>
                ))}
                {exclusive && <span className="board__chip" data-testid="team-exclusive">{t('name.team.exclusive')}</span>}
                {overlap && <span className="board__chip board__chip--alert" data-testid="team-overlap">{t('name.team.overlap')}</span>}
                {spot.locks.map((lock) => (
                  <span key={lock.id} className="board__chip" data-testid="team-lock">
                    🔒 {lock.owner}
                  </span>
                ))}
              </button>
              {open === spot.path &&
                here.map((notice) => (
                  <div key={notice.noticeId} className="board__notice" data-testid="team-notice">
                    <strong>
                      {notice.authorName}
                      {notice.memberName && ` · ${t('say.team.member', { name: notice.memberName })}`}
                    </strong>
                    <span>{notice.intent || t(notice.auto ? 'say.team.autoNotice' : 'say.team.noIntent')}</span>
                    <span className="board__small" data-testid="team-notice-state" data-state={notice.state}>
                      {t(`name.team.notice.${notice.state}`)} · {age(notice.updatedAt)}
                      {notice.branch && ` · ${notice.branch}`}
                    </span>
                    {notice.mine && (
                      <button className="button button--quiet" data-testid="team-wrap-up" disabled={busy} onClick={() => void act(`notices/${notice.noticeId}/wrap-up`)}>
                        {t('do.team.wrapUp')}
                      </button>
                    )}
                  </div>
                ))}
            </li>
          );
        })}
      </ul>
      <details className="board__form">
        <summary data-testid="team-notice-open">{t('do.team.postNotice')}</summary>
        <label className="board__field">
          <span>{t('name.team.noticePaths')}</span>
          <input className="input" data-testid="team-notice-paths" value={paths} placeholder="Assets/Scenes, Docs" onChange={(event) => setPaths(event.target.value)} />
        </label>
        <label className="board__field">
          <span>{t('name.team.intent')}</span>
          <input className="input" data-testid="team-notice-intent" value={intent} maxLength={80} onChange={(event) => setIntent(event.target.value)} />
        </label>
        <button
          className="button button--primary"
          data-testid="team-notice-send"
          disabled={busy || paths.trim() === ''}
          onClick={() =>
            void act('notices', { paths: paths.split(',').map((item) => item.trim()).filter((item) => item !== ''), intent }).then((done) => {
              if (done) (setPaths(''), setIntent(''));
            })
          }
        >
          {t('do.team.send')}
        </button>
        <p className="board__small">{t('say.team.noticeRules')}</p>
      </details>
    </section>
  );
}

function EntryForm({ initial, busy, onSend, onCancel, testId }: { initial?: Version; busy: boolean; onSend(fields: Record<string, unknown>): Promise<boolean>; onCancel?(): void; testId: string }) {
  const [kind, setKind] = useState<string>(initial?.kind ?? 'rule');
  const [title, setTitle] = useState(initial?.title ?? '');
  const [text, setText] = useState(initial?.text ?? '');
  const [paths, setPaths] = useState(initial?.paths.join(', ') ?? '');
  const [source, setSource] = useState(initial?.source ?? '');
  return (
    <div className="board__entryForm" data-testid={testId}>
      <div className="board__row">
        <select className="input" data-testid="team-entry-kind" value={kind} onChange={(event) => setKind(event.target.value)}>
          {KINDS.map((option) => (
            <option key={option} value={option}>
              {t(`name.team.kind.${option}`)}
            </option>
          ))}
        </select>
        <input className="input board__grow" data-testid="team-entry-title" placeholder={t('name.team.entryTitle')} value={title} maxLength={120} onChange={(event) => setTitle(event.target.value)} />
      </div>
      <textarea className="input" data-testid="team-entry-text" rows={4} maxLength={1500} placeholder={t('name.team.entryText')} value={text} onChange={(event) => setText(event.target.value)} />
      <div className="board__row">
        <input className="input board__grow" data-testid="team-entry-paths" placeholder={t('name.team.entryPaths')} value={paths} onChange={(event) => setPaths(event.target.value)} />
        <input className="input board__grow" data-testid="team-entry-source" placeholder={t('name.team.entrySource')} value={source} onChange={(event) => setSource(event.target.value)} />
      </div>
      <span className="board__row">
        <button
          className="button button--primary"
          data-testid="team-entry-send"
          disabled={busy || title.trim() === ''}
          onClick={() =>
            void onSend({ kind, title, text, source, paths: paths.split(',').map((item) => item.trim()).filter((item) => item !== '') }).then((done) => {
              if (done && !initial) (setTitle(''), setText(''), setPaths(''), setSource(''));
            })
          }
        >
          {t('do.team.send')}
        </button>
        {onCancel && (
          <button className="button button--quiet" onClick={onCancel}>
            {t('do.cancel')}
          </button>
        )}
      </span>
    </div>
  );
}

/** 共識簿: pages by kind, search, versions, splits side by side, objections. */
function CommonGround({ board, full, busy, act, age }: PartProps & { full: boolean }) {
  const [kind, setKind] = useState<(typeof KINDS)[number]>('rule');
  const [search, setSearch] = useState('');
  const [editing, setEditing] = useState<string | null>(null);
  const [objecting, setObjecting] = useState<string | null>(null);
  const [reason, setReason] = useState('');
  const [history, setHistory] = useState<string | null>(null);
  const query = search.trim().toLowerCase();
  const entries = board.entries.filter(
    (entry) =>
      entry.state !== 'retired' &&
      entry.current.some((version) => version.kind === kind) &&
      (query === '' || entry.current.some((version) => `${version.title}\n${version.text}`.toLowerCase().includes(query))),
  );
  const retired = board.entries.filter((entry) => entry.state === 'retired' && entry.current[0]!.kind === kind);
  return (
    <section className="board__section" data-testid="team-common-ground">
      <h3>{t('name.team.commonGround')}</h3>
      <div className="board__row">
        <nav className="questlog__tabs" aria-label={t('name.team.commonGround')}>
          {KINDS.map((option) => (
            <button key={option} className="tab" data-testid={`team-kind-${option}`} aria-current={kind === option} onClick={() => setKind(option)}>
              {t(`name.team.kind.${option}`)} ({board.entries.filter((entry) => entry.state !== 'retired' && entry.current[0]!.kind === option).length})
            </button>
          ))}
        </nav>
        <input className="input toolbar__search" type="search" data-testid="team-search" placeholder={t('do.team.search')} value={search} onChange={(event) => setSearch(event.target.value)} />
      </div>
      {entries.length === 0 && <p className="board__none">{t('say.team.noEntries')}</p>}
      <ul className="board__entries">
        {entries.map((entry) => (
          <li key={entry.entryId} className="board__entry" data-testid="team-entry" data-state={entry.state}>
            {entry.state === 'split' && <p className="board__warning">{t('say.team.splitEntry')}</p>}
            <div className={entry.state === 'split' ? 'board__split' : undefined}>
              {entry.current.map((version) => (
                <article key={version.id} className="board__version" data-testid="team-version">
                  <h4>{version.title}</h4>
                  <p className="board__text">{version.text}</p>
                  <p className="board__small">
                    {version.author.name}
                    {version.author.former && ` (${t('name.team.former')})`} · {age(version.createdAt)} · {t('say.team.versions', { count: entry.versions })}
                    {version.paths.length > 0 && ` · ${version.paths.join(', ')}`}
                    {version.source && ` · ${t('say.team.source', { source: version.source })}`}
                  </p>
                  {entry.state === 'split' && full && (
                    <button className="button" data-testid="team-adopt" disabled={busy} onClick={() => void act(`entries/${entry.entryId}/adopt`, { versionId: version.id })}>
                      {t('do.team.adopt')}
                    </button>
                  )}
                </article>
              ))}
            </div>
            {entry.objections.length > 0 && (
              <p className="board__small" data-testid="team-objections">
                {t('say.team.objections', { count: entry.objections.length })}: {entry.objections.map((objection) => `${objection.author.name}「${objection.reason}」`).join('、')}
              </p>
            )}
            <span className="board__row">
              {full && entry.state === 'valid' && (
                <button className="button button--quiet" data-testid="team-rewrite" onClick={() => setEditing(editing === entry.entryId ? null : entry.entryId)}>
                  {t('do.team.rewrite')}
                </button>
              )}
              <button className="button button--quiet" data-testid="team-object" onClick={() => (setObjecting(objecting === entry.entryId ? null : entry.entryId), setReason(entry.myObjection ?? ''))}>
                {t(entry.myObjection ? 'do.team.changeObjection' : 'do.team.object')}
              </button>
              {full && (
                <button className="button button--quiet" data-testid="team-retire" disabled={busy} onClick={() => void act(`entries/${entry.entryId}/retire`)}>
                  {t('do.team.retire')}
                </button>
              )}
              <button className="button button--quiet" onClick={() => setHistory(history === entry.entryId ? null : entry.entryId)}>
                {t('do.team.history')}
              </button>
            </span>
            {editing === entry.entryId && (
              <EntryForm
                testId="team-rewrite-form"
                initial={entry.current[0]}
                busy={busy}
                onCancel={() => setEditing(null)}
                onSend={(fields) =>
                  act('entries', { ...fields, entryId: entry.entryId, base: entry.current[0]!.id }).then((done) => {
                    if (done) setEditing(null);
                    return done;
                  })
                }
              />
            )}
            {objecting === entry.entryId && (
              <span className="board__row">
                <input className="input board__grow" data-testid="team-object-reason" maxLength={120} value={reason} placeholder={t('name.team.reason')} onChange={(event) => setReason(event.target.value)} />
                <button
                  className="button"
                  data-testid="team-object-send"
                  disabled={busy || reason.trim() === ''}
                  onClick={() => void act(`entries/${entry.entryId}/object`, { reason }).then((done) => done && setObjecting(null))}
                >
                  {t('do.team.send')}
                </button>
              </span>
            )}
            {history === entry.entryId && (
              <ol className="board__history">
                {entry.history.map((version) => (
                  <li key={version.id}>
                    {version.retired ? t('say.team.retiredVersion') : version.title} — {version.author.name} · {age(version.createdAt)}
                  </li>
                ))}
              </ol>
            )}
          </li>
        ))}
      </ul>
      {retired.length > 0 && (
        <details>
          <summary>{t('say.team.retired', { count: retired.length })}</summary>
          <ul>
            {retired.map((entry) => (
              <li key={entry.entryId}>{entry.current[0]!.title}</li>
            ))}
          </ul>
        </details>
      )}
      {full ? (
        <details className="board__form">
          <summary data-testid="team-post-open">{t('do.team.postUp')}</summary>
          <EntryForm testId="team-post-form" busy={busy} onSend={(fields) => act('entries', fields)} />
          <p className="board__small">{t('say.team.postRules')}</p>
        </details>
      ) : (
        <p className="board__small">{t('say.team.guestReadOnly')}</p>
      )}
    </section>
  );
}

/** 待送出: drafts members proposed, which only the user sends. */
function Outbox({ board, full, busy, act, age }: PartProps & { full: boolean }) {
  return (
    <section className="board__section" data-testid="team-outbox">
      <h3>
        {t('name.team.outbox')} <span className="questgroup__count">{board.outbox.length + board.commissionDrafts.length}</span>
      </h3>
      <p className="board__small">{t('say.team.outbox')}</p>
      {board.commissionDrafts.map((draft) => (
        <div key={draft.id} className="board__version" data-testid="team-commission-draft">
          <h4>
            [{t('name.team.commissions')}] {draft.title} → {board.team.members.find((person) => person.keyId === draft.to)?.name ?? ''}
          </h4>
          <p className="board__text">{draft.text}</p>
          <p className="board__small">
            {t('say.team.member', { name: draft.memberName })} · {age(draft.createdAt)}
          </p>
          <span className="board__row">
            <button className="button button--primary" data-testid="team-commission-draft-send" disabled={busy} onClick={() => void act(`commission-drafts/${draft.id}/send`)}>
              {t('do.team.send')}
            </button>
            <button className="button button--quiet" disabled={busy} onClick={() => void act(`commission-drafts/${draft.id}/discard`)}>
              {t('do.team.discard')}
            </button>
          </span>
        </div>
      ))}
      {board.outbox.map((item) => (
        <div key={item.id} className="board__version" data-testid="team-draft">
          <h4>
            [{t(`name.team.kind.${item.kind}`)}] {item.title}
          </h4>
          <p className="board__text">{item.text}</p>
          <p className="board__small">
            {t('say.team.member', { name: item.memberName })} · {age(item.createdAt)}
          </p>
          <span className="board__row">
            <button className="button button--primary" data-testid="team-draft-send" disabled={busy || !full} onClick={() => void act(`outbox/${item.id}/send`)}>
              {t('do.team.send')}
            </button>
            <button className="button button--quiet" data-testid="team-draft-discard" disabled={busy} onClick={() => void act(`outbox/${item.id}/discard`)}>
              {t('do.team.discard')}
            </button>
          </span>
        </div>
      ))}
    </section>
  );
}

/** What the user should know about the team's security. */
function Risks() {
  return (
    <details className="board__section board__risks" data-testid="team-risks">
      <summary>{t('name.team.risks')}</summary>
      <ul>
        {(['seen', 'removed', 'oneRemoves', 'posing', 'host', 'injection', 'metadata', 'device', 'folders', 'projection'] as const).map((key) => (
          <li key={key}>{t(`say.team.risk.${key}`)}</li>
        ))}
      </ul>
    </details>
  );
}
