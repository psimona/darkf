import { describe, expect, test } from "bun:test";
import { CrashKind, DONE } from "@psimona/darkf/src/core/index.ts";
import type { PlanView, TaskListView } from "./digest.ts";
import {
  compactInsight,
  currentActivityLabel,
  currentNodeLabel,
  elapsedFor,
  formatDuration,
  hasProblem,
  planStage,
  progressBar,
  progressMeter,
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
    // The run's start: elapsedFor counts a live run's total from here.
    runStartedAt: 1000,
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
    expect(formatDuration(65_000)).toBe("1m5s");
    expect(formatDuration(3_600_000)).toBe("1h");
    expect(formatDuration(3_630_000)).toBe("1h0m30s");
    expect(formatDuration(3_723_000)).toBe("1h2m3s");
  });

  test("statusLabel covers running, finished, stalled, crashed, and error", () => {
    expect(statusLabel(view())).toBe("running");
    expect(
      statusLabel(view({ current: { state: DONE, phase: "done" } as PlanView["current"] })),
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
    expect(
      currentActivityLabel(
        view({
          current: {
            state: "Implement",
            phase: "running",
            startedAt: 1000,
            limitBackoff: {
              probe: 2,
              nextAttemptAt: Date.now() + 22 * 60_000,
              waitedMs: 90 * 60_000,
            },
          },
          limit: "usage limit — probe 2/48, next attempt in 22m",
        }),
      ),
    ).toBe("usage limit — probe 2/48, next attempt in 22m");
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

  test("progressMeter splits the filled and empty cells", () => {
    expect(progressMeter(4, 8, 4)).toEqual({ filled: "██", empty: "░░" });
    expect(progressMeter(0, 4, 3)).toEqual({ filled: "", empty: "░░░" });
    expect(progressMeter(4, 4, 3)).toEqual({ filled: "███", empty: "" });
    expect(progressMeter(1, 0, 2)).toEqual({ filled: "", empty: "░░" });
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

  test("elapsedFor shows the run's total, never the current node's dwell", () => {
    // A live run counts from the workflow-start tick — the node's own
    // startedAt is deliberately different here and would read 2s if used.
    expect(
      elapsedFor(
        view({
          runStartedAt: 1000,
          current: { state: "Implement", phase: "running", startedAt: 4000 },
        }),
        6000,
      ),
    ).toBe("5s");
    // Without the workflow-start tick, the journal span covers it.
    expect(elapsedFor(view({ runtimeMs: 65_000, runStartedAt: undefined }), 6000)).toBe("1m5s");
    // An ended run freezes at the journal's span.
    expect(elapsedFor(view({ current: null, runtimeMs: 3_723_000 }), 6000)).toBe("1h2m3s");
    // No anchor at all — no elapsed.
    expect(elapsedFor(view({ current: null }))).toBeUndefined();
  });

  test("hasProblem names exactly the three problem facts", () => {
    expect(hasProblem(view())).toBe(false);
    expect(hasProblem(view({ crash: { attempt: 1, reason: CrashKind.Timeout } }))).toBe(true);
    expect(hasProblem(view({ stall: "stalled" }))).toBe(true);
    expect(hasProblem(view({ workflowError: "duplicate state id X" }))).toBe(true);
  });

  test("statusGlyph: ✗ on a problem, ✓ ended, ○ not started, ● live — always one cell", () => {
    expect(statusGlyph(view({ crash: { attempt: 1, reason: CrashKind.Timeout } }))).toBe("✗");
    expect(statusGlyph(view({ current: { state: DONE, phase: "done" } }))).toBe("✓");
    expect(statusGlyph(view({ current: null }))).toBe("○");
    expect(statusGlyph(view())).toBe("●");
    for (const glyph of ["✗", "✓", "○", "●"]) expect(glyph).toHaveLength(1);
  });

  test("statusTone: error on a problem, accent while running, none otherwise", () => {
    expect(statusTone(view({ stall: "stalled" }))).toBe("error");
    expect(statusTone(view())).toBe("accent");
    expect(statusTone(view({ current: { state: DONE, phase: "done" } }))).toBeUndefined();
    expect(statusTone(view({ current: null }))).toBeUndefined();
  });
});
