import type { Migration } from '../migrate.ts';

// Two columns:
// - asks_target: the round was started while the target play time was not filled in, so its text asked the member to
//   make "What is the target play time?" the first question; target_question_id: that question, once it came in (the
//   first question of the first batch, when it was taken). Only that question is offered as the target.
// - redo_sent_revision: the chapter's version for which "請〈隊員〉照新版重寫" was last sent for this redraft; it is
//   sent once per new version.
// - told_revision: the chapter's version (0: deleted) for which "告訴〈隊員〉企劃書改了" was last sent for this link;
//   sent once per version.
export const designTargetQuestionAndRedo: Migration = {
  version: 35,
  name: 'design-target-question-and-redo',
  sql: `
    ALTER TABLE design_rounds ADD COLUMN asks_target INTEGER NOT NULL DEFAULT 0;
    ALTER TABLE design_rounds ADD COLUMN target_question_id TEXT;
    ALTER TABLE design_redrafts ADD COLUMN redo_sent_revision INTEGER;
    ALTER TABLE design_links ADD COLUMN told_revision INTEGER;
  `,
};
