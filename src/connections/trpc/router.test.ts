/**
 * Tests for the model connections procedures, called directly on a registry with
 * fake probes and a temporary saved file.
 */
import fs from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { initTRPC, TRPCError } from "@trpc/server";
import superjson from "superjson";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { defaults } from "../../utils/config";
import { ConnectionRegistry, type RegistryProbes } from "../ConnectionRegistry";
import { SavedConnectionsFile } from "../SavedConnectionsFile";
import { ConnectionTestFailedError, type LockReason, type ProbeResult } from "../types";
import { connectionsErrorFormatter, createConnectionsRouter } from "./router";

const PASS: ProbeResult = { ok: true, elapsedMs: 1, findings: [] };
const FAIL: ProbeResult = {
  ok: false,
  elapsedMs: 1,
  findings: [
    { level: "error", code: "unreachable", message: "Could not reach the server." },
  ],
};

const t = initTRPC.create({
  transformer: superjson,
  errorFormatter: connectionsErrorFormatter,
});

let directory: string;
let file: SavedConnectionsFile;

beforeEach(() => {
  directory = fs.mkdtempSync(path.join(tmpdir(), "docs-mcp-connections-router-"));
  file = new SavedConnectionsFile(path.join(directory, "connections.json"));
});

afterEach(() => {
  fs.rmSync(directory, { recursive: true, force: true });
});

function callerFor(
  options: { probe?: ProbeResult; lockReason?: LockReason; noRegistry?: boolean } = {},
) {
  const probe = async () => options.probe ?? PASS;
  const probes: RegistryProbes = { embedding: probe, decision: probe, answer: probe };
  const registry = new ConnectionRegistry(
    { ...defaults, app: { ...defaults.app, embeddingModel: "openai:embeddinggemma-2" } },
    {
      file,
      applied: { fromEnvironment: new Set(), applied: new Set() },
      env: {},
      probes,
      embeddingInfo: async () => ({
        provider: "openai",
        model: "embeddinggemma-2",
        dimensions: 768,
      }),
      ...(options.lockReason ? { lockReason: options.lockReason } : {}),
    },
  );
  const router = createConnectionsRouter(t, () =>
    options.noRegistry ? undefined : registry,
  );
  return t.createCallerFactory(router)({});
}

/** The rejection of a call, as a TRPCError. */
async function rejection(call: Promise<unknown>): Promise<TRPCError> {
  const error = await call.then(
    () => undefined,
    (caught: unknown) => caught,
  );
  if (!(error instanceof TRPCError))
    throw new Error("the call did not fail with a TRPCError");
  return error;
}

describe("connections router", () => {
  it("returns the view, a test result, and the view after save and clear", async () => {
    const caller = callerFor();

    const view = await caller.getModelConnections();
    const tested = await caller.testModelConnection({ kind: "decision" });
    const saved = await caller.saveModelConnection({
      kind: "decision",
      values: { baseUrl: "http://d:8741" },
    });
    const cleared = await caller.clearModelConnection({ kind: "decision" });

    expect(view).toMatchObject({ editable: true, connections: expect.any(Array) });
    expect(view.connections.map((connection) => connection.kind)).toEqual([
      "embedding",
      "decision",
      "answer",
    ]);
    expect(tested).toEqual(PASS);
    expect(saved.connections[1].state).toBe("unchecked");
    expect(cleared.connections[1].state).toBe("not_configured");
  });

  it("maps each registry error to its tRPC code with the message intact", async () => {
    const cases: Array<
      [label: string, call: () => Promise<unknown>, code: string, message: RegExp]
    > = [
      [
        "locked",
        () =>
          callerFor({ lockReason: "disabled" }).saveModelConnection({
            kind: "decision",
            values: { poolSize: "20" },
          }),
        "FORBIDDEN",
        /connections\.editable is false/,
      ],
      [
        "validation",
        () =>
          callerFor().saveModelConnection({
            kind: "decision",
            values: { poolSize: "0" },
          }),
        "BAD_REQUEST",
        /^poolSize: /,
      ],
      [
        "test failed",
        () =>
          callerFor({ probe: FAIL }).saveModelConnection({
            kind: "embedding",
            values: { model: "openai:embeddinggemma-2", apiKey: "k" },
          }),
        "PRECONDITION_FAILED",
        /Could not reach the server/,
      ],
      [
        "reindex",
        () =>
          callerFor().saveModelConnection({
            kind: "embedding",
            values: { model: "openai:nomic-embed-text", apiKey: "k" },
          }),
        "CONFLICT",
        /openai:embeddinggemma-2 to openai:nomic-embed-text/,
      ],
    ];
    for (const [label, call, code, message] of cases) {
      const error = await rejection(call());

      expect.soft(error.code, label).toBe(code);
      expect.soft(error.message, label).toMatch(message);
    }
  });

  it("gives the failed test's result to the client in the error data", async () => {
    const error = await rejection(
      callerFor({ probe: FAIL }).saveModelConnection({
        kind: "embedding",
        values: { model: "openai:embeddinggemma-2", apiKey: "k" },
      }),
    );

    const shape = connectionsErrorFormatter({
      shape: {
        message: error.message,
        code: -32012,
        data: { code: "PRECONDITION_FAILED", httpStatus: 412 },
      },
      error,
    });

    expect(error.cause).toBeInstanceOf(ConnectionTestFailedError);
    expect(shape.data.probeResult).toEqual(FAIL);
  });

  it("gives both models of an unconfirmed model change to the client in the error data", async () => {
    const error = await rejection(
      callerFor().saveModelConnection({
        kind: "embedding",
        values: { model: "openai:nomic-embed-text", apiKey: "k" },
      }),
    );

    const shape = connectionsErrorFormatter({
      shape: {
        message: error.message,
        code: -32009,
        data: { code: "CONFLICT", httpStatus: 409 },
      },
      error,
    });

    expect(shape.data.reindex).toEqual({
      storedModel: "openai:embeddinggemma-2",
      newModel: "openai:nomic-embed-text",
    });
    expect(shape.data.probeResult).toBeUndefined();
  });

  it("refuses save, clear and draft tests when locked, and still answers the view and tests", async () => {
    for (const reason of ["read_only", "disabled", "remote_worker"] as const) {
      const caller = callerFor({ lockReason: reason });

      const refused = [
        caller.saveModelConnection({ kind: "answer", values: { model: "openai:x" } }),
        caller.clearModelConnection({ kind: "answer" }),
        caller.testModelConnection({ kind: "answer", draft: { model: "openai:x" } }),
      ];
      for (const call of refused) {
        expect.soft((await rejection(call)).code, reason).toBe("FORBIDDEN");
      }
      const view = await caller.getModelConnections();
      expect.soft(view.lockedBecause, reason).toBe(reason);
      await expect
        .soft(caller.testModelConnection({ kind: "answer" }), reason)
        .resolves.toEqual(PASS);
    }
  });

  it("puts no key in any response", async () => {
    const marker = "marker-key-router-1";
    const caller = callerFor();
    const responses: unknown[] = [];

    responses.push(
      await caller.saveModelConnection({
        kind: "decision",
        values: { baseUrl: "http://d:8741", apiKey: marker },
      }),
      await caller.saveModelConnection({
        kind: "answer",
        values: { model: "openai:x", baseUrl: "http://a/v1", apiKey: marker },
      }),
      await caller.saveModelConnection({
        kind: "embedding",
        values: { model: "openai:embeddinggemma-2", apiKey: marker },
      }),
      await caller.getModelConnections(),
      await caller.testModelConnection({ kind: "decision" }),
      await rejection(
        caller.saveModelConnection({
          kind: "decision",
          values: { apiKey: marker, colour: "x" },
        }),
      ).then((error) => error.message),
    );

    expect(JSON.stringify(responses)).not.toContain(marker);
    expect(fs.readFileSync(file.path, "utf8")).toContain(marker);
  });

  it("answers PRECONDITION_FAILED in a process without a registry", async () => {
    const error = await rejection(callerFor({ noRegistry: true }).getModelConnections());

    expect(error.code).toBe("PRECONDITION_FAILED");
  });
});
