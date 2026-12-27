import type { Migration } from '../migrate.ts';

// A template's own id: restore, rename and delete name a template by its id, never by its name, so a template
// renamed and a new one given the old name are never mixed up. Rows without one get it the first time they are
// listed.
export const designTemplateId: Migration = {
  version: 37,
  name: 'design-template-id',
  sql: `
    ALTER TABLE design_templates ADD COLUMN id TEXT;
  `,
};
