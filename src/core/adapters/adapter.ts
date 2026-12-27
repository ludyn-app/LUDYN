import type { CliId } from '../../shared/api-types.ts';
import type { SignalKind } from '../status/status-tracker.ts';

// One adapter per CLI. Everything LUDYN knows about a particular CLI lives in its adapter, and
// comes from that CLI's official documentation (the page is named beside what was taken from
// it).

export interface LaunchRequest {
  mode: 'fresh' | 'resume';
  /** The CLI's identifier for the conversation to continue, when LUDYN knows it. */
  conversationId: string | null;
  /** Role instructions for this member (roles/instructions.ts). */
  instructions: string;
  /**
   * The opening brief as it is now (team data and Shelf lessons; also inside `instructions`).
   * On a resume, an adapter whose CLI can take it in hands it over again.
   */
  brief: string;
  /** Empty: let the CLI choose. */
  model: string;
  /** Reasoning effort as the CLI spells it; empty or absent: the CLI's own default. */
  effort?: string;
  /** Claude Code's fast mode, on or off for this start; absent for another CLI. */
  fastMode?: boolean;
  /**
   * Claude Code only: the user's own statusLine, read beforehand from Claude Code's settings files, and where Git
   * Bash is. Absent: LUDYN's statusLine prints nothing of the user's.
   */
  claudeStatusLine?: { user: { command: string; padding?: number; refreshInterval?: number } | null; gitBash: string | null };
  /** "ask": the CLI asks before acting. "auto": the CLI's own automatic approval. */
  permissionMode: 'ask' | 'auto';
  /** The member's handoff folder (core/config.ts): where files handed to the CLI are written. */
  handoffDir: string;
  /** Where the CLI should POST its events; "?kind=<SignalKind>" is appended by the adapter. */
  signalUrl: string;
  /** Accepted only by this session's signals endpoint. */
  signalToken: string;
  /**
   * Where a status line POSTs its JSON, and the token for it: accepted by that one endpoint only, which can only
   * report status (no tools, no other signal). It may show on a command line, so it opens nothing else.
   */
  statusUrl: string;
  statusToken: string;
  /**
   * Where a CLI's hook asks the user and waits for the answer, and the token for it: accepted by that one endpoint of
   * this session only.
   */
  answerUrl?: string;
  answerToken?: string;
  /**
   * Where the member's CLI reaches LUDYN's tools (MCP, Streamable HTTP). The same token is
   * sent as a bearer token; it is how LUDYN knows which member is calling.
   */
  toolsUrl: string;
  /**
   * A token that opens only `toolsUrl`, for a CLI whose tool server is a program that passes messages on (agy's relay,
   * adapters/agy-tools-relay.ts): it opens neither signals nor asks.
   */
  toolsToken?: string;
  /** What the CLI says its version is, for an adapter with `asksVersion`; null: it did not say. */
  cliVersion?: string | null;
  /** Claude Code: one more file of MCP servers, those the user gave members (cli-import/cli-extras.ts). */
  serversFile?: string;
  /** Use only LUDYN's tool server, not the MCP servers the user gave members (setting members.onlyLudynTools). */
  onlyLudynTools?: boolean;
  /**
   * The user's first message, pressed "send" on before the CLI was running: given to the CLI as its documented opening
   * prompt on the command line, so LUDYN types nothing into a CLI that may still be showing its own trust question.
   * Only for a fresh conversation and an adapter with `takesFirstMessage`.
   */
  firstMessage?: string;
  /**
   * Resume, but which conversation is chosen by the user in the CLI's own list. Only for an adapter whose CLI documents
   * one (`picksConversation`).
   */
  pick?: boolean;
  /** Folders besides the project's that the member may work in (a quest's own branch). */
  extraFolders?: string[];
  /** Folders outside the project the member reads and does not change. Codex is given none: its docs do not say it reads them. */
  readFolders?: string[];
  /**
   * A new conversation that begins as a copy of this one (a duplicated member). Only for an adapter whose CLI documents
   * it (Claude Code: --resume with --fork-session).
   */
  forkOf?: string;
  /** The member outside every project: kept in her own folder. Claude Code only. */
  confine?: import('../outside/confine.ts').Confinement;
}

/** The environment variable that carries the session's token to the CLI LUDYN starts. */
export const SESSION_TOKEN_ENV = 'LUDYN_SIGNAL_TOKEN';

export interface LaunchPlan {
  args: string[];
  /** Added to the terminal's environment. */
  env: Record<string, string>;
  /** Written before the CLI starts. Never outside handoffDir. */
  files: Array<{ path: string; content: string }>;
  /** Known up front for CLIs that let the caller choose it. */
  conversationId: string | null;
}

export interface CliAdapter {
  id: CliId;
  displayName: string;
  /** The same when it goes on with a conversation whose ID is known. */
  takesFirstMessageOnResume?: boolean;
  /** What the CLI prints, and ends with an error, when it does not have the conversation it was asked to go on with. */
  noSuchConversation?: RegExp;
  /** Text as its input box takes it, for a CLI whose box drops signs. */
  typable?(text: string): string;
  /** The vendor's own installation instructions. */
  installUrl: string;
  /** File name without extension, as typed on a command line. */
  executableName: string;
  /** Folders the vendor's installer uses that may not be on PATH. */
  installFolders(env: NodeJS.ProcessEnv): string[];
  plan(request: LaunchRequest): LaunchPlan;
  /** Pulls the CLI's conversation identifier out of a signal's body, if it carries one. */
  conversationIdFrom(body: Record<string, unknown>): string | null;
  /**
   * True when the CLI sends a signal at the start of every turn. LUDYN then does not guess
   * turn starts from the Enter key (which also confirms menus) unless no signal ever arrives.
   */
  reportsTurnStart: boolean;
  /**
   * True when the CLI reports to LUDYN once it is past the questions it asks at its start (whether to trust the folder,
   * whether to add one) and at its prompt. Until then LUDYN puts nothing into its terminal: the Enter would answer for the
   * user. Claude Code: its status line "runs once when a session starts" and stays blank until the folder is trusted
   * (https://code.claude.com/docs/en/statusline); measured with 2.1.352, nothing came while the --add-dir question stood,
   * and the first report 2.3 s after it was answered.
   * 'turn': no such report, but a new conversation begins with words given on the command line, so the first turn it
   * reports is past those questions (agy: `-i` with the opening brief). A conversation picked up again begins with none:
   * there LUDYN does not know, and does not wait.
   */
  reportsAtPrompt?: boolean | 'turn';
  /**
   * True when the CLI's official documentation has an opening prompt as the last command-line argument of its
   * interactive mode (LaunchRequest.firstMessage).
   */
  takesFirstMessage?: boolean;
  /**
   * True when the CLI rings the terminal (OSC 9) for attention and LUDYN should treat a ring
   * that is not a finished turn as "waiting for the user". See adapters/codex.ts.
   */
  ringsForAttention: boolean;
  /**
   * True when a resumed conversation is given the current opening brief (Claude Code: a
   * SessionStart hook for "resume"). False when the CLI keeps the brief from the conversation's start.
   */
  refreshesBriefOnResume: boolean;
  /**
   * True when LUDYN is asked before this CLI runs a command, so a pitfall on the Shelf can hold it once. False: its
   * members get what stands in for it (a line on the card, the pitfalls first in the catalog, a sentence to ask).
   */
  warnsBeforeActing: boolean;
  /** True when its members reach LUDYN's tools (hand_over, ask_shelf …). */
  hasLudynTools: boolean; // false: only with LUDYN's file in the project, and known once its tool server has connected
  /** LUDYN asks the program for its version before a start: an argument of this adapter needs a certain one. */
  asksVersion?: boolean;
  /** Its members' tool server may not get their environment: LUDYN also writes a seat (adapters/agy-tools-relay.ts). */
  needsSeat?: boolean;
  /** The CLI has its own list of past conversations in this folder to choose from. */
  picksConversation?: boolean;
  /**
   * For a CLI that reports its state in a status line (Antigravity CLI): the signal one report means, given the
   * state of the report before, and the state to remember.
   */
  signalFromStatus?(body: Record<string, unknown>, previous: string | null): { kind: SignalKind | null; state: string | null };
}
