/**
 * The logic of the `get_index_report` MCP tool: find the index report of a
 * library version, or of the library's most recently indexed version.
 */
import type { IDocumentManagement } from "../store/trpc/interfaces";
import { libraryNamesMatch } from "../store/types";
import { ValidationError } from "../tools/errors";
import { logger } from "../utils/logger";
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
  /**
   * Fork: how many chunks of the version have a line of context, read from the
   * store; set with a report file when an answer model is configured or any
   * chunk has a line.
   */
  contextLines?: { chunks: number; withContext: number };
}

/** Fork: where the tool reads the count of context lines. */
export interface ContextLineSource {
  /**
   * Counts the chunks of a version and those with a line of context.
   * @param library The library.
   * @param version The version; `""` for the unversioned one.
   * @returns The counts.
   */
  countChunkContexts(
    library: string,
    version: string,
  ): Promise<{ chunks: number; withContext: number }>;
  /** Whether an answer model is configured now. */
  hasAnswerModel(): boolean;
}

/** Finds index reports for a validated library. */
export class GetIndexReportTool {
  private readonly docService: IDocumentManagement;
  private readonly reports: IndexReportFiles;
  private readonly contexts: ContextLineSource | undefined;

  /**
   * @param docService Checks that the library exists and gives its stored name.
   * @param reports The report files.
   * @param contexts Fork: counts the context lines; without it the count is left out.
   */
  constructor(
    docService: IDocumentManagement,
    reports: IndexReportFiles,
    contexts?: ContextLineSource,
  ) {
    this.docService = docService;
    this.reports = reports;
    this.contexts = contexts;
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
      return this.withContextLines({
        library: name,
        version: file?.index?.version ?? file?.refresh?.version ?? version,
        file,
      });
    }
    const latest = this.reports.latest(library);
    return this.withContextLines({
      library: name,
      version: latest?.version ?? null,
      file: latest?.file ?? null,
    });
  }

  /**
   * Fork: adds the count of context lines to a found report when an answer
   * model is configured or any chunk has a line. A failed count is left out.
   */
  private async withContextLines(
    result: GetIndexReportResult,
  ): Promise<GetIndexReportResult> {
    if (this.contexts === undefined || result.file === null || result.version === null) {
      return result;
    }
    try {
      const { chunks, withContext } = await this.contexts.countChunkContexts(
        result.library,
        result.version,
      );
      if (withContext === 0 && !this.contexts.hasAnswerModel()) {
        return result;
      }
      return { ...result, contextLines: { chunks, withContext } };
    } catch (error) {
      logger.debug(`Could not count the context lines of ${result.library}: ${error}`);
      return result;
    }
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
