import type { Migration } from '../migrate.ts';

// Art references, second version: a reference the user pinned from the play window keeps whether the page itself said
// its works may not be used by AI (a noai or noimageai meta or X-Robots-Tag, a TDMRep reservation). The site's own
// default (ArtStation, DeviantArt) is worked out from the address, as before.
export const artPins: Migration = {
  version: 48,
  name: 'art-pins',
  sql: `
    ALTER TABLE art_refs ADD COLUMN no_ai_page INTEGER NOT NULL DEFAULT 0;
  `,
};
