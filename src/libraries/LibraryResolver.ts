/**
 * Chooses the library a `search_docs` query is about, with the decision model.
 *
 * One question offers up to `libraries.optionsPerQuestion` indexed libraries
 * together with the reference names (well-known libraries that are never
 * searched), in name order, plus "none". With more libraries, the libraries
 * are split into groups asked in parallel, each with the reference names; the
 * picks that are indexed libraries go to the next round, and the last round is
 * one question, whose pick and probability are the result. Only an indexed
 * library picked at or above `libraries.confidenceThreshold` is searched: the
 * resolution otherwise lists candidates instead of guessing, or says that the
 * question is about a reference name that is not indexed.
 */
import type {
  DecisionStage,
  StageOutcome,
  StageOutcomeListener,
} from "../decision/RankedSearchTool";
import {
  type DecisionQuestion,
  DecisionResponseError,
  DecisionUnavailableError,
} from "../decision/types";
import { logger } from "../utils/logger";
import type { LibrariesSettings } from "./config";
import {
  compareLibraryNames,
  type LibraryDirectory,
  type LibraryInfo,
} from "./LibraryDirectory";
import { referenceNamesFor } from "./referenceNames";

/** A library listed when none was chosen. */
export interface LibraryCandidate {
  /** The name as stored. */
  name: string;
  /** The description; `""` when there is none. */
  description: string;
  /** The decision model's probability, when the candidate comes from its last question. */
  probability?: number;
}

/** The result of choosing the library for a query. */
export type LibraryResolution =
  | { kind: "chosen"; library: string; probability: number }
  | { kind: "none"; reason: string; candidates: LibraryCandidate[] };

/** The question's name in the request. */
const QUESTION_NAME = "library";

/** What the question asks. */
const INSTRUCTIONS = "Which library's documentation is the question about?";

/** The key and text of the option that no library fits. */
const NONE_KEY = "none";
const NONE_TEXT = "None of these, or the question does not say";

/** Why no library was chosen. */
const REASONS = {
  noStage: "no library was named",
  noneFits: "the question does not say which library it is about",
  failed: "no library was named and the decision model did not answer",
  nothingIndexed: "no library is indexed",
};

/** The choice of the library did not finish within its deadline. */
class DeadlineExceededError extends Error {
  constructor(timeoutMs: number) {
    super(`the decision model did not choose a library within ${timeoutMs} ms`);
    this.name = "DeadlineExceededError";
  }
}

/** An option of a question: an indexed library or a reference name. */
type Option =
  | { kind: "library"; name: string; library: LibraryInfo }
  | { kind: "reference"; name: string };

/**
 * One answered question: the picked option, or `null` for none, its
 * probability, and the probability of every indexed library offered.
 */
interface QuestionResult {
  pick: Option | null;
  probability: number;
  options: Array<{ library: LibraryInfo; probability: number }>;
}

/** Chooses the library of a query, or explains why none was chosen. */
export class LibraryResolver {
  private readonly directory: LibraryDirectory;
  private readonly getStage: () => DecisionStage | null;
  private readonly settings: LibrariesSettings;
  private readonly onOutcome: StageOutcomeListener<DecisionStage> | undefined;

  /**
   * @param directory The indexed libraries with descriptions.
   * @param getStage Returns the current decision stage, or `null` when no
   *   decision model is configured. Called once per resolution.
   * @param settings The `libraries` section.
   * @param onOutcome Told once per resolution that asked the decision model,
   *   with the stage used, whether the model answered. An error it throws is
   *   logged and ignored.
   */
  constructor(
    directory: LibraryDirectory,
    getStage: () => DecisionStage | null,
    settings: LibrariesSettings,
    onOutcome?: StageOutcomeListener<DecisionStage>,
  ) {
    this.directory = directory;
    this.getStage = getStage;
    this.settings = settings;
    this.onOutcome = onOutcome;
  }

  /**
   * Chooses the library the query is about.
   * @param query The search query.
   * @returns The chosen library and the probability of the pick, or the reason
   *   no library was chosen and the libraries that may fit.
   * @throws Whatever `directory.list` throws; never because of the decision model.
   */
  async resolve(query: string): Promise<LibraryResolution> {
    const libraries = await this.directory.list();
    const resolution = await this.choose(query, libraries);
    if (resolution.kind === "chosen") {
      logger.info(
        `📚 Chose library ${resolution.library} (${resolution.probability.toFixed(2)}) for the query`,
      );
    } else {
      logger.info(`📚 Chose no library for the query: ${resolution.reason}`);
    }
    return resolution;
  }

  /** The resolution, without logging it. */
  private async choose(
    query: string,
    libraries: LibraryInfo[],
  ): Promise<LibraryResolution> {
    if (libraries.length === 0) {
      return { kind: "none", reason: REASONS.nothingIndexed, candidates: [] };
    }
    const stage = this.getStage();
    if (stage === null) {
      return this.byWords(REASONS.noStage, query, libraries);
    }

    let last: QuestionResult | null;
    try {
      last = await this.askWithDeadline(stage, query, libraries);
    } catch (error) {
      const reason = describeFailure(error);
      logger.warn(`⚠️  Choosing the library failed: ${reason}`);
      logger.debug(`Library choice error: ${String(error)}`);
      this.report({ ok: false, reason }, stage);
      return this.byWords(REASONS.failed, query, libraries);
    }
    this.report({ ok: true }, stage);

    if (last === null) {
      return this.byWords(REASONS.noneFits, query, libraries);
    }
    const candidates = [...last.options]
      .sort(
        (a, b) =>
          b.probability - a.probability ||
          compareLibraryNames(a.library.name, b.library.name),
      )
      .slice(0, this.settings.candidateLimit)
      .map(({ library, probability }) => ({
        name: library.name,
        description: library.description,
        probability,
      }));
    const sure = last.probability >= this.settings.confidenceThreshold;
    if (last.pick === null || (last.pick.kind === "reference" && !sure)) {
      return { kind: "none", reason: REASONS.noneFits, candidates };
    }
    if (last.pick.kind === "reference") {
      return {
        kind: "none",
        reason: `the question appears to be about ${last.pick.name}, which is not indexed`,
        candidates,
      };
    }
    if (!sure) {
      return {
        kind: "none",
        reason: `the question does not clearly identify one library (closest: ${last.pick.name}, ${last.probability.toFixed(2)})`,
        candidates,
      };
    }
    return { kind: "chosen", library: last.pick.name, probability: last.probability };
  }

  /**
   * Runs the rounds under the deadline.
   * @returns The last question's result, or `null` when no question of a round
   *   picked an indexed library.
   */
  private async askWithDeadline(
    stage: DecisionStage,
    query: string,
    libraries: LibraryInfo[],
  ): Promise<QuestionResult | null> {
    const { timeoutMs } = this.settings;
    const controller = new AbortController();
    let timer: NodeJS.Timeout | undefined;
    const deadline = new Promise<never>((_, reject) => {
      timer = setTimeout(() => {
        const error = new DeadlineExceededError(timeoutMs);
        reject(error);
        controller.abort(error);
      }, timeoutMs);
    });
    try {
      return await Promise.race([
        this.rounds(stage, query, libraries, controller.signal),
        deadline,
      ]);
    } finally {
      clearTimeout(timer);
      // Cancels requests still in flight after a failure; harmless after success.
      controller.abort();
    }
  }

  /**
   * Asks rounds of questions until one question holds every remaining library.
   * @returns The last question's result, or `null` when no question of a round
   *   picked an indexed library.
   */
  private async rounds(
    stage: DecisionStage,
    query: string,
    libraries: LibraryInfo[],
    signal: AbortSignal,
  ): Promise<QuestionResult | null> {
    const size = this.settings.optionsPerQuestion;
    const references = referenceNamesFor(libraries.map((library) => library.name));
    let remaining = [...libraries].sort((a, b) => compareLibraryNames(a.name, b.name));
    while (remaining.length > size) {
      const groups: LibraryInfo[][] = [];
      for (let start = 0; start < remaining.length; start += size) {
        groups.push(remaining.slice(start, start + size));
      }
      const answers = await Promise.all(
        groups.map((group) => ask(stage, query, group, references, signal)),
      );
      const picks = new Map<string, LibraryInfo>();
      for (const { pick } of answers) {
        if (pick?.kind === "library") picks.set(pick.name, pick.library);
      }
      if (picks.size === 0) {
        return null;
      }
      remaining = [...picks.values()].sort((a, b) => compareLibraryNames(a.name, b.name));
    }
    return ask(stage, query, remaining, references, signal);
  }

  /** A `none` resolution with the libraries that share the most words with the query. */
  private byWords(
    reason: string,
    query: string,
    libraries: LibraryInfo[],
  ): LibraryResolution {
    return {
      kind: "none",
      reason,
      candidates: candidatesBySharedWords(query, libraries, this.settings.candidateLimit),
    };
  }

  /** Passes an outcome to the listener; a throwing listener never breaks the search. */
  private report(outcome: StageOutcome, stage: DecisionStage): void {
    try {
      this.onOutcome?.(outcome, stage);
    } catch (error) {
      logger.debug(`Library choice outcome listener failed: ${String(error)}`);
    }
  }
}

/**
 * Orders libraries by how many distinct words of the query (three or more
 * letters or digits) occur in their name or description, then by name.
 * Libraries that share no word come last, so a list is shown whenever
 * libraries exist.
 * @param query The search query.
 * @param libraries The indexed libraries.
 * @param limit The most candidates to return.
 * @returns At most `limit` candidates, without probabilities.
 */
function candidatesBySharedWords(
  query: string,
  libraries: LibraryInfo[],
  limit: number,
): LibraryCandidate[] {
  const words = [...new Set(query.toLowerCase().match(/[\p{L}\p{N}]{3,}/gu) ?? [])];
  return libraries
    .map((library) => {
      const text = `${library.name} ${library.description}`.toLowerCase();
      const score = words.filter((word) => text.includes(word)).length;
      return { library, score };
    })
    .sort(
      (a, b) => b.score - a.score || compareLibraryNames(a.library.name, b.library.name),
    )
    .slice(0, limit)
    .map(({ library }) => ({ name: library.name, description: library.description }));
}

/**
 * Asks one question about `group` and the reference names, merged in name
 * order with keys `l1`, `l2`, …
 */
async function ask(
  stage: DecisionStage,
  query: string,
  group: LibraryInfo[],
  references: string[],
  signal: AbortSignal,
): Promise<QuestionResult> {
  const merged: Option[] = [
    ...group.map((library): Option => ({ kind: "library", name: library.name, library })),
    ...references.map((name): Option => ({ kind: "reference", name })),
  ].sort((a, b) => compareLibraryNames(a.name, b.name));
  const byKey = new Map<string, Option>();
  const options: Record<string, string> = {};
  merged.forEach((option, index) => {
    const key = `l${index + 1}`;
    byKey.set(key, option);
    options[key] =
      option.kind === "library" && option.library.description !== ""
        ? `${option.name}: ${option.library.description}`
        : option.name;
  });
  options[NONE_KEY] = NONE_TEXT;
  const question: DecisionQuestion = {
    type: "choice",
    instructions: INSTRUCTIONS,
    options,
  };

  const answers = await stage.client.decide(
    { question: query },
    { [QUESTION_NAME]: question },
    signal,
  );
  const answer = answers[QUESTION_NAME];
  if (answer?.type !== "choice") {
    throw new DecisionResponseError("the answer to the library question is not a choice");
  }
  const probabilityOf = (key: string) => answer.probabilities[key] ?? 0;
  const pick = answer.choice === NONE_KEY ? null : byKey.get(answer.choice);
  if (pick === undefined) {
    throw new DecisionResponseError(
      `the library question was answered with an unknown option (${answer.choice})`,
    );
  }
  return {
    pick,
    probability: probabilityOf(answer.choice),
    options: [...byKey.entries()].flatMap(([key, option]) =>
      option.kind === "library"
        ? [{ library: option.library, probability: probabilityOf(key) }]
        : [],
    ),
  };
}

/** The reason for a failure of the choice, without the query. */
function describeFailure(error: unknown): string {
  if (
    error instanceof DeadlineExceededError ||
    error instanceof DecisionUnavailableError
  ) {
    return error.message;
  }
  if (error instanceof DecisionResponseError) {
    return `the decision model's answer was unusable (${error.message})`;
  }
  return "choosing the library failed unexpectedly";
}
