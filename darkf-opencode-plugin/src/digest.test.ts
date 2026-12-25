import { describe, expect, test } from "bun:test";
import {
  CrashKind,
  EXIT,
  JOURNAL_FORMAT_VERSION,
  type KnownJournalRecord,
  RecordType,
  toWorkflowShape,
  type WorkflowDef,
  type WorkflowTick,
} from "@psimona/darkf/src/core/index.ts";
import { buildPlanView, buildTaskListView } from "./digest.ts";

// A small synthetic workflow, not darkf-cli's `series-ordering` example —
// deliberately: importing an example owned by a different package would be
// the exact reach-through-import pattern the repo's quality-scaffold spec
// flags as the one thing worth banning. This fixture has the one structural
// feature the ancestor-highlighting logic actually depends on — a leaf
// nested inside a composite — without that coupling.
const WORKFLOW: WorkflowDef = {
  initial: "Fix",
  states: {
    Fix: {
      initial: "Implement",
      states: {
        Implement: { type: "agent", prompt: "implement", on: { implemented: "Verify" } },
        Verify: { type: "script", file: "verify.ts", on: { green: "Review" } },
      },
    },
    Review: { type: "agent", prompt: "review", on: { done: EXIT } },
  },
};

const DUPLICATE_ID_WORKFLOW: WorkflowDef = {
  initial: "A",
  states: {
    A: {
      initial: "X",
      states: { X: { type: "agent", prompt: "x", on: { done: EXIT } } },
    },
    B: {
      initial: "X",
      states: { X: { type: "agent", prompt: "x again", on: { done: EXIT } } },
    },
  },
};

// The typed record shapes the engine writes since the journal feature
// (docs/specs/_built/journal).
const R = "run-id";

function tick(at: number, path: string[]): WorkflowTick {
  return { at, path, step: 1, attempt: 1 };
}

function start(at = 1000): KnownJournalRecord {
  return {
    type: RecordType.WorkflowStart,
    tick: { at, path: [], step: 0, attempt: 0 },
    body: {
      formatVersion: JOURNAL_FORMAT_VERSION,
      runId: R,
      pid: 4242,
      source: { dirty: false },
      shape: toWorkflowShape(WORKFLOW),
    },
  };
}

function runEnd(outcome: "succeeded" | "failed" | "crashed", at: number): KnownJournalRecord {
  return {
    type: RecordType.RunEnd,
    tick: { at, path: [], step: 0, attempt: 0 },
    body: { outcome },
  };
}

function opened(node: string, path: string[], at: number): KnownJournalRecord {
  return { type: RecordType.NodeStarted, tick: tick(at, [...path, node]), body: {} };
}

function nodeOk(node: string, path: string[], at: number, event?: string): KnownJournalRecord {
  return {
    type: RecordType.NodeSucceeded,
    tick: tick(at, [...path, node]),
    body: { ...(event !== undefined ? { event } : {}) },
  };
}

function nodeCrashed(
  node: string,
  path: string[],
  at: number,
  reason: CrashKind,
): KnownJournalRecord {
  return { type: RecordType.NodeCrashed, tick: tick(at, [...path, node]), body: { reason } };
}

function waitMarker(
  node: string,
  path: string[],
  at: number,
  backoff: { probe: number; nextAttemptAt: number; waitedMs: number },
): KnownJournalRecord {
  return { type: RecordType.WaitMarker, tick: tick(at, [...path, node]), body: backoff };
}

function journalText(records: KnownJournalRecord[]): string {
  return records.map((r) => JSON.stringify(r)).join("\n");
}

describe("buildPlanView", () => {
  test("no journal events: nothing to highlight, not an error", () => {
    const view = buildPlanView(R, WORKFLOW, "");
    expect(view.workflowError).toBeUndefined();
    expect(view.current).toBeNull();
    const fix = view.root.find((n) => n.id === "Fix")!;
    expect(fix.active).toBe(false);
    expect(fix.kind).toBe("composite");
  });

  test("nodes carry title, script file and agent prompt from the definition", () => {
    const workflow: WorkflowDef = {
      initial: "Implement",
      states: {
        Implement: {
          type: "agent",
          title: "Write the code",
          prompt: "first line\nsecond line\nthird line",
          on: { done: "Verify" },
        },
        Verify: {
          type: "script",
          title: "Run checks",
          file: "verify.ts",
          on: { green: EXIT },
        },
      },
    };
    const view = buildPlanView(R, workflow, "");
    expect(view.root[0]).toMatchObject({
      id: "Implement",
      title: "Write the code",
      prompt: "first line\nsecond line\nthird line",
    });
    expect(view.root[1]).toMatchObject({
      id: "Verify",
      title: "Run checks",
      file: "verify.ts",
    });
  });

  test("mid-run on a leaf inside a composite: leaf and its composite ancestor are both active", () => {
    const text = journalText([start(), opened("Implement", ["Fix"], 1500)]);
    const view = buildPlanView(R, WORKFLOW, text);

    const fix = view.root.find((n) => n.id === "Fix")!;
    expect(fix.active).toBe(true);
    const implement = fix.children!.find((n) => n.id === "Implement")!;
    expect(implement.active).toBe(true);
    expect(implement.isCurrentLeaf).toBe(true);
    const verify = fix.children!.find((n) => n.id === "Verify")!;
    expect(verify.active).toBe(false);
    const review = view.root.find((n) => n.id === "Review")!;
    expect(review.active).toBe(false);
  });

  test("usage-limit wait marker surfaces a countdown on the active node", () => {
    const text = journalText([
      start(),
      opened("Implement", ["Fix"], 1500),
      waitMarker("Implement", ["Fix"], 2000, {
        probe: 2,
        nextAttemptAt: Date.now() + 22 * 60_000,
        waitedMs: 90 * 60_000,
      }),
    ]);
    const view = buildPlanView(R, WORKFLOW, text);
    expect(view.limit).toContain("usage limit");
    expect(view.limit).toContain("probe 2/48");
    expect(view.limit).toMatch(/next attempt in \d+m/);
  });

  test("no wait marker leaves the limit note empty", () => {
    const view = buildPlanView(
      R,
      WORKFLOW,
      journalText([start(), opened("Implement", ["Fix"], 1500)]),
    );
    expect(view.limit).toBeNull();
  });

  test("finished successfully (run-end succeeded): nothing highlighted, not a crash", () => {
    const text = journalText([
      start(1000),
      opened("Implement", ["Fix"], 1500),
      nodeOk("Implement", ["Fix"], 1600, "implemented"),
      opened("Verify", ["Fix"], 1700),
      nodeOk("Verify", ["Fix"], 1800, "green"),
      opened("Review", [], 1900),
      nodeOk("Review", [], 2000, "done"),
      runEnd("succeeded", 3000),
    ]);
    const view = buildPlanView(R, WORKFLOW, text);

    // The run is over: no dispatch is open, so `current` is null and no
    // node is active (REQ-8: `current` is where the run IS, not where it
    // was).
    expect(view.current).toBeNull();
    expect(view.crash).toBeUndefined();
    expect(view.endOutcome).toBe("succeeded");
    for (const node of view.root) {
      expect(node.active).toBe(false);
    }
  });

  test("a failed exit carries endOutcome even with no crash and no workflowError (REQ-9)", () => {
    // The run the engine routed to FAILED: every leaf closed clean, but the
    // `run-end` outcome is `failed`. This is the only journal fact that
    // distinguishes it from a success (REQ-9's failed-exit half).
    const text = journalText([
      start(1000),
      opened("Review", [], 1900),
      nodeOk("Review", [], 2000, "gave_up"),
      runEnd("failed", 3000),
    ]);
    const view = buildPlanView(R, WORKFLOW, text);
    expect(view.endOutcome).toBe("failed");
    expect(view.crash).toBeUndefined();
    expect(view.workflowError).toBeUndefined();
    expect(view.current).toBeNull();

    // The no-graph degradation builds the darkf-only fields from the same
    // digest, so the outcome threads through there too.
    const withoutGraph = buildPlanView(R, undefined, text);
    expect(withoutGraph.endOutcome).toBe("failed");
  });

  test("crashed run: the crash digest surfaces with the reason kind; the closed visit highlights nothing", () => {
    const text = journalText([
      start(1000),
      opened("Implement", ["Fix"], 1500),
      nodeCrashed("Implement", ["Fix"], 1600, CrashKind.Timeout),
      runEnd("crashed", 1650),
    ]);
    const view = buildPlanView(R, WORKFLOW, text);

    expect(view.crash).toEqual({ attempt: 1, reason: CrashKind.Timeout });
    // The visit closed — the crash digest carries the verdict, and the run
    // is no longer "at" the leaf.
    const implement = view.root
      .find((n) => n.id === "Fix")!
      .children!.find((n) => n.id === "Implement")!;
    expect(implement.active).toBe(false);
  });

  test("the title threads through both the graph and the no-graph path (the end line reads it)", () => {
    const text = journalText([start(), opened("Implement", ["Fix"], 1500)]);
    expect(buildPlanView(R, WORKFLOW, text, "my-flow").title).toBe("my-flow");
    expect(buildPlanView(R, undefined, text, "my-flow").title).toBe("my-flow");
    expect(buildPlanView(R, WORKFLOW, text).title).toBeUndefined();
  });

  test("a broken workflow definition (duplicate state id) degrades to workflowError, not a throw — crash/current still computed from the journal", () => {
    const text = journalText([
      start(),
      opened("X", ["A"], 1500),
      nodeCrashed("X", ["A"], 1600, CrashKind.Timeout),
    ]);
    expect(() => buildPlanView(R, DUPLICATE_ID_WORKFLOW, text)).not.toThrow();
    const view = buildPlanView(R, DUPLICATE_ID_WORKFLOW, text);
    expect(view.workflowError).toContain("X");
    expect(view.root).toEqual([]);
    expect(view.crash).toEqual({ attempt: 1, reason: CrashKind.Timeout });
  });

  test("no workflow at all (registry entry has no workflowDir): no graph, darkf-only fields still computed", () => {
    const text = journalText([start(), opened("Implement", ["Fix"], 1500)]);
    const view = buildPlanView(R, undefined, text);
    expect(view.workflowError).toBeUndefined();
    expect(view.root).toEqual([]);
    expect(view.current?.state).toBe("Implement");
  });
});

describe("buildTaskListView", () => {
  const TASKS = JSON.stringify({
    id: "x",
    tasks: [
      { id: "T-1", title: "a", status: "done", satisfies: ["REQ-1"], priority: "must" },
      { id: "T-2", title: "b", status: "in-progress", satisfies: ["REQ-2"] },
      { id: "T-3", title: "c", status: "pending" },
      { id: "T-4", title: "d", status: "failed" },
    ],
  });

  test("no file (undefined text): absent — the state that hides the tasks tab", () => {
    expect(buildTaskListView(R, undefined)).toEqual({ runId: R, state: "absent" });
  });

  test("unparseable JSON: invalid, with the parse error", () => {
    const view = buildTaskListView(R, "{not json");
    expect(view.state).toBe("invalid");
    expect(view.state === "invalid" && view.error.length > 0).toBe(true);
  });

  test("valid JSON the validator rejects (bad status union): invalid, with the narrowing error", () => {
    const view = buildTaskListView(
      R,
      JSON.stringify({ id: "x", tasks: [{ id: "T-1", title: "a", status: "archived" }] }),
    );
    expect(view.state).toBe("invalid");
    expect(view.state === "invalid" && view.error).toContain("tasks[0].status");
  });

  test("valid: strict done/total, current straight from the file's in-progress status", () => {
    const view = buildTaskListView(R, TASKS);
    expect(view).toEqual({
      runId: R,
      state: "valid",
      tasks: [
        { id: "T-1", title: "a", status: "done", satisfies: ["REQ-1"], priority: "must" },
        { id: "T-2", title: "b", status: "in-progress", satisfies: ["REQ-2"] },
        { id: "T-3", title: "c", status: "pending" },
        { id: "T-4", title: "d", status: "failed" },
      ],
      done: 1,
      total: 4,
      current: { id: "T-2", title: "b", status: "in-progress", satisfies: ["REQ-2"] },
      stall: null,
    });
  });

  test("valid but ambiguous about the current task: the stall warning surfaces", () => {
    const view = buildTaskListView(
      R,
      JSON.stringify({
        id: "x",
        tasks: [
          { id: "T-1", title: "a", status: "in-progress" },
          { id: "T-2", title: "b", status: "in-progress" },
        ],
      }),
    );
    expect(view.state).toBe("valid");
    expect(view.state === "valid" && view.stall).toContain("2 tasks in-progress");
  });
});
