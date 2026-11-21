import { describe, expect, it } from "vitest";
import { forkInstructionLines } from "./instructions";

describe("forkInstructionLines", () => {
  it("returns seven lines in normal mode", () => {
    expect(forkInstructionLines(false)).toHaveLength(7);
  });

  it("returns six lines in read-only mode", () => {
    expect(forkInstructionLines(true)).toHaveLength(6);
  });

  it("says when to skip the written answer, right after the line about waiting, in both modes", () => {
    for (const readOnly of [false, true]) {
      const lines = forkInstructionLines(readOnly);
      const wait = lines.findIndex((line) => line.includes("Wait for the response"));

      expect
        .soft(lines[wait + 1], String(readOnly))
        .toBe(
          "- When you only need to find a page or an exact code sample, set format to excerpts on the call: it skips the written answer, which is the slow part. Keep the default for a question that needs an explanation or facts from several pages.",
        );
    }
  });

  it("explains the BEST_SOURCE header line in both modes", () => {
    for (const readOnly of [false, true]) {
      expect
        .soft(forkInstructionLines(readOnly).join("\n"), String(readOnly))
        .toContain(
          "`BEST_SOURCE` is the page the ranking model judged to answer best, with its probability.",
        );
    }
  });

  it("explains the ALL_PARTS_IN_SOURCES header line right after BEST_SOURCE, in both modes", () => {
    for (const readOnly of [false, true]) {
      expect
        .soft(forkInstructionLines(readOnly).join("\n"), String(readOnly))
        .toContain(
          "`BEST_SOURCE` is the page the ranking model judged to answer best, with its probability. `ALL_PARTS_IN_SOURCES: no` means the sources probably leave part of the question unanswered.",
        );
    }
  });

  it("does not name refresh_version in read-only mode", () => {
    expect(forkInstructionLines(true).join("\n")).not.toContain("refresh_version");
  });

  it("tells agents to wait for a written answer in both modes", () => {
    for (const readOnly of [false, true]) {
      const text = forkInstructionLines(readOnly).join("\n");

      expect
        .soft(text, String(readOnly))
        .toContain("A written answer takes longer than a search");
      expect
        .soft(text, String(readOnly))
        .toContain("Wait for the response instead of sending the call again.");
      expect
        .soft(text, String(readOnly))
        .toContain(
          "When the answer model is busy the response is the results with a `NOTE` saying so.",
        );
    }
  });
});
