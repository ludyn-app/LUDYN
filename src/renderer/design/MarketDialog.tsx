import { useEffect, useState } from 'react';
import { localMinute, manualFootnote, marketTable, TO_CHECK, valueText, type ManualValue, type NoteField } from '../../shared/market-cite.ts';
import { MARKET_FIELDS, type MarketCandidate, type MarketField, type MarketGame, type MarketSearchResult, type MarketState } from '../../shared/market.ts';
import { ApiCallError, type ApiClient } from '../api.ts';
import { t } from '../i18n.ts';
import { Dialog, failureText } from '../ui.tsx';
import { troubleLines } from './market-troubles.ts';
import { fieldName, language, lineText, SOURCE } from './market-words.ts';
import { NoContact } from './NoContact.tsx';
import { headingPaths } from './SendToDoc.tsx';
import './market.css';
import { nameUserIn } from '../user-name.ts';

// 查同類遊戲. Nothing is sent while typing; before the first lookup the user reads what is sent and to whom; LUDYN never
// guesses which game is meant; a field without a value says 待查. What goes into the chapter is shown first and written
// only when the user puts it in.

/** Games chosen at once (the number core takes). */
const PICK_MAX = 5;

export function marketFailure(error: unknown): string {
  const why = error instanceof ApiCallError && error.code === 'invalid_title' ? String(error.details?.['why'] ?? '') : '';
  return why === 'secret_like' ? t('say.market.secretLike') : why !== '' ? t('say.market.titleLength') : failureText(error);
}

/** A number the user read somewhere else: where is always asked for. */
export function SourceFields({ url, place, onUrl, onPlace }: { url: string; place: string; onUrl(value: string): void; onPlace(value: string): void }) {
  return (
    <>
      <label className="form__field">
        <span>{t('name.market.page')}</span>
        <input className="input" data-testid="market-note-url" placeholder="https://" maxLength={500} value={url} onChange={(event) => onUrl(event.target.value)} />
      </label>
      <label className="form__field">
        <span>{t('name.market.place')}</span>
        <input className="input" data-testid="market-note-place" value={place} maxLength={200} onChange={(event) => onPlace(event.target.value)} />
      </label>
      <p className="form__hint">{t('say.market.noteNeeds')}</p>
    </>
  );
}

export function MarketDialog({ client, projectId, chapterId, chapterTitle, chapterText, onAskMember, onFillContact, onClose, onPut }: { client: ApiClient; projectId: string; chapterId: string; chapterTitle: string; chapterText: string; onAskMember?: () => void; onFillContact?: () => void; onClose(): void; onPut(): void }) {
  const [state, setState] = useState<MarketState | null>(null);
  const [title, setTitle] = useState('');
  const [asked, setAsked] = useState('');
  const [notice, setNotice] = useState(false);
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState<MarketSearchResult | null>(null);
  const [picked, setPicked] = useState<MarketCandidate[]>([]);
  const [games, setGames] = useState<Record<string, MarketGame>>({});
  const [reading, setReading] = useState<string[]>([]);
  const [manual, setManual] = useState<ManualValue[]>([]);
  const [filling, setFilling] = useState<{ key: string; field: MarketField; value: string; url: string; place: string } | null>(null);
  const [putting, setPutting] = useState(false);
  const [where, setWhere] = useState(-1);
  const [problem, setProblem] = useState<string | null>(null);
  useEffect(() => void client.market().then(setState).catch((error) => setProblem(failureText(error))), [client]);

  const headings = headingPaths(chapterTitle, chapterText);
  const ready = picked.flatMap((one) => (games[one.key] ? [{ ...games[one.key]!, name: games[one.key]!.name || one.name }] : []));
  const preview = putting ? marketTable(ready, manual, language()) : '';

  const search = async (input: { outside?: boolean; retry?: boolean } = {}) => {
    const wanted = title.trim();
    if (wanted === '' || busy) return;
    setBusy(true);
    setProblem(null);
    try {
      setResult(await client.marketSearch({ title: wanted, ...input }));
      setAsked(wanted);
    } catch (error) {
      setResult(null);
      setProblem(marketFailure(error));
    } finally {
      setBusy(false);
    }
  };
  /** 再試一次 of the search: every source once more, and the games already picked that were read without them. */
  const searchAgain = async () => {
    const waiting = picked.filter((one) => games[one.key]?.troubles.some((trouble) => trouble.trouble === 'offline'));
    await search({ outside: true, retry: true });
    for (const one of waiting) await read(one.key, { again: true, retry: true });
  };
  const noContact = state?.sources.some((one) => one.state === 'no_contact') === true;
  // Without a contact nothing is sent, so there is nothing to agree to yet; what this computer knows is still found.
  const start = () => (title.trim() === '' ? undefined : state && !state.agreed && !noContact ? setNotice(true) : void search());
  const agree = async () => {
    try {
      await client.updateSettings('global', { 'market.lookupsAgreed': true });
      setState((before) => before && { ...before, agreed: true });
      setNotice(false);
      await search();
    } catch (error) {
      setProblem(failureText(error));
    }
  };
  const read = async (key: string, input: { again?: boolean; retry?: boolean } = {}) => {
    setReading((before) => [...before, key]);
    setProblem(null);
    try {
      const got = await client.marketGames({ games: [key], title: asked, ...input });
      setGames((before) => ({ ...before, [key]: got.games[0]! }));
    } catch (error) {
      setProblem(marketFailure(error));
    } finally {
      setReading((before) => before.filter((one) => one !== key));
    }
  };
  const toggle = (one: MarketCandidate) => {
    if (picked.some((other) => other.key === one.key)) return setPicked(picked.filter((other) => other.key !== one.key));
    if (picked.length >= PICK_MAX) return;
    setPicked([...picked, one]);
    if (!games[one.key]) void read(one.key);
  };
  const match = async (key: string, steamAppId: string | null) => {
    try {
      await client.marketMatch(key, steamAppId);
      await read(key);
    } catch (error) {
      setProblem(failureText(error));
    }
  };
  const fill = async (game: MarketGame) => {
    if (!filling) return;
    setProblem(null);
    try {
      const note = await client.addMarketNote(projectId, { game: game.name, field: filling.field, value: filling.value, url: filling.url, place: filling.place });
      const footnote = nameUserIn(manualFootnote(note, language()), language());
      setManual((before) => [...before.filter((one) => one.key !== filling.key || one.field !== filling.field), { cite: note.cite, key: filling.key, field: note.field as NoteField, value: note.value, footnote }]);
      setFilling(null);
    } catch (error) {
      setProblem(failureText(error));
    }
  };
  const put = async () => {
    setBusy(true);
    setProblem(null);
    try {
      const done = await client.putMarketInChapter(projectId, chapterId, { text: preview, under: where < 0 ? null : (headings[where]?.path ?? null) });
      if (done.written) return onPut();
      setProblem(t('say.design.changedOutsideTitle'));
    } catch (error) {
      setProblem(failureText(error));
    } finally {
      setBusy(false);
    }
  };

  const searchLines = troubleLines(result?.troubles ?? [], (result?.candidates.length ?? 0) > 0);
  // Said once for the whole dialog: a game below does not repeat it.
  const noConnection = searchLines.some((one) => one.source === 'all');
  const listed = [...(result?.candidates ?? []), ...picked.filter((one) => !result?.candidates.some((other) => other.key === one.key))];
  if (putting)
    return (
      <Dialog key="put" title={t('do.market.put')} onClose={onClose} testId="market-dialog" className="mdialog">
        <div className="form">
          <label className="form__field">
            <span>{t('name.design.sendWhere')}</span>
            <select className="input" data-testid="market-where" value={where} onChange={(event) => setWhere(Number(event.target.value))}>
              <option value={-1}>{t('name.design.endOfChapter')}</option>
              {headings.map((heading, index) => (
                <option key={index} value={index}>
                  {t('name.design.underHeading', { heading: heading.name })}
                </option>
              ))}
            </select>
          </label>
          <label className="form__field">
            <span>{t('name.design.preview')}</span>
            <textarea className="input mdialog__preview" data-testid="market-preview" rows={12} readOnly value={preview} />
          </label>
          {problem && (
            <p className="form__error" role="alert">
              {problem}
            </p>
          )}
          <div className="form__actions">
            <button type="button" className="button" data-testid="market-put-back" onClick={() => setPutting(false)}>
              {t('do.market.back')}
            </button>
            <button type="button" className="button button--primary" data-testid="market-put-in" disabled={busy} onClick={() => void put()}>
              {t('do.design.sendIn')}
            </button>
          </div>
        </div>
      </Dialog>
    );
  return (
    <Dialog key="find" title={t('do.market.lookUp')} onClose={onClose} testId="market-dialog" className="mdialog">
      <div className="form">
        <form className="mdialog__ask" onSubmit={(event) => (event.preventDefault(), start())}>
          <input className="input" data-first data-testid="market-title" aria-label={t('name.market.gameTitle')} placeholder={t('name.market.gameTitle')} maxLength={80} value={title} onChange={(event) => setTitle(event.target.value)} />
          <button type="submit" className="button" data-testid="market-search" disabled={busy || state === null || title.trim() === ''}>
            {busy ? t('state.market.looking') : t('do.market.search')}
          </button>
        </form>
        {noContact && <NoContact onFill={onFillContact} />}
        {notice && (
          <div className="mdialog__notice" role="status" data-testid="market-notice">
            <p>{t('say.market.whatIsSent')}</p>
            <button type="button" className="button button--primary" data-testid="market-agree" onClick={() => void agree()}>
              {t('do.market.agree')}
            </button>
          </div>
        )}
        {state?.sources.some((one) => one.state === 'off') && <p className="form__hint" data-testid="market-off">{t('say.market.trouble.off')}</p>}
        {problem && (
          <p className="form__error" role="alert" data-testid="market-problem">
            {problem}
          </p>
        )}
        {result && (
          <div className="mdialog__said" aria-live="polite">
            {result.local && (
              <p className="form__hint">
                {t('say.market.fromHere')}{' '}
                <button type="button" className="linkish" data-testid="market-outside" disabled={busy} onClick={() => void search({ outside: true })}>
                  {t('do.market.askOutside')}
                </button>
              </p>
            )}
            {searchLines.filter((one) => one.trouble !== 'off' && one.trouble !== 'no_contact').map((one) => (
              <p key={one.source} className="mtrouble" data-testid="market-trouble" data-trouble={one.trouble} data-source={one.source}>
                {lineText(one, result.candidates.length > 0)}{' '}
                <button type="button" className="linkish" data-testid="market-retry" disabled={busy} onClick={() => void searchAgain()}>
                  {t('do.market.retry')}
                </button>
              </p>
            ))}
            {result.candidates.length === 0 && result.troubles.every((one) => one.trouble === 'off') && <p data-testid="market-none">{t('say.market.noGame')}</p>}
          </div>
        )}
        {listed.length > 0 && (
          <fieldset className="form__group mdialog__list">
            <legend>{t('name.market.pick', { n: PICK_MAX })}</legend>
            {listed.map((one) => {
              const on = picked.some((other) => other.key === one.key);
              return (
                <label key={one.key} className="mpick" data-testid="market-candidate" data-key={one.key}>
                  <input type="checkbox" checked={on} disabled={!on && picked.length >= PICK_MAX} onChange={() => toggle(one)} />
                  <b>{one.name}</b>
                  <small>{one.key.startsWith('steam:') ? t('say.market.onlyCheapShark') : one.note}</small>
                </label>
              );
            })}
          </fieldset>
        )}
        {picked.map((one) => {
          const game = games[one.key];
          if (!game) return <p key={one.key} className="form__hint">{reading.includes(one.key) ? t('state.market.looking') : ''}</p>;
          const named = { ...game, name: game.name || one.name };
          return (
            <section key={one.key} className="mgame" data-testid="market-game" data-key={one.key}>
              <h3>{named.name}</h3>
              {troubleLines(game.troubles, game.reads.length > 0).filter((trouble) => !(noConnection && trouble.source === 'all') && trouble.trouble !== 'no_contact').map((trouble) => (
                <p key={trouble.source} className="mtrouble" data-testid="market-trouble" data-trouble={trouble.trouble} data-source={trouble.source}>
                  {lineText(trouble, game.reads)}{' '}
                  {trouble.trouble !== 'off' && (
                    <button type="button" className="linkish" disabled={reading.includes(one.key)} onClick={() => void read(one.key, { again: true, retry: true })}>
                      {t('do.market.retry')}
                    </button>
                  )}
                </p>
              ))}
              {game.steamChoices && (
                <div className="mgame__steam" role="group" aria-label={t('say.market.whichSteam')} data-testid="market-steam">
                  <p>{t('say.market.whichSteam')}</p>
                  {game.steamChoices.map((choice) => (
                    <button key={choice.steamAppId} type="button" className="dbtn" onClick={() => void match(one.key, choice.steamAppId)}>
                      {choice.name}
                    </button>
                  ))}
                  <button type="button" className="dbtn" onClick={() => void match(one.key, null)}>
                    {t('do.market.noneOfThese')}
                  </button>
                </div>
              )}
              <dl>
                {MARKET_FIELDS.map((field) => {
                  const fact = game.facts.find((other) => other.field === field);
                  const own = manual.find((other) => other.key === one.key && other.field === field);
                  const old = game.reads.find((other) => other.cite === fact?.cite)?.old === true;
                  return (
                    <div key={field} data-testid="market-fact" data-field={field} data-state={own ? 'manual' : fact?.state}>
                      <dt>{fieldName(field)}</dt>
                      <dd>{own ? own.value : fact?.state === 'value' ? valueText(field, fact.values, language()) : TO_CHECK[language()]}</dd>
                      <dd className="mgame__from">
                        {own ? (
                          t('name.market.manual')
                        ) : fact?.state === 'value' && fact.source && fact.readAt ? (
                          <span data-old={old}>{`${SOURCE[fact.source]}・${localMinute(fact.readAt)}`}</span>
                        ) : (
                          <>
                            {fact?.source ? (fact.state === 'missing' ? t('say.market.noSuchField', { source: SOURCE[fact.source] }) : '') : t('say.market.noSource')}{' '}
                            <button type="button" className="linkish" data-testid="market-fill" onClick={() => setFilling({ key: one.key, field, value: '', url: '', place: '' })}>
                              {t('do.market.fill')}
                            </button>
                          </>
                        )}
                      </dd>
                      {filling && filling.key === one.key && filling.field === field && (
                        <div className="mgame__fill form" data-testid="market-fill-form">
                          <label className="form__field">
                            <span>{fieldName(field)}</span>
                            <input className="input" autoFocus data-testid="market-note-value" maxLength={200} value={filling.value} onChange={(event) => setFilling({ ...filling, value: event.target.value })} />
                          </label>
                          <SourceFields url={filling.url} place={filling.place} onUrl={(url) => setFilling({ ...filling, url })} onPlace={(place) => setFilling({ ...filling, place })} />
                          <div className="form__actions">
                            <button type="button" className="button" onClick={() => setFilling(null)}>
                              {t('do.cancel')}
                            </button>
                            <button type="button" className="button" data-testid="market-note-save" disabled={filling.value.trim() === '' || (filling.url.trim() === '' && filling.place.trim() === '')} onClick={() => void fill(named)}>
                              {t('do.market.fillIn')}
                            </button>
                          </div>
                        </div>
                      )}
                    </div>
                  );
                })}
              </dl>
            </section>
          );
        })}
        <p className="form__hint">{t('say.market.sources')}</p>
        <div className="form__actions">
          {onAskMember && (
            <button type="button" className="button button--quiet" data-testid="market-ask-member" onClick={onAskMember}>
              {t('do.market.askMember')}
            </button>
          )}
          <button type="button" className="button" onClick={onClose}>
            {t('do.cancel')}
          </button>
          <button type="button" className={notice ? 'button' : 'button button--primary'} data-testid="market-put" disabled={ready.length === 0 || ready.length < picked.length} onClick={() => (setProblem(null), setPutting(true))}>
            {t('do.market.put')}
          </button>
        </div>
      </div>
    </Dialog>
  );
}
