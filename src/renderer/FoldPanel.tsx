import { useEffect, useState } from 'react';
import { CLI_IDS, type CliId } from '../shared/api-types.ts';
import { FOLD_MAX, FOLD_MIN, type FoldGroup, type FoldProposal } from '../shared/fold.ts';
import { sourceText } from '../shared/source-text.ts';
import type { ApiClient } from './api.ts';
import type { LiveData } from './data.ts';
import { t, type MessageKey } from './i18n.ts';
import { RawDetails } from './RoundTablePanel.tsx';
import { CLI_NAME, Dialog, failureText } from './ui.tsx';
import { useCoversPlay } from './play-cover.ts';

// "Ask crew to fold these together" (請隊員整併): the fold basket's bar (the Shelf's lesson list), the dialog that
// starts it, and the proposal panel beside the map. Nothing here changes a lesson until "Apply".

export const basketFits = (count: number) => count >= FOLD_MIN && count <= FOLD_MAX;

/** The button that sends the basket, and why it cannot be pressed (on the map and above the list). */
export function AskToFold({ count, onAsk, testId }: { count: number; onAsk(): void; testId: string }) {
  const fits = basketFits(count);
  return (
    <>
      <button className="button button--primary" data-testid={testId} disabled={!fits} title={fits ? undefined : t('say.fold.pickRange', { min: FOLD_MIN, max: FOLD_MAX })} onClick={onAsk}>
        {t('do.fold.ask')}
      </button>
      {!fits && count > 0 && <span className="board__small" data-testid={`${testId}-why`}>{t('say.fold.pickRange', { min: FOLD_MIN, max: FOLD_MAX })}</span>}
    </>
  );
}

export function FoldDialog({ client, data, projectId, lessonIds, onStarted, onClose }: { client: ApiClient; data: LiveData; projectId: string; lessonIds: string[]; onStarted(proposal: FoldProposal): void; onClose(): void }) {
  const installed = (cli: CliId) => data.clis.find((item) => item.id === cli)?.available ?? false;
  const [cli, setCli] = useState<CliId>(CLI_IDS.find((one) => installed(one)) ?? 'claude-code');
  const [problem, setProblem] = useState<string | null>(null);
  return (
    <Dialog title={t('do.fold.ask')} onClose={onClose} testId="fold-dialog">
      <p className="board__small">{t('say.fold.basket', { count: lessonIds.length })}</p>
      <label className="board__field">
        <span>{t('name.tidy.cli')}</span>
        <select className="input" data-testid="fold-cli" value={cli} onChange={(event) => setCli(event.target.value as CliId)}>
          {CLI_IDS.map((one) => (
            <option key={one} value={one} disabled={!installed(one)}>
              {CLI_NAME[one]}
              {installed(one) ? '' : ` (${t('say.rt.notInstalled')})`}
            </option>
          ))}
        </select>
      </label>
      <p className="board__small" data-testid="fold-estimate">{t('say.fold.estimate', { cli: CLI_NAME[cli] })}</p>
      {problem && <p className="board__problem" role="alert">{problem}</p>}
      <button className="button button--primary" data-testid="fold-start" disabled={!basketFits(lessonIds.length)} onClick={() => void client.startFold(projectId, { lessonIds, cli }).then(onStarted).catch((error) => setProblem(failureText(error)))}>
        {t('do.fold.ask')}
      </button>
    </Dialog>
  );
}

/** Small marks that say which original something came from: ①②③…, matching the left side's list. */
const mark = (index: number) => String.fromCharCode(0x2460 + index);

interface Edit {
  ticked: boolean;
  claim: string;
  detail: string;
}

export function FoldPanel({ client, proposal, onChanged, onClose }: { client: ApiClient; proposal: FoldProposal; onChanged(proposal: FoldProposal): void; onClose(): void }) {
  // It lies over the play window's page: the play window pauses while it is open.
  useCoversPlay();
  const [edits, setEdits] = useState<Edit[]>([]);
  const [problem, setProblem] = useState<string | null>(null);
  // Only a new proposal, or its groups arriving, resets what the user typed (not every refresh of the same proposal).
  // Once applied, a group shows the words it was applied with.
  useEffect(() => setEdits(proposal.groups.map((group) => { const done = proposal.applied.find((entry) => entry.group === group.index); return { ticked: true, claim: done?.claim ?? group.claim, detail: done?.detail ?? group.detail }; })), [proposal.id, proposal.groups.length, proposal.applied.length]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => {
    if (proposal.state === 'ready') void client.foldSeen(proposal.id).catch(() => {});
  }, [client, proposal.id, proposal.state]);
  const act = (work: Promise<FoldProposal>) => void work.then(onChanged).catch((error) => setProblem(failureText(error)));
  const claimOf = (lessonId: string) => proposal.groups.flatMap((group) => group.originals).find((original) => original.id === lessonId)?.claim ?? lessonId;
  const open = proposal.state === 'ready';
  return (
    <aside className="sidepanel foldpanel" data-testid="fold-panel" data-state={proposal.state} aria-label={t('name.fold.proposal')}>
      <header className="sidepanel__head">
        <h2>{t('name.fold.proposal')}</h2>
        <button className="button button--quiet" data-testid="fold-close" onClick={onClose}>
          {t('do.close')}
        </button>
      </header>
      {proposal.state === 'running' && <p className="board__small" data-testid="fold-running">{t('say.fold.running')}</p>}
      {proposal.state === 'failed' && (
        <>
          <p className="board__problem" data-testid="fold-failed">{t('say.tidy.state.failed')}</p>
          {proposal.error && <RawDetails text={proposal.error} />}
        </>
      )}
      {proposal.touchedProject && <p className="board__chip board__chip--alert">{t('say.rt.touched')}</p>}
      {proposal.dropped > 0 && <p className="board__small" data-testid="fold-dropped">{t('say.fold.dropped', { count: proposal.dropped })}</p>}
      {/* Undone: said as it is; the panel does not move on to another proposal or lesson. */}
      {proposal.state === 'undone' && <p className="board__small" data-testid="fold-undone">{t('say.tidy.state.undone')}</p>}
      {proposal.groups.map((group, index) => (
        <FoldGroupView
          key={group.index}
          group={group}
          edit={edits[index]}
          open={open}
          applied={proposal.applied.some((entry) => entry.group === group.index)}
          onEdit={(next) => setEdits((current) => current.map((edit, at) => (at === index ? { ...edit, ...next } : edit)))}
        />
      ))}
      {proposal.apart.length > 0 && (
        <ul className="foldpanel__apart" data-testid="fold-apart">
          {proposal.apart.map((item) => (
            <li key={item.id} className="board__small">
              <strong>{item.claim}</strong> · {t('say.fold.apart', { reason: item.why })}
            </li>
          ))}
        </ul>
      )}
      {proposal.notes.map((note, index) => {
        const [code, value = ''] = note.split(':');
        const key = code === 'changed' ? 'say.fold.notAppliedChanged' : code === 'gone' ? 'say.fold.notAppliedGone' : code === 'new-changed' ? 'say.fold.notUndone' : code === 'original-changed' ? 'say.fold.originalNotRestored' : null;
        return key ? (
          <p key={index} className="board__warning" data-testid="fold-note" data-code={code}>
            {t(key as MessageKey, { claim: claimOf(value) })}
          </p>
        ) : null;
      })}
      {problem && <p className="board__problem" role="alert">{problem}</p>}
      <div className="board__row foldpanel__actions">
        {open && proposal.groups.length > 0 && (
          <button
            className="button button--primary"
            data-testid="fold-apply"
            disabled={!edits.some((edit) => edit.ticked) || edits.some((edit) => edit.ticked && edit.claim.trim() === '')}
            onClick={() => act(client.applyFold(proposal.id, edits.flatMap((edit, index) => (edit.ticked ? [{ index: proposal.groups[index]!.index, claim: edit.claim, detail: edit.detail }] : []))))}
          >
            {t('do.fold.apply')}
          </button>
        )}
        {(open || proposal.state === 'failed') && (
          <button className="button" data-testid="fold-dismiss" onClick={() => act(client.dismissFold(proposal.id))}>
            {t('do.fold.dismiss')}
          </button>
        )}
        {proposal.state === 'applied' && proposal.applied.length > 0 && (
          <button className="button" data-testid="fold-undo" onClick={() => act(client.undoFold(proposal.id))}>
            {t('do.fold.undo')}
          </button>
        )}
      </div>
    </aside>
  );
}

function FoldGroupView({ group, edit, open, applied, onEdit }: { group: FoldGroup; edit: Edit | undefined; open: boolean; applied: boolean; onEdit(next: Partial<Edit>): void }) {
  if (!edit) return null;
  return (
    <section className="board__section foldpanel__group" data-testid="fold-group" data-applied={applied}>
      <label className="board__row">
        {open ? <input type="checkbox" data-testid="fold-check" checked={edit.ticked} onChange={() => onEdit({ ticked: !edit.ticked })} /> : <span aria-hidden="true">{applied ? '✓' : '·'}</span>}
        <strong>{t('say.fold.groupLabel')}</strong>
      </label>
      {group.why && <p className="board__small foldpanel__why">{group.why}</p>}
      {open && <p className="board__small" data-testid="fold-will-make">{t('say.fold.willMake')}</p>}
      {open && group.originals.some((original) => original.trust === 'disputed') && <p className="board__warning" data-testid="fold-disputed">{t('say.fold.disputed')}</p>}
      <div className="foldpanel__split">
        <ol className="foldpanel__originals" data-testid="fold-originals">
          {group.originals.map((original, index) => (
            <li key={original.id} className="board__version">
              <p className="board__text">
                <span className="foldpanel__mark">{mark(index)}</span> {original.claim}
              </p>
              <p className="board__small">
                <span className="board__chip">{t(`name.shelf.trust.${original.trust}` as MessageKey)}</span> {original.authorKind === 'member' ? original.authorName : t('name.team.you')} · {t('name.shelf.sources')} {original.sources}
              </p>
              {original.promoted && <p className="board__small board__warning" data-testid="fold-promoted">{t('say.fold.promoted')}</p>}
            </li>
          ))}
        </ol>
        <div className="foldpanel__new">
          <textarea className="input" data-testid="fold-claim" rows={2} maxLength={200} readOnly={!open} value={edit.claim} onChange={(event) => onEdit({ claim: event.target.value.replace(/\n/g, ' ') })} />
          <textarea className="input" data-testid="fold-detail" rows={5} maxLength={1500} readOnly={!open} value={edit.detail} onChange={(event) => onEdit({ detail: event.target.value })} />
          {group.anchors.length > 0 && (
            <p className="board__small" data-testid="fold-anchors">
              {group.anchors.map((anchor) => `${t(`name.shelf.anchor.${anchor.type}` as MessageKey, { value: anchor.value })} ${anchor.from.map(mark).join('')}`).join(' · ')}
            </p>
          )}
          <h4>{t('name.shelf.sources')}</h4>
          <ul className="board__small" data-testid="fold-sources">
            {group.sources.map((source, index) => (
              <li key={index}>
                {sourceText(t(`name.shelf.source.${source.kind}` as MessageKey), source.ref)}
                {source.range && `#L${source.range.from}-L${source.range.to}`} {source.from.map(mark).join('')}
              </li>
            ))}
          </ul>
        </div>
      </div>
    </section>
  );
}
