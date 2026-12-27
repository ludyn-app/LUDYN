import type { Migration } from '../migrate.ts';

// Asset orders and service members who work by hand.
//
// service_members.way: how it works. 'own_tool' is every service member there was: LUDYN calls one of the user's own tools.
// 'by_hand': the user makes the thing in an outside program and puts the files in a folder; its server_id, call_tool and
// terms_agreed_at are empty, and nothing is ever called or sent for it. tool and plan: the program and the account's plan,
// copied into the record of where files came from.
//
// asset_orders: one per piece of work, from the draft on; a quest sent back gets a new one. pictures: project-relative
// paths (JSON). spec: { format, triangles, rig, textures, other } (JSON). placed: the accepted files' paths (JSON).
// What came through the folder is not here: src/core/service/inbox.ts keeps that beside its copies. work_costs.work_id and
// asset_origins.work_id are the order's id.
export const assetOrders: Migration = {
  version: 116,
  name: 'asset-orders',
  sql: `
    ALTER TABLE service_members ADD COLUMN way TEXT NOT NULL DEFAULT 'own_tool' CHECK (way IN ('own_tool', 'by_hand'));
    ALTER TABLE service_members ADD COLUMN tool TEXT NOT NULL DEFAULT '';
    ALTER TABLE service_members ADD COLUMN plan TEXT NOT NULL DEFAULT 'unknown' CHECK (plan IN ('free', 'paid', 'unknown'));

    CREATE TABLE asset_orders (
      id             TEXT PRIMARY KEY,
      service_id     TEXT NOT NULL REFERENCES service_members (id) ON DELETE CASCADE,
      quest_id       TEXT REFERENCES quests (id) ON DELETE SET NULL,
      title          TEXT NOT NULL,
      kind           TEXT NOT NULL CHECK (kind IN ('model', 'picture', 'sound', 'voice', 'other')),
      text           TEXT NOT NULL,
      spec           TEXT NOT NULL,
      done_when      TEXT NOT NULL,
      pictures       TEXT NOT NULL,
      out_folder     TEXT NOT NULL,
      state          TEXT NOT NULL CHECK (state IN ('draft', 'making', 'handed_in', 'accepted', 'returned', 'dropped')),
      -- a member's id; NULL: the user, or LUDYN from the quest
      written_by     TEXT,
      sent_back_note TEXT NOT NULL DEFAULT '',
      placed         TEXT NOT NULL DEFAULT '[]',
      created_at     TEXT NOT NULL,
      started_at     TEXT,
      settled_at     TEXT
    ) STRICT;
    CREATE INDEX asset_orders_by_service ON asset_orders (service_id, created_at);
    CREATE INDEX asset_orders_by_quest ON asset_orders (quest_id);
    -- A quest is worked on once at a time.
    CREATE UNIQUE INDEX asset_orders_open_by_quest ON asset_orders (quest_id) WHERE state IN ('draft', 'making', 'handed_in');
  `,
};
