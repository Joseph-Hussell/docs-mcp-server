/**
 * Tests for the sitemap dates: reading `<lastmod>`, the rule that skips a
 * fetch, and the state of one crawl.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  datedOlder,
  noteSitemapXml,
  openSitemapDates,
  parseSitemapDates,
  sitemapDateSkipsFetch,
  skippedIdentity,
  takeSitemapDates,
} from "./sitemapDates";

const DAY_MS = 24 * 60 * 60 * 1000;
const PAGE = "https://docs.example.com/guide";

/** A sitemap with one `<url>` block per entry. */
function sitemap(entries: Array<{ loc: string; lastmod?: string }>): string {
  return `<?xml version="1.0" encoding="UTF-8"?><urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">${entries
    .map(
      ({ loc, lastmod }) =>
        `<url>\n  <loc>${loc}</loc>${lastmod === undefined ? "" : `<lastmod>${lastmod}</lastmod>`}</url>`,
    )
    .join("")}</urlset>`;
}

/** Opens a state for library "lib" version "1.0" with the stored pages given. */
function open(
  storedPages: { url: string; storedAt?: string | null }[],
  skip = true,
  marginMs = DAY_MS,
): void {
  openSitemapDates("lib", "1.0", { skip, marginMs, storedPages });
}

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"], now: new Date("2026-11-20T12:00:00Z") });
});

afterEach(() => {
  takeSitemapDates("lib", "1.0");
  vi.useRealTimers();
});

describe("parseSitemapDates", () => {
  it("reads a date and a date-time from <url> blocks", () => {
    const dates = parseSitemapDates(
      sitemap([
        { loc: `${PAGE}/`, lastmod: "2026-11-10" },
        { loc: "https://docs.example.com/api", lastmod: "2026-11-10T08:30:00+02:00" },
      ]),
    );

    expect(dates.get(PAGE)?.toISOString()).toBe("2026-11-11T00:00:00.000Z");
    expect(dates.get("https://docs.example.com/api")?.toISOString()).toBe(
      "2026-11-10T06:30:00.000Z",
    );
  });

  it("decodes entities in <loc>", () => {
    const dates = parseSitemapDates(
      sitemap([{ loc: `${PAGE}?a=1&amp;b=2`, lastmod: "2026-11-10" }]),
    );

    expect([...dates.keys()]).toEqual([`${PAGE}?a=1&b=2`]);
  });

  it("leaves out entries without a readable date", () => {
    const dates = parseSitemapDates(
      sitemap([
        { loc: `${PAGE}/a` },
        { loc: `${PAGE}/b`, lastmod: "last week" },
        { loc: `${PAGE}/c`, lastmod: "2026-02-31" },
        { loc: `${PAGE}/d`, lastmod: "2026-11-10" },
      ]),
    );

    expect([...dates.keys()]).toEqual([`${PAGE}/d`]);
  });

  it("gives no dates for a sitemap index", () => {
    const index =
      "<sitemapindex><sitemap><loc>https://docs.example.com/sitemap-1.xml</loc><lastmod>2026-11-10</lastmod></sitemap></sitemapindex>";

    expect(parseSitemapDates(index).size).toBe(0);
  });
});

describe("the rule", () => {
  /** Whether a page stored at `storedAt` and dated `lastmod` is older by date. */
  function older(lastmod: string, storedAt: string | null): boolean {
    open([{ url: PAGE, storedAt }]);
    noteSitemapXml("lib", "1.0", sitemap([{ loc: PAGE, lastmod }]));
    return datedOlder("lib", "1.0", PAGE);
  }

  it("holds for a date before the stored copy by more than the margin", () => {
    expect(older("2026-11-01", "2026-11-10 00:00:00")).toBe(true);
  });

  it("does not hold for a date after the stored copy", () => {
    expect(older("2026-11-15", "2026-11-10 00:00:00")).toBe(false);
  });

  it("does not hold for a date within the margin", () => {
    expect(older("2026-11-10", "2026-11-10 18:00:00")).toBe(false);
  });

  it("counts a date without a time as the end of its day", () => {
    // 2026-11-08 ends at 2026-11-09T00:00Z; with the margin 2026-11-10T00:00Z.
    expect(older("2026-11-08", "2026-11-10 00:00:00")).toBe(false);
    expect(older("2026-11-08", "2026-11-10 00:00:01")).toBe(true);
  });

  it("reads SQLite and ISO stored times", () => {
    expect(older("2026-11-01T00:00:00Z", "2026-11-10 00:00:00")).toBe(true);
    expect(older("2026-11-01T00:00:00Z", "2026-11-10T00:00:00.000Z")).toBe(true);
  });

  it("does not hold for a date in the future", () => {
    expect(older("2026-12-01", "2027-01-10 00:00:00")).toBe(false);
  });

  it("does not hold for an unreadable stored time", () => {
    expect(older("2026-11-01", "yesterday")).toBe(false);
    expect(older("2026-11-01", null)).toBe(false);
  });

  it("does not hold for a URL that is not stored", () => {
    open([{ url: PAGE, storedAt: "2026-11-10 00:00:00" }]);
    noteSitemapXml(
      "lib",
      "1.0",
      sitemap([{ loc: `${PAGE}/new`, lastmod: "2026-11-01" }]),
    );

    expect(datedOlder("lib", "1.0", `${PAGE}/new`)).toBe(false);
  });
});

describe("sitemapDateSkipsFetch", () => {
  const dated = sitemap([{ loc: `${PAGE}/`, lastmod: "2026-11-01" }]);

  it("looks a refresh item up by identityUrl and a sitemap item by its URL", () => {
    open([{ url: PAGE, storedAt: "2026-11-10 00:00:00" }]);
    noteSitemapXml("lib", "1.0", dated);

    expect(
      sitemapDateSkipsFetch("lib", "1.0", { url: `${PAGE}.md`, identityUrl: PAGE }),
    ).toBe(true);
    expect(sitemapDateSkipsFetch("lib", "1.0", { url: `${PAGE}/` })).toBe(true);
    expect(sitemapDateSkipsFetch("lib", "1.0", { url: `${PAGE}.md` })).toBe(false);
  });

  it("does not skip when skipping is not allowed, while datedOlder still answers", () => {
    open([{ url: PAGE, storedAt: "2026-11-10 00:00:00" }], false);
    noteSitemapXml("lib", "1.0", dated);

    expect(sitemapDateSkipsFetch("lib", "1.0", { url: PAGE })).toBe(false);
    expect(datedOlder("lib", "1.0", PAGE)).toBe(true);
  });

  it("counts a page skipped under two URLs once and names the page of each", () => {
    open([
      { url: PAGE, storedAt: "2026-11-10 00:00:00" },
      { url: "https://docs.example.com/other", storedAt: "2026-11-10 00:00:00" },
    ]);
    noteSitemapXml("lib", "1.0", dated);
    sitemapDateSkipsFetch("lib", "1.0", { url: `${PAGE}.md`, identityUrl: PAGE });
    sitemapDateSkipsFetch("lib", "1.0", { url: PAGE });

    expect(skippedIdentity("lib", "1.0", `${PAGE}.md`)).toBe(PAGE);
    expect(
      skippedIdentity("lib", "1.0", "https://docs.example.com/other"),
    ).toBeUndefined();
    expect(takeSitemapDates("lib", "1.0")).toEqual({ dated: 1, skipped: 1 });
  });

  it("matches the library and version as they are normalized", () => {
    open([{ url: PAGE, storedAt: "2026-11-10 00:00:00" }]);
    noteSitemapXml(" LIB ", "1.0", dated);

    expect(sitemapDateSkipsFetch("Lib", "1.0", { url: PAGE })).toBe(true);
  });
});

describe("takeSitemapDates", () => {
  it("closes the state", () => {
    open([{ url: PAGE, storedAt: "2026-11-10 00:00:00" }]);
    noteSitemapXml("lib", "1.0", sitemap([{ loc: PAGE, lastmod: "2026-11-01" }]));

    expect(takeSitemapDates("lib", "1.0")).toEqual({ dated: 1, skipped: 0 });
    expect(takeSitemapDates("lib", "1.0")).toBeNull();
    expect(datedOlder("lib", "1.0", PAGE)).toBe(false);
  });

  it("lets every function do nothing without an open state", () => {
    expect(() => noteSitemapXml("lib", "1.0", "<urlset/>")).not.toThrow();
    expect(sitemapDateSkipsFetch("lib", "1.0", { url: PAGE })).toBe(false);
    expect(datedOlder("lib", "1.0", PAGE)).toBe(false);
    expect(skippedIdentity("lib", "1.0", PAGE)).toBeUndefined();
    expect(takeSitemapDates("lib", "1.0")).toBeNull();
  });
});
