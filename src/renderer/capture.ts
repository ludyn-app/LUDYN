// The screenshot overlay page (see src/main/screen-capture.ts). Drag to choose a rectangle;
// Esc, or a click without dragging, cancels.

import type { CaptureApi } from '../shared/shell-api.ts';
import en from './locales/en.json';
import zhTW from './locales/zh-TW.json';

const api = (window as unknown as { ludynCapture: CaptureApi }).ludynCapture;
const byId = (id: string) => document.getElementById(id) as HTMLElement;

const language = new URLSearchParams(location.search).get('language');
const useEnglish = language ? language === 'en' : !navigator.language.toLowerCase().startsWith('zh');
byId('hint').textContent = (useEnglish ? en : zhTW)['say.capture.how'];

void api.getScreenImage().then((image) => {
  (byId('screen') as HTMLImageElement).src = image;
});

let start: { x: number; y: number } | null = null;

function rectangleTo(x: number, y: number) {
  const left = Math.min(start!.x, x);
  const top = Math.min(start!.y, y);
  return { x: left, y: top, width: Math.abs(x - start!.x), height: Math.abs(y - start!.y) };
}

/** Dims everything outside the box. With no box, the whole screen is dimmed. */
function draw(box: { x: number; y: number; width: number; height: number } | null) {
  const place = (id: string, left: number, top: number, width: number, height: number) =>
    Object.assign(byId(id).style, { left: `${left}px`, top: `${top}px`, width: `${width}px`, height: `${height}px` });
  const { innerWidth: fullWidth, innerHeight: fullHeight } = window;
  if (!box) {
    place('shade-top', 0, 0, fullWidth, fullHeight);
    for (const id of ['shade-left', 'shade-right', 'shade-bottom']) place(id, 0, 0, 0, 0);
    byId('box').hidden = true;
    return;
  }
  place('shade-top', 0, 0, fullWidth, box.y);
  place('shade-bottom', 0, box.y + box.height, fullWidth, fullHeight - box.y - box.height);
  place('shade-left', 0, box.y, box.x, box.height);
  place('shade-right', box.x + box.width, box.y, fullWidth - box.x - box.width, box.height);
  place('box', box.x, box.y, box.width, box.height);
  byId('box').hidden = false;
}
draw(null);

window.addEventListener('mousedown', (event) => {
  if (event.button !== 0) return;
  start = { x: event.clientX, y: event.clientY };
  byId('hint').hidden = true;
});
window.addEventListener('mousemove', (event) => {
  if (start) draw(rectangleTo(event.clientX, event.clientY));
});
window.addEventListener('mouseup', (event) => {
  if (!start) return;
  const box = rectangleTo(event.clientX, event.clientY);
  start = null;
  void api.finish(box.width >= 4 && box.height >= 4 ? box : null);
});
window.addEventListener('keydown', (event) => {
  if (event.key === 'Escape') void api.finish(null);
});
window.addEventListener('contextmenu', (event) => {
  event.preventDefault();
  void api.finish(null);
});
