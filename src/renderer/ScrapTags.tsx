import { useState } from 'react';
import type { BenchScrap } from '../shared/bench.ts';
import type { ApiClient } from './api.ts';
import { t } from './i18n.ts';

// Tags on scraps. The name is always written: colour is never the only thing that tells one from another.

type Run = (work: () => Promise<unknown>) => Promise<boolean>;

/** On a card: the tags, and the suggested ones, dashed, which a click keeps. */
export function TagRow({ client, scrap, run, inPanel = false }: { client: ApiClient; scrap: BenchScrap; run: Run; inPanel?: boolean }) {
  if (scrap.tags.length + scrap.suggestedTags.length === 0) return null;
  return (
    <span className="scraptags" data-testid="scrap-tags">
      {scrap.tags.map((tag) =>
        inPanel ? (
          <button key={tag.name} type="button" className="scraptag" data-color={tag.color} data-testid="scrap-tag" aria-label={t('do.tag.takeOff', { name: tag.name })} title={t('do.tag.takeOff', { name: tag.name })} onClick={() => void run(() => client.tagScrap(scrap.id, tag.name, false))}>
            {tag.name} ×
          </button>
        ) : (
          <span key={tag.name} className="scraptag" data-color={tag.color} data-testid="scrap-tag">
            {tag.name}
          </span>
        ),
      )}
      {scrap.suggestedTags.map((tag) => (
        <button key={tag.name} type="button" className="scraptag scraptag--maybe" data-color={tag.color} data-testid="scrap-tag-suggested" aria-label={t('do.tag.keep', { name: tag.name })} title={t('do.tag.keep', { name: tag.name })} onClick={() => void run(() => client.tagScrap(scrap.id, tag.name, true))}>
          {tag.name}?
        </button>
      ))}
    </span>
  );
}

/** In the scrap's panel: take one off, or name one. */
export function TagEditor({ client, scrap, run }: { client: ApiClient; scrap: BenchScrap; run: Run }) {
  const [name, setName] = useState('');
  return (
    <section>
      <h4>{t('name.tag.list')}</h4>
      <TagRow client={client} scrap={scrap} run={run} inPanel />
      <input
        className="input"
        data-testid="scrap-tag-new"
        maxLength={12}
        placeholder={t('do.tag.add')}
        aria-label={t('do.tag.add')}
        value={name}
        onChange={(event) => setName(event.target.value)}
        onKeyDown={(event) => {
          if (event.key !== 'Enter' || event.nativeEvent.isComposing || event.keyCode === 229 || name.trim() === '') return;
          event.preventDefault();
          void run(() => client.tagScrap(scrap.id, name, true)).then((done) => done && setName(''));
        }}
      />
    </section>
  );
}
