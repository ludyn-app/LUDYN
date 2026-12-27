import type { Migration } from '../migrate.ts';

// Deleted chapters come back at their place in the contents ("拿回來的章回到原本的位置"). The place in README.md's list
// when the chapter was deleted; empty for chapters deleted before this.
export const designChapterDeletedPlace: Migration = {
  version: 41,
  name: 'design-chapter-deleted-place',
  sql: `
    ALTER TABLE design_chapters ADD COLUMN deleted_place INTEGER;
  `,
};
