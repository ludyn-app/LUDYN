import { existsSync, readdirSync, readFileSync, realpathSync, statSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { ExtraOrigin, FoundSkill } from '../../shared/cli-extras.ts';
import { readToml, type TomlTable } from './toml.ts';

// What the user has set up in their own Claude Code and Codex. This is the only place that looks there, and only when the
// user asks for it: nothing here runs by itself, and nothing here writes. Where each thing is:
// - Claude Code: ~/.claude.json, "mcpServers" for every project and projects.<folder>.mcpServers for one; .mcp.json in the
//   project (https://code.claude.com/docs/en/mcp, https://code.claude.com/docs/en/mcp-quickstart). Skills in
//   ~/.claude/skills/<name>/SKILL.md (https://code.claude.com/docs/en/skills). With CLAUDE_CONFIG_DIR, in that folder.
// - Codex: [mcp_servers.<name>] in ~/.codex/config.toml (CODEX_HOME) and in the project's .codex/config.toml
//   (https://learn.chatgpt.com/docs/extend/mcp, https://learn.chatgpt.com/docs/config-file/config-advanced). Skills in
//   ~/.agents/skills, and still in ~/.codex/skills (https://learn.chatgpt.com/docs/build-skills).

export type Entry = Record<string, unknown>;
export interface SourceServer {
  origin: ExtraOrigin;
  file: string;
  name: string;
  cli: 'claude-code' | 'codex';
  entry: Entry;
}
export interface Looked<T> {
  found: T[];
  /** Files that are there and could not be read. */
  unread: string[];
}

const isObject = (value: unknown): value is Entry => typeof value === 'object' && value !== null && !Array.isArray(value);

export function userFolders(env: NodeJS.ProcessEnv) {
  const home = env['USERPROFILE'] ?? os.homedir();
  const claude = env['CLAUDE_CONFIG_DIR'] || path.join(home, '.claude');
  return { home, claude, claudeFile: env['CLAUDE_CONFIG_DIR'] ? path.join(claude, '.claude.json') : path.join(home, '.claude.json'), codex: env['CODEX_HOME'] || path.join(home, '.codex') };
}

export function lookForServers(env: NodeJS.ProcessEnv, projectFolder: string | undefined): Looked<SourceServer> {
  const { claudeFile, codex } = userFolders(env);
  const found: SourceServer[] = [];
  const unread: string[] = [];
  const read = (file: string, take: (text: string) => void) => {
    if (!existsSync(file)) return;
    try {
      take(readFileSync(file, 'utf8').replace(/^\uFEFF/, ''));
    } catch {
      // Which file, not what is in it.
      unread.push(file);
    }
  };
  const add = (cli: SourceServer['cli'], origin: ExtraOrigin, file: string, servers: unknown) => {
    if (isObject(servers)) for (const [name, entry] of Object.entries(servers)) if (isObject(entry)) found.push({ origin, file, name, cli, entry });
  };
  read(claudeFile, (text) => {
    const all = JSON.parse(text) as Entry;
    add('claude-code', 'claude-user', claudeFile, all['mcpServers']);
    if (projectFolder && isObject(all['projects'])) {
      const same = (one: string) => path.resolve(one).toLowerCase() === path.resolve(projectFolder).toLowerCase();
      for (const [folder, its] of Object.entries(all['projects'])) if (same(folder) && isObject(its)) add('claude-code', 'claude-local', claudeFile, its['mcpServers']);
    }
  });
  if (projectFolder) read(path.join(projectFolder, '.mcp.json'), (text) => add('claude-code', 'claude-project', path.join(projectFolder, '.mcp.json'), (JSON.parse(text) as Entry)['mcpServers']));
  const plain = (value: unknown): unknown => (Array.isArray(value) ? value.map(plain) : isObject(value) ? Object.fromEntries(Object.entries(value).map(([key, inner]) => [key, plain(inner)])) : value);
  const toml = (origin: ExtraOrigin, file: string) => read(file, (text) => add('codex', origin, file, plain((readToml(text) as TomlTable)['mcp_servers'])));
  toml('codex-user', path.join(codex, 'config.toml'));
  if (projectFolder) toml('codex-project', path.join(projectFolder, '.codex', 'config.toml'));
  return { found, unread };
}

/** name and description of a SKILL.md's front matter; a value may go on over the lines below it. */
export function skillHead(text: string): { name: string; description: string } {
  const head = /^\uFEFF?---\r?\n([\s\S]*?)\r?\n---/.exec(text)?.[1] ?? '';
  const value = (key: string) => {
    const lines = head.split(/\r?\n/);
    const at = lines.findIndex((line) => line.startsWith(`${key}:`));
    if (at < 0) return '';
    const first = lines[at]!.slice(key.length + 1).trim();
    const more: string[] = [];
    for (const line of lines.slice(at + 1)) {
      if (!/^\s+\S/.test(line)) break;
      more.push(line.trim());
    }
    const all = (/^[>|][+-]?$/.test(first) ? more : [first, ...more]).join(' ').trim();
    return (/^(["'])([\s\S]*)\1$/.exec(all)?.[2] ?? all).slice(0, 1_000);
  };
  return { name: value('name'), description: value('description') };
}

export interface SourceSkill extends Omit<FoundSkill, 'has'> {
  /** Its real folder. */
  path: string;
}
export function lookForSkills(env: NodeJS.ProcessEnv): Looked<SourceSkill> {
  const { home, claude, codex } = userFolders(env);
  const found: SourceSkill[] = [];
  const unread: string[] = [];
  for (const [origin, folder] of [['claude-user', path.join(claude, 'skills')], ['agents-user', path.join(home, '.agents', 'skills')], ['codex-user', path.join(codex, 'skills')]] as const) {
    let names: string[] = [];
    try {
      names = existsSync(folder) ? readdirSync(folder).sort() : [];
    } catch {
      unread.push(folder);
    }
    for (const name of names) {
      const file = path.join(folder, name, 'SKILL.md');
      // Codex keeps its own under a name with a dot.
      if (name.startsWith('.') || !existsSync(file)) continue;
      try {
        if (statSync(file).size > 1_000_000) throw new Error('too large');
        const head = skillHead(readFileSync(file, 'utf8'));
        found.push({ id: `${origin}/${name}`, folder: name, name: head.name || name, description: head.description, origin, file, path: realpathSync(path.join(folder, name)) });
      } catch {
        unread.push(file);
      }
    }
  }
  return { found, unread };
}
