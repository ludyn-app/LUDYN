import type { DiffLine } from '../design/store.ts';
import { diffLines } from '../design/store.ts';

// What a person can read of a file LUDYN puts in a project. The programs in it are encoded for PowerShell (UTF-16
// in base64), which nobody can judge: here each is taken out and shown as the program it is.

const ENCODED = /(-EncodedCommand(?:",\s*"| ))([A-Za-z0-9+/=]{40,})/g;

/** The file with each encoded program replaced by "[program 1]", and the programs after it. */
export function readable(content: string): string {
  const programs: string[] = [];
  const shell = content.replace(ENCODED, (_, before: string, encoded: string) => {
    const program = Buffer.from(encoded, 'base64').toString('utf16le');
    if (!programs.includes(program)) programs.push(program);
    return `${before}[program ${programs.indexOf(program) + 1}]`;
  });
  return [shell.trimEnd(), ...programs.map((program, index) => `--- program ${index + 1} ---\n${program}`)].join('\n\n') + '\n';
}

/** How many unchanged lines are kept beside a change. */
const AROUND = 2;

/** What changed between two contents, readable, with the unchanged stretches left out ("⋯"). */
export function changesBetween(before: string, after: string): DiffLine[] {
  const lines = diffLines(readable(before), readable(after));
  const near = lines.map((_, index) => lines.slice(Math.max(0, index - AROUND), index + AROUND + 1).some((line) => line.op !== 'same'));
  const out: DiffLine[] = [];
  lines.forEach((line, index) => {
    if (near[index]) out.push(line);
    else if (index === 0 || near[index - 1]) out.push({ op: 'same', line: '⋯' });
  });
  return out;
}
