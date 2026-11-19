// @vitest-environment jsdom
/**
 * Component tests for one model connection card, rendered into jsdom with fake
 * actions.
 */
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import type {
  ConnectionFieldData,
  ConnectionViewData,
  ProbeResultData,
} from "../../api/connectionHooks";
import { ConfirmProvider } from "../../components/ConfirmDialog";
import { ToastProvider } from "../../components/Toast";
import { type ConnectionActions, ConnectionCard } from "./ConnectionCard";

let root: Root | undefined;
let container: HTMLDivElement;

beforeAll(() => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
});

afterEach(() => {
  act(() => root?.unmount());
  root = undefined;
  container.remove();
});

async function render(
  connection: ConnectionViewData,
  actions: ConnectionActions = fakeActions(),
  editable = true,
): Promise<void> {
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
  await act(async () => {
    root?.render(
      <ToastProvider>
        <ConfirmProvider>
          <ConnectionCard connection={connection} editable={editable} actions={actions} />
        </ConfirmProvider>
      </ToastProvider>,
    );
  });
}

function fakeActions(overrides: Partial<ConnectionActions> = {}): ConnectionActions {
  return {
    test: vi.fn(async () => ({ ok: true, elapsedMs: 100, findings: [] })),
    save: vi.fn(async () => undefined),
    clear: vi.fn(async () => undefined),
    ...overrides,
  };
}

function fieldOf(
  name: string,
  overrides: Partial<ConnectionFieldData> = {},
): ConnectionFieldData {
  return {
    name,
    variable: `VAR_${name.toUpperCase()}`,
    isKey: name === "apiKey",
    ...(name === "apiKey" ? {} : { value: "" }),
    isSet: false,
    source: "default",
    editable: true,
    ...overrides,
  };
}

function decision(
  overrides: Partial<ConnectionViewData> = {},
  fields: ConnectionFieldData[] = [
    fieldOf("baseUrl"),
    fieldOf("apiKey"),
    fieldOf("poolSize"),
  ],
): ConnectionViewData {
  return {
    kind: "decision",
    fields,
    appliesOn: "save",
    state: "unchecked",
    ...overrides,
  };
}

function embedding(overrides: Partial<ConnectionViewData> = {}): ConnectionViewData {
  return {
    kind: "embedding",
    fields: [
      fieldOf("model", {
        value: "openai:embeddinggemma-2",
        source: "saved",
        isSet: true,
      }),
      fieldOf("baseUrl"),
      fieldOf("apiKey"),
      fieldOf("queryTemplate"),
      fieldOf("documentTemplate"),
    ],
    appliesOn: "restart",
    state: "working",
    ...overrides,
  };
}

function input(name: string): HTMLInputElement {
  const found = container.querySelector<HTMLInputElement>(`input[data-field="${name}"]`);
  if (!found) throw new Error(`no input for ${name}`);
  return found;
}

function labelOf(element: HTMLInputElement): string {
  return element.id
    ? (document.querySelector(`label[for="${element.id}"]`)?.textContent ?? "")
    : "";
}

function button(text: string): HTMLButtonElement {
  const found = [...document.querySelectorAll<HTMLButtonElement>("button")].find(
    (candidate) => candidate.textContent?.trim() === text,
  );
  if (!found) throw new Error(`no button "${text}"`);
  return found;
}

async function click(element: HTMLElement): Promise<void> {
  await act(async () => {
    element.dispatchEvent(new MouseEvent("click", { bubbles: true }));
  });
}

async function type(element: HTMLInputElement, value: string): Promise<void> {
  await act(async () => {
    const setter = Object.getOwnPropertyDescriptor(
      HTMLInputElement.prototype,
      "value",
    )?.set;
    setter?.call(element, value);
    element.dispatchEvent(new Event("input", { bubbles: true }));
  });
}

describe("ConnectionCard", () => {
  it("shows a setting from the environment read-only with its label", async () => {
    await render(
      decision({}, [
        fieldOf("baseUrl", {
          value: "http://env:8741",
          source: "environment",
          isSet: true,
          editable: false,
        }),
        fieldOf("apiKey"),
        fieldOf("poolSize"),
      ]),
    );

    const address = input("baseUrl");
    expect(address.readOnly).toBe(true);
    expect(address.value).toBe("http://env:8741");
    expect(labelOf(address)).toContain("Set by the server's environment");
  });

  it("never pre-fills a key and says whether one is saved", async () => {
    await render(
      decision({}, [
        fieldOf("baseUrl", { value: "http://d:8741", source: "saved", isSet: true }),
        fieldOf("apiKey", { isSet: true, source: "saved" }),
        fieldOf("poolSize"),
      ]),
    );

    const key = input("apiKey");
    expect(key.value).toBe("");
    expect(key.type).toBe("password");
    expect(labelOf(key)).toContain("A key is saved");
  });

  it("shows a pill for each state", async () => {
    const labels: Record<ConnectionViewData["state"], string> = {
      not_configured: "Not set up",
      working: "Working",
      failing: "Not working",
      unchecked: "Not checked yet",
      restart_required: "Waiting for a restart",
      rejected_at_start: "Rejected at start",
    };
    for (const [state, label] of Object.entries(labels)) {
      await render(decision({ state: state as ConnectionViewData["state"] }));

      expect.soft(container.querySelector(".pill")?.textContent, state).toBe(label);
      act(() => root?.unmount());
      root = undefined;
      container.remove();
    }
    container = document.createElement("div");
  });

  it("shows the last error and when the connection was last checked", async () => {
    await render(
      decision({
        state: "failing",
        lastError: "could not reach the decision model",
        lastCheckedAt: "2026-11-18T10:00:00.000Z",
      }),
    );

    expect(container.textContent).toContain("could not reach the decision model");
    expect(container.textContent).toContain("Last checked");
  });

  it("says on the embedding card that changes apply after a restart, and when one is due", async () => {
    await render(embedding({ state: "restart_required" }));

    expect(
      container.querySelector('[data-testid="restart-notice"]')?.textContent,
    ).toMatch(/after the server restarts/);
    expect(container.querySelector('[role="status"]')?.textContent).toContain(
      "Restart the server",
    );
  });

  it("asks before changing the embedding model and resends the save when confirmed", async () => {
    const conflict = Object.assign(new Error("needs confirmation"), {
      data: {
        code: "CONFLICT",
        reindex: {
          storedModel: "openai:embeddinggemma-2",
          newModel: "openai:nomic-embed-text",
        },
      },
    });
    const save = vi
      .fn<ConnectionActions["save"]>()
      .mockRejectedValueOnce(conflict)
      .mockResolvedValueOnce(undefined);
    await render(embedding(), fakeActions({ save }));

    await type(input("model"), "openai:nomic-embed-text");
    await click(button("Save"));
    const dialog = document.querySelector('[role="dialog"]')?.textContent ?? "";
    await click(button("Change model"));

    expect(dialog).toContain("openai:embeddinggemma-2");
    expect(dialog).toContain("openai:nomic-embed-text");
    expect(dialog).toMatch(/indexed again/);
    expect(save.mock.calls).toEqual([
      ["embedding", { model: "openai:nomic-embed-text" }, false],
      ["embedding", { model: "openai:nomic-embed-text" }, true],
    ]);
  });

  it("shows the failed test when the server refuses an embedding save", async () => {
    const failed: ProbeResultData = {
      ok: false,
      elapsedMs: 10,
      findings: [
        { level: "error", code: "unreachable", message: "Could not reach the server." },
      ],
    };
    const save = vi.fn<ConnectionActions["save"]>().mockRejectedValueOnce(
      Object.assign(new Error("test failed"), {
        data: { code: "PRECONDITION_FAILED", probeResult: failed },
      }),
    );
    await render(embedding(), fakeActions({ save }));

    await type(input("baseUrl"), "http://nowhere:1/v1");
    await click(button("Save"));

    expect(container.querySelector('[data-testid="test-result"]')?.textContent).toContain(
      "Could not reach the server.",
    );
  });

  it("fills the suggested templates with one click", async () => {
    const test = vi.fn<ConnectionActions["test"]>(async () => ({
      ok: true,
      elapsedMs: 50,
      findings: [
        {
          level: "info",
          code: "template_suggestion",
          message: "This model family is trained with input templates.",
          values: {
            queryTemplate: "task: search result | query: {text}",
            documentTemplate: "title: none | text: {text}",
          },
        },
      ],
    }));
    await render(embedding(), fakeActions({ test }));

    await click(button("Test"));
    await click(button("Use these"));

    expect(input("queryTemplate").value).toBe("task: search result | query: {text}");
    expect(input("documentTemplate").value).toBe("title: none | text: {text}");
  });

  it("shows the address only for a local or compatible answer model", async () => {
    await render({
      kind: "answer",
      fields: [
        fieldOf("model", {
          value: "anthropic:claude-haiku-5-5",
          source: "saved",
          isSet: true,
        }),
        fieldOf("baseUrl"),
        fieldOf("apiKey"),
        fieldOf("requestOptions"),
      ],
      appliesOn: "save",
      state: "unchecked",
    });

    const anthropicAddress = container.querySelector('input[data-field="baseUrl"]');
    await click(button("Local or other OpenAI-compatible server"));

    expect(anthropicAddress).toBeNull();
    expect(input("baseUrl")).toBeTruthy();
    expect(input("model").value).toBe("claude-haiku-5-5");
  });
});
