import {
  foldJournal,
  foldTaskList,
  type JournalDigest,
  limitWarning,
  stallWarning,
} from "@psimona/darkf";
import {
  buildRegistry,
  DONE,
  isComposite,
  type RegistryEntry as PlanRegistryEntry,
  parseTaskList,
  type StateDef,
  type Task,
  type WorkflowDef,
} from "@psimona/darkf/src/core/index.ts";

export interface PlanNode {
  id: string;
  /** Display title from the workflow definition, when it set one. */
  title?: string;
  kind: "agent" | "script" | "composite";
  /** Script path, relative to the workflow's `scripts/` folder. */
  file?: string;
  /** Agent prompt text from the workflow definition. */
  prompt?: string;
  children?: PlanNode[];
  active: boolean;
  isCurrentLeaf: boolean;
  visits: number;
}

export interface PlanView {
  runId: string;
  /** Set instead of `root`/`current`/etc. when `buildRegistry` itself threw —
   *  the workflow definition is broken, not the run. See Error handling. */
  workflowError?: string;
  root: PlanNode[];
  current: JournalDigest["current"];
  crash: JournalDigest["crash"];
  stall: string | null;
  /** Usage-limit backoff note while the engine waits to re-probe. */
  limit: string | null;
  /**
   * How the journal's `run-end` record graded the run — `succeeded`,
   * `failed` or `crashed`; absent while the run is live or its journal
   * carries no readable `run-end`. A failed exit carries no crash record
   * and no workflow error, and an ended run's `current` is `null` like any
   * success's — this outcome is the only proof of it, so the herdr end
   * rule reads it before the success shape (REQ-9).
   */
  endOutcome?: JournalDigest["outcome"];
  /** The journal carries a workflow-start / run-end record. */
  hasBegin: boolean;
  hasEnd: boolean;
  /** Last-record minus first-record time from the journal, when present. */
  runtimeMs: number | null;
  /** The run's display title (locate.ts's `runTitle` chain: the start
   *  message, the workflow dir's basename, the `runId`), threaded from the
   *  registry entry at view-build time. The band's end line and the herdr
   *  end report name it after the duration. Absent only on views built
   *  without an entry (hand-built test fixtures). */
  title?: string;
  /** The `workflow-start` tick — a live run's elapsed counts from here (the
   *  run's total, not the current node's dwell). Absent without the record;
   *  the journal span (`runtimeMs`) covers that case. */
  runStartedAt?: number;
}

function activeIds(
  registry: Map<string, PlanRegistryEntry>,
  leafId: string | undefined,
): Set<string> {
  if (leafId === undefined) return new Set();
  const entry = registry.get(leafId);
  return entry ? new Set([leafId, ...entry.scopePath]) : new Set([leafId]);
}

function walk(
  states: Record<string, StateDef>,
  visits: Record<string, number>,
  active: Set<string>,
): PlanNode[] {
  return Object.entries(states).map(([id, def]) => {
    const title = def.title !== undefined ? { title: def.title } : {};
    if (isComposite(def)) {
      return {
        id,
        ...title,
        kind: "composite",
        children: walk(def.states, visits, active),
        active: active.has(id),
        isCurrentLeaf: false,
        visits: visits[id] ?? 0,
      };
    }
    // A leaf id only ever enters `active` as the set's own leaf element
    // (`activeIds`'s `[leafId, ...entry.scopePath]`) — `scopePath` holds only
    // composite ancestor ids, never a leaf (`buildRegistry` only extends it
    // when recursing into a composite). So for a leaf, membership in
    // `active` already means "this is the current leaf," not just "an
    // ancestor of it."
    return {
      id,
      ...title,
      kind: def.type,
      ...(def.type === "script" ? { file: def.file } : { prompt: def.prompt }),
      active: active.has(id),
      isCurrentLeaf: active.has(id),
      visits: visits[id] ?? 0,
    };
  });
}

/**
 * The current leaf's id, or `undefined` when there's nothing to highlight:
 * no journal events yet (`current === null`), or the run already finished
 * successfully (`current.state === DONE` — the run's own end marker, not a
 * leaf; see darkf/src/engine/run.ts's DONE emit). Checked before any
 * registry lookup — `DONE` has no registry entry.
 */
function currentLeafId(current: JournalDigest["current"]): string | undefined {
  if (current === null) return undefined;
  if (current.state === DONE) return undefined;
  return current.state;
}

/**
 * `workflow` is `undefined` when the run's registry entry has no
 * `workflowDir` (written before that field existed, or by some future
 * caller that doesn't set it) — there's no `WorkflowDef` to load at all, not
 * even one to try `buildRegistry` on. That and a `buildRegistry` throw (a
 * broken workflow definition) degrade the same way: no graph, but the
 * darkf-only fields (`current`/`crash`/`stall`) are still computed from the
 * journal, which never needed the workflow object in the first place — see
 * Error handling.
 */
export function buildPlanView(
  runId: string,
  workflow: WorkflowDef | undefined,
  journalText: string,
  title?: string,
): PlanView {
  const digest = foldJournal(journalText);
  const noGraph = (workflowError?: string): PlanView => ({
    runId,
    workflowError,
    root: [],
    current: digest.current,
    crash: digest.crash,
    endOutcome: digest.outcome,
    stall: stallWarning(digest),
    limit: limitWarning(digest),
    title,
    hasBegin: digest.hasBegin,
    hasEnd: digest.hasEnd,
    runtimeMs: digest.runtimeMs,
    runStartedAt: digest.runStartedAt,
  });

  if (workflow === undefined) return noGraph(undefined);

  let registry: Map<string, PlanRegistryEntry>;
  try {
    registry = buildRegistry(workflow);
  } catch (err) {
    return noGraph(err instanceof Error ? err.message : String(err));
  }

  const leafId = currentLeafId(digest.current);
  const active = activeIds(registry, leafId);

  return {
    runId,
    root: walk(workflow.states, digest.visits, active),
    current: digest.current,
    crash: digest.crash,
    endOutcome: digest.outcome,
    stall: stallWarning(digest),
    limit: limitWarning(digest),
    title,
    hasBegin: digest.hasBegin,
    hasEnd: digest.hasEnd,
    runtimeMs: digest.runtimeMs,
    runStartedAt: digest.runStartedAt,
  };
}

// The run's task list (docs/specs/_built/task-list-json/spec.md, plugin Decisions):
// three explicit states drive the tasks tab. `absent` — no tasks.json, the
// tab is hidden entirely. `invalid` — the file exists but parseTaskList
// rejected it: a `?` counter plus the error inline. `valid` — rendered rows,
// with `current` straight from the file's own `in-progress` status (no
// journal join) and `stall` from foldTaskList.
export type TaskListView =
  | { runId: string; state: "absent" }
  | { runId: string; state: "invalid"; error: string }
  | {
      runId: string;
      state: "valid";
      tasks: Task[];
      done: number;
      total: number;
      current: Task | null;
      stall: string | null;
    };

/**
 * `tasksJsonText` is the raw contents of `.darkf/run/<runId>/tasks.json`, or
 * `undefined` when the file couldn't be read — the absent/invalid split the
 * tasks tab title depends on. An empty or mid-write file counts as invalid,
 * never absent.
 */
export function buildTaskListView(runId: string, tasksJsonText: string | undefined): TaskListView {
  if (tasksJsonText === undefined) return { runId, state: "absent" };
  let json: unknown;
  try {
    json = JSON.parse(tasksJsonText);
  } catch (err) {
    return { runId, state: "invalid", error: err instanceof Error ? err.message : String(err) };
  }
  const parsed = parseTaskList(json);
  if ("error" in parsed) return { runId, state: "invalid", error: parsed.error };
  return { runId, state: "valid", tasks: parsed.tasks, ...foldTaskList(parsed) };
}
