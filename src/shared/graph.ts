// The knowledge graph.

import type { LessonUses } from './lesson-map-layout.ts';

/** How the graph is turned when it is opened. */
export const FIRST_VIEW = { yaw: 0.6, pitch: -0.35 };

export type GraphNodeKind = 'lesson' | 'wiki' | 'mapnode' | 'topic' | 'scrap' | 'quest' | 'code';
export type GraphEdgeKind = 'topic' | 'explicit' | 'work' | 'meaning' | 'code';

export interface GraphNode {
  /** "<kind>:<id>" */
  id: string;
  kind: GraphNodeKind;
  label: string;
  /** The full text shown on the side when the node is chosen. */
  text: string;
  x: number;
  y: number;
  z: number;
  /** A lesson: the quests it was used in and what came of them. */
  uses?: LessonUses;
  /** A program file: what is in it. */
  code?: { functions: string[]; calls: Array<{ path: string; name: string }> };
  /** A folder of program files, shown as one (opened by its path). */
  folder?: { path: string; files: number };
}

export interface GraphEdge {
  from: string;
  to: string;
  kind: GraphEdgeKind;
  /** Cosine, for "close in meaning". */
  score?: number;
}

export interface KnowledgeGraph {
  projectId: string;
  nodes: GraphNode[];
  edges: GraphEdge[];
  /** There is a model, so "close in meaning" edges can exist. */
  meaningReady: boolean;
  meaningMin: number;
  meaningTop: number;
}
