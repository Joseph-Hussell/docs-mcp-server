/**
 * Tests for the comparison of a processed page with its stored copy.
 */
import { describe, expect, it } from "vitest";
import type { Chunk } from "../splitter/types";
import { type StoredPage, samePage } from "./samePage";

/** A processed page with one chunk per text, in section A at level 1. */
function processed(texts: string[], title = "Guide") {
  return {
    title,
    chunks: texts.map(
      (content): Chunk => ({
        types: ["text"],
        content,
        section: { level: 1, path: ["A"] },
      }),
    ),
  };
}

/** The stored copy of `processed(texts, title)`. */
function stored(texts: string[], title: string | null = "Guide"): StoredPage {
  return {
    title,
    chunks: texts.map((content) => ({ content, path: ["A"], level: 1, types: ["text"] })),
  };
}

describe("samePage", () => {
  it("finds a page with the stored title and chunks equal", () => {
    expect(samePage(processed(["one", "two"]), stored(["one", "two"]))).toBe(true);
  });

  it("finds a page with a differing chunk text different", () => {
    expect(samePage(processed(["one", "two"]), stored(["one", "zwei"]))).toBe(false);
  });

  it("finds a page with a differing section path, level or types different", () => {
    const changes: Array<[string, Partial<StoredPage["chunks"][number]>]> = [
      ["path", { path: ["B"] }],
      ["level", { level: 2 }],
      ["types", { types: ["code"] }],
    ];
    for (const [label, change] of changes) {
      const copy = stored(["one"]);
      copy.chunks[0] = { ...copy.chunks[0], ...change };
      expect.soft(samePage(processed(["one"]), copy), label).toBe(false);
    }
  });

  it("finds a page with a differing title different", () => {
    expect(samePage(processed(["one"], "New"), stored(["one"], "Old"))).toBe(false);
  });

  it("finds a page with another number of chunks different", () => {
    expect(samePage(processed(["one"]), stored(["one", "two"]))).toBe(false);
  });

  it("finds a page with the chunks in another order different", () => {
    expect(samePage(processed(["two", "one"]), stored(["one", "two"]))).toBe(false);
  });

  it("never finds a stored page without chunks equal", () => {
    expect(samePage(processed([]), stored([]))).toBe(false);
  });

  it("compares a missing stored path and type list as empty lists", () => {
    const page = {
      title: "",
      chunks: [{ types: [], content: "one", section: { level: 0, path: [] } }],
    };
    const copy = {
      title: null,
      chunks: [
        {
          content: "one",
          level: 0,
          path: undefined as unknown as string[],
          types: undefined as unknown as string[],
        },
      ],
    };

    expect(samePage(page, copy)).toBe(true);
  });
});
