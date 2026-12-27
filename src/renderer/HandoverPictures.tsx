import { useEffect, useRef, useState } from 'react';
import type { HandoverPicture } from '../shared/api-types.ts';
import type { ApiClient } from './api.ts';
import { PictureOrigin } from './EnginePanel.tsx';
import { fitInto,THUMBS_PER_ROW, VIEWER_MARGIN, viewerKey } from './handover-pictures.ts';
import { t } from './i18n.ts';
import './handover-pictures.css';
import { useCoversPlay } from './play-cover.ts';

// The pictures a quest was turned in with. Only LUDYN's copy is shown (GET /handover-pictures/:id), never the member's
// file. Under the thumbnails a fixed line says LUDYN only checked that they are readable pictures; nothing here looks
// like a "verified" stamp or tick.

/** Object URLs for the copies, revoked when the pictures change or the strip goes away. */
function useCopies(client: ApiClient, pictures: HandoverPicture[]): Record<string, string> {
  const [urls, setUrls] = useState<Record<string, string>>({});
  const key = pictures.map((picture) => picture.id).join(',');
  useEffect(() => {
    let alive = true;
    const made: string[] = [];
    void Promise.all(
      pictures.map(async (picture) => {
        try {
          const url = await client.pictureUrl(picture.id);
          made.push(url);
          return [picture.id, url] as const;
        } catch {
          return null;
        }
      }),
    ).then((pairs) => {
      if (alive) setUrls(Object.fromEntries(pairs.filter((pair): pair is readonly [string, string] => pair !== null)));
      else for (const url of made) URL.revokeObjectURL(url);
    });
    return () => {
      alive = false;
      for (const url of made) URL.revokeObjectURL(url);
    };
    // The IDs say everything about which copies to fetch.
  }, [client, key]);
  return urls;
}

/** The row name, up to eight thumbnails in rows of four, and the fixed line under them. */
export function PictureStrip({ client, pictures }: { client: ApiClient; pictures: HandoverPicture[] }) {
  const urls = useCopies(client, pictures);
  const [open, setOpen] = useState<number | null>(null);
  if (pictures.length === 0) return null;
  return (
    <section className="handpics" data-testid="handover-pictures">
      <p className="handpics__name">{t('name.handover.pictures')}</p>
      <ul className="handpics__grid" style={{ gridTemplateColumns: `repeat(${THUMBS_PER_ROW}, minmax(0, 1fr))` }}>
        {pictures.map((picture, index) => (
          <li key={picture.id}>
            <button type="button" className="handpics__thumb" data-testid="handover-picture" title={picture.source} onClick={() => setOpen(index)}>
              {urls[picture.id] ? <img src={urls[picture.id]} alt={picture.source} /> : <span className="handpics__wait" aria-hidden="true" />}
            </button>
            {picture.engine && <PictureOrigin picture={picture.engine} />}
          </li>
        ))}
      </ul>
      <p className="handpics__caption" data-testid="handover-pictures-caption">
        {t('say.handover.picturesCaption')}
      </p>
      {open !== null && <PictureViewer pictures={pictures} urls={urls} start={open} onClose={() => setOpen(null)} />}
    </section>
  );
}

/**
 * The large view: one picture over the whole window. Esc or a click beside it closes it; the arrow keys change
 * picture. Nothing else: no notes, no editing. Keys are only listened to while it is open.
 */
function PictureViewer({ pictures, urls, start, onClose }: { pictures: HandoverPicture[]; urls: Record<string, string>; start: number; onClose: () => void }) {
  const [index, setIndex] = useState(start);
  const close = useRef(onClose);
  close.current = onClose;
  const at = useRef(index);
  at.current = index;
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      const step = viewerKey(event.key, at.current, pictures.length);
      if (step === null) return;
      event.preventDefault();
      event.stopPropagation();
      if ('close' in step) close.current();
      else setIndex(step.index);
    };
    window.addEventListener('keydown', onKey, true);
    return () => window.removeEventListener('keydown', onKey, true);
  }, [pictures.length]);
  // Filled to the window in the picture's own proportions (fitInto), a small picture enlarged too; read again when the
  // window changes size and for each picture once it has loaded.
  const [view, setView] = useState({ width: window.innerWidth, height: window.innerHeight });
  useEffect(() => {
    const onResize = () => setView({ width: window.innerWidth, height: window.innerHeight });
    window.addEventListener('resize', onResize);
    return () => window.removeEventListener('resize', onResize);
  }, []);
  // It lies over the play window's page: the play window pauses while it is open.
  useCoversPlay();
  const [natural, setNatural] = useState<Record<string, { width: number; height: number }>>({});
  const picture = pictures[index]!;
  const own = natural[picture.id];
  const size = own ? fitInto(own.width, own.height, view.width - 2 * VIEWER_MARGIN, view.height - 2 * VIEWER_MARGIN) : null;
  return (
    <div className="handpics__viewer" data-testid="handover-picture-viewer" role="dialog" aria-modal="true" aria-label={picture.source} onMouseDown={(event) => event.target === event.currentTarget && onClose()}>
      {urls[picture.id] && (
        <img
          key={picture.id}
          src={urls[picture.id]}
          alt={picture.source}
          data-testid="handover-picture-large"
          data-number={picture.number}
          style={size ? { width: size.width, height: size.height } : { visibility: 'hidden' }}
          onLoad={(event) => {
            const { naturalWidth, naturalHeight } = event.currentTarget;
            setNatural((known) => ({ ...known, [picture.id]: { width: naturalWidth, height: naturalHeight } }));
          }}
        />
      )}
    </div>
  );
}

/** In 差事簿, after a refusal for having no picture: let this one quest through without one, with a reason. */
export function WaivePicture({ client, questId, onFail }: { client: ApiClient; questId: string; onFail: (error: unknown) => void }) {
  const [reason, setReason] = useState('');
  const [busy, setBusy] = useState(false);
  return (
    <form
      className="handpics__waive"
      data-testid="picture-waive"
      onSubmit={(event) => {
        event.preventDefault();
        if (reason.trim() === '') return;
        setBusy(true);
        void client
          .waivePicture(questId, reason.trim())
          .catch(onFail)
          .finally(() => setBusy(false));
      }}
    >
      <label className="form__field">
        <span>{t('name.handover.waiveReason')}</span>
        <textarea className="input" data-testid="picture-waive-reason" rows={2} maxLength={2000} value={reason} onChange={(event) => setReason(event.target.value)} />
      </label>
      <button className="button" type="submit" data-testid="picture-waive-go" disabled={busy || reason.trim() === ''}>
        {t('do.handover.waivePicture')}
      </button>
    </form>
  );
}
