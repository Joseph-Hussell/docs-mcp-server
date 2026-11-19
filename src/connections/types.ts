/**
 * Types and errors of the model connections: the three kinds, how a connection
 * and its fields are shown, the results of a connection test, what the startup
 * step applied, and the errors that saving and clearing raise.
 */

/** The three model connections. */
export type ConnectionKind = "embedding" | "decision" | "answer";

/** Where a field's current value comes from. */
export type FieldSource = "environment" | "saved" | "default";

/** When a saved change to a connection takes effect. */
export type AppliesOn = "save" | "restart";

/** The state a connection reports. */
export type ConnectionState =
  | "not_configured"
  | "working"
  | "failing"
  | "unchecked"
  | "restart_required"
  | "rejected_at_start";

/** Why saving, clearing and draft tests are refused. */
export type LockReason = "read_only" | "disabled" | "remote_worker";

/** One field of a connection as the page shows it. */
export interface ConnectionFieldView {
  name: string;
  /** The environment variable behind the field, shown as a hint. */
  variable: string;
  isKey: boolean;
  /** The current value; never present when `isKey`. */
  value?: string;
  isSet: boolean;
  source: FieldSource;
  editable: boolean;
}

/** One connection as the page shows it. */
export interface ConnectionView {
  kind: ConnectionKind;
  fields: ConnectionFieldView[];
  appliesOn: AppliesOn;
  state: ConnectionState;
  /** ISO time of the last check. */
  lastCheckedAt?: string;
  lastError?: string;
}

/** Every connection, and whether the page may change them. */
export interface ConnectionsView {
  editable: boolean;
  lockedBecause?: LockReason;
  connections: ConnectionView[];
}

/** One observation of a connection test. */
export interface ProbeFinding {
  level: "info" | "warning" | "error";
  /** Short stable snake_case identifier, e.g. `chunk_too_large`. */
  code: string;
  /** Plain-language message; never contains a key or a raw response body. */
  message: string;
  /**
   * Suggested values the page can fill in with one click, by field name, such
   * as the input templates of a model family. Never holds a key.
   */
  values?: Record<string, string>;
}

/** The outcome of a connection test. */
export interface ProbeResult {
  ok: boolean;
  elapsedMs: number;
  findings: ProbeFinding[];
}

/** What the startup step did with the saved connections. */
export interface AppliedConnections {
  /** Variables of the field table that were defined before the step ran. */
  fromEnvironment: Set<string>;
  /** Variables of the field table that the step set from saved values. */
  applied: Set<string>;
  /** Why the saved embedding settings were not used, when they were rejected. */
  embeddingRejected?: string;
}

/** How a start with newly saved embedding settings went. */
export interface SavedEmbeddingStart {
  /** Whether a store has opened with these settings. */
  confirmed: boolean;
  /** Starts that tried to open a store with these settings and did not confirm them. */
  attempts: number;
  /** The model whose change was accepted at save, as `provider:model`. */
  acceptedModel?: string;
  /** Set when a start failed with these settings; they are not used again. */
  rejected?: { at: string; reason: string };
}

/** Saved values of a connection, by field name. */
export type SavedFields = Record<string, string>;

/**
 * Saved embedding values, by field name, the state of their first start, and
 * the last confirmed values that a rejected start falls back to.
 */
export interface SavedEmbedding {
  start?: SavedEmbeddingStart;
  /**
   * The fields of the last confirmed embedding settings, kept while newer ones
   * are unconfirmed; removed once a store opens with the newer ones.
   */
  previous?: SavedFields;
  [field: string]: string | SavedEmbeddingStart | SavedFields | undefined;
}

/** The contents of `connections.json`. */
export interface SavedConnections {
  version: 1;
  embedding?: SavedEmbedding;
  decision?: SavedFields;
  answer?: SavedFields;
}

/** Saving, clearing or a draft test was refused because the page is locked. */
export class ConnectionsLockedError extends Error {
  /** Why the page is locked. */
  readonly reason: LockReason;

  /**
   * @param reason Why the page is locked.
   */
  constructor(reason: LockReason) {
    super(`Model connections cannot be changed: ${lockMessage(reason)}`);
    this.name = "ConnectionsLockedError";
    this.reason = reason;
  }
}

/** A submitted value cannot be saved. */
export class ConnectionValidationError extends Error {
  /** The field the problem is about. */
  readonly field: string;

  /**
   * @param field The field the problem is about.
   * @param message What is wrong; never contains the value of a key.
   */
  constructor(field: string, message: string) {
    super(`${field}: ${message}`);
    this.name = "ConnectionValidationError";
    this.field = field;
  }
}

/** An embedding save was refused because the test with the submitted values failed. */
export class ConnectionTestFailedError extends Error {
  /** The failed test. */
  readonly result: ProbeResult;

  /**
   * @param result The failed test.
   */
  constructor(result: ProbeResult) {
    const firstError = result.findings.find((finding) => finding.level === "error");
    super(
      `The embedding connection test failed${firstError ? `: ${firstError.message}` : ""}`,
    );
    this.name = "ConnectionTestFailedError";
    this.result = result;
  }
}

/** An embedding save names another model than the index was built with, unconfirmed. */
export class ReindexConfirmationRequiredError extends Error {
  /** The model the index was built with, as `provider:model`. */
  readonly storedModel: string;
  /** The submitted model, as `provider:model`. */
  readonly newModel: string;

  /**
   * @param storedModel The model the index was built with.
   * @param newModel The submitted model.
   */
  constructor(storedModel: string, newModel: string) {
    super(
      `Changing the embedding model from ${storedModel} to ${newModel} makes the existing vectors unusable: every library must be re-indexed. Confirm the change to save it.`,
    );
    this.name = "ReindexConfirmationRequiredError";
    this.storedModel = storedModel;
    this.newModel = newModel;
  }
}

function lockMessage(reason: LockReason): string {
  switch (reason) {
    case "read_only":
      return "the server runs in read-only mode";
    case "disabled":
      return "connections.editable is false";
    case "remote_worker":
      return "this process delegates its work to a separate worker";
  }
}
