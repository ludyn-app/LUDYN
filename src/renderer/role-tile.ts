import type { MessageKey } from './i18n.ts';

// A preset role whose member has no portrait yet. It is shown as one letter of its job on paper, never as somebody
// else's face. Every preset has its head now, so nothing shows a tile: kept for the next job that comes before its
// portrait (it also gets `avatar` in its `pending`). A role with a head in assets/heads shows that, whatever is listed
// here.

export const TILE_LETTERS: Readonly<Record<string, MessageKey>> = {
  'sound-designer': 'name.role.tile.soundDesigner',
  writer: 'name.role.tile.writer',
  localizer: 'name.role.tile.localizer',
  producer: 'name.role.tile.producer',
};

const tiles = new Map<string, string>();

/**
 * The tile as a picture URL. It fills its square with no transparent corner: a picture with one is taken for a cut-out
 * and leans out of the member card's frame (cut-out.ts). The letter stays small enough for the round and hexagon masks.
 */
export function tileUrl(letter: string): string {
  let url = tiles.get(letter);
  if (!url) {
    const safe = letter.replace(/[&<>"']/g, '');
    // Read here from tokens.css: a picture by URL cannot use the page's variables. The paper is one step darker than the
    // cards, so that the tile's edge shows.
    const colours = getComputedStyle(document.documentElement);
    const paper = colours.getPropertyValue('--page-deep').trim();
    const ink = colours.getPropertyValue('--ink').trim();
    const svg =
      '<svg xmlns="http://www.w3.org/2000/svg" width="256" height="256" viewBox="0 0 256 256">' +
      `<rect width="256" height="256" fill="${paper}"/>` +
      `<text x="128" y="132" text-anchor="middle" dominant-baseline="central" font-family="'Microsoft JhengHei','Segoe UI',sans-serif" font-weight="700" font-size="116" fill="${ink}">${safe}</text>` +
      '</svg>';
    url = `data:image/svg+xml,${encodeURIComponent(svg)}`;
    tiles.set(letter, url);
  }
  return url;
}
