import { execFile, spawnSync } from 'node:child_process';
import { mkdirSync, readdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import type { CliId, SentBlockView, SentCopiesState, SentCopyBlock, SentCopyHit, SentCopyWhere, SentRequest, SentRequestDetail } from '../../shared/api-types.ts';
import { notFound, unprocessable } from '../errors.ts';
import { managedSettingsFiles } from '../adapters/claude-statusline.ts';

// Priority 8, "see what they were sent".
//
// Only Claude Code's own switch is used (https://code.claude.com/docs/en/monitoring-usage, env-vars):
// OTEL_LOG_RAW_API_BODIES=file:<folder> writes each request's and response's body to <folder> as *.request.json and
// *.response.json, and (v2.1.274 and later) one line per answered request to index.jsonl. LUDYN adds it, with
// CLAUDE_CODE_ENABLE_TELEMETRY=1 and every OTEL_*_EXPORTER set to none, to the environment of one member's CLI only,
// from that member's next start. No proxy, nothing written to the user's settings.
//
// What LUDYN itself does, because the CLI does not:
// - it does not keep a copy when Claude Code's telemetry already goes somewhere the user set, when the project's
//   .claude settings name any OTEL_ setting, or when telemetry is turned off (condition 1 b, 3);
// - every file it reads is first searched for credentials: header-like fields outside the conversation for
//   Authorization, x-api-key and Bearer, the whole file for an Anthropic key's prefix. One found: that file is
//   deleted and keeping stops (condition 2 b);
// - it deletes old copies itself: per member the newest 200 requests and 7 days, all members together 500 MB,
//   oldest first; stopping, and removing the member, delete the member's copies (condition 4).

export const KEEP_REQUESTS = 200;
export const KEEP_DAYS = 7;
export const KEEP_TOTAL_BYTES = 500 * 1024 * 1024;
/** How often the folders are swept (credentials, limits, copies nobody keeps any more). */
export const SWEEP_EVERY_MS = 15_000;

const REQUEST_END = '.request.json';
const RESPONSE_END = '.response.json';
const INDEX_FILE = 'index.jsonl';
const STATE_FILE = 'keeping.json';
/** The files already searched for credentials (size and time), so a restarted core reads only new ones. */
const SEARCHED_FILE = 'searched.json';
const DAY_MS = 24 * 60 * 60 * 1000;
/** Search answers stop here; the window says there are more. */
const MOST_HITS = 500;
/** A search reads one file at a time and lets core answer others in between; past this it stops, as at MOST_HITS. */
export const SEARCH_MOST_MS = 10_000;
/** The registry's managed policy is read again (in the background) when older than this. */
export const REGISTRY_FRESH_MS = 30_000;

/** An Anthropic key: its fixed prefix and enough after it that a word in a sentence is not taken for one. */
const KEY_PREFIX = /sk-ant-[A-Za-z0-9_-]{20,}/;
const HEADER_NAMES = /^(authorization|proxy-authorization|x-api-key)$/i;
const BEARER = /\bBearer\s+[A-Za-z0-9._~+/=-]{8,}/;
/** What the conversation itself is made of; a word in it is the member's work, not a header. */
const CONTENT_KEYS = new Set(['messages', 'system', 'tools', 'content']);

const EXPORTER = /^OTEL_(LOGS|METRICS|TRACES)_EXPORTER$/i;
const ELSEWHERE = /^(OTEL_EXPORTER_OTLP_|OTEL_LOG_RAW_API_BODIES$)/i;
const OFF_SWITCHES = /^(DISABLE_TELEMETRY|DO_NOT_TRACK)$/i;

export interface SentCopiesOptions {
  home: string;
  /** The environment members' CLIs are started with. */
  env: NodeJS.ProcessEnv;
  /** `env` as the member's sign-in needs it. */
  envOf?(memberId: string): NodeJS.ProcessEnv;
  cliOf(memberId: string): CliId | undefined;
  nameOf(memberId: string): string | undefined;
  /** The ID of the member's running session, if one runs. */
  runningSessionOf(memberId: string): string | undefined;
  /** Managed settings in the registry (the "Settings" values); tests give their own. */
  readRegistry?: () => string;
  now?: () => number;
  /** Other limits than KEEP_REQUESTS, KEEP_DAYS and KEEP_TOTAL_BYTES (tests). */
  limits?: SentCopiesState['limits'];
}

interface Stopped {
  code: 'credential_found';
  kind: 'header' | 'key';
  field: string;
  at: string;
}

interface Saved {
  keeping: string | null;
  stopped: Record<string, Stopped>;
}

interface Found {
  kind: 'header' | 'key';
  field: string;
}

interface RequestFile {
  id: string;
  file: string;
  response: string | null;
  at: number;
  bytes: number;
}

/** The member's copies are kept in <home>\sent-copies\<member>\: LUDYN's own folder, never the project. */
export function copiesRoot(home: string): string {
  return path.join(home, 'sent-copies');
}

/** Looks through one settings `env` object (or the environment) for what stops a copy being kept. */
function blockIn(env: Record<string, unknown> | undefined, where: SentCopyWhere): { code: SentCopyBlock; where: SentCopyWhere } | null {
  if (!env || typeof env !== 'object') return null;
  let off = false;
  for (const [name, raw] of Object.entries(env)) {
    const value = typeof raw === 'string' ? raw.trim() : raw === undefined || raw === null ? '' : String(raw);
    if (value === '') continue;
    if (ELSEWHERE.test(name)) return { code: 'sends_elsewhere', where };
    if (EXPORTER.test(name) && value.toLowerCase() !== 'none') return { code: 'sends_elsewhere', where };
    if (OFF_SWITCHES.test(name)) off = true;
    if (/^CLAUDE_CODE_ENABLE_TELEMETRY$/i.test(name) && /^(0|false|no|off)$/i.test(value)) off = true;
  }
  return off ? { code: 'telemetry_off', where } : null;
}

function readJson(file: string): unknown {
  try {
    return JSON.parse(readFileSync(file, 'utf8'));
  } catch {
    return undefined;
  }
}

function envOf(file: string): Record<string, unknown> | undefined {
  const parsed = readJson(file) as { env?: unknown } | undefined;
  return parsed && typeof parsed.env === 'object' && parsed.env !== null ? (parsed.env as Record<string, unknown>) : undefined;
}

/** The managed policy in the registry (HKLM, then HKCU), value "Settings", as text. */
function registrySettings(): string {
  if (process.platform !== 'win32') return '';
  let text = '';
  for (const key of ['HKLM\\SOFTWARE\\Policies\\ClaudeCode', 'HKCU\\SOFTWARE\\Policies\\ClaudeCode']) {
    const result = spawnSync('reg.exe', ['query', key, '/v', 'Settings'], { encoding: 'utf8', windowsHide: true, timeout: 3000 });
    if (result.status === 0) text += result.stdout;
  }
  return text;
}

/** The same, without holding core up while reg.exe runs. */
async function registrySettingsLater(): Promise<string> {
  if (process.platform !== 'win32') return '';
  let text = '';
  for (const key of ['HKLM\\SOFTWARE\\Policies\\ClaudeCode', 'HKCU\\SOFTWARE\\Policies\\ClaudeCode']) {
    text += await new Promise<string>((resolve) => {
      execFile('reg.exe', ['query', key, '/v', 'Settings'], { encoding: 'utf8', windowsHide: true, timeout: 3000 }, (error, stdout) => resolve(error ? '' : stdout));
    });
  }
  return text;
}

/**
 * Why no copy may be kept for a Claude Code member working in `projectFolder`, or null. Reads, never writes:
 * the environment, managed settings (files and registry), the user's settings, the project's .claude settings.
 */
export function blockFor(projectFolder: string | undefined, env: NodeJS.ProcessEnv, readRegistry: () => string = registrySettings): { code: SentCopyBlock; where: SentCopyWhere } | null {
  // Managed settings win over everything else (settings docs), so they are looked at first.
  for (const file of managedSettingsFiles(env)) {
    const found = blockIn(envOf(file), 'managed-settings');
    if (found) return found;
  }
  const registry = readRegistry();
  if (/"OTEL_EXPORTER_OTLP_|"OTEL_LOG_RAW_API_BODIES"|"OTEL_(LOGS|METRICS|TRACES)_EXPORTER"\s*:\s*"(?!none")/i.test(registry)) return { code: 'sends_elsewhere', where: 'managed-settings' };
  if (/"(DISABLE_TELEMETRY|DO_NOT_TRACK)"\s*:|"CLAUDE_CODE_ENABLE_TELEMETRY"\s*:\s*"?(0|false)/i.test(registry)) return { code: 'telemetry_off', where: 'managed-settings' };
  const fromEnv = blockIn(env as Record<string, unknown>, 'environment');
  if (fromEnv) return fromEnv;
  const configDir = env['CLAUDE_CONFIG_DIR'];
  const fromUser = configDir ? blockIn(envOf(path.join(configDir, 'settings.json')), 'user-settings') : null;
  if (fromUser) return fromUser;
  // The project's .claude settings: Claude Code is documented to ignore OTEL_ settings there, but any of them means
  // no copy (suggestion taken), whatever key they are under.
  if (projectFolder) {
    for (const name of ['settings.json', 'settings.local.json']) {
      try {
        if (/"OTEL_/i.test(readFileSync(path.join(projectFolder, '.claude', name), 'utf8'))) return { code: 'project_otel', where: 'project-settings' };
      } catch {
        // Not there.
      }
    }
  }
  return null;
}

/** Where in a parsed copy, outside the conversation, a header-like credential is. */
function headerCredential(value: unknown, at: string): string | null {
  if (typeof value === 'string') return BEARER.test(value) ? at || '(top)' : null;
  if (Array.isArray(value)) {
    for (let index = 0; index < value.length; index++) {
      const found = headerCredential(value[index], `${at}[${index}]`);
      if (found) return found;
    }
    return null;
  }
  if (value && typeof value === 'object') {
    for (const [key, inner] of Object.entries(value)) {
      const here = at ? `${at}.${key}` : key;
      if (CONTENT_KEYS.has(key)) continue;
      if (HEADER_NAMES.test(key) && inner !== '' && inner !== null) return here;
      const found = headerCredential(inner, here);
      if (found) return found;
    }
  }
  return null;
}

/** The field whose text holds a key's prefix (anywhere, the conversation too). */
function keyField(value: unknown, at: string): string | null {
  if (typeof value === 'string') return KEY_PREFIX.test(value) ? at || '(top)' : null;
  if (Array.isArray(value)) {
    for (let index = 0; index < value.length; index++) {
      const found = keyField(value[index], `${at}[${index}]`);
      if (found) return found;
    }
    return null;
  }
  if (value && typeof value === 'object') {
    for (const [key, inner] of Object.entries(value)) {
      const found = keyField(inner, at ? `${at}.${key}` : key);
      if (found) return found;
    }
  }
  return null;
}

/** Searches one copy's text for credentials (condition 2 b). Exported for tests. */
export function credentialIn(text: string): Found | null {
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    parsed = undefined;
  }
  if (parsed !== undefined) {
    const header = headerCredential(parsed, '');
    if (header) return { kind: 'header', field: header };
  }
  if (KEY_PREFIX.test(text)) return { kind: 'key', field: (parsed !== undefined ? keyField(parsed, '') : null) ?? '(text)' };
  return null;
}

const asText = (block: unknown): SentBlockView => {
  if (typeof block === 'string') return { type: 'text', text: block };
  const record = (block ?? {}) as Record<string, unknown>;
  const type = typeof record['type'] === 'string' ? record['type'] : 'unknown';
  if (type === 'text' && typeof record['text'] === 'string') return { type, text: record['text'] };
  return { type, text: JSON.stringify(block, null, 2) };
};

const blocksOf = (content: unknown): SentBlockView[] => (Array.isArray(content) ? content.map(asText) : content === undefined || content === null ? [] : [asText(content)]);

const number = (value: unknown) => (typeof value === 'number' && Number.isFinite(value) ? value : 0);

function usageOf(response: unknown): SentRequestDetail['usage'] {
  const record = (response ?? {}) as Record<string, unknown>;
  const usage = (record['usage'] ?? (record['message'] as Record<string, unknown> | undefined)?.['usage']) as Record<string, unknown> | undefined;
  if (!usage || typeof usage !== 'object') return null;
  return { input: number(usage['input_tokens']), cacheRead: number(usage['cache_read_input_tokens']), cacheWrite: number(usage['cache_creation_input_tokens']), output: number(usage['output_tokens']) };
}

const inputTotal = (usage: SentRequestDetail['usage']) => (usage ? usage.input + usage.cacheRead + usage.cacheWrite : null);

export class SentCopies {
  #options: SentCopiesOptions;
  #root: string;
  #saved: Saved;
  /** The session started keeping a copy (one member at a time). */
  #live: { memberId: string; sessionId: string } | null = null;
  /** Files already searched for credentials, with the size and time they had then. */
  #searched = new Map<string, string>();
  #searchedChanged = false;
  /** Parsed summaries, by file and its size and time. */
  #summaries = new Map<string, { stamp: string; model: string; messages: number; tools: number }>();
  #usages = new Map<string, { stamp: string; usage: SentRequestDetail['usage'] }>();
  /** The registry's managed policy as last read, and when (not on every page reload). */
  #registry: { text: string; at: number } | null = null;
  #registryReading = false;
  /** Members whose running session was started with Claude Code's switch: it writes until it ends. */
  #writing = new Map<string, string>();
  /** Called when a member's keeping changes (their head shows it). */
  onMemberChanged: (memberId: string) => void = () => {};

  /** The registry's managed policy: read once at first, then again in the background when older than REGISTRY_FRESH_MS. */
  #readRegistry(): string {
    if (this.#options.readRegistry) return this.#options.readRegistry();
    const now = Date.now();
    if (this.#registry === null) this.#registry = { text: registrySettings(), at: now };
    else if (now - this.#registry.at > REGISTRY_FRESH_MS && !this.#registryReading) {
      this.#registryReading = true;
      void registrySettingsLater().then((text) => {
        this.#registry = { text, at: Date.now() };
        this.#registryReading = false;
      });
    }
    return this.#registry.text;
  }

  #blockFor(projectFolder: string | undefined, memberId: string): { code: SentCopyBlock; where: SentCopyWhere } | null {
    return blockFor(projectFolder, this.#options.envOf?.(memberId) ?? this.#options.env, () => this.#readRegistry());
  }

  /** The member's running session was started keeping a copy, and no copy is kept for them any more. */
  #stillWriting(memberId: string): boolean {
    const sessionId = this.#writing.get(memberId);
    if (sessionId === undefined) return false;
    if (this.#options.runningSessionOf(memberId) !== sessionId) {
      this.#writing.delete(memberId);
      return false;
    }
    return this.#saved.keeping !== memberId;
  }

  /** What the member's head says: "next"/"on" while kept, "restart" while the CLI still writes after a stop. */
  headOf(memberId: string): 'off' | 'next' | 'on' | 'restart' {
    const keeping = this.keepingOf(memberId);
    return keeping === 'off' && this.#stillWriting(memberId) ? 'restart' : keeping;
  }

  constructor(options: SentCopiesOptions) {
    this.#options = options;
    this.#root = copiesRoot(options.home);
    const saved = readJson(path.join(this.#root, STATE_FILE)) as Partial<Saved> | undefined;
    this.#saved = { keeping: typeof saved?.keeping === 'string' ? saved.keeping : null, stopped: saved?.stopped && typeof saved.stopped === 'object' ? saved.stopped : {} };
    const searched = readJson(path.join(this.#root, SEARCHED_FILE));
    if (searched && typeof searched === 'object' && !Array.isArray(searched)) {
      for (const [name, stamp] of Object.entries(searched as Record<string, unknown>)) {
        // Only "<member>/<file>" under this folder, as written below.
        if (typeof stamp === 'string' && /^[\w-]+\/[\w.-]+$/.test(name)) this.#searched.set(path.join(this.#root, ...name.split('/')), stamp);
      }
    }
  }

  #limits(): SentCopiesState['limits'] {
    return this.#options.limits ?? { requests: KEEP_REQUESTS, days: KEEP_DAYS, totalBytes: KEEP_TOTAL_BYTES };
  }

  #now(): number {
    return this.#options.now?.() ?? Date.now();
  }

  #save(): void {
    mkdirSync(this.#root, { recursive: true });
    const file = path.join(this.#root, STATE_FILE);
    writeFileSync(`${file}.next`, JSON.stringify(this.#saved, null, 2) + '\n', 'utf8');
    renameSync(`${file}.next`, file);
  }

  /** Writes down the files searched so far, when that changed. */
  #keepSearched(): void {
    if (!this.#searchedChanged) return;
    this.#searchedChanged = false;
    const out: Record<string, string> = {};
    for (const [file, stamp] of this.#searched) out[path.relative(this.#root, file).split(path.sep).join('/')] = stamp;
    try {
      mkdirSync(this.#root, { recursive: true });
      const file = path.join(this.#root, SEARCHED_FILE);
      writeFileSync(`${file}.next`, JSON.stringify(out) + '\n', 'utf8');
      renameSync(`${file}.next`, file);
    } catch {
      // Not written: the next core start reads those files again, nothing worse.
      this.#searchedChanged = true;
    }
  }

  folderOf(memberId: string): string {
    if (!/^[\w-]+$/.test(memberId)) throw notFound('member_not_found', 'No member has this ID.');
    return path.join(this.#root, memberId);
  }

  /** "on" only while the session that was started keeping a copy runs. */
  keepingOf(memberId: string): 'off' | 'next' | 'on' {
    if (this.#saved.keeping !== memberId) return 'off';
    const live = this.#live;
    return live && live.memberId === memberId && this.#options.runningSessionOf(memberId) === live.sessionId ? 'on' : 'next';
  }

  /**
   * The environment to add for a member's CLI as it starts (session-manager): Claude Code's switch for the member
   * whose copy is kept, nothing for anyone else or when a block has appeared since.
   */
  launchEnv(memberId: string, sessionId: string, cli: CliId, projectFolder: string | undefined): Record<string, string> {
    if (this.#live?.memberId === memberId) this.#live = null;
    this.#writing.delete(memberId);
    if (this.#saved.keeping !== memberId || cli !== 'claude-code') return {};
    if (this.#blockFor(projectFolder, memberId)) return {};
    const folder = this.folderOf(memberId);
    mkdirSync(folder, { recursive: true });
    this.#live = { memberId, sessionId };
    this.#writing.set(memberId, sessionId);
    return {
      CLAUDE_CODE_ENABLE_TELEMETRY: '1',
      OTEL_LOG_RAW_API_BODIES: `file:${folder}`,
      // Nothing goes out: LUDYN names no place to send telemetry to (condition 1 a).
      OTEL_LOGS_EXPORTER: 'none',
      OTEL_METRICS_EXPORTER: 'none',
      OTEL_TRACES_EXPORTER: 'none',
    };
  }

  /** Starts (from the member's next start) or stops keeping a copy. Stopping deletes the member's copies. */
  keep(memberId: string, on: boolean, projectFolder: string | undefined): void {
    if (!on) {
      if (this.#saved.keeping === memberId) this.#saved.keeping = null;
      if (this.#live?.memberId === memberId) this.#live = null;
      this.#save();
      this.#deleteFolder(memberId);
      this.onMemberChanged(memberId);
      return;
    }
    const cli = this.#options.cliOf(memberId);
    if (cli !== 'claude-code') throw unprocessable('cli_offers_none', 'This CLI does not offer its full content.');
    const block = this.#blockFor(projectFolder, memberId);
    if (block) throw unprocessable(`copy_${block.code}`, 'A copy cannot be kept for this member now.', { where: block.where });
    const other = this.#saved.keeping;
    if (other !== null && other !== memberId && this.#options.cliOf(other) !== undefined) {
      throw unprocessable('copy_kept_for_other', 'A copy is kept for another member; one at a time.', { name: this.#options.nameOf(other) ?? '' });
    }
    this.#saved.keeping = memberId;
    delete this.#saved.stopped[memberId];
    this.#save();
    this.onMemberChanged(memberId);
  }

  /** The member is gone: their copies with them. */
  forget(memberId: string): void {
    if (!/^[\w-]+$/.test(memberId)) return;
    const was = this.#saved.keeping === memberId || memberId in this.#saved.stopped;
    if (this.#saved.keeping === memberId) this.#saved.keeping = null;
    delete this.#saved.stopped[memberId];
    if (this.#live?.memberId === memberId) this.#live = null;
    if (was) this.#save();
    this.#deleteFolder(memberId);
  }

  /** Deletes the member's copies and goes on keeping (or not) as before. */
  deleteAll(memberId: string): void {
    const folder = this.folderOf(memberId);
    let names: string[] = [];
    try {
      names = readdirSync(folder);
    } catch {
      return;
    }
    for (const name of names) this.#remove(path.join(folder, name));
  }

  #deleteFolder(memberId: string): void {
    const folder = this.folderOf(memberId);
    try {
      rmSync(folder, { recursive: true, force: true });
    } catch {
      // A file still open in the CLI: the next sweep deletes what is left.
    }
    for (const key of [...this.#searched.keys()]) {
      if (!key.startsWith(folder + path.sep)) continue;
      this.#searched.delete(key);
      this.#searchedChanged = true;
    }
    this.#keepSearched();
  }

  #remove(file: string): void {
    try {
      rmSync(file, { force: true });
    } catch {
      // Open in the CLI just now: the next sweep tries again.
    }
    if (this.#searched.delete(file)) this.#searchedChanged = true;
    this.#summaries.delete(file);
    this.#usages.delete(file);
  }

  /** Searches the member's new files for credentials; one found stops keeping and deletes that file. */
  #searchNew(memberId: string): void {
    const folder = this.folderOf(memberId);
    let names: string[];
    try {
      names = readdirSync(folder);
    } catch {
      return;
    }
    for (const name of names) {
      if (!name.endsWith(REQUEST_END) && !name.endsWith(RESPONSE_END)) continue;
      const file = path.join(folder, name);
      let stamp: string;
      try {
        const info = statSync(file);
        stamp = `${info.size}:${info.mtimeMs}`;
      } catch {
        continue;
      }
      if (this.#searched.get(file) === stamp) continue;
      let text: string;
      try {
        text = readFileSync(file, 'utf8');
      } catch {
        continue;
      }
      const found = credentialIn(text);
      if (found) {
        this.#remove(file);
        this.#saved.stopped[memberId] = { code: 'credential_found', kind: found.kind, field: found.field, at: new Date(this.#now()).toISOString() };
        if (this.#saved.keeping === memberId) this.#saved.keeping = null;
        if (this.#live?.memberId === memberId) this.#live = null;
        this.#save();
        this.#keepSearched();
        this.onMemberChanged(memberId);
        return;
      }
      // Half written (it does not parse yet): searched again next time, whole.
      try {
        JSON.parse(text);
        this.#searched.set(file, stamp);
        this.#searchedChanged = true;
      } catch {
        // Left for the next sweep.
      }
    }
    this.#keepSearched();
  }

  /** The member's requests, oldest first, each with its response when one is known. Only files already searched. */
  #requests(memberId: string): RequestFile[] {
    const folder = this.folderOf(memberId);
    let names: string[];
    try {
      names = readdirSync(folder);
    } catch {
      return [];
    }
    const info = (name: string) => {
      try {
        const stat = statSync(path.join(folder, name));
        return { at: stat.mtimeMs, bytes: stat.size };
      } catch {
        return null;
      }
    };
    const responses = new Set(names.filter((name) => name.endsWith(RESPONSE_END)));
    // index.jsonl (v2.1.274 and later) says which response answers which request and when (only when it is there;
    // otherwise the order of the files).
    const paired = new Map<string, string>();
    const times = new Map<string, number>();
    try {
      for (const line of readFileSync(path.join(folder, INDEX_FILE), 'utf8').split('\n')) {
        if (!line.trim().startsWith('{')) continue;
        try {
          const entry = JSON.parse(line) as Record<string, unknown>;
          const request = typeof entry['request_file'] === 'string' ? path.basename(entry['request_file']) : null;
          const response = typeof entry['response_file'] === 'string' ? path.basename(entry['response_file']) : null;
          if (request && response && responses.has(response)) paired.set(request, response);
          const at = typeof entry['timestamp'] === 'string' ? Date.parse(entry['timestamp']) : typeof entry['timestamp'] === 'number' ? entry['timestamp'] : NaN;
          if (request && Number.isFinite(at)) times.set(request, at);
        } catch {
          // A line being written.
        }
      }
    } catch {
      // No index: an older Claude Code.
    }
    const list: RequestFile[] = [];
    for (const name of names) {
      if (!name.endsWith(REQUEST_END)) continue;
      const file = path.join(folder, name);
      const stat = info(name);
      if (!stat || !this.#searched.has(file)) continue;
      list.push({ id: name.slice(0, -REQUEST_END.length), file, response: paired.get(name) ?? null, at: times.get(name) ?? stat.at, bytes: stat.bytes });
    }
    list.sort((a, b) => a.at - b.at || a.id.localeCompare(b.id));
    // Without the index: a request's response is the first one written after it and before the next request.
    const taken = new Set(paired.values());
    const loose = [...responses].filter((name) => !taken.has(name) && this.#searched.has(path.join(folder, name))).map((name) => ({ name, at: info(name)?.at ?? 0 })).sort((a, b) => a.at - b.at);
    for (let index = 0; index < list.length; index++) {
      const request = list[index]!;
      if (request.response) continue;
      const until = list[index + 1]?.at ?? Infinity;
      const match = loose.find((response) => !taken.has(response.name) && response.at >= request.at && response.at < until);
      if (match) {
        request.response = match.name;
        taken.add(match.name);
      }
    }
    for (const request of list) if (request.response) request.bytes += info(request.response)?.bytes ?? 0;
    return list;
  }

  #summary(request: RequestFile): SentRequest | null {
    let stamp: string;
    try {
      const stat = statSync(request.file);
      stamp = `${stat.size}:${stat.mtimeMs}`;
    } catch {
      return null;
    }
    let summary = this.#summaries.get(request.file);
    if (summary?.stamp !== stamp) {
      const parsed = readJson(request.file) as Record<string, unknown> | undefined;
      if (!parsed || typeof parsed !== 'object') return null;
      summary = {
        stamp,
        model: typeof parsed['model'] === 'string' ? parsed['model'] : '',
        messages: Array.isArray(parsed['messages']) ? parsed['messages'].length : 0,
        tools: Array.isArray(parsed['tools']) ? parsed['tools'].length : 0,
      };
      this.#summaries.set(request.file, summary);
    }
    return { id: request.id, at: new Date(request.at).toISOString(), model: summary.model, messages: summary.messages, tools: summary.tools, inputTokens: inputTotal(this.#usage(request)) };
  }

  #usage(request: RequestFile): SentRequestDetail['usage'] {
    if (!request.response) return null;
    const file = path.join(path.dirname(request.file), request.response);
    let stamp: string;
    try {
      const stat = statSync(file);
      stamp = `${stat.size}:${stat.mtimeMs}`;
    } catch {
      return null;
    }
    const cached = this.#usages.get(file);
    if (cached?.stamp === stamp) return cached.usage;
    const usage = usageOf(readJson(file));
    this.#usages.set(file, { stamp, usage });
    return usage;
  }

  /** Sweeps every member's folder: credentials first, then copies nobody keeps, then the limits. */
  sweep(): void {
    let members: string[];
    try {
      members = readdirSync(this.#root, { withFileTypes: true }).filter((entry) => entry.isDirectory()).map((entry) => entry.name);
    } catch {
      return;
    }
    const now = this.#now();
    const limits = this.#limits();
    const all: Array<RequestFile & { memberId: string }> = [];
    let total = 0;
    for (const memberId of members) {
      if (!/^[\w-]+$/.test(memberId)) continue;
      // A member nobody keeps a copy of any more (stopped, or the CLI still writing after it): deleted.
      if (this.#saved.keeping !== memberId || this.#options.cliOf(memberId) === undefined) {
        this.#deleteFolder(memberId);
        continue;
      }
      this.#searchNew(memberId);
      if (this.#saved.keeping !== memberId) {
        this.#deleteFolder(memberId);
        continue;
      }
      const requests = this.#requests(memberId);
      // Newest `requests`, none older than `days`.
      const keep = requests.slice(-limits.requests).filter((request) => now - request.at <= limits.days * DAY_MS);
      const kept = new Set(keep.map((request) => request.id));
      for (const request of requests) {
        if (kept.has(request.id)) continue;
        this.#remove(request.file);
        if (request.response) this.#remove(path.join(path.dirname(request.file), request.response));
      }
      for (const request of keep) all.push({ ...request, memberId });
      total += folderBytes(this.folderOf(memberId));
    }
    // All members together: the oldest go until it fits.
    all.sort((a, b) => a.at - b.at);
    for (const request of all) {
      if (total <= limits.totalBytes) break;
      this.#remove(request.file);
      if (request.response) this.#remove(path.join(path.dirname(request.file), request.response));
      total -= request.bytes;
    }
    this.#keepSearched();
  }

  state(memberId: string, projectFolder: string | undefined): SentCopiesState {
    const cli = this.#options.cliOf(memberId) ?? 'claude-code';
    if (this.#saved.keeping === memberId) this.#searchNew(memberId);
    const blocked = cli !== 'claude-code' ? { code: 'cli_offers_none' as const, where: null } : this.#blockFor(projectFolder, memberId);
    const other = this.#saved.keeping !== null && this.#saved.keeping !== memberId && this.#options.cliOf(this.#saved.keeping) !== undefined ? { memberId: this.#saved.keeping, name: this.#options.nameOf(this.#saved.keeping) ?? '' } : null;
    const requests = this.#saved.keeping === memberId ? this.#requests(memberId) : [];
    return {
      cli,
      keeping: this.keepingOf(memberId),
      blocked,
      stopped: this.#saved.stopped[memberId] ?? null,
      stillWriting: this.#stillWriting(memberId),
      other,
      requests: requests.map((request) => this.#summary(request)).filter((request): request is SentRequest => request !== null),
      bytes: this.#saved.keeping === memberId ? folderBytes(this.folderOf(memberId)) : 0,
      limits: this.#limits(),
    };
  }

  #find(memberId: string, requestId: string): RequestFile {
    if (!/^[\w.-]+$/.test(requestId)) throw notFound('copy_not_found', 'No such request was kept.');
    if (this.#saved.keeping === memberId) this.#searchNew(memberId);
    const found = this.#saved.keeping === memberId ? this.#requests(memberId).find((request) => request.id === requestId) : undefined;
    if (!found) throw notFound('copy_not_found', 'No such request was kept.');
    return found;
  }

  #detailOf(request: RequestFile): SentRequestDetail | null {
    const parsed = readJson(request.file) as Record<string, unknown> | undefined;
    const summary = this.#summary(request);
    if (!parsed || typeof parsed !== 'object' || !summary) return null;
    return { request: summary, ...contentOf(parsed), usage: this.#usage(request) };
  }

  detail(memberId: string, requestId: string): SentRequestDetail {
    const detail = this.#detailOf(this.#find(memberId, requestId));
    if (!detail) throw notFound('copy_not_found', 'No such request was kept.');
    return detail;
  }

  /**
   * Every place a word is in the member's copies, oldest request first. One file at a time, read without blocking and
   * with a turn for core's other requests after each; past SEARCH_MOST_MS it stops as at MOST_HITS.
   */
  async search(memberId: string, words: string): Promise<{ hits: SentCopyHit[]; more: boolean }> {
    const wanted = words.trim().toLowerCase();
    if (wanted === '' || this.#saved.keeping !== memberId) return { hits: [], more: false };
    this.#searchNew(memberId);
    const hits: SentCopyHit[] = [];
    const end = Date.now() + SEARCH_MOST_MS;
    for (const request of this.#requests(memberId)) {
      await new Promise((resolve) => setImmediate(resolve));
      if (this.#saved.keeping !== memberId) return { hits: [], more: false };
      if (Date.now() > end) return { hits, more: true };
      let parsed: unknown;
      try {
        parsed = JSON.parse(await readFile(request.file, 'utf8'));
      } catch {
        continue;
      }
      if (!parsed || typeof parsed !== 'object') continue;
      const detail = contentOf(parsed as Record<string, unknown>);
      const places: Array<[SentCopyHit['tab'], string[]]> = [
        ['instructions', detail.instructions.map((block) => block.text)],
        ['tools', detail.tools.map((tool) => tool.text)],
        ['messages', detail.messages.map((message) => message.blocks.map((block) => block.text).join('\n'))],
      ];
      for (const [tab, texts] of places) {
        for (let index = 0; index < texts.length; index++) {
          if (!texts[index]!.toLowerCase().includes(wanted)) continue;
          if (hits.length === MOST_HITS) return { hits, more: true };
          hits.push({ requestId: request.id, tab, index });
        }
      }
    }
    return { hits, more: false };
  }
}

/** A request's instructions, tools and messages, as the window shows them. */
function contentOf(parsed: Record<string, unknown>): Pick<SentRequestDetail, 'instructions' | 'tools' | 'messages'> {
  return {
    instructions: blocksOf(parsed['system']),
    tools: (Array.isArray(parsed['tools']) ? parsed['tools'] : []).map((tool) => ({ name: typeof (tool as Record<string, unknown>)?.['name'] === 'string' ? ((tool as Record<string, unknown>)['name'] as string) : '', text: JSON.stringify(tool, null, 2) })),
    messages: (Array.isArray(parsed['messages']) ? parsed['messages'] : []).map((message) => {
      const record = (message ?? {}) as Record<string, unknown>;
      return { role: typeof record['role'] === 'string' ? record['role'] : '', blocks: blocksOf(record['content']) };
    }),
  };
}

function folderBytes(folder: string): number {
  let total = 0;
  try {
    for (const name of readdirSync(folder)) {
      try {
        total += statSync(path.join(folder, name)).size;
      } catch {
        // Gone meanwhile.
      }
    }
  } catch {
    // No folder.
  }
  return total;
}
