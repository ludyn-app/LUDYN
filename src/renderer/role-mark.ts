import type { Role } from '../shared/api-types.ts';
import { t } from './i18n.ts';
import { sameAsBuiltin } from './role-same.ts';

/** A role's title where only words can go (the options of a menu); elsewhere RoleYours.tsx shows the small 「你的」. */
export const roleTitle = (role: Role, roles: readonly Role[]): string => (sameAsBuiltin(role, roles) ? t('name.role.yoursOf', { role: role.title }) : role.title);
