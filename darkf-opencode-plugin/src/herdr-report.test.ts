import { describe, expect, test } from "bun:test";
import { CrashKind } from "@psimona/darkf/src/core/index.ts";
import type { PlanView } from "./digest.ts";
import { herdrReport } from "./herdr-report.ts";

// A minimal `PlanView`: only the fields `herdrReport` reads (through
// `runLine`: `workflowError`/`stall`/`crash` first, then `current`). Same
// cast style as band.test.ts, so both suites feed identical view shapes.
function view(current: PlanView["current"], extra: Partial<PlanView> = {}, runId = "r"): PlanView {
  return {
    runId,
    root: [],
    current,
    crash: undefined,
    stall: null,
    ...extra,
  } as unknown as PlanView;
}

function views(...vs: PlanView[]): ReadonlyMap<string, PlanView> {
  return new Map(vs.map((v) => [v.runId, v]));
}

describe("herdrReport — live runs", () => {
  test("one live run reports that run's line as working (REQ-1, REQ-2)", () => {
    // The line shows the run's total (`runtimeMs` — deterministic), never
    // the current node's dwell.
    const report = herdrReport(
      views(view({ state: "impl", phase: "verify" }, { runtimeMs: 65_000 })),
      ["r"],
      [],
    );
    expect(report?.state).toBe("working");
    expect(report?.text).toMatch(/^darkf: impl \(verify, 1m5s\)$/);
  });

  test("a stall maps the live run to blocked (REQ-2)", () => {
    const report = herdrReport(
      views(view({ state: "impl", phase: "verify" }, { stall: "no journal progress for 120s" })),
      ["r"],
      [],
    );
    expect(report).toEqual({ state: "blocked", text: "darkf: no journal progress for 120s" });
  });

  test("a crash maps the live run to blocked (REQ-2)", () => {
    const report = herdrReport(
      views(view(null, { crash: { reason: CrashKind.RunnerError, attempt: 2 } })),
      ["r"],
      [],
    );
    expect(report).toEqual({
      state: "blocked",
      text: 'darkf: crashed — "runner-error" (attempt 2)',
    });
  });

  test("a workflow error maps the live run to blocked (REQ-2)", () => {
    const report = herdrReport(
      views(view(null, { workflowError: 'unknown state "foo"' })),
      ["r"],
      [],
    );
    expect(report).toEqual({
      state: "blocked",
      text: 'darkf: workflow definition error — unknown state "foo"',
    });
  });

  test("two live runs with one stalled report blocked with the count (REQ-7)", () => {
    const report = herdrReport(
      views(view(null, {}, "a"), view(null, { stall: "no journal progress for 200s" }, "b")),
      ["a", "b"],
      [],
    );
    expect(report).toEqual({ state: "blocked", text: "2 darkf runs active" });
  });

  test("two live runs with a crash report blocked with the count (REQ-7)", () => {
    const report = herdrReport(
      views(
        view(null, { crash: { reason: CrashKind.Timeout, attempt: 1 } }, "a"),
        view(null, { workflowError: "bad" }, "b"),
      ),
      ["a", "b"],
      [],
    );
    expect(report).toEqual({ state: "blocked", text: "2 darkf runs active" });
  });

  test("healthy live runs report working with the count (REQ-7)", () => {
    const report = herdrReport(
      views(
        view({ state: "impl", phase: "run" }, {}, "a"),
        view(null, {}, "b"),
        view(null, {}, "c"),
      ),
      ["a", "b", "c"],
      [],
    );
    expect(report).toEqual({ state: "working", text: "3 darkf runs active" });
  });

  test("a live run wins over an ended one (REQ-7)", () => {
    const report = herdrReport(
      views(view(null, {}, "a"), view({ state: "impl", phase: "run" }, {}, "b")),
      ["b"],
      ["a"],
    );
    expect(report).toEqual({ state: "working", text: "darkf: impl (run)" });
  });

  test("a live run with no view yet reports none, like the band's empty line", () => {
    expect(herdrReport(new Map(), ["just-registered"], [])).toBeNull();
  });

  test("a missing view among several live runs stays working with the count", () => {
    const report = herdrReport(views(view(null, {}, "a")), ["a", "b"], []);
    expect(report).toEqual({ state: "working", text: "2 darkf runs active" });
  });
});

describe("herdrReport — end of a run", () => {
  test("a run that exits reports idle once with darkf: finished (REQ-8)", () => {
    const report = herdrReport(views(view(null)), [], ["r"]);
    expect(report).toEqual({ state: "idle", text: "darkf: finished" });
  });

  test("the end state is read once — the next tick has no previous ids (REQ-8)", () => {
    expect(herdrReport(views(view(null)), [], [])).toBeNull();
  });

  test("a run that crashes reports blocked with the failure text (REQ-9)", () => {
    const report = herdrReport(
      views(view(null, { crash: { reason: CrashKind.MaxSteps, attempt: 3 } })),
      [],
      ["r"],
    );
    expect(report).toEqual({ state: "blocked", text: 'darkf: crashed — "max-steps" (attempt 3)' });
  });

  test("a failed exit reports blocked with the outcome as the failure text (REQ-9)", () => {
    const report = herdrReport(views(view(null, { endOutcome: "failed" })), [], ["r"]);
    expect(report).toEqual({ state: "blocked", text: "darkf: failed exit" });
  });

  test("a guard crash — run-end crashed, no crash record — reports blocked (REQ-9)", () => {
    const report = herdrReport(views(view(null, { endOutcome: "crashed" })), [], ["r"]);
    expect(report).toEqual({ state: "blocked", text: "darkf: crashed" });
  });

  test("a succeeded end still reports idle with darkf: finished (REQ-8)", () => {
    const report = herdrReport(views(view(null, { endOutcome: "succeeded" })), [], ["r"]);
    expect(report).toEqual({ state: "idle", text: "darkf: finished" });
  });

  test("a succeeded end reports idle with the checkmark line: duration, then title (REQ-8)", () => {
    const report = herdrReport(
      views(view(null, { endOutcome: "succeeded", runtimeMs: 272_000, title: "my-flow" })),
      [],
      ["r"],
    );
    expect(report).toEqual({ state: "idle", text: "darkf: ✓ 4m32s · my-flow" });
  });

  test("a workflow error at the end reports blocked with the failure text (REQ-9)", () => {
    const report = herdrReport(views(view(null, { workflowError: "broken" })), [], ["r"]);
    expect(report).toEqual({
      state: "blocked",
      text: "darkf: workflow definition error — broken",
    });
  });

  test("failure beats success among several ended runs (REQ-9 over REQ-8)", () => {
    const report = herdrReport(
      views(
        view(null, {}, "a"),
        view(null, { crash: { reason: CrashKind.RunnerError, attempt: 1 } }, "b"),
      ),
      [],
      ["a", "b"],
    );
    expect(report?.state).toBe("blocked");
    expect(report?.text).toBe('darkf: crashed — "runner-error" (attempt 1)');
  });

  test("a failed exit beats a succeeded end among several ended runs (REQ-9 over REQ-8)", () => {
    const report = herdrReport(
      views(
        view(null, { endOutcome: "succeeded" }, "a"),
        view(null, { endOutcome: "failed" }, "b"),
      ),
      [],
      ["a", "b"],
    );
    expect(report).toEqual({ state: "blocked", text: "darkf: failed exit" });
  });

  test("nothing was ever live — no report even with finished views (REQ-6)", () => {
    expect(herdrReport(views(view(null)), [], [])).toBeNull();
  });

  test("an ended run whose view is gone reports none", () => {
    expect(herdrReport(new Map(), [], ["gone"])).toBeNull();
  });

  test("an end view whose journal still holds an open dispatch reports none (no invented text, D-5)", () => {
    expect(herdrReport(views(view({ state: "impl", phase: "run" })), [], ["r"])).toBeNull();
  });
});

test("every reported state is one herdr 0.9.5 accepts (CON-1)", () => {
  const reports = [
    // working shapes
    herdrReport(views(view(null)), ["r"], []),
    herdrReport(views(view({ state: "impl", phase: "verify" })), ["r"], []),
    herdrReport(views(view(null, {}, "a"), view(null, {}, "b")), ["a", "b"], []),
    // blocked shapes
    herdrReport(views(view(null, { stall: "s" })), ["r"], []),
    herdrReport(
      views(view(null, { crash: { reason: CrashKind.RunnerError, attempt: 1 } })),
      ["r"],
      [],
    ),
    herdrReport(views(view(null, { workflowError: "e" })), ["r"], []),
    herdrReport(views(view(null, { endOutcome: "failed" })), [], ["r"]),
    herdrReport(views(view(null, { endOutcome: "crashed" })), [], ["r"]),
    herdrReport(views(view(null, { stall: "s" }, "a"), view(null, {}, "b")), ["a", "b"], ["c"]),
    // idle shapes
    herdrReport(views(view(null)), [], ["r"]),
    herdrReport(views(view(null, { endOutcome: "succeeded" })), [], ["r"]),
  ];
  const accepted = new Set(["idle", "working", "blocked"]);
  for (const report of reports) {
    expect(report).not.toBeNull();
    expect(accepted.has(report!.state)).toBe(true);
    expect(report!.text.length).toBeGreaterThan(0);
  }
});
