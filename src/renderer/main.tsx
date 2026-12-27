import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { App } from './App.tsx';
import { getLocale } from './i18n.ts';
import { watchTicks } from './tick.ts';
import './tokens.css';
import './styles.css';
import './layout.css';
import './p2.css';
import './redesign.css';
import './members.css';
import './teamwork.css';
import './people.css';
import './run-sheet.css';
import './stamp-map.css';
import './bench.css';
import './wiki.css';
// The look's layers go last.
import './look.css';
// The left rail and the 44 px top bar (topbar option B), after the look.
import './rail.css';
// The street-sticker game feel on every screen, last of all.
import './gamefeel.css';
// The office's boards, name tags and menu (office/office-scene.ts), over the game feel.
import './office.css';
// The Git page's views and the branch tree (BranchTree.tsx).
import './branch-tree.css';
// The system map filled in (SystemMapPanel.tsx; priority 3-1).
import './system-map-board.css';
// The crew frame, last.
import './crew-frame.css';
// The default members' heads, shown whole (heads.tsx), after everything that sizes a face.
import './heads.css';
// The sticker restyle: last, so it wins over what it replaces.
import './stickers.css';
// What the user's pins asked for: the switch, the check boxes, the cards off the crew page.
import './feel.css';
// More than ten members in the crew column: one line a row.
// Colours by use, and the dark look.
import './night.css';

watchTicks();
document.documentElement.lang = getLocale() === 'zh-TW' ? 'zh-Hant-TW' : 'en';

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <App />
  </StrictMode>,
);
