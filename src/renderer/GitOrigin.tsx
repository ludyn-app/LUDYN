import { useEffect, useLayoutEffect, useMemo, useRef, useState, type KeyboardEvent } from 'react';
import type { FileOrigin, Member, OriginCommit, OriginSide, Project, Quest, RecentOrigins, Role } from '../shared/api-types.ts';
import { colourOf } from './BranchTree.tsx';
import type { ApiClient } from './api.ts';
import { t } from './i18n.ts';
import { avatarUrl, failureText } from './ui.tsx';
import './git-origin.css';
import { headAttrs } from './heads.tsx';

// A line's origin on the Git page (自研點子 2.6). Read only: each line with the commit that last changed it, and the
// commit's quest and member, each with what it rests on; what cannot be told says 不確定 and why. "分給誰…" and the like
// change LUDYN's record only, never git.

/**
 * Narrower than this, the file list becomes a drop-down and the file and the card take turns (a page under 1000 px).
 * Measured on the tab itself, which is the page less its padding: at 1366 with the crew column open it is 955 px, and
 * the three columns (220 + 330 + the file) still fit.
 */
const NARROW_PX = 900;

interface Props {
  client: ApiClient;
  project: Project;
  members: Member[];
  /** For the members' faces. */
  roles: Role[];
  quests: Quest[];
  /** The changed files (the Changes tab's), listed first. */
  changed: string[];
  /** A file to open (from the Changes tab's "看這個檔的來歷"), with when it was asked so the same file opens again. */
  open: { path: string; at: number } | null;
  onOpenQuest(questId: string): void;
  /** The decision wall with this quest's decisions. */
  onOpenDecisions(questId: string): void;
  onToChanges(): void;
  onToTree(): void;
}

/** Whose a line is, for the stripe and the legend: a member (by name), not sure, or not committed. */
type Owner = { kind: 'member'; name: string } | { kind: 'unsure' } | { kind: 'wip' };
const ownerKey = (owner: Owner) => (owner.kind === 'member' ? `m:${owner.name}` : owner.kind);

const shortSha = (sha: string) => sha.slice(0, 7);
const day = (iso: string | null) => {
  if (!iso) return '';
  const date = new Date(iso);
  return Number.isNaN(date.getTime()) ? '' : `${date.getMonth() + 1}/${date.getDate()}`;
};
const longDate = (iso: string) => {
  const date = new Date(iso);
  return Number.isNaN(date.getTime()) ? iso : date.toLocaleDateString();
};
const timeText = (iso: string | null) => {
  if (!iso) return '';
  const date = new Date(iso);
  return Number.isNaN(date.getTime()) ? '' : date.toLocaleString();
};

function ownerOf(origin: FileOrigin, line: FileOrigin['lines'][number]): Owner {
  if (line.sha === null) return { kind: 'wip' };
  const side = origin.commits[line.sha]?.member;
  return side?.known ? { kind: 'member', name: side.name } : { kind: 'unsure' };
}

/** Why a member side is what it is, in a sentence. */
function memberReason(side: OriginSide): string {
  if (side.known) {
    if (side.basis === 'trailer') return t('say.origin.trailer', { name: side.detail[0] ?? side.name });
    if (side.basis === 'user') return t('say.origin.yours', { date: day(side.at) });
    if (side.basis === 'group') return t('say.origin.group', { name: side.name });
    return t('say.origin.round', { name: side.name });
  }
  // Two or more running are listed by name in the same sentence.
  if (side.reason === 'maybe') return t('say.origin.maybe', { name: side.names.join(t('say.listSeparator')) });
  if (side.reason === 'replayed') return t('say.origin.replayed', { name: side.names.join(t('say.listSeparator')) });
  if (side.reason === 'page') return t('say.origin.page');
  if (side.reason === 'no-member-record') return t('say.origin.noMemberRecord');
  return t('say.origin.before');
}

function questReason(side: OriginSide): string {
  if (side.known) {
    if (side.basis === 'user') return t('say.origin.yours', { date: day(side.at) });
    if (side.basis === 'quest-branch') return t('say.origin.branch', { branch: side.detail[0] ?? '' });
    return t('say.origin.groupQuests');
  }
  if (side.reason === 'two-quests') return t('say.origin.twoQuests', { a: side.names[0] ?? '', b: side.names.slice(1).join('」「') });
  if (side.reason === 'no-quest-record') return t('say.origin.noQuestRecord');
  if (side.reason === 'page') return t('say.origin.page');
  return t('say.origin.before');
}

function Face({ member, roles, size }: { member: Member | undefined; roles: Role[]; size: number }) {
  if (!member) return null;
  return <img className="origin__face" src={avatarUrl(roles.find((role) => role.id === member.roleId)?.avatar, 'fresh', 'full')} alt="" width={size} height={size} {...headAttrs(avatarUrl(roles.find((role) => role.id === member.roleId)?.avatar, 'fresh', 'full'))} />;
}

export function GitOrigin({ client, project, members, roles, quests, changed, open, onOpenQuest, onOpenDecisions, onToChanges, onToTree }: Props) {
  const root = useRef<HTMLDivElement>(null);
  const [narrow, setNarrow] = useState(false);
  useLayoutEffect(() => {
    const element = root.current;
    if (!element) return;
    const measure = () => setNarrow(element.offsetWidth < NARROW_PX);
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(element);
    return () => observer.disconnect();
  }, []);

  // The quests' decisions on the wall (a part's count toward its whole quest).
  const [decided, setDecided] = useState<Array<string | null>>([]);
  useEffect(() => void client.decisions(project.id).then((list) => setDecided(list.map((entry) => entry.questId))).catch(() => {}), [client, project.id]);
  const decisionsOn = (questId: string) => decided.filter((id) => id !== null && (id === questId || quests.find((quest) => quest.id === id)?.parentId === questId)).length;
  const [recent, setRecent] = useState<RecentOrigins['files']>([]);
  const [find, setFind] = useState('');
  const [where, setWhere] = useState<{ path: string; rev: string | null; line: number } | null>(open ? { path: open.path, rev: null, line: 1 } : null);
  const [origin, setOrigin] = useState<FileOrigin | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const [only, setOnly] = useState<string | null>(null);
  const [showCard, setShowCard] = useState(false);
  const [picking, setPicking] = useState<'member' | 'quest' | null>(null);
  const [reload, setReload] = useState(0);
  const lineButtons = useRef(new Map<number, HTMLButtonElement>());

  useEffect(() => {
    if (open) setWhere({ path: open.path, rev: null, line: 1 });
  }, [open]);

  useEffect(() => {
    let alive = true;
    client
      .gitOriginRecent(project.id)
      .then((read) => alive && setRecent(read.files))
      .catch(() => alive && setRecent([]));
    return () => {
      alive = false;
    };
  }, [client, project.id, reload]);

  useEffect(() => {
    if (!where) return;
    let alive = true;
    setProblem(null);
    client
      .gitOrigin(project.id, where.path, where.rev ?? undefined)
      .then((read) => {
        if (!alive) return;
        setOrigin(read);
        setOnly(null);
      })
      .catch((error) => {
        if (!alive) return;
        setOrigin(null);
        setProblem(failureText(error));
      });
    return () => {
      alive = false;
    };
  }, [client, project.id, where?.path, where?.rev, reload]);

  const files = useMemo(() => {
    const listed = new Map<string, RecentOrigins['files'][number] | null>();
    for (const path of changed) listed.set(path, null);
    for (const file of recent) if (!listed.has(file.path)) listed.set(file.path, file);
    const needle = find.trim().toLowerCase();
    return [...listed].filter(([path]) => needle === '' || path.toLowerCase().includes(needle));
  }, [changed, recent, find]);

  const memberByName = (name: string) => members.find((one) => one.name === name);
  const lines = origin?.lines ?? [];
  const chosenLine = where ? lines.find((one) => one.n === where.line) : undefined;
  const legend = useMemo(() => {
    const counts = new Map<string, { owner: Owner; count: number }>();
    if (origin) for (const line of origin.lines) {
      const owner = ownerOf(origin, line);
      const key = ownerKey(owner);
      const entry = counts.get(key) ?? { owner, count: 0 };
      entry.count += 1;
      counts.set(key, entry);
    }
    return [...counts.entries()];
  }, [origin]);

  const choose = (n: number, focus = false) => {
    if (!where) return;
    setWhere({ ...where, line: n });
    setPicking(null);
    if (narrow) setShowCard(true);
    if (focus) requestAnimationFrame(() => lineButtons.current.get(n)?.focus());
  };
  const openFile = (path: string) => {
    setWhere({ path, rev: null, line: 1 });
    setShowCard(false);
    setPicking(null);
  };
  const onLineKey = (event: KeyboardEvent<HTMLButtonElement>, n: number) => {
    if (event.key !== 'ArrowDown' && event.key !== 'ArrowUp') return;
    event.preventDefault();
    const index = lines.findIndex((one) => one.n === n);
    const next = lines[Math.max(0, Math.min(lines.length - 1, index + (event.key === 'ArrowDown' ? 1 : -1)))];
    if (next) {
      if (where) setWhere({ ...where, line: next.n });
      lineButtons.current.get(next.n)?.focus();
    }
  };
  const backToFile = () => {
    setShowCard(false);
    const n = where?.line;
    if (n !== undefined) requestAnimationFrame(() => lineButtons.current.get(n)?.focus());
  };

  const assign = async (commit: OriginCommit, body: { memberId?: string; questId?: string | null }) => {
    try {
      await client.setGitOrigin(project.id, { sha: commit.sha, ...body });
      setPicking(null);
      setReload((n) => n + 1);
    } catch (error) {
      setProblem(failureText(error));
    }
  };

  const fileList = (
    <nav className="origin__files" aria-label={t('name.origin.files')} data-testid="origin-files">
      <input className="input" placeholder={t('do.origin.findFile')} aria-label={t('do.origin.findFile')} data-testid="origin-find" value={find} onChange={(event) => setFind(event.target.value)} onKeyDown={(event) => event.key === 'Enter' && find.trim() !== '' && openFile(find.trim())} />
      <h4 className="origin__label">{t('name.origin.recent')}</h4>
      {files.map(([path, info]) => (
        <button key={path} className="origin__file" data-testid="origin-file" data-path={path} aria-current={where?.path === path ? 'true' : undefined} onClick={() => openFile(path)} title={path}>
          <span className="origin__pips" aria-hidden="true">
            {info === null && <span className="origin__pip origin__pip--wip" />}
            {info?.members.map((one) => <span key={one.id ?? one.name} className="origin__pip" style={{ ['--who' as string]: colourOf(one.name, members) }} />)}
            {info?.unsure && <span className="origin__pip origin__pip--unsure" />}
          </span>
          <span className="origin__fileName">{path}</span>
        </button>
      ))}
    </nav>
  );

  const fileView = origin && where && (
    <section className="origin__code" data-testid="origin-code" data-path={origin.path} aria-label={origin.path}>
      <div className="origin__head">
        <b className="origin__path">
          {origin.path}
          {origin.rev && <span className="origin__rev"> @ {shortSha(origin.rev)}</span>}
        </b>
        <span className="origin__legend">
          {legend.map(([key, { owner, count }]) => (
            <button
              key={key}
              className="origin__legendItem"
              data-testid="origin-only"
              data-owner={key}
              aria-pressed={only === key}
              onClick={() => setOnly(only === key ? null : key)}
            >
              <span className={`origin__pip${owner.kind === 'unsure' ? ' origin__pip--unsure' : owner.kind === 'wip' ? ' origin__pip--wip' : ''}`} style={owner.kind === 'member' ? { ['--who' as string]: colourOf(owner.name, members) } : undefined} aria-hidden="true" />
              {owner.kind === 'member' ? owner.name : owner.kind === 'unsure' ? t('state.origin.unsure') : t('state.origin.uncommitted')} {count}
            </button>
          ))}
        </span>
      </div>
      {origin.binary && <p className="git__note" data-testid="origin-binary">{t('say.git.binary')}</p>}
      {origin.tooLarge && <p className="git__note" data-testid="origin-too-large">{t('say.git.tooLarge', { size: origin.size >= 1024 * 1024 ? `${(origin.size / 1024 / 1024).toFixed(1)} MB` : `${Math.ceil(origin.size / 1024)} KB` })}</p>}
      <div className="origin__lines" role="listbox" aria-label={t('name.origin.lines')} data-testid="origin-lines">
        {lines.map((line, index) => {
          const owner = ownerOf(origin, line);
          const key = ownerKey(owner);
          const runStart = index === 0 || lines[index - 1]!.sha !== line.sha;
          return (
            <button
              key={line.n}
              ref={(element) => {
                if (element) lineButtons.current.set(line.n, element);
                else lineButtons.current.delete(line.n);
              }}
              role="option"
              className="origin__line"
              data-testid="origin-line"
              data-n={line.n}
              data-owner={key}
              data-dim={only !== null && only !== key}
              aria-selected={where.line === line.n}
              onClick={() => choose(line.n)}
              onKeyDown={(event) => onLineKey(event, line.n)}
            >
              <span className={`origin__stripe origin__stripe--${owner.kind}`} style={owner.kind === 'member' ? { ['--who' as string]: colourOf(owner.name, members) } : undefined} aria-hidden="true" />
              <span className="origin__gutter">
                {runStart &&
                  (line.sha === null ? (
                    t('state.origin.uncommitted')
                  ) : (
                    <>
                      {owner.kind === 'member' && <Face roles={roles} member={memberByName(owner.name)} size={16} />}
                      {shortSha(line.sha)} {owner.kind === 'member' ? owner.name : t('state.origin.unsure')}
                    </>
                  ))}
              </span>
              <span className="origin__number">{line.n}</span>
              <code className="origin__text">{line.text}</code>
            </button>
          );
        })}
      </div>
    </section>
  );

  const unsure = <span className="origin__unsure">{t('state.origin.unsure')}</span>;
  const picker = (commit: OriginCommit, side: 'member' | 'quest', label: string) =>
    picking === side ? (
      <div
        className="origin__pick"
        role="group"
        aria-label={label}
        data-testid={`origin-pick-${side}`}
        onKeyDown={(event) => {
          if (event.key === 'Escape') {
            event.stopPropagation();
            setPicking(null);
          }
        }}
      >
        <span className="origin__small">{t('say.origin.onlyRecord')}</span>
        {side === 'member'
          ? [...members]
              .sort((a, b) => a.position - b.position)
              .map((member) => (
                <button key={member.id} className="origin__option" data-testid="origin-pick-option" data-id={member.id} onClick={() => void assign(commit, { memberId: member.id })}>
                  <Face roles={roles} member={member} size={20} />
                  {member.name}
                </button>
              ))
          : [
              ...quests
                .filter((quest) => quest.projectId === project.id && quest.parentId === null && quest.origin !== 'drawer')
                .map((quest) => (
                  <button key={quest.id} className="origin__option" data-testid="origin-pick-option" data-id={quest.id} onClick={() => void assign(commit, { questId: quest.id })}>
                    「{quest.title}」
                  </button>
                )),
              <button key="none" className="origin__option" data-testid="origin-pick-option" data-id="none" onClick={() => void assign(commit, { questId: null })}>
                {t('name.origin.noQuest')}
              </button>,
            ]}
      </div>
    ) : (
      <button className="origin__link" data-testid={`origin-assign-${side}`} onClick={() => setPicking(side)}>
        {label}
      </button>
    );

  const card = origin && chosenLine && where && (
    <aside className="origin__card" data-testid="origin-card" data-n={chosenLine.n}>
      {narrow && (
        <button className="button button--small origin__back" data-testid="origin-back" onClick={backToFile}>
          {t('do.origin.backToFile')}
        </button>
      )}
      <h3 className="origin__title">{t('name.origin.lineTitle', { n: chosenLine.n })}</h3>
      <pre className="origin__quote">{chosenLine.text || ' '}</pre>
      {chosenLine.sha === null ? (
        <>
          <div className="origin__row" data-testid="origin-row-commit">
            <span className="origin__key">commit</span>
            <span className="origin__value">{t('state.origin.uncommitted')}</span>
          </div>
          <div className="origin__row" data-testid="origin-row-quest">
            <span className="origin__key">{t('name.origin.quest')}</span>
            <span className="origin__value">{unsure}</span>
            <span className="origin__why">{t('say.origin.uncommittedQuest')}</span>
          </div>
          <div className="origin__row" data-testid="origin-row-member">
            <span className="origin__key">{t('name.origin.member')}</span>
            {origin.uncommitted && origin.uncommitted.members.length === 1 ? (
              <>
                <span className="origin__value">
                  <Face roles={roles} member={members.find((one) => one.id === origin.uncommitted!.members[0]!.id)} size={24} />
                  {origin.uncommitted.members[0]!.name}
                </span>
                <span className="origin__why">{t('say.origin.uncommittedMember', { name: origin.uncommitted.members[0]!.name, time: timeText(origin.uncommitted.at) })}</span>
              </>
            ) : (
              <span className="origin__value">{unsure}</span>
            )}
            <button className="origin__link" data-testid="origin-to-changes" onClick={onToChanges}>
              {t('do.origin.toChanges')}
            </button>
          </div>
        </>
      ) : (
        (() => {
          const commit = origin.commits[chosenLine.sha]!;
          const memberId = commit.member.known ? commit.member.id : null;
          const questId = commit.quest.known ? commit.quest.id : null;
          const member = memberId ? members.find((one) => one.id === memberId) : undefined;
          return (
            <>
              <div className="origin__row" data-testid="origin-row-commit">
                <span className="origin__key">commit</span>
                <span className="origin__value">
                  <code>{shortSha(commit.sha)}</code> {commit.subject}
                </span>
                <span className="origin__why">{t('say.origin.commit', { date: longDate(commit.at), author: commit.author })}</span>
                <span className="origin__links">
                  <button className="origin__link" data-testid="origin-in-tree" onClick={onToTree}>
                    {t('do.origin.inTree')}
                  </button>
                  <button
                    className="origin__link"
                    data-testid="origin-older"
                    disabled={commit.previous === null}
                    onClick={() => commit.previous && chosenLine.from !== null && setWhere({ path: commit.previous.path, rev: commit.previous.sha, line: chosenLine.from })}
                  >
                    {t('do.origin.older')}
                  </button>
                </span>
              </div>
              <div className="origin__row" data-testid="origin-row-quest" data-known={commit.quest.known}>
                <span className="origin__key">{t('name.origin.quest')}</span>
                <span className="origin__value">{commit.quest.known ? (commit.quest.none ? t('name.origin.noQuest') : `「${commit.quest.name}」`) : unsure}</span>
                <span className="origin__why">{questReason(commit.quest)}</span>
                {questId && (
                  <button className="origin__link" data-testid="origin-open-quest" onClick={() => onOpenQuest(questId)}>
                    {t('do.origin.openQuest')}
                  </button>
                )}
                {questId && decisionsOn(questId) > 0 && (
                  <button className="origin__link" data-testid="origin-decisions" onClick={() => onOpenDecisions(questId)}>
                    {t('do.origin.decisions', { n: decisionsOn(questId) })}
                  </button>
                )}
                {picker(commit, 'quest', commit.quest.known ? t('do.origin.change') : t('do.origin.setQuest'))}
              </div>
              <div className="origin__row" data-testid="origin-row-member" data-known={commit.member.known}>
                <span className="origin__key">{t('name.origin.member')}</span>
                <span className="origin__value">
                  {commit.member.known ? (
                    <>
                      <Face roles={roles} member={member} size={24} />
                      {commit.member.name}
                    </>
                  ) : (
                    unsure
                  )}
                </span>
                <span className="origin__why">{memberReason(commit.member)}</span>
                {picker(commit, 'member', commit.member.known ? t('do.origin.change') : t('do.git.group.assign'))}
              </div>
            </>
          );
        })()
      )}
    </aside>
  );

  return (
    <div className="origin" ref={root} data-testid="git-origin" data-narrow={narrow}>
      {narrow && (
        <select className="input origin__fileSelect" aria-label={t('name.origin.files')} data-testid="origin-file-select" value={where?.path ?? ''} onChange={(event) => event.target.value && openFile(event.target.value)}>
          <option value="" disabled>
            {t('do.origin.findFile')}
          </option>
          {files.map(([path]) => (
            <option key={path} value={path}>
              {path}
            </option>
          ))}
        </select>
      )}
      {problem && (
        <p className="form__error" role="alert" data-testid="origin-problem">
          {problem}
        </p>
      )}
      <div className="origin__body">
        {!narrow && fileList}
        {(!narrow || !showCard) && (fileView ?? <p className="git__note origin__empty">{t('name.origin.lines')}</p>)}
        {(!narrow || showCard) && card}
      </div>
    </div>
  );
}
