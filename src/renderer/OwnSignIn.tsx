import { useEffect, useRef, useState } from 'react';
import type { Member, OwnSignIn, OwnSignIns } from '../shared/api-types.ts';
import type { ApiClient, Starting } from './api.ts';
import type { LiveData } from './data.ts';
import { getLocale, t } from './i18n.ts';
import { SignInDialog, useSignIns } from './SignIns.tsx';
import { CLI_NAME, Dialog, failureText } from './ui.tsx';
import './sign-ins.css';

// Claude Code and Codex run on sign-ins made in LUDYN only, so members' conversations stay in LUDYN and everybody's LUDYN
// starts out clean. Without one nothing starts: the user is asked to sign in, before their own start or by a card on their
// desk for what LUDYN would have started.

type LudynCli = OwnSignIn['cli'];
const isLudynCli = (cli: string): cli is LudynCli => cli === 'claude-code' || cli === 'codex';
const joined = (names: string[]) => names.join(getLocale() === 'zh-TW' ? '、' : ', ');
export const ownOf = (own: OwnSignIns | null, cli: string): OwnSignIn | undefined => own?.items.find((one) => one.cli === cli);

/** Asks for LUDYN's sign-in for one CLI. `onEnd(true)`: somebody is signed in and the user wants to go on. */
export function OwnSignInCard({ client, data, cli, member, onEnd }: { client: ApiClient; data: LiveData; cli: LudynCli; member?: Pick<Member, 'name'>; onEnd(go: boolean): void }) {
  const list = useSignIns(client, data);
  const [busy, setBusy] = useState(false);
  const [signingIn, setSigningIn] = useState<string | null>(null);
  const [used, setUsed] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const cliName = CLI_NAME[cli];
  const attempt = (work: () => Promise<void>) => {
    setBusy(true);
    setProblem(null);
    work().catch((failure: unknown) => setProblem(failureText(failure))).finally(() => setBusy(false));
  };
  const go = () =>
    attempt(async () => {
      const made = await client.makeOwnSignIn(cli);
      if (made.state === 'in') {
        await client.useOwnSignIn(cli);
        onEnd(true);
      } else setSigningIn(made.id);
    });
  if (signingIn !== null) {
    return (
      <SignInDialog
        client={client}
        list={list}
        id={signingIn}
        cliName={cliName}
        onIn={() => attempt(async () => void (await client.useOwnSignIn(cli), setUsed(true)))}
        note={used ? t(cli === 'codex' ? 'say.signIn.ownDoneCodex' : 'say.signIn.ownDone') : problem}
        onClose={() => onEnd(false)}
        {...(member && used ? { onDone: { label: t('do.signIn.start', { name: member.name }), run: () => onEnd(true) } } : {})}
      />
    );
  }
  return (
    <Dialog title={t('name.signIn.ownCard', { cli: cliName })} onClose={() => onEnd(false)} testId="own-sign-in" className="ownsign">
      <div className="form" data-cli={cli}>
        <p>{t('say.signIn.ownWhy', { cli: cliName })}</p>
        <small>{t('say.signIn.ownClean', { cli: cliName })}</small>
        {problem && <p className="form__error" role="alert">{problem}</p>}
        <div className="form__actions">
          <button type="button" className="button" data-testid="own-sign-in-later" onClick={() => onEnd(false)}>{t('do.signIn.ownLater')}</button>
          <button type="button" className="button button--primary" autoFocus disabled={busy} data-testid="own-sign-in-go" onClick={go}>{t('do.signIn.ownGo')}</button>
        </div>
      </div>
    </Dialog>
  );
}

/** What stands between a member and its start: nothing, LUDYN's sign-in for its CLI, or another one that was signed out. */
async function closedFor(client: ApiClient, member: Starting, chosen: string): Promise<null | 'own' | string> {
  const { items } = await client.signIns();
  const id = items.find((one) => one.cli === member.cli && one.id === member.signIn)?.id ?? chosen;
  if (id === '') return 'own';
  const state = (await client.checkSignIns({ id })).items.find((one) => one.id === id)?.state;
  return state !== 'out' ? null : id === chosen ? 'own' : id;
}

/** Asks before the user's own start of a member while nobody is signed in. Several at once wait for one answer. */
export function OwnSignInGate({ client, data }: { client: ApiClient; data: LiveData }) {
  const [asking, setAsking] = useState<{ cli: LudynCli; member: Starting; signIn: string; settle(go: boolean): void } | null>(null);
  const list = useSignIns(client, data);
  const live = useRef(data);
  live.current = data;
  const pending = useRef<Partial<Record<LudynCli, Promise<boolean>>>>({});
  const asked = useRef<Promise<unknown>>(Promise.resolve());
  useEffect(() => {
    client.askBeforeStart = (who) => {
      const now = live.current;
      const member = typeof who === 'string' ? Object.values(now.members).flat().find((one) => one.id === who) : who;
      if (!member || !isLudynCli(member.cli)) return Promise.resolve(true);
      const { cli } = member;
      if (now.clis.find((one) => one.id === cli)?.available === false) return Promise.resolve(true);
      // One card at a time: the other CLI's waits until this one is answered.
      const answer = (pending.current[cli] ??= client
        .ownSignIn()
        .then(async (own) => {
          const closed = await closedFor(client, member, ownOf(own, cli)?.chosen ?? '');
          if (closed === null) return true;
          const before = asked.current;
          const mine = before.then(() => new Promise<boolean>((settle) => setAsking({ cli, member, signIn: closed, settle })));
          asked.current = mine;
          return mine;
        })
        .finally(() => delete pending.current[cli]));
      return answer;
    };
    return () => {
      client.askBeforeStart = null;
    };
  }, [client]);
  if (!asking) return null;
  const end = (go: boolean) => (setAsking(null), asking.settle(go));
  if (asking.signIn === 'own') return <OwnSignInCard key={asking.cli} client={client} data={data} cli={asking.cli} member={asking.member} onEnd={end} />;
  return <SignInDialog client={client} list={list} id={asking.signIn} cliName={CLI_NAME[asking.cli]} onClose={() => end(false)} onDone={{ label: t('do.signIn.start', { name: asking.member.name }), run: () => end(true) }} />;
}

/** LUDYN's sign-ins and what waits for them: kept fresh. */
export function useOwnSignIn(client: ApiClient, data: Pick<LiveData, 'onEvent' | 'connection'>): OwnSignIns | null {
  const { onEvent, connection } = data;
  const [own, setOwn] = useState<OwnSignIns | null>(null);
  useEffect(() => {
    let here = true;
    const load = () => void client.ownSignIn().then((now) => here && setOwn(now), () => {});
    load();
    const off = onEvent((event) => event.topic === 'signIns.changed' && load());
    return () => ((here = false), off());
  }, [client, onEvent, connection]);
  return own;
}
export const signInPapers = (own: OwnSignIns | null): number => (own ? own.items.filter((one) => one.needed !== null).length + (own.moved ? 1 : 0) : 0);

/** My Desk: something waits for a sign-in of LUDYN's. It stays until somebody is signed in; then what waited starts by itself. */
export function OwnSignInPaper({ client, data, own }: { client: ApiClient; data: LiveData; own: OwnSignIn }) {
  const [open, setOpen] = useState(false);
  const list = useSignIns(client, data);
  if (own.needed === null && !open) return null;
  const { why, names, signIn } = own.needed ?? { why: 'none' as const, names: [], signIn: null };
  const other = signIn !== null && signIn !== own.chosen ? signIn : null;
  const cli = CLI_NAME[own.cli];
  return (
    <>
      <li className="deskitem" data-testid="desk-sign-in" data-item="own-sign-in" data-cli={own.cli} data-why={why} tabIndex={-1}>
        <p className="deskitem__head">
          <span className="deskitem__sign" aria-hidden="true">⚿</span>
          <strong>{t('name.desk.signIn', { cli })}</strong>
        </p>
        <p data-testid="desk-sign-in-says">{names.length > 0 ? t('say.desk.signIn.members', { names: joined(names) }) : t('say.desk.signIn.work', { cli })}</p>
        <p className="form__hint">{t(why === 'none' ? 'say.desk.signIn.choose' : 'say.desk.signIn.out', { cli })}</p>
        <div className="deskitem__actions">
          <button type="button" className="button button--primary" data-testid="desk-sign-in-go" onClick={() => setOpen(true)}>{t('do.signIn.ownGo')}</button>
        </div>
      </li>
      {open && (other === null ? <OwnSignInCard client={client} data={data} cli={own.cli} onEnd={() => setOpen(false)} /> : <SignInDialog client={client} list={list} id={other} cliName={cli} onClose={() => setOpen(false)} />)}
    </>
  );
}

/** My Desk, once: members that worked on the user's own sign-in in an earlier LUDYN. */
export function MovedPaper({ client, names }: { client: ApiClient; names: string[] }) {
  return (
    <li className="deskitem" data-testid="desk-sign-in-moved" tabIndex={-1}>
      <p className="deskitem__head">
        <span className="deskitem__sign" aria-hidden="true">⚿</span>
        <strong>{t('name.desk.signInMoved')}</strong>
      </p>
      <p>{t('say.desk.signInMoved', { names: joined(names) })}</p>
      <p className="form__hint">{t('say.desk.signInMovedAfter')}</p>
      <div className="deskitem__actions">
        <button type="button" className="button" data-testid="desk-sign-in-moved-seen" onClick={() => void client.seenMovedSignIns().catch(() => {})}>{t('do.signIn.movedSeen')}</button>
      </div>
    </li>
  );
}

/** Settings › 登入, under a CLI with more than one sign-in: which one LUDYN uses unless a member has another. */
export function OwnSignInSetting({ client, data, cli }: { client: ApiClient; data: LiveData; cli: LudynCli }) {
  const list = useSignIns(client, data);
  const own = ownOf(useOwnSignIn(client, data), cli);
  const [problem, setProblem] = useState<string | null>(null);
  const items = list?.items.filter((one) => one.cli === cli) ?? [];
  if (!own || items.length < 2) return null;
  return (
    <div className="ownsign__setting" data-testid="own-sign-in-setting">
      <label className="form__field">
        <span>{t('name.signIn.usedFor')}</span>
        <select className="input" data-testid="own-sign-in-used" value={own.chosen} onChange={(event) => void client.chooseSignIn(event.target.value).then(() => setProblem(null), (failure: unknown) => setProblem(failureText(failure)))}>
          {items.map((one) => (
            <option key={one.id} value={one.id}>{one.name}</option>
          ))}
        </select>
        <small data-testid="own-sign-in-says">{t('say.signIn.usedFor')}</small>
      </label>
      {problem && <p className="form__error" role="alert">{problem}</p>}
    </div>
  );
}
