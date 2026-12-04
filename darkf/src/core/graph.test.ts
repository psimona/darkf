import { expect, test } from "bun:test";
import { okOutputType } from "../test/ok-output.ts";
import { buildRegistry, validateWorkflow } from "./graph.ts";
import { DONE, EXIT, FAILED, type OutputSchema, type WorkflowDef } from "./types.ts";

function registryFor(workflow: WorkflowDef) {
  return buildRegistry(workflow);
}

test("reports no errors for a well-formed workflow", () => {
  const workflow: WorkflowDef = {
    initial: "A",
    states: {
      A: { type: "script", file: "a.ts", next: "B" },
      B: {
        type: "agent",
        outputType: okOutputType,
        agent: { model: "m" },
        prompt: "b",
        on: { ok: DONE, bad: FAILED },
      },
    },
  };

  expect(validateWorkflow(registryFor(workflow), workflow)).toEqual([]);
});

test("flags an unresolved top-level initial, with from: null", () => {
  const workflow: WorkflowDef = {
    initial: "Nope",
    states: { A: { type: "script", file: "a.ts", next: DONE } },
  };

  expect(validateWorkflow(registryFor(workflow), workflow)).toEqual([
    { kind: "unresolved-target", from: null, target: "Nope" },
  ]);
});

test("flags an unresolved leaf on/next target", () => {
  const workflow: WorkflowDef = {
    initial: "A",
    states: { A: { type: "script", file: "a.ts", on: { ok: "Missing" }, next: "AlsoMissing" } },
  };

  expect(validateWorkflow(registryFor(workflow), workflow)).toEqual([
    { kind: "unresolved-target", from: "A", target: "Missing" },
    { kind: "unresolved-target", from: "A", target: "AlsoMissing" },
  ]);
});

test("flags an unresolved composite initial", () => {
  const workflow: WorkflowDef = {
    initial: "Outer",
    states: {
      Outer: { initial: "Missing", states: { Leaf: { type: "script", file: "l.ts", next: DONE } } },
    },
  };

  expect(validateWorkflow(registryFor(workflow), workflow)).toEqual([
    { kind: "unresolved-target", from: "Outer", target: "Missing" },
  ]);
});

test("DONE/FAILED/deprecated-EXIT-alias are valid leaf on/next targets", () => {
  const workflow: WorkflowDef = {
    initial: "A",
    states: {
      A: { type: "script", file: "a.ts", on: { ok: DONE, bad: FAILED, legacy: EXIT } },
    },
  };

  expect(validateWorkflow(registryFor(workflow), workflow)).toEqual([]);
});

test("DONE/FAILED are never valid as a top-level initial", () => {
  const states: WorkflowDef["states"] = { A: { type: "script", file: "a.ts", next: DONE } };

  expect(
    validateWorkflow(registryFor({ initial: DONE, states }), { initial: DONE, states }),
  ).toEqual([{ kind: "unresolved-target", from: null, target: DONE }]);
  expect(
    validateWorkflow(registryFor({ initial: FAILED, states }), { initial: FAILED, states }),
  ).toEqual([{ kind: "unresolved-target", from: null, target: FAILED }]);
});

test("DONE/FAILED are never valid as a composite initial", () => {
  const workflow: WorkflowDef = {
    initial: "Outer",
    states: {
      Outer: { initial: FAILED, states: { Leaf: { type: "script", file: "l.ts", next: DONE } } },
    },
  };

  expect(validateWorkflow(registryFor(workflow), workflow)).toEqual([
    { kind: "unresolved-target", from: "Outer", target: FAILED },
  ]);
});

test("flags a dead-end leaf with neither on nor next", () => {
  const workflow: WorkflowDef = {
    initial: "A",
    states: { A: { type: "script", file: "a.ts" } },
  };

  expect(validateWorkflow(registryFor(workflow), workflow)).toEqual([
    { kind: "dead-end-leaf", state: "A" },
  ]);
});

test("an empty on map with no next is still a dead-end leaf", () => {
  const workflow: WorkflowDef = {
    initial: "A",
    states: { A: { type: "script", file: "a.ts", on: {} } },
  };

  expect(validateWorkflow(registryFor(workflow), workflow)).toEqual([
    { kind: "dead-end-leaf", state: "A" },
  ]);
});

test("finds a two-composite initial cycle exactly once, regardless of which feeder it's discovered from", () => {
  const workflow: WorkflowDef = {
    initial: "A",
    states: {
      A: { initial: "B", states: { LeafA: { type: "script", file: "l.ts", next: DONE } } },
      B: { initial: "A", states: { LeafB: { type: "script", file: "l.ts", next: DONE } } },
    },
  };

  expect(validateWorkflow(registryFor(workflow), workflow)).toEqual([
    { kind: "initial-cycle", cycle: ["A", "B"] },
  ]);
});

test("finds a self-referential composite initial cycle", () => {
  const workflow: WorkflowDef = {
    initial: "A",
    states: { A: { initial: "A", states: { Leaf: { type: "script", file: "l.ts", next: DONE } } } },
  };

  expect(validateWorkflow(registryFor(workflow), workflow)).toEqual([
    { kind: "initial-cycle", cycle: ["A"] },
  ]);
});

test("a cycle mid-chain that resolves to an unresolved id reports unresolved-target, not a cycle", () => {
  const workflow: WorkflowDef = {
    initial: "A",
    states: {
      A: { initial: "B", states: { LeafA: { type: "script", file: "l.ts", next: DONE } } },
      B: { initial: "Missing", states: { LeafB: { type: "script", file: "l.ts", next: DONE } } },
    },
  };

  expect(validateWorkflow(registryFor(workflow), workflow)).toEqual([
    { kind: "unresolved-target", from: "B", target: "Missing" },
  ]);
});

test("collects every problem in one pass instead of stopping at the first", () => {
  const workflow: WorkflowDef = {
    initial: "A",
    states: {
      A: { type: "script", file: "a.ts", next: "Missing1" },
      B: { type: "script", file: "b.ts" }, // dead-end
      Loop: { initial: "Loop", states: { Leaf: { type: "script", file: "l.ts", next: DONE } } },
    },
  };

  const errors = validateWorkflow(registryFor(workflow), workflow);
  expect(errors).toEqual(
    expect.arrayContaining([
      { kind: "unresolved-target", from: "A", target: "Missing1" },
      { kind: "dead-end-leaf", state: "B" },
      { kind: "initial-cycle", cycle: ["Loop"] },
    ]),
  );
  expect(errors.length).toBe(3);
});

const runnerWorkflow: WorkflowDef = {
  initial: "Group",
  states: {
    Group: {
      initial: "Named",
      states: {
        Named: {
          type: "agent",
          outputType: okOutputType,
          agent: { model: "m" },
          prompt: "p",
          runner: "other",
          next: "Bare",
        },
      },
      next: DONE,
    },
    Bare: {
      type: "agent",
      outputType: okOutputType,
      agent: { model: "m" },
      prompt: "p",
      next: "Script",
    },
    Script: { type: "script", file: "a.ts", next: DONE },
  },
};

function runnerErrors(names: string[], hasDefault: boolean, workflow = runnerWorkflow) {
  return validateWorkflow(registryFor(workflow), workflow, { names, hasDefault });
}

test("accepts agent states that each resolve to a runner", () => {
  expect(runnerErrors(["other"], true)).toEqual([]);
});

test("flags an unregistered runner name, with the known names", () => {
  expect(runnerErrors(["a", "b"], true)).toEqual([
    { kind: "unknown-runner", state: "Named", runner: "other", known: ["a", "b"] },
  ]);
});

test("flags a state naming no runner when there is no default, ignoring scripts", () => {
  expect(runnerErrors(["other"], false)).toEqual([{ kind: "missing-runner", state: "Bare" }]);
});

test("needs no default when every agent state names a registered runner", () => {
  const workflow: WorkflowDef = {
    initial: "A",
    states: {
      A: {
        type: "agent",
        outputType: okOutputType,
        agent: { model: "m" },
        prompt: "p",
        runner: "other",
        next: DONE,
      },
    },
  };

  expect(runnerErrors(["other"], false, workflow)).toEqual([]);
});

test("reports an inherited object key such as toString as unknown", () => {
  const workflow: WorkflowDef = {
    initial: "A",
    states: {
      A: {
        type: "agent",
        outputType: okOutputType,
        agent: { model: "m" },
        prompt: "p",
        runner: "toString",
        next: DONE,
      },
    },
  };

  expect(runnerErrors([], true, workflow)).toEqual([
    { kind: "unknown-runner", state: "A", runner: "toString", known: [] },
  ]);
});

test("skips the runner checks without the runners argument", () => {
  expect(validateWorkflow(registryFor(runnerWorkflow), runnerWorkflow)).toEqual([]);
});

function modelErrors(workflow: WorkflowDef) {
  return validateWorkflow(registryFor(workflow), workflow);
}

test("flags every agent state without a non-empty string model, ignoring scripts", () => {
  const workflow: WorkflowDef = {
    initial: "Group",
    states: {
      Group: {
        initial: "Bare",
        states: { Bare: { type: "agent", outputType: okOutputType, prompt: "p", next: "Empty" } },
        next: DONE,
      },
      Empty: {
        type: "agent",
        outputType: okOutputType,
        prompt: "p",
        agent: { model: "" },
        next: "NotString",
      },
      NotString: {
        type: "agent",
        outputType: okOutputType,
        prompt: "p",
        agent: { model: 7 },
        next: "Pinned",
      },
      Pinned: {
        type: "agent",
        outputType: okOutputType,
        prompt: "p",
        agent: { model: "m" },
        next: "Script",
      },
      Script: { type: "script", file: "a.ts", next: DONE },
    },
  };

  expect(modelErrors(workflow)).toEqual([
    { kind: "missing-model", state: "Bare" },
    { kind: "missing-model", state: "Empty" },
    { kind: "missing-model", state: "NotString" },
  ]);
});

test("takes the model from the default bag for default-runner states only", () => {
  const workflow: WorkflowDef = {
    initial: "Inherit",
    agent: { model: "m" },
    states: {
      Inherit: {
        type: "agent",
        outputType: okOutputType,
        prompt: "p",
        agent: { auto: true },
        next: "Cleared",
      },
      Cleared: {
        type: "agent",
        outputType: okOutputType,
        prompt: "p",
        agent: { model: undefined },
        next: "Named",
      },
      Named: { type: "agent", outputType: okOutputType, prompt: "p", runner: "other", next: DONE },
    },
  };

  expect(modelErrors(workflow)).toEqual([
    { kind: "missing-model", state: "Cleared" },
    { kind: "missing-model", state: "Named" },
  ]);
});

// --- mandatory outputType on agent leaves (docs/specs/_built/mandatory-agent-output-types/) ---

function outputTypeErrors(workflow: WorkflowDef) {
  return validateWorkflow(registryFor(workflow), workflow);
}

test("flags an agent leaf without an outputType, ignoring scripts", () => {
  const workflow: WorkflowDef = {
    initial: "Script",
    states: {
      Script: { type: "script", file: "a.ts", next: "Bare" },
      Bare: { type: "agent", agent: { model: "m" }, prompt: "p", next: DONE },
    },
  };

  expect(outputTypeErrors(workflow)).toEqual([{ kind: "missing-output-type", state: "Bare" }]);
});

test("flags an outputType that is not an object with a safeParse function", () => {
  const malformed = (value: unknown) => value as OutputSchema;
  const workflow: WorkflowDef = {
    initial: "NotAnObject",
    states: {
      NotAnObject: {
        type: "agent",
        agent: { model: "m" },
        prompt: "p",
        outputType: malformed("schema"),
        next: "NoSafeParse",
      },
      NoSafeParse: {
        type: "agent",
        agent: { model: "m" },
        prompt: "p",
        outputType: malformed({}),
        next: DONE,
      },
    },
  };

  expect(outputTypeErrors(workflow)).toEqual([
    { kind: "missing-output-type", state: "NotAnObject" },
    { kind: "missing-output-type", state: "NoSafeParse" },
  ]);
});

test("flags an agent leaf nested in a composite", () => {
  const workflow: WorkflowDef = {
    initial: "Outer",
    states: {
      Outer: {
        initial: "Bare",
        states: { Bare: { type: "agent", agent: { model: "m" }, prompt: "p", next: DONE } },
        next: DONE,
      },
    },
  };

  expect(outputTypeErrors(workflow)).toEqual([{ kind: "missing-output-type", state: "Bare" }]);
});

test("collects every agent leaf without an outputType in one pass", () => {
  const workflow: WorkflowDef = {
    initial: "A",
    states: {
      A: { type: "agent", agent: { model: "m" }, prompt: "p", next: "B" },
      B: { type: "agent", agent: { model: "m" }, prompt: "p", next: "Script" },
      Script: { type: "script", file: "a.ts", next: DONE },
    },
  };

  expect(outputTypeErrors(workflow)).toEqual([
    { kind: "missing-output-type", state: "A" },
    { kind: "missing-output-type", state: "B" },
  ]);
});
