/**
 * The logic of the `get_index_report` MCP tool: find the index report of a
 * library version, or of the library's most recently indexed version.
 */
import type { IDocumentManagement } from "../store/trpc/interfaces";
import { libraryNamesMatch } from "../store/types";
import { ValidationError } from "../tools/errors";
import type { IndexReportFile } from "./IndexReport";
import type { IndexReportFiles } from "./IndexReportFiles";

/** Options of `get_index_report`. */
export interface GetIndexReportOptions {
  /** The library, as indexed. */
  library: string;
  /** The version; without one (or with an empty one), the report whose run finished last. */
  version?: string;
}

/** The report found, if any. */
export interface GetIndexReportResult {
  /** The library's name as stored. */
  library: string;
  /** The report's version (`""` for the unversioned one), the requested one, or `null` when neither. */
  version: string | null;
  /** The report file, or `null` when the library version has none. */
  file: IndexReportFile | null;
}

/** Finds index reports for a validated library. */
export class GetIndexReportTool {
  private readonly docService: IDocumentManagement;
  private readonly reports: IndexReportFiles;

  /**
   * @param docService Checks that the library exists and gives its stored name.
   * @param reports The report files.
   */
  constructor(docService: IDocumentManagement, reports: IndexReportFiles) {
    this.docService = docService;
    this.reports = reports;
  }

  /**
   * Finds the report of a library version, or the library's report whose index
   * run (or, without one, refresh run) finished last.
   * @param options The library and the optional version.
   * @returns The library's stored name, the version and the report file, if any.
   * @throws {ValidationError} For an empty library name.
   * @throws The store's not-found error for a library that does not exist, as a
   *   search of that library throws.
   */
  async execute(options: GetIndexReportOptions): Promise<GetIndexReportResult> {
    const library = options.library.trim();
    if (library === "") {
      throw new ValidationError(
        "Library name is required and must be a non-empty string.",
        this.constructor.name,
      );
    }
    await this.docService.validateLibraryExists(library);
    const name = await this.storedName(library);
    const version = options.version?.trim() ?? "";
    if (version !== "") {
      const file = this.reports.read(library, version);
      return {
        library: name,
        version: file?.index?.version ?? file?.refresh?.version ?? version,
        file,
      };
    }
    const latest = this.reports.latest(library);
    return {
      library: name,
      version: latest?.version ?? null,
      file: latest?.file ?? null,
    };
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
