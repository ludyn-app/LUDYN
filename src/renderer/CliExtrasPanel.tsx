import { useEffect, useState, type FormEvent } from 'react';
import { EXTRA_CLIS, type Brought, type CliExtrasView, type ExtraCli, type ExtraOrigin, type FoundServer, type FoundSkill, type LookedAt, type ServerProblem } from '../shared/cli-extras.ts';
import type { ApiClient } from './api.ts';
import { askFirst } from './Ask.tsx';
import { CliLogo } from './CliLogo.tsx';
import type { LiveData } from './data.ts';
import { getLocale, t } from './i18n.ts';
import { CLI_NAME, failureText } from './ui.tsx';
import './cli-extras.css';

// Settings › MCP 和 skill: what members' Claude Code and Codex have besides LUDYN's own tools. The user's own settings are
// read only when 從我的 CLI 匯入 is pressed. Values that may be keys never come here: only their names do.

const listed = (names: string[]) => names.join(getLocale() === 'zh-TW' ? '、' : ', ');
type Kind = 'servers' | 'skills';
const TYPE = { stdio: 'stdio', http: 'http', sse: 'sse', other: '' } as const;

function Keys({ names }: { names: string[] }) {
  if (names.length === 0) return null;
  return <small data-testid="extra-keys">{t('say.extras.keys', { names: listed(names) })}</small>;
}
const originText = (origin: ExtraOrigin) => t(`state.extras.from.${origin}`);
const problemText = (problem: ServerProblem, cli: ExtraCli) => t(`say.extras.problem.${problem}`, { cli: CLI_NAME[cli] });

export function CliExtrasPanel({ client, data }: { client: ApiClient; data: LiveData }) {
  const [view, setView] = useState<CliExtrasView | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const [said, setSaid] = useState<string | null>(null);
  const [open, setOpen] = useState<'import' | 'write' | null>(null);
  const { onEvent, connection } = data;
  useEffect(() => {
    let here = true;
    const load = () => void client.cliExtras().then((now) => here && setView(now), () => {});
    load();
    const off = onEvent((event) => (event.topic === 'cliExtras.changed' || event.topic === 'signIns.changed') && load());
    return () => ((here = false), off());
  }, [client, onEvent, connection]);
  const act = (work: Promise<unknown>, done?: string) => {
    setProblem(null);
    setSaid(null);
    return work.then(() => done && setSaid(done), (failure: unknown) => setProblem(failureText(failure)));
  };
  if (!view) return null;
  const nowhere = view.ready.length === 0;
  const both = [...view.servers.map((one) => ({ kind: 'servers' as Kind, id: one.name, title: one.name, note: TYPE[one.type], ...one })), ...view.skills.map((one) => ({ kind: 'skills' as Kind, id: one.folder, title: one.name, note: '', keys: [] as string[], ...one }))];
  return (
    <div className="extras" data-testid="cli-extras">
      <p className="setting__hint">{t('say.extras.about')}</p>
      {problem && <p className="form__error" role="alert" data-testid="extras-problem">{problem}</p>}
      {said && <p className="form__hint" role="status" data-testid="extras-said">{said}</p>}
      {nowhere ? (
        <p className="setting__hint" data-testid="extras-nowhere">{t('say.extras.nowhere')}</p>
      ) : (
        <p className="extras__ways">
          <button type="button" className="button button--primary" data-testid="extras-import" aria-expanded={open === 'import'} onClick={() => setOpen(open === 'import' ? null : 'import')}>{t('do.extras.import')}</button>
          <button type="button" className="button" data-testid="extras-write" aria-expanded={open === 'write'} onClick={() => setOpen(open === 'write' ? null : 'write')}>{t('do.extras.write')}</button>
        </p>
      )}
      {open === 'import' && <Importing client={client} data={data} view={view} onEnd={(text) => (setOpen(null), setSaid(text))} />}
      {open === 'write' && <Writing client={client} view={view} onEnd={(text) => (setOpen(null), setSaid(text))} />}
      {(['servers', 'skills'] as const).map((kind) => {
        const list = both.filter((one) => one.kind === kind);
        return (
          <section key={kind} className="settings__frame" data-testid={`extras-${kind}`}>
            <h3>{t(`name.extras.${kind}`)}</h3>
            {list.length === 0 && <p className="setting__hint">{t(`say.extras.none.${kind}`)}</p>}
            <ul className="extras__list">
              {list.map((one) => (
                <li key={`${one.cli} ${one.id}`} data-testid="extra" data-cli={one.cli} data-name={one.id}>
                  <span className="extras__what">
                    <strong>{one.title}</strong> {one.note && <span className="extras__type">{one.note}</span>}
                    <span className="extras__cli"><CliLogo cli={one.cli} size={13} decorative />{CLI_NAME[one.cli]}</span>
                    {'description' in one && one.description && <small className="extras__about" title={one.description}>{one.description}</small>}
                    <Keys names={one.keys} />
                    <small title={one.file}>{originText(one.origin)}</small>
                  </span>
                  {one.origin !== 'hand' && (
                    <button type="button" className="button button--quiet" data-testid="extra-again" onClick={() => void act(client.againCliExtra(kind, one.cli, one.id), t('say.extras.againDone', { name: one.title }))}>{t('do.extras.again')}</button>
                  )}
                  <button type="button" className="button button--quiet" data-testid="extra-remove" onClick={() => askFirst(t('say.extras.removeSure', { name: one.title, cli: CLI_NAME[one.cli] }), { yes: t('do.extras.remove'), danger: true }, () => act(client.removeCliExtra(kind, one.cli, one.id)))}>{t('do.extras.remove')}</button>
                </li>
              ))}
            </ul>
          </section>
        );
      })}
      {view.ready.includes('claude-code') && view.instructions && (
        <label className="extras__follow">
          <input type="checkbox" data-testid="extras-follow-now" checked onChange={() => void act(client.followInstructions(false))} />
          {t('do.extras.follow')}
        </label>
      )}
    </div>
  );
}

/** For whom: one, the other, or both of the CLIs signed in to inside LUDYN. */
function ForWhom({ view, to, onChange }: { view: CliExtrasView; to: ExtraCli[]; onChange(to: ExtraCli[]): void }) {
  return (
    <fieldset className="extras__to">
      <legend>{t('name.extras.to')}</legend>
      {EXTRA_CLIS.map((cli) => (
        <label key={cli}>
          <input type="checkbox" data-testid={`extras-to-${cli}`} checked={to.includes(cli)} disabled={!view.ready.includes(cli)} onChange={(event) => onChange(EXTRA_CLIS.filter((one) => (one === cli ? event.target.checked : to.includes(one))))} />
          <CliLogo cli={cli} size={14} decorative /> {CLI_NAME[cli]}
          {!view.ready.includes(cli) && <small>{t('say.extras.notIn')}</small>}
        </label>
      ))}
    </fieldset>
  );
}
const broughtText = (all: Brought[]) => {
  const added = all.reduce((sum, one) => sum + one.added, 0), skipped = all.flatMap((one) => one.skipped).map((one) => t('name.withNote', { main: one.name, note: listed(one.clis.map((cli) => CLI_NAME[cli])) }));
  return [t('say.extras.added', { n: added }), ...(skipped.length > 0 ? [t('say.extras.skipped', { names: listed(skipped) })] : [])].join(' ');
};

function Importing({ client, data, view, onEnd }: { client: ApiClient; data: LiveData; view: CliExtrasView; onEnd(text: string | null): void }) {
  const projects = data.projects.filter((one) => one.isOpen);
  const [projectId, setProjectId] = useState(projects.find((one) => one.id === data.activeProjectId)?.id ?? '');
  const [looked, setLooked] = useState<LookedAt | null>(null);
  const [picked, setPicked] = useState<ReadonlySet<string>>(new Set());
  const [over, setOver] = useState<ReadonlySet<string>>(new Set());
  const [to, setTo] = useState<ExtraCli[]>(view.ready);
  const [follow, setFollow] = useState(view.instructions);
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const look = () => {
    setBusy(true);
    setProblem(null);
    void client.lookAtMyClis(projectId || null).then((found) => (setLooked(found), setPicked(new Set())), (failure: unknown) => setProblem(failureText(failure))).finally(() => setBusy(false));
  };
  const toggle = (set: ReadonlySet<string>, id: string, on: boolean) => new Set(on ? [...set, id] : [...set].filter((one) => one !== id));
  /** What keeps this one from every CLI it would go to. */
  const stopped = (one: FoundServer | FoundSkill) => ('problem' in one ? to.filter((cli) => one.problem[cli]) : []);
  const chosen = (list: Array<FoundServer | FoundSkill>, prefix: Kind) => list.filter((one) => picked.has(`${prefix} ${one.id}`) && stopped(one).length < to.length).map((one) => one.id);
  const servers = looked ? chosen(looked.servers, 'servers') : [], skills = looked ? chosen(looked.skills, 'skills') : [];
  const followChanged = looked !== null && looked.instructions && follow !== view.instructions;
  const bring = async () => {
    setBusy(true);
    setProblem(null);
    try {
      const overOf = (prefix: Kind) => [...over].filter((one) => one.startsWith(`${prefix} `)).map((one) => one.slice(prefix.length + 1));
      const all: Brought[] = [];
      if (servers.length > 0) all.push(await client.bringCliExtras('servers', { items: servers, to, replace: overOf('servers'), projectId: projectId || null }));
      if (skills.length > 0) all.push(await client.bringCliExtras('skills', { items: skills, to, replace: overOf('skills') }));
      if (followChanged) await client.followInstructions(follow);
      onEnd(all.length > 0 ? broughtText(all) : t('say.extras.followDone'));
    } catch (failure) {
      setProblem(failureText(failure));
      setBusy(false);
    }
  };
  const row = (kind: Kind, one: FoundServer | FoundSkill) => {
    const key = `${kind} ${one.id}`;
    const there = one.has.filter((cli) => to.includes(cli));
    const no = stopped(one);
    return (
      <li key={key} data-testid="found" data-name={'folder' in one ? one.folder : one.name} data-kind={kind}>
        <label className="extras__what">
          <input type="checkbox" data-testid="found-pick" checked={picked.has(key)} disabled={to.length > 0 && no.length === to.length} onChange={(event) => setPicked(toggle(picked, key, event.target.checked))} />
          <span>
            <strong>{one.name}</strong> {'type' in one && TYPE[one.type] && <span className="extras__type">{TYPE[one.type]}</span>}
            {'description' in one && one.description && <small className="extras__about" title={one.description}>{one.description}</small>}
            {'keys' in one && <Keys names={one.keys} />}
            <small title={one.file}>{originText(one.origin)}</small>
            {'problem' in one && no.map((cli) => <small key={cli} className="extras__no" data-testid="found-problem">{problemText(one.problem[cli]!, cli)}</small>)}
          </span>
        </label>
        {there.length > 0 && picked.has(key) && (
          <label className="extras__over">
            <span>{t('say.extras.there')}</span>
            <select className="input" data-testid="found-over" value={over.has(key) ? 'over' : 'skip'} onChange={(event) => setOver(toggle(over, key, event.target.value === 'over'))}>
              <option value="skip">{t('do.extras.skip')}</option>
              <option value="over">{t('do.extras.over')}</option>
            </select>
          </label>
        )}
      </li>
    );
  };
  return (
    <div className="extras__card" data-testid="extras-importing">
      <p className="form__hint">{t('say.extras.importHow')}</p>
      <div className="extras__look">
        {projects.length > 0 && (
          <label className="form__field">
            <span>{t('name.extras.project')}</span>
            <select className="input" data-testid="extras-project" value={projectId} onChange={(event) => (setProjectId(event.target.value), setLooked(null))}>
              <option value="">{t('state.extras.noProject')}</option>
              {projects.map((one) => (
                <option key={one.id} value={one.id}>{one.name}</option>
              ))}
            </select>
          </label>
        )}
        <button type="button" className={looked ? 'button' : 'button button--primary'} data-testid="extras-look" disabled={busy} onClick={look}>{t(looked ? 'do.extras.lookAgain' : 'do.extras.look')}</button>
      </div>
      {problem && <p className="form__error" role="alert" data-testid="extras-import-problem">{problem}</p>}
      {looked && (
        <>
          {looked.unread.length > 0 && <p className="form__hint" data-testid="extras-unread">{t('say.extras.unread', { files: listed(looked.unread) })}</p>}
          <h4>{t('name.extras.servers')}</h4>
          {looked.servers.length === 0 ? <p className="setting__hint">{t('say.extras.foundNone.servers')}</p> : <ul className="extras__list" data-testid="found-servers">{looked.servers.map((one) => row('servers', one))}</ul>}
          <h4>{t('name.extras.skills')}</h4>
          {looked.skills.length === 0 ? <p className="setting__hint">{t('say.extras.foundNone.skills')}</p> : <ul className="extras__list" data-testid="found-skills">{looked.skills.map((one) => row('skills', one))}</ul>}
          {looked.instructions && view.ready.includes('claude-code') && (
            <>
              <h4>{t('name.extras.instructions')}</h4>
              <label className="extras__follow">
                <input type="checkbox" data-testid="extras-follow" checked={follow} onChange={(event) => setFollow(event.target.checked)} />
                {t('do.extras.follow')}
              </label>
            </>
          )}
          <ForWhom view={view} to={to} onChange={setTo} />
          {looked.servers.length > 0 && <p className="extras__copied" data-testid="extras-keys-copied">{t('say.extras.keysCopied')}</p>}
          <div className="form__actions">
            <button type="button" className="button" onClick={() => onEnd(null)}>{t('do.cancel')}</button>
            <button type="button" className="button button--primary" data-testid="extras-bring" disabled={busy || (servers.length + skills.length === 0 && !followChanged) || (to.length === 0 && servers.length + skills.length > 0)} onClick={() => void bring()}>
              {t('do.extras.bring', { n: servers.length + skills.length })}
            </button>
          </div>
        </>
      )}
    </div>
  );
}

/** NAME=value, one a line; null: a line that is not. */
function pairsOf(text: string): Record<string, string> | null {
  const all: Record<string, string> = {};
  for (const line of text.split('\n').map((one) => one.trim()).filter(Boolean)) {
    const at = line.search(/[=:]/);
    if (at < 1) return null;
    all[line.slice(0, at).trim()] = line.slice(at + 1).trim();
  }
  return all;
}

function Writing({ client, view, onEnd }: { client: ApiClient; view: CliExtrasView; onEnd(text: string | null): void }) {
  const [type, setType] = useState<'stdio' | 'http'>('stdio');
  const [name, setName] = useState('');
  const [command, setCommand] = useState('');
  const [args, setArgs] = useState('');
  const [url, setUrl] = useState('');
  const [keys, setKeys] = useState('');
  const [to, setTo] = useState<ExtraCli[]>(view.ready);
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const save = async (event: FormEvent) => {
    event.preventDefault();
    const pairs = pairsOf(keys);
    if (!pairs) return setProblem(t('say.extras.badPairs'));
    setBusy(true);
    setProblem(null);
    try {
      const all = await client.writeCliServer({ name, type, to, ...(type === 'stdio' ? { command, args: args.split('\n').map((one) => one.trim()).filter(Boolean), env: pairs } : { url, headers: pairs }) });
      onEnd(broughtText([all]));
    } catch (failure) {
      setProblem(failureText(failure));
      setBusy(false);
    }
  };
  return (
    <form className="extras__card form" data-testid="extras-writing" onSubmit={(event) => void save(event)}>
      <label className="form__field">
        <span>{t('name.extras.name')}</span>
        <input className="input" data-testid="write-name" required maxLength={64} value={name} onChange={(event) => setName(event.target.value)} />
      </label>
      <label className="form__field">
        <span>{t('name.extras.type')}</span>
        <select className="input" data-testid="write-type" value={type} onChange={(event) => setType(event.target.value as typeof type)}>
          <option value="stdio">{t('state.extras.stdio')}</option>
          <option value="http">{t('state.extras.http')}</option>
        </select>
      </label>
      {type === 'stdio' ? (
        <>
          <label className="form__field">
            <span>{t('name.extras.command')}</span>
            <input className="input" data-testid="write-command" required value={command} onChange={(event) => setCommand(event.target.value)} />
          </label>
          <label className="form__field">
            <span>{t('name.extras.args')}</span>
            <textarea className="input" rows={3} data-testid="write-args" value={args} onChange={(event) => setArgs(event.target.value)} />
          </label>
        </>
      ) : (
        <label className="form__field">
          <span>{t('name.extras.url')}</span>
          <input className="input" data-testid="write-url" required value={url} onChange={(event) => setUrl(event.target.value)} />
        </label>
      )}
      <label className="form__field">
        <span>{t(type === 'stdio' ? 'name.extras.env' : 'name.extras.headers')}</span>
        <textarea className="input extras__secret" rows={3} spellCheck={false} autoComplete="off" data-testid="write-keys" value={keys} onChange={(event) => setKeys(event.target.value)} />
        <small>{t('say.extras.pairsHow')}</small>
      </label>
      <ForWhom view={view} to={to} onChange={setTo} />
      {problem && <p className="form__error" role="alert" data-testid="write-problem">{problem}</p>}
      <div className="form__actions">
        <button type="button" className="button" onClick={() => onEnd(null)}>{t('do.cancel')}</button>
        <button type="submit" className="button button--primary" data-testid="write-save" disabled={busy || to.length === 0}>{t('do.extras.writeGo')}</button>
      </div>
    </form>
  );
}
