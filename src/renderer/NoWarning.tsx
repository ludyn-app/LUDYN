import type { CliId, CliInfo } from '../shared/api-types.ts';
import { t } from './i18n.ts';

/**
 * Where a member's CLI is chosen: the line saying that this one is not reminded of the Shelf's pitfalls before it
 * acts. Nothing for a CLI that is.
 */
export function NoWarning({ cli, clis }: { cli: CliId; clis: readonly CliInfo[] }) {
  const info = clis.find((candidate) => candidate.id === cli);
  if (info?.warnsBeforeActing !== false) return null;
  return (
    <p className="form__hint cli-no-warning" data-testid="cli-no-warning">
      {t('say.cli.noWarning', { cli: info.displayName })}
    </p>
  );
}
