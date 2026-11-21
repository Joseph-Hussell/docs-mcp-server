/**
 * Tests for the librarian trace file writer.
 */

import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { appendLibrarianTrace, type LibrarianTraceRecord } from "./trace";

let dir: string;

beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), "librarian-trace-"));
});

afterEach(() => {
  fs.rmSync(dir, { recursive: true, force: true });
});

/** A record for the query `query`. */
function record(query: string): LibrarianTraceRecord {
  return {
    ts: "2026-11-21T10:00:00.000Z",
    query,
    library: "neon",
    version: null,
    outcome: "answered",
    verdict: "yes",
    answerProbability: 0.9,
    ms: {
      search: 5,
      waiting: 0,
      classify: 30,
      answerModel: [1200],
      check: 40,
      total: 1280,
    },
    kind: { fromDecision: "howto", final: "howto" },
    sources: [
      {
        n: 1,
        url: "https://docs.example.com/a",
        chars: 2,
        text: "c1",
        pickProbability: 0.8,
        anchored: false,
      },
    ],
    rawAnswer: "STATUS: answered",
    modelCalls: 1,
    final: {
      status: "answered",
      answer: "Run c1 [1].",
      caveats: [],
      sources: [1],
    },
    settings: {
      sourceLimit: 5,
      sourceChars: 8000,
      totalChars: 40_000,
      supportThreshold: 0.5,
      sourceAnchor: "start",
    },
  };
}

describe("appendLibrarianTrace", () => {
  it("appends one JSON line per record, creating the folder", async () => {
    const file = path.join(dir, "nested", "folder", "trace.jsonl");

    await appendLibrarianTrace(file, record("first"));
    await appendLibrarianTrace(file, record("second"));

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

    await expect(appendLibrarianTrace(file, record("q"))).resolves.toBeUndefined();
    await expect(appendLibrarianTrace(file, record("q"))).resolves.toBeUndefined();
  });
});
