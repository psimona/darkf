// The one source of every registry and run path. The layout of `.darkf/` and
// of a run directory is fixed here, once (docs/specs/_built/path-model/design.md,
// "Path derivation" and "Storage"). Everything hangs off the five public
// roots (REQ-1): `cwd` — the invocation directory, `gitRoot` — the nearest
// ancestor of `cwd` that contains `.git`, `darkfRoot` — the main repository
// root that holds `.darkf/`, derived from `gitRoot` (REQ-3), `workflowDir` —
// the folder holding `workflow.ts`, and `runDir` —
// `<darkfRoot>/.darkf/run/<runId>/` (REQ-4). `kit/registry.ts` resolves
// `cwd`, `gitRoot` and `darkfRoot` from the filesystem; workflow discovery
// resolves `workflowDir`. This module derives every other path from those
// roots and never touches the filesystem itself.
//
// Only the public derived paths — `runDir`, `scriptsDir`, `dispatchDirs`,
// `journalFile` and `taskListFile` — are re-exported through `core/index.ts`
// and `src/exports.ts` (REQ-10). The private derivations below — the
// registry, process, record and scratch paths — are exported for darkf's own
// internals, which import this file directly; the module does not export
// them for callers outside `darkf`.
//
// No file outside this module joins a `.darkf` path by hand (NFR-2): every
// registry and run path is one function here, of the public roots.
//
// The run directory holds `process/` (`pid`, `log`), `record/`
// (`journal.jsonl`, `handoff/`, `artifacts/`), `scratch/` and `tasks.json`,
// and no `workspace/` folder — the working files of a workflow go to
// `scratch/` (REQ-11, D-7). There is no visit folder: a visit's identity
// sits in the file names, which carry the step and the attempt
// (docs/specs/_built/journal/design.md, D-8). Each writer creates the file
// it writes; the engine lays the run's own folders out at start.

import { join } from "node:path";

/**
 * The main repository root that holds `.darkf/` — the main checkout root
 * even when `cwd` is a linked worktree (REQ-3). One of the five public roots
 * (REQ-1); replaces `storageRoot` (REQ-8).
 */
export type DarkfRoot = string;

/**
 * A run's own folder: `<darkfRoot>/.darkf/run/<runId>/` (REQ-4). One of the
 * five public roots (REQ-1); every other run path hangs under it.
 */
export type RunDir = string;

// --- Public derived paths (REQ-10). The run paths the public surface
// --- (`core/index.ts`, `src/exports.ts`) carries.

/**
 * A run's own folder: `<darkfRoot>/.darkf/run/<runId>/` (REQ-4). One of the
 * five public roots (REQ-1) — every other run path hangs under it.
 */
export function runDir(darkfRoot: DarkfRoot, runId: string): RunDir {
  return join(darkfRoot, ".darkf", "run", runId);
}

/**
 * A workflow's script folder: `<workflowDir>/scripts/` (REQ-9). A custom
 * script runner receives it as `scriptsDir`.
 */
export function scriptsDir(workflowDir: string): string {
  return join(workflowDir, "scripts");
}

/**
 * The three dispatch folders of one run — the engine's fill for
 * `DispatchInfo.dirs` (REQ-7): the visit's handoff folder, the check-in
 * folder for artifacts, and the workflow's scratch space (D-7). Absolute
 * paths — a runner or script joins only its own file name onto a folder
 * here; a visit's identity sits in the file names (`handoffFile`,
 * `visitArtifactsDir`), never in these folders.
 */
export function dispatchDirs(
  darkfRoot: DarkfRoot,
  runId: string,
): { handoff: string; artifacts: string; scratch: string } {
  return {
    handoff: handoffDir(darkfRoot, runId),
    artifacts: artifactsDir(darkfRoot, runId),
    scratch: scratchDir(darkfRoot, runId),
  };
}

// --- Private derived paths (REQ-10). darkf's own internals (engine, cli,
// --- kit) import this file directly; the public barrels do not re-export
// --- these, so a caller outside the package cannot reach them.

/**
 * The run registry: `.darkf/registry/` — one entry per run. `.darkf/` holds
 * only this folder and `run/` — the closed layout of the run storage.
 */
export function registryDir(darkfRoot: DarkfRoot): string {
  return join(darkfRoot, ".darkf", "registry");
}

/** One registry entry: `.darkf/registry/<runId>.json`. */
export function registryEntryFile(darkfRoot: DarkfRoot, runId: string): string {
  return join(registryDir(darkfRoot), `${runId}.json`);
}

/** The process folder: `<runDir>/process/` — the pid file and the process log. */
export function processDir(darkfRoot: DarkfRoot, runId: string): string {
  return join(runDir(darkfRoot, runId), "process");
}

/**
 * The ready flag: `<runDir>/process/pid` — written in one atomic step after
 * the workflow module loads (docs/specs/_built/journal/design.md, D-6).
 */
export function pidFile(darkfRoot: DarkfRoot, runId: string): string {
  return join(runDir(darkfRoot, runId), "process", "pid");
}

/**
 * The process log: `<runDir>/process/log` — a copy of stdout and stderr,
 * tagged, in the foreground and detached (docs/specs/_built/journal/design.md,
 * D-6).
 */
export function logFile(darkfRoot: DarkfRoot, runId: string): string {
  return join(runDir(darkfRoot, runId), "process", "log");
}

/** The record folder: `<runDir>/record/` — the journal, the handoff files and the check-in folders. */
export function recordDir(darkfRoot: DarkfRoot, runId: string): string {
  return join(runDir(darkfRoot, runId), "record");
}

/**
 * The journal: `<runDir>/record/journal.jsonl` — the append-only timeline
 * index. Public derived path: readers such as the OpenCode plugin locate a
 * run's journal through this function rather than joining the path themselves.
 */
export function journalFile(darkfRoot: DarkfRoot, runId: string): string {
  return join(recordDir(darkfRoot, runId), "journal.jsonl");
}

/** The handoff folder: `<runDir>/record/handoff/` — one file per visit (REQ-15 of the journal spec). */
export function handoffDir(darkfRoot: DarkfRoot, runId: string): string {
  return join(recordDir(darkfRoot, runId), "handoff");
}

/** The check-in folder: `<runDir>/record/artifacts/` — only the check-in helper writes here. */
export function artifactsDir(darkfRoot: DarkfRoot, runId: string): string {
  return join(recordDir(darkfRoot, runId), "artifacts");
}

/**
 * The scratch space: `<runDir>/scratch/` — the working files of the
 * workflow. The engine never reads it (docs/specs/_built/journal/design.md,
 * D-18). Renamed from `workspace/` (path-model D-7).
 */
export function scratchDir(darkfRoot: DarkfRoot, runId: string): string {
  return join(runDir(darkfRoot, runId), "scratch");
}

/**
 * The run's task list: `<runDir>/tasks.json` (docs/specs/_built/task-list-json/spec.md).
 * Public derived path: the OpenCode plugin watches and reads this file.
 */
export function taskListFile(darkfRoot: DarkfRoot, runId: string): string {
  return join(runDir(darkfRoot, runId), "tasks.json");
}

/** The step in a dispatch file name: 5 digits, zero-padded, so the names sort (docs/specs/_built/journal/design.md, D-22). */
function paddedStep(step: number): string {
  return String(step).padStart(5, "0");
}

/**
 * The file-name tail of one visit's handoff file (D-8, D-22): the step and
 * the attempt are part of every file name for a node. `handoffFile` composes
 * it onto the run's handoff folder; the agent runners compose it onto the
 * visit's handoff folder — `DispatchInfo.dirs.handoff` (REQ-7) — which is
 * the folder they hold when no `darkfRoot` is at hand.
 */
export function handoffFileName(step: number, nodeId: string, attempt: number): string {
  return `${paddedStep(step)}-${nodeId}.${attempt}.json`;
}

/**
 * One visit's handoff file:
 * `record/handoff/<step, 5 digits>-<nodeId>.<attempt>.json`
 * (docs/specs/_built/journal/design.md, REQ-15, D-22).
 */
export function handoffFile(
  darkfRoot: DarkfRoot,
  runId: string,
  step: number,
  nodeId: string,
  attempt: number,
): string {
  return join(handoffDir(darkfRoot, runId), handoffFileName(step, nodeId, attempt));
}

/**
 * The folder-name tail of one visit's check-in folder (D-8). `visitArtifactsDir`
 * composes it onto the run's check-in folder; the kit's check-in helper
 * composes it onto the visit's check-in folder — `DispatchInfo.dirs.artifacts`
 * (REQ-7) — which is the folder it holds when no `darkfRoot` is at hand.
 */
export function visitArtifactsFolderName(step: number, nodeId: string, attempt: number): string {
  return `${paddedStep(step)}-${nodeId}.${attempt}`;
}

/**
 * One visit's check-in folder, the copy target of the check-in helper:
 * `record/artifacts/<step, 5 digits>-<nodeId>.<attempt>/`
 * (docs/specs/_built/journal/design.md, REQ-7, D-8).
 */
export function visitArtifactsDir(
  darkfRoot: DarkfRoot,
  runId: string,
  step: number,
  nodeId: string,
  attempt: number,
): string {
  return join(artifactsDir(darkfRoot, runId), visitArtifactsFolderName(step, nodeId, attempt));
}
