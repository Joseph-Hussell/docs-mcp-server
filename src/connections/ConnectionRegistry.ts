/**
 * The connection registry: the effective settings of the three model
 * connections, where each value comes from, the live decision and answer stages,
 * the state of each connection, and save, clear and test.
 *
 * Effective values. At start the configuration already holds the saved values,
 * because the startup step applied them as environment defaults. A field's
 * source is `environment` when one of its variables was defined before that step
 * ran, `saved` when `connections.json` holds a non-empty value for it, and
 * `default` otherwise (which includes a value from `config.yaml`). Once a
 * connection has been saved or cleared in this process, its effective values are
 * the environment's, else the saved ones, else the section defaults: a value that
 * exists only in `config.yaml` is not used again until the next start.
 *
 * Keys are bound to an address: they are never in a view, an error or a log line;
 * a saved key is dropped when the address changes without a new key; the address
 * cannot be edited while the key comes from the environment; and a draft test
 * against a new address without a key runs without any key.
 */

import {
  createDecisionStage,
  type DecisionConfig,
  type DecisionStage,
} from "../decision";
import { DECISION_DEFAULT_CONFIG, decisionConfigSchema } from "../decision/config";
import { type AnswerStage, createAnswerStage, type LibrarianConfig } from "../librarian";
import { LIBRARIAN_DEFAULT_CONFIG } from "../librarian/config";
import { splitModelSpec } from "../store/embeddings/EmbeddingConfig";
import { isValidEmbeddingTemplate } from "../store/embeddings/EmbeddingTemplate";
import type { EmbeddingConfigInfo } from "../store/types";
import type { AppConfig } from "../utils/config";
import { DEFAULT_CONFIG } from "../utils/config";
import { logger } from "../utils/logger";
import {
  allFieldVariables,
  type ConnectionField,
  fieldsOf,
  providerOf,
  variablesFor,
} from "./fields";
import {
  type AnswerProbeContext,
  type AnswerProbeValues,
  answerProbe,
} from "./probes/answerProbe";
import {
  type DecisionProbeContext,
  type DecisionProbeValues,
  decisionProbe,
} from "./probes/decisionProbe";
import {
  type EmbeddingProbeContext,
  type EmbeddingProbeValues,
  embeddingProbe,
} from "./probes/embeddingProbe";
import { redactSecrets } from "./probes/probeSupport";
import type { SavedConnectionsFile } from "./SavedConnectionsFile";
import {
  type AppliedConnections,
  type ConnectionFieldView,
  type ConnectionKind,
  ConnectionsLockedError,
  type ConnectionsView,
  ConnectionTestFailedError,
  ConnectionValidationError,
  type ConnectionView,
  type FieldSource,
  type LockReason,
  type ProbeResult,
  ReindexConfirmationRequiredError,
  type SavedConnections,
  type SavedEmbedding,
  type SavedEmbeddingStart,
  type SavedFields,
} from "./types";

/** The three connection tests, replaceable in unit tests. */
export interface RegistryProbes {
  embedding: (
    values: EmbeddingProbeValues,
    context: EmbeddingProbeContext,
  ) => Promise<ProbeResult>;
  decision: (
    values: DecisionProbeValues,
    context: DecisionProbeContext,
  ) => Promise<ProbeResult>;
  answer: (
    values: AnswerProbeValues,
    context: AnswerProbeContext,
  ) => Promise<ProbeResult>;
}

/** What the registry needs besides the configuration. */
export interface RegistryDeps {
  /** The saved connections file; read on first use, not at construction. */
  file: SavedConnectionsFile;
  /**
   * What the startup step did in this process. Without it, every field variable
   * defined in `env` counts as coming from the environment.
   */
  applied: AppliedConnections | undefined;
  /**
   * The environment: the embedding address and key at start, and the provider
   * variables (`ANTHROPIC_API_KEY`) of the answer key.
   */
  env: NodeJS.ProcessEnv;
  /** The connection tests; each defaults to the real probe. */
  probes?: Partial<RegistryProbes>;
  /**
   * The embedding model of the open store, or `null` when it has none. Absent in
   * a process without a local store (a remote worker holds it).
   */
  embeddingInfo?: () => Promise<EmbeddingConfigInfo | null>;
  /** Why save, clear and draft tests are refused; absent when they are allowed. */
  lockReason?: LockReason;
}

/** Whether a stage attempt worked, as the search wrappers report it. */
export type ConnectionOutcome = { ok: true } | { ok: false; reason: string };

/** What is known about a connection from use or from a test. */
interface ConnectionStatus {
  state: "working" | "failing";
  at: string;
  error?: string;
}

/** A field's effective value and where it comes from. */
interface ResolvedField {
  row: ConnectionField;
  source: FieldSource;
  value: string;
  isSet: boolean;
}

type ResolvedFields = Map<string, ResolvedField>;

/** Field values of one connection, by field name. */
type FieldValues = Record<string, string>;

const KINDS: readonly ConnectionKind[] = ["embedding", "decision", "answer"];

/**
 * Holds the live decision and answer stages and the state of every connection.
 * One per process; see `getConnectionRegistry`.
 */
export class ConnectionRegistry {
  private readonly config: AppConfig;
  private readonly deps: RegistryDeps;
  private readonly probes: RegistryProbes;
  private readonly fromEnvironment: ReadonlySet<string>;
  /** Connections saved or cleared in this process; their defaults replace the start values. */
  private readonly changed = new Set<ConnectionKind>();
  private readonly statuses = new Map<ConnectionKind, ConnectionStatus>();
  private saved: SavedConnections | undefined;
  /** Undefined until read; `null` when the store has no embedding model. */
  private embeddingInUse: EmbeddingConfigInfo | null | undefined;
  /** Set once the embedding connection is saved or cleared in this process. */
  private embeddingEdited = false;
  private decision: DecisionStage | null;
  private answer: AnswerStage | null;
  /** The `librarian` section the answer stage was last built from. */
  private answerSection: LibrarianConfig;

  /**
   * @param config The configuration loaded at start.
   * @param deps The saved file, what the startup step did, the environment, the
   *   probes, the store's embedding model and the lock reason.
   */
  constructor(config: AppConfig, deps: RegistryDeps) {
    this.config = config;
    this.deps = deps;
    this.probes = {
      embedding: deps.probes?.embedding ?? embeddingProbe,
      decision: deps.probes?.decision ?? decisionProbe,
      answer: deps.probes?.answer ?? answerProbe,
    };
    this.fromEnvironment =
      deps.applied?.fromEnvironment ??
      new Set(allFieldVariables().filter((name) => deps.env[name] !== undefined));
    this.decision = buildSafely("decision", () => createDecisionStage(config), null);
    this.answerSection = config.librarian;
    this.answer = buildSafely(
      "answer",
      () => createAnswerStage(config, this.decision?.client ?? null),
      null,
    );
  }

  /**
   * The current decision stage; the ranked search asks for it on every call.
   * @returns The stage, or `null` when no decision model is configured.
   */
  decisionStage(): DecisionStage | null {
    return this.decision;
  }

  /**
   * The current answer stage; the answer wrapper asks for it on every call.
   * @returns The stage, or `null` when no answer model is configured.
   */
  answerStage(): AnswerStage | null {
    return this.answer;
  }

  /**
   * The effective `librarian` section: the loaded one until the answer or the
   * decision connection is saved or cleared, then the one with the connection's
   * new values. The context-line pass builds its model from it.
   * @returns The section; an empty `model` means no answer model is configured.
   */
  answerSettings(): LibrarianConfig {
    return this.answerSection;
  }

  /**
   * Re-reads the saved file and the store's embedding model, for an up-to-date
   * {@link view}.
   */
  async refresh(): Promise<void> {
    this.saved = this.deps.file.load();
    await this.loadEmbeddingInUse();
  }

  /**
   * Describes every connection: each field's value (never a key's), source and
   * editability, when a change applies, and the connection's state.
   * @returns The view.
   */
  view(): ConnectionsView {
    const lock = this.deps.lockReason;
    return {
      editable: lock === undefined,
      ...(lock ? { lockedBecause: lock } : {}),
      connections: KINDS.map((kind) => this.connectionView(kind)),
    };
  }

  /**
   * Tests a connection with its effective values, or with a draft applied on
   * top of them. A test without a draft updates the connection's state; a draft
   * test changes nothing. A draft that moves the address without a key runs
   * without any key.
   * @param kind The connection.
   * @param draft Values not yet saved, by field; an empty value means the default.
   * @returns The test's result; connection problems are findings, not errors.
   * @throws {ConnectionsLockedError} For a draft while the page is locked.
   * @throws {ConnectionValidationError} For a draft field that cannot be set.
   */
  async test(kind: ConnectionKind, draft?: Record<string, string>): Promise<ProbeResult> {
    if (draft !== undefined) {
      this.assertUnlocked();
    }
    const current = this.resolveAll(kind);
    let values = valuesOf(current);
    let keyless = false;
    if (draft !== undefined) {
      const normalized = this.validate(kind, draft, current);
      values = { ...values };
      for (const [field, value] of Object.entries(normalized)) {
        const row = rowOf(kind, field);
        if (value !== "") {
          values[field] = value;
        } else if (!row.isKey) {
          values[field] = this.defaultValue(row);
        }
      }
      const address = current.get("baseUrl");
      if (
        address !== undefined &&
        "baseUrl" in normalized &&
        values.baseUrl !== address.value &&
        (normalized.apiKey ?? "") === ""
      ) {
        values.apiKey = "";
        keyless = true;
      }
    }

    const result = await this.runProbe(kind, values, keyless);
    if (draft === undefined && this.recordsTests(kind, values)) {
      const firstError = result.findings.find((finding) => finding.level === "error");
      this.setStatus(
        kind,
        result.ok
          ? { ok: true }
          : { ok: false, reason: firstError?.message ?? "the test failed" },
      );
    }
    return result;
  }

  /**
   * Saves values of a connection. An empty value removes the saved one. A saved
   * key is dropped when the address changes without a new key. The decision and
   * answer connections apply at once; the embedding connection is tested first
   * and applies at the next start.
   * @param kind The connection.
   * @param values The values, by field.
   * @param options `confirmReindex` accepts an embedding model other than the
   *   one the index was built with.
   * @returns The view after the save.
   * @throws {ConnectionsLockedError} When the page is locked.
   * @throws {ConnectionValidationError} For a field that cannot be set.
   * @throws {ConnectionTestFailedError} When the embedding test fails; nothing is written.
   * @throws {ReindexConfirmationRequiredError} For a new embedding model without `confirmReindex`.
   */
  async save(
    kind: ConnectionKind,
    values: Record<string, string>,
    options: { confirmReindex?: boolean } = {},
  ): Promise<ConnectionsView> {
    this.assertUnlocked();
    const current = this.resolveAll(kind);
    const normalized = this.validate(kind, values, current);
    const saved = this.savedConnections();

    const section: SavedFields = { ...stringFields(saved[kind]) };
    for (const [field, value] of Object.entries(normalized)) {
      if (value === "") {
        delete section[field];
      } else {
        section[field] = value;
      }
    }
    const address = current.get("baseUrl");
    if (
      address !== undefined &&
      "baseUrl" in normalized &&
      (normalized.apiKey ?? "") === ""
    ) {
      const newAddress =
        normalized.baseUrl === "" ? this.defaultValue(address.row) : normalized.baseUrl;
      if (newAddress !== address.value) {
        delete section.apiKey;
      }
    }

    const next: SavedConnections = { ...saved };
    if (kind === "embedding") {
      const start = await this.checkEmbedding(section, options);
      const previous = previousEmbedding(saved.embedding);
      next.embedding = { ...section, start, ...(previous ? { previous } : {}) };
    } else if (Object.keys(section).length > 0) {
      next[kind] = section;
    } else {
      delete next[kind];
    }

    this.deps.file.write(next);
    this.saved = next;
    this.changed.add(kind);
    if (kind === "embedding") {
      this.embeddingEdited = true;
      this.statuses.delete("embedding");
    } else {
      this.applyChange(kind);
    }
    logger.info(`💾 Saved the ${kind} model connection`);
    return this.view();
  }

  /**
   * Removes the saved values of a connection. The decision and answer
   * connections fall back to the environment and the defaults at once. For the
   * embedding connection, a save not yet confirmed by a start is discarded and
   * the settings the store was built with are restored; saved embedding
   * settings this process runs on cannot be removed, because the next start
   * would use another model than the store's.
   * @param kind The connection.
   * @returns The view after clearing.
   * @throws {ConnectionsLockedError} When the page is locked.
   * @throws {ConnectionValidationError} (field `model`) When this process runs
   *   on the saved embedding settings.
   */
  async clear(kind: ConnectionKind): Promise<ConnectionsView> {
    this.assertUnlocked();
    const saved = this.savedConnections();
    const next: SavedConnections = { ...saved };
    if (kind === "embedding") {
      const section = saved.embedding;
      const previous = section?.previous;
      if (section?.start && !section.start.confirmed) {
        if (previous && Object.keys(previous).length > 0) {
          next.embedding = { ...previous, start: { confirmed: true, attempts: 0 } };
        } else {
          delete next.embedding;
        }
      } else if (this.embeddingAppliedAtStart()) {
        throw new ConnectionValidationError(
          "model",
          "the server is running on these saved embedding settings. They can be removed once the same settings are supplied through the server's environment and the server has restarted",
        );
      } else {
        delete next.embedding;
      }
    } else {
      delete next[kind];
    }
    this.deps.file.write(next);
    this.saved = next;
    if (kind === "embedding") {
      // The running store's settings stand: the start values remain the effective ones.
      this.embeddingEdited = true;
      this.statuses.delete("embedding");
    } else {
      this.changed.add(kind);
      this.applyChange(kind);
    }
    logger.info(`🗑️ Cleared the saved ${kind} model connection`);
    return this.view();
  }

  /**
   * Records how a stage attempt went, as the search wrappers report it. An
   * outcome of a stage that has since been replaced is ignored.
   * @param kind The connection.
   * @param outcome `{ ok: true }`, or `{ ok: false, reason }`.
   * @param stage The stage that produced the outcome, if known.
   */
  report(
    kind: ConnectionKind,
    outcome: ConnectionOutcome,
    stage?: DecisionStage | AnswerStage,
  ): void {
    if (stage !== undefined) {
      const current =
        kind === "decision" ? this.decision : kind === "answer" ? this.answer : null;
      if (stage !== current) {
        return;
      }
    }
    this.setStatus(kind, outcome);
  }

  /** Whether the startup step applied a saved embedding variable in this process. */
  private embeddingAppliedAtStart(): boolean {
    return fieldsOf("embedding").some((row) =>
      this.deps.applied?.applied.has(row.variable),
    );
  }

  /** Rebuilds the stages after a save or clear; a decision change also rebuilds the answer stage. */
  private applyChange(kind: "decision" | "answer"): void {
    this.statuses.delete(kind);
    if (kind === "decision") {
      const decision = this.effectiveDecisionSection();
      this.decision = buildSafely(
        "decision",
        () => createDecisionStage({ decision }),
        this.decision,
      );
    }
    const librarian = this.effectiveLibrarianSection();
    this.answerSection = librarian;
    this.answer = buildSafely(
      "answer",
      () => createAnswerStage({ librarian }, this.decision?.client ?? null),
      this.answer,
    );
  }

  /** The decision section with the effective connection values. */
  private effectiveDecisionSection(): DecisionConfig {
    const values = valuesOf(this.resolveAll("decision"));
    return {
      ...this.config.decision,
      baseUrl: values.baseUrl ?? "",
      apiKey: values.apiKey ?? "",
      poolSize: Number(values.poolSize),
    };
  }

  /** The librarian section with the effective connection values. */
  private effectiveLibrarianSection(): LibrarianConfig {
    const values = valuesOf(this.resolveAll("answer"));
    return {
      ...this.config.librarian,
      model: values.model ?? "",
      baseUrl: values.baseUrl ?? "",
      apiKey: values.apiKey ?? "",
      requestOptions: values.requestOptions ?? "",
    };
  }

  /**
   * Tests the embedding values about to be saved and checks the model against
   * the index's.
   * @returns The start record to write.
   */
  private async checkEmbedding(
    section: SavedFields,
    options: { confirmReindex?: boolean },
  ): Promise<SavedEmbeddingStart> {
    const values = valuesOf(this.resolveAll("embedding", section, true));
    const result = await this.runProbe("embedding", values, false);
    if (!result.ok) {
      throw new ConnectionTestFailedError(result);
    }
    const stored = await this.loadEmbeddingInUse();
    const { provider, model } = splitModelSpec(values.model ?? "");
    const newModel = `${provider}:${model}`;
    const storedModel = stored ? `${stored.provider}:${stored.model}` : undefined;
    if (storedModel === undefined || storedModel === newModel) {
      return { confirmed: false, attempts: 0 };
    }
    if (!options.confirmReindex) {
      throw new ReindexConfirmationRequiredError(storedModel, newModel);
    }
    // The startup step compares this with DOCS_MCP_EMBEDDING_MODEL, which holds the value as saved.
    return { confirmed: false, attempts: 0, acceptedModel: values.model ?? "" };
  }

  /** Runs the connection's test with the given values. */
  private async runProbe(
    kind: ConnectionKind,
    values: FieldValues,
    keyless: boolean,
  ): Promise<ProbeResult> {
    switch (kind) {
      case "embedding":
        return this.probes.embedding(
          {
            model: values.model ?? "",
            baseUrl: values.baseUrl ?? "",
            apiKey: values.apiKey ?? "",
            queryTemplate: values.queryTemplate ?? "",
            documentTemplate: values.documentTemplate ?? "",
          },
          {
            maxChunkSize: this.config.splitter.maxChunkSize,
            stored: (await this.loadEmbeddingInUse()) ?? null,
            templatesInUse: {
              queryTemplate: this.config.embeddings.queryTemplate,
              documentTemplate: this.config.embeddings.documentTemplate,
            },
            requestTimeoutMs: this.config.embeddings.requestTimeoutMs,
          },
        );
      case "decision": {
        const settings = this.effectiveDecisionSection();
        return this.probes.decision(
          {
            baseUrl: values.baseUrl ?? "",
            apiKey: values.apiKey ?? "",
            poolSize: Number(values.poolSize),
          },
          {
            keep: settings.keep,
            firstCutChars: settings.firstCutChars,
            excerptChars: settings.excerptChars,
            maxConcurrency: settings.maxConcurrency,
            timeoutMs: settings.timeoutMs,
          },
        );
      }
      case "answer": {
        // Only the anthropic fallback key is passed, and never to a new address.
        const anthropicKey = this.deps.env.ANTHROPIC_API_KEY;
        const env: NodeJS.ProcessEnv =
          !keyless && anthropicKey !== undefined
            ? { ANTHROPIC_API_KEY: anthropicKey }
            : {};
        return this.probes.answer(
          {
            model: values.model ?? "",
            baseUrl: values.baseUrl ?? "",
            apiKey: values.apiKey ?? "",
            requestOptions: values.requestOptions ?? "",
          },
          { env },
        );
      }
    }
  }

  /** Whether a test of these values says something about the connection in use. */
  private recordsTests(kind: ConnectionKind, values: FieldValues): boolean {
    return (
      kind !== "embedding" || splitModelSpec(values.model ?? "").provider === "openai"
    );
  }

  /**
   * Checks submitted values: every field exists, can be edited, and is well
   * formed. Messages name the field, never a value.
   * @returns The values trimmed.
   */
  private validate(
    kind: ConnectionKind,
    values: Record<string, string>,
    current: ResolvedFields,
  ): FieldValues {
    const normalized: FieldValues = {};
    for (const [field, raw] of Object.entries(values)) {
      const resolved = current.get(field);
      if (resolved === undefined) {
        throw new ConnectionValidationError(
          field,
          `is not a setting of the ${kind} connection`,
        );
      }
      const locked = this.whyNotEditable(kind, resolved, current);
      if (locked !== undefined) {
        throw new ConnectionValidationError(field, locked);
      }
      const value = typeof raw === "string" ? raw.trim() : "";
      if (value !== "") {
        const problem = malformed(kind, field, value);
        if (problem !== undefined) {
          throw new ConnectionValidationError(field, problem);
        }
      }
      normalized[field] = value;
    }
    return normalized;
  }

  /** Why a field cannot be edited, or undefined when it can (the lock aside). */
  private whyNotEditable(
    kind: ConnectionKind,
    field: ResolvedField,
    all: ResolvedFields,
  ): string | undefined {
    if (field.source === "environment") {
      return "comes from the environment and cannot be changed here";
    }
    if (field.row.field === "baseUrl" && all.get("apiKey")?.source === "environment") {
      return "cannot be changed while the key comes from the environment";
    }
    if (kind === "embedding") {
      const provider = splitModelSpec(all.get("model")?.value ?? "").provider;
      if (provider !== "openai") {
        return `the ${provider} embedding provider is configured through the environment`;
      }
    }
    return undefined;
  }

  /** The view of one connection. */
  private connectionView(kind: ConnectionKind): ConnectionView {
    const fields = this.resolveAll(kind);
    const locked = this.deps.lockReason !== undefined;
    const fieldViews: ConnectionFieldView[] = [...fields.values()].map((field) => ({
      name: field.row.field,
      variable: field.row.variable,
      isKey: field.row.isKey,
      ...(field.row.isKey ? {} : { value: field.value }),
      isSet: field.isSet,
      source: field.source,
      editable: !locked && this.whyNotEditable(kind, field, fields) === undefined,
    }));
    return {
      kind,
      fields: fieldViews,
      appliesOn: kind === "embedding" ? "restart" : "save",
      ...this.stateOf(kind, fields),
    };
  }

  /** A connection's state, with the time and reason of the last check. */
  private stateOf(
    kind: ConnectionKind,
    fields: ResolvedFields,
  ): Pick<ConnectionView, "state" | "lastCheckedAt" | "lastError"> {
    const status = this.statuses.get(kind);
    const fromStatus = (): Pick<
      ConnectionView,
      "state" | "lastCheckedAt" | "lastError"
    > =>
      status === undefined
        ? { state: "unchecked" }
        : {
            state: status.state,
            lastCheckedAt: status.at,
            ...(status.error !== undefined ? { lastError: status.error } : {}),
          };

    if (kind === "decision") {
      return fields.get("baseUrl")?.value ? fromStatus() : { state: "not_configured" };
    }
    if (kind === "answer") {
      return fields.get("model")?.value ? fromStatus() : { state: "not_configured" };
    }

    const start = this.savedConnections().embedding?.start;
    if (start?.rejected) {
      return {
        state: "rejected_at_start",
        lastCheckedAt: start.rejected.at,
        lastError: start.rejected.reason,
      };
    }
    const rejectedHere = this.deps.applied?.embeddingRejected;
    if (rejectedHere !== undefined && !this.embeddingEdited) {
      return { state: "rejected_at_start", lastError: rejectedHere };
    }
    if (start && !start.confirmed) {
      return { state: "restart_required" };
    }
    if (status !== undefined) {
      return fromStatus();
    }
    if (this.deps.embeddingInfo === undefined || this.embeddingInUse === undefined) {
      return { state: "unchecked" };
    }
    // A start with a model of known size sends no request, so a server that
    // starts with an embedding model has not shown that the model answers.
    return this.embeddingInUse === null
      ? { state: "not_configured" }
      : { state: "unchecked" };
  }

  /** Records a working or failing state with the time and, for a failure, the reason. */
  private setStatus(kind: ConnectionKind, outcome: ConnectionOutcome): void {
    this.statuses.set(
      kind,
      outcome.ok
        ? { state: "working", at: new Date().toISOString() }
        : {
            state: "failing",
            at: new Date().toISOString(),
            error: redactSecrets(outcome.reason, this.secrets()),
          },
    );
  }

  /** Every key value known to the registry, to keep out of reasons. */
  private secrets(): string[] {
    const secrets = new Set<string>();
    for (const kind of KINDS) {
      for (const field of this.resolveAll(kind).values()) {
        if (!field.row.isKey) continue;
        if (field.value !== "") secrets.add(field.value);
        for (const variable of field.row.providerVariables ?? []) {
          const value = this.deps.env[variable.variable]?.trim();
          if (value) secrets.add(value);
        }
      }
      const savedKey = stringFields(this.savedConnections()[kind]).apiKey;
      if (savedKey) secrets.add(savedKey);
    }
    return [...secrets];
  }

  /**
   * Resolves every field of a connection.
   * @param section Saved values to use instead of the file's.
   * @param changed Whether the connection counts as changed in this process.
   */
  private resolveAll(
    kind: ConnectionKind,
    section: SavedFields = stringFields(this.savedConnections()[kind]),
    changed: boolean = this.changed.has(kind),
  ): ResolvedFields {
    const rows = fieldsOf(kind);
    const resolved: ResolvedFields = new Map();
    const modelRow = rows.find((row) => row.field === "model");
    const model =
      modelRow === undefined
        ? undefined
        : this.resolve(modelRow, undefined, section, changed);
    for (const row of rows) {
      resolved.set(
        row.field,
        row === modelRow && model !== undefined
          ? model
          : this.resolve(row, model?.value, section, changed),
      );
    }
    return resolved;
  }

  /** Resolves one field's source and effective value. */
  private resolve(
    row: ConnectionField,
    model: string | undefined,
    section: SavedFields,
    changed: boolean,
  ): ResolvedField {
    const variables = variablesFor(row, model);
    const fromEnvironment = variables.some((name) => this.fromEnvironment.has(name));
    const saved = section[row.field] ?? "";
    let source: FieldSource;
    let value: string;
    if (fromEnvironment) {
      source = "environment";
      value = this.startValue(row);
    } else if (saved !== "") {
      source = "saved";
      value = saved;
    } else {
      source = "default";
      // After a save or clear, a value only in config.yaml is not used again
      // until the next start: the defaults stand in for it.
      value = changed ? this.defaultValue(row) : this.startValue(row);
    }
    const isSet =
      value !== "" ||
      (fromEnvironment &&
        variables.some((name) => (this.deps.env[name] ?? "").trim() !== ""));
    return { row, source, value, isSet };
  }

  /** A field's value in the configuration loaded at start. */
  private startValue(row: ConnectionField): string {
    const { config, deps } = this;
    switch (`${row.kind}.${row.field}`) {
      case "embedding.model":
        return config.app.embeddingModel;
      case "embedding.queryTemplate":
        return config.embeddings.queryTemplate;
      case "embedding.documentTemplate":
        return config.embeddings.documentTemplate;
      case "decision.baseUrl":
        return config.decision.baseUrl;
      case "decision.apiKey":
        return config.decision.apiKey;
      case "decision.poolSize":
        return String(config.decision.poolSize);
      case "answer.model":
        return config.librarian.model;
      case "answer.baseUrl":
        return config.librarian.baseUrl;
      case "answer.apiKey":
        return config.librarian.apiKey;
      case "answer.requestOptions":
        return config.librarian.requestOptions;
      default:
        // The embedding address and key are read from the environment only.
        return (deps.env[row.variable] ?? "").trim();
    }
  }

  /** A field's default when nothing else supplies it. */
  private defaultValue(row: ConnectionField): string {
    switch (`${row.kind}.${row.field}`) {
      case "embedding.model":
        return DEFAULT_CONFIG.app.embeddingModel;
      case "embedding.queryTemplate":
        return DEFAULT_CONFIG.embeddings.queryTemplate;
      case "embedding.documentTemplate":
        return DEFAULT_CONFIG.embeddings.documentTemplate;
      case "decision.baseUrl":
        return DECISION_DEFAULT_CONFIG.baseUrl;
      case "decision.apiKey":
        return DECISION_DEFAULT_CONFIG.apiKey;
      case "decision.poolSize":
        return String(DECISION_DEFAULT_CONFIG.poolSize);
      case "answer.model":
        return LIBRARIAN_DEFAULT_CONFIG.model;
      case "answer.baseUrl":
        return LIBRARIAN_DEFAULT_CONFIG.baseUrl;
      case "answer.apiKey":
        return LIBRARIAN_DEFAULT_CONFIG.apiKey;
      case "answer.requestOptions":
        return LIBRARIAN_DEFAULT_CONFIG.requestOptions;
      default:
        return "";
    }
  }

  private savedConnections(): SavedConnections {
    this.saved ??= this.deps.file.load();
    return this.saved;
  }

  /** Reads the store's embedding model; keeps the last known value on failure. */
  private async loadEmbeddingInUse(): Promise<EmbeddingConfigInfo | null | undefined> {
    if (this.deps.embeddingInfo === undefined) {
      return undefined;
    }
    try {
      this.embeddingInUse = await this.deps.embeddingInfo();
    } catch (error) {
      logger.debug(`Embedding model of the store unavailable: ${String(error)}`);
    }
    return this.embeddingInUse;
  }

  private assertUnlocked(): void {
    if (this.deps.lockReason !== undefined) {
      throw new ConnectionsLockedError(this.deps.lockReason);
    }
  }
}

/** Why a well-formed-looking value is not, or undefined when it is fine. */
function malformed(
  kind: ConnectionKind,
  field: string,
  value: string,
): string | undefined {
  if (field === "baseUrl") {
    let url: URL;
    try {
      url = new URL(value);
    } catch {
      return "must be an http: or https: address";
    }
    return url.protocol === "http:" || url.protocol === "https:"
      ? undefined
      : "must be an http: or https: address";
  }
  if (kind === "decision" && field === "poolSize") {
    const parsed = decisionConfigSchema.safeParse({ poolSize: value });
    return /^\d+$/.test(value) && parsed.success
      ? undefined
      : "must be a whole number within the range of decision.poolSize";
  }
  if (kind === "answer" && field === "model") {
    const colon = value.indexOf(":");
    return providerOf(value) !== undefined && value.slice(colon + 1).trim() !== ""
      ? undefined
      : "must have the form provider:model";
  }
  if (kind === "answer" && field === "requestOptions") {
    try {
      const parsed: unknown = JSON.parse(value);
      return typeof parsed === "object" && parsed !== null && !Array.isArray(parsed)
        ? undefined
        : "must be a JSON object";
    } catch {
      return "must be a JSON object";
    }
  }
  if (kind === "embedding" && field === "model") {
    const { provider } = splitModelSpec(value);
    return provider === "openai"
      ? undefined
      : `uses the ${provider} provider, which is configured through the environment`;
  }
  if (
    kind === "embedding" &&
    (field === "queryTemplate" || field === "documentTemplate")
  ) {
    return isValidEmbeddingTemplate(value) ? undefined : "must contain {text}";
  }
  return undefined;
}

/**
 * The embedding fields to keep for a failed start when new ones are saved: the
 * current section's fields when they are confirmed (or have no start record),
 * else the previous ones it already keeps.
 */
function previousEmbedding(current: SavedEmbedding | undefined): SavedFields | undefined {
  if (current === undefined) {
    return undefined;
  }
  if (current.start && !current.start.confirmed) {
    return current.previous;
  }
  const fields = stringFields(current);
  return Object.keys(fields).length > 0 ? fields : undefined;
}

/** The row of a known field. */
function rowOf(kind: ConnectionKind, field: string): ConnectionField {
  const row = fieldsOf(kind).find((candidate) => candidate.field === field);
  if (row === undefined) {
    throw new ConnectionValidationError(
      field,
      `is not a setting of the ${kind} connection`,
    );
  }
  return row;
}

/** The effective values of resolved fields, by field. */
function valuesOf(fields: ResolvedFields): FieldValues {
  const values: FieldValues = {};
  for (const [name, field] of fields) {
    values[name] = field.value;
  }
  return values;
}

/** The string values of a saved section, without the embedding start record. */
function stringFields(section: SavedConnections[ConnectionKind]): SavedFields {
  const fields: SavedFields = {};
  for (const [name, value] of Object.entries(section ?? {})) {
    if (typeof value === "string") {
      fields[name] = value;
    }
  }
  return fields;
}

/** Builds a stage; on an unexpected error keeps `fallback` and logs a warning. */
function buildSafely<T>(kind: string, build: () => T, fallback: T): T {
  try {
    return build();
  } catch (error) {
    const message = error instanceof Error ? error.message : "unknown error";
    logger.warn(`⚠️  The ${kind} stage could not be built: ${message}`);
    return fallback;
  }
}
