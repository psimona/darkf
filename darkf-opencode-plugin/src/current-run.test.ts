import { describe, expect, test } from "bun:test";
import { homedir } from "node:os";
import { join } from "node:path";
import {
  formatPlanCount,
  panelCrumbs,
  panelLabel,
  planBarWidth,
  planListModel,
  promptPreview,
  reflowPrompt,
  runCardRows,
  runPanelList,
  scriptFileLabel,
  selectCurrentRunId,
  workflowFileLabel,
} from "./current-run.tsx";
import type { PlanView, TaskListView } from "./digest.ts";
import type { PickerEntry, RunBinding } from "./locate.ts";
import type { LiveStore } from "./store.ts";

function storeWith(options: {
  picker?: PickerEntry[];
  bindings?: RunBinding[];
  lastEnded?: PlanView;
}): LiveStore {
  const views = new Map<string, PlanView>();
  for (const candidate of options.picker ?? []) {
    views.set(candidate.entry.runId, { runId: candidate.entry.runId } as PlanView);
  }
  if (options.lastEnded !== undefined) views.set(options.lastEnded.runId, options.lastEnded);
  const bindings = new Map((options.bindings ?? []).map((binding) => [binding.runId, binding]));
  return {
    views: () => views,
    taskViews: () => new Map(),
    pickerCandidates: () => options.picker ?? [],
    bindingFor: (runId: string) => bindings.get(runId),
    tick: () => 0,
    spinTick: () => 0,
    lastEnded: () => options.lastEnded,
    dismissEnded: () => {},
  };
}

function pick(runId: string, startedAt: number, active: boolean): PickerEntry {
  return {
    entry: {
      runId,
      startedAt,
      pid: 0,
      cwd: "/p",
      gitRoot: "/p",
      workflowDir: "/p/wf",
      schemaVersion: 1,
      status: "running",
    } as PickerEntry["entry"],
    active,
  };
}

function runEntry(overrides: Partial<PickerEntry["entry"]> = {}): PickerEntry["entry"] {
  return {
    schemaVersion: 1,
    runId: "run-1",
    pid: 0,
    cwd: "/repo",
    gitRoot: "/repo",
    workflowDir: "/repo/darkf/workflows/demo",
    startedAt: new Date(2026, 10, 18, 14, 30, 5).getTime(),
    message: "input text",
    status: "running",
    finishedAt: null,
    ...overrides,
  } as PickerEntry["entry"];
}

function planView(overrides: Partial<PlanView> = {}): PlanView {
  return {
    runId: "run-1",
    root: [],
    current: null,
    crash: undefined,
    stall: null,
    hasBegin: true,
    hasEnd: false,
    runtimeMs: null,
    ...overrides,
  } as PlanView;
}

describe("workflowFileLabel", () => {
  test("workflow.ts relative to the project/git root", () => {
    expect(workflowFileLabel(runEntry())).toBe("darkf/workflows/demo/workflow.ts");
  });

  test("home workflows use a ~ path; other external paths stay absolute", () => {
    expect(
      workflowFileLabel(
        runEntry({ workflowDir: join(homedir(), ".opencode", "skills", "spec", "workflow") }),
      ),
    ).toBe("~/.opencode/skills/spec/workflow/workflow.ts");
    expect(workflowFileLabel(runEntry({ workflowDir: "/opt/workflows/demo" }))).toBe(
      "/opt/workflows/demo/workflow.ts",
    );
  });
});

describe("scriptFileLabel and promptPreview", () => {
  test("script paths resolve under the workflow scripts folder, relative to the root", () => {
    expect(scriptFileLabel(runEntry(), "verify.ts")).toBe("darkf/workflows/demo/scripts/verify.ts");
    expect(scriptFileLabel(undefined, "verify.ts")).toBe("verify.ts");
  });

  test("promptPreview flows the whole prompt onto one line and appends ... when cut", () => {
    expect(promptPreview("  one\n  two\nthree")).toBe("one two three");
    expect(promptPreview("You are a gate. There is no browser or\ndev server.\n\nMore")).toBe(
      "You are a gate. There is no browser or dev server. More",
    );
    const long = `${"word ".repeat(50)}tail`;
    const preview = promptPreview(long);
    expect(preview?.endsWith("...")).toBe(true);
    expect(preview!.length).toBeLessThanOrEqual(163);
    expect(preview).not.toContain("tail");
    expect(promptPreview("\n\n  ")).toBeUndefined();
    expect(promptPreview(undefined)).toBeUndefined();
  });

  test("reflowPrompt joins prose wraps and list continuations, keeps blocks and fences", () => {
    const prompt = [
      "You are a gate. There is no browser or",
      "dev server.",
      "",
      "Steps:",
      "1. Read the prd fully. If it does not",
      "   exist, emit nothing.",
      "2. Cross-check every paragraph.",
      "",
      "Do NOT commit.",
      "",
      "```json",
      '{"a": 1,',
      ' "b": 2}',
      "```",
    ].join("\n");
    expect(reflowPrompt(prompt)).toBe(
      [
        "You are a gate. There is no browser or dev server.",
        "",
        "Steps:",
        "1. Read the prd fully. If it does not exist, emit nothing.",
        "2. Cross-check every paragraph.",
        "",
        "Do NOT commit.",
        "",
        "```json",
        '{"a": 1,',
        ' "b": 2}',
        "```",
      ].join("\n"),
    );
  });
});

describe("panel labels and breadcrumb trail", () => {
  test("run trail is the run overview, and a detail adds the panel label", () => {
    expect(panelCrumbs(undefined)).toEqual(["run"]);
    expect(panelCrumbs("workflow")).toEqual(["run", "workflow"]);
    expect(panelCrumbs("node")).toEqual(["run", "current node"]);
    expect(panelCrumbs("plan")).toEqual(["run", "plan"]);
    expect(panelLabel("node")).toBe("current node");
  });
});

describe("runPanelList", () => {
  test("loading a view offers only the workflow panel", () => {
    expect(runPanelList(undefined)).toEqual(["workflow"]);
  });

  test("a run with a current node offers workflow, current node, and plan", () => {
    const view = planView({
      current: { state: "Plan", phase: "running" } as PlanView["current"],
      root: [
        {
          id: "Plan",
          kind: "agent",
          active: true,
          isCurrentLeaf: true,
          visits: 1,
          prompt: "do the work",
        },
      ],
    });
    expect(runPanelList(view)).toEqual(["workflow", "node", "plan"]);
  });

  test("a finished run omits the current node panel", () => {
    const view = planView({ current: null, hasEnd: true });
    expect(runPanelList(view)).toEqual(["workflow", "plan"]);
  });
});

describe("runCardRows", () => {
  test("live run: ordered metadata rows, empty end cells, computed elapsed", () => {
    const startedAt = new Date(2026, 10, 18, 14, 30, 5).getTime();
    const now = new Date(2026, 10, 18, 14, 35, 5).getTime();
    const rows = runCardRows({
      entry: runEntry({ startedAt }),
      view: planView({
        runStartedAt: startedAt,
        title: "Demo run",
        current: { state: "Plan", phase: "running" },
      }),
      now,
    });
    expect(rows).toEqual([
      { label: "workflow", value: "darkf/workflows/demo/workflow.ts" },
      { label: "title", value: "Demo run" },
      { label: "started", value: "2026-11-18 14:30 · 5m" },
      { label: "ended", value: "" },
      { label: "input", value: "input text" },
    ]);
  });

  test("ended run: elapsed on the started row, ended timestamp and time since ended in one row", () => {
    const endedAt = new Date(2026, 10, 18, 14, 32, 5).getTime();
    const now = new Date(2026, 10, 18, 14, 35, 5).getTime();
    const rows = runCardRows({
      entry: runEntry({ finishedAt: endedAt }),
      view: planView({ hasEnd: true, runtimeMs: 120_000, title: "Demo run" }),
      now,
    });
    expect(rows[2]).toEqual({ label: "started", value: "2026-11-18 14:30 · 2m" });
    expect(rows[3]).toEqual({ label: "ended", value: "2026-11-18 14:32 · 3m ago" });
    expect(rows).toHaveLength(5);
  });

  test("no active run: same rows with empty values", () => {
    expect(runCardRows({}).map((row) => row.value)).toEqual(["", "", "", "", ""]);
  });
});

function taskViewWith(
  tasks: Array<{
    id: string;
    title: string;
    status: "pending" | "in-progress" | "done" | "failed";
  }>,
): TaskListView {
  const current = tasks.find((task) => task.status === "in-progress") ?? null;
  return {
    runId: "run-1",
    state: "valid",
    tasks,
    done: tasks.filter((task) => task.status === "done").length,
    total: tasks.length,
    current,
    stall: null,
  };
}

describe("formatPlanCount", () => {
  test("formats counts as at least two digits", () => {
    expect(formatPlanCount(1)).toBe("01");
    expect(formatPlanCount(38)).toBe("38");
    expect(formatPlanCount(100)).toBe("100");
  });
});

describe("planListModel", () => {
  test("collapses done tasks and numbers the next five unfinished tasks from x+1", () => {
    const model = planListModel(
      taskViewWith([
        { id: "T-1", title: "done one", status: "done" },
        { id: "T-2", title: "done two", status: "done" },
        { id: "T-3", title: "current task", status: "in-progress" },
        { id: "T-4", title: "failed task", status: "failed" },
        { id: "T-5", title: "next one", status: "pending" },
        { id: "T-6", title: "next two", status: "pending" },
        { id: "T-7", title: "next three", status: "pending" },
        { id: "T-8", title: "later one", status: "pending" },
        { id: "T-9", title: "later two", status: "pending" },
      ]),
    );
    expect(model).toEqual({
      doneCount: 2,
      toGo: 2,
      rows: [
        { number: "03", id: "T-3", title: "current task", status: "in-progress" },
        { number: "04", id: "T-4", title: "failed task", status: "failed" },
        { number: "05", id: "T-5", title: "next one", status: "pending" },
        { number: "06", id: "T-6", title: "next two", status: "pending" },
        { number: "07", id: "T-7", title: "next three", status: "pending" },
      ],
    });
  });

  test("toGo counts only unfinished tasks beyond the shown rows", () => {
    const model = planListModel(
      taskViewWith([
        { id: "T-1", title: "done", status: "done" },
        { id: "T-2", title: "a", status: "pending" },
        { id: "T-3", title: "b", status: "pending" },
        { id: "T-4", title: "c", status: "pending" },
        { id: "T-5", title: "d", status: "pending" },
        { id: "T-6", title: "e", status: "pending" },
      ]),
    );
    expect(model?.rows).toHaveLength(5);
    expect(model?.toGo).toBe(0);
  });

  test("absent and invalid task lists produce no plan model", () => {
    expect(planListModel(undefined)).toBeUndefined();
    expect(planListModel({ runId: "run-1", state: "absent" })).toBeUndefined();
    expect(planListModel({ runId: "run-1", state: "invalid", error: "bad" })).toBeUndefined();
  });
});

describe("planBarWidth", () => {
  test("fills the inner box width and never collapses below one cell", () => {
    expect(planBarWidth(120)).toBe(107);
    expect(planBarWidth(20)).toBe(7);
    expect(planBarWidth(5)).toBe(1);
  });
});

describe("selectCurrentRunId", () => {
  test("an active run bound to the panel session wins over a newer active run", () => {
    const store = storeWith({
      picker: [pick("newer", 20, true), pick("bound", 10, true)],
      bindings: [{ runId: "bound", gitRoot: "/p", sessionID: "ses-1" }],
    });
    expect(selectCurrentRunId(store, "ses-1")).toBe("bound");
  });

  test("the requested live run wins when it is active", () => {
    const store = storeWith({
      picker: [pick("newer", 20, true), pick("requested", 10, true)],
    });
    expect(selectCurrentRunId(store, "ses-1", "requested")).toBe("requested");
  });

  test("several live runs with none bound return no direct selection", () => {
    const store = storeWith({
      picker: [pick("newer", 20, true), pick("older", 10, true)],
    });
    expect(selectCurrentRunId(store, "ses-1")).toBeUndefined();
  });

  test("one live run opens directly", () => {
    const store = storeWith({ picker: [pick("only", 10, true)] });
    expect(selectCurrentRunId(store, "ses-1")).toBe("only");
  });

  test("with nothing active, the retained ended run is shown until dismissed", () => {
    const ended = { runId: "ended" } as PlanView;
    expect(selectCurrentRunId(storeWith({ lastEnded: ended }), "ses-1")).toBe("ended");
    expect(selectCurrentRunId(storeWith({}), "ses-1")).toBeUndefined();
  });
});
