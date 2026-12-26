// Workflow discovery (opencode-overlay-tabs r9): the same two-root scan
// `darkf run`/`render` resolve against, reused instead of re-scanned.
export { listWorkflows, type WorkflowListing } from "./cli/index.ts";
// The journal API (docs/specs/_built/journal, D-13): a consumer reads a run folder
// alone, with no workflow.ts and no registry entry (REQ-8) — the record
// types, parseJournal, foldRun and renderShape all come from this entry.
export * from "./core/journal.ts";
export * from "./core/records.ts";
export * from "./core/run-fold.ts";
// The public derived paths of the one path module (path-model REQ-10):
// `runDir`, `scriptsDir`, `dispatchDirs`, `journalFile` and `taskListFile` —
// the private registry, process, record and scratch paths are not part of
// the package's public surface.
export {
  type DarkfRoot,
  dispatchDirs,
  journalFile,
  type RunDir,
  runDir,
  scriptsDir,
  taskListFile,
} from "./core/run-paths.ts";
export * from "./core/shape.ts";
export * from "./core/supervisor.ts";
export * from "./core/usage.ts";
export * from "./kit/registry.ts";
export { renderShape } from "./kit/render.ts";
export * from "./kit/specs.ts";
export * from "./kit/status.ts";
