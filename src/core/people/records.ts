import { keyIdOf, type DeviceKeys } from './crypto.ts';
import { personOf, type Roster } from './roster.ts';
import { readNamed, signedBy, signedFile, type NamedFile } from './signed-file.ts';

// The records of the team: signed JSON anyone who can see the repository can read. Which of them count follows from the
// team list. Everything here is pure, as in roster.ts.

export type RecordType = 'profile' | 'notice' | 'cg' | 'objection' | 'admit' | 'reject' | 'commission' | 'commission-step' | 'shift-note' | 'claim' | 'yield';

/** What is signed. The id of a record is the name of its file, so it is not in here. */
export interface RecordBody {
  v: 2;
  type: RecordType;
  author: string;
  rosterHead: number;
  supersedes: string[];
  createdAt: string;
  body: Record<string, unknown>;
}

const monthOf = (createdAt: string) => createdAt.slice(0, 7).replace('-', '');

export function recordFile(input: { type: RecordType; body: Record<string, unknown>; supersedes?: string[]; rosterHead: number; createdAt: string }, keys: DeviceKeys): NamedFile {
  const record: RecordBody = { v: 2, type: input.type, author: keyIdOf(keys.signPublic), rosterHead: input.rosterHead, supersedes: input.supersedes ?? [], createdAt: input.createdAt, body: input.body };
  return signedFile(`rec/${monthOf(input.createdAt)}/`, record, keys);
}

export interface TeamRecord extends RecordBody {
  id: string;
  path: string;
  /** The person, by the key they are on the team with (roster.ts personOf); `signer` is the key that signed. */
  signer: string;
  /** current member, former member (seen before they were put out, or admitted), or held for review. */
  standing: 'member' | 'former' | 'held';
}

export interface Records {
  records: TeamRecord[];
  held: TeamRecord[];
  ignored: number;
}

const GUEST_FORBIDDEN: ReadonlySet<RecordType> = new Set(['cg', 'admit', 'reject']);

export function readRecords(files: ReadonlyMap<string, Buffer>, roster: Roster): Records {
  const read: TeamRecord[] = [];
  let ignored = 0;
  for (const [file, data] of files) {
    if (!file.startsWith('rec/')) continue;
    const name = /^rec\/(\d{6})\/([0-9a-f]{64})\.json$/.exec(file);
    const one = name && readNamed<RecordBody>(name[2]!, data);
    const record = one?.body;
    const signer = record && (roster.members.get(record.author) ?? roster.former.get(record.author));
    if (!name || !one || !record || record.v !== 2 || typeof record.createdAt !== 'string' || monthOf(record.createdAt) !== name[1] || !record.body || typeof record.body !== 'object' || !Array.isArray(record.supersedes) || !signer || !signedBy(one.signed, signer.keys)) {
      ignored++;
      continue;
    }
    const former = roster.former.get(record.author);
    const author = personOf(roster, record.author);
    // A key that was put out: what was seen of it then counts, as a member's when the person goes on with another key.
    const standing = roster.members.has(record.author) ? 'member' : !former?.seen.has(file) ? 'held' : roster.members.has(author) ? 'member' : 'former';
    read.push({ ...record, id: name[2]!, path: file, author, signer: record.author, standing });
  }

  const decides = (record: TeamRecord) => (record.type === 'admit' || record.type === 'reject') && typeof record.body['file'] === 'string';
  const decided = new Map<string, 'admit' | 'reject'>();
  for (const record of read) {
    if (decides(record) && record.standing === 'member' && roster.members.get(record.author)?.standing === 'member') decided.set(record.body['file'] as string, record.type as 'admit' | 'reject');
  }
  const records: TeamRecord[] = [];
  const held: TeamRecord[] = [];
  for (const record of read) {
    if (record.standing === 'member') {
      if (roster.members.get(record.author)?.standing === 'guest' && GUEST_FORBIDDEN.has(record.type)) ignored++;
      else records.push(record);
      continue;
    }
    const decision = record.standing === 'held' ? decided.get(record.path) : 'admit';
    if (decision === 'admit') {
      // A former member's admit/reject decisions no longer count.
      if (record.type !== 'admit' && record.type !== 'reject') records.push({ ...record, standing: roster.members.has(record.author) ? 'member' : 'former' });
    } else if (decision !== 'reject') held.push(record);
  }
  return { records, held, ignored };
}

/** Everything a key has written, records and lines of the team list: what a line that puts it out lists as seen. */
export function writtenBy(files: ReadonlyMap<string, Buffer>, keyId: string): string[] {
  const mine: string[] = [];
  for (const [file, data] of files) {
    const hash = /^(?:rec\/\d{6}\/|roster\/\d{6}-)([0-9a-f]{64})\.json$/.exec(file)?.[1];
    const body = hash && readNamed<{ author?: unknown; by?: unknown }>(hash, data)?.body;
    if (body && (file.startsWith('rec/') ? body.author : body.by) === keyId) mine.push(file);
  }
  return mine.sort();
}

// ---- reading: what the records say -----------------------------------------------------------

/** Versions that nothing else in the list supersedes. */
export function heads<T extends { id: string; supersedes: string[] }>(versions: readonly T[]): T[] {
  const replaced = new Set(versions.flatMap((version) => version.supersedes));
  return versions.filter((version) => !replaced.has(version.id));
}

const newest = <T extends { createdAt: string }>(list: readonly T[]) => list.reduce((a, b) => (b.createdAt > a.createdAt ? b : a));

export function profiles(records: readonly TeamRecord[]): Map<string, { name: string; title: string }> {
  const byAuthor = new Map<string, TeamRecord>();
  for (const record of records) {
    if (record.type !== 'profile') continue;
    const seen = byAuthor.get(record.author);
    if (!seen || record.createdAt > seen.createdAt) byAuthor.set(record.author, record);
  }
  return new Map([...byAuthor].map(([author, record]) => [author, { name: String(record.body['name'] ?? ''), title: String(record.body['title'] ?? '') }]));
}

export interface NoticeBody {
  noticeId: string;
  paths: string[];
  intent: string;
  branch: string;
  exclusive: string[];
  memberName: string;
  auto: boolean;
  dirty: boolean;
  closed: boolean;
}

export interface Notice extends NoticeBody {
  id: string;
  author: string;
  createdAt: string;
}

/** The latest version of every notice (closed ones included; the caller hides them). */
export function notices(records: readonly TeamRecord[]): Notice[] {
  const byNotice = new Map<string, TeamRecord[]>();
  for (const record of records) {
    if (record.type !== 'notice' || record.standing !== 'member') continue;
    const noticeId = String(record.body['noticeId'] ?? '');
    if (noticeId === '') continue;
    byNotice.set(noticeId, [...(byNotice.get(noticeId) ?? []), record]);
  }
  return [...byNotice.values()].map((versions) => {
    const latest = newest(heads(versions));
    const body = latest.body as Partial<NoticeBody>;
    return {
      id: latest.id,
      author: latest.author,
      createdAt: latest.createdAt,
      noticeId: String(body.noticeId),
      paths: Array.isArray(body.paths) ? body.paths.map(String) : [],
      intent: String(body.intent ?? ''),
      branch: String(body.branch ?? ''),
      exclusive: Array.isArray(body.exclusive) ? body.exclusive.map(String) : [],
      memberName: String(body.memberName ?? ''),
      auto: body.auto === true,
      dirty: body.dirty === true,
      closed: body.closed === true,
    };
  });
}

export type EntryKind = 'decision' | 'rule' | 'dead-end' | 'term';
export const ENTRY_KINDS: readonly EntryKind[] = ['rule', 'decision', 'dead-end', 'term'];

export interface EntryVersion {
  id: string;
  author: string;
  authorStanding: 'member' | 'former';
  createdAt: string;
  kind: EntryKind;
  title: string;
  text: string;
  paths: string[];
  source: string;
  retired: boolean;
  supersedes: string[];
}

export interface Entry {
  entryId: string;
  state: 'valid' | 'split' | 'retired';
  /** One version, or the competing versions when split. */
  current: EntryVersion[];
  versions: number;
  history: EntryVersion[];
  objections: Array<{ author: string; reason: string; createdAt: string }>;
}

export function commonGround(records: readonly TeamRecord[]): Entry[] {
  const byEntry = new Map<string, EntryVersion[]>();
  for (const record of records) {
    if (record.type !== 'cg') continue;
    const entryId = String(record.body['entryId'] ?? '');
    const kind = String(record.body['kind'] ?? '') as EntryKind;
    if (entryId === '' || !ENTRY_KINDS.includes(kind)) continue;
    byEntry.set(entryId, [
      ...(byEntry.get(entryId) ?? []),
      {
        id: record.id,
        author: record.author,
        authorStanding: record.standing === 'member' ? 'member' : 'former',
        createdAt: record.createdAt,
        kind,
        title: String(record.body['title'] ?? ''),
        text: String(record.body['text'] ?? ''),
        paths: Array.isArray(record.body['paths']) ? (record.body['paths'] as unknown[]).map(String) : [],
        source: String(record.body['source'] ?? ''),
        retired: record.body['retired'] === true,
        supersedes: record.supersedes,
      },
    ]);
  }
  const objectionsByEntry = new Map<string, TeamRecord[]>();
  for (const record of records) {
    if (record.type !== 'objection' || record.standing !== 'member') continue;
    const entryId = String(record.body['entryId'] ?? '');
    objectionsByEntry.set(entryId, [...(objectionsByEntry.get(entryId) ?? []), record]);
  }

  const entries: Entry[] = [];
  for (const [entryId, versions] of byEntry) {
    const top = heads(versions).filter((version) => !version.retired);
    const byAuthor = new Map<string, TeamRecord[]>();
    for (const objection of objectionsByEntry.get(entryId) ?? []) byAuthor.set(objection.author, [...(byAuthor.get(objection.author) ?? []), objection]);
    entries.push({
      entryId,
      state: top.length === 0 ? 'retired' : top.length === 1 ? 'valid' : 'split',
      current: top.length === 0 ? [newest(heads(versions))] : top.sort((a, b) => (a.createdAt < b.createdAt ? -1 : 1)),
      versions: versions.length,
      history: [...versions].sort((a, b) => (a.createdAt < b.createdAt ? -1 : 1)),
      objections: [...byAuthor.values()].map((list) => {
        const latest = newest(heads(list));
        return { author: latest.author, reason: String(latest.body['reason'] ?? ''), createdAt: latest.createdAt };
      }),
    });
  }
  return entries.sort((a, b) => (a.history[0]!.createdAt < b.history[0]!.createdAt ? -1 : 1));
}
