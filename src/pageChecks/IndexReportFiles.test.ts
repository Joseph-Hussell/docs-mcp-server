/**
 * Tests for the report files on a temporary directory.
 */
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { buildRunReport, type RunReport } from "./IndexReport";
import { IndexReportFiles, resolveReportDir } from "./IndexReportFiles";

let dir: string;

beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), "docs-mcp-index-reports-"));
});

afterEach(() => {
  fs.rmSync(dir, { recursive: true, force: true });
});

/** A report of a run of `kind` that finished at `finishedAt`. */
function report(
  kind: "index" | "refresh",
  finishedAt: string,
  library = "supabase",
  version = "",
): RunReport {
  return buildRunReport([], {
    kind,
    library,
    version,
    sourceUrl: "https://supabase.com/docs/",
    sourceTitle: "Supabase Docs",
    startedAt: new Date("2026-11-19T20:00:00Z"),
    finishedAt: new Date(finishedAt),
    status: "completed",
    listLimit: 200,
    lowValueThreshold: 0.5,
  });
}

describe("IndexReportFiles", () => {
  it("reads back a written report through a new instance", () => {
    const index = report("index", "2026-11-19T20:10:00Z");
    new IndexReportFiles(dir).writeIndex("Supabase", "", index);

    expect(new IndexReportFiles(dir).read("supabase", "")).toEqual({ index });
  });

  it("replaces a refresh report with an index report and keeps the index report on a refresh", () => {
    const files = new IndexReportFiles(dir);
    const first = report("index", "2026-11-19T20:10:00Z");
    const refresh = report("refresh", "2026-11-20T03:00:00Z");
    const second = report("index", "2026-11-21T20:10:00Z");

    files.writeIndex("supabase", "", first);
    files.writeRefresh("supabase", "", refresh);
    expect(files.read("supabase", "")).toEqual({ index: first, refresh });

    files.writeIndex("supabase", "", second);
    expect(files.read("supabase", "")).toEqual({ index: second });
  });

  it("finds the report whose run finished last", () => {
    const files = new IndexReportFiles(dir);
    files.writeIndex(
      "react",
      "18.0.0",
      report("index", "2026-11-19T10:00:00Z", "react", "18.0.0"),
    );
    files.writeIndex(
      "react",
      "19.0.0",
      report("index", "2026-11-18T10:00:00Z", "react", "19.0.0"),
    );
    files.writeRefresh(
      "react",
      "17.0.0",
      report("refresh", "2026-11-20T10:00:00Z", "react", "17.0.0"),
    );

    expect(files.latest("React")?.version).toBe("17.0.0");
    expect(files.latest("vue")).toBeNull();
  });

  it("names files after lower-cased, encoded names and the unversioned version", () => {
    const files = new IndexReportFiles(dir);
    const cases: Array<[library: string, version: string, file: string[]]> = [
      ["@scope/Pkg*", "1.0", ["%40scope%2Fpkg%2A", "1.0.json"]],
      ["..", "", [".%2E", "_unversioned.json"]],
      ["CON", "2.0.", ["%63on", "2.0%2E.json"]],
      ["Next.js Docs", "", ["next.js%20docs", "_unversioned.json"]],
    ];

    for (const [library, version, file] of cases) {
      const written = report("index", "2026-11-19T20:10:00Z", library, version);
      files.writeIndex(library, version, written);

      expect.soft(fs.existsSync(path.join(dir, ...file)), library).toBe(true);
      expect.soft(files.read(library, version), library).toEqual({ index: written });
    }
  });

  it("reads a file that is not a report as no report", () => {
    const files = new IndexReportFiles(dir);
    fs.mkdirSync(path.join(dir, "neon"), { recursive: true });
    const cases = ["{ not json", JSON.stringify({ index: { kind: "index" } }), "[]"];

    for (const content of cases) {
      fs.writeFileSync(path.join(dir, "neon", "_unversioned.json"), content);
      expect.soft(files.read("neon", ""), content).toBeNull();
      expect.soft(files.latest("neon"), content).toBeNull();
    }
  });

  it("gives the source page's title recorded by the last index run", () => {
    const files = new IndexReportFiles(dir);
    files.writeIndex("supabase", "", report("index", "2026-11-19T20:10:00Z"));

    expect(files.sourceTitle("supabase", "")).toBe("Supabase Docs");
    expect(files.sourceTitle("neon", "")).toBeNull();
  });
});

describe("resolveReportDir", () => {
  it("puts the reports beside the saved connections file unless reportDir is set", () => {
    const env = { DOCS_MCP_CONNECTIONS_FILE: path.join(dir, "conf", "connections.json") };

    expect(resolveReportDir({ pageChecks: { reportDir: "" } }, env)).toBe(
      path.join(dir, "conf", "index-reports"),
    );
    expect(resolveReportDir({ pageChecks: { reportDir: " /data/reports " } }, env)).toBe(
      "/data/reports",
    );
  });
});
