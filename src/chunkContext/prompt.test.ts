/**
 * Tests for the windows of a page, the user message and the reply parser of
 * the context-line request.
 */
import { describe, expect, it } from "vitest";
import {
  type ContextChunk,
  contextPrompt,
  parseContextLines,
  windowsOfPage,
} from "./prompt";

/** `count` chunks of `chars` characters each, with ids from 1 and section `S<n>`. */
function chunks(count: number, chars: number): ContextChunk[] {
  return Array.from({ length: count }, (_, index) => ({
    id: index + 1,
    content: String.fromCharCode(97 + (index % 26)).repeat(chars),
    path: [`S${index + 1}`],
  }));
}

const page = (list: ContextChunk[]) => ({
  title: "Pooling",
  url: "https://neon.com/docs/pooling",
  chunks: list,
});

describe("windowsOfPage", () => {
  it("sends a short page in one window without outline and start", () => {
    const windows = windowsOfPage("neon", page(chunks(3, 100)));

    expect(windows).toHaveLength(1);
    expect(windows[0]).toMatchObject({
      library: "neon",
      title: "Pooling",
      url: "https://neon.com/docs/pooling",
      outline: "",
      intro: "",
    });
    expect(windows[0].chunks.map((chunk) => chunk.id)).toEqual([1, 2, 3]);
  });

  it("cuts a long page at 36,000 characters of text", () => {
    // 90,000 characters: a fourth chunk of 10,000 would pass 36,000
    const windows = windowsOfPage("neon", page(chunks(9, 10_000)));

    expect(windows.map((window) => window.chunks.map((chunk) => chunk.id))).toEqual([
      [1, 2, 3],
      [4, 5, 6],
      [7, 8, 9],
    ]);
  });

  it("cuts a page at 40 chunks", () => {
    const windows = windowsOfPage("neon", page(chunks(85, 10)));

    expect(windows.map((window) => window.chunks.length)).toEqual([40, 40, 5]);
  });

  it("gives every window of a long page the outline and the start", () => {
    const list = chunks(9, 10_000);
    list[1].path = ["S1"];
    const windows = windowsOfPage("neon", page(list));

    for (const window of windows) {
      expect(window.outline).toBe("S1\nS3\nS4\nS5\nS6\nS7\nS8\nS9");
      expect(window.intro).toBe("a".repeat(1500));
    }
  });

  it("cuts the outline at 4,000 characters", () => {
    const list = chunks(85, 10).map((chunk) => ({
      ...chunk,
      path: [`${"x".repeat(100)}${chunk.id}`],
    }));
    const [window] = windowsOfPage("neon", page(list));

    expect(window.outline).toHaveLength(4000);
  });
});

describe("contextPrompt", () => {
  it("lays out a window with section paths and without outline", () => {
    const [window] = windowsOfPage(
      "neon",
      page([
        { id: 7, content: "Set the timeout to 0.", path: ["Connect", "Pooling"] },
        { id: 8, content: "Intro text.", path: [] },
      ]),
    );

    expect(contextPrompt(window)).toBe(
      [
        "Library: neon",
        "Page title: Pooling",
        "Page URL: https://neon.com/docs/pooling",
        "Chunks (2):",
        "[1] (section: Connect / Pooling)\nSet the timeout to 0.",
        "[2]\nIntro text.",
      ].join("\n\n"),
    );
  });

  it("lays out a part of a long page with the outline and the start", () => {
    const [window] = windowsOfPage("neon", page(chunks(4, 20_000)));

    expect(contextPrompt(window)).toBe(
      [
        "Library: neon",
        "Page title: Pooling",
        "Page URL: https://neon.com/docs/pooling",
        "The page is long; these chunks are one part of it.\nSections of the whole page:\nS1\nS2\nS3\nS4",
        `Start of the page:\n${"a".repeat(1500)}`,
        "Chunks (1):",
        `[1] (section: S1)\n${"a".repeat(20_000)}`,
      ].join("\n\n"),
    );
  });
});

describe("parseContextLines", () => {
  it("reads numbered lines in each accepted form", () => {
    const reply = [
      "1: Neon pooling",
      "[2]: PgBouncer limits",
      "3. Serverless drivers",
      "4) Connection strings",
      "5 - Timeouts",
    ].join("\n");

    expect([...parseContextLines(reply, 5)]).toEqual([
      [1, "Neon pooling"],
      [2, "PgBouncer limits"],
      [3, "Serverless drivers"],
      [4, "Connection strings"],
      [5, "Timeouts"],
    ]);
  });

  it("ignores numbers out of range, repeated numbers and other lines", () => {
    const reply = "Here are the lines:\n0: zero\n1: first\n1: again\n3: three\n2: second";

    expect([...parseContextLines(reply, 2)]).toEqual([
      [1, "first"],
      [2, "second"],
    ]);
  });

  it("collapses whitespace and trims the line", () => {
    expect(parseContextLines("  1:   Neon\t  pooling  \r", 1).get(1)).toBe(
      "Neon pooling",
    );
  });

  it("cuts a line over 60 words to its first 60", () => {
    const words = Array.from({ length: 70 }, (_, index) => `w${index}`);

    expect(parseContextLines(`1: ${words.join(" ")}`, 1).get(1)).toBe(
      words.slice(0, 60).join(" "),
    );
  });
});
