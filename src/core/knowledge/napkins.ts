import { randomBytes } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import type { DatabaseSync } from 'node:sqlite';
import { conflict, notFound, unprocessable } from '../errors.ts';
import type { EventHub } from '../events.ts';
import { findSecret } from '../people/secrets.ts';
import { readPictureHeader } from '../teamwork/pictures.ts';
import type { Napkin, NapkinNote, NapkinSummary } from '../../shared/napkin.ts';

// The napkin (手繪紙): a quick drawing on the Bench. The window draws it with the drawing component and saves its scene
// JSON here; core never loads the component. Members read it as text (what is written on it and which box an arrow
// joins to which) and may only stick a suggestion note beside things on it, never change the scene.

/** How big a scene and its picture may be (a picture pasted in counts in the scene). */
export const NAPKIN_LIMITS = { sceneBytes: 12 * 1024 * 1024, pictureBytes: 4 * 1024 * 1024, title: 80, note: 500, anchors: 8 };
/** Saves closer together than this are one version. */
export const NAPKIN_VERSION_GAP_MS = 60_000;
const FOLDER = 'napkins';

interface NapkinRow {
  id: string;
  project_id: string;
  title: string;
  scene: string;
  revision: number;
  version: number;
  version_started_at: string | null;
  created_at: string;
  saved_at: string;
  has_picture: number;
  no_pictures: number;
}

interface NoteRow {
  id: string;
  napkin_id: string;
  member_id: string;
  member_name: string;
  anchors: string;
  text: string;
  state: 'open' | 'adopted' | 'removed';
  created_at: string;
}

export interface NapkinsOptions {
  db: DatabaseSync;
  events: EventHub;
  /** LUDYN's own data folder: the pictures go in a folder of their own there. */
  home: string;
  projectExists(projectId: string): boolean;
  member(memberId: string): { id: string; name: string; project_id: string } | undefined;
  now?: () => number;
}

const id = (prefix: string) => `${prefix}_${randomBytes(8).toString('hex')}`;
const EMPTY_SCENE = JSON.stringify({ elements: [], appState: {}, files: {} });

type Element = { id?: unknown; type?: unknown; text?: unknown; containerId?: unknown; isDeleted?: unknown; startBinding?: { elementId?: unknown } | null; endBinding?: { elementId?: unknown } | null };

export class Napkins {
  #o: NapkinsOptions;
  #db: DatabaseSync;

  constructor(options: NapkinsOptions) {
    this.#o = options;
    this.#db = options.db;
  }

  #now(): number {
    return this.#o.now ? this.#o.now() : Date.now();
  }

  #row(napkinId: string): NapkinRow {
    const row = this.#db.prepare('SELECT * FROM napkins WHERE id = ? AND removed_at IS NULL').get(napkinId) as NapkinRow | undefined;
    if (!row) throw notFound('napkin_not_found', 'No such napkin.');
    return row;
  }

  #changed(row: { id: string; project_id: string }): void {
    this.#o.events.publish('napkin.changed', row.id, { projectId: row.project_id, napkinId: row.id });
  }

  #title(value: unknown, fallback: string): string {
    const title = String(value ?? '').trim() || fallback;
    if ([...title].length > NAPKIN_LIMITS.title) throw unprocessable('text_too_long', `A title can be at most ${NAPKIN_LIMITS.title} characters.`);
    return title;
  }

  /** The picture of a napkin, from LUDYN's own folder. */
  picture(napkinId: string): { contentType: string; bytes: Buffer } {
    return { contentType: 'image/png', bytes: readFileSync(this.#pictureFile(napkinId)) };
  }

  #pictureFile(napkinId: string): string {
    const row = this.#row(napkinId);
    const file = path.join(this.#o.home, FOLDER, `${row.id}.png`);
    if (row.has_picture !== 1 || !existsSync(file)) throw notFound('picture_not_found', 'This napkin has no picture yet.');
    return file;
  }

  #notes(napkinId: string): NapkinNote[] {
    return (this.#db.prepare("SELECT * FROM napkin_notes WHERE napkin_id = ? AND state = 'open' ORDER BY created_at").all(napkinId) as unknown as NoteRow[]).map((note) => ({
      id: note.id,
      memberId: note.member_id,
      memberName: note.member_name,
      anchors: JSON.parse(note.anchors) as string[],
      text: note.text,
      createdAt: note.created_at,
    }));
  }

  #summary(row: NapkinRow): NapkinSummary {
    const open = (this.#db.prepare("SELECT COUNT(*) AS n FROM napkin_notes WHERE napkin_id = ? AND state = 'open'").get(row.id) as { n: number }).n;
    return { id: row.id, title: row.title, version: row.version, savedAt: row.saved_at, hasPicture: row.has_picture === 1, openNotes: open, noPictures: row.no_pictures === 1 };
  }

  /** For a wiki block that embeds it: whose it is, its name and its picture (null when there is none yet). */
  brief(napkinId: string): { projectId: string; title: string; picture: string | null; removed: boolean; noPictures: boolean } | undefined {
    const row = this.#db.prepare('SELECT * FROM napkins WHERE id = ?').get(napkinId) as (NapkinRow & { removed_at: string | null }) | undefined;
    if (!row) return undefined;
    const file = path.join(this.#o.home, FOLDER, `${row.id}.png`);
    return { projectId: row.project_id, title: row.title, picture: row.has_picture === 1 && existsSync(file) ? file : null, removed: row.removed_at !== null, noPictures: row.no_pictures === 1 };
  }

  list(projectId: string): NapkinSummary[] {
    if (!this.#o.projectExists(projectId)) throw notFound('project_not_found', 'No such project.');
    return (this.#db.prepare('SELECT * FROM napkins WHERE project_id = ? AND removed_at IS NULL ORDER BY saved_at DESC').all(projectId) as unknown as NapkinRow[]).map((row) => this.#summary(row));
  }

  create(projectId: string, input: Record<string, unknown>): Napkin {
    if (!this.#o.projectExists(projectId)) throw notFound('project_not_found', 'No such project.');
    const napkinId = id('npk');
    const at = new Date(this.#now()).toISOString();
    this.#db
      .prepare('INSERT INTO napkins (id, project_id, title, scene, created_at, saved_at, no_pictures) VALUES (?, ?, ?, ?, ?, ?, ?)')
      .run(napkinId, projectId, this.#title(input['title'], 'Napkin'), EMPTY_SCENE, at, at, input['noPictures'] === true ? 1 : 0);
    this.#changed({ id: napkinId, project_id: projectId });
    return this.get(napkinId);
  }

  get(napkinId: string): Napkin {
    const row = this.#row(napkinId);
    const scene = JSON.parse(row.scene) as Napkin['scene'];
    // Read back without pictures too, for one that takes none (checked on saving and on reading).
    return { ...this.#summary(row), projectId: row.project_id, revision: row.revision, scene: row.no_pictures === 1 ? withoutPictures(scene) : scene, notes: this.#notes(row.id) };
  }

  /**
   * The window's save: the whole scene, and the revision it was drawn on. A window behind (another one saved since) is
   * refused, so it never writes over newer strokes.
   */
  save(napkinId: string, input: Record<string, unknown>): Napkin {
    const row = this.#row(napkinId);
    if (Number(input['base_revision']) !== row.revision) throw conflict('revision_moved', 'The napkin was saved from somewhere else since; open it again.');
    const scene = input['scene'];
    if (typeof scene !== 'object' || scene === null || !Array.isArray((scene as { elements?: unknown }).elements)) throw unprocessable('invalid_scene', 'scene needs its elements.');
    // One made on the whiteboard page takes no pictures: the window takes them out before saving, so a scene that
    // still has one is refused whole rather than quietly changed.
    if (row.no_pictures === 1 && hasPictures(scene as Napkin['scene'])) throw unprocessable('napkin_no_pictures', 'This napkin takes no pictures: put the picture in art references, and on the whiteboard as a reference card.');
    const text = JSON.stringify(scene);
    if (Buffer.byteLength(text) > NAPKIN_LIMITS.sceneBytes) throw unprocessable('scene_too_large', `A napkin can be at most ${NAPKIN_LIMITS.sceneBytes / 1024 / 1024} MB, pictures in it counted.`);
    const now = this.#now();
    const fresh = row.version_started_at === null || row.version === 0 || now - Date.parse(row.saved_at) > NAPKIN_VERSION_GAP_MS;
    const at = new Date(now).toISOString();
    this.#db
      .prepare('UPDATE napkins SET scene = ?, title = ?, revision = revision + 1, version = ?, version_started_at = ?, saved_at = ? WHERE id = ?')
      .run(text, input['title'] !== undefined ? this.#title(input['title'], row.title) : row.title, fresh ? row.version + 1 : row.version, fresh ? at : row.version_started_at, at, row.id);
    this.#changed(row);
    return this.get(row.id);
  }

  rename(napkinId: string, title: unknown): Napkin {
    const row = this.#row(napkinId);
    this.#db.prepare('UPDATE napkins SET title = ? WHERE id = ?').run(this.#title(title, row.title), row.id);
    this.#changed(row);
    return this.get(row.id);
  }

  remove(napkinId: string): void {
    const row = this.#row(napkinId);
    this.#db.prepare('UPDATE napkins SET removed_at = ? WHERE id = ?').run(new Date(this.#now()).toISOString(), row.id);
    rmSync(path.join(this.#o.home, FOLDER, `${row.id}.png`), { force: true });
    this.#changed(row);
  }

  /** The picture the window made of the napkin when it saved (core has no screen to draw one). PNG only. */
  putPicture(napkinId: string, input: Record<string, unknown>): void {
    const row = this.#row(napkinId);
    const encoded = input['data'];
    if (typeof encoded !== 'string' || !/^[A-Za-z0-9+/=\s]+$/.test(encoded)) throw unprocessable('picture_kind', 'data must be a PNG, base64-encoded.');
    const bytes = Buffer.from(encoded, 'base64');
    if (bytes.length > NAPKIN_LIMITS.pictureBytes) throw unprocessable('picture_too_large', `A napkin's picture can be at most ${NAPKIN_LIMITS.pictureBytes / 1024 / 1024} MB.`);
    if (readPictureHeader(bytes)?.format !== 'png') throw unprocessable('picture_kind', 'A napkin\'s picture is a PNG.');
    mkdirSync(path.join(this.#o.home, FOLDER), { recursive: true });
    writeFileSync(path.join(this.#o.home, FOLDER, `${row.id}.png`), bytes);
    this.#db.prepare('UPDATE napkins SET has_picture = 1 WHERE id = ?').run(row.id);
    this.#changed(row);
  }

  /** The person settles a member's note: adopted (the window has written it into the napkin as text) or removed. */
  settleNote(noteId: string, choice: unknown): void {
    if (choice !== 'adopted' && choice !== 'removed') throw unprocessable('invalid_choice', 'choice is adopted or removed.');
    const note = this.#db.prepare("SELECT n.*, k.project_id FROM napkin_notes n JOIN napkins k ON k.id = n.napkin_id WHERE n.id = ? AND n.state = 'open'").get(noteId) as (NoteRow & { project_id: string }) | undefined;
    if (!note) throw notFound('note_not_found', 'No such open note.');
    this.#db.prepare('UPDATE napkin_notes SET state = ?, settled_at = ? WHERE id = ?').run(choice, new Date(this.#now()).toISOString(), note.id);
    this.#changed({ id: note.napkin_id, project_id: note.project_id });
  }

  // ---- members -----------------------------------------------------------------------------------

  #forMember(memberId: string, ref: unknown): NapkinRow {
    const member = this.#o.member(memberId);
    if (!member) throw notFound('member_not_found', 'No such member.');
    const napkinId = String(ref ?? '').replace(/^napkin:/, '');
    const row = this.#db.prepare('SELECT * FROM napkins WHERE id = ? AND removed_at IS NULL').get(napkinId) as NapkinRow | undefined;
    if (!row || row.project_id !== member.project_id) throw notFound('not_found', 'No napkin has that ref in this project.');
    return row;
  }

  /**
   * What a member reads (look_at_napkin): every piece of writing on it, which shape an arrow joins to which (by the shapes'
   * writing, or their ids when they have none), the notes already stuck on it, and where its picture is, for a CLI that
   * can read pictures. The scene itself is not handed out.
   */
  /** The napkin as text: its writing, its shapes and which shape each arrow joins to which (no notes, no scene). */
  #text(row: NapkinRow) {
    const elements = ((JSON.parse(row.scene) as { elements: Element[] }).elements ?? []).filter((element) => element && element.isDeleted !== true);
    const writing = new Map<string, string>();
    for (const element of elements) if (element.type === 'text' && typeof element.containerId === 'string') writing.set(element.containerId, String(element.text ?? ''));
    const name = (elementId: unknown) => (typeof elementId === 'string' ? (writing.get(elementId) ?? `(${elementId})`) : '(nothing)');
    const texts = elements.filter((element) => element.type === 'text').map((element) => ({ id: String(element.id), text: String(element.text ?? ''), in: typeof element.containerId === 'string' ? element.containerId : null }));
    const arrows = elements
      .filter((element) => element.type === 'arrow' && (element.startBinding?.elementId || element.endBinding?.elementId))
      .map((element) => ({ id: String(element.id), from: name(element.startBinding?.elementId), to: name(element.endBinding?.elementId), says: writing.get(String(element.id)) ?? '' }));
    const shapes = elements.filter((element) => ['rectangle', 'ellipse', 'diamond'].includes(String(element.type))).map((element) => ({ id: String(element.id), kind: String(element.type), says: writing.get(String(element.id)) ?? '' }));
    return { texts, shapes, arrows };
  }

  /** For growing a system map from it: the napkin as text, without the members' notes. */
  text(napkinId: string): { projectId: string; title: string; texts: unknown[]; shapes: unknown[]; arrows: unknown[] } {
    const row = this.#db.prepare('SELECT * FROM napkins WHERE id = ? AND removed_at IS NULL').get(napkinId) as NapkinRow | undefined;
    if (!row) throw notFound('napkin_not_found', 'No such napkin.');
    return { projectId: row.project_id, title: row.title, ...this.#text(row) };
  }

  look(memberId: string, ref: unknown) {
    const row = this.#forMember(memberId, ref);
    const { texts, shapes, arrows } = this.#text(row);
    const file = path.join(this.#o.home, FOLDER, `${row.id}.png`);
    return {
      ref: `napkin:${row.id}`,
      title: row.title,
      version: row.version,
      texts,
      shapes,
      arrows,
      notes: this.#notes(row.id).map((note) => ({ by: note.memberName, near: note.anchors, text: note.text })),
      picture: row.has_picture === 1 && existsSync(file) ? file : null,
      next: 'You cannot change the napkin. To suggest something, stick_note_on_napkin with the ids of the elements it is about.',
    };
  }

  /** A member's suggestion beside elements on the napkin (stick_note_on_napkin). The scene is not touched. */
  stickNote(memberId: string, input: Record<string, unknown>) {
    const row = this.#forMember(memberId, input['ref']);
    const member = this.#o.member(memberId)!;
    const text = String(input['text'] ?? '').trim();
    if (text === '') throw unprocessable('invalid_text', 'A note needs some text.');
    if ([...text].length > NAPKIN_LIMITS.note) throw unprocessable('text_too_long', `A note can be at most ${NAPKIN_LIMITS.note} characters.`);
    const secret = findSecret(text);
    if (secret) throw unprocessable('looks_like_secret', `Not kept: part of it is shaped like a credential (${secret}).`);
    const wanted = Array.isArray(input['near_elements']) ? (input['near_elements'] as unknown[]).map(String) : [];
    if (wanted.length === 0 || wanted.length > NAPKIN_LIMITS.anchors) throw unprocessable('invalid_anchors', `near_elements is 1 to ${NAPKIN_LIMITS.anchors} element ids from look_at_napkin.`);
    const present = new Set(((JSON.parse(row.scene) as { elements: Element[] }).elements ?? []).filter((element) => element.isDeleted !== true).map((element) => String(element.id)));
    const missing = wanted.filter((elementId) => !present.has(elementId));
    if (missing.length > 0) throw unprocessable('unknown_elements', `Not on the napkin: ${missing.join(', ')}. Use the ids look_at_napkin gives.`);
    const noteId = id('npn');
    this.#db
      .prepare('INSERT INTO napkin_notes (id, napkin_id, member_id, member_name, anchors, text, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)')
      .run(noteId, row.id, member.id, member.name, JSON.stringify(wanted), text, new Date(this.#now()).toISOString());
    this.#changed(row);
    return { result: 'stuck', note: noteId, next: 'The person sees it beside those elements and adopts it or takes it away.' };
  }
}

/** Whether a scene holds a picture: a picture element (deleted ones count, they keep their file id) or picture bytes. */
export function hasPictures(scene: Napkin['scene']): boolean {
  const files = scene.files;
  return (scene.elements ?? []).some((element) => (element as { type?: unknown })?.type === 'image') || (typeof files === 'object' && files !== null && Object.keys(files).length > 0);
}

/** A scene with its pictures taken out: no picture elements, no picture bytes. */
export function withoutPictures(scene: Napkin['scene']): Napkin['scene'] {
  return { ...scene, elements: (scene.elements ?? []).filter((element) => (element as { type?: unknown })?.type !== 'image'), files: {} };
}

/** The two member tools: read a napkin as text, and stick a suggestion beside things on it. Nothing writes the scene. */
export const napkinTools = (napkins: Napkins) => [
  {
    name: 'look_at_napkin',
    description:
      'Read a napkin (a quick drawing the person made on the Bench), ref "napkin:<id>": every piece of writing on it with its element id, the shapes, which shape each arrow joins to which, the notes already on it, and the path of its picture if you can read pictures. You cannot change a napkin.',
    inputSchema: { type: 'object', properties: { ref: { type: 'string' } }, required: ['ref'] },
    run: (memberId: string, args: Record<string, unknown>) => napkins.look(memberId, args['ref']),
  },
  {
    name: 'stick_note_on_napkin',
    description:
      'Stick a suggestion beside elements on a napkin (ids from look_at_napkin, 1 to 8), at most 500 characters. The drawing is not changed: the person sees your note beside those elements and adopts it or takes it away.',
    inputSchema: { type: 'object', properties: { ref: { type: 'string' }, near_elements: { type: 'array', items: { type: 'string' } }, text: { type: 'string' } }, required: ['ref', 'near_elements', 'text'] },
    run: (memberId: string, args: Record<string, unknown>) => napkins.stickNote(memberId, args),
  },
];
