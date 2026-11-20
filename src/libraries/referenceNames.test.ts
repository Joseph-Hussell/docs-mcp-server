/**
 * Tests for the rule that leaves a reference name out beside the indexed libraries.
 */

import { describe, expect, it } from "vitest";
import { REFERENCE_NAMES, referenceNamesFor } from "./referenceNames";

describe("referenceNamesFor", () => {
  it("leaves out a reference name that matches an indexed name without punctuation or by prefix", () => {
    const cases: Array<[indexed: string, dropped: string]> = [
      ["nextjs", "next.js"],
      ["PostgreSQL", "postgres"],
      ["react-native", "react"],
      ["aws", "aws-sdk"],
    ];

    for (const [indexed, dropped] of cases) {
      expect.soft(referenceNamesFor([indexed]), indexed).not.toContain(dropped);
    }
  });

  it("keeps the reference names unrelated to the indexed libraries, in their order", () => {
    const kept = referenceNamesFor(["neon", "acme-docs"]);

    expect(kept).toEqual(REFERENCE_NAMES.filter((name) => name !== "neon"));
  });

  it("keeps every reference name for an indexed name without letters or digits", () => {
    expect(referenceNamesFor(["@@"])).toEqual([...REFERENCE_NAMES]);
  });
});
