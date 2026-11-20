/**
 * Tests for the wrapper that resolves the library, with a fake answer-stage
 * search, a fake directory and a fake resolver.
 */

import { describe, expect, it, vi } from "vitest";
import type { DecisionRanker } from "../decision/DecisionRanker";
import type { DecisionStage } from "../decision/RankedSearchTool";
import type { DecisionClient } from "../decision/types";
import type {
  LibrarianSearchOptions,
  LibrarianSearchTool,
} from "../librarian/LibrarianSearchTool";
import { LibraryNotFoundInStoreError } from "../store/errors";
import { ValidationError } from "../tools/errors";
import type { LibrariesSettings } from "./config";
import type { LibraryDirectory, LibraryInfo } from "./LibraryDirectory";
import type { LibraryResolution, LibraryResolver } from "./LibraryResolver";
import { ResolvingSearchTool } from "./ResolvingSearchTool";

const SETTINGS: LibrariesSettings = {
  confidenceThreshold: 0.8,
  optionsPerQuestion: 100,
  familyLimit: 3,
  candidateLimit: 8,
  timeoutMs: 5000,
  catalogFile: "",
};

const STAGE: DecisionStage = {
  client: { decide: vi.fn() } as unknown as DecisionClient,
  ranker: {} as DecisionRanker,
  settings: { poolSize: 50, answerThreshold: 0.5, timeoutMs: 20_000, retryAfterMs: 0 },
};

const RESULTS = [{ url: "https://docs.example.com/a", content: "alpha", score: 0.9 }];

/** An answer-stage search returning one result, or throwing `error`. */
function fakeLibrarian(error?: Error) {
  const execute = vi.fn(async (_options: LibrarianSearchOptions) => {
    if (error) throw error;
    return { results: RESULTS };
  });
  return { librarian: { execute } as unknown as LibrarianSearchTool, execute };
}

/** A directory where `neon` has the siblings `neon-cli`, `neon-serverless`, `neon-ts`. */
function fakeDirectory(): LibraryDirectory {
  const neon: LibraryInfo = {
    name: "neon",
    description: "",
    descriptionSource: "none",
    familyLabel: null,
    familySource: "rule",
    siblings: ["neon-cli", "neon-serverless", "neon-ts"],
  };
  return {
    find: vi.fn(async (name: string) => (name.toLowerCase() === "neon" ? neon : null)),
  } as unknown as LibraryDirectory;
}

/** A resolver answering `resolution`. */
function fakeResolver(resolution: LibraryResolution) {
  const resolve = vi.fn(async () => resolution);
  return { resolver: { resolve } as unknown as LibraryResolver, resolve };
}

/** The wrapper over the fakes. */
function toolOf(
  librarian: LibrarianSearchTool,
  options: { stage?: DecisionStage | null; resolver?: LibraryResolver } = {},
) {
  const resolver =
    options.resolver ??
    fakeResolver({ kind: "none", reason: "no library was named", candidates: [] })
      .resolver;
  const stage = options.stage === undefined ? STAGE : options.stage;
  return new ResolvingSearchTool(
    librarian,
    fakeDirectory(),
    resolver,
    () => stage,
    SETTINGS,
  );
}

describe("ResolvingSearchTool", () => {
  it("passes a named library through unchanged with no stage or ranking off", async () => {
    const cases: Array<
      [label: string, stage: DecisionStage | null, ranking: "auto" | "off"]
    > = [
      ["no stage", null, "auto"],
      ["ranking off", STAGE, "off"],
    ];

    for (const [label, stage, ranking] of cases) {
      const { librarian, execute } = fakeLibrarian();
      const options = { library: "neon", query: "branches", limit: 5, ranking };

      const result = await toolOf(librarian, { stage }).execute(options);

      expect.soft(execute, label).toHaveBeenCalledExactlyOnceWith(options);
      expect.soft(result, label).toEqual({
        kind: "results",
        library: "neon",
        results: RESULTS,
      });
    }
  });

  it("adds the siblings of a named library, cut to familyLimit - 1", async () => {
    const { librarian, execute } = fakeLibrarian();

    await toolOf(librarian).execute({ library: "neon", query: "branches" });

    expect(execute).toHaveBeenCalledExactlyOnceWith({
      library: "neon",
      query: "branches",
      alsoSearch: ["neon-cli", "neon-serverless"],
    });
  });

  it("adds no siblings for an unknown library and passes the search's error on", async () => {
    const error = new LibraryNotFoundInStoreError("nope", []);
    const { librarian, execute } = fakeLibrarian(error);

    await expect(
      toolOf(librarian).execute({ library: "nope", query: "branches" }),
    ).rejects.toBe(error);
    expect(execute).toHaveBeenCalledExactlyOnceWith({
      library: "nope",
      query: "branches",
    });
  });

  it("searches the chosen library with its siblings and states the probability", async () => {
    const { librarian, execute } = fakeLibrarian();
    const { resolver, resolve } = fakeResolver({
      kind: "chosen",
      library: "neon",
      probability: 0.97,
    });

    const result = await toolOf(librarian, { resolver }).execute({
      query: "create a branch",
      limit: 5,
    });

    expect(resolve).toHaveBeenCalledExactlyOnceWith("create a branch");
    expect(execute).toHaveBeenCalledExactlyOnceWith({
      library: "neon",
      query: "create a branch",
      limit: 5,
      alsoSearch: ["neon-cli", "neon-serverless"],
    });
    expect(result).toEqual({
      kind: "results",
      library: "neon",
      chosenProbability: 0.97,
      results: RESULTS,
    });
  });

  it("treats an empty library name as left out", async () => {
    const { librarian } = fakeLibrarian();
    const { resolver, resolve } = fakeResolver({
      kind: "chosen",
      library: "neon",
      probability: 0.9,
    });

    await toolOf(librarian, { resolver }).execute({ library: "", query: "branches" });

    expect(resolve).toHaveBeenCalledOnce();
  });

  it("rejects a version without a library", async () => {
    const { librarian, execute } = fakeLibrarian();

    const run = toolOf(librarian).execute({ version: "18.x", query: "hooks" });

    await expect(run).rejects.toBeInstanceOf(ValidationError);
    await expect(run).rejects.toThrow(/`version` needs `library`/);
    expect(execute).not.toHaveBeenCalled();
  });

  it("returns no-library without searching when no library is chosen", async () => {
    const { librarian, execute } = fakeLibrarian();
    const candidates = [{ name: "neon", description: "Neon Docs", probability: 0.47 }];
    const { resolver } = fakeResolver({
      kind: "none",
      reason: "the question does not clearly identify one library (closest: neon, 0.47)",
      candidates,
    });

    const result = await toolOf(librarian, { resolver }).execute({
      query: "custom domain",
    });

    expect(result).toEqual({
      kind: "no-library",
      reason: "the question does not clearly identify one library (closest: neon, 0.47)",
      candidates,
    });
    expect(execute).not.toHaveBeenCalled();
  });
});
