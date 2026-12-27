// MCP servers and skills LUDYN's members get besides LUDYN's own tools: copied from the user's own Claude Code and Codex
// when the user asks, or added by hand. Values of environment variables and headers may be keys: only their names ever
// leave core.

export type ExtraCli = 'claude-code' | 'codex';
export const EXTRA_CLIS: readonly ExtraCli[] = ['claude-code', 'codex'];
export type ServerType = 'stdio' | 'http' | 'sse' | 'other';
/** Where it was copied from. `hand`: the user wrote it in LUDYN. */
export type ExtraOrigin = 'claude-user' | 'claude-local' | 'claude-project' | 'codex-user' | 'codex-project' | 'agents-user' | 'hand';
/** Why a server cannot be given to a CLI. */
export type ServerProblem = 'name' | 'reserved' | 'type' | 'sse' | 'cwd' | 'variable' | 'incomplete';

export interface FoundServer {
  id: string;
  name: string;
  type: ServerType;
  origin: ExtraOrigin;
  file: string;
  /** Names of its environment variables and headers. */
  keys: string[];
  problem: Partial<Record<ExtraCli, ServerProblem>>;
  /** The CLIs whose members already have one of this name. */
  has: ExtraCli[];
}
export interface FoundSkill {
  id: string;
  /** Its folder's name, which is also the name it is copied under. */
  folder: string;
  name: string;
  description: string;
  origin: ExtraOrigin;
  file: string;
  has: ExtraCli[];
}
export interface LookedAt {
  servers: FoundServer[];
  skills: FoundSkill[];
  /** The user has instructions for every project in their own Claude Code. */
  instructions: boolean;
  /** Files that are there and could not be read. */
  unread: string[];
}

export interface MemberServer {
  cli: ExtraCli;
  name: string;
  type: ServerType;
  keys: string[];
  origin: ExtraOrigin;
  file: string;
}
export interface MemberSkill {
  cli: ExtraCli;
  folder: string;
  name: string;
  description: string;
  origin: ExtraOrigin;
  file: string;
}
export interface CliExtrasView {
  /** The CLIs that are signed in to inside LUDYN: the others have nowhere to put anything yet. */
  ready: ExtraCli[];
  servers: MemberServer[];
  skills: MemberSkill[];
  /** Claude Code members also follow the user's own instructions. */
  instructions: boolean;
}
export interface Brought {
  /** How many of them went to at least one CLI. */
  added: number;
  /** What did not go to a CLI: one of this name is there already, this CLI cannot use it, or it is not where it was. */
  skipped: Array<{ name: string; clis: ExtraCli[] }>;
}
