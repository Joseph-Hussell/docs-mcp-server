import { describe, expect, it } from "vitest";
import { buildDefaultInstructions } from "./defaultInstructions";

describe("buildDefaultInstructions", () => {
  it("names the indexing tools only when the server can index", () => {
    const cases = [
      {
        mode: "normal",
        readOnly: false,
        present: ["`scrape_docs`", "`get_job_info`"],
        absent: ["cannot index new documentation"],
      },
      {
        mode: "read-only",
        readOnly: true,
        present: ["cannot index new documentation"],
        absent: ["`scrape_docs`", "`get_job_info`"],
      },
    ];

    for (const { mode, readOnly, present, absent } of cases) {
      const text = buildDefaultInstructions(readOnly);
      for (const phrase of present) expect.soft(text, mode).toContain(phrase);
      for (const phrase of absent) expect.soft(text, mode).not.toContain(phrase);
    }
  });

  // That every tool named is registered in its mode is checked on the running
  // server's instructions in `mcpServer.test.ts`.
  it("mentions each header name that rankingHeader writes", () => {
    const text = buildDefaultInstructions(false);
    for (const name of [
      "MODE",
      "LIBRARY",
      "ALSO_SEARCHED",
      "CHECKED",
      "ANSWER_IN_SOURCES",
      "BEST_SOURCE",
      "ALL_PARTS_IN_SOURCES",
      "NOTE",
    ]) {
      expect.soft(text, name).toContain(`\`${name}`);
    }
  });
});
