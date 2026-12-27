// The napkin (手繪紙) as core hands it to the window.

export interface NapkinNote {
  id: string;
  memberId: string;
  memberName: string;
  /** The elements it is stuck beside; none of them left on the napkin: an orphan, shown in a corner. */
  anchors: string[];
  text: string;
  createdAt: string;
}

export interface NapkinSummary {
  id: string;
  title: string;
  version: number;
  savedAt: string;
  hasPicture: boolean;
  openNotes: number;
  /** Made on the whiteboard page: it takes no pictures, and the Shelf lists it with the whiteboards. */
  noPictures: boolean;
}

export interface Napkin extends NapkinSummary {
  projectId: string;
  /** Goes up on every save; a save must name the one it was drawn on. */
  revision: number;
  /** The drawing component's own scene JSON (as its "local" export writes it). */
  scene: { elements: unknown[]; appState?: Record<string, unknown>; files?: Record<string, unknown> };
  notes: NapkinNote[];
  /**
   * Made on the whiteboard page: it takes no pictures of its own. The scene never holds picture elements or picture
   * bytes; a picture goes into art references first and onto the whiteboard as a reference card.
   */
  noPictures: boolean;
}

/** A system map grown from a napkin: the side seat's proposal, kept in memory. */
export interface NapkinGrow {
  id: string;
  napkinId: string;
  cli: 'claude-code' | 'codex';
  state: 'running' | 'ready' | 'failed' | 'stopped' | 'built';
  error: string | null;
  grown: {
    name: string;
    nodes: Array<{ key: string; label: string; note: string | null }>;
    edges: Array<{ from: string; to: string; kind: string; sign: string | null }>;
  } | null;
  mapId: string | null;
}
