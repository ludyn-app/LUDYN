import { mkdirSync, renameSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { BrowserWindow } from 'electron';

// Turns an SVG LUDYN wrote itself into a PNG (the picture of a simulation). nativeImage reads no SVG, so a hidden
// sandboxed page does: as the source of an image an SVG runs no script and loads nothing. Not the room members'
// simulations run in.

const PAGE = `data:text/html;charset=utf-8,${encodeURIComponent('<!doctype html><meta http-equiv="Content-Security-Policy" content="default-src \'none\'; img-src data:">')}`;
const LIMIT_MS = 15_000;
const SIDE_MAX = 4096;

export async function drawSvg(svg: string, target: string, width: number, height: number): Promise<boolean> {
  if (![width, height].every((side) => Number.isInteger(side) && side > 0 && side <= SIDE_MAX)) return false;
  const page = new BrowserWindow({ show: false, width: 200, height: 100, webPreferences: { sandbox: true, contextIsolation: true, nodeIntegration: false, spellcheck: false, backgroundThrottling: false } });
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    page.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
    const source = `data:image/svg+xml;base64,${Buffer.from(svg, 'utf8').toString('base64')}`;
    const drawing = page.loadURL(PAGE).then(
      () =>
        page.webContents.executeJavaScript(`(async () => {
          const image = new Image();
          image.src = ${JSON.stringify(source)};
          await image.decode();
          const canvas = document.createElement('canvas');
          canvas.width = ${width};
          canvas.height = ${height};
          canvas.getContext('2d').drawImage(image, 0, 0, ${width}, ${height});
          return canvas.toDataURL('image/png');
        })()`) as Promise<string>,
    );
    const made = await Promise.race([drawing, new Promise<null>((resolve) => (timer = setTimeout(() => resolve(null), LIMIT_MS)))]);
    const prefix = 'data:image/png;base64,';
    if (typeof made !== 'string' || !made.startsWith(prefix)) return false;
    mkdirSync(path.dirname(target), { recursive: true });
    writeFileSync(`${target}.tmp`, Buffer.from(made.slice(prefix.length), 'base64'));
    renameSync(`${target}.tmp`, target);
    return true;
  } finally {
    clearTimeout(timer);
    if (!page.isDestroyed()) page.destroy();
  }
}
