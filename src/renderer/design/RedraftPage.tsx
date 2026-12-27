import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { ApiCallError, type ApiClient } from '../api.ts';
import { t } from '../i18n.ts';
import { PAIR_FROM, redraftBlocks, shortAnswer, THREE_FROM, WHY_BESIDE, WHY_WIDTH } from './redraft-view.ts';
import type { RedraftRead } from './types.ts';
import { SideEdge, useSidePanel } from '../PanelColumn.tsx';
import { clamp } from '../panels.ts';
import { RunBy } from '../numbers/ChapterGoals.tsx';

// "〈隊員〉的改稿：〈章〉". The whole page is the redraft: no chapter list. Each change is a numbered block, what goes struck
// through on hatching with a "−", what comes underlined on mint with a "＋", with the lines no change touched between
// them. "用這份改稿" is the only vermilion while the redraft waits and nothing else is open; "不用" opens a small block
// first. A redraft written against an older version shows the three texts and two ways on, neither vermilion.

/** How long a change lights up after a sentence in "要留意的句子" is clicked (the same 1.6 s as the doc page). */
const FLASH_MS = 1600;

type Pane = 'base' | 'current' | 'redraft';

export function RedraftPage({ client, redraftId, chapterTitle, numbers, onBack, onEdit, onUsed, onChanged, onOpenRun }: { onOpenRun?: (runId: string) => void; client: ApiClient; redraftId: string; chapterTitle: string; numbers: boolean; onBack: () => void; onEdit: (text: string) => void; onUsed: () => void; onChanged: () => void }) {
  // Resizable (resizable panels, batch 2).
  const whySide = useSidePanel('planning', 'doc.why', t('name.panel.docWhy'));
  const [read, setRead] = useState<RedraftRead | null>(null);
  const [failure, setFailure] = useState<string | null>(null);
  const [width, setWidth] = useState(0);
  const [pair, setPair] = useState(false);
  const [openWhy, setOpenWhy] = useState(false);
  const [declining, setDeclining] = useState(false);
  const [tell, setTell] = useState(false);
  const [reason, setReason] = useState('');
  const [pane, setPane] = useState<Pane>('redraft');
  const [flash, setFlash] = useState<number | null>(null);
  const pageRef = useRef<HTMLElement | null>(null);

  useLayoutEffect(() => {
    const node = pageRef.current;
    if (!node) return;
    const measure = () => setWidth(node.clientWidth - 32);
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(node);
    return () => observer.disconnect();
  }, []);
  const load = useCallback(
    () =>
      client
        .getDesignRedraft(redraftId)
        .then(setRead)
        .catch((error) => setFailure(say(error))),
    [client, redraftId],
  );
  useEffect(() => void load(), [load]);

  const act = async (run: () => Promise<unknown>, after: () => void = () => void load()) => {
    setFailure(null);
    try {
      await run();
      after();
    } catch (error) {
      setFailure(say(error));
    }
  };

  const name = read?.memberName ?? '';
  const waiting = read?.state === 'waiting';
  const stale = read !== null && read.threeWay !== null;
  const canUse = waiting && !stale;
  // Side by side and three texts are offered by the content width; the text comes first: when they are on and the
  // why column would leave them too little room, the why column goes behind its button.
  const canPair = width >= PAIR_FROM;
  const canThree = width >= THREE_FROM;
  const pairOn = !stale && pair && canPair;
  // Whether it stays beside is worked out from its minimum, and its width kept to what leaves the text that room:
  // dragging it wider never takes it off the page.
  const whySpec = whySide.state.spec;
  const textNeeds = stale ? (canThree ? THREE_FROM : 0) : pairOn ? PAIR_FROM : 0;
  const besideWhy = width >= WHY_BESIDE && width - 12 - whySpec.min >= textNeeds;
  const whyMax = clamp(width - 12 - Math.max(textNeeds, 360), whySpec.min, whySpec.max);
  const whyWidth = Math.min(whySide.width, whyMax);
  const flagged = new Set((read?.instructionLike ?? []).map((line) => line.trim()));
  const blocks = read?.diff ? redraftBlocks(read.diff, read.changes.filter((change) => change.kind === 'add').map((change) => change.heading ?? '')) : [];
  const basis = (read?.basedOn ?? []).filter((one) => one.state === 'answered' && one.answer !== null);

  // Changed outside first: core does not write and says so; what to do then is step 5's (not designed here), so the
  // page says the chapter was changed outside and stays.
  const use = async () => {
    setFailure(null);
    try {
      const result = await client.acceptDesignRedraft(redraftId);
      if ('outside' in result) setFailure(t('state.design.changedOutside'));
      else onUsed();
    } catch (error) {
      setFailure(say(error));
    }
  };
  const notTaken = () =>
    act(
      () => client.notTakeDesignRedraft(redraftId, tell && reason.trim() !== '' ? reason.trim() : undefined),
      () => (setDeclining(false), setTell(false), setReason(''), void load(), onChanged()),
    );
  const jumpTo = (sentence: string) => {
    const change = blocks.find((block) => block.kind === 'change' && block.added.some((line) => line.includes(sentence.trim())));
    if (!change || change.kind !== 'change') return;
    if (!besideWhy) setOpenWhy(false);
    setFlash(change.n);
    setTimeout(() => document.querySelector(`[data-testid="redraft-change"][data-n="${change.n}"]`)?.scrollIntoView({ block: 'center' }), 50);
    setTimeout(() => setFlash(null), FLASH_MS);
  };

  const addedLine = (line: string, index: number) => (
    <div key={index} data-blank={line.trim() === '' || undefined}>
      {flagged.has(line.trim()) ? (
        <>
          <span className="drd__flagged">{line}</span>
          <span className="drd__flag" data-testid="redraft-flag">
            {t('say.design.instructionLike')}
          </span>
        </>
      ) : (
        line || ' '
      )}
    </div>
  );
  const diffView = (
    <div className="drd__body" data-testid="redraft-diff">
      {blocks.map((block, index) => {
        // The chapter's own title line is in the page title already (as on the doc page's read mode).
        if (block.kind === 'heading') return block.level === 1 && block.text === chapterTitle ? null : <h3 key={index}>{block.text}</h3>;
        if (block.kind === 'text') return <p key={index}>{block.text}</p>;
        const gone = block.gone.length > 0 ? <div className="drd__del">{block.gone.map((line, at) => <div key={at} data-blank={line.trim() === '' || undefined}>{line || ' '}</div>)}</div> : null;
        const added = block.added.length > 0 ? <div className="drd__ins">{block.added.map(addedLine)}</div> : null;
        return (
          <div key={index} className="drd__chg" data-testid="redraft-change" data-n={block.n} data-flash={flash === block.n}>
            <div className="drd__where">
              {t('name.design.changeN', { n: block.n })}
              {block.under !== null && <span>{t('say.design.addedUnder', { heading: block.under })}</span>}
            </div>
            {pairOn ? (
              <div className="drd__pair">
                {gone ?? <div className="drd__none" aria-hidden="true" />}
                {added ?? <div className="drd__none" aria-hidden="true" />}
              </div>
            ) : (
              <>
                {gone}
                {added}
              </>
            )}
            {basis.map((one) => (
              <div key={one.questionId} className="dsay" data-testid="redraft-basis">
                {t('say.design.basis', { n: one.number, answer: shortAnswer(one.answer ?? '') })}
              </div>
            ))}
          </div>
        );
      })}
    </div>
  );

  const paneOf = (which: Pane) => {
    // The texts without their front matter, as the doc page shows a chapter; changed lines marked by core.
    const three = read?.threeWayShown;
    if (!three) return null;
    const text = which === 'base' ? three.base : which === 'current' ? three.current : three.redraft;
    const changed = new Set(which === 'base' ? [] : which === 'current' ? three.changedInCurrent : three.changedInRedraft);
    const label = which === 'base' ? t('name.design.base') : which === 'current' ? t('name.design.now') : t('name.design.redraft');
    return (
      <div key={which} className="drd__pane" data-testid="redraft-pane" data-pane={which}>
        <div className="drd__colhead">{label}</div>
        <div className="drd__txt" tabIndex={0}>
          {text.replace(/\r\n/g, '\n').split('\n').map((line, index) => (
            <div key={index} data-changed={changed.has(index)}>
              {line || ' '}
            </div>
          ))}
        </div>
      </div>
    );
  };
  const panes: Pane[] = ['base', 'current', 'redraft'];
  const threeView = (
    <>
      {!canThree && (
        <div className="drd__row">
          <span className="dseg" role="group">
            {panes.map((which) => (
              <button key={which} type="button" aria-pressed={pane === which} data-testid={`redraft-pane-${which}`} onClick={() => setPane(which)}>
                {which === 'base' ? t('name.design.base') : which === 'current' ? t('name.design.now') : t('name.design.redraft')}
              </button>
            ))}
          </span>
        </div>
      )}
      <div className="drd__three">{canThree ? panes.map(paneOf) : paneOf(pane)}</div>
    </>
  );

  const whyColumn = (full: boolean) =>
    read && (
      <>
      {!full && <SideEdge panel="doc.why" name={t('name.panel.docWhy')} side="right" width={whyWidth} max={whyMax} state={whySide.state} />}
      <aside className={`dcol drd__side ${full ? 'dcol--full' : ''}`} style={full ? undefined : { width: whyWidth }} aria-label={t('name.design.why')} data-testid="redraft-why">
        <div className="drd__row">
          <b>{t('name.design.why')}</b>
          <span className="dsp" />
          {full && (
            <button type="button" className="dbtn" onClick={() => setOpenWhy(false)}>
              {t('do.design.fold')}
            </button>
          )}
        </div>
        <div className="drd__sidebody">
          {read.why !== '' && <p>{read.why}</p>}
          {read.math && (
            <div className="drd__box" data-testid="redraft-math">
              <b>{t('name.design.math')}</b>
              {read.math.formula && <div className="drd__pre">{read.math.formula}</div>}
              {read.math.simulation && (
                <>
                  <RunBy run={read.math.simulation.run} onOpen={onOpenRun} />
                  <div className="dsay">{t('name.design.howRun')}</div>
                  <div className="drd__pre">{read.math.simulation.command}</div>
                  <div className="dsay">{t('name.design.result')}</div>
                  <div className="drd__pre">{read.math.simulation.result}</div>
                  {read.math.simulation.files.length > 0 && <div className="drd__pre">{read.math.simulation.files.join('\n')}</div>}
                </>
              )}
              {read.math.target && <div className="dsay">{t('say.design.mathTarget', { target: read.math.target })}</div>}
              <div className="dsay">{t('say.design.mathOnlyAttached')}</div>
            </div>
          )}
          {read.instructionLike.length > 0 && (
            <div className="drd__box" data-testid="redraft-look-at">
              <b>{t('name.design.toLookAt')}</b>
              {read.instructionLike.map((sentence, index) =>
                stale ? (
                  <div key={index} className="drd__jump">
                    {sentence}
                  </div>
                ) : (
                  <button key={index} type="button" className="drd__jump" data-testid="redraft-jump" onClick={() => jumpTo(sentence)}>
                    {sentence}
                  </button>
                ),
              )}
              <div className="dsay">{t('say.design.instructionLike')}</div>
              <div className="dsay">{t('say.design.listedOnly')}</div>
            </div>
          )}
        </div>
      </aside>
      </>
    );

  const declineBlock = declining && (
    <div className="drd__note" data-testid="redraft-declining">
      <div className="drd__row">
        <button type="button" className="drd__check" aria-pressed={tell} data-testid="redraft-tell" onClick={() => setTell(!tell)}>
          {t('do.design.tellWhy', { name })}
        </button>
        {tell && <input className="dfield" data-testid="redraft-reason" aria-label={t('do.design.tellWhy', { name })} maxLength={500} value={reason} onChange={(event) => setReason(event.target.value)} />}
      </div>
      {tell && <div className="dsay">{t('say.design.tellCost', { name })}</div>}
      <div className="drd__end">
        <button type="button" className="dbtn" data-testid="redraft-decline-cancel" onClick={() => (setDeclining(false), setTell(false), setReason(''))}>
          {t('do.cancel')}
        </button>
        <button type="button" className="dbtn" data-testid="redraft-decline-confirm" disabled={tell && reason.trim() === ''} onClick={() => void notTaken()}>
          {t('do.design.notThis')}
        </button>
      </div>
    </div>
  );
  const staleStrip = waiting && stale && (
    <div className="drd__strip" role="status" data-testid="redraft-stale">
      <b>{t('say.design.olderBase')}</b>
      <div className="drd__row">
        <button type="button" className="dbtn" data-testid="redraft-merge" onClick={() => onEdit(read!.text)}>
          {t('do.design.mergeMyself')}
        </button>
        <button type="button" className="dbtn" data-testid="redraft-redo" disabled={read!.redoSentForCurrent} onClick={() => void act(() => client.redoDesignRedraftOnNew(redraftId))}>
          {t('do.design.redoOnNew', { name })}
        </button>
      </div>
      {read!.redoSentForCurrent && <div className="dsay drd__ink">{t('say.design.redoSent', { name })}</div>}
    </div>
  );
  const goneNote = read?.state === 'not_taken' && (
    <div className="drd__note" data-testid="redraft-not-taken">
      <div className="drd__row">
        <b>{t('state.design.notTaken')}</b>
        <span className="dsp" />
        <button type="button" className="dbtn" data-testid="redraft-reopen" disabled={read.reopenBlocked !== null} onClick={() => void act(() => client.reopenDesignRedraft(redraftId), () => (void load(), onChanged()))}>
          {t('do.design.reopen')}
        </button>
      </div>
      {read.reopenBlocked === 'chapter_changed_since' && <div className="dsay drd__ink">{t('say.design.cannotReopen')}</div>}
    </div>
  );

  const docSection = (
    <section className="dcol drd__doc" data-testid="redraft-doc">
      {declineBlock}
      {staleStrip}
      {goneNote}
      {stale ? threeView : diffView}
    </section>
  );

  return (
    <main className="page dpage" data-testid="redraft-page" data-state={read?.state ?? ''} ref={pageRef}>
      <header className="dpage__head">
        <button type="button" className="dpage__back" aria-label={t('do.cast.back')} data-testid="redraft-back" onClick={onBack}>
          ←
        </button>
        <h2 className="dpage__title" data-testid="redraft-title">
          {t('name.design.redraftOf', { name, chapter: chapterTitle })}
        </h2>
        <span className="dsp" />
        {canUse && (
          <button type="button" className="button" data-testid="redraft-edit" onClick={() => onEdit(read!.text)}>
            {t('do.design.editIt')}
          </button>
        )}
        {waiting && (
          <button type="button" className="button" aria-expanded={declining} data-testid="redraft-decline" onClick={() => setDeclining(!declining)}>
            {t('do.design.notThis')}
          </button>
        )}
        {waiting && (
          <button type="button" className={canUse && !declining ? 'button button--primary' : 'button'} data-testid="redraft-use" disabled={!canUse} onClick={() => void use()}>
            {t('do.design.useRedraft')}
          </button>
        )}
      </header>
      <div className="dpage__sub">
        {!besideWhy && (
          <button type="button" className="dbtn" aria-expanded={openWhy} data-testid="redraft-open-why" onClick={() => setOpenWhy(!openWhy)}>
            {t('name.design.why')}
          </button>
        )}
        {!stale && canPair && (
          <span className="dseg" role="group">
            <button type="button" aria-pressed={!pair} data-testid="redraft-inline" onClick={() => setPair(false)}>
              {t('do.design.inline')}
            </button>
            <button type="button" aria-pressed={pair} data-testid="redraft-pair" onClick={() => setPair(true)}>
              {t('do.design.sideBySide')}
            </button>
          </span>
        )}
        {read?.state === 'not_taken' && (
          <span className="dchip" data-s="draft">
            {t('state.design.notTaken')}
          </span>
        )}
        {numbers && <span className="dchip">{t('name.design.numbers')}</span>}
      </div>
      <div className="dpage__cols">
        {!besideWhy && openWhy ? whyColumn(true) : docSection}
        {besideWhy && whyColumn(false)}
      </div>
      {failure && (
        <p className="dpage__fail" role="alert" data-testid="redraft-failure">
          {failure}
        </p>
      )}
    </main>
  );
}

function say(error: unknown): string {
  if (error instanceof ApiCallError) return error.message;
  return error instanceof Error ? error.message : String(error);
}
