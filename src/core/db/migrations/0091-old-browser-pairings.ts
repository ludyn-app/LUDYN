import type { Migration } from '../migrate.ts';

// Pairings made before the extension's challenge (2026-12-14) no longer work: the extension asks LUDYN to prove it
// holds the key by the pairing's public id, which a browser paired before then was never given. They are removed, so
// the settings page no longer lists them; such a browser is paired again. The database cannot tell which extension a
// row belongs to, so the time is the line.
export const oldBrowserPairings: Migration = {
  version: 91,
  name: 'old-browser-pairings',
  sql: `
    DELETE FROM browser_pairings WHERE paired_at < '2026-12-14T10:57:47.000Z';
  `,
};
