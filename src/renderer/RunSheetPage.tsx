import { useEffect, useRef, useState } from 'react';
import type { RunSheetEntry, RunSheetEntryList, RunSheetHandOverPreview, Member, Project } from '../shared/api-types.ts';
import type { ApiClient } from './api.ts';
import type { LiveData } from './data.ts';
import { RunSheetTerminal } from './RunSheetTerminal.tsx';
import { getLocale, t } from './i18n.ts';
import { askFirst } from './Ask.tsx';
import { whenIn } from '../shared/when.ts';
import { Dialog, failureText } from './ui.tsx';
import { usePanelColumn } from './PanelColumn.tsx';
import './panels-pages.css';
import { Schedules } from './schedule/Schedules.tsx';

// Run sheet entries: the user's own commands, saved and run with one press. Left: the list (run or stop, edit,
// remove). Right: the chosen one's terminal and state, and "hand to a member".

interface Props {
  client: ApiClient;
  data: LiveData;
  project: Project;
  members: Member[];
  /** The command to choose, when another page leads here for it. */
  focus?: { entryId: string; at: number } | null;
}

type Fields = { name: string; command: string; folder: string; isBuild: boolean };

/** What the state reads as, with the exit code when it failed. */
function stateText(command: RunSheetEntry): string {
  if (command.state === 'failed') return t('state.runSheet.failed', { code: command.exitCode ?? '?' });
  return t(`state.runSheet.${command.state}`);
}

/** How it last ended, while it was not run since LUDYN was started (afterwards the state says it). */
function lastEndText(command: RunSheetEntry): string | null {
  if (!command.lastEnd || command.state !== 'idle') return null;
  const when = whenIn(new Date(command.lastEnd.at), new Date(), getLocale());
  return command.lastEnd.exitCode === 0 ? t('say.runSheet.lastEnded', { when }) : t('say.runSheet.lastFailed', { when, code: command.lastEnd.exitCode });
}

export function RunSheetPage({ client, data, project, members, focus = null }: Props) {
  // A resizable side column (resizable panels, batch 2).
  const panelCol = usePanelColumn({ page: 'runSheet', panel: 'runsheet.list', side: 'left', name: t('name.panel.runSheetList'), fillMin: 360, gap: 16, oneColumnUnder: 1280 });
  const [list, setList] = useState<RunSheetEntryList | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const [chosenId, setChosenId] = useState<string | null>(null);
  const [editing, setEditing] = useState<RunSheetEntry | 'new' | null>(null);
  const [handing, setHanding] = useState(false);
  const selection = useRef<() => string>(() => '');
  useEffect(() => {
    if (focus) setChosenId(focus.entryId);
  }, [focus]);

  useEffect(() => {
    let current = true;
    const load = () =>
      client
        .listRunSheet(project.id)
        .then((next) => {
          if (!current) return;
          setList(next);
          setChosenId((before) => (before && next.items.some((item) => item.id === before) ? before : (next.items[0]?.id ?? null)));
        })
        .catch((error) => current && setProblem(failureText(error)));
    void load();
    const stop = data.onEvent((event) => {
      if (event.topic === 'runSheetEntry.updated') {
        const command = event.data as RunSheetEntry;
        if (command.projectId !== project.id) return;
        setList((before) => {
          if (!before) return before;
          const known = before.items.some((item) => item.id === command.id);
          const items = known ? before.items.map((item) => (item.id === command.id ? command : item)) : [...before.items, command];
          return { ...before, items: items.sort((a, b) => a.position - b.position) };
        });
      } else if (event.topic === 'runSheetEntry.removed') {
        const gone = event.data as { id: string; projectId: string };
        if (gone.projectId !== project.id) return;
        setList((before) => (before ? { ...before, items: before.items.filter((item) => item.id !== gone.id) } : before));
        setChosenId((before) => (before === gone.id ? null : before));
      }
    });
    return () => {
      current = false;
      stop();
    };
  }, [client, data.onEvent, data.connection, project.id]);

  const attempt = async (action: () => Promise<unknown>) => {
    setProblem(null);
    try {
      await action();
    } catch (error) {
      setProblem(failureText(error));
    }
  };

  const chosen = list?.items.find((item) => item.id === chosenId) ?? null;
  const anyRunning = list?.items.some((item) => item.state === 'running') ?? false;

  return (
    <main className="page runsheet" data-testid="run-sheet-page">
      <div className="runsheet__head">
        <h2 className="runsheet__title">{t('name.runSheet.title')}</h2>
        <button className="button button--primary runsheet__add" data-testid="run-sheet-add" onClick={() => setEditing('new')}>
          {t('do.runSheet.add')}
        </button>
      </div>
      <p className="runsheet__note">{t('say.runSheet.localOnly')}</p>
      {anyRunning && (
        <p className="runsheet__note" data-testid="run-sheet-closing-note">
          {t('say.runSheet.closingEnds')}
        </p>
      )}
      {list && list.leftRunning.length > 0 && (
        <div className="runsheet__warn" role="status" data-testid="run-sheet-left-running">
          <span>{t('say.runSheet.leftRunning', { names: list.leftRunning.join('、') })}</span>
          <button className="button" onClick={() => void attempt(async () => {
            await client.dismissLeftRunning(project.id);
            setList((before) => (before ? { ...before, leftRunning: [] } : before));
          })}>
            {t('do.runSheet.understood')}
          </button>
        </div>
      )}
      {problem && (
        <p className="form__error" role="alert" data-testid="run-sheet-problem">
          {problem}
        </p>
      )}

      <Schedules client={client} data={data} project={project} members={members} commands={list?.items ?? []} />
      <div className="runsheet__body" ref={panelCol.ref} style={panelCol.style} data-panelcol="" data-stacked={panelCol.stacked}>
        {panelCol.splitter}
        <section className="runsheet__list" aria-label={t('name.runSheet.list')}>
          {list && list.items.length === 0 && <p className="runsheet__note">{t('say.runSheet.empty')}</p>}
          <ul>
            {list?.items.map((command) => (
              <li key={command.id} className="runsheet__item" data-testid="run-sheet-item" data-name={command.name} data-state={command.state} data-chosen={command.id === chosenId}>
                <button className="runsheet__pick" onClick={() => setChosenId(command.id)}>
                  <span className="runsheet__name">
                    {command.name}
                    {command.isBuild && (
                      <span className="runsheet__build" data-testid="run-sheet-is-build">
                        {t('name.runSheet.build')}
                      </span>
                    )}
                  </span>
                  <span className="runsheet__state" data-testid="run-sheet-state" data-state={command.state}>
                    {stateText(command)}
                  </span>
                  {lastEndText(command) && <span className="runsheet__last">{lastEndText(command)}</span>}
                  <code className="runsheet__command">{command.folder ? `${command.folder}> ${command.command}` : command.command}</code>
                </button>
                <div className="runsheet__actions">
                  {command.state === 'running' ? (
                    <button className="button button--small" data-testid="run-sheet-stop" onClick={() => void attempt(() => client.stopRunSheetEntry(command.id))}>
                      {t('do.runSheet.stop')}
                    </button>
                  ) : (
                    <button
                      className="button button--small"
                      data-testid="run-sheet-run"
                      onClick={() => {
                        setChosenId(command.id);
                        void attempt(() => client.runRunSheetEntry(command.id));
                      }}
                    >
                      {t('do.runSheet.run')}
                    </button>
                  )}
                  <button className="button button--small" data-testid="run-sheet-edit" disabled={command.state === 'running'} title={command.state === 'running' ? t('say.runSheet.stopFirst') : undefined} onClick={() => setEditing(command)}>
                    {t('do.edit')}
                  </button>
                  <button
                    className="button button--small button--danger runsheet__remove"
                    data-testid="run-sheet-remove"
                    disabled={command.state === 'running'}
                    title={command.state === 'running' ? t('say.runSheet.stopFirst') : undefined}
                    onClick={() => askFirst(t('ask.runSheet.remove', { name: command.name }), { yes: t('do.runSheet.remove'), danger: true }, () => attempt(() => client.removeRunSheetEntry(command.id)))}
                  >
                    {t('do.runSheet.remove')}
                  </button>
                </div>
              </li>
            ))}
          </ul>
        </section>

        <section className="runsheet__view" aria-label={t('name.runSheet.output')}>
          {chosen ? (
            <>
              <div className="runsheet__viewHead">
                <strong>{chosen.name}</strong>
                <span className="runsheet__state" data-testid="run-sheet-chosen-state" data-state={chosen.state}>
                  {stateText(chosen)}
                </span>
                <button className="button runsheet__hand" data-testid="run-sheet-hand-over" onClick={() => setHanding(true)}>
                  {t('do.runSheet.handOver')}
                </button>
              </div>
              <RunSheetTerminal key={chosen.id} client={client} commandId={chosen.id} selection={selection} />
            </>
          ) : (
            <p className="runsheet__note runsheet__note--pick" data-testid="run-sheet-pick">{t('say.runSheet.pick')}</p>
          )}
        </section>
      </div>

      {editing && (
        <CommandDialog
          before={editing === 'new' ? null : editing}
          onClose={() => setEditing(null)}
          onSave={async (fields) => {
            const saved = editing === 'new' ? await client.createRunSheetEntry(project.id, fields) : await client.updateRunSheetEntry(editing.id, fields);
            setChosenId(saved.id);
            setEditing(null);
          }}
        />
      )}
      {handing && chosen && (
        <HandOverDialog client={client} command={chosen} members={members} selected={selection.current()} onClose={() => setHanding(false)} />
      )}
    </main>
  );
}

function CommandDialog({ before, onClose, onSave }: { before: RunSheetEntry | null; onClose(): void; onSave(fields: Fields): Promise<void> }) {
  const [fields, setFields] = useState<Fields>({ name: before?.name ?? '', command: before?.command ?? '', folder: before?.folder ?? '', isBuild: before?.isBuild ?? false });
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const set = (key: 'name' | 'command' | 'folder') => (event: { target: { value: string } }) => setFields((now) => ({ ...now, [key]: event.target.value }));
  return (
    <Dialog title={before ? t('name.runSheet.edit') : t('name.runSheet.new')} onClose={onClose} testId="run-sheet-dialog">
      <form
        className="form"
        onSubmit={(event) => {
          event.preventDefault();
          setSaving(true);
          setError(null);
          onSave(fields).catch((problem) => {
            setError(failureText(problem));
            setSaving(false);
          });
        }}
      >
        <label className="form__field">
          <span>{t('name.runSheet.name')}</span>
          <input className="input" data-testid="run-sheet-name" value={fields.name} maxLength={60} required onChange={set('name')} />
        </label>
        <label className="form__field">
          <span>{t('name.runSheet.command')}</span>
          <input className="input runsheet__mono" data-testid="run-sheet-command" value={fields.command} maxLength={2000} required placeholder="npm run dev" onChange={set('command')} />
        </label>
        <label className="form__field">
          <span>{t('name.runSheet.folder')}</span>
          <input className="input runsheet__mono" data-testid="run-sheet-folder" value={fields.folder} maxLength={500} placeholder={t('say.runSheet.folderHint')} onChange={set('folder')} />
        </label>
        <label className="runsheet__check">
          <input type="checkbox" data-testid="run-sheet-build" checked={fields.isBuild} onChange={(event) => setFields((now) => ({ ...now, isBuild: event.target.checked }))} />
          <span>
            {t('name.runSheet.isBuild')} <span className="form__hint">{t('say.runSheet.isBuild')}</span>
          </span>
        </label>
        <p className="form__hint">{t('say.runSheet.runsWhenPressed')}</p>
        {error && (
          <p className="form__error" role="alert">
            {error}
          </p>
        )}
        <div className="form__actions">
          <button className="button button--primary" type="submit" disabled={saving} data-testid="run-sheet-save">
            {t('do.save')}
          </button>
          <button className="button" type="button" onClick={onClose}>
            {t('do.cancel')}
          </button>
        </div>
      </form>
    </Dialog>
  );
}

/** Hand part of the output to a member: what is sent is shown first, with any line that looks like a secret. */
function HandOverDialog({ client, command, members, selected, onClose }: { client: ApiClient; command: RunSheetEntry; members: Member[]; selected: string; onClose(): void }) {
  const running = members.filter((member) => member.now.running);
  const [memberId, setMemberId] = useState(running[0]?.id ?? '');
  const [source, setSource] = useState<'selection' | 'last'>(selected.trim() !== '' ? 'selection' : 'last');
  const [lines, setLines] = useState(50);
  const [preview, setPreview] = useState<RunSheetHandOverPreview | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [sending, setSending] = useState(false);
  const [done, setDone] = useState<'sent' | 'after-turn' | 'in-box' | null>(null);
  const body = source === 'selection' ? { text: selected } : { lines };

  useEffect(() => {
    let current = true;
    setPreview(null);
    setError(null);
    client
      .previewRunSheetHandOver(command.id, body)
      .then((next) => current && setPreview(next))
      .catch((problem) => current && setError(failureText(problem)));
    return () => {
      current = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [client, command.id, source, lines, selected]);

  const send = async () => {
    setSending(true);
    setError(null);
    try {
      const result = await client.handOverRunSheetEntry(command.id, { ...body, memberId, acknowledgeSecrets: (preview?.secrets.length ?? 0) > 0 });
      setDone(result.delivery);
    } catch (problem) {
      setError(failureText(problem));
    }
    setSending(false);
  };

  return (
    <Dialog title={t('name.runSheet.handOver', { name: command.name })} onClose={onClose} testId="run-sheet-hand-over-dialog" wide>
      <div className="form">
        <label className="form__field">
          <span>{t('name.runSheet.toMember')}</span>
          <select className="input" data-testid="run-sheet-hand-member" value={memberId} onChange={(event) => setMemberId(event.target.value)}>
            {running.map((member) => (
              <option key={member.id} value={member.id}>
                {member.name}
              </option>
            ))}
          </select>
        </label>
        {running.length === 0 && <p className="form__hint">{t('say.runSheet.noMemberRunning')}</p>}
        <fieldset className="form__group">
          <label>
            <input type="radio" name="run-sheet-source" checked={source === 'selection'} disabled={selected.trim() === ''} onChange={() => setSource('selection')} /> {t('name.runSheet.selection')}
          </label>
          <label>
            <input type="radio" name="run-sheet-source" data-testid="run-sheet-source-last" checked={source === 'last'} onChange={() => setSource('last')} /> {t('name.runSheet.lastLines')}{' '}
            <input className="input runsheet__lines" type="number" min={1} max={200} value={lines} data-testid="run-sheet-hand-lines" onChange={(event) => setLines(Math.max(1, Math.min(200, Number(event.target.value) || 1)))} />
          </label>
        </fieldset>
        <p className="form__hint">{t('say.runSheet.handOverLimit')}</p>
        {preview && (
          <>
            {preview.leftOut > 0 && <p className="form__hint">{t('say.runSheet.leftOut', { count: preview.leftOut })}</p>}
            {preview.secrets.length > 0 && (
              <p className="runsheet__warn" role="alert" data-testid="run-sheet-secret-warning">
                {t('say.runSheet.secretLines', { lines: preview.secrets.map((found) => found.line).join(', ') })}
              </p>
            )}
            <pre className="runsheet__preview" data-testid="run-sheet-hand-preview">
              {preview.message}
            </pre>
          </>
        )}
        {done && (
          <p className="form__hint" role="status" data-testid="run-sheet-hand-done">
            {done === 'sent' ? t('say.runSheet.handedNow') : done === 'after-turn' ? t('say.runSheet.handedAfterTurn') : t('say.runSheet.handedInBox')}
          </p>
        )}
        {error && (
          <p className="form__error" role="alert">
            {error}
          </p>
        )}
        <div className="form__actions">
          {!done && (
            <button className="button button--primary" data-testid="run-sheet-hand-send" disabled={!preview || !memberId || sending} onClick={() => void send()}>
              {preview && preview.secrets.length > 0 ? t('do.runSheet.sendAnyway') : t('do.runSheet.send')}
            </button>
          )}
          <button className="button" onClick={onClose}>
            {done ? t('do.close') : t('do.cancel')}
          </button>
        </div>
      </div>
    </Dialog>
  );
}
