import type { CommitMessagePreview, CommitMessageSent } from '../shared/api-types.ts';

// #30: what was shown before the button and what the request really carried are worked out at two moments; the
// staged files may change in between. This says where they differ, for the page to point out.

/** One line per file that differs: added, gone, or sent differently (contents or name only). Empty when the same. */
export function sentDifferences(shown: Pick<CommitMessagePreview, 'files' | 'sentBytes'>, sent: CommitMessageSent): string[] {
  const before = new Map(shown.files.map((file) => [file.path, file.withheld]));
  const after = new Map(sent.files.map((file) => [file.path, file.withheld]));
  const differences: string[] = [];
  for (const [path, withheld] of after) {
    if (!before.has(path)) differences.push(`+ ${path}`);
    else if (before.get(path) !== withheld) differences.push(`~ ${path}`);
  }
  for (const path of before.keys()) if (!after.has(path)) differences.push(`- ${path}`);
  return differences;
}
