/**
 * The model connections: one registry per process, shared by the MCP tools
 * (whose search wrappers take their stages from it) and the API (whose
 * procedures view, test, save and clear the connections).
 */
import { setQueryEmbeddingListener } from "../queryEmbedding";
import type { IDocumentManagement } from "../store/trpc/interfaces";
import type { AppConfig } from "../utils/config";
import { logger } from "../utils/logger";
import {
  getAppliedConnections,
  resolveConnectionsFilePath,
} from "./applySavedConnections";
import { ConnectionRegistry, type RegistryDeps } from "./ConnectionRegistry";
import { mismatchedTemplates } from "./embeddingTemplates";
import { SavedConnectionsFile } from "./SavedConnectionsFile";
import type { LockReason } from "./types";

export type {
  ConnectionOutcome,
  RegistryDeps,
  RegistryProbes,
} from "./ConnectionRegistry";
export { ConnectionRegistry } from "./ConnectionRegistry";
export * from "./types";

let registry: ConnectionRegistry | undefined;

/**
 * Returns the process's registry, if one was created.
 * @returns The registry, or undefined before the first creating call.
 */
export function getConnectionRegistry(): ConnectionRegistry | undefined;
/**
 * Returns the process's registry, creating it on the first call. Later calls
 * return the same registry and ignore their arguments. The created registry
 * receives the outcomes of query embeddings as the embedding connection's state.
 * @param config The configuration loaded at start.
 * @param deps What the registry needs; see {@link createRegistryDeps}.
 * @returns The registry.
 */
export function getConnectionRegistry(
  config: AppConfig,
  deps: RegistryDeps,
): ConnectionRegistry;
export function getConnectionRegistry(
  config?: AppConfig,
  deps?: RegistryDeps,
): ConnectionRegistry | undefined {
  if (registry === undefined && config !== undefined && deps !== undefined) {
    const created = new ConnectionRegistry(config, deps);
    registry = created;
    warnOnMismatchedTemplates(config);
    // Searches report the query embedding's outcomes as the embedding connection's state.
    setQueryEmbeddingListener((outcome) => created.report("embedding", outcome));
  }
  return registry;
}

/** Warns when the configured templates are not the embedding model family's. */
function warnOnMismatchedTemplates(config: AppConfig): void {
  const model = config.app.embeddingModel.trim();
  if (model === "") {
    return;
  }
  const expected = mismatchedTemplates(model, {
    queryTemplate: config.embeddings.queryTemplate,
    documentTemplate: config.embeddings.documentTemplate,
  });
  if (expected) {
    logger.warn(
      `⚠️  Embedding templates do not match the model ${model}: expected query template "${expected.queryTemplate}" and document template "${expected.documentTemplate}". The wrong prefixes lower search quality without any error; changing them needs a re-index.`,
    );
  }
}

/**
 * Why the page may not change connections in this process, if it may not.
 * @param config The configuration.
 * @param remoteWorker Whether the process delegates its work to a separate worker.
 * @returns The reason, or undefined when changes are allowed.
 */
export function connectionsLockReason(
  config: AppConfig,
  remoteWorker: boolean,
): LockReason | undefined {
  if (config.app.readOnly) return "read_only";
  if (!config.connections.editable) return "disabled";
  if (remoteWorker) return "remote_worker";
  return undefined;
}

/**
 * Builds the registry's dependencies for a server process: the saved file
 * where the startup step found it, what that step did, `process.env`, the real
 * probes, and the store's embedding model when the store is local.
 * @param config The configuration loaded at start.
 * @param docService The document service of the process's backend.
 * @param remoteWorker Whether the store is on a separate worker.
 * @returns The dependencies.
 */
export function createRegistryDeps(
  config: AppConfig,
  docService: IDocumentManagement,
  remoteWorker: boolean,
): RegistryDeps {
  const lockReason = connectionsLockReason(config, remoteWorker);
  return {
    file: new SavedConnectionsFile(resolveConnectionsFilePath(process.env)),
    applied: getAppliedConnections(),
    env: process.env,
    ...(remoteWorker ? {} : { embeddingInfo: () => docService.getEmbeddingConfigInfo() }),
    ...(lockReason ? { lockReason } : {}),
  };
}
