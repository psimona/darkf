import { existsSync, mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { foldRun, parseJournal } from "../core/index.ts";
import {
  journalFile as journalFilePath,
  registryDir as registryDirPath,
  registryEntryFile as registryEntryPath,
} from "../core/run-paths.ts";

export const SCHEMA_VERSION = 1;

export type RegistryStatus = "running" | "succeeded" | "failed" | "crashed" | "failed-start";

// A pointer to a detached run, never a source of truth for its outcome — the
// journal is. `status`/`finishedAt` are a best-effort cache a worker updates
// on completion; they are never trusted alone once the PID is found dead.
export interface RegistryEntry {
  schemaVersion: number;
  runId: string;
  pid: number;
  /** Working directory the run was launched from — the invocation cwd,
   *  possibly a linked worktree. This is where scripts and agents act. */
  cwd: string;
  /** Nearest ancestor of `cwd` that contains a `.git` entry (path-model
   *  REQ-2) — a linked worktree records its own root, so a sibling worktree
   *  can tell its runs apart from this one by comparing `gitRoot` (REQ-15).
   *  The root that holds `.darkf/` is never recorded: it is recomputed from
   *  `gitRoot`, or from the registry file's own location (REQ-5). */
  gitRoot: string;
  /** Absolute path to the resolved workflow directory (contains
   *  `workflow.ts`) this run was started from. Lets a later process (e.g. a
   *  visualizer) load the same `WorkflowDef` this run is executing without
   *  having been the one that resolved the workflow reference itself. */
  workflowDir: string;
  startedAt: number;
  message?: string;
  status: RegistryStatus;
  finishedAt: number | null;
  /** `AgentRunner.kind` of the runner this run was started with, copied at
   *  `startCmd`/`runCmd` time. Unset if the workflow has no agent nodes, or
   *  its runner doesn't self-identify. */
  agentRunnerKind?: string;
  /** `/proc/sys/kernel/random/boot_id`, recorded at `start`/`run` time —
   *  lets a later `status` tell "this host rebooted since the run started"
   *  (`host-died`) apart from "the process just died" (`orphaned`). Absent
   *  on entries written before this field existed, or on a non-Linux host
   *  (`currentBootId()` returns `undefined` there) — both degrade to
   *  today's `orphaned` wording, never a false `host-died`. See
   *  docs/specs/_built/registry-lifecycle/spec.md. */
  bootId?: string;
  /** Set only when `status` is `"failed-start"`: the last lines of
   *  `process/log` — the worker process's own captured output — so the
   *  failure self-documents without a foreground reproduction. */
  startFailureDetail?: string;
  /** Version of the darkf engine that started this run, recorded at
   *  `start`/`run` time. Absent on entries written before this field
   *  existed. `darkf status` and `darkf report` print it so a postmortem
   *  knows which engine executed the run without archaeology. */
  engineVersion?: string;
}

// The repository root for run storage. A linked worktree has a `.git` file
// that points at `<main>/.git/worktrees/<name>`; its `commondir` file
// resolves to the main repository's `.git` directory. Use that directory's
// parent so runs stay next to the main `.git` and survive worktree deletion.
function rootForGitEntry(dir: string, dotGit: string): string {
  let isDir: boolean;
  try {
    isDir = statSync(dotGit).isDirectory();
  } catch {
    return dir;
  }
  if (isDir) return dir;
  let text: string;
  try {
    text = readFileSync(dotGit, "utf8");
  } catch {
    return dir;
  }
  const match = /^gitdir:\s*(.+)$/m.exec(text);
  if (!match) return dir;
  const gitDir = resolve(dir, match[1]!.trim());
  let common: string;
  try {
    common = readFileSync(join(gitDir, "commondir"), "utf8").trim();
  } catch {
    return dir;
  }
  if (common === "") return dir;
  return dirname(resolve(gitDir, common));
}

/** Nearest ancestor of `cwd` that contains a `.git` entry — the repository
 *  root the invocation belongs to (path-model REQ-2). A linked worktree has
 *  its own `.git` file and so keeps its own root, separate from the main
 *  checkout. With no `.git` above it, `cwd` itself is the root (A-3). */
export function gitRootOf(cwd: string = process.cwd()): string {
  let dir = cwd;
  for (;;) {
    if (existsSync(join(dir, ".git"))) return dir;
    const parent = dirname(dir);
    if (parent === dir) return cwd;
    dir = parent;
  }
}

/** Root that holds `.darkf/` — the main repository root even when `cwd` is
 *  a linked worktree (path-model REQ-3), derived from `gitRootOf` through
 *  the worktree metadata. Falls back to `gitRootOf` itself when `.git` is a
 *  directory or no `.git` exists (A-3), and when the worktree metadata is
 *  unreadable. */
export function darkfRootOf(cwd: string = process.cwd()): string {
  const root = gitRootOf(cwd);
  return rootForGitEntry(root, join(root, ".git"));
}

// Every run path below reads the core run paths module — the one source of
// run and dispatch paths; this file assembles none by hand (D-19).

export function registryDir(root: string): string {
  return registryDirPath(root);
}

export function entryPath(root: string, runId: string): string {
  return registryEntryPath(root, runId);
}

// A registry entry records no `darkfRoot` (REQ-5) — callers that hold the
// root a run lives under (the same one they passed to `writeEntry` or
// `resolveRun`) derive its journal with `journalFile(root, entry.runId)`
// from the core run paths module.

/** `undefined` on a non-Linux host, or if the file can't be read — both
 *  degrade `hostDiedSince` to `false` (never a false `host-died`). */
export function currentBootId(): string | undefined {
  try {
    return readFileSync("/proc/sys/kernel/random/boot_id", "utf8").trim();
  } catch {
    return undefined;
  }
}

/** True only when the entry recorded a boot id AND the current host's own
 *  boot id is readable AND they differ — every other case (no `bootId` on
 *  the entry, non-Linux host) degrades to `false`, i.e. today's `orphaned`
 *  wording, never a guess. */
export function hostDiedSince(entry: RegistryEntry): boolean {
  if (entry.bootId === undefined) return false;
  const current = currentBootId();
  if (current === undefined) return false;
  return current !== entry.bootId;
}

// `process.kill(pid, 0)` never signals the target. It throws ESRCH only when
// no such process exists; any other throw (e.g. EPERM) means a process IS
// there, just unreachable — count that as alive. Verified against Bun.
export function isPidAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (err) {
    return (err as NodeJS.ErrnoException).code !== "ESRCH";
  }
}

export function writeEntry(root: string, entry: RegistryEntry): void {
  mkdirSync(registryDir(root), { recursive: true });
  writeFileSync(entryPath(root, entry.runId), `${JSON.stringify(entry, null, 2)}\n`);
}

function parseEntry(raw: string, label: string): RegistryEntry | null {
  let obj: unknown;
  try {
    obj = JSON.parse(raw);
  } catch {
    return null;
  }
  if (typeof obj !== "object" || obj === null) return null;
  const e = obj as Record<string, unknown>;
  if (e.schemaVersion !== SCHEMA_VERSION) {
    console.warn(
      `darkf: skipping registry entry ${label}: unknown schemaVersion ${String(e.schemaVersion)}`,
    );
    return null;
  }
  // REQ-6: an entry without the new fields is skipped, not repaired — an
  // old-shape file (`rootDir`/`storageRoot`) reads as missing fields here,
  // and the old names are never consulted (A-1). Warn so an empty run list
  // after an upgrade is not silent.
  if (
    typeof e.runId !== "string" ||
    typeof e.pid !== "number" ||
    typeof e.cwd !== "string" ||
    typeof e.gitRoot !== "string" ||
    typeof e.workflowDir !== "string"
  ) {
    console.warn(
      `darkf: skipping registry entry ${label}: missing cwd, gitRoot or workflowDir (entries from an older darkf are not migrated)`,
    );
    return null;
  }
  return e as unknown as RegistryEntry;
}

export function readEntry(root: string, runId: string): RegistryEntry | undefined {
  let raw: string;
  try {
    raw = readFileSync(entryPath(root, runId), "utf8");
  } catch {
    return undefined;
  }
  return parseEntry(raw, `${runId}.json`) ?? undefined;
}

export function listEntries(root: string): RegistryEntry[] {
  let names: string[];
  try {
    names = readdirSync(registryDir(root));
  } catch {
    return [];
  }
  const entries: RegistryEntry[] = [];
  for (const name of names) {
    if (!name.endsWith(".json")) continue;
    let raw: string;
    try {
      raw = readFileSync(join(registryDir(root), name), "utf8");
    } catch {
      continue;
    }
    const entry = parseEntry(raw, name);
    if (entry) entries.push(entry);
  }
  return entries;
}

export function readJournalText(journalPath: string): string {
  try {
    return readFileSync(journalPath, "utf8");
  } catch {
    return "";
  }
}

// The journal's authoritative terminal outcome, read through the typed
// records (D-24): a readable `run-end` body grades the run. A crash the
// engine recorded without a following `run-end` — the process died between
// the two writes — grades too: the crashing visit is the newest closed visit
// with nothing open, and the engine ends a run right where it records the
// crash. Anything else means the run had not reached a terminal state in the
// journal.
export type TerminalOutcome = "succeeded" | "failed" | "crashed";

export function journalTerminal(journalText: string): TerminalOutcome | undefined {
  const run = foldRun(parseJournal(journalText));
  if (run.outcome !== null) return run.outcome;
  const last = run.visits.at(-1);
  if (run.current === null && last?.phase === "crashed" && last.crashReason !== undefined) {
    return "crashed";
  }
  return undefined;
}

export type RunResolution =
  | { kind: "none"; recentFinished?: RegistryEntry }
  | { kind: "noSuchRun" }
  | { kind: "ambiguous"; entries: RegistryEntry[] }
  | { kind: "terminal"; entry: RegistryEntry; outcome: TerminalOutcome; journalPath: string }
  | { kind: "orphaned"; entry: RegistryEntry; journalPath: string }
  | { kind: "resolved"; entry: RegistryEntry; journalPath: string };

function classifyResolved(root: string, entry: RegistryEntry): RunResolution {
  const journalPath = journalFilePath(root, entry.runId);
  const outcome = journalTerminal(readJournalText(journalPath));
  if (outcome) return { kind: "terminal", entry, outcome, journalPath };
  if (isPidAlive(entry.pid)) return { kind: "resolved", entry, journalPath };
  return { kind: "orphaned", entry, journalPath };
}

function mostRecentFinished(entries: RegistryEntry[]): RegistryEntry | undefined {
  let best: RegistryEntry | undefined;
  let bestTime = -Infinity;
  for (const e of entries) {
    if (e.status === "running") continue;
    const t = e.finishedAt ?? e.startedAt;
    if (t > bestTime) {
      bestTime = t;
      best = e;
    }
  }
  return best;
}

// A cached-"running" entry whose PID is gone defers to its journal
// (stale-running-pointer): a terminal outcome there is the truth about the
// run, so write it back into the registry once and treat the entry as
// finished from then on. A dead PID with no terminal outcome stays
// "running" on disk — a killed run may still be resumed, so this invents
// nothing. A registry that cannot be written is left as is. This is a
// side effect only: classification in `resolveRun` keeps reading each
// entry's journal directly, so the resolution of a call never depends on
// whether the write-back already happened.
function reconcileDeadEntry(root: string, entry: RegistryEntry): void {
  if (entry.status !== "running" || isPidAlive(entry.pid)) return;
  const outcome = journalTerminal(readJournalText(journalFilePath(root, entry.runId)));
  if (!outcome) return;
  writeEntry(root, { ...entry, status: outcome, finishedAt: Date.now() });
}

// The 9-case "which run" resolution shared by `status` and `monitor`. `root`
// is the darkfRoot (see darkfRootOf), `runId` the `--run` value when given.
export function resolveRun(root: string, runId?: string): RunResolution {
  const entries = listEntries(root);
  for (const e of entries) {
    try {
      reconcileDeadEntry(root, e);
    } catch {
      // an unwritable registry must not break resolution
    }
  }

  if (runId !== undefined) {
    const entry = entries.find((e) => e.runId === runId);
    if (!entry) return { kind: "noSuchRun" };
    return classifyResolved(root, entry);
  }

  if (entries.length === 0) return { kind: "none" };

  const running = entries.filter((e) => e.status === "running");
  if (running.length === 0) return { kind: "none", recentFinished: mostRecentFinished(entries) };

  const live = running.filter((e) => isPidAlive(e.pid));
  if (live.length >= 2) return { kind: "ambiguous", entries: live };
  if (live.length === 1) {
    for (const other of running) {
      if (other.runId === live[0]!.runId) continue;
      console.warn(
        `darkf: run ${other.runId} (${other.cwd}) is cached "running" but its PID ${other.pid} is gone`,
      );
    }
    return classifyResolved(root, live[0]!);
  }

  // Every cached-"running" entry is dead. One of them is unambiguous; several
  // still are, so refuse to guess and require --run.
  if (running.length === 1) return classifyResolved(root, running[0]!);
  return { kind: "ambiguous", entries: running };
}
