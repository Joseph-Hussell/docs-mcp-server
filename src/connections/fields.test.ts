import { describe, expect, it } from "vitest";
import {
  allFieldVariables,
  CONNECTION_FIELDS,
  settingValueIn,
  variablesFor,
} from "./fields";

const answerKey = CONNECTION_FIELDS.find(
  (row) => row.kind === "answer" && row.field === "apiKey",
);

describe("variablesFor", () => {
  it("adds ANTHROPIC_API_KEY to the answer key only for an anthropic model", () => {
    if (!answerKey) throw new Error("the answer key is missing from the table");

    expect(variablesFor(answerKey, "anthropic:claude-haiku-5-5")).toEqual([
      "DOCS_MCP_LIBRARIAN_API_KEY",
      "ANTHROPIC_API_KEY",
    ]);
    expect(variablesFor(answerKey, "openai:qwen3")).toEqual([
      "DOCS_MCP_LIBRARIAN_API_KEY",
    ]);
    expect(variablesFor(answerKey, undefined)).toEqual(["DOCS_MCP_LIBRARIAN_API_KEY"]);
  });
});

describe("the embedding model's full setting name", () => {
  const model = CONNECTION_FIELDS.find(
    (row) => row.kind === "embedding" && row.field === "model",
  );

  it("supplies the model and wins over the alias", () => {
    if (!model) throw new Error("the embedding model is missing from the table");

    expect(allFieldVariables()).toContain("DOCS_MCP_APP_EMBEDDING_MODEL");
    expect(variablesFor(model, undefined)).toContain("DOCS_MCP_APP_EMBEDDING_MODEL");
    expect(
      settingValueIn(model, {
        DOCS_MCP_EMBEDDING_MODEL: "alias",
        DOCS_MCP_APP_EMBEDDING_MODEL: "full",
      }),
    ).toBe("full");
    expect(settingValueIn(model, { DOCS_MCP_EMBEDDING_MODEL: "alias" })).toBe("alias");
  });
});
