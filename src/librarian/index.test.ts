/**
 * Tests for building the answer stage from the configuration.
 */

import { afterEach, describe, expect, it, vi } from "vitest";
import { logger } from "../utils/logger";
import { LIBRARIAN_DEFAULT_CONFIG } from "./config";
import { createAnswerStage } from "./index";
import { LibrarianUnavailableError } from "./types";

const INPUT = {
  question: "q",
  library: "l",
  sources: [{ n: 1, url: "https://docs.example.com/a", text: "text" }],
};

afterEach(() => {
  vi.restoreAllMocks();
});

describe("createAnswerStage", () => {
  it("builds no stage while librarian.model is empty", () => {
    expect(createAnswerStage({ librarian: LIBRARIAN_DEFAULT_CONFIG }, null)).toBeNull();
  });

  it("takes the line settings from the configuration", () => {
    vi.spyOn(logger, "info").mockImplementation(() => undefined);

    const stage = createAnswerStage(
      {
        librarian: {
          ...LIBRARIAN_DEFAULT_CONFIG,
          model: "openai:test-model",
          maxConcurrency: 1,
          maxWaitMs: 5000,
        },
      },
      null,
    );

    expect(stage?.settings).toMatchObject({ maxConcurrency: 1, maxWaitMs: 5000 });
  });

  it("takes the trace file and the source anchor from the configuration", () => {
    vi.spyOn(logger, "info").mockImplementation(() => undefined);

    const stage = createAnswerStage(
      {
        librarian: {
          ...LIBRARIAN_DEFAULT_CONFIG,
          model: "openai:test-model",
          traceFile: "trace.jsonl",
          sourceAnchor: "match",
        },
      },
      null,
    );

    expect(stage?.answerer.traceSettings().sourceAnchor).toBe("match");
    expect(stage?.settings).toMatchObject({ traceFile: "trace.jsonl" });
  });

  it("reports a model that cannot be created as not configured and logs it once", async () => {
    const warn = vi.spyOn(logger, "warn").mockImplementation(() => undefined);
    vi.spyOn(logger, "info").mockImplementation(() => undefined);
    const stage = createAnswerStage(
      { librarian: { ...LIBRARIAN_DEFAULT_CONFIG, model: "openai:test-model" } },
      null,
    );

    const first = stage?.answerer.answer(INPUT);
    const second = stage?.answerer.answer(INPUT);

    await expect(first).rejects.toThrow(LibrarianUnavailableError);
    await expect(second).rejects.toThrow(
      /^the answer model is not configured: the openai answer model needs librarian\.baseUrl/,
    );
    expect(warn).toHaveBeenCalledTimes(1);
  });

  it("uses the built-in prompt when promptFile cannot be read, with a warning", () => {
    const warn = vi.spyOn(logger, "warn").mockImplementation(() => undefined);
    vi.spyOn(logger, "info").mockImplementation(() => undefined);

    const stage = createAnswerStage(
      {
        librarian: {
          ...LIBRARIAN_DEFAULT_CONFIG,
          model: "openai:test-model",
          baseUrl: "http://127.0.0.1:9",
          promptFile: "does-not-exist/prompt.md",
        },
      },
      null,
    );

    expect(stage).not.toBeNull();
    expect(warn).toHaveBeenCalledWith(expect.stringContaining("built-in prompt"));
  });
});
