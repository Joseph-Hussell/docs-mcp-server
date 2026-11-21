/**
 * Tests for the two ranking steps with a fake decision client.
 */

import { describe, expect, it } from "vitest";
import type { StoreSearchResult } from "../store/types";
import { DecisionRanker, type RankerSettings } from "./DecisionRanker";
import {
  type DecisionAnswer,
  type DecisionClient,
  type DecisionQuestion,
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
