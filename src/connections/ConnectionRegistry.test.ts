/**
 * Tests for the connection registry with fake probes and a temporary saved
 * file; the stage-swap tests send decision requests to a local HTTP stub.
 */
import fs from "node:fs";
import http from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import path from "node:path";
import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";
import { RankedSearchTool } from "../decision/RankedSearchTool";
import type { EmbeddingConfigInfo } from "../store/types";
import type { SearchTool } from "../tools/SearchTool";
import { type AppConfig, defaults } from "../utils/config";
import { logger } from "../utils/logger";
import {
  ConnectionRegistry,
  type RegistryDeps,
  type RegistryProbes,
} from "./ConnectionRegistry";
import { SavedConnectionsFile } from "./SavedConnectionsFile";
import {
  type ConnectionFieldView,
  type ConnectionKind,
  ConnectionsLockedError,
  type ConnectionsView,
  ConnectionTestFailedError,
  ConnectionValidationError,
  type LockReason,
  type ProbeResult,
  ReindexConfirmationRequiredError,
  type SavedConnections,
} from "./types";

const PASS: ProbeResult = { ok: true, elapsedMs: 1, findings: [] };
const FAIL: ProbeResult = {
  ok: false,
  elapsedMs: 1,
  findings: [
    { level: "error", code: "unreachable", message: "Could not reach the server." },
  ],
};

let directory: string;
let file: SavedConnectionsFile;

beforeEach(() => {
  directory = fs.mkdtempSync(path.join(tmpdir(), "docs-mcp-registry-"));
  file = new SavedConnectionsFile(path.join(directory, "connections.json"));
});

afterEach(() => {
  vi.restoreAllMocks();
  fs.rmSync(directory, { recursive: true, force: true });
});

/** A configuration from the defaults with some sections overridden. */
function configWith(overrides: {
  decision?: Partial<AppConfig["decision"]>;
  librarian?: Partial<AppConfig["librarian"]>;
  embeddingModel?: string;
  readOnly?: boolean;
}): AppConfig {
  return {
    ...defaults,
    app: {
      ...defaults.app,
      embeddingModel: overrides.embeddingModel ?? "openai:embeddinggemma-2",
    },
    decision: { ...defaults.decision, ...overrides.decision },
    librarian: { ...defaults.librarian, ...overrides.librarian },
  };
}

/** Fake probes that pass, recording what they were given. */
function fakeProbes(result: ProbeResult = PASS) {
  const probes = {
    embedding: vi.fn<RegistryProbes["embedding"]>(async () => result),
    decision: vi.fn<RegistryProbes["decision"]>(async () => result),
    answer: vi.fn<RegistryProbes["answer"]>(async () => result),
  };
  return probes;
}

interface Setup {
  config?: AppConfig;
  saved?: SavedConnections;
  env?: NodeJS.ProcessEnv;
  /** Variables defined before the startup step; defaults to none. */
  fromEnvironment?: string[];
  /** Variables the startup step set from saved values; defaults to none. */
  applied?: string[];
  probes?: Partial<RegistryProbes>;
  embeddingInfo?: (() => Promise<EmbeddingConfigInfo | null>) | null;
  lockReason?: LockReason;
}

function registryWith(setup: Setup = {}): ConnectionRegistry {
  if (setup.saved) file.write(setup.saved);
  const deps: RegistryDeps = {
    file,
    applied: {
      fromEnvironment: new Set(setup.fromEnvironment ?? []),
      applied: new Set(setup.applied ?? []),
    },
    env: setup.env ?? {},
    probes: setup.probes ?? fakeProbes(),
    ...(setup.embeddingInfo === null
      ? {}
      : {
          embeddingInfo:
            setup.embeddingInfo ??
            (async () => ({
              provider: "openai",
              model: "embeddinggemma-2",
              dimensions: 768,
            })),
        }),
    ...(setup.lockReason ? { lockReason: setup.lockReason } : {}),
  };
  return new ConnectionRegistry(setup.config ?? configWith({}), deps);
}

function field(
  view: ConnectionsView,
  kind: ConnectionKind,
  name: string,
): ConnectionFieldView {
  const connection = view.connections.find((candidate) => candidate.kind === kind);
  const found = connection?.fields.find((candidate) => candidate.name === name);
  if (!found) throw new Error(`no field ${kind}.${name}`);
  return found;
}

function stateOf(view: ConnectionsView, kind: ConnectionKind) {
  return view.connections.find((connection) => connection.kind === kind);
}

describe("ConnectionRegistry view", () => {
  it("reports each field's value and source: environment, saved or default", () => {
    const registry = registryWith({
      config: configWith({ decision: { baseUrl: "http://env:8741", poolSize: 20 } }),
      saved: { version: 1, decision: { poolSize: "20" } },
      fromEnvironment: ["DOCS_MCP_DECISION_BASE_URL"],
    });

    const view = registry.view();

    expect(field(view, "decision", "baseUrl")).toEqual({
      name: "baseUrl",
      variable: "DOCS_MCP_DECISION_BASE_URL",
      isKey: false,
      value: "http://env:8741",
      isSet: true,
      source: "environment",
      editable: false,
    });
    expect(field(view, "decision", "poolSize")).toMatchObject({
      value: "20",
      source: "saved",
      editable: true,
    });
    expect(field(view, "decision", "apiKey")).toMatchObject({
      isSet: false,
      source: "default",
      editable: true,
    });
  });

  it("counts ANTHROPIC_API_KEY as the answer key's environment source only for an anthropic model", () => {
    const anthropic = registryWith({
      config: configWith({ librarian: { model: "anthropic:claude-haiku-5-5" } }),
      env: { ANTHROPIC_API_KEY: "env-anthropic-key" },
      fromEnvironment: ["ANTHROPIC_API_KEY"],
    });
    const openai = registryWith({
      config: configWith({
        librarian: { model: "openai:qwen3", baseUrl: "http://x/v1" },
      }),
      env: { ANTHROPIC_API_KEY: "env-anthropic-key" },
      fromEnvironment: ["ANTHROPIC_API_KEY"],
    });

    expect(field(anthropic.view(), "answer", "apiKey")).toMatchObject({
      isSet: true,
      source: "environment",
      editable: false,
    });
    expect(field(openai.view(), "answer", "apiKey")).toMatchObject({
      isSet: false,
      source: "default",
    });
  });

  it("never puts a key in a view", () => {
    const marker = "marker-key-registry-1";
    const registry = registryWith({
      config: configWith({
        decision: { baseUrl: "http://d:8741", apiKey: marker },
        librarian: {
          model: "openai:qwen3",
          baseUrl: "http://a/v1",
          apiKey: `${marker}-a`,
        },
      }),
      saved: {
        version: 1,
        embedding: { apiKey: `${marker}-e` },
        decision: { apiKey: marker },
        answer: { apiKey: `${marker}-a` },
      },
      env: { OPENAI_API_KEY: `${marker}-e` },
    });

    const view = registry.view();

    expect(JSON.stringify(view)).not.toContain(marker);
    for (const kind of ["embedding", "decision", "answer"] as const) {
      const key = field(view, kind, "apiKey");
      expect.soft(key, kind).not.toHaveProperty("value");
      expect.soft(key.isSet, kind).toBe(true);
    }
  });

  it("makes the address read-only while the key comes from the environment", () => {
    const registry = registryWith({
      config: configWith({ decision: { baseUrl: "http://d:8741", apiKey: "env-key" } }),
      fromEnvironment: ["DOCS_MCP_DECISION_API_KEY"],
    });

    expect(field(registry.view(), "decision", "baseUrl").editable).toBe(false);
  });

  it("reports the states of the decision and answer connections", async () => {
    const unconfigured = registryWith();
    const configured = registryWith({
      config: configWith({
        decision: { baseUrl: "http://d:8741" },
        librarian: { model: "openai:qwen3", baseUrl: "http://a/v1" },
      }),
    });

    expect(stateOf(unconfigured.view(), "decision")?.state).toBe("not_configured");
    expect(stateOf(unconfigured.view(), "answer")?.state).toBe("not_configured");
    expect(stateOf(configured.view(), "decision")?.state).toBe("unchecked");

    configured.report("decision", {
      ok: false,
      reason: "could not reach the decision model",
    });
    configured.report("answer", { ok: true });
    const view = configured.view();

    expect(stateOf(view, "decision")).toMatchObject({
      state: "failing",
      lastError: "could not reach the decision model",
      lastCheckedAt: expect.stringMatching(/^\d{4}-\d\d-\d\dT/),
    });
    expect(stateOf(view, "answer")).toMatchObject({ state: "working" });
  });

  it("reports the embedding states: working, not configured, waiting for a restart, rejected", async () => {
    const working = registryWith();
    await working.refresh();
    const none = registryWith({ embeddingInfo: async () => null });
    await none.refresh();
    const pending = registryWith({
      saved: {
        version: 1,
        embedding: { model: "openai:x", start: { confirmed: false, attempts: 0 } },
      },
    });
    // Each registry reads the shared file on first use.
    const pendingState = stateOf(pending.view(), "embedding")?.state;
    const rejected = registryWith({
      saved: {
        version: 1,
        embedding: {
          model: "openai:x",
          start: {
            confirmed: false,
            attempts: 1,
            rejected: { at: "2026-11-18T00:00:00.000Z", reason: "the start failed" },
          },
        },
      },
    });

    expect(stateOf(working.view(), "embedding")?.state).toBe("unchecked");
    expect(stateOf(none.view(), "embedding")?.state).toBe("not_configured");
    expect(pendingState).toBe("restart_required");
    expect(stateOf(rejected.view(), "embedding")).toMatchObject({
      state: "rejected_at_start",
      lastError: "the start failed",
    });
  });
});

describe("ConnectionRegistry save and clear", () => {
  it("saves a field and reports it as saved", async () => {
    const registry = registryWith();

    const view = await registry.save("decision", {
      baseUrl: "http://d:8741",
      poolSize: "30",
    });

    expect(field(view, "decision", "baseUrl")).toMatchObject({
      value: "http://d:8741",
      source: "saved",
    });
    expect(file.load().decision).toEqual({ baseUrl: "http://d:8741", poolSize: "30" });
  });

  it("removes a saved value for an empty one", async () => {
    const registry = registryWith({
      saved: { version: 1, decision: { poolSize: "30" } },
    });

    await registry.save("decision", { poolSize: "" });

    expect(file.load().decision).toBeUndefined();
    expect(field(registry.view(), "decision", "poolSize")).toMatchObject({
      value: "50",
      source: "default",
    });
  });

  it("refuses a field that comes from the environment, naming it", async () => {
    const registry = registryWith({
      config: configWith({ decision: { baseUrl: "http://env:8741" } }),
      fromEnvironment: ["DOCS_MCP_DECISION_BASE_URL"],
    });

    const error = await registry
      .save("decision", { baseUrl: "http://other:8741" })
      .catch((caught: unknown) => caught);

    expect(error).toBeInstanceOf(ConnectionValidationError);
    expect(error).toMatchObject({ field: "baseUrl" });
    expect(file.load().decision).toBeUndefined();
  });

  it("refuses the address while the key comes from the environment", async () => {
    const registry = registryWith({
      config: configWith({ decision: { baseUrl: "http://d:8741", apiKey: "env-key" } }),
      fromEnvironment: ["DOCS_MCP_DECISION_API_KEY"],
    });

    await expect(
      registry.save("decision", { baseUrl: "http://evil:8741" }),
    ).rejects.toThrow(ConnectionValidationError);
  });

  it("refuses malformed values, naming the field and never the value", async () => {
    const cases: Array<
      [kind: ConnectionKind, values: Record<string, string>, field: string]
    > = [
      ["decision", { colour: "blue" }, "colour"],
      ["decision", { baseUrl: "ftp://d" }, "baseUrl"],
      ["decision", { baseUrl: "not a url" }, "baseUrl"],
      ["decision", { poolSize: "0" }, "poolSize"],
      ["decision", { poolSize: "101" }, "poolSize"],
      ["decision", { poolSize: "2.5" }, "poolSize"],
      ["decision", { poolSize: "many" }, "poolSize"],
      ["answer", { model: "qwen3" }, "model"],
      ["answer", { model: "openai:" }, "model"],
      ["answer", { requestOptions: "[1,2]" }, "requestOptions"],
      ["answer", { requestOptions: "{nope" }, "requestOptions"],
      ["embedding", { model: "vertex:text-embedding-004" }, "model"],
      ["embedding", { queryTemplate: "query: " }, "queryTemplate"],
      ["embedding", { documentTemplate: "passage:" }, "documentTemplate"],
    ];
    const registry = registryWith();
    for (const [kind, values, name] of cases) {
      const error = await registry.save(kind, values).catch((caught: unknown) => caught);

      expect.soft(error, `${kind}.${name}`).toBeInstanceOf(ConnectionValidationError);
      expect.soft(error, `${kind}.${name}`).toMatchObject({ field: name });
      expect
        .soft(error instanceof Error ? error.message : "", `${kind}.${name}`)
        .not.toContain(Object.values(values)[0] || "\u0000");
    }
  });

  it("drops the saved key when the address changes without a new key", async () => {
    const saved: SavedConnections = {
      version: 1,
      decision: { baseUrl: "http://d:8741", apiKey: "saved-key" },
    };
    const cases: Array<[label: string, values: Record<string, string>, key?: string]> = [
      ["new address, no key", { baseUrl: "http://other:8741" }, undefined],
      ["new address, empty key", { baseUrl: "http://other:8741", apiKey: "" }, undefined],
      [
        "new address, new key",
        { baseUrl: "http://other:8741", apiKey: "new-key" },
        "new-key",
      ],
      ["same address", { baseUrl: "http://d:8741" }, "saved-key"],
      ["other field", { poolSize: "20" }, "saved-key"],
    ];
    for (const [label, values, key] of cases) {
      const registry = registryWith({ saved });

      await registry.save("decision", values);

      expect.soft(file.load().decision?.apiKey, label).toBe(key);
    }
  });

  it("refuses save, clear and draft tests when locked, and still answers view and tests", async () => {
    for (const reason of ["read_only", "disabled", "remote_worker"] as const) {
      const probes = fakeProbes();
      const registry = registryWith({
        config: configWith({ decision: { baseUrl: "http://d:8741" } }),
        lockReason: reason,
        probes,
      });

      const attempts = [
        registry.save("decision", { poolSize: "20" }),
        registry.clear("decision"),
        registry.test("decision", { poolSize: "20" }),
      ];
      for (const attempt of attempts) {
        await expect.soft(attempt, reason).rejects.toThrow(ConnectionsLockedError);
      }
      const view = registry.view();
      expect.soft(view.editable, reason).toBe(false);
      expect.soft(view.lockedBecause, reason).toBe(reason);
      expect.soft(field(view, "decision", "poolSize").editable, reason).toBe(false);
      await expect.soft(registry.test("decision"), reason).resolves.toEqual(PASS);
      expect.soft(file.load(), reason).toEqual({ version: 1 });
    }
  });

  it("clears the saved values of a connection", async () => {
    const registry = registryWith({
      saved: {
        version: 1,
        decision: { baseUrl: "http://d:8741" },
        answer: { model: "openai:x" },
      },
    });

    const view = await registry.clear("decision");

    expect(file.load()).toEqual({ version: 1, answer: { model: "openai:x" } });
    expect(field(view, "decision", "baseUrl")).toMatchObject({
      value: "",
      source: "default",
    });
  });
});

describe("ConnectionRegistry test", () => {
  it("tests the effective values and records the state; a draft test records nothing", async () => {
    const probes = fakeProbes(FAIL);
    const registry = registryWith({
      config: configWith({ decision: { baseUrl: "http://d:8741", poolSize: 30 } }),
      probes,
    });

    await registry.test("decision", { poolSize: "40" });
    const afterDraft = stateOf(registry.view(), "decision")?.state;
    await registry.test("decision");

    expect(probes.decision.mock.calls[0][0]).toEqual({
      baseUrl: "http://d:8741",
      apiKey: "",
      poolSize: 40,
    });
    expect(probes.decision.mock.calls[1][0].poolSize).toBe(30);
    expect(afterDraft).toBe("unchecked");
    expect(stateOf(registry.view(), "decision")).toMatchObject({
      state: "failing",
      lastError: "Could not reach the server.",
    });
  });

  it("never sends an existing key to a new address in a draft test", async () => {
    const probes = fakeProbes();
    const registry = registryWith({
      config: configWith({
        decision: { baseUrl: "http://d:8741", apiKey: "saved-key" },
        librarian: { model: "openai:qwen3", baseUrl: "http://a/v1" },
      }),
      saved: { version: 1, decision: { baseUrl: "http://d:8741", apiKey: "saved-key" } },
      env: { ANTHROPIC_API_KEY: "env-anthropic-key" },
      fromEnvironment: ["ANTHROPIC_API_KEY"],
      probes,
    });

    await registry.test("decision", { baseUrl: "http://other:8741" });
    await registry.test("decision", { baseUrl: "http://other:8741", apiKey: "new-key" });
    await registry.test("decision", { baseUrl: "http://d:8741" });
    // The fallback key of an anthropic model is not sent to a new address either.
    await registry.test("answer", {
      model: "anthropic:claude-haiku-5-5",
      baseUrl: "http://other/v1",
    });
    await registry.test("answer", { model: "anthropic:claude-haiku-5-5" });

    expect(probes.decision.mock.calls.map(([values]) => values.apiKey)).toEqual([
      "",
      "new-key",
      "saved-key",
    ]);
    expect(probes.answer.mock.calls[0][0].apiKey).toBe("");
    expect(probes.answer.mock.calls[0][1].env).toEqual({});
    expect(probes.answer.mock.calls[1][1].env).toEqual({
      ANTHROPIC_API_KEY: "env-anthropic-key",
    });
  });
});

describe("ConnectionRegistry embedding save", () => {
  it("tests the submitted values and writes nothing when the test fails", async () => {
    const probes = fakeProbes(FAIL);
    const registry = registryWith({ probes });

    const error = await registry
      .save("embedding", {
        model: "openai:embeddinggemma-2",
        baseUrl: "http://e:8080/v1",
        apiKey: "e-key",
      })
      .catch((caught: unknown) => caught);

    expect(error).toBeInstanceOf(ConnectionTestFailedError);
    expect(error).toMatchObject({ result: FAIL });
    expect(probes.embedding.mock.calls[0][0]).toEqual({
      model: "openai:embeddinggemma-2",
      baseUrl: "http://e:8080/v1",
      apiKey: "e-key",
      queryTemplate: "",
      documentTemplate: "",
    });
    expect(file.load()).toEqual({ version: 1 });
  });

  it("requires confirmation for a model other than the stored one", async () => {
    const registry = registryWith();

    const error = await registry
      .save("embedding", { model: "openai:nomic-embed-text", apiKey: "e-key" })
      .catch((caught: unknown) => caught);

    expect(error).toBeInstanceOf(ReindexConfirmationRequiredError);
    expect(error).toMatchObject({
      storedModel: "openai:embeddinggemma-2",
      newModel: "openai:nomic-embed-text",
    });
    expect(file.load()).toEqual({ version: 1 });
  });

  it("writes a confirmed model change with the accepted model and waits for a restart", async () => {
    const registry = registryWith();

    const view = await registry.save(
      "embedding",
      { model: "openai:nomic-embed-text", apiKey: "e-key" },
      { confirmReindex: true },
    );

    expect(file.load().embedding).toEqual({
      model: "openai:nomic-embed-text",
      apiKey: "e-key",
      start: { confirmed: false, attempts: 0, acceptedModel: "openai:nomic-embed-text" },
    });
    expect(stateOf(view, "embedding")?.state).toBe("restart_required");
  });

  it("saves the same model without confirmation and without an accepted model", async () => {
    const registry = registryWith();

    await registry.save("embedding", {
      model: "openai:embeddinggemma-2",
      apiKey: "e-key",
    });

    expect(file.load().embedding?.start).toEqual({ confirmed: false, attempts: 0 });
  });
});

describe("ConnectionRegistry stages", () => {
  it("replaces the decision stage after a save, with the new settings, and the answer stage too", async () => {
    const registry = registryWith({
      config: configWith({
        decision: { baseUrl: "http://d:8741" },
        librarian: { model: "openai:qwen3", baseUrl: "http://a/v1" },
      }),
      saved: { version: 1, decision: { baseUrl: "http://d:8741" } },
    });
    const decisionBefore = registry.decisionStage();
    const answerBefore = registry.answerStage();

    await registry.save("decision", { poolSize: "20" });

    expect(registry.decisionStage()).not.toBe(decisionBefore);
    expect(registry.decisionStage()?.settings.poolSize).toBe(20);
    expect(registry.answerStage()).not.toBe(answerBefore);
    expect(registry.answerStage()).not.toBeNull();
  });

  it("drops a value that only the loaded configuration held once its connection is saved", async () => {
    const registry = registryWith({
      config: configWith({ decision: { baseUrl: "http://from-config-yaml:8741" } }),
    });

    await registry.save("decision", { poolSize: "20" });

    expect(field(registry.view(), "decision", "baseUrl")).toMatchObject({
      value: "",
      source: "default",
    });
    expect(registry.decisionStage()).toBeNull();
  });

  it("replaces only the answer stage after an answer save", async () => {
    const registry = registryWith({
      config: configWith({ decision: { baseUrl: "http://d:8741" } }),
    });
    const decisionBefore = registry.decisionStage();

    await registry.save("answer", { model: "openai:qwen3", baseUrl: "http://a/v1" });

    expect(registry.decisionStage()).toBe(decisionBefore);
    expect(registry.answerStage()).not.toBeNull();
  });

  it("gives the effective answer settings, before and after an answer save", async () => {
    const registry = registryWith({
      config: configWith({
        librarian: { model: "openai:start", baseUrl: "http://s/v1" },
      }),
    });
    expect(registry.answerSettings()).toMatchObject({
      model: "openai:start",
      baseUrl: "http://s/v1",
    });

    await registry.save("answer", { model: "openai:qwen3", baseUrl: "http://a/v1" });

    expect(registry.answerSettings()).toMatchObject({
      model: "openai:qwen3",
      baseUrl: "http://a/v1",
      sourceLimit: defaults.librarian.sourceLimit,
    });
  });

  it("removes a stage when its connection is cleared to nothing", async () => {
    const registry = registryWith({
      saved: { version: 1, decision: { baseUrl: "http://d:8741" } },
      config: configWith({ decision: { baseUrl: "http://d:8741" } }),
    });

    await registry.clear("decision");

    expect(registry.decisionStage()).toBeNull();
  });

  it("logs no key while saving and testing", async () => {
    const marker = "marker-key-registry-2";
    const logged: string[] = [];
    for (const method of ["debug", "info", "warn", "error"] as const) {
      vi.spyOn(logger, method).mockImplementation((message: string) => {
        logged.push(message);
      });
    }
    const registry = registryWith();

    await registry.save("decision", { baseUrl: "http://d:8741", apiKey: marker });
    await registry.save("answer", {
      model: "openai:qwen3",
      baseUrl: "http://a/v1",
      apiKey: marker,
    });
    await registry.test("decision");
    registry.report("answer", { ok: false, reason: `the server said ${marker}` });

    expect(logged.join("\n")).not.toContain(marker);
    expect(JSON.stringify(registry.view())).not.toContain(marker);
  });
});

describe("ConnectionRegistry with the ranked search", () => {
  let server: http.Server;
  let stubUrl: string;
  const requested: string[] = [];
  let failOld = false;

  beforeAll(async () => {
    server = http.createServer((req, res) => {
      const chunks: Buffer[] = [];
      req.on("data", (chunk: Buffer) => chunks.push(chunk));
      req.on("end", () => {
        requested.push(req.url ?? "");
        if (failOld && req.url?.startsWith("/old/")) {
          res.writeHead(503).end();
          return;
        }
        const body = JSON.parse(Buffer.concat(chunks).toString("utf8")) as {
          state: { sources: Record<string, string> };
        };
        const probabilities: Record<string, number> = { none: 0 };
        for (const key of Object.keys(body.state.sources)) probabilities[key] = 0.5;
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(
          JSON.stringify({
            answers: {
              best: { choice: "s1", probabilities },
              enough: { noul: 0.9 },
              complete: { noul: 0.8 },
            },
          }),
        );
      });
    });
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    stubUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  });

  beforeEach(() => {
    requested.length = 0;
    failOld = false;
  });

  afterAll(async () => {
    server.closeAllConnections();
    await new Promise((resolve) => server.close(resolve));
  });

  /** A search returning three results, after `gate` resolves. */
  function searchTool(gate: Promise<void> = Promise.resolve()): SearchTool {
    const execute = async () => {
      await gate;
      return {
        results: [1, 2, 3].map((n) => ({
          url: `https://docs.example.com/${n}`,
          content: `text ${n}`,
          score: 1,
        })),
      };
    };
    return { execute } as unknown as SearchTool;
  }

  it("finishes a call started before a save on the old stage", async () => {
    const registry = registryWith({
      config: configWith({ decision: { baseUrl: `${stubUrl}/old` } }),
    });
    let open = (): void => {};
    const gate = new Promise<void>((resolve) => {
      open = resolve;
    });
    const tool = new RankedSearchTool(searchTool(gate), () => registry.decisionStage());

    const inFlight = tool.execute({ library: "x", query: "q" });
    await registry.save("decision", { baseUrl: `${stubUrl}/new` });
    open();
    await inFlight;
    await tool.execute({ library: "x", query: "q" });

    expect(requested).toEqual(["/old/v1/systemone", "/new/v1/systemone"]);
  });

  it("uses a saved stage on the next call without the old stage's pause, and reports outcomes", async () => {
    failOld = true;
    const registry = registryWith({
      config: configWith({ decision: { baseUrl: `${stubUrl}/old` } }),
    });
    const tool = new RankedSearchTool(
      searchTool(),
      () => registry.decisionStage(),
      (outcome, stage) => registry.report("decision", outcome, stage),
    );
    await tool.execute({ library: "x", query: "q" });
    const failing = stateOf(registry.view(), "decision");

    await registry.save("decision", { baseUrl: `${stubUrl}/new` });
    const result = await tool.execute({ library: "x", query: "q" });

    expect(failing).toMatchObject({ state: "failing" });
    expect(failing?.lastError).toMatch(/HTTP 503/);
    expect(result.report?.mode).toBe("ranked");
    expect(stateOf(registry.view(), "decision")?.state).toBe("working");
  });
});

describe("ConnectionRegistry embedding fall-back", () => {
  const confirmed = {
    model: "openai:embeddinggemma-2",
    apiKey: "old-key",
    start: { confirmed: true, attempts: 0 },
  };

  it("keeps the confirmed embedding settings as the previous ones when new ones are saved", async () => {
    const registry = registryWith({ saved: { version: 1, embedding: confirmed } });

    await registry.save("embedding", { apiKey: "new-key" });

    expect(file.load().embedding?.previous).toEqual({
      model: "openai:embeddinggemma-2",
      apiKey: "old-key",
    });
  });

  it("keeps the existing previous settings when saving over an unconfirmed save", async () => {
    const registry = registryWith({
      saved: {
        version: 1,
        embedding: {
          model: "openai:embeddinggemma-2",
          apiKey: "pending-key",
          start: { confirmed: false, attempts: 0 },
          previous: { model: "openai:embeddinggemma-2", apiKey: "old-key" },
        },
      },
    });

    await registry.save("embedding", { apiKey: "newer-key" });

    expect(file.load().embedding).toMatchObject({
      apiKey: "newer-key",
      previous: { model: "openai:embeddinggemma-2", apiKey: "old-key" },
    });
  });

  it("discards an unconfirmed save on clear, restoring the previous settings or nothing", async () => {
    const pending = {
      model: "openai:nomic-embed-text",
      apiKey: "pending-key",
      start: { confirmed: false, attempts: 0 },
    };
    const withPrevious = registryWith({
      saved: {
        version: 1,
        embedding: {
          ...pending,
          previous: { model: "openai:embeddinggemma-2", apiKey: "old-key" },
        },
      },
      applied: ["DOCS_MCP_EMBEDDING_MODEL", "OPENAI_API_KEY"],
    });
    await withPrevious.refresh();

    const restoredView = await withPrevious.clear("embedding");
    const restored = file.load();
    const without = registryWith({ saved: { version: 1, embedding: pending } });
    await without.clear("embedding");

    expect(restored.embedding).toEqual({
      model: "openai:embeddinggemma-2",
      apiKey: "old-key",
      start: { confirmed: true, attempts: 0 },
    });
    expect(stateOf(restoredView, "embedding")?.state).toBe("unchecked");
    expect(file.load().embedding).toBeUndefined();
  });

  it("refuses to clear saved embedding settings the server is running on", async () => {
    const registry = registryWith({
      saved: { version: 1, embedding: confirmed },
      applied: ["DOCS_MCP_EMBEDDING_MODEL"],
    });

    const error = await registry.clear("embedding").catch((caught: unknown) => caught);

    expect(error).toBeInstanceOf(ConnectionValidationError);
    expect(error).toMatchObject({ field: "model" });
    expect(error instanceof Error ? error.message : "").toMatch(/environment.*restarted/);
    expect(file.load().embedding).toEqual(confirmed);
  });

  it("removes saved embedding settings that the server is not running on", async () => {
    const registry = registryWith({ saved: { version: 1, embedding: confirmed } });

    await registry.clear("embedding");

    expect(file.load().embedding).toBeUndefined();
  });

  it("treats the model as from the environment when the setting's full name is defined", () => {
    const registry = registryWith({ fromEnvironment: ["DOCS_MCP_APP_EMBEDDING_MODEL"] });

    expect(field(registry.view(), "embedding", "model")).toMatchObject({
      source: "environment",
      editable: false,
    });
  });
});

describe("ConnectionRegistry outcomes", () => {
  it("ignores a late outcome from a stage that has been replaced", async () => {
    const registry = registryWith({
      config: configWith({ decision: { baseUrl: "http://d:8741" } }),
      saved: { version: 1, decision: { baseUrl: "http://d:8741" } },
    });
    const old = registry.decisionStage();
    if (!old) throw new Error("no decision stage");

    await registry.save("decision", { poolSize: "20" });
    registry.report("decision", { ok: false, reason: "old stage failed" }, old);
    const afterLate = stateOf(registry.view(), "decision")?.state;
    const current = registry.decisionStage();
    if (!current) throw new Error("no decision stage");
    registry.report("decision", { ok: true }, current);

    expect(afterLate).toBe("unchecked");
    expect(stateOf(registry.view(), "decision")?.state).toBe("working");
  });
});
