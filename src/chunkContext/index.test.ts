/**
 * Tests for the source of the context-line model.
 */
import type { BaseChatModel } from "@langchain/core/language_models/chat_models";
import { describe, expect, it, vi } from "vitest";
import type { LibrarianModelSettings } from "../librarian/createLibrarianModel";
import { logger } from "../utils/logger";
import { createContextModel } from "./index";

const answer: LibrarianModelSettings = {
  model: "openai:qwen3",
  baseUrl: "http://127.0.0.1:8080/v1",
  apiKey: "",
  temperature: 0.3,
  maxOutputTokens: 1500,
  requestOptions: "",
};

describe("createContextModel", () => {
  it("gives null without an answer model and creates nothing", async () => {
    const create = vi.fn(async () => ({}) as BaseChatModel);
    const model = createContextModel(() => ({ ...answer, model: "" }), 4000, create);

    expect(await model()).toBeNull();
    expect(create).not.toHaveBeenCalled();
  });

  it("creates the model once per settings and again when they change", async () => {
    let current = answer;
    const create = vi.fn(async (settings: LibrarianModelSettings) => {
      return { settings } as unknown as BaseChatModel;
    });
    const model = createContextModel(() => current, 4000, create);

    const first = await model();
    expect(await model()).toBe(first);
    current = { ...answer, model: "openai:other" };
    const second = await model();

    expect(second).not.toBe(first);
    expect(create.mock.calls.map(([settings]) => settings)).toEqual([
      { ...answer, maxOutputTokens: 4000 },
      { ...answer, model: "openai:other", maxOutputTokens: 4000 },
    ]);
  });

  it("gives null and logs no address when the model cannot be created", async () => {
    const model = createContextModel(
      () => answer,
      4000,
      async () => {
        throw new Error("bad options for http://10.1.2.3:8080/v1");
      },
    );

    expect(await model()).toBeNull();
    const warned = vi.mocked(logger.warn).mock.calls.map(([message]) => String(message));
    expect(warned.join("\n")).not.toContain("10.1.2.3");
  });
});
