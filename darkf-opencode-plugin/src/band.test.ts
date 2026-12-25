import { describe, expect, test } from "bun:test";
import { CrashKind, DONE } from "@psimona/darkf/src/core/index.ts";
import type { PlanView, TaskListView } from "./digest.ts";
import type { PickerEntry } from "./locate.ts";
import { SPINNER_FRAMES } from "./spinner.ts";
import type { LiveStore } from "./store.ts";
import { bandStatus, runLine } from "./summary.ts";

function storeWith(
  views: PlanView[],
  picker: PickerEntry[],
  taskViews: TaskListView[] = [],
  lastEnded?: PlanView,
): LiveStore {
  const viewMap = new Map(views.map((v) => [v.runId, v]));
  const taskMap = new Map(taskViews.map((v) => [v.runId, v]));
  return {
    views: () => viewMap,
    taskViews: () => taskMap,
    pickerCandidates: () => picker,
    bindingFor: () => undefined,
    lastEnded: () => lastEnded,
    dismissEnded: () => {},
    // Nonzero on purpose: a band glyph of `SPINNER_FRAMES[0]` then proves
    // the band spins on `spinTick`, not on the poll counter.
    tick: () => 7,
    spinTick: () => 0,
  };
}

function view(
  runId: string,
  current: PlanView["current"],
  extra: Partial<PlanView> = {},
): PlanView {
  return {
    runId,
    root: { id: "w", kind: "composite", children: [] },
    current,
    visits: {},
    ...extra,
  } as unknown as PlanView;
}

function picker(runId: string, active: boolean): PickerEntry {
  return {
    entry: {
      runId,
      startedAt: 0,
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

function liveTasks(
  runId: string,
  current: { id: string; title: string; status: "in-progress" } | null,
  done?: number,
  total?: number,
): TaskListView {
  return {
    runId,
    state: "valid",
    tasks: [],
    done: done ?? 0,
    total: total ?? 0,
    current,
    stall: null,
  };
}

describe("bandStatus", () => {
  test("no active runs — history alone renders nothing", () => {
    const s = storeWith(
      [view("done-1", { state: DONE, phase: "done" })],
      [picker("done-1", false)],
    );
    expect(bandStatus(s)).toBeUndefined();
  });

  test("one live run among finished ones shows that run's node, not a count", () => {
    const s = storeWith(
      [
        view("done-1", { state: DONE, phase: "done" }),
        view("live-1", { state: "impl", phase: "running" }, { runStartedAt: Date.now() - 5_000 }),
      ],
      [picker("done-1", false), picker("live-1", true)],
    );
    const status = bandStatus(s);
    expect(status?.fields).not.toContain("runs active");
    expect(status?.fields.at(-1)).toBe("impl");
  });

  test("a live run spins: the glyph is the tick's spinner frame, one cell wide", () => {
    const s = storeWith(
      [view("live-1", { state: "impl", phase: "running" }, { runStartedAt: Date.now() - 5_000 })],
      [picker("live-1", true)],
    );
    const status = bandStatus(s);
    expect(status?.glyph).toBe(SPINNER_FRAMES[0]);
    expect(status?.glyph).toHaveLength(1);
    expect(status?.tone).toBe("accent");
  });

  test("a live run runs run timer, plan counts, plan title, then the workflow node", () => {
    const s = storeWith(
      [view("live-1", { state: "verify", phase: "running" }, { runStartedAt: Date.now() - 5_000 })],
      [picker("live-1", true)],
      [liveTasks("live-1", { id: "T-2", title: "wire the band", status: "in-progress" }, 3, 9)],
    );
    expect(bandStatus(s)?.fields).toEqual(["5s", "3/9", "wire the band", "verify"]);
  });

  test("the plan speaks only while a task is in-progress — untouched plans contribute nothing", () => {
    const s = storeWith(
      [view("live-1", { state: "verify", phase: "running" }, { runStartedAt: Date.now() - 5_000 })],
      [picker("live-1", true)],
      [liveTasks("live-1", null)],
    );
    expect(bandStatus(s)?.fields).toEqual(["5s", "verify"]);
  });

  test("without a valid task list the fields keep the timer and the node", () => {
    const s = storeWith(
      [view("live-1", { state: "impl", phase: "running" }, { runStartedAt: Date.now() - 5_000 })],
      [picker("live-1", true)],
      [{ runId: "live-1", state: "absent" }],
    );
    expect(bandStatus(s)?.fields).toEqual(["5s", "impl"]);
  });

  test("two active runs count", () => {
    const s = storeWith(
      [view("a", { state: DONE, phase: "done" }), view("b", { state: DONE, phase: "done" })],
      [picker("a", true), picker("b", true)],
    );
    const status = bandStatus(s);
    expect(status?.fields).toEqual(["2 runs"]);
    expect(status?.tone).toBe("accent");
  });

  test("active run with no view yet renders nothing", () => {
    const s = storeWith([], [picker("just-registered", true)]);
    expect(bandStatus(s)).toBeUndefined();
  });

  test("a problem run names the problem in the error tone, with the ✗ glyph", () => {
    const crashed = storeWith(
      [
        view(
          "c",
          { state: "impl", phase: "running" },
          { crash: { attempt: 2, reason: CrashKind.Timeout } },
        ),
      ],
      [picker("c", true)],
    );
    expect(bandStatus(crashed)).toEqual({
      glyph: "✗",
      tone: "error",
      fields: ["crashed", `"timeout" (attempt 2)`],
    });

    const stalled = storeWith(
      [view("s", { state: "impl", phase: "running" }, { stall: "2 tasks in-progress" })],
      [picker("s", true)],
    );
    expect(bandStatus(stalled)?.fields).toEqual(["stalled", "2 tasks in-progress"]);

    const broken = storeWith(
      [view("b", { state: "impl", phase: "running" }, { workflowError: "duplicate state id X" })],
      [picker("b", true)],
    );
    expect(bandStatus(broken)?.fields).toEqual(["workflow error", "duplicate state id X"]);
  });

  test("ended runs show the ✓ verdict, no tone, no details", () => {
    const s = storeWith([view("live-1", { state: DONE, phase: "done" })], [picker("live-1", true)]);
    expect(bandStatus(s)).toEqual({ glyph: "✓", tone: undefined, fields: ["finished"] });
  });

  test("a finished run shows the whole duration, then its title (✓ verdict, no tone)", () => {
    const s = storeWith(
      [
        view("live-1", { state: DONE, phase: "done" }, {
          runtimeMs: 272_000,
          title: "my-flow",
        } as Partial<PlanView>),
      ],
      [picker("live-1", true)],
    );
    expect(bandStatus(s)).toEqual({
      glyph: "✓",
      tone: undefined,
      fields: ["4m32s", "my-flow"],
    });
  });

  test("the run that ended while nothing else is live keeps the line: ✓, duration, title", () => {
    const ended = view("done-1", null, {
      hasBegin: true,
      hasEnd: true,
      runtimeMs: 272_000,
      title: "my-flow",
    } as Partial<PlanView>);
    const s = storeWith([ended], [picker("done-1", false)], [], ended);
    expect(bandStatus(s)).toEqual({
      glyph: "✓",
      tone: undefined,
      fields: ["4m32s", "my-flow"],
      dismissable: true,
    });
  });

  test("a successful end without a readable run-end still shows ✓, duration, title", () => {
    const ended = view("done-1", null, {
      hasBegin: true,
      hasEnd: false,
      runtimeMs: 272_000,
      title: "my-flow",
    } as Partial<PlanView>);
    const s = storeWith([ended], [picker("done-1", false)], [], ended);
    expect(bandStatus(s)).toEqual({
      glyph: "✓",
      tone: undefined,
      fields: ["4m32s", "my-flow"],
      dismissable: true,
    });
  });

  test("a graded failed exit keeps the line as ✗ in the error tone, outcome word last", () => {
    const ended = view("done-1", null, {
      hasBegin: true,
      hasEnd: true,
      endOutcome: "failed",
      runtimeMs: 65_000,
      title: "my-flow",
    } as Partial<PlanView>);
    const s = storeWith([ended], [picker("done-1", false)], [], ended);
    expect(bandStatus(s)).toEqual({
      glyph: "✗",
      tone: "error",
      fields: ["1m5s", "my-flow", "failed exit"],
      dismissable: true,
    });
  });

  test("a live run outranks the kept end line and is never dismissable", () => {
    const ended = view("done-1", null, { hasEnd: true, title: "my-flow" } as Partial<PlanView>);
    const s = storeWith(
      [ended, view("live-1", { state: "impl", phase: "running" }, { runStartedAt: Date.now() })],
      [picker("done-1", false), picker("live-1", true)],
      [],
      ended,
    );
    expect(bandStatus(s)?.glyph).toBe(SPINNER_FRAMES[0]);
    expect(bandStatus(s)?.fields.at(-1)).toBe("impl");
    expect(bandStatus(s)?.dismissable).toBeUndefined();
  });

  test("a retained line still showing a running run is not dismissable", () => {
    const nonFinal = view("orphan-1", { state: "impl", phase: "running" });
    const s = storeWith([nonFinal], [picker("orphan-1", false)], [], nonFinal);
    const status = bandStatus(s);
    expect(status?.fields[0]).toBe("running");
    expect(status?.dismissable).toBeUndefined();
  });

  test("every status the band can show carries a one-cell glyph", () => {
    const statuses = [
      view("live", { state: "impl", phase: "running", startedAt: Date.now() }),
      view("ended", { state: DONE, phase: "done" }),
      view("gone", null),
      view("stuck", { state: "impl", phase: "running" }, { stall: "stalled" }),
      view(
        "crashed",
        { state: "impl", phase: "running" },
        { crash: { attempt: 1, reason: CrashKind.Timeout } },
      ),
    ].flatMap((v) => {
      const s = storeWith([v], [picker(v.runId, true)]);
      return bandStatus(s) ? [bandStatus(s)!.glyph] : [];
    });
    expect(statuses.length).toBe(5);
    for (const glyph of statuses) expect(glyph).toHaveLength(1);
    for (const frame of SPINNER_FRAMES) expect(frame).toHaveLength(1);
  });
});

// A `PlanView` whose signal fields (`stall`/`crash`/`workflowError`) carry
// the given overrides on top of the base `view` shape — `runLine` branches
// on those fields before `current`.
function viewWith(current: PlanView["current"], extra: Partial<PlanView> = {}): PlanView {
  return { ...view("r", current), ...extra } as unknown as PlanView;
}
describe("runLine", () => {
  test("stall maps to blocked with the stall line", () => {
    const line = runLine(
      viewWith(
        { state: "impl", phase: "verify", startedAt: Date.now() - 120_000 },
        {
          stall: "no journal progress for 120s",
        },
      ),
    );
    expect(line.signal).toBe("blocked");
    expect(line.text).toBe("darkf: no journal progress for 120s");
  });

  test("crash maps to blocked with the crash line", () => {
    const line = runLine(viewWith(null, { crash: { reason: CrashKind.RunnerError, attempt: 2 } }));
    expect(line.signal).toBe("blocked");
    expect(line.text).toBe('darkf: crashed — "runner-error" (attempt 2)');
  });

  test("workflow error maps to blocked with the error line", () => {
    const line = runLine(viewWith(null, { workflowError: 'unknown state "foo"' }));
    expect(line.signal).toBe("blocked");
    expect(line.text).toBe('darkf: workflow definition error — unknown state "foo"');
  });

  test("running state maps to working with the elapsed line", () => {
    // The line shows the run's total (`runtimeMs` — deterministic), never
    // the current node's dwell.
    const line = runLine(viewWith({ state: "impl", phase: "verify" }, { runtimeMs: 65_000 }));
    expect(line.signal).toBe("working");
    expect(line.text).toMatch(/^darkf: impl \(verify, 1m5s\)$/);
  });

  test("no journal yet maps to working with the starting line", () => {
    const line = runLine(viewWith(null));
    expect(line.signal).toBe("working");
    expect(line.text).toBe("darkf: starting…");
  });

  test("DONE maps to working with the finished line", () => {
    const line = runLine(viewWith({ state: DONE, phase: "done" }));
    expect(line.signal).toBe("working");
    expect(line.text).toBe("darkf: finished");
  });

  test("DONE with duration and title maps to the checkmark end line", () => {
    const line = runLine(
      viewWith({ state: DONE, phase: "done" }, { runtimeMs: 272_000, title: "my-flow" }),
    );
    expect(line.signal).toBe("working");
    expect(line.text).toBe("darkf: ✓ 4m32s · my-flow");
  });
});
