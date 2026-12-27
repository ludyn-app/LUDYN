import { createHash } from 'node:crypto';
import { existsSync, readFileSync, statSync } from 'node:fs';
import path from 'node:path';
import { unprocessable } from '../errors.ts';
import { runGit } from '../people/git.ts';

// Sources (出處): the evidence a lesson or a wiki block carries. Shared by the Shelf's lessons
// and the wiki, so both check them the same way.

export const SOURCE_KINDS = ['file', 'commit', 'doc', 'consensus', 'user_said', 'test', 'roundtable'] as const;
export type SourceKind = (typeof SOURCE_KINDS)[number];

export interface Source {
  kind: SourceKind;
  ref: string;
  range?: { from: number; to: number };
  commit?: string;
  snippetHash?: string;
}

/** ok: what was quoted is still there; changed: the quoted lines differ; missing: a file is gone. */
export type SourcesState = 'ok' | 'changed' | 'missing';

export const snippetSha = (text: string) => createHash('sha256').update(text).digest('hex').slice(0, 16);

/** Parses "Assets/Save.cs#L40-L72@a1b2c3" into its parts. */
export function parseFileRef(ref: string): { file: string; range?: { from: number; to: number }; commit?: string } {
  const match = /^(.*?)(?:#L(\d+)(?:-L?(\d+))?)?(?:@([0-9a-fA-F]{4,64}))?$/.exec(ref.trim());
  const file = (match?.[1] ?? ref).replace(/\\/g, '/');
  const from = match?.[2] ? Number(match[2]) : undefined;
  const to = match?.[3] ? Number(match[3]) : from;
  return { file, ...(from !== undefined ? { range: { from, to: to! } } : {}), ...(match?.[4] ? { commit: match[4] } : {}) };
}

/** Where a file named as in the project is when LUDYN keeps it (the design doc, art references: places.ts); undefined: it does not. */
export type KeptFile = (file: string) => string | undefined;

export interface SourceContext {
  folder: string | undefined;
  kept?: KeptFile;
  commonGround(): Array<{ entryId: string }>;
  /** Whether "tableId#turnId" names a turn of a round table (roundtable). */
  roundTableTurn?(ref: string): boolean;
}

/**
 * Every source must exist; file ranges get the hash of the quoted lines. `required`: at
 * least one source (lessons always; wiki blocks written by members).
 */
export async function verifySources(context: SourceContext, raw: unknown, required: boolean, what = 'This'): Promise<Source[]> {
  if (raw === undefined || raw === null) raw = [];
  if (!Array.isArray(raw)) throw unprocessable('invalid_source', 'sources is a list.');
  if (required && raw.length === 0) throw unprocessable('source_needed', `${what} needs at least one source: the evidence for it.`);
  const folder = context.folder;
  const sources: Source[] = [];
  for (const item of raw as Array<Record<string, unknown>>) {
    const kind = String(item['kind'] ?? '') as SourceKind;
    if (!SOURCE_KINDS.includes(kind)) throw unprocessable('invalid_source', `A source kind is one of ${SOURCE_KINDS.join(', ')}.`);
    const ref = String(item['ref'] ?? '').trim();
    if (ref === '') throw unprocessable('invalid_source', 'A source needs a ref.');
    if (kind === 'file' || kind === 'doc') {
      const parsed = parseFileRef(ref);
      const file = parsed.file.replace(/^\/+/, '');
      const kept = context.kept?.(file);
      const full = kept ?? (folder ? path.resolve(folder, file) : '');
      if (!folder || (kept === undefined && !full.startsWith(path.resolve(folder))) || !existsSync(full) || !statSync(full).isFile()) {
        throw unprocessable('source_missing', `The file ${file} is not in the project.`);
      }
      const commit = String(item['commit'] ?? parsed.commit ?? '').trim();
      if (commit !== '' && (await runGit(folder, ['cat-file', '-e', `${commit}^{commit}`])).code !== 0) throw unprocessable('source_missing', `The commit ${commit} is not in this repository.`);
      const range = (item['range'] as { from?: number; to?: number } | undefined) ?? parsed.range;
      const source: Source = { kind, ref: file, ...(commit ? { commit } : {}) };
      if (range && range.from !== undefined) {
        const lines = readFileSync(full, 'utf8').split(/\r?\n/);
        const from = Number(range.from);
        const to = Number(range.to ?? range.from);
        if (!(from >= 1 && to >= from && to <= lines.length)) throw unprocessable('source_missing', `Lines ${from}–${to} are not in ${file} (${lines.length} lines).`);
        source.range = { from, to };
        source.snippetHash = snippetSha(lines.slice(from - 1, to).join('\n'));
      }
      sources.push(source);
    } else if (kind === 'commit') {
      if (!folder || (await runGit(folder, ['cat-file', '-e', `${ref}^{commit}`])).code !== 0) throw unprocessable('source_missing', `The commit ${ref} is not in this repository.`);
      sources.push({ kind, ref });
    } else if (kind === 'roundtable') {
      if (context.roundTableTurn && !context.roundTableTurn(ref)) throw unprocessable('source_missing', 'There is no such round-table turn.');
      sources.push({ kind, ref });
    } else if (kind === 'consensus') {
      if (!context.commonGround().some((entry) => entry.entryId === ref)) throw unprocessable('source_missing', 'There is no such common-ground entry.');
      sources.push({ kind, ref });
    } else {
      sources.push({ kind, ref: ref.slice(0, 1000) });
    }
  }
  return sources;
}

/** Whether the quoted lines are still what was quoted (snippet_hash). */
export function sourcesState(folder: string | undefined, sources: Source[], kept?: KeptFile): SourcesState {
  let state: SourcesState = 'ok';
  for (const source of sources) {
    if (source.kind !== 'file' && source.kind !== 'doc') continue;
    const full = kept?.(source.ref) ?? (folder ? path.resolve(folder, source.ref) : '');
    if (!folder || !existsSync(full)) return 'missing';
    if (source.range && source.snippetHash) {
      const lines = readFileSync(full, 'utf8').split(/\r?\n/);
      if (snippetSha(lines.slice(source.range.from - 1, source.range.to).join('\n')) !== source.snippetHash) state = 'changed';
    }
  }
  return state;
}

/** "file: Assets/Save.cs#L40-L72" — how a source is written in lists and briefs. */
export const sourceText = (source: Source) => `${source.kind}: ${source.ref}${source.range ? `#L${source.range.from}-L${source.range.to}` : ''}`;
