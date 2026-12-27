import type { Role } from '../../shared/api-types.ts';
import { ROLE_CATALOGS } from '../roles/role-store.ts';
import LIST from './data/assign-terms.json' with { type: 'json' };

// Who a quest looks like work for. A word list, points and thresholds: no AI, no network. Nothing here reads
// the database: assign-advisor.ts does, with the team.

type Kind = 'act' | 'do' | 'thing' | 'hint';
export type Kinds = Partial<Record<Kind, readonly string[]>>;

/** Points by kind. A thing that is being made ("寫對白") counts MADE. */
const POINTS: Record<Kind, number> = { act: 4, do: 4, thing: 2, hint: 1 };
const MADE = 3;
export const SUGGEST = { least: 3, lead: 1 };
export const REMIND = { least: 6, lead: 6, words: 2 };
/** A word that counts towards REMIND.words: more than a hint. */
const REAL_WORD = 1.5;
/** How much each part of a quest counts, and the most it can add. */
const FIELDS = [
  ['title', 1, Infinity],
  ['body', 0.5, 4],
  ['chapter', 0.5, 2],
] as const;
const BODY_LIMIT = 4_000;
/** The longest word shown in a reason, Chinese characters or English letters. */
const SHOWN = { cjk: 12, latin: 30 };

export interface QuestText {
  title: string;
  body: string;
  chapter: string;
}

/** Somebody or something a quest can be given to, and the words that point at it. */
export interface Holder {
  id: string;
  /** Holders of the word list whose words are this holder's too: its preset, and others its scope names. */
  lists: ReadonlySet<string>;
  /** Single words added or taken away, as `list:term`. */
  plus: ReadonlySet<string>;
  minus: ReadonlySet<string>;
  /** The user's own words (a custom role's), matched as they are written. */
  own: readonly string[];
}

const CJK = /[\u3400-\u9fff]/;
const escaped = (text: string) => text.replace(/[.*+?^$()|[\]\\{}]/g, '\\$&');
const stem = (word: string) => (word.length > 4 && word.endsWith('ies') ? `${word.slice(0, -3)}y` : word.length > 3 && /[^s]s$/.test(word) ? word.slice(0, -1) : word);
const plain = (text: string) =>
  text
    .normalize('NFKC')
    .toLowerCase()
    .replace(/https?:\S+/g, ' ')
    .replace(/`[^`]*`/g, ' ')
    .replace(/[’']/g, ' ');

/** "{n}" in a term: up to n characters (Chinese) or words (English) in between. */
function pattern(term: string): RegExp {
  const parts = term.split(/\{(\d+)\}/);
  if (CJK.test(term)) return new RegExp(parts.map((part, at) => (at % 2 ? `[^，。；,;]{0,${part}}?` : escaped(part))).join(''), 'g');
  const words = parts.map((part, at) => (at % 2 ? `(?: [a-z0-9]+){0,${part}}? ` : part.trim().split(/\s+/).map(stem).map(escaped).join(' ')));
  return new RegExp(`(?<![a-z0-9])${words.join('')}(?![a-z0-9])`, 'g');
}

interface Term {
  /** Which holder's list it is in; "own" for a custom role's own word; null for a word that hides others (對話框). */
  list: string | null;
  kind: Kind;
  term: string;
  key: string;
  pattern: RegExp;
}

const termsOf = (list: string, kinds: Kinds): Term[] =>
  (Object.entries(kinds) as Array<[Kind, readonly string[]]>).flatMap(([kind, terms]) => terms.map((term) => ({ list, kind, term, key: `${list}:${term}`, pattern: pattern(term) })));

const ROLE_TERMS: Term[] = Object.entries(LIST.roles as Record<string, Kinds>).flatMap(([role, kinds]) => termsOf(role, kinds));
const MASK: Term[] = LIST.mask.map((term) => ({ list: null, kind: 'hint', term, key: `mask:${term}`, pattern: pattern(term) }));
export const LISTED_ROLES = Object.keys(LIST.roles);

/** A holder that is not a role (a service member), with the words that point at it, for `score`'s `extra`. */
export const serviceTerms = (id: string, words: Kinds): { holder: Holder; terms: Term[] } => ({ holder: { id, lists: new Set([id]), plus: new Set(), minus: new Set(), own: [] }, terms: termsOf(id, words) });

const at = (clause: string, word: string) => (CJK.test(word) ? clause.indexOf(word) : clause.search(new RegExp(`\\b${word}\\b`)));

interface Hit {
  term: Term;
  word: string;
  points: number;
}

/** The words of one text that point at somebody. */
function read(text: string, terms: readonly Term[]): Hit[] {
  const hits: Hit[] = [];
  for (const raw of plain(text).split(/[，。；;,!！?？\n]|\. /)) {
    if (raw.trim() === '') continue;
    let clause = raw.replace(/[a-z0-9]+/g, stem).replace(/([a-z0-9])\s+(?=[a-z0-9])/g, '$1 ');
    // "不用做音效": what comes after it is not asked for.
    const refused = LIST.not.map((word) => at(clause, word)).filter((found) => found >= 0);
    if (refused.length > 0) clause = clause.slice(0, Math.min(...refused));
    const found = terms.flatMap((term) => [...clause.matchAll(term.pattern)].map((match) => ({ term, from: match.index, to: match.index + match[0].length, word: match[0] })));
    found.sort((a, b) => b.to - b.from - (a.to - a.from));
    // The longest word wins: 對話框 is not 對話. A term with a gap does not hide the words inside it.
    const kept: typeof found = [];
    for (const one of found) {
      if (!kept.some((longer) => !longer.term.term.includes('{') && longer.from <= one.from && longer.to >= one.to && longer.to - longer.from > one.to - one.from)) kept.push(one);
    }
    const making = LIST.make.some((word) => at(clause, word) >= 0);
    for (const one of kept) if (one.term.list !== null) hits.push({ term: one.term, word: one.word, points: one.term.kind === 'thing' && making ? MADE : POINTS[one.term.kind] });
  }
  return hits;
}

export interface Scored {
  holder: Holder;
  points: number;
  /** The words behind it, the weightiest first. */
  words: Array<{ key: string; word: string; points: number; kind: Kind }>;
}

const owns = (holder: Holder, term: Term) =>
  term.list === 'own' ? holder.own.includes(term.term) : (holder.lists.has(term.list!) && !holder.minus.has(term.key)) || holder.plus.has(term.key);

/** Every holder's points for a quest, most first; nobody with nothing. `extra`: the words of holders outside the roles. */
export function score(quest: QuestText, holders: readonly Holder[], extra: readonly Term[] = []): Scored[] {
  const own = [...new Set(holders.flatMap((holder) => holder.own))].map((term): Term => ({ list: 'own', kind: 'thing', term, key: `own:${term}`, pattern: pattern(term) }));
  const terms = [...ROLE_TERMS, ...extra, ...MASK, ...own];
  const fields = FIELDS.map(([field, weight, most]) => ({ hits: read(quest[field].slice(0, BODY_LIMIT), terms), weight, most }));
  return holders
    .map((holder): Scored => {
      const result: Scored = { holder, points: 0, words: [] };
      for (const { hits, weight, most } of fields) {
        const acts = hits.filter((hit) => hit.term.kind === 'act');
        // The action decides: with one role's action in the text, what the others' words say counts half.
        const decided = new Set(acts.map((hit) => hit.term.list)).size === 1 && !acts.some((hit) => owns(holder, hit.term));
        const seen = new Set<string>();
        let part = 0;
        for (const hit of hits) {
          if (seen.has(hit.term.key) || !owns(holder, hit.term)) continue;
          seen.add(hit.term.key);
          const points = (decided ? hit.points / 2 : hit.points) * weight;
          part += points;
          result.words.push({ key: hit.term.key, word: hit.word, points, kind: hit.term.kind });
        }
        result.points += Math.min(most, part);
      }
      result.words.sort((a, b) => b.points - a.points);
      return result;
    })
    .filter((one) => one.points > 0)
    .sort((a, b) => b.points - a.points);
}

/** Two holders that score by the same words are one kind of holder: they are not measured against each other. */
const alike = (a: Scored, b: Scored) => a.words.some((word) => b.words.some((other) => other.key === word.key));

export interface Advice {
  /** The best, then the others of its kind. */
  best: Scored[];
  lead: number;
}

/** The kind of holder the quest points at, or null when it is not clear enough to say. */
export function advise(ranked: readonly Scored[]): Advice | null {
  const top = ranked[0];
  if (!top || top.points < SUGGEST.least) return null;
  const best = ranked.filter((one) => one === top || alike(one, top));
  const lead = top.points - (ranked.find((one) => !best.includes(one))?.points ?? 0);
  return lead >= SUGGEST.lead ? { best, lead } : null;
}

/** Roles that help each other out: giving one the other's work is not "plainly out of scope". */
export const near = (a: string | null, b: string | null) => a !== null && b !== null && LIST.near.some((pair) => pair.includes(a) && pair.includes(b));

/** Whether a quest given to somebody who scores nothing for it is worth stopping for once (the first three). */
export function plainlyOutside(advice: Advice): boolean {
  const top = advice.best[0]!;
  return top.points >= REMIND.least && advice.lead >= REMIND.lead && new Set(top.words.filter((one) => one.points >= REAL_WORD).map((one) => one.key)).size >= REMIND.words;
}

// ---- a role's words ------------------------------------------------------------------------------------------

const titleLists = new Map<string, string>();
for (const language of ['zh-TW', 'en'] as const) for (const id of LISTED_ROLES) titleLists.set(ROLE_CATALOGS[language].roles[id]!.title.toLowerCase(), id);

const HANDS_ON = /交給|先問|回報|\bgoes? to\b|\bask\b|\breport/i;
const REFUSES = /不|\bnot\b|\bnever\b|\bdon['’]t\b/i;
const LEADS = /^(負責|只管|專門|處理|主要|以及|還有|幫忙|you own|you write|you make|you set|you handle|you produce|own|handles?|makes?|writes?)\s*/i;
/** Words too general to point at anybody. */
const GENERAL = new Set(['遊戲', '東西', '事情', '其他', '工作', '老闆', '專案', 'game', 'the game', 'work', 'boss', 'things', 'everything']);

interface Reading {
  lists: Set<string>;
  terms: Set<string>;
  phrases: Set<string>;
}

/** What one stretch of a scope names: whole jobs, words of the list, and the user's own words. */
function names(text: string): Reading {
  const reading: Reading = { lists: new Set(), terms: new Set(), phrases: new Set() };
  const words = plain(text).replace(/[a-z0-9]+/g, stem);
  for (const [title, id] of titleLists) if (CJK.test(title) ? words.includes(title) : new RegExp(`\\b${escaped(title.split(' ').map(stem).join(' '))}\\b`).test(words)) reading.lists.add(id);
  for (const hit of read(text.replace(/不|not/gi, ' '), [...ROLE_TERMS, ...MASK])) reading.terms.add(hit.term.key);
  for (const piece of plain(text).split(/[，。、；;,.\n:：/()（）「」]|和|與|及|或|\band\b|\bor\b/)) {
    const phrase = piece.trim().replace(LEADS, '').replace(/^(a|an|the)\s+/, '').trim();
    const fits = CJK.test(phrase) ? phrase.length >= 2 && phrase.length <= 8 && !/[\s的]$/.test(phrase) : phrase.length >= 4 && phrase.split(/\s+/).length <= 3;
    if (fits && !GENERAL.has(phrase) && !titleLists.has(phrase)) reading.phrases.add(phrase);
  }
  return reading;
}

const sentences = (text: string) => text.split(/[。；;\n]|\. |\.$/).map((one) => one.trim()).filter((one) => one !== '');

/** A holder from a role; `extra` is what the user told one member on top of it, which only adds. */
export function holderOf(role: Role, extra = ''): Holder {
  const preset = role.kind === 'builtin' ? role.id : role.basedOn;
  const lists = new Set<string>(preset !== null && LISTED_ROLES.includes(preset) ? [preset] : []);
  const plus = new Set<string>();
  const minus = new Set<string>();
  const own = new Set<string>();
  const take = (reading: Reading) => {
    for (const id of reading.lists) lists.add(id);
    for (const key of reading.terms) plus.add(key);
    // A phrase that already holds a word of the list is covered by that word.
    for (const phrase of reading.phrases) if (read(phrase, ROLE_TERMS).length === 0) own.add(phrase);
  };
  if (role.kind === 'custom') {
    // What the preset already says is in its list; only what the user wrote is read.
    const known = new Set((['zh-TW', 'en'] as const).flatMap((language) => (preset ? sentences(ROLE_CATALOGS[language].roles[preset]?.scope ?? '') : [])));
    const refusedParts: Reading[] = [];
    for (const sentence of sentences(role.scope).filter((one) => !known.has(one))) {
      const clauses = sentence.split(/[，,]/);
      const turn = clauses.findIndex((clause) => REFUSES.test(clause) || HANDS_ON.test(clause));
      take(names((turn < 0 ? clauses : clauses.slice(0, turn)).join('，')));
      if (turn >= 0) for (const clause of clauses.slice(turn)) if (REFUSES.test(clause) && !HANDS_ON.test(clause)) refusedParts.push(names(clause));
    }
    if (preset === null && role.scope.trim() !== '') take(names(`${role.title}，${role.specialty}`));
    for (const reading of refusedParts) {
      for (const id of reading.lists) if (id !== preset) lists.delete(id);
      for (const key of reading.terms) {
        plus.delete(key);
        minus.add(key);
      }
      for (const phrase of reading.phrases) own.delete(phrase);
    }
  }
  for (const sentence of sentences(extra)) if (!REFUSES.test(sentence) && !HANDS_ON.test(sentence)) take(names(sentence));
  return { id: role.id, lists, plus, minus, own: [...own] };
}

// ---- the quest as the user wrote it --------------------------------------------------------------------------

// The lines LUDYN prefills when work starts from the design doc (say.design.launchFrom and LINK_QUEST_NOTE). A test
// compares them with those sentences.
const FROM_DOC = /^(?:依企劃書〈(.+?)〉(?:〈(.+?)〉)?：|From the design doc “(.+?)”(?: › (.+?))?:)\s*$/m;
const DOC_NOTE = /^(?:（企劃書檔案：.*）|\(Design doc file: .*\))\s*$/gm;

export function questText(title: string, text: string): QuestText {
  const from = FROM_DOC.exec(text);
  const body = text.replace(FROM_DOC, '').replace(DOC_NOTE, '').trim();
  const chapter = from ? [from[1] ?? from[3], from[2] ?? from[4]].filter((one, place, all) => one !== undefined && all.indexOf(one) === place).join('\n') : '';
  if (title.trim() !== '') return { title, body, chapter };
  const [first = '', ...rest] = body.split('\n');
  return { title: first, body: rest.join('\n'), chapter };
}

/** At most two of the quest's own words for the reason, as the user wrote them. */
export function wordsShown(scored: Scored, quest: QuestText): string[] {
  const source = `${quest.title}\n${quest.body}\n${quest.chapter}`.normalize('NFKC');
  const shown: string[] = [];
  for (const { word } of [...scored.words.filter((one) => one.kind !== 'hint'), ...scored.words.filter((one) => one.kind === 'hint')]) {
    if (shown.length === 2) break;
    // The matched word is lower case and singular; the user's own spelling is looked up in what they wrote.
    const tokens = word.trim().split(/\s+/).map((token) => (CJK.test(token) ? escaped(token) : token.endsWith('y') ? `${escaped(token.slice(0, -1))}(?:y|ies)` : `${escaped(token)}s?`));
    const written = new RegExp(tokens.join("[\\s’']+"), 'i').exec(source)?.[0].replace(/\s+/g, ' ') ?? word;
    if (written.length > (CJK.test(written) ? SHOWN.cjk : SHOWN.latin)) continue;
    if (shown.some((one) => one.includes(written) || written.includes(one))) continue;
    shown.push(written);
  }
  // In the order the user wrote them.
  shown.sort((a, b) => source.indexOf(a) - source.indexOf(b));
  return shown.length > 0 ? shown : [scored.words[0]!.word.slice(0, SHOWN.latin)];
}
