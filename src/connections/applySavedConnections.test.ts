import fs from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  applySavedConnections,
  confirmEmbeddingStart,
  recordEmbeddingStartAttempt,
  resolveConnectionsFilePath,
} from "./applySavedConnections";
import { SavedConnectionsFile } from "./SavedConnectionsFile";
import type { SavedConnections, SavedEmbeddingStart } from "./types";

const embedding = {
  model: "openai:embeddinggemma-2",
  baseUrl: "http://127.0.0.1:8080/v1",
  apiKey: "saved-embedding-key",
};

describe("applySavedConnections", () => {
  let directory: string;
  let filePath: string;

  function save(data: SavedConnections): void {
    new SavedConnectionsFile(filePath).write(data);
  }

  function savedStart(): SavedEmbeddingStart | undefined {
    return new SavedConnectionsFile(filePath).load().embedding?.start;
  }

  beforeEach(() => {
    directory = fs.mkdtempSync(path.join(tmpdir(), "docs-mcp-apply-"));
    filePath = path.join(directory, "connections.json");
  });

  afterEach(() => {
    // Leave no pending start behind for the next test.
    applySavedConnections({}, path.join(directory, "missing.json"));
    fs.rmSync(directory, { recursive: true, force: true });
  });

  it("changes neither the environment nor the file when the module is imported", async () => {
    save({
      version: 1,
      embedding: { ...embedding, start: { confirmed: false, attempts: 1 } },
      decision: { baseUrl: "http://saved:8741" },
    });
    const before = fs.readFileSync(filePath, "utf8");
    vi.stubEnv("DOCS_MCP_CONNECTIONS_FILE", filePath);
    vi.stubEnv("DOCS_MCP_DECISION_BASE_URL", undefined);
    vi.stubEnv("DOCS_MCP_EMBEDDING_MODEL", undefined);
    vi.resetModules();

    try {
      await import("./applySavedConnections");

      expect(process.env.DOCS_MCP_DECISION_BASE_URL).toBeUndefined();
      expect(process.env.DOCS_MCP_EMBEDDING_MODEL).toBeUndefined();
      expect(fs.readFileSync(filePath, "utf8")).toBe(before);
    } finally {
      vi.unstubAllEnvs();
    }
  });

  it("sets a saved value only where the variable is undefined", () => {
    save({
      version: 1,
      decision: { baseUrl: "http://saved:8741", poolSize: "20" },
      answer: { model: "anthropic:claude-haiku-5-5", apiKey: "saved-answer-key" },
    });
    const env: NodeJS.ProcessEnv = { DOCS_MCP_DECISION_BASE_URL: "http://env:8741" };

    applySavedConnections(env, filePath);

    expect(env).toEqual({
      DOCS_MCP_DECISION_BASE_URL: "http://env:8741",
      DOCS_MCP_DECISION_POOL_SIZE: "20",
      DOCS_MCP_LIBRARIAN_MODEL: "anthropic:claude-haiku-5-5",
      DOCS_MCP_LIBRARIAN_API_KEY: "saved-answer-key",
    });
  });

  it("records which variables came from the environment and which it set", () => {
    save({ version: 1, decision: { baseUrl: "http://saved:8741", poolSize: "20" } });
    const env: NodeJS.ProcessEnv = {
      DOCS_MCP_DECISION_BASE_URL: "http://env:8741",
      ANTHROPIC_API_KEY: "env-anthropic-key",
      UNRELATED: "x",
    };

    const result = applySavedConnections(env, filePath);

    expect(result.fromEnvironment).toEqual(
      new Set(["DOCS_MCP_DECISION_BASE_URL", "ANTHROPIC_API_KEY"]),
    );
    expect(result.applied).toEqual(new Set(["DOCS_MCP_DECISION_POOL_SIZE"]));
  });

  it("never sets ANTHROPIC_API_KEY", () => {
    save({
      version: 1,
      answer: { model: "anthropic:claude-haiku-5-5", apiKey: "saved-answer-key" },
    });
    const env: NodeJS.ProcessEnv = {};

    applySavedConnections(env, filePath);

    expect(env.ANTHROPIC_API_KEY).toBeUndefined();
  });

  it("accepts the model change only when the accepted model is the configured one", () => {
    const cases: Array<[label: string, env: NodeJS.ProcessEnv, expected?: string]> = [
      ["saved model applied", {}, "true"],
      ["another model in the environment", { DOCS_MCP_EMBEDDING_MODEL: "openai:other" }],
      [
        "already decided by the environment",
        { DOCS_MCP_ACCEPT_MODEL_CHANGE: "false" },
        "false",
      ],
    ];
    for (const [label, env, expected] of cases) {
      save({
        version: 1,
        embedding: {
          ...embedding,
          start: { confirmed: false, attempts: 0, acceptedModel: embedding.model },
        },
      });

      applySavedConnections(env, filePath);

      expect.soft(env.DOCS_MCP_ACCEPT_MODEL_CHANGE, label).toBe(expected);
    }
  });

  it("skips unconfirmed embedding settings with a recorded attempt and marks them rejected", () => {
    save({
      version: 1,
      embedding: { ...embedding, start: { confirmed: false, attempts: 1 } },
      decision: { baseUrl: "http://saved:8741" },
    });
    const env: NodeJS.ProcessEnv = {};

    const result = applySavedConnections(env, filePath);

    expect(env).toEqual({ DOCS_MCP_DECISION_BASE_URL: "http://saved:8741" });
    expect(result.embeddingRejected).toEqual(expect.any(String));
    expect(savedStart()?.rejected?.reason).toBe(result.embeddingRejected);
  });

  it("keeps skipping rejected embedding settings at later starts", () => {
    save({
      version: 1,
      embedding: {
        ...embedding,
        start: {
          confirmed: false,
          attempts: 1,
          rejected: { at: "2026-11-18T00:00:00.000Z", reason: "failed" },
        },
      },
    });
    const env: NodeJS.ProcessEnv = {};

    const result = applySavedConnections(env, filePath);

    expect(env).toEqual({});
    expect(result.embeddingRejected).toBe("failed");
  });

  it("restores and applies the previous embedding settings when the new ones are rejected", () => {
    save({
      version: 1,
      embedding: {
        model: "openai:new-model",
        baseUrl: "http://new:8080/v1",
        apiKey: "new-key",
        start: { confirmed: false, attempts: 1, acceptedModel: "openai:new-model" },
        previous: { ...embedding },
      },
    });
    const env: NodeJS.ProcessEnv = {};

    const result = applySavedConnections(env, filePath);
    const written = new SavedConnectionsFile(filePath).load();
    recordEmbeddingStartAttempt();

    expect(env).toEqual({
      DOCS_MCP_EMBEDDING_MODEL: embedding.model,
      OPENAI_API_BASE: embedding.baseUrl,
      OPENAI_API_KEY: embedding.apiKey,
    });
    expect(result.embeddingRejected).toMatch(
      /previous embedding settings are in use again/,
    );
    expect(written.embedding).toEqual({
      ...embedding,
      start: {
        confirmed: true,
        attempts: 0,
        rejected: { at: expect.any(String), reason: result.embeddingRejected },
      },
    });
    // Restored settings are confirmed: no attempt is recorded for them.
    expect(new SavedConnectionsFile(filePath).load()).toEqual(written);
  });

  it("applies restored settings at later starts despite their rejected marker", () => {
    save({
      version: 1,
      embedding: {
        ...embedding,
        start: {
          confirmed: true,
          attempts: 0,
          rejected: { at: "2026-11-18T00:00:00.000Z", reason: "restored" },
        },
      },
    });
    const env: NodeJS.ProcessEnv = {};

    const result = applySavedConnections(env, filePath);

    expect(env.DOCS_MCP_EMBEDDING_MODEL).toBe(embedding.model);
    expect(result.embeddingRejected).toBeUndefined();
  });

  it("drops the previous embedding settings once the new ones are confirmed", () => {
    save({
      version: 1,
      embedding: {
        model: "openai:new-model",
        apiKey: "new-key",
        start: { confirmed: false, attempts: 0 },
        previous: { ...embedding },
      },
    });
    applySavedConnections({}, filePath);

    recordEmbeddingStartAttempt();
    confirmEmbeddingStart();

    expect(new SavedConnectionsFile(filePath).load().embedding).toEqual({
      model: "openai:new-model",
      apiKey: "new-key",
      start: { confirmed: true, attempts: 0 },
    });
  });

  it("does not set the model's alias when the setting's full name is defined", () => {
    save({ version: 1, embedding: { ...embedding } });
    const env: NodeJS.ProcessEnv = { DOCS_MCP_APP_EMBEDDING_MODEL: "openai:env-model" };

    const result = applySavedConnections(env, filePath);

    expect(env.DOCS_MCP_EMBEDDING_MODEL).toBeUndefined();
    expect(env.OPENAI_API_BASE).toBe(embedding.baseUrl);
    expect(result.fromEnvironment).toEqual(new Set(["DOCS_MCP_APP_EMBEDDING_MODEL"]));
  });

  it("leaves unconfirmed embedding settings alone when the environment defines every variable", () => {
    save({
      version: 1,
      embedding: { ...embedding, start: { confirmed: false, attempts: 1 } },
    });
    const env: NodeJS.ProcessEnv = {
      DOCS_MCP_EMBEDDING_MODEL: "openai:env-model",
      OPENAI_API_BASE: "http://env/v1",
      OPENAI_API_KEY: "env-key",
    };

    const result = applySavedConnections(env, filePath);
    recordEmbeddingStartAttempt();

    expect(result.embeddingRejected).toBeUndefined();
    expect(savedStart()).toEqual({ confirmed: false, attempts: 1 });
  });

  it("records an attempt before the store opens and confirms the settings after", () => {
    save({
      version: 1,
      embedding: {
        ...embedding,
        start: { confirmed: false, attempts: 0, acceptedModel: embedding.model },
      },
    });
    applySavedConnections({}, filePath);

    recordEmbeddingStartAttempt();
    const recorded = savedStart();
    confirmEmbeddingStart();

    expect(recorded).toEqual({
      confirmed: false,
      attempts: 1,
      acceptedModel: embedding.model,
    });
    expect(savedStart()).toEqual({ confirmed: true, attempts: 0 });
  });

  it("records nothing when no unconfirmed embedding settings were applied", () => {
    save({
      version: 1,
      embedding: { ...embedding, start: { confirmed: true, attempts: 0 } },
    });
    applySavedConnections({}, filePath);
    const before = fs.readFileSync(filePath, "utf8");

    recordEmbeddingStartAttempt();
    confirmEmbeddingStart();

    expect(fs.readFileSync(filePath, "utf8")).toBe(before);
  });

  it("throws nothing for a missing or unreadable file", () => {
    const env: NodeJS.ProcessEnv = {};

    // A directory in place of the file cannot be read as one.
    fs.mkdirSync(filePath);
    expect(() => applySavedConnections(env, filePath)).not.toThrow();
    expect(() =>
      applySavedConnections(env, path.join(directory, "none.json")),
    ).not.toThrow();
    expect(env).toEqual({});
  });

  it("finds the file through DOCS_MCP_CONNECTIONS_FILE", () => {
    expect(resolveConnectionsFilePath({ DOCS_MCP_CONNECTIONS_FILE: filePath })).toBe(
      filePath,
    );
    expect(resolveConnectionsFilePath({})).toMatch(/connections\.json$/);
  });
});
