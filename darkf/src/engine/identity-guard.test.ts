import { expect, test } from "bun:test";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

// docs/specs/_built/runner-failure-identity/spec.md, REQ-6: a class that the package
// exports is not the same class in a second module copy, so the engine must
// not test it with `instanceof`. Classes private to one engine module are fine.
const engineDir = import.meta.dir;
const coreDir = join(engineDir, "..", "core");

// Exported classes that the engine throws and catches itself, never across a
// workflow or runner boundary, so they always share the engine's copy.
const sameCopyOnly: Record<string, string> = {
  DuplicateStateIdError: "thrown by buildRegistry, which run.ts imports itself",
};

function sourceFiles(dir: string): string[] {
  return readdirSync(dir)
    .filter((n) => n.endsWith(".ts") && !n.endsWith(".test.ts"))
    .map((n) => join(dir, n));
}

function exportedClasses(): string[] {
  const names = new Set<string>();
  for (const file of sourceFiles(coreDir)) {
    for (const m of readFileSync(file, "utf8").matchAll(/^export class (\w+)/gm)) names.add(m[1]!);
  }
  return [...names];
}

test("the engine never tests an exported core class with instanceof", () => {
  const classes = exportedClasses().filter((c) => !(c in sameCopyOnly));
  expect(classes).toContain("AgentFailure"); // the scan finds the class it exists for
  const offenders: string[] = [];
  for (const file of sourceFiles(engineDir)) {
    readFileSync(file, "utf8")
      .split("\n")
      .forEach((line, i) => {
        for (const cls of classes) {
          if (new RegExp(`instanceof\\s+${cls}\\b`).test(line)) {
            offenders.push(`${file.slice(engineDir.length + 1)}:${i + 1} ${cls}`);
          }
        }
      });
  }
  expect(offenders).toEqual([]);
});
