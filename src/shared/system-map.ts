// System maps as the API answers them (src/core/knowledge/system-maps.ts; docs/api/knowledge.md).

export interface SystemMapSummary {
  id: string;
  name: string;
  version: number;
  nodes: number;
  proposals: number;
  /** Set for a board under a node of another map (reached from that node). */
  parentMapId: string | null;
  /** Reference cards on it, and its napkin cards (the Shelf's list of whiteboards). */
  refCards: number;
  /** Where its nodes stand (at most 60), for the list's small drawing of it. */
  outline: Array<{ x: number; y: number; kind: string }>;
  napkinCards: Array<{ napkinId: string; title: string }>;
}

/** A card on a whiteboard: what the window draws of the reference or napkin it points at. */
export type SystemMapCard =
  | {
      kind: 'ref';
      /** Deleted from art references: the card keeps its place and only its source. */
      removed: boolean;
      name: string;
      /** The art board it is on (opened by 在美術參考打開). */
      boardId: string;
      boardName: string;
      site: string;
      take: string;
      origin: 'computer' | 'web' | '';
      sourceUnknown: boolean;
      /** The picture can be drawn (by the reference's id). */
      picture: boolean;
      /** The web address or site's name ('' for one from this computer or with no address). */
      source: string;
      noAi: boolean;
    }
  | { kind: 'napkin'; title: string; picture: boolean; removed: boolean; pile: string; takesPictures: boolean };

export interface SystemMapNode {
  id: string;
  label: string;
  tag: string;
  topicId: string | null;
  paths: string[];
  note: string;
  pinned: boolean;
  x: number | null;
  y: number | null;
  createdBy: 'user' | 'member';
  /** Changed by a member within 24 hours. */
  glow: boolean;
  pathMissing: boolean;
  /** A node, a sticky note or a text (priority 3-1); a reference card or a napkin card (the whiteboard page). */
  kind: 'node' | 'sticky' | 'text' | 'ref' | 'napkin';
  groupId: string | null;
  /** The board under it. */
  childMapId: string | null;
  /** How it is drawn (batch 2): a box, a rounded pill or a diamond. */
  shape: 'box' | 'round' | 'diamond' | 'card';
  /** The icon card's picture: one of LUDYN's sticker shapes (batch 2 rest). */
  icon: string | null;
  /** A member's sticky, not adopted yet. */
  suggested: boolean;
  /** The member who made it (empty when the person did, or the member has left). */
  byName: string;
  talk: { count: number; for: number; against: number };
  /** A reference card's reference, a napkin card's napkin; the scrap a node links to (second batch). */
  refId: string | null;
  napkinId: string | null;
  scrapId: string | null;
  /** The scrap a node links to: its title, gone when deleted, merged or not in this project; who linked it. */
  scrap: { title: string; gone: boolean; byMember: boolean } | null;
  card: SystemMapCard | null;
}

export interface SystemMapEdge {
  id: string;
  from: string;
  to: string;
  label: string;
  tag: string;
  createdBy: 'user' | 'member';
  glow: boolean;
  /** Flow (what comes next) or influence (what affects what, with its sign). */
  kind: 'flow' | 'influence';
  sign: '' | '+' | '-';
  /** How far it bends from the straight line, in pixels to its left (negative: to its right). */
  bend: number;
}

export interface SystemMapGroup {
  id: string;
  label: string;
  collapsed: boolean;
}

export interface SystemMap {
  id: string;
  projectId: string;
  name: string;
  version: number;
  nodes: SystemMapNode[];
  edges: SystemMapEdge[];
  groups: SystemMapGroup[];
  /** The boards above this one, top first (the breadcrumb). */
  parents: Array<{ mapId: string; name: string; nodeId: string }>;
  proposals: Array<{ id: string; ops: Array<Record<string, unknown> & { op: string }>; why: string; memberName: string; at: string; changes: 'node' | 'term' | 'scrap' }>;
  terms: SystemMapTerm[];
}

export interface SystemMapTerm {
  id: string;
  word: string;
  meaning: string;
  createdBy: 'user' | 'member';
}

/** Talk and votes on a node (batch 2 rest). */
export interface MapNodeTalk {
  nodeId: string;
  items: Array<{ id: string; authorKind: 'user' | 'member'; authorName: string; text: string; at: string }>;
  votes: Array<{ voterKind: 'user' | 'member'; voterName: string; vote: 'for' | 'against' }>;
}

export interface SystemMapChange {
  id: string;
  version: number;
  authorKind: 'user' | 'member';
  authorName: string;
  ops: Array<Record<string, unknown> & { op: string }>;
  why: string;
  at: string;
  reverted: boolean;
}
