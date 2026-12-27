import { useState } from 'react';
import type { ApiClient } from './api.ts';
import { failureText } from './failure.tsx';
import { t } from './i18n.ts';

// The built-in 40-question search test on the settings page. Only where search by meaning is (meaning.ts):
// it compares the two.

export interface ProbeResult {
  questions: number;
  fullText: { hits: number; rate: number };
  hybrid: { hits: number; rate: number } | null;
  byKind: Record<'zh' | 'en' | 'mixed' | 'terms', { questions: number; fullText: number; hybrid: number | null }>;
  crossLanguage: { questions: number; fullText: number; hybrid: number | null };
  meaningReady: boolean;
}

const percent = (rate: number) => `${Math.round(rate * 1000) / 10}%`;

export function SearchProbe({ client }: { client: ApiClient }) {
  const [running, setRunning] = useState(false);
  const [result, setResult] = useState<ProbeResult | null>(null);
  const [failed, setFailed] = useState<string | null>(null);
  const run = async () => {
    setRunning(true);
    setFailed(null);
    try {
      setResult(await client.runSearchProbe());
    } catch (error) {
      setFailed(failureText(error));
    } finally {
      setRunning(false);
    }
  };
  return (
    <section className="setting" data-testid="search-probe">
      <div className="setting__text">
        <span className="setting__label">{t('name.probe.title')}</span>
        <p className="setting__hint">{t('say.probe.about')}</p>
        {failed && <p className="notice" data-kind="error">{failed}</p>}
        {result && (
          <div data-testid="search-probe-result">
            <p>{t('say.probe.fullText', { hits: result.fullText.hits, total: result.questions, rate: percent(result.fullText.rate) })}</p>
            {result.hybrid ? (
              <p data-testid="search-probe-hybrid">{t('say.probe.hybrid', { hits: result.hybrid.hits, total: result.questions, rate: percent(result.hybrid.rate) })}</p>
            ) : (
              <p>{t('say.probe.noModel')}</p>
            )}
            <ul>
              {(['zh', 'en', 'mixed', 'terms'] as const).map((kind) => (
                <li key={kind}>
                  {t(`name.probe.kind.${kind}`)}：{result.byKind[kind].hybrid ?? result.byKind[kind].fullText}/{result.byKind[kind].questions}
                </li>
              ))}
              <li>
                {t('name.probe.cross')}：{result.crossLanguage.hybrid ?? result.crossLanguage.fullText}/{result.crossLanguage.questions}
              </li>
            </ul>
          </div>
        )}
      </div>
      <div className="setting__control">
        <button className="button" data-testid="search-probe-run" disabled={running} onClick={() => void run()}>
          {running ? t('say.probe.running') : t('do.probe.run')}
        </button>
      </div>
    </section>
  );
}
