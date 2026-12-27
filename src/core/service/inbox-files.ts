import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { open } from 'node:fs/promises';
import path from 'node:path';
import { suspiciousPath } from '../worksheet/heavy.ts';

// What the inbox (inbox.ts) asks about one file: its name, and its ending. Nothing here runs, unpacks or decodes a file.

/** The folder in a project that finished files are put into. */
export const INBOX_FOLDER = 'ludyn-inbox';

// Characters a person cannot see in a name, or that turn the order of the rest around: "model\u202Egpj.exe" reads as
// "modelexe.jpg". Control (C0, C1), soft hyphen, Arabic letter mark, zero-width, line and paragraph separators, the
// direction marks, overrides and isolates, word joiners, variation selectors, the byte-order mark, and tag characters.
const HIDDEN = /[\u0000-\u001f\u007f-\u009f\u00ad\u034f\u061c\u115f\u1160\u17b4\u17b5\u180b-\u180e\u200b-\u200f\u2028-\u202e\u2060-\u206f\u3164\ufe00-\ufe0f\ufeff\uffa0\ufff9-\ufffb\u{e0000}-\u{e0fff}]/gu;

/** The name as it is shown: each such character written out, "‹U+202E›". */
export function shownName(name: string): string {
  return name.replace(HIDDEN, (one) => `‹U+${one.codePointAt(0)!.toString(16).toUpperCase().padStart(4, '0')}›`);
}

/** The name the file gets in the project: one path part, without those characters and what Windows does not take. */
export function partName(part: string, fallback: string): string {
  const cleaned = part.normalize('NFC').replace(HIDDEN, '_').replace(/[<>:"|?*\\/]/g, '_').replace(/^\.+/, '').replace(/[. ]+$/, '');
  if (cleaned === '' || suspiciousPath(cleaned)) return fallback;
  if (cleaned.length <= 120) return cleaned;
  const extension = path.extname(cleaned).slice(0, 20);
  return cleaned.slice(0, 120 - extension.length).replace(/[\ud800-\udbff]$/, '') + extension;
}

/** A file another program is still making, or that its system keeps for itself: never taken, but a change of it counts. */
export function passingFile(name: string): boolean {
  return /^[~.]|^(thumbs\.db|desktop\.ini)$|~$|\.(tmp|temp|part|partial|crdownload|download|opdownload|lock|swp)$/i.test(name);
}

/**
 * Files that a double click, or a game engine once they are in its folder, would run. They are listed but not ticked.
 * The list cannot be complete, so it says "can be run", never that another file is safe.
 */
const RUNS = new Set(
  'exe com scr msi msix appx bat cmd ps1 psm1 vbs vbe js jse mjs cjs ts wsf wsh hta cpl reg lnk url scf jar sh bash py pyw rb pl php app command dll so dylib node cs asmdef asmref unitypackage gd gdextension lua appref-ms application'.split(' '),
);
export const canRun = (name: string): boolean => RUNS.has(path.extname(name).slice(1).toLowerCase());

export type Ending = 'whole' | 'incomplete' | 'unchecked';

/** Whether a file of a known kind reaches its own end (3.2, point 3). By name, so a wrong name reads as incomplete. */
export async function endingOf(file: string, name: string): Promise<Ending> {
  const kind = path.extname(name).toLowerCase();
  if (kind !== '.glb' && kind !== '.png' && kind !== '.zip') return 'unchecked';
  const handle = await open(file, 'r');
  try {
    const { size } = await handle.stat();
    const read = async (at: number, length: number) => {
      const bytes = Buffer.alloc(Math.max(0, Math.min(length, size - at)));
      const { bytesRead } = await handle.read(bytes, 0, bytes.length, at);
      return bytes.subarray(0, bytesRead);
    };
    if (kind === '.glb') {
      // glTF 2.0 binary: "glTF", version, the total length.
      const head = await read(0, 12);
      return head.length === 12 && head.toString('latin1', 0, 4) === 'glTF' && head.readUInt32LE(8) === size ? 'whole' : 'incomplete';
    }
    if (kind === '.png') {
      const head = await read(0, 8);
      const tail = await read(Math.max(0, size - 64 * 1024), 64 * 1024);
      const signed = head.equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]));
      // The end chunk: no data, "IEND" and its checksum, which is always the same. Some tools write more after it.
      return signed && tail.includes(Buffer.from([0, 0, 0, 0, 0x49, 0x45, 0x4e, 0x44, 0xae, 0x42, 0x60, 0x82])) ? 'whole' : 'incomplete';
    }
    // ZIP: the end record (with a comment of at most 65,535 bytes) and the folder it points to.
    const start = Math.max(0, size - (22 + 0xffff));
    const tail = await read(start, 22 + 0xffff);
    const end = tail.lastIndexOf(Buffer.from([0x50, 0x4b, 0x05, 0x06]));
    if (end < 0 || end + 22 > tail.length) return 'incomplete';
    const length = tail.readUInt32LE(end + 12);
    const from = tail.readUInt32LE(end + 16);
    if (from === 0xffffffff || length === 0xffffffff) return tail.lastIndexOf(Buffer.from([0x50, 0x4b, 0x06, 0x07]), end) >= 0 ? 'whole' : 'incomplete';
    if (from + length > start + end) return 'incomplete';
    if (length === 0) return 'whole';
    return (await read(from, 4)).equals(Buffer.from([0x50, 0x4b, 0x01, 0x02])) ? 'whole' : 'incomplete';
  } finally {
    await handle.close();
  }
}

// ---- the line an earlier LUDYN kept the folder out of git with ---------------------------------------------------------------------------------

const MARK = '# LUDYN: files waiting to be accepted (remove the asset maker in LUDYN to take this out)';

/** The repository's exclude file and the inbox's line in it; null outside git. A project can be a folder in a repository. */
function excludeOf(project: string): { file: string; line: string } | null {
  try {
    const [file = '', prefix = ''] = execFileSync('git', ['rev-parse', '--git-path', 'info/exclude', '--show-prefix'], { cwd: project, encoding: 'utf8', windowsHide: true, stdio: ['ignore', 'pipe', 'ignore'] }).split(/\r?\n/);
    if (file === '') return null;
    // The folder's own name is taken as it is, not as a pattern.
    return { file: path.resolve(project, file), line: `/${prefix.replace(/[\\[\]*?]/g, '\\$&')}${INBOX_FOLDER}/` };
  } catch {
    return null;
  }
}

/** Takes the line out again, only where it stands under LUDYN's own mark. */
export function letInboxIntoGit(project: string): void {
  const exclude = excludeOf(project);
  if (!exclude || !existsSync(exclude.file)) return;
  const lines = readFileSync(exclude.file, 'utf8').split('\n');
  const at = lines.findIndex((line, index) => line.trimEnd() === MARK && lines[index + 1]?.trimEnd() === exclude.line);
  if (at < 0) return;
  lines.splice(at, 2);
  writeFileSync(exclude.file, lines.join('\n'), 'utf8');
}
