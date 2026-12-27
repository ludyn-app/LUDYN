// The one-line drawer note box (see src/main/quick-note.ts). Enter saves, Esc cancels.

import type { NoteApi } from '../shared/shell-api.ts';
import en from './locales/en.json';
import zhTW from './locales/zh-TW.json';
import './tokens.css';

const api = (window as unknown as { ludynNote: NoteApi }).ludynNote;
const language = new URLSearchParams(location.search).get('language');
const useEnglish = language ? language === 'en' : !navigator.language.toLowerCase().startsWith('zh');
const texts = useEnglish ? en : zhTW;

const line = document.getElementById('line') as HTMLInputElement;
(document.getElementById('label') as HTMLElement).textContent = texts['name.drawer'];
line.placeholder = texts['say.drawer.placeholder'];
line.focus();

let sent = false;
(document.getElementById('form') as HTMLFormElement).addEventListener('submit', (event) => {
  event.preventDefault();
  if (sent) return;
  sent = true;
  void api.save(line.value);
});
window.addEventListener('keydown', (event) => {
  if (event.key === 'Escape') void api.cancel();
});
