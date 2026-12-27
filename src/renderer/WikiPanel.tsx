import { Fragment, useCallback, useEffect, useRef, useState, type ReactNode } from 'react';
import type { Member, Project } from '../shared/api-types.ts';
import type { ScrapContentShape } from '../shared/bench.ts';
import type { WikiBlock, WikiBlockKind, WikiBlockVersion, WikiPage, WikiPageSummary, WikiProposal, WikiSource, WikiVersionEntry } from '../shared/wiki.ts';
import type { ApiClient } from './api.ts';
import { VersionDiff } from './BenchPage.tsx';
import type { LiveData } from './data.ts';
import { t, type MessageKey } from './i18n.ts';
import { askFirst } from './Ask.tsx';
import { Dialog, failureText } from './ui.tsx';
import { usePanelColumn } from './PanelColumn.tsx';
import './panels-pages.css';

// The project wiki on the Shelf (專案百科). LUDYN's own list of blocks: one box per block, so a block
// keeps its id whatever is typed.

const KINDS: WikiBlockKind[] = ['text', 'heading', 'list', 'table', 'embed'];
const SOURCE_KINDS: WikiSource['kind'][] = ['user_said', 'file', 'commit', 'doc', 'consensus', 'test'];
const EDITING_PING_MS = 10_000;

const sourceLabel = (source: WikiSource) => `${t(`name.shelf.source.${source.kind}` as MessageKey)}：${source.ref}${source.range ? `#L${source.range.from}-L${source.range.to}` : ''}`;

/** The markdown subset: **bold**, `code`, ``` blocks, "- " and "1. " lists. Nothing else; never HTML. */
export function BlockText({ kind, content, embed }: { kind: WikiBlockKind; content: string; embed?: (content: string) => ReactNode }) {
  if (kind === 'embed' && embed) return <>{embed(content)}</>;
  const inline = (text: string): ReactNode[] =>
    text.split(/(\*\*[^*]+\*\*|`[^`]+`)/g).map((part, index) =>
      part.startsWith('**') && part.endsWith('**') && part.length > 4 ? <strong key={index}>{part.slice(2, -2)}</strong> : part.startsWith('`') && part.endsWith('`') && part.length > 2 ? <code key={index}>{part.slice(1, -1)}</code> : <Fragment key={index}>{part}</Fragment>,
    );
  if (kind === 'heading') return <h3 className="wiki__heading">{inline(content)}</h3>;
  if (kind === 'table') {
    const rows = content.split('\n').filter((line) => line.trim() !== '').map((line) => line.replace(/^\||\|$/g, '').split('|').map((cell) => cell.trim()));
    return (
      <table className="wiki__table">
        <tbody>
          {rows.map((cells, row) => (
            <tr key={row}>
              {cells.map((cell, column) => (row === 0 ? <th key={column}>{inline(cell)}</th> : <td key={column}>{inline(cell)}</td>))}
            </tr>
          ))}
        </tbody>
      </table>
    );
  }
  // Text, lists and code blocks.
  const out: ReactNode[] = [];
  const lines = content.split('\n');
  for (let index = 0; index < lines.length; index++) {
    const line = lines[index]!;
    if (line.startsWith('```')) {
      const code: string[] = [];
      for (index++; index < lines.length && !lines[index]!.startsWith('```'); index++) code.push(lines[index]!);
      out.push(<pre key={`c${index}`} className="wiki__code">{code.join('\n')}</pre>);
      continue;
    }
    const bullet = /^(- |\d+\. )(.*)$/.exec(line);
    if (bullet) {
      const ordered = bullet[1] !== '- ';
      const items: string[] = [];
      for (; index < lines.length && /^(- |\d+\. )/.test(lines[index]!); index++) items.push(lines[index]!.replace(/^(- |\d+\. )/, ''));
      index--;
      const List = ordered ? 'ol' : 'ul';
      out.push(
        <List key={`l${index}`} className="wiki__list">
          {items.map((item, at) => (
            <li key={at}>{inline(item)}</li>
          ))}
        </List>,
      );
      continue;
    }
    out.push(line === '' ? <br key={`b${index}`} /> : <p key={`p${index}`} className="wiki__text">{inline(line)}</p>);
  }
  return <div className="wiki__body">{out}</div>;
}

export function WikiPanel({ client, data, project, onOpenMap, onOpenNapkin }: { client: ApiClient; data: LiveData; project: Project; onOpenMap(mapId: string): void; onOpenNapkin?(napkinId: string): void }) {
  // A resizable side column (resizable panels, batch 2).
  const panelCol = usePanelColumn({ page: 'shelf', panel: 'wiki.pages', side: 'left', name: t('name.panel.wikiPages'), fillMin: 360, gap: 16 });
  const [pages, setPages] = useState<WikiPageSummary[]>([]);
  const [openId, setOpenId] = useState<string | null>(null);
  const [title, setTitle] = useState('');
  const [problem, setProblem] = useState<string | null>(null);
  const load = useCallback(() => void client.wikiPages(project.id).then((items) => {
    setPages(items);
    setOpenId((current) => current ?? items[0]?.id ?? null);
  }).catch((error) => setProblem(failureText(error))), [client, project.id]);
  useEffect(load, [load]);
  useEffect(() => data.onEvent((event) => event.topic === 'shelf.changed' && event.id === project.id && load()), [data, project.id, load]);

  const [exported, setExported] = useState<number | null>(null);
  // Export: the user picks a folder; LUDYN never reads it back.
  const exportAs = async (format: 'markdown' | 'html') => {
    const folder = await window.ludynShell.askForFolder();
    if (!folder) return;
    try {
      setExported((await client.exportWiki(project.id, folder, format)).files);
    } catch (error) {
      setProblem(failureText(error));
    }
  };

  const create = async () => {
    try {
      const page = await client.createWikiPage(project.id, { titleZh: title.trim() });
      setTitle('');
      setOpenId(page.id);
      load();
    } catch (error) {
      setProblem(failureText(error));
    }
  };

  return (
    <div className="wiki" data-testid="wiki" ref={panelCol.ref} style={panelCol.style} data-panelcol="" data-stacked={panelCol.stacked}>
        {panelCol.splitter}
      <aside className="wiki__pages">
        <ul className="wiki__pagelist">
          {pages.map((page) => (
            <li key={page.id}>
              <button className="wiki__pagebutton" data-testid="wiki-page-link" aria-current={page.id === openId} onClick={() => setOpenId(page.id)}>
                {page.titleZh || page.titleEn}
                {page.sourcesChanged > 0 && <span className="board__chip board__chip--warn">{page.sourcesChanged}</span>}
                {page.proposals > 0 && <span className="board__chip board__chip--alert">{page.proposals}</span>}
              </button>
            </li>
          ))}
        </ul>
        <div className="board__row">
          <input className="input board__grow" data-testid="wiki-new-title" maxLength={80} placeholder={t('name.wiki.newPage')} value={title} onChange={(event) => setTitle(event.target.value)} />
          <button className="button" data-testid="wiki-add-page" disabled={title.trim() === ''} onClick={() => void create()}>
            {t('do.wiki.addPage')}
          </button>
        </div>
        {pages.length === 0 && <p className="board__small">{t('say.wiki.empty')}</p>}
        {pages.length > 0 && (
          <span className="board__row">
            <button className="button button--quiet" data-testid="wiki-export-md" onClick={() => void exportAs('markdown')}>{t('do.wiki.exportMarkdown')}</button>
            <button className="button button--quiet" data-testid="wiki-export-html" onClick={() => void exportAs('html')}>{t('do.wiki.exportHtml')}</button>
          </span>
        )}
        {exported !== null && <p className="board__small" data-testid="wiki-exported">{t('say.wiki.exported', { count: exported })}</p>}
      </aside>
      {problem && (
        <p className="board__problem" role="alert">
          {problem}
        </p>
      )}
      {openId && <PageView key={openId} client={client} data={data} project={project} pageId={openId} onOpenMap={onOpenMap} onOpenNapkin={onOpenNapkin} onRemoved={() => { setOpenId(null); load(); }} />}
    </div>
  );
}

function PageView({ client, data, project, pageId, onRemoved, onOpenMap, onOpenNapkin }: { client: ApiClient; data: LiveData; project: Project; pageId: string; onRemoved(): void; onOpenMap(mapId: string): void; onOpenNapkin?(napkinId: string): void }) {
  const embed = (content: string) => (content.startsWith('napkin:') ? <NapkinEmbed client={client} napkinId={content.slice(7)} onOpen={onOpenNapkin} /> : <EmbedCard client={client} content={content} onOpenMap={onOpenMap} />);
  const [page, setPage] = useState<WikiPage | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const [editing, setEditing] = useState<string | null>(null);
  const [history, setHistory] = useState<string | null>(null);
  const [proposal, setProposal] = useState<string | null>(null);
  const [timeline, setTimeline] = useState(false);
  const [recheck, setRecheck] = useState(false);
  const [adding, setAdding] = useState(false);
  const members = data.members[project.id] ?? [];
  const load = useCallback(() => void client.wikiPage(pageId).then(setPage).catch((error) => setProblem(failureText(error))), [client, pageId]);
  useEffect(load, [load]);
  useEffect(() => data.onEvent((event) => event.topic === 'shelf.changed' && event.id === project.id && load()), [data, project.id, load]);

  const run = async (work: () => Promise<unknown>) => {
    setProblem(null);
    try {
      await work();
      load();
      return true;
    } catch (error) {
      setProblem(failureText(error));
      return false;
    }
  };

  if (!page) return <section className="wiki__page" />;
  const pageProposals = page.proposals.filter((item) => !page.blocks.some((block) => block.id === item.blockId));
  return (
    <section className="wiki__page" data-testid="wiki-page" data-version={page.version}>
      <header className="board__row">
        <h3 className="board__grow" data-testid="wiki-page-title">{page.titleZh || page.titleEn}</h3>
        <button className="button button--quiet" data-testid="wiki-timeline" onClick={() => setTimeline(true)}>
          {t('name.wiki.timeline')}
        </button>
        <button className="button button--danger" data-testid="wiki-remove-page" onClick={() => askFirst(t('ask.wiki.removePage'), { yes: t('do.wiki.removePage'), danger: true }, () => run(() => client.removeWikiPage(pageId)).then((done) => done && onRemoved()))}>
          {t('do.wiki.removePage')}
        </button>
      </header>
      {page.sourcesChanged > 0 && (
        <p className="wiki__notice" data-testid="wiki-sources-changed">
          {t('say.wiki.sourcesChanged', { count: page.sourcesChanged })}
          <button className="button" data-testid="wiki-ask-recheck" onClick={() => setRecheck(true)}>
            {t('do.wiki.askRecheck')}
          </button>
        </p>
      )}
      {problem && (
        <p className="board__problem" role="alert" data-testid="wiki-problem">
          {problem}
        </p>
      )}
      <ol className="wiki__blocks">
        {page.blocks.map((block, index) =>
          editing === block.id ? (
            <BlockEditor key={block.id} client={client} projectId={project.id} block={block} onDone={() => { setEditing(null); load(); }} />
          ) : (
            <BlockView
              key={block.id}
              block={block}
              embed={embed}
              onOpenSource={(source) => void run(() => client.openSource(project.id, `${source.ref}${source.range ? `#L${source.range.from}-L${source.range.to}` : ''}`))}
              first={index === 0}
              last={index === page.blocks.length - 1}
              onEdit={() => setEditing(block.id)}
              onMove={(direction) => void run(() => client.moveWikiBlock(block.id, direction))}
              onRemove={() => askFirst(t('ask.wiki.removeBlock'), { yes: t('do.wiki.removeThisBlock'), danger: true }, () => run(() => client.removeWikiBlock(block.id)))}
              onHistory={() => setHistory(block.id)}
              onProposal={(id) => setProposal(id)}
            />
          ),
        )}
      </ol>
      {pageProposals.map((item) => (
        <button key={item.id} className="button" onClick={() => setProposal(item.id)}>
          {t('say.wiki.proposals', { count: 1 })}
        </button>
      ))}
      {adding ? (
        <NewBlock client={client} projectId={project.id} pageId={pageId} onDone={() => { setAdding(false); load(); }} />
      ) : (
        <button className="button" data-testid="wiki-add-block" onClick={() => setAdding(true)}>
          {t('do.wiki.addBlock')}
        </button>
      )}
      {history && <BlockHistory client={client} blockId={history} onClose={() => { setHistory(null); load(); }} />}
      {proposal && <ProposalView client={client} proposalId={proposal} onClose={() => { setProposal(null); load(); }} />}
      {timeline && <Timeline client={client} pageId={pageId} onClose={() => { setTimeline(false); load(); }} />}
      {recheck && <Recheck client={client} pageId={pageId} members={members} onClose={() => setRecheck(false)} />}
    </section>
  );
}

function BlockView({ block, embed, first, last, onEdit, onMove, onRemove, onHistory, onProposal, onOpenSource }: {
  block: WikiBlock;
  embed(content: string): ReactNode;
  onOpenSource(source: WikiSource): void;
  first: boolean;
  last: boolean;
  onEdit(): void;
  onMove(direction: 'up' | 'down'): void;
  onRemove(): void;
  onHistory(): void;
  onProposal(id: string): void;
}) {
  const [showSources, setShowSources] = useState(false);
  return (
    <li className={`wiki__block wiki__block--${block.sourcesState}`} data-testid="wiki-block" data-id={block.id} data-state={block.sourcesState} data-version={block.version}>
      <BlockText kind={block.kind} content={block.content} embed={embed} />
      <div className="wiki__meta">
        <button className={`board__chip wiki__badge wiki__badge--${block.sourcesState}`} data-testid="wiki-sources-badge" onClick={() => setShowSources(!showSources)}>
          {block.sourcesState === 'none' ? t('name.wiki.noSource') : `${t('name.shelf.sources')} ${block.sources.length}${block.sourcesState === 'changed' ? ` · ${t('name.shelf.sources.changed')}` : block.sourcesState === 'missing' ? ` · ${t('name.shelf.sources.missing')}` : ''}`}
        </button>
        {block.addedByMember && <span className="board__chip">{t('name.wiki.addedByMember')}</span>}
        {block.lastAuthorKind === 'member' && <span className="board__small">{block.lastAuthorName}</span>}
        {block.proposals.length > 0 && (
          <button className="board__chip board__chip--alert" data-testid="wiki-block-proposal" onClick={() => onProposal(block.proposals[0]!)}>
            {t('say.wiki.proposals', { count: block.proposals.length })}
          </button>
        )}
        <span className="board__grow" />
        <button className="button button--quiet" data-testid="wiki-edit-block" onClick={onEdit}>{t('do.wiki.edit')}</button>
        <button className="button button--quiet" disabled={first} aria-label={t('do.wiki.up')} onClick={() => onMove('up')}>↑</button>
        <button className="button button--quiet" disabled={last} aria-label={t('do.wiki.down')} onClick={() => onMove('down')}>↓</button>
        <button className="button button--quiet" data-testid="wiki-block-history" onClick={onHistory}>{t('name.wiki.history')}</button>
        <button className="button button--quiet" onClick={onRemove}>{t('do.wiki.removeBlock')}</button>
      </div>
      {showSources && (
        <ul className="wiki__sources" data-testid="wiki-sources">
          {block.sources.map((source, index) => (
            <li key={index}>
              {sourceLabel(source)}{' '}
              {(source.kind === 'file' || source.kind === 'doc') && (
                <button className="button button--quiet" data-testid="wiki-open-source" onClick={() => onOpenSource(source)}>{t('do.wiki.openSource')}</button>
              )}
            </li>
          ))}
          {block.sources.length === 0 && <li>{t('say.wiki.noSourceHint')}</li>}
        </ul>
      )}
    </li>
  );
}

function SourcesEditor({ sources, onChange }: { sources: WikiSource[]; onChange(next: WikiSource[]): void }) {
  const [kind, setKind] = useState<WikiSource['kind']>('user_said');
  const [ref, setRef] = useState('');
  return (
    <div className="wiki__sourceedit">
      <ul>
        {sources.map((source, index) => (
          <li key={index}>
            {sourceLabel(source)}{' '}
            <button className="button button--quiet" onClick={() => onChange(sources.filter((_, at) => at !== index))}>×</button>
          </li>
        ))}
      </ul>
      <span className="board__row">
        <select className="input" value={kind} onChange={(event) => setKind(event.target.value as WikiSource['kind'])}>
          {SOURCE_KINDS.map((value) => (
            <option key={value} value={value}>{t(`name.shelf.source.${value}` as MessageKey)}</option>
          ))}
        </select>
        <input className="input board__grow" data-testid="wiki-source-ref" placeholder={t('name.shelf.sourceRef')} value={ref} onChange={(event) => setRef(event.target.value)} />
        <button className="button" disabled={ref.trim() === ''} onClick={() => { onChange([...sources, { kind, ref: ref.trim() }]); setRef(''); }}>{t('do.wiki.addSource')}</button>
      </span>
    </div>
  );
}

function BlockEditor({ client, projectId, block, onDone }: { client: ApiClient; projectId: string; block: WikiBlock; onDone(): void }) {
  const [kind, setKind] = useState<WikiBlockKind>(block.kind);
  const [content, setContent] = useState(block.content);
  const [sources, setSources] = useState<WikiSource[]>(block.sources);
  const [problem, setProblem] = useState<string | null>(null);
  const ping = useRef<ReturnType<typeof setInterval> | null>(null);
  // "The user is editing this block" while the box has the keyboard.
  const startPinging = () => {
    if (ping.current) return;
    void client.editingWikiBlock(block.id, true).catch(() => {});
    ping.current = setInterval(() => void client.editingWikiBlock(block.id, true).catch(() => {}), EDITING_PING_MS);
  };
  const stopPinging = () => {
    if (ping.current) clearInterval(ping.current);
    ping.current = null;
    void client.editingWikiBlock(block.id, false).catch(() => {});
  };
  useEffect(() => () => stopPinging(), []); // eslint-disable-line react-hooks/exhaustive-deps
  const save = async () => {
    try {
      await client.editWikiBlock(block.id, { kind, content, sources, baseVersion: block.version });
      stopPinging();
      onDone();
    } catch (error) {
      setProblem(failureText(error));
    }
  };
  return (
    <li className="wiki__block wiki__block--editing" data-testid="wiki-block-editor">
      <select className="input" data-testid="wiki-block-kind" value={kind} onChange={(event) => setKind(event.target.value as WikiBlockKind)}>
        {KINDS.map((value) => (
          <option key={value} value={value}>{t(`name.wiki.kind.${value}` as MessageKey)}</option>
        ))}
      </select>
      {kind === 'embed' ? (
        <MapPicker client={client} projectId={projectId} value={content} onChange={setContent} />
      ) : (
        <textarea className="input" data-testid="wiki-block-text" rows={Math.min(14, Math.max(3, content.split('\n').length + 1))} maxLength={4000} value={content} onFocus={startPinging} onChange={(event) => setContent(event.target.value)} />
      )}
      <p className="board__small">{t('say.wiki.markdown')}</p>
      <SourcesEditor sources={sources} onChange={setSources} />
      {problem && <p className="board__problem" role="alert">{problem}</p>}
      <span className="board__row">
        <button className="button button--primary" data-testid="wiki-save-block" onClick={() => void save()}>{t('do.bench.save')}</button>
        <button className="button button--quiet" onClick={() => { stopPinging(); onDone(); }}>{t('do.wiki.cancel')}</button>
      </span>
    </li>
  );
}

function NewBlock({ client, projectId, pageId, onDone }: { client: ApiClient; projectId: string; pageId: string; onDone(): void }) {
  const [kind, setKind] = useState<WikiBlockKind>('text');
  const [content, setContent] = useState('');
  const [sources, setSources] = useState<WikiSource[]>([]);
  const [problem, setProblem] = useState<string | null>(null);
  return (
    <div className="wiki__block wiki__block--editing" data-testid="wiki-new-block">
      <select className="input" value={kind} onChange={(event) => setKind(event.target.value as WikiBlockKind)}>
        {KINDS.map((value) => (
          <option key={value} value={value}>{t(`name.wiki.kind.${value}` as MessageKey)}</option>
        ))}
      </select>
      {kind === 'embed' ? (
        <MapPicker client={client} projectId={projectId} value={content} onChange={setContent} />
      ) : (
        <textarea className="input" data-testid="wiki-new-block-text" rows={4} maxLength={4000} value={content} onChange={(event) => setContent(event.target.value)} />
      )}
      <p className="board__small">{t('say.wiki.markdown')}</p>
      <SourcesEditor sources={sources} onChange={setSources} />
      {problem && <p className="board__problem" role="alert">{problem}</p>}
      <span className="board__row">
        <button className="button button--primary" data-testid="wiki-new-block-save" disabled={content.trim() === ''} onClick={() => void client.addWikiBlock(pageId, { kind, content, sources }).then(onDone).catch((error) => setProblem(failureText(error)))}>
          {t('do.wiki.addBlock')}
        </button>
        <button className="button button--quiet" onClick={onDone}>{t('do.wiki.cancel')}</button>
      </span>
    </div>
  );
}

const asText = (blocks: Array<{ content: string }>): ScrapContentShape => ({ body: blocks.map((block) => block.content).join('\n'), checklist: [], topics: [], openQuestions: [] });

function BlockHistory({ client, blockId, onClose }: { client: ApiClient; blockId: string; onClose(): void }) {
  const [versions, setVersions] = useState<WikiBlockVersion[]>([]);
  const [problem, setProblem] = useState<string | null>(null);
  useEffect(() => void client.wikiBlockHistory(blockId).then(setVersions).catch((error) => setProblem(failureText(error))), [client, blockId]);
  const latest = versions.at(-1);
  return (
    <Dialog title={t('name.wiki.history')} onClose={onClose} testId="wiki-block-history-dialog">
      {problem && <p className="board__problem">{problem}</p>}
      <ol className="board__history">
        {versions.map((entry) => (
          <li key={entry.version}>
            <strong>v{entry.version}</strong> {entry.authorKind === 'member' ? entry.authorName : t('name.team.you')} · {new Date(entry.at).toLocaleString()} {entry.reason && `· ${entry.reason.startsWith('restore v') ? t('say.shelf.restoredFrom', { version: entry.reason.slice(9) }) : entry.reason}`}
            <BlockText kind={entry.kind} content={entry.content} />
            {latest && entry.version !== latest.version && (
              <button className="button button--quiet" data-testid="wiki-block-restore" onClick={() => void client.restoreWikiBlock(blockId, entry.version).then(onClose).catch((error) => setProblem(failureText(error)))}>
                {t('do.shelf.restore')}
              </button>
            )}
          </li>
        ))}
      </ol>
    </Dialog>
  );
}

function Timeline({ client, pageId, onClose }: { client: ApiClient; pageId: string; onClose(): void }) {
  const [versions, setVersions] = useState<WikiVersionEntry[]>([]);
  const [left, setLeft] = useState(1);
  const [right, setRight] = useState(1);
  const [diff, setDiff] = useState<{ before: ScrapContentShape; after: ScrapContentShape } | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  useEffect(() => void client.wikiTimeline(pageId).then((items) => {
    setVersions(items);
    setLeft(items[0]?.version ?? 1);
    setRight(items.at(-1)?.version ?? 1);
  }).catch((error) => setProblem(failureText(error))), [client, pageId]);
  const compare = async () => {
    const [a, b] = await Promise.all([client.wikiPageAt(pageId, left), client.wikiPageAt(pageId, right)]);
    setDiff({ before: asText(a.blocks), after: asText(b.blocks) });
  };
  const pick = (value: number, set: (next: number) => void, testId: string) => (
    <select className="input" data-testid={testId} value={value} onChange={(event) => set(Number(event.target.value))}>
      {versions.map((entry) => (
        <option key={entry.version} value={entry.version}>
          v{entry.version} · {entry.authorKind === 'member' ? entry.authorName : t('name.team.you')} · {new Date(entry.at).toLocaleString()}
        </option>
      ))}
    </select>
  );
  return (
    <Dialog title={t('name.wiki.timeline')} onClose={onClose} testId="wiki-timeline-dialog">
      {problem && <p className="board__problem">{problem}</p>}
      <span className="board__row">
        {pick(left, setLeft, 'wiki-timeline-left')}
        {pick(right, setRight, 'wiki-timeline-right')}
        <button className="button" data-testid="wiki-compare" onClick={() => void compare().catch((error) => setProblem(failureText(error)))}>{t('do.wiki.compare')}</button>
        <button className="button button--quiet" data-testid="wiki-restore-page" onClick={() => void client.restoreWikiPage(pageId, left).then(onClose).catch((error) => setProblem(failureText(error)))}>
          {t('do.wiki.restorePage', { version: left })}
        </button>
      </span>
      {diff && <VersionDiff before={diff.before} after={diff.after} beforeLabel={`v${left}`} afterLabel={`v${right}`} />}
    </Dialog>
  );
}

function ProposalView({ client, proposalId, onClose }: { client: ApiClient; proposalId: string; onClose(): void }) {
  const [view, setView] = useState<WikiProposal | null>(null);
  const [merging, setMerging] = useState<string | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  useEffect(() => void client.proposal(proposalId).then(setView).catch((error) => setProblem(failureText(error))), [client, proposalId]);
  const settle = (choice: 'keep' | 'theirs' | 'merge', content?: string) => void client.settleProposal(proposalId, { choice, ...(content !== undefined ? { content } : {}) }).then(onClose).catch((error) => setProblem(failureText(error)));
  const column = (label: string, content: string | null, testId: string) => (
    <article className="board__version" data-testid={testId}>
      <h4>{label}</h4>
      {content === null ? <p className="board__small">{t('say.wiki.gone')}</p> : <BlockText kind="text" content={content} />}
    </article>
  );
  return (
    <Dialog title={t('name.wiki.proposal')} onClose={onClose} testId="wiki-proposal">
      {problem && <p className="board__problem">{problem}</p>}
      {view && (
        <>
          <p className="board__small">
            {view.memberName} · {new Date(view.at).toLocaleString()} {view.why && `· ${view.why}`}
          </p>
          {view.doubt ? (
            <p data-testid="wiki-doubt">{t('say.wiki.doubt', { reason: view.doubt.reason })}</p>
          ) : (
            <div className="board__split wiki__three">
              {column(t('name.wiki.base', { version: view.base.version }), view.base.content, 'wiki-three-base')}
              {column(t('name.wiki.current'), view.current?.content ?? null, 'wiki-three-current')}
              {column(view.remove ? t('name.wiki.removal') : t('name.wiki.theirs'), view.remove ? null : (view.proposed?.content ?? ''), 'wiki-three-theirs')}
            </div>
          )}
          {view.state !== 'open' ? (
            <p className="board__small">{t('say.wiki.settled')}</p>
          ) : merging !== null ? (
            <>
              <textarea className="input" data-testid="wiki-merge-text" rows={6} value={merging} onChange={(event) => setMerging(event.target.value)} />
              <button className="button button--primary" data-testid="wiki-merge-save" onClick={() => settle('merge', merging)}>{t('do.bench.save')}</button>
            </>
          ) : (
            <span className="board__row">
              <button className="button" data-testid="wiki-keep-mine" onClick={() => settle('keep')}>{view.doubt ? t('do.wiki.dismissDoubt') : t('do.wiki.keepMine')}</button>
              {!view.doubt && <button className="button" data-testid="wiki-use-theirs" onClick={() => settle('theirs')}>{t('do.wiki.useTheirs')}</button>}
              {view.current && <button className="button" data-testid="wiki-merge" onClick={() => setMerging(view.current?.content ?? '')}>{t('do.wiki.mergeMyself')}</button>}
            </span>
          )}
        </>
      )}
    </Dialog>
  );
}

function Recheck({ client, pageId, members, onClose }: { client: ApiClient; pageId: string; members: Member[]; onClose(): void }) {
  const [memberId, setMemberId] = useState(members[0]?.id ?? '');
  const [problem, setProblem] = useState<string | null>(null);
  const send = (to: 'quest' | 'drawer') => void client.askToRecheck(pageId, { memberId, to }).then(onClose).catch((error) => setProblem(failureText(error)));
  return (
    <Dialog title={t('do.wiki.askRecheck')} onClose={onClose} testId="wiki-recheck">
      <p className="board__small">{t('say.wiki.recheck')}</p>
      <select className="input" value={memberId} onChange={(event) => setMemberId(event.target.value)}>
        {members.map((member) => (
          <option key={member.id} value={member.id}>{member.name}</option>
        ))}
      </select>
      {problem && <p className="board__problem">{problem}</p>}
      <span className="board__row">
        <button className="button button--primary" disabled={memberId === ''} data-testid="wiki-recheck-quest" onClick={() => send('quest')}>{t('do.wiki.asQuest')}</button>
        <button className="button" disabled={memberId === ''} onClick={() => send('drawer')}>{t('do.wiki.toDrawer')}</button>
      </span>
    </Dialog>
  );
}

/** An embedded system map in a block: its name and size; it opens the map. */
function EmbedCard({ client, content, onOpenMap }: { client: ApiClient; content: string; onOpenMap(mapId: string): void }) {
  const mapId = content.startsWith('system-map:') ? content.slice(11) : '';
  const [info, setInfo] = useState<{ name: string; nodes: number } | null | undefined>(undefined);
  useEffect(() => {
    if (!mapId) return setInfo(null);
    void client.systemMap(mapId).then((map) => setInfo({ name: map.name, nodes: map.nodes.length })).catch(() => setInfo(null));
  }, [client, mapId]);
  if (info === undefined) return <p className="board__small">…</p>;
  if (info === null) return <p className="board__small">{t('say.wiki.embedGone')}</p>;
  return (
    <button className="wiki__embed" data-testid="wiki-embed" onClick={() => onOpenMap(mapId)}>
      <strong>{t('name.sysmap')}：{info.name}</strong>
      <span className="board__small">{t('say.wiki.embedNodes', { count: info.nodes })}</span>
    </button>
  );
}

/** An embedded napkin: its picture and name; it opens the napkin. A deleted one says so. */
function NapkinEmbed({ client, napkinId, onOpen }: { client: ApiClient; napkinId: string; onOpen?(napkinId: string): void }) {
  const [info, setInfo] = useState<{ title: string; picture: string | null } | 'gone' | undefined>(undefined);
  useEffect(() => {
    let live = true;
    let url: string | null = null;
    void client
      .napkin(napkinId)
      .then(async (napkin) => {
        if (napkin.hasPicture) url = await client.napkinPictureUrl(napkinId).catch(() => null);
        if (live) setInfo({ title: napkin.title, picture: url });
      })
      .catch(() => live && setInfo('gone'));
    return () => {
      live = false;
      if (url) URL.revokeObjectURL(url);
    };
  }, [client, napkinId]);
  if (info === undefined) return <p className="board__small">…</p>;
  if (info === 'gone') return <p className="board__small" data-testid="wiki-embed-napkin-gone">{t('say.wiki.napkinGone')}</p>;
  return (
    <button className="wiki__embed wiki__embed--napkin" data-testid="wiki-embed-napkin" disabled={!onOpen} onClick={() => onOpen?.(napkinId)}>
      {info.picture ? <img className="wiki__embedPicture" src={info.picture} alt="" /> : <span className="board__small">{t('say.wiki.napkinNoPicture')}</span>}
      <strong>{t('name.napkin')}：{info.title}</strong>
    </button>
  );
}

function MapPicker({ client, projectId, value, onChange }: { client: ApiClient; projectId: string; value: string; onChange(value: string): void }) {
  const [maps, setMaps] = useState<Array<{ id: string; name: string }>>([]);
  const [napkins, setNapkins] = useState<Array<{ id: string; title: string }>>([]);
  useEffect(() => void client.systemMaps(projectId).then(setMaps).catch(() => setMaps([])), [client, projectId]);
  useEffect(() => void client.napkins(projectId).then(setNapkins).catch(() => setNapkins([])), [client, projectId]);
  return (
    <select className="input" data-testid="wiki-embed-pick" value={value} onChange={(event) => onChange(event.target.value)}>
      <option value="">{t('name.wiki.pickMap')}</option>
      <optgroup label={t('name.sysmap')}>
        {maps.map((map) => (
          <option key={map.id} value={`system-map:${map.id}`}>{map.name}</option>
        ))}
      </optgroup>
      {napkins.length > 0 && (
        <optgroup label={t('name.napkin')}>
          {napkins.map((napkin) => (
            <option key={napkin.id} value={`napkin:${napkin.id}`}>{napkin.title}</option>
          ))}
        </optgroup>
      )}
    </select>
  );
}
