// @vitest-environment jsdom
/**
 * Component tests for the Models page with a loaded view and fake actions.
 */
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import type { ConnectionsViewData } from "../api/connectionHooks";
import { ConfirmProvider } from "../components/ConfirmDialog";
import { ToastProvider } from "../components/Toast";
import { ModelsView } from "./Models";

let root: Root | undefined;
let container: HTMLDivElement;

beforeAll(() => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
});

afterEach(() => {
  act(() => root?.unmount());
  container.remove();
});

const actions = {
  test: vi.fn(async () => ({ ok: true, elapsedMs: 1, findings: [] })),
  save: vi.fn(async () => undefined),
  clear: vi.fn(async () => undefined),
};

function viewWith(overrides: Partial<ConnectionsViewData> = {}): ConnectionsViewData {
  return {
    editable: true,
    connections: (["answer", "embedding", "decision"] as const).map((kind) => ({
      kind,
      fields: [],
      appliesOn: kind === "embedding" ? "restart" : "save",
      state: "not_configured",
    })),
    ...overrides,
  };
}

function render(view: ConnectionsViewData): void {
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
  act(() =>
    root?.render(
      <ToastProvider>
        <ConfirmProvider>
          <ModelsView view={view} actions={actions} />
        </ConfirmProvider>
      </ToastProvider>,
    ),
  );
}

describe("ModelsView", () => {
  it("shows the three cards in the order embedding, decision, answer", () => {
    render(viewWith());

    expect(
      [...container.querySelectorAll("[data-kind]")].map((card) =>
        card.getAttribute("data-kind"),
      ),
    ).toEqual(["embedding", "decision", "answer"]);
    expect(container.querySelector('[data-testid="locked-banner"]')).toBeNull();
  });

  it("explains in words why the page is locked", () => {
    const reasons: Array<[NonNullable<ConnectionsViewData["lockedBecause"]>, RegExp]> = [
      ["read_only", /read-only mode/],
      ["disabled", /turned off editing/],
      ["remote_worker", /separate worker/],
    ];
    for (const [reason, text] of reasons) {
      render(viewWith({ editable: false, lockedBecause: reason }));

      expect
        .soft(
          container.querySelector('[data-testid="locked-banner"]')?.textContent,
          reason,
        )
        .toMatch(text);
      act(() => root?.unmount());
      container.remove();
    }
    container = document.createElement("div");
  });
});
