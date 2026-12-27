import { useEffect, useState } from 'react';

// Whether a picture has a background of its own: only one cut out of its background may lean out of its frame. Looked
// at once per picture; no list of roles, so a new picture counts by itself.

const SIDE = 48;
/** The least part of the picture that is see-through for it to be a cut-out: a few soft corners are not. */
const CLEAR = 0.1;

/** How much of an RGBA picture is see-through, 0 to 1. */
export function clearPart(rgba: ArrayLike<number>): number {
  const pixels = rgba.length / 4;
  let clear = 0;
  for (let at = 3; at < rgba.length; at += 4) if (rgba[at]! < 16) clear += 1;
  return pixels === 0 ? 0 : clear / pixels;
}

const known = new Map<string, Promise<boolean>>();

function isCutOut(url: string): Promise<boolean> {
  const before = known.get(url);
  if (before) return before;
  const found = (async () => {
    const picture = new Image();
    picture.src = url;
    await picture.decode();
    const canvas = document.createElement('canvas');
    canvas.width = SIDE;
    canvas.height = SIDE;
    const context = canvas.getContext('2d', { willReadFrequently: true });
    if (!context) return false;
    context.drawImage(picture, 0, 0, SIDE, SIDE);
    return clearPart(context.getImageData(0, 0, SIDE, SIDE).data) >= CLEAR;
  })().catch(() => false);
  known.set(url, found);
  return found;
}

export function useCutOut(url: string): boolean {
  const [cutOut, setCutOut] = useState(false);
  useEffect(() => {
    let alive = true;
    setCutOut(false);
    void isCutOut(url).then((is) => alive && setCutOut(is));
    return () => {
      alive = false;
    };
  }, [url]);
  return cutOut;
}
