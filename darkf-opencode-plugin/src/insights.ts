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
  // The full unit list, trimmed to the span the duration actually has: zero
  // units drop at both ends (`1h 0m 0s` shortens to `1h`, `60s` to `1m`)
  // and stay when a unit follows them (`1h 0m 30s` keeps its `0m`).
  const parts = [
    `${Math.floor(total / 3600)}h`,
    `${Math.floor((total % 3600) / 60)}m`,
    `${total % 60}s`,
  ];
  const isZero = (part: string) => part.startsWith("0");
  while (parts.length > 1 && isZero(parts[0]!)) parts.shift();
  while (parts.length > 1 && isZero(parts.at(-1)!)) parts.pop();
  return parts.join("");
}

/** The run's elapsed, in words. A live run counts from the `workflow-start`
 *  tick — the run's total, never the current node's dwell time (a node that
 *  sits for seconds after a long run reads as stuck otherwise). An ended or
 *  node-less run shows the journal's own span, which is frozen and exact.
 *  Without either anchor — no `workflow-start`, no records — no elapsed. */
export function elapsedFor(view: PlanView, now: number = Date.now()): string | undefined {
  if (view.current !== null && view.current.state !== EXIT && view.runStartedAt !== undefined)
    return formatDuration(now - view.runStartedAt);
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
  if (current.limitBackoff) parts.push(view.limit ?? `backoff #${current.limitBackoff.probe}`);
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

export function progressMeter(
  done: number,
  total: number,
  width = 10,
): { filled: string; empty: string } {
  const size = Math.max(1, Math.floor(width));
  if (total <= 0) return { filled: "", empty: "░".repeat(size) };
  const ratio = Math.min(1, Math.max(0, done / total));
  const filled = Math.round(ratio * size);
  return { filled: "█".repeat(filled), empty: "░".repeat(size - filled) };
}

export function progressBar(done: number, total: number, width = 10): string {
  const meter = progressMeter(done, total, width);
  return `${meter.filled}${meter.empty}`;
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
