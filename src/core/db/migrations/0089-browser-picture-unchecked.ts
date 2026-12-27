import type { Migration } from '../migrate.ts';

// A picture from the browser extension is taken by core with its header checked, then decoded once in LUDYN's window
// and its decoded sides and pixels checked again, as a pasted one is. Until the window has done so the reference is
// marked unchecked; when no window is open it waits for the art page to be opened next.
export const browserPictureUnchecked: Migration = {
  version: 89,
  name: 'browser-picture-unchecked',
  sql: `
    ALTER TABLE art_refs ADD COLUMN unchecked INTEGER NOT NULL DEFAULT 0;
  `,
};
