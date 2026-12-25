import { basename } from "node:path";
import {
  classifyTerminal,
  darkfRootOf,
  gitRootOf,
  isPidAlive,
  listEntries,
  type RegistryEntry as RunEntry,
  readJournalText,
} from "@psimona/darkf";
// The journal and task-list files of a run: the one path module derives them
// (path-model REQ-10) and a caller computes them from the darkfRoot it
// already holds (path-model design, "Registry reading") — this plugin is
// such a caller, in the same repository as the module.
import { journalFile, taskListFile } from "@psimona/darkf/src/core/run-paths.ts";

/**
 * Which session a run is bound to, bound once at first detection and never
 * rebound. In-memory only — a plugin reload losing bindings is an
 * acceptable, cheap degradation (this plugin is observational by design;
 * see Non-goals).
 */
export interface RunBinding {
  runId: string;
  /** The worktree root the run belongs to (path-model REQ-15), frozen with
   *  the binding — a binding never outlives the gitRoot it was made for. */
  gitRoot: string;
  sessionID?: string;
}

const bindings = new Map<string, RunBinding>();

/** One registry entry plus the facts derived from it per poll tick: the
 *  same defensive terminal classification `darkf-cli`'s `resolveRun`
 *  applies (a cached "running" status is never trusted alone), and the
 *  journal text that classification already had to read — reused for
 *  view-building so each entry's journal is read once per tick, not
 *  twice. */
export interface RunEntryState {
  entry: RunEntry;
  /** `classifyTerminal(...) === "running"` — live, not merely cached-live. */
  active: boolean;
  journalText: string;
  /** The run's journal, under the darkfRoot the listing came from — the
   *  store watches and stats it, and reads the task list one level up. */
  journalPath: string;
  taskListPath: string;
}

/** Every registry entry the current worktree owns — found in the darkfRoot's
 *  registry (path-model REQ-15) and kept only when the entry's `gitRoot`
 *  matches the cwd's own, so a linked worktree sees its runs and a sibling
 *  worktree (another gitRoot, same darkfRoot) sees none. Each entry is
 *  classified with the same defensive terminal classification `darkf`'s
 *  `resolveRun` applies (a cached "running" status is never trusted alone),
 *  and carries the journal text that classification already had to read —
 *  reused for view-building so each entry's journal is read once per tick,
 *  not twice. */
export function runEntryStates(cwd: string): RunEntryState[] {
  const root = darkfRootOf(cwd);
  const worktree = gitRootOf(cwd);
  return listEntries(root)
    .filter((entry) => entry.gitRoot === worktree)
    .map((entry) => {
      const journalPath = journalFile(root, entry.runId);
      const journalText = readJournalText(journalPath);
      return {
        entry,
        active: isLive(journalText, entry.pid),
        journalText,
        journalPath,
        taskListPath: taskListFile(root, entry.runId),
      };
    });
}

/** True only when the journal and the PID together prove the run live. A
 *  journal this darkf cannot read — an unsupported formatVersion (REQ-12)
 *  proves nothing — leaves the PID alone to decide, and a dead PID is
 *  never live even then. */
function isLive(journalText: string, pid: number): boolean {
  try {
    return classifyTerminal(journalText, isPidAlive(pid)) === "running";
  } catch {
    return isPidAlive(pid);
  }
}

/** Display shape for the picker: what to show and how to mark it, with no
 *  journal payload carried into render land. */
export interface PickerEntry {
  entry: RunEntry;
  active: boolean;
}

/** Active runs first, then most-recent-first within each group — an active
 *  run must never rank below a just-finished one just because its last
 *  event is older.
 *  Returns a new array; the input is untouched. */
export function pickerOrder(entries: PickerEntry[]): PickerEntry[] {
  return [...entries].sort((a, b) =>
    a.active !== b.active ? (a.active ? -1 : 1) : b.entry.startedAt - a.entry.startedAt,
  );
}

/** The run's display title: the workflow directory's basename — the folder
 *  that holds `workflow.ts` — else the bare `runId`. The start message is
 *  input, not identity, so it never becomes the title. Every entry has a
 *  title, just not always a human one. A blank `workflowDir` counts as
 *  unset (an empty string is no title), so it falls through to the `runId`.
 *  Lives here, not in the runs tab, because the store threads it into every
 *  `PlanView` (digest.ts) and summary.ts's end line reads it there — a
 *  plain module must not import the tab's JSX runtime to name a run. */
export function runTitle(entry: RunEntry): string {
  if (entry.workflowDir) return basename(entry.workflowDir);
  return entry.runId;
}

export function bindingFor(runId: string): RunBinding | undefined {
  return bindings.get(runId);
}

/** Binds a newly-seen run to `currentSessionID` (the session route current
 *  at the instant this is first called for this `runId`) if it isn't
 *  already bound. Returns whether this call is the one that created the
 *  binding — callers use that to decide whether to auto-open the full
 *  route (see spec: Auto-open and the toggle). */
export function ensureBinding(
  entry: RunEntry,
  currentSessionID: string | undefined,
): { binding: RunBinding; isNewlyBound: boolean } {
  const existing = bindings.get(entry.runId);
  if (existing) return { binding: existing, isNewlyBound: false };
  const binding: RunBinding = {
    runId: entry.runId,
    gitRoot: entry.gitRoot,
    sessionID: currentSessionID,
  };
  bindings.set(entry.runId, binding);
  return { binding, isNewlyBound: true };
}

/** Drops bindings for runs that are no longer live, so a finished run's
 *  binding doesn't linger forever. */
export function forgetUnless(liveRunIds: ReadonlySet<string>): void {
  for (const runId of bindings.keys()) {
    if (!liveRunIds.has(runId)) bindings.delete(runId);
  }
}
