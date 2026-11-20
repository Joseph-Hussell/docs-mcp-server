import { describe, expect, it } from "vitest";
import { mismatchedTemplates } from "./embeddingTemplates";

const GEMMA = {
  queryTemplate: "task: search result | query: {text}",
  documentTemplate: "title: none | text: {text}",
};

const NOMIC = {
  queryTemplate: "search_query: {text}",
  documentTemplate: "search_document: {text}",
};

describe("mismatchedTemplates", () => {
  it("returns the family's templates when another family's are set", () => {
    expect(mismatchedTemplates("openai:embeddinggemma-300m", NOMIC)).toEqual(GEMMA);
  });

  it("returns null when the family's templates are set", () => {
    expect(mismatchedTemplates("openai:embeddinggemma-300m", GEMMA)).toBeNull();
  });

  it("returns null when both templates are empty", () => {
    expect(
      mismatchedTemplates("openai:embeddinggemma-300m", {
        queryTemplate: "",
        documentTemplate: " ",
      }),
    ).toBeNull();
  });

  it("returns null for a model of an unknown family", () => {
    expect(mismatchedTemplates("openai:text-embedding-3-small", NOMIC)).toBeNull();
  });

  it("returns the family's templates when one is empty and the other is correct", () => {
    expect(
      mismatchedTemplates("openai:embeddinggemma-300m", {
        queryTemplate: GEMMA.queryTemplate,
        documentTemplate: "",
      }),
    ).toEqual(GEMMA);
  });
});
