/**
 * Tests for reading and writing the answer format.
 */

import { describe, expect, it } from "vitest";
import { parseAnswer, serializeAnswer } from "./answerFormat";
import { LibrarianFormatError } from "./types";

const WELL_FORMED = [
  "STATUS: answered",
  "KIND: howto",
  "",
  "ANSWER:",
  "Call `channel.subscribe()` to listen for inserts [1].",
  "Call `removeChannel` to stop [2].",
  "",
  "CODE:",
  "[1]",
  "```js",
  "const channel = supabase.channel('room')",
  "```",
  "",
  "[2]",
  "```js",
  "supabase.removeChannel(channel)",
  "```",
  "",
  "CAVEATS:",
  "- Realtime must be enabled for the table [1].",
  "- Version 2 only [2].",
  "",
  "SOURCES:",
  "[1] https://docs.example.com/realtime",
  "[2] https://docs.example.com/channels",
  "",
  "READ_MORE:",
  "https://docs.example.com/realtime",
].join("\n");

const NONE_SECTIONS = [
  "STATUS: not_found",
  "KIND: capability",
  "",
  "ANSWER:",
  "The sources cover channels only [1].",
  "",
  "CODE:",
  "none",
  "",
  "CAVEATS:",
  "none",
  "",
  "SOURCES:",
  "[1] https://docs.example.com/channels",
  "",
  "READ_MORE:",
  "none",
].join("\n");

describe("parseAnswer", () => {
  it("reads every field of a well-formed reply", () => {
    expect(parseAnswer(WELL_FORMED)).toEqual({
      status: "answered",
      kind: "howto",
      answer:
        "Call `channel.subscribe()` to listen for inserts [1].\nCall `removeChannel` to stop [2].",
      code: [
        { source: 1, block: "```js\nconst channel = supabase.channel('room')\n```" },
        { source: 2, block: "```js\nsupabase.removeChannel(channel)\n```" },
      ],
      caveats: ["Realtime must be enabled for the table [1].", "Version 2 only [2]."],
      sources: [
        { n: 1, url: "https://docs.example.com/realtime" },
        { n: 2, url: "https://docs.example.com/channels" },
      ],
      readMore: ["https://docs.example.com/realtime"],
    });
  });

  it("reads `none` sections as empty", () => {
    const answer = parseAnswer(NONE_SECTIONS);

    expect(answer.code).toEqual([]);
    expect(answer.caveats).toEqual([]);
    expect(answer.readMore).toEqual([]);
  });

  it("raises LibrarianFormatError for a missing section", () => {
    const reply = WELL_FORMED.replace("CAVEATS:", "NOTES:");

    expect(() => parseAnswer(reply)).toThrow(LibrarianFormatError);
  });

  it("raises LibrarianFormatError for an unknown status", () => {
    const reply = WELL_FORMED.replace("STATUS: answered", "STATUS: maybe");

    expect(() => parseAnswer(reply)).toThrow(LibrarianFormatError);
  });

  it("raises LibrarianFormatError for an unknown kind", () => {
    const reply = WELL_FORMED.replace("KIND: howto", "KIND: tutorial");

    expect(() => parseAnswer(reply)).toThrow(LibrarianFormatError);
  });

  it("raises LibrarianFormatError for a code block without a source number", () => {
    const reply = WELL_FORMED.replace("CODE:\n[1]\n", "CODE:\n");

    expect(() => parseAnswer(reply)).toThrow(LibrarianFormatError);
  });

  it("does not read a header inside a code block as a section", () => {
    const reply = WELL_FORMED.replace(
      "supabase.removeChannel(channel)",
      "SOURCES: not a header",
    );

    expect(parseAnswer(reply).code[1].block).toContain("SOURCES: not a header");
  });

  it("ignores a code fence around the whole reply", () => {
    expect(parseAnswer(`\`\`\`\n${WELL_FORMED}\n\`\`\``)).toEqual(
      parseAnswer(WELL_FORMED),
    );
  });
});

describe("serializeAnswer", () => {
  it("writes the sections in the fixed order", () => {
    const reordered = WELL_FORMED.replace(
      /(\nCODE:[\s\S]*?)(\nCAVEATS:[\s\S]*?)(\nSOURCES:)/,
      "$2$1$3",
    );

    const headers = serializeAnswer(parseAnswer(reordered))
      .split("\n")
      .filter((line) => /^[A-Z_]+:/.test(line))
      .map((line) => line.split(":")[0]);

    expect(headers).toEqual([
      "STATUS",
      "KIND",
      "ANSWER",
      "CODE",
      "CAVEATS",
      "SOURCES",
      "READ_MORE",
    ]);
  });

  it("reads back to the same answer", () => {
    const answer = parseAnswer(WELL_FORMED);

    expect(parseAnswer(serializeAnswer(answer))).toEqual(answer);
  });

  it("writes `none` for empty sections", () => {
    const text = serializeAnswer(parseAnswer(NONE_SECTIONS));

    expect(text).toContain("CODE:\nnone");
    expect(text).toContain("CAVEATS:\nnone");
    expect(text).toContain("READ_MORE:\nnone");
  });
});
