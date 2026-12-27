import { useEffect, useRef, useState } from 'react';
import { PREVIEW_BYTES, type AssetOrder, type InboxFile } from '../shared/asset-orders.ts';
import type { ApiClient } from './api.ts';
import { usePress } from './asset-hooks.tsx';
import { t } from './i18n.ts';
import type { ModelView } from './model-preview.ts';

// The 3D models among the files that came, drawn by LUDYN to turn around. It says who drew it: an engine, or the tool
// that made it, may show it differently. three.js loads only when one is opened.

export const modelsOf = (files: readonly InboxFile[]): InboxFile[] => files.filter((file) => !file.proof && file.checked && file.name.toLowerCase().endsWith('.glb') && file.size <= PREVIEW_BYTES);

/** `needsPicture`: the review still waits for a picture, and the view can be it. */
export function ModelPreview({ client, order, files, needsPicture }: { client: ApiClient; order: AssetOrder; files: readonly InboxFile[]; needsPicture: boolean }) {
  const models = modelsOf(files);
  const [chosen, setChosen] = useState<string | null>(null);
  const shown = models.find((file) => file.id === chosen) ?? null;
  if (models.length === 0) return null;
  return (
    <div className="svc__compose" data-testid="asset-models">
      <div className="svc__row">
        {models.slice(0, 8).map((file) => (
          <button key={file.id} type="button" className="button" aria-pressed={file.id === chosen} data-testid="asset-model-open" onClick={() => setChosen(file.id === chosen ? null : file.id)}>
            {file.id === chosen ? t('do.asset.closeModel') : t('do.asset.openModel', { name: file.name })}
          </button>
        ))}
      </div>
      {/* Exported again: another file, so drawn anew. */}
      {shown && <Model key={`${shown.id}${shown.sha256}`} client={client} order={order} file={shown} needsPicture={needsPicture} />}
    </div>
  );
}

function Model({ client, order, file, needsPicture }: { client: ApiClient; order: AssetOrder; file: InboxFile; needsPicture: boolean }) {
  const host = useRef<HTMLDivElement>(null);
  const [view, setView] = useState<ModelView | null>(null);
  const [failed, setFailed] = useState(false);
  const { press, busy, shown } = usePress();
  useEffect(() => {
    let gone = false;
    let made: ModelView | null = null;
    void (async () => {
      const [{ mountModel }, bytes] = await Promise.all([import('./model-preview.ts'), client.assetModel(order.id, file.id)]);
      if (gone || !host.current) return;
      made = await mountModel(host.current, bytes);
      if (gone) made.dispose();
      else setView(made);
    })().catch(() => !gone && setFailed(true));
    return () => {
      gone = true;
      made?.dispose();
    };
  }, [client, order.id, file.id]);
  if (failed) {
    return (
      <p className="svc__problem" data-testid="asset-model-failed">
        {t('say.asset.modelFailed')}
      </p>
    );
  }
  const limit = order.spec.triangles;
  return (
    <>
      <div ref={host} className="asset__model" data-testid="asset-model" data-ready={view !== null} role="img" aria-label={t('say.asset.modelOf', { name: file.name })} />
      <div className="svc__row">
        <small className="svc__small">{view ? t('say.asset.modelHow') : t('say.asset.modelLoading')}</small>
        {view && (
          <span data-testid="asset-model-triangles" className={limit !== null && view.triangles > limit ? 'svc__problem' : undefined}>
            {limit !== null ? t('say.asset.trianglesOf', { n: view.triangles.toLocaleString(), limit: limit.toLocaleString() }) : t('say.asset.triangles', { n: view.triangles.toLocaleString() })}
          </span>
        )}
        {needsPicture && view && (
          <button type="button" className="button button--primary" data-testid="asset-model-picture" disabled={busy} onClick={() => press(async () => client.addAssetPicture(order.id, await view.picture(t('say.asset.drawnBy', { name: file.name }))))}>
            {t('do.asset.useThisView')}
          </button>
        )}
      </div>
      {shown}
    </>
  );
}
