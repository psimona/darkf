import { describe, expect, test } from "bun:test";
import type { PlanView, TaskListView } from "./digest.ts";
import type { PickerEntry } from "./locate.ts";
import {
  overviewDuration,
  overviewPanels,
  overviewStatusGlyph,
  overviewStatusLabel,
  overviewStatusLine,
  overviewStatusTone,
} from "./run-overview.tsx";

function mk(
  runId: string,
  startedAt: number,
  active: boolean,
  fields: Partial<PickerEntry["entry"]> = {},
): PickerEntry {
  return {
    entry: {
      runId,
      startedAt,
      pid: 0,
      cwd: "/p",
      gitRoot: "/p",
      workflowDir: "/p/wf",
      schemaVersion: 1,
      status: active ? "running" : "succeeded",
      finishedAt: active ? null : startedAt + 60_000,
      ...fields,
    } as PickerEntry["entry"],
    active,
  };
}

function view(overrides: Partial<PlanView> = {}): PlanView {
  return {
    runId: "r1",
    root: [],
    current: null,
    crash: undefined,
    stall: null,
    limit: null,
    hasBegin: true,
    hasEnd: false,
    runtimeMs: null,
    ...overrides,
  } as PlanView;
}

const tasks: TaskListView = {
  runId: "r1",
  state: "valid",
  tasks: [
    { id: "T-1", title: "one", status: "done" },
    { id: "T-2", title: "two", status: "pending" },
  ],
  done: 1,
  total: 2,
  current: null,
  stall: null,
};

describe("overviewPanels", () => {
  test("splits matching runs into running and finished, active-first order kept", () => {
    const panels = overviewPanels(
      [mk("done-old", 100, false), mk("live-old", 100, true), mk("live-new", 200, true)],
      "",
    );
    expect(panels.running.map((c) => c.entry.runId)).toEqual(["live-new", "live-old"]);
    expect(panels.finished.map((c) => c.entry.runId)).toEqual(["done-old"]);
    expect(panels.all.map((c) => c.entry.runId)).toEqual(["live-new", "live-old", "done-old"]);
  });

  test("the filter narrows both panels", () => {
    const panels = overviewPanels(
      [mk("live", 100, true, { workflowDir: "/p/darkf/dev-loop" }), mk("done", 50, false)],
      "dev-loop",
    );
    expect(panels.running).toHaveLength(1);
    expect(panels.finished).toHaveLength(0);
  });
});

describe("overviewDuration", () => {
  test("finished runs show the frozen span from timestamps", () => {
    const entry = mk("r1", 1_000, false, { finishedAt: 121_000 }).entry;
    expect(overviewDuration(entry, undefined, 999_000)).toBe("2m");
  });

  test("running runs count elapsed time", () => {
    const entry = mk("r1", 1_000, true).entry;
    expect(overviewDuration(entry, view({ runStartedAt: 1_000 }), 91_000)).toBe("1m30s");
  });
});

describe("overview status", () => {
  test("active run uses the spinner glyph and accent tone", () => {
    const entry = mk("r1", 0, true).entry;
    expect(overviewStatusGlyph(true, view(), 0)).toBeTruthy();
    expect(overviewStatusLabel(entry, true, view())).toBe("running");
    expect(overviewStatusTone(entry, true, view())).toBe("accent");
  });

  test("failed outcome shows failed with error tone", () => {
    const entry = mk("r1", 0, false, { status: "failed" }).entry;
    const v = view({ hasEnd: true, endOutcome: "failed", runtimeMs: 60_000 });
    expect(overviewStatusGlyph(false, v, 0)).toBe("✗");
    expect(overviewStatusLabel(entry, false, v)).toBe("failed");
    expect(overviewStatusTone(entry, false, v)).toBe("error");
  });

  test("finished run keeps the finished label with no tone", () => {
    const entry = mk("r1", 0, false).entry;
    const v = view({ hasEnd: true, endOutcome: "succeeded", runtimeMs: 60_000 });
    expect(overviewStatusGlyph(false, v, 0)).toBe("✓");
    expect(overviewStatusLabel(entry, false, v)).toBe("finished");
    expect(overviewStatusTone(entry, false, v)).toBeUndefined();
  });
});

describe("overviewStatusLine", () => {
  test("running run keeps the compact insight line", () => {
    const candidate = mk("r1", 0, true);
    const v = view({
      current: { state: "tdd_red", phase: "running" } as PlanView["current"],
      runStartedAt: 0,
    });
    expect(overviewStatusLine(candidate, v, { ...tasks, runId: "r1" }, 90_000)).toContain(
      "running · tdd_red",
    );
    expect(overviewStatusLine(candidate, v, tasks, 90_000)).toContain("1/2");
  });

  test("failed finished run names the failed exit", () => {
    const candidate = mk("r1", 0, false, { status: "failed" });
    const v = view({ hasEnd: true, endOutcome: "failed", runtimeMs: 60_000 });
    expect(overviewStatusLine(candidate, v, tasks, 90_000)).toContain("failed exit");
  });
});
