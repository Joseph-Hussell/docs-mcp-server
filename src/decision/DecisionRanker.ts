/**
 * Orders search results by a decision model's judgment of how well each answers
 * the query, and obtains the probability that they contain the answer.
 *
 * Two steps. The first cut grades every candidate alone with a four-level score
 * question, several requests in flight. The pick reads the best `keep` together
 * with a choice question (which source answers best) and two yes/no questions
 * (is the answer in the sources, do they answer every part of the question) in
 * one request. The first cut is skipped when there are no more candidates than
 * `keep`.
 */
import type { StoreSearchResult } from "../store/types";
import type { DecisionAnswer, DecisionClient, DecisionQuestion } from "./types";
import { DecisionResponseError } from "./types";

/**
 * The questions as measured. Changing the wording changes the results, so they
 * are constants, not settings.
 *
 * The first cut's question: how well one excerpt answers the query.
 */
export const FIRST_CUT_QUESTION: DecisionQuestion = {
  type: "score",
  instructions: "How well does the documentation excerpt answer the question?",
  levels: [
    "Unrelated to the question",
    "Same topic, but does not answer the question",
    "Answers part of the question",
    "Fully answers the question",
  ],
};
/** The instructions of the pick's choice question. */
export const PICK_INSTRUCTIONS = "Which source best answers the question?";
/** The pick's option for no source. */
export const NONE_OPTION = "none";
/** The description of {@link NONE_OPTION}. */
export const NONE_DESCRIPTION = "None of the sources answers the question";
/** The pick's yes/no question: whether the sources contain the answer. */
export const ENOUGH_QUESTION: DecisionQuestion = {
  type: "yesno",
  instructions:
    "At least one source contains the information needed to answer the question.",
  yes: "The answer is in the sources",
  no: "The answer is not in the sources",
};
/**
 * The pick's yes/no question: whether the sources answer every part of the
 * question. Reported only; nothing decides on its answer.
 */
export const COMPLETE_QUESTION: DecisionQuestion = {
  type: "yesno",
  instructions: "The sources answer every part of the question.",
  yes: "Every part is answered",
  no: "Some part is not answered",
};

/** Settings of the two steps; see the `decision` configuration section. */
export interface RankerSettings {
  /** Candidates read together in the pick. */
  keep: number;
  /** Characters of each candidate the first cut reads; 0 reads all of it. */
  firstCutChars: number;
  /** Characters of each candidate the pick reads. */
  excerptChars: number;
  /** First-cut requests in flight. */
  maxConcurrency: number;
}

/** The candidates in the decision model's order and its verdict. */
export interface RankOutcome {
  /** Every candidate, best first. */
  ordered: StoreSearchResult[];
  /** Probability that the candidates contain the information needed to answer. */
  answerProbability: number;
  /**
   * The choice probability of the candidate placed first: the probability that
   * it answers best of all read together, with `none` keeping its share. 0 with
   * no candidates. Reported only; nothing decides on it.
   */
  bestProbability: number;
  /**
   * Probability that the candidates read in the pick answer every part of the
   * question. Undefined with no candidates and when the decision model gave no
   * usable answer to {@link COMPLETE_QUESTION}. Reported only; nothing decides on it.
   */
  completeProbability?: number;
}

/** Ranks search results with a decision model. */
export class DecisionRanker {
  private readonly client: DecisionClient;
  private readonly settings: RankerSettings;

  /**
   * @param client The decision model.
   * @param settings Settings of the two steps.
   */
  constructor(client: DecisionClient, settings: RankerSettings) {
    this.client = client;
    this.settings = settings;
  }

  /**
   * Orders the candidates, best first, and reports whether they contain the answer.
   * @param query The caller's query.
   * @param candidates Search results, in search order. Each is ranked on its own;
   *   results from the same page are not merged.
   * @param signal Aborts every request; no new request starts once it is aborted.
   * @returns Every candidate, best first, the answer probability, the choice
   *   probability of the first candidate and, when the decision model answered
   *   it, the probability that every part of the question is answered.
   * @throws The client's errors, unchanged.
   */
  async rank(
    query: string,
    candidates: StoreSearchResult[],
    signal?: AbortSignal,
  ): Promise<RankOutcome> {
    if (candidates.length === 0) {
      return { ordered: [], answerProbability: 0, bestProbability: 0 };
    }
    const firstCutOrder =
      candidates.length > this.settings.keep
        ? await this.firstCut(query, candidates, signal)
        : candidates;
    const kept = firstCutOrder.slice(0, this.settings.keep);
    const rest = firstCutOrder.slice(this.settings.keep);
    const { order, ...probabilities } = await this.pick(query, kept, signal);
    return { ordered: [...order, ...rest], ...probabilities };
  }

  /** Grades each candidate alone and orders them by expected level; ties keep search order. */
  private async firstCut(
    query: string,
    candidates: StoreSearchResult[],
    signal?: AbortSignal,
  ): Promise<StoreSearchResult[]> {
    const { firstCutChars, maxConcurrency } = this.settings;
    const scores = await mapWithConcurrency(
      candidates,
      maxConcurrency,
      async (candidate) => {
        const excerpt =
          firstCutChars > 0
            ? candidate.content.slice(0, firstCutChars)
            : candidate.content;
        const answers = await this.client.decide(
          { question: query, excerpt },
          { fit: FIRST_CUT_QUESTION },
          signal,
        );
        return scoreOf(answers.fit);
      },
      signal,
    );
    return candidates
      .map((candidate, index) => ({ candidate, score: scores[index] }))
      .sort((a, b) => b.score - a.score)
      .map(({ candidate }) => candidate);
  }

  /**
   * Reads the kept candidates together; orders them by the choice probabilities
   * and returns the probability of the first, the answer probability and, when
   * the `complete` answer is usable, the probability that every part is answered.
   */
  private async pick(
    query: string,
    kept: StoreSearchResult[],
    signal?: AbortSignal,
  ): Promise<{
    order: StoreSearchResult[];
    answerProbability: number;
    bestProbability: number;
    completeProbability?: number;
  }> {
    const sources: Record<string, string> = {};
    const options: Record<string, string> = {};
    kept.forEach((candidate, index) => {
      const key = `s${index + 1}`;
      sources[key] = candidate.content.slice(0, this.settings.excerptChars);
      options[key] = `Source ${key} (${candidate.url})`;
    });
    options[NONE_OPTION] = NONE_DESCRIPTION;

    const answers = await this.client.decide(
      { question: query, sources },
      {
        best: { type: "choice", instructions: PICK_INSTRUCTIONS, options },
        enough: ENOUGH_QUESTION,
        complete: COMPLETE_QUESTION,
      },
      signal,
    );
    const best = answers.best;
    const enough = answers.enough;
    if (best.type !== "choice" || enough.type !== "yesno") {
      throw new DecisionResponseError("the pick's answers have the wrong types");
    }
    // Report-only: a missing or wrongly typed answer leaves it out, never fails the pick.
    const complete: DecisionAnswer | undefined = answers.complete;

    const ranked = kept
      .map((candidate, index) => ({
        candidate,
        probability: best.probabilities[`s${index + 1}`] ?? 0,
      }))
      .sort((a, b) => b.probability - a.probability);
    return {
      order: ranked.map(({ candidate }) => candidate),
      answerProbability: enough.probability,
      bestProbability: ranked[0]?.probability ?? 0,
      ...(complete?.type === "yesno"
        ? { completeProbability: complete.probability }
        : {}),
    };
  }
}

/** The expected level of a score answer. */
function scoreOf(answer: DecisionAnswer): number {
  if (answer.type !== "score") {
    throw new DecisionResponseError("the first cut's answer is not a score");
  }
  return answer.score;
}

/**
 * Maps `items` with at most `limit` calls of `fn` in flight, keeping the order.
 * Stops starting new calls after the first failure or once `signal` is aborted.
 */
async function mapWithConcurrency<T, R>(
  items: T[],
  limit: number,
  fn: (item: T) => Promise<R>,
  signal?: AbortSignal,
): Promise<R[]> {
  const results = new Array<R>(items.length);
  let next = 0;
  let failed = false;
  const worker = async (): Promise<void> => {
    while (!failed && next < items.length) {
      signal?.throwIfAborted();
      const index = next++;
      try {
        results[index] = await fn(items[index]);
      } catch (error) {
        failed = true;
        throw error;
      }
    }
  };
  const workers = Array.from({ length: Math.max(1, Math.min(limit, items.length)) }, () =>
    worker(),
  );
  await Promise.all(workers);
  return results;
}
