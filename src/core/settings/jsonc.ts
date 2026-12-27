// "JSON with comments": what LUDYN's settings files are written in, so that each value
// can carry a line explaining it and people can annotate their own files.

/** Parses JSON that may contain // and /* *\/ comments and trailing commas. Throws on bad JSON. */
export function parseJsonc(text: string): unknown {
  let plain = '';
  let index = 0;
  while (index < text.length) {
    const character = text[index]!;
    const next = text[index + 1];

    if (character === '"') {
      // Copy the whole string untouched, honouring escapes.
      let end = index + 1;
      while (end < text.length && text[end] !== '"') end += text[end] === '\\' ? 2 : 1;
      plain += text.slice(index, end + 1);
      index = end + 1;
    } else if (character === '/' && next === '/') {
      while (index < text.length && text[index] !== '\n') index += 1;
    } else if (character === '/' && next === '*') {
      const end = text.indexOf('*/', index + 2);
      index = end === -1 ? text.length : end + 2;
    } else if (character === ',') {
      // Drop a comma that is followed only by whitespace/comments and a closing bracket.
      const rest = text.slice(index + 1).replace(/^(\s|\/\/[^\n]*|\/\*[\s\S]*?\*\/)*/, '');
      if (!/^[}\]]/.test(rest)) plain += character;
      index += 1;
    } else {
      plain += character;
      index += 1;
    }
  }
  return JSON.parse(plain.replace(/^﻿/, ''));
}

export interface CommentedEntry {
  key: string;
  value: unknown;
  /** Written as // lines above the entry. */
  comment?: string;
}

/** Writes one object whose entries each carry a comment. `header` goes at the top of the file. */
export function writeCommentedObject(header: string[], entries: CommentedEntry[]): string {
  const lines = header.map((line) => `// ${line}`.trimEnd());
  lines.push('{');
  entries.forEach((entry, position) => {
    if (entry.comment) lines.push(`  // ${entry.comment}`);
    const value = JSON.stringify(entry.value, null, 2).replace(/\n/g, '\n  ');
    lines.push(`  ${JSON.stringify(entry.key)}: ${value}${position < entries.length - 1 ? ',' : ''}`);
    if (entry.comment && position < entries.length - 1) lines.push('');
  });
  lines.push('}', '');
  return lines.join('\n');
}
