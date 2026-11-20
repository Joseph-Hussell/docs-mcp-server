import fs from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import type { Embeddings } from "@langchain/core/embeddings";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { IDocumentManagement } from "../store/trpc/interfaces";
import { type AppConfig, defaults } from "../utils/config";
import { SavedConnectionsFile } from "./SavedConnectionsFile";

function configWith(readOnly: boolean, editable: boolean): AppConfig {
  return {
    ...defaults,
    app: { ...defaults.app, readOnly },
    connections: { editable },
  };
}

const docService = {
  getEmbeddingConfigInfo: async () => null,
} as unknown as IDocumentManagement;

describe("getConnectionRegistry", () => {
  let directory: string;

  beforeEach(() => {
    directory = fs.mkdtempSync(path.join(tmpdir(), "docs-mcp-connections-index-"));
    vi.resetModules();
  });

  afterEach(() => {
    fs.rmSync(directory, { recursive: true, force: true });
    vi.restoreAllMocks();
  });

  function depsIn(dir: string) {
    return {
      file: new SavedConnectionsFile(path.join(dir, "connections.json")),
      applied: undefined,
      env: {},
    };
  }

  function gemmaWith(queryTemplate: string, documentTemplate: string): AppConfig {
    return {
      ...defaults,
      app: { ...defaults.app, embeddingModel: "openai:embeddinggemma-300m" },
      embeddings: { ...defaults.embeddings, queryTemplate, documentTemplate },
    };
  }

  async function templateWarnings(config: AppConfig): Promise<string[]> {
    const { logger } = await import("../utils/logger");
    const warned: string[] = [];
    vi.spyOn(logger, "warn").mockImplementation((message: string) => {
      warned.push(message);
    });
    const { getConnectionRegistry } = await import("./index");
    getConnectionRegistry(config, depsIn(directory));
    getConnectionRegistry(config, depsIn(directory));
    return warned.filter((message) => message.includes("Embedding templates"));
  }

  it("creates one registry per process and returns it afterwards", async () => {
    const { getConnectionRegistry } = await import("./index");
    const deps = {
      file: new SavedConnectionsFile(path.join(directory, "connections.json")),
      applied: undefined,
      env: {},
    };

    const before = getConnectionRegistry();
    const first = getConnectionRegistry(defaults, deps);
    const second = getConnectionRegistry(configWith(true, false), deps);

    expect(before).toBeUndefined();
    expect(second).toBe(first);
    expect(getConnectionRegistry()).toBe(first);
  });

  it("warns once when the templates are not the embedding model family's", async () => {
    const warned = await templateWarnings(
      gemmaWith("search_query: {text}", "search_document: {text}"),
    );

    expect(warned).toEqual([
      '⚠️  Embedding templates do not match the model openai:embeddinggemma-300m: expected query template "task: search result | query: {text}" and document template "title: none | text: {text}". The wrong prefixes lower search quality without any error; changing them needs a re-index.',
    ]);
  });

  it("shows the embedding connection failing after a failed query embedding and working after the next one", async () => {
    const { logger } = await import("../utils/logger");
    vi.spyOn(logger, "warn").mockImplementation(() => undefined);
    const { getConnectionRegistry } = await import("./index");
    const { QueryEmbedder, setQueryEmbeddingListener } = await import(
      "../queryEmbedding"
    );
    const registry = getConnectionRegistry(defaults, depsIn(directory));
    const embedQuery = vi
      .fn<(text: string) => Promise<number[]>>()
      .mockRejectedValueOnce(new Error("connect ECONNREFUSED"))
      .mockResolvedValueOnce([0.1, 0.2]);
    const embeddings = { embedQuery } as unknown as Embeddings;
    const embedder = new QueryEmbedder({ timeoutMs: 1000, retryAfterMs: 0 });
    const embeddingState = () =>
      registry.view().connections.find((connection) => connection.kind === "embedding");

    try {
      await embedder.embed(embeddings, "hooks");
      const failed = embeddingState();
      await embedder.embed(embeddings, "hooks");
      const recovered = embeddingState();

      expect(failed?.state).toBe("failing");
      expect(failed?.lastError).toBe("the embedding model could not be reached");
      expect(recovered?.state).toBe("working");
      expect(recovered?.lastError).toBeUndefined();
    } finally {
      setQueryEmbeddingListener(null);
    }
  });

  it("does not warn when the templates are the embedding model family's", async () => {
    const warned = await templateWarnings(
      gemmaWith("task: search result | query: {text}", "title: none | text: {text}"),
    );

    expect(warned).toEqual([]);
  });
});

describe("createRegistryDeps", () => {
  it("locks for read-only mode, a disabled page and a remote worker, in that order", async () => {
    const { connectionsLockReason } = await import("./index");

    expect(connectionsLockReason(configWith(true, false), true)).toBe("read_only");
    expect(connectionsLockReason(configWith(false, false), true)).toBe("disabled");
    expect(connectionsLockReason(configWith(false, true), true)).toBe("remote_worker");
    expect(connectionsLockReason(configWith(false, true), false)).toBeUndefined();
  });

  it("reads the store's embedding model only when the store is local", async () => {
    const { createRegistryDeps } = await import("./index");

    const local = createRegistryDeps(configWith(false, true), docService, false);
    const remote = createRegistryDeps(configWith(false, true), docService, true);

    expect(local.embeddingInfo).toBeTypeOf("function");
    expect(local.lockReason).toBeUndefined();
    expect(remote.embeddingInfo).toBeUndefined();
    expect(remote.lockReason).toBe("remote_worker");
  });
});
