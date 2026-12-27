/** The bytes of a width×height PNG (8-bit RGB). */
export function pngBytes(width?: number, height?: number): Buffer;
/** Writes a PNG into the folder and returns its path relative to the folder. */
export function makePicture(folder: string, name?: string, width?: number, height?: number): string;
