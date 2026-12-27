import { useEffect, useState } from 'react';
import { applyRenewals, cellsOf, giveSource, judgeFigure, localMinute, manualFootnote, renewalsOf, unescapeMarkdown, valueText, type CiteField, type Figure, type Footnote, type NoteField, type Renewal } from '../../shared/market-cite.ts';
import { MARKET_FIELDS, type MarketCite } from '../../shared/market.ts';
import type { ApiClient } from '../api.ts';
import { t } from '../i18n.ts';
import { Dialog, failureText } from '../ui.tsx';
import { daysAgo, fieldName, language, SOURCE, troubleText } from './market-words.ts';
import { marketFailure, SourceFields } from './MarketDialog.tsx';
import type { CitePlace } from './MarketText.tsx';
import { NoContact } from './NoContact.tsx';
import './market.css';
import { nameUserIn } from '../user-name.ts';

// 出處卡. The chapter may have been changed by hand or come with somebody else's project: its footnote is shown, checked
// against what this computer read, and its address is opened only when it is https and belongs to the source it names,
// after the host's name has been shown.

/** The numbers a footnote's mark stands for: in its own cell or sentence, before the mark. */
export function figuresAt(text: string, figures: readonly Figure[], place: CitePlace): Figure[] {
  const line = text.split('\n')[place.line] ?? '';
  return figures.filter((one) => one.line === place.line && one.to <= place.at && one.cites.includes(place.cite) && !/(^|[^\\])\|/.test(line.slice(one.to, place.at)));
}

export function SourceCard({ client, projectId, place, footnote, figures, onClose, onRenew }: { client: ApiClient; projectId: string; place: CitePlace; footnote: Footnote | undefined; figures: readonly Figure[]; onClose(): void; onRenew(): void }) {
  const [known, setKnown] = useState<MarketCite | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const load = () => void client.marketCite(projectId, place.cite).then(setKnown).catch((error) => setProblem(failureText(error)));
  useEffect(load, [client, projectId, place.cite]);
  const spoken = footnote?.language ?? language();
  const here = known?.known === true ? known : null;
  // What this computer read is compared with; without it, what the footnote says.
  const fields: readonly CiteField[] = here?.kind === 'looked_up' ? here.values.map((one) => ({ field: one.field, text: valueText(one.field, one.values, spoken) })) : here?.kind === 'manual' ? [{ field: here.field, text: here.value }] : (footnote?.fields ?? []);
  const differs = known === null || footnote?.kind === 'own' ? [] : figures.flatMap((figure) => {
    const judged = judgeFigure(figure, () => fields);
    return judged.state === 'differs' ? [{ now: figure.text, was: judged.was }] : [];
  });
  const raws = new Map(here?.kind === 'looked_up' ? here.values.map((one) => [one.field as NoteField, one.raw]) : []);
  const source = here?.kind === 'looked_up' ? here.source : (footnote?.source ?? null);
  const manual = footnote?.kind === 'manual';
  const member = here?.kind === 'manual' ? here.memberName : manual && /^(隊員|member )/.test(footnote.from) ? footnote.from.replace(/^(隊員|member )/, '') : null;
  const trust = footnote?.trust ?? 'none';
  const url = trust === 'ok' ? (here && here.url !== '' ? here.url : footnote!.url!) : null;
  const rows: Array<[string, string]> = [];
  if (footnote && footnote.kind !== 'own') {
    rows.push([t('name.market.source'), manual ? t('name.market.manual') : source === 'cheapshark' ? t('say.market.viaCheapShark') : source ? SOURCE[source] : footnote.from]);
    const at = here?.kind === 'looked_up' ? here.readAt : here?.kind === 'manual' ? here.createdAt : null;
    rows.push([t(manual ? 'name.market.filledAt' : 'name.market.readAt'), at ? `${localMinute(at)}（${daysAgo(at)}）` : footnote.when]);
    if (manual) rows.push([t('name.market.filledBy'), member ?? (here ? t('name.market.you') : footnote.from)]);
    else if (here?.kind === 'looked_up') rows.push([t('name.market.readBy'), here.memberName ?? t('name.market.you')]);
    if (footnote.place !== '') rows.push([t('name.market.place'), footnote.place]);
  }
  const seen = async () => {
    try {
      await client.seenMarketNote(projectId, place.cite);
      load();
    } catch (error) {
      setProblem(failureText(error));
    }
  };
  return (
    <Dialog title={footnote && footnote.game !== '' ? footnote.game : t('name.market.source')} onClose={onClose} testId="market-source" className="mdialog">
      <div className="form msource">
        {!footnote ? (
          <p className="form__error">{t('say.market.noFootnote')}</p>
        ) : footnote.kind === 'own' || footnote.from === '' ? (
          <p className="msource__own">{footnote.text}</p>
        ) : (
          <>
            <table className="msource__values">
              <tbody>
                {fields.map((one, index) => (
                  <tr key={index} data-testid="market-source-value" data-field={one.field}>
                    <th scope="row">{fieldName(one.field)}</th>
                    <td>{one.text}</td>
                    <td className="msource__raw">{raws.has(one.field) && `${raws.get(one.field)!.field} = "${raws.get(one.field)!.value}"`}</td>
                  </tr>
                ))}
              </tbody>
            </table>
            <dl className="msource__rows">
              {rows.map(([name, value]) => (
                <div key={name}>
                  <dt>{name}</dt>
                  <dd>{value}</dd>
                </div>
              ))}
            </dl>
          </>
        )}
        {differs.map((one, index) => (
          <p key={index} className="form__error" data-testid="market-differs">
            {t('say.market.differs', one)}
          </p>
        ))}
        {trust === 'mismatch' && <p className="form__error" data-testid="market-mismatch">{t('say.market.mismatch')}</p>}
        {trust === 'not_https' && <p className="form__error" data-testid="market-not-https">{t('say.market.notHttps')}</p>}
        {known?.known === false && footnote && footnote.kind !== 'own' && <p className="form__hint" data-testid="market-not-here">{t('say.market.notHere')}</p>}
        {manual && member !== null && <p className="form__hint" data-testid="market-unchecked">{t('say.market.memberFilled', { name: member })}</p>}
        {here?.kind === 'manual' && here.seenAt && <p className="form__hint" data-testid="market-seen">{t('say.market.seen', { at: localMinute(here.seenAt).slice(0, 10) })}</p>}
        {source === 'cheapshark' && url !== null && <p className="form__hint">{t('say.market.cheapSharkLink')}</p>}
        {problem && (
          <p className="form__error" role="alert">
            {problem}
          </p>
        )}
        <div className="form__actions">
          {here?.kind === 'manual' && here.memberName !== null && !here.seenAt && (
            <button type="button" className="button" data-testid="market-seen-it" onClick={() => void seen()}>
              {t('do.market.seen')}
            </button>
          )}
          {here?.kind === 'looked_up' && (
            <button type="button" className="button" data-testid="market-renew" onClick={onRenew}>
              {t('do.market.renew')}
            </button>
          )}
          {url !== null && (
            <button type="button" className="button" data-testid="market-go" data-url={url} onClick={() => window.open(url, '_blank', 'noreferrer')}>
              {t('do.market.go', { host: new URL(url).host })}
            </button>
          )}
          <button type="button" className="button button--primary" data-first onClick={onClose}>
            {t('do.close')}
          </button>
        </div>
      </div>
    </Dialog>
  );
}

/** 重新查: old → new, and only what the user ticks is written. */
export function RenewDialog({ client, projectId, cites, text, onFillContact, onClose, onWrite }: { client: ApiClient; projectId: string; cites: readonly string[]; text: string; onFillContact?: () => void; onClose(): void; onWrite(text: string): Promise<boolean> }) {
  const [found, setFound] = useState<Renewal[] | null>(null);
  const [said, setSaid] = useState<string[]>([]);
  const [noContact, setNoContact] = useState(false);
  const [ticked, setTicked] = useState<number[]>([]);
  const [problem, setProblem] = useState<string | null>(null);
  useEffect(() => {
    let gone = false;
    const run = async () => {
      // Nothing would be asked: said once, with the way to the field, and the old values are left alone.
      if ((await client.market()).sources.some((one) => one.state === 'no_contact')) return void (gone || (setNoContact(true), setFound([])));
      const known = await Promise.all(cites.map(async (cite) => ({ cite, read: await client.marketCite(projectId, cite) })));
      const ours = known.flatMap(({ cite, read }) => (read.known && read.kind === 'looked_up' ? [{ cite, key: read.key, source: read.source }] : []));
      const troubles: string[] = ours.length < cites.length ? [t('say.market.notHereToRenew')] : [];
      const renewals: Renewal[] = [];
      for (const key of new Set(ours.map((one) => one.key))) {
        const game = (await client.marketGames({ games: [key], again: true })).games[0]!;
        const mine = ours.filter((one) => one.key === key);
        troubles.push(...game.troubles.filter((one) => mine.some((other) => other.source === one.source)).map((one) => `${game.name}：${troubleText(one, game.reads.find((read) => read.source === one.source))}`));
        renewals.push(...mine.flatMap((one) => renewalsOf(text, one.cite, game)));
        if (gone) return;
      }
      setSaid(troubles);
      setFound(renewals);
    };
    run().catch((error) => !gone && (setFound([]), setProblem(marketFailure(error))));
    return () => void (gone = true);
  }, []);
  const write = async () => {
    const chosen = (found ?? []).filter((_, index) => ticked.includes(index));
    if (await onWrite(applyRenewals(text, chosen))) onClose();
    else setProblem(t('say.design.changedOutsideTitle'));
  };
  return (
    <Dialog title={t('do.market.renew')} onClose={onClose} testId="market-renewals" className="mdialog">
      <div className="form">
        {noContact ? <NoContact onFill={onFillContact} /> : found === null ? <p role="status">{t('state.market.looking')}</p> : found.length === 0 ? <p data-testid="market-nothing-new">{t('say.market.nothingNew')}</p> : <p className="form__hint">{t('say.market.tickToWrite')}</p>}
        {said.map((one, index) => (
          <p key={index} className="mtrouble">
            {one}
          </p>
        ))}
        {(found ?? []).map((one, index) => (
          <label key={index} className="mpick" data-testid="market-renewal">
            <input type="checkbox" checked={ticked.includes(index)} onChange={() => setTicked(ticked.includes(index) ? ticked.filter((other) => other !== index) : [...ticked, index])} />
            <b>{`${one.game}・${fieldName(one.field)}`}</b>
            <small>{one.from === one.to ? t('say.market.sameValue', { value: one.to }) : `${one.from} → ${one.to}`}</small>
          </label>
        ))}
        {problem && (
          <p className="form__error" role="alert">
            {problem}
          </p>
        )}
        <div className="form__actions">
          <button type="button" className="button" data-first onClick={onClose}>
            {t('do.cancel')}
          </button>
          <button type="button" className="button button--primary" data-testid="market-renew-write" disabled={ticked.length === 0} onClick={() => void write()}>
            {t('do.market.writeThese')}
          </button>
        </div>
      </div>
    </Dialog>
  );
}

/** 補出處: a number already in the chapter gets its source. */
export function GiveSourceDialog({ client, projectId, figure, text, onClose, onWrite }: { client: ApiClient; projectId: string; figure: Figure; text: string; onClose(): void; onWrite(text: string): Promise<boolean> }) {
  const line = text.split('\n')[figure.line] ?? '';
  const [game, setGame] = useState(/^\s*\|/.test(line) ? unescapeMarkdown((cellsOf(line)[0]?.raw ?? '').trim()).replace(/\[\^[^\]\s]+\]/g, '') : '');
  const [field, setField] = useState<NoteField>(figure.field ?? 'other');
  const [url, setUrl] = useState('');
  const [place, setPlace] = useState('');
  const [problem, setProblem] = useState<string | null>(null);
  const save = async () => {
    setProblem(null);
    try {
      const note = await client.addMarketNote(projectId, { game, field, value: figure.text, url, place });
      if (await onWrite(giveSource(text, figure, nameUserIn(manualFootnote(note, language()), language())))) onClose();
      else setProblem(t('say.design.changedOutsideTitle'));
    } catch (error) {
      setProblem(failureText(error));
    }
  };
  return (
    <Dialog title={t('do.market.giveSource')} onClose={onClose} testId="market-give-source" className="mdialog">
      <div className="form">
        <p className="msource__own">{figure.text}</p>
        <label className="form__field">
          <span>{t('name.market.game')}</span>
          <input className="input" data-testid="market-give-game" maxLength={80} value={game} onChange={(event) => setGame(event.target.value)} />
        </label>
        <label className="form__field">
          <span>{t('name.market.whatNumber')}</span>
          <select className="input" data-testid="market-give-field" value={field} onChange={(event) => setField(event.target.value as NoteField)}>
            {[...MARKET_FIELDS, 'other' as const].map((one) => (
              <option key={one} value={one}>
                {fieldName(one)}
              </option>
            ))}
          </select>
        </label>
        <SourceFields url={url} place={place} onUrl={setUrl} onPlace={setPlace} />
        {problem && (
          <p className="form__error" role="alert">
            {problem}
          </p>
        )}
        <div className="form__actions">
          <button type="button" className="button" onClick={onClose}>
            {t('do.cancel')}
          </button>
          <button type="button" className="button button--primary" data-testid="market-give-save" disabled={url.trim() === '' && place.trim() === ''} onClick={() => void save()}>
            {t('do.market.fillIn')}
          </button>
        </div>
      </div>
    </Dialog>
  );
}
