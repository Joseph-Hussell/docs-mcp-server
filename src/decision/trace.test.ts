/**
 * Tests for the decision trace file writer.
 */

import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { appendDecisionTrace, type DecisionTraceRecord } from "./trace";

let dir: string;

beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), "decision-trace-"));
});

afterEach(() => {
  fs.rmSync(dir, { recursive: true, force: true });
});

/** A record for the query `query`. */
function record(query: string): DecisionTraceRecord {
  return {
    ts: "2026-11-21T10:00:00.000Z",
    query,
    library: "neon",
    version: null,
    poolSize: 1,
    ms: { search: 5, firstCut: 0, pick: 40, total: 46 },
    firstCut: { requests: 0, inputTokens: 0, shortened: 0 },
    pick: {
      inputTokens: 300,
      shortened: false,
      noneProbability: 0.1,
    },
    candidates: [
      {
        url: "https://docs.example.com/a",
        searchRank: 1,
        firstCutRank: 1,
        keepRank: 1,
        kept: true,
        pickProbability: 0.9,
        anchored: false,
        contentChars: 1200,
        finalRank: 1,
      },
    ],
    answerProbability: 0.8,
    bestProbability: 0.9,
    verdict: "yes",
    mode: "ranked",
  };
}

describe("appendDecisionTrace", () => {
  it("appends one JSON line per record, creating the folder", async () => {
    const file = path.join(dir, "nested", "folder", "trace.jsonl");

    await appendDecisionTrace(file, record("first"));
    await appendDecisionTrace(file, record("second"));

    const lines = fs.readFileSync(file, "utf8").split("\n");
    expect(lines).toHaveLength(3);
    expect(lines[2]).toBe("");
    expect(JSON.parse(lines[0])).toEqual(record("first"));
    expect(JSON.parse(lines[1]).query).toBe("second");
  });

  it("resolves without throwing when the file cannot be written", async () => {
    // A directory where the file should be: appending to it fails.
    const file = path.join(dir, "is-a-folder");
    fs.mkdirSync(file);

    await expect(appendDecisionTrace(file, record("q"))).resolves.toBeUndefined();
    await expect(appendDecisionTrace(file, record("q"))).resolves.toBeUndefined();
  });
});
