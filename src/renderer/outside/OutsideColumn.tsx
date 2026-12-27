import { useEffect, useLayoutEffect, useRef, useState, type KeyboardEvent, type ReactNode } from 'react';
import type { Role, UsageOverview } from '../../shared/api-types.ts';
import type { OutsideCard, OutsideView } from '../../shared/outside.ts';
import { ApiCallError, type ApiClient } from '../api.ts';
import type { LiveData } from '../data.ts';
import { getLocale, hasMessage, t } from '../i18n.ts';
import { TerminalView } from '../TerminalView.tsx';
import { CliLogo } from '../CliLogo.tsx';
import { avatarUrl, CLI_NAME, Dialog, failureText } from '../ui.tsx';
import { OutsideCardView } from './OutsideCard.tsx';
import './outside.css';
import { headAttrs } from '../heads.tsx';
import { roleTitle } from '../role-mark.ts';

// The column of the member outside every project (entry 1): part of the window beside the page, which gives it the
// width. What was said and what she did in order, then the box; her terminal waits folded under the conversation (a CLI
// may ask something only there, and LUDYN presses nothing for the user). Nothing runs until the user sends something.
// Laid out like a call to a member (desk/DeskCall.tsx): one card with a large face, what she is, two boxes of figures,
// the talk, the round box, and one bar along the bottom.

/** What she is and has done, kept current. */
export function useOutside(client: ApiClient | null, data: LiveData): OutsideView | null {
  const [view, setView] = useState<OutsideView | null>(null);
  const locale = getLocale();
  useEffect(() => {
    if (!client) return;
    let gone = false;
    const load = () => void client.outside(locale).then((read) => !gone && setView(read), () => undefined);
    load();
    const off = data.onEvent((event) => (['outside.changed', 'quest-drafts.changed', 'role.updated', 'role.removed'].includes(event.topic) ? load() : undefined));
    return () => {
      gone = true;
      off();
    };
  }, [client, data.onEvent, data.connection, locale]);
  return view;
}

export interface OutsideProps {
  client: ApiClient;
  data: LiveData;
  view: OutsideView;
  usage: UsageOverview | null;
  now: number;
  width: number;
  edge: ReactNode;
  onClose(): void;
  onOpenScrap(projectId: string, scrapId: string): void;
  onOpenProject(projectId: string): void;
  onOpenQuests(projectId: string): void;
  onOpenMember(projectId: string, memberId: string): void;
}

type Attempt = (work: Promise<unknown>) => void;

export function OutsideColumn(props: OutsideProps) {
  const { data, view, usage, width } = props;
  const [settings, setSettings] = useState(false);
  const [lifted, setLifted] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const role = data.roles.find((one) => one.id === view.roleId);
  const quota = usage?.quotas.find((one) => one.cli === view.cli && one.signIn === view.signIn);
  const used = quota?.fiveHour ? Math.round(quota.fiveHour.usedPercent) : null;
  const attempt: Attempt = (work) => void work.then(() => setProblem(null), (error: unknown) => setProblem(troubleText(error)));
  const named = t('name.outside.settings', { name: view.name });
  const face = avatarUrl(role?.avatar, 'fresh', 'full');
  const running = view.session?.state === 'running';
  const folder = view.folder.split(/[\\/]/).filter(Boolean).at(-1) ?? view.folder;
  return (
    <aside className="outside" style={{ width }} aria-label={view.name} data-testid="outside" data-width={width}>
      {props.edge}
      <div className="outside__call">
        <header className="outside__head">
          <span className="outside__portrait">
            <img className="outside__face" src={face} alt="" {...headAttrs(face)} />
            <span className="member__tool">
              <CliLogo cli={view.cli} decorative named={false} />
            </span>
          </span>
          <span className="outside__who">
            <b data-testid="outside-name">{view.name}</b>
            {role?.title && <em className="outside__role">{jobOf(role)}</em>}
            <small className="outside__status">
              <i data-on={running} aria-hidden="true" />
              {t(running ? 'state.outside.on' : 'state.outside.off', { cli: CLI_NAME[view.cli] })}
            </small>
          </span>
          <button type="button" className="outside__icon" aria-pressed={settings} aria-label={named} title={named} data-testid="outside-settings" onClick={() => setSettings(!settings)}>
            ⋯
          </button>
        </header>
        {settings ? (
          <Settings {...props} used={used} attempt={attempt} problem={problem} />
        ) : (
          <>
            <p className="outside__note">{t('say.outside.what', { name: view.name })}</p>
            <dl className="outside__facts">
              <div title={CLI_NAME[view.cli]}>
                <dt>{t('name.usage.title')}</dt>
                {view.session && used !== null ? <dd data-testid="outside-used">{used}%</dd> : <dd>{t('state.outside.noUsage')}</dd>}
              </div>
              <div title={view.folder}>
                <dt>{t('name.outside.folder')}</dt>
                <dd data-testid="outside-folder-name">{folder}</dd>
              </div>
            </dl>
            <Talk {...props} lifted={lifted && view.session !== null} attempt={attempt} problem={problem} setProblem={setProblem} />
          </>
        )}
        <div className="outside__foot">
          {view.session && !settings && (
            <button type="button" aria-expanded={lifted} data-testid="outside-terminal-toggle" onClick={() => setLifted(!lifted)}>
              {lifted ? t('do.sheet.lowerTerminal') : t('do.sheet.liftTerminal')}
            </button>
          )}
          <button type="button" className="outside__close" data-testid="outside-close" onClick={props.onClose}>
            {t('do.outside.close')}
          </button>
        </div>
      </div>
    </aside>
  );
}

/** Why she may not work in a folder. */
const badFolder = (problem: string): string => {
  const key = `say.outside.badFolder.${problem}`;
  return hasMessage(key) ? t(key) : t('fail.outside_folder_not_allowed');
};
const troubleText = (error: unknown): string => (error instanceof ApiCallError && error.code === 'outside_folder_not_allowed' ? badFolder(String(error.details['problem'] ?? '')) : failureText(error));

function FolderRow({ client, view, attempt, label }: { client: ApiClient; view: OutsideView; attempt: Attempt; label: string }) {
  return (
    <div className="outside__folder">
      <span>{label}</span>
      <code title={view.folder} data-testid="outside-folder">
        {view.folder}
      </code>
      <button
        type="button"
        className="button"
        data-testid="outside-folder-change"
        onClick={() =>
          void window.ludynShell.askForFolder().then((folder) => {
            if (folder !== null) attempt(client.updateOutside({ folder, language: getLocale() }));
          })
        }
      >
        {t('do.outside.changeFolder')}
      </button>
    </div>
  );
}

function CliChoice({ view }: { view: OutsideView }) {
  const notYet = view.clis.filter((cli) => !cli.canPick).map((cli) => cli.displayName);
  return (
    <div>
      <div className="outside__choices" role="radiogroup" aria-label={t('name.outside.cli')}>
        {view.clis.map((cli) => (
          <button key={cli.id} type="button" role="radio" aria-checked={cli.id === view.cli} className="outside__choice cli-named" disabled={!cli.canPick} data-testid="outside-cli" data-cli={cli.id}>
            <CliLogo cli={cli.id} decorative />
            {cli.displayName}
          </button>
        ))}
      </div>
      {notYet.length > 0 && (
        <p className="outside__small" data-testid="outside-cli-why">
          {t('say.outside.cliNotYet', { cli: notYet.join(getLocale() === 'zh-TW' ? '、' : ', ') })}
        </p>
      )}
    </div>
  );
}

/** The resident assistant is only "Assistant" here in English, as on the rail. */
const jobOf = (role: Role): string => (role.id === 'assistant' ? t('name.outside.assistant') : role.title);

function RoleChoice({ client, data, view, attempt }: { client: ApiClient; data: LiveData; view: OutsideView; attempt: Attempt }) {
  return (
    <select className="input" aria-label={t('name.member.role')} data-testid="outside-role" value={view.roleId} onChange={(event) => attempt(client.updateOutside({ roleId: event.target.value, language: getLocale() }))}>
      {data.roles.map((role) => (
        <option key={role.id} value={role.id}>
          {role.memberName ? t('name.outside.roleOf', { name: role.memberName, role: jobOf(role) }) : roleTitle(role, data.roles)}
        </option>
      ))}
    </select>
  );
}

function Settings({ client, data, view, used, attempt, problem }: OutsideProps & { used: number | null; attempt: Attempt; problem: string | null }) {
  const [clearing, setClearing] = useState(false);
  return (
    <div className="outside__settings" data-testid="outside-settings-page">
      <section>
        <h3>{t('name.outside.cli')}</h3>
        <CliChoice view={view} />
      </section>
      <section>
        <h3>{t('name.member.role')}</h3>
        <RoleChoice client={client} data={data} view={view} attempt={attempt} />
        <p className="outside__small">{t('say.outside.role')}</p>
      </section>
      <section>
        <h3>{t('name.outside.where')}</h3>
        <FolderRow client={client} view={view} attempt={attempt} label="" />
        <p className="outside__small">{t('say.outside.onlyFolder', { name: view.name })}</p>
      </section>
      <section>
        <h3>{t('name.usage.title')}</h3>
        <p className="outside__small cli-named">
          <CliLogo cli={view.cli} decorative />
          {CLI_NAME[view.cli]}
          {getLocale() === 'zh-TW' ? '：' : ': '}
          {used === null ? t('say.usage.noData') : `${used}%`}
        </p>
      </section>
      <section>
        <p className="outside__small">{t('say.outside.stays', { name: view.name })}</p>
        <button type="button" className="button button--danger" data-testid="outside-clear" disabled={view.id === null} onClick={() => setClearing(true)}>
          {t('do.outside.clear')}
        </button>
      </section>
      {problem && (
        <p className="form__error" role="alert" data-testid="outside-problem">
          {problem}
        </p>
      )}
      {clearing && (
        <Dialog title={t('do.outside.clear')} onClose={() => setClearing(false)} testId="outside-clear-dialog">
          <p>{t('say.outside.clearWhat', { name: view.name })}</p>
          <div className="form__actions">
            <button type="button" className="button" onClick={() => setClearing(false)}>
              {t('do.cancel')}
            </button>
            <button
              type="button"
              className="button button--danger"
              data-testid="outside-clear-yes"
              onClick={() => {
                setClearing(false);
                attempt(client.clearOutside());
              }}
            >
              {t('do.outside.clearYes')}
            </button>
          </div>
        </Dialog>
      )}
    </div>
  );
}

const clockOf = (iso: string) => new Intl.DateTimeFormat(getLocale(), { hour: '2-digit', minute: '2-digit', hour12: false }).format(new Date(iso));
const dayOf = (iso: string) => new Date(iso).toDateString();
const dayText = (iso: string) => (dayOf(iso) === new Date().toDateString() ? t('name.outside.today') : new Intl.DateTimeFormat(getLocale(), { month: 'long', day: 'numeric', weekday: 'short' }).format(new Date(iso)));

/** What she says: her face at the left, her bubbles and cards beside it, as in any messenger. */
function Hers({ avatar, time, children }: { avatar: string | undefined; time?: string | null; children: ReactNode }) {
  const src = avatarUrl(avatar, 'fresh', 'full');
  return (
    <div className="chat chat--hers">
      <img className="chat__face" src={src} alt="" {...headAttrs(src)} />
      <div className="chat__stack">
        {children}
        {time && <time className="chat__time">{time}</time>}
      </div>
    </div>
  );
}

/** Openings for the box: a press writes the words there; nothing is sent until the user sends it. */
const OPENERS = ['jot', 'projects', 'draft'] as const;

function Talk({ attempt, problem, setProblem, lifted, ...props }: OutsideProps & { lifted: boolean; attempt: Attempt; problem: string | null; setProblem(text: string | null): void }) {
  const { client, data, view } = props;
  const avatar = data.roles.find((one) => one.id === view.roleId)?.avatar;
  const [text, setText] = useState('');
  const [busy, setBusy] = useState(false);
  const box = useRef<HTMLTextAreaElement>(null);
  const log = useRef<HTMLDivElement>(null);
  const cli = CLI_NAME[view.cli];
  const running = view.session?.state === 'running';

  // What never reached her comes back to the box, above whatever was written there since.
  useEffect(() => {
    const back = view.unsent;
    if (back) setText((before) => (before.trim() === '' ? back : [back, before].join('\n\n')));
  }, [view.unsent]);

  // The newest at the bottom stays in view, unless the user has scrolled up to read.
  const atEnd = useRef(true);
  const newest = [...view.turns.map((turn) => `${turn.id}:${turn.report.length}`), ...view.cards.map((card) => `${card.id}:${card.state}`)].join();
  useLayoutEffect(() => {
    // Her greeting is read from its first line.
    if (atEnd.current && log.current) log.current.scrollTop = newest === '' ? 0 : log.current.scrollHeight;
  }, [newest]);

  const send = async () => {
    // Nothing written: the keyboard goes to the box, and nothing starts.
    if (text.trim() === '') {
      box.current?.focus();
      return;
    }
    setBusy(true);
    try {
      // Not running yet: her CLI starts with these words, so LUDYN's own sign-in is asked for first.
      if (view.now?.running !== true) await client.mayStart({ name: view.name, cli: view.cli, signIn: view.signIn });
      const { taken } = await client.sayOutside(text, getLocale());
      if (taken) setText('');
      setProblem(null);
      atEnd.current = true;
    } catch (error) {
      setProblem(error instanceof ApiCallError && error.code === 'outside_not_begun' ? t('say.outside.answerThere', { cli }) : error instanceof ApiCallError && error.code === 'member_working' ? t('say.outside.working', { name: view.name }) : troubleText(error));
    }
    setBusy(false);
    box.current?.focus();
  };

  // A turn's cards come after what was said in it; those of no turn shown here, at the end.
  const known = new Set(view.turns.map((turn) => turn.id));
  const cardOf = (one: OutsideCard) => <OutsideCardView key={one.id} card={one} attempt={attempt} {...props} />;
  const working = view.now?.running === true && view.now.turn !== null;
  return (
    <>
      <div
        className="outside__log"
        ref={log}
        data-testid="outside-log"
        tabIndex={0}
        role="log"
        aria-label={view.name}
        onScroll={(event) => {
          const at = event.currentTarget;
          atEnd.current = at.scrollHeight - at.scrollTop - at.clientHeight < 40;
        }}
      >
        {view.turns.length === 0 && view.cards.length === 0 && <Hello {...props} attempt={attempt} />}
        {view.turns.map((turn, index) => (
          <div className="outside__turn" key={turn.id} data-last={index === view.turns.length - 1}>
            {(index === 0 || dayOf(view.turns[index - 1]!.startedAt) !== dayOf(turn.startedAt)) && <p className="outside__line outside__line--day">{dayText(turn.startedAt)}</p>}
            {index > 0 && view.turns[index - 1]!.sessionId !== turn.sessionId && <p className="outside__line">{t('say.outside.restarted')}</p>}
            {turn.prompt.trim() !== '' && (
              <div className="chat chat--me">
                <time className="chat__time">{clockOf(turn.startedAt)}</time>
                <p className="outside__msg outside__msg--me" data-testid="outside-said">
                  {turn.prompt}
                </p>
              </div>
            )}
            {(turn.report.trim() !== '' || view.cards.some((one) => one.turnId === turn.id)) && (
              <Hers avatar={avatar} time={turn.endedAt ? clockOf(turn.endedAt) : null}>
                {/* She asks to read before she answers. */}
                {view.cards.filter((one) => one.turnId === turn.id && one.kind === 'read').map(cardOf)}
                {turn.report.trim() !== '' && (
                  <p className="outside__msg" data-testid="outside-answer">
                    {turn.report}
                  </p>
                )}
                {view.cards.filter((one) => one.turnId === turn.id && one.kind !== 'read').map(cardOf)}
              </Hers>
            )}
          </div>
        ))}
        {view.cards.some((one) => one.turnId === null || !known.has(one.turnId)) && <Hers avatar={avatar}>{view.cards.filter((one) => one.turnId === null || !known.has(one.turnId)).map(cardOf)}</Hers>}
        {working && (
          <Hers avatar={avatar}>
            <p className="outside__msg chat__typing" data-testid="outside-working">
              {!view.now?.question && (
                <span className="chat__dots" aria-hidden="true">
                  <i />
                  <i />
                  <i />
                </span>
              )}
              <small>{t(view.now?.question ? 'state.member.asking' : 'state.member.working')}</small>
            </p>
          </Hers>
        )}
      </div>
      {view.session && (lifted || (running && view.now?.fresh)) && (
        <div className="outside__terminal" data-lifted={lifted}>
          {running && view.now?.fresh && (
            <p className="outside__small" role="status" data-testid="outside-answer-there">
              {t('say.outside.answerThere', { cli })}
            </p>
          )}
          {lifted && (
            <div className="outside__screen">
              <TerminalView key={view.session.id} client={client} session={view.session} live={running} focused={false} fontSize={data.setting<number>('terminal.fontSize')} fontFamily={data.setting<string>('terminal.fontFamily')} />
            </div>
          )}
        </div>
      )}
      <form
        className="outside__box"
        onSubmit={(event) => {
          event.preventDefault();
          void send();
        }}
      >
        {problem && (
          <p className="form__error" role="alert" data-testid="outside-problem">
            {problem}
          </p>
        )}
        {/* Said once: what was just refused may be this very thing. */}
        {view.folderProblem && problem !== badFolder(view.folderProblem) && <p className="form__error">{badFolder(view.folderProblem)}</p>}
        {!running && (
          <p className="outside__small" data-testid="outside-hint">
            {view.session ? t('say.outside.goOn', { cli }) : t('say.terminal.notStartedSend', { cli })}
          </p>
        )}
        {!working && text === '' && (
          <div className="chat__openers" role="group" aria-label={t('name.outside.openers')}>
            {OPENERS.map((one) => (
              <button
                key={one}
                type="button"
                className="chat__opener"
                data-testid="outside-opener"
                data-opener={one}
                onClick={() => {
                  setText(t(`say.outside.opener.${one}`));
                  box.current?.focus();
                }}
              >
                {t(`name.outside.opener.${one}`)}
              </button>
            ))}
          </div>
        )}
        <div className="outside__write">
          <textarea
            ref={box}
            className="input"
            rows={1}
            value={text}
            aria-label={view.name}
            placeholder={t('say.outside.write', { name: view.name })}
            data-testid="outside-box"
            onChange={(event) => setText(event.target.value)}
            onKeyDown={(event: KeyboardEvent<HTMLTextAreaElement>) => {
              if (event.key !== 'Enter' || !event.ctrlKey) return;
              event.preventDefault();
              void send();
            }}
          />
          <button type="submit" className="outside__send" data-testid="outside-send" disabled={busy} aria-label={t('do.message.send')} title={`${t('do.message.send')}（Ctrl+Enter）`}>
            <svg viewBox="0 0 24 24" width="22" height="22" aria-hidden="true">
              <path d="M3 11.2 21 3l-5.4 18-3.8-7.2z" fill="currentColor" />
            </svg>
          </button>
        </div>
      </form>
    </>
  );
}

function Hello({ client, data, view, attempt }: OutsideProps & { attempt: Attempt }) {
  const role = data.roles.find((one) => one.id === view.roleId);
  return (
    <div className="outside__turn" data-testid="outside-hello">
      <Hers avatar={role?.avatar}>
        <p className="outside__msg">{t('say.outside.helloChat', { name: view.name })}</p>
        <p className="outside__msg">{t('say.outside.quotaChat')}</p>
        <section className="outside__card">
          <div className="outside__pick">
            <b>{t('name.outside.cli')}</b>
            <CliChoice view={view} />
            <b>{t('name.member.role')}</b>
            <RoleChoice client={client} data={data} view={view} attempt={attempt} />
          </div>
          <FolderRow client={client} view={view} attempt={attempt} label={t('name.outside.folder')} />
        </section>
      </Hers>
    </div>
  );
}
