import type { TeamRecord } from './records.ts';
import { personOf, type Roster } from './roster.ts';

// Commissions and shift notes. Like the rest of the team data these are pure functions
// over the records: every step is a new record that names the steps it saw.

export type CommissionState = 'sent' | 'accepted' | 'declined' | 'withdrawn' | 'done';
export type CommissionStepKind = 'accept' | 'decline' | 'withdraw' | 'done' | 'reassign';

export interface CommissionStep {
  id: string;
  kind: CommissionStepKind;
  by: string;
  at: string;
  note: string;
  commit: string;
  branch: string;
  to: string;
  memberName: string;
  /** False for a step that did not apply (for example a withdrawal after the recipient accepted). */
  applied: boolean;
}

export interface Commission {
  id: string;
  recordId: string;
  from: string;
  to: string;
  title: string;
  text: string;
  paths: string[];
  follows: string | null;
  followedBy: string[];
  createdAt: string;
  state: CommissionState;
  /** The time of the last step that applied (or of sending). */
  updatedAt: string;
  acceptedBy: 'member' | 'self' | null;
  memberName: string;
  done: { commit: string; branch: string; note: string } | null;
  /** The sender withdrew while the recipient accepted without seeing it: the acceptance stands. */
  withdrawVoid: boolean;
  steps: CommissionStep[];
  /** Ids of the last steps, which a new step names as the ones it saw. */
  heads: string[];
}

const text = (value: unknown) => (typeof value === 'string' ? value : '');

/** All ancestors of a step through `supersedes`, within one commission. */
function ancestorsOf(id: string, byId: Map<string, TeamRecord>, seen = new Set<string>()): Set<string> {
  for (const parent of byId.get(id)?.supersedes ?? []) {
    if (seen.has(parent)) continue;
    seen.add(parent);
    ancestorsOf(parent, byId, seen);
  }
  return seen;
}

export function commissions(records: readonly TeamRecord[], roster: Roster): Commission[] {
  const created = new Map<string, TeamRecord>();
  const stepsOf = new Map<string, TeamRecord[]>();
  for (const record of records) {
    const commissionId = text(record.body['commissionId']);
    if (commissionId === '') continue;
    if (record.type === 'commission' && !created.has(commissionId)) created.set(commissionId, record);
    if (record.type === 'commission-step') stepsOf.set(commissionId, [...(stepsOf.get(commissionId) ?? []), record]);
  }

  const list: Commission[] = [];
  for (const [id, record] of created) {
    const steps = stepsOf.get(id) ?? [];
    const byId = new Map<string, TeamRecord>([[record.id, record], ...steps.map((step) => [step.id, step] as const)]);
    const ancestors = new Map(steps.map((step) => [step.id, ancestorsOf(step.id, byId)]));
    // Causal order: a step after everything it saw; steps that did not see each other by time.
    const ordered = [...steps].sort((a, b) => ancestors.get(a.id)!.size - ancestors.get(b.id)!.size || (a.createdAt < b.createdAt ? -1 : a.createdAt > b.createdAt ? 1 : 0));

    const commission: Commission = {
      id,
      recordId: record.id,
      from: record.author,
      to: personOf(roster, text(record.body['to'])),
      title: text(record.body['title']),
      text: text(record.body['text']),
      paths: Array.isArray(record.body['paths']) ? (record.body['paths'] as unknown[]).map(String) : [],
      follows: text(record.body['follows']) || null,
      followedBy: [],
      createdAt: record.createdAt,
      state: 'sent',
      updatedAt: record.createdAt,
      acceptedBy: null,
      memberName: '',
      done: null,
      withdrawVoid: false,
      steps: [],
      heads: [],
    };
    let withdrawal: CommissionStep | null = null;
    for (const step of ordered) {
      const kind = text(step.body['kind']) as CommissionStepKind;
      const entry: CommissionStep = {
        id: step.id,
        kind,
        by: step.author,
        at: step.createdAt,
        note: text(step.body['note']),
        commit: text(step.body['commit']),
        branch: text(step.body['branch']),
        to: step.body['to'] ? personOf(roster, text(step.body['to'])) : '',
        memberName: text(step.body['memberName']),
        applied: false,
      };
      const byRecipient = step.author === commission.to;
      const bySender = step.author === commission.from;
      if (kind === 'withdraw' && bySender && commission.state === 'sent') {
        commission.state = 'withdrawn';
        withdrawal = entry;
        entry.applied = true;
      } else if (kind === 'accept' && byRecipient && (commission.state === 'sent' || (commission.state === 'withdrawn' && withdrawal && !ancestors.get(step.id)!.has(withdrawal.id)))) {
        if (commission.state === 'withdrawn' && withdrawal) {
          withdrawal.applied = false;
          commission.withdrawVoid = true;
        }
        commission.state = 'accepted';
        commission.acceptedBy = entry.memberName ? 'member' : 'self';
        commission.memberName = entry.memberName;
        entry.applied = true;
      } else if (kind === 'decline' && byRecipient && commission.state === 'sent') {
        commission.state = 'declined';
        entry.applied = true;
      } else if (kind === 'done' && byRecipient && commission.state === 'accepted') {
        commission.state = 'done';
        commission.done = { commit: entry.commit, branch: entry.branch, note: entry.note };
        entry.applied = true;
      } else if (kind === 'reassign' && bySender && (commission.state === 'sent' || commission.state === 'accepted') && !roster.members.has(commission.to) && roster.members.has(entry.to)) {
        commission.to = entry.to;
        commission.state = 'sent';
        commission.acceptedBy = null;
        commission.memberName = '';
        entry.applied = true;
      }
      if (entry.applied) commission.updatedAt = entry.at;
      commission.steps.push(entry);
    }
    const replaced = new Set(steps.flatMap((step) => step.supersedes));
    commission.heads = [record.id, ...steps.map((step) => step.id)].filter((stepId) => !replaced.has(stepId));
    list.push(commission);
  }
  for (const commission of list) {
    if (commission.follows) list.find((other) => other.id === commission.follows)?.followedBy.push(commission.id);
  }
  return list.sort((a, b) => (a.createdAt < b.createdAt ? -1 : 1));
}

export const isOpen = (commission: Commission) => commission.state === 'sent' || commission.state === 'accepted';

// ---- shift notes -----------------------------------------------------------------------------

export type HandoverMark = 'up-for-grabs' | 'ask-me' | 'hands-off';
export const HANDOVER_MARKS: readonly HandoverMark[] = ['up-for-grabs', 'ask-me', 'hands-off'];

export interface NoteItem {
  itemId: string;
  status: string;
  branch: string;
  commit: string;
  mark: HandoverMark;
}

export interface ShiftNote {
  id: string;
  author: string;
  createdAt: string;
  auto: boolean;
  done: string;
  stuck: string;
  back: string;
  folders: string[];
  items: NoteItem[];
}

export interface Claim {
  id: string;
  by: string;
  noteId: string;
  itemId: string;
  at: string;
}

export function shiftNotes(records: readonly TeamRecord[]): ShiftNote[] {
  return records
    .filter((record) => record.type === 'shift-note')
    .map((record) => ({
      id: record.id,
      author: record.author,
      createdAt: record.createdAt,
      auto: record.body['auto'] === true,
      done: text(record.body['done']),
      stuck: text(record.body['stuck']),
      back: text(record.body['back']),
      folders: Array.isArray(record.body['folders']) ? (record.body['folders'] as unknown[]).map(String) : [],
      items: (Array.isArray(record.body['items']) ? (record.body['items'] as Array<Record<string, unknown>>) : []).map((item) => ({
        itemId: text(item['itemId']),
        status: text(item['status']),
        branch: text(item['branch']),
        commit: text(item['commit']),
        mark: (HANDOVER_MARKS.includes(item['mark'] as HandoverMark) ? item['mark'] : 'hands-off') as HandoverMark,
      })),
    }))
    .sort((a, b) => (a.createdAt < b.createdAt ? -1 : 1));
}

/** The newest note of each person. */
export function latestNotes(notes: readonly ShiftNote[]): Map<string, ShiftNote> {
  const latest = new Map<string, ShiftNote>();
  for (const note of notes) latest.set(note.author, note);
  return latest;
}

/** Claims nobody yielded. */
export function activeClaims(records: readonly TeamRecord[]): Claim[] {
  const yielded = new Set(records.filter((record) => record.type === 'yield').map((record) => text(record.body['claimId'])));
  return records
    .filter((record) => record.type === 'claim' && !yielded.has(record.id))
    .map((record) => ({ id: record.id, by: record.author, noteId: text(record.body['noteId']), itemId: text(record.body['itemId']), at: record.createdAt }));
}
