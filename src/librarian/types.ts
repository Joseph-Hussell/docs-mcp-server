/**
 * Types of the answer stage: the written answer, its parts, the sources it is
 * written from, and the errors of the stage.
 */

/** How far the supplied sources answer the question. */
export type AnswerStatus = "answered" | "partial" | "not_found";

/** Every {@link AnswerStatus}, in the order the prompt lists them. */
export const ANSWER_STATUSES: readonly AnswerStatus[] = [
  "answered",
  "partial",
  "not_found",
];

/** The kind of question asked; it decides what a complete answer contains. */
export type QuestionKind =
  | "howto"
  | "concept"
  | "reference"
  | "capability"
  | "troubleshoot"
  | "compare"
  | "other";

/** Every {@link QuestionKind}, in the order the prompt lists them. */
export const QUESTION_KINDS: readonly QuestionKind[] = [
  "howto",
  "concept",
  "reference",
  "capability",
  "troubleshoot",
  "compare",
  "other",
];

/** One numbered source given to the model. */
export interface LibrarianSource {
  /** Its number, from 1; citations refer to it as `[n]`. */
  n: number;
  /** The page it comes from. */
  url: string;
  /** The text the model reads. */
  text: string;
  /**
   * The search's best-matching chunk of `text`, when the search reported one.
   * With the `match` source anchor, a long text is cut starting at it.
   */
  matchedText?: string;
}

/** A written answer, section by section. */
export interface LibrarianAnswer {
  /** How far the sources answer the question. */
  status: AnswerStatus;
  /** The kind of question. */
  kind: QuestionKind;
  /** Prose with `[n]` citations; empty for `none`. */
  answer: string;
  /** Code blocks, each with the number of the source it is copied from. */
  code: Array<{
    /** The cited source's number. */
    source: number;
    /** The block as written, including its opening and closing fence lines. */
    block: string;
  }>;
  /** Prerequisites, version notes and what is missing, one per entry. */
  caveats: string[];
  /** The cited sources. */
  sources: Array<{ n: number; url: string }>;
  /** Up to three URLs of supplied sources with more detail. */
  readMore: string[];
}

/** The generative model could not be asked: the call failed or was aborted. */
export class LibrarianUnavailableError extends Error {
  /**
   * @param message What failed, without the request's content.
   * @param options The underlying error, if any.
   */
  constructor(message: string, options?: { cause?: unknown }) {
    super(message, options);
    this.name = "LibrarianUnavailableError";
  }
}

/** The model's reply does not have the required structure. */
export class LibrarianFormatError extends Error {
  /**
   * @param message What is wrong with the reply.
   */
  constructor(message: string) {
    super(message);
    this.name = "LibrarianFormatError";
  }
}

/** The decision model found none of the answer's statements supported by the sources. */
export class LibrarianUnsupportedError extends Error {
  /**
   * @param message Why the answer was discarded.
   */
  constructor(message: string) {
    super(message);
    this.name = "LibrarianUnsupportedError";
  }
}

/**
 * The answer model cannot be created from the settings: a setting is missing or
 * invalid. The message names the setting and never contains a key.
 */
export class LibrarianConfigurationError extends Error {
  /**
   * @param message Which setting is missing or invalid.
   */
  constructor(message: string) {
    super(message);
    this.name = "LibrarianConfigurationError";
  }
}
