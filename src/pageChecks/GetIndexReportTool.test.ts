/**
 * Tests for the logic of `get_index_report` with a fake document service and
 * report files on a temporary directory.
 */
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { LibraryNotFoundInStoreError } from "../store/errors";
import type { IDocumentManagement } from "../store/trpc/interfaces";
import { ValidationError } from "../tools/errors";
import { type ContextLineSource, GetIndexReportTool } from "./GetIndexReportTool";
import { buildRunReport, type RunReport } from "./IndexReport";
import { IndexReportFiles } from "./IndexReportFiles";

let dir: string;
let reports: IndexReportFiles;

beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), "docs-mcp-get-index-report-"));
  reports = new IndexReportFiles(dir);
});

afterEach(() => {
  fs.rmSync(dir, { recursive: true, force: true });
});

/** A document service that knows the library "React". */
function fakeDocService() {
  const validateLibraryExists = vi.fn(async (library: string) => {
    if (library.toLowerCase() !== "react") {
      throw new LibraryNotFoundInStoreError(library);
    }
  });
  const docService = {
    validateLibraryExists,
    listLibraries: async () => [{ library: "React", versions: [] }],
  } as unknown as IDocumentManagement;
  return { docService, validateLibraryExists };
}

/** An index report of React `version` that finished at `finishedAt`. */
function indexReport(version: string, finishedAt: string): RunReport {
  return buildRunReport([], {
    kind: "index",
    library: "React",
    version,
    sourceUrl: "https://react.dev/",
    startedAt: new Date("2026-11-01T00:00:00Z"),
    finishedAt: new Date(finishedAt),
    status: "completed",
    listLimit: 200,
    lowValueThreshold: 0.5,
  });
}

describe("GetIndexReportTool", () => {
  it("returns the report of the requested version under the stored name", async () => {
    const report = indexReport("18.0.0", "2026-11-19T10:00:00Z");
    reports.writeIndex("React", "18.0.0", report);
    const tool = new GetIndexReportTool(fakeDocService().docService, reports);

    expect(await tool.execute({ library: "react", version: "18.0.0" })).toEqual({
      library: "React",
      version: "18.0.0",
      file: { index: report },
    });
  });

  it("returns the newest report without a version", async () => {
    reports.writeIndex("React", "18.0.0", indexReport("18.0.0", "2026-11-19T10:00:00Z"));
    const newest = indexReport("19.0.0", "2026-11-20T10:00:00Z");
    reports.writeIndex("React", "19.0.0", newest);
    const tool = new GetIndexReportTool(fakeDocService().docService, reports);

    expect(await tool.execute({ library: "react" })).toEqual({
      library: "React",
      version: "19.0.0",
      file: { index: newest },
    });
  });

  it("returns no file for a library without a report", async () => {
    const tool = new GetIndexReportTool(fakeDocService().docService, reports);

    expect(await tool.execute({ library: "react" })).toEqual({
      library: "React",
      version: null,
      file: null,
    });
    expect(await tool.execute({ library: "react", version: "17.0.0" })).toEqual({
      library: "React",
      version: "17.0.0",
      file: null,
    });
  });

  it("rejects an unknown library with the store's not-found error", async () => {
    reports.writeIndex("vue", "", {
      ...indexReport("", "2026-11-19T10:00:00Z"),
      library: "vue",
    });
    const tool = new GetIndexReportTool(fakeDocService().docService, reports);

    await expect(tool.execute({ library: "vue" })).rejects.toBeInstanceOf(
      LibraryNotFoundInStoreError,
    );
  });

  it("rejects an empty library name without asking the store", async () => {
    const { docService, validateLibraryExists } = fakeDocService();
    const tool = new GetIndexReportTool(docService, reports);

    await expect(tool.execute({ library: "  " })).rejects.toBeInstanceOf(ValidationError);
    expect(validateLibraryExists).not.toHaveBeenCalled();
  });
});

describe("GetIndexReportTool context lines", () => {
  /** A count of `withContext` of 8,361 chunks, with or without an answer model. */
  function contexts(withContext: number, hasAnswerModel: boolean) {
    const source: ContextLineSource = {
      countChunkContexts: vi.fn(async () => ({ chunks: 8361, withContext })),
      hasAnswerModel: () => hasAnswerModel,
    };
    return source;
  }

  it("adds the counts of the report's version when an answer model is configured", async () => {
    reports.writeIndex("React", "18.0.0", indexReport("18.0.0", "2026-11-19T10:00:00Z"));
    const source = contexts(0, true);
    const tool = new GetIndexReportTool(fakeDocService().docService, reports, source);

    const result = await tool.execute({ library: "react" });

    expect(result.contextLines).toEqual({ chunks: 8361, withContext: 0 });
    expect(source.countChunkContexts).toHaveBeenCalledWith("React", "18.0.0");
  });

  it("leaves the counts out without an answer model and without lines", async () => {
    reports.writeIndex("React", "18.0.0", indexReport("18.0.0", "2026-11-19T10:00:00Z"));
    const tool = new GetIndexReportTool(
      fakeDocService().docService,
      reports,
      contexts(0, false),
    );

    const result = await tool.execute({ library: "react", version: "18.0.0" });

    expect(result).not.toHaveProperty("contextLines");
  });

  it("adds the counts without an answer model when chunks have lines", async () => {
    reports.writeIndex("React", "18.0.0", indexReport("18.0.0", "2026-11-19T10:00:00Z"));
    const tool = new GetIndexReportTool(
      fakeDocService().docService,
      reports,
      contexts(4000, false),
    );

    const result = await tool.execute({ library: "react", version: "18.0.0" });

    expect(result.contextLines).toEqual({ chunks: 8361, withContext: 4000 });
  });

  it("counts nothing for a library version without a report", async () => {
    const source = contexts(4000, true);
    const tool = new GetIndexReportTool(fakeDocService().docService, reports, source);

    const result = await tool.execute({ library: "react", version: "17.0.0" });

    expect(result).not.toHaveProperty("contextLines");
    expect(source.countChunkContexts).not.toHaveBeenCalled();
  });
});
