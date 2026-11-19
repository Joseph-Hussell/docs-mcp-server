import fs from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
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
  });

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
