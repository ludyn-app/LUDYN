import { useCallback, useEffect, useRef, useState } from 'react';
import { keyProblem, languageCodeOk, VARIABLE_STYLES, type FileProblem, type TextOverview, type VariableStyle } from '../../shared/game-text.ts';
import { ApiCallError, type ApiClient } from '../api.ts';
import type { LiveData } from '../data.ts';
import { getLocale, t, type MessageKey } from '../i18n.ts';
import { MoreMenu } from '../MoreMenu.tsx';
import { failureText, SaidError } from '../failure.tsx';
import { Dialog } from '../ui.tsx';
import { ExportDialog } from './ExportDialog.tsx';
import { ImportDialog } from './ImportDialog.tsx';
import { LineDetail, type Drafts } from './LineDetail.tsx';
import { GiveLines } from './GiveLines.tsx';
import { LineList, useLines, type Ask } from './LineList.tsx';
import { languageName } from './names.ts';
import './game-text.css';
import { KeepWhere } from '../KeepWhere.tsx';

// 企劃室's 遊戲文字 tab: the game's own text and its translations, from the project's game-text/ folder. Languages on the
// left, the lines in the middle, one line whole on the right (over the list when the page is narrow). Everything shown
// is worked out from the files; a change outside is followed.

/** Under this width the line lies over the list. */
export const TEXT_SIDE_FROM = 1100;
const FILTERS = ['all', 'missing', 'outdated', 'unconfirmed', 'broken'] as const;
/** What was typed and not saved, kept while LUDYN is open (also when another tab is looked at). */
const drafts: Drafts = new Map();

const said = failureText;
const problemText = (one: FileProblem) => `${one.file}${one.line === null ? '' : `:${one.line}`}　${t(`state.textfile.${one.code}` as MessageKey, { key: one.key ?? '' })}`;

type Open = null | 'settings' | 'add' | 'import' | 'export' | { rename: string } | { give: Ask };

export function GameTextPage({ client, data, projectId }: { client: ApiClient; data: LiveData; projectId: string }) {
  const [view, setView] = useState<TextOverview | null>(null);
  const [version, setVersion] = useState(0);
  const [failure, setFailure] = useState<string | null>(null);
  const [toast, setToast] = useState<string | null>(null);
  const [open, setOpen] = useState<Open>(null);
  const fail = useCallback((error: unknown) => setFailure(said(error)), []);
  const load = useCallback(
    () =>
      client.gameText(projectId).then((read) => {
        setView(read);
        setVersion((n) => n + 1);
      }, fail),
    [client, projectId, fail],
  );
  useEffect(() => void load(), [load]);
  useEffect(() => data.onEvent((event) => (event.topic === 'game_text.changed' && event.id === projectId ? void load() : undefined)), [data, load, projectId]);
  useEffect(() => {
    if (toast === null) return;
    const timer = setTimeout(() => setToast(null), 6000);
    return () => clearTimeout(timer);
  }, [toast]);

  const act = async (work: () => Promise<TextOverview>, done?: string): Promise<boolean> => {
    setFailure(null);
    try {
      setView(await work());
      setVersion((n) => n + 1);
      setOpen(null);
      if (done) setToast(done);
      return true;
    } catch (error) {
      fail(error);
      return false;
    }
  };

  if (!view) return failure ? <p className="board__problem">{failure}</p> : null;
  return (
    <main className="gtpage" data-testid="text-page">
      {failure && (
        <p className="gtnotice" role="alert" data-testid="text-failure">
          <span>{failure}</span>
          <button type="button" className="button" onClick={() => setFailure(null)}>
            {t('do.close')}
          </button>
        </p>
      )}
      {!view.exists ? <StartCard onStart={(source, languages, inProject) => void act(() => client.createGameText(projectId, { source, languages, inProject }))} /> : view.source === '' ? <Problems view={view} onTidy={() => undefined} /> : <Lines client={client} projectId={projectId} view={view} version={version} act={act} reload={() => void load()} fail={fail} setOpen={setOpen} />}
      {open === 'settings' && <Settings view={view} onClose={() => setOpen(null)} onSave={(languages, variables) => void act(() => client.setGameTextSettings(projectId, { languages, variables }))} />}
      {open === 'import' && <ImportDialog client={client} projectId={projectId} view={view} nameOf={languageName} said={said} onClose={() => setOpen(null)} onTake={(choice, keep) => act(() => client.takeGameTextImport(projectId, choice, keep), t('say.textimport.done'))} />}
      {open === 'export' && <ExportDialog client={client} projectId={projectId} view={view} nameOf={languageName} said={said} onClose={() => setOpen(null)} />}
      {open === 'add' && (
        <KeyDialog
          title={t('name.text.add')}
          withText
          first=""
          onClose={() => setOpen(null)}
          onSave={(key, text) =>
            void act(async () => {
              const { outcomes } = await client.writeGameText(projectId, [{ key, language: view.source, text }]);
              const [outcome] = outcomes;
              if (outcome && !outcome.saved) throw new SaidError(outcome.code === 'rev_needed' ? t('fail.key_taken') : t(`say.textrefused.${outcome.code}` as MessageKey));
              return client.gameText(projectId);
            })
          }
        />
      )}
      {open !== null && typeof open === 'object' && 'give' in open && <GiveLines client={client} data={data} projectId={projectId} ask={open.give} nameOf={languageName} said={said} onClose={() => setOpen(null)} />}
      {open !== null && typeof open === 'object' && 'rename' in open && <KeyDialog title={t('name.text.rename')} hint={t('say.text.renameHint')} first={open.rename} onClose={() => setOpen(null)} onSave={(to) => void act(() => client.renameGameText(projectId, open.rename, to), t('say.text.renamed', { key: to }))} />}
      {toast !== null && (
        <div className="dpage__toast" role="status" data-testid="text-toast">
          <span>{toast}</span>
          <button type="button" data-testid="text-undo" onClick={() => void act(() => client.undoGameText(projectId)).then(() => setToast(null))}>
            {t('do.design.undo')}
          </button>
        </div>
      )}
    </main>
  );
}

interface LinesProps {
  client: ApiClient;
  projectId: string;
  view: TextOverview;
  version: number;
  act(work: () => Promise<TextOverview>, done?: string): Promise<boolean>;
  reload(): void;
  fail(error: unknown): void;
  setOpen(open: Open): void;
}

function Lines({ client, projectId, view, version, act, reload, fail, setOpen }: LinesProps) {
  const [ask, setAsk] = useState<Ask>({ language: view.languages[0]?.language ?? view.source, filter: 'all', group: '', search: '' });
  const [typed, setTyped] = useState('');
  const [current, setCurrent] = useState<string | null>(null);
  const [width, setWidth] = useState(1366);
  const box = useRef<HTMLDivElement>(null);
  const editor = useRef<HTMLTextAreaElement>(null);
  // Asked to edit before the line is drawn: the keyboard goes there once it is.
  const [editSoon, setEditSoon] = useState(false);
  const language = ask.language === view.source || view.languages.some((one) => one.language === ask.language) ? ask.language : view.source;
  const isSource = language === view.source;
  const asked: Ask = { ...ask, language, filter: isSource ? 'all' : ask.filter, group: view.groups.includes(ask.group) ? ask.group : '' };
  const askKey = JSON.stringify(asked);
  const lines = useLines(client, projectId, asked, version, fail);
  const counts = view.languages.find((one) => one.language === language);
  const narrow = width < TEXT_SIDE_FROM;

  useEffect(() => {
    const timer = setTimeout(() => setAsk((was) => (was.search === typed ? was : { ...was, search: typed })), 200);
    return () => clearTimeout(timer);
  }, [typed]);
  useEffect(() => {
    const node = box.current;
    if (!node) return;
    const observer = new ResizeObserver(() => setWidth(node.clientWidth));
    observer.observe(node);
    setWidth(node.clientWidth);
    return () => observer.disconnect();
  }, []);
  useEffect(() => {
    if (!editSoon || !editor.current) return;
    editor.current.focus();
    setEditSoon(false);
  });
  const toList = () => box.current?.querySelector<HTMLElement>('.gtlist')?.focus();
  const pick = (change: Partial<Ask>) => {
    setAsk((was) => ({ ...was, ...change }));
    if (change.filter !== undefined || change.group !== undefined) setCurrent(null);
  };
  // The next line as the list stands now: the saved one may leave it (it is no longer outdated).
  const next = () => {
    const at = current === null ? -1 : lines.indexOf(current);
    const key = lines.at(at + 1)?.key;
    if (at >= 0 && key) (setCurrent(key), setEditSoon(true));
  };

  return (
    <div className="gtmain" ref={box} data-narrow={narrow}>
      <nav className="gtlangs" aria-label={t('name.text.languages')}>
        <button type="button" className="gtlang" aria-current={isSource} data-testid="text-language" data-language={view.source} onClick={() => pick({ language: view.source, filter: 'all' })}>
          <b>{t('name.text.sourceLanguage', { language: languageName(view.source) })}</b>
          <span>{t('say.text.lines', { n: view.lines })}</span>
          {view.blank > 0 && <span>{t('say.text.blank', { n: view.blank })}</span>}
        </button>
        {view.languages.map((one) => (
          <div key={one.language} className="gtlang" data-current={one.language === language}>
            <button type="button" className="gtlang__name" aria-current={one.language === language} data-testid="text-language" data-language={one.language} onClick={() => pick({ language: one.language })}>
              <b>{languageName(one.language)}</b>
              <span className="gtbar" aria-hidden="true">
                {(['done', 'outdated', 'unconfirmed'] as const).map((status) => (
                  <span key={status} data-status={status} style={{ width: view.lines === 0 ? 0 : `${(one[status] / view.lines) * 100}%` }} />
                ))}
              </span>
              {/* A file that cannot be read is not "0 done": nobody's translations are gone. */}
              <span data-testid="text-language-done">{view.problems.some((problem) => problem.file === `game-text/${one.language}.json`) ? t('state.text.unreadable') : t('say.text.doneOf', { n: one.done, all: view.lines })}</span>
            </button>
            {(['missing', 'outdated', 'unconfirmed', 'broken'] as const).filter((filter) => one[filter] > 0).map((filter) => (
              <button key={filter} type="button" className="gtlang__count" data-testid={`text-count-${filter}`} data-language={one.language} onClick={() => pick({ language: one.language, filter })}>
                {t(`state.text.${filter}` as MessageKey)} {one[filter]}
              </button>
            ))}
          </div>
        ))}
        <button type="button" className="button" data-testid="text-settings" onClick={() => setOpen('settings')}>
          {t('do.text.settings')}
        </button>
      </nav>

      <div className="gtmiddle">
        <div className="gttools">
          <input className="input gttools__search" type="search" aria-label={t('name.text.search')} placeholder={t('name.text.search')} data-testid="text-search" value={typed} onChange={(event) => setTyped(event.target.value)} />
          {view.groups.length > 0 && (
            <select className="input gttools__group" aria-label={t('name.text.group')} data-testid="text-group" value={asked.group} onChange={(event) => pick({ group: event.target.value })}>
              <option value="">{t('name.text.allGroups')}</option>
              {view.groups.map((group) => (
                <option key={group} value={group}>
                  {group}
                </option>
              ))}
            </select>
          )}
          <button type="button" className="button" data-testid="text-add" onClick={() => setOpen('add')}>
            {t('do.text.add')}
          </button>
          <button type="button" className="button" data-testid="text-import" onClick={() => setOpen('import')}>
            {t('do.textimport.open')}
          </button>
          <button type="button" className="button button--primary" disabled={view.lines === 0} data-testid="text-export" onClick={() => setOpen('export')}>
            {t('do.textexport.open')}
          </button>
          {view.canUndo && <MoreMenu testId="text-more" items={[{ testId: 'text-undo-last', label: t(`do.textundo.${view.canUndo}` as MessageKey), onPick: () => void act(() => client.undoGameText(projectId)) }]} />}
        </div>
        {counts && (
          <div className="gttools" role="group" aria-label={t('name.text.show')}>
            {FILTERS.map((filter) => (
              <button key={filter} type="button" className="gtfilter" aria-pressed={asked.filter === filter} data-testid={`text-filter-${filter}`} onClick={() => pick({ filter })}>
                {t(`state.text.${filter}` as MessageKey)}
                {filter !== 'all' && ` ${counts[filter]}`}
              </button>
            ))}
            <button type="button" className="gtfilter gtfilter--give" data-testid="text-give" onClick={() => setOpen({ give: asked })}>
              {t('do.textgive.open')}
            </button>
          </div>
        )}
        <Problems view={view} onTidy={(code) => void act(() => client.tidyGameText(projectId, code))} onRename={(from, to) => void act(() => client.renameGameText(projectId, from, to), t('say.text.renamed', { key: to }))} onDelete={(keys) => void act(() => client.deleteGameText(projectId, keys), t('say.text.deleted', { n: keys.length }))} />
        {asked.filter === 'unconfirmed' && asked.group === '' && asked.search === '' && (lines.total ?? 0) > 0 && (
          <p className="gtnotice" data-testid="text-confirm-all">
            <span>{t('say.text.unconfirmedWhy')}</span>
            <button type="button" className="button" data-testid="text-confirm-all-do" onClick={() => void act(() => client.confirmGameText(projectId, { language, statuses: ['unconfirmed'] }))}>
              {t('do.text.confirmAll', { n: lines.total ?? 0 })}
            </button>
          </p>
        )}
        {lines.total === 0 && <p className="gtnone" data-testid="text-none">{view.lines + view.blank === 0 ? t('say.text.noLines') : t('say.text.nothingFits')}</p>}
        <LineList lines={lines} askKey={askKey} isSource={isSource} current={current} onPick={setCurrent} onEdit={() => setEditSoon(true)} />
      </div>

      {current !== null && (
        <LineDetail
          key={`${language}:${current}`}
          client={client}
          projectId={projectId}
          line={current}
          language={language}
          source={view.source}
          variables={view.variables}
          version={version}
          drafts={drafts}
          editor={editor}
          nameOf={languageName}
          onSaved={reload}
          onNext={next}
          onLanguage={(code) => pick({ language: code })}
          onLeave={toList}
          onRename={() => setOpen({ rename: current })}
          onDelete={() => void act(() => client.deleteGameText(projectId, [current]), t('say.text.deleted', { n: 1 })).then((ok) => ok && setCurrent(null))}
          onClose={narrow ? () => (setCurrent(null), toList()) : undefined}
          onFailure={(error) => {
            // Deleted or renamed elsewhere: nothing to show any more.
            if (error instanceof ApiCallError && error.code === 'no_such_key') setCurrent(null);
            else fail(error);
          }}
        />
      )}
      {current === null && !narrow && <section className="gtdetail gtdetail--none">{t('say.text.pick')}</section>}
    </div>
  );
}

/** What is wrong with the files, and the keys only translations have. */
function Problems({ view, onTidy, onRename, onDelete }: { view: TextOverview; onTidy(language: string): void; onRename?: (from: string, to: string) => void; onDelete?: (keys: string[]) => void }) {
  const [shown, setShown] = useState(false);
  return (
    <>
      {view.problems.length > 0 && (
        <div className="gtnotice gtnotice--bad" role="alert" data-testid="text-file-problems">
          <span>{t('say.text.fileProblems')}</span>
          <ul>
            {view.problems.map((one) => (
              <li key={`${one.file}:${one.line}`}>{problemText(one)}</li>
            ))}
          </ul>
        </div>
      )}
      {view.recordConflicts.map((code) => (
        <p key={code} className="gtnotice" data-testid="text-record-conflict">
          <span>{t('say.text.recordConflict', { language: languageName(code) })}</span>
          <button type="button" className="button" onClick={() => onTidy(code)}>
            {t('do.text.tidy')}
          </button>
        </p>
      ))}
      {view.strays.length > 0 && onRename && onDelete && (
        <div className="gtnotice" data-testid="text-strays">
          <button type="button" className="gtnotice__more" aria-expanded={shown} onClick={() => setShown(!shown)}>
            {shown ? '▾' : '▸'} {t('say.text.strays', { n: view.strays.length })}
          </button>
          {shown && (
            <ul>
              {view.strays.slice(0, 100).map((one) => (
                <li key={one.key}>
                  <code>{one.key}</code>
                  {one.renamedTo !== null && (
                    <button type="button" className="button" onClick={() => onRename(one.key, one.renamedTo!)}>
                      {t('do.text.moveTo', { key: one.renamedTo })}
                    </button>
                  )}
                  <button type="button" className="button" onClick={() => onDelete([one.key])}>
                    {t('do.text.delete')}
                  </button>
                </li>
              ))}
            </ul>
          )}
        </div>
      )}
    </>
  );
}

const codesIn = (typed: string) => typed.split(/[\s,，、]+/).filter(Boolean);

function StartCard({ onStart }: { onStart(source: string, languages: string[], inProject: boolean): void }) {
  const [inProject, setInProject] = useState(false);
  const [source, setSource] = useState(getLocale() === 'zh-TW' ? 'zh-TW' : 'en');
  const [others, setOthers] = useState(getLocale() === 'zh-TW' ? 'en' : '');
  const codes = codesIn(others);
  const bad = [source.trim(), ...codes].find((code) => !languageCodeOk(code));
  return (
    <div className="page page--plain planempty" data-testid="text-start">
      <section className="planempty__sheet">
        <h3 className="planempty__title">{t('say.text.start')}</h3>
        <p>{t('say.text.startWhat')}</p>
        <label className="gtfield">
          {t('name.text.sourceCode')}
          <input className="input" data-testid="text-start-source" value={source} onChange={(event) => setSource(event.target.value)} />
        </label>
        <label className="gtfield">
          {t('name.text.languageCodes')}
          <input className="input" placeholder="en ja" data-testid="text-start-languages" value={others} onChange={(event) => setOthers(event.target.value)} />
        </label>
        {bad !== undefined && <p className="gtfield__bad">{t('say.text.badLanguage', { code: bad })}</p>}
        <KeepWhere inProject={inProject} onChange={setInProject} />
        <button type="button" className="button button--primary" disabled={bad !== undefined} data-testid="text-start-do" onClick={() => onStart(source.trim(), codes, inProject)}>
          {t('do.text.start')}
        </button>
      </section>
    </div>
  );
}

function Settings({ view, onClose, onSave }: { view: TextOverview; onClose(): void; onSave(languages: string[], variables: VariableStyle[]): void }) {
  const [typed, setTyped] = useState(view.languages.map((one) => one.language).join(' '));
  const [variables, setVariables] = useState(view.variables);
  const codes = codesIn(typed);
  const bad = codes.find((code) => !languageCodeOk(code));
  return (
    <Dialog title={t('name.text.settings')} onClose={onClose} testId="text-settings-dialog">
      <label className="gtfield">
        {t('name.text.languageCodes')}
        <input className="input" data-testid="text-settings-languages" value={typed} onChange={(event) => setTyped(event.target.value)} />
      </label>
      <p className="board__small">{bad === undefined ? t('say.text.languagesHint') : t('say.text.badLanguage', { code: bad })}</p>
      <fieldset className="gtfield">
        <legend>{t('name.text.variables')}</legend>
        {VARIABLE_STYLES.map((style) => (
          <label key={style} className="gtcheck">
            <input type="checkbox" checked={variables.includes(style)} onChange={(event) => setVariables(event.target.checked ? [...variables, style] : variables.filter((one) => one !== style))} />
            <code>{{ brace: '{name}', double: '{{name}}', percent: '%s  %1$s' }[style]}</code>
          </label>
        ))}
      </fieldset>
      <p className="gtdetail__row">
        <button type="button" className="button" onClick={onClose}>
          {t('do.cancel')}
        </button>
        <button type="button" className="button button--primary" disabled={bad !== undefined} data-testid="text-settings-save" onClick={() => onSave(codes, variables)}>
          {t('do.save')}
        </button>
      </p>
    </Dialog>
  );
}

function KeyDialog({ title, hint, first, withText, onClose, onSave }: { title: string; hint?: string; first: string; withText?: boolean; onClose(): void; onSave(key: string, text: string): void }) {
  const [key, setKey] = useState(first);
  const [text, setText] = useState('');
  const bad = keyProblem(key) || key === first;
  return (
    <Dialog title={title} onClose={onClose} testId="text-key-dialog">
      <label className="gtfield">
        key
        <input className="input" maxLength={200} data-testid="text-key" placeholder="menu.start" value={key} onChange={(event) => setKey(event.target.value)} onKeyDown={(event) => event.key === 'Enter' && !withText && !bad && onSave(key, '')} />
      </label>
      {hint && <p className="board__small">{hint}</p>}
      {withText && (
        <label className="gtfield">
          {t('name.text.source')}
          <textarea className="input" rows={3} data-testid="text-key-text" value={text} onChange={(event) => setText(event.target.value)} />
        </label>
      )}
      <p className="gtdetail__row">
        <button type="button" className="button" onClick={onClose}>
          {t('do.cancel')}
        </button>
        <button type="button" className="button button--primary" disabled={bad} data-testid="text-key-save" onClick={() => onSave(key, text)}>
          {t('do.save')}
        </button>
      </p>
    </Dialog>
  );
}
