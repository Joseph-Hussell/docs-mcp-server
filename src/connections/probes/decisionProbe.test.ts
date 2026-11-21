/**
 * Tests for the decision connection test against a local HTTP stub server.
 */
import http from "node:http";
import type { AddressInfo } from "node:net";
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
import { logger } from "../../utils/logger";
import type { ProbeResult } from "../types";
import {
  type DecisionProbeContext,
  type DecisionProbeValues,
  decisionProbe,
} from "./decisionProbe";

/** A `/v1/systemone` request body as the stub sees it. */
interface SystemOneBody {
  state: { sources?: Record<string, string>; excerpt?: string };
  questions: Record<string, unknown>;
}

/** How the stub behaves in one test. */
interface StubBehaviour {
  /** Status and body for a `/v1/systemone` request. */
  systemOne: (body: SystemOneBody) => { status: number; body: unknown };
  /** Delay of each first-cut request (ms). */
  firstCutDelayMs: number;
  /** Body of `GET /v1/models`; 404 when undefined. */
  models?: unknown;
  /** Body of `GET /props`; 404 when undefined. */
  props?: unknown;
}

let server: http.Server;
let baseUrl: string;
let behaviour: StubBehaviour;
const systemOneBodies: SystemOneBody[] = [];

/** Answers every question correctly: yes for the check, a score, a choice. */
function goodAnswers(body: SystemOneBody): { status: number; body: unknown } {
  const answers: Record<string, unknown> = {};
  if ("enough" in body.questions) answers.enough = { noul: 0.97 };
  if ("complete" in body.questions) answers.complete = { noul: 0.8 };
  if ("fit" in body.questions) {
    answers.fit = { score: 2.1, probabilities: [0.1, 0.1, 0.4, 0.4] };
  }
  if ("best" in body.questions) {
    const probabilities: Record<string, number> = {};
    for (const key of Object.keys(body.state.sources ?? {})) probabilities[key] = 0;
    probabilities.s1 = 0.9;
    probabilities.none = 0.1;
    answers.best = { choice: "s1", probabilities };
  }
  return { status: 200, body: { answers } };
}

function send(res: http.ServerResponse, status: number, body: unknown): void {
  res.writeHead(status, { "Content-Type": "application/json" });
  res.end(JSON.stringify(body));
}

beforeAll(async () => {
  server = http.createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on("data", (chunk: Buffer) => chunks.push(chunk));
    req.on("end", () => {
      if (req.method === "GET") {
        const body = req.url === "/v1/models" ? behaviour.models : behaviour.props;
        if (body === undefined) send(res, 404, { error: { message: "not found" } });
        else send(res, 200, body);
        return;
      }
      if (req.url !== "/v1/systemone") {
        send(res, 404, {});
        return;
      }
      const body = JSON.parse(Buffer.concat(chunks).toString("utf8")) as SystemOneBody;
      systemOneBodies.push(body);
      const answer = behaviour.systemOne(body);
      const delay = "fit" in body.questions ? behaviour.firstCutDelayMs : 0;
      setTimeout(() => send(res, answer.status, answer.body), delay);
    });
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});

beforeEach(() => {
  systemOneBodies.length = 0;
  behaviour = { systemOne: goodAnswers, firstCutDelayMs: 0 };
});

afterAll(async () => {
  server.closeAllConnections();
  await new Promise((resolve) => server.close(resolve));
});

function values(overrides: Partial<DecisionProbeValues> = {}): DecisionProbeValues {
  return { baseUrl, apiKey: "", poolSize: 40, ...overrides };
}

function context(overrides: Partial<DecisionProbeContext> = {}): DecisionProbeContext {
  return {
    keep: 8,
    firstCutChars: 300,
    excerptChars: 500,
    maxConcurrency: 16,
    timeoutMs: 20_000,
    requestTimeoutMs: 5_000,
    ...overrides,
  };
}

function codes(result: ProbeResult): string[] {
  return result.findings.map((finding) => finding.code);
}

function finding(result: ProbeResult, code: string) {
  return result.findings.find((candidate) => candidate.code === code);
}

/** Collects every logger and console line written while a test runs. */
function captureLogs(): string[] {
  const logged: string[] = [];
  for (const method of ["debug", "info", "warn", "error"] as const) {
    vi.spyOn(logger, method).mockImplementation((message: string) => {
      logged.push(message);
    });
  }
  for (const method of ["log", "info", "warn", "error", "debug"] as const) {
    vi.spyOn(console, method).mockImplementation((...args: unknown[]) => {
      logged.push(args.map(String).join(" "));
    });
  }
  return logged;
}

afterEach(() => {
  vi.restoreAllMocks();
});

describe("decisionProbe", () => {
  it("fails with route_missing when the server has no /v1/systemone route", async () => {
    behaviour.systemOne = () => ({
      status: 404,
      body: { error: { message: "no route" } },
    });

    const result = await decisionProbe(values(), context());

    expect(result.ok).toBe(false);
    expect(codes(result)).toEqual(["route_missing"]);
  });

  it("reports the status, and the provider's message only for an accepted error shape", async () => {
    const cases: Array<[label: string, body: unknown, expected: string]> = [
      [
        "provider shape",
        { error: { message: "model loading" } },
        "(HTTP 503: model loading)",
      ],
      [
        "vLLM flat shape",
        { object: "error", message: "model loading", code: 503 },
        "(HTTP 503: model loading)",
      ],
      ["neither shape", { detail: "internal page text" }, "(HTTP 503)"],
    ];
    for (const [label, body, expected] of cases) {
      behaviour.systemOne = () => ({ status: 503, body });

      const result = await decisionProbe(values(), context());

      expect.soft(result.ok, label).toBe(false);
      expect.soft(finding(result, "request_failed")?.message, label).toContain(expected);
      expect.soft(JSON.stringify(result), label).not.toContain("internal page text");
    }
  });

  it("fails with malformed_answer when the answer has the wrong shape", async () => {
    behaviour.systemOne = () => ({
      status: 200,
      body: { answers: { enough: { choice: "yes" } } },
    });

    const result = await decisionProbe(values(), context());

    expect(result.ok).toBe(false);
    expect(codes(result)).toEqual(["malformed_answer"]);
  });

  it("fails with wrong_answer when the probability is on the wrong side", async () => {
    behaviour.systemOne = () => ({
      status: 200,
      body: { answers: { enough: { noul: 0.1 } } },
    });

    const result = await decisionProbe(values(), context());

    expect(result.ok).toBe(false);
    expect(codes(result)).toEqual(["wrong_answer"]);
  });

  it("fails as unreachable when nothing listens at the address", async () => {
    const closed = http.createServer();
    await new Promise<void>((resolve) => closed.listen(0, "127.0.0.1", resolve));
    const port = (closed.address() as AddressInfo).port;
    await new Promise((resolve) => closed.close(resolve));

    const result = await decisionProbe(
      values({ baseUrl: `http://127.0.0.1:${port}` }),
      context(),
    );

    expect(result.ok).toBe(false);
    expect(codes(result)).toEqual(["unreachable"]);
  });

  it("sends the stage's request sizes: a batch of first cuts and one pick", async () => {
    await decisionProbe(values(), context());

    const firstCuts = systemOneBodies.filter((body) => "fit" in body.questions);
    const picks = systemOneBodies.filter((body) => "best" in body.questions);
    expect(firstCuts).toHaveLength(8);
    expect(firstCuts.every((body) => body.state.excerpt?.length === 300)).toBe(true);
    expect(picks).toHaveLength(1);
    expect(
      Object.values(picks[0].state.sources ?? {}).map((text) => text.length),
    ).toEqual(Array(8).fill(500));
  });

  it("estimates a lookup from the timed batch: rounds of the batch plus the pick", async () => {
    behaviour.firstCutDelayMs = 40;

    const result = await decisionProbe(values({ poolSize: 40 }), context());

    expect(result.ok).toBe(true);
    const message = finding(result, "estimate")?.message ?? "";
    expect(message).toContain("5 rounds of 8 first-cut requests");
    const estimate = Number(/adds about ([\d.]+) s/.exec(message)?.[1]);
    // Five rounds of a batch that takes at least 40 ms.
    expect(estimate).toBeGreaterThanOrEqual(0.2);
    expect(codes(result)).not.toContain("estimate_exceeds_timeout");
  });

  it("warns when the estimate exceeds the stage's time limit", async () => {
    behaviour.firstCutDelayMs = 30;

    const result = await decisionProbe(
      values({ poolSize: 40 }),
      context({ timeoutMs: 100 }),
    );

    expect(result.ok).toBe(true);
    expect(finding(result, "estimate_exceeds_timeout")?.level).toBe("warning");
  });

  it("warns when the pick cannot fit the context length that /v1/models reports", async () => {
    behaviour.models = { data: [{ id: "decision", max_model_len: 1000 }] };

    const result = await decisionProbe(
      values(),
      context({ keep: 8, excerptChars: 8000 }),
    );

    expect(result.ok).toBe(true);
    expect(finding(result, "context_too_small")?.message).toContain("1000 tokens");
  });

  it("warns when the pick cannot fit the context length that llama.cpp's /props reports", async () => {
    behaviour.props = { default_generation_settings: { n_ctx: 1000 } };

    const result = await decisionProbe(
      values(),
      context({ keep: 8, excerptChars: 8000 }),
    );

    expect(result.ok).toBe(true);
    expect(finding(result, "context_too_small")?.message).toContain("1000 tokens");
  });

  it("keeps a marker key out of every result and log line", async () => {
    const marker = "marker-key-c41a9e";
    const logged = captureLogs();
    const results: unknown[] = [];
    const failures: unknown[] = [
      { error: { message: `invalid key Bearer ${marker}` } },
      { object: "error", message: `invalid key ${marker}` },
    ];
    results.push(await decisionProbe(values({ apiKey: marker }), context()));
    for (const body of failures) {
      behaviour.systemOne = () => ({ status: 401, body });
      results.push(await decisionProbe(values({ apiKey: marker }), context()));
    }

    expect(JSON.stringify(results)).not.toContain(marker);
    expect(logged.join("\n")).not.toContain(marker);
  });

  it("says so as info when the server reports no context length", async () => {
    const result = await decisionProbe(values(), context());

    expect(finding(result, "context_unknown")?.level).toBe("info");
    expect(codes(result)).not.toContain("context_too_small");
  });
});
