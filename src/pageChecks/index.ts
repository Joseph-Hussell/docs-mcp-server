/**
 * The checks at indexing: the page check and the agent-text check of each
 * indexed page, the index report of every run, and the `get_index_report` tool.
 */
import { getConnectionRegistry } from "../connections";
import type { DecisionConfig } from "../decision/config";
import { SystemOneClient } from "../decision/SystemOneClient";
import type { DecisionClient } from "../decision/types";
import type { IDocumentManagement } from "../store/trpc/interfaces";
import { logger } from "../utils/logger";
import type { PageChecksConfig } from "./config";
import { GetIndexReportTool } from "./GetIndexReportTool";
import { IndexReportFiles, resolveReportDir } from "./IndexReportFiles";
import { type IngestionJob, IngestionRun } from "./IngestionRun";
import { PageChecker } from "./PageChecker";
import { takeSitemapSeeds } from "./sitemapSeeds";

export { agentTextNote } from "./agentTextNote";
export type { PageCheckSettings, PageChecksConfig } from "./config";
export { PAGE_CHECKS_DEFAULT_CONFIG, pageChecksConfigSchema } from "./config";
export { formatIndexReport } from "./formatIndexReport";
export type { GetIndexReportOptions, GetIndexReportResult } from "./GetIndexReportTool";
export { GetIndexReportTool } from "./GetIndexReportTool";
export type { IndexReportFile, PageRecord, RunReport } from "./IndexReport";
export { buildRunReport } from "./IndexReport";
export type { VersionReport } from "./IndexReportFiles";
export { IndexReportFiles, resolveReportDir } from "./IndexReportFiles";
export type { IngestionJob } from "./IngestionRun";
export { IngestionRun } from "./IngestionRun";
export type { PageCheckOutcomeListener, PageKind, PageVerdict } from "./PageChecker";
export { PageChecker } from "./PageChecker";
export { noteSitemapSeeds, takeSitemapSeeds } from "./sitemapSeeds";

/** A configuration holding the `pageChecks` and `decision` sections, such as `AppConfig`. */
export interface IngestionConfigSource {
  pageChecks: PageChecksConfig;
  decision: Pick<DecisionConfig, "baseUrl" | "apiKey">;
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
 * @param config The configuration holding the `pageChecks` and `decision` sections.
 * @param env The environment, for the default location of the report files.
 * @returns The factory of runs.
 */
export function createIngestion(
  config: IngestionConfigSource,
  env: NodeJS.ProcessEnv = process.env,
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
  return {
    begin(job: IngestionJob): IngestionRun {
      // A record a cancelled crawl of the same version left behind is not this run's.
      takeSitemapSeeds(job.library, job.version);
      return new IngestionRun(job, checker, reports, settings);
    },
  };
}

/**
 * Builds the logic of the `get_index_report` tool on the process's report files.
 * @param docService Checks that a library exists and gives its stored name.
 * @param config A configuration holding the `pageChecks` section.
 * @param env The environment, for the default location of the report files.
 * @returns The tool's logic.
 */
export function createGetIndexReportTool(
  docService: IDocumentManagement,
  config: { pageChecks: Pick<PageChecksConfig, "reportDir"> },
  env: NodeJS.ProcessEnv = process.env,
): GetIndexReportTool {
  return new GetIndexReportTool(
    docService,
    new IndexReportFiles(resolveReportDir(config, env)),
  );
}
