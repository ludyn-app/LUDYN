import { addressOfText, checkDecodedSize, isArtModel, checkPicture, CLIP_HTML_MAX, CLIP_TEXT_MAX, factsOfClipboardHtml, PASTE_MAX_COUNT, typeNameOf, type PasteRefusal } from '../../shared/art-paste.ts';
import { ApiCallError, type ApiClient } from '../api.ts';
import type { ArtRef } from './types.ts';

// Pasting on the art tab. What the paste event carries is read here as data only: files (copied in Explorer, with a
// path) and pictures (from a screenshot or a browser's "copy image", no path), the HTML fragment (only its first
// picture's address and a title are looked for; it is never shown or run, and nothing it names is fetched), plain text
// (an address). The page address comes from the clipboard's HTML header, through the shell (clipboardSource). Every
// picture is checked by its bytes before it is decoded, decoded once to be sure it opens, and only then sent; core
// checks again.

/** Whether the paste event's target is somewhere the user types (then it is an ordinary paste, never a reference). */
export function typingIn(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false;
  if (target.isContentEditable) return true;
  if (target instanceof HTMLTextAreaElement || target instanceof HTMLSelectElement) return true;
  if (target instanceof HTMLInputElement) return !['button', 'checkbox', 'radio', 'submit', 'reset', 'file', 'range', 'color', 'image'].includes(target.type);
  return false;
}

/** What one paste did: the references added, the pictures refused (and why), or that none were added and why. */
export interface PasteOutcome {
  added: ArtRef[];
  refused: Array<{ name: string } & PasteRefusal>;
  /** Nothing was added at all: too many pictures, nothing usable on the clipboard, or an address. */
  none: null | { why: 'too_many'; count: number } | { why: 'nothing' };
  /** Only an address was on the clipboard: it went the way of a pasted address (只有連結). */
  link: ArtRef | null;
  /** Files dropped or chosen rather than pasted (the note's heading says so). */
  addedBy?: 'files';
}

/** 3D files go as dropped files do (no picture checks). */
// The 3D files art references take: the one list, shared with the whiteboard page and core.
const MODEL = { test: (name: string) => isArtModel(name) };

/**
 * The size the picture decodes to (Chromium's own decoders: the six types), or null when it does not decode; a picture
 * that does not is never sent.
 */
async function decodes(blob: Blob): Promise<{ width: number; height: number } | null> {
  try {
    const bitmap = await createImageBitmap(blob);
    const size = { width: bitmap.width, height: bitmap.height };
    bitmap.close();
    return size;
  } catch {
    return null;
  }
}

/**
 * Pictures the browser extension sent, checked here in the window as a pasted one is: core took each with its header
 * checked; the window decodes it once and checks the decoded sides and pixels again. Within: marked checked. Not
 * decodable or past the limits: core takes it off and deletes its file. Run when the window gets the event that the
 * extension added one, and when the art page opens (for any sent while it was not open). The extension's own reading is
 * never taken as checked. One run at a time; each picture is answered once.
 */
let checking: Promise<unknown> = Promise.resolve();
/** What the window decided for each picture it checked (null: within), so a later look finds it whoever ran the check. */
export const browserPictureVerdicts = new Map<string, PasteRefusal | null>();
export function checkBrowserPictures(client: ApiClient, projectId: string): Promise<Array<{ id: string; boardId: string; file: string; refusal: PasteRefusal | null }>> {
  const run = checking.then(async () => {
    const out: Array<{ id: string; boardId: string; file: string; refusal: PasteRefusal | null }> = [];
    for (const one of (await client.uncheckedArtPictures(projectId)).items) {
      let refusal: PasteRefusal | null;
      try {
        const decoded = await decodes(await client.artFileBlob(one.id));
        refusal = decoded ? checkDecodedSize(decoded.width, decoded.height) : { why: 'unreadable' };
      } catch {
        refusal = { why: 'unreadable' };
      }
      if (refusal) await client.refuseArtPicture(one.id);
      else await client.checkedArtPicture(one.id);
      browserPictureVerdicts.set(one.id, refusal);
      out.push({ ...one, refusal });
    }
    return out;
  });
  checking = run.catch(() => undefined);
  return run;
}

export async function pastePictures(
  client: ApiClient,
  boardId: string,
  data: { files: File[]; html: string; text: string },
  shell: { pathOfFile(file: File): string; clipboardSource(): Promise<string | null> },
): Promise<PasteOutcome> {
  const outcome: PasteOutcome = { added: [], refused: [], none: null, link: null };
  const files = data.files;
  if (files.length === 0) {
    const address = addressOfText(data.text.slice(0, CLIP_TEXT_MAX));
    if (address) {
      outcome.link = await client.addArtLink(boardId, address);
      return outcome;
    }
    outcome.none = { why: 'nothing' };
    return outcome;
  }
  // One paste is never a batch import (choice 5): more than 20 adds none.
  if (files.length > PASTE_MAX_COUNT) {
    outcome.none = { why: 'too_many', count: files.length };
    return outcome;
  }
  const html = factsOfClipboardHtml(data.html.slice(0, CLIP_HTML_MAX));
  const page = (await shell.clipboardSource().catch(() => null)) ?? addressOfText(data.text);
  let clipIndex = 0;
  const pictures = files.filter((file) => shell.pathOfFile(file) === '').length;
  for (const file of files) {
    const filePath = shell.pathOfFile(file);
    const name = file.name || 'image';
    try {
      await one(file, filePath, name);
    } catch (error) {
      const refused = refusalOf(error, name);
      if (!refused) throw error;
      outcome.refused.push(refused);
    }
  }
  return outcome;

  async function one(file: File, filePath: string, name: string): Promise<void> {
    if (filePath !== '' && MODEL.test(filePath)) {
      outcome.added.push(await client.addArtFile(boardId, filePath, true));
      return;
    }
    // Only the header is needed before deciding; the whole file is read once it is within 20 MB.
    if (file.size > 20 * 1024 * 1024) {
      outcome.refused.push({ name, why: 'too_big', size: file.size });
      return;
    }
    const bytes = new Uint8Array(await file.arrayBuffer());
    const checked = checkPicture(bytes, typeNameOf(name, file.type));
    if (!checked.ok) {
      const { ok: _ok, ...refusal } = checked;
      outcome.refused.push({ name, ...refusal });
      return;
    }
    const decoded = await decodes(file);
    if (!decoded) {
      outcome.refused.push({ name, why: 'unreadable' });
      return;
    }
    const again = checkDecodedSize(decoded.width, decoded.height);
    if (again) {
      outcome.refused.push({ name, ...again });
      return;
    }
    if (filePath !== '') {
      outcome.added.push(await client.addArtFile(boardId, filePath, true));
      return;
    }
    clipIndex += 1;
    outcome.added.push(await client.pasteArtPicture(boardId, file, { typeName: typeNameOf(name, file.type), page, picture: html.picture, title: html.title, index: clipIndex, count: pictures }));
  }
}

/**
 * Core's own picture checks (the same limits), said the same way as the window's: pasted, dropped or chosen. Null for
 * anything else, which is not a refusal and goes up.
 */
export function refusalOf(error: unknown, name: string): ({ name: string } & PasteRefusal) | null {
  if (!(error instanceof ApiCallError) || !error.code.startsWith('paste_') || error.code === 'paste_too_many') return null;
  const details = (error.details ?? {}) as Record<string, string | number>;
  const why = error.code.slice('paste_'.length) as PasteRefusal['why'];
  return { name, why, size: Number(details['size'] ?? 0), width: Number(details['width'] ?? 0), height: Number(details['height'] ?? 0), type: String(details['type'] ?? '') } as { name: string } & PasteRefusal;
}

/** A size in the window's words: 21.3 MB, 640 KB. */
export function sizeText(bytes: number): string {
  return bytes >= 1024 * 1024 ? `${(bytes / 1024 / 1024).toFixed(1)} MB` : `${Math.max(1, Math.round(bytes / 1024))} KB`;
}
