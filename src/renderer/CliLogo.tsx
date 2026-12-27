import antigravityLogo from '@assets/vendor-logos/antigravity-symbol-full-color.svg?url';
import claudeLogo from '@assets/vendor-logos/claude-spark-clay.svg?url';
import openaiLogo from '@assets/vendor-logos/openai.svg?url';
import type { CliId } from '../shared/api-types.ts';
import { CLI_LETTERS, CLI_WORD, markOf } from './cli-marks.ts';
import { CLI_NAME } from './ui.tsx';
import './cli-word.css';

// The maker's logo for each CLI, only to show which one a member uses. The logos belong to their companies and are not
// under LUDYN's licence (assets/vendor-logos/NOTICE): never another colour, other proportions or words added.
// Every logo on screen comes from this one file and the one folder assets/vendor-logos/. Which company is shown by its
// name instead is set in cli-marks.ts.

const LOGO: Record<CliId, string> = { 'claude-code': claudeLogo, codex: openaiLogo, antigravity: antigravityLogo };

/** The logo's address, for the few places drawn without React (the office's boards); null: write CLI_WORD instead. */
export const cliLogoUrl = (cli: CliId): string | null => (markOf(cli, false) === 'logo' ? LOGO[cli] : null);

/** The middle of a usage ring: the logo, or the CLI's two letters. */
export function CliCoin({ cli }: { cli: CliId }) {
  return markOf(cli, false) === 'word' ? <span className="cli-letters" data-testid="cli-letters" aria-hidden="true">{CLI_LETTERS[cli]}</span> : <CliLogo cli={cli} size={13} tooltip={false} />;
}

/** The name in words, only for a CLI that is shown by its name: beside its usage ring. */
export function CliWord({ cli }: { cli: CliId }) {
  return markOf(cli, false) === 'word' ? <span className="cli-word" data-testid="cli-word" data-cli={cli}>{CLI_WORD[cli]}</span> : null;
}

/**
 * The logo as an <img> (so the ids inside a drawing never clash when the same logo is on screen twice). The CLI's
 * name is the accessible name (unless `decorative`) and the tooltip (unless `tooltip` is false, for a parent whose own
 * tooltip already names the CLI and says more). A CLI shown by its name (cli-marks.ts) gets its name here, or nothing
 * when the name is written right beside the mark anyway (`named`, as a decorative logo's is unless told otherwise).
 */
export function CliLogo({ cli, size = 14, decorative = false, named = decorative, tooltip = true }: { cli: CliId; size?: number; decorative?: boolean; named?: boolean; tooltip?: boolean }) {
  const mark = markOf(cli, named);
  if (mark === 'nothing') return null;
  if (mark === 'word') return <CliWord cli={cli} />;
  return (
    <img
      className="cli-logo"
      data-testid="cli-logo"
      data-cli={cli}
      src={LOGO[cli]}
      width={size}
      height={size}
      alt={decorative ? '' : CLI_NAME[cli]}
      title={decorative || !tooltip ? undefined : CLI_NAME[cli]}
      draggable={false}
    />
  );
}
