import { describe, expect, it } from "vitest";
import { forkInstructionLines } from "./instructions";

describe("forkInstructionLines", () => {
  it("returns five lines in normal mode", () => {
    expect(forkInstructionLines(false)).toHaveLength(5);
  });

  it("returns four lines in read-only mode", () => {
    expect(forkInstructionLines(true)).toHaveLength(4);
  });

  it("does not name refresh_version in read-only mode", () => {
    expect(forkInstructionLines(true).join("\n")).not.toContain("refresh_version");
  });
});
