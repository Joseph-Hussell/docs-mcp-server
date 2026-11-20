/**
 * One model connection on the Models page: what the model does, its state, its
 * settings, and Test, Save and "Remove saved settings". A setting from the
 * server's environment is read-only; a key is never shown, only whether one is
 * set. The answer card offers presets that pick the provider and show only the
 * settings that apply. The embedding card says that changes wait for a restart.
 */
import { type ReactNode, useEffect, useMemo, useState } from "react";
import {
  type ConnectionFieldData,
  type ConnectionKindData,
  type ConnectionViewData,
  connectionErrorDetails,
  type ProbeResultData,
} from "../../api/connectionHooks";
import { Button } from "../../components/Button";
import { Card } from "../../components/Card";
import { useConfirm } from "../../components/ConfirmDialog";
import { Icon } from "../../components/Icon";
import { Input } from "../../components/Input";
import { Pill } from "../../components/Pill";
import { SegmentedControl } from "../../components/SegmentedControl";
import type { StatusVariant } from "../../components/StatusDot";
import { useToast } from "../../components/Toast";
import { TestResult } from "./TestResult";

/** What a card asks the page to do. */
export interface ConnectionActions {
  /** Tests the connection; with `draft`, the unsaved values on top of the saved ones. */
  test: (
    kind: ConnectionKindData,
    draft?: Record<string, string>,
  ) => Promise<ProbeResultData>;
  /** Saves values; rejects with the tRPC error when the server refuses. */
  save: (
    kind: ConnectionKindData,
    values: Record<string, string>,
    confirmReindex: boolean,
  ) => Promise<void>;
  /** Removes the saved values; rejects with the tRPC error when the server refuses. */
  clear: (kind: ConnectionKindData) => Promise<void>;
}

export interface ConnectionCardProps {
  connection: ConnectionViewData;
  /** Whether the page may save, clear and test unsaved values. */
  editable: boolean;
  actions: ConnectionActions;
}

const CARD_TEXT: Record<ConnectionKindData, { title: string; purpose: string }> = {
  embedding: {
    title: "Embedding model",
    purpose:
      "Turns text into numbers, so that a search finds pages by meaning and not only by matching words.",
  },
  decision: {
    title: "Decision model",
    purpose:
      "Reads the search results, puts the most useful ones first, and says whether they answer the question.",
  },
  answer: {
    title: "Answer model",
    purpose: "Writes a short answer, with references, from the best search results.",
  },
};

interface FieldText {
  label: string;
  help?: string;
  placeholder?: string;
}

const FIELD_TEXT: Record<ConnectionKindData, Record<string, FieldText>> = {
  embedding: {
    model: {
      label: "Model",
      help: "The model name, starting with openai: for OpenAI and for any server that works like OpenAI's.",
      placeholder: "openai:embeddinggemma",
    },
    baseUrl: {
      label: "Server address",
      help: "Leave empty to use OpenAI. For a server on your computer or network, the address usually ends in /v1.",
      placeholder: "http://127.0.0.1:8080/v1",
    },
    apiKey: {
      label: "Key",
      help: "The password-like key the server asks for. A local server that needs none accepts any text.",
    },
    queryTemplate: {
      label: "Search text template",
      help: "Some models expect a short prefix before a search. {text} stands for the search. Leave empty if the model needs none.",
      placeholder: "task: search result | query: {text}",
    },
    documentTemplate: {
      label: "Page text template",
      help: "The prefix before each piece of a page. {text} stands for the piece.",
      placeholder: "title: none | text: {text}",
    },
  },
  decision: {
    baseUrl: {
      label: "Server address",
      help: "Address of the server that runs the decision model, without /v1 at the end.",
      placeholder: "http://127.0.0.1:8741",
    },
    apiKey: { label: "Key", help: "Only needed when the server asks for one." },
    poolSize: {
      label: "Results to rank",
      help: "How many search results the decision model reads for each search, from 1 to 100. Fewer is faster.",
      placeholder: "50",
    },
  },
  answer: {
    model: {
      label: "Model name",
      help: "The model as the provider or your server names it.",
      placeholder: "claude-haiku-5-5",
    },
    baseUrl: {
      label: "Server address",
      help: "Address of your server, usually ending in /v1.",
      placeholder: "http://127.0.0.1:8080/v1",
    },
    apiKey: { label: "Key", help: "The key for the provider or your server." },
    requestOptions: {
      label: "Extra request settings",
      help: 'Optional settings in JSON sent with every request. For example, {"chat_template_kwargs":{"enable_thinking":false}} turns off thinking on llama.cpp.',
    },
  },
};

const STATE_TEXT: Record<
  ConnectionViewData["state"],
  { label: string; variant: StatusVariant; description: string }
> = {
  not_configured: {
    label: "Not set up",
    variant: "idle",
    description: "This model is not connected. The server works without it.",
  },
  working: { label: "Working", variant: "ok", description: "The last check worked." },
  failing: {
    label: "Not working",
    variant: "err",
    description: "The last check failed.",
  },
  unchecked: {
    label: "Not checked yet",
    variant: "queued",
    description:
      "Set up, but not used or tested since the server started or since the last change.",
  },
  restart_required: {
    label: "Waiting for a restart",
    variant: "run",
    description: "The saved settings apply after the server restarts.",
  },
  rejected_at_start: {
    label: "Rejected at start",
    variant: "err",
    description: "The server could not start with the saved settings.",
  },
};

/** The answer card's presets. */
type Preset = "openai" | "anthropic" | "compatible";

const PRESETS: ReadonlyArray<{ value: Preset; label: string }> = [
  { value: "openai", label: "OpenAI" },
  { value: "anthropic", label: "Anthropic" },
  { value: "compatible", label: "Local or other OpenAI-compatible server" },
];

/** The fields each preset shows. */
const PRESET_FIELDS: Record<Preset, readonly string[]> = {
  openai: ["model", "apiKey"],
  anthropic: ["model", "apiKey"],
  compatible: ["model", "baseUrl", "apiKey", "requestOptions"],
};

/** The provider part of the model for each preset. */
const PRESET_PROVIDER: Record<Preset, string> = {
  openai: "openai",
  anthropic: "anthropic",
  compatible: "openai",
};

/** The form's starting values: each field's value, and empty keys. */
function initialValues(fields: ConnectionFieldData[]): Record<string, string> {
  const values: Record<string, string> = {};
  for (const field of fields) {
    values[field.name] = field.isKey ? "" : (field.value ?? "");
  }
  return values;
}

/** The preset that matches a model and address. */
function presetOf(model: string, baseUrl: string): Preset {
  const provider = model.includes(":") ? model.slice(0, model.indexOf(":")) : "";
  if (provider === "anthropic") return "anthropic";
  if (provider === "openai" && baseUrl === "") return "openai";
  return "compatible";
}

/** The model name without its provider part. */
function modelName(model: string): string {
  return model.includes(":") ? model.slice(model.indexOf(":") + 1) : model;
}

/**
 * @example <ConnectionCard connection={view.connections[0]} editable actions={actions} />
 */
export function ConnectionCard({ connection, editable, actions }: ConnectionCardProps) {
  const { kind, fields, state } = connection;
  const confirm = useConfirm();
  const toast = useToast();
  const original = useMemo(() => initialValues(fields), [fields]);
  const signature = JSON.stringify(fields);
  const [values, setValues] = useState(original);
  const [preset, setPreset] = useState<Preset>(() =>
    presetOf(original.model ?? "", original.baseUrl ?? ""),
  );
  const [result, setResult] = useState<ProbeResultData | undefined>();
  const [error, setError] = useState<string | undefined>();
  const [busy, setBusy] = useState(false);

  // A changed view (after a save or clear) restarts the form from it.
  // biome-ignore lint/correctness/useExhaustiveDependencies: the signature stands for the fields
  useEffect(() => {
    setValues(original);
    setPreset(presetOf(original.model ?? "", original.baseUrl ?? ""));
  }, [signature]);

  const fieldByName = new Map(fields.map((field) => [field.name, field]));
  const modelField = fieldByName.get("model");
  const presetsEnabled = kind === "answer" && (modelField?.editable ?? false);
  const visible =
    kind === "answer" && presetsEnabled
      ? fields.filter((field) => PRESET_FIELDS[preset].includes(field.name))
      : fields;
  const hasSaved = fields.some((field) => field.source === "saved");

  /** The values that differ from the view: edited fields and keys typed in. */
  const changes = (): Record<string, string> => {
    const changed: Record<string, string> = {};
    for (const field of fields) {
      if (!field.editable) continue;
      const value = values[field.name] ?? "";
      if (field.isKey ? value !== "" : value !== (original[field.name] ?? "")) {
        changed[field.name] = value;
      }
    }
    return changed;
  };

  const setValue = (name: string, value: string) =>
    setValues((current) => ({ ...current, [name]: value }));

  const choosePreset = (next: Preset) => {
    setPreset(next);
    setValues((current) => {
      const name = modelName(current.model ?? "");
      return {
        ...current,
        model: name === "" ? "" : `${PRESET_PROVIDER[next]}:${name}`,
        ...(next === "compatible" ? {} : { baseUrl: "" }),
      };
    });
  };

  const run = async (task: () => Promise<void>) => {
    setBusy(true);
    setError(undefined);
    try {
      await task();
    } finally {
      setBusy(false);
    }
  };

  const test = () =>
    run(async () => {
      try {
        setResult(await actions.test(kind, editable ? changes() : undefined));
      } catch (caught) {
        setResult(undefined);
        setError(connectionErrorDetails(caught).message);
      }
    });

  const save = (confirmReindex = false): Promise<void> =>
    run(async () => {
      try {
        await actions.save(kind, changes(), confirmReindex);
        setResult(undefined);
        toast.success(`${CARD_TEXT[kind].title} saved`);
      } catch (caught) {
        const details = connectionErrorDetails(caught);
        if (details.code === "CONFLICT" && details.reindex && !confirmReindex) {
          const ok = await confirm({
            title: "Change the embedding model",
            description: (
              <>
                Your libraries were indexed with <b>{details.reindex.storedModel}</b>.
                Switching to <b>{details.reindex.newModel}</b> makes their search data
                unusable: every library must be indexed again after the server restarts.
              </>
            ),
            confirmLabel: "Change model",
          });
          if (ok) {
            setBusy(false);
            await save(true);
          }
          return;
        }
        if (details.probeResult) {
          setResult(details.probeResult);
          setError("The settings were not saved because the test with them failed.");
          return;
        }
        setError(details.message);
      }
    });

  const clear = () =>
    run(async () => {
      const ok = await confirm({
        title: "Remove saved settings",
        description: `This removes the ${CARD_TEXT[kind].title.toLowerCase()} settings saved on this page. Settings from the server's environment stay.`,
      });
      if (!ok) return;
      try {
        await actions.clear(kind);
        setResult(undefined);
        toast.success("Saved settings removed");
      } catch (caught) {
        setError(connectionErrorDetails(caught).message);
      }
    });

  const stateText = STATE_TEXT[state];
  return (
    <Card className="panel models-card" data-kind={kind}>
      <div className="models-card__head">
        <div>
          <h3>{CARD_TEXT[kind].title}</h3>
          <p className="muted">{CARD_TEXT[kind].purpose}</p>
        </div>
        <Pill variant={stateText.variant} pulse={state === "restart_required"}>
          {stateText.label}
        </Pill>
      </div>
      <p className="models-card__state" data-testid="state-text">
        {stateText.description}
        {connection.lastCheckedAt ? (
          <> Last checked {new Date(connection.lastCheckedAt).toLocaleString()}.</>
        ) : null}
      </p>
      {connection.lastError && state !== "rejected_at_start" ? (
        <div className="note note--err">
          <Icon name="i-x" size="sm" />
          <span>{connection.lastError}</span>
        </div>
      ) : null}

      {kind === "embedding" ? <EmbeddingNotices connection={connection} /> : null}

      {kind === "answer" ? (
        <div className="form-row">
          <span className="form-label">Where the model runs</span>
          {presetsEnabled ? (
            <SegmentedControl
              variant="full"
              aria-label="Where the model runs"
              options={PRESETS}
              value={preset}
              onChange={choosePreset}
            />
          ) : (
            <span className="muted">Set by the server's environment.</span>
          )}
        </div>
      ) : null}

      <div className="models-card__fields">
        {visible.map((field) => (
          <FieldInput
            key={field.name}
            kind={kind}
            field={field}
            value={values[field.name] ?? ""}
            onChange={(value) => setValue(field.name, value)}
            showNameOnly={kind === "answer" && presetsEnabled && field.name === "model"}
            provider={PRESET_PROVIDER[preset]}
          />
        ))}
      </div>

      {error ? (
        <div className="note note--err" role="alert">
          <Icon name="i-x" size="sm" />
          <span>{error}</span>
        </div>
      ) : null}

      <div className="models-card__actions">
        <Button variant="ghost" onClick={test} disabled={busy}>
          Test
        </Button>
        {editable ? (
          <Button
            onClick={() => save()}
            disabled={busy || Object.keys(changes()).length === 0}
          >
            Save
          </Button>
        ) : null}
        {editable && hasSaved ? (
          <Button variant="danger" onClick={clear} disabled={busy}>
            Remove saved settings
          </Button>
        ) : null}
      </div>

      {result ? (
        <TestResult
          result={result}
          onUseValues={
            editable
              ? (suggested) => {
                  for (const [name, value] of Object.entries(suggested)) {
                    if (fieldByName.get(name)?.editable) setValue(name, value);
                  }
                }
              : undefined
          }
        />
      ) : null}
    </Card>
  );
}

/** The embedding card's restart notice and, when it applies, the waiting or rejected notice. */
function EmbeddingNotices({ connection }: { connection: ConnectionViewData }) {
  return (
    <>
      <div className="note" data-testid="restart-notice">
        <Icon name="i-clock" size="sm" />
        <span>
          Changes to this model apply after the server restarts. A restart stops crawls
          that are running; start them again afterwards.
        </span>
      </div>
      {connection.state === "restart_required" ? (
        <div className="note note--warn" role="status">
          <Icon name="i-refresh" size="sm" />
          <span>
            <b>Restart the server</b> to use the saved settings. Until then the server
            keeps using its current embedding model.
          </span>
        </div>
      ) : null}
      {connection.state === "rejected_at_start" ? (
        <div className="note note--err" role="alert">
          <Icon name="i-x" size="sm" />
          <span>
            <b>The server could not start with the saved settings.</b>{" "}
            {connection.lastError ?? ""}
          </span>
        </div>
      ) : null}
    </>
  );
}

interface FieldInputProps {
  kind: ConnectionKindData;
  field: ConnectionFieldData;
  value: string;
  onChange: (value: string) => void;
  /** Shows the answer model's name without its provider part. */
  showNameOnly: boolean;
  provider: string;
}

/** One setting: read-only when it cannot be edited, a key never pre-filled. */
function FieldInput({
  kind,
  field,
  value,
  onChange,
  showNameOnly,
  provider,
}: FieldInputProps) {
  const text = FIELD_TEXT[kind][field.name] ?? { label: field.name };
  const fromEnvironment = field.source === "environment";
  const hint: ReactNode = (
    <>
      {fromEnvironment ? <b>Set by the server's environment. </b> : null}
      {text.help ?? null}
      <span className="models-var"> Variable: {field.variable}</span>
    </>
  );

  if (field.isKey) {
    const status = fromEnvironment
      ? "Set by the server's environment"
      : field.isSet
        ? field.source === "saved"
          ? "A key is saved"
          : "A key is set"
        : "No key";
    return (
      <Input
        label={`${text.label} (${status})`}
        type="password"
        autoComplete="off"
        value={value}
        disabled={!field.editable}
        placeholder={field.editable ? "Enter a new key to replace it" : undefined}
        onChange={(event) => onChange(event.target.value)}
        hint={hint}
        data-field={field.name}
      />
    );
  }

  if (!field.editable) {
    return (
      <Input
        label={
          fromEnvironment ? `${text.label} (Set by the server's environment)` : text.label
        }
        value={field.value ?? ""}
        readOnly
        hint={hint}
        data-field={field.name}
      />
    );
  }

  if (showNameOnly) {
    return (
      <Input
        label={text.label}
        value={modelName(value)}
        placeholder={text.placeholder}
        onChange={(event) => {
          const name = event.target.value.trim();
          onChange(name === "" ? "" : `${provider}:${name}`);
        }}
        hint={hint}
        data-field={field.name}
      />
    );
  }

  return (
    <Input
      label={text.label}
      value={value}
      placeholder={text.placeholder}
      onChange={(event) => onChange(event.target.value)}
      hint={hint}
      data-field={field.name}
    />
  );
}
