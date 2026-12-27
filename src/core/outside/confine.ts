import path from 'node:path';

// How Claude Code is told to keep the member outside every project in her own folder. Sources (official documentation
// only): https://code.claude.com/docs/en/cli-reference (--restricted, --tools, --strict-mcp-config) and
// https://code.claude.com/docs/en/permissions (the two block… keys, Read and Edit rules). Whether the real CLI holds to
// it has to be seen with the real one; until then, nothing here is evidence that it does.

export interface Confinement {
  /** Her own folder. */
  folder: string;
  /** Every project's folder. */
  projectFolders: readonly string[];
}

/** The only built-in tools she has: files in her own folder. No shell of any kind, nothing that goes to the web. */
export const CONFINED_TOOLS = ['Read', 'Glob', 'Grep', 'Write', 'Edit'] as const;

/** A folder as Claude Code's rules write an absolute one: C:\a\b is //c/a/b. */
export function rulePath(folder: string): string {
  const unix = folder.split(path.win32.sep).join('/').replace(/\/+$/, '');
  const drive = /^([a-z]):(.*)$/i.exec(unix);
  return drive ? `//${drive[1]!.toLowerCase()}${drive[2]}` : `/${unix}`;
}

export const confinedArgs = (): string[] => ['--restricted', '--tools', CONFINED_TOOLS.join(',')];

export function confinedPermissions({ folder, projectFolders }: Confinement): Record<string, unknown> {
  const own = rulePath(folder);
  return {
    blockReadsOutsideWorkingDirectories: true,
    blockWritesOutsideWorkingDirectories: true,
    additionalDirectories: [],
    deny: [
      ...projectFolders.flatMap((one) => [`Read(${rulePath(one)}/**)`, `Edit(${rulePath(one)}/**)`]),
      // Settings she could write for her own next start.
      `Edit(${own}/.claude/**)`,
      `Edit(${own}/.mcp.json)`,
    ],
  };
}
