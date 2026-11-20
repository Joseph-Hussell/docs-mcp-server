/**
 * Tests for the per-search record of a keyword fallback.
 */

import { describe, expect, it } from "vitest";
import {
  keywordFallbackNote,
  recordKeywordFallback,
  withRetrievalScope,
} from "./retrievalScope";

describe("withRetrievalScope", () => {
  it("returns the value and the reason recorded inside the scope", async () => {
    const result = await withRetrievalScope(async () => {
      recordKeywordFallback("the embedding model could not be reached");
      return 42;
    });

    expect(result).toEqual({
      value: 42,
      keywordFallback: "the embedding model could not be reached",
    });
  });

  it("returns no reason when none was recorded", async () => {
    const result = await withRetrievalScope(async () => "value");

    expect(result).toEqual({ value: "value", keywordFallback: null });
  });

  it("ignores a record made outside any scope", async () => {
    recordKeywordFallback("outside");

    const result = await withRetrievalScope(async () => "value");

    expect(result.keywordFallback).toBeNull();
  });

  it("keeps the reasons of two concurrent scopes apart", async () => {
    let releaseFirst: () => void = () => undefined;
    const firstMayRecord = new Promise<void>((resolve) => {
      releaseFirst = resolve;
    });

    const first = withRetrievalScope(async () => {
      await firstMayRecord;
      recordKeywordFallback("first reason");
      return "first";
    });
    const second = withRetrievalScope(async () => {
      recordKeywordFallback("second reason");
      releaseFirst();
      return "second";
    });

    expect(await Promise.all([first, second])).toEqual([
      { value: "first", keywordFallback: "first reason" },
      { value: "second", keywordFallback: "second reason" },
    ]);
  });

  it("keeps the first reason recorded", async () => {
    const result = await withRetrievalScope(async () => {
      recordKeywordFallback("first");
      recordKeywordFallback("second");
    });

    expect(result.keywordFallback).toBe("first");
  });

  it("rethrows what the function throws", async () => {
    const error = new Error("search failed");

    await expect(
      withRetrievalScope(async () => {
        throw error;
      }),
    ).rejects.toBe(error);
  });
});

describe("keywordFallbackNote", () => {
  it("names keyword search, the reason and what can be missed", () => {
    expect(keywordFallbackNote("the embedding model could not be reached")).toBe(
      "Keyword search only: the embedding model could not be reached. Results can miss pages that use other words than the query.",
    );
  });
});
