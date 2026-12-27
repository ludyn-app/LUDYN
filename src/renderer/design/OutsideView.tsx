import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { ApiCallError, type ApiClient } from '../api.ts';
import { getLocale, t, type MessageKey } from '../i18n.ts';
import { bodyOfDiff, differingLines, diskTextOf, shownSides, SIDES_FROM } from './outside-view.ts';
import { redraftBlocks, type DiffLine } from './redraft-view.ts';

// The middle of the doc page while a chapter was changed outside LUDYN or has a git conflict. No vermilion: both are
// choices between ways. No read or write switch meanwhile: a conflict is edited only through 我來合併; a change outside
// is settled first. The merge editor itself is not made yet: a plain editor with Save and Cancel stands in, saying
// beforehand when the joined text would be refused.

export type Settled = 'ours' | 'theirs' | 'merge';

interface Sides {
  ours: string;
  theirs: string;
  both: string;
  cannotUse: { ours: string | null; theirs: string | null; both: string | null };
  diskHash: string;
}

const WHY: Record<string, MessageKey> = { invalid_text: 'say.design.cannotUse.invalid_text', conflict_markers: 'say.design.cannotUse.conflict_markers' };
/** In the merge editor: about the joined text, not "this side", and how to make it saveable. */
const MERGE_WHY: Record<string, MessageKey> = { invalid_text: 'say.design.mergeRefused.invalid_text', conflict_markers: 'say.design.mergeRefused.conflict_markers' };
/** Conflict markers at the start of a line: the file as it is still has them (when LUDYN could not split the sides). */
const MARKERS = /^(<{7}|={7}|>{7})/m;

export function OutsideView({ client, projectId, chapterId, conflict, outsideDiff, diskHash, onChanged, onSettled }: { client: ApiClient; projectId: string; chapterId: string; conflict: boolean; outsideDiff: DiffLine[]; diskHash: string | undefined; onChanged: () => void; onSettled: (used: Settled) => void }) {
  const [source, setSource] = useState<{ kind: 'git'; commit: string; author: string; at: string } | { kind: 'unknown' } | null>(null);
  const [sides, setSides] = useState<Sides | null | 'none'>(null);
  const [side, setSide] = useState<'ours' | 'theirs'>('ours');
  const [merging, setMerging] = useState<string | null>(null);
  // The merge editor's save was refused: the reason stays above the editor; the text stays.
  const [notSaved, setNotSaved] = useState<string | null>(null);
  const [failure, setFailure] = useState<string | null>(null);
  const [width, setWidth] = useState(0);
  const ref = useRef<HTMLDivElement | null>(null);

  useLayoutEffect(() => {
    const node = ref.current;
    if (!node) return;
    const measure = () => setWidth(node.clientWidth);
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(node);
    return () => observer.disconnect();
  }, []);
  useEffect(() => {
    setFailure(null);
    setMerging(null);
    setNotSaved(null);
    if (conflict) {
      setSides(null);
      // No whole conflict to split: core answers no_conflict, and only 我來合併 is left.
      void client
        .getDesignConflict(projectId, chapterId)
        .then(setSides)
        .catch(() => setSides('none'));
    } else
      void client
        .getDesignChangeSource(projectId, chapterId)
        .then((read) => setSource(read.source))
        .catch(() => setSource({ kind: 'unknown' }));
  }, [client, projectId, chapterId, conflict, diskHash]);

  const run = async (action: () => Promise<unknown>, after: () => void) => {
    setFailure(null);
    try {
      await action();
      after();
    } catch (error) {
      setFailure(error instanceof ApiCallError && WHY[error.code] ? t(WHY[error.code]!) : error instanceof Error ? error.message : String(error));
    }
  };
  const settle = (text: string, used: Settled) => {
    const hash = sides && sides !== 'none' ? sides.diskHash : diskHash;
    if (!hash) return;
    if (used === 'merge') {
      setNotSaved(null);
      void client
        .settleDesignConflict(projectId, chapterId, hash, text)
        .then(() => (setMerging(null), onSettled(used), onChanged()))
        .catch((error) => (error instanceof ApiCallError && MERGE_WHY[error.code] ? setNotSaved(error.code) : setFailure(error instanceof Error ? error.message : String(error))));
      return;
    }
    void run(
      () => client.settleDesignConflict(projectId, chapterId, hash, text),
      () => (setMerging(null), onSettled(used), onChanged()),
    );
  };

  if (merging !== null) {
    // Said beforehand when the joined text would be refused as it is: core's judgement of the joined sides, or, when
    // LUDYN could not split them, markers still in the file as it is.
    const beforehand = sides && sides !== 'none' ? sides.cannotUse.both : sides === 'none' && MARKERS.test(diskTextOf(outsideDiff)) ? 'conflict_markers' : null;
    const reason = notSaved ?? beforehand;
    return (
      <div className="dout" ref={ref} data-testid="design-merge">
        <div className="drd__strip" role="status" data-testid="design-merge-head">
          <b>{t('do.design.mergeMyself')}</b>
          <div>{sides === 'none' ? t('say.design.mergeRaw') : t('say.design.mergeJoined')}</div>
          {reason && MERGE_WHY[reason] && (
            <div className="drd__note" data-testid="design-merge-refused" data-saved={notSaved ? 'false' : undefined}>
              <span>
                {notSaved && <b>{t('say.design.notSaved')}</b>}
                {t(MERGE_WHY[reason]!, { code: chapterId })}
              </span>
            </div>
          )}
        </div>
        <textarea className="ddoc__write dout__merge" data-testid="design-merge-text" aria-label={t('do.design.mergeMyself')} value={merging} onChange={(event) => setMerging(event.target.value)} />
        <div className="drd__end">
          <button type="button" className="dbtn" data-testid="design-merge-cancel" onClick={() => setMerging(null)}>
            {t('do.cancel')}
          </button>
          {/* In the editor only one step is left, so Save is the vermilion one. */}
          <button type="button" className="button button--primary" data-testid="design-merge-save" onClick={() => settle(merging, 'merge')}>
            {t('do.save')}
          </button>
        </div>
        {failure && <div className="dsay dq__fail" data-testid="design-outside-failure">{failure}</div>}
      </div>
    );
  }

  if (!conflict) {
    const blocks = redraftBlocks(bodyOfDiff(outsideDiff), []);
    return (
      <div className="dout" ref={ref} data-testid="design-outside">
        <div className="drd__strip" role="status">
          <b>{t('say.design.changedOutsideTitle')}</b>
          <div data-testid="design-outside-source">{source?.kind === 'git' ? t('say.design.fromGit', { commit: source.commit, author: source.author, time: new Date(source.at).toLocaleString(getLocale(), { dateStyle: 'medium', timeStyle: 'short' }) }) : source ? t('say.design.unknownSource') : ' '}</div>
          <div className="dsay drd__ink">{t('say.design.settleFirst')}</div>
          <div className="drd__row">
            <button type="button" className="dbtn" data-testid="design-adopt-outside" onClick={() => void run(() => client.adoptDesignOutside(projectId, chapterId), onChanged)}>
              {t('do.design.adoptOutside')}
            </button>
            <button type="button" className="dbtn" data-testid="design-revert-outside" onClick={() => void run(() => client.revertDesignOutside(projectId, chapterId), onChanged)}>
              {t('do.design.revertOutside')}
            </button>
          </div>
        </div>
        {failure && <div className="dsay dq__fail" data-testid="design-outside-failure">{failure}</div>}
        <div className="drd__body" data-testid="design-outside-diff">
          <div className="dsay">{t('say.design.outsideDiffNote')}</div>
          {blocks.map((block, index) =>
            block.kind === 'heading' ? (
              block.level === 1 ? null : <h3 key={index}>{block.text}</h3>
            ) : block.kind === 'text' ? (
              <p key={index}>{block.text}</p>
            ) : (
              <div key={index} className="drd__chg" data-testid="design-outside-change">
                {block.gone.length > 0 && <div className="drd__del">{block.gone.map((line, at) => <div key={at} data-blank={line.trim() === '' || undefined}>{line || ' '}</div>)}</div>}
                {block.added.length > 0 && <div className="drd__ins">{block.added.map((line, at) => <div key={at} data-blank={line.trim() === '' || undefined}>{line || ' '}</div>)}</div>}
              </div>
            ),
          )}
        </div>
      </div>
    );
  }

  if (sides === 'none') {
    const raw = diskTextOf(outsideDiff);
    return (
      <div className="dout" ref={ref} data-testid="design-conflict" data-split="false">
        <div className="drd__strip" role="status">
          <b>{t('say.design.gitConflictTitle')}</b>
          <div>{t('say.design.cannotSplit')}</div>
          <div className="drd__row">
            <button type="button" className="dbtn" data-testid="design-merge-open" onClick={() => setMerging(raw)}>
              {t('do.design.mergeMyself')}
            </button>
          </div>
        </div>
        <pre className="dout__raw" tabIndex={0} data-testid="design-conflict-raw">
          {raw}
        </pre>
      </div>
    );
  }

  const two = width >= SIDES_FROM;
  const lines = sides ? shownSides(sides.ours, sides.theirs) : null;
  const differ = lines ? { ours: differingLines(lines.ours, lines.theirs), theirs: differingLines(lines.theirs, lines.ours) } : null;
  const pane = (which: 'ours' | 'theirs') =>
    sides &&
    lines &&
    differ && (
      <div key={which} className="drd__pane" data-testid="design-conflict-side" data-side={which}>
        {/* One side at a time: the switch stands where the side's name would be (a line saved at 860 x 540). */}
        {two ? <div className="drd__colhead">{which === 'ours' ? t('name.design.ours') : t('name.design.theirs')}</div> : <div className="drd__row"><span className="dseg" role="group">
            {(['ours', 'theirs'] as const).map((which) => (
              <button key={which} type="button" aria-pressed={side === which} data-testid={`design-conflict-pick-${which}`} onClick={() => setSide(which)}>
                {which === 'ours' ? t('name.design.ours') : t('name.design.theirs')}
              </button>
            ))}
          </span></div>}
        <div className="drd__txt" tabIndex={0}>
          {lines[which].map((line, index) => (
            <div key={index} className="dout__line" data-differs={differ[which].has(index)}>
              {line || ' '}
            </div>
          ))}
        </div>
        <div className="dout__foot">
          <button type="button" className="dbtn" data-testid={which === 'ours' ? 'design-use-ours' : 'design-use-theirs'} disabled={sides.cannotUse[which] !== null} onClick={() => settle(sides[which], which)}>
            {which === 'ours' ? t('do.design.useOurs') : t('do.design.useTheirs')}
          </button>
          {sides.cannotUse[which] !== null && WHY[sides.cannotUse[which]!] && <span className="dsay drd__ink">{t(WHY[sides.cannotUse[which]!]!)}</span>}
        </div>
      </div>
    );
  return (
    <div className="dout" ref={ref} data-testid="design-conflict" data-split="true">
      {two ? (
        <div className="drd__strip" role="status">
          <b>{t('say.design.gitConflictTitle')}</b>
          <div className="dsay drd__ink">{t('say.design.conflictBlocks')}</div>
          <div className="drd__row">
            <button type="button" className="dbtn" data-testid="design-merge-open" disabled={!sides} onClick={() => sides && setMerging(sides.both)}>
              {t('do.design.mergeMyself')}
            </button>
            <span className="dsay drd__ink">{t('say.design.mergeNote')}</span>
          </div>
        </div>
      ) : (
        // One side at a time (narrow): the explanation folds under its title, one line, so the texts keep at least 96
        // px at a real 860. Open, it says all the same.
        <div className="drd__strip drd__strip--short" role="status">
          <details className="drd__fold" data-testid="design-conflict-explain">
            <summary>
              <b>{t('say.design.gitConflictTitle')}</b>
            </summary>
            <div className="dsay drd__ink">{t('say.design.conflictBlocks')}</div>
            <div className="dsay drd__ink">{t('say.design.mergeNote')}</div>
          </details>
          <button type="button" className="dbtn" data-testid="design-merge-open" disabled={!sides} onClick={() => sides && setMerging(sides.both)}>
            {t('do.design.mergeMyself')}
          </button>
        </div>
      )}
      {failure && <div className="dsay dq__fail" data-testid="design-outside-failure">{failure}</div>}
      <div className="drd__three">{two ? [pane('ours'), pane('theirs')] : pane(side)}</div>
    </div>
  );
}

/** The note after a conflict was settled: which side was used, the next step, and a way to the Git page. */
export function SettledNote({ used, onOpenGit }: { used: Settled; onOpenGit?: () => void }) {
  return (
    <div className="drd__note" role="status" data-testid="design-settled">
      <b>{used === 'theirs' ? t('say.design.usedTheirs') : used === 'merge' ? t('say.design.mergedSaved') : t('say.design.usedOurs')}</b>
      <div>{t('say.design.finishMerge')}</div>
      {onOpenGit && (
        <div className="drd__row">
          <button type="button" className="dbtn" data-testid="design-to-git" onClick={onOpenGit}>
            {t('do.design.toGit')}
          </button>
        </div>
      )}
    </div>
  );
}
