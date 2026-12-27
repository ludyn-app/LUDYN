import { t } from './i18n.ts';

/**
 * Asked as the design doc, the GDD, the game's text or the first art board is made: LUDYN keeps it (nothing goes into the
 * project), unless the user wants it in the project's folder, to share it through git.
 */
export function KeepWhere({ inProject, onChange }: { inProject: boolean; onChange(inProject: boolean): void }) {
  return (
    <div className="keepwhere" data-testid="keep-where">
      <label>
        <input type="checkbox" className="check" checked={inProject} data-testid="keep-in-project" onChange={(event) => onChange(event.target.checked)} />
        {t('do.places.inProject')}
      </label>
      <small>{t(inProject ? 'say.places.inProject' : 'say.places.inLudyn')}</small>
    </div>
  );
}
