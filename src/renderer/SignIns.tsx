import { useEffect, useRef, useState, type FormEvent } from 'react';
import type { CliId, CliInfo, Member, SignIn, SignInList } from '../shared/api-types.ts';
import type { ApiClient } from './api.ts';
import { CliLogo } from './CliLogo.tsx';
import type { LiveData } from './data.ts';
import { t } from './i18n.ts';
import { askFirst } from './Ask.tsx';
import { OwnSignInSetting } from './OwnSignIn.tsx';
import { RunSheetTerminal } from './RunSheetTerminal.tsx';
import { Dialog, failureText } from './ui.tsx';
import './sign-ins.css';

// Accounts of the three CLIs: who is signed in, signing in, a second account. The sign-in itself is the CLI's own, in a
// terminal; LUDYN types nothing into it.

/** Members that come and go change how many use a sign-in. */
const SIGN_IN_TOPICS = ['signIns.changed', 'member.created', 'member.removed'];

/** The sign-ins, kept fresh; the CLIs in `ask` are asked once per run of LUDYN whether somebody is signed in. */
export function useSignIns(client: ApiClient, data: Pick<LiveData, 'onEvent' | 'connection'>, ask: readonly CliId[] = []): SignInList | null {
  const { onEvent, connection } = data;
  const [list, setList] = useState<SignInList | null>(null);
  const wanted = ask.join(' ');
  useEffect(() => {
    let here = true;
    const load = () => void client.signIns().then((now) => here && setList(now), () => {});
    load();
    const off = onEvent((event) => SIGN_IN_TOPICS.includes(event.topic) && load());
    return () => ((here = false), off());
  }, [client, onEvent, connection]);
  useEffect(() => {
    for (const cli of wanted.split(' ').filter(Boolean)) void client.checkSignIns({ cli: cli as CliId }).then(setList, () => {});
  }, [client, wanted]);
  return list;
}

export const signInName = (signIn: Pick<SignIn, 'name'>) => signIn.name ?? t('name.signIn.default');
export const signInOf = (list: SignInList | null, member: Pick<Member, 'cli' | 'signIn'>) =>
  list?.items.find((one) => (member.signIn === '' ? one.cli === member.cli && one.name === null : one.id === member.signIn));

/** The CLI's own sign-in, in a terminal. It says when it is done; closing the dialog ends what is still open. */
export function SignInDialog({ client, list, id, cliName, onClose, onDone, onIn, note }: { client: ApiClient; list: SignInList | null; id: string; cliName: string; onClose(): void; onDone?: { label: string; run(): void }; /** Told once, when somebody is signed in. */ onIn?(): void; /** Said in place of "signed in" once somebody is. */ note?: string | null }) {
  const selection = useRef(() => '');
  /** When it had last been asked whether somebody is signed in, as the terminal opened; null until it is open. */
  const [askedBefore, setAskedBefore] = useState<{ at: string | null } | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const one = list?.items.find((item) => item.id === id);
  const open = () => {
    setProblem(null);
    setAskedBefore(null);
    client.openSignIn(id).then((now) => setAskedBefore({ at: now.checkedAt }), (failure: unknown) => setProblem(failureText(failure)));
  };
  // Once: opening is what the user pressed to get here.
  useEffect(open, [client, id]);
  const ended = askedBefore !== null && one?.open === false && one.checkedAt !== askedBefore.at;
  const done = ended && one.state === 'in';
  const told = useRef(false);
  useEffect(() => {
    if (!done || told.current) return;
    told.current = true;
    onIn?.();
  }, [done, onIn]);
  const close = () => {
    if (one?.open) void client.stopSignIn(id).catch(() => {});
    onClose();
  };
  return (
    <Dialog title={t('name.signIn.dialog', { cli: cliName, name: one ? signInName(one) : '' })} onClose={close} testId="sign-in-dialog" wide>
      <div className="form">
        <p>{t('say.signIn.how', { cli: cliName })}</p>
        <div className="signins__terminal">
          <RunSheetTerminal client={client} commandId={id} selection={selection} connect={client.openSignInTerminal} />
        </div>
        {problem && <p className="form__error" role="alert">{problem}</p>}
        <p role="status" className="signins__result" data-testid="sign-in-result" data-state={done ? 'in' : ended ? 'out' : 'open'}>
          {done ? (note ? <span data-testid="sign-in-note">{note}</span> : t('say.signIn.done', { cli: cliName })) : ended ? t('say.signIn.notYet') : t('say.signIn.waiting')}
        </p>
        <div className="form__actions">
          {ended && !done && <button type="button" className="button" data-testid="sign-in-again" onClick={open}>{t('do.signIn.again')}</button>}
          {done && onDone && <button type="button" className="button button--primary" data-testid="sign-in-then" onClick={() => (onDone.run(), onClose())}>{onDone.label}</button>}
          <button type="button" className={done && !onDone ? 'button button--primary' : 'button'} data-testid="sign-in-close" onClick={close}>{done ? t('do.signIn.finish') : t('do.cancel')}</button>
        </div>
      </div>
    </Dialog>
  );
}

/** A member whose account is signed out: what is the matter, and the way in. */
export function SignedOut({ client, data, member, cliName, running, onStart }: { client: ApiClient; data: LiveData; member: Member; cliName: string; running: boolean; onStart(): void }) {
  const list = useSignIns(client, data, [member.cli]);
  const [open, setOpen] = useState(false);
  const [looking, setLooking] = useState(false);
  const one = signInOf(list, member);
  if (!one || (one.state !== 'out' && !open)) return null;
  const again = () => {
    setLooking(true);
    void client.checkSignIns({ id: one.id, again: true }).catch(() => {}).finally(() => setLooking(false));
  };
  return (
    <>
      {one.state === 'out' && (
        <div className="signedout" role="status" data-testid="signed-out" data-cli={member.cli}>
          <span>{t(one.name === null ? 'say.signIn.out' : 'say.signIn.outNamed', { cli: cliName, name: one.name ?? '' })}</span>
          <button type="button" className="button button--primary" data-testid="signed-out-sign-in" onClick={() => setOpen(true)}>{t('do.signIn.go')}</button>
          <button type="button" className="button button--quiet" data-testid="signed-out-look-again" disabled={looking} onClick={again}>{t('do.signIn.lookAgain')}</button>
        </div>
      )}
      {open && <SignInDialog client={client} list={list} id={one.id} cliName={cliName} onClose={() => setOpen(false)} onDone={{ label: t(running ? 'do.signIn.restart' : 'do.signIn.start', { name: member.name }), run: onStart }} />}
    </>
  );
}

/** Which account a member uses; only when its CLI has more than one. */
export function SignInChoice({ list, cli, value, onChange }: { list: SignInList | null; cli: CliId; value: string; onChange(value: string): void }) {
  const items = list?.items.filter((one) => one.cli === cli) ?? [];
  if (items.length < 2) return null;
  return (
    <label className="form__field">
      <span>{t('name.member.signIn')}</span>
      <select className="input" data-testid="member-sign-in" value={value} onChange={(event) => onChange(event.target.value)}>
        {items.map((one) => (
          <option key={one.id} value={one.id}>
            {one.state === 'out' ? t('name.withNote', { main: signInName(one), note: t('state.signIn.out') }) : signInName(one)}
          </option>
        ))}
      </select>
      <small>{t('say.member.signInWhen')}</small>
    </label>
  );
}

/** Settings › 登入. */
export function SignInsPanel({ client, data }: { client: ApiClient; data: LiveData }) {
  const list = useSignIns(client, data, data.clis.filter((cli) => cli.available).map((cli) => cli.id));
  const [open, setOpen] = useState<string | null>(null);
  /** Antigravity CLI's one sign-in, about to be replaced: it is the user's own terminal's too. */
  const [replacing, setReplacing] = useState<SignIn | null>(null);
  const [naming, setNaming] = useState<{ cli: CliId; id?: string; name: string } | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const fail = (failure: unknown) => setProblem(failureText(failure));
  const cliOf = (id: CliId): CliInfo | undefined => data.clis.find((cli) => cli.id === id);
  const save = (event: FormEvent) => {
    event.preventDefault();
    if (!naming) return;
    setProblem(null);
    const saved = naming.id ? client.renameSignIn(naming.id, naming.name) : client.addSignIn(naming.cli, naming.name);
    saved.then((made) => (setNaming(null), naming.id ? undefined : setOpen(made.id)), fail);
  };
  const remove = (one: SignIn) => {
    askFirst(t('say.signIn.removeSure', { name: signInName(one) }), { yes: t('do.signIn.remove'), danger: true }, () => client.removeSignIn(one.id).then(() => setProblem(null), fail));
  };
  const opened = list?.items.find((one) => one.id === open);
  return (
    <div className="signins" data-testid="sign-ins">
      <p className="setting__hint">{t('say.signIn.about')}</p>
      {problem && <p className="form__error" role="alert" data-testid="sign-ins-problem">{problem}</p>}
      {data.clis.map((cli) => (
        <section className="signins__cli" key={cli.id} data-testid="sign-ins-cli" data-cli={cli.id}>
          <h3 className="cli-named"><CliLogo cli={cli.id} size={18} decorative />{cli.displayName}</h3>
          {!cli.available ? (
            <p className="setting__hint">{t('say.setting.cliMissing', { cli: cli.displayName })}</p>
          ) : (
            <>
              <ul>
                {list?.items.filter((one) => one.cli === cli.id).map((one) => (
                  <li key={one.id} data-testid="sign-in" data-state={one.state} data-name={one.name ?? ''}>
                    <span className="signins__name">
                      <strong>{signInName(one)}</strong>
                      <small>{one.members > 0 ? t('say.signIn.members', { count: one.members }) : t('say.signIn.noMembers')}</small>
                    </span>
                    <span className="signins__state" data-state={one.state} data-testid="sign-in-state">{t(`state.signIn.${one.state}`)}</span>
                    <button type="button" className={one.state === 'out' ? 'button button--primary' : 'button'} data-testid="sign-in-open" onClick={() => (one.name === null && one.state === 'in' ? setReplacing(one) : setOpen(one.id))}>{t(one.state === 'in' ? 'do.signIn.other' : 'do.signIn.go')}</button>
                    {one.name !== null && (
                      <>
                        <button type="button" className="button button--quiet" data-testid="sign-in-rename" onClick={() => setNaming({ cli: cli.id, id: one.id, name: one.name ?? '' })}>{t('do.signIn.rename')}</button>
                        <button type="button" className="button button--quiet" data-testid="sign-in-remove" disabled={one.members > 0} title={one.members > 0 ? t('say.signIn.inUse') : undefined} onClick={() => remove(one)}>{t('do.signIn.remove')}</button>
                      </>
                    )}
                  </li>
                ))}
              </ul>
              {list?.canAdd.includes(cli.id) ? (
                naming?.cli === cli.id ? (
                  <form className="signins__add" onSubmit={save}>
                    <input className="input" data-testid="sign-in-name" autoFocus required maxLength={40} aria-label={t('name.signIn.name')} placeholder={t('say.signIn.namePlaceholder')} value={naming.name} onChange={(event) => setNaming({ ...naming, name: event.target.value })} />
                    <button type="submit" className="button button--primary" data-testid="sign-in-save">{t(naming.id ? 'do.save' : 'do.signIn.addGo')}</button>
                    <button type="button" className="button button--quiet" onClick={() => setNaming(null)}>{t('do.cancel')}</button>
                    {!naming.id && <p className="setting__hint">{t('say.signIn.own')}</p>}
                  </form>
                ) : (
                  <button type="button" className="button" data-testid="sign-in-add" onClick={() => (setProblem(null), setNaming({ cli: cli.id, name: '' }))}>{t('do.signIn.add')}</button>
                )
              ) : (
                <p className="setting__hint" data-testid="sign-in-one-only">{t('say.signIn.oneOnly', { cli: cli.displayName })}</p>
              )}
              {cli.id !== 'antigravity' && <OwnSignInSetting client={client} data={data} cli={cli.id} />}
            </>
          )}
        </section>
      ))}
      {replacing && (
        <Dialog title={t('do.signIn.other')} onClose={() => setReplacing(null)} testId="sign-in-other-sure">
          <div className="form">
            <p>{t('say.signIn.otherSure', { cli: cliOf(replacing.cli)?.displayName ?? '' })}</p>
            <div className="form__actions">
              <button type="button" className="button" autoFocus data-testid="sign-in-other-cancel" onClick={() => setReplacing(null)}>{t('do.cancel')}</button>
              <button type="button" className="button button--primary" data-testid="sign-in-other-go" onClick={() => (setOpen(replacing.id), setReplacing(null))}>{t('do.signIn.other')}</button>
            </div>
          </div>
        </Dialog>
      )}
      {opened && <SignInDialog client={client} list={list} id={opened.id} cliName={cliOf(opened.cli)?.displayName ?? ''} onClose={() => setOpen(null)} />}
    </div>
  );
}
