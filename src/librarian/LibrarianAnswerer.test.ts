/**
 * Tests for the answerer with a fake chat model and a fake decision client.
 */

import type { BaseChatModel } from "@langchain/core/language_models/chat_models";
import { describe, expect, it } from "vitest";
import { FakeChatModel, fakeDecision } from "../../test/librarian-fakes";
import {
  type AnswererSettings,
  LibrarianAnswerer,
  NOT_CHECKED_CAVEAT,
  newAnswerTrace,
} from "./LibrarianAnswerer";
import {
  LibrarianConfigurationError,
  LibrarianFormatError,
  type LibrarianSource,
  LibrarianUnavailableError,
  LibrarianUnsupportedError,
} from "./types";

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

describe("LibrarianAnswerer trace", () => {
  it("records the kind, times, reply, statements and what the check read", async () => {
    const model = new FakeChatModel([GOOD_REPLY]);
    const { client } = fakeDecision({ kind: "reference", support: [0.9, 0.8, 0.06] });
    const trace = newAnswerTrace();

    await new LibrarianAnswerer(async () => model, client, SETTINGS).answer(
      INPUT,
      undefined,
      trace,
    );

    expect(trace).toMatchObject({
      kind: { fromDecision: "reference", final: "reference" },
      rawAnswer: GOOD_REPLY,
      modelCalls: 1,
      checkedAgainst: [1, 2],
      statements: [
        {
          text: "Create a channel with `supabase.channel()` [1].",
          cited: [1],
          probability: 0.9,
          removed: false,
        },
        {
          text: "Subscribe to inserts [1].",
          cited: [1],
          probability: 0.8,
          removed: false,
        },
        {
          text: "Remove it with `removeChannel` [2].",
          cited: [2],
          probability: 0.06,
          removed: true,
        },
      ],
    });
    expect(trace.ms.answerModel).toHaveLength(1);
    expect(trace.ms.classify).toBeGreaterThanOrEqual(0);
    expect(trace.ms.check).toBeGreaterThanOrEqual(0);
  });

  it("records both calls and the last reply when the model is asked twice", async () => {
    const model = new FakeChatModel([MALFORMED_REPLY, GOOD_REPLY]);
    const trace = newAnswerTrace();

    await new LibrarianAnswerer(async () => model, null, SETTINGS).answer(
      INPUT,
      undefined,
      trace,
    );

    expect(trace.modelCalls).toBe(2);
    expect(trace.ms.answerModel).toHaveLength(2);
    expect(trace.rawAnswer).toBe(GOOD_REPLY);
    expect(trace).not.toHaveProperty("statements");
  });

  it("keeps what it recorded when every statement is removed", async () => {
    const model = new FakeChatModel([GOOD_REPLY]);
    const { client } = fakeDecision({ kind: "howto", support: [0.1, 0.2, 0.3] });
    const trace = newAnswerTrace();

    await expect(
      new LibrarianAnswerer(async () => model, client, SETTINGS).answer(
        INPUT,
        undefined,
        trace,
      ),
    ).rejects.toThrow(LibrarianUnsupportedError);
    expect(trace.statements?.map((statement) => statement.removed)).toEqual([
      true,
      true,
      true,
    ]);
  });

  it("makes the same requests and returns the same answer with and without a trace", async () => {
    const run = async (withTrace: boolean) => {
      const model = new FakeChatModel([GOOD_REPLY]);
      const { client, calls } = fakeDecision({
        kind: "howto",
        support: [0.9, 0.8, 0.06],
      });
      const answerer = new LibrarianAnswerer(async () => model, client, SETTINGS);
      const answer = withTrace
        ? await answerer.answer(INPUT, undefined, newAnswerTrace())
        : await answerer.answer(INPUT);
      return { answer, requests: model.requests, calls };
    };

    expect(await run(true)).toEqual(await run(false));
  });
});

describe("LibrarianAnswerer source anchor", () => {
  /** A long first source whose matched text is past the first `sourceChars`. */
  const LONG_SOURCES: LibrarianSource[] = [
    {
      n: 1,
      url: "https://docs.example.com/realtime",
      text: `${"x".repeat(300)}Subscribe to inserts with supabase.channel().${"y".repeat(300)}`,
      matchedText: "Subscribe to inserts",
    },
    SOURCES[1],
  ];
  const LONG_INPUT = { ...INPUT, sources: LONG_SOURCES };
  const WINDOW = LONG_SOURCES[0].text.slice(300, 500);

  /** The model and decision requests of one answer with `settings`. */
  async function requests(settings: AnswererSettings) {
    const model = new FakeChatModel([GOOD_REPLY]);
    const { client, calls } = fakeDecision({ kind: "howto", support: [1, 1, 1] });
    await new LibrarianAnswerer(async () => model, client, settings).answer(LONG_INPUT);
    return { model: model.requests, decision: calls };
  }

  it("makes the same requests without the setting as with start", async () => {
    const limits = { ...SETTINGS, sourceChars: 200 };

    expect(await requests(limits)).toEqual(
      await requests({ ...limits, sourceAnchor: "start" }),
    );
  });

  it("gives the model and the statement check the window at the matched text", async () => {
    const { model, decision } = await requests({
      ...SETTINGS,
      sourceChars: 200,
      sourceAnchor: "match",
    });

    expect(model[0][1]).toContain(`[1] https://docs.example.com/realtime\n${WINDOW}`);
    expect(decision[1].state).toEqual({
      question: INPUT.question,
      sources: { s1: WINDOW, s2: SOURCES[1].text },
    });
  });
});
