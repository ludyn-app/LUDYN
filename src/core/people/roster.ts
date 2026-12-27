import { keyIdOf, type DeviceKeys, type PublicKeys } from './crypto.ts';
import { keysAre, readNamed, signedBy, signedFile, type NamedFile, type Signed, type Standing } from './signed-file.ts';

// Who is on the team, worked out from the signed lines of the team list. Everything here is pure: the files of the team
// ref go in, the list comes out. Files are never changed or removed, only added, so two copies merge by taking every
// file from both.

export const TEAM_LIMIT = 6;

export interface RosterBody {
  v: 2;
  /**
   * found: the first line. vouch: someone new. remove: someone out. replace: a teammate says that a new key is the same
   * person as `was`, whose key goes out. continue: the only full member's new key says so itself; `was` stays.
   */
  kind: 'found' | 'vouch' | 'remove' | 'replace' | 'continue';
  /** One more than the highest roster number the writer had seen: the order of the roster. */
  seq: number;
  by: string;
  subject: string;
  subjectKeys?: PublicKeys;
  standing?: Standing;
  guestUntil?: string | null;
  /** replace and continue: the key of the same person before this one. */
  was?: string;
  /**
   * remove and replace: every file the key that goes out had written, as far as the writer saw: records and lines of the
   * team list. Those count as before. A record that is not here is held for review; a line that is not here has no effect.
   */
  seen?: string[];
  /** vouch and replace: the knock file it answers, which is then no longer shown. */
  knock?: string;
  createdAt: string;
}

export interface KnockBody {
  v: 2;
  keyId: string;
  keys: PublicKeys;
  /** "I was ... before": the key this person says they had. Nothing more than what they say. */
  was?: string;
  createdAt: string;
}

export interface Person {
  keyId: string;
  keys: PublicKeys;
  standing: Standing;
  guestUntil: string | null;
  vouchedBy: string | null;
  since: string;
  /** It says itself that it is the same person as this key, which no teammate has confirmed. */
  claims: string | null;
}

export interface Former {
  keyId: string;
  keys: PublicKeys;
  standing: Standing;
  removedBy: string[];
  seen: Set<string>;
  /** Not removed: the same person goes on with this key. */
  replacedBy: string | null;
}

export interface Knock {
  keyId: string;
  keys: PublicKeys;
  was: string | null;
  createdAt: string;
  path: string;
}

export interface Roster {
  exists: boolean;
  founder: string | null;
  /** The founding file this team starts with. */
  founding: string | null;
  /** By key: one person can be here with two while they change computers. */
  members: Map<string, Person>;
  former: Map<string, Former>;
  /** key → the key of the same person before it. */
  before: Map<string, string>;
  /** Highest roster number seen. */
  head: number;
  /** Roster files that do not count (name or signature wrong, writer not allowed, written after the writer was out). */
  ignored: string[];
  /** Nobody with full standing is left (both removed each other). */
  split: boolean;
  /** Knock files a valid line answered. */
  answered: Set<string>;
  knocks: Knock[];
}

export const emptyRoster = (): Roster => ({ exists: false, founder: null, founding: null, members: new Map(), former: new Map(), before: new Map(), head: 0, ignored: [], split: false, answered: new Set<string>(), knocks: [] });

// ---- writing ---------------------------------------------------------------------------------

const SEQ_WIDTH = 6;
const numbered = (seq: number) => `roster/${String(seq).padStart(SEQ_WIDTH, '0')}-`;

export const rosterFile = (body: RosterBody, keys: DeviceKeys): NamedFile => signedFile(numbered(body.seq), body, keys);

export function knockFile(keys: DeviceKeys, createdAt: string, was?: string): NamedFile {
  const body: KnockBody = { v: 2, keyId: keyIdOf(keys.signPublic), keys: { sign: keys.signPublic }, ...(was ? { was } : {}), createdAt };
  return signedFile('knock/', body, keys);
}

// ---- one person, several keys ----------------------------------------------------------------

/** The first key of the person a key belongs to. */
function firstKey(roster: Roster, keyId: string): string {
  let at = keyId;
  for (const seen = new Set<string>(); roster.before.has(at) && !seen.has(at); ) {
    seen.add(at);
    at = roster.before.get(at)!;
  }
  return at;
}

/**
 * The key a person goes by: the one they are on the team with, whichever of theirs is given. What two keys wrote is one
 * person's when this gives the same for both.
 */
export function personOf(roster: Roster, keyId: string): string {
  if (!roster.before.size) return keyId;
  const first = firstKey(roster, keyId);
  for (const member of roster.members.keys()) if (firstKey(roster, member) === first) return member;
  return first;
}

/** People on the team, not keys. */
export const peopleIn = (roster: Roster): Set<string> => new Set([...roster.members.keys()].map((keyId) => personOf(roster, keyId)));
export const fullPeople = (roster: Roster): Set<string> => new Set([...roster.members.values()].filter((person) => person.standing === 'member').map((person) => personOf(roster, person.keyId)));

// ---- reading ---------------------------------------------------------------------------------

interface Line {
  path: string;
  signed: Signed;
  body: RosterBody;
}

const letsIn = (body: RosterBody) => body.kind === 'vouch' || body.kind === 'replace' || body.kind === 'continue';
/** The key a line puts out, if any. */
const putsOut = (body: RosterBody): string | null => (body.kind === 'remove' ? body.subject : body.kind === 'replace' ? (body.was ?? null) : null);
const listed = (body: RosterBody): string[] => (Array.isArray(body.seen) ? body.seen.filter((file) => typeof file === 'string') : []);

const startsATeam = (line: Line): boolean => line.body.kind === 'found' && line.body.seq === 1 && line.body.by === line.body.subject && keysAre(line.body.subjectKeys, line.body.subject) && signedBy(line.signed, line.body.subjectKeys);

/**
 * Who is on the team. `founding`: the founding file of the team this LUDYN joined. Its team is that one, whatever else is
 * written there: nobody can put another team in its place.
 */
export function readRoster(files: ReadonlyMap<string, Buffer>, founding?: string): Roster {
  const lines: Line[] = [];
  const ignored: string[] = [];
  for (const [file, data] of files) {
    if (!file.startsWith('roster/')) continue;
    const name = /^roster\/(\d{6})-([0-9a-f]{64})\.json$/.exec(file);
    const read = name && readNamed<RosterBody>(name[2]!, data);
    if (!name || !read || read.body.v !== 2 || read.body.seq !== Number(name[1]) || typeof read.body.by !== 'string' || typeof read.body.subject !== 'string') {
      ignored.push(file);
      continue;
    }
    lines.push({ path: file, ...read });
  }
  lines.sort((a, b) => a.body.seq - b.body.seq || (a.path < b.path ? -1 : 1));

  const foundings = lines.filter(startsATeam);
  const found = foundings.find((line) => line.path === founding) ?? foundings[0];
  if (!found) {
    const none = emptyRoster();
    none.ignored.push(...ignored, ...lines.map((line) => line.path));
    none.knocks = readKnocks(files, none);
    return none;
  }
  const rest = lines.filter((line) => line !== found);
  const roster = follow(found, rest, whatCounts(found, rest));
  roster.ignored.unshift(...ignored);
  roster.knocks = readKnocks(files, roster);
  return roster;
}

interface Counting {
  /** Lines without effect: their writer was put out, and they are not on the list of what that writer had written. */
  void: Set<string>;
  /** Removals by somebody who was removed at the same time by the one they remove: both take effect. */
  mutual: Set<string>;
}

/**
 * Which lines have no effect because they turned up after their writer was put out.
 *
 * The lines that let somebody in are settled first, whoever is removed by then: a key let in by such a line must not be able
 * to say anything, its own removals included, or it could undo what put its friend out. Then the removals.
 */
function whatCounts(found: Line, rest: readonly Line[]): Counting {
  const outs = rest.filter((line) => putsOut(line.body) !== null);
  if (outs.length === 0) return { void: new Set(), mutual: new Set() };

  /** The removals by anyone who was ever rightly a full member, given which lines let nobody in. */
  const standing = (none: Set<string>) => {
    const counting = { void: none, mutual: new Set<string>() };
    const keys = new Map<string, PublicKeys>();
    for (const roster of [follow(found, rest, counting), follow(found, rest, counting, true)]) {
      for (const [keyId, person] of [...roster.members, ...roster.former]) if (person.standing === 'member') keys.set(keyId, person.keys);
    }
    return outs.filter((line) => !none.has(line.path) && line.body.by !== putsOut(line.body) && keys.has(line.body.by) && signedBy(line.signed, keys.get(line.body.by)!));
  };
  /** For each key put out: what the lines that put it out had seen of it, together. */
  const seenOf = (removals: readonly Line[]) => {
    const seen = new Map<string, { files: Set<string>; by: Line[] }>();
    for (const line of removals) {
      const keyId = putsOut(line.body)!;
      const one = seen.get(keyId) ?? { files: new Set<string>(), by: [] };
      for (const file of listed(line.body)) one.files.add(file);
      one.by.push(line);
      seen.set(keyId, one);
    }
    return seen;
  };
  /** Written by a key that is out, and not seen by who put it out. Let in again by somebody, it counts from there on. */
  const late = (line: Line, seen: ReturnType<typeof seenOf>, none: Set<string>): Line[] => {
    const out = seen.get(line.body.by);
    if (!out || out.files.has(line.path)) return [];
    const back = rest.some((other) => letsIn(other.body) && other.body.subject === line.body.by && other.body.by !== line.body.by && !none.has(other.path) && other.body.seq < line.body.seq && out.by.every((removal) => removal.body.seq < other.body.seq));
    return back ? [] : out.by;
  };

  let none = new Set<string>();
  for (let round = 0; ; round++) {
    const seen = seenOf(standing(none));
    const next = new Set(rest.filter((line) => letsIn(line.body) && late(line, seen, none).length > 0).map((line) => line.path));
    if (next.size === none.size && [...next].every((file) => none.has(file))) break;
    // Lines that take each other's ground away in turn: after enough rounds none of them lets anybody in.
    none = round < rest.length ? next : new Set([...none, ...next]);
    if (round > rest.length * 2) break;
  }

  const removals = standing(none);
  const seen = seenOf(removals);
  const counting: Counting = { void: new Set(none), mutual: new Set() };
  for (const line of removals) {
    const by = late(line, seen, none);
    if (by.length === 0) continue;
    // The one it removes removed its writer, and neither had seen the other's line: both go.
    const other = by.find((removal) => removal.body.kind === 'remove' && line.body.kind === 'remove' && removal.body.by === line.body.subject && !listed(line.body).includes(removal.path));
    if (!other) {
      counting.void.add(line.path);
      continue;
    }
    counting.mutual.add(line.path);
    counting.mutual.add(other.path);
  }
  return counting;
}

/** The team one founding line starts, with the lines after it. `nobodyOut`: as if nobody had ever been put out. */
function follow(found: Line, rest: readonly Line[], counting: Counting, nobodyOut = false): Roster {
  const roster = emptyRoster();
  roster.exists = true;
  roster.founder = found.body.subject;
  roster.founding = found.path;
  roster.members.set(found.body.subject, { keyId: found.body.subject, keys: found.body.subjectKeys!, standing: 'member', guestUntil: null, vouchedBy: null, since: found.body.createdAt, claims: null });
  roster.head = 1;

  // Lines with the same number were written without seeing each other: each is judged against the list as it stood
  // before that number, so two people removing each other at the same time both take effect.
  let at = 0;
  while (at < rest.length) {
    const seq = rest[at]!.body.seq;
    const group: Line[] = [];
    while (at < rest.length && rest[at]!.body.seq === seq) group.push(rest[at++]!);
    const before = new Map(roster.members);
    const fullBefore = fullPeople(roster);
    for (const line of group) if (!(seq > 1 && !counting.void.has(line.path) && apply(line))) roster.ignored.push(line.path);
    roster.head = Math.max(roster.head, seq);
    if (fullBefore.size > 0 && fullPeople(roster).size === 0) roster.split = true;

    function apply({ path, signed, body }: Line): boolean {
      if (body.kind === 'continue') {
        // Its own word is enough only where nobody is left who could give theirs, and not for a key the team knows otherwise.
        const was = before.get(body.was ?? '');
        if (body.by !== body.subject || !keysAre(body.subjectKeys, body.subject) || !signedBy(signed, body.subjectKeys)) return false;
        if (!was || was.standing !== 'member' || fullBefore.size !== 1 || before.has(body.subject) || roster.former.has(body.subject)) return false;
        roster.members.set(body.subject, { keyId: body.subject, keys: body.subjectKeys, standing: 'member', guestUntil: null, vouchedBy: null, since: body.createdAt, claims: was.keyId });
        roster.before.set(body.subject, was.keyId);
        return true;
      }
      const signer = before.get(body.by);
      const keys = signer?.standing === 'member' ? signer.keys : counting.mutual.has(path) ? roster.former.get(body.by)?.keys : undefined;
      if (!keys || !signedBy(signed, keys)) return false;
      if (body.kind === 'vouch') {
        if (!keysAre(body.subjectKeys, body.subject)) return false;
        if (typeof body.knock === 'string') roster.answered.add(body.knock);
        // Two people vouching for the same newcomer: the first one counts, the second changes nothing.
        if (roster.members.has(body.subject)) return true;
        if (!nobodyOut && peopleIn(roster).size >= TEAM_LIMIT) return false;
        const guest = body.standing === 'guest';
        roster.members.set(body.subject, { keyId: body.subject, keys: body.subjectKeys, standing: guest ? 'guest' : 'member', guestUntil: guest ? (body.guestUntil ?? null) : null, vouchedBy: body.by, since: body.createdAt, claims: null });
        roster.former.delete(body.subject);
        return true;
      }
      if (body.kind === 'replace') {
        const was = before.get(body.was ?? '');
        if (!was || was.keyId === body.by || !keysAre(body.subjectKeys, body.subject) || roster.members.has(body.subject) || !roster.members.has(was.keyId)) return false;
        if (typeof body.knock === 'string') roster.answered.add(body.knock);
        roster.members.set(body.subject, { ...was, keyId: body.subject, keys: body.subjectKeys, since: body.createdAt, claims: null });
        roster.former.delete(body.subject);
        roster.before.set(body.subject, was.keyId);
        if (!nobodyOut) out(was, body, body.subject);
        return true;
      }
      if (body.kind === 'remove') {
        const person = before.get(body.subject) ?? roster.members.get(body.subject);
        if (!person || body.subject === body.by) return false;
        if (!nobodyOut) out(person, body, null);
        return true;
      }
      return false;
    }
  }
  return roster;

  function out(person: Person, body: RosterBody, replacedBy: string | null): void {
    roster.members.delete(person.keyId);
    const former = roster.former.get(person.keyId) ?? { keyId: person.keyId, keys: person.keys, standing: person.standing, removedBy: [], seen: new Set<string>(), replacedBy };
    former.removedBy.push(body.by);
    former.replacedBy = replacedBy;
    for (const file of listed(body)) former.seen.add(file);
    roster.former.set(person.keyId, former);
    // A key that only said it was somebody on the team, put out while that one is still there: it was not them.
    if (person.claims && roster.members.has(person.claims)) roster.before.delete(person.keyId);
  }
}

function readKnocks(files: ReadonlyMap<string, Buffer>, roster: Roster): Knock[] {
  const latest = new Map<string, Knock>();
  for (const [file, data] of files) {
    const name = /^knock\/([0-9a-f]{64})\.json$/.exec(file);
    const read = name && readNamed<KnockBody>(name[1]!, data);
    if (!read || !keysAre(read.body.keys, read.body.keyId) || !signedBy(read.signed, read.body.keys)) continue;
    const { body } = read;
    // Someone on the list, or a knock that was already answered (for a former member, the knock before they joined).
    if (roster.members.has(body.keyId) || roster.answered.has(file)) continue;
    const seen = latest.get(body.keyId);
    if (!seen || seen.createdAt < body.createdAt) latest.set(body.keyId, { keyId: body.keyId, keys: body.keys, was: typeof body.was === 'string' ? body.was : null, createdAt: body.createdAt, path: file });
  }
  return [...latest.values()].sort((a, b) => (a.createdAt < b.createdAt ? -1 : 1));
}
