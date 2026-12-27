import { localMinute, type CiteLanguage, type NoteField } from '../../shared/market-cite.ts';
import type { MarketRead, MarketSource, MarketTroubleView } from '../../shared/market.ts';
import { getLocale, t, type MessageKey } from '../i18n.ts';
import type { TroubleLine } from './market-troubles.ts';

// What the market screens say about a source that gave nothing.

export const SOURCE: Record<MarketSource, string> = { wikidata: 'Wikidata', cheapshark: 'CheapShark' };
export const language = (): CiteLanguage => (getLocale() === 'en' ? 'en' : 'zh-TW');
export const fieldName = (field: NoteField) => t(`name.market.field.${field}` as MessageKey);
const join = (...sentences: string[]) => sentences.filter((one) => one !== '').join(language() === 'en' ? ' ' : '');

/** A time on the same day is only its hour and minute. */
const clock = (iso: string) => (localMinute(iso).slice(0, 10) === localMinute(new Date().toISOString()).slice(0, 10) ? localMinute(iso).slice(11) : localMinute(iso));

/** `read`: what this computer still has from that source; undefined: nothing of it is shown. */
export function troubleText(one: MarketTroubleView, read: MarketRead | null | undefined): string {
  const said = t(`say.market.trouble.${one.trouble}` as MessageKey, { source: SOURCE[one.source], at: one.until ? clock(one.until) : '' });
  if (read) return join(said, t('say.market.readThen', { at: localMinute(read.readAt) }));
  return one.trouble === 'off' || one.trouble === 'no_contact' ? said : join(said, t('say.market.toCheck'));
}

/**
 * A line in words. `reads`: what this computer still has of one game; for a search, whether it lists anything: then the
 * line only names what could not be asked, as 待查 would seem to be about the values below.
 */
export function lineText(line: TroubleLine, reads: readonly MarketRead[] | boolean): string {
  if (line.view === null) return t(line.before ? 'say.market.offlineKnown' : 'say.market.offlineNothing');
  if (typeof reads !== 'boolean') return troubleText(line.view, reads.find((read) => read.source === line.source));
  if (!reads || line.trouble !== 'offline') return troubleText(line.view, undefined);
  return join(t('say.market.trouble.offline', { source: SOURCE[line.view.source] }), line.before ? t('say.market.knownBefore') : '');
}

export function daysAgo(iso: string): string {
  const days = Math.floor((Date.now() - Date.parse(iso)) / 86_400_000);
  return days < 1 ? t('say.market.today') : t('say.market.daysAgo', { n: days });
}
