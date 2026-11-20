/**
 * Tests for choosing the library of a query with a fake decision client:
 * questions and rounds, the threshold, candidates, failures and the outcome.
 */

import { describe, expect, it, vi } from "vitest";
import type { DecisionRanker } from "../decision/DecisionRanker";
import type { DecisionStage } from "../decision/RankedSearchTool";
import {
  type DecisionAnswer,
  type DecisionClient,
  type DecisionQuestion,
  DecisionUnavailableError,
} from "../decision/types";
import type { LibrariesSettings } from "./config";
import {
  compareLibraryNames,
  type LibraryDirectory,
  type LibraryInfo,
} from "./LibraryDirectory";
import { LibraryResolver } from "./LibraryResolver";
import { referenceNamesFor } from "./referenceNames";

const SETTINGS: LibrariesSettings = {
  confidenceThreshold: 0.8,
  optionsPerQuestion: 100,
  familyLimit: 3,
  candidateLimit: 8,
  timeoutMs: 5000,
  catalogFile: "",
};

/** A library without family. */
function library(name: string, description = ""): LibraryInfo {
  return {
    name,
    description,
    descriptionSource: description === "" ? "none" : "set",
    familyLabel: null,
    familySource: "none",
    siblings: [],
  };
}

/** A directory listing `libraries`. */
function directoryOf(libraries: LibraryInfo[]): LibraryDirectory {
  return { list: vi.fn(async () => libraries) } as unknown as LibraryDirectory;
}

type Choice = Record<string, string>;

/**
 * A client that answers each library question with `answer(options)`: the
 * option key picked and the probability of every key.
 */
function fakeClient(
  answer: (options: Choice) => { choice: string; probabilities: Record<string, number> },
) {
  const decide = vi.fn(
    async (
      _state: unknown,
      questions: Record<string, DecisionQuestion>,
    ): Promise<Record<string, DecisionAnswer>> => {
      const question = questions.library;
      if (question.type !== "choice") throw new Error("expected a choice question");
      return { library: { type: "choice", ...answer(question.options) } };
    },
  );
  return { client: { decide } as unknown as DecisionClient, decide };
}

/** The key of the option offering `name`, alone or before its description. */
function keyOf(options: Choice, name: string): string | undefined {
  return Object.keys(options).find((k) => options[k].split(":")[0] === name);
}

/** The names offered in a question, without "none". */
function offered(options: Choice): string[] {
  return Object.entries(options)
    .filter(([key]) => key !== "none")
    .map(([, text]) => text.split(":")[0]);
}

/** The options of the first question `decide` was asked. */
function firstOptions(decide: ReturnType<typeof fakeClient>["decide"]): Choice {
  const question = decide.mock.calls[0][1].library;
  return question.type === "choice" ? question.options : {};
}

/** A client that picks the option whose text starts with `name`, with `probability`. */
function picking(name: string, probability: number) {
  return fakeClient((options) => {
    const choice = keyOf(options, name) ?? "none";
    const probabilities: Record<string, number> = {};
    for (const k of Object.keys(options)) {
      probabilities[k] = k === choice ? probability : (1 - probability) / 10;
    }
    return { choice, probabilities };
  });
}

/** A stage around `client`. */
function stageOf(client: DecisionClient): DecisionStage {
  return {
    client,
    ranker: {} as DecisionRanker,
    settings: { poolSize: 50, answerThreshold: 0.5, timeoutMs: 20_000, retryAfterMs: 0 },
  };
}

/** Libraries lib01..libNN. */
function numbered(count: number): LibraryInfo[] {
  return Array.from({ length: count }, (_, i) =>
    library(`lib${String(i + 1).padStart(2, "0")}`),
  );
}

describe("LibraryResolver", () => {
  it("asks one question with numbered keys and name: description texts", async () => {
    const { client, decide } = picking("neon", 0.97);
    const resolver = new LibraryResolver(
      directoryOf([library("supabase"), library("neon", "Serverless Postgres")]),
      () => stageOf(client),
      SETTINGS,
    );

    const result = await resolver.resolve("create a branch with the Neon CLI");

    expect(result).toEqual({ kind: "chosen", library: "neon", probability: 0.97 });
    expect(decide).toHaveBeenCalledOnce();
    expect(decide.mock.calls[0][0]).toEqual({
      question: "create a branch with the Neon CLI",
    });
    const names = [...referenceNamesFor(["supabase", "neon"]), "neon", "supabase"].sort(
      compareLibraryNames,
    );
    const options: Choice = {};
    names.forEach((name, index) => {
      options[`l${index + 1}`] = name === "neon" ? "neon: Serverless Postgres" : name;
    });
    options.none = "None of these, or the question does not say";
    expect(decide.mock.calls[0][1]).toEqual({
      library: {
        type: "choice",
        instructions: "Which library's documentation is the question about?",
        options,
      },
    });
    expect(offered(options)).toContain("react");
  });

  it("leaves out a reference name that an indexed library matches by name or prefix", async () => {
    const { client, decide } = picking("nextjs", 0.9);
    const resolver = new LibraryResolver(
      directoryOf([library("nextjs"), library("PostgreSQL")]),
      () => stageOf(client),
      SETTINGS,
    );

    await resolver.resolve("app router");

    const names = offered(firstOptions(decide));
    expect(names).toContain("nextjs");
    expect(names).toContain("PostgreSQL");
    expect(names).not.toContain("next.js");
    expect(names).not.toContain("postgres");
    expect(names).toContain("react");
  });

  it("says a question is about a reference name at the threshold, which is never a candidate", async () => {
    const libraries = [library("neon", "Neon Docs"), library("supabase")];

    const result = await new LibraryResolver(
      directoryOf(libraries),
      () => stageOf(picking("react", 0.8).client),
      SETTINGS,
    ).resolve("useEffect cleanup function in React");

    expect(result).toEqual({
      kind: "none",
      reason: "the question appears to be about react, which is not indexed",
      candidates: [
        { name: "neon", description: "Neon Docs", probability: expect.closeTo(0.02, 5) },
        { name: "supabase", description: "", probability: expect.closeTo(0.02, 5) },
      ],
    });
  });

  it("says the question does not say which library for a reference name below the threshold", async () => {
    const result = await new LibraryResolver(
      directoryOf([library("neon")]),
      () => stageOf(picking("react", 0.79).client),
      SETTINGS,
    ).resolve("useEffect cleanup");

    expect(result).toMatchObject({
      kind: "none",
      reason: "the question does not say which library it is about",
      candidates: [{ name: "neon" }],
    });
  });

  it("offers every library once in the first round and the picks in the next, each with the reference names", async () => {
    // Picks the first indexed library of every question.
    const { client, decide } = fakeClient((options) => {
      const choice =
        Object.keys(options).find((k) => options[k].startsWith("lib")) ?? "none";
      return { choice, probabilities: { [choice]: 0.9 } };
    });
    const libraries = numbered(7);
    const resolver = new LibraryResolver(directoryOf(libraries), () => stageOf(client), {
      ...SETTINGS,
      optionsPerQuestion: 3,
    });

    const result = await resolver.resolve("anything");

    const references = referenceNamesFor(libraries.map((l) => l.name));
    const asked = decide.mock.calls.map(([, questions]) => {
      const question = questions.library;
      return question.type === "choice" ? offered(question.options) : [];
    });
    expect(asked.map((names) => names.filter((name) => name.startsWith("lib")))).toEqual([
      ["lib01", "lib02", "lib03"],
      ["lib04", "lib05", "lib06"],
      ["lib07"],
      ["lib01", "lib04", "lib07"],
    ]);
    for (const names of asked) {
      expect
        .soft(names.filter((name) => !name.startsWith("lib")))
        .toEqual([...references].sort(compareLibraryNames));
    }
    expect(result).toEqual({ kind: "chosen", library: "lib01", probability: 0.9 });
  });

  it("advances only indexed libraries from a round", async () => {
    const { client, decide } = picking("react", 0.99);
    const resolver = new LibraryResolver(
      directoryOf(numbered(4)),
      () => stageOf(client),
      { ...SETTINGS, optionsPerQuestion: 2, candidateLimit: 2 },
    );

    const result = await resolver.resolve("useEffect cleanup function in React");

    expect(decide).toHaveBeenCalledTimes(2);
    expect(result).toEqual({
      kind: "none",
      reason: "the question does not say which library it is about",
      candidates: [
        { name: "lib01", description: "" },
        { name: "lib02", description: "" },
      ],
    });
  });

  it("chooses at the threshold and lists candidates just below it", async () => {
    const libraries = [library("neon", "Neon Docs"), library("supabase")];
    const chosen = await new LibraryResolver(
      directoryOf(libraries),
      () => stageOf(picking("neon", 0.8).client),
      SETTINGS,
    ).resolve("custom domain");
    const below = await new LibraryResolver(
      directoryOf(libraries),
      () => stageOf(picking("neon", 0.79).client),
      SETTINGS,
    ).resolve("custom domain");

    expect(chosen).toEqual({ kind: "chosen", library: "neon", probability: 0.8 });
    expect(below).toEqual({
      kind: "none",
      reason: "the question does not clearly identify one library (closest: neon, 0.79)",
      candidates: [
        { name: "neon", description: "Neon Docs", probability: 0.79 },
        { name: "supabase", description: "", probability: expect.closeTo(0.021, 5) },
      ],
    });
  });

  it("lists candidates by probability when the pick is none", async () => {
    const { client } = fakeClient((options) => {
      const probabilities: Record<string, number> = { none: 0.4 };
      for (const [name, probability] of [
        ["alpha", 0.1],
        ["beta", 0.3],
        ["gamma", 0.2],
        ["react", 0.35],
      ] as const) {
        probabilities[keyOf(options, name) ?? name] = probability;
      }
      return { choice: "none", probabilities };
    });
    const resolver = new LibraryResolver(
      directoryOf([library("alpha"), library("beta"), library("gamma")]),
      () => stageOf(client),
      { ...SETTINGS, candidateLimit: 2 },
    );

    const result = await resolver.resolve("how do I configure a custom domain");

    expect(result).toEqual({
      kind: "none",
      reason: "the question does not say which library it is about",
      candidates: [
        { name: "beta", description: "", probability: 0.3 },
        { name: "gamma", description: "", probability: 0.2 },
      ],
    });
  });

  it("lists candidates by shared words when every first-round pick is none", async () => {
    const { client, decide } = fakeClient(() => ({
      choice: "none",
      probabilities: { none: 0.9 },
    }));
    const resolver = new LibraryResolver(
      directoryOf([...numbered(4), library("zeta", "Custom domains")]),
      () => stageOf(client),
      { ...SETTINGS, optionsPerQuestion: 2, candidateLimit: 3 },
    );

    const result = await resolver.resolve("configure a custom domain");

    expect(decide).toHaveBeenCalledTimes(3);
    expect(result).toEqual({
      kind: "none",
      reason: "the question does not say which library it is about",
      candidates: [
        { name: "zeta", description: "Custom domains" },
        { name: "lib01", description: "" },
        { name: "lib02", description: "" },
      ],
    });
  });

  it("lists candidates by shared words, then by name, without a decision stage", async () => {
    const resolver = new LibraryResolver(
      directoryOf([
        library("alpha"),
        library("neon", "Serverless Postgres"),
        library("postgres-js", "Postgres client"),
      ]),
      () => null,
      SETTINGS,
    );

    const result = await resolver.resolve("Serverless Postgres branching");

    expect(result).toEqual({
      kind: "none",
      reason: "no library was named",
      candidates: [
        { name: "neon", description: "Serverless Postgres" },
        { name: "postgres-js", description: "Postgres client" },
        { name: "alpha", description: "" },
      ],
    });
  });

  it("gives none with the reason and never throws when the model fails or is late", async () => {
    const failing = fakeClient(() => {
      throw new DecisionUnavailableError("could not reach the decision model");
    }).client;
    const late = {
      decide: vi.fn(
        (_state: unknown, _questions: unknown, signal?: AbortSignal) =>
          new Promise((_, reject) => {
            signal?.addEventListener("abort", () => reject(signal.reason));
          }),
      ),
    } as unknown as DecisionClient;
    const cases: Array<[label: string, client: DecisionClient, reason: string]> = [
      ["failing", failing, "could not reach the decision model"],
      ["late", late, "the decision model did not choose a library within 20 ms"],
    ];

    for (const [label, client, reason] of cases) {
      const onOutcome = vi.fn();
      const stage = stageOf(client);
      const resolver = new LibraryResolver(
        directoryOf([library("neon")]),
        () => stage,
        { ...SETTINGS, timeoutMs: 20 },
        onOutcome,
      );

      const result = await resolver.resolve("branches");

      expect.soft(result, label).toEqual({
        kind: "none",
        reason: "no library was named and the decision model did not answer",
        candidates: [{ name: "neon", description: "" }],
      });
      expect
        .soft(onOutcome, label)
        .toHaveBeenCalledExactlyOnceWith({ ok: false, reason }, stage);
    }
  });

  it("tells the outcome listener once per resolution, with the stage", async () => {
    const onOutcome = vi.fn();
    const stage = stageOf(picking("lib01", 0.9).client);
    const resolver = new LibraryResolver(
      directoryOf(numbered(7)),
      () => stage,
      { ...SETTINGS, optionsPerQuestion: 3 },
      onOutcome,
    );

    await resolver.resolve("anything");

    expect(onOutcome).toHaveBeenCalledExactlyOnceWith({ ok: true }, stage);
  });

  it("gives none without asking the model when no library is indexed", async () => {
    const { client, decide } = picking("neon", 0.9);
    const onOutcome = vi.fn();
    const resolver = new LibraryResolver(
      directoryOf([]),
      () => stageOf(client),
      SETTINGS,
      onOutcome,
    );

    const result = await resolver.resolve("branches");

    expect(result).toEqual({
      kind: "none",
      reason: "no library is indexed",
      candidates: [],
    });
    expect(decide).not.toHaveBeenCalled();
    expect(onOutcome).not.toHaveBeenCalled();
  });
});
