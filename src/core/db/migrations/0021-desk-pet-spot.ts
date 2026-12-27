import type { Migration } from '../migrate.ts';

// Where the desk pet was last (#48): kept with the main window's place, in the one workspace row.
export const deskPetSpot: Migration = {
  version: 21,
  name: 'desk-pet-spot',
  sql: `
    ALTER TABLE workspace ADD COLUMN desk_pet_x INTEGER;
    ALTER TABLE workspace ADD COLUMN desk_pet_y INTEGER;
    ALTER TABLE workspace ADD COLUMN desk_pet_width INTEGER;
    ALTER TABLE workspace ADD COLUMN desk_pet_height INTEGER;
    ALTER TABLE workspace ADD COLUMN desk_pet_light INTEGER NOT NULL DEFAULT 0;
  `,
};
