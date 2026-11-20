/**
 * Library resolution behind `search_docs`: the catalog of descriptions and
 * family labels, the directory of indexed libraries, the resolver, the wrapper
 * around the answer stage, and the logic of the `describe_library` tool.
 */
import type { DecisionStage, StageOutcomeListener } from "../decision/RankedSearchTool";
import type { LibrarianSearchTool } from "../librarian/LibrarianSearchTool";
import { PAGE_CHECKS_DEFAULT_CONFIG, type PageChecksConfig } from "../pageChecks/config";
import { IndexReportFiles, resolveReportDir } from "../pageChecks/IndexReportFiles";
import type { IDocumentManagement } from "../store/trpc/interfaces";
import type { LibrariesConfig } from "./config";
import { DescribeLibraryTool } from "./DescribeLibraryTool";
import { LibraryCatalog, resolveCatalogPath } from "./LibraryCatalog";
import { LibraryDirectory } from "./LibraryDirectory";
import { LibraryResolver } from "./LibraryResolver";
import { ResolvingSearchTool } from "./ResolvingSearchTool";

export type { LibrariesConfig, LibrariesSettings } from "./config";
export type {
  DescribeLibraryOptions,
  DescribeLibraryResult,
} from "./DescribeLibraryTool";
export { DescribeLibraryTool } from "./DescribeLibraryTool";
export type { CatalogEntry } from "./LibraryCatalog";
export { LibraryCatalog, resolveCatalogPath } from "./LibraryCatalog";
export type { LibraryInfo, SourceTitleLookup } from "./LibraryDirectory";
export { compareLibraryNames, LibraryDirectory } from "./LibraryDirectory";
export type { LibraryCandidate, LibraryResolution } from "./LibraryResolver";
export { LibraryResolver } from "./LibraryResolver";
export { noLibraryResponse } from "./noLibraryResponse";
export type {
  ResolvingSearchOptions,
  ResolvingSearchResult,
} from "./ResolvingSearchTool";
export { ResolvingSearchTool } from "./ResolvingSearchTool";

/**
 * A configuration holding the `libraries` section, such as `AppConfig`, and the
 * `pageChecks` section for the location of the index reports (its defaults
 * when absent).
 */
export interface LibrariesConfigSource {
  libraries: LibrariesConfig;
  pageChecks?: Pick<PageChecksConfig, "reportDir">;
}

/** The two tools built on one catalog and one directory. */
export interface LibraryTools {
  /** The search `search_docs` calls. */
  resolvingSearch: ResolvingSearchTool;
  /** The logic of `describe_library`. */
  describeLibrary: DescribeLibraryTool;
}

/**
 * Builds the search with library resolution around the answer stage, and the
 * `describe_library` logic, sharing one catalog and one library directory so
 * that a change made with `describe_library` reaches the next search.
 * @param librarianSearch The search with the answer stage.
 * @param docService Lists the libraries and their pages.
 * @param config The configuration holding the `libraries` section.
 * @param getStage Returns the current decision stage, or `null` when no
 *   decision model is configured; called once per search.
 * @param onOutcome Told whether the decision model answered each library
 *   choice; see {@link LibraryResolver}.
 * @param env The environment, for the default location of the catalog file
 *   and of the index reports.
 * @returns The search `search_docs` calls and the `describe_library` logic.
 */
export function createResolvingSearch(
  librarianSearch: LibrarianSearchTool,
  docService: IDocumentManagement,
  config: LibrariesConfigSource,
  getStage: () => DecisionStage | null,
  onOutcome?: StageOutcomeListener<DecisionStage>,
  env: NodeJS.ProcessEnv = process.env,
): LibraryTools {
  const settings = config.libraries;
  const catalog = new LibraryCatalog(resolveCatalogPath(config, env));
  // The root page's title survives the page check skipping the root page.
  const reports = new IndexReportFiles(
    resolveReportDir(
      { pageChecks: config.pageChecks ?? PAGE_CHECKS_DEFAULT_CONFIG },
      env,
    ),
  );
  const directory = new LibraryDirectory(docService, catalog, (library, version) =>
    reports.sourceTitle(library, version),
  );
  const resolver = new LibraryResolver(directory, getStage, settings, onOutcome);
  return {
    resolvingSearch: new ResolvingSearchTool(
      librarianSearch,
      directory,
      resolver,
      getStage,
      settings,
    ),
    describeLibrary: new DescribeLibraryTool(docService, catalog, directory, settings),
  };
}
