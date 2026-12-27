import type { Role } from '../shared/api-types.ts';

// A role the user saved can have the same title as one of LUDYN's own. Wherever both are listed, the user's own then
// says whose it is; a title nobody else has stays as it is. Apart from the words, so it can be tested without a window.

const plain = (title: string) => title.trim().toLocaleLowerCase();

export const sameAsBuiltin = (role: Pick<Role, 'kind' | 'title'>, roles: ReadonlyArray<Pick<Role, 'kind' | 'title'>>): boolean =>
  role.kind === 'custom' && plain(role.title) !== '' && roles.some((other) => other.kind === 'builtin' && plain(other.title) === plain(role.title));
