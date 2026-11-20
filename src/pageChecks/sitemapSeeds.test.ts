import { describe, expect, it } from "vitest";
import { noteSitemapSeeds, takeSitemapSeeds } from "./sitemapSeeds";

describe("sitemapSeeds", () => {
  it("gives a noted record once, matched ignoring case", () => {
    noteSitemapSeeds("Supabase", " 2.0 ", 3, ["https://a.dev/1", "https://a.dev/2"]);

    expect(takeSitemapSeeds("supabase", "2.0")).toEqual({
      listed: 3,
      admitted: ["https://a.dev/1", "https://a.dev/2"],
    });
    expect(takeSitemapSeeds("supabase", "2.0")).toBeNull();
  });

  it("adds a second note of the same version to the first", () => {
    noteSitemapSeeds("neon", "", 2, ["https://n.dev/1"]);
    noteSitemapSeeds("neon", "", 1, ["https://n.dev/2"]);

    expect(takeSitemapSeeds("neon", "")).toEqual({
      listed: 3,
      admitted: ["https://n.dev/1", "https://n.dev/2"],
    });
  });

  it("keeps the versions of a library apart", () => {
    noteSitemapSeeds("react", "18", 1, ["https://r.dev/18"]);

    expect(takeSitemapSeeds("react", "19")).toBeNull();
    expect(takeSitemapSeeds("react", "18")?.listed).toBe(1);
  });
});
