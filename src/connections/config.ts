/**
 * The `connections` configuration section: whether the model connections page
 * may change the saved connections. `src/fork/config.ts` collects it and
 * `src/utils/config.ts` spreads it into the application configuration, so this
 * file must not import from `src/utils/config.ts`.
 */
import { z } from "zod";

/** Default settings of the model connections page. */
export const CONNECTIONS_DEFAULT_CONFIG = {
  /** Whether the page may save, clear and test unsaved connection settings. */
  editable: true,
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

/** Schema of the `connections` section. */
export const connectionsConfigSchema = z
  .object({
    editable: booleanSetting.default(CONNECTIONS_DEFAULT_CONFIG.editable),
  })
  .default(CONNECTIONS_DEFAULT_CONFIG);

/** The `connections` section as loaded. */
export type ConnectionsConfig = z.infer<typeof connectionsConfigSchema>;
