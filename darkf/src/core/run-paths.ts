// The one source of every run and dispatch path (D-19). The layout of
// `.darkf/` and of a run directory is fixed here, once, as REQ-5 stores it:
// `.darkf/` holds only `registry/<runId>.json` and `run/<runId>/`, and each
// run directory holds only `process/` (`pid`, `log`), `record/`
// (`journal.jsonl`, `handoff/`, `artifacts/`) and `workspace/`, with no visit
// folder — the visit sits in the file names, which carry the step and the
// attempt (D-8). The engine fills `DispatchInfo.dirs` from here, and the kit
// path functions and the prompt contract read the same source — no code makes
// a run path by hand.
//
// docs/specs/_built/journal/design.md, "Run paths (core)" and "Storage".
//
// Pure path assembly, like the rest of core: no filesystem access. Each
// writer creates the file it writes; the engine lays the run's own folders
// out at start.

import { join } from "node:path";
import type { DispatchDirs } from "./types.ts";

/**
 * `.darkf/` — darkf's own run-storage directory under a storage root
 * (usually the main repository root, next to its `.git` directory; REQ-5).
 */
function darkfDir(rootDir: string): string {
  return join(rootDir, ".darkf");
}

/** The run registry: `.darkf/registry/` — one entry per run (REQ-5). */
export function registryDirPath(rootDir: string): string {
  return join(darkfDir(rootDir), "registry");
}

/** One registry entry: `.darkf/registry/<runId>.json` (REQ-5). */
export function registryEntryPath(rootDir: string, runId: string): string {
  return join(registryDirPath(rootDir), `${runId}.json`);
}

/** A run's own folder: `.darkf/run/<runId>/` (REQ-5). Every other run path hangs under it. */
export function runDirPath(rootDir: string, runId: string): string {
  return join(darkfDir(rootDir), "run", runId);
}

/** The process folder: `<runDir>/process/` — the pid file and the process log (D-6, REQ-5). */
export function processDirPath(rootDir: string, runId: string): string {
  return join(runDirPath(rootDir, runId), "process");
}

/** The ready flag: `<runDir>/process/pid` — written in one atomic step after the workflow module loads (D-6). */
export function pidFilePath(rootDir: string, runId: string): string {
  return join(runDirPath(rootDir, runId), "process", "pid");
}

/** The process log: `<runDir>/process/log` — a copy of stdout and stderr, tagged, in the foreground and detached (D-6). */
export function processLogPath(rootDir: string, runId: string): string {
  return join(runDirPath(rootDir, runId), "process", "log");
}

/** The journal: `<runDir>/record/journal.jsonl` — the append-only timeline index (REQ-2, REQ-5). */
export function journalFilePath(rootDir: string, runId: string): string {
  return join(runDirPath(rootDir, runId), "record", "journal.jsonl");
}

/** The handoff folder: `<runDir>/record/handoff/` — one file per visit (REQ-15, D-22). */
export function handoffDirPath(rootDir: string, runId: string): string {
  return join(runDirPath(rootDir, runId), "record", "handoff");
}

/**
 * The check-in folder: `<runDir>/record/artifacts/` — only the check-in
 * helper writes here (REQ-7).
 */
export function artifactsDirPath(rootDir: string, runId: string): string {
  return join(runDirPath(rootDir, runId), "record", "artifacts");
}

/** The workspace: `<runDir>/workspace/` — the working files of the workflow. The engine never reads it (D-18). */
export function workspaceDirPath(rootDir: string, runId: string): string {
  return join(runDirPath(rootDir, runId), "workspace");
}

/** The step in a dispatch file name: 5 digits, zero-padded, so the names sort (D-22). */
function paddedStep(step: number): string {
  return String(step).padStart(5, "0");
}

/**
 * One visit's handoff file:
 * `record/handoff/<step, 5 digits>-<nodeId>.<attempt>.json` (REQ-15, D-22).
 * The attempt is part of every file name for a node (D-8).
 */
export function handoffFilePath(
  rootDir: string,
  runId: string,
  step: number,
  nodeId: string,
  attempt: number,
): string {
  return join(handoffDirPath(rootDir, runId), `${paddedStep(step)}-${nodeId}.${attempt}.json`);
}

/**
 * One visit's check-in folder, the copy target of the check-in helper:
 * `record/artifacts/<step, 5 digits>-<nodeId>.<attempt>/` (REQ-7, D-8).
 */
export function visitArtifactsDirPath(
  rootDir: string,
  runId: string,
  step: number,
  nodeId: string,
  attempt: number,
): string {
  return join(artifactsDirPath(rootDir, runId), `${paddedStep(step)}-${nodeId}.${attempt}`);
}

/**
 * The three dispatch folders of one run — the engine's fill for
 * `DispatchInfo.dirs` (D-19). A runner or script joins only its own file
 * name onto a folder here; a visit's identity sits in the file names
 * (`handoffFilePath`, `visitArtifactsDirPath`), never in these folders.
 */
export function dispatchDirsFor(rootDir: string, runId: string): DispatchDirs {
  return {
    handoff: handoffDirPath(rootDir, runId),
    artifacts: artifactsDirPath(rootDir, runId),
    workspace: workspaceDirPath(rootDir, runId),
  };
}
