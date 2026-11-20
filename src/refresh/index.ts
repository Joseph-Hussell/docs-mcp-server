/**
 * Keeping indexed libraries fresh: the comparison of fetched pages with their
 * stored copies, the sitemap dates that spare fetches on a refresh, the state
 * of a version's checks, the scheduled refresh and the date of the last check
 * that `search_docs` and `get_index_report` state.
 */
import type { PageChecksConfig } from "../pageChecks/config";
import { IndexReportFiles, resolveReportDir } from "../pageChecks/IndexReportFiles";
import type { IPipeline } from "../pipeline/trpc/interfaces";
import type { IDocumentManagement } from "../store/trpc/interfaces";
import { logger } from "../utils/logger";
import type { RefreshConfig } from "./config";
import { freshnessOf } from "./freshness";
import { RefreshScheduler } from "./RefreshScheduler";

export type { RefreshConfig } from "./config";
export { REFRESH_DEFAULT_CONFIG, refreshConfigSchema } from "./config";
export type { Freshness } from "./freshness";
export {
  checkedLine,
  checkedPhrase,
  freshnessOf,
  nextFreshness,
  usesSitemapDates,
} from "./freshness";
export type { RefreshSchedulerDeps } from "./RefreshScheduler";
export { RefreshScheduler } from "./RefreshScheduler";
export type { StoredPage } from "./samePage";
export { samePage } from "./samePage";
export {
  datedOlder,
  noteSitemapXml,
  openSitemapDates,
  parseSitemapDates,
  sitemapDateSkipsFetch,
  skippedIdentity,
  takeSitemapDates,
} from "./sitemapDates";

/** A configuration holding the `refresh` section and the report directory, such as `AppConfig`. */
export interface RefreshConfigSource {
  refresh: RefreshConfig;
  pageChecks: Pick<PageChecksConfig, "reportDir">;
}

/**
 * Starts the scheduled refresh of a server, when it is enabled and
 * `refresh.intervalHours` is above 0.
 * @param config The configuration holding the `refresh` section and the report directory.
 * @param deps The pipeline that runs the refreshes, the document service that
 *   lists the versions, and whether this server may schedule (it runs jobs
 *   itself and is not read-only).
 * @param env The environment, for the default location of the report files.
 * @returns The started scheduler, or `null` when none is started.
 */
export function startRefreshScheduler(
  config: RefreshConfigSource,
  deps: {
    pipeline: Pick<IPipeline, "getJobs" | "enqueueRefreshJob">;
    docService: Pick<IDocumentManagement, "listLibraries">;
    enabled: boolean;
  },
  env: NodeJS.ProcessEnv = process.env,
): RefreshScheduler | null {
  if (!deps.enabled || config.refresh.intervalHours <= 0) {
    return null;
  }
  const scheduler = new RefreshScheduler({
    pipeline: deps.pipeline,
    docService: deps.docService,
    reports: new IndexReportFiles(resolveReportDir(config, env)),
    settings: config.refresh,
  });
  scheduler.start();
  logger.info(
    `🔄 Scheduled refresh: every library version is refreshed when its last check is older than ${config.refresh.intervalHours} hours`,
  );
  return scheduler;
}

/**
 * Builds the lookup of when a library version was last checked, for the
 * `CHECKED` line of `search_docs`. The version is resolved as the search
 * resolves it (the best match, or the unversioned one).
 * @param docService Resolves the version.
 * @param config A configuration holding the report directory.
 * @param env The environment, for the default location of the report files.
 * @returns The lookup; it never rejects and gives `undefined` when no completed
 *   run is on record or anything fails.
 */
export function createCheckedAt(
  docService: Pick<IDocumentManagement, "findBestVersion">,
  config: { pageChecks: Pick<PageChecksConfig, "reportDir"> },
  env: NodeJS.ProcessEnv = process.env,
): (library: string, version?: string | null) => Promise<Date | undefined> {
  const reports = new IndexReportFiles(resolveReportDir(config, env));
  return async (library, version) => {
    try {
      const { bestMatch } = await docService.findBestVersion(
        library,
        version ?? undefined,
      );
      const { checkedAt } = freshnessOf(reports.read(library, bestMatch ?? ""));
      if (checkedAt === undefined) {
        return undefined;
      }
      const time = Date.parse(checkedAt);
      return Number.isNaN(time) ? undefined : new Date(time);
    } catch (error) {
      logger.debug(
        `Could not look up when ${library} was last checked: ${String(error)}`,
      );
      return undefined;
    }
  };
}
