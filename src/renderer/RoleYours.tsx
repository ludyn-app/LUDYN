import type { Role } from '../shared/api-types.ts';
import { t } from './i18n.ts';
import { sameAsBuiltin } from './role-same.ts';

/** The small 「你的」 beside a role of the user's own that has the title of one of LUDYN's; nothing for any other. */
export function RoleYours({ role, roles }: { role: Role; roles: readonly Role[] }) {
  return sameAsBuiltin(role, roles) ? (
    <small className="role-yours" data-testid="role-yours">
      {t('name.role.yours')}
    </small>
  ) : null;
}
