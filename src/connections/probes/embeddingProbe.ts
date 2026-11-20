/**
 * The embedding connection test, for the `openai` provider (any server that
 * speaks the OpenAI embeddings API). It embeds a short text and reports the
 * dimension and time, embeds a text of the splitter's largest chunk size,
 * compares the model with the one the index was built with, and checks the
 * input templates.
 *
 * The client is built as upstream's `EmbeddingFactory` builds it for `openai`,
 * but with the submitted address and key passed explicitly, so no `OPENAI_*`
 * variable of this process reaches the test.
 */
import { OpenAIEmbeddings } from "@langchain/openai";
import { splitModelSpec } from "../../store/embeddings/EmbeddingConfig";
import {
  applyEmbeddingTemplate,
  isValidEmbeddingTemplate,
} from "../../store/embeddings/EmbeddingTemplate";
import type { EmbeddingConfigInfo } from "../../store/types";
import {
  type EmbeddingTemplates,
  mismatchedTemplates,
  suggestTemplates,
} from "../embeddingTemplates";
import type { ProbeFinding, ProbeResult } from "../types";
import {
  createFailureCapture,
  describeHttpFailure,
  type HttpFailure,
  sampleText,
  startProbe,
  systemErrorCode,
} from "./probeSupport";

/** The OpenAI API, used when no address is given. */
const OPENAI_DEFAULT_BASE_URL = "https://api.openai.com/v1";

/** Per-request time limit when the context sets none. */
const DEFAULT_REQUEST_TIMEOUT_MS = 60_000;

/** The short text embedded first. */
const SHORT_TEXT = "How do I configure the request timeout?";

/** The embedding connection values under test, by field. */
export interface EmbeddingProbeValues {
  /** `provider:model`, e.g. `openai:embeddinggemma`. */
  model: string;
  /** Server address; empty means the OpenAI API. */
  baseUrl: string;
  apiKey: string;
  queryTemplate: string;
  documentTemplate: string;
}

/** What the embedding test compares against. */
export interface EmbeddingProbeContext {
  /** The splitter's largest chunk, in characters (`splitter.maxChunkSize`). */
  maxChunkSize: number;
  /** The model the index was built with, or null when there is none. */
  stored: EmbeddingConfigInfo | null;
  /** The templates the server uses now. */
  templatesInUse: EmbeddingTemplates;
  /** Time limit of each request; defaults to 60 s. */
  requestTimeoutMs?: number;
}

/**
 * Tests an embedding connection with the given values. Never throws for a
 * connection problem; it returns `ok: false` with findings.
 * @param values The values to test.
 * @param context What the test compares against.
 * @returns Pass or fail, the time taken, and the findings.
 */
export async function embeddingProbe(
  values: EmbeddingProbeValues,
  context: EmbeddingProbeContext,
): Promise<ProbeResult> {
  const { findings, finish } = startProbe();
  const spec = values.model.trim();
  const { provider, model } = splitModelSpec(spec);
  findings.push(...checkValues(values, spec, provider));
  if (findings.length > 0) {
    return finish();
  }

  const baseUrl = values.baseUrl.trim() || OPENAI_DEFAULT_BASE_URL;
  const capture = createFailureCapture([values.apiKey.trim()]);
  const timeout = context.requestTimeoutMs ?? DEFAULT_REQUEST_TIMEOUT_MS;
  const client = new OpenAIEmbeddings({
    stripNewLines: true,
    apiKey: values.apiKey.trim(),
    model,
    batchSize: 512,
    timeout,
    encodingFormat: "float",
    maxRetries: 0,
    configuration: {
      baseURL: baseUrl,
      adminAPIKey: null,
      organization: null,
      project: null,
      timeout,
      fetch: capture.fetch,
    },
  });

  // A short text: does the server embed at all, and with which dimension?
  let vector: number[];
  const shortStarted = performance.now();
  try {
    vector = await client.embedQuery(
      applyEmbeddingTemplate(values.queryTemplate, SHORT_TEXT),
    );
  } catch (error) {
    findings.push(requestFailure(error, capture.lastFailure(), baseUrl));
    return finish();
  }
  const shortMs = Math.round(performance.now() - shortStarted);
  if (!Array.isArray(vector) || vector.length === 0) {
    findings.push({
      level: "error",
      code: "empty_vector",
      message: "The server answered without a vector.",
    });
    return finish();
  }
  findings.push({
    level: "info",
    code: "dimension",
    message: `The model returned a vector of ${vector.length} dimensions in ${shortMs} ms.`,
  });

  // The largest chunk the splitter produces, as indexing sends it.
  capture.reset();
  const longText = applyEmbeddingTemplate(
    values.documentTemplate,
    sampleText(context.maxChunkSize),
  );
  try {
    await client.embedDocuments([longText]);
  } catch (error) {
    findings.push(longTextFailure(error, capture.lastFailure(), context.maxChunkSize));
  }

  findings.push(...compareWithIndex(provider, model, vector.length, context.stored));
  findings.push(...checkTemplates(values, spec, context.templatesInUse));
  return finish();
}

/** Findings for values that cannot be tested. */
function checkValues(
  values: EmbeddingProbeValues,
  spec: string,
  provider: string,
): ProbeFinding[] {
  const findings: ProbeFinding[] = [];
  if (spec === "") {
    findings.push({
      level: "error",
      code: "model_missing",
      message: "No model is set.",
    });
  } else if (provider !== "openai") {
    findings.push({
      level: "error",
      code: "provider_unsupported",
      message: `The ${provider} provider is configured through the environment and cannot be tested here.`,
    });
  }
  if (values.apiKey.trim() === "") {
    findings.push({
      level: "error",
      code: "key_missing",
      message:
        "The openai provider needs a key to start. A local server that checks no key accepts any value.",
    });
  }
  for (const [field, template] of [
    ["queryTemplate", values.queryTemplate],
    ["documentTemplate", values.documentTemplate],
  ] as const) {
    if (!isValidEmbeddingTemplate(template)) {
      findings.push({
        level: "error",
        code: "template_invalid",
        message: `The ${field} must be empty or contain {text}.`,
      });
    }
  }
  return findings;
}

/** The finding for a failed request of the short text. */
function requestFailure(
  error: unknown,
  failure: HttpFailure | undefined,
  baseUrl: string,
): ProbeFinding {
  if (failure) {
    if (failure.status === 401 || failure.status === 403) {
      return {
        level: "error",
        code: "key_rejected",
        message: `The server refused the key (${describeHttpFailure(failure)}).`,
      };
    }
    if (failure.status === 404) {
      return {
        level: "error",
        code: "not_found",
        message: `The server has no such model or no embeddings route at this address (${describeHttpFailure(failure)}). The address usually ends in /v1.`,
      };
    }
    return {
      level: "error",
      code: "request_failed",
      message: `The server could not embed a short text (${describeHttpFailure(failure)}).`,
    };
  }
  if (isTimeout(error)) {
    return {
      level: "error",
      code: "timeout",
      message: `The server at ${baseUrl} did not answer in time.`,
    };
  }
  const code = systemErrorCode(error);
  if (code || isConnectionError(error)) {
    return {
      level: "error",
      code: "unreachable",
      message: `Could not reach the server at ${baseUrl}${code ? ` (${code})` : ""}.`,
    };
  }
  return {
    level: "error",
    code: "unexpected_response",
    message: "The server's answer is not an embeddings response.",
  };
}

/** The finding for a rejected text of the largest chunk size; never an error. */
function longTextFailure(
  error: unknown,
  failure: HttpFailure | undefined,
  maxChunkSize: number,
): ProbeFinding {
  if (isInputSizeError(error)) {
    return {
      level: "warning",
      code: "chunk_too_large",
      message: `The server rejected a text of ${maxChunkSize} characters, the largest chunk the splitter produces. Raise the server's batch or context size (llama.cpp: --batch-size and --ubatch-size) or lower splitter.maxChunkSize.`,
    };
  }
  const detail = failure ? ` (${describeHttpFailure(failure)})` : "";
  return {
    level: "warning",
    code: "long_text_rejected",
    message: `The server did not embed a text of ${maxChunkSize} characters, the largest chunk the splitter produces${detail}.`,
  };
}

/** The re-index warning when the model or the dimension differs from the index's. */
function compareWithIndex(
  provider: string,
  model: string,
  dimension: number,
  stored: EmbeddingConfigInfo | null,
): ProbeFinding[] {
  if (!stored) {
    return [];
  }
  const modelDiffers = stored.provider !== provider || stored.model !== model;
  const dimensionDiffers = stored.dimensions !== null && stored.dimensions !== dimension;
  if (!modelDiffers && !dimensionDiffers) {
    return [];
  }
  const storedDimension =
    stored.dimensions === null ? "" : `, ${stored.dimensions} dimensions`;
  return [
    {
      level: "warning",
      code: "reindex_required",
      message: `The index was built with ${stored.provider}:${stored.model}${storedDimension}; this connection uses ${provider}:${model}, ${dimension} dimensions. Saving it requires re-indexing every library.`,
    },
  ];
}

/** The template suggestion, the mismatch and the changed-document-template warnings. */
function checkTemplates(
  values: EmbeddingProbeValues,
  spec: string,
  inUse: EmbeddingTemplates,
): ProbeFinding[] {
  const findings: ProbeFinding[] = [];
  const suggestion =
    values.queryTemplate === "" && values.documentTemplate === ""
      ? suggestTemplates(spec)
      : undefined;
  if (suggestion) {
    findings.push({
      level: "info",
      code: "template_suggestion",
      values: {
        queryTemplate: suggestion.queryTemplate,
        documentTemplate: suggestion.documentTemplate,
      },
      message: `This model family is trained with input templates. Query template: "${suggestion.queryTemplate}". Document template: "${suggestion.documentTemplate}".`,
    });
  }
  const expected = mismatchedTemplates(spec, {
    queryTemplate: values.queryTemplate,
    documentTemplate: values.documentTemplate,
  });
  if (expected) {
    findings.push({
      level: "warning",
      code: "template_mismatch",
      values: {
        queryTemplate: expected.queryTemplate,
        documentTemplate: expected.documentTemplate,
      },
      message: `These templates are not the ones this model family is trained with. Expected query template: "${expected.queryTemplate}". Expected document template: "${expected.documentTemplate}". The wrong prefixes lower search quality without any error.`,
    });
  }
  if (values.documentTemplate !== inUse.documentTemplate) {
    findings.push({
      level: "warning",
      code: "document_template_changed",
      message:
        "The document template differs from the one in use. Existing libraries keep vectors made with the old template until they are re-indexed.",
    });
  }
  return findings;
}

/**
 * The wordings `DocumentStore.isInputSizeError` recognizes, kept in step with it
 * (that method is private to upstream's store).
 */
function isInputSizeError(error: unknown): boolean {
  if (!(error instanceof Error)) return false;
  const message = error.message.toLowerCase();
  return (
    message.includes("maximum context length") ||
    message.includes("too long") ||
    message.includes("token limit") ||
    message.includes("input is too large") ||
    message.includes("too large to process") ||
    message.includes("exceeds") ||
    (message.includes("max") && message.includes("token"))
  );
}

function isTimeout(error: unknown): boolean {
  return (
    error instanceof Error &&
    (error.name === "TimeoutError" ||
      error.constructor.name === "APIConnectionTimeoutError")
  );
}

function isConnectionError(error: unknown): boolean {
  return error instanceof Error && error.constructor.name === "APIConnectionError";
}
