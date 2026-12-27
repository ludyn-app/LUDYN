import { useEffect, useMemo, useRef, useState, type FormEvent } from 'react';
import type { ArchivedProject, Project } from '../shared/api-types.ts';
import type { ApiClient } from './api.ts';
import { t } from './i18n.ts';
import { Dialog, Face, failureText, formatDateTime, shownSituation } from './ui.tsx';
import type { LiveData } from './data.ts';
import { MemberStamp } from './Lineup.tsx';
import { MoreMenu } from './MoreMenu.tsx';

interface Props {
  client: ApiClient;
  projects: Project[];
  onOpen(project: Project): void;
  onNotice(notice: { kind: 'info' | 'error'; text: string } | null): void;
  /** Members and roles, for the lobby's row of characters. */
  data: LiveData;
  /** 開新專案 was chosen in the top bar's menu: ask for the folder at once. */
  addAt?: number;
  onAddSeen?(): void;
}

/** Most recently opened first; projects never opened come after, newest first. */
function byLastOpened(a: Project, b: Project): number {
  if (a.lastOpenedAt && b.lastOpenedAt) return b.lastOpenedAt.localeCompare(a.lastOpenedAt);
  if (a.lastOpenedAt) return -1;
  if (b.lastOpenedAt) return 1;
  return b.createdAt.localeCompare(a.createdAt);
}

/** The list shown when no project is in front. */
export function ProjectList({ client, data, projects, onOpen, onNotice, addAt = 0, onAddSeen }: Props) {
  const asking = (project: Project) => (data.members[project.id] ?? []).filter((member) => shownSituation(member) === 'asking').length;
  const [search, setSearch] = useState('');
  const [adding, setAdding] = useState(false);
  const [renamingId, setRenamingId] = useState<string | null>(null);
  const [draftName, setDraftName] = useState('');

  const shown = useMemo(() => {
    const needle = search.trim().toLowerCase();
    return projects
      .filter(
        (project) =>
          needle === '' || project.name.toLowerCase().includes(needle) || project.folderPath.toLowerCase().includes(needle),
      )
      .sort(byLastOpened);
  }, [projects, search]);

  const attempt = async (action: () => Promise<unknown>) => {
    try {
      await action();
    } catch (error) {
      onNotice({ kind: 'error', text: failureText(error) });
    }
  };

  const addProject = async () => {
    if (adding) return;
    const folderPath = await window.ludynShell.askForFolder();
    if (folderPath === null) return;
    setAdding(true);
    await attempt(async () => {
      const known = new Set(projects.map((project) => project.id));
      const { archived, ...project } = await client.createProject(folderPath);
      // A folder that already is a project is simply opened.
      if (known.has(project.id)) onNotice({ kind: 'info', text: t('say.project.alreadyThere', { name: project.name }) });
      // A folder that was a project before: ask first whether to bring back what it learned.
      if (archived) setRestoring({ project, archived });
      else onOpen(project);
    });
    setAdding(false);
  };
  const asked = useRef(0);
  useEffect(() => {
    if (addAt === 0 || asked.current === addAt) return;
    asked.current = addAt;
    onAddSeen?.();
    void addProject();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [addAt]);

  const submitRename = (event: FormEvent, project: Project) => {
    event.preventDefault();
    void attempt(async () => {
      await client.updateProject(project.id, { name: draftName });
      setRenamingId(null);
    });
  };

  // Removing a project asks first, in a dialog that also says how many stamps go with it and offers to export
  // them.
  const [removing, setRemoving] = useState<Project | null>(null);
  const [restoring, setRestoring] = useState<{ project: Project; archived: ArchivedProject } | null>(null);
  const removeNow = (project: Project, deleteKnowledge: boolean) => {
    setRemoving(null);
    void attempt(async () => {
      const answer = await client.removeProject(project.id, deleteKnowledge);
      const said = [...(answer?.archived ? [t('say.project.archived', { name: project.name, lessons: answer.archived.lessons })] : []), ...(answer?.setAside ? [t('say.project.setAside', { path: answer.setAside })] : [])];
      if (said.length > 0) onNotice({ kind: 'info', text: said.join(' ') });
    });
  };
  const answerRestore = (bringBack: boolean) => {
    const asked = restoring;
    if (!asked) return;
    setRestoring(null);
    void attempt(async () => {
      if (bringBack) {
        const { restored } = await client.restoreArchive(asked.project.id, asked.archived.id);
        onNotice({ kind: 'info', text: t('say.project.restored', { lessons: restored.lessons, pages: restored.wikiPages, maps: restored.maps }) });
      }
      onOpen(asked.project);
    });
  };
  const remove = (project: Project) => setRemoving(project);

  const relocate = async (project: Project) => {
    const folderPath = await window.ludynShell.askForFolder();
    if (folderPath !== null) await attempt(() => client.updateProject(project.id, { folderPath }));
  };

  return (
    <main className="page page--lobby" data-testid="project-list-page">
      <div className="toolbar">
        <h2 className="toolbar__title">{t('name.project.plural')}</h2>
        {/* Beside the cut-out title, not in it: the title's outline and shadow made these small words unreadable. */}
        <span className="toolbar__count" data-testid="project-count">
          {t('say.project.count', { count: projects.length })}
        </span>
        <input
          className="input toolbar__search"
          type="search"
          data-testid="project-search"
          placeholder={t('say.project.search')}
          aria-label={t('say.project.search')}
          value={search}
          onChange={(event) => setSearch(event.target.value)}
        />
        <button className="button button--primary" data-testid="add-project" disabled={adding} onClick={() => void addProject()}>
          {adding ? t('say.project.adding') : t('do.project.add')}
        </button>
      </div>

      <LobbyCrew client={client} data={data} projects={projects} onOpen={onOpen} />

      {projects.length === 0 ? (
        <div className="empty" data-testid="empty">
          <p className="empty__title">{t('name.project.none')}</p>
          <p>{t('say.project.none')}</p>
        </div>
      ) : shown.length === 0 ? (
        <div className="empty" data-testid="no-match">
          <p>{t('say.project.noMatch', { search: search.trim() })}</p>
        </div>
      ) : (
        <ul className="cards" data-testid="project-cards">
          {shown.map((project) => (
            <li className="card card--ticket" key={project.id} data-testid="project" data-missing={project.folderMissing}>
              {/* A ticket: the body, a perforation, and the stub with the count and a stamp. */}
              <div className="ticket__body">
              {renamingId === project.id ? (
                <form className="card__rename" onSubmit={(event) => submitRename(event, project)}>
                  <input
                    autoFocus
                    className="input"
                    data-testid="rename-input"
                    aria-label={t('name.project.name')}
                    value={draftName}
                    maxLength={120}
                    onChange={(event) => setDraftName(event.target.value)}
                    onKeyDown={(event) => event.key === 'Escape' && setRenamingId(null)}
                  />
                  <button className="button button--primary" type="submit" data-testid="rename-save">
                    {t('do.save')}
                  </button>
                  <button className="button" type="button" onClick={() => setRenamingId(null)}>
                    {t('do.cancel')}
                  </button>
                </form>
              ) : (
                <button className="card__open" data-testid="open-project" disabled={project.folderMissing} onClick={() => onOpen(project)}>
                  <span className="card__name" data-testid="project-name">
                    {project.name}
                  </span>
                  {/* The last two folders; the whole path in the title and the readable name. */}
                  <span className="card__path" data-testid="project-path" title={project.folderPath} aria-label={project.folderPath}>
                    {shortPath(project.folderPath)}
                  </span>
                </button>
              )}

              {project.folderMissing && (
                <p className="card__missing" data-testid="folder-missing">
                  <span>{t('say.project.folderGone')}</span>
                  <button className="button" data-testid="relocate-project" onClick={() => void relocate(project)}>
                    {t('do.project.relocate')}
                  </button>
                </p>
              )}

              <p className="card__facts">
                <span data-testid="project-members">{t('say.project.members', { count: project.memberCount })}</span>
                <span data-testid="project-last-opened">
                  {project.lastOpenedAt ? t('say.project.openedAt', { time: formatDateTime(project.lastOpenedAt) }) : t('say.project.neverOpened')}
                </span>
              </p>

              {/* 打開 stays outside; 改名 and 移除 (it deletes) go into ⋯. */}
              <div className="card__actions">
                <MoreMenu
                  testId="project-more"
                  items={[
                    {
                      testId: 'rename-project',
                      label: t('do.rename'),
                      onPick: () => {
                        setDraftName(project.name);
                        setRenamingId(project.id);
                      },
                    },
                    'line',
                    { testId: 'remove-project', label: t('do.remove'), danger: true, onPick: () => remove(project) },
                  ]}
                />
                <button className="button" data-testid="open-project-button" disabled={project.folderMissing} onClick={() => onOpen(project)}>
                  {t('do.project.open')}
                </button>
              </div>
              </div>
              <div className="ticket__stub" data-testid="ticket-stub">
                <span className="ticket__count">{project.memberCount}</span>
                {/* Under the number: "member" for one, "members" otherwise. */}
                <span className="ticket__label">{t(project.memberCount === 1 ? 'name.ticket.member' : 'name.ticket.members')}</span>
                {project.folderMissing && <span className="stamp stamp--alert">{t('name.ticket.missing')}</span>}
                {/* Who needs you, on the card itself (the lobby's chosen design; under 1000 px it is the only place, the hero goes) */}
                {asking(project) > 0 && (
                  <span className="stamp stamp--needs-you" data-testid="ticket-needs-you">
                    {t('name.stamp.needs-you')} {asking(project)}
                  </span>
                )}
              </div>
            </li>
          ))}
        </ul>
      )}
      {removing && <RemoveProject client={client} project={removing} onClose={() => setRemoving(null)} onRemove={(deleteKnowledge) => removeNow(removing, deleteKnowledge)} />}
      {restoring && (
        <Dialog title={t('ask.project.restore')} testId="restore-archive-dialog" onClose={() => answerRestore(false)}>
          <p data-testid="restore-archive-what">{t('say.project.restoreWhat', { name: restoring.archived.name, date: formatDateTime(restoring.archived.removedAt), lessons: restoring.archived.lessons, pages: restoring.archived.wikiPages, maps: restoring.archived.maps })}</p>
          <p className="setting__hint" data-testid="restore-archive-later">{t('say.project.restoreLater')}</p>
          <div className="form__actions">
            <button className="button" data-testid="restore-archive-fresh" data-first onClick={() => answerRestore(false)}>
              {t('do.project.startFresh')}
            </button>
            <button className="button button--primary" data-testid="restore-archive-yes" onClick={() => answerRestore(true)}>
              {t('do.project.restore')}
            </button>
          </div>
        </Dialog>
      )}
    </main>
  );
}

/** The last two folders of a path, after an ellipsis, for example "…\Temp\castle-game". */
export function shortPath(folder: string): string {
  const separator = folder.includes('\\') ? '\\' : '/';
  const parts = folder.split(/[\\/]+/).filter(Boolean);
  return parts.length <= 2 ? folder : `…${separator}${parts.slice(-2).join(separator)}`;
}

const SITUATION_ORDER = ['asking', 'working', 'finished', 'fresh', 'break', 'crashed', 'away'];

/**
 * The lobby's main picture: every member as a large character card, those who need you or are working
 * first. Clicking one opens its project. With nobody yet, one big card says how to invite someone, so the
 * lobby is never an empty field.
 */
function LobbyCrew({ client, data, projects, onOpen }: { client: ApiClient; data: LiveData; projects: Project[]; onOpen(project: Project): void }) {
  const crew = projects
    .flatMap((project) => (data.members[project.id] ?? []).map((member) => ({ project, member, situation: shownSituation(member) })))
    .sort((a, b) => SITUATION_ORDER.indexOf(a.situation) - SITUATION_ORDER.indexOf(b.situation));
  // The star who needs you shows what they asked in a speech bubble with 去批: the waiting slip's question when
  // there is one, otherwise the sentence about them.
  const star = crew[0];
  const [asked, setAsked] = useState<string | null>(null);
  const starAsking = star?.situation === 'asking' ? star.member.id : null;
  useEffect(() => {
    if (!starAsking) return setAsked(null);
    let alive = true;
    void client
      .listWaitingCards()
      .then((cards) => {
        const card = cards.find((one) => one.memberId === starAsking);
        if (alive) setAsked(card ? (card.item.questions?.[0]?.question ?? card.item.summary ?? null) : null);
      })
      .catch(() => undefined);
    return () => {
      alive = false;
    };
  }, [client, starAsking]);
  return (
    <section className="lobby__crew" data-testid="lobby-crew" aria-label={t('name.lobby.crew')}>
      <h3 className="lobby__title">{t('name.lobby.crew')}</h3>
      {crew.length === 0 ? (
        <p className="crewcard crewcard--empty" data-testid="lobby-crew-empty">
          {t('say.lobby.noCrew')}
        </p>
      ) : (
        // The game feel's lobby (game-feel chosen-1366x768-lobby): the first member (who needs you, or is working) as
        // one large picture in a sticker frame with the name on a ribbon; the others as small hexagons below.
        <ul className="lobby__cards">
          {crew.map(({ project, member, situation }, index) => (
            <li key={member.id} className={index === 0 ? 'lobby__star' : 'lobby__other'}>
              <button className={index === 0 ? 'crewcard crewcard--star' : 'crewcard crewcard--small'} data-testid="lobby-member" data-situation={situation} onClick={() => onOpen(project)} aria-label={t('do.lobby.openMember', { name: member.name, project: project.name })}>
                <span className="crewcard__frame">
                  {/* The star's large square frame shows the full picture; the small hexagons the masked one. */}
                  <Face avatar={data.roles.find((role) => role.id === member.roleId)?.avatar} situation={situation} size={index === 0 ? 'full' : 'safe'} className="crewcard__face" />
                </span>
                <span className="crewcard__line">
                  <span className="crewcard__name">{member.name}</span>
                  <MemberStamp situation={situation} name={member.name} />
                </span>
                <span className="crewcard__project">{project.name}</span>
              </button>
              {index === 0 && situation === 'asking' && (
                <p className="lobby__ask" data-testid="lobby-ask">
                  <span className="lobby__asktext">{asked ?? t('state.member.asking')}</span>
                  <button className="button" data-testid="lobby-go-answer" onClick={() => onOpen(project)}>
                    {t('do.lobby.goAnswer')}
                  </button>
                </p>
              )}
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}

/** The delete confirmation: the old question, the stamps that go with the project, and 先匯出足跡…. */
function RemoveProject({ client, project, onClose, onRemove }: { client: ApiClient; project: Project; onClose(): void; onRemove(deleteKnowledge: boolean): void }) {
  // Not ticked unless the user ticks it: what the project learned is archived.
  const [deleteKnowledge, setDeleteKnowledge] = useState(false);
  const [stamps, setStamps] = useState<Array<Record<string, unknown>> | null>(null);
  const [saved, setSaved] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  // Remove waits until the stamps are counted, so the line saying they go too is seen first; a count that could not
  // be read is said, and removing is still allowed.
  const [countFailed, setCountFailed] = useState(false);
  useEffect(() => {
    let alive = true;
    client
      .projectStamps(project.id)
      .then((answer) => alive && setStamps(answer.items))
      .catch((failure: unknown) => {
        if (!alive) return;
        setError(failureText(failure));
        setCountFailed(true);
      });
    return () => {
      alive = false;
    };
  }, [client, project.id]);
  const exportStamps = async () => {
    if (!stamps) return;
    setBusy(true);
    setError(null);
    try {
      // One file the user places, never in the project or git; one stamp per entry (evidence-gap.md).
      const file = await window.ludynShell.askToSaveTextAt(`${project.name.replace(/[\\/:*?"<>|]/g, '_')}-stamps.json`, JSON.stringify({ project: project.name, exportedAt: new Date().toISOString(), stamps }, null, 2));
      if (file !== null) setSaved(file);
    } catch (failure) {
      setError(failureText(failure));
    }
    setBusy(false);
  };
  const [question, ...rest] = t('ask.project.remove', { name: project.name }).split('\n\n');
  return (
    <Dialog title={question ?? ''} testId="remove-project-dialog" onClose={onClose}>
      {rest.map((line, index) => (
        <p key={index}>{line}</p>
      ))}
      {stamps !== null && stamps.length > 0 && (
        <p data-testid="remove-project-stamps">
          {t('say.project.removeStamps', { n: stamps.length })}{' '}
          <button className="button" data-testid="export-stamps" disabled={busy} onClick={() => void exportStamps()}>
            {t('do.project.exportStamps')}
          </button>
        </p>
      )}
      <label className="remove-project__knowledge" data-testid="remove-project-knowledge">
        <input type="checkbox" data-testid="remove-project-delete-knowledge" checked={deleteKnowledge} onChange={(event) => setDeleteKnowledge(event.target.checked)} />
        <span>{t('do.project.deleteKnowledge')}</span>
      </label>
      <p className={deleteKnowledge ? 'remove-project__says remove-project__says--delete' : 'remove-project__says'} data-testid="remove-project-knowledge-says" data-delete={deleteKnowledge}>{t(deleteKnowledge ? 'say.project.knowledgeDeleted' : 'say.project.knowledgeArchived')}</p>
      {saved !== null && (
        <p role="status" data-testid="stamps-exported">
          {t('say.project.stampsExported', { path: saved })}
        </p>
      )}
      {error && (
        <p className="form__error" role="alert">
          {error}
        </p>
      )}
      <div className="form__actions">
        <button className="button" data-testid="remove-project-cancel" data-first onClick={onClose}>
          {t('do.cancel')}
        </button>
        <button className="button button--danger" data-testid="remove-project-confirm" disabled={busy || (stamps === null && !countFailed)} onClick={() => onRemove(deleteKnowledge)}>
          {t(deleteKnowledge ? 'do.project.removeAndDelete' : 'do.remove')}
        </button>
      </div>
    </Dialog>
  );
}
