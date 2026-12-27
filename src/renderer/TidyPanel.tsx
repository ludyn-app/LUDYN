import { CLI_IDS } from '../shared/api-types.ts';
import { CLI_NAME } from './ui.tsx';
import { useEffect, useLayoutEffect, useState, type RefObject } from 'react';
import type { CliId } from '../shared/api-types.ts';
import type { BenchPile } from '../shared/bench.ts';
import type { TidyItem, TidyProposal, TidyWant } from '../shared/tidy.ts';
import type { ApiClient } from './api.ts';
import type { LiveData } from './data.ts';
import { t, type MessageKey } from './i18n.ts';
import { HelpNote, Dialog, failureText } from './ui.tsx';
import { RawDetails } from './RoundTablePanel.tsx';
import { useFresh } from './motion.ts';

// "Ask crew to tidy" (請隊員整理): the dialog that starts it, the bar that lists what was proposed, and
// the ghost preview drawn over the board.

const WANTS: TidyWant[] = ['same-thing', 'another-pile', 'retitle', 'conflicts', 'done', 'tags'];

export function TidyDialog({ client, data, projectId, piles, onStarted, onClose }: { client: ApiClient; data: LiveData; projectId: string; piles: BenchPile[]; onStarted(proposal: TidyProposal): void; onClose(): void }) {
  const installed = (cli: CliId) => data.clis.find((item) => item.id === cli)?.available ?? false;
  const [cli, setCli] = useState<CliId>(CLI_IDS.find((one) => installed(one)) ?? 'claude-code');
  const [whole, setWhole] = useState(true);
  const [pileIds, setPileIds] = useState<string[]>([]);
  const [wants, setWants] = useState<TidyWant[]>(['same-thing', 'another-pile', 'retitle']);
  const [problem, setProblem] = useState<string | null>(null);
  const toggle = <T,>(list: T[], value: T) => (list.includes(value) ? list.filter((other) => other !== value) : [...list, value]);
  const start = () =>
    void client
      .startTidy(projectId, { wants, cli, ...(whole ? {} : { pileIds }) })
      .then(onStarted)
      .catch((error) => setProblem(failureText(error)));
  return (
    <Dialog title={t('do.tidy')} onClose={onClose} testId="tidy-dialog">
      <HelpNote testId="tidy-help">{t('say.tidy.about')}</HelpNote>
      <h4>{t('name.tidy.scope')}</h4>
      <label className="board__row">
        <input type="radio" data-testid="tidy-whole" checked={whole} onChange={() => setWhole(true)} /> {t('name.tidy.whole')}
      </label>
      <label className="board__row">
        <input type="radio" data-testid="tidy-some" checked={!whole} onChange={() => setWhole(false)} /> {t('name.tidy.some')}
      </label>
      {!whole && (
        <div className="board__row">
          {piles.map((pile) => (
            <label key={pile.id}>
              <input type="checkbox" data-testid="tidy-pile" data-name={pile.name} checked={pileIds.includes(pile.id)} onChange={() => setPileIds(toggle(pileIds, pile.id))} /> {pile.name}
            </label>
          ))}
        </div>
      )}
      <h4>{t('name.tidy.wants')}</h4>
      {WANTS.map((want) => (
        <label key={want} className="board__row">
          <input type="checkbox" data-testid="tidy-want" data-want={want} checked={wants.includes(want)} onChange={() => setWants(toggle(wants, want))} /> {t(`name.tidy.want.${want}` as MessageKey)}
        </label>
      ))}
      <label className="board__field">
        <span>{t('name.tidy.cli')}</span>
        <select className="input" value={cli} onChange={(event) => setCli(event.target.value as CliId)}>
          {CLI_IDS.map((one) => (
            <option key={one} value={one} disabled={!installed(one)}>
              {CLI_NAME[one]}
              {installed(one) ? '' : ` (${t('say.rt.notInstalled')})`}
            </option>
          ))}
        </select>
      </label>
      <p className="board__small" data-testid="tidy-estimate">{t('say.tidy.estimate')}</p>
      {problem && <p className="board__problem" role="alert">{problem}</p>}
      <button className="button button--primary" data-testid="tidy-start" disabled={wants.length === 0 || (!whole && pileIds.length === 0)} onClick={start}>
        {t('do.tidy.start')}
      </button>
    </Dialog>
  );
}

/** One line for a proposed change, in the user's words. */
export function itemText(item: TidyItem): string {
  if (item.kind === 'merge') return t('say.tidy.merge', { titles: item.titles.join('、') });
  if (item.kind === 'move') return t(item.newPile ? 'say.tidy.moveNew' : 'say.tidy.move', { title: item.titles[0] ?? '', pile: item.toPile ?? '' });
  if (item.kind === 'retitle') return t('say.tidy.retitle', { title: item.titles[0] ?? '', next: item.title ?? '' });
  if (item.kind === 'conflict') return t('say.tidy.conflict', { title: item.titles[0] ?? '', entry: item.entry?.title ?? '' });
  return t('say.tidy.done', { title: item.titles[0] ?? '', quest: item.quest?.title ?? '' });
}

export function TidyBar({ client, proposal, checked, onChecked, onChanged, onClose }: { client: ApiClient; proposal: TidyProposal; checked: number[]; onChecked(next: number[]): void; onChanged(proposal: TidyProposal): void; onClose(): void }) {
  const [problem, setProblem] = useState<string | null>(null);
  const appliedFresh = useFresh(proposal.state === 'applied' ? 'applied' : null);
  const act = (work: Promise<TidyProposal>) => void work.then(onChanged).catch((error) => setProblem(failureText(error)));
  return (
    <section className="board__section tidybar" data-testid="tidy-bar" data-state={proposal.state}>
      <header className="board__row">
        <h3 className="board__grow">{t('do.tidy')}</h3>
        {proposal.state === 'applied' && <span className={`stamp stamp--done${appliedFresh ? ' stamp--fresh' : ''}`} data-testid="tidy-applied-stamp">{t('name.tidy.appliedStamp')}</span>}
        <span className="board__small" data-testid="tidy-status">
          {t(`say.tidy.state.${proposal.state}` as MessageKey, { count: proposal.items.length, applied: proposal.applied.length })}
        </span>
        {proposal.state !== 'running' && (
          <button className="button button--quiet" data-testid="tidy-close" onClick={onClose}>
            {t('do.tidy.close')}
          </button>
        )}
      </header>
      {proposal.state === 'failed' && proposal.error && <RawDetails text={proposal.error} />}
      {proposal.touchedProject && <p className="board__chip board__chip--alert">{t('say.rt.touched')}</p>}
      {proposal.dropped > 0 && <p className="board__small" data-testid="tidy-dropped">{t('say.tidy.dropped', { count: proposal.dropped })}</p>}
      {proposal.items.length > 0 && (
        <ol className="tidybar__items">
          {proposal.items.map((item) => {
            const isApplied = proposal.applied.includes(item.index);
            return (
              <li key={item.index} data-testid="tidy-item" data-kind={item.kind} data-applied={isApplied}>
                <label className="board__row">
                  {proposal.state === 'ready' ? (
                    <input type="checkbox" data-testid="tidy-check" checked={checked.includes(item.index)} onChange={() => onChecked(checked.includes(item.index) ? checked.filter((index) => index !== item.index) : [...checked, item.index].sort((a, b) => a - b))} />
                  ) : (
                    <span aria-hidden="true">{isApplied ? '✓' : '·'}</span>
                  )}
                  <span className={`tidybar__kind tidybar__kind--${item.kind}`}>{t(`name.tidy.kind.${item.kind}` as MessageKey)}</span>
                  <span>{itemText(item)}</span>
                </label>
                {item.why && <p className="board__small tidybar__why">{item.why}</p>}
              </li>
            );
          })}
        </ol>
      )}
      {proposal.notes.map((note, index) => {
        const [code, value = ''] = note.split(':');
        return (
          <p key={index} className="board__small" data-testid="tidy-note">
            {t(`say.tidy.note.${code}` as MessageKey, { value: code === 'undo-failed' ? t(`name.tidy.kind.${value}` as MessageKey) : value })}
          </p>
        );
      })}
      {problem && <p className="board__problem" role="alert">{problem}</p>}
      <div className="board__row">
        {proposal.state === 'ready' && proposal.items.length > 0 && (
          <>
            <button className="button" data-testid="tidy-apply-checked" disabled={checked.length === 0} onClick={() => act(client.applyTidy(proposal.id, checked))}>
              {t('do.tidy.applyChecked', { count: checked.length })}
            </button>
            <button className="button button--primary" data-testid="tidy-apply-all" onClick={() => act(client.applyTidy(proposal.id, proposal.items.map((item) => item.index)))}>
              {t('do.tidy.applyAll')}
            </button>
          </>
        )}
        {proposal.state === 'applied' && (
          <button className="button button--primary" data-testid="tidy-undo" onClick={() => act(client.undoTidy(proposal.id))}>
            {t('do.tidy.undo')}
          </button>
        )}
      </div>
    </section>
  );
}

/** What the ghost preview says on one card. */
export interface Ghost {
  mergeInto?: string;
  keeps?: boolean;
  title?: string;
  movesTo?: string;
  flag?: string;
  off: boolean;
}

export function ghostsOf(proposal: TidyProposal | null, checked: number[]): Map<string, Ghost> {
  const ghosts = new Map<string, Ghost>();
  if (!proposal || proposal.state !== 'ready') return ghosts;
  const at = (scrapId: string, off: boolean) => {
    const ghost = ghosts.get(scrapId) ?? { off: true };
    ghost.off = ghost.off && off;
    ghosts.set(scrapId, ghost);
    return ghost;
  };
  for (const item of proposal.items) {
    const off = !checked.includes(item.index);
    if (item.kind === 'merge') {
      at(item.scrapIds[0]!, off).keeps = true;
      item.scrapIds.slice(1).forEach((scrapId) => (at(scrapId, off).mergeInto = item.titles[0]));
    } else if (item.kind === 'move') at(item.scrapIds[0]!, off).movesTo = item.toPile;
    else if (item.kind === 'retitle') at(item.scrapIds[0]!, off).title = item.title;
    else at(item.scrapIds[0]!, off).flag = item.kind === 'conflict' ? t('name.tidy.kind.conflict') : t('name.tidy.kind.done');
  }
  return ghosts;
}

/** The new piles a ready proposal would make, drawn as dashed empty piles. */
export function ghostPiles(proposal: TidyProposal | null, checked: number[]): Array<{ name: string; off: boolean }> {
  if (!proposal || proposal.state !== 'ready') return [];
  const piles = new Map<string, boolean>();
  for (const item of proposal.items) if (item.kind === 'move' && item.newPile) piles.set(item.toPile!, (piles.get(item.toPile!) ?? true) && !checked.includes(item.index));
  return [...piles].map(([name, off]) => ({ name, off }));
}

/** Arrows from each card to move to the head of its pile, over the board. */
export function GhostArrows({ container, moves }: { container: RefObject<HTMLElement | null>; moves: Array<{ scrapId: string; pile: string; off: boolean }> }) {
  const [lines, setLines] = useState<Array<{ x1: number; y1: number; x2: number; y2: number; off: boolean; key: string }>>([]);
  const [size, setSize] = useState({ width: 0, height: 0 });
  const [tick, setTick] = useState(0);
  useEffect(() => {
    const element = container.current;
    if (!element) return;
    const redraw = () => setTick((value) => value + 1);
    const observer = new ResizeObserver(redraw);
    observer.observe(element);
    element.addEventListener('scroll', redraw);
    window.addEventListener('resize', redraw);
    return () => {
      observer.disconnect();
      element.removeEventListener('scroll', redraw);
      window.removeEventListener('resize', redraw);
    };
  }, [container]);
  useLayoutEffect(() => {
    const element = container.current;
    if (!element) return;
    const box = element.getBoundingClientRect();
    setSize({ width: element.scrollWidth, height: element.scrollHeight });
    const next = [];
    for (const move of moves) {
      const card = element.querySelector(`[data-testid="scrap"][data-id="${CSS.escape(move.scrapId)}"]`);
      const pile = element.querySelector(`[data-pile-name="${CSS.escape(move.pile)}"] h3, [data-pile-name="${CSS.escape(move.pile)}"] .bench__pileHead`);
      if (!card || !pile) continue;
      const from = card.getBoundingClientRect();
      const to = pile.getBoundingClientRect();
      const right = to.left > from.left;
      next.push({
        key: move.scrapId,
        off: move.off,
        x1: (right ? from.right : from.left) - box.left + element.scrollLeft,
        y1: from.top + from.height / 2 - box.top + element.scrollTop,
        x2: to.left + to.width / 2 - box.left + element.scrollLeft,
        y2: to.bottom - box.top + element.scrollTop + 2,
      });
    }
    setLines(next);
  }, [container, moves, tick]);
  if (lines.length === 0) return null;
  return (
    <svg className="tidy__arrows" data-testid="tidy-arrows" width={size.width} height={size.height} aria-hidden="true">
      <defs>
        <marker id="tidy-head" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="8" markerHeight="8" orient="auto-start-reverse">
          <path d="M 0 0 L 10 5 L 0 10 z" fill="var(--petrol)" />
        </marker>
      </defs>
      {lines.map((line) => {
        const bend = Math.max(40, Math.abs(line.x2 - line.x1) / 3);
        return (
          <path
            key={line.key}
            data-testid="tidy-arrow"
            className={line.off ? 'tidy__arrow tidy__arrow--off' : 'tidy__arrow'}
            d={`M ${line.x1} ${line.y1} C ${line.x1 + (line.x2 > line.x1 ? bend : -bend)} ${line.y1}, ${line.x2} ${line.y2 + bend}, ${line.x2} ${line.y2}`}
            markerEnd="url(#tidy-head)"
          />
        );
      })}
    </svg>
  );
}
