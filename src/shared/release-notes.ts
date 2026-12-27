// What a version changes is written outside this program: it is shown as plain text, never read as HTML. The marks
// people write in release notes (Markdown and HTML) are taken out, so the words can be read.

const ENTITIES: Record<string, string> = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ' };
/** A tag from "<" to its own ">"; "a < b" and "<3" are not tags. */
const TAG = /<\/?[a-z][a-z0-9-]*(?:[\s/]+[a-z:_@-](?:"[^"<]*"|'[^'<]*'|[^<>"'])*|\s*)\/?>/gi;

const line = (text: string) =>
  text
    .replace(/^\s{0,3}#{1,6}\s+(.*?)\s*#*$/, '$1')
    .replace(/^\s{0,3}>\s?/, '')
    .replace(/^(\s*)[-*+]\s+(?:\[[ xX]\]\s+)?/, '$1・')
    .replace(/!\[([^\]]*)\]\((?:[^()]|\([^()]*\))*\)/g, '$1')
    .replace(/\[([^\]]+)\]\((?:[^()]|\([^()]*\))*\)/g, '$1')
    .replace(/\*\*([^*]+)\*\*/g, '$1')
    .replace(/__([^_]+)__/g, '$1')
    .replace(/~~([^~]+)~~/g, '$1')
    .replace(/(^|[^*\w])\*([^*\s][^*]*)\*(?!\w)/g, '$1$2');

const words = (text: string) =>
  text
    .replace(/<!--[\s\S]*?-->/g, '')
    .replace(/<(script|style)\b[^>]*>[\s\S]*?(?:<\/\1\s*>|$)/gi, '')
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(TAG, '')
    .replace(/&(amp|lt|gt|quot|apos|nbsp|#39);/g, (_, name: string) => ENTITIES[name] ?? "'");

/** The notes as plain text. What is written as code (`<b>`) keeps its own characters. */
export function plainNotes(notes: string): string {
  const code: string[] = [];
  const keep = (text: string) => `\u0000${code.push(text) - 1}\u0000`;
  const without = notes
    .replaceAll('\u0000', '')
    .replace(/\r\n?/g, '\n')
    .replace(/^\s*```[^\n]*\n([\s\S]*?)^\s*```\s*$/gm, (_, inner: string) => keep(inner.replace(/\n$/, '')))
    .replace(/`([^`\n]+)`/g, (_, inner: string) => keep(inner));
  return words(without)
    .split('\n')
    .filter((one) => !/^\s{0,3}(?:[-*_]\s*){3,}$/.test(one))
    .map(line)
    .join('\n')
    .replace(/\u0000(\d+)\u0000/g, (_, at: string) => code[Number(at)] ?? '')
    .replace(/[ \t]+$/gm, '')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}
