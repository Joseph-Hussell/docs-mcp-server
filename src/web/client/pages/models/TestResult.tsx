/**
 * The result of a connection test: whether it passed, how long it took, and
 * its findings grouped by severity. A finding that suggests values offers a
 * button that fills them into the form.
 */
import type { ProbeFindingData, ProbeResultData } from "../../api/connectionHooks";
import { Button } from "../../components/Button";
import { Icon } from "../../components/Icon";
import { Pill } from "../../components/Pill";

const GROUPS: ReadonlyArray<{
  level: ProbeFindingData["level"];
  title: string;
  noteClass: string;
}> = [
  { level: "error", title: "Problems", noteClass: "note note--err" },
  { level: "warning", title: "Warnings", noteClass: "note note--warn" },
  { level: "info", title: "Information", noteClass: "note" },
];

export interface TestResultProps {
  result: ProbeResultData;
  /** Fills suggested values into the form; without it, no "Use these" button. */
  onUseValues?: (values: Record<string, string>) => void;
}

/**
 * @example <TestResult result={result} onUseValues={(values) => fill(values)} />
 */
export function TestResult({ result, onUseValues }: TestResultProps) {
  const seconds = (result.elapsedMs / 1000).toFixed(1);
  return (
    <div className="models-test" data-testid="test-result">
      <div className="models-test__head">
        <Pill variant={result.ok ? "ok" : "err"}>
          {result.ok ? "Test passed" : "Test failed"}
        </Pill>
        <span className="muted">Took {seconds} s</span>
      </div>
      {GROUPS.map((group) => {
        const findings = result.findings.filter(
          (finding) => finding.level === group.level,
        );
        if (findings.length === 0) {
          return null;
        }
        return (
          <section
            key={group.level}
            data-level={group.level}
            className="models-test__group"
          >
            <h4>{group.title}</h4>
            {findings.map((finding) => (
              <div key={`${finding.code}-${finding.message}`} className={group.noteClass}>
                <Icon
                  name={
                    group.level === "error"
                      ? "i-x"
                      : group.level === "warning"
                        ? "i-bolt"
                        : "i-check"
                  }
                  size="sm"
                />
                <span>
                  {finding.message}
                  {finding.values && onUseValues ? (
                    <>
                      {" "}
                      <Button
                        variant="ghost"
                        size="sm"
                        onClick={() => {
                          if (finding.values) onUseValues(finding.values);
                        }}
                      >
                        Use these
                      </Button>
                    </>
                  ) : null}
                </span>
              </div>
            ))}
          </section>
        );
      })}
    </div>
  );
}
