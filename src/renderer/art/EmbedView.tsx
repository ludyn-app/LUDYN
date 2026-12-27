import { useEffect, useRef, useState } from 'react';
import type { ApiClient } from '../api.ts';
import { failureText } from '../failure.tsx';
import { t } from '../i18n.ts';

// A Sketchfab work shown with Sketchfab's own embed viewer (art references, second version). Nothing is downloaded:
// the viewer is the site's page in a frame, its watermark as the site shows it. "存這個角度" keeps a picture of the viewer
// as it is on screen (main takes it from LUDYN's window: the frame is another site, which LUDYN's page cannot read).
// "存模型檔" is off in this version, with why.

/** Sketchfab's own embed viewer for a work (from its viewer API script). */
export const embedUrl = (uid: string) => `https://sketchfab.com/models/${uid}/embed`;

export function EmbedView({ client, refId, uid, onSaved, onFail }: { client: ApiClient; refId: string; uid: string; onSaved(): void; onFail(message: string): void }) {
  const frame = useRef<HTMLIFrameElement>(null);
  const [saving, setSaving] = useState(false);
  // credentialless (no cookie sent or kept) must be on the frame before it loads anything; React does not pass the
  // attribute, so it is set here and only then the address.
  useEffect(() => {
    const element = frame.current;
    if (!element) return;
    element.setAttribute('credentialless', '');
    element.src = embedUrl(uid);
  }, [uid]);

  const save = async () => {
    const element = frame.current;
    if (!element || saving) return;
    setSaving(true);
    try {
      // The whole viewer must be on screen to be pictured (the panel may have scrolled it partly away).
      element.scrollIntoView({ block: 'nearest', inline: 'nearest' });
      await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)));
      const box = element.getBoundingClientRect();
      // The window's content in DIPs is the page's CSS pixels at zoom 1; inside the frame's border only.
      const inset = element.clientLeft;
      const picture = await window.ludynShell.captureRegion({ x: Math.ceil(box.left + inset), y: Math.ceil(box.top + inset), width: Math.floor(element.clientWidth), height: Math.floor(element.clientHeight) });
      await client.saveArtAngle(refId, picture);
      onSaved();
    } catch (error) {
      onFail(failureText(error));
    } finally {
      setSaving(false);
    }
  };

  return (
    <>
      <div className="artopen__big artembed">
        <iframe ref={frame} title={t('name.art.embedViewer')} allow="autoplay; fullscreen; xr-spatial-tracking" allowFullScreen referrerPolicy="no-referrer" data-testid="art-embed" />
      </div>
      <p className="dsay" data-testid="art-embed-say">
        {t('say.art.embedViewer')}
      </p>
      <div className="artrow artrow--wrap">
        <button type="button" className="button" disabled aria-describedby="art-no-model" data-testid="art-save-model">
          {t('do.art.saveModel')}
        </button>
        <span className="dsay artrow__say" id="art-no-model" data-testid="art-no-model">
          {t('say.art.noModelFile')}
        </span>
      </div>
      <div className="artrow artrow--wrap">
        <button type="button" className="button" disabled={saving} data-testid="art-save-angle" onClick={() => void save()}>
          {t('do.art.saveAngle')}
        </button>
        <span className="dsay artrow__say">{t('say.art.angleHow')}</span>
      </div>
    </>
  );
}
