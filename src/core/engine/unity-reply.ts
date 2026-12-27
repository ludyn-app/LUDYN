import type { ToolResult } from '../own-tools/mcp-client.ts';

// Reading what `unity mcp` answers. How it shapes a tool's result (text, structured, wrapped) is not in the official
// pages (待查, 2026-12-19), so every reader here takes the likely shapes and says "not known" (undefined) for the rest;
// nothing is guessed from a reply that cannot be read. To be checked against the real one (hands-on).

/** A key without case, hyphens and underscores: the pages write include-inline-image, the official skill include_inline_image. */
export const plainKey = (key: string): string => key.toLowerCase().replace(/[-_\s]/g, '');

const isObject = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null && !Array.isArray(value);

/** Every text of a result, joined (for the words of an error). */
export function textOf(result: ToolResult): string {
  const texts = result.content.filter((item): item is { type: 'text'; text: string } => isObject(item) && item['type'] === 'text' && typeof item['text'] === 'string').map((item) => item.text);
  return [...texts, ...(result.structured ? [JSON.stringify(result.structured)] : [])].join('\n');
}

/** The values a result carries: its structured part and every text that is JSON, each taken out of its envelope. */
function valuesOf(result: ToolResult): unknown[] {
  const found: unknown[] = result.structured ? [result.structured] : [];
  for (const item of result.content) {
    if (!isObject(item) || item['type'] !== 'text' || typeof item['text'] !== 'string') continue;
    try {
      found.push(JSON.parse(item['text']));
    } catch {
      // Words, not JSON.
    }
  }
  return found.flatMap((value) => {
    const inner: unknown[] = [value];
    let at: unknown = value;
    // { success, result } is the editor's own envelope, { data } the CLI's.
    for (let depth = 0; depth < 3 && isObject(at); depth++) {
      at = at['result'] ?? at['data'];
      if (at !== undefined) inner.push(at);
    }
    return inner;
  });
}

/** Arguments under the names the tool itself gives them, whichever way it writes them; one it does not name is left out. */
export function argsFor(schema: Record<string, unknown> | null, args: Record<string, unknown>): Record<string, unknown> {
  const named = schema && isObject(schema['properties']) ? Object.keys(schema['properties']) : null;
  if (named === null || named.length === 0) return args;
  return Object.fromEntries(Object.entries(args).flatMap(([key, value]) => {
    const name = named.find((one) => plainKey(one) === plainKey(key));
    return name === undefined ? [] : [[name, value]];
  }));
}

/** The picture in a result: an image block, or the base64 the capture command's page names. */
export function pictureIn(result: ToolResult): Buffer | null {
  const block = result.content.find((item): item is { data: string } => isObject(item) && item['type'] === 'image' && typeof item['data'] === 'string');
  const coded = block?.data ?? objectWith(result, 'base64')?.['base64'];
  return typeof coded === 'string' && coded !== '' ? Buffer.from(coded.replace(/^data:[^,]*,/, ''), 'base64') : null;
}

/** The object in a result that has `key`. */
export function objectWith(result: ToolResult, key: string): Record<string, unknown> | undefined {
  return valuesOf(result).find((value): value is Record<string, unknown> => isObject(value) && key in value);
}

/** The list in a result whose items have `key` (bare, or under any one key of an object); one such object alone is a list of one. */
export function listWith(result: ToolResult, key: string): Array<Record<string, unknown>> | undefined {
  const fits = (value: unknown): value is Array<Record<string, unknown>> => Array.isArray(value) && value.length > 0 && value.every((item) => isObject(item) && key in item);
  for (const value of valuesOf(result)) {
    if (fits(value)) return value;
    if (!isObject(value)) continue;
    const inside = Object.values(value).find(fits);
    if (inside) return inside;
    if (key in value) return [value];
  }
  return undefined;
}
