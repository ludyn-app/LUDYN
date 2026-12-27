// "Leaving a shift note…" while LUDYN closes (see src/main/closing-notice.ts).

import en from './locales/en.json';
import zhTW from './locales/zh-TW.json';
import './tokens.css';

const language = new URLSearchParams(location.search).get('language');
const useEnglish = language ? language === 'en' : !navigator.language.toLowerCase().startsWith('zh');
(document.getElementById('line') as HTMLElement).textContent = (useEnglish ? en : zhTW)['say.closing.leavingNote'];
