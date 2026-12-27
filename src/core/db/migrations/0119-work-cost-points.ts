import type { Migration } from '../migrate.ts';

// What the service reported in its own points, beside the dollars put down for the same work: the two are never added
// or converted, and the dollars go on counting towards the month's limit. Only added.
export const workCostPoints: Migration = {
  version: 119,
  name: 'work-cost-points',
  sql: `
    ALTER TABLE work_costs ADD COLUMN also_unit TEXT;
    ALTER TABLE work_costs ADD COLUMN also_amount INTEGER CHECK ((also_amount IS NULL) = (also_unit IS NULL) AND also_amount >= 0);
  `,
};
