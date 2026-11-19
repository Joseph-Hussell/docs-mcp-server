import fs from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { emptyConnections, SavedConnectionsFile } from "./SavedConnectionsFile";
import type { SavedConnections } from "./types";

const sample: SavedConnections = {
  version: 1,
  embedding: {
    model: "openai:embeddinggemma-2",
    baseUrl: "http://127.0.0.1:8080/v1",
    apiKey: "embedding-key",
    queryTemplate: "task: search result | query: {text}",
    documentTemplate: "title: none | text: {text}",
    start: { confirmed: false, attempts: 1, acceptedModel: "openai:embeddinggemma-2" },
    previous: { model: "openai:nomic-embed-text", apiKey: "previous-key" },
  },
  decision: { baseUrl: "http://127.0.0.1:8741", apiKey: "", poolSize: "50" },
  answer: { model: "anthropic:claude-haiku-5-5", apiKey: "answer-key" },
};

describe("SavedConnectionsFile", () => {
  let directory: string;
  let filePath: string;

  beforeEach(() => {
    directory = fs.mkdtempSync(path.join(tmpdir(), "docs-mcp-connections-"));
    filePath = path.join(directory, "config", "connections.json");
  });

  afterEach(() => {
    vi.restoreAllMocks();
    fs.rmSync(directory, { recursive: true, force: true });
  });

  it("reads back what it wrote", () => {
    const file = new SavedConnectionsFile(filePath);

    file.write(sample);

    expect(file.load()).toEqual(sample);
  });

  it("reads a missing file as empty", () => {
    expect(new SavedConnectionsFile(filePath).load()).toEqual(emptyConnections());
  });

  it("leaves the previous file intact and no temporary file when a write is interrupted", () => {
    const file = new SavedConnectionsFile(filePath);
    file.write(sample);
    const before = fs.readFileSync(filePath, "utf8");
    vi.spyOn(fs, "renameSync").mockImplementationOnce(() => {
      throw new Error("interrupted");
    });

    expect(() => file.write({ version: 1 })).toThrow("interrupted");

    expect(fs.readFileSync(filePath, "utf8")).toBe(before);
    expect(fs.readdirSync(path.dirname(filePath))).toEqual(["connections.json"]);
  });

  it.skipIf(process.platform === "win32")("writes the file for its owner only", () => {
    new SavedConnectionsFile(filePath).write(sample);

    expect(fs.statSync(filePath).mode & 0o777).toBe(0o600);
  });

  it("moves a malformed file aside and reads it as empty", () => {
    const cases: Array<[label: string, content: string]> = [
      ["not JSON", "{ not json"],
      ["wrong version", JSON.stringify({ version: 2 })],
      ["wrong value type", JSON.stringify({ version: 1, decision: { poolSize: 50 } })],
      [
        "previous not strings",
        JSON.stringify({ version: 1, embedding: { previous: { model: 1 } } }),
      ],
    ];
    for (const [label, content] of cases) {
      fs.mkdirSync(path.dirname(filePath), { recursive: true });
      fs.writeFileSync(filePath, content);

      const loaded = new SavedConnectionsFile(filePath).load();

      expect.soft(loaded, label).toEqual(emptyConnections());
      expect.soft(fs.existsSync(filePath), label).toBe(false);
      const moved = fs
        .readdirSync(path.dirname(filePath))
        .filter((name) => name.startsWith("connections.json.invalid-"));
      expect.soft(moved, label).toHaveLength(1);
      for (const name of moved) {
        fs.rmSync(path.join(path.dirname(filePath), name));
      }
    }
  });
});
