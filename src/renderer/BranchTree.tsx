import { useEffect, useMemo, useRef, useState } from 'react';
import type { BranchTree, Member, Project, TreeBranch, TreeCommit } from '../shared/api-types.ts';
import type { ApiClient } from './api.ts';
import { t } from './i18n.ts';
import { failureText } from './ui.tsx';
import { usePanelColumn } from './PanelColumn.tsx';
import './panels-pages.css';

// The branch tree on the Git page. The main branch is the ivory line, newest at the top; each other branch is a limb in
// the colour of the member its commits name (the LUDYN-Member trailer), grey when nobody is known; merged ones are
// faint and join the main branch where they were merged. Beside it, the list of branches; a click on one (or its limb)
// shows the checks before merging and its commits. Read only: nothing here changes git.
/** Colours for members, in lineup order, from the palette (tokens.css); the main branch is ivory, unknown is the edge. */
const MEMBER_COLOURS = ['var(--vermilion)', 'var(--gold)', 'var(--mint)', 'var(--coral)', 'var(--graph-wiki)', 'var(--graph-mapnode)'];
/** One commit a row, newest at the top: the main branch's and the drawn branches' together, by time. */
const ROW = 30;
const TOP = 20;
const TRUNK_X = 24;
const LIMB_GAP = 40;
/** Room for the commit titles to the right of the limbs. */
const TEXT_WIDTH = 360;

interface Props {
  client: ApiClient;
  project: Project;
  members: Member[];
  /** Changes when the Git page's own reading sees the branch or its counts change: the tree is read again then. */
  readKey: string;
}

/** A title cut to the room it has (the full title shows on hover). Measured with the page's own font. */
let measure: CanvasRenderingContext2D | null = null;
function fitText(text: string, room: number): string {
  measure ??= document.createElement('canvas').getContext('2d');
  if (!measure) return text;
  measure.font = "500 13px 'LUDYN UI', sans-serif";
  if (measure.measureText(text).width <= room) return text;
  let low = 0;
  let high = text.length;
  while (low < high) {
    const mid = Math.ceil((low + high) / 2);
    if (measure.measureText(`${text.slice(0, mid)}…`).width <= room) low = mid;
    else high = mid - 1;
  }
  return `${text.slice(0, low)}…`;
}

export const colourOf = (member: string | null, members: Member[]): string => {
  if (member === null) return 'var(--edge)';
  const index = [...members].sort((a, b) => a.position - b.position).findIndex((one) => one.name === member);
  return index < 0 ? 'var(--edge)' : MEMBER_COLOURS[index % MEMBER_COLOURS.length]!;
};

const when = (iso: string) => {
  const date = new Date(iso);
  return Number.isNaN(date.getTime()) ? '' : date.toLocaleString();
};

export function BranchTreeView({ client, project, members, readKey }: Props) {
  // A resizable side column (resizable panels, batch 2).
  const panelCol = usePanelColumn({ page: 'git', panel: 'tree.branches', side: 'right', name: t('name.panel.branches'), fillMin: 360, gap: 12 });
  const [tree, setTree] = useState<BranchTree | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [chosen, setChosen] = useState<string | null>(null);
  const [hover, setHover] = useState<{ commit: TreeCommit; x: number; y: number } | null>(null);
  const [asked, setAsked] = useState(0);
  // The commit titles take what is left of the drawing's width (a long title was cut at a fixed width while the space
  // beside it stayed empty).
  const drawingRef = useRef<HTMLDivElement>(null);
  const [drawingWidth, setDrawingWidth] = useState(0);
  useEffect(() => {
    const element = drawingRef.current;
    if (!element) return;
    const watch = new ResizeObserver(() => setDrawingWidth(element.clientWidth));
    watch.observe(element);
    setDrawingWidth(element.clientWidth);
    return () => watch.disconnect();
  }, [tree !== null]); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    let alive = true;
    void client.gitTree(project.id).then(
      (next) => alive && (setTree(next), setError(null)),
      (failure) => alive && setError(failureText(failure)),
    );
    return () => {
      alive = false;
    };
  }, [client, project.id, readKey, asked]);

  // The timeline: every drawn commit gets its own row, newest first; the main branch's sit on the ivory line, a branch's
  // on its limb. A limb runs from the row where it left the main branch up to its newest commit, and a merged one bends
  // back into the main branch at the commit that took it in.
  const layout = useMemo(() => {
    if (!tree) return null;
    type Row = { commit: TreeCommit; column: number; branch: TreeBranch | null };
    const rows: Row[] = tree.commits.map((commit) => ({ commit, column: 0, branch: null }));
    const seen = new Set(rows.map((row) => row.commit.sha));
    tree.branches.forEach((branch, index) => {
      for (const commit of branch.commits) {
        if (seen.has(commit.sha)) continue;
        seen.add(commit.sha);
        rows.push({ commit, column: index + 1, branch });
      }
    });
    // By time, newest first; the main branch's first when two are at the same second.
    rows.sort((a, b) => b.commit.at.localeCompare(a.commit.at) || a.column - b.column);
    // Times are to the second (and clocks differ): a branch's commits always go above the row it left the main branch
    // from. Where the times say otherwise, its commits move, as one block, to just above that row.
    tree.branches.forEach((branch, index) => {
      const fork = rows.findIndex((row) => row.column === 0 && row.commit.sha === branch.base);
      if (fork < 0) return;
      const own = rows.filter((row) => row.column === index + 1);
      if (own.every((row) => rows.indexOf(row) < fork)) return;
      const rest = rows.filter((row) => row.column !== index + 1);
      const at = rest.findIndex((row) => row.column === 0 && row.commit.sha === branch.base);
      rows.splice(0, rows.length, ...rest.slice(0, at), ...own, ...rest.slice(at));
    });
    const rowOf = new Map(rows.map((row, index) => [row.commit.sha, index]));
    const bottom = rows.length;
    const limbs = tree.branches.map((branch, index) => {
      const x = TRUNK_X + LIMB_GAP * (index + 1);
      // Where it left the main branch; older than what is drawn: from the bottom edge.
      const fork = rowOf.get(branch.base) ?? bottom;
      // Its newest commit drawn; none (nothing of its own yet): just above where it left.
      const top = branch.commits.length > 0 ? (rowOf.get(branch.commits[0]!.sha) ?? fork - 1) : fork - 1;
      const join = branch.merged && branch.mergedInto ? (rowOf.get(branch.mergedInto) ?? null) : null;
      return { branch, x, fork, top, join };
    });
    return { rows, limbs };
  }, [tree]);

  if (error) return <p className="form__error" role="alert" data-testid="tree-error">{error}</p>;
  if (!tree || !layout) return <p className="git__note" data-testid="tree-loading">{t('say.git.tree.loading')}</p>;
  if (!tree.main) return <p className="git__note" data-testid="tree-empty">{t('say.git.tree.noMain')}</p>;

  const open = tree.branches.filter((branch) => !branch.merged);
  const merged = tree.branches.filter((branch) => branch.merged);
  const rowsCount = Math.max(layout.rows.length, 1);
  const height = TOP + rowsCount * ROW;
  const textX = TRUNK_X + LIMB_GAP * (layout.limbs.length + 1) + 6;
  // What is left of the drawing's width, never under TEXT_WIDTH (a narrow window scrolls instead).
  const textWidth = Math.max(TEXT_WIDTH, drawingWidth - textX - 28);
  const width = textX + textWidth;
  const y = (row: number) => TOP + row * ROW;
  const selected = tree.branches.find((branch) => branch.name === chosen) ?? null;
  const labelAt = new Map(layout.limbs.filter((limb) => limb.top >= 0).map((limb) => [limb.top, limb.branch]));

  return (
    <section className="tree" data-testid="branch-tree" aria-label={t('name.git.tree')}>
      <header className="tree__summary">
        <p data-testid="tree-summary">
          {t('say.git.tree.summary', { open: open.length, merged: merged.length, days: 30 })}
          {tree.mainDirty !== null && <span className="tree__dirty" data-dirty={tree.mainDirty}>{tree.mainDirty ? t('say.git.tree.mainDirty') : t('say.git.tree.mainClean')}</span>}
        </p>
        <button className="button button--small" data-testid="tree-refresh" onClick={() => setAsked((n) => n + 1)}>
          {t('do.git.tree.refresh')}
        </button>
      </header>
      <div className="tree__body" ref={panelCol.ref} style={panelCol.style} data-panelcol="" data-stacked={panelCol.stacked}>
        {panelCol.splitter}
        <div className="tree__drawing" ref={drawingRef}>
          <svg width={width} height={height} role="img" aria-label={t('say.git.tree.mainLabel', { name: tree.main.name })}>
            {/* the main branch first, then the limbs over it, then the dots */}
            <line className="tree__trunk" x1={TRUNK_X} y1={TOP - 10} x2={TRUNK_X} y2={height - 4} />
            {layout.limbs.map(({ branch, x, fork, top, join }) => {
              const colour = colourOf(branch.member, members);
              const forkY = fork >= layout.rows.length ? height - 4 : y(fork);
              const topY = y(Math.max(0, top));
              const bend = ROW * 0.6;
              let d = `M ${TRUNK_X} ${forkY} C ${x} ${forkY}, ${x} ${forkY}, ${x} ${forkY - bend} L ${x} ${topY}`;
              if (join !== null) {
                const joinY = y(join);
                d += ` L ${x} ${joinY + bend} C ${x} ${joinY}, ${x} ${joinY}, ${TRUNK_X} ${joinY}`;
              }
              return (
                <g
                  key={branch.name}
                  className="tree__limb"
                  data-testid="tree-limb"
                  data-branch={branch.name}
                  data-merged={branch.merged}
                  data-chosen={branch.name === chosen}
                  style={{ ['--limb' as string]: colour }}
                  onClick={() => setChosen(branch.name === chosen ? null : branch.name)}
                >
                  <path d={d} className="tree__limbLine" />
                  <path d={d} className="tree__limbHit" />
                </g>
              );
            })}
            {layout.rows.map((row, index) => {
              const limb = row.column === 0 ? null : layout.limbs[row.column - 1]!;
              const x = limb ? limb.x : TRUNK_X;
              const label = labelAt.get(index);
              return (
                <g key={row.commit.sha} className="tree__row" data-merged={limb?.branch.merged ?? false} style={limb ? { ['--limb' as string]: colourOf(limb.branch.member, members) } : undefined}>
                  <circle
                    className={limb ? 'tree__dot tree__dot--limb' : 'tree__dot'}
                    data-testid={limb ? 'tree-branch-commit' : 'tree-commit'}
                    cx={x}
                    cy={y(index)}
                    r={6}
                    onMouseEnter={(event) => setHover({ commit: row.commit, x: event.clientX, y: event.clientY })}
                    onMouseLeave={() => setHover(null)}
                  />
                  <text className="tree__subject" x={textX} y={y(index) + 4} data-main={!limb}>
                    {index === 0 && !limb && <tspan className="tree__label tree__label--main">{tree.main!.name} </tspan>}
                    {label && (
                      <tspan className="tree__label" style={{ ['--limb' as string]: colourOf(label.member, members) }} onClick={() => setChosen(label.name)}>
                        {label.name}{' '}
                      </tspan>
                    )}
                    {fitText(row.commit.subject, textWidth - (index === 0 && !limb ? 60 : 0) - (label ? label.name.length * 8 + 12 : 0))}
                    <title>{row.commit.subject}</title>
                  </text>
                </g>
              );
            })}
          </svg>
        </div>
        <div className="tree__side">
          {selected ? (
            <BranchDetails branch={selected} members={members} onBack={() => setChosen(null)} />
          ) : (
            <>
              <p className="tree__mainName">
                <span className="tree__chip tree__chip--main" aria-hidden="true" />
                {t('say.git.tree.mainLabel', { name: tree.main.name })}
                {tree.main.current && <small>{t('say.git.tree.current')}</small>}
              </p>
              <ul className="tree__list">
                {tree.branches.map((branch) => (
                  <li key={branch.name}>
                    <button className="tree__item" data-testid="tree-branch" data-branch={branch.name} data-merged={branch.merged} data-conflict={branch.conflict.state} style={{ ['--limb' as string]: colourOf(branch.member, members) }} onClick={() => setChosen(branch.name)}>
                      <span className="tree__chip" aria-hidden="true" />
                      <span className="tree__name">
                        {branch.name}
                        {branch.current && <small> {t('say.git.tree.current')}</small>}
                      </span>
                      <span className="tree__who">{branch.member ?? t('say.git.tree.unknownMember')}</span>
                      {branch.merged ? (
                        <span className="tree__state" data-state="merged">{t('say.git.tree.merged')}</span>
                      ) : (
                        <>
                          <span className="tree__counts">{t('say.git.tree.counts', { ahead: branch.ahead, behind: branch.behind })}</span>
                          <ConflictStamp branch={branch} />
                        </>
                      )}
                    </button>
                  </li>
                ))}
              </ul>
              {tree.more > 0 && <p className="git__note">{t('say.git.tree.more', { count: tree.more })}</p>}
              {tree.unrelated.length > 0 && <p className="git__note" data-testid="tree-unrelated">{t('say.git.tree.unrelated', { names: tree.unrelated.join('、') })}</p>}
            </>
          )}
        </div>
      </div>
      {hover && (
        <div className="tree__tip" role="tooltip" data-testid="tree-tip" style={{ left: hover.x + 12, top: hover.y + 12 }}>
          <strong>{hover.commit.subject}</strong>
          <span>
            {hover.commit.author} · {when(hover.commit.at)}
          </span>
          {hover.commit.member && <span>{t('say.git.tree.byMember', { name: hover.commit.member })}</span>}
          <code>{hover.commit.sha.slice(0, 8)}</code>
        </div>
      )}
    </section>
  );
}

function ConflictStamp({ branch }: { branch: TreeBranch }) {
  const state = branch.conflict.state;
  return (
    <span className="tree__state" data-state={state} title={state === 'unknown' ? branch.conflict.detail : undefined}>
      {t(state === 'conflict' ? 'state.git.tree.conflict' : state === 'clean' ? 'state.git.tree.clean' : 'state.git.tree.unknown')}
    </span>
  );
}

function BranchDetails({ branch, members, onBack }: { branch: TreeBranch; members: Member[]; onBack(): void }) {
  return (
    <div className="tree__details" data-testid="tree-details" data-branch={branch.name} style={{ ['--limb' as string]: colourOf(branch.member, members) }}>
      <button className="button button--small" data-testid="tree-back" onClick={onBack}>
        {t('do.git.tree.back')}
      </button>
      <h3 className="tree__detailsName">
        <span className="tree__chip" aria-hidden="true" />
        {branch.name}
      </h3>
      <p className="tree__who">{branch.member ?? t('say.git.tree.unknownMember')}</p>
      {!branch.merged && (
        <>
          <h4 className="git__label">{t('name.git.tree.check')}</h4>
          <ul className="tree__checks" data-testid="tree-checks">
            <li>{t('say.git.tree.counts', { ahead: branch.ahead, behind: branch.behind })}</li>
            <li>
              <ConflictStamp branch={branch} />
              {branch.conflict.state === 'conflict' && branch.conflict.files.length > 0 && (
                <span className="tree__files">
                  {t('say.git.tree.conflictFiles')} {branch.conflict.files.join('、')}
                </span>
              )}
              {branch.conflict.state === 'unknown' && <pre className="tree__detail">{branch.conflict.detail}</pre>}
            </li>
            <li data-testid="tree-uncommitted">{branch.uncommitted === null ? t('say.git.tree.noFolder') : t('say.git.tree.uncommitted', { count: branch.uncommitted })}</li>
          </ul>
          <h4 className="git__label">{t('name.git.tree.commits')}</h4>
          <ul className="tree__commits">
            {branch.commits.map((commit) => (
              <li key={commit.sha}>
                <span className="tree__commitSubject">{commit.subject}</span>
                <small>
                  {commit.member ?? commit.author} · {when(commit.at)}
                </small>
              </li>
            ))}
          </ul>
        </>
      )}
      {branch.merged && <p className="git__note">{t('say.git.tree.merged')}</p>}
    </div>
  );
}
