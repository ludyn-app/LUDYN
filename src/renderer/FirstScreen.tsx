import { useEffect, useRef, useState } from 'react';
import type { CliId, CliInfo, Member, Project, Role } from '../shared/api-types.ts';
import type { SettingKey } from '../shared/settings.ts';
import type { ApiClient } from './api.ts';
import type { LiveData } from './data.ts';
import { t } from './i18n.ts';
import { Cast } from './Cast.tsx';
import { applicantRoles, freeName } from './cast-pick.ts';
import { recall, remember } from './memory.ts';
import { CliLogo } from './CliLogo.tsx';
import { avatarUrl, Dialog, failureText } from './ui.tsx';
import { headAttrs } from './heads.tsx';
import { OwnSignInCard, ownOf, useOwnSignIn } from './OwnSignIn.tsx';
import { SignInDialog, useSignIns } from './SignIns.tsx';

/** What the user types to run each tool: named when LUDYN cannot find it. */
const COMMAND: Record<CliId, string> = { 'claude-code': 'claude', codex: 'codex', antigravity: 'agy' };
const PATH_SETTING: Record<CliId, SettingKey> = { 'claude-code': 'cli.claudeCodePath', codex: 'cli.codexPath', antigravity: 'cli.antigravityPath' };
const LAST_TOOL = 'lastTool';
/** Projects whose first member LUDYN seated by itself (first run without setup), so it happens only once. */
const AUTO_SEATED = 'autoSeated:';
/** The role of the member seated by itself (2026-12-05: "程式" rather than a random one). */
const DEFAULT_SEAT_ROLE = 'engineer';
/** Which member the first-time hint is for; "read" once the user has closed it. */
export const TYPE_HINT = 'typeHint';

function anotherRole(roles: readonly Role[], avoid: ReadonlyArray<string | undefined>): Role | undefined {
  const candidates = applicantRoles(roles);
  const fresh = candidates.filter((role) => !avoid.includes(role.id));
  const pool = fresh.length > 0 ? fresh : candidates;
  return pool[Math.floor(Math.random() * pool.length)];
}

export { freeName } from './cast-pick.ts';

interface ApplicantsProps {
  client: ApiClient;
  data: LiveData;
  project: Project;
  /** Keys 1, 2, R and Enter work while this is true (nothing else on screen wants them). */
  keys: boolean;
  onInvited(member: Member): void;
  onPickMyself(): void;
  onFail(error: unknown): void;
  /**
   * Seat the highlighted applicant by itself, once per project, when the project has nobody yet. Its CLI is not
   * started: that happens on the first send.
   */
  autoSeat?: boolean;
}

/**
 * The applicants at the door: one per tool LUDYN supports. A tool found on this computer
 * stands there as a person with a look and a name, ready to come in; one that is not found is
 * a grey outline that says what is missing. The look is one of the roles: rerolling picks
 * another.
 */
export function Applicants({ client, data, project, keys, onInvited, onPickMyself, onFail, autoSeat }: ApplicantsProps) {
  const { clis, roles } = data;
  const members = data.members[project.id] ?? [];
  const [picks, setPicks] = useState<Partial<Record<CliId, string>>>({});
  const [chosen, setChosen] = useState<CliId | null>(null);
  const [busy, setBusy] = useState(false);
  const [looking, setLooking] = useState(false);

  // Everyone at the door gets a look as soon as the roles are known; two applicants do not share one.
  useEffect(() => {
    if (roles.length === 0) return;
    setPicks((before) => {
      const next = { ...before };
      for (const cli of clis) {
        if (!roles.some((role) => role.id === next[cli.id])) next[cli.id] = anotherRole(roles, Object.values(next))?.id;
      }
      return next;
    });
  }, [roles, clis]);

  const found = clis.filter((cli) => cli.available);
  const signIns = useSignIns(client, data, found.map((cli) => cli.id));
  const [signingIn, setSigningIn] = useState<CliInfo | null>(null);
  const own = useOwnSignIn(client, data);
  // Claude Code and Codex: LUDYN's own sign-in, never the one this computer already has. Antigravity CLI has one only.
  const needsSignIn = (cli: CliId) => {
    const state = signIns?.items.find((one) => (cli === 'antigravity' ? one.cli === cli : one.id === ownOf(own, cli)?.chosen))?.state;
    return signIns !== null && own !== null && (cli === 'antigravity' ? state === 'out' : state !== 'in' && state !== 'unknown');
  };
  const agySignIn = signIns?.items.find((one) => one.cli === 'antigravity')?.id;
  const lastTool = recall(LAST_TOOL);
  const highlighted = found.find((cli) => cli.id === chosen) ?? found.find((cli) => cli.id === lastTool) ?? found[0] ?? null;

  const roleOf = (cli: CliInfo) => roles.find((role) => role.id === picks[cli.id]);
  const nameOf = (role: Role) => freeName(role.memberName ?? role.title, members);

  const reroll = (cli: CliInfo) => setPicks((before) => ({ ...before, [cli.id]: anotherRole(roles, Object.values(before))?.id }));

  const invite = async (cli: CliInfo, asRole?: Role) => {
    const role = asRole ?? roleOf(cli);
    if (!role || busy) return;
    setBusy(true);
    try {
      const member = await client.createMember(project.id, { roleId: role.id, cli: cli.id, name: nameOf(role), model: '', extraInstructions: '' });
      remember(LAST_TOOL, cli.id);
      if (recall(TYPE_HINT) === null) remember(TYPE_HINT, member.id);
      onInvited(member);
    } catch (error) {
      onFail(error);
    }
    setBusy(false);
  };

  // The first run without setup: the one LUDYN would highlight (the tool used last, else the first one found, in the
  // order LUDYN looks for tools) comes in by itself, once per project.
  const highlightedRole = highlighted ? roleOf(highlighted) : undefined;
  useEffect(() => {
    if (!autoSeat || !highlighted || !highlightedRole || members.length > 0 || busy) return;
    const key = AUTO_SEATED + project.id;
    if (recall(key) !== null) return;
    remember(key, '1');
    // The one seated by itself is the engineer when that role is there (writing code is what a project starts with);
    // the look the applicant was given otherwise.
    void invite(highlighted, roles.find((role) => role.id === DEFAULT_SEAT_ROLE));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [autoSeat, highlighted?.id, highlightedRole?.id, members.length, project.id]);

  const lookAgain = async () => {
    setLooking(true);
    await data.reloadClis().catch(onFail);
    setLooking(false);
  };

  const locate = async (cli: CliInfo) => {
    const file = await window.ludynShell.askForProgram();
    if (file === null) return;
    // Settings changing makes the list of tools load again by itself.
    await client.updateSettings('global', { [PATH_SETTING[cli.id]]: file }).catch(onFail);
  };

  // The highlighted applicant's "Come in" holds the keyboard, so one Enter invites them.
  const door = useRef<HTMLDivElement>(null);
  const highlightedId = highlighted?.id ?? null;
  const hasLook = highlighted ? picks[highlighted.id] !== undefined : false;
  useEffect(() => {
    if (!keys || signingIn || !highlightedId || !hasLook) return;
    const active = document.activeElement as HTMLElement | null;
    if (active && (active.tagName === 'INPUT' || active.tagName === 'TEXTAREA')) return;
    door.current?.querySelector<HTMLElement>(`[data-cli="${highlightedId}"] [data-testid="applicant-come-in"]`)?.focus();
  }, [keys, signingIn, highlightedId, hasLook]);

  const latest = useRef({ clis, highlighted, invite, reroll });
  latest.current = { clis, highlighted, invite, reroll };
  useEffect(() => {
    if (!keys || signingIn) return;
    const onKey = (event: KeyboardEvent) => {
      if (event.ctrlKey || event.altKey || event.metaKey) return;
      const target = event.target as HTMLElement | null;
      if (target && (target.tagName === 'INPUT' || target.tagName === 'TEXTAREA' || target.tagName === 'SELECT' || target.isContentEditable)) return;
      const now = latest.current;
      const byNumber = now.clis[Number(event.key) - 1];
      if (byNumber) {
        if (byNumber.available) setChosen(byNumber.id);
      } else if (event.key.toLowerCase() === 'r' && now.highlighted) {
        now.reroll(now.highlighted);
      } else if (
        event.key === 'Enter' &&
        now.highlighted &&
        // Enter means "come in" wherever the keyboard is among the applicants ("Reroll" included);
        // only the controls that do something else keep their own Enter.
        target?.dataset.testid !== 'applicant-come-in' &&
        target?.dataset.testid !== 'applicant-pick-myself' &&
        !target?.closest('.applicant--missing, .applicant__signin')
      ) {
        void now.invite(now.highlighted);
      } else {
        return;
      }
      event.preventDefault();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [keys, signingIn]);

  return (
    <div className="door" data-testid="applicants" ref={door}>
      <ul className="door__line">
        {clis.map((cli, index) => {
          const role = roleOf(cli);
          if (!cli.available) {
            return (
              <li key={cli.id} className="applicant applicant--missing" data-testid="applicant" data-cli={cli.id} data-found="false">
                <span className="applicant__outline" aria-hidden="true" />
                <span className="applicant__badge cli-named" data-testid="applicant-tool">
                  <CliLogo cli={cli.id} decorative />
                  {cli.displayName}
                </span>
                <p className="applicant__missing" data-testid="applicant-missing">
                  {t('say.cli.cannotFind', { command: COMMAND[cli.id] })}
                </p>
                <div className="applicant__actions">
                  <a className="button" href={cli.installUrl} target="_blank" rel="noreferrer" data-testid="applicant-install">
                    {t('do.cli.howToInstall')}
                  </a>
                  <button className="button" disabled={looking} data-testid="applicant-look-again" onClick={() => void lookAgain()}>
                    {t('do.cli.lookAgain')}
                  </button>
                  <button className="button" data-testid="applicant-locate" onClick={() => void locate(cli)}>
                    {t('do.cli.locate')}
                  </button>
                </div>
              </li>
            );
          }
          return (
            <li
              key={cli.id}
              className="applicant"
              data-testid="applicant"
              data-cli={cli.id}
              data-found="true"
              data-role={role?.id}
              data-highlighted={highlighted?.id === cli.id}
              onMouseEnter={() => setChosen(cli.id)}
            >
              <kbd className="applicant__key" aria-hidden="true">
                {index + 1}
              </kbd>
              <img className="applicant__face" src={avatarUrl(role?.avatar, 'fresh', 'full')} alt="" {...headAttrs(avatarUrl(role?.avatar, 'fresh', 'full'))} />
              <span className="applicant__badge cli-named" data-testid="applicant-tool">
                <CliLogo cli={cli.id} decorative />
                {cli.displayName}
              </span>
              <p className="applicant__name" data-testid="applicant-name">
                {role ? nameOf(role) : ''}
              </p>
              <p className="applicant__job" data-testid="applicant-job">
                {role?.title}
              </p>
              {needsSignIn(cli.id) && (
                <p className="applicant__signin" data-testid="applicant-signed-out">
                  <span>{t('state.signIn.out')}</span>
                  <button className="button" data-testid="applicant-sign-in" onClick={() => setSigningIn(cli)}>{t('do.signIn.go')}</button>
                </p>
              )}
              <div className="applicant__actions">
                <button className="button button--primary" disabled={busy || !role} data-testid="applicant-come-in" onClick={() => void invite(cli)}>
                  {t('do.applicant.comeIn')}
                </button>
                <button className="button" disabled={busy} data-testid="applicant-reroll" onClick={() => reroll(cli)}>
                  {t('do.applicant.reroll')}
                </button>
              </div>
            </li>
          );
        })}
      </ul>
      <button className="door__own" data-testid="applicant-pick-myself" onClick={onPickMyself}>
        {t('do.applicant.pickMyself')}
      </button>
      {signingIn && signingIn.id !== 'antigravity' && <OwnSignInCard client={client} data={data} cli={signingIn.id} onEnd={() => setSigningIn(null)} />}
      {signingIn?.id === 'antigravity' && agySignIn && <SignInDialog client={client} list={signIns} id={agySignIn} cliName={signingIn.displayName} onClose={() => setSigningIn(null)} />}
    </div>
  );
}

interface ScreenProps {
  client: ApiClient;
  data: LiveData;
  project: Project;
  onNotice(notice: { kind: 'info' | 'error'; text: string } | null): void;
}

/**
 * What a project with nobody in it shows: the group, its empty desks, and the applicants at the
 * door. Nothing is started until the user invites one of them in.
 */
export function FirstScreen({ client, data, project, onNotice }: ScreenProps) {
  const [name, setName] = useState(project.name);
  const [picking, setPicking] = useState(false);
  useEffect(() => setName(project.name), [project.name]);
  const fail = (error: unknown) => onNotice({ kind: 'error', text: failureText(error) });

  const saveName = () => {
    const wanted = name.trim();
    if (wanted === '' || wanted === project.name) return setName(project.name);
    void client.updateProject(project.id, { name: wanted }).catch((error) => {
      setName(project.name);
      fail(error);
    });
  };

  return (
    <main className="first-screen" data-testid="first-screen">
      <header className="first-screen__head">
        <input
          className="first-screen__name"
          data-testid="first-screen-name"
          aria-label={t('name.project.name')}
          value={name}
          maxLength={120}
          onChange={(event) => setName(event.target.value)}
          onBlur={saveName}
          onKeyDown={(event) => {
            if (event.key === 'Enter') event.currentTarget.blur();
            if (event.key === 'Escape') setName(project.name);
          }}
        />
        <p className="first-screen__path" data-testid="first-screen-path">
          {project.folderPath}
        </p>
      </header>

      <div className="office" aria-hidden="true">
        <span className="office__desk" />
        <span className="office__desk" />
        <span className="office__desk" />
        <span className="office__door" />
      </div>

      <Applicants client={client} data={data} project={project} keys={!picking} autoSeat onInvited={() => {}} onPickMyself={() => setPicking(true)} onFail={fail} />

      <p className="first-screen__how" data-testid="first-screen-how">
        {t('say.firstScreen.howToStart')}
      </p>

      {picking && <Cast client={client} data={data} project={project} onInvited={() => setPicking(false)} onClose={() => setPicking(false)} />}
    </main>
  );
}
