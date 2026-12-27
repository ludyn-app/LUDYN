import { createHash } from 'node:crypto';
import type { DatabaseSync } from 'node:sqlite';
import type { AssignAdvice, Language, Role } from '../../shared/api-types.ts';
import { notFound, unprocessable } from '../errors.ts';
import { advise, holderOf, near, plainlyOutside, questText, score, serviceTerms, wordsShown, type Kinds } from './assign-advice.ts';

// Who to give a quest to, for the four dialogs that open one. The rules are in assign-advice.ts; this reads the team,
// and keeps for whom the user already said "give it to them anyway".

/** Something outside the roles that takes work, with its own words (the art asset service, "3D 模型": service/assign-words.ts). */
export interface ServiceHolder {
  id: string;
  title: string;
  words: Kinds;
}

export interface AdvisorMember {
  id: string;
  project_id: string;
  role_id: string;
  name: string;
  cli: string;
  extra_instructions: string;
}

export interface AssignAdvisorOptions {
  db: DatabaseSync;
  /** In the order of the roster. */
  membersOf(projectId: string): AdvisorMember[];
  roles(language: Language): Role[];
  presetOf(roleId: string): string | null;
  /** Whether a member can use LUDYN's tools now: those members come first. */
  usable(member: AdvisorMember): boolean;
  /** The language the member is written to in. */
  languageOf(memberId: string): Language;
  services?(projectId: string, language: Language): ServiceHolder[];
}

/** Closes what a member is given for a quest that looks like somebody else's work, so that they do not hand it back. */
const CONFIRMED: Record<Language, { now: string; before: string }> = {
  'zh-TW': { now: '（⟦user⟧看過範圍提醒，確認這件由{name}做。）', before: '（⟦user⟧先前看過範圍提醒，確認這類差事由{name}做，這件也是。）' },
  en: {
    now: "(⟦User⟧ saw the note about scope and confirmed that this one is {name}'s to do.)",
    before: "(⟦User⟧ saw the note about scope before and confirmed that quests of this kind are {name}'s to do; this is one of them.)",
  },
};

const MOST_PEOPLE = 2;

interface Finding {
  advice: AssignAdvice;
  /** The quest is plainly not this member's, whether or not the user already said so about them. */
  outside: boolean;
  /** Every role of the suggested kind: what "give it to them anyway" is remembered for. */
  kinds: string[];
  scope: string;
}

export class AssignAdvisor {
  readonly #o: AssignAdvisorOptions;

  constructor(options: AssignAdvisorOptions) {
    this.#o = options;
  }

  advise(projectId: string, input: Record<string, unknown>, language: Language): AssignAdvice | null {
    const { title, text, memberId } = input;
    if (typeof title !== 'string' || typeof text !== 'string' || typeof memberId !== 'string') throw unprocessable('invalid_argument', 'title, text and memberId must be text.');
    return this.#find(projectId, { title, text, memberId }, language)?.advice ?? null;
  }

  /**
   * The line for the end of what the member is given, or none. `confirmed`: the user saw the reminder and gave it to
   * them anyway, which is remembered for this member and this kind of quest.
   */
  noteFor(quest: { projectId: string; memberId: string; title: string; text: string; confirmed: boolean }): string[] {
    const found = this.#find(quest.projectId, quest, 'zh-TW');
    if (!found?.outside) return [];
    const known = this.#known(quest.projectId, quest.memberId, found);
    if (!quest.confirmed && !known) return [];
    if (quest.confirmed) {
      const keep = this.#o.db.prepare('INSERT INTO knowledge_marks (project_id, name, value) VALUES (?, ?, ?) ON CONFLICT (project_id, name) DO UPDATE SET value = excluded.value');
      for (const kind of found.kinds) keep.run(quest.projectId, markOf(quest.memberId, kind), found.scope);
    }
    const name = this.#o.membersOf(quest.projectId).find((member) => member.id === quest.memberId)!.name;
    return [CONFIRMED[this.#o.languageOf(quest.memberId)][quest.confirmed ? 'now' : 'before'].replace('{name}', () => name)];
  }

  #known(projectId: string, memberId: string, found: Finding): boolean {
    const read = this.#o.db.prepare('SELECT value FROM knowledge_marks WHERE project_id = ? AND name = ?');
    return found.kinds.some((kind) => (read.get(projectId, markOf(memberId, kind)) as { value: string } | undefined)?.value === found.scope);
  }

  #find(projectId: string, input: { title: string; text: string; memberId: string }, language: Language): Finding | null {
    const team = this.#o.membersOf(projectId);
    const chosen = team.find((member) => member.id === input.memberId);
    if (!chosen) throw notFound('member_not_found', 'No such member in this project.');
    const roles = new Map(this.#o.roles(language).map((role) => [role.id, role]));
    const services = (this.#o.services?.(projectId, language) ?? []).map((service) => ({ service, ...serviceTerms(service.id, service.words) }));
    // A role adjusted for one member and not saved counts only while somebody on this team holds it.
    const open = [...roles.values()].filter((role) => role.listed || team.some((member) => member.role_id === role.id));
    const holders = [...open.map((role) => holderOf(role)), ...services.map((one) => one.holder)];
    // What the user told one member on top of the role counts for that member only.
    const people = team.map((member) => {
      const role = roles.get(member.role_id);
      return { member, role, holder: role ? { ...holderOf(role, member.extra_instructions), id: `member:${member.id}` } : null };
    });
    const quest = questText(input.title, input.text);
    const all = score(quest, [...holders, ...people.flatMap((one) => (one.holder ? [one.holder] : []))], services.flatMap((one) => one.terms));
    const advice = advise(all.filter((one) => !one.holder.id.startsWith('member:')));
    if (!advice) return null;

    const pointsOf = (memberId: string) => all.find((one) => one.holder.id === `member:${memberId}`)?.points ?? 0;
    const kinds = advice.best.map((one) => one.holder.id);
    const theirs = (one: (typeof people)[number]) => kinds.includes(one.member.role_id);
    const right = people.filter((one) => theirs(one) || (one.role !== undefined && one.member.extra_instructions !== '' && pointsOf(one.member.id) >= advice.best[0]!.points));
    // Somebody is on the team for it; then a role the user wrote; then the most points.
    const isCustom = (id: string) => roles.get(id)?.kind === 'custom';
    const shown = advice.best.find((one) => people.some((person) => person.member.role_id === one.holder.id)) ?? advice.best.find((one) => isCustom(one.holder.id)) ?? advice.best[0]!;
    const service = services.find((one) => one.service.id === shown.holder.id)?.service;
    const busy = this.#o.db.prepare('SELECT COUNT(*) AS n FROM quests WHERE holder_member_id = ? AND accepted_at IS NULL');
    const ordered = right
      .filter((one) => one.member.id !== chosen.id)
      .map((one, place) => ({ one, place, role: theirs(one) ? 0 : 1, tools: this.#o.usable(one.member) ? 0 : 1, quests: (busy.get(one.member.id) as { n: number }).n }))
      .sort((a, b) => a.role - b.role || a.tools - b.tools || a.quests - b.quests || a.place - b.place)
      .slice(0, MOST_PEOPLE);

    const role = roles.get(chosen.role_id);
    const fits = right.some((one) => one.member.id === chosen.id);
    const outside =
      !fits &&
      service === undefined &&
      role !== undefined &&
      role.scope.trim() !== '' &&
      pointsOf(chosen.id) === 0 &&
      !kinds.some((kind) => near(this.#o.presetOf(kind), this.#o.presetOf(chosen.role_id))) &&
      plainlyOutside(advice);
    const found: Finding = {
      outside,
      kinds,
      scope: createHash('sha256').update(JSON.stringify([chosen.role_id, role?.scope ?? '', chosen.extra_instructions])).digest('hex').slice(0, 16),
      advice: {
        target: { kind: service ? 'service' : 'role', id: shown.holder.id, title: service?.title ?? roles.get(shown.holder.id)!.title },
        words: wordsShown(shown, quest),
        chosen: { name: chosen.name, role: role?.title ?? '', fits },
        people: ordered.map(({ one }) => ({ id: one.member.id, name: one.member.name, role: one.role?.title ?? '' })),
        remind: false,
      },
    };
    found.advice.remind = outside && !this.#known(projectId, chosen.id, found);
    return found;
  }
}

const markOf = (memberId: string, kind: string) => `assign-ok:${memberId}:${kind}`;
