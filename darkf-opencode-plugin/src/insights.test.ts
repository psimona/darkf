import { describe, expect, test } from "bun:test";
import { CrashKind, EXIT } from "@psimona/darkf/src/core/index.ts";
import type { PlanView, TaskListView } from "./digest.ts";
import {
  compactInsight,
  currentActivityLabel,
  currentNodeLabel,
  formatDuration,
  hasProblem,
  planStage,
  progressBar,
  statusGlyph,
  statusLabel,
  statusTone,
  taskCounts,
  workflowCoverage,
} from "./insights.ts";

function view(overrides: Partial<PlanView> = {}): PlanView {
  return {
    runId: "run-1",
    root: [
      {
        id: "Fix",
        kind: "composite",
        active: true,
        isCurrentLeaf: false,
        visits: 1,
        children: [
          { id: "Implement", kind: "agent", active: true, isCurrentLeaf: true, visits: 1 },
          { id: "Verify", kind: "script", active: false, isCurrentLeaf: false, visits: 0 },
        ],
      },
      { id: "Review", kind: "agent", active: false, isCurrentLeaf: false, visits: 0 },
    ],
    current: { state: "Implement", phase: "running", startedAt: 1000, agentStepCount: 7 },
    crash: undefined,
    stall: null,
    ...overrides,
  } as unknown as PlanView;
}

function validTasks(): TaskListView {
  return {
    runId: "run-1",
    state: "valid",
    tasks: [
      { id: "T-1", title: "a", status: "done" },
      { id: "T-2", title: "b", status: "in-progress" },
      { id: "T-3", title: "c", status: "pending" },
      { id: "T-4", title: "d", status: "failed" },
    ],
    done: 1,
    total: 4,
    current: { id: "T-2", title: "b", status: "in-progress" },
    stall: null,
  };
}

describe("insights", () => {
  test("formatDuration shows seconds, minutes, and hours compactly", () => {
    expect(formatDuration(5_000)).toBe("5s");
    expect(formatDuration(65_000)).toBe("1m 5s");
    expect(formatDuration(3_600_000)).toBe("1h");
  });

  test("statusLabel covers running, finished, stalled, crashed, and error", () => {
    expect(statusLabel(view())).toBe("running");
    expect(
      statusLabel(view({ current: { state: EXIT, phase: "done" } as PlanView["current"] })),
    ).toBe("finished");
    expect(statusLabel(view({ current: null, hasEnd: true }))).toBe("finished");
    expect(statusLabel(view({ stall: "stalled" }))).toBe("stalled");
    expect(statusLabel(view({ crash: { attempt: 1, reason: "timeout" as never } }))).toBe(
      "crashed",
    );
    expect(statusLabel(view({ workflowError: "bad" }))).toBe("workflow error");
  });

  test("current node and activity summarize where the run is", () => {
    expect(currentNodeLabel(view())).toBe("Implement");
    expect(currentActivityLabel(view())).toBe("step 7");
  });

  test("taskCounts preserves strict done/total and status breakdown", () => {
    expect(taskCounts(validTasks())).toEqual({
      done: 1,
      total: 4,
      pending: 1,
      inProgress: 1,
      failed: 1,
    });
    expect(taskCounts({ runId: "run-1", state: "absent" })).toBeUndefined();
  });

  test("workflowCoverage counts visited leaf nodes", () => {
    expect(workflowCoverage(view())).toEqual({ total: 3, visited: 1 });
  });

  test("progressBar fills proportionally", () => {
    expect(progressBar(3, 6, 6)).toBe("███░░░");
    expect(progressBar(0, 0, 4)).toBe("░░░░");
  });

  test("planStage names the in-progress task, only from a valid list", () => {
    const withCurrent = validTasks();
    if (withCurrent.state !== "valid") throw new Error("fixture must be valid");
    expect(planStage(withCurrent)).toBe("b");
    expect(planStage({ ...withCurrent, current: null })).toBeUndefined();
    expect(planStage({ runId: "run-1", state: "absent" })).toBeUndefined();
    expect(planStage({ runId: "run-1", state: "invalid", error: "bad" })).toBeUndefined();
    expect(planStage(undefined)).toBeUndefined();
  });

  test("compactInsight joins status, node, progress, and elapsed", () => {
    expect(compactInsight(view(), validTasks(), 6000)).toBe("running · Implement · 1/4 · 5s");
  });

  test("hasProblem names exactly the three problem facts", () => {
    expect(hasProblem(view())).toBe(false);
    expect(hasProblem(view({ crash: { attempt: 1, reason: CrashKind.Timeout } }))).toBe(true);
    expect(hasProblem(view({ stall: "stalled" }))).toBe(true);
    expect(hasProblem(view({ workflowError: "duplicate state id X" }))).toBe(true);
  });

  test("statusGlyph: ✗ on a problem, ✓ ended, ○ not started, ● live — always one cell", () => {
    expect(statusGlyph(view({ crash: { attempt: 1, reason: CrashKind.Timeout } }))).toBe("✗");
    expect(statusGlyph(view({ current: { state: EXIT, phase: "done" } }))).toBe("✓");
    expect(statusGlyph(view({ current: null }))).toBe("○");
    expect(statusGlyph(view())).toBe("●");
    for (const glyph of ["✗", "✓", "○", "●"]) expect(glyph).toHaveLength(1);
  });

  test("statusTone: error on a problem, accent while running, none otherwise", () => {
    expect(statusTone(view({ stall: "stalled" }))).toBe("error");
    expect(statusTone(view())).toBe("accent");
    expect(statusTone(view({ current: { state: EXIT, phase: "done" } }))).toBeUndefined();
    expect(statusTone(view({ current: null }))).toBeUndefined();
  });
});
