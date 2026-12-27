import type { CliId, CliInfo, Member, Role } from '../shared/api-types.ts';

// What the cast screen picks, apart from drawing it.

/** A name nobody in the project has yet: "小安", then "小安 2", "小安 3". */
export function freeName(wanted: string, members: readonly Member[]): string {
  const taken = new Set(members.map((member) => member.name));
  if (!taken.has(wanted)) return wanted;
  for (let number = 2; ; number += 1) {
    if (!taken.has(`${wanted} ${number}`)) return `${wanted} ${number}`;
  }
}

/** The order of the row: presets, then the user's saved presets, then the blank one. */
export function castRow(roles: readonly Role[]): Role[] {
  const presets = roles.filter((role) => role.kind === 'builtin' && role.id !== 'custom');
  const mine = roles.filter((role) => role.kind === 'custom' && role.listed);
  const blank = roles.filter((role) => role.id === 'custom');
  return [...presets, ...mine, ...blank];
}

/**
 * A preset whose member has no portrait yet: a letter of the job stands in for it
 * (role-tile.ts).
 */
export const portraitToCome = (role: Role): boolean => role.kind === 'builtin' && role.pending.includes('avatar');

/** Roles an applicant may turn up as: the ones that come with a job to do, and with a face to show at the door. */
export function applicantRoles(roles: readonly Role[]): Role[] {
  const withJob = roles.filter((role) => role.instructions.trim() !== '' && role.listed && !portraitToCome(role));
  return withJob.length > 0 ? withJob : [...roles];
}

/**
 * The CLI to use: the suggested one when it is installed; otherwise the first installed one, with that CLI's own
 * model and effort (the suggested ones belong to the other CLI). None installed: null.
 */
export function cliFor(role: Role, clis: readonly CliInfo[]): { cli: CliId; model: string; effort: string; instead: boolean } | null {
  const suggested = clis.find((info) => info.id === role.suggested.cli);
  if (suggested?.available) return { cli: suggested.id, model: role.suggested.model, effort: role.suggested.effort, instead: false };
  const other = clis.find((info) => info.available);
  return other ? { cli: other.id, model: '', effort: '', instead: true } : null;
}
