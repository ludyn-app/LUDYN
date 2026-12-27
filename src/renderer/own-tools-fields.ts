// Which variable (or header) of an own tool gets which secret, against what the user last agreed to.

export interface SecretRow {
  field: string;
  /** The secret it gets now; null: it got one last time and gets none now. */
  secret: string | null;
  /** The secret it got last time; null: none. */
  was: string | null;
  changed: boolean;
}

export function secretRows(now: Record<string, string>, agreed: Record<string, string> | null): SecretRow[] {
  const before = agreed ?? {};
  return [...new Set([...Object.keys(now), ...Object.keys(before)])].sort().map((field) => {
    const secret = Object.hasOwn(now, field) ? now[field]! : null;
    const was = Object.hasOwn(before, field) ? before[field]! : null;
    // Never agreed to before: there is nothing it could have changed from.
    return { field, secret, was, changed: agreed !== null && secret !== was };
  });
}
