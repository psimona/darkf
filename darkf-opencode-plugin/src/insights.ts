import { EXIT } from "@psimona/darkf/src/core/index.ts";
import type { PlanNode, PlanView, TaskListView } from "./digest.ts";

export interface TaskCounts {
  done: number;
  total: number;
  pending: number;
  inProgress: number;
  failed: number;
}

/** The run carries a problem a reader must see: a broken definition, a
 *  crash, or a stall warning. One predicate, shared by every surface that
 *  styles a status — the band, the sidebar, and the detail view cannot
 *  disagree about what counts as a problem. An absent `stall` (undefined)
 *  is no problem, same as an explicit null: only a real warning counts. */
export function hasProblem(view: PlanView): boolean {
  return (
    view.workflowError !== undefined ||
    view.crash !== undefined ||
    (view.stall !== null && view.stall !== undefined)
  );
}

/** How the status's color reads: the error color on a problem, the accent
 *  while live, no color when the run is merely over or not yet started.
 *  The band, the sidebar and the detail view share it, so one state is one
 *  color on every surface. */
export type StatusTone = "accent" | "error" | undefined;

export function statusTone(view: PlanView): StatusTone {
  if (hasProblem(view)) return "error";
  if (statusLabel(view) === "running") return "accent";
  return undefined;
}

/** The run's one-cell status glyph — the same marks the workflow tree
 *  already uses for its nodes (`●` live, `○` not), extended with the two
 *  verdicts (`✓` ended, `✗` problem). Every surface that names a status
 *  leads with it, so a scan for "where is the failure" finds the same
 *  glyph on the band, in the list, in the grid and in the detail view. */
export function statusGlyph(view: PlanView): string {
  if (hasProblem(view)) return "✗";
  if (view.hasEnd || view.current?.state === EXIT) return "✓";
  if (view.current === null) return "○";
  return "●";
}

export interface WorkflowCoverage {
  total: number;
  visited: number;
}

export function taskCounts(taskView: TaskListView | undefined): TaskCounts | undefined {
  if (taskView?.state !== "valid") return undefined;
  const counts: TaskCounts = {
    done: 0,
    total: taskView.tasks.length,
    pending: 0,
    inProgress: 0,
    failed: 0,
  };
  for (const task of taskView.tasks) {
    switch (task.status) {
      case "done":
        counts.done++;
        break;
      case "in-progress":
        counts.inProgress++;
        break;
      case "failed":
        counts.failed++;
        break;
      default:
        counts.pending++;
    }
  }
  return counts;
}

/** The plan stage the run is at: the in-progress task's title, when the
 *  task list is valid and one task holds the in-progress status — null
 *  otherwise, and absent entirely without a valid list. The band names it
 *  so a reader sees which plan step is live without opening the overlay;
 *  the tasks pane stays the authoritative full list. */
export function planStage(taskView: TaskListView | undefined): string | undefined {
  if (taskView?.state !== "valid") return undefined;
  return taskView.current?.title;
}

export function formatDuration(ms: number): string {
  const total = Math.max(0, Math.round(ms / 1000));
  if (total < 60) return `${total}s`;
  const minutes = Math.floor(total / 60);
  const seconds = total % 60;
  if (minutes < 60) return seconds === 0 ? `${minutes}m` : `${minutes}m ${seconds}s`;
  const hours = Math.floor(minutes / 60);
  const rest = minutes % 60;
  return rest === 0 ? `${hours}h` : `${hours}h ${rest}m`;
}

export function elapsedFor(view: PlanView, now: number = Date.now()): string | undefined {
  const startedAt = view.current?.startedAt;
  if (startedAt !== undefined) return formatDuration(now - startedAt);
  if (view.runtimeMs !== null && view.runtimeMs !== undefined)
    return formatDuration(view.runtimeMs);
  return undefined;
}

export function statusLabel(view: PlanView): string {
  if (view.workflowError) return "workflow error";
  if (view.crash) return "crashed";
  if (view.stall) return "stalled";
  if (view.hasEnd || view.current?.state === EXIT) return "finished";
  if (view.current === null) return view.hasBegin ? "ended" : "starting";
  return "running";
}

export function currentNodeLabel(view: PlanView): string {
  if (view.hasEnd || view.current?.state === EXIT) return "done";
  if (view.current === null) return view.hasBegin ? "no active node" : "not started";
  return view.current.state;
}

export function currentActivityLabel(view: PlanView): string | undefined {
  const current = view.current;
  if (!current || current.state === EXIT) return undefined;
  const parts: string[] = [];
  if (current.agentStepCount !== undefined) parts.push(`step ${current.agentStepCount}`);
  if (current.nudgeAttempt !== undefined) parts.push(`nudge ${current.nudgeAttempt}/3`);
  if (current.limitBackoff) parts.push(`backoff #${current.limitBackoff.probe}`);
  if (current.agentIdleMs !== undefined) parts.push(`idle ${formatDuration(current.agentIdleMs)}`);
  return parts.length > 0 ? parts.join(" · ") : undefined;
}

function leafCounts(node: PlanNode, seen: Set<string>): { total: number; visited: number } {
  if (node.kind === "composite") {
    let total = 0;
    let visited = 0;
    for (const child of node.children ?? []) {
      const counts = leafCounts(child, seen);
      total += counts.total;
      visited += counts.visited;
    }
    return { total, visited };
  }
  if (seen.has(node.id)) return { total: 0, visited: 0 };
  seen.add(node.id);
  return { total: 1, visited: node.visits > 0 ? 1 : 0 };
}

export function workflowCoverage(view: PlanView): WorkflowCoverage | undefined {
  if (view.root.length === 0) return undefined;
  const seen = new Set<string>();
  let total = 0;
  let visited = 0;
  for (const node of view.root) {
    const counts = leafCounts(node, seen);
    total += counts.total;
    visited += counts.visited;
  }
  return total > 0 ? { total, visited } : undefined;
}

export function progressBar(done: number, total: number, width = 10): string {
  const size = Math.max(1, Math.floor(width));
  if (total <= 0) return "░".repeat(size);
  const ratio = Math.min(1, Math.max(0, done / total));
  const filled = Math.round(ratio * size);
  return `${"█".repeat(filled)}${"░".repeat(size - filled)}`;
}

export function compactInsight(
  view: PlanView,
  taskView: TaskListView | undefined,
  now: number = Date.now(),
): string {
  const status = statusLabel(view);
  const parts = [status];
  if (status === "running") parts.push(currentNodeLabel(view));
  const counts = taskCounts(taskView);
  if (counts) parts.push(`${counts.done}/${counts.total}`);
  const elapsed = elapsedFor(view, now);
  if (elapsed !== undefined) parts.push(elapsed);
  return parts.join(" · ");
}
