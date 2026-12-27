import { useEffect, useMemo, useRef, useState } from 'react';
import type { Project } from '../../shared/api-types.ts';
import { ApiCallError, type ApiClient } from '../api.ts';
import { failureText } from '../failure.tsx';
import { getLocale, t } from '../i18n.ts';
import { filesToCreate, folderInside } from './entry.ts';
import type { DesignTemplates, FolderState, TemplateChapter } from './types.ts';
import { KeepWhere } from '../KeepWhere.tsx';

// 開一份企劃書 (flow A): a whole page with a way back. From 900 px wide, two columns (left 5: right 6): title, folder,
// template on the left; chapters, target play time, the note and Create on the right, the chapter list scrolling in
// its own box. Narrower: one column, the whole form scrolls. Each template remembers its own ticks. Create is the only
// vermilion; when it cannot be pressed, the reason is written to its left.

/** From this window width the form has two columns (the same as the round dialog). */
export const START_TWO_COLUMNS = 900;
/** How long the "deleted" note with Undo stays. */
const UNDO_MS = 6000;

interface Row {
  title: string;
  numbers: boolean;
  market?: boolean;
  hint: string;
}

type FolderProblem = { kind: 'doc'; chapters: number } | { kind: 'readme'; file: string } | { kind: 'invalid' } | null;

export function DesignStart({ client, project, onBack, onCreated, onFirstOpen }: { client: ApiClient; project: Project; onBack: () => void; onCreated: () => void; onFirstOpen: (folder: string) => void }) {
  const language = getLocale() === 'en' ? 'en' : 'zh-TW';
  const [templates, setTemplates] = useState<DesignTemplates | null>(null);
  const [title, setTitle] = useState(project.name);
  const [folder, setFolder] = useState('design-doc');
  /** Kept by LUDYN unless ticked; only in the project does the folder matter. */
  const [inProject, setInProject] = useState(false);
  const [folderProblem, setFolderProblem] = useState<FolderProblem>(null);
  /** Refused as outside the project: Create waits until the folder is changed. */
  const [folderRefused, setFolderRefused] = useState(false);
  const [templateKey, setTemplateKey] = useState<string | null>(null);
  /** Per template: the rows added at the end, and which rows are ticked. */
  const [added, setAdded] = useState<Record<string, Row[]>>({});
  const [ticks, setTicks] = useState<Record<string, boolean[]>>({});
  const [newChapter, setNewChapter] = useState('');
  const [target, setTarget] = useState('');
  const [busy, setBusy] = useState(false);
  const [failure, setFailure] = useState<string | null>(null);
  const [menuFor, setMenuFor] = useState<string | null>(null);
  const [renaming, setRenaming] = useState<{ id: string; name: string } | null>(null);
  const [deleted, setDeleted] = useState<{ id: string; name: string } | null>(null);
  const [two, setTwo] = useState(() => window.innerWidth >= START_TWO_COLUMNS);
  const undoTimer = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => {
    const onResize = () => setTwo(window.innerWidth >= START_TWO_COLUMNS);
    window.addEventListener('resize', onResize);
    return () => window.removeEventListener('resize', onResize);
  }, []);
  const loadTemplates = () =>
    client
      .listDesignTemplates()
      .then((list) => {
        setTemplates(list);
        // The user's own templates come first and the newest is picked.
        setTemplateKey((current) => current ?? (list.mine[0] ? `mine:${list.mine[0].id}` : 'starting'));
      })
      .catch((error) => setFailure(text(error)));
  useEffect(() => void loadTemplates(), [client]);
  useEffect(() => () => {
    if (undoTimer.current) clearTimeout(undoTimer.current);
  }, []);
  // What the folder holds: a design doc there asks "use it?", a README.md there is the file_exists sentence.
  const checkFolder = (name: string) =>
    client
      .designFolderState(project.id, name)
      .then((state: FolderState) => setFolderProblem(state.state === 'doc' ? { kind: 'doc', chapters: state.chapters } : state.state === 'readme' ? { kind: 'readme', file: 'README.md' } : null))
      .catch((error) => {
        if (error instanceof ApiCallError && error.code === 'invalid_folder') {
          setFolderProblem({ kind: 'invalid' });
          setFolderRefused(true);
        } else setFailure(text(error));
      });
  useEffect(() => void checkFolder(folder), [folder]);

  const rowsOf = (key: string | null): Row[] => {
    if (!templates || !key) return [];
    const base: Row[] =
      key === 'starting'
        ? templates.starting.map((chapter) => ({ title: chapter.title[language], numbers: chapter.numbers, market: chapter.market, hint: chapter.hint[language] ?? chapter.hint['zh-TW'] }))
        : (templates.mine.find((one) => `mine:${one.id}` === key)?.chapters ?? []).map((chapter: TemplateChapter) => ({ title: chapter.title, numbers: chapter.numbers, market: chapter.market, hint: chapter.hint ?? '' }));
    return [...base, ...(added[key] ?? [])];
  };
  const rows = useMemo(() => rowsOf(templateKey), [templates, templateKey, added, language]);
  // The starting chapters come with their own ticks (11 of 17); a template of the user's is ticked whole.
  const defaultTicks = (key: string): boolean[] => (key === 'starting' ? (templates?.starting ?? []).map((chapter) => chapter.ticked) : rowsOf(key).map(() => true));
  const ticked = templateKey ? (ticks[templateKey] ?? defaultTicks(templateKey)) : [];
  const isTicked = (index: number) => ticked[index] ?? true;
  const tickedCount = rows.filter((_, index) => isTicked(index)).length;
  const toggle = (index: number) => {
    if (!templateKey) return;
    const next = rows.map((_, at) => isTicked(at));
    next[index] = !next[index];
    setTicks({ ...ticks, [templateKey]: next });
  };
  const addChapter = () => {
    const name = newChapter.trim();
    if (!templateKey || name === '') return;
    const next = rows.map((_, at) => isTicked(at));
    setAdded({ ...added, [templateKey]: [...(added[templateKey] ?? []), { title: name, numbers: false, hint: '' }] });
    setTicks({ ...ticks, [templateKey]: [...next, true] });
    setNewChapter('');
  };

  // Why Create cannot be pressed, written to its left; null: it can.
  const blocked = title.trim() === '' ? t('say.design.titleEmpty') : tickedCount === 0 ? t('say.design.noneTicked') : inProject && folderProblem?.kind === 'doc' ? t('say.design.decideFolder') : inProject && folderRefused ? '' : null;

  const pickFolder = async () => {
    const picked = await window.ludynShell.askForFolder();
    if (!picked) return;
    const inside = folderInside(project.folderPath, picked);
    setFolderRefused(false);
    if (inside === null) {
      setFolderProblem({ kind: 'invalid' });
      setFolderRefused(true);
      return;
    }
    setFolder(inside);
  };
  const create = async () => {
    if (blocked !== null || busy) return;
    setBusy(true);
    setFailure(null);
    try {
      await client.createDesignDoc(project.id, {
        title: title.trim(),
        ...(inProject ? { inProject, folder } : {}),
        ...(target.trim() !== '' ? { targetPlayTime: target.trim() } : {}),
        chapters: rows.filter((_, index) => isTicked(index)).map((row) => ({ title: row.title, numbers: row.numbers, ...(row.market ? { market: true } : {}) })),
      });
      onCreated();
    } catch (error) {
      if (error instanceof ApiCallError && error.code === 'file_exists') setFolderProblem({ kind: 'readme', file: 'README.md' });
      else if (error instanceof ApiCallError && error.code === 'invalid_folder') {
        setFolderProblem({ kind: 'invalid' });
        setFolderRefused(true);
      } else setFailure(text(error));
    } finally {
      setBusy(false);
    }
  };
  const removeTemplate = async (id: string, name: string) => {
    setMenuFor(null);
    try {
      await client.deleteDesignTemplate(id);
      if (templateKey === `mine:${id}`) setTemplateKey('starting');
      setDeleted({ id, name });
      if (undoTimer.current) clearTimeout(undoTimer.current);
      undoTimer.current = setTimeout(() => setDeleted(null), UNDO_MS);
      await loadTemplates();
    } catch (error) {
      setFailure(text(error));
    }
  };
  const undoDelete = async () => {
    if (!deleted) return;
    const { id } = deleted;
    setDeleted(null);
    try {
      await client.restoreDesignTemplate(id);
      await loadTemplates();
    } catch (error) {
      setFailure(text(error));
    }
  };
  const saveRename = async () => {
    if (!renaming) return;
    const { id, name } = renaming;
    setRenaming(null);
    if (name.trim() === '') return;
    try {
      await client.renameDesignTemplate(id, name.trim());
      await loadTemplates();
    } catch (error) {
      setFailure(text(error));
    }
  };

  const fullFolder = `${project.folderPath.replace(/[\\/]+$/, '')}${project.folderPath.includes('/') && !project.folderPath.includes('\\') ? '/' : '\\'}${folder.replace(/\//g, project.folderPath.includes('\\') ? '\\' : '/')}`;

  const left = (
    <div className="dstart__side">
      <div className="dstart__part">
        <label htmlFor="dstart-title">{t('name.design.title')}</label>
        <input id="dstart-title" className="dstart__field" data-testid="design-start-title" maxLength={200} value={title} onChange={(event) => setTitle(event.target.value)} />
      </div>
      <div className="dstart__part">
        <b id="dstart-folder">{t('name.design.folder')}</b>
        <KeepWhere inProject={inProject} onChange={setInProject} />
        {inProject && (
        <div className="dstart__row">
          <span className="dstart__path" data-testid="design-start-folder" aria-labelledby="dstart-folder">
            {fullFolder}
          </span>
          <button type="button" className="button" data-testid="design-start-change-folder" onClick={() => void pickFolder()}>
            {t('do.design.changeFolder')}
          </button>
        </div>
        )}
        {inProject && folderProblem?.kind === 'doc' && (
          <div className="dstart__note" data-testid="design-start-folder-has-doc">
            <span>{t('say.design.folderHasDoc')}</span>
            <div className="dstart__row">
              {/* 用它 opens the design doc page in its first-open state. */}
              <button type="button" className="button" data-testid="design-start-use-it" onClick={() => onFirstOpen(folder)}>
                {t('do.design.useIt')}
              </button>
              <button type="button" className="button" onClick={() => void pickFolder()}>
                {t('do.design.changeFolder')}
              </button>
            </div>
          </div>
        )}
        {inProject && folderProblem?.kind === 'readme' && (
          <p className="dstart__strip" data-testid="design-start-readme-exists" id="dstart-folder-problem">
            {t('say.design.fileExists', { file: folderProblem.file })}
          </p>
        )}
        {inProject && folderProblem?.kind === 'invalid' && (
          <p className="dstart__strip" data-testid="design-start-invalid-folder" id="dstart-folder-problem">
            {t('say.design.invalidFolder')}
          </p>
        )}
      </div>
      <div className="dstart__part">
        <b>{t('name.design.template')}</b>
        <div className="dstart__rows" role="radiogroup" aria-label={t('name.design.template')} data-testid="design-start-templates">
          {(templates?.mine ?? []).map((one) => (
            <div key={one.id} className="dstart__tpl">
              {renaming?.id === one.id ? (
                <input
                  className="dstart__field dstart__rename"
                  autoFocus
                  aria-label={t('do.rename')}
                  value={renaming.name}
                  onChange={(event) => setRenaming({ id: one.id, name: event.target.value })}
                  onKeyDown={(event) => {
                    if (event.key === 'Enter') void saveRename();
                    if (event.key === 'Escape') setRenaming(null);
                  }}
                  onBlur={() => void saveRename()}
                />
              ) : (
                <button type="button" role="radio" className="dstart__rw dstart__rw--radio" aria-checked={templateKey === `mine:${one.id}`} aria-pressed={templateKey === `mine:${one.id}`} data-testid="design-start-template" onClick={() => setTemplateKey(`mine:${one.id}`)}>
                  <span className="dstart__line">
                    <b>{one.name}</b>
                  </span>
                </button>
              )}
              <div className="dstart__more">
                <button type="button" className="dstart__dots" aria-label={t('name.moreActions')} aria-expanded={menuFor === one.id} data-testid="design-start-template-more" onClick={() => setMenuFor(menuFor === one.id ? null : one.id)}>
                  ⋯
                </button>
                {menuFor === one.id && (
                  <div role="menu" className="dstart__menu">
                    <button type="button" role="menuitem" className="button button--quiet" onClick={() => (setMenuFor(null), setRenaming({ id: one.id, name: one.name }))}>
                      {t('do.rename')}
                    </button>
                    <button type="button" role="menuitem" className="button button--quiet" data-testid="design-start-template-delete" onClick={() => void removeTemplate(one.id, one.name)}>
                      {t('do.delete')}
                    </button>
                  </div>
                )}
              </div>
            </div>
          ))}
          <button type="button" role="radio" className="dstart__rw dstart__rw--radio" aria-checked={templateKey === 'starting'} aria-pressed={templateKey === 'starting'} data-testid="design-start-template-starting" onClick={() => setTemplateKey('starting')}>
            <span className="dstart__line">
              <b>{t('name.design.startingTemplate')}</b>
            </span>
          </button>
        </div>
      </div>
    </div>
  );

  const right = (
    <div className="dstart__side">
      <div className="dstart__part dstart__part--grow">
        <b>
          {t('name.design.chapters')} <span className="dstart__count" data-testid="design-start-ticked">{t('say.design.ticked', { n: tickedCount })}</span>
        </b>
        <div className="dstart__rows dstart__rows--scroll" data-testid="design-start-chapters">
          {rows.map((row, index) => (
            <button key={`${row.title}-${index}`} type="button" role="checkbox" aria-checked={isTicked(index)} aria-pressed={isTicked(index)} className="dstart__rw" data-testid="design-start-chapter" onClick={() => toggle(index)}>
              <span className="dstart__line">
                <b>{row.title}</b>
                {row.numbers && <span className="dstart__chip">{t('name.design.numbers')}</span>}
                {row.market && <span className="dstart__chip">{t('name.market.chapter')}</span>}
              </span>
              {row.hint !== '' && <span className="dstart__hint">{row.hint}</span>}
            </button>
          ))}
          <div className="dstart__add">
            <input
              className="dstart__field"
              data-testid="design-start-new-chapter"
              placeholder={t('name.design.newChapterName')}
              aria-label={t('name.design.newChapterName')}
              maxLength={80}
              value={newChapter}
              onChange={(event) => setNewChapter(event.target.value)}
              onKeyDown={(event) => event.key === 'Enter' && addChapter()}
            />
            <button type="button" className="button" data-testid="design-start-add-chapter" disabled={newChapter.trim() === ''} onClick={addChapter}>
              {t('do.design.addChapter')}
            </button>
          </div>
        </div>
      </div>
      <div className="dstart__part">
        <label htmlFor="dstart-target">{t('name.design.target')}</label>
        <input id="dstart-target" className="dstart__field" data-testid="design-start-target" maxLength={200} placeholder={t('say.design.targetHint')} value={target} onChange={(event) => setTarget(event.target.value)} />
      </div>
      <p className="dstart__say" data-testid="design-start-files">
        {t('say.design.createNote', { n: filesToCreate(tickedCount) })}
      </p>
      {failure && (
        <p className="dstart__strip" role="alert">
          {failure}
        </p>
      )}
      <div className="dstart__end">
        {blocked && (
          <span className="dstart__say" id="dstart-why" data-testid="design-start-why">
            {blocked}
          </span>
        )}
        <button type="button" className="button" onClick={onBack}>
          {t('do.cancel')}
        </button>
        <button
          type="button"
          className={blocked === null ? 'button button--primary' : 'button'}
          data-testid="design-start-create"
          disabled={blocked !== null || busy}
          aria-describedby={blocked ? (blocked === '' ? 'dstart-folder-problem' : 'dstart-why') : undefined}
          onClick={() => void create()}
        >
          {t('do.design.create')}
        </button>
      </div>
    </div>
  );

  return (
    <main className="page dstart" data-testid="design-start">
      <header className="dpage__head">
        <button type="button" className="dpage__back" aria-label={t('do.cast.back')} data-testid="design-start-back" onClick={onBack}>
          ←
        </button>
        <h2 className="dpage__title">{t('do.design.start')}</h2>
      </header>
      <div className={`dstart__form ${two ? 'dstart__form--two' : 'dstart__form--one'}`}>
        {left}
        {right}
      </div>
      {deleted && (
        <div className="dpage__toast" role="status" data-testid="design-start-deleted">
          <span>{t('say.design.templateDeleted', { name: deleted.name })}</span>
          <button type="button" onClick={() => void undoDelete()}>
            {t('do.design.undo')}
          </button>
        </div>
      )}
    </main>
  );
}

const text = failureText;
