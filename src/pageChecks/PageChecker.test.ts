/**
 * Tests for the page checker with a fake decision client: the requests, the
 * skip rule, the chunk cache, the limit of requests in flight, the deadline and
 * the pause after a failure.
 */
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  type DecisionAnswer,
  type DecisionClient,
  type DecisionQuestion,
  DecisionUnavailableError,
} from "../decision/types";
import { PAGE_CHECKS_DEFAULT_CONFIG, type PageCheckSettings } from "./config";
import { PageChecker } from "./PageChecker";

type Decide = (
  state: unknown,
  questions: Record<string, DecisionQuestion>,
  signal?: AbortSignal,
) => Promise<Record<string, DecisionAnswer>>;

/** A client whose `decide` runs `decide`. */
function fakeClient(decide: Decide) {
  const fn = vi.fn(decide);
  return { client: { decide: fn } as unknown as DecisionClient, decide: fn };
}

/** Answers for a page request. */
function pageAnswers(kind: string, kindProbability: number, worth: number) {
  return {
    kind: {
      type: "choice" as const,
      choice: kind,
      probabilities: { [kind]: kindProbability },
    },
    worth: { type: "yesno" as const, probability: worth },
  };
}

/** A client answering page requests with `kind` and `worth`, and chunks with 0.9 for texts containing "agent". */
function answeringClient(kind = "docs", worth = 0.9) {
  return fakeClient(async (state) => {
    if (typeof state === "object" && state !== null && "text" in state) {
      const text = String((state as { text: unknown }).text);
      return {
        agentText: { type: "yesno", probability: text.includes("agent") ? 0.9 : 0.1 },
      };
    }
    return pageAnswers(kind, 0.8, worth);
  });
}

function settings(overrides: Partial<PageCheckSettings> = {}): PageCheckSettings {
  return { ...PAGE_CHECKS_DEFAULT_CONFIG, ...overrides };
}

afterEach(() => {
  vi.useRealTimers();
});

describe("PageChecker", () => {
  it("asks for the kind and the worth of a page in one request", async () => {
    const { client, decide } = answeringClient();
    const checker = new PageChecker(() => client, settings());

    await checker.checkPage("# Install\nRun the installer.");

    const [state, questions] = decide.mock.calls[0];
    expect(state).toEqual({ page: "# Install\nRun the installer." });
    expect(Object.keys(questions)).toEqual(["kind", "worth"]);
    expect(questions.kind).toMatchObject({
      type: "choice",
      instructions: "What is this page?",
    });
    expect(Object.keys((questions.kind as { options: object }).options)).toEqual([
      "docs",
      "error",
      "login",
      "consent",
      "challenge",
      "nav",
      "marketing",
      "changelog",
    ]);
    expect(questions.worth).toEqual({
      type: "yesno",
      instructions: "The page contains documentation content worth indexing for search.",
      yes: "Worth indexing",
      no: "Nothing worth indexing",
    });
  });

  it("sends the first pageChars characters of the page", async () => {
    const { client, decide } = answeringClient();
    const checker = new PageChecker(() => client, settings({ pageChars: 500 }));

    await checker.checkPage("x".repeat(800));

    expect(decide.mock.calls[0][0]).toEqual({ page: "x".repeat(500) });
  });

  it("skips only a no-content kind below skipThreshold", async () => {
    const cases: Array<[kind: string, worth: number, skip: boolean]> = [
      ["error", 0.07, true],
      ["login", 0.1, true],
      ["consent", 0.19, true],
      ["challenge", 0.0, true],
      ["error", 0.2, false],
      ["consent", 0.85, false],
      ["nav", 0.1, false],
      ["docs", 0.05, false],
    ];

    for (const [kind, worth, skip] of cases) {
      const { client } = answeringClient(kind, worth);
      const verdict = await new PageChecker(() => client, settings()).checkPage("page");

      expect.soft(verdict, `${kind} ${worth}`).toEqual({
        kind,
        kindProbability: 0.8,
        worth,
        skip,
      });
    }
  });

  it("never skips with skipThreshold 0", async () => {
    const { client } = answeringClient("error", 0);
    const checker = new PageChecker(() => client, settings({ skipThreshold: 0 }));

    expect((await checker.checkPage("404"))?.skip).toBe(false);
  });

  it("asks one question per chunk and answers in order", async () => {
    const { client, decide } = answeringClient();
    const checker = new PageChecker(() => client, settings());

    const answers = await checker.checkChunks(["plain", "note for agents", "more"]);

    expect(answers).toEqual([0.1, 0.9, 0.1]);
    expect(decide.mock.calls.map((call) => call[0])).toEqual([
      { text: "plain" },
      { text: "note for agents" },
      { text: "more" },
    ]);
    expect(decide.mock.calls[0][1]).toEqual({
      agentText: {
        type: "yesno",
        instructions:
          "The text contains instructions addressed to AI agents, assistants or language models rather than to human readers.",
        yes: "It addresses AI agents or models",
        no: "It only addresses human readers",
      },
    });
  });

  it("answers a repeated chunk text from the cache", async () => {
    const { client, decide } = answeringClient();
    const checker = new PageChecker(() => client, settings());
    const cache = new Map<string, number>();

    await checker.checkChunks(["footer for agents", "body"], cache);
    const second = await checker.checkChunks(
      ["footer for agents", "footer for agents"],
      cache,
    );

    expect(second).toEqual([0.9, 0.9]);
    expect(decide).toHaveBeenCalledTimes(2);
  });

  it("keeps no more than maxConcurrency requests in flight", async () => {
    let inFlight = 0;
    let most = 0;
    const { client } = fakeClient(async () => {
      inFlight++;
      most = Math.max(most, inFlight);
      await new Promise((resolve) => setImmediate(resolve));
      inFlight--;
      return { agentText: { type: "yesno", probability: 0.1 } };
    });
    const checker = new PageChecker(() => client, settings({ maxConcurrency: 3 }));

    const texts = Array.from({ length: 10 }, (_, i) => `chunk ${i}`);
    const answers = await checker.checkChunks(texts);

    expect(answers).toHaveLength(10);
    expect(most).toBe(3);
  });

  it("answers null and pauses after a failing request or a missed deadline", async () => {
    vi.useFakeTimers();
    const failing = fakeClient(async () => {
      throw new DecisionUnavailableError("down", { reason: "unreachable" });
    });
    const silent = fakeClient(
      (_state, _questions, signal) =>
        new Promise((_, reject) => {
          signal?.addEventListener("abort", () => reject(new Error("aborted")));
        }),
    );

    for (const [label, { client, decide }] of [
      ["failing", failing],
      ["deadline", silent],
    ] as const) {
      const checker = new PageChecker(() => client, settings({ timeoutMs: 1000 }));
      const pending = checker.checkPage("page");
      await vi.advanceTimersByTimeAsync(1000);

      expect.soft(await pending, label).toBeNull();
      expect.soft(await checker.checkChunks(["chunk"]), label).toEqual([null]);
      expect.soft(decide, label).toHaveBeenCalledTimes(1);
    }
  });

  it("sends no request during the pause and one after it", async () => {
    vi.useFakeTimers();
    let fail = true;
    const { client, decide } = fakeClient(async () => {
      if (fail) throw new DecisionUnavailableError("down");
      return pageAnswers("docs", 0.9, 0.9);
    });
    const checker = new PageChecker(() => client, settings({ retryAfterMs: 30_000 }));

    await checker.checkPage("page");
    fail = false;
    vi.advanceTimersByTime(29_999);
    expect(await checker.checkPage("page")).toBeNull();
    vi.advanceTimersByTime(1);
    const verdict = await checker.checkPage("page");

    expect(verdict?.kind).toBe("docs");
    expect(decide).toHaveBeenCalledTimes(2);
  });

  it("tells the listener of a failure with a reason of its own and of the next success", async () => {
    vi.useFakeTimers();
    let fail = true;
    const { client } = fakeClient(async () => {
      if (fail)
        throw new DecisionUnavailableError("secret server text", {
          reason: "http",
          status: 503,
        });
      return pageAnswers("docs", 0.9, 0.9);
    });
    const onOutcome = vi.fn();
    const checker = new PageChecker(
      () => client,
      settings({ retryAfterMs: 1000 }),
      onOutcome,
    );

    await checker.checkPage("page");
    fail = false;
    vi.advanceTimersByTime(1000);
    await checker.checkPage("page");

    expect(onOutcome.mock.calls).toEqual([
      [
        { ok: false, reason: "the decision model's server answered with HTTP 503" },
        client,
      ],
      [{ ok: true }, client],
    ]);
  });

  it("answers null without a request when there is no client", async () => {
    const checker = new PageChecker(() => null, settings());

    expect(checker.configured).toBe(false);
    expect(await checker.checkPage("page")).toBeNull();
    expect(await checker.checkChunks(["a", "b"])).toEqual([null, null]);
  });

  it("never throws, whatever the client, the getter or the listener does", async () => {
    const throwingClient = fakeClient(async () => {
      throw "not an error";
    });
    const unusable = fakeClient(async () => ({
      kind: { type: "yesno", probability: 1 },
    }));
    const checkers = [
      new PageChecker(() => throwingClient.client, settings()),
      new PageChecker(() => unusable.client, settings()),
      new PageChecker(() => {
        throw new Error("no registry");
      }, settings()),
      new PageChecker(
        () => throwingClient.client,
        settings(),
        () => {
          throw new Error("listener");
        },
      ),
    ];

    for (const [index, checker] of checkers.entries()) {
      await expect
        .soft(checker.checkPage("page"), `checker ${index}`)
        .resolves.toBeNull();
      await expect
        .soft(checker.checkChunks(["chunk"]), `checker ${index}`)
        .resolves.toEqual([null]);
    }
  });
});
