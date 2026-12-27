import type { QuestCost } from './api-types.ts';

// Asset orders: what a service member who works by hand is to make, the files that come back through a folder of the
// project, what they cost, and where they came from. Types and the choices only; no code of either side.

export const ASSET_KINDS = ['model', 'picture', 'sound', 'voice', 'other'] as const;
export type AssetKind = (typeof ASSET_KINDS)[number];

/** The art board's licenses, and "as the tool's terms say". */
export const ASSET_LICENSES = ['unknown', 'own', 'cc0', 'ccby', 'ccbysa', 'ccbync', 'bought', 'custom', 'terms'] as const;
export type AssetLicense = (typeof ASSET_LICENSES)[number];
export const ASSET_PLANS = ['free', 'paid', 'unknown'] as const;
export type AssetPlan = (typeof ASSET_PLANS)[number];
export const ASSET_BY_AI = ['yes', 'no', 'unknown'] as const;

// ---- the folder ------------------------------------------------------------------------------------------------------

/** collecting: files may still come. needs_picture: all here, but no picture among them. review: the user looks. */
export type InboxPhase = 'collecting' | 'needs_picture' | 'review' | 'placed';

/** The biggest model the window draws. */
export const PREVIEW_BYTES = 100 * 1024 * 1024;

export interface InboxFile {
  id: string;
  /** Where it lay in the folder, every unseen character written out. */
  shown: string;
  /** The name (with folders) it gets in the project. `renamed`: other than the one it came with. */
  name: string;
  renamed: boolean;
  size: number;
  sha256: string;
  /** 2 and up: the user exported it again before accepting. */
  version: number;
  /** LUDYN could check that it reaches its end (GLB, PNG, ZIP). */
  checked: boolean;
  /** It can be run; listed, not ticked. */
  runs: boolean;
  /** It counts as the picture a turn-in needs. */
  picture: boolean;
  /** Added by the user only as that picture; not for the project. */
  proof: boolean;
}

export interface InboxView {
  id: string;
  projectId: string;
  title: string;
  /** The full path of the folder to put files in. */
  folder: string;
  phase: InboxPhase;
  files: InboxFile[];
  /** Came after review began; the user presses to add them. */
  late: InboxFile[];
  /** Seen, not taken (yet). */
  waiting: Array<{ shown: string; why: 'writing' | 'incomplete' | 'empty' | 'unreadable' | 'link' | 'too_big' }>;
  /** More files than one order takes: nothing more is taken until the user says so. */
  tooMany: boolean;
  /** The folder cannot be looked at: the project is not there, or the folder leads out of it. */
  problem: 'project_missing' | 'folder_outside' | null;
}

/** A file lying beside the orders' folders: the user says which order it is for. */
export interface InboxStray {
  key: string;
  shown: string;
  size: number;
}

// ---- where accepted files came from ----------------------------------------------------------------------------------

export interface OriginPicture {
  name: string;
  license: AssetLicense;
  licenseNote: string;
  author: string;
  url: string;
}

/** What the user can fill in, and correct later. */
export interface OriginFacts {
  tool: string;
  modelVersion: string;
  /** The account's plan: the same tool often gives other rights on a paid one. */
  plan: AssetPlan;
  license: AssetLicense;
  licenseNote: string;
  termsUrl: string;
  byAi: (typeof ASSET_BY_AI)[number];
}

export interface AssetOrigin extends OriginFacts {
  id: string;
  projectId: string;
  workId: string;
  questId: string | null;
  questTitle: string;
  serviceName: string;
  received: 'folder' | 'service';
  /** The job's ID at an outside service; '' for work made by hand. */
  jobId: string;
  /** The day the user last gave the terms' address, "2026-12-19"; null without one. */
  termsOn: string | null;
  pictures: OriginPicture[];
  acceptedAt: string;
  files: Array<{ path: string; sha256: string; size: number }>;
}

// ---- the order -------------------------------------------------------------------------------------------------------

/** For a 3D model; the other kinds use `other` alone. Empty or null: not asked for. */
export interface AssetSpec {
  format: string;
  triangles: number | null;
  rig: boolean;
  textures: boolean;
  /** For a service's API only: made with few triangles from the start, which costs more. */
  lowPoly: boolean;
  other: string;
}

// ---- a service's official API ----------------------------------------------------------------------------

/** One press of Send, as it stands at the service. */
export interface AssetJob {
  /** unsure: sent, and no clear answer came; the user looks whether it arrived. */
  state: 'preparing' | 'sending' | 'unsure' | 'waiting' | 'saving' | 'done' | 'failed';
  taskId: string | null;
  /** Why it failed; on one still open, what is in the way now. */
  why: 'key' | 'balance' | 'busy' | 'content' | 'picture' | 'request' | 'not_found' | 'expired' | 'offline' | 'server' | 'answer' | 'cancelled' | 'stopped' | 'said_no' | 'slow' | 'no_key' | null;
  progress: number | null;
  /** Until when the service keeps the finished files. */
  expiresAt: string | null;
  sentAt: string | null;
}

/** A job that does not go on by itself: in doubt, failed, or waiting for a key or another look. */
export const jobNeedsUser = (job: Pick<AssetJob, 'state' | 'why'>): boolean =>
  job.state === 'unsure' || job.state === 'failed' || job.why === 'key' || job.why === 'no_key' || job.why === 'slow' || (job.state === 'saving' && job.why !== null);

/** What sending an order would cost, by the service's own price list as LUDYN read it on `pricesOn`. */
export interface AssetEstimate {
  amount: number;
  unit: string;
  pricesOn: string;
  pricesOld: boolean;
  /** A limit of the user's that stops it, or limits that were never set. */
  over: { why: 'spend_limit_each' | 'spend_limit_month' | 'spend_limit_unset'; limit: number; unit: string } | null;
}

export interface SpendLimits {
  unit: string;
  /** Null: no limit, chosen by the user. */
  each: number | null;
  month: number | null;
}

/** The account page of a service member LUDYN calls through an API. No key is ever in it, only its last four. */
export interface ServiceAccount {
  lastFour: string | null;
  /** False: this computer cannot keep it, so it is gone when LUDYN closes. */
  kept: boolean;
  limits: SpendLimits | null;
  /** This month by LUDYN's own count: spent and put down for work under way, how much of it is estimated, how many unknown. */
  month: { unit: string; amount: number; estimated: number; unknown: number };
  pricesOn: string;
}

/** One of the account's charges, for an order nobody knows arrived. */
export interface AssetCharge {
  taskId: string;
  type: string;
  cost: { amount: number; unit: string } | null;
  at: string;
}

export interface AssetOrderPicture {
  /** In the project, with forward slashes. */
  path: string;
  size: number | null;
  problem: 'outside' | 'secret' | 'missing' | 'not_picture' | 'too_big' | null;
  /** Of the art board's record, when the picture is on one; null: LUDYN knows nothing of it. */
  board: { license: AssetLicense; author: string; usable: boolean } | null;
}

export interface AssetOrder {
  id: string;
  serviceId: string;
  serviceName: string;
  projectId: string;
  /** Null until it is started, for one the user or a member wrote without a quest. */
  questId: string | null;
  title: string;
  kind: AssetKind;
  text: string;
  spec: AssetSpec;
  /** What the user will look at when it is done. */
  doneWhen: string;
  pictures: AssetOrderPicture[];
  /** Where accepted files go, relative to the project folder. */
  outFolder: string;
  /** draft: waits for the user's "start"; making: the folder is there; handed_in: waits to be accepted. */
  state: 'draft' | 'making' | 'handed_in' | 'accepted' | 'returned';
  /** Null: the user, or filled in from the quest. */
  writtenByName: string | null;
  /** Why the work before this was sent back; '' when it was not. */
  sentBackNote: string;
  /** The folder and what came; null before it is started and after it is settled. */
  inbox: InboxView | null;
  /** Everything is here, but it cannot be turned in yet: parts of the quest are still out. */
  stuck: 'parts_out' | null;
  /** `also`: what the service said in its own points, when the dollars are still the estimate. */
  cost: (QuestCost & { over: boolean; also?: { unit: string; amount: number } }) | null;
  /** For a service's API; null for work made by hand. `problem`: the code of why a draft cannot be sent as it is. */
  api: { estimate: AssetEstimate | null; problem: string | null; job: AssetJob | null } | null;
  /** Where the accepted files are, in the project. */
  placed: string[];
  /** Accepted files the user exported again since; nothing is done with them. */
  changedSince: string[];
  createdAt: string;
  startedAt: string | null;
  settledAt: string | null;
}

/** What the accept form starts from: the tool and rights of the service member's last accepted work, and the last unit. */
export interface AssetDefaults {
  facts: OriginFacts;
  unit: string;
}

/** What it cost, as the user says: an amount, "I do not know", or "nothing". */
export type TypedCost = { amount: number; unit: string } | 'unknown' | 'none';
