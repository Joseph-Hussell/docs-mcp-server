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
 *
 * Tuning settings (see {@link RankerSettings}) change where excerpts are cut,
 * which candidates the pick reads and the reading mode asked for; their
 * defaults reproduce the behaviour from before they existed.
 */
import type { StoreSearchResult } from "../store/types";
import {
  type AttentionSetting,
  DECISION_DEFAULT_CONFIG,
  type ExcerptAnchor,
  type KeepRule,
} from "./config";
import { matchWindowStart } from "./matchWindow";
import type {
  DecisionAnswer,
  DecisionClient,
  DecisionQuestion,
  DecisionReadMeta,
  DecisionRequestOptions,
} from "./types";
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
  /**
   * Where the first-cut and pick excerpts are cut from. `match` starts the
   * excerpt at the candidate's `matchedText`, moved back near the end so it
   * stays full. Absent = `start`.
   */
  excerptAnchor?: ExcerptAnchor;
  /**
   * Puts a line with the page title and heading path in front of
   * each excerpt; it does not count against the excerpt's characters. Absent = false.
   */
  includeHeadings?: boolean;
  /**
   * Which candidates the pick reads and how the rest are ordered.
   * `first-cut` takes the best graded; `search` takes search order and makes no
   * first-cut request; `fused` grades as `first-cut`, then orders by the sum of
   * `1/(10 + rank)` over search rank and first-cut rank. Absent = `first-cut`.
   */
  keepRule?: KeepRule;
  /** Reading mode asked for in first-cut requests; `""` (absent) asks for none. */
  firstCutAttention?: AttentionSetting;
  /** Reading mode asked for in pick requests; `""` (absent) asks for none. */
  pickAttention?: AttentionSetting;
  /**
   * When not `""`, the pick is split into two requests started
   * together over the same state: the choice alone, read in `pickAttention`,
   * and the two yes/no questions, read in this mode. `""` (absent) asks all
   * three in one request.
   */
  verdictAttention?: AttentionSetting;
}

/** The tuning settings as the ranker applied them, for the trace. */
export interface RankTraceSettings {
  excerptAnchor: ExcerptAnchor;
  includeHeadings: boolean;
  keepRule: KeepRule;
  firstCutAttention: AttentionSetting;
  pickAttention: AttentionSetting;
  verdictAttention: AttentionSetting;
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
  /**
   * What each step did; set whenever there are candidates. Diagnostics only,
   * nothing decides on it.
   */
  trace?: RankTrace;
}

/** The first cut's requests, as the server reported them. */
export interface FirstCutTrace {
  /** First-cut requests made; 0 when the first cut was skipped. */
  requests: number;
  /** Sum of the input tokens the server reported for them. */
  inputTokens: number;
  /** Requests whose input the server shortened. */
  shortened: number;
}

/** The pick's yes/no request when the pick is split, as the server reported it. */
export interface VerdictTrace {
  inputTokens?: number;
  processedTokens?: number;
  /** The reading mode the server reported. */
  attentionMode?: string;
  /** Wall time of the request as the client measured it (ms). */
  latencyMs?: number;
}

/**
 * The pick's request, as the server reported it. When the pick is split, the
 * token, mode and latency fields describe the choice request and `verdict` the
 * yes/no request.
 */
export interface PickTrace {
  inputTokens?: number;
  processedTokens?: number;
  /** Whether the server shortened the input of the request holding the choice. */
  shortened: boolean;
  /** The reading mode the server reported for the request holding the choice. */
  attentionMode?: string;
  /** The probability of the `none` option. */
  noneProbability?: number;
  /** Wall time of the request holding the choice as the client measured it (ms). */
  latencyMs?: number;
  /** The yes/no request; present only when the pick is split (`verdictAttention`). */
  verdict?: VerdictTrace;
}

/** What the ranker did with one candidate. */
export interface CandidateTrace {
  /** The first cut's expected score; undefined when the first cut was skipped. */
  firstCutScore?: number;
  /** 1-based position after the first-cut ordering (search order when skipped). */
  firstCutRank: number;
  /**
   * 1-based position in the order the pick's candidates were chosen from: the
   * first-cut rank for `first-cut`, the search rank for `search`, the fused rank
   * for `fused`.
   */
  keepRank: number;
  /** Whether the candidate was read in the pick. */
  kept: boolean;
  /** The pick's probability for the candidate's option; undefined when not kept. */
  pickProbability?: number;
  /** Whether its excerpts were cut at the matched text (`match` anchor, text found). */
  anchored: boolean;
  /** Characters of the candidate's content. */
  contentChars: number;
}

/** What one {@link DecisionRanker.rank} call did, step by step. */
export interface RankTrace {
  /** The tuning settings applied. */
  settings: RankTraceSettings;
  /** Wall time of each step (ms); 0 for a step that did not run. */
  ms: { firstCut: number; pick: number };
  firstCut: FirstCutTrace;
  /** Absent when no pick request was made. */
  pick?: PickTrace;
  /** One entry per candidate, in the order the candidates were given. */
  candidates: CandidateTrace[];
}

/** {@link RankerSettings} with every tuning setting filled in. */
type ResolvedSettings = Required<RankerSettings>;

/** The excerpts of one candidate. */
interface Excerpts {
  firstCut: string;
  pick: string;
  /** Whether they were cut at the matched text. */
  anchored: boolean;
}

/** The choice of one read of the pick, of the expected type. */
interface ChoiceRead {
  best: Extract<DecisionAnswer, { type: "choice" }>;
  /** What the server reported about the request holding the choice. */
  meta: DecisionReadMeta | undefined;
}

/** The yes/no answers of the pick, `enough` of the expected type. */
interface VerdictRead {
  enough: Extract<DecisionAnswer, { type: "yesno" }>;
  complete: DecisionAnswer | undefined;
}

/** One read of the pick, with answers of the expected types. */
interface PickRead extends ChoiceRead, VerdictRead {
  /** What the server reported about the yes/no request when the pick is split. */
  verdictMeta?: DecisionReadMeta;
}

/** The choice question of the pick over `options`. */
function choiceQuestion(options: Record<string, string>): DecisionQuestion {
  return { type: "choice", instructions: PICK_INSTRUCTIONS, options };
}

/** Ranks search results with a decision model. */
export class DecisionRanker {
  private readonly client: DecisionClient;
  private readonly settings: ResolvedSettings;

  /**
   * @param client The decision model.
   * @param settings Settings of the two steps; absent tuning settings take
   *   their defaults, which reproduce the behaviour from before they existed.
   */
  constructor(client: DecisionClient, settings: RankerSettings) {
    this.client = client;
    const defaults = DECISION_DEFAULT_CONFIG;
    this.settings = {
      keep: settings.keep,
      firstCutChars: settings.firstCutChars,
      excerptChars: settings.excerptChars,
      maxConcurrency: settings.maxConcurrency,
      excerptAnchor: settings.excerptAnchor ?? defaults.excerptAnchor,
      includeHeadings: settings.includeHeadings ?? defaults.includeHeadings,
      keepRule: settings.keepRule ?? defaults.keepRule,
      firstCutAttention: settings.firstCutAttention ?? defaults.firstCutAttention,
      pickAttention: settings.pickAttention ?? defaults.pickAttention,
      verdictAttention: settings.verdictAttention ?? defaults.verdictAttention,
    };
  }

  /**
   * Orders the candidates, best first, and reports whether they contain the answer.
   * @param query The caller's query.
   * @param candidates Search results, in search order. Each is ranked on its own;
   *   results from the same page are not merged.
   * @param signal Aborts every request; no new request starts once it is aborted.
   * @returns Every candidate, best first, the answer probability, the choice
   *   probability of the first candidate and, when the decision model answered
   *   it, the probability that every part of the question is answered, and a
   *   trace of both steps when there are candidates.
   * @throws The client's errors, unchanged.
   */
  async rank(
    query: string,
    candidates: StoreSearchResult[],
    signal?: AbortSignal,
  ): Promise<RankOutcome> {
    if (candidates.length === 0) {
      // Nothing to trace: no request is made.
      return { ordered: [], answerProbability: 0, bestProbability: 0 };
    }
    const { keep, keepRule } = this.settings;
    const excerpts = candidates.map((candidate) => this.excerpts(candidate));
    const firstCutTrace: FirstCutTrace = { requests: 0, inputTokens: 0, shortened: 0 };
    const firstCutStarted = performance.now();
    // Indices into `candidates`, in first-cut order, and the score of each candidate.
    const { order: firstCutIndices, scores } =
      keepRule !== "search" && candidates.length > keep
        ? await this.firstCut(
            query,
            excerpts.map((excerpt) => excerpt.firstCut),
            firstCutTrace,
            signal,
          )
        : { order: candidates.map((_, index) => index), scores: undefined };
    const firstCutMs = elapsed(firstCutStarted);
    // The order the pick's candidates are chosen from.
    const keepOrder =
      keepRule === "fused" && scores !== undefined
        ? fusedOrder(firstCutIndices)
        : firstCutIndices;
    const kept = keepOrder.slice(0, keep);
    const rest = keepOrder.slice(keep);

    const pickStarted = performance.now();
    const { order, pickTrace, keptProbabilities, ...probabilities } = await this.pick(
      query,
      kept.map((index) => candidates[index]),
      kept.map((index) => excerpts[index].pick),
      signal,
    );
    const pickMs = elapsed(pickStarted);

    const firstCutRanks = ranksOf(firstCutIndices);
    const keepRanks = ranksOf(keepOrder);
    const keptPositions = new Map(kept.map((index, position) => [index, position]));
    const candidateTraces = candidates.map((candidate, index): CandidateTrace => {
      const score = scores?.[index];
      const position = keptPositions.get(index);
      const pickProbability =
        position === undefined ? undefined : keptProbabilities[position];
      return {
        ...(score === undefined ? {} : { firstCutScore: score }),
        firstCutRank: firstCutRanks[index],
        keepRank: keepRanks[index],
        kept: position !== undefined,
        ...(pickProbability === undefined ? {} : { pickProbability }),
        anchored: excerpts[index].anchored,
        contentChars: candidate.content.length,
      };
    });
    const s = this.settings;
    return {
      ordered: [...order, ...rest.map((index) => candidates[index])],
      ...probabilities,
      trace: {
        settings: {
          excerptAnchor: s.excerptAnchor,
          includeHeadings: s.includeHeadings,
          keepRule: s.keepRule,
          firstCutAttention: s.firstCutAttention,
          pickAttention: s.pickAttention,
          verdictAttention: s.verdictAttention,
        },
        ms: { firstCut: firstCutMs, pick: pickMs },
        firstCut: firstCutTrace,
        pick: pickTrace,
        candidates: candidateTraces,
      },
    };
  }

  /** The first-cut and pick excerpts of one candidate. */
  private excerpts(candidate: StoreSearchResult): Excerpts {
    const { excerptAnchor, includeHeadings, firstCutChars, excerptChars } = this.settings;
    const prefix = includeHeadings ? headingLine(candidate) : "";
    const matchAt =
      excerptAnchor === "match" && candidate.matchedText !== undefined
        ? candidate.content.indexOf(candidate.matchedText)
        : -1;
    return {
      firstCut:
        prefix + cutExcerpt(candidate, firstCutChars, excerptAnchor, matchAt, true),
      pick: prefix + cutExcerpt(candidate, excerptChars, excerptAnchor, matchAt, false),
      anchored: matchAt >= 0,
    };
  }

  /**
   * Grades each excerpt alone with the decision model and orders them by
   * score, highest first; ties keep search order. Returns the order as indices
   * into `excerpts` and the score of each, and counts the requests and their
   * tokens in `trace`.
   */
  private async firstCut(
    query: string,
    excerpts: string[],
    trace: FirstCutTrace,
    signal?: AbortSignal,
  ): Promise<{ order: number[]; scores: number[] }> {
    const scores = await this.decisionScores(query, excerpts, trace, signal);
    const order = excerpts
      .map((_, index) => ({ index, score: scores[index] }))
      .sort((a, b) => b.score - a.score)
      .map(({ index }) => index);
    return { order, scores };
  }

  /** The decision model's expected level of each excerpt, graded alone. */
  private async decisionScores(
    query: string,
    excerpts: string[],
    trace: FirstCutTrace,
    signal?: AbortSignal,
  ): Promise<number[]> {
    const { maxConcurrency, firstCutAttention } = this.settings;
    const onMeta = (meta: DecisionReadMeta): void => {
      trace.inputTokens += meta.inputTokens ?? 0;
      if (meta.shortened) {
        trace.shortened++;
      }
    };
    const requestOptions: DecisionRequestOptions = {
      onMeta,
      ...attention(firstCutAttention),
    };
    return mapWithConcurrency(
      excerpts,
      maxConcurrency,
      async (excerpt) => {
        trace.requests++;
        const answers = await this.client.decide(
          { question: query, excerpt },
          { fit: FIRST_CUT_QUESTION },
          signal,
          requestOptions,
        );
        return scoreOf(answers.fit);
      },
      signal,
    );
  }

  /**
   * Reads the kept candidates together; orders them by the choice
   * probabilities and returns the probability of the first, the answer
   * probability and, when the `complete` answer is usable, the probability that
   * every part is answered; also the choice probability of each kept candidate,
   * in the order given, and what the server reported about the requests.
   */
  private async pick(
    query: string,
    kept: StoreSearchResult[],
    excerpts: string[],
    signal?: AbortSignal,
  ): Promise<{
    order: StoreSearchResult[];
    answerProbability: number;
    bestProbability: number;
    completeProbability?: number;
    pickTrace: PickTrace;
    keptProbabilities: Array<number | undefined>;
  }> {
    const keys = kept.map((_, index) => `s${index + 1}`);
    const sources: Record<string, string> = {};
    const options: Record<string, string> = {};
    keys.forEach((key, index) => {
      sources[key] = excerpts[index];
      options[key] = `Source ${key} (${kept[index].url})`;
    });
    options[NONE_OPTION] = NONE_DESCRIPTION;
    const state = { question: query, sources };

    const split = this.settings.verdictAttention !== "";
    const read = split
      ? await this.readSplitPick(state, options, signal)
      : await this.readPick(state, options, signal);
    const probabilities = read.best.probabilities;

    const ranked = kept
      .map((candidate, index) => ({
        candidate,
        probability: probabilities[`s${index + 1}`] ?? 0,
      }))
      .sort((a, b) => b.probability - a.probability);
    const noneProbability = probabilities[NONE_OPTION];
    const { meta } = read;
    const pickTrace: PickTrace = {
      ...(meta?.inputTokens === undefined ? {} : { inputTokens: meta.inputTokens }),
      ...(meta?.processedTokens === undefined
        ? {}
        : { processedTokens: meta.processedTokens }),
      shortened: meta?.shortened === true,
      ...(meta?.attentionMode === undefined ? {} : { attentionMode: meta.attentionMode }),
      ...(noneProbability === undefined ? {} : { noneProbability }),
      ...(meta?.latencyMs === undefined ? {} : { latencyMs: meta.latencyMs }),
      ...(split ? { verdict: verdictTrace(read.verdictMeta) } : {}),
    };
    const complete = read.complete;
    return {
      order: ranked.map(({ candidate }) => candidate),
      answerProbability: read.enough.probability,
      bestProbability: ranked[0]?.probability ?? 0,
      ...(complete?.type === "yesno"
        ? { completeProbability: complete.probability }
        : {}),
      pickTrace,
      keptProbabilities: keys.map((key) => probabilities[key]),
    };
  }

  /** One pick request: the choice and both yes/no questions about `state`. */
  private async readPick(
    state: unknown,
    options: Record<string, string>,
    signal?: AbortSignal,
  ): Promise<PickRead> {
    let meta: DecisionReadMeta | undefined;
    const answers = await this.client.decide(
      state,
      {
        best: choiceQuestion(options),
        enough: ENOUGH_QUESTION,
        complete: COMPLETE_QUESTION,
      },
      signal,
      {
        onMeta: (reported) => {
          meta = reported;
        },
        ...attention(this.settings.pickAttention),
      },
    );
    const best = answers.best;
    const enough = answers.enough;
    if (best.type !== "choice" || enough.type !== "yesno") {
      throw new DecisionResponseError("the pick's answers have the wrong types");
    }
    // Report-only: a missing or wrongly typed answer leaves it out, never fails the pick.
    const complete: DecisionAnswer | undefined = answers.complete;
    return { best, enough, complete, meta };
  }

  /**
   * The split pick: the choice alone in `pickAttention` and the two yes/no
   * questions in `verdictAttention`, both started at once over the same state.
   * Either failing fails the pick, as the one request does.
   */
  private async readSplitPick(
    state: unknown,
    options: Record<string, string>,
    signal?: AbortSignal,
  ): Promise<PickRead> {
    const [choice, verdict] = await Promise.all([
      this.readChoice(state, options, signal),
      this.readVerdict(state, signal),
    ]);
    return { ...choice, ...verdict };
  }

  /** One request holding the choice question alone, read in `pickAttention`. */
  private async readChoice(
    state: unknown,
    options: Record<string, string>,
    signal?: AbortSignal,
  ): Promise<ChoiceRead> {
    let meta: DecisionReadMeta | undefined;
    const answers = await this.client.decide(
      state,
      { best: choiceQuestion(options) },
      signal,
      {
        onMeta: (reported) => {
          meta = reported;
        },
        ...attention(this.settings.pickAttention),
      },
    );
    const best = answers.best;
    if (best.type !== "choice") {
      throw new DecisionResponseError("the pick's answers have the wrong types");
    }
    return { best, meta };
  }

  /** One request holding the two yes/no questions, read in `verdictAttention`. */
  private async readVerdict(
    state: unknown,
    signal?: AbortSignal,
  ): Promise<VerdictRead & { verdictMeta: DecisionReadMeta | undefined }> {
    let verdictMeta: DecisionReadMeta | undefined;
    const answers = await this.client.decide(
      state,
      { enough: ENOUGH_QUESTION, complete: COMPLETE_QUESTION },
      signal,
      {
        onMeta: (reported) => {
          verdictMeta = reported;
        },
        ...attention(this.settings.verdictAttention),
      },
    );
    const enough = answers.enough;
    if (enough.type !== "yesno") {
      throw new DecisionResponseError("the pick's answers have the wrong types");
    }
    // Report-only, as in the one request.
    const complete: DecisionAnswer | undefined = answers.complete;
    return { enough, complete, verdictMeta };
  }
}

/** The trace of the split pick's yes/no request, from what the server reported. */
function verdictTrace(meta: DecisionReadMeta | undefined): VerdictTrace {
  return {
    ...(meta?.inputTokens === undefined ? {} : { inputTokens: meta.inputTokens }),
    ...(meta?.processedTokens === undefined
      ? {}
      : { processedTokens: meta.processedTokens }),
    ...(meta?.attentionMode === undefined ? {} : { attentionMode: meta.attentionMode }),
    ...(meta?.latencyMs === undefined ? {} : { latencyMs: meta.latencyMs }),
  };
}

/** The reading mode to put in a request's options; none for `""`. */
function attention(
  setting: AttentionSetting,
): Pick<DecisionRequestOptions, "attentionMode"> {
  return setting === "" ? {} : { attentionMode: setting };
}

/**
 * An excerpt of at most `budget` characters (the whole content when `budget` is
 * 0 or the content is no longer). With the `match` anchor and the matched text
 * found at `matchAt`, the excerpt starts there, moved back so it stays full near
 * the end; with the text not found, the first cut reads the matched text itself
 * (`useMatchedText`) and the pick the start of the content.
 */
function cutExcerpt(
  candidate: StoreSearchResult,
  budget: number,
  anchor: ExcerptAnchor,
  matchAt: number,
  useMatchedText: boolean,
): string {
  const { content } = candidate;
  if (budget <= 0 || content.length <= budget) {
    return content;
  }
  if (anchor === "match") {
    if (matchAt >= 0) {
      const start = matchWindowStart(content.length, matchAt, budget);
      return content.slice(start, start + budget);
    }
    if (useMatchedText && candidate.matchedText !== undefined) {
      return candidate.matchedText.slice(0, budget);
    }
  }
  return content.slice(0, budget);
}

/**
 * The line put in front of an excerpt with `includeHeadings`:
 * `[<title> > <heading path>]` and a newline, from the parts that exist; the
 * last heading is left out when it repeats the title. Empty with neither.
 */
function headingLine(candidate: StoreSearchResult): string {
  const title =
    candidate.title !== undefined && candidate.title !== "" ? candidate.title : undefined;
  let path = candidate.headingPath ?? [];
  if (title !== undefined && path.length > 0 && path[path.length - 1] === title) {
    path = path.slice(0, -1);
  }
  const parts = title === undefined ? path : [title, ...path];
  return parts.length === 0 ? "" : `[${parts.join(" > ")}]\n`;
}

/**
 * Orders the candidates by `1/(10 + search rank) + 1/(10 + first-cut rank)`,
 * highest first, ties by search rank. `firstCutIndices` lists the candidates'
 * indices (their search ranks minus one) in first-cut order.
 */
function fusedOrder(firstCutIndices: number[]): number[] {
  const firstCutRanks = ranksOf(firstCutIndices);
  return firstCutRanks
    .map((firstCutRank, index) => ({
      index,
      fused: 1 / (10 + index + 1) + 1 / (10 + firstCutRank),
    }))
    .sort((a, b) => b.fused - a.fused || a.index - b.index)
    .map(({ index }) => index);
}

/** The 1-based position of each index in `order`, by index. */
function ranksOf(order: number[]): number[] {
  const ranks = new Array<number>(order.length);
  order.forEach((index, position) => {
    ranks[index] = position + 1;
  });
  return ranks;
}

/** Milliseconds since `started`, a `performance.now()` reading, rounded. */
function elapsed(started: number): number {
  return Math.round(performance.now() - started);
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
