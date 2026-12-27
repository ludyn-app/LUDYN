import { useCallback, useEffect, useState } from 'react';
import type { ApiClient } from '../api.ts';
import { failureText } from '../failure.tsx';
import type { LiveData } from '../data.ts';
import { t, type MessageKey } from '../i18n.ts';
import { taintLine } from '../PassSlip.tsx';
import type { ArtLicense, ArtSuggestion } from './types.ts';
import './art.css';
import { useSidePanel } from '../PanelColumn.tsx';

// Members' suggestions beside a board (art references, second version). Each card: who and for which quest, the picture
// (the member's own play window screenshot), the source, why, the sites that round had read; 不收 and 收下. A suggestion is
// not on the board until the user takes it (then in 還沒分組); not taken, it never is.

/** The column's width; under 1100 px it goes under the board. */
export const SUGGESTIONS_WIDTH = 320;

const LICENSE_KEY: Record<ArtLicense, MessageKey> = {
  unknown: 'name.art.lic.unknown',
  own: 'name.art.lic.own',
  cc0: 'name.art.lic.cc0',
  ccby: 'name.art.lic.ccby',
  ccbysa: 'name.art.lic.ccbysa',
  ccbync: 'name.art.lic.ccbync',
  bought: 'name.art.lic.bought',
  custom: 'name.art.lic.custom',
};

/** The board's waiting suggestions, read again when core says they changed. */
export function useSuggestions(client: ApiClient, data: LiveData, boardId: string | null): { items: ArtSuggestion[]; reload: () => void } {
  const [items, setItems] = useState<ArtSuggestion[]>([]);
  const reload = useCallback(() => {
    if (!boardId) return setItems([]);
    void client
      .artSuggestions(boardId)
      .then((read) => setItems(read.suggestions))
      .catch(() => setItems([]));
  }, [client, boardId]);
  useEffect(reload, [reload]);
  useEffect(() => data.onEvent((event) => event.topic === 'art.suggestions' && event.id === boardId && reload()), [data, boardId, reload]);
  return { items, reload };
}

export function SuggestionColumn({ client, items, onChanged }: { client: ApiClient; items: ArtSuggestion[]; onChanged(): void }) {
  // Resizable (resizable panels, batch 2).
  const suggestSide = useSidePanel('planning', 'art.suggest', t('name.panel.artSuggest'), 'right', 360);
  // What was just decided, said under where its card was until the next change.
  const [said, setSaid] = useState<{ id: string; taken: boolean } | null>(null);
  const [failure, setFailure] = useState<string | null>(null);
  const decide = async (one: ArtSuggestion, take: boolean) => {
    setFailure(null);
    try {
      if (take) await client.takeArtSuggestion(one.id);
      else await client.refuseArtSuggestion(one.id);
      setSaid({ id: one.id, taken: take });
      onChanged();
    } catch (error) {
      setFailure(failureText(error));
    }
  };
  if (items.length === 0 && !said) return null;
  return (
    <>
    {suggestSide.edge}
    <aside className="sugcol" style={{ width: suggestSide.width }} aria-label={t('name.art.suggestions')} data-testid="art-suggestions">
      <h3 className="sugcol__title">{t('name.art.suggestions')}</h3>
      <p className="sugcol__about">{t('say.art.suggestionsAbout')}</p>
      {said && (
        <p className="sugcol__said" role="status" data-testid="art-suggestion-said" data-taken={said.taken}>
          {said.taken ? t('say.art.taken') : t('say.art.notTaken')}
        </p>
      )}
      {items.map((one) => (
        <SuggestionCard key={one.id} client={client} one={one} onDecide={(take) => void decide(one, take)} />
      ))}
      {failure && (
        <p className="board__problem" role="alert">
          {failure}
        </p>
      )}
    </aside>
    </>
  );
}

function SuggestionCard({ client, one, onDecide }: { client: ApiClient; one: ArtSuggestion; onDecide(take: boolean): void }) {
  const [picture, setPicture] = useState<string | null>(null);
  useEffect(() => {
    let made: string | null = null;
    let alive = true;
    void client
      .artSuggestionPictureUrl(one.id)
      .then((url) => {
        made = url;
        if (alive) setPicture(url);
        else URL.revokeObjectURL(url);
      })
      .catch(() => {});
    return () => {
      alive = false;
      if (made) URL.revokeObjectURL(made);
    };
  }, [client, one.id]);
  return (
    <article className="sugcard" data-testid="art-suggestion" data-suggestion={one.id}>
      <p className="sugcard__who">
        <b>{one.memberName}</b>
        {one.questTitle && <span>{one.questTitle}</span>}
      </p>
      {picture ? <img className="sugcard__picture" src={picture} alt="" data-testid="art-suggestion-picture" /> : <span className="sugcard__picture" />}
      <dl className="sugcard__source">
        <dt>{t('name.art.source')}</dt>
        <dd className="sugcard__url">{one.url}</dd>
        <dt>{t('name.art.site')}</dt>
        <dd>{one.site}</dd>
        <dt>{t('name.art.author')}</dt>
        <dd>{one.author || t('name.art.lic.unknown')}</dd>
        <dt>{t('name.art.licenseField')}</dt>
        <dd>{t(LICENSE_KEY[one.license])}</dd>
      </dl>
      <p className="sugcard__why" data-testid="art-suggestion-why">
        {t('name.art.why')}
        {one.why}
      </p>
      {one.readSites.length > 0 && (
        <p className="pass__taint" data-testid="art-suggestion-read">
          {taintLine(one.readSites)}
        </p>
      )}
      <div className="sugcard__buttons">
        <button type="button" className="button" data-testid="art-suggestion-refuse" onClick={() => onDecide(false)}>
          {t('do.art.dontTake')}
        </button>
        <button type="button" className="button button--primary" data-testid="art-suggestion-take" onClick={() => onDecide(true)}>
          {t('do.desk.accept')}
        </button>
      </div>
    </article>
  );
}
