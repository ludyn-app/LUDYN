import { useEffect, useRef, useState } from 'react';
import type { GitDiff, GitFile, GitOutcome, GitStatus, Member, Project, Quest, Role } from '../shared/api-types.ts';
import { BranchTreeView } from './BranchTree.tsx';
import { CommitMessageHelper } from './CommitMessageHelper.tsx';
import { GitGroups } from './GitGroups.tsx';
import { GitOrigin } from './GitOrigin.tsx';
import { OwnBranches } from './OwnBranches.tsx';
import type { ApiClient } from './api.ts';
import { t } from './i18n.ts';
import { failureText } from './ui.tsx';
import { usePanelColumn } from './PanelColumn.tsx';
import './panels-pages.css';

// The user's own version control (#29). Every button is one step of the user's own git; what git writes is shown as it
// wrote it. Nothing here can lose work.

const POLL_MS = 1000;

interface Props {
  client: ApiClient;
  project: Project;
  /** The project's members, for "ask a member to write it" (#30). */
  members: Member[];
  /** git.memberTrailer: "commit this group" names the member (priority 2-2). */
  trailerOn: boolean;
  /** For a line's origin (自研點子 2.6): the quests to open or set. */
  quests: Quest[];
  roles: Role[];
  onOpenQuest(questId: string): void;
  /** A quest's decisions on the decision wall. */
  onOpenDecisions(questId: string): void;
}

type Ready = Extract<GitStatus, { repository: true }>;
type Step = 'merge' | 'stage' | 'unstage' | 'commit' | 'push' | 'pull' | 'fetch' | 'branch';

/** Which list a file belongs to: staged, or the working tree (changed, new or in conflict). */
const isStaged = (file: GitFile) => file.staged !== null && !file.conflicted;
const isUnstaged = (file: GitFile) => file.unstaged !== null || file.untracked || file.conflicted;

export function GitPage({ client, project, members, trailerOn, quests, roles, onOpenQuest, onOpenDecisions }: Props) {
  // A resizable side column (resizable panels, batch 2).
  const panelCol = usePanelColumn({ page: 'git', panel: 'git.list', side: 'left', name: t('name.panel.gitList'), fillMin: 360, gap: 16 });
  const [status, setStatus] = useState<GitStatus | null>(null);
  const [readError, setReadError] = useState<string | null>(null);
  const [chosen, setChosen] = useState<{ path: string; staged: boolean } | null>(null);
  const [diff, setDiff] = useState<GitDiff | null>(null);
  const [message, setMessage] = useState('');
  const [busy, setBusy] = useState<Step | null>(null);
  const [last, setLast] = useState<{ step: Step; result: GitOutcome } | null>(null);
  // What came of a step is under everything else: it is brought into sight.
  const output = useRef<HTMLElement>(null);
  useEffect(() => {
    if (last) output.current?.scrollIntoView({ block: 'nearest' });
  }, [last]);
  const [branches, setBranches] = useState<string[]>([]);
  const [newBranch, setNewBranch] = useState('');
  // The changes (as before) or the branch tree (priority 2-1).
  // ... or a line's origin (自研點子 2.6), opened on a file from the Changes tab.
  const [view, setView] = useState<'changes' | 'tree' | 'origin'>('changes');
  const [originOpen, setOriginOpen] = useState<{ path: string; at: number } | null>(null);

  // Every second while the page is open, and never two at once: the next read starts after the last one answered. Only
  // while the page is open and the window can be seen: closed, the page is gone and so is its timer; minimised or
  // hidden, nothing new is scheduled, and coming back reads at once.
  const alive = useRef(true);
  useEffect(() => {
    alive.current = true;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let reading = false;
    // Minimised or hidden, as main says (a page's own visibility is not told reliably), or as the page itself says.
    let windowShown = true;
    const canBeSeen = () => windowShown && document.visibilityState === 'visible';
    const read = async () => {
      if (reading) return;
      reading = true;
      try {
        const next = await client.gitStatus(project.id);
        if (!alive.current) return;
        setStatus(next);
        setReadError(null);
      } catch (error) {
        if (alive.current) setReadError(failureText(error));
      } finally {
        reading = false;
      }
      if (alive.current && canBeSeen()) timer = setTimeout(() => void read(), POLL_MS);
    };
    const onVisibility = () => {
      clearTimeout(timer);
      if (canBeSeen()) void read();
    };
    document.addEventListener('visibilitychange', onVisibility);
    const stopListening = window.ludynShell?.onWindowShown?.((shown) => {
      windowShown = shown;
      onVisibility();
    });
    void read();
    return () => {
      alive.current = false;
      clearTimeout(timer);
      document.removeEventListener('visibilitychange', onVisibility);
      stopListening?.();
    };
  }, [client, project.id]);

  // What the last step said belongs to the page it was pressed on; on another it would read as that page's.
  useEffect(() => setLast(null), [view]);

  const ready: Ready | null =status && status.repository ? status : null;
  const branchKey = ready ? `${ready.branch}|${ready.files.length}` : '';
  useEffect(() => {
    if (!ready) return;
    void client.gitBranches(project.id).then((list) => setBranches(list.branches)).catch(() => undefined);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [client, project.id, branchKey]);

  // The chosen file's diff, read again when the file list changes.
  const diffKey = ready ? JSON.stringify(ready.files) : '';
  useEffect(() => {
    if (!chosen) return setDiff(null);
    let current = true;
    client
      .gitDiff(project.id, chosen.path, chosen.staged)
      .then((next) => current && setDiff(next))
      .catch(() => current && setDiff(null));
    return () => {
      current = false;
    };
  }, [client, project.id, chosen, diffKey]);

  const run = async (step: Exclude<Step, 'merge'>, body: Record<string, unknown> = {}, then?: (result: GitOutcome) => void) => {
    setBusy(step);
    try {
      const result = await client.gitStep(project.id, step, body);
      setLast({ step, result });
      then?.(result);
      setStatus(await client.gitStatus(project.id));
    } catch (error) {
      setLast({ step, result: { ok: false, output: failureText(error) } });
    }
    setBusy(null);
  };

  if (!status) {
    return (
      <main className="page git" data-testid="git-page">
        <p className="git__note">{readError ?? t('state.git.reading')}</p>
      </main>
    );
  }
  if (!ready) {
    return (
      <main className="page git" data-testid="git-page" data-state="not-a-repository">
        <h2 className="git__title">{t('name.git.title')}</h2>
        <p className="git__note" data-testid="git-not-a-repository">
          {t('say.git.notRepository')}
        </p>
      </main>
    );
  }

  const staged = ready.files.filter(isStaged);
  const unstaged = ready.files.filter(isUnstaged);
  const hasRemote = ready.remotes.length > 0;
  const canPush = hasRemote && !ready.detached && ready.branch !== null && !ready.merging && busy === null;
  const canPull = hasRemote && ready.upstream !== null && !ready.detached && !ready.merging && busy === null;

  return (
    <main className="page git" data-testid="git-page" data-state="ready">
      <header className="git__head">
        <h2 className="git__title">{t('name.git.title')}</h2>
        <p className="git__branch" data-testid="git-branch">
          {ready.detached ? t('state.git.detached') : t('state.git.onBranch', { branch: ready.branch ?? '' })}
          {ready.upstream && (
            <span className="git__ab" data-testid="git-ahead-behind">
              {t('state.git.aheadBehind', { ahead: ready.ahead, behind: ready.behind })}
            </span>
          )}
        </p>
        <div className="git__actions">
          <button className="button" disabled={!hasRemote || busy !== null} data-testid="git-fetch" onClick={() => void run('fetch')}>
            {t('do.git.fetch')}
          </button>
          <button className="button" disabled={!canPull} data-testid="git-pull" onClick={() => void run('pull')}>
            {t('do.git.pull')}
          </button>
          <button className="button" disabled={!canPush} data-testid="git-push" onClick={() => void run('push')}>
            {ready.upstream || !ready.branch || ready.remotes.length === 0 ? t('do.git.push') : t('do.git.pushFirst', { remote: ready.remotes.includes('origin') ? 'origin' : (ready.remotes[0] ?? ''), branch: ready.branch })}
          </button>
        </div>
      </header>

      <div className="git__views" role="tablist" aria-label={t('name.git.title')}>
        <button role="tab" aria-selected={view === 'changes'} data-testid="git-view-changes" onClick={() => setView('changes')}>
          {t('name.git.view.changes')}
        </button>
        <button role="tab" aria-selected={view === 'tree'} data-testid="git-view-tree" onClick={() => setView('tree')}>
          {t('name.git.tree')}
        </button>
        <button role="tab" aria-selected={view === 'origin'} data-testid="git-view-origin" onClick={() => setView('origin')}>
          {t('name.git.view.origin')}
        </button>
      </div>

      {view === 'origin' && (
        <GitOrigin
          client={client}
          project={project}
          members={members}
          roles={roles}
          quests={quests}
          changed={ready.files.map((file) => file.path)}
          open={originOpen}
          onOpenQuest={onOpenQuest}
          onOpenDecisions={onOpenDecisions}
          onToChanges={() => setView('changes')}
          onToTree={() => setView('tree')}
        />
      )}

      {view === 'tree' && <BranchTreeView client={client} project={project} members={members} readKey={`${ready.branch}|${ready.ahead}|${ready.behind}|${ready.files.length}|${ready.merging}`} />}

      {view === 'changes' && <OwnBranches client={client} project={project} members={members} readKey={`${ready.branch}|${ready.files.length}|${ready.merging}`} onDone={(result) => setLast({ step: 'merge', result })} />}
      {view === 'changes' && !hasRemote && <p className="git__note" data-testid="git-no-remote">{t('say.git.noRemote')}</p>}
      {ready.detached && <p className="git__note" data-testid="git-detached">{t('say.git.detached')}</p>}
      {ready.merging && <p className="git__note git__note--warn" data-testid="git-merging">{t('say.git.merging')}</p>}
      {readError && <p className="form__error" role="alert">{readError}</p>}

      <div className="git__body" hidden={view !== 'changes'} ref={panelCol.ref} style={panelCol.style} data-panelcol="" data-stacked={panelCol.stacked}>
        {panelCol.splitter}
        <section className="git__changes" aria-label={t('name.git.changes')}>
          <FileList
            title={t('name.git.staged', { count: staged.length })}
            files={staged}
            side="staged"
            chosen={chosen}
            busy={busy !== null}
            onChoose={(file) => setChosen({ path: file.path, staged: true })}
            onMove={(file) => void run('unstage', { paths: [file.path] })}
            moveText={t('do.git.unstage')}
            testId="git-staged"
          />
          {/* The changes not staged yet, in groups by who changed them (priority 2-2). */}
          <GitGroups
            client={client}
            project={project}
            members={members}
            files={ready.files}
            trailerOn={trailerOn}
            busy={busy !== null}
            chosen={chosen}
            onChoose={(file) => setChosen({ path: file.path, staged: isStaged(file) && !isUnstaged(file) })}
            onStage={(paths, stage) => void run(stage ? 'stage' : 'unstage', { paths })}
            onDone={(result) => setLast({ step: 'commit', result })}
          />
          {unstaged.length > 1 && (
            <button className="button button--small" disabled={busy !== null} data-testid="git-stage-all" onClick={() => void run('stage', { paths: unstaged.map((file) => file.path) })}>
              {t('do.git.stageAll')}
            </button>
          )}

          <form
            className="form git__commit"
            onSubmit={(event) => {
              event.preventDefault();
              void run('commit', { message }, (result) => result.ok && setMessage(''));
            }}
          >
            <label className="form__field">
              <span>{t('name.git.message')}</span>
              <textarea className="input" rows={4} data-testid="git-message" value={message} onChange={(event) => setMessage(event.target.value)} />
            </label>
            <CommitMessageHelper client={client} project={project} members={members} stagedKey={staged.map((file) => file.path).join('|')} message={message} setMessage={setMessage} />
            <div className="form__actions">
              <button className="button button--primary" type="submit" disabled={busy !== null || staged.length === 0 || message.trim() === '' || ready.merging} data-testid="git-commit">
                {t('do.git.commit', { count: staged.length })}
              </button>
            </div>
          </form>

          <section className="git__branches" aria-label={t('name.git.branches')}>
            <h3 className="git__label">{t('name.git.branches')}</h3>
            <div className="git__row">
              <select
                className="input"
                data-testid="git-branch-choice"
                value={ready.branch ?? ''}
                disabled={busy !== null || ready.merging}
                onChange={(event) => event.target.value && void run('branch', { name: event.target.value, create: false })}
              >
                {ready.branch === null && <option value="">{t('state.git.detached')}</option>}
                {branches.map((name) => (
                  <option key={name} value={name}>
                    {name}
                  </option>
                ))}
              </select>
            </div>
            <form
              className="git__row"
              onSubmit={(event) => {
                event.preventDefault();
                void run('branch', { name: newBranch, create: true }, (result) => result.ok && setNewBranch(''));
              }}
            >
              <input className="input" data-testid="git-new-branch" placeholder={t('name.git.newBranch')} aria-label={t('name.git.newBranch')} maxLength={200} value={newBranch} onChange={(event) => setNewBranch(event.target.value)} />
              <button className="button" type="submit" disabled={busy !== null || newBranch.trim() === '' || ready.merging} data-testid="git-create-branch">
                {t('do.git.createBranch')}
              </button>
            </form>
          </section>
        </section>

        <section className="git__diff" aria-label={t('name.git.diff')} data-testid="git-diff">
          {!chosen && <p className="git__note">{t('say.git.chooseFile')}</p>}
          {chosen && (
            <div className="git__diffTools">
              <button className="button button--small" data-testid="git-origin-of-file" onClick={() => (setOriginOpen({ path: chosen.path, at: Date.now() }), setView('origin'))}>
                {t('do.git.originOfFile')}
              </button>
            </div>
          )}
          {chosen && diff && diff.path === chosen.path && <DiffView diff={diff} />}
        </section>
      </div>

      {last && (
        <section className="git__output" ref={output} data-testid="git-output" data-step={last.step} data-ok={last.result.ok} role="status">
          <h3 className="git__label">{last.result.ok ? t('state.git.stepDone') : t('state.git.stepFailed')}</h3>
          {last.result.output !== '' && <pre>{last.result.output}</pre>}
          {last.result.outputHeld && <p className="git__note">{t('say.git.outputHeld')}</p>}
          {!last.result.ok && (last.step === 'push' || last.step === 'pull' || last.step === 'fetch') && <p className="git__note">{t('say.git.networkHint')}</p>}
        </section>
      )}
    </main>
  );
}

interface FileListProps {
  title: string;
  files: GitFile[];
  side: 'staged' | 'unstaged';
  chosen: { path: string; staged: boolean } | null;
  busy: boolean;
  onChoose(file: GitFile): void;
  onMove(file: GitFile): void;
  moveText: string;
  testId: string;
}

function FileList({ title, files, side, chosen, busy, onChoose, onMove, moveText, testId }: FileListProps) {
  return (
    <section className="git__list" data-testid={testId}>
      <h3 className="git__label">{title}</h3>
      {files.length === 0 ? (
        <p className="git__note">{t('say.git.none')}</p>
      ) : (
        <ul>
          {files.map((file) => {
            const code = side === 'staged' ? file.staged : file.conflicted ? 'U' : file.untracked ? '?' : file.unstaged;
            const isChosen = chosen?.path === file.path && chosen.staged === (side === 'staged');
            return (
              <li key={`${side}:${file.path}`} className="git__file" data-chosen={isChosen} data-testid="git-file" data-path={file.path}>
                <button className="git__fileName" onClick={() => onChoose(file)} title={file.from ? `${file.from} → ${file.path}` : file.path}>
                  <span className="git__code" data-code={code}>
                    {code}
                  </span>
                  {file.path}
                </button>
                {!file.conflicted && (
                  <button className="button button--small" disabled={busy} data-testid={side === 'staged' ? 'git-unstage' : 'git-stage'} onClick={() => onMove(file)}>
                    {moveText}
                  </button>
                )}
              </li>
            );
          })}
        </ul>
      )}
    </section>
  );
}

function DiffView({ diff }: { diff: GitDiff }) {
  if (diff.binary) return <p className="git__note" data-testid="git-diff-binary">{t('say.git.binary')}</p>;
  if (diff.tooLarge) return <p className="git__note" data-testid="git-diff-too-large">{t('say.git.tooLarge', { size: sizeText(diff.size) })}</p>;
  return (
    <pre className="git__diffText" data-testid="git-diff-text">
      {diff.text.split('\n').map((line, index) => (
        <span key={index} className="git__line" data-kind={line.startsWith('+') && !line.startsWith('+++') ? 'add' : line.startsWith('-') && !line.startsWith('---') ? 'remove' : line.startsWith('@@') ? 'hunk' : 'same'}>
          {line}
          {'\n'}
        </span>
      ))}
    </pre>
  );
}

const sizeText = (bytes: number) => (bytes >= 1024 * 1024 ? `${(bytes / 1024 / 1024).toFixed(1)} MB` : `${Math.ceil(bytes / 1024)} KB`);
