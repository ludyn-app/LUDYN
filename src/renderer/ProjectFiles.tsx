import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import type { CliId, Member } from '../shared/api-types.ts';
import type { ApiClient } from './api.ts';
import type { LiveData } from './data.ts';
import { t, type MessageKey } from './i18n.ts';
import { CLI_NAME, failureText } from './ui.tsx';
import { recall, remember } from './memory.ts';

// LUDYN's files in a project, only with the user's consent. The card asks once per project and CLI, the first time a
// member of that CLI is shown; project settings can remove the files.

export interface ProjectFilesState {
  cli: CliId;
  answer: 'yes' | 'no' | null;
  git: boolean;
  files: ProjectFile[];
  /** Agreed to before, to other contents than these: asked again, with what changed. */
  asksAgain: boolean;
  needsReview: boolean;
}

export interface ProjectFile {
  path: string;
  content: string;
  /** The content with its encoded programs readable. */
  program: string;
  purpose: string;
  state: 'absent' | 'new' | 'ours' | 'outdated' | 'changed' | 'not-ours';
  changes?: Array<{ op: 'same' | 'add' | 'del'; line: string }>;
}

/** The worksheet's least height. */
const SHEET_MIN = 200;

/** CLIs that may get files in a project. */
export const CLIS_WITH_FILES: readonly CliId[] = ['codex', 'antigravity'];

/** A sentence that differs for agy: its files make other things possible than Codex's. */
const forCli = (key: 'name.files.title' | 'say.files.why' | 'say.files.without' | 'say.files.outdated', cli: CliId): MessageKey => (cli === 'antigravity' ? (`${key}.agy` as MessageKey) : key);

/** What would change in one file: gone lines, new lines, and a few around them. */
function FileChanges({ file }: { file: ProjectFile }) {
  if (!file.changes) return null;
  return (
    <div className="consent__content consent__changes" data-testid="project-files-changes" tabIndex={0} role="group" aria-label={t('say.files.changes', { path: file.path })}>
      {file.changes.map((line, index) => (
        <div key={index} data-op={line.op}>
          {line.op === 'same' ? line.line || ' ' : line.op === 'add' ? <ins>{line.line || ' '}</ins> : <del>{line.line || ' '}</del>}
        </div>
      ))}
    </div>
  );
}

/** Everything in the file: first readable, then the very text that is written. */
function FileContent({ file }: { file: ProjectFile }) {
  return (
    <details>
      <summary>{t('do.files.showContent')}</summary>
      {file.program !== file.content && <pre className="consent__content" data-testid="project-files-program">{file.program}</pre>}
      {file.program !== file.content && <p>{t('say.files.asWritten')}</p>}
      <pre className="consent__content">{file.content}</pre>
    </details>
  );
}

export function useProjectFiles(client: ApiClient, data: LiveData, projectId: string, cli: CliId): [ProjectFilesState | null, () => void] {
  const [state, setState] = useState<ProjectFilesState | null>(null);
  const load = () =>
    void client
      .projectFiles(projectId, cli)
      .then(setState)
      .catch(() => undefined);
  useEffect(() => {
    if (!CLIS_WITH_FILES.includes(cli)) return;
    load();
    return data.onEvent((event) => {
      if (event.topic === 'project-files.changed' && event.id === projectId) load();
    });
  }, [client, data.onEvent, data.connection, projectId, cli]);
  return [state, load];
}

/** The card on a member's pane: every file and its whole content, what it does, exclude, how to remove. */
export function ProjectFilesCard({ client, data, member }: { client: ApiClient; data: LiveData; member: Member }) {
  const [state] = useProjectFiles(client, data, member.projectId, member.cli);
  const [answered, setAnswered] = useState<'yes' | 'no' | null>(null);
  const [error, setError] = useState<string | null>(null);
  // Folded to a 44 px bar or open. Each project remembers only folded or open, once the user pressed one; never as an
  // answer: agreeing is always the user's own press on the open card.
  const foldKey = `consentFold:${member.projectId}:${member.cli}`;
  const [chosen, setChosen] = useState<'fold' | 'open' | null>(() => {
    const kept = recall(foldKey);
    return kept === 'fold' || kept === 'open' ? kept : null;
  });
  // Until the user chooses, it starts folded when the open card would leave the worksheet under 200 px.
  const [autoFold, setAutoFold] = useState(false);
  const card = useRef<HTMLDivElement | null>(null);
  const toggled = useRef<'fold' | 'open' | null>(null);
  // Codex works without its file, so nothing is asked unless the user opens this: one line says what the file would add.
  const quiet = member.cli === 'codex' && state?.answer === null;
  const folded = chosen ? chosen === 'fold' : quiet || autoFold;
  useLayoutEffect(() => {
    if (chosen || !card.current || folded) return;
    const work = card.current.closest('.pane__work');
    if (!work) return;
    const drawer = work.querySelector<HTMLElement>('[data-testid="terminal-drawer"]');
    const room = work.clientHeight - (drawer?.getBoundingClientRect().height ?? 0);
    if (card.current.getBoundingClientRect().height + SHEET_MIN > room) setAutoFold(true);
  });
  // After 展開 or 收起 the keyboard goes to the other one of the pair.
  useEffect(() => {
    if (!toggled.current || !card.current) return;
    card.current.querySelector<HTMLElement>(toggled.current === 'fold' ? '[data-testid="project-files-unfold"]' : '[data-testid="project-files-fold"]')?.focus();
    toggled.current = null;
  });
  const choose = (value: 'fold' | 'open') => {
    remember(foldKey, value);
    toggled.current = value;
    setChosen(value);
  };
  if (!state || state.files.length === 0) return null;
  if (answered === 'yes' || (state.answer === 'yes' && answered !== null)) {
    return (
      <div className="consent" data-testid="project-files-done" role="status">
        <p>{t('say.files.done', { cli: CLI_NAME[member.cli] })}</p>
        {state.needsReview && <p data-testid="project-files-review">{t('say.files.review')}</p>}
        <button className="button button--quiet" onClick={() => setAnswered('no')}>
          {t('do.dismiss')}
        </button>
      </div>
    );
  }
  const again = state.asksAgain;
  if (state.answer !== null && !again) return null;
  // Asked again: only what is new or would change; "not now" then keeps what is there.
  const files = again ? state.files.filter((file) => file.state === 'outdated' || file.state === 'new') : state.files;
  const no = again ? 'keep' : 'no';
  const title = t(again ? 'name.files.titleAgain' : forCli('name.files.title', member.cli));
  const answer = async (value: 'yes' | 'no' | 'keep') => {
    setError(null);
    try {
      await client.answerProjectFiles(member.projectId, member.cli, value);
      setAnswered(value === 'yes' ? 'yes' : 'no');
    } catch (failure) {
      setError(failureText(failure));
    }
  };
  if (folded) {
    return (
      <div className="consent consent--folded" ref={card} data-testid="project-files-card" data-folded="true" role="group" aria-label={title}>
        {quiet ? <span data-testid="project-files-quiet">{t('say.files.codexQuiet')}</span> : <strong>{title}</strong>}
        <span className="consent__names">
          {files.map((file) => (
            <code key={file.path}>{file.path}</code>
          ))}
        </span>
        {/* No 同意 here: agreeing needs the open card, with what goes in, why and how to remove it. */}
        <button className="button" data-testid="project-files-unfold" onClick={() => choose('open')}>
          {t('do.files.unfold')}
        </button>
        <button className="button" data-testid="project-files-no" onClick={() => void answer(no)}>
          {t(again ? 'do.files.keep' : 'do.files.no')}
        </button>
        {error &&<p className="form__error" role="alert">{error}</p>}
      </div>
    );
  }
  return (
    <div className="consent" ref={card} data-testid="project-files-card" data-folded="false" data-again={again || undefined} role="group" aria-label={title}>
      <strong>{title}</strong>
      <p>{again ? t('say.files.whyAgain') : t(forCli('say.files.why', member.cli), { cli: CLI_NAME[member.cli] })}</p>
      <ul>
        {files.map((file) => (
          <li key={file.path} data-testid="project-files-file" data-state={file.state}>
            <code>{file.path}</code>：{t(`say.files.purpose.${file.purpose}` as MessageKey)}
            {file.state === 'not-ours' && <p className="form__error">{t('say.files.notOurs', { path: file.path })}</p>}
            {file.state === 'new' && <p>{t('say.files.isNew')}</p>}
            {file.changes && <p>{t('say.files.changes', { path: file.path })}</p>}
            <FileChanges file={file} />
            <FileContent file={file} />
          </li>
        ))}
      </ul>
      <p>{t(again ? 'say.files.keepMeans' : forCli('say.files.without', member.cli))}</p>
      <p>{state.git ? t('say.files.exclude') : t('say.files.noGit')}</p>
      <p>{t('say.files.remove')}</p>
      {state.needsReview && <p>{t('say.files.reviewAhead')}</p>}
      <div className="consent__buttons">
        {/* Plain: send (or a clearance slip's 准這次) is the page's one vermilion. */}
        <button className="button" data-testid="project-files-yes" onClick={() => void answer('yes')}>
          {t(again ? 'do.files.update' : 'do.files.yes')}
        </button>
        <button className="button" data-testid="project-files-no" onClick={() => void answer(no)}>
          {t(again ? 'do.files.keep' : 'do.files.no')}
        </button>
        <button className="button button--quiet" data-testid="project-files-fold" onClick={() => choose('fold')}>
          {t('do.design.fold')}
        </button>
      </div>
      {error && <p className="form__error" role="alert">{error}</p>}
    </div>
  );
}

/** Project settings: what LUDYN put in this project, and removing it. */
export function ProjectFilesSettings({ client, data, projectId }: { client: ApiClient; data: LiveData; projectId: string }) {
  return (
    <section className="setting" data-testid="project-files-settings">
      <h3>{t('name.files.settings')}</h3>
      {CLIS_WITH_FILES.map((cli) => (
        <ProjectFilesRow key={cli} client={client} data={data} projectId={projectId} cli={cli} />
      ))}
    </section>
  );
}

function ProjectFilesRow({ client, data, projectId, cli }: { client: ApiClient; data: LiveData; projectId: string; cli: CliId }) {
  const [state] = useProjectFiles(client, data, projectId, cli);
  const [result, setResult] = useState<{ removed: string[]; left: string[] } | null>(null);
  if (!state) return null;
  const placed = state.files.filter((file) => file.state === 'ours' || file.state === 'outdated' || file.state === 'changed');
  const outdated = state.files.filter((file) => file.state === 'outdated' || file.state === 'new');
  return (
    <div data-testid="project-files-row" data-cli={cli}>
      <p>
        {CLI_NAME[cli]}：{state.answer === 'yes' ? t('say.files.stateYes') : state.answer === 'no' ? t('say.files.stateNo') : t('say.files.stateAsk')}
      </p>
      {/* What LUDYN would write now differs from what it put here: replaced only when the user presses this. */}
      {outdated.map((file) => (
        <div key={file.path} data-testid="project-files-outdated">
          <p>{file.state === 'new' ? `${file.path}：${t('say.files.isNew')}` : t(forCli('say.files.outdated', cli), { path: file.path })}</p>
          <p>{t(`say.files.purpose.${file.purpose}` as MessageKey)}</p>
          <FileChanges file={file} />
          <FileContent file={file} />
        </div>
      ))}
      {placed.length + outdated.length > 0 && (
        <div className="consent__buttons">
          {outdated.length > 0 && (
            <button className="button" data-testid="project-files-update" onClick={() => void client.answerProjectFiles(projectId, cli, 'yes').catch(() => undefined)}>
              {t('do.files.update')}
            </button>
          )}
          <button className="button" data-testid="project-files-remove" onClick={() => void client.removeProjectFiles(projectId, cli).then(setResult)}>
            {t('do.files.remove')}
          </button>
        </div>
      )}
      {result && (
        <p data-testid="project-files-removed">
          {t('say.files.removed', { removed: result.removed.join('、') || '—' })}
          {result.left.length > 0 && ` ${t('say.files.left', { left: result.left.join('、') })}`}
        </p>
      )}
    </div>
  );
}
