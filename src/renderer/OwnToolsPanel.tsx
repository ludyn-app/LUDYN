import { useCallback, useEffect, useMemo, useState } from 'react';
import type { ApiClient, OwnServerView, OwnGrantView } from './api.ts';
import type { LiveData } from './data.ts';
import { t } from './i18n.ts';
import { secretRows } from './own-tools-fields.ts';
import { roleTitle } from './role-mark.ts';
import { failureText } from './ui.tsx';
import { KeepShared } from './Places.tsx';

// Own tools (its revision, the do-not list and both wording tables): Settings › Own Tools. The list shows each
// registration's name and state only; everything else is in its detail. Issuing happens on this page only. Every
// sentence is from the tables.

const STATES = ['ok', 'start_failed', 'disconnected', 'missing_secret', 'partly_failing', 'needs_confirmation', 'recalled'] as const;
const MARKS = ['read_only', 'changes', 'heavy'] as const;
/** Which CLIs can take own tools today; their names come from the CLIs themselves (as on the cast cards). */
const CLIS = [
  { id: 'claude-code', supported: true },
  { id: 'codex', supported: true },
  { id: 'antigravity', supported: false },
] as const;

const REFUSED = ['invalid_name', 'invalid_command', 'invalid_args', 'invalid_url', 'invalid_kind', 'invalid_fields', 'invalid_secret_name'] as const;
const refusedWhy = (reason: string) => REFUSED.find((known) => known === reason) ?? 'invalid_kind';

/** The state word, only the seven reviewed ones; a registration never tried yet shows none. */
export const stateWord = (state: string) => ((STATES as readonly string[]).includes(state) ? t(`name.ownTools.state.${state as (typeof STATES)[number]}`) : '');

const lines = (text: string) =>
  text
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean);
const pairs = (text: string, separator: '=' | ':') => {
  const out: Record<string, string> = {};
  for (const line of lines(text)) {
    const at = line.indexOf(separator);
    if (at > 0) out[line.slice(0, at).trim()] = line.slice(at + 1).trim();
  }
  return out;
};

export function OwnToolsPanel({ client, data }: { client: ApiClient; data: LiveData }) {
  const [servers, setServers] = useState<OwnServerView[]>([]);
  const [secrets, setSecrets] = useState<Array<{ name: string; last4: string }>>([]);
  const [refused, setRefused] = useState<Array<{ file: string; name: string; reason: string }>>([]);
  const [open, setOpen] = useState<string | 'new' | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  // Every project, open or not: issuing does not need the project open.
  const projects = data.projects;
  // The project in front, if any; otherwise the first one. The issue section always shows which.
  const [projectId, setProjectId] = useState<string>(data.activeProjectId ?? projects[0]?.id ?? '');
  // Projects may arrive after the page opened.
  useEffect(() => {
    if (!projectId && projects[0]) setProjectId(data.activeProjectId ?? projects[0].id);
  }, [projectId, projects, data.activeProjectId]);

  const load = useCallback(() => {
    void client.listOwnTools(projectId || undefined).then(setServers).catch((error) => setProblem(failureText(error)));
    void client.listOwnToolSecrets().then(setSecrets).catch(() => undefined);
    void (projectId ? client.refusedOwnTools(projectId) : Promise.resolve([])).then(setRefused).catch(() => undefined);
  },[client, projectId]);
  useEffect(load, [load]);
  useEffect(() => data.onEvent((event) => event.topic === 'own-tools.changed' && load()), [data, load]);

  const run = (action: () => Promise<unknown>) =>
    void action()
      .then(() => setProblem(null))
      .catch((error) => setProblem(failureText(error)));
  const shown = servers.find((server) => server.id === open) ?? null;

  return (
    <div className="owntools" data-testid="own-tools">
      {problem && (
        <p className="notice" data-kind="error" data-testid="own-tools-problem" role="status">
          <span>{problem}</span>
        </p>
      )}
      <div className="owntools__columns">
        <section className="owntools__list">
          <ul className="owntools__rows" data-testid="own-tools-list">
            {servers.map((server) => (
              <li key={server.id}>
                <button className="owntools__row" data-testid="own-tools-row" data-state={server.state} aria-current={open === server.id} onClick={() => setOpen(server.id)}>
                  <span className="owntools__name">{server.name}</span>
                  {server.forService.length > 0 && (
                    <span className="owntools__state" data-testid="own-tools-row-service">
                      {t('name.ownTools.forService')}
                    </span>
                  )}
                  <span className="owntools__state" data-testid="own-tools-row-state">
                    {stateWord(server.state)}
                  </span>
                </button>
              </li>
            ))}
          </ul>
          {refused.map((entry) => (
            <p key={entry.file} className="notice" data-kind="error" data-testid="own-tools-refused">
              <span>{t('say.ownTools.refused', { file: entry.file, name: entry.name, reason: t(`say.ownTools.refused.${refusedWhy(entry.reason)}`) })}</span>
            </p>
          ))}
          <button className="button button--primary" data-testid="own-tools-register"onClick={() => setOpen('new')}>
            {t('do.ownTools.register')}
          </button>
        </section>

        <section className="owntools__detail">
          {open === 'new' && <RegisterForm client={client} projects={projects} defaultProject={projectId} secrets={secrets} onDone={(id) => (setOpen(id), load())} onFail={(error) => setProblem(failureText(error))} />}
          {shown && <ServerDetail client={client} server={shown} secrets={secrets} run={run} onRemoved={() => (setOpen(null), load())} />}
        </section>
      </div>

      <IssueSection client={client} data={data} servers={servers} projectId={projectId} setProjectId={setProjectId} run={run} />
      <Capabilities data={data} />
    </div>
  );
}

function RegisterForm({ client, projects, defaultProject, secrets, onDone, onFail }: { client: ApiClient; projects: Array<{ id: string; name: string }>; defaultProject: string; secrets: Array<{ name: string; last4: string }>; onDone(id: string): void; onFail(error: unknown): void }) {
  const [name, setName] = useState('');
  const [description, setDescription] = useState('');
  const [scope, setScope] = useState<'personal' | 'project'>('personal');
  const [projectId, setProjectId] = useState(defaultProject);
  const [inProject, setInProject] = useState(false);
  const [kind, setKind] = useState<'command' | 'url'>('command');
  const [command, setCommand] = useState('');
  const [args, setArgs] = useState('');
  const [cwd, setCwd] = useState('');
  const [env, setEnv] = useState('');
  const [url, setUrl] = useState('');
  const [headers, setHeaders] = useState('');
  const [secretNames, setSecretNames] = useState<Record<string, string>>({});
  const [secretValues, setSecretValues] = useState<Record<string, string>>({});
  const fields = Object.keys(kind === 'command' ? pairs(env, '=') : pairs(headers, ':'));

  const submit = async () => {
    try {
      // A secret's value goes to the vault first; the registration only names it.
      const secretFields: Record<string, string> = {};
      for (const field of fields) {
        const secretName = secretNames[field]?.trim();
        if (!secretName) continue;
        secretFields[field] = secretName;
        const value = secretValues[field] ?? '';
        if (value) await client.setOwnToolSecret(secretName, value);
      }
      const connection = kind === 'command' ? { command: command.trim(), args: lines(args), cwd: cwd.trim(), env: pairs(env, '=') } : { url: url.trim(), headers: pairs(headers, ':') };
      const server = await client.registerOwnTool({ name, description, scope, ...(scope === 'project' ? { projectId, inProject } : {}), kind, connection, secretFields });
      onDone(server.id);
    } catch (error) {
      onFail(error);
    }
  };

  return (
    <form
      className="owntools__form"
      data-testid="own-tools-form"
      onSubmit={(event) => {
        event.preventDefault();
        void submit();
      }}
    >
      <h3 className="owntools__title">{t('name.ownTools.registerTitle')}</h3>
      <label className="field">
        <span>{t('name.ownTools.name')}</span>
        <input className="input" data-testid="own-tools-name" value={name} onChange={(event) => setName(event.target.value)} />
      </label>
      <label className="field">
        <span>{t('name.ownTools.description')}</span>
        <input className="input" data-testid="own-tools-description" value={description} onChange={(event) => setDescription(event.target.value)} />
      </label>
      <fieldset className="field owntools__choice">
        <legend>{t('name.ownTools.scope')}</legend>
        {(['personal', 'project'] as const).map((value) => (
          <label key={value}>
            <input type="radio" name="own-scope" data-testid={`own-tools-scope-${value}`} checked={scope === value} onChange={() => setScope(value)} />
            {t(`name.ownTools.scope.${value}`)}
          </label>
        ))}
        {scope === 'project' && projects.length > 1 && (
          <select className="input" data-testid="own-tools-project" value={projectId} onChange={(event) => setProjectId(event.target.value)}>
            {projects.map((project) => (
              <option key={project.id} value={project.id}>
                {project.name}
              </option>
            ))}
          </select>
        )}
      </fieldset>
      {scope === 'project' && projectId && <KeepShared client={client} projectId={projectId} kind="own-tools" inProject={inProject} onChange={setInProject} />}
      <fieldset className="field owntools__choice">
        <legend>{t('name.ownTools.connection')}</legend>
        {(['command', 'url'] as const).map((value) => (
          <label key={value}>
            <input type="radio" name="own-kind" data-testid={`own-tools-kind-${value}`} checked={kind === value} onChange={() => setKind(value)} />
            {t(`name.ownTools.connection.${value}`)}
          </label>
        ))}
      </fieldset>
      {kind === 'command' ? (
        <>
          <label className="field">
            <span>{t('name.ownTools.field.command')}</span>
            <input className="input" data-testid="own-tools-command" value={command} onChange={(event) => setCommand(event.target.value)} />
          </label>
          <label className="field">
            <span>{t('name.ownTools.field.args')}</span>
            <textarea className="input" rows={3} data-testid="own-tools-args" value={args} onChange={(event) => setArgs(event.target.value)} />
          </label>
          <label className="field">
            <span>{t('name.ownTools.field.cwd')}</span>
            <input className="input" data-testid="own-tools-cwd" value={cwd} onChange={(event) => setCwd(event.target.value)} />
          </label>
          <label className="field">
            <span>{t('name.ownTools.field.env')}</span>
            <textarea className="input" rows={3} data-testid="own-tools-env" value={env} onChange={(event) => setEnv(event.target.value)} />
          </label>
        </>
      ) : (
        <>
          <label className="field">
            <span>{t('name.ownTools.field.url')}</span>
            <input className="input" data-testid="own-tools-url" value={url} onChange={(event) => setUrl(event.target.value)} />
          </label>
          <label className="field">
            <span>{t('name.ownTools.field.headers')}</span>
            <textarea className="input" rows={3} data-testid="own-tools-headers" value={headers} onChange={(event) => setHeaders(event.target.value)} />
          </label>
        </>
      )}
      {fields.map((field) => {
        const known = secrets.find((secret) => secret.name === secretNames[field]);
        return (
          <div key={field} className="owntools__secret" data-testid="own-tools-secret-field" data-field={field}>
            <code>{field}</code>
            <label>
              <span>{t('name.ownTools.secretField')}</span>
              <input className="input" data-testid="own-tools-secret-name" value={secretNames[field] ?? ''} onChange={(event) => setSecretNames({ ...secretNames, [field]: event.target.value })} />
            </label>
            {secretNames[field] && (
              <label>
                <span>{t('name.ownTools.secretValue')}</span>
                <input className="input" type="password" autoComplete="off" data-testid="own-tools-secret-value" value={secretValues[field] ?? ''} onChange={(event) => setSecretValues({ ...secretValues, [field]: event.target.value })} />
              </label>
            )}
            {known && <span data-testid="own-tools-secret-last4">{t('say.ownTools.secretLast4', { last4: known.last4 })}</span>}
          </div>
        );
      })}
      <button className="button button--primary" type="submit" data-testid="own-tools-submit">
        {t('do.ownTools.register')}
      </button>
    </form>
  );
}

function ServerDetail({ client, server, secrets, run, onRemoved }: { client: ApiClient; server: OwnServerView; secrets: Array<{ name: string; last4: string }>; run(action: () => Promise<unknown>): void; onRemoved(): void }) {
  const [value, setValue] = useState<Record<string, string>>({});
  const connection = server.connection;
  // What the user is asked to agree to is shown whole: a plain value is in the project's file for all to read, and it is
  // part of what they agree to. A secret's value is never here; afterwards the values are not repeated.
  const shown = (name: string, value: string) => (server.confirmed || Object.hasOwn(server.secretFields, name) ? '…' : value);
  const full = useMemo(
    () =>
      server.kind === 'command'
        ? [`${connection.command ?? ''} ${(connection.args ?? []).join(' ')}`.trim(), connection.cwd ? `${t('name.ownTools.field.cwd')}: ${connection.cwd}` : '', ...Object.entries(connection.env ?? {}).map(([name, value]) => `${name}=${shown(name, value)}`)].filter(Boolean).join('\n')
        : [connection.url ?? '', ...Object.entries(connection.headers ?? {}).map(([name, value]) => `${name}: ${shown(name, value)}`)].filter(Boolean).join('\n'),
    [server, connection],
  );
  const rows = secretRows(server.secretFields, server.agreedFields);

  // A registration brought in by the project's files, not checked on this computer: the full command first.
  if (!server.confirmed) {
    return (
      <div className="owntools__confirm" data-testid="own-tools-confirm">
        <h3 className="owntools__title">
          {server.name} <span className="owntools__state">{stateWord('needs_confirmation')}</span>
        </h3>
        <p data-testid="own-tools-confirm-text">{t(server.agreedFields === null ? 'say.ownTools.fromProjectFile' : 'say.ownTools.changedInProject')}</p>
        <h4>{t('name.ownTools.confirmTitle')}</h4>
        <p className="owntools__label">{t('name.ownTools.fullCommand')}</p>
        <pre className="owntools__command" data-testid="own-tools-full-command">
          {full}
        </pre>
        <p className="owntools__label">{t('name.ownTools.whoGets')}</p>
        {rows.length === 0 ? (
          <p data-testid="own-tools-no-secrets">{t('say.ownTools.noSecrets')}</p>
        ) : (
          <ul className="owntools__gets" data-testid="own-tools-gets">
            {rows.map((row) => (
              <li key={row.field} data-changed={row.changed}>
                <code>{row.field}</code>
                <span>{row.secret === null ? t('say.ownTools.fieldGone') : t('say.ownTools.fieldGets', { secret: row.secret })}</span>
                {row.changed && <strong>{t('name.ownTools.fieldChanged')}</strong>}
                {row.changed && <small>{row.was === null ? t('say.ownTools.fieldNew') : t('say.ownTools.fieldWas', { secret: row.was })}</small>}
              </li>
            ))}
          </ul>
        )}
        <button className="button button--primary" data-testid="own-tools-confirm-button" onClick={() => run(() => client.confirmOwnTool(server.id, server.commandHash))}>
          {t('do.ownTools.confirm')}
        </button>
      </div>
    );
  }

  return (
    <div className="owntools__server" data-testid="own-tools-detail" data-id={server.id}>
      <h3 className="owntools__title">
        {server.name} <span className="owntools__state" data-testid="own-tools-detail-state">{stateWord(server.state)}</span>
      </h3>
      {server.description && <p>{server.description}</p>}
      {server.forService.length > 0 && <p data-testid="own-tools-detail-service">{t('say.ownTools.forService', { names: server.forService.join(t('say.listSeparator')) })}</p>}
      <pre className="owntools__command">{full}</pre>
      {Object.entries(server.secretFields).map(([field, secretName]) => {
        const known = secrets.find((secret) => secret.name === secretName);
        return (
          <div key={field} className="owntools__secret" data-testid="own-tools-detail-secret">
            <code>{field}</code>
            <span>
              {t('name.ownTools.secretField')} {secretName}
            </span>
            {known ? <span data-testid="own-tools-secret-last4">{t('say.ownTools.secretLast4', { last4: known.last4 })}</span> : null}
            <label>
              <span>{t('name.ownTools.secretValue')}</span>
              <input className="input" type="password" autoComplete="off" data-testid="own-tools-detail-secret-value" value={value[secretName] ?? ''} onChange={(event) => setValue({ ...value, [secretName]: event.target.value })} />
            </label>
            <button className="button" data-testid="own-tools-save-secret" onClick={() => run(() => client.setOwnToolSecret(secretName, value[secretName] ?? ''))}>
              {t('do.ownTools.saveSecret')}
            </button>
          </div>
        );
      })}
      {server.lastError && (
        <div data-testid="own-tools-last-error">
          <p className="owntools__label">{t('name.ownTools.lastError')}</p>
          <pre className="owntools__command">{server.lastError}</pre>
        </div>
      )}
      <div className="board__row">
        <button className="button button--primary" data-testid="own-tools-try" onClick={() => run(() => client.tryOwnTool(server.id))}>
          {t('do.ownTools.try')}
        </button>
        {server.state === 'recalled' ? (
          <button className="button" data-testid="own-tools-reconnect" onClick={() => run(() => client.reconnectOwnTool(server.id))}>
            {t('do.ownTools.reconnect')}
          </button>
        ) : (
          <button className="button" data-testid="own-tools-recall" onClick={() => run(() => client.recallOwnTool(server.id))}>
            {t('do.ownTools.recallForNow')}
          </button>
        )}
      </div>
      {server.tools.length > 0 && (
        <>
          <h4>{t('name.ownTools.tools')}</h4>
          <ul className="owntools__tools" data-testid="own-tools-tools">
            {server.tools.map((tool) => (
              <li key={tool.name} className="owntools__tool" data-testid="own-tools-tool" data-tool={tool.name} data-new={tool.isNew}>
                <div className="owntools__toolhead">
                  <code>{tool.name}</code>
                  {tool.isNew && (
                    <span className="owntools__new" data-testid="own-tools-new">
                      {t('name.ownTools.new')}
                    </span>
                  )}
                </div>
                <p className="owntools__tooltext">{tool.description}</p>
                <div className="owntools__marks">
                  {MARKS.map((mark) => (
                    <label key={mark}>
                      <input type="radio" name={`mark-${server.id}-${tool.name}`} data-testid={`own-tools-mark-${mark}`} checked={tool.mark === mark} onChange={() => run(() => client.markOwnTool(server.id, tool.name, mark, tool.definition))} />
                      {t(`name.ownTools.mark.${mark}`)}
                    </label>
                  ))}
                  <span className="owntools__suggested">{t('say.ownTools.suggested', { mark: t(`name.ownTools.mark.${tool.suggested}`) })}</span>
                </div>
              </li>
            ))}
          </ul>
        </>
      )}
      <button
        className="button button--danger"
        data-testid="own-tools-remove"
        onClick={() =>
          run(async () => {
            await client.removeOwnTool(server.id);
            onRemoved();
          })
        }
      >
        {t('do.ownTools.remove')}
      </button>
    </div>
  );
}

function IssueSection({ client, data, servers, projectId, setProjectId, run }: { client: ApiClient; data: LiveData; servers: OwnServerView[]; projectId: string; setProjectId(id: string): void; run(action: () => Promise<unknown>): void }) {
  const projects = data.projects;
  // The project's members as core has them (the window loads members only for projects it shows).
  const [members, setMembers] = useState<Array<{ id: string; name: string; roleId: string }>>([]);
  useEffect(() => {
    if (projectId) void client.listMembers(projectId).then(setMembers).catch(() => setMembers([]));
  }, [client, projectId]);
  const [grants, setGrants] = useState<OwnGrantView[]>([]);
  const [serverId, setServerId] = useState('');
  const [target, setTarget] = useState<'team' | 'role' | 'member'>('team');
  const [targetId, setTargetId] = useState('');
  const [some, setSome] = useState(false);
  const [picked, setPicked] = useState<string[]>([]);
  const [take, setTake] = useState(false);
  const server = servers.find((one) => one.id === serverId) ?? servers.find((one) => one.confirmed) ?? null;
  const marked = (server?.tools ?? []).filter((tool) => tool.mark && !tool.isNew);

  const load = useCallback(() => {
    if (projectId) void client.listOwnToolGrants(projectId).then(setGrants).catch(() => undefined);
  }, [client, projectId]);
  useEffect(load, [load]);
  useEffect(() => data.onEvent((event) => event.topic === 'own-tools.changed' && load()), [data, load]);

  const whoName = (grant: OwnGrantView) =>
    grant.target === 'team' ? t('name.ownTools.target.team') : grant.target === 'role' ? (data.roles.find((role) => role.id === grant.targetId)?.title ?? grant.targetId ?? '') : (members.find((member) => member.id === grant.targetId)?.name ?? grant.targetId ?? '');

  if (projects.length === 0) return null;
  return (
    <section className="owntools__issue" data-testid="own-tools-issue">
      <h3 className="owntools__title">{t('do.ownTools.issue')}</h3>
      <p className="owntools__hint" data-testid="own-tools-when">
        {t('say.ownTools.whenEffective')}
      </p>
      <div className="owntools__issuerow">
        {/* Which project this issues for, always in sight: its name, or a choice when there are several. */}
        {projects.length > 1 ? (
          <select className="input" data-testid="own-tools-issue-project" value={projectId} onChange={(event) => setProjectId(event.target.value)}>
            {projects.map((project) => (
              <option key={project.id} value={project.id}>
                {project.name}
              </option>
            ))}
          </select>
        ) : (
          <strong className="owntools__project" data-testid="own-tools-issue-project-name">
            {projects[0]?.name}
          </strong>
        )}
        <select className="input" data-testid="own-tools-issue-server" value={server?.id ?? ''} onChange={(event) => setServerId(event.target.value)}>
          {servers
            .filter((one) => one.confirmed)
            .map((one) => (
              <option key={one.id} value={one.id}>
                {one.name}
              </option>
            ))}
        </select>
        <label>
          <span>{t('name.ownTools.target')}</span>
          <select className="input" data-testid="own-tools-issue-target" value={target} onChange={(event) => (setTarget(event.target.value as typeof target), setTargetId(''))}>
            {(['team', 'role', 'member'] as const).map((value) => (
              <option key={value} value={value}>
                {t(`name.ownTools.target.${value}`)}
              </option>
            ))}
          </select>
        </label>
        {target === 'role' && (
          <select className="input" data-testid="own-tools-issue-role" value={targetId} onChange={(event) => setTargetId(event.target.value)}>
            <option value="" />
            {data.roles.map((role) => (
              <option key={role.id} value={role.id}>
                {roleTitle(role, data.roles)}
              </option>
            ))}
          </select>
        )}
        {target === 'member' && (
          <select className="input" data-testid="own-tools-issue-member" value={targetId} onChange={(event) => setTargetId(event.target.value)}>
            <option value="" />
            {members.map((member) => (
              <option key={member.id} value={member.id}>
                {member.name}
              </option>
            ))}
          </select>
        )}
      </div>
      <div className="owntools__choice">
        <label>
          <input type="radio" name="own-some" data-testid="own-tools-issue-all" checked={!some} onChange={() => setSome(false)} />
          {t('name.ownTools.allTools')}
        </label>
        <label>
          <input type="radio" name="own-some" data-testid="own-tools-issue-some" checked={some} onChange={() => setSome(true)} />
          {t('name.ownTools.someTools')}
        </label>
        {some &&
          marked.map((tool) => (
            <label key={tool.name}>
              <input type="checkbox" data-testid="own-tools-issue-tool" data-tool={tool.name} checked={picked.includes(tool.name)} onChange={(event) => setPicked(event.target.checked ? [...picked, tool.name] : picked.filter((name) => name !== tool.name))} />
              <code>{tool.name}</code>
            </label>
          ))}
        {target === 'member' && (
          <label>
            <input type="checkbox" data-testid="own-tools-issue-take" checked={take} onChange={(event) => setTake(event.target.checked)} />
            {t('name.ownTools.take')}
          </label>
        )}
      </div>
      <button
        className="button button--primary"
        data-testid="own-tools-issue-go"
        disabled={!server || (target !== 'team' && !targetId)}
        onClick={() => server && run(() => client.issueOwnTool(projectId, { serverId: server.id, target, ...(target !== 'team' ? { targetId } : {}), tools: some ? picked : null, take: target === 'member' && take }))}
      >
        {take ? t('name.ownTools.take') : t('do.ownTools.issue')}
      </button>
      <ul className="owntools__grants" data-testid="own-tools-grants">
        {grants.map((grant) => (
          <li key={grant.id} className="owntools__grant" data-testid="own-tools-grant">
            <span>
              {servers.find((one) => one.id === grant.serverId)?.name ?? ''} · {t(`name.ownTools.target.${grant.target}`)} {grant.target !== 'team' ? whoName(grant) : ''} · {grant.tools ? grant.tools.join(', ') : t('name.ownTools.allTools')}
              {grant.take ? ` · ${t('name.ownTools.take')}` : ''}
            </span>
            <button className="button button--quiet" data-testid="own-tools-grant-recall" onClick={() => run(() => client.recallOwnToolGrant(projectId, grant))}>
              {t('do.ownTools.recall')}
            </button>
          </li>
        ))}
      </ul>
    </section>
  );
}

/** What each CLI can do with own tools. Nothing here was checked with the real CLIs: those cells say so. */
function Capabilities({ data }: { data: LiveData }) {
  return (
    <section className="owntools__caps" data-testid="own-tools-capabilities">
      <h3 className="owntools__title">{t('name.ownTools.capabilities')}</h3>
      <table className="owntools__table">
        <thead>
          <tr>
            <th />
            <th>{t('name.ownTools.cap.usable')}</th>
            <th>{t('name.ownTools.cap.changes')}</th>
            <th>{t('name.ownTools.cap.images')}</th>
          </tr>
        </thead>
        <tbody>
          {CLIS.map((cli) => (
            <tr key={cli.id} data-testid="own-tools-cap-row" data-cli={cli.id}>
              <th>{data.clis.find((info) => info.id === cli.id)?.displayName ?? cli.id}</th>
              {[0, 1, 2].map((column) => (
                <td key={column}>{cli.supported ? t('say.ownTools.notVerified') : t('say.ownTools.notSupported')}</td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
    </section>
  );
}

/** The fault slips for My Desk: own tool servers that are not working. */
export function useOwnToolFaults(client: ApiClient | null, data: LiveData): Array<{ server: OwnServerView; members: Array<{ id: string; name: string }> }> {
  const [faults, setFaults] = useState<Array<{ server: OwnServerView; members: Array<{ id: string; name: string }> }>>([]);
  const load = useCallback(() => void client?.ownToolFaults().then(setFaults).catch(() => undefined), [client]);
  useEffect(load, [load]);
  useEffect(() => data.onEvent((event) => event.topic === 'own-tools.changed' && load()), [data, load]);
  return faults;
}

export function OwnToolFaultLines({ client, data, faults, onFail }: { client: ApiClient; data: LiveData; faults: Array<{ server: OwnServerView; members: Array<{ id: string; name: string }> }>; onFail(error: unknown): void }) {
  const [opened, setOpened] = useState<string | null>(null);
  return (
    <>
      {faults.map(({ server, members }) => (
        <li key={server.id} className="deskitem desk__fault" data-testid="desk-own-tool-fault" data-state={server.state}>
          <div className="desk__faulthead">
            <strong>{t('name.ownTools.fault')}</strong>
            <span>
              {server.name} · {stateWord(server.state)}
            </span>
          </div>
          {members.length > 0 && (
            <p className="desk__faultline" data-testid="desk-own-tool-affected">
              <span className="owntools__label">{t('name.ownTools.affected')}</span> {members.map((member) => member.name).join(', ')}
            </p>
          )}
          {opened === server.id && server.lastError && (
            <div data-testid="desk-own-tool-log">
              <p className="owntools__label">{t('name.ownTools.lastError')}</p>
              <pre className="owntools__command">{server.lastError}</pre>
            </div>
          )}
          <div className="board__row">
            <button className="button button--primary" data-testid="desk-own-tool-reconnect" onClick={() => void client.reconnectOwnTool(server.id).catch(onFail)}>
              {t('do.ownTools.reconnect')}
            </button>
            <button className="button" data-testid="desk-own-tool-log-open" onClick={() => setOpened(opened === server.id ? null : server.id)}>
              {t('do.ownTools.viewLog')}
            </button>
            <button className="button" data-testid="desk-own-tool-recall" onClick={() => void client.recallOwnTool(server.id).catch(onFail)}>
              {t('do.ownTools.recallForNow')}
            </button>
          </div>
        </li>
      ))}
    </>
  );
}
