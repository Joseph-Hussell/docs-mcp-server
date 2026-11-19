// @vitest-environment jsdom
/**
 * Component tests for a connection test's result.
 */
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeAll, describe, expect, it } from "vitest";
import type { ProbeResultData } from "../../api/connectionHooks";
import { TestResult } from "./TestResult";

let root: Root | undefined;
let container: HTMLDivElement;

beforeAll(() => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
});

afterEach(() => {
  act(() => root?.unmount());
  container.remove();
});

function render(result: ProbeResultData): void {
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
  act(() => root?.render(<TestResult result={result} />));
}

describe("TestResult", () => {
  it("lists the findings by severity: problems, warnings, then information", () => {
    render({
      ok: false,
      elapsedMs: 1234,
      findings: [
        { level: "info", code: "dimension", message: "768 dimensions." },
        { level: "warning", code: "chunk_too_large", message: "Too large." },
        { level: "error", code: "unreachable", message: "Could not reach the server." },
      ],
    });

    const groups = [...container.querySelectorAll("section")].map((section) => [
      section.getAttribute("data-level"),
      section.textContent,
    ]);
    expect(groups).toEqual([
      ["error", "ProblemsCould not reach the server."],
      ["warning", "WarningsToo large."],
      ["info", "Information768 dimensions."],
    ]);
  });

  it("says whether the test passed and how long it took", () => {
    render({ ok: true, elapsedMs: 1234, findings: [] });

    expect(container.textContent).toContain("Test passed");
    expect(container.textContent).toContain("Took 1.2 s");
  });
});
