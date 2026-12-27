import type { CliId, CliInfo, MemberNow, Session, SessionUsage, SheetTurn } from './api-types.ts';

// The member outside every project, as her column reads her.

export type OutsideFolderProblem = 'network' | 'drive_root' | 'home' | 'cli_settings' | 'ludyn_data' | 'app_data' | 'settings_folder' | 'documents' | 'project';

export interface OutsideCard {
  id: string;
  turnId: string | null;
  kind: 'jotted' | 'projects' | 'draft' | 'read';
  projectId: string | null;
  /** Null when the project is gone. */
  projectName: string | null;
  ref: string | null;
  data: Record<string, unknown>;
  /** jotted: kept, taken_back; draft: waiting, made, dropped; read: waiting, allowed, refused, closed. */
  state: string;
  at: string;
}

/** One project on a "projects now" card. */
export interface OutsideProjectNow {
  id: string;
  name: string;
  needsYou: number;
  working: number;
  asking: Array<{ id: string; name: string; roleId: string; since: string }>;
}

export interface OutsideView {
  /** What the user said that never reached her, for the box; null when nothing. */
  unsent: string | null;
  /** Null until she was first needed. */
  id: string | null;
  name: string;
  roleId: string;
  cli: CliId;
  /** The sign-in her CLI uses; '': the one chosen for LUDYN. */
  signIn: string;
  now: MemberNow | null;
  session: Session | null;
  usage: SessionUsage | null;
  folder: string;
  /** Why she may not work in that folder (a project was added there since), or null. */
  folderProblem: OutsideFolderProblem | null;
  clis: Array<CliInfo & { canPick: boolean }>;
  turns: SheetTurn[];
  cards: OutsideCard[];
}

/** A quest draft of hers that waits in a project's quest log. */
export interface QuestDraft {
  id: string;
  projectId: string;
  from: string;
  assigneeId: string | null;
  title: string;
  text: string;
  at: string;
}
