/**
 * The field table: every setting of the three connections, the environment
 * variable behind it, whether it is a key, and when a change applies. The
 * startup step sets each field's `variable`; a field comes from the environment
 * when one of its variables was defined before that step ran.
 */
import type { AppliesOn, ConnectionKind } from "./types";

/** A further variable that supplies a field for models of one provider. */
export interface ProviderVariable {
  /** The environment variable. */
  variable: string;
  /** The provider prefix of the connection's `model`, e.g. `anthropic`. */
  provider: string;
}

/** One row of the field table. */
export interface ConnectionField {
  kind: ConnectionKind;
  /** The field's name in `connections.json` and in the API. */
  field: string;
  /** The variable the startup step sets from a saved value. */
  variable: string;
  isKey: boolean;
  appliesOn: AppliesOn;
  /**
   * Variables that also supply the field, read by the model's own library; the
   * startup step never sets them.
   */
  providerVariables?: readonly ProviderVariable[];
  /**
   * Variables that supply the same setting and win over `variable` when defined,
   * such as the full setting name of an alias. The startup step never sets
   * them, and sets `variable` only when none of them is defined.
   */
  overridingVariables?: readonly string[];
}

/** The field table. */
export const CONNECTION_FIELDS: readonly ConnectionField[] = [
  {
    kind: "embedding",
    field: "model",
    // An alias of `app.embeddingModel`; the setting's full name wins over it.
    variable: "DOCS_MCP_EMBEDDING_MODEL",
    isKey: false,
    appliesOn: "restart",
    overridingVariables: ["DOCS_MCP_APP_EMBEDDING_MODEL"],
  },
  {
    kind: "embedding",
    field: "baseUrl",
    variable: "OPENAI_API_BASE",
    isKey: false,
    appliesOn: "restart",
  },
  {
    kind: "embedding",
    field: "apiKey",
    variable: "OPENAI_API_KEY",
    isKey: true,
    appliesOn: "restart",
  },
  {
    kind: "embedding",
    field: "queryTemplate",
    variable: "DOCS_MCP_EMBEDDINGS_QUERY_TEMPLATE",
    isKey: false,
    appliesOn: "restart",
  },
  {
    kind: "embedding",
    field: "documentTemplate",
    variable: "DOCS_MCP_EMBEDDINGS_DOCUMENT_TEMPLATE",
    isKey: false,
    appliesOn: "restart",
  },
  {
    kind: "decision",
    field: "baseUrl",
    variable: "DOCS_MCP_DECISION_BASE_URL",
    isKey: false,
    appliesOn: "save",
  },
  {
    kind: "decision",
    field: "apiKey",
    variable: "DOCS_MCP_DECISION_API_KEY",
    isKey: true,
    appliesOn: "save",
  },
  {
    kind: "decision",
    field: "poolSize",
    variable: "DOCS_MCP_DECISION_POOL_SIZE",
    isKey: false,
    appliesOn: "save",
  },
  {
    kind: "answer",
    field: "model",
    variable: "DOCS_MCP_LIBRARIAN_MODEL",
    isKey: false,
    appliesOn: "save",
  },
  {
    kind: "answer",
    field: "baseUrl",
    variable: "DOCS_MCP_LIBRARIAN_BASE_URL",
    isKey: false,
    appliesOn: "save",
  },
  {
    kind: "answer",
    field: "apiKey",
    variable: "DOCS_MCP_LIBRARIAN_API_KEY",
    isKey: true,
    appliesOn: "save",
    providerVariables: [{ variable: "ANTHROPIC_API_KEY", provider: "anthropic" }],
  },
  {
    kind: "answer",
    field: "requestOptions",
    variable: "DOCS_MCP_LIBRARIAN_REQUEST_OPTIONS",
    isKey: false,
    appliesOn: "save",
  },
];

/**
 * Lists the fields of one connection, in table order.
 * @param kind The connection.
 * @returns Its rows of the field table.
 */
export function fieldsOf(kind: ConnectionKind): ConnectionField[] {
  return CONNECTION_FIELDS.filter((row) => row.kind === kind);
}

/**
 * Lists every variable of the field table, provider and overriding variables included.
 * @returns The variable names, each once.
 */
export function allFieldVariables(): string[] {
  const names = new Set<string>();
  for (const row of CONNECTION_FIELDS) {
    names.add(row.variable);
    for (const extra of row.providerVariables ?? []) {
      names.add(extra.variable);
    }
    for (const name of row.overridingVariables ?? []) {
      names.add(name);
    }
  }
  return [...names];
}

/**
 * Lists the variables that supply a field for a given model: its own variable,
 * its overriding variables, and each provider variable whose provider matches
 * the model's prefix.
 * @param row The field.
 * @param model The connection's model as `provider:model`, if any.
 * @returns The variable names; the field's own variable first.
 */
export function variablesFor(row: ConnectionField, model: string | undefined): string[] {
  const provider = providerOf(model);
  const extras = (row.providerVariables ?? [])
    .filter((extra) => provider !== undefined && extra.provider === provider)
    .map((extra) => extra.variable);
  return [row.variable, ...(row.overridingVariables ?? []), ...extras];
}

/**
 * Reads the value that supplies a field's setting from an environment: the
 * first defined overriding variable, else the field's own variable.
 * @param row The field.
 * @param env The environment.
 * @returns The value, or undefined when none of those variables is defined.
 */
export function settingValueIn(
  row: ConnectionField,
  env: NodeJS.ProcessEnv,
): string | undefined {
  for (const name of row.overridingVariables ?? []) {
    if (env[name] !== undefined) return env[name];
  }
  return env[row.variable];
}

/**
 * Reads the provider prefix of a `provider:model` value.
 * @param model The model, e.g. `anthropic:claude-haiku-5-5`.
 * @returns The prefix in lower case, or undefined when there is none.
 */
export function providerOf(model: string | undefined): string | undefined {
  const colon = model?.indexOf(":") ?? -1;
  if (model === undefined || colon <= 0) {
    return undefined;
  }
  return model.slice(0, colon).trim().toLowerCase();
}
