/** The cards of LUDYN's own that each of the cast's roles begins with (#27; assets/skills). */
export const ROLE_CARDS: Readonly<Record<string, readonly string[]>> = {
  assistant: ['small-job-done', 'find-things'],
  designer: ['testable-requirement', 'player-flow', 'still-undecided'],
  engineer: ['smallest-testable', 'root-cause-first', 'clear-handover'],
  'tech-artist': ['one-angle-first', 'measure-performance'],
  artist: ['rough-first', 'asset-provenance'],
  balancer: ['simulate-numbers', 'compare-target-time'],
  tester: ['reproducible-issue', 'test-by-acceptance'],
  'sound-designer': ['sounds-from-actions', 'measure-loudness', 'listen-list'],
  writer: ['voice-first', 'one-line-per-row', 'check-against-lore'],
  localizer: ['glossary-first', 'does-it-fit'],
  producer: ['plain-progress', 'options-not-decisions'],
};

/**
 * Whether they are handed out by themselves. Off until the user has read them: until then they are in the cabinet to be
 * read, and handed out by the user only.
 */
export const HAND_OUT = false;
