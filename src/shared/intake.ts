// The brain dump's second half. Shapes shared by core and the window.

/** The kind sticker on an intake card. Only a sticker: never stored on a scrap, never filtered, grouped or sorted by. */
export type IntakeKind = 'problem' | 'request' | 'change' | 'question';
export const INTAKE_KINDS: readonly IntakeKind[] = ['problem', 'request', 'change', 'question'];

export interface IntakeTag {
  kind: 'reference' | 'number';
  text: string;
}

export type QuestionType = 'free' | 'number' | 'yes-no' | 'choice';

export interface IntakeQuestion {
  text: string;
  /** Why it is asked (設計：為什麼要問). */
  why: string;
  type: QuestionType;
  /** For a choice: the suggested answers, in the order given; all are suggestions, none is marked. */
  options: string[];
}

/** A suggestion from the side seat, shown dashed until the user applies it. */
export interface IntakeSuggestions {
  /** A kind other than the one the rules put on. */
  kind: { kind: IntakeKind; why: string } | null;
  /** A pile to put it in: an existing pile's id, or a new pile's name. */
  pile: { pileId: string | null; name: string; why: string } | null;
  /** Much like a scrap already on the bench (the sticker names that scrap). */
  alike: { scrapId: string; title: string; why: string } | null;
  /** Goes against an entry of the common ground. */
  conflict: { entryId: string; title: string; why: string } | null;
  tags: IntakeTag[];
}

export interface IntakeCard {
  title: string;
  body: string;
  sentences: number[];
  kind: IntakeKind;
  tags: IntakeTag[];
  questions: IntakeQuestion[];
  suggestions: IntakeSuggestions;
  /** The side seat named sentences that are not in the text: the user places this card by hand. */
  badSentences: boolean;
}

export type IntakeMode = 'rules' | 'seat';

export interface IntakeSplitResult {
  mode: IntakeMode;
  text: string;
  sentences: Array<{ start: number; end: number }>;
  items: IntakeCard[];
  /** Why the rules were used when a side seat was asked for (failed, stopped, not installed…). */
  fellBack: string | null;
  /** Questions dropped over the limits (3 a card, 12 in all), and choices with more than five options. */
  notes: string[];
}

/** A split by a side seat runs in the background: its state, for the window to show. */
export interface IntakeRun {
  id: string;
  projectId: string;
  state: 'running' | 'done' | 'stopped';
  cli: string;
  startedAt: string;
  result: IntakeSplitResult | null;
}

/** An answer to a question; null is "Leave it open" (還沒想好). */
export interface IntakeAnswer {
  question: string;
  why: string;
  answer: string | null;
}

/** The hand-over slip on a scrap: the words as said and the questions with their answers; made by LUDYN from those, not
 * rewritten by AI. */
export interface Handover {
  words: string;
  answers: IntakeAnswer[];
  conflict: { entryId: string; title: string } | null;
  at: string;
}
