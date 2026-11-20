/**
 * The `refresh` configuration section: the scheduled refresh of indexed
 * library versions and the use of sitemap dates on a refresh.
 * `src/fork/config.ts` collects it and `src/utils/config.ts` spreads it into
 * the application configuration, so this file must not import from
 * `src/utils/config.ts`.
 */
import { z } from "zod";

/** Default settings of the scheduled refresh and the sitemap dates. */
export const REFRESH_DEFAULT_CONFIG = {
  /** A version is refreshed when its last completed check is older (hours); 0 turns scheduled refresh off. */
  intervalHours: 168,
  /** How often the scheduler looks for a due version (minutes). */
  tickMinutes: 15,
  /** Wait after the server starts before the first look (minutes). */
  startupDelayMinutes: 5,
  /** Wait after an attempt that did not complete (hours). */
  retryHours: 24,
  /** Whether a refresh may skip fetches by sitemap date. */
  useSitemapDates: true,
  /** A page is skipped only when its sitemap date lies this long before its stored copy (hours). */
  sitemapDateMarginHours: 24,
  /** A refresh fetches every stored page when the last full check is older (days). */
  fullCheckDays: 30,
};

/**
 * A boolean as the configuration reads it from a variable: "false", "0", "no",
 * "off" and blank are false, anything else true.
 */
const booleanSetting = z
  .union([z.boolean(), z.string()])
  .transform((value) => {
    if (typeof value === "boolean") return value;
    const lower = value.trim().toLowerCase();
    return !["false", "0", "no", "off", ""].includes(lower);
  })
  .pipe(z.boolean());

/** A number setting from `min` to `max`; decimals are allowed. */
function range(min: number, max: number, defaultValue: number) {
  return z.coerce.number().min(min).max(max).default(defaultValue);
}

/** Schema of the `refresh` section. */
export const refreshConfigSchema = z
  .object({
    intervalHours: range(0, 8760, REFRESH_DEFAULT_CONFIG.intervalHours),
    tickMinutes: range(1, 1440, REFRESH_DEFAULT_CONFIG.tickMinutes),
    startupDelayMinutes: range(0, 1440, REFRESH_DEFAULT_CONFIG.startupDelayMinutes),
    retryHours: range(0, 8760, REFRESH_DEFAULT_CONFIG.retryHours),
    useSitemapDates: booleanSetting.default(REFRESH_DEFAULT_CONFIG.useSitemapDates),
    sitemapDateMarginHours: range(0, 720, REFRESH_DEFAULT_CONFIG.sitemapDateMarginHours),
    fullCheckDays: range(1, 365, REFRESH_DEFAULT_CONFIG.fullCheckDays),
  })
  .default(REFRESH_DEFAULT_CONFIG);

/** The `refresh` section as loaded. */
export type RefreshConfig = z.infer<typeof refreshConfigSchema>;
