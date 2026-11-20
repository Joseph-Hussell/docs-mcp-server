/**
 * Wraps {@link LibrarianSearchTool} with library resolution: a named library is
 * searched together with its family when the decision model ranks; without a
 * library, the decision model chooses one from the query, and an unsure pick
 * returns the libraries that may fit instead of a search.
 */
import type { DecisionStage } from "../decision/RankedSearchTool";
import type {
  LibrarianSearchOptions,
  LibrarianSearchResult,
  LibrarianSearchTool,
} from "../librarian/LibrarianSearchTool";
import { ValidationError } from "../tools/errors";
import { logger } from "../utils/logger";
import type { LibrariesSettings } from "./config";
import type { LibraryDirectory } from "./LibraryDirectory";
import type { LibraryCandidate, LibraryResolver } from "./LibraryResolver";

/** Options of a search whose library may be left out. */
export interface ResolvingSearchOptions extends Omit<LibrarianSearchOptions, "library"> {
  /** The library to search; left out or empty, the server chooses it from the query. */
  library?: string;
}

/** Results of a search, or why no library was searched. */
export type ResolvingSearchResult =
  | (LibrarianSearchResult & {
      kind: "results";
      /** The library searched. */
      library: string;
      /** Set when the server chose the library: the probability of the pick. */
      chosenProbability?: number;
    })
  | { kind: "no-library"; reason: string; candidates: LibraryCandidate[] };

/**
 * Search with library resolution. It never throws because of the decision
 * model; whatever `LibrarianSearchTool.execute` throws reaches the caller.
 */
export class ResolvingSearchTool {
  private readonly librarian: LibrarianSearchTool;
  private readonly directory: LibraryDirectory;
  private readonly resolver: LibraryResolver;
  private readonly getStage: () => DecisionStage | null;
  private readonly settings: LibrariesSettings;

  /**
   * @param librarian The search with the answer stage.
   * @param directory The indexed libraries with their families.
   * @param resolver Chooses the library when none is named; it reports the
   *   decision model's outcome itself.
   * @param getStage Returns the current decision stage, or `null` when no
   *   decision model is configured. Called once per search.
   * @param settings The `libraries` section.
   */
  constructor(
    librarian: LibrarianSearchTool,
    directory: LibraryDirectory,
    resolver: LibraryResolver,
    getStage: () => DecisionStage | null,
    settings: LibrariesSettings,
  ) {
    this.librarian = librarian;
    this.directory = directory;
    this.resolver = resolver;
    this.getStage = getStage;
    this.settings = settings;
  }

  /**
   * Searches the named library, or the library the decision model chooses.
   * @param options The search options; `library` may be left out.
   * @returns The results and the library searched, or why no library was
   *   searched and the libraries that may fit.
   * @throws {ValidationError} For `version` without `library`.
   * @throws Whatever `LibrarianSearchTool.execute` throws.
   */
  async execute(options: ResolvingSearchOptions): Promise<ResolvingSearchResult> {
    const { library, ...rest } = options;
    if (library !== undefined && library.trim() !== "") {
      return this.searchNamed(library, options);
    }
    if (rest.version !== undefined && rest.version.trim() !== "") {
      throw new ValidationError(
        "`version` needs `library`: name the library to search a specific version, or leave out `version`.",
        this.constructor.name,
      );
    }

    const resolution = await this.resolver.resolve(rest.query);
    if (resolution.kind === "none") {
      return {
        kind: "no-library",
        reason: resolution.reason,
        candidates: resolution.candidates,
      };
    }
    const chosen = resolution.library;
    const result = await this.librarian.execute({
      ...rest,
      library: chosen,
      ...(await this.siblings(chosen, rest.ranking)),
    });
    return {
      ...result,
      kind: "results",
      library: chosen,
      chosenProbability: resolution.probability,
    };
  }

  /** Searches a named library, with its family when the decision model ranks. */
  private async searchNamed(
    library: string,
    options: ResolvingSearchOptions,
  ): Promise<ResolvingSearchResult> {
    const named: LibrarianSearchOptions = { ...options, library };
    const result = await this.librarian.execute({
      ...named,
      ...(await this.siblings(library, options.ranking)),
    });
    return { ...result, kind: "results", library };
  }

  /**
   * The `alsoSearch` option for a library: its siblings, cut to `familyLimit - 1`.
   * Empty without a decision stage, with `ranking: "off"`, for a library that
   * is not indexed and when the libraries cannot be listed.
   */
  private async siblings(
    library: string,
    ranking: ResolvingSearchOptions["ranking"],
  ): Promise<{ alsoSearch?: string[] }> {
    if (ranking === "off" || this.getStage() === null) {
      return {};
    }
    try {
      const info = await this.directory.find(library);
      const siblings = info?.siblings.slice(0, this.settings.familyLimit - 1) ?? [];
      return siblings.length > 0 ? { alsoSearch: siblings } : {};
    } catch (error) {
      // The search itself reports a store that cannot be read.
      logger.debug(`Family of ${library} could not be read: ${String(error)}`);
      return {};
    }
  }
}
