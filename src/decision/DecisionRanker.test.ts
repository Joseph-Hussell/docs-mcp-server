/**
 * Tests for the two ranking steps with a fake decision client.
 */

import { describe, expect, it } from "vitest";
import type { StoreSearchResult } from "../store/types";
import {
  COMPLETE_QUESTION,
  DecisionRanker,
  ENOUGH_QUESTION,
  type RankerSettings,
} from "./DecisionRanker";
import {
  type DecisionAnswer,
  type DecisionClient,
  type DecisionQuestion,
  type DecisionRequestOptions,
  DecisionUnavailableError,
} from "./types";

/** One request the fake client received. */
interface Call {
  state: Record<string, unknown>;
  questions: Record<string, DecisionQuestion>;
}

interface FakeOptions {
  /** First-cut score by candidate content; 0 when absent. */
  scores?: Record<string, number>;
  /** Pick probability by candidate content; 0.01 when absent. */
  pick?: Record<string, number>;
  /** Probability of the answer being in the sources. */
  enough?: number;
  /**
   * The answer to the every-part question: a probability of yes, `"missing"` to
   * leave it out, or `"wrong-type"` to answer it with a score. 0.8 when absent.
   */
  complete?: number | "missing" | "wrong-type";
  /** Delay of each first-cut answer (ms). */
  delayMs?: number;
}

/** A decision client answering from tables, recording every request. */
function fakeClient(options: FakeOptions = {}) {
  const calls: Call[] = [];
  let inFlight = 0;
  let maxInFlight = 0;
  const client: DecisionClient = {
    async decide<K extends string>(
      state: unknown,
      questions: Record<K, DecisionQuestion>,
    ): Promise<Record<K, DecisionAnswer>> {
      const s = state as Record<string, unknown>;
      calls.push({ state: s, questions });
      const answers: Record<string, DecisionAnswer> = {};
      if ("fit" in questions) {
        inFlight++;
        maxInFlight = Math.max(maxInFlight, inFlight);
        await new Promise((resolve) => setTimeout(resolve, options.delayMs ?? 0));
        inFlight--;
        const score = options.scores?.[s.excerpt as string] ?? 0;
        answers.fit = { type: "score", score, probabilities: [0.25, 0.25, 0.25, 0.25] };
      }
      if ("best" in questions) {
        const sources = s.sources as Record<string, string>;
        const probabilities: Record<string, number> = { none: 0.05 };
        for (const [key, text] of Object.entries(sources)) {
          probabilities[key] = options.pick?.[text] ?? 0.01;
        }
        answers.best = { type: "choice", choice: "s1", probabilities };
        answers.enough = { type: "yesno", probability: options.enough ?? 0.9 };
        const complete = options.complete ?? 0.8;
        if (complete === "wrong-type") {
          answers.complete = { type: "score", score: 1, probabilities: [0.5, 0.5] };
        } else if (complete !== "missing") {
          answers.complete = { type: "yesno", probability: complete };
        }
      }
      return answers as Record<K, DecisionAnswer>;
    },
  };
  return { client, calls, maxInFlight: () => maxInFlight };
}

/** Candidates c1..cN with content "c<i>". */
function candidates(count: number): StoreSearchResult[] {
  return Array.from({ length: count }, (_, i) => ({
    url: `https://docs.example.com/c${i + 1}`,
    content: `c${i + 1}`,
    score: 1 - i / 100,
  }));
}

const settings: RankerSettings = {
  keep: 8,
  firstCutChars: 1200,
  excerptChars: 8000,
  maxConcurrency: 16,
};

const contents = (results: StoreSearchResult[]) => results.map((r) => r.content);
const pickSources = (calls: Call[]) => {
  const pick = calls.find((call) => "best" in call.questions);
  return Object.values(pick?.state.sources as Record<string, string>);
};

describe("DecisionRanker", () => {
  it("moves a lower-ranked candidate first", async () => {
    const { client } = fakeClient({ scores: { c13: 3 }, pick: { c13: 0.9 } });

    const outcome = await new DecisionRanker(client, settings).rank("q", candidates(20));

    expect(outcome.ordered[0].content).toBe("c13");
    expect(outcome.ordered).toHaveLength(20);
    expect(new Set(contents(outcome.ordered))).toEqual(new Set(contents(candidates(20))));
  });

  it("keeps search order for candidates the first cut scores equally", async () => {
    const { client, calls } = fakeClient({ scores: { c3: 2, c5: 2, c9: 1 } });

    await new DecisionRanker(client, settings).rank("q", candidates(12));

    expect(pickSources(calls)).toEqual(["c3", "c5", "c9", "c1", "c2", "c4", "c6", "c7"]);
  });

  it("keeps first-cut order for sources the pick scores equally", async () => {
    const { client } = fakeClient({ scores: { c3: 2, c5: 2 } });

    const outcome = await new DecisionRanker(client, settings).rank("q", candidates(12));

    expect(contents(outcome.ordered).slice(0, 4)).toEqual(["c3", "c5", "c1", "c2"]);
  });

  it("skips the first cut when there are no more candidates than keep", async () => {
    const { client, calls } = fakeClient({ pick: { c8: 0.7, c2: 0.2 } });

    const outcome = await new DecisionRanker(client, settings).rank("q", candidates(8));

    expect(calls).toHaveLength(1);
    expect(Object.keys(calls[0].questions)).toEqual(["best", "enough", "complete"]);
    expect(contents(outcome.ordered)).toEqual([
      "c8",
      "c2",
      "c1",
      "c3",
      "c4",
      "c5",
      "c6",
      "c7",
    ]);
  });

  it("puts the candidates outside the pick after it, in first-cut order", async () => {
    // Scores rise with the index, so the first cut reverses search order.
    const scores = Object.fromEntries(
      Array.from({ length: 12 }, (_, i) => [`c${i + 1}`, (i + 1) / 4]),
    );
    const { client } = fakeClient({ scores, pick: { c5: 0.8 } });

    const outcome = await new DecisionRanker(client, settings).rank("q", candidates(12));

    expect(contents(outcome.ordered)).toEqual([
      "c5",
      "c12",
      "c11",
      "c10",
      "c9",
      "c8",
      "c7",
      "c6",
      "c4",
      "c3",
      "c2",
      "c1",
    ]);
  });

  it("returns the probability of the answer being in the sources", async () => {
    const { client } = fakeClient({ enough: 0.07 });

    const outcome = await new DecisionRanker(client, settings).rank("q", candidates(3));

    expect(outcome.answerProbability).toBe(0.07);
  });

  it("returns the choice probability of the source it places first", async () => {
    const cases: Array<
      [label: string, count: number, options: FakeOptions, first: string]
    > = [
      ["without a first cut", 8, { pick: { c8: 0.84, c2: 0.1 } }, "c8"],
      [
        "with a first cut",
        20,
        { scores: { c13: 3 }, pick: { c13: 0.62, c1: 0.2 } },
        "c13",
      ],
    ];

    for (const [label, count, options, first] of cases) {
      const { client } = fakeClient(options);

      const outcome = await new DecisionRanker(client, settings).rank(
        "q",
        candidates(count),
      );

      expect.soft(outcome.ordered[0].content, label).toBe(first);
      expect.soft(outcome.bestProbability, label).toBe(options.pick?.[first]);
    }
  });

  it("returns 0 for the best probability without candidates, without asking", async () => {
    const { client, calls } = fakeClient();

    const outcome = await new DecisionRanker(client, settings).rank("q", []);

    expect(outcome).toEqual({ ordered: [], answerProbability: 0, bestProbability: 0 });
    expect(calls).toHaveLength(0);
  });

  it("asks the questions as measured", async () => {
    const { client, calls } = fakeClient();

    await new DecisionRanker(client, { ...settings, keep: 2 }).rank(
      "why?",
      candidates(3),
    );

    expect(calls[0].state).toEqual({ question: "why?", excerpt: "c1" });
    expect(calls[0].questions).toEqual({
      fit: {
        type: "score",
        instructions: "How well does the documentation excerpt answer the question?",
        levels: [
          "Unrelated to the question",
          "Same topic, but does not answer the question",
          "Answers part of the question",
          "Fully answers the question",
        ],
      },
    });
    const pick = calls[3];
    expect(pick.state).toEqual({ question: "why?", sources: { s1: "c1", s2: "c2" } });
    expect(pick.questions).toEqual({
      best: {
        type: "choice",
        instructions: "Which source best answers the question?",
        options: {
          s1: "Source s1 (https://docs.example.com/c1)",
          s2: "Source s2 (https://docs.example.com/c2)",
          none: "None of the sources answers the question",
        },
      },
      enough: {
        type: "yesno",
        instructions:
          "At least one source contains the information needed to answer the question.",
        yes: "The answer is in the sources",
        no: "The answer is not in the sources",
      },
      complete: {
        type: "yesno",
        instructions: "The sources answer every part of the question.",
        yes: "Every part is answered",
        no: "Some part is not answered",
      },
    });
  });

  it("cuts each candidate to firstCutChars in the first cut and excerptChars in the pick", async () => {
    const long: StoreSearchResult[] = Array.from({ length: 3 }, (_, i) => ({
      url: `https://docs.example.com/long${i}`,
      content: `${i}`.repeat(50),
      score: 1,
    }));
    const cases: Array<[firstCutChars: number, excerptChars: number, first: number]> = [
      [10, 20, 10],
      // 0 reads the whole candidate.
      [0, 20, 50],
    ];

    for (const [firstCutChars, excerptChars, first] of cases) {
      const { client, calls } = fakeClient();
      const ranker = new DecisionRanker(client, {
        ...settings,
        keep: 2,
        firstCutChars,
        excerptChars,
      });

      await ranker.rank("q", long);

      const excerpts = calls
        .filter((call) => "fit" in call.questions)
        .map((call) => (call.state.excerpt as string).length);
      expect
        .soft(excerpts, `firstCutChars ${firstCutChars}`)
        .toEqual([first, first, first]);
      expect
        .soft(
          pickSources(calls).map((source) => source.length),
          "excerptChars",
        )
        .toEqual([excerptChars, excerptChars]);
    }
  });

  it("has no more than maxConcurrency first-cut requests in flight", async () => {
    const { client, calls, maxInFlight } = fakeClient({ delayMs: 2 });

    await new DecisionRanker(client, { ...settings, maxConcurrency: 3 }).rank(
      "q",
      candidates(20),
    );

    expect(maxInFlight()).toBe(3);
    expect(calls.filter((call) => "fit" in call.questions)).toHaveLength(20);
  });

  describe("the every-part question", () => {
    it("is asked in the pick's one request, after best and enough", async () => {
      const cases: Array<[label: string, count: number]> = [
        ["without a first cut", 8],
        ["with a first cut", 20],
      ];

      for (const [label, count] of cases) {
        const { client, calls } = fakeClient();

        await new DecisionRanker(client, settings).rank("q", candidates(count));

        const picks = calls.filter((call) => !("fit" in call.questions));
        expect.soft(picks, label).toHaveLength(1);
        expect
          .soft(Object.keys(picks[0].questions), label)
          .toEqual(["best", "enough", "complete"]);
      }
    });

    it("returns the probability that every part is answered", async () => {
      const { client } = fakeClient({ complete: 0.23 });

      const outcome = await new DecisionRanker(client, settings).rank("q", candidates(3));

      expect(outcome.completeProbability).toBe(0.23);
    });

    it("returns no probability without candidates", async () => {
      const { client } = fakeClient({ complete: 0.61 });

      const outcome = await new DecisionRanker(client, settings).rank("q", []);

      expect(outcome.completeProbability).toBeUndefined();
    });

    it("still ranks without a usable answer and returns no probability", async () => {
      const cases: Array<FakeOptions["complete"]> = ["missing", "wrong-type"];

      for (const complete of cases) {
        const { client } = fakeClient({ complete, enough: 0.7, pick: { c2: 0.9 } });

        const outcome = await new DecisionRanker(client, settings).rank(
          "q",
          candidates(3),
        );

        expect
          .soft(contents(outcome.ordered), String(complete))
          .toEqual(["c2", "c1", "c3"]);
        expect.soft(outcome.answerProbability, String(complete)).toBe(0.7);
        expect.soft(outcome.bestProbability, String(complete)).toBe(0.9);
        expect.soft("completeProbability" in outcome, String(complete)).toBe(false);
      }
    });
  });

  it("passes the client's errors on", async () => {
    const error = new DecisionUnavailableError("down");
    const client: DecisionClient = {
      decide: async () => {
        throw error;
      },
    };

    await expect(
      new DecisionRanker(client, settings).rank("q", candidates(12)),
    ).rejects.toBe(error);
  });
});

describe("DecisionRanker trace", () => {
  /**
   * A client answering from tables and reporting metadata: each first-cut
   * request 100 input tokens, shortened for the excerpts in `shortened`; the
   * pick 2000 tokens read as 1500.
   */
  function reportingClient(
    scores: Record<string, number>,
    pick: Record<string, number>,
    shortened: string[] = [],
  ): DecisionClient {
    return {
      async decide<K extends string>(
        state: unknown,
        questions: Record<K, DecisionQuestion>,
        _signal?: AbortSignal,
        options?: DecisionRequestOptions,
      ): Promise<Record<K, DecisionAnswer>> {
        const s = state as Record<string, unknown>;
        const answers: Record<string, DecisionAnswer> = {};
        if ("fit" in questions) {
          const excerpt = s.excerpt as string;
          answers.fit = {
            type: "score",
            score: scores[excerpt] ?? 0,
            probabilities: [0.25, 0.25, 0.25, 0.25],
          };
          options?.onMeta?.({
            inputTokens: 100,
            processedTokens: shortened.includes(excerpt) ? 60 : 100,
            shortened: shortened.includes(excerpt),
            latencyMs: 1,
          });
        } else {
          const sources = s.sources as Record<string, string>;
          const probabilities: Record<string, number> = { none: 0.05 };
          for (const [key, text] of Object.entries(sources)) {
            probabilities[key] = pick[text] ?? 0.01;
          }
          answers.best = { type: "choice", choice: "s1", probabilities };
          answers.enough = { type: "yesno", probability: 0.9 };
          answers.complete = { type: "yesno", probability: 0.8 };
          options?.onMeta?.({
            inputTokens: 2000,
            processedTokens: 1500,
            shortened: true,
            attentionMode: "bidirectional",
            latencyMs: 1,
          });
        }
        return answers as Record<K, DecisionAnswer>;
      },
    };
  }

  it("matches the scripted answers of both steps", async () => {
    const client = reportingClient(
      { c4: 3, c2: 2, c7: 2 },
      { c7: 0.6, c4: 0.3, c2: 0.05 },
      ["c9"],
    );

    const outcome = await new DecisionRanker(client, { ...settings, keep: 3 }).rank(
      "q",
      candidates(10),
    );

    const trace = outcome.trace;
    expect(trace?.firstCut).toEqual({ requests: 10, inputTokens: 1000, shortened: 1 });
    expect(trace?.pick).toEqual({
      inputTokens: 2000,
      processedTokens: 1500,
      shortened: true,
      attentionMode: "bidirectional",
      noneProbability: 0.05,
      latencyMs: 1,
    });
    expect(trace?.settings).toEqual({
      excerptAnchor: "start",
      includeHeadings: false,
      keepRule: "first-cut",
      firstCutAttention: "",
      pickAttention: "",
      verdictAttention: "",
    });
    expect(trace?.candidates).toHaveLength(10);
    const unanchored = { anchored: false, contentChars: 2 };
    expect(trace?.candidates[3]).toEqual({
      firstCutScore: 3,
      firstCutRank: 1,
      keepRank: 1,
      kept: true,
      pickProbability: 0.3,
      ...unanchored,
    });
    expect(trace?.candidates[1]).toEqual({
      firstCutScore: 2,
      firstCutRank: 2,
      keepRank: 2,
      kept: true,
      pickProbability: 0.05,
      ...unanchored,
    });
    expect(trace?.candidates[6]).toEqual({
      firstCutScore: 2,
      firstCutRank: 3,
      keepRank: 3,
      kept: true,
      pickProbability: 0.6,
      ...unanchored,
    });
    expect(trace?.candidates[0]).toEqual({
      firstCutScore: 0,
      firstCutRank: 4,
      keepRank: 4,
      kept: false,
      ...unanchored,
    });
    expect(trace?.candidates[9]).toEqual({
      firstCutScore: 0,
      firstCutRank: 10,
      keepRank: 10,
      kept: false,
      anchored: false,
      contentChars: 3,
    });
    expect(trace?.ms.firstCut).toBeGreaterThanOrEqual(0);
    expect(trace?.ms.pick).toBeGreaterThanOrEqual(0);
    expect(contents(outcome.ordered).slice(0, 4)).toEqual(["c7", "c4", "c2", "c1"]);
  });

  it("reports search order and no first-cut requests when the first cut is skipped", async () => {
    const client = reportingClient({}, { c3: 0.7 });

    const outcome = await new DecisionRanker(client, settings).rank("q", candidates(3));

    expect(outcome.trace?.firstCut).toEqual({
      requests: 0,
      inputTokens: 0,
      shortened: 0,
    });
    expect(outcome.trace?.ms.firstCut).toBeGreaterThanOrEqual(0);
    const rest = { kept: true, anchored: false, contentChars: 2 };
    expect(outcome.trace?.candidates).toEqual([
      { firstCutRank: 1, keepRank: 1, pickProbability: 0.01, ...rest },
      { firstCutRank: 2, keepRank: 2, pickProbability: 0.01, ...rest },
      { firstCutRank: 3, keepRank: 3, pickProbability: 0.7, ...rest },
    ]);
  });

  it("fills the pick without metadata from a client that reports none", async () => {
    const { client } = fakeClient({ pick: { c1: 0.4 } });

    const outcome = await new DecisionRanker(client, settings).rank("q", candidates(2));

    expect(outcome.trace?.pick).toEqual({
      shortened: false,
      noneProbability: 0.05,
    });
  });
});

describe("DecisionRanker tuning settings", () => {
  /** One request the scripted client received, with its options. */
  interface Request {
    state: unknown;
    questions: Record<string, DecisionQuestion>;
    options: DecisionRequestOptions | undefined;
  }

  interface Script {
    /** First-cut score by excerpt; 0 when absent. */
    scores?: Record<string, number>;
    /** Choice probabilities by option key; 0.01 per source and 0.05 for none when absent. */
    pick?: Record<string, number>;
    /** The `enough` probability; 0.9 when absent. */
    enough?: number;
    /** The `complete` probability; 0.8 when absent. */
    complete?: number;
  }

  /**
   * A client answering from a script and recording every request with its
   * options; it answers only the questions asked. A pick request holding the
   * choice reports 100 input tokens, 90 processed and a latency of 10 ms. A
   * request with the yes/no questions alone (a split pick) reports 50 input
   * tokens, 150 processed, the mode asked for and 5 ms.
   */
  function scriptedClient(script: Script = {}) {
    const requests: Request[] = [];
    const client: DecisionClient = {
      async decide<K extends string>(
        state: unknown,
        questions: Record<K, DecisionQuestion>,
        _signal?: AbortSignal,
        options?: DecisionRequestOptions,
      ): Promise<Record<K, DecisionAnswer>> {
        const named = questions as Record<string, DecisionQuestion>;
        requests.push({ state, questions: named, options });
        const answers: Record<string, DecisionAnswer> = {};
        if ("fit" in named) {
          const { excerpt } = state as { excerpt: string };
          answers.fit = {
            type: "score",
            score: script.scores?.[excerpt] ?? 0,
            probabilities: [0.25, 0.25, 0.25, 0.25],
          };
          return answers as Record<K, DecisionAnswer>;
        }
        const best = named.best;
        if (best !== undefined) {
          const keys = best.type === "choice" ? Object.keys(best.options) : [];
          const scripted = script.pick ?? {};
          const probabilities = Object.fromEntries(
            keys.map((key) => [key, scripted[key] ?? (key === "none" ? 0.05 : 0.01)]),
          );
          answers.best = { type: "choice", choice: keys[0], probabilities };
        }
        if ("enough" in named) {
          answers.enough = { type: "yesno", probability: script.enough ?? 0.9 };
        }
        if ("complete" in named) {
          answers.complete = {
            type: "yesno",
            probability: script.complete ?? 0.8,
          };
        }
        options?.onMeta?.(
          best === undefined
            ? {
                inputTokens: 50,
                processedTokens: 150,
                shortened: false,
                ...(options.attentionMode === undefined
                  ? {}
                  : { attentionMode: options.attentionMode }),
                latencyMs: 5,
              }
            : {
                inputTokens: 100,
                processedTokens: 90,
                shortened: false,
                latencyMs: 10,
              },
        );
        return answers as Record<K, DecisionAnswer>;
      },
    };
    return {
      client,
      requests,
      firstCuts: () => requests.filter((request) => "fit" in request.questions),
      picks: () => requests.filter((request) => "best" in request.questions),
      verdicts: () =>
        requests.filter(
          (request) => "enough" in request.questions && !("best" in request.questions),
        ),
    };
  }

  /** The excerpt of a first-cut request. */
  const excerptOf = (request: Request) => (request.state as { excerpt: string }).excerpt;
  /** The sources of a pick request, in the order sent. */
  const sourcesOf = (request: Request) =>
    (request.state as { sources: Record<string, string> }).sources;

  /** 100 distinct characters, so any slice of it occurs once. */
  const hundred = Array.from({ length: 100 }, (_, i) =>
    String.fromCodePoint(0x4e00 + i),
  ).join("");
  const filler: StoreSearchResult = {
    url: "https://docs.example.com/filler",
    content: "filler",
    score: 0,
  };

  /**
   * The first-cut and pick excerpts of `target`, ranked first of two with
   * `keep` 1, `firstCutChars` 10 and `excerptChars` 20, and whether the trace
   * says it was anchored.
   */
  async function excerptsOf(target: StoreSearchResult, extra: Partial<RankerSettings>) {
    const { client, firstCuts, picks } = scriptedClient();
    const outcome = await new DecisionRanker(client, {
      ...settings,
      keep: 1,
      firstCutChars: 10,
      excerptChars: 20,
      ...extra,
    }).rank("q", [target, filler]);
    return {
      firstCut: excerptOf(firstCuts()[0]),
      pick: Object.values(sourcesOf(picks()[0]))[0],
      anchored: outcome.trace?.candidates[0].anchored,
    };
  }

  it("sends byte-identical requests with the defaults, whatever the results carry", async () => {
    const plain: StoreSearchResult[] = Array.from({ length: 10 }, (_, i) => ({
      url: `https://docs.example.com/p${i + 1}#part`,
      content: `start ${i} ${"y".repeat(1300)} match ${i} ${"z".repeat(9000)}`,
      score: 1,
    }));
    const enriched = plain.map((candidate, i) => ({
      ...candidate,
      matchedText: `match ${i}`,
      title: `Page ${i}`,
      headingPath: ["Guide", `Part ${i}`],
    }));
    const explicitDefaults: RankerSettings = {
      ...settings,
      excerptAnchor: "start",
      includeHeadings: false,
      keepRule: "first-cut",
      firstCutAttention: "",
      pickAttention: "",
      verdictAttention: "",
    };
    const serialize = (requests: Request[]) =>
      requests.map((request) =>
        JSON.stringify({
          state: request.state,
          questions: request.questions,
          options: Object.keys(request.options ?? {}),
        }),
      );

    const before = scriptedClient();
    await new DecisionRanker(before.client, settings).rank("q", plain);
    const after = scriptedClient();
    await new DecisionRanker(after.client, explicitDefaults).rank("q", enriched);

    expect(serialize(after.requests)).toEqual(serialize(before.requests));
    expect(before.firstCuts().map((request) => JSON.stringify(request.state))).toEqual(
      plain.map((candidate) =>
        JSON.stringify({ question: "q", excerpt: candidate.content.slice(0, 1200) }),
      ),
    );
    expect(before.picks()).toHaveLength(1);
    expect(JSON.stringify(before.picks()[0].state)).toBe(
      JSON.stringify({
        question: "q",
        sources: Object.fromEntries(
          plain
            .slice(0, 8)
            .map((candidate, i) => [`s${i + 1}`, candidate.content.slice(0, 8000)]),
        ),
      }),
    );
    expect(
      new Set(
        before.requests.map((request) => Object.keys(request.options ?? {}).join()),
      ),
    ).toEqual(new Set(["onMeta"]));
  });

  describe("excerptAnchor match", () => {
    it("cuts both excerpts at the match, kept full near the end", async () => {
      const cases: Array<
        [
          label: string,
          matchedText: string | undefined,
          firstCut: string,
          pick: string,
          anchored: boolean,
        ]
      > = [
        [
          "at the start",
          hundred.slice(0, 5),
          hundred.slice(0, 10),
          hundred.slice(0, 20),
          true,
        ],
        [
          "in the middle",
          hundred.slice(40, 45),
          hundred.slice(40, 50),
          hundred.slice(40, 60),
          true,
        ],
        [
          "near the end",
          hundred.slice(95, 98),
          hundred.slice(90, 100),
          hundred.slice(80, 100),
          true,
        ],
        ["not found", "not in the content", "not in the", hundred.slice(0, 20), false],
        [
          "without matched text",
          undefined,
          hundred.slice(0, 10),
          hundred.slice(0, 20),
          false,
        ],
      ];

      for (const [label, matchedText, firstCut, pick, anchored] of cases) {
        const target: StoreSearchResult = {
          url: "https://docs.example.com/target",
          content: hundred,
          score: 1,
          ...(matchedText === undefined ? {} : { matchedText }),
        };

        const excerpts = await excerptsOf(target, { excerptAnchor: "match" });

        expect.soft(excerpts, label).toEqual({ firstCut, pick, anchored });
      }
    });

    it("reads the whole content when it is no longer than the budget", async () => {
      const short = hundred.slice(0, 8);
      const target: StoreSearchResult = {
        url: "https://docs.example.com/target",
        content: short,
        score: 1,
        matchedText: short.slice(4, 6),
      };

      const excerpts = await excerptsOf(target, { excerptAnchor: "match" });

      expect(excerpts).toEqual({ firstCut: short, pick: short, anchored: true });
    });
  });

  it("puts the title and heading path in front of both excerpts with includeHeadings", async () => {
    const cases: Array<
      [label: string, fields: Partial<StoreSearchResult>, prefix: string]
    > = [
      [
        "title and path",
        { title: "Install guide", headingPath: ["Setup", "Linux"] },
        "[Install guide > Setup > Linux]\n",
      ],
      ["title only", { title: "Install guide" }, "[Install guide]\n"],
      ["path only", { headingPath: ["Setup", "Linux"] }, "[Setup > Linux]\n"],
      ["empty title", { title: "", headingPath: ["Setup"] }, "[Setup]\n"],
      ["neither", {}, ""],
      [
        "last heading repeats the title",
        { title: "Linux", headingPath: ["Setup", "Linux"] },
        "[Linux > Setup]\n",
      ],
    ];

    for (const [label, fields, prefix] of cases) {
      const target: StoreSearchResult = {
        url: "https://docs.example.com/target",
        content: hundred,
        score: 1,
        ...fields,
      };

      const excerpts = await excerptsOf(target, { includeHeadings: true });

      expect.soft(excerpts.firstCut, label).toBe(prefix + hundred.slice(0, 10));
      expect.soft(excerpts.pick, label).toBe(prefix + hundred.slice(0, 20));
    }
  });

  it("orders by the fused rank with keepRule fused, ties by search rank", async () => {
    // First-cut order c3, c2, c1, c4...: c1 (search 1, first cut 3) and c3
    // (search 3, first cut 1) tie at 1/11 + 1/13, above c2 at 2/12.
    const { client, picks, firstCuts } = scriptedClient({
      scores: { c3: 3, c2: 2, c1: 1 },
    });

    const outcome = await new DecisionRanker(client, {
      ...settings,
      keep: 2,
      keepRule: "fused",
    }).rank("q", candidates(12));

    expect(firstCuts()).toHaveLength(12);
    expect(Object.values(sourcesOf(picks()[0]))).toEqual(["c1", "c3"]);
    expect(contents(outcome.ordered)).toEqual([
      "c1",
      "c3",
      "c2",
      "c4",
      "c5",
      "c6",
      "c7",
      "c8",
      "c9",
      "c10",
      "c11",
      "c12",
    ]);
    const traced = outcome.trace?.candidates ?? [];
    expect(traced.slice(0, 3).map((c) => [c.firstCutRank, c.keepRank, c.kept])).toEqual([
      [3, 1, true],
      [2, 3, false],
      [1, 2, true],
    ]);
    expect(outcome.trace?.settings.keepRule).toBe("fused");
  });

  it("makes no first-cut request and keeps search order with keepRule search", async () => {
    const { client, picks, firstCuts } = scriptedClient({ pick: { s3: 0.6 } });

    const outcome = await new DecisionRanker(client, {
      ...settings,
      keep: 3,
      keepRule: "search",
    }).rank("q", candidates(6));

    expect(firstCuts()).toHaveLength(0);
    expect(Object.values(sourcesOf(picks()[0]))).toEqual(["c1", "c2", "c3"]);
    expect(contents(outcome.ordered)).toEqual(["c3", "c1", "c2", "c4", "c5", "c6"]);
    expect(outcome.trace?.firstCut).toEqual({
      requests: 0,
      inputTokens: 0,
      shortened: 0,
    });
    for (const [index, traced] of (outcome.trace?.candidates ?? []).entries()) {
      expect.soft(traced.firstCutScore).toBeUndefined();
      expect.soft(traced.firstCutRank).toBe(index + 1);
      expect.soft(traced.keepRank).toBe(index + 1);
    }
  });

  describe("verdictAttention", () => {
    const SPLIT: Partial<RankerSettings> = {
      pickAttention: "bidirectional",
      verdictAttention: "causal",
    };

    it("asks the choice and both yes/no questions in one request by default", async () => {
      const { client, requests } = scriptedClient();

      await new DecisionRanker(client, {
        ...settings,
        pickAttention: "bidirectional",
        verdictAttention: "",
      }).rank("q", candidates(2));

      expect(requests).toHaveLength(1);
      expect(Object.keys(requests[0].questions)).toEqual(["best", "enough", "complete"]);
      expect(requests[0].options?.attentionMode).toBe("bidirectional");
    });

    it("splits the pick into the choice and the yes/no questions over the same state, each in its mode", async () => {
      const { client, requests, picks, verdicts } = scriptedClient();

      await new DecisionRanker(client, { ...settings, ...SPLIT }).rank(
        "q",
        candidates(2),
      );

      expect(requests).toHaveLength(2);
      const [choice] = picks();
      const [verdict] = verdicts();
      expect(Object.keys(choice.questions)).toEqual(["best"]);
      expect(verdict.questions).toEqual({
        enough: ENOUGH_QUESTION,
        complete: COMPLETE_QUESTION,
      });
      expect(verdict.state).toEqual(choice.state);
      expect(choice.options?.attentionMode).toBe("bidirectional");
      expect(verdict.options?.attentionMode).toBe("causal");
    });

    it("starts both requests before either answers", async () => {
      let started = 0;
      let release: () => void = () => undefined;
      const gate = new Promise<void>((resolve) => {
        release = resolve;
      });
      const { client: inner } = scriptedClient();
      const client: DecisionClient = {
        async decide(state, questions, signal, options) {
          started++;
          if (started === 2) release();
          await gate;
          return inner.decide(state, questions, signal, options);
        },
      };

      await new DecisionRanker(client, { ...settings, ...SPLIT }).rank(
        "q",
        candidates(2),
      );

      expect(started).toBe(2);
    });

    it("gives the same outcome as one request with the same answers", async () => {
      const script = {
        pick: { s1: 0.2, s2: 0.6, none: 0.2 },
        enough: 0.35,
        complete: 0.15,
      };
      const run = async (extra: Partial<RankerSettings>) => {
        const outcome = await new DecisionRanker(scriptedClient(script).client, {
          ...settings,
          ...extra,
        }).rank("q", candidates(2));
        return {
          ordered: contents(outcome.ordered),
          answerProbability: outcome.answerProbability,
          bestProbability: outcome.bestProbability,
          completeProbability: outcome.completeProbability,
        };
      };

      expect(await run(SPLIT)).toEqual(await run({}));
      expect((await run(SPLIT)).answerProbability).toBe(0.35);
    });

    it("fails the pick as one request does when either request fails", async () => {
      const cases: Array<
        [label: string, failing: (q: Record<string, unknown>) => boolean]
      > = [
        ["choice", (questions) => "best" in questions],
        ["yes/no", (questions) => !("best" in questions) && "enough" in questions],
      ];

      for (const [label, failing] of cases) {
        const error = new DecisionUnavailableError("down");
        const { client: inner } = scriptedClient();
        const client: DecisionClient = {
          async decide(state, questions, signal, options) {
            if (failing(questions)) throw error;
            return inner.decide(state, questions, signal, options);
          },
        };

        await expect
          .soft(
            new DecisionRanker(client, { ...settings, ...SPLIT }).rank(
              "q",
              candidates(2),
            ),
            label,
          )
          .rejects.toBe(error);
      }
    });

    it("traces the setting and the yes/no request apart from the choice", async () => {
      const { client } = scriptedClient();

      const outcome = await new DecisionRanker(client, { ...settings, ...SPLIT }).rank(
        "q",
        candidates(2),
      );

      expect(outcome.trace?.settings.verdictAttention).toBe("causal");
      expect(outcome.trace?.pick).toMatchObject({
        inputTokens: 100,
        processedTokens: 90,
        latencyMs: 10,
        verdict: {
          inputTokens: 50,
          processedTokens: 150,
          attentionMode: "causal",
          latencyMs: 5,
        },
      });
    });

    it("traces no yes/no request with one request", async () => {
      const { client } = scriptedClient();

      const outcome = await new DecisionRanker(client, settings).rank("q", candidates(2));

      expect(outcome.trace?.settings.verdictAttention).toBe("");
      expect(outcome.trace?.pick).not.toHaveProperty("verdict");
    });
  });

  it("asks for a reading mode only in the step whose setting is set", async () => {
    const cases: Array<
      [label: string, extra: Partial<RankerSettings>, firstCut: unknown, pick: unknown]
    > = [
      ["defaults", {}, undefined, undefined],
      ["first cut", { firstCutAttention: "causal" }, "causal", undefined],
      ["pick", { pickAttention: "bidirectional" }, undefined, "bidirectional"],
    ];

    for (const [label, extra, firstCut, pick] of cases) {
      const { client, firstCuts, picks } = scriptedClient();

      await new DecisionRanker(client, { ...settings, keep: 2, ...extra }).rank(
        "q",
        candidates(4),
      );

      expect.soft(firstCuts(), label).toHaveLength(4);
      for (const request of firstCuts()) {
        expect.soft(request.options?.attentionMode, `${label}: first cut`).toBe(firstCut);
        expect
          .soft("attentionMode" in (request.options ?? {}), label)
          .toBe(firstCut !== undefined);
      }
      expect.soft(picks()[0].options?.attentionMode, `${label}: pick`).toBe(pick);
      expect
        .soft("attentionMode" in (picks()[0].options ?? {}), label)
        .toBe(pick !== undefined);
    }
  });
});
