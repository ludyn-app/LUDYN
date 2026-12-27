import { useEffect, useRef, useState } from 'react';
import type { BenchScrap } from '../shared/bench.ts';
import type { ApiClient } from './api.ts';
import { t } from './i18n.ts';
import { askFirst } from './Ask.tsx';
import { motionOff } from './motion.ts';
import { failureText } from './ui.tsx';

// Pictures on scraps: the cover on the card, the pictures in the scrap's panel, and pasting one.

export type ScrapPicture = BenchScrap['pictures'][number];
const MAX_BYTES = 10 * 1024 * 1024;
const KINDS = ['image/png', 'image/jpeg', 'image/webp', 'image/gif'];

/** One picture. With motion turned off a GIF shows only its first frame, drawn still. */
export function ScrapPictureView({ client, picture, className }: { client: ApiClient; picture: ScrapPicture; className?: string }) {
  const [url, setUrl] = useState<string | null>(null);
  const canvas = useRef<HTMLCanvasElement>(null);
  const still = picture.animated && motionOff();
  useEffect(() => {
    let made: string | null = null;
    let alive = true;
    client.scrapPictureUrl(picture.id).then(
      (next) => {
        if (!alive) return URL.revokeObjectURL(next);
        made = next;
        setUrl(next);
      },
      () => undefined,
    );
    return () => {
      alive = false;
      if (made) URL.revokeObjectURL(made);
    };
  }, [client, picture.id]);
  useEffect(() => {
    if (!still || !url) return;
    const image = new Image();
    image.onload = () => canvas.current?.getContext('2d')?.drawImage(image, 0, 0);
    image.src = url;
  }, [still, url]);
  if (still) return <canvas ref={canvas} className={className} width={picture.width} height={picture.height} data-testid="scrap-picture-still" />;
  return url ? <img className={className} src={url} alt="" data-testid="scrap-picture" draggable={false} /> : <span className={className} />;
}

export function ScrapPictures({ client, pictures, run }: { client: ApiClient; pictures: ScrapPicture[]; run(work: () => Promise<unknown>): Promise<boolean> }) {
  return (
    <section data-testid="scrap-pictures">
      <h4>{t('name.scrapPic.list')}</h4>
      <div className="scrappics">
        {pictures.map((picture) => (
          <span key={picture.id} className="scrappics__one" data-cover={picture.cover}>
            <button type="button" className="scrappics__pick" data-testid="scrap-picture-cover" aria-pressed={picture.cover} aria-label={picture.cover ? t('name.scrapPic.cover') : t('do.scrapPic.cover')} title={t('do.scrapPic.cover')} onClick={() => void run(() => client.coverScrapPicture(picture.id))}>
              <ScrapPictureView client={client} picture={picture} />
            </button>
            {picture.cover && <span className="board__chip">{t('name.scrapPic.cover')}</span>}
            <button type="button" className="button button--quiet" data-testid="scrap-picture-remove" onClick={() => askFirst(t('ask.scrapPic.remove'), { yes: t('do.remove'), danger: true }, () => run(() => client.removeScrapPicture(picture.id)))}>
              {t('do.remove')}
            </button>
          </span>
        ))}
      </div>
      <p className="board__small">{t('say.scrapPic.how')}</p>
    </section>
  );
}

/** A picture on the clipboard, or why it cannot be taken; null: nothing of ours (text is pasted as usual). */
export function pictureFrom(event: ClipboardEvent): { file: File } | { problem: string } | null {
  const data = event.clipboardData;
  if (!data || data.types.includes('text/plain')) return null;
  const file = [...data.files][0];
  if (!file) return null;
  if (!KINDS.includes(file.type)) return { problem: t('fail.picture_kind') };
  if (file.size > MAX_BYTES) return { problem: t('fail.picture_too_large') };
  return { file };
}

export async function base64Of(file: Blob): Promise<string> {
  const url = await new Promise<string>((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result));
    reader.onerror = () => reject(reader.error);
    reader.readAsDataURL(file);
  });
  return url.slice(url.indexOf(',') + 1);
}

/** Pasting anywhere on the page: to the open scrap, to the one being written, or as a new scrap where the pointer last was. */
export function usePastedPictures({ client, projectId, openedId, draft, pileAt, onPasted, onProblem, changed }: {
  client: ApiClient;
  projectId: string;
  openedId: string | null;
  /** The scrap being written takes it; null when none is. */
  draft: ((file: File) => void) | null;
  pileAt(): string | null;
  onPasted(made: { id: string; pileId: string }): void;
  onProblem(text: string): void;
  changed(): void;
}) {
  const now = useRef({ openedId, draft, pileAt, onPasted, onProblem, changed });
  now.current = { openedId, draft, pileAt, onPasted, onProblem, changed };
  useEffect(() => {
    const paste = (event: ClipboardEvent) => {
      // Only what is pasted on this page: not behind a dialog, My Desk or the drawer, nor in another column beside it.
      const focus = document.activeElement;
      const writes = focus instanceof HTMLElement && (focus.isContentEditable || focus.matches('input, textarea'));
      if (event.defaultPrevented || document.querySelector('[role="dialog"], [data-testid="desk-panel"], [data-testid="drawer-panel"]')) return;
      if (focus?.closest('.outside') || (writes && !focus.closest('main.bench'))) return;
      const found = pictureFrom(event);
      if (!found) return;
      event.preventDefault();
      const at = now.current;
      if ('problem' in found) return at.onProblem(found.problem);
      // The scrap being written, when the keyboard is there; else the open one.
      if (at.draft && (at.openedId === null || focus?.closest('.bench__card--new'))) return at.draft(found.file);
      void (async () => {
        try {
          const data = await base64Of(found.file);
          if (at.openedId) await client.addScrapPicture(at.openedId, data);
          else {
            const pileId = at.pileAt();
            if (!pileId) return;
            at.onPasted({ id: (await client.pasteScrap(projectId, { pileId, body: t('name.scrapPic.pasted'), data })).id, pileId });
          }
          at.changed();
        } catch (error) {
          at.onProblem(failureText(error));
        }
      })();
    };
    window.addEventListener('paste', paste);
    return () => window.removeEventListener('paste', paste);
  }, [client, projectId]);
}
