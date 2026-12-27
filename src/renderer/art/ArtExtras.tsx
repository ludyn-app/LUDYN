import { useEffect, useRef, useState } from 'react';
import type { ApiClient } from '../api.ts';
import { failureText } from '../failure.tsx';
import { t } from '../i18n.ts';
import type { ArtBoard, ArtRef } from './types.ts';
import { MARK_FILE_COLOURS, markLineFor, type ArtMark } from '../../shared/art-marks.ts';

// Art references, part 3: the board's "⋯" with 改名, 在檔案總管打開資料夾, 匯出（帶出處） and 刪掉這張美術參考; the export dialog; the hint
// that reference pictures might be packed into the game.

const message = failureText;

/** The board's "⋯" (其他動作). The delete item is last, after a line, in the danger colour (no confirmation). */
export function ArtMore({ onRename, onShowFolder, onExport, onDelete }: { onRename: () => void; onShowFolder: () => void; onExport: () => void; onDelete: () => void }) {
  const [open, setOpen] = useState(false);
  const box = useRef<HTMLDivElement | null>(null);
  useEffect(() => {
    if (!open) return;
    const away = (event: MouseEvent) => !box.current?.contains(event.target as Node) && setOpen(false);
    const key = (event: KeyboardEvent) => event.key === 'Escape' && setOpen(false);
    window.addEventListener('mousedown', away);
    window.addEventListener('keydown', key);
    return () => {
      window.removeEventListener('mousedown', away);
      window.removeEventListener('keydown', key);
    };
  }, [open]);
  const pick = (then: () => void) => () => (setOpen(false), then());
  return (
    <div className="dmore" ref={box}>
      <button type="button" className="button" aria-label={t('name.moreActions')} aria-haspopup="menu" aria-expanded={open} data-testid="art-more" onClick={() => setOpen(!open)}>
        ⋯
      </button>
      {open && (
        <div className="dmenu dmenu--doc" role="menu" data-testid="art-menu">
          <button type="button" role="menuitem" data-testid="art-rename" onClick={pick(onRename)}>
            {t('do.rename')}
          </button>
          <button type="button" role="menuitem" data-testid="art-open-folder" onClick={pick(onShowFolder)}>
            {t('do.art.openFolder')}
          </button>
          <button type="button" role="menuitem" data-testid="art-export-open" onClick={pick(onExport)}>
            {t('do.art.export')}
          </button>
          <hr />
          <button type="button" role="menuitem" className="dmenu__danger" data-testid="art-delete-board" onClick={pick(onDelete)}>
            {t('do.art.deleteBoard')}
          </button>
        </div>
      )}
    </div>
  );
}

/** 匯出（帶出處）: one HTML file with the pictures inside, or a folder with the files and sources.md. */
export function ArtExportDialog({ client, board, refs, onClose, onDone }: { client: ApiClient; board: ArtBoard; refs: ArtRef[]; onClose: () => void; onDone: () => void }) {
  const [format, setFormat] = useState<'html' | 'folder'>('html');
  const [onlyChosen, setOnlyChosen] = useState(false);
  // Copies with the marks drawn on, off by default.
  const [marked, setMarked] = useState(false);
  const [busy, setBusy] = useState(false);
  const [failure, setFailure] = useState<string | null>(null);
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => event.key === 'Escape' && !busy && onClose();
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [busy, onClose]);
  const go = async () => {
    setBusy(true);
    setFailure(null);
    try {
      if (format === 'html') {
        const made = await client.exportArtBoard(board.id, { format, onlyChosen, marked });
        if (await window.ludynShell.askToSaveText(`${board.name.replace(/[<>:"/\\|?*]/g, ' ').trim() || 'art'}.html`, made.html ?? '')) onDone();
      } else {
        const folder = await window.ludynShell.askForFolder();
        if (folder) {
          const made = await client.exportArtBoard(board.id, { format, onlyChosen, folder, marked });
          for (const one of made.markedFor ?? []) await client.saveArtMarkedCopy(made.exportId!, one.refId, await markedCopy(client, refs.find((ref) => ref.id === one.refId)!));
          onDone();
        }
      }
    } catch (error) {
      setFailure(message(error));
    } finally {
      setBusy(false);
    }
  };
  return (
    <div className="dround__veil" role="presentation" onMouseDown={(event) => event.target === event.currentTarget && !busy && onClose()}>
      <div className="dround" role="dialog" aria-modal="true" aria-labelledby="art-export-title" data-testid="art-export" style={{ width: 520 }}>
        <h3 className="dround__title" id="art-export-title">
          {t('name.art.exportTitle', { name: board.name })}
        </h3>
        <div className="dround__body">
          <fieldset className="dexp__set">
            <legend className="dround__label">{t('name.art.exportFormat')}</legend>
            {(
              [
                ['html', t('name.art.exportHtml')],
                ['folder', t('name.art.exportFolder')],
              ] as const
            ).map(([key, label]) => (
              <label key={key} className="dexp__tick">
                <input type="radio" name="art-export-format" value={key} checked={format === key} data-testid="art-export-format" onChange={() => setFormat(key)} />
                {label}
              </label>
            ))}
          </fieldset>
          <label className="dexp__tick">
            <input type="checkbox" checked={onlyChosen} disabled={!board.chosen} data-testid="art-export-only" onChange={(event) => setOnlyChosen(event.target.checked)} />
            {t('do.art.exportOnlyChosen')}
          </label>
          <label className="dexp__tick">
            <input type="checkbox" checked={marked} data-testid="art-export-marked" onChange={(event) => setMarked(event.target.checked)} />
            {t('do.art.exportMarked')}
          </label>
          <p className="dsay">{t('say.art.exportNote')}</p>
        </div>
        {failure && (
          <p className="dpage__fail" role="alert">
            {failure}
          </p>
        )}
        <div className="dround__end">
          <button type="button" className="button" disabled={busy} onClick={onClose}>
            {t('do.cancel')}
          </button>
          <button type="button" className="button button--primary" disabled={busy} data-testid="art-export-go" onClick={() => void go()}>
            {t('do.art.exportGo')}
          </button>
        </div>
      </div>
    </div>
  );
}

/**
 * The hint that reference pictures might be packed into the game: once, for a Godot project that keeps them in its own
 * folder: 放一個 .gdignore (the engine's docs say how).
 */
export function ArtIgnoreHint({ client, projectId, refsCount }: { client: ApiClient; projectId: string; refsCount: number }) {
  const [hint, setHint] = useState<{ show: boolean; engine: 'godot' | 'other' } | null>(null);
  const [failure, setFailure] = useState<string | null>(null);
  useEffect(() => {
    void client
      .artIgnoreHint(projectId)
      .then(setHint)
      .catch(() => setHint(null));
  }, [client, projectId, refsCount > 0]);
  if (!hint?.show) return null;
  const settle = async (action: 'add' | 'decline') => {
    try {
      await client.settleArtIgnoreHint(projectId, action);
      setHint({ ...hint, show: false });
    } catch (error) {
      setFailure(message(error));
    }
  };
  return (
    <div className="artstrip" role="status" data-testid="art-ignore-hint" data-engine={hint.engine}>
      <b>{t('say.art.ignoreTitle')}</b>
      <span>{t('say.art.ignoreGodot')}</span>
      <span className="dsp" />
      <button type="button" className="button" data-testid="art-ignore-no" onClick={() => void settle('decline')}>
        {t('do.art.noThanks')}
      </button>
      <button type="button" className="button" data-testid="art-ignore-add" onClick={() => void settle('add')}>
        {t('do.art.addGdignore')}
      </button>
      {failure && <span className="board__problem">{failure}</span>}
    </div>
  );
}

/**
 * A reference's picture with its marks drawn on, as a PNG: drawn here on a canvas at the picture's own size (core has
 * no canvas); the picture file itself is only read.
 */
async function markedCopy(client: ApiClient, ref: ArtRef): Promise<Blob> {
  const url = await client.artFileUrl(ref.id, ref.kind === 'image' ? 'file' : 'angle');
  try {
    const image = new Image();
    image.src = url;
    await image.decode();
    const canvas = document.createElement('canvas');
    canvas.width = image.naturalWidth;
    canvas.height = image.naturalHeight;
    const context = canvas.getContext('2d');
    if (!context) throw new Error('No canvas.');
    context.drawImage(image, 0, 0);
    drawMarks(context, ref.marks, canvas.width, canvas.height);
    return await new Promise<Blob>((resolve, reject) => canvas.toBlob((blob) => (blob ? resolve(blob) : reject(new Error('No picture.'))), 'image/png'));
  } finally {
    URL.revokeObjectURL(url);
  }
}

/** The marks on a canvas, the same shapes as the window's layer and the exported page (shared/art-marks.ts marksSvg). */
export function drawMarks(context: CanvasRenderingContext2D, marks: readonly ArtMark[], width: number, height: number): void {
  const line = markLineFor(width, height);
  const badge = Math.max(10, line * 5);
  context.lineCap = 'round';
  context.lineJoin = 'round';
  for (const mark of [...marks].sort((a, b) => a.n - b.n)) {
    const colour = MARK_FILE_COLOURS[mark.colour];
    const trace = () => {
      context.beginPath();
      if (mark.kind === 'box') context.rect((mark.x ?? 0) * width, (mark.y ?? 0) * height, (mark.w ?? 0) * width, (mark.h ?? 0) * height);
      else if (mark.kind === 'circle') context.ellipse(((mark.x ?? 0) + (mark.w ?? 0) / 2) * width, ((mark.y ?? 0) + (mark.h ?? 0) / 2) * height, ((mark.w ?? 0) / 2) * width, ((mark.h ?? 0) / 2) * height, 0, 0, Math.PI * 2);
      else if (mark.kind === 'arrow') {
        const [a, b] = mark.points as [[number, number], [number, number]];
        const [ax, ay, bx, by] = [a[0] * width, a[1] * height, b[0] * width, b[1] * height];
        const angle = Math.atan2(by - ay, bx - ax);
        const head = line * 5;
        context.moveTo(ax, ay);
        context.lineTo(bx, by);
        context.moveTo(bx - head * Math.cos(angle + 0.5), by - head * Math.sin(angle + 0.5));
        context.lineTo(bx, by);
        context.lineTo(bx - head * Math.cos(angle - 0.5), by - head * Math.sin(angle - 0.5));
      } else if (mark.kind === 'brush') (mark.points ?? []).forEach((point, index) => (index === 0 ? context.moveTo(point[0] * width, point[1] * height) : context.lineTo(point[0] * width, point[1] * height)));
    };
    if (mark.kind !== 'pin') {
      trace();
      context.strokeStyle = MARK_FILE_COLOURS.ink;
      context.lineWidth = line * 2.4;
      context.stroke();
      context.strokeStyle = colour;
      context.lineWidth = line;
      context.stroke();
    }
    const anchor = mark.kind === 'box' || mark.kind === 'circle' ? [(mark.x ?? 0) * width, (mark.y ?? 0) * height] : [(mark.points ?? [[0, 0]])[0]![0] * width, (mark.points ?? [[0, 0]])[0]![1] * height];
    context.beginPath();
    context.arc(anchor[0]!, anchor[1]!, badge, 0, Math.PI * 2);
    context.fillStyle = colour;
    context.fill();
    context.strokeStyle = MARK_FILE_COLOURS.ink;
    context.lineWidth = line;
    context.stroke();
    context.fillStyle = MARK_FILE_COLOURS.ink;
    context.font = `900 ${Math.round(badge * 1.1)}px sans-serif`;
    context.textAlign = 'center';
    context.textBaseline = 'middle';
    context.fillText(String(mark.n), anchor[0]!, anchor[1]!);
  }
}
