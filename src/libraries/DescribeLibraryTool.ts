/**
 * The logic of the `describe_library` MCP tool: report a library's description
 * and family and where each comes from, and set either in the catalog.
 */
import type { IDocumentManagement } from "../store/trpc/interfaces";
import { libraryNamesMatch } from "../store/types";
import { ValidationError } from "../tools/errors";
import type { LibrariesSettings } from "./config";
import type { CatalogEntry, LibraryCatalog } from "./LibraryCatalog";
import type { LibraryDirectory, LibraryInfo } from "./LibraryDirectory";

/** Longest description that can be set. */
const MAX_DESCRIPTION_LENGTH = 300;

/** Longest family label that can be set. */
const MAX_FAMILY_LENGTH = 60;

/** Options of `describe_library`. */
export interface DescribeLibraryOptions {
  /** The library, as indexed. */
  library: string;
  /** The description to set; an empty string removes the one set. */
  description?: string;
  /** The family label to set; an empty string removes the one set. */
  family?: string;
}

/** A library's description and family after the change, if any. */
export interface DescribeLibraryResult {
  /** The name as stored. */
  library: string;
  /** The description; `""` when there is none. */
  description: string;
  /** Where the description comes from. */
  descriptionSource: LibraryInfo["descriptionSource"];
  /** The family label set, if any. */
  family: string | null;
  /** Where the family comes from. */
  familySource: LibraryInfo["familySource"];
  /** The libraries searched together with this one, by name. */
  siblings: string[];
}

/** Reports and sets the description and family of a library. */
export class DescribeLibraryTool {
  private readonly docService: IDocumentManagement;
  private readonly catalog: LibraryCatalog;
  private readonly directory: LibraryDirectory;
  private readonly settings: LibrariesSettings;

  /**
   * @param docService Checks that the library exists.
   * @param catalog Where set values are kept.
   * @param directory The indexed libraries; its cache is dropped after a change.
   * @param settings The `libraries` section, for the number of libraries
   *   searched together.
   */
  constructor(
    docService: IDocumentManagement,
    catalog: LibraryCatalog,
    directory: LibraryDirectory,
    settings: LibrariesSettings,
  ) {
    this.docService = docService;
    this.catalog = catalog;
    this.directory = directory;
    this.settings = settings;
  }

  /**
   * Sets the given fields, then reports the library.
   * @param options The library and the fields to set.
   * @returns The library's description and family and where each comes from.
   * @throws {ValidationError} For an empty library name, a description with a
   *   line break or over 300 characters, or a family label with a line break or
   *   over 60 characters.
   * @throws The store's not-found error for a library that does not exist.
   * @throws The file system's error when the catalog cannot be written.
   */
  async execute(options: DescribeLibraryOptions): Promise<DescribeLibraryResult> {
    const library = options.library.trim();
    if (library === "") {
      throw new ValidationError(
        "Library name is required and must be a non-empty string.",
        this.constructor.name,
      );
    }
    const changes: CatalogEntry = {};
    if (options.description !== undefined) {
      changes.description = this.checked(
        "description",
        options.description,
        MAX_DESCRIPTION_LENGTH,
      );
    }
    if (options.family !== undefined) {
      changes.family = this.checked("family", options.family, MAX_FAMILY_LENGTH);
    }

    await this.docService.validateLibraryExists(library);
    let info = await this.directory.find(library);
    if (changes.description !== undefined || changes.family !== undefined) {
      this.catalog.set(info?.name ?? (await this.storedName(library)), changes);
      this.directory.invalidate();
      info = await this.directory.find(library);
    }
    if (info !== null) {
      return {
        library: info.name,
        description: info.description,
        descriptionSource: info.descriptionSource,
        family: info.familyLabel,
        familySource: info.familySource,
        siblings: info.siblings.slice(0, this.settings.familyLimit - 1),
      };
    }
    // A library without indexed documents yet, such as one still being scraped.
    const entry = this.catalog.get(library);
    return {
      library: await this.storedName(library),
      description: entry.description ?? "",
      descriptionSource: entry.description === undefined ? "none" : "set",
      family: entry.family ?? null,
      familySource: entry.family === undefined ? "none" : "set",
      siblings: [],
    };
  }

  /** The value trimmed, or a `ValidationError` for a line break or a value too long. */
  private checked(field: string, value: string, maxLength: number): string {
    const trimmed = value.trim();
    if (/[\r\n]/.test(trimmed)) {
      throw new ValidationError(
        `The ${field} must be one line without line breaks.`,
        this.constructor.name,
      );
    }
    if ([...trimmed].length > maxLength) {
      throw new ValidationError(
        `The ${field} must be at most ${maxLength} characters.`,
        this.constructor.name,
      );
    }
    return trimmed;
  }

  /** The library's name as stored, or the name as given when it is not listed. */
  private async storedName(library: string): Promise<string> {
    const summaries = await this.docService.listLibraries();
    return (
      summaries.find((summary) => libraryNamesMatch(summary.library, library))?.library ??
      library
    );
  }
}
