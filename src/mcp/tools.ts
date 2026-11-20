/**
 * Helper utilities for constructing MCP tools with shared dependencies. Tools
 * are created with the resolved configuration supplied by the entrypoint to
 * avoid internal config loading.
 */
import { createRegistryDeps, getConnectionRegistry } from "../connections";
import { createRankedSearch, type RankedSearchTool } from "../decision";
import { createLibrarianSearch, type LibrarianSearchTool } from "../librarian";
import {
  createResolvingSearch,
  type DescribeLibraryTool,
  type ResolvingSearchTool,
} from "../libraries";
import { createGetIndexReportTool, type GetIndexReportTool } from "../pageChecks";
import type { IPipeline } from "../pipeline/trpc/interfaces";
import { createCheckedAt } from "../refresh";
import { AutoDetectFetcher } from "../scraper/fetcher";
import { DocumentManagementClient } from "../store/DocumentManagementClient";
import type { IDocumentManagement } from "../store/trpc/interfaces";
import {
  CancelJobTool,
  FetchUrlTool,
  FindVersionTool,
  GetJobInfoTool,
  ListJobsTool,
  ListLibrariesTool,
  ListPagesTool,
  ReadPageTool,
  RefreshVersionTool,
  RemoveTool,
  ScrapeTool,
  SearchTool,
} from "../tools";
import type { AppConfig } from "../utils/config";

/**
 * Interface for the shared tool instances.
 */
export interface McpServerTools {
  listLibraries: ListLibrariesTool;
  listPages: ListPagesTool;
  readPage: ReadPageTool;
  findVersion: FindVersionTool;
  scrape: ScrapeTool;
  refresh: RefreshVersionTool;
  search: SearchTool;
  rankedSearch: RankedSearchTool;
  /** The ranked search with the answer stage. */
  librarianSearch: LibrarianSearchTool;
  /** The answer-stage search with library resolution; `search_docs` calls this one. */
  resolvingSearch: ResolvingSearchTool;
  /** The logic of `describe_library`. */
  describeLibrary: DescribeLibraryTool;
  /** The logic of `get_index_report`. */
  getIndexReport: GetIndexReportTool;
  /**
   * Fork: when a library version was last checked, for the `CHECKED` line of
   * `search_docs`; never rejects. Absent, the line is left out.
   */
  checkedAt?: (library: string, version?: string | null) => Promise<Date | undefined>;
  listJobs: ListJobsTool;
  getJobInfo: GetJobInfoTool;
  cancelJob: CancelJobTool;
  remove: RemoveTool;
  fetchUrl: FetchUrlTool;
}

/**
 * Initializes and returns the shared tool instances.
 * This should be called after initializeServices has completed.
 * @param docService The initialized DocumentManagementService instance.
 * @param pipeline The initialized pipeline instance.
 * @param config The resolved configuration provided by the entrypoint.
 * @returns An object containing all instantiated tool instances.
 */
export async function initializeTools(
  docService: IDocumentManagement,
  pipeline: IPipeline,
  config: AppConfig,
): Promise<McpServerTools> {
  // The server's registry when it created one first; otherwise this process's.
  const registry = getConnectionRegistry(
    config,
    createRegistryDeps(
      config,
      docService,
      docService instanceof DocumentManagementClient,
    ),
  );
  const rankedSearch = createRankedSearch(
    new SearchTool(docService),
    () => registry.decisionStage(),
    (outcome, stage) => registry.report("decision", outcome, stage),
  );
  const librarianSearch = createLibrarianSearch(
    rankedSearch,
    () => registry.answerStage(),
    (outcome, stage) => registry.report("answer", outcome, stage),
  );
  const { resolvingSearch, describeLibrary } = createResolvingSearch(
    librarianSearch,
    docService,
    config,
    () => registry.decisionStage(),
    (outcome, stage) => registry.report("decision", outcome, stage),
  );
  const tools: McpServerTools = {
    listLibraries: new ListLibrariesTool(docService),
    listPages: new ListPagesTool(docService),
    readPage: new ReadPageTool(docService),
    findVersion: new FindVersionTool(docService),
    scrape: new ScrapeTool(pipeline, config.scraper),
    refresh: new RefreshVersionTool(pipeline),
    search: new SearchTool(docService),
    rankedSearch,
    librarianSearch,
    resolvingSearch,
    describeLibrary,
    getIndexReport: createGetIndexReportTool(docService, config),
    checkedAt: createCheckedAt(docService, config),
    listJobs: new ListJobsTool(pipeline),
    getJobInfo: new GetJobInfoTool(pipeline),
    cancelJob: new CancelJobTool(pipeline),
    remove: new RemoveTool(docService, pipeline),
    fetchUrl: new FetchUrlTool(new AutoDetectFetcher(config.scraper), config),
  };

  return tools;
}
