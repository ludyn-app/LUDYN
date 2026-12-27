import path from 'node:path';
import type { DatabaseSync } from 'node:sqlite';
import { newId } from '../ids.ts';
import { SECRET_NAMES } from '../version-control/commit-message.ts';
import { COMMAND_TOOLS, FILE_TOOLS, realPath, splitCommands, suspiciousPath } from './heavy.ts';

// The always-allow list (its six conditions and the note on the implementation). Off unless the user turned it on
// (setting worksheet.alwaysAllow, false by default). A rule is one member + one kind + one scope:
//   edit-folder: files in one folder of the project (real paths), never the files of condition 3;
//   command:     one command, word for word, in one working folder (real path).
// Rules are bound to the project's real path: a moved or renamed project leaves them inactive (condition 5). Heavy
// items are judged before any rule (condition 6) by the caller. LUDYN only ever answers "allow" from here; never "deny".

export interface AllowRule {
  id: string;
  memberId: string;
  projectId: string;
  kind: 'edit-folder' | 'command';
  folder: string | null;
  command: string | null;
  cwd: string | null;
  projectPath: string;
  createdAt: string;
  lastUsedAt: string | null;
  /** The project is no longer at the path the rule was made for: the rule does nothing (condition 5). */
  inactive: boolean;
}

export interface AllowUse {
  id: string;
  ruleId: string;
  ruleText: string;
  memberId: string;
  projectId: string;
  itemId: string;
  summary: string;
  at: string;
}

/** A rule the user may add from a slip, worked out from the request itself (nothing wider). */
export type RuleProposal = { kind: 'edit-folder'; folder: string; file: string } | { kind: 'command'; command: string; cwd: string };

interface RuleRow {
  id: string;
  member_id: string;
  project_id: string;
  kind: 'edit-folder' | 'command';
  folder_real: string | null;
  command: string | null;
  cwd_real: string | null;
  project_real: string;
  created_at: string;
  last_used_at: string | null;
}

/** Folders and files of the CLIs and LUDYN, at any level of the project (condition 3). */
const RULE_FOLDERS = new Set(['.git', '.claude', '.codex', '.gemini', '.agents', '.ludyn']);
const RULE_FILES = new Set(['claude.md', 'agents.md', 'gemini.md', '.mcp.json']);
/** Files that decide what an allowed command runs, at any level. */
const DECIDING_ANYWHERE = new Set([
  'package.json', 'package-lock.json', 'npm-shrinkwrap.json', 'pnpm-lock.yaml', 'pnpm-workspace.yaml', 'yarn.lock', '.yarnrc', '.yarnrc.yml', '.npmrc',
  'bun.lockb', 'bunfig.toml', 'deno.json', 'deno.jsonc',
]);
/** The same, at the project's top only. */
const DECIDING_AT_TOP = new Set([
  'makefile', 'justfile', 'taskfile.yml', 'rakefile', 'build.gradle', 'build.gradle.kts', 'settings.gradle', 'pom.xml', 'cargo.toml', 'go.mod',
  'pyproject.toml', 'setup.py', 'setup.cfg', 'tox.ini', 'noxfile.py', 'pipfile',
]);

const same = (a: string, b: string) => a.toLowerCase() === b.toLowerCase();
const inside = (folder: string, target: string) => {
  const relative = path.relative(folder.toLowerCase(), target.toLowerCase());
  return relative === '' || (!relative.startsWith('..') && !path.isAbsolute(relative));
};

/**
 * A file LUDYN never allows on its own, even inside an allowed folder (condition 3). `commandFiles`: the project files
 * that this member's command rules run directly (a rule "node tools/build.mjs" protects tools/build.mjs).
 */
export function neverAutoAllowed(projectReal: string, fileReal: string, commandFiles: readonly string[] = []): boolean {
  // Written so that Windows may read it as another file (note on path aliases): never on its own.
  if (suspiciousPath(fileReal) || !inside(projectReal, fileReal)) return true;
  const parts = path.relative(projectReal, fileReal).split(/[\\/]/).filter(Boolean);
  const name = (parts.at(-1) ?? '').toLowerCase();
  const slashed = parts.join('/');
  if (parts.slice(0, -1).some((part) => RULE_FOLDERS.has(part.toLowerCase())) || RULE_FOLDERS.has(name) || RULE_FILES.has(name)) return true;
  if (name.startsWith('.env') || SECRET_NAMES.some((pattern) => pattern.test(slashed))) return true;
  if (DECIDING_ANYWHERE.has(name) || /^tsconfig.*\.json$/.test(name) || /\.(ps1|cmd|bat|sh)$/.test(name)) return true;
  if (parts.length === 1 && (DECIDING_AT_TOP.has(name) || /^requirements.*\.txt$/.test(name) || /\.config\.(js|ts|mjs|cjs)$/.test(name))) return true;
  return commandFiles.some((file) => same(file, fileReal));
}

/** The project files a command line names directly, as real paths (the words that are files of the project). */
export function filesNamedBy(command: string, cwdReal: string, projectReal: string): string[] {
  const lines = splitCommands(command) ?? [];
  const files: string[] = [];
  for (const words of lines) {
    for (const word of words.slice(1)) {
      if (word.startsWith('-') || !/[\\/.]/.test(word)) continue;
      const file = realPath(path.resolve(cwdReal, word));
      if (inside(projectReal, file) && !same(file, projectReal)) files.push(file);
    }
  }
  return files;
}

const fieldsOf = (input: unknown) => (input !== null && typeof input === 'object' ? (input as Record<string, unknown>) : {});

export class AllowList {
  #db: DatabaseSync;
  #now: () => string;

  constructor(db: DatabaseSync, now: () => string = () => new Date().toISOString()) {
    this.#db = db;
    this.#now = now;
  }

  #present(row: RuleRow, projectFolder: string | undefined): AllowRule {
    return {
      id: row.id,
      memberId: row.member_id,
      projectId: row.project_id,
      kind: row.kind,
      folder: row.folder_real,
      command: row.command,
      cwd: row.cwd_real,
      projectPath: row.project_real,
      createdAt: row.created_at,
      lastUsedAt: row.last_used_at,
      inactive: projectFolder === undefined || !same(realPath(projectFolder), row.project_real),
    };
  }

  #rows(memberId: string): RuleRow[] {
    return this.#db.prepare('SELECT * FROM allow_rules WHERE member_id = ? ORDER BY created_at, rowid').all(memberId) as unknown as RuleRow[];
  }

  /** The files this member's command rules run directly, inside the project (condition 3, last part). */
  #commandFiles(memberId: string, projectReal: string): string[] {
    return this.#rows(memberId)
      .filter((row) => row.kind === 'command' && row.command && row.cwd_real)
      .flatMap((row) => filesNamedBy(row.command!, row.cwd_real!, projectReal));
  }

  list(memberId: string, projectFolder: string | undefined): AllowRule[] {
    return this.#rows(memberId).map((row) => this.#present(row, projectFolder));
  }

  /**
   * The rule a slip may offer ("allow this kind"), or null when none may be made: not a file or command tool, a file
   * LUDYN never allows on its own, a command whose working folder is not known or not in the project.
   */
  proposal(memberId: string, tool: string, input: unknown, cwd: string | null, projectFolder: string): RuleProposal | null {
    const fields = fieldsOf(input);
    const projectReal = realPath(projectFolder);
    if (cwd && suspiciousPath(cwd)) return null;
    if (FILE_TOOLS.has(tool)) {
      const file = fields['file_path'] ?? fields['notebook_path'];
      if (typeof file !== 'string' || file === '' || suspiciousPath(file)) return null;
      const fileReal = realPath(path.resolve(cwd || projectFolder, file));
      if (neverAutoAllowed(projectReal, fileReal, this.#commandFiles(memberId, projectReal))) return null;
      return { kind: 'edit-folder', folder: path.dirname(fileReal), file: fileReal };
    }
    if (COMMAND_TOOLS.has(tool)) {
      const command = fields['command'];
      if (typeof command !== 'string' || command.trim() === '' || !cwd) return null;
      const cwdReal = realPath(cwd);
      if (!inside(projectReal, cwdReal)) return null;
      return { kind: 'command', command, cwd: cwdReal };
    }
    return null;
  }

  /** Adds a rule the user confirmed. An edit-folder rule may be widened to a folder above, inside the project. */
  add(memberId: string, projectId: string, projectFolder: string, proposal: RuleProposal, folder?: string): AllowRule {
    const projectReal = realPath(projectFolder);
    const id = newId('alw');
    const now = this.#now();
    if (proposal.kind === 'edit-folder') {
      const chosen = realPath(folder ?? proposal.folder);
      if (!inside(projectReal, chosen) || !inside(chosen, proposal.file)) throw new Error('The folder must be in the project and hold the file.');
      this.#db
        .prepare('INSERT INTO allow_rules (id, member_id, project_id, kind, folder_real, project_real, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)')
        .run(id, memberId, projectId, 'edit-folder', chosen, projectReal, now);
    } else {
      this.#db
        .prepare('INSERT INTO allow_rules (id, member_id, project_id, kind, command, cwd_real, project_real, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)')
        .run(id, memberId, projectId, 'command', proposal.command, proposal.cwd, projectReal, now);
    }
    return this.list(memberId, projectFolder).find((rule) => rule.id === id)!;
  }

  remove(ruleId: string): void {
    this.#db.prepare('DELETE FROM allow_rules WHERE id = ?').run(ruleId);
  }

  /** Whether this member has both kinds: then each new rule repeats the warning, and the list shows it. */
  hasBothKinds(memberId: string): boolean {
    const kinds = new Set(this.#rows(memberId).map((row) => row.kind));
    return kinds.has('edit-folder') && kinds.has('command');
  }

  paused(memberId: string): boolean {
    return this.#db.prepare('SELECT 1 FROM allow_pauses WHERE member_id = ?').get(memberId) !== undefined;
  }

  setPaused(memberId: string, paused: boolean): void {
    if (paused) this.#db.prepare('INSERT INTO allow_pauses (member_id, since) VALUES (?, ?) ON CONFLICT DO NOTHING').run(memberId, this.#now());
    else this.#db.prepare('DELETE FROM allow_pauses WHERE member_id = ?').run(memberId);
  }

  /**
   * The rule that allows this request, or null. The caller has already made sure that the list is on, that the request
   * is a permission from a hook of this member's own session, that it is not heavy, and that nothing is paused.
   */
  match(memberId: string, tool: string, input: unknown, cwd: string | null, projectFolder: string): AllowRule | null {
    const projectReal = realPath(projectFolder);
    const fields = fieldsOf(input);
    const rows = this.#rows(memberId).filter((row) => same(row.project_real, projectReal));
    if (cwd && suspiciousPath(cwd)) return null;
    if (FILE_TOOLS.has(tool)) {
      const file = fields['file_path'] ?? fields['notebook_path'];
      if (typeof file !== 'string' || file === '' || suspiciousPath(file)) return null;
      const fileReal = realPath(path.resolve(cwd || projectFolder, file));
      if (neverAutoAllowed(projectReal, fileReal, this.#commandFiles(memberId, projectReal))) return null;
      const row = rows.find((one) => one.kind === 'edit-folder' && one.folder_real && inside(one.folder_real, fileReal));
      return row ? this.#present(row, projectFolder) : null;
    }
    if (COMMAND_TOOLS.has(tool)) {
      const command = fields['command'];
      if (typeof command !== 'string' || !cwd) return null;
      const cwdReal = realPath(cwd);
      // Word for word (condition 1), in the same real working folder (condition 2).
      const row = rows.find((one) => one.kind === 'command' && one.command === command && one.cwd_real !== null && same(one.cwd_real, cwdReal));
      return row ? this.#present(row, projectFolder) : null;
    }
    return null;
  }

  /** Records an automatic allow; kept for good, even after the rule is removed. */
  used(rule: AllowRule, itemId: string, summary: string): void {
    const now = this.#now();
    this.#db.prepare('UPDATE allow_rules SET last_used_at = ? WHERE id = ?').run(now, rule.id);
    const text = rule.kind === 'edit-folder' ? `edit-folder ${rule.folder}` : `command ${rule.command} @ ${rule.cwd}`;
    this.#db.prepare('INSERT INTO allow_uses (id, rule_id, rule_text, member_id, project_id, item_id, summary, at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)').run(newId('use'), rule.id, text, rule.memberId, rule.projectId, itemId, summary, now);
  }

  usesSince(memberId: string, since: string): AllowUse[] {
    const rows = this.#db.prepare('SELECT * FROM allow_uses WHERE member_id = ? AND at >= ? ORDER BY at').all(memberId, since) as Array<Record<string, string>>;
    return rows.map((row) => ({ id: row['id']!, ruleId: row['rule_id']!, ruleText: row['rule_text']!, memberId: row['member_id']!, projectId: row['project_id']!, itemId: row['item_id']!, summary: row['summary']!, at: row['at']! }));
  }
}
