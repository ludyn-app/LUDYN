import { t } from '../i18n.ts';

// Why nothing is looked up outside while the user has not filled in a contact, and the way to the field in Settings.
// LUDYN suggests no address: not the account's, not git's.

export function NoContact({ onFill }: { onFill?: () => void }) {
  return (
    <div className="mdialog__notice" role="status" data-testid="market-no-contact">
      <p>{t('say.market.noContact')}</p>
      {onFill && (
        <button type="button" className="button button--primary" data-testid="market-fill-contact" onClick={onFill}>
          {t('do.market.fillContact')}
        </button>
      )}
    </div>
  );
}
