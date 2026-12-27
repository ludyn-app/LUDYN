// The picture of LUDYN's window for a fix note: the play window's page is a native view of its own, so it is not in a
// picture of the window's page and is put in its place here. Pure: rows of bytes.

export interface Pixels {
  width: number;
  height: number;
  /** Four bytes a pixel, as NativeImage.toBitmap gives them. */
  bytes: Buffer;
}

/** Puts `top` over `base` with its corner at (x, y), both in `base`'s pixels; what falls outside is left out. */
export function putOver(base: Pixels, top: Pixels, x: number, y: number): void {
  const left = Math.max(0, x);
  const right = Math.min(base.width, x + top.width);
  if (right <= left) return;
  for (let row = Math.max(0, y); row < Math.min(base.height, y + top.height); row++) {
    const from = ((row - y) * top.width + (left - x)) * 4;
    top.bytes.copy(base.bytes, (row * base.width + left) * 4, from, from + (right - left) * 4);
  }
}
