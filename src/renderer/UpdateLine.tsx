import { type ReactNode, useCallback, useEffect, useRef, useState } from 'react';
import type { AwaySpell } from '../shared/api-types.ts';
import type { NewVersion, UpdateState } from '../shared/updates.ts';
import { plainNotes } from '../shared/release-notes.ts';
import type { ApiClient } from './api.ts';
import type { LiveData } from './data.ts';
import { getLocale, t } from './i18n.ts';
import { Dialog } from './ui.tsx';

// Updating LUDYN itself in the window: a line on My Desk that asks whether to take a new version, with what it changes;
// once downloaded, a line with "Restart and update"; and one Windows notification for each version. The same lines are
// under 設定 › LUDYN › 關於 (UpdateBlock.tsx). No status bar, no percentage, no "blocked" mark anywhere else. Pressed while
// members are running, "Restart and update" first says how many and that their turn is cut off; nothing is downloaded
// or restarts on its own.

const NONE: UpdateState = { offer: null, ready: null, reinstall: null, failedApply: null, tell: null, check: null };

/** The update as it stands, kept current by "update.changed". */
export function useUpdate(client: ApiClient | null, data: LiveData): UpdateState {
  const [view, setView] = useState<UpdateState>(NONE);
  const asked = useRef(0);
  const load = useCallback(() => {
    // Changes come close together: only the last answer counts.
    const mine = ++asked.current;
    void client?.updateState().then((now) => mine === asked.current && setView(now)).catch(() => {});
  }, [client]);
  useEffect(load, [load]);
  useEffect(() => data.onEvent((event) => event.topic === 'update.changed' && load()), [data, load]);
  return view;
}

const CALL_ID = 'update';

/**
 * One notification for each version: by the settings for notifications, and while the user is away only once they are back
 * (it can wait, like a finished turn). Pressed, it opens My Desk, where the line is; it never downloads or restarts anything.
 */
export function useUpdateCall(client: ApiClient | null, data: LiveData, away: AwaySpell | null | undefined, onOpenDesk: () => void): void {
  const view = useUpdate(client, data);
  const { tell } = view;
  const wanted = data.setting<boolean>('call.notification') && data.setting<string>('call.when') !== 'never';
  const open = useRef(onOpenDesk);
  open.current = onOpenDesk;
  const words = view.offer?.version === tell ? 'say.update.offer' : view.ready?.version === tell ? 'say.update.ready' : 'say.update.reinstall';
  useEffect(() => {
    // `undefined`: not known yet whether the user is away.
    if (!client || !data.ready || tell === null || away !== null) return;
    void client.updateTold(tell).then(
      ({ first }) => {
        if (first && wanted) void window.ludynShell.showCall({ id: CALL_ID, title: t(words, { version: tell }), body: '', actions: [] });
      },
      () => undefined,
    );
  }, [client, data.ready, tell, away, wanted, words]);
  useEffect(() => window.ludynShell.onCallAnswered((id) => id === CALL_ID && open.current()), []);
}

/** The version the user said yes to, while it is on its way. */
const coming = (view: UpdateState) => (view.check?.newer && view.check.newer.why !== 'failed_before' ? view.check.newer : null);

/** What of it is on My Desk: a version 先不要 was pressed for is only under 關於. */
export const onDesk = (view: UpdateState): UpdateState => (view.offer?.later ? { ...view, offer: null } : view);

/** How many lines the update puts on My Desk (for the counts). */
export const updateLines = (view: UpdateState) => [onDesk(view).offer, coming(view), view.ready, view.reinstall, view.failedApply].filter(Boolean).length;

function Line({ words, testId, children, ...rest }: { words: string; testId: string; children?: ReactNode; 'data-version'?: string; 'data-reason'?: string }) {
  return (
    <li className="deskitem desk__update" data-testid={testId} {...rest}>
      <span className="desk__sign" aria-hidden="true">
        ⬆
      </span>
      <span className="board__grow">{words}</span>
      {children}
    </li>
  );
}

/** What a version changes, in the language of the window; if that one is missing, the one there is. Plain text. */
const notesOf = ({ notes }: NewVersion) => plainNotes(notes?.[getLocale()] || notes?.['zh-TW'] || notes?.en || '');
const hasNotes = (one: NewVersion) => Boolean(notesOf(one)) || one.yours.length > 0;

/** `desk`: on My Desk, where a version on its way has its line too (關於 says that in its own words). */
export function UpdateLines({ client, view, desk = false, onFail }: { client: ApiClient; view: UpdateState; desk?: boolean; onFail(error: unknown): void }) {
  const [asking, setAsking] = useState<number | null>(null);
  const [reading, setReading] = useState(false);
  const { offer, ready } = view;
  // Never both at once (update.ts state()), but for one put off: its line is the first.
  const about = offer ?? ready;
  const onWay = desk ? coming(view) : null;
  const restart = (confirmed: boolean) =>
    void client
      .applyUpdate(confirmed)
      .then((answer) => {
        if ('needsConfirm' in answer) setAsking(answer.running);
        else setAsking(null);
      })
      .catch(onFail);
  const go = () => (offer ? void client.downloadUpdate(offer.version).catch(onFail) : restart(false));
  const notNow = () => offer && !offer.later && void client.updateLater(offer.version).catch(onFail);
  const goWords = t(offer ? 'do.update.download' : 'do.update.restart');
  const read = about && hasNotes(about) && (
    <button className="button" data-testid="update-notes-open" onClick={() => setReading(true)}>
      {t('name.update.notes')}
    </button>
  );
  // On My Desk the first lines are on the paper itself; all of it is under the button.
  const first = desk && about && notesOf(about) && (
    <p className="update__first" data-testid="update-notes-first">
      {notesOf(about)}
    </p>
  );
  return (
    <>
      {offer && (
        <Line words={t('say.update.offer', { version: offer.version })} testId="desk-update-offer" data-version={offer.version}>
          {first}
          {read}
          <button className="button button--primary" data-testid="update-download" onClick={go}>
            {goWords}
          </button>
          {!offer.later && (
            <button className="button" data-testid="update-later" onClick={notNow}>
              {t('do.update.notNow')}
            </button>
          )}
        </Line>
      )}
      {onWay && <Line words={t(onWay.why === 'downloading' ? 'state.update.downloading' : 'say.update.stopped', { version: onWay.version })} testId="desk-update-coming" data-version={onWay.version} />}
      {ready && (
        <Line words={t('say.update.ready', { version: ready.version })} testId="desk-update" data-version={ready.version}>
          {!offer && first}
          {!offer && read}
          <button className="button button--primary" data-testid="update-restart" onClick={() => restart(false)}>
            {t('do.update.restart')}
          </button>
        </Line>
      )}
      {view.failedApply && (
        <Line words={view.failedApply.reason === 'in-use' ? t('say.update.failedInUse') : t('say.update.failedRolledBack', { version: view.failedApply.version })} testId="desk-update-failed" data-reason={view.failedApply.reason}>
          <button className="button" data-testid="update-failed-dismiss" onClick={() => void client.dismissUpdate().catch(onFail)}>
            {t('do.dismiss')}
          </button>
        </Line>
      )}
      {view.reinstall && (
        <Line words={t('say.update.reinstall', { version: view.reinstall.version })} testId="desk-update-reinstall">
          <button className="button button--primary" data-testid="update-page" data-url={view.reinstall.page} onClick={() => window.open(view.reinstall!.page, '_blank', 'noreferrer')}>
            {t('do.update.openPage')}
          </button>
        </Line>
      )}
      {reading && about && hasNotes(about) && (
        <Dialog title={`${t('name.update.notes')}・${about.version}`} onClose={() => setReading(false)} testId="update-notes">
          {notesOf(about) && (
            <p className="update__notes" tabIndex={0} data-testid="update-notes-text">
              {notesOf(about)}
            </p>
          )}
          {about.yours.length > 0 && (
            <>
              <h4 className="update__yourshead">{t('name.update.yours')}</h4>
              <ul className="update__yours" tabIndex={0} data-testid="update-notes-yours">
                {about.yours.map(({ n, words }) => (
                  <li key={n}>{[t('name.fixNote.number', { n }), words].filter(Boolean).join('・')}</li>
                ))}
              </ul>
            </>
          )}
          <div className="board__row">
            <button
              className="button button--primary"
              data-first
              data-testid="update-notes-go"
              onClick={() => {
                setReading(false);
                go();
              }}
            >
              {goWords}
            </button>
            <button
              className="button"
              data-testid="update-notes-close"
              onClick={() => {
                setReading(false);
                notNow();
              }}
            >
              {t('do.update.notNow')}
            </button>
          </div>
        </Dialog>
      )}
      {asking !== null && (
        <Dialog title={t('do.update.restart')} onClose={() => setAsking(null)} testId="update-confirm">
          <p data-testid="update-confirm-text">{t('say.update.running', { count: asking })}</p>
          <div className="board__row">
            <button className="button button--danger" data-testid="update-restart-anyway" onClick={() => restart(true)}>
              {t('do.update.restartAnyway')}
            </button>
            <button className="button" data-testid="update-not-now" onClick={() => setAsking(null)}>
              {t('do.update.notNow')}
            </button>
          </div>
        </Dialog>
      )}
    </>
  );
}
