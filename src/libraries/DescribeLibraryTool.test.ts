/**
 * Tests for the describe_library logic with a real catalog file, a real
 * directory and a fake document service.
 */

import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { LibraryNotFoundInStoreError } from "../store/errors";
import type { IDocumentManagement } from "../store/trpc/interfaces";
import type { LibrarySummary, ListPagesResult, VersionSummary } from "../store/types";
import { ValidationError } from "../tools/errors";
import type { LibrariesSettings } from "./config";
import { DescribeLibraryTool } from "./DescribeLibraryTool";
import { LibraryCatalog } from "./LibraryCatalog";
import { LibraryDirectory } from "./LibraryDirectory";

const SETTINGS: LibrariesSettings = {
  confidenceThreshold: 0.8,
  optionsPerQuestion: 100,
  familyLimit: 3,
  candidateLimit: 8,
  timeoutMs: 5000,
  catalogFile: "",
};

/** Indexed libraries: name, source URL and document count. */
const LIBRARIES: Array<[name: string, sourceUrl: string, documents: number]> = [
  ["Neon", "https://neon.com/docs/", 10],
  ["neon-serverless", "https://neon.com/docs/serverless", 5],
  ["supabase", "https://supabase.com/docs/", 8],
  ["fresh", "https://fresh.example.com/", 0],
];

let tmpDir: string;

beforeEach(() => {
  tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "docs-mcp-describe-test-"));
});

afterEach(() => {
  fs.rmSync(tmpDir, { recursive: true, force: true });
});

/** A document service holding {@link LIBRARIES}; the root page of each is titled "<name> Docs". */
function fakeDocService() {
  const summaries: LibrarySummary[] = LIBRARIES.map(([name, sourceUrl, documents]) => ({
    library: name,
    versions: [
      {
        id: 1,
        ref: { library: name, version: "" },
        status: "completed" as VersionSummary["status"],
        counts: { documents, uniqueUrls: documents },
        indexedAt: "2026-11-01T00:00:00.000Z",
        sourceUrl,
      },
    ],
  }));
  const listLibraries = vi.fn(async () => summaries);
  const listPages = vi.fn(
    async (name: string): Promise<ListPagesResult> => ({
      library: name,
      version: "",
      total: 1,
      pages: [{ url: "https://example.com/", title: `${name} Docs`, depth: 0 }],
      limit: 100,
      offset: 0,
      hasMore: false,
    }),
  );
  const validateLibraryExists = vi.fn(async (library: string) => {
    if (!LIBRARIES.some(([name]) => name.toLowerCase() === library.toLowerCase())) {
      throw new LibraryNotFoundInStoreError(library, []);
    }
  });
  const service = {
    listLibraries,
    listPages,
    validateLibraryExists,
  } as unknown as IDocumentManagement;
  return { service, listLibraries };
}

/** The tool over a catalog in the test's directory. */
function toolOf() {
  const { service, listLibraries } = fakeDocService();
  const catalogPath = path.join(tmpDir, "library-catalog.json");
  const catalog = new LibraryCatalog(catalogPath);
  const directory = new LibraryDirectory(service, catalog);
  const tool = new DescribeLibraryTool(service, catalog, directory, SETTINGS);
  return { tool, directory, listLibraries, catalogPath };
}

describe("DescribeLibraryTool", () => {
  it("reports the defaults when only the library is given", async () => {
    const { tool, catalogPath } = toolOf();

    const result = await tool.execute({ library: "neon" });

    expect(result).toEqual({
      library: "Neon",
      description: "Neon Docs",
      descriptionSource: "root page title",
      family: null,
      familySource: "rule",
      siblings: ["neon-serverless"],
    });
    expect(fs.existsSync(catalogPath)).toBe(false);
  });

  it("sets a description that later lookups and a new catalog see", async () => {
    const { tool, directory, catalogPath } = toolOf();

    const result = await tool.execute({
      library: "neon",
      description: "Serverless Postgres that scales to zero",
    });

    expect(result).toMatchObject({
      library: "Neon",
      description: "Serverless Postgres that scales to zero",
      descriptionSource: "set",
    });
    expect((await directory.find("neon"))?.description).toBe(
      "Serverless Postgres that scales to zero",
    );
    expect(new LibraryCatalog(catalogPath).get("neon")).toEqual({
      description: "Serverless Postgres that scales to zero",
    });
  });

  it("sets a family that replaces the rule", async () => {
    const { tool } = toolOf();
    await tool.execute({ library: "supabase", family: "postgres" });

    const result = await tool.execute({ library: "neon", family: "Postgres" });

    expect(result).toMatchObject({
      family: "Postgres",
      familySource: "set",
      siblings: ["supabase"],
    });
  });

  it("removes a set value with an empty string", async () => {
    const { tool } = toolOf();
    await tool.execute({ library: "neon", description: "Mine", family: "pg" });

    const result = await tool.execute({ library: "neon", description: "", family: "" });

    expect(result).toEqual({
      library: "Neon",
      description: "Neon Docs",
      descriptionSource: "root page title",
      family: null,
      familySource: "rule",
      siblings: ["neon-serverless"],
    });
  });

  it("throws the store's not-found error for an unknown library", async () => {
    const { tool } = toolOf();

    await expect(
      tool.execute({ library: "nope", description: "x" }),
    ).rejects.toBeInstanceOf(LibraryNotFoundInStoreError);
  });

  it("rejects a description with a line break or too long, and a family too long", async () => {
    const { tool, catalogPath } = toolOf();
    const cases: Array<
      [label: string, change: { description?: string; family?: string }]
    > = [
      ["line break", { description: "one\ntwo" }],
      ["long description", { description: "x".repeat(301) }],
      ["long family", { family: "f".repeat(61) }],
    ];

    for (const [label, change] of cases) {
      await expect
        .soft(tool.execute({ library: "neon", ...change }), label)
        .rejects.toBeInstanceOf(ValidationError);
    }
    expect(fs.existsSync(catalogPath)).toBe(false);
  });

  it("drops the directory's cached list after a change", async () => {
    const { tool, directory, listLibraries } = toolOf();
    await directory.list();
    const before = listLibraries.mock.calls.length;

    await tool.execute({ library: "neon", description: "Mine" });

    expect(listLibraries.mock.calls.length).toBeGreaterThan(before);
  });

  it("sets a value for a library that has no indexed documents yet", async () => {
    const { tool } = toolOf();

    const result = await tool.execute({
      library: "FRESH",
      description: "Fresh framework",
    });

    expect(result).toEqual({
      library: "fresh",
      description: "Fresh framework",
      descriptionSource: "set",
      family: null,
      familySource: "none",
      siblings: [],
    });
  });
});
