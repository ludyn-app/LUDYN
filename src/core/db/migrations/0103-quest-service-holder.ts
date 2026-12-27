import type { Migration } from '../migrate.ts';

// A quest can be in a service member's hands. Service members stay out of the members table, which is for those with a
// CLI, sessions and a terminal; so the holder is one of two columns.
//
// quests.holder_service_id: the service member that has it. Both holder columns empty, and only then: it is with the user.
// Both filled is not possible (the CHECK).
// desk_items.service_id: the service member that handed it in or had it, so a return finds it; target_service_id: the one a
// held hand-over was going to. Neither is a reference: after the service member is removed the id still says it was one
// (the name is kept in member_name), and nothing answers to it any more.
//
// Only new, empty columns: nothing the user has is rewritten. The database is still copied first (studio-before-103): this is
// the first of the steps from 103 on, some of which rewrite, and a copy made later cannot be opened by the LUDYN from before.
export const questServiceHolder: Migration = {
  version: 103,
  name: 'quest-service-holder',
  backup: true,
  sql: `
    ALTER TABLE quests ADD COLUMN holder_service_id TEXT REFERENCES service_members (id) ON DELETE SET NULL
      CHECK (holder_service_id IS NULL OR holder_member_id IS NULL);
    CREATE INDEX quests_by_service_holder ON quests (holder_service_id);
    ALTER TABLE desk_items ADD COLUMN service_id TEXT;
    ALTER TABLE desk_items ADD COLUMN target_service_id TEXT;
  `,
};
