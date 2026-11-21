/**
 * Turns one question and its numbered sources into one checked, written answer.
 *
 * With a decision model, the kind of question is classified first and passed to
 * the answer model, and after the answer is parsed and checked, each statement of
 * its prose is put to the decision model as a yes/no question over the cited
 * sources (all sources when the prose cites none); statements it does not support
 * are removed. A `not_found` answer claims nothing and is not checked. A failure of the decision
 * model never fails the answer: the kind is left to the answer model and the
 * answer says its statements were not checked.
 */
import type { BaseChatModel } from "@langchain/core/language_models/chat_models";
import { type BaseMessage, HumanMessage, SystemMessage } from "@langchain/core/messages";
import type { DecisionClient, DecisionQuestion } from "../decision/types";
import {
  checkCitations,
  checkCode,
  citationsIn,
  rebuildSources,
  removeStatements,
  splitStatements,
  stripCitations,
} from "./answerChecks";
import { parseAnswer } from "./answerFormat";
import type { SourceAnchor } from "./config";
import {
  buildUserMessage,
  capSources,
  DEFAULT_LIBRARIAN_PROMPT,
  type SourceLimits,
} from "./prompt";
import {
  type LibrarianAnswer,
  LibrarianConfigurationError,
  LibrarianFormatError,
  type LibrarianSource,
  LibrarianUnavailableError,
  LibrarianUnsupportedError,
  QUESTION_KINDS,
  type QuestionKind,
} from "./types";

/**
 * The kind question as measured. Changing the wording changes the results, so it
 * is a constant, not a setting.
 */
const KIND_QUESTION: DecisionQuestion = {
  type: "choice",
  instructions: "What kind of question is this?",
  options: {
    howto: "How to do a task: wants steps, a command or code",
    concept: "How something works or why it behaves that way",
    reference: "Looks up one specific fact, limit, option or value",
    capability: "What the product can do, or whether it supports something",
    troubleshoot: "Something fails or behaves unexpectedly",
    compare: "Compares options, plans or products",
    other: "Not something documentation can answer",
  },
};
/** Instructions of the statement question, before the statement; as measured. */
const STATEMENT_INSTRUCTIONS = "The sources support this statement: ";
const STATEMENT_YES = "Supported by the sources";
const STATEMENT_NO = "Not supported by the sources";

/** The caveat added when the decision model could not check the statements. */
export const NOT_CHECKED_CAVEAT = "Statements were not checked by a decision model.";

/** Settings of the answerer; see the `librarian` configuration section. */
export interface AnswererSettings extends SourceLimits {
  /** Probability of support under which a statement is removed. */
  supportThreshold: number;
  /**
   * The system prompt: the text of `librarian.promptFile` when one is set.
   * {@link DEFAULT_LIBRARIAN_PROMPT} when absent or empty.
   */
  systemPrompt?: string;
}

/** The answerer's settings as written to the librarian trace file. */
export interface AnswererTraceSettings {
  sourceChars: number;
  totalChars: number;
  supportThreshold: number;
  sourceAnchor: SourceAnchor;
}

/** One statement of the prose as put to the statement check. */
export interface AnswerTraceStatement {
  /** The statement with its citations. */
  text: string;
  /** The source numbers it cites. */
  cited: number[];
  /** The decision model's probability of support; absent when the check gave none. */
  probability?: number;
  /** Whether it was removed for lack of support. */
  removed: boolean;
}

/**
 * What one {@link LibrarianAnswerer.answer} call did, filled in as it goes, so
 * a failed call leaves what it got as far as. Diagnostics only: nothing
 * decides on it, and passing none changes no request.
 */
export interface AnswerTrace {
  /** Wall times (ms); `answerModel` has one entry per answer model call, failed ones included. */
  ms: { classify?: number; answerModel: number[]; check?: number };
  /** The kind the decision model chose, and the kind of the parsed answer. */
  kind: { fromDecision?: string; final?: string };
  /** The answer model's reply that was parsed: the last one when it was asked twice. */
  rawAnswer?: string;
  /** Answer model calls made. */
  modelCalls: number;
  /** The prose statements as split for the statement check; absent when it did not run. */
  statements?: AnswerTraceStatement[];
  /** Numbers of the sources the statement check read; absent when it did not run. */
  checkedAgainst?: number[];
}

/**
 * An empty {@link AnswerTrace} to pass to {@link LibrarianAnswerer.answer}.
 * @returns A trace with no times, no kind and no model call.
 */
export function newAnswerTrace(): AnswerTrace {
  return { ms: { answerModel: [] }, kind: {}, modelCalls: 0 };
}

/** One question and what to answer it from. */
export interface AnswerInput {
  /** The caller's question. */
  question: string;
  /** The library searched. */
  library: string;
  /** The version searched; absent for the latest. */
  version?: string;
  /** The numbered sources, best first. */
  sources: LibrarianSource[];
}

/** Writes and checks one answer per question. */
export class LibrarianAnswerer {
  private readonly getModel: () => Promise<BaseChatModel>;
  private readonly decision: DecisionClient | null;
  private readonly settings: AnswererSettings;

  /**
   * @param getModel Returns the answer model; awaited before every model call, so
   *   the model can be created on first use. A rejection with
   *   {@link LibrarianConfigurationError} is reported as a model that is not configured.
   * @param decision The decision model for the kind and statement checks, or `null`.
   * @param settings Source limits, the support threshold and the prompt.
   */
  constructor(
    getModel: () => Promise<BaseChatModel>,
    decision: DecisionClient | null,
    settings: AnswererSettings,
  ) {
    this.getModel = getModel;
    this.decision = decision;
    this.settings = settings;
  }

  /**
   * The settings the librarian trace file records.
   * @returns The source limits and the support threshold.
   */
  traceSettings(): AnswererTraceSettings {
    const { sourceChars, totalChars, supportThreshold, sourceAnchor } = this.settings;
    return {
      sourceChars,
      totalChars,
      supportThreshold,
      sourceAnchor: sourceAnchor ?? "start",
    };
  }

  /**
   * Answers one question from its sources. The answer model is asked once, and
   * once more only when the first reply does not have the required structure.
   * @param input The question, the library and version searched, and the sources.
   * @param signal Aborts every request.
   * @param trace Filled in with what the call did, as it goes; optional, and
   *   without it the call is unchanged.
   * @returns The checked answer.
   * @throws {LibrarianUnavailableError} When the answer model cannot be created,
   *   its call fails or is aborted, or the signal is aborted during the statement check.
   * @throws {LibrarianFormatError} When the second reply also lacks the structure.
   * @throws {LibrarianUnsupportedError} When the decision model supports none of
   *   the answer's statements.
   */
  async answer(
    input: AnswerInput,
    signal?: AbortSignal,
    trace?: AnswerTrace,
  ): Promise<LibrarianAnswer> {
    const sources = capSources(input.sources, this.settings);
    const classifyStarted = performance.now();
    const kind = await this.classify(input.question, signal, trace);
    if (trace) trace.ms.classify = elapsed(classifyStarted);
    const messages = [
      new SystemMessage(this.settings.systemPrompt || DEFAULT_LIBRARIAN_PROMPT),
      new HumanMessage(buildUserMessage({ ...input, kind, sources }, this.settings)),
    ];

    let parsed: LibrarianAnswer;
    try {
      parsed = parseAnswer(await this.ask(messages, signal, trace));
    } catch (error) {
      if (!(error instanceof LibrarianFormatError)) throw error;
      parsed = parseAnswer(await this.ask(messages, signal, trace));
    }
    if (kind) {
      parsed = { ...parsed, kind };
    }
    if (trace) trace.kind.final = parsed.kind;

    const checkStarted = performance.now();
    try {
      const checked = rebuildSources(
        checkCode(checkCitations(parsed, sources), sources),
        sources,
      );
      return await this.checkStatements(input.question, checked, sources, signal, trace);
    } finally {
      if (trace) trace.ms.check = elapsed(checkStarted);
    }
  }

  /** The kind from the decision model; `undefined` without one or when it fails. */
  private async classify(
    question: string,
    signal?: AbortSignal,
    trace?: AnswerTrace,
  ): Promise<QuestionKind | undefined> {
    if (!this.decision) return undefined;
    try {
      const answers = await this.decision.decide(
        { question },
        { kind: KIND_QUESTION },
        signal,
      );
      const answer = answers.kind;
      if (answer.type !== "choice") return undefined;
      if (trace) trace.kind.fromDecision = answer.choice;
      return QUESTION_KINDS.find((kind) => kind === answer.choice);
    } catch {
      return undefined;
    }
  }

  /**
   * Gets the model and calls it; returns the reply's text. No text of an
   * underlying error reaches the message, except a configuration error's own,
   * which names a setting and never a key.
   */
  private async ask(
    messages: BaseMessage[],
    signal?: AbortSignal,
    trace?: AnswerTrace,
  ): Promise<string> {
    let started: number | undefined;
    try {
      const model = await this.getModel();
      if (trace) trace.modelCalls += 1;
      started = performance.now();
      const reply = await model.invoke(messages, { signal });
      if (trace) trace.rawAnswer = reply.text;
      return reply.text;
    } catch (error) {
      if (error instanceof LibrarianConfigurationError) {
        throw new LibrarianUnavailableError(
          `the answer model is not configured: ${error.message}`,
          { cause: error },
        );
      }
      const status = httpStatusOf(error);
      throw new LibrarianUnavailableError(
        `the answer model call failed${status === undefined ? "" : ` (HTTP ${status})`}`,
        { cause: error },
      );
    } finally {
      if (trace && started !== undefined) trace.ms.answerModel.push(elapsed(started));
    }
  }

  /**
   * Puts each statement of the prose to the decision model in one request and
   * removes those under the support threshold.
   */
  private async checkStatements(
    question: string,
    answer: LibrarianAnswer,
    sources: LibrarianSource[],
    signal?: AbortSignal,
    trace?: AnswerTrace,
  ): Promise<LibrarianAnswer> {
    // A not_found answer claims nothing; it only says what the sources cover.
    if (!this.decision || answer.status === "not_found") {
      return answer;
    }
    const statements = splitStatements(answer.answer);
    if (statements.length === 0) {
      return answer;
    }
    const cited = citationsIn(answer.answer);
    // Without a citation, every source the model read is what the prose rests on.
    const checkedAgainst =
      cited.length === 0 ? sources : sources.filter((source) => cited.includes(source.n));
    const traced = trace
      ? statements.map(
          (statement): AnswerTraceStatement => ({
            text: statement.text,
            cited: citationsIn(statement.text),
            removed: false,
          }),
        )
      : undefined;
    if (trace) {
      trace.statements = traced;
      trace.checkedAgainst = checkedAgainst.map((source) => source.n);
    }
    const state = {
      question,
      sources: Object.fromEntries(
        checkedAgainst.map((source) => [`s${source.n}`, source.text]),
      ),
    };
    const questions: Record<string, DecisionQuestion> = {};
    statements.forEach((statement, index) => {
      questions[`c${index}`] = {
        type: "yesno",
        instructions: STATEMENT_INSTRUCTIONS + stripCitations(statement.text),
        yes: STATEMENT_YES,
        no: STATEMENT_NO,
      };
    });

    const notChecked = { ...answer, caveats: [...answer.caveats, NOT_CHECKED_CAVEAT] };
    let probabilities: number[];
    try {
      const answers = await this.decision.decide(state, questions, signal);
      probabilities = statements.map((_statement, index) => {
        const support = answers[`c${index}`];
        return support?.type === "yesno" ? support.probability : Number.NaN;
      });
    } catch (error) {
      if (signal?.aborted) {
        throw new LibrarianUnavailableError("the answer stage was aborted", {
          cause: error,
        });
      }
      return notChecked;
    }
    if (probabilities.some(Number.isNaN)) {
      return notChecked;
    }
    traced?.forEach((statement, index) => {
      statement.probability = probabilities[index];
      statement.removed = probabilities[index] < this.settings.supportThreshold;
    });

    const unsupported = statements.filter(
      (_statement, index) => probabilities[index] < this.settings.supportThreshold,
    );
    if (unsupported.length === 0) {
      return answer;
    }
    if (unsupported.length === statements.length) {
      throw new LibrarianUnsupportedError(
        "the decision model found none of the answer's statements supported by the sources",
      );
    }
    const removed = unsupported.length;
    const caveat =
      removed === 1
        ? "1 statement was removed because the sources do not support it."
        : `${removed} statements were removed because the sources do not support them.`;
    return rebuildSources(
      {
        ...answer,
        status: answer.status === "answered" ? "partial" : answer.status,
        answer: removeStatements(answer.answer, unsupported),
        caveats: [...answer.caveats, caveat],
      },
      sources,
    );
  }
}

/** Milliseconds since `started`, a `performance.now()` value, rounded. */
function elapsed(started: number): number {
  return Math.round(performance.now() - started);
}

/** The HTTP status carried by a failed model call, when it has a numeric one. */
function httpStatusOf(error: unknown): number | undefined {
  if (typeof error === "object" && error !== null && "status" in error) {
    const { status } = error;
    return typeof status === "number" ? status : undefined;
  }
  return undefined;
}
