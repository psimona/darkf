import { describe, expect, test } from "bun:test";
import { join } from "node:path";
import * as coreIndex from "./index.ts";
import {
  artifactsDir,
  dispatchDirs,
  handoffDir,
  handoffFile,
  journalFile,
  logFile,
  pidFile,
  processDir,
  recordDir,
  registryDir,
  registryEntryFile,
  runDir,
  scratchDir,
  scriptsDir,
  taskListFile,
  visitArtifactsDir,
} from "./run-paths.ts";

// The one source of every registry and run path (path-model REQ-10): the
// five public roots (REQ-1) go in, every `.darkf` path comes out, here and
// only here. Only the public derived paths — `runDir`, `scriptsDir` and
// `dispatchDirs` — ride the public barrels (REQ-10); the private derivations
// are for darkf's own internals, which import the file directly.
//
// docs/specs/_built/path-model/design.md, "Path derivation (REQ-4, REQ-10)" and
// "Storage".

const DARKF_ROOT = "/root";
const WORKFLOW_DIR = "/workflows/dev-loop";
const RUN_ID = "r-1";
const RUN_DIR = join(DARKF_ROOT, ".darkf", "run", RUN_ID);

describe("the five public roots (REQ-1)", () => {
  test("runDir is <darkfRoot>/.darkf/run/<runId>/ (REQ-4)", () => {
    expect(runDir(DARKF_ROOT, RUN_ID)).toBe(join(DARKF_ROOT, ".darkf", "run", RUN_ID));
    // A different darkfRoot moves the whole run tree — a linked worktree
    // keeps its own runs apart from the main checkout's (REQ-3).
    expect(runDir("/main", RUN_ID)).toBe(join("/main", ".darkf", "run", RUN_ID));
  });

  test("scriptsDir is <workflowDir>/scripts/ (REQ-9)", () => {
    expect(scriptsDir(WORKFLOW_DIR)).toBe(join(WORKFLOW_DIR, "scripts"));
  });

  test("the other three roots come in as arguments, not derivations", () => {
    // `cwd`, `gitRoot` and `darkfRoot` are resolved by kit/registry.ts and
    // `workflowDir` by workflow discovery (REQ-1) — this module only derives
    // from them, so no function here takes the filesystem.
    expect(scriptsDir.length).toBe(1);
    expect(runDir.length).toBe(2);
  });
});

describe("the public-only export surface (REQ-10)", () => {
  test("core/index.ts re-exports exactly the public derived paths", () => {
    for (const name of ["runDir", "scriptsDir", "dispatchDirs"]) {
      expect(name in coreIndex).toBe(true);
    }
  });

  test("core/index.ts carries no private registry or run path", () => {
    for (const name of [
      "registryDir",
      "registryEntryFile",
      "processDir",
      "pidFile",
      "logFile",
      "recordDir",
      "journalFile",
      "handoffDir",
      "handoffFile",
      "artifactsDir",
      "visitArtifactsDir",
      "scratchDir",
      "taskListFile",
    ]) {
      expect(name in coreIndex).toBe(false);
    }
  });
});

describe("the .darkf/ root", () => {
  test("holds only the registry and the run folder", () => {
    expect(registryDir(DARKF_ROOT)).toBe(join(DARKF_ROOT, ".darkf", "registry"));
    expect(runDir(DARKF_ROOT, RUN_ID)).toBe(join(DARKF_ROOT, ".darkf", "run", RUN_ID));
  });

  test("the registry entry sits at registry/<runId>.json", () => {
    expect(registryEntryFile(DARKF_ROOT, RUN_ID)).toBe(
      join(DARKF_ROOT, ".darkf", "registry", "r-1.json"),
    );
    expect(registryEntryFile(DARKF_ROOT, RUN_ID)).toBe(
      join(registryDir(DARKF_ROOT), `${RUN_ID}.json`),
    );
  });
});

describe("the run directory tree (REQ-11)", () => {
  test("holds exactly process/, record/ and scratch/ under runDir, and no workspace/", () => {
    expect(processDir(DARKF_ROOT, RUN_ID)).toBe(join(RUN_DIR, "process"));
    expect(recordDir(DARKF_ROOT, RUN_ID)).toBe(join(RUN_DIR, "record"));
    expect(scratchDir(DARKF_ROOT, RUN_ID)).toBe(join(RUN_DIR, "scratch"));
    // D-7: the working files of a workflow go to scratch/ — the workspace/
    // folder is gone, with no alias.
    expect(scratchDir(DARKF_ROOT, RUN_ID)).not.toContain("workspace");
  });

  test("the process files sit under process/", () => {
    expect(pidFile(DARKF_ROOT, RUN_ID)).toBe(join(processDir(DARKF_ROOT, RUN_ID), "pid"));
    expect(logFile(DARKF_ROOT, RUN_ID)).toBe(join(processDir(DARKF_ROOT, RUN_ID), "log"));
  });

  test("the journal sits at record/journal.jsonl", () => {
    expect(journalFile(DARKF_ROOT, RUN_ID)).toBe(join(RUN_DIR, "record", "journal.jsonl"));
    expect(journalFile(DARKF_ROOT, RUN_ID)).toBe(
      join(recordDir(DARKF_ROOT, RUN_ID), "journal.jsonl"),
    );
  });

  test("the record folders hang under record/, not under the run dir root", () => {
    for (const dir of [handoffDir(DARKF_ROOT, RUN_ID), artifactsDir(DARKF_ROOT, RUN_ID)]) {
      expect(dir.startsWith(`${join(RUN_DIR, "record")}/`)).toBe(true);
    }
    expect(handoffDir(DARKF_ROOT, RUN_ID)).toBe(join(RUN_DIR, "record", "handoff"));
    expect(artifactsDir(DARKF_ROOT, RUN_ID)).toBe(join(RUN_DIR, "record", "artifacts"));
  });

  test("the task list sits at <runDir>/tasks.json", () => {
    expect(taskListFile(DARKF_ROOT, RUN_ID)).toBe(join(RUN_DIR, "tasks.json"));
  });

  test("no derived path names a workspace/ folder (REQ-11)", () => {
    const paths = [
      registryDir(DARKF_ROOT),
      registryEntryFile(DARKF_ROOT, RUN_ID),
      runDir(DARKF_ROOT, RUN_ID),
      processDir(DARKF_ROOT, RUN_ID),
      pidFile(DARKF_ROOT, RUN_ID),
      logFile(DARKF_ROOT, RUN_ID),
      recordDir(DARKF_ROOT, RUN_ID),
      journalFile(DARKF_ROOT, RUN_ID),
      handoffDir(DARKF_ROOT, RUN_ID),
      handoffFile(DARKF_ROOT, RUN_ID, 1, "Plan", 2),
      artifactsDir(DARKF_ROOT, RUN_ID),
      visitArtifactsDir(DARKF_ROOT, RUN_ID, 1, "Plan", 2),
      scratchDir(DARKF_ROOT, RUN_ID),
      taskListFile(DARKF_ROOT, RUN_ID),
      ...Object.values(dispatchDirs(DARKF_ROOT, RUN_ID)),
    ];
    for (const path of paths) {
      expect(path.includes("workspace")).toBe(false);
    }
  });
});

describe("dispatch file names", () => {
  test("the handoff file carries the step at 5 digits, zero-padded, the node and the attempt", () => {
    expect(handoffFile(DARKF_ROOT, RUN_ID, 1, "Plan", 2)).toBe(
      join(handoffDir(DARKF_ROOT, RUN_ID), "00001-Plan.2.json"),
    );
    expect(handoffFile(DARKF_ROOT, RUN_ID, 42, "Review", 1)).toBe(
      join(handoffDir(DARKF_ROOT, RUN_ID), "00042-Review.1.json"),
    );
  });

  test("the step does not truncate past five digits", () => {
    expect(handoffFile(DARKF_ROOT, RUN_ID, 123456, "Plan", 1)).toBe(
      join(handoffDir(DARKF_ROOT, RUN_ID), "123456-Plan.1.json"),
    );
  });

  test("the visit's check-in folder carries the same step, node and attempt", () => {
    expect(visitArtifactsDir(DARKF_ROOT, RUN_ID, 1, "Plan", 2)).toBe(
      join(artifactsDir(DARKF_ROOT, RUN_ID), "00001-Plan.2"),
    );
    expect(visitArtifactsDir(DARKF_ROOT, RUN_ID, 7, "Implement", 3)).toBe(
      join(artifactsDir(DARKF_ROOT, RUN_ID), "00007-Implement.3"),
    );
  });

  test("the dispatch names sort by step within their folder", () => {
    const steps = [2, 11, 100, 3].map((step) =>
      handoffFile(DARKF_ROOT, RUN_ID, step, "N", 1).split("/").at(-1),
    );
    expect([...steps].sort()).toEqual([
      "00002-N.1.json",
      "00003-N.1.json",
      "00011-N.1.json",
      "00100-N.1.json",
    ]);
  });
});

describe("dispatchDirs", () => {
  test("fills DispatchInfo.dirs with handoff, artifacts and scratch (REQ-7)", () => {
    const dirs = dispatchDirs(DARKF_ROOT, RUN_ID);
    expect(dirs.handoff).toBe(handoffDir(DARKF_ROOT, RUN_ID));
    expect(dirs.artifacts).toBe(artifactsDir(DARKF_ROOT, RUN_ID));
    expect(dirs.scratch).toBe(scratchDir(DARKF_ROOT, RUN_ID));
  });

  test("carries no workspace key (REQ-8)", () => {
    expect(Object.keys(dispatchDirs(DARKF_ROOT, RUN_ID)).sort()).toEqual([
      "artifacts",
      "handoff",
      "scratch",
    ]);
  });

  test("the folders are absolute run paths under the given darkfRoot, not per-visit", () => {
    const dirs = dispatchDirs(DARKF_ROOT, RUN_ID);
    for (const dir of Object.values(dirs)) {
      expect(dir.startsWith(`${DARKF_ROOT}/`)).toBe(true);
    }
    // A visit's identity sits in the file names, never in the folders —
    // the same dirs serve every step and attempt of the run.
    expect(dirs).toEqual(dispatchDirs(DARKF_ROOT, RUN_ID));
  });
});
