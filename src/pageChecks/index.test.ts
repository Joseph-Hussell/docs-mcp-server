/**
 * Tests for where the checks at indexing take their decision client from.
 */
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { type ConnectionRegistry, getConnectionRegistry } from "../connections";
import type { DecisionClient } from "../decision/types";
import { REFRESH_DEFAULT_CONFIG } from "../refresh/config";
import { PageOutcome, type ScraperProgressEvent } from "../scraper/types";
import type { DbPageChunk } from "../store/types";
import { PAGE_CHECKS_DEFAULT_CONFIG } from "./config";
import { createIngestion, storedPageOf } from "./index";

vi.mock("../connections", () => ({ getConnectionRegistry: vi.fn() }));

const fallbackDecide = vi.hoisted(() => vi.fn());
vi.mock("../decision/SystemOneClient", () => ({
  SystemOneClient: class {
    decide = fallbackDecide;
  },
}));

/** Answers that skip the page as an error page. */
const skipAnswers = {
  kind: { type: "choice", choice: "error", probabilities: { error: 0.9 } },
  worth: { type: "yesno", probability: 0.05 },
};

const event: ScraperProgressEvent = {
  pagesScraped: 1,
  totalPages: 1,
  totalDiscovered: 1,
  pagesIndexed: 1,
  currentUrl: "https://docs.example.com/missing",
  depth: 0,
  maxDepth: 1,
  outcome: PageOutcome.Stored,
  result: {
    url: "https://docs.example.com/missing",
    title: "Not found",
    sourceContentType: "text/html",
    contentType: "text/markdown",
    textContent: "404",
    links: [],
    errors: [],
    chunks: [{ types: ["text"], content: "404", section: { level: 0, path: [] } }],
  },
};

const job = {
  library: "example",
  version: "",
  sourceUrl: "https://docs.example.com/",
  isRefresh: false,
};

/** The mocked registry getter, as its no-argument form. */
const registryMock = () =>
  vi.mocked(getConnectionRegistry as () => ConnectionRegistry | undefined);

let reportDir: string;

beforeEach(() => {
  reportDir = fs.mkdtempSync(path.join(os.tmpdir(), "docs-mcp-ingestion-"));
  fallbackDecide.mockReset();
  registryMock().mockReset();
});

afterEach(() => {
  fs.rmSync(reportDir, { recursive: true, force: true });
});

/** A configuration with the decision model at `baseUrl` ("" for none). */
function configWith(baseUrl: string) {
  return {
    pageChecks: { ...PAGE_CHECKS_DEFAULT_CONFIG, reportDir },
    decision: { baseUrl, apiKey: "" },
    refresh: REFRESH_DEFAULT_CONFIG,
  };
}

describe("createIngestion", () => {
  it("uses the registry's decision client and reports to its decision connection", async () => {
    const decide = vi.fn(async () => skipAnswers);
    const stage = { client: { decide } as unknown as DecisionClient };
    const report = vi.fn();
    registryMock().mockReturnValue({
      decisionStage: () => stage,
      report,
    } as unknown as ConnectionRegistry);

    const reviewed = await createIngestion(configWith("http://fallback"))
      .begin(job)
      .review(event);

    expect(reviewed.outcome).toBe(PageOutcome.Skipped);
    expect(fallbackDecide).not.toHaveBeenCalled();
    expect(report).toHaveBeenCalledWith("decision", { ok: true }, stage);
  });

  it("checks no page when the registry has no decision model", async () => {
    registryMock().mockReturnValue({
      decisionStage: () => null,
      report: vi.fn(),
    } as unknown as ConnectionRegistry);

    const reviewed = await createIngestion(configWith("http://fallback"))
      .begin(job)
      .review(event);

    expect(reviewed).toEqual(event);
    expect(fallbackDecide).not.toHaveBeenCalled();
  });

  it("uses a client built from the decision section without a registry", async () => {
    registryMock().mockReturnValue(undefined);
    fallbackDecide.mockResolvedValue(skipAnswers);

    const reviewed = await createIngestion(configWith("http://127.0.0.1:8741"))
      .begin(job)
      .review(event);

    expect(reviewed.outcome).toBe(PageOutcome.Skipped);
  });

  it("checks no page without a registry and without a decision model", async () => {
    registryMock().mockReturnValue(undefined);

    const reviewed = await createIngestion(configWith("")).begin(job).review(event);

    expect(reviewed).toEqual(event);
  });

  it("writes the run's report to the configured directory", async () => {
    registryMock().mockReturnValue(undefined);
    const run = createIngestion(configWith("")).begin(job);

    await run.review(event);
    await run.finish("completed");

    expect(fs.existsSync(path.join(reportDir, "example", "_unversioned.json"))).toBe(
      true,
    );
  });
});

/** A chunk row of the stored page `url`. */
function row(
  content: string,
  metadata: DbPageChunk["metadata"],
  title: string | null = "Not found",
): DbPageChunk {
  return {
    id: content,
    page_id: 1,
    content,
    metadata,
    sort_order: 0,
    created_at: "2026-11-19 20:00:00",
    score: null,
    url: event.currentUrl,
    title,
  };
}

describe("storedPageOf", () => {
  it("turns chunk rows into a stored page", () => {
    expect(
      storedPageOf([
        row("404", { level: 0, path: [], types: ["text"] }),
        row("more", {}),
      ]),
    ).toEqual({
      title: "Not found",
      chunks: [
        { content: "404", path: [], level: 0, types: ["text"] },
        { content: "more", path: [], level: undefined, types: [] },
      ],
    });
  });

  it("gives null without rows", () => {
    expect(storedPageOf([])).toBeNull();
  });
});

describe("createIngestion with a store", () => {
  it("reports a page equal to its stored copy as unchanged", async () => {
    registryMock().mockReturnValue(undefined);
    const findChunksByUrl = vi.fn(async () => [
      row("404", { level: 0, path: [], types: ["text"] }),
    ]);

    const reviewed = await createIngestion(configWith(""), process.env, {
      findChunksByUrl,
    })
      .begin(job)
      .review(event);

    expect(findChunksByUrl).toHaveBeenCalledWith("example", "", event.currentUrl);
    expect(reviewed).toMatchObject({ outcome: PageOutcome.Unchanged, result: null });
  });
});
