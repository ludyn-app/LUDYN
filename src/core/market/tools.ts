import { escapeMarkdown, TO_CHECK, valueText } from '../../shared/market-cite.ts';
import { MARKET_FIELDS, type MarketTroubleView } from '../../shared/market.ts';
import { ApiError } from '../errors.ts';
import { footnoteLine } from './check.ts';
import type { Asker, Language, Market } from './market.ts';
import { DESCRIPTIONS, MATERIAL, REFUSAL } from './say.ts';

// A member's two tools (names, parameters). They look at what this computer read first; a member's lookups outside
// are limited per quest (market.ts).

export interface MarketToolDeps {
  market: Market;
  member(memberId: string): { name: string; projectId: string | undefined; questId: string | null } | undefined;
  languageOf(memberId: string): Language;
}

const str = (value: unknown) => (typeof value === 'string' ? value : '');
const text = { type: 'string' };

export function marketTools(deps: MarketToolDeps): Array<{ name: string; description: string; inputSchema: Record<string, unknown>; run(memberId: string, args: Record<string, unknown>): unknown }> {
  const { market } = deps;
  const askerOf = (memberId: string) => {
    const member = deps.member(memberId);
    if (!member || member.projectId === undefined) throw new ApiError(404, 'member_not_found', 'No such member in a project.');
    return { projectId: member.projectId, asker: { kind: 'member', memberId, name: member.name, questId: member.questId } satisfies Asker };
  };
  /** A refusal in the member's language, when there is a sentence for it. */
  const said = async <T>(language: Language, run: () => T | Promise<T>): Promise<T> => {
    try {
      return await run();
    } catch (error) {
      if (error instanceof ApiError && error.code in REFUSAL) throw new ApiError(error.status, error.code, REFUSAL[error.code as keyof typeof REFUSAL][language]);
      throw error;
    }
  };
  const problems = (troubles: readonly MarketTroubleView[]) => (troubles.length > 0 ? { problems: troubles.map((one) => ({ source: one.source, problem: one.trouble, ...(one.until ? { until: one.until } : {}) })) } : {});

  return [
    {
      name: 'find_market_facts',
      description: DESCRIPTIONS.find_market_facts,
      inputSchema: { type: 'object', properties: { title: text, games: { type: 'array', items: text } } },
      run: (memberId, args) => {
        const language = deps.languageOf(memberId);
        return said(language, async () => {
          const { asker, projectId } = askerOf(memberId);
          const title = str(args['title']);
          if (!Array.isArray(args['games'])) {
            const found = await market.search(title, asker, { language });
            return { source: MATERIAL[language], candidates: found.candidates.map(({ key, name, note, source }) => ({ key, name, ...(note ? { note } : {}), source })), ...problems(found.troubles) };
          }
          const games = await market.facts(args['games'].map(str), asker, { language, askedAs: title });
          return {
            source: MATERIAL[language],
            games: games.map((game) => ({
              key: game.key,
              name: game.name,
              facts: MARKET_FIELDS.flatMap((field): Array<Record<string, string | null>> => {
                const fact = game.facts.find((one) => one.field === field);
                if (!fact) return [];
                if (fact.state !== 'value') return [{ field, state: fact.state, write: TO_CHECK[language] }];
                const value = valueText(field, fact.values, language);
                return [{ field, state: fact.state, value, source: fact.source, read_at: fact.readAt, write: `${escapeMarkdown(value)}[^${fact.cite}]` }];
              }),
              footnotes: game.reads.flatMap((read) => {
                const known = market.cite(read.cite, projectId, language);
                return known.known ? [footnoteLine(read.cite, known, language)] : [];
              }),
              ...problems(game.troubles),
            })),
          };
        });
      },
    },
    {
      name: 'cite_market_fact',
      description: DESCRIPTIONS.cite_market_fact,
      inputSchema: {
        type: 'object',
        properties: { game: text, field: { type: 'string', enum: [...MARKET_FIELDS, 'other'] }, value: text, url: text, where_on_page: text },
        required: ['game', 'field', 'value', 'url'],
      },
      run: (memberId, args) => {
        const language = deps.languageOf(memberId);
        return said(language, () => {
          const { asker, projectId } = askerOf(memberId);
          const note = market.note(projectId, asker, { game: str(args['game']), field: str(args['field']), value: str(args['value']), url: str(args['url']), place: str(args['where_on_page']) });
          const known = market.cite(note.cite, projectId, language);
          return { write: `${escapeMarkdown(note.value)}[^${note.cite}]`, footnotes: known.known ? [footnoteLine(note.cite, known, language)] : [] };
        });
      },
    },
  ];
}
