// The icons drawn for LUDYN (assets/icons/, where each came from is in manifest.json). Only the ones that passed their
// review are used; one that did not gives null, and the caller keeps what it drew before.
import type { ReactNode } from 'react';
import './icons.css';

const files = import.meta.glob<string>('@assets/icons/*/*.svg', { eager: true, query: '?raw', import: 'default' });
const lists = import.meta.glob<Array<{ file: string; review: { result: string } | null }>>('@assets/icons/manifest.json', { eager: true, import: 'icons' });
const passed = new Set((Object.values(lists)[0] ?? []).filter((one) => one.review?.result === 'pass').map((one) => one.file));

const byName = new Map<string, string>();
for (const [key, text] of Object.entries(files)) {
  const file = key.replace(/^.*\/icons\//, '');
  if (passed.has(file)) byName.set(file.replace(/\.svg$/, ''), text.replace(/>\s+</g, '><').trim()); // its line breaks would stand in the words beside it
}

/** The SVG of a passed icon ('action/send'), or null. */
export const iconText = (name: string): string | null => byName.get(name) ?? null;

/** A passed icon in the colour of the words around it; `else`: what stands there when it is not passed. No size: as large as its box. */
export function Icon({ name, size, className, else: other = null }: { name: string; size?: number; className?: string; else?: ReactNode }) {
  const text = iconText(name);
  if (!text) return other;
  const side = size ?? '100%';
  const sized = text.replace('<svg ', `<svg width="${side}" height="${side}" aria-hidden="true" focusable="false" `);
  return <span className={`icon ${className ?? ''}`} data-icon={name} aria-hidden="true" style={{ width: side, height: side }} dangerouslySetInnerHTML={{ __html: sized }} />;
}

/** The parts of a rail sticker: its viewBox, the one body path, and the detail and mark groups as markup. */
export function stickerParts(name: string): { box: [number, number, number, number]; body: string; inner: string } | null {
  const text = iconText(name);
  const box = text?.match(/viewBox="([^"]+)"/)?.[1]?.split(/\s+/).map(Number);
  const body = text?.match(/<g[^>]*id="body"[^>]*>\s*<path[^>]*\sd="([^"]+)"/)?.[1];
  if (!text || box?.length !== 4 || !body) return null;
  const inner = [...text.matchAll(/<g[^>]*id="(?:detail|mark)"[\s\S]*?<\/g>/g)].map((one) => one[0].replace(/\sid="[^"]+"/, '')).join('');
  return { box: box as [number, number, number, number], body, inner };
}
