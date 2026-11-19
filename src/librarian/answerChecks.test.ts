/**
 * Tests for the checks of a parsed answer against the supplied sources.
 */

import { describe, expect, it } from "vitest";
import {
  checkCitations,
  checkCode,
  rebuildSources,
  removeStatements,
  splitStatements,
} from "./answerChecks";
import type { LibrarianAnswer, LibrarianSource } from "./types";

const SOURCES: LibrarianSource[] = [
  {
    n: 1,
    url: "https://docs.example.com/realtime",
    text: "Listen to inserts:\n\n```js\nconst channel = supabase\n  .channel('room')\n  .subscribe()\n```",
  },
  {
    n: 2,
    url: "https://docs.example.com/channels",
    text: "Stop listening with `supabase.removeChannel(channel)`.",
  },
];

/** An answer with every section empty, overridden by `fields`. */
function answerWith(fields: Partial<LibrarianAnswer>): LibrarianAnswer {
  return {
    status: "answered",
    kind: "howto",
    answer: "",
    code: [],
    caveats: [],
    sources: [],
    readMore: [],
    ...fields,
  };
}

describe("checkCitations", () => {
  it("removes a citation to a source that was not supplied", () => {
    const checked = checkCitations(
      answerWith({ answer: "Subscribe to the channel [1][7]. Stop it [2, 7]." }),
      SOURCES,
    );

    expect(checked.answer).toBe("Subscribe to the channel [1]. Stop it [2].");
  });

  it("leaves brackets inside inline code alone", () => {
    const checked = checkCitations(
      answerWith({ answer: "Read `rows[9]` [1]." }),
      SOURCES,
    );

    expect(checked.answer).toBe("Read `rows[9]` [1].");
  });
});

describe("checkCode", () => {
  it("removes a block with an added line and says so in the caveats", () => {
    const checked = checkCode(
      answerWith({
        code: [
          {
            source: 1,
            block: "```js\n// listen for inserts\nconst channel = supabase\n```",
          },
        ],
      }),
      SOURCES,
    );

    expect(checked.code).toEqual([]);
    expect(checked.caveats).toEqual([
      "A code block was removed because it does not appear in its source.",
    ]);
  });

  it("keeps a block whose lines differ from the source only in whitespace", () => {
    const code = [
      {
        source: 1,
        block:
          "```js\nconst   channel = supabase\n.channel('room')\n\n    .subscribe()\n```",
      },
    ];

    const checked = checkCode(answerWith({ code }), SOURCES);

    expect(checked.code).toEqual(code);
    expect(checked.caveats).toEqual([]);
  });

  it("removes a block that cites a source that was not supplied", () => {
    const checked = checkCode(
      answerWith({
        code: [{ source: 5, block: "```js\nconst channel = supabase\n```" }],
      }),
      SOURCES,
    );

    expect(checked.code).toEqual([]);
  });
});

describe("rebuildSources", () => {
  it("lists exactly the sources cited in prose, caveats and code", () => {
    const rebuilt = rebuildSources(
      answerWith({
        answer: "Stop listening [2].",
        caveats: ["Needs the realtime extension [1]."],
        sources: [{ n: 3, url: "https://elsewhere.example.com" }],
      }),
      [...SOURCES, { n: 3, url: "https://docs.example.com/other", text: "" }],
    );

    expect(rebuilt.sources).toEqual([
      { n: 1, url: "https://docs.example.com/realtime" },
      { n: 2, url: "https://docs.example.com/channels" },
    ]);
  });

  it("keeps in READ_MORE only URLs of supplied sources", () => {
    const rebuilt = rebuildSources(
      answerWith({
        readMore: [
          "https://docs.example.com/channels",
          "https://invented.example.com/page",
        ],
      }),
      SOURCES,
    );

    expect(rebuilt.readMore).toEqual(["https://docs.example.com/channels"]);
  });
});

describe("splitStatements", () => {
  const texts = (text: string) => splitStatements(text).map((s) => s.text);

  it("splits sentences at a period, question mark or exclamation mark", () => {
    expect(texts("It works [1]. Does it stop? Yes [2]! Done")).toEqual([
      "It works [1].",
      "Does it stop?",
      "Yes [2]!",
      "Done",
    ]);
  });

  it("makes each list item a statement", () => {
    expect(
      texts("Steps:\n- Create a channel [1]\n- Subscribe [1]\n1. Stop it [2]"),
    ).toEqual(["Steps:", "Create a channel [1]", "Subscribe [1]", "Stop it [2]"]);
  });

  it("does not split at a period inside inline code", () => {
    expect(texts("Call `supabase.channel(). subscribe()` first [1]. Then wait.")).toEqual(
      ["Call `supabase.channel(). subscribe()` first [1].", "Then wait."],
    );
  });

  it("gives a citation after the period to the sentence before it", () => {
    expect(texts("It works. [1] It stops.[2] Done.")).toEqual([
      "It works. [1]",
      "It stops.[2]",
      "Done.",
    ]);
  });
});

describe("removeStatements", () => {
  it("removes the statements with their citations and empty list items", () => {
    const text = "It works [1]. It is free [3].\n- Create it [1]\n- Pay for it [3]";
    const statements = splitStatements(text);
    const unsupported = statements.filter((s) => s.text.includes("[3]"));

    expect(removeStatements(text, unsupported)).toBe("It works [1].\n- Create it [1]");
  });
});
