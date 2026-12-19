import { describe, expect, test } from "bun:test";
import { join } from "node:path";
import {
  artifactsDirPath,
  dispatchDirsFor,
  handoffDirPath,
  handoffFilePath,
  journalFilePath,
  pidFilePath,
  processDirPath,
  processLogPath,
  registryDirPath,
  registryEntryPath,
  runDirPath,
  visitArtifactsDirPath,
  workspaceDirPath,
} from "./run-paths.ts";

// The one source of every run and dispatch path (D-19): the REQ-5 layout,
// assembled once, here. The engine fills `DispatchInfo.dirs` from it and the
// kit path functions read the same source — no code makes a run path by hand.
//
// docs/specs/_built/journal/design.md, "Run paths (core)" and "Storage".

const ROOT = "/root";
const RUN_ID = "r-1";

describe("the .darkf/ root", () => {
  test("holds only the registry and the run folder (REQ-5)", () => {
    // The two child paths hang directly under `.darkf/` and nothing else is
    // exported below it — the closed layout of REQ-5.
    expect(registryDirPath(ROOT)).toBe(join(ROOT, ".darkf", "registry"));
    expect(runDirPath(ROOT, RUN_ID)).toBe(join(ROOT, ".darkf", "run", RUN_ID));
  });

  test("the registry entry sits at registry/<runId>.json (REQ-5)", () => {
    expect(registryEntryPath(ROOT, RUN_ID)).toBe(join(ROOT, ".darkf", "registry", "r-1.json"));
    expect(registryEntryPath(ROOT, RUN_ID)).toBe(join(registryDirPath(ROOT), `${RUN_ID}.json`));
  });
});

describe("the run directory tree", () => {
  test("holds exactly process/, record/ and workspace/ (REQ-5)", () => {
    const runDir = runDirPath(ROOT, RUN_ID);
    expect(processDirPath(ROOT, RUN_ID)).toBe(join(runDir, "process"));
    expect(handoffDirPath(ROOT, RUN_ID)).toBe(join(runDir, "record", "handoff"));
    expect(artifactsDirPath(ROOT, RUN_ID)).toBe(join(runDir, "record", "artifacts"));
    expect(workspaceDirPath(ROOT, RUN_ID)).toBe(join(runDir, "workspace"));
  });

  test("the process files sit under process/ (D-6)", () => {
    expect(pidFilePath(ROOT, RUN_ID)).toBe(join(processDirPath(ROOT, RUN_ID), "pid"));
    expect(processLogPath(ROOT, RUN_ID)).toBe(join(processDirPath(ROOT, RUN_ID), "log"));
  });

  test("the journal sits at record/journal.jsonl (REQ-2, REQ-5)", () => {
    expect(journalFilePath(ROOT, RUN_ID)).toBe(
      join(runDirPath(ROOT, RUN_ID), "record", "journal.jsonl"),
    );
  });

  test("the record folders hang under record/, not under the run dir root", () => {
    // The visit folders live inside record/ — no loose folder beside the
    // journal, no visit folder of its own (REQ-5).
    for (const dir of [handoffDirPath(ROOT, RUN_ID), artifactsDirPath(ROOT, RUN_ID)]) {
      expect(dir.startsWith(`${join(runDirPath(ROOT, RUN_ID), "record")}/`)).toBe(true);
    }
  });
});

describe("dispatch file names", () => {
  test("the handoff file carries the step at 5 digits, zero-padded, the node and the attempt (REQ-15, D-22)", () => {
    expect(handoffFilePath(ROOT, RUN_ID, 1, "Plan", 2)).toBe(
      join(handoffDirPath(ROOT, RUN_ID), "00001-Plan.2.json"),
    );
    expect(handoffFilePath(ROOT, RUN_ID, 42, "Review", 1)).toBe(
      join(handoffDirPath(ROOT, RUN_ID), "00042-Review.1.json"),
    );
  });

  test("the step does not truncate past five digits", () => {
    expect(handoffFilePath(ROOT, RUN_ID, 123456, "Plan", 1)).toBe(
      join(handoffDirPath(ROOT, RUN_ID), "123456-Plan.1.json"),
    );
  });

  test("the visit's check-in folder carries the same step, node and attempt (REQ-7, D-8)", () => {
    expect(visitArtifactsDirPath(ROOT, RUN_ID, 1, "Plan", 2)).toBe(
      join(artifactsDirPath(ROOT, RUN_ID), "00001-Plan.2"),
    );
    expect(visitArtifactsDirPath(ROOT, RUN_ID, 7, "Implement", 3)).toBe(
      join(artifactsDirPath(ROOT, RUN_ID), "00007-Implement.3"),
    );
  });

  test("the dispatch names sort by step within their folder", () => {
    const steps = [2, 11, 100, 3].map((step) =>
      handoffFilePath(ROOT, RUN_ID, step, "N", 1).split("/").at(-1),
    );
    expect([...steps].sort()).toEqual([
      "00002-N.1.json",
      "00003-N.1.json",
      "00011-N.1.json",
      "00100-N.1.json",
    ]);
  });
});

describe("dispatchDirsFor", () => {
  test("fills DispatchInfo.dirs with the three dispatch folders (D-19)", () => {
    const dirs = dispatchDirsFor(ROOT, RUN_ID);
    expect(dirs.handoff).toBe(handoffDirPath(ROOT, RUN_ID));
    expect(dirs.artifacts).toBe(artifactsDirPath(ROOT, RUN_ID));
    expect(dirs.workspace).toBe(workspaceDirPath(ROOT, RUN_ID));
    expect(Object.keys(dirs).sort()).toEqual(["artifacts", "handoff", "workspace"]);
  });

  test("the folders are absolute run paths under the given root, not per-visit", () => {
    const dirs = dispatchDirsFor(ROOT, RUN_ID);
    for (const dir of [dirs.handoff, dirs.artifacts, dirs.workspace]) {
      expect(dir.startsWith(`${ROOT}/`)).toBe(true);
    }
    // A visit's identity sits in the file names, never in the folders —
    // the same dirs serve every step and attempt of the run.
    expect(dirs).toEqual(dispatchDirsFor(ROOT, RUN_ID));
  });
});
