/**
 * Tests for the directory of indexed libraries with a fake document service:
 * which libraries are listed, descriptions, families and the caches.
 */

import { afterEach, describe, expect, it, vi } from "vitest";
import type { IDocumentManagement } from "../store/trpc/interfaces";
import type {
  LibrarySummary,
  ListPagesResult,
  PageListItem,
  VersionSummary,
} from "../store/types";
import type { CatalogEntry, LibraryCatalog } from "./LibraryCatalog";
import { LibraryDirectory } from "./LibraryDirectory";

/** One library of the fake store. */
interface FakeLibrary {
  name: string;
  sourceUrl?: string | null;
  documents?: number;
  indexedAt?: string;
  pages?: PageListItem[];
}

/** A version summary with `documents` documents. */
function version(library: FakeLibrary): VersionSummary {
  return {
    id: 1,
    ref: { library: library.name, version: "" },
    status: "completed" as VersionSummary["status"],
    counts: { documents: library.documents ?? 10, uniqueUrls: 1 },
    indexedAt: library.indexedAt ?? "2026-11-01T00:00:00.000Z",
    sourceUrl: library.sourceUrl,
  };
}

/** A document service holding `libraries`; `listPages` returns each library's pages. */
function fakeDocService(libraries: FakeLibrary[]) {
  const listLibraries = vi.fn(
    async (): Promise<LibrarySummary[]> =>
      libraries.map((library) => ({
        library: library.name,
        versions: [version(library)],
      })),
  );
  const listPages = vi.fn(async (name: string): Promise<ListPagesResult> => {
    const library = libraries.find((l) => l.name === name);
    const pages = library?.pages ?? [];
    return {
      library: name,
      version: "",
      total: pages.length,
      pages,
      limit: 100,
      offset: 0,
      hasMore: false,
    };
  });
  const service = { listLibraries, listPages } as unknown as IDocumentManagement;
  return { service, listLibraries, listPages };
}

/** A catalog holding `entries`, keyed by exact name. */
function fakeCatalog(entries: Record<string, CatalogEntry> = {}): LibraryCatalog {
  return { get: (name: string) => ({ ...entries[name] }) } as unknown as LibraryCatalog;
}

/** The directory over `libraries` and `entries`. */
function directoryOf(
  libraries: FakeLibrary[],
  entries: Record<string, CatalogEntry> = {},
) {
  const fake = fakeDocService(libraries);
  return { directory: new LibraryDirectory(fake.service, fakeCatalog(entries)), ...fake };
}

afterEach(() => {
  vi.useRealTimers();
});

describe("LibraryDirectory", () => {
  it("lists only libraries with indexed documents, by name", async () => {
    const { directory } = directoryOf([
      { name: "supabase" },
      { name: "empty", documents: 0 },
      { name: "Neon" },
    ]);

    const names = (await directory.list()).map((library) => library.name);

    expect(names).toEqual(["Neon", "supabase"]);
  });

  it("prefers a set description over the root page title", async () => {
    const { directory, listPages } = directoryOf(
      [
        {
          name: "neon",
          pages: [{ url: "https://neon.com/docs", title: "Neon", depth: 0 }],
        },
      ],
      { neon: { description: "Serverless Postgres" } },
    );

    const [neon] = await directory.list();

    expect(neon).toMatchObject({
      description: "Serverless Postgres",
      descriptionSource: "set",
    });
    expect(listPages).not.toHaveBeenCalled();
  });

  it("takes the title of the page at the source URL, ignoring a trailing slash", async () => {
    const { directory } = directoryOf([
      {
        name: "neon",
        sourceUrl: "https://neon.com/docs/",
        pages: [
          { url: "https://neon.com/a", title: "Shallow", depth: 0 },
          { url: "https://neon.com/docs", title: "Neon Docs", depth: 1 },
        ],
      },
    ]);

    const [neon] = await directory.list();

    expect(neon).toMatchObject({
      description: "Neon Docs",
      descriptionSource: "root page title",
    });
  });

  it("takes the page of lowest depth, first by URL, without a page at the source URL", async () => {
    const { directory } = directoryOf([
      {
        name: "neon",
        sourceUrl: "https://neon.com/docs/intro",
        pages: [
          { url: "https://neon.com/z", title: "Deep", depth: 2 },
          { url: "https://neon.com/b", title: "Second", depth: 1 },
          { url: "https://neon.com/a", title: "First", depth: 1 },
          { url: "https://neon.com/n", title: "No depth", depth: null },
        ],
      },
    ]);

    const [neon] = await directory.list();

    expect(neon.description).toBe("First");
  });

  describe("with the source title recorded by the index report", () => {
    const pages = [
      { url: "https://neon.com/a", title: "Shallow", depth: 0 },
      { url: "https://neon.com/docs", title: "Neon Docs", depth: 1 },
    ];

    /** The description of neon indexed from `sourceUrl`, with `recorded` as the report's title. */
    async function descriptionWith(sourceUrl: string, recorded: string | null) {
      const fake = fakeDocService([{ name: "neon", sourceUrl, pages }]);
      const lookup = vi.fn((_library: string, _version: string) => recorded);
      const directory = new LibraryDirectory(fake.service, fakeCatalog(), lookup);
      const [neon] = await directory.list();
      return { description: neon.description, lookup };
    }

    it("takes the stored page at the source URL over the report's title", async () => {
      const { description, lookup } = await descriptionWith(
        "https://neon.com/docs",
        "Recorded",
      );

      expect(description).toBe("Neon Docs");
      expect(lookup).not.toHaveBeenCalled();
    });

    it("takes the report's title when no stored page has the source URL", async () => {
      const { description, lookup } = await descriptionWith(
        "https://neon.com/home",
        "Neon Home",
      );

      expect(description).toBe("Neon Home");
      expect(lookup).toHaveBeenCalledWith("neon", "");
    });

    it("takes the page of lowest depth when the report has no title", async () => {
      const { description } = await descriptionWith("https://neon.com/home", null);

      expect(description).toBe("Shallow");
    });
  });

  it("cuts a root page title to 120 characters", async () => {
    const { directory } = directoryOf([
      {
        name: "neon",
        pages: [{ url: "https://neon.com", title: "x".repeat(200), depth: 0 }],
      },
    ]);

    const [neon] = await directory.list();

    expect(neon.description).toBe("x".repeat(120));
  });

  it("gives an empty description when the root page title cannot be read", async () => {
    const { directory, listPages } = directoryOf([{ name: "neon" }]);
    listPages.mockRejectedValueOnce(new Error("store down"));

    const [neon] = await directory.list();

    expect(neon).toMatchObject({ description: "", descriptionSource: "none" });
  });

  it("joins libraries of one site whose names begin with the same word", async () => {
    const cases: Array<[label: string, a: string, b: string, joined: boolean]> = [
      [
        "same site and word",
        "https://supabase.com/docs/guides/",
        "https://supabase.com/llms/js.txt",
        true,
      ],
      ["www. and docs. ignored", "https://www.neon.com/", "https://docs.neon.com/", true],
      [
        "github.com with the same owner",
        "https://github.com/acme/neon",
        "https://github.com/acme/neon-cli",
        true,
      ],
      [
        "github.com with another owner",
        "https://github.com/acme/neon",
        "https://github.com/other/neon-cli",
        false,
      ],
      ["different sites", "https://react.dev/", "https://reactnative.dev/", false],
      ["no source URL", "https://neon.com/", "", false],
    ];

    for (const [label, a, b, joined] of cases) {
      const first = label === "different sites" ? "react" : "neon";
      const second = label === "different sites" ? "react-native" : `${first}_cli`;
      const { directory } = directoryOf([
        { name: first, sourceUrl: a },
        { name: second, sourceUrl: b },
      ]);

      const [info] = await directory.list();

      expect.soft(info.siblings, label).toEqual(joined ? [second] : []);
      expect.soft(info.familySource, label).toBe(joined ? "rule" : "none");
    }
  });

  it("lets a set label override the rule in both directions", async () => {
    const { directory } = directoryOf(
      [
        { name: "supabase", sourceUrl: "https://supabase.com/docs" },
        { name: "supabase-js", sourceUrl: "https://supabase.com/llms/js.txt" },
        { name: "postgres", sourceUrl: "https://www.postgresql.org/docs/" },
      ],
      { "supabase-js": { family: "Database" }, postgres: { family: "database" } },
    );

    const byName = new Map((await directory.list()).map((info) => [info.name, info]));

    expect(byName.get("supabase")).toMatchObject({ siblings: [], familySource: "none" });
    expect(byName.get("supabase-js")).toMatchObject({
      siblings: ["postgres"],
      familyLabel: "Database",
      familySource: "set",
    });
    expect(byName.get("postgres")?.siblings).toEqual(["supabase-js"]);
  });

  it("serves a second call from the cache and reads again after invalidate", async () => {
    const { directory, listLibraries, listPages } = directoryOf([{ name: "neon" }]);

    await directory.list();
    await directory.find("NEON");
    expect(listLibraries).toHaveBeenCalledTimes(1);

    directory.invalidate();
    await directory.list();

    expect(listLibraries).toHaveBeenCalledTimes(2);
    // The root page title is kept per index date, apart from the list.
    expect(listPages).toHaveBeenCalledTimes(1);
  });

  it("reads the libraries again after 30 s", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date("2026-11-19T00:00:00Z"));
    const { directory, listLibraries } = directoryOf([{ name: "neon" }]);
    await directory.list();

    vi.setSystemTime(new Date("2026-11-19T00:00:31Z"));
    await directory.list();

    expect(listLibraries).toHaveBeenCalledTimes(2);
  });

  it("returns null for a library that is not indexed", async () => {
    const { directory } = directoryOf([{ name: "neon" }]);

    expect(await directory.find("supabase")).toBeNull();
  });
});
