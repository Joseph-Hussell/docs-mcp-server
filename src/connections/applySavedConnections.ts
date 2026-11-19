/**
 * The startup step: applies the connections saved in the app as environment
 * defaults, before the configuration is loaded. Importing this module has no
 * side effect; `startup.ts` runs the step for the server's entry point.
 *
 * Each saved field sets its variable only when the environment does not define
 * it, so the precedence is: command line, environment (including `.env`), saved
 * in the app, `config.yaml`, defaults.
 *
 * Newly saved embedding settings stay unconfirmed until a store has opened with
 * them: `openLocal` calls {@link recordEmbeddingStartAttempt} just before the
 * store opens and {@link confirmEmbeddingStart} just after. A start that finds
 * unconfirmed settings with an attempt recorded knows the previous start failed
 * with them, so it skips them and marks them rejected.
 *
 * This module runs before the logger's level is configured and before any
 * configuration exists; it imports nothing that loads the configuration.
 */
import path from "node:path";
import envPaths from "env-paths";
import { logger } from "../utils/logger";
import { allFieldVariables, fieldsOf, settingValueIn } from "./fields";
import { SavedConnectionsFile } from "./SavedConnectionsFile";
import type {
  AppliedConnections,
  ConnectionKind,
  SavedConnections,
  SavedEmbedding,
} from "./types";

/** The variable that names the file, overriding the default location. */
export const CONNECTIONS_FILE_VARIABLE = "DOCS_MCP_CONNECTIONS_FILE";

/** Accepts a changed embedding model at a non-interactive start. */
const ACCEPT_MODEL_CHANGE_VARIABLE = "DOCS_MCP_ACCEPT_MODEL_CHANGE";

/** The embedding `model` row of the field table. */
const EMBEDDING_MODEL_ROW = fieldsOf("embedding").find((row) => row.field === "model");

/** Why rejected embedding settings are not used, when nothing could be restored. */
const REJECTED_REASON =
  "The saved embedding settings were rejected: the server did not start with them, so the next start skipped them.";

/** Why rejected embedding settings are not used, when the previous ones were restored. */
const REJECTED_RESTORED_REASON =
  "The saved embedding settings were rejected: the server did not start with them, so the previous embedding settings are in use again.";

/** State of the newly saved embedding settings in this process. */
interface EmbeddingStartState {
  file: SavedConnectionsFile;
  attemptRecorded: boolean;
}

/** Set when unconfirmed saved embedding settings were applied in this process. */
let pendingEmbeddingStart: EmbeddingStartState | undefined;

/** What the last run of the step did; read by the connection registry. */
let lastApplied: AppliedConnections | undefined;

/**
 * Finds `connections.json`: `DOCS_MCP_CONNECTIONS_FILE` when set, otherwise in
 * the configuration directory that `config.yaml` uses by default.
 * @param env The environment.
 * @returns The file's path.
 */
export function resolveConnectionsFilePath(env: NodeJS.ProcessEnv): string {
  const override = env[CONNECTIONS_FILE_VARIABLE]?.trim();
  if (override) {
    return override;
  }
  const { config } = envPaths("docs-mcp-server", { suffix: "" });
  return path.join(config, "connections.json");
}

/**
 * Sets the variable of each saved field that `env` does not define. Saved
 * embedding settings whose previous start failed are marked rejected: the last
 * confirmed embedding settings (`previous`) take their place and are applied,
 * or, without them, the embedding settings are skipped. When the saved accepted
 * model is the configured one, `DOCS_MCP_ACCEPT_MODEL_CHANGE` is set to `true`
 * unless already defined.
 *
 * Never throws: an unreadable or malformed file is read as empty, and a failed
 * write is logged as a warning.
 * @param env The environment to complete; changed in place.
 * @param filePath The saved connections file.
 * @returns The variables that came from the environment, those the step set,
 *   and why the saved embedding settings were rejected, if they were.
 */
export function applySavedConnections(
  env: NodeJS.ProcessEnv,
  filePath: string,
): AppliedConnections {
  pendingEmbeddingStart = undefined;
  const fromEnvironment = new Set(
    allFieldVariables().filter((name) => env[name] !== undefined),
  );
  const result: AppliedConnections = { fromEnvironment, applied: new Set() };
  lastApplied = result;

  try {
    const file = new SavedConnectionsFile(filePath);
    const saved = file.load();

    if (saved.embedding) {
      applyEmbedding(env, file, saved, saved.embedding, result);
    }
    applyFields(env, "decision", saved.decision, result.applied);
    applyFields(env, "answer", saved.answer, result.applied);
  } catch (error) {
    logger.warn(`⚠️ Could not apply the saved model connections: ${describeError(error)}`);
  }
  return result;
}

/**
 * Records that a store is about to open with newly saved embedding settings,
 * so that the next start skips them if this one fails. A no-op unless the
 * startup step applied unconfirmed saved embedding settings in this process.
 * Never throws.
 */
export function recordEmbeddingStartAttempt(): void {
  const state = pendingEmbeddingStart;
  if (!state || state.attemptRecorded) {
    return;
  }
  try {
    const saved = state.file.load();
    const start = saved.embedding?.start;
    if (!saved.embedding || !start || start.confirmed) {
      pendingEmbeddingStart = undefined;
      return;
    }
    saved.embedding.start = { ...start, attempts: start.attempts + 1 };
    state.file.write(saved);
    state.attemptRecorded = true;
  } catch (error) {
    logger.warn(
      `⚠️ Could not record the embedding start attempt: ${describeError(error)}`,
    );
  }
}

/**
 * Marks the newly saved embedding settings as confirmed once a store has opened
 * with them, and drops the previous settings kept for a failed start. A no-op
 * unless {@link recordEmbeddingStartAttempt} recorded an attempt in this
 * process. Never throws.
 */
export function confirmEmbeddingStart(): void {
  const state = pendingEmbeddingStart;
  if (!state?.attemptRecorded) {
    return;
  }
  pendingEmbeddingStart = undefined;
  try {
    const saved = state.file.load();
    if (!saved.embedding?.start) {
      return;
    }
    saved.embedding.start = { confirmed: true, attempts: 0 };
    delete saved.embedding.previous;
    state.file.write(saved);
  } catch (error) {
    logger.warn(
      `⚠️ Could not confirm the saved embedding settings: ${describeError(error)}`,
    );
  }
}

/**
 * Returns what the startup step did in this process, for the connection registry.
 * @returns The last result of {@link applySavedConnections}, if it ran.
 */
export function getAppliedConnections(): AppliedConnections | undefined {
  return lastApplied;
}

/**
 * Applies the saved embedding settings. Unconfirmed settings that a start
 * already tried are rejected: the previous settings are restored and applied,
 * or, without previous settings, the embedding settings are skipped.
 */
function applyEmbedding(
  env: NodeJS.ProcessEnv,
  file: SavedConnectionsFile,
  saved: SavedConnections,
  embedding: SavedEmbedding,
  result: AppliedConnections,
): void {
  let section = embedding;
  const start = section.start;
  // Rejected and not restored: skipped until saved again. Once previous
  // settings were restored (confirmed), the marker only informs.
  if (start?.rejected && !start.confirmed) {
    result.embeddingRejected = start.rejected.reason;
    return;
  }
  // Saved settings whose every variable the environment defines are not in use.
  if (variablesToSet(env, "embedding", stringValues(section)).length === 0) {
    return;
  }

  if (start && !start.confirmed && start.attempts >= 1) {
    const at = new Date().toISOString();
    const previous = section.previous;
    if (previous && Object.keys(previous).length > 0) {
      section = {
        ...previous,
        start: {
          confirmed: true,
          attempts: 0,
          rejected: { at, reason: REJECTED_RESTORED_REASON },
        },
      };
      saved.embedding = section;
      result.embeddingRejected = REJECTED_RESTORED_REASON;
      logger.warn(
        "⚠️ The embedding settings saved in the app were rejected: the previous start failed with them. The previous embedding settings are in use again.",
      );
    } else {
      section.start = { ...start, rejected: { at, reason: REJECTED_REASON } };
      result.embeddingRejected = REJECTED_REASON;
      logger.warn(
        "⚠️ Skipped the embedding settings saved in the app: the previous start failed with them.",
      );
    }
    try {
      file.write(saved);
    } catch (error) {
      logger.warn(
        `⚠️ Could not mark the saved embedding settings rejected: ${describeError(error)}`,
      );
    }
    if (!section.start?.confirmed) {
      return;
    }
  }

  applyFields(env, "embedding", stringValues(section), result.applied);
  const current = section.start;
  if (current && !current.confirmed) {
    pendingEmbeddingStart = { file, attemptRecorded: false };
  }
  const configuredModel = EMBEDDING_MODEL_ROW
    ? settingValueIn(EMBEDDING_MODEL_ROW, env)
    : undefined;
  if (
    current?.acceptedModel !== undefined &&
    current.acceptedModel === configuredModel &&
    env[ACCEPT_MODEL_CHANGE_VARIABLE] === undefined
  ) {
    env[ACCEPT_MODEL_CHANGE_VARIABLE] = "true";
  }
}

/** The string fields of a saved section. */
function stringValues(section: SavedEmbedding): Record<string, string> {
  const fields: Record<string, string> = {};
  for (const [name, value] of Object.entries(section)) {
    if (typeof value === "string") {
      fields[name] = value;
    }
  }
  return fields;
}

/**
 * The fields of `values` that are saved and non-empty and whose setting the
 * environment does not define, by the field's variable or one that overrides it.
 */
function variablesToSet(
  env: NodeJS.ProcessEnv,
  kind: ConnectionKind,
  values: Record<string, string>,
): Array<{ variable: string; value: string }> {
  const toSet: Array<{ variable: string; value: string }> = [];
  for (const row of fieldsOf(kind)) {
    const value = values[row.field];
    if (
      typeof value === "string" &&
      value !== "" &&
      settingValueIn(row, env) === undefined
    ) {
      toSet.push({ variable: row.variable, value });
    }
  }
  return toSet;
}

/** Sets the variable of each saved, non-empty field that `env` does not define. */
function applyFields(
  env: NodeJS.ProcessEnv,
  kind: ConnectionKind,
  values: Record<string, string> | undefined,
  applied: Set<string>,
): void {
  if (!values) {
    return;
  }
  for (const { variable, value } of variablesToSet(env, kind, values)) {
    env[variable] = value;
    applied.add(variable);
  }
}

/** Describes an error without its stack; file contents never reach the message. */
function describeError(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
