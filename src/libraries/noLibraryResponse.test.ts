/**
 * Tests for the exact text of a search_docs response without a library.
 */

import { describe, expect, it } from "vitest";
import { noLibraryResponse } from "./noLibraryResponse";

describe("noLibraryResponse", () => {
  it("states the reason and lists the candidates with their descriptions", () => {
    expect(
      noLibraryResponse(
        "the question does not clearly identify one library (closest: neon, 0.47)",
        [
          { name: "neon", description: "Neon Docs", probability: 0.47 },
          { name: "supabase", description: "" },
        ],
      ),
    ).toBe(
      "MODE: no-library\n" +
        "NOTE: No library was chosen: the question does not clearly identify one library (closest: neon, 0.47).\n" +
        "\n" +
        "Call search_docs again with `library` set to one of the indexed libraries. Closest:\n" +
        "- neon: Neon Docs\n" +
        "- supabase",
    );
  });

  it("states each reason in the note line", () => {
    const reasons = [
      "no library was named",
      "the question does not say which library it is about",
      "no library was named and the decision model did not answer",
    ];

    for (const reason of reasons) {
      expect
        .soft(noLibraryResponse(reason, [{ name: "neon", description: "" }]), reason)
        .toContain(`\nNOTE: No library was chosen: ${reason}.\n\n`);
    }
  });

  it("says that nothing is indexed when there are no candidates", () => {
    expect(noLibraryResponse("no library is indexed", [])).toBe(
      "MODE: no-library\n" +
        "NOTE: No library was chosen: no library is indexed.\n" +
        "\n" +
        "No documentation is indexed on this server yet.",
    );
  });
});
