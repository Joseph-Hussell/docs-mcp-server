/**
 * Tests for the answerer with a fake chat model and a fake decision client.
 */

import { BaseChatModel } from "@langchain/core/language_models/chat_models";
import { AIMessage, type BaseMessage } from "@langchain/core/messages";
import type { ChatResult } from "@langchain/core/outputs";
import { describe, expect, it } from "vitest";
import type { DecisionAnswer, DecisionClient, DecisionQuestion } from "../decision/types";
import { DecisionUnavailableError } from "../decision/types";
import {
  type AnswererSettings,
  LibrarianAnswerer,
  NOT_CHECKED_CAVEAT,
} from "./LibrarianAnswerer";
import {
  LibrarianConfigurationError,
  LibrarianFormatError,
  type LibrarianSource,
  LibrarianUnavailableError,
  LibrarianUnsupportedError,
} from "./types";

/** A chat model that replies from a list and records the text of every request. */
class FakeChatModel extends BaseChatModel {
  readonly requests: string[][] = [];
  private readonly replies: Array<string | Error>;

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
interface DecisionCall {
  state: unknown;
  questions: Record<string, DecisionQuestion>;
}

interface FakeDecisionOptions {
  /** The kind chosen; the kind request fails when absent. */
  kind?: string;
  /** Support probability per statement, in order; the statement request fails when absent. */
  support?: number[];
}

/** A decision client answering the kind and statement questions from options. */
function fakeDecision(options: FakeDecisionOptions) {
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

const SETTINGS: AnswererSettings = {
  sourceChars: 8000,
  totalChars: 40000,
  supportThreshold: 0.5,
};

const SOURCES: LibrarianSource[] = [
  {
    n: 1,
    url: "https://docs.example.com/realtime",
    text: "Create a channel with supabase.channel(). Subscribe to inserts.",
  },
  {
    n: 2,
    url: "https://docs.example.com/channels",
    text: "Remove a channel with removeChannel.",
  },
];

const INPUT = {
  question: "How do I listen for inserts?",
  library: "supabase",
  sources: SOURCES,
};

const GOOD_REPLY = [
  "STATUS: answered",
  "KIND: howto",
  "",
  "ANSWER:",
  "Create a channel with `supabase.channel()` [1]. Subscribe to inserts [1]. Remove it with `removeChannel` [2].",
  "",
  "CODE:",
  "none",
  "",
  "CAVEATS:",
  "none",
  "",
  "SOURCES:",
  "[1] https://docs.example.com/realtime",
  "",
  "READ_MORE:",
  "none",
].join("\n");

const MALFORMED_REPLY = "Here is what I found: channels.";

describe("LibrarianAnswerer", () => {
  it("returns a clean answer with SOURCES rebuilt from the citations", async () => {
    const model = new FakeChatModel([GOOD_REPLY]);

    const answer = await new LibrarianAnswerer(async () => model, null, SETTINGS).answer(
      INPUT,
    );

    expect(answer).toEqual({
      status: "answered",
      kind: "howto",
      answer:
        "Create a channel with `supabase.channel()` [1]. Subscribe to inserts [1]. Remove it with `removeChannel` [2].",
      code: [],
      caveats: [],
      sources: [
        { n: 1, url: "https://docs.example.com/realtime" },
        { n: 2, url: "https://docs.example.com/channels" },
      ],
      readMore: [],
    });
  });

  it("asks once more after a malformed reply", async () => {
    const model = new FakeChatModel([MALFORMED_REPLY, GOOD_REPLY]);

    const answer = await new LibrarianAnswerer(async () => model, null, SETTINGS).answer(
      INPUT,
    );

    expect(model.requests).toHaveLength(2);
    expect(answer.status).toBe("answered");
  });

  it("raises LibrarianFormatError after a second malformed reply", async () => {
    const model = new FakeChatModel([MALFORMED_REPLY, MALFORMED_REPLY, GOOD_REPLY]);

    await expect(
      new LibrarianAnswerer(async () => model, null, SETTINGS).answer(INPUT),
    ).rejects.toThrow(LibrarianFormatError);
    expect(model.requests).toHaveLength(2);
  });

  it("passes the classified kind to the model and into the answer", async () => {
    const model = new FakeChatModel([GOOD_REPLY]);
    const { client } = fakeDecision({ kind: "reference", support: [1, 1, 1] });

    const answer = await new LibrarianAnswerer(
      async () => model,
      client,
      SETTINGS,
    ).answer(INPUT);

    expect(model.requests[0][1]).toContain("<kind>reference</kind>");
    expect(answer.kind).toBe("reference");
  });

  it("leaves the kind to the model when the kind request fails", async () => {
    const model = new FakeChatModel([GOOD_REPLY]);
    const { client } = fakeDecision({ support: [1, 1, 1] });

    const answer = await new LibrarianAnswerer(
      async () => model,
      client,
      SETTINGS,
    ).answer(INPUT);

    expect(model.requests[0][1]).not.toContain("<kind>");
    expect(answer.kind).toBe("howto");
  });

  it("asks one yes/no question per statement over the cited sources", async () => {
    const model = new FakeChatModel([GOOD_REPLY]);
    const { client, calls } = fakeDecision({ kind: "howto", support: [1, 1, 1] });

    await new LibrarianAnswerer(async () => model, client, SETTINGS).answer(INPUT);

    expect(calls[1]).toEqual({
      state: {
        question: INPUT.question,
        sources: { s1: SOURCES[0].text, s2: SOURCES[1].text },
      },
      questions: {
        c0: {
          type: "yesno",
          instructions:
            "The sources support this statement: Create a channel with `supabase.channel()`.",
          yes: "Supported by the sources",
          no: "Not supported by the sources",
        },
        c1: {
          type: "yesno",
          instructions: "The sources support this statement: Subscribe to inserts.",
          yes: "Supported by the sources",
          no: "Not supported by the sources",
        },
        c2: {
          type: "yesno",
          instructions:
            "The sources support this statement: Remove it with `removeChannel`.",
          yes: "Supported by the sources",
          no: "Not supported by the sources",
        },
      },
    });
  });

  it("removes an unsupported statement, marks the answer partial and says so", async () => {
    const model = new FakeChatModel([GOOD_REPLY]);
    const { client } = fakeDecision({ kind: "howto", support: [0.9, 0.8, 0.06] });

    const answer = await new LibrarianAnswerer(
      async () => model,
      client,
      SETTINGS,
    ).answer(INPUT);

    expect(answer.answer).toBe(
      "Create a channel with `supabase.channel()` [1]. Subscribe to inserts [1].",
    );
    expect(answer.status).toBe("partial");
    expect(answer.caveats).toEqual([
      "1 statement was removed because the sources do not support it.",
    ]);
    expect(answer.sources).toEqual([{ n: 1, url: "https://docs.example.com/realtime" }]);
  });

  it("raises LibrarianUnsupportedError when every statement is removed", async () => {
    const model = new FakeChatModel([GOOD_REPLY]);
    const { client } = fakeDecision({ kind: "howto", support: [0.1, 0.2, 0.3] });

    await expect(
      new LibrarianAnswerer(async () => model, client, SETTINGS).answer(INPUT),
    ).rejects.toThrow(LibrarianUnsupportedError);
  });

  it("returns the answer with the not-checked caveat when the statement request fails", async () => {
    const model = new FakeChatModel([GOOD_REPLY]);
    const { client } = fakeDecision({ kind: "howto" });

    const answer = await new LibrarianAnswerer(
      async () => model,
      client,
      SETTINGS,
    ).answer(INPUT);

    expect(answer.status).toBe("answered");
    expect(answer.caveats).toEqual([NOT_CHECKED_CAVEAT]);
  });

  it("raises LibrarianUnavailableError without the underlying text when the model call fails", async () => {
    const model = new FakeChatModel([new Error("connect ECONNREFUSED 10.0.0.5")]);

    const pending = new LibrarianAnswerer(async () => model, null, SETTINGS).answer(
      INPUT,
    );

    await expect(pending).rejects.toThrow(LibrarianUnavailableError);
    await expect(pending).rejects.toThrow(/^the answer model call failed$/);
  });

  it("names the HTTP status of a failed model call", async () => {
    const failure = Object.assign(new Error("upstream said something private"), {
      status: 503,
    });
    const model = new FakeChatModel([failure]);

    await expect(
      new LibrarianAnswerer(async () => model, null, SETTINGS).answer(INPUT),
    ).rejects.toThrow(/^the answer model call failed \(HTTP 503\)$/);
  });

  it("reports a model that cannot be configured as unavailable, naming the setting", async () => {
    const getModel = async (): Promise<BaseChatModel> => {
      throw new LibrarianConfigurationError(
        "librarian.model must have the form provider:model",
      );
    };

    const pending = new LibrarianAnswerer(getModel, null, SETTINGS).answer(INPUT);

    await expect(pending).rejects.toThrow(LibrarianUnavailableError);
    await expect(pending).rejects.toThrow(
      "the answer model is not configured: librarian.model must have the form provider:model",
    );
  });

  it("does not check the statements of a not_found answer", async () => {
    const model = new FakeChatModel([
      GOOD_REPLY.replace("STATUS: answered", "STATUS: not_found"),
    ]);
    const { client, calls } = fakeDecision({ kind: "howto", support: [0, 0, 0] });

    const answer = await new LibrarianAnswerer(
      async () => model,
      client,
      SETTINGS,
    ).answer(INPUT);

    expect(answer.status).toBe("not_found");
    expect(calls.map((call) => Object.keys(call.questions))).toEqual([["kind"]]);
  });

  it("checks prose without citations against every source the model read", async () => {
    const model = new FakeChatModel([GOOD_REPLY.replace(/ \[\d\]/g, "")]);
    const { client, calls } = fakeDecision({ kind: "howto", support: [1, 1, 1] });

    await new LibrarianAnswerer(async () => model, client, SETTINGS).answer(INPUT);

    expect(calls[1].state).toEqual({
      question: INPUT.question,
      sources: { s1: SOURCES[0].text, s2: SOURCES[1].text },
    });
  });
});
