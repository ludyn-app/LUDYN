import type { CliId } from '../shared/api-types.ts';

// How LUDYN shows which company's CLI something is about, one line for each company: 'logo' is its logo
// (assets/vendor-logos/), 'name' its name in words. This is the one place to change when a company asks for its logo to
// be taken down; the other companies stay as they are. The logo's file and its import in CliLogo.tsx can go afterwards.
export const CLI_MARK: Readonly<Record<CliId, 'logo' | 'name'>> = {
  'claude-code': 'logo',
  codex: 'logo',
  antigravity: 'logo',
};

/** The name where there is no room for "CLI". */
export const CLI_WORD: Readonly<Record<CliId, string>> = { 'claude-code': 'Claude Code', codex: 'Codex', antigravity: 'Antigravity' };
/** Inside a usage ring, where only two letters fit; the name stands beside it and in its card. */
export const CLI_LETTERS: Readonly<Record<CliId, string>> = { 'claude-code': 'CC', codex: 'Cx', antigravity: 'AG' };

/** What stands at a CLI's mark. `named`: its name is written right beside it, so without the logo nothing is needed. */
export function markOf(cli: CliId, named: boolean, marks: Readonly<Record<CliId, 'logo' | 'name'>> = CLI_MARK): 'logo' | 'word' | 'nothing' {
  if (marks[cli] === 'logo') return 'logo';
  return named ? 'nothing' : 'word';
}
