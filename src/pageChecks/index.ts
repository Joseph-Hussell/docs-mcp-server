/**
 * The checks at indexing: the page check and the agent-text check of each
 * indexed page, the index report of every run, and the `get_index_report` tool.
 */
import { effectiveAnswerSettings, hasChunkContextStore } from "../chunkContext";
import { getConnectionRegistry } from "../connections";
import type { DecisionConfig } from "../decision/config";
import { SystemOneClient } from "../decision/SystemOneClient";
import type { DecisionClient } from "../decision/types";
import type { LibrarianConfig } from "../librarian/config";
import type { RefreshConfig } from "../refresh/config";
import type { StoredPage } from "../refresh/samePage";
import { takeSitemapDates } from "../refresh/sitemapDates";
import type { IDocumentManagement } from "../store/trpc/interfaces";
import type { DbPageChunk } from "../store/types";
import { logger } from "../utils/logger";
import type { PageChecksConfig } from "./config";
import { GetIndexReportTool } from "./GetIndexReportTool";
import { IndexReportFiles, resolveReportDir } from "./IndexReportFiles";
import { type IngestionJob, IngestionRun, type RunUpkeep } from "./IngestionRun";
import { PageChecker } from "./PageChecker";
import { takeSitemapSeeds } from "./sitemapSeeds";

export { agentTextNote } from "./agentTextNote";
export type { PageCheckSettings, PageChecksConfig } from "./config";
export { PAGE_CHECKS_DEFAULT_CONFIG, pageChecksConfigSchema } from "./config";
export { formatIndexReport } from "./formatIndexReport";
export type {
  ContextLineSource,
  GetIndexReportOptions,
  GetIndexReportResult,
} from "./GetIndexReportTool";
export { GetIndexReportTool } from "./GetIndexReportTool";
export type {
  FreshnessState,
  IndexReportFile,
  PageRecord,
  RunReport,
  SitemapDatesReport,
} from "./IndexReport";
export { buildRunReport } from "./IndexReport";
export type { VersionReport } from "./IndexReportFiles";
export { IndexReportFiles, resolveReportDir } from "./IndexReportFiles";
export type { IngestionJob, RunUpkeep } from "./IngestionRun";
export { IngestionRun } from "./IngestionRun";
export type { PageCheckOutcomeListener, PageKind, PageVerdict } from "./PageChecker";
export { PageChecker } from "./PageChecker";
export { noteSitemapSeeds, takeSitemapSeeds } from "./sitemapSeeds";

/** A configuration holding the `pageChecks`, `decision` and `refresh` sections, such as `AppConfig`. */
export interface IngestionConfigSource {
  pageChecks: PageChecksConfig;
  decision: Pick<DecisionConfig, "baseUrl" | "apiKey">;
  refresh: RefreshConfig;
}

/** Reads the stored chunks of a page, such as `DocumentManagementService`. */
export interface StoredChunkReader {
  /**
   * Reads the chunks stored for a page URL in a library version, in order.
   * @param library The library.
   * @param version The version; `""` for the unversioned one.
   * @param url The page's URL.
   * @returns The chunks, none when the page is not stored.
   */
  findChunksByUrl(library: string, version: string, url: string): Promise<DbPageChunk[]>;
}

/**
 * The stored copy of a page as the comparison reads it, from its chunk rows:
 * the title of the first row and each row's section path, level and types.
 * @param rows The page's chunk rows, in order.
 * @returns The stored page, or `null` when there are no rows.
 */
export function storedPageOf(rows: DbPageChunk[]): StoredPage | null {
  const first = rows[0];
  if (first === undefined) {
    return null;
  }
  return {
    title: first.title ?? null,
    chunks: rows.map((row) => ({
      content: row.content,
      path: row.metadata.path ?? [],
      level: row.metadata.level,
      types: row.metadata.types ?? [],
    })),
  };
}

/** Starts the run of each indexing job. */
export interface Ingestion {
  /**
   * Starts the run of a job. Call it once per job, before the scrape.
   * @param job The job.
   * @returns The run that reviews the job's events and writes its report.
   */
  begin(job: IngestionJob): IngestionRun;
}

/**
 * Builds the checks at indexing for a process. The decision client of each
 * request is the connection registry's when the process has a registry (so a
 * connection changed on the Models page takes effect), otherwise one built
 * from `decision`, otherwise none, and then pages are stored unchecked.
 * Outcomes are reported to the registry's decision connection.
 * Each run compares fetched pages with their stored copies (read from
 * `store`), skips fetches by sitemap date on a refresh and keeps the state of
 * the version's checks in its report.
 * @param config The configuration holding the `pageChecks`, `decision` and `refresh` sections.
 * @param env The environment, for the default location of the report files.
 * @param store Reads a page's stored chunks; without it no page has a stored copy.
 * @returns The factory of runs.
 */
export function createIngestion(
  config: IngestionConfigSource,
  env: NodeJS.ProcessEnv = process.env,
  store?: StoredChunkReader,
): Ingestion {
  const settings = config.pageChecks;
  const baseUrl = config.decision.baseUrl.trim();
  const fallback =
    baseUrl === ""
      ? null
      : new SystemOneClient({ baseUrl, apiKey: config.decision.apiKey });
  const getClient = (): DecisionClient | null => {
    const registry = getConnectionRegistry();
    if (registry === undefined) {
      return fallback;
    }
    return registry.decisionStage()?.client ?? null;
  };
  const checker = new PageChecker(getClient, settings, (outcome, client) => {
    const registry = getConnectionRegistry();
    const stage = registry?.decisionStage();
    // An outcome of a client that has since been replaced is not reported.
    if (registry !== undefined && stage?.client === client) {
      registry.report("decision", outcome, stage);
    }
  });
  const reports = new IndexReportFiles(resolveReportDir(config, env));
  logger.debug(`Index reports are written to ${reports.dir}`);
  const upkeep: RunUpkeep = {
    settings: config.refresh,
    storedPage: async (library, version, url) =>
      store === undefined
        ? null
        : storedPageOf(await store.findChunksByUrl(library, version, url)),
  };
  return {
    begin(job: IngestionJob): IngestionRun {
      // A record a cancelled crawl of the same version left behind is not this run's.
      takeSitemapSeeds(job.library, job.version);
      takeSitemapDates(job.library, job.version);
      return new IngestionRun(job, checker, reports, settings, undefined, upkeep);
    },
  };
}

/**
 * Builds the logic of the `get_index_report` tool on the process's report files.
 * With a local document service, the report counts the chunks with a line of
 * context when an answer model is configured (the connection registry's, or
 * `librarian.model` without one) or any chunk has a line.
 * @param docService Checks that a library exists and gives its stored name.
 * @param config A configuration holding the `pageChecks` section and, for the
 *   count of context lines without a connection registry, the `librarian` section.
 * @param env The environment, for the default location of the report files.
 * @returns The tool's logic.
 */
export function createGetIndexReportTool(
  docService: IDocumentManagement,
  config: {
    pageChecks: Pick<PageChecksConfig, "reportDir">;
    librarian?: LibrarianConfig;
  },
  env: NodeJS.ProcessEnv = process.env,
): GetIndexReportTool {
  const librarian = config.librarian;
  const contexts = hasChunkContextStore(docService)
    ? {
        countChunkContexts: (library: string, version: string) =>
          docService.countChunkContexts(library, version),
        hasAnswerModel: () =>
          librarian === undefined
            ? (getConnectionRegistry()?.answerSettings().model ?? "") !== ""
            : effectiveAnswerSettings({ librarian }).model !== "",
      }
    : undefined;
  return new GetIndexReportTool(
    docService,
    new IndexReportFiles(resolveReportDir(config, env)),
    contexts,
  );
}
