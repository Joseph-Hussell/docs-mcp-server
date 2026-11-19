/**
 * Helper utilities for constructing MCP tools with shared dependencies. Tools
 * are created with the resolved configuration supplied by the entrypoint to
 * avoid internal config loading.
 */
import {
  createDecisionStage,
  createRankedSearch,
  type RankedSearchTool,
} from "../decision";
import {
  createAnswerStage,
  createLibrarianSearch,
  type LibrarianSearchTool,
} from "../librarian";
import type { IPipeline } from "../pipeline/trpc/interfaces";
import { AutoDetectFetcher } from "../scraper/fetcher";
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
  /** The ranked search with the answer stage; `search_docs` calls this one. */
  librarianSearch: LibrarianSearchTool;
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
  // Built once: both stages take their settings from the configuration.
  const decisionStage = createDecisionStage(config);
  const answerStage = createAnswerStage(config, decisionStage?.client ?? null);
  const rankedSearch = createRankedSearch(
    new SearchTool(docService),
    () => decisionStage,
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
    librarianSearch: createLibrarianSearch(rankedSearch, () => answerStage),
    listJobs: new ListJobsTool(pipeline),
    getJobInfo: new GetJobInfoTool(pipeline),
    cancelJob: new CancelJobTool(pipeline),
    remove: new RemoveTool(docService, pipeline),
    fetchUrl: new FetchUrlTool(new AutoDetectFetcher(config.scraper), config),
  };

  return tools;
}
