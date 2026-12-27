import { useEffect, useState } from 'react';
import { EXPORT_FORMATS, type ExportPreview, type ExportResult, type TextExport, type TextOverview } from '../../shared/game-text.ts';
import type { ApiClient } from '../api.ts';
import { t, type MessageKey } from '../i18n.ts';
import { Dialog } from '../ui.tsx';

// 匯出: the places, kept in game-text.json for the next time, what will be written there, and what is asked first:
// lines that would break, and files LUDYN did not write.

const FIRST: Record<TextExport['format'], TextExport> = {
  json: { format: 'json', to: 'i18n/{lang}.json', nested: false, missing: 'source', bom: false },
  // A table goes to a translator: an empty cell says what is left to do.
  csv: { format: 'csv', to: 'i18n/all.csv', nested: false, missing: 'skip', bom: true },
  unity: { format: 'unity', to: 'i18n/unity.csv', nested: false, missing: 'source', bom: false },
  cocos: { format: 'cocos', to: 'i18n/cocos-{lang}.csv', nested: false, missing: 'source', bom: false },
};

export function ExportDialog({ client, projectId, view, nameOf, said, onClose }: {
  client: ApiClient;
  projectId: string;
  view: TextOverview;
  nameOf(code: string): string;
  said(error: unknown): string;
  onClose(): void;
}) {
  const [places, setPlaces] = useState<TextExport[]>(view.exports.length > 0 ? view.exports : [FIRST.json]);
  const [preview, setPreview] = useState<ExportPreview | null>(null);
  const [agreed, setAgreed] = useState<string[]>([]);
  const [brokenToo, setBrokenToo] = useState(false);
  const [failure, setFailure] = useState<string | null>(null);
  const [result, setResult] = useState<ExportResult | null>(null);
  const [busy, setBusy] = useState(false);

  const asked = JSON.stringify(places);
  useEffect(() => {
    let current = true;
    setPreview(null);
    const timer = setTimeout(() => {
      client.previewGameTextExport(projectId, places).then(
        (answer) => current && (setPreview(answer), setFailure(null)),
        (error) => current && setFailure(said(error)),
      );
    }, 200);
    return () => {
      current = false;
      clearTimeout(timer);
    };
    // `asked` is the places, compared by what they say.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [client, projectId, asked]);

  const change = (n: number, next: Partial<TextExport>) => setPlaces(places.map((one, at) => (at === n ? { ...one, ...next } : one)));
  const broken = preview?.languages.reduce((sum, one) => sum + one.broken, 0) ?? 0;
  const run = async () => {
    setBusy(true);
    setFailure(null);
    try {
      if (asked !== JSON.stringify(view.exports)) await client.setGameTextSettings(projectId, { exports: places });
      setResult(await client.exportGameText(projectId, agreed));
    } catch (error) {
      setFailure(said(error));
    }
    setBusy(false);
  };

  if (result)
    return (
      <Dialog title={t('name.textexport.title')} onClose={onClose} testId="text-export-dialog" wide>
        <p data-testid="text-export-result">{t('say.textexport.done', { written: result.written.length, same: result.same.length })}</p>
        <ul className="gtfiles">
          {[...result.written, ...result.same].map((file) => (
            <li key={file}>
              <code>{file}</code>
            </li>
          ))}
        </ul>
        {result.kept.length > 0 && <p className="gtfield__bad">{t('say.textexport.kept', { files: result.kept.join('、') })}</p>}
        <p className="gtdetail__row">
          <button type="button" className="button button--primary" data-testid="text-export-close" onClick={onClose}>
            {t('do.close')}
          </button>
        </p>
      </Dialog>
    );
  return (
    <Dialog title={t('name.textexport.title')} onClose={onClose} testId="text-export-dialog" wide>
      <p className="board__small">{t('say.textexport.places')}</p>
      {places.map((place, n) => {
        const seen = preview?.targets[n];
        return (
          <section key={n} className="gtplan" data-testid="text-export-place">
            <div className="gtplace">
              <select className="input" aria-label={t('name.textexport.format')} data-testid="text-export-format" value={place.format} onChange={(event) => setPlaces(places.map((one, at) => (at === n ? FIRST[event.target.value as TextExport['format']] : one)))}>
                {EXPORT_FORMATS.map((format) => (
                  <option key={format} value={format}>
                    {t(`name.textexport.${format}`)}
                  </option>
                ))}
              </select>
              <input className="input gtplace__to" aria-label={t('name.textexport.to')} data-testid="text-export-to" value={place.to} onChange={(event) => change(n, { to: event.target.value })} />
              {places.length > 1 && (
                <button type="button" className="button" onClick={() => setPlaces(places.filter((_, at) => at !== n))}>
                  {t('do.remove')}
                </button>
              )}
            </div>
            <div className="gtplace">
              <label className="gtcheck">
                {t('name.textexport.missing')}
                <select className="input" data-testid="text-export-missing" value={place.missing} onChange={(event) => change(n, { missing: event.target.value as TextExport['missing'] })}>
                  <option value="source">{t('name.textexport.source')}</option>
                  <option value="skip">{t('name.textexport.skip')}</option>
                </select>
              </label>
              {place.format === 'json' ? (
                <label className="gtcheck">
                  <input type="checkbox" checked={place.nested} data-testid="text-export-nested" onChange={(event) => change(n, { nested: event.target.checked })} />
                  {t('name.textexport.nested')}
                </label>
              ) : (
                <label className="gtcheck">
                  <input type="checkbox" checked={place.bom} onChange={(event) => change(n, { bom: event.target.checked })} />
                  {t('name.textexport.bom')}
                </label>
              )}
            </div>
            {place.format === 'unity' && (
              <label className="gtfield gtplace__template">
                {t('name.textexport.template')}
                <input className="input" placeholder="Localization/export.csv" data-testid="text-export-template" value={place.template ?? ''} onChange={(event) => change(n, { template: event.target.value === '' ? undefined : event.target.value })} />
                <small>{t('say.textexport.template')}</small>
              </label>
            )}
            {(place.format === 'unity' || place.format === 'cocos') && <p className="board__small gtplace__template">{t(`say.textexport.${place.format}`)}</p>}
            {seen?.lacking && (
              <p className="gtfield__bad" data-testid="text-export-lacking">
                {t('say.textexport.lacking', { languages: seen.lacking.map(nameOf).join('、') })}
              </p>
            )}
            {seen?.problem && (
              <p className="gtfield__bad" role="alert" data-testid="text-export-problem">
                {t(`say.textexport.${seen.problem}` as MessageKey, { key: seen.detail ?? '' })}
              </p>
            )}
            {seen && seen.files.length > 0 && (
              <ul className="gtfiles">
                {seen.files.map(({ file, state }) => (
                  <li key={file} data-testid="text-export-file" data-state={state}>
                    <code>{file}</code>
                    {state === 'theirs' ? (
                      <label className="gtcheck">
                        <input type="checkbox" checked={agreed.includes(file)} data-testid="text-export-agree" onChange={(event) => setAgreed(event.target.checked ? [...agreed, file] : agreed.filter((one) => one !== file))} />
                        {t('say.textexport.theirs')}
                      </label>
                    ) : (
                      <span>{t(`state.textexport.${state}` as MessageKey)}</span>
                    )}
                  </li>
                ))}
              </ul>
            )}
          </section>
        );
      })}
      <button type="button" className="button" data-testid="text-export-add" onClick={() => setPlaces([...places, places.some((one) => one.format === 'csv') ? FIRST.json : FIRST.csv])}>
        {t('do.textexport.add')}
      </button>
      {preview && (
        <ul className="gtfiles" data-testid="text-export-counts">
          {preview.languages.map((one) => (
            <li key={one.language}>
              <b>{nameOf(one.language)}</b> {t('say.textexport.counts', { done: one.done, missing: one.missing, outdated: one.outdated, unconfirmed: one.unconfirmed, broken: one.broken })}
            </li>
          ))}
        </ul>
      )}
      {preview !== null && preview.formulas > 0 && <p className="board__small">{t('say.textexport.formulas', { n: preview.formulas })}</p>}
      {preview !== null && preview.smart > 0 && <p className="board__small">{t('say.textexport.smart', { n: preview.smart })}</p>}
      {broken > 0 && (
        <label className="gtcheck gtfield__bad">
          <input type="checkbox" checked={brokenToo} data-testid="text-export-broken" onChange={(event) => setBrokenToo(event.target.checked)} />
          {t('say.textexport.broken', { n: broken })}
        </label>
      )}
      {failure && <p className="gtfield__bad" role="alert">{failure}</p>}
      <p className="gtdetail__row">
        <button type="button" className="button" onClick={onClose}>
          {t('do.cancel')}
        </button>
        <button type="button" className="button button--primary" data-testid="text-export-do" disabled={busy || !preview || preview.targets.some((one) => one.problem !== null) || (broken > 0 && !brokenToo)} onClick={() => void run()}>
          {t('do.textexport.run')}
        </button>
      </p>
    </Dialog>
  );
}
