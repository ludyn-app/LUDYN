import type { CliId } from '../../shared/api-types.ts';
import { lineCounts } from '../worksheet/worksheet.ts';

// One line of a CLI's own record of a conversation, as what LUDYN shows of it. None of the three formats is promised:
// Claude Code's documentation says its entries are internal and change between versions
// (https://code.claude.com/docs/en/sessions), Codex's says its transcript is not a stable interface
// (https://learn.chatgpt.com/docs/hooks), agy's says nothing. What is read here was measured, or is in Codex's open
// source.md says which. A line of a kind not known here is passed over. A line that should say something and does not
// makes the whole record unreadable (Unreadable): the window then says so, and the terminal and what the hooks reported
// go on as before.

type Json = Record<string, unknown>;
const object = (value: unknown): Json | null => (value !== null && typeof value === 'object' && !Array.isArray(value) ? (value as Json) : null);
const list = (value: unknown): Json[] => (Array.isArray(value) ? value.map(object).filter((one): one is Json => one !== null) : []);
const text = (value: unknown): string => (typeof value === 'string' ? value : '');

export class Unreadable extends Error {}

/** A tool call, in the worksheet's own terms. */
export interface Call {
  kind: 'command' | 'change' | 'step';
  tool: string;
  /** The command, the file, or what the CLI says it is for. */
  summary: string;
  /** change: the files (one patch may touch several), with the lines when the record says them. */
  files?: Array<{ path: string; added?: number; removed?: number }>;
}
export type Note =
  | { is: 'prompt'; at: string; text: string; cut: boolean }
  | { is: 'words'; at: string; text: string; cut: boolean }
  /** `id` null: the CLI does not number its calls, and the results come in their order. */
  | { is: 'call'; at: string; id: string | null; call: Call; text: string }
  | { is: 'result'; at: string; id: string | null; text: string; failed: boolean; cut: boolean; lines?: { added: number; removed: number } }
  /** A file the CLI put in by itself (the project's instructions). */
  | { is: 'file'; at: string; name: string; text: string }
  | { is: 'compacted'; at: string }
  | { is: 'summary'; at: string; text: string };

/** Where a line hangs, for a CLI whose record can go back and take another way (Claude Code's rewind). */
export interface Link {
  id: string;
  parent: string | null;
}
export interface Line {
  notes: Note[];
  link?: Link;
}

const summaryOf = (tool: string, input: Json): string => text(input['command']) || text(input['file_path']) || text(input['notebook_path']) || text(input['url']) || text(input['pattern']) || text(input['description']) || tool;
const pretty = (input: unknown): string => (typeof input === 'string' ? input : JSON.stringify(input ?? {}, null, 2));
/** The text in what a tool gave back: a string, or a list of parts of which only the words are kept. */
function said(content: unknown): string {
  if (typeof content === 'string') return content;
  return list(content)
    .map((part) => text(part['text']))
    .filter((part) => part !== '')
    .join('\n');
}

// ---- Claude Code --------------------------------------------------------------------------------------------------------

const CLAUDE_CHANGES = new Set(['Write', 'Edit', 'MultiEdit', 'NotebookEdit']);
/** What Claude Code writes down as the user's words though nobody said them: its own commands, and a stopped turn. */
const NOT_SAID = /^\s*(?:<(?:command-name|command-message|local-command-[a-z]+|bash-(?:input|stdout|stderr)|task-notification|user-prompt-submit-hook)\b|\[Request interrupted by user)/;
const REMINDER = /<system-reminder>[\s\S]*?<\/system-reminder>\s*/g;

function claudeLine(entry: Json): Line {
  const type = entry['type'];
  const at = text(entry['timestamp']);
  const id = text(entry['uuid']);
  const link = id === '' ? {} : { link: { id, parent: typeof entry['parentUuid'] === 'string' ? entry['parentUuid'] : null } };
  if (type === 'system') return { notes: entry['subtype'] === 'compact_boundary' ? [{ is: 'compacted', at }] : [], ...link };
  if (type === 'attachment') {
    const attachment = object(entry['attachment']) ?? {};
    if (attachment['type'] === 'instructions') return { notes: list(attachment['files']).filter((file) => text(file['content']) !== '').map((file) => ({ is: 'file', at, name: text(file['path']), text: text(file['content']) })), ...link };
    // Typed while a turn was running, and taken into it.
    if (attachment['type'] === 'queued_command' && said(attachment['prompt']) !== '' && !NOT_SAID.test(said(attachment['prompt']))) return { notes: [{ is: 'prompt', at, text: said(attachment['prompt']), cut: false }], ...link };
    return { notes: [], ...link };
  }
  if (type !== 'user' && type !== 'assistant') return { notes: [] };
  // A helper's own conversation is not this one.
  if (entry['isSidechain'] === true) return { notes: [] };
  const message = object(entry['message']);
  if (!message || at === '' || (typeof message['content'] !== 'string' && !Array.isArray(message['content']))) throw new Unreadable(`a ${type} line without its message`);
  const notes: Note[] = [];
  if (type === 'assistant') {
    for (const part of typeof message['content'] === 'string' ? [{ type: 'text', text: message['content'] } as Json] : list(message['content'])) {
      if (part['type'] === 'text' && text(part['text']).trim() !== '') notes.push({ is: 'words', at, text: text(part['text']), cut: false });
      // Thinking is not shown.
      if (part['type'] !== 'tool_use') continue;
      const tool = text(part['name']);
      const input = object(part['input']) ?? {};
      const summary = summaryOf(tool, input);
      const call: Call = tool === 'Bash' || tool === 'PowerShell' ? { kind: 'command', tool, summary } : CLAUDE_CHANGES.has(tool) ? { kind: 'change', tool, summary, files: [{ path: summary }] } : { kind: 'step', tool, summary };
      notes.push({ is: 'call', at, id: text(part['id']) || null, call, text: call.kind === 'command' ? `$ ${summary}` : pretty(input) });
    }
    return { notes, ...link };
  }
  if (entry['isCompactSummary'] === true) return { notes: [{ is: 'summary', at, text: said(message['content']) }], ...link };
  const results = list(message['content']).filter((part) => part['type'] === 'tool_result');
  for (const part of results) {
    const lines = results.length === 1 ? lineCounts(entry['toolUseResult']) : null;
    notes.push({ is: 'result', at, id: text(part['tool_use_id']) || null, text: said(part['content']), failed: part['is_error'] === true, cut: false, ...(lines ? { lines } : {}) });
  }
  if (results.length > 0 || entry['isMeta'] === true) return { notes, ...link };
  const words = said(message['content']).replace(REMINDER, '').trim();
  if (words !== '' && !NOT_SAID.test(words)) notes.push({ is: 'prompt', at, text: words, cut: false });
  return { notes, ...link };
}

// ---- Codex --------------------------------------------------------------------------------------------------------------

/** What Codex puts in as the user's message by itself: a block in tags, or the project's instructions. */
const CODEX_CONTEXT = /^\s*(?:<([a-z][a-z_-]*)>[\s\S]*<\/\1>\s*$|# AGENTS\.md instructions)/;
const CODEX_COMMANDS = new Set(['shell', 'shell_command', 'exec_command', 'exec', 'local_shell', 'container.exec', 'Bash']);

/** The files a patch touches, from its own lines (`*** Update File: …`). */
function patched(patch: string): NonNullable<Call['files']> {
  const files: NonNullable<Call['files']> = [];
  for (const line of patch.split('\n')) {
    const file = /^\*\*\* (?:Add|Update|Delete) File: (.+?)\s*$/.exec(line);
    if (file) files.push({ path: file[1]!, added: 0, removed: 0 });
    const last = files.at(-1);
    if (!last || line.startsWith('***')) continue;
    if (line.startsWith('+')) last.added! += 1;
    else if (line.startsWith('-')) last.removed! += 1;
  }
  return files;
}
function codexCall(name: string, raw: string): { call: Call; text: string } {
  let input: Json = {};
  try {
    input = object(JSON.parse(raw)) ?? {};
  } catch {
    // A custom tool's input is plain text.
  }
  const given = input['command'] ?? input['cmd'];
  const command = Array.isArray(given) ? given.filter((part): part is string => typeof part === 'string').join(' ') : text(given);
  const patch = name === 'apply_patch' ? text(input['input']) || raw : /\*\*\* Begin Patch/.test(command) ? command : '';
  if (patch !== '') {
    const files = patched(patch);
    if (files.length > 0) return { call: { kind: 'change', tool: 'apply_patch', summary: files[0]!.path, files }, text: patch };
  }
  if (CODEX_COMMANDS.has(name)) return { call: { kind: 'command', tool: name, summary: command || raw.trim().split('\n')[0]! }, text: `$ ${command || raw}` };
  return { call: { kind: 'step', tool: name, summary: summaryOf(name, input) }, text: pretty(raw) };
}
/** Codex writes a command's exit code into what it printed, in more than one form. */
const CODEX_EXIT = /(?:^|\n)(?:Process exited with code|Exit code:?) (-?\d+)/i;
function codexOutput(output: unknown): { text: string; failed: boolean } {
  const whole = object(output);
  let words = whole ? said(whole['content'] ?? whole['output']) : said(output);
  let code: unknown = null;
  if (words.startsWith('{')) {
    try {
      const inside = object(JSON.parse(words));
      if (typeof inside?.['output'] === 'string') words = inside['output'];
      code = object(inside?.['metadata'])?.['exit_code'];
    } catch {
      // Not that form: the words are what they are.
    }
  }
  code ??= CODEX_EXIT.exec(words.slice(0, 2000))?.[1] ?? null;
  return { text: words, failed: (code !== null && Number(code) !== 0) || whole?.['success'] === false };
}

function codexLine(entry: Json): Line {
  const at = text(entry['timestamp']);
  const type = entry['type'];
  const payload = object(entry['payload']);
  if (type === 'compacted') return { notes: [{ is: 'compacted', at }, ...(text(payload?.['message']) ? [{ is: 'summary', at, text: text(payload!['message']) } as const] : [])] };
  if (type !== 'response_item') return { notes: [] };
  if (!payload || typeof payload['type'] !== 'string' || at === '') throw new Unreadable('a response without its content');
  const id = text(payload['call_id']) || null;
  switch (payload['type']) {
    case 'message': {
      const words = said(payload['content']);
      if (payload['role'] === 'assistant') return { notes: words.trim() === '' ? [] : [{ is: 'words', at, text: words, cut: false }] };
      if (payload['role'] !== 'user' || words.trim() === '' || CODEX_CONTEXT.test(words)) return { notes: [] };
      return { notes: [{ is: 'prompt', at, text: words, cut: false }] };
    }
    case 'function_call':
    case 'custom_tool_call': {
      const { call, text: words } = codexCall(text(payload['name']), text(payload['arguments']) || text(payload['input']));
      return { notes: [{ is: 'call', at, id, call, text: words }] };
    }
    case 'local_shell_call': {
      const { call, text: words } = codexCall('local_shell', JSON.stringify(object(payload['action']) ?? {}));
      return { notes: [{ is: 'call', at, id, call, text: words }] };
    }
    case 'function_call_output':
    case 'custom_tool_call_output': {
      const { text: words, failed } = codexOutput(payload['output']);
      return { notes: [{ is: 'result', at, id, text: words, failed, cut: false }] };
    }
    default:
      return { notes: [] };
  }
}

// ---- Antigravity CLI ------------------------------------------------------------------------------------------------------

const AGY_REQUEST = /<USER_REQUEST>\n?([\s\S]*?)(?:\n?<\/USER_REQUEST>|$)/;
/** When a step began and ended, in front of what it gave. */
const AGY_TIMES = /^Created At: [^\n]*\n(?:Completed At: [^\n]*\n)?/;
/** agy writes every argument as JSON inside a string: "\"notes.txt\"". */
function agyArgs(args: unknown): Json {
  const out: Json = {};
  for (const [name, value] of Object.entries(object(args) ?? {})) {
    out[name] = value;
    if (typeof value !== 'string') continue;
    try {
      out[name] = JSON.parse(value);
    } catch {
      // As it stands.
    }
  }
  return out;
}

function agyLine(entry: Json): Line {
  const { source, type, status } = entry;
  const at = text(entry['created_at']);
  if (typeof source !== 'string' || typeof type !== 'string' || typeof status !== 'string' || at === '') throw new Unreadable('a step without what every step has');
  const cut = Array.isArray(entry['truncated_fields']) && entry['truncated_fields'].includes('content');
  if (source === 'USER_EXPLICIT' && type === 'USER_INPUT') {
    const words = AGY_REQUEST.exec(text(entry['content']))?.[1]?.trim();
    if (words === undefined) throw new Unreadable('what the user said is not where it was');
    return { notes: words === '' ? [] : [{ is: 'prompt', at, text: words, cut }] };
  }
  if (source !== 'MODEL') return { notes: [] };
  if (type !== 'PLANNER_RESPONSE') {
    const failed = status === 'ERROR' || (typeof entry['exit_code'] === 'number' && entry['exit_code'] !== 0);
    return { notes: [{ is: 'result', at, id: null, text: text(entry['content']).replace(AGY_TIMES, ''), failed, cut }] };
  }
  const notes: Note[] = [];
  if (text(entry['content']).trim() !== '') notes.push({ is: 'words', at, text: text(entry['content']), cut });
  for (const one of list(entry['tool_calls'])) {
    const tool = text(one['name']);
    const args = agyArgs(one['args']);
    const file = text(args['Path']);
    const what = text(args['toolSummary']);
    delete args['toolSummary'];
    delete args['WaitMsBeforeAsync'];
    const command = text(args['CommandLine']);
    const call: Call =
      tool === 'run_command' ? { kind: 'command', tool, summary: command || what || tool } : (tool === 'edit_file' || tool === 'write_file') && file !== '' ? { kind: 'change', tool, summary: file, files: [{ path: file }] } : { kind: 'step', tool: tool === 'read_file' ? 'Read' : tool, summary: file || what || tool };
    notes.push({ is: 'call', at, id: null, call, text: call.kind === 'command' ? `$ ${call.summary}` : pretty(args) });
  }
  return { notes };
}

const READ: Record<CliId, (entry: Json) => Line> = { 'claude-code': claudeLine, codex: codexLine, antigravity: agyLine };

/** What one line of the record says. Throws Unreadable for a line that is not JSON or lacks what it should have. */
export function readLine(cli: CliId, line: string): Line {
  let entry: Json | null;
  try {
    entry = object(JSON.parse(line));
  } catch {
    throw new Unreadable('a line that is not JSON');
  }
  if (!entry) throw new Unreadable('a line that is not an object');
  return READ[cli](entry);
}
