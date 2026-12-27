// Which of the pictures in assets/heads count, and which one a face shows. Apart from heads.tsx, which has the
// files from Vite, so that it can be tested on made-up ones.

export type HeadSize = 'safe' | 'full';
export const EXPRESSIONS = ['fresh', 'working', 'asking', 'finished', 'crashed', 'break'] as const;
export type Expression = (typeof EXPRESSIONS)[number];

/** Per role: the URL of each expression drawn for it. `fresh` is always there. */
export type HeadSet = Record<string, Record<HeadSize, Partial<Record<Expression, string>> & { fresh: string }>>;

/**
 * The heads in `files` (…/<size>/<role>/<expression>.png → URL). A role has a head as soon as it has `fresh`; any other
 * expression may be missing. Each counts only with both sizes there, so that a member wears the same one everywhere.
 */
export function headSet(files: Readonly<Record<string, string>>): HeadSet {
  const urls = new Map<string, string>();
  const roles = new Set<string>();
  for (const [file, url] of Object.entries(files)) {
    const [size, role, name] = file.split('/').slice(-3) as [string, string, string];
    urls.set(`${size}/${role}/${name}`, url);
    roles.add(role);
  }
  const set: HeadSet = {};
  for (const role of roles) {
    const both = EXPRESSIONS.flatMap((one) => {
      const safe = urls.get(`safe/${role}/${one}.png`);
      const full = urls.get(`full/${role}/${one}.png`);
      return safe && full ? [{ one, safe, full }] : [];
    });
    const fresh = both.find(({ one }) => one === 'fresh');
    if (!fresh) continue;
    set[role] = {
      safe: { ...Object.fromEntries(both.map(({ one, safe }) => [one, safe])), fresh: fresh.safe },
      full: { ...Object.fromEntries(both.map(({ one, full }) => [one, full])), fresh: fresh.full },
    };
  }
  return set;
}

/** The expression a role's face shows: the one asked for when it is drawn, otherwise (away, none, not drawn) fresh. */
export function expressionShown(set: HeadSet, role: string, wanted: string | undefined): Expression {
  const expression = wanted as Expression;
  return EXPRESSIONS.includes(expression) && set[role]?.safe[expression] ? expression : 'fresh';
}
