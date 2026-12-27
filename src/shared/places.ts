// Where LUDYN keeps what it makes for a project: in the user's profile, or in the project's own folder.

export type PlaceKind = 'design-doc' | 'gdd' | 'game-text' | 'art-reference' | 'skills' | 'own-tools' | 'inbox' | 'pictures' | 'team';

export interface PlaceView {
  kind: PlaceKind;
  inProject: boolean;
  /** An earlier LUDYN put it into the project, and the user has not said whether it stays. */
  earlier: boolean;
  /** The user may keep it in the project, to share it through git. */
  choosable: boolean;
  path: string;
  files: number;
  bytes: number;
  /** Files beside LUDYN's that it does not know: never moved. */
  others: string[];
}

/**
 * What is ticked beforehand when an earlier LUDYN's files are listed. Not skill cards or own tools: in the repository they
 * are how teammates have them, and moved, teammates no longer would.
 */
export const tickedFirst = (earlier: readonly PlaceView[]): PlaceKind[] => earlier.map((one) => one.kind).filter((kind) => kind !== 'skills' && kind !== 'own-tools');

export interface PlacesView {
  places: PlaceView[];
  /** Lines an earlier LUDYN added to the project's .gitignore, no longer needed once everything moved. */
  gitignore: string[];
  /** Whether copies for Codex members may be in the project; null: not asked. */
  codex: { answer: boolean | null; path: string };
}

export interface MovedPlaces {
  files: number;
  /** What stayed: it changed meanwhile, or a program has it open. */
  left: string[];
}
