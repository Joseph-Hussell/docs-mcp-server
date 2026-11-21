/**
 * Fakes of the answer stage's models for unit tests: a chat model that replies
 * from a list and a decision client that answers the kind and statement
 * questions from options.
 */

import { BaseChatModel } from "@langchain/core/language_models/chat_models";
import { AIMessage, type BaseMessage } from "@langchain/core/messages";
import type { ChatResult } from "@langchain/core/outputs";
import type {
  DecisionAnswer,
  DecisionClient,
  DecisionQuestion,
} from "../src/decision/types";
import { DecisionUnavailableError } from "../src/decision/types";

/** A chat model that replies from a list and records the text of every request. */
export class FakeChatModel extends BaseChatModel {
  readonly requests: string[][] = [];
  private readonly replies: Array<string | Error>;

  /**
   * @param replies The replies in order; an `Error` is thrown instead of replying.
   */
  constructor(replies: Array<string | Error>) {
    super({});
    this.replies = replies;
  }

  _llmType(): string {
    return "fake";
  }

  async _generate(messages: BaseMessage[]): Promise<ChatResult> {
    this.requests.push(messages.map((message) => message.text));
    const reply = this.replies.shift() ?? new Error("no reply left");
    if (reply instanceof Error) throw reply;
    return { generations: [{ text: reply, message: new AIMessage(reply) }] };
  }
}

/** One request the fake decision client received. */
export interface DecisionCall {
  state: unknown;
  questions: Record<string, DecisionQuestion>;
}

/** What the fake decision client answers. */
export interface FakeDecisionOptions {
  /** The kind chosen; the kind request fails when absent. */
  kind?: string;
  /** Support probability per statement, in order; the statement request fails when absent. */
  support?: number[];
}

/**
 * A decision client answering the kind and statement questions from options.
 * @param options The kind and the support probabilities.
 * @returns The client and the requests it received.
 */
export function fakeDecision(options: FakeDecisionOptions) {
  const calls: DecisionCall[] = [];
  const client: DecisionClient = {
    async decide<K extends string>(
      state: unknown,
      questions: Record<K, DecisionQuestion>,
    ): Promise<Record<K, DecisionAnswer>> {
      calls.push({ state, questions });
      const answers: Record<string, DecisionAnswer> = {};
      if ("kind" in questions) {
        if (options.kind === undefined) throw new DecisionUnavailableError("down");
        answers.kind = { type: "choice", choice: options.kind, probabilities: {} };
      } else {
        const support = options.support;
        if (support === undefined) throw new DecisionUnavailableError("down");
        Object.keys(questions).forEach((name, index) => {
          answers[name] = { type: "yesno", probability: support[index] ?? 1 };
        });
      }
      return answers as Record<K, DecisionAnswer>;
    },
  };
  return { client, calls };
}
