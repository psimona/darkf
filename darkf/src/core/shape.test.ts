import { describe, expect, test } from "bun:test";
import type { ShapeNode, ShapeTransition, WorkflowShape } from "./shape.ts";
import { toWorkflowShape } from "./shape.ts";
import { DONE, FAILED, type StateDef, type WorkflowDef } from "./types.ts";

// The flow of a workflow: nodes, nesting and transitions by event. No prompt,
// no script file, no model and no engine setting (REQ-4) — a visualizer draws
// the flow of the workflow from the shape in `workflow-start` alone.

describe("ShapeNode.kind", () => {
  test("is closed: agent, script and composite, and no other", () => {
    // This table fails to compile when `kind` grows a member it does not hold,
    // or the table names a member `kind` does not hold.
    const labelOf: Record<ShapeNode["kind"], string> = {
      agent: "an agent leaf",
      script: "a script leaf",
      composite: "an organizational composite",
    };
    expect(Object.keys(labelOf).sort()).toEqual(["agent", "composite", "script"]);
  });
});

describe("ShapeTransition", () => {
  test("carries a required target and an optional event", () => {
    // An `on` edge: the event names the transition.
    const byEvent: ShapeTransition = { event: "approved", target: "merge" };
    // A `next` edge: no event.
    const next: ShapeTransition = { target: "review" };
    // The sentinels are valid targets — the same notation `mermaid.ts`
    // special-cases.
    const done: ShapeTransition = { event: "ok", target: DONE };
    const failed: ShapeTransition = { target: FAILED };
    expect(byEvent.event).toBe("approved");
    expect(next.event).toBeUndefined();
    expect(done.target).toBe("[*]");
    expect(failed.target).toBe("[-]");
  });
});

describe("WorkflowShape", () => {
  test("holds the start node and every node with id, title, kind, nesting and transitions", () => {
    const shape: WorkflowShape = {
      start: "prepare",
      nodes: [
        {
          id: "prepare",
          title: "Prepare the inputs",
          kind: "script",
          transitions: [{ target: "build" }],
        },
        {
          id: "build",
          title: "Build",
          kind: "composite",
          initial: "implement",
          transitions: [],
        },
        {
          id: "implement",
          title: "implement",
          kind: "agent",
          parent: "build",
          transitions: [{ event: "ok", target: DONE }, { target: FAILED }],
        },
      ],
    };
    expect(shape.start).toBe("prepare");
    expect(shape.nodes.map((n) => n.id)).toEqual(["prepare", "build", "implement"]);
    expect(shape.nodes.map((n) => n.kind)).toEqual(["script", "composite", "agent"]);
    // Nesting: the leaf inside the composite names its parent; the composite
    // holds its first child and owns no transitions of its own.
    expect(shape.nodes[2]!.parent).toBe("build");
    expect(shape.nodes[1]!.initial).toBe("implement");
    expect(shape.nodes[1]!.transitions).toEqual([]);
    // Transitions by event, with the sentinels as targets.
    expect(shape.nodes[2]!.transitions).toEqual([
      { event: "ok", target: "[*]" },
      { target: "[-]" },
    ]);
  });
});

describe("StateDef title", () => {
  test("every member of the union takes an optional title", () => {
    // Compile-time: each branch of `StateDef` accepts `title`.
    const leaf: StateDef = {
      type: "script",
      file: "./prepare.ts",
      title: "Prepare the inputs",
      next: "build",
    };
    const agent: StateDef = {
      type: "agent",
      prompt: "do the work",
      title: "Do the work",
      next: DONE,
    };
    const composite: StateDef = {
      title: "Build",
      initial: "implement",
      states: {},
    };
    // Runtime: the field carries through as a plain string and stays optional.
    expect(leaf.title).toBe("Prepare the inputs");
    expect(agent.title).toBe("Do the work");
    expect(composite.title).toBe("Build");
    const untitled: StateDef = { type: "script", file: "./x.ts", next: FAILED };
    expect(untitled.title).toBeUndefined();
    // `isComposite` still tells the composite apart with a title present.
    expect("states" in composite).toBe(true);
  });
});

describe("toWorkflowShape", () => {
  test("flattens one ShapeNode per state, composites before their children", () => {
    // A composite inside a composite: the grandchild names the inner
    // composite as its parent — nesting is a parent id, not a tree (REQ-4).
    const workflow: WorkflowDef = {
      initial: "prepare",
      states: {
        prepare: { type: "script", file: "./prepare.ts", next: "build" },
        build: {
          initial: "implement",
          states: {
            implement: {
              type: "agent",
              prompt: "write it",
              next: DONE,
            },
            inner: {
              initial: "verify",
              states: {
                verify: {
                  type: "agent",
                  prompt: "check it",
                  on: { ok: DONE, bad: FAILED },
                },
              },
            },
          },
        },
      },
    };
    const shape = toWorkflowShape(workflow);
    expect(shape.start).toBe("prepare");
    expect(shape.nodes.map((n) => n.id)).toEqual([
      "prepare",
      "build",
      "implement",
      "inner",
      "verify",
    ]);
    const byId = new Map(shape.nodes.map((n) => [n.id, n]));
    // The composites hold their first child and own no transitions.
    expect(byId.get("build")).toMatchObject({
      kind: "composite",
      initial: "implement",
      transitions: [],
    });
    expect(byId.get("inner")).toMatchObject({
      kind: "composite",
      initial: "verify",
      transitions: [],
    });
    // The leaves name their enclosing composite; top level has none.
    expect(byId.get("prepare")!.parent).toBeUndefined();
    expect(byId.get("implement")!.parent).toBe("build");
    expect(byId.get("verify")!.parent).toBe("inner");
    expect(byId.get("prepare")!.kind).toBe("script");
    expect(byId.get("implement")!.kind).toBe("agent");
  });

  test("records the transitions by event; the next edge has none; sentinels stay verbatim", () => {
    const workflow: WorkflowDef = {
      initial: "review",
      states: {
        review: {
          type: "agent",
          prompt: "review",
          on: { approved: "merge", rejected: FAILED },
          next: "merge",
        },
        merge: { type: "script", file: "./merge.ts", next: DONE },
      },
    };
    const shape = toWorkflowShape(workflow);
    const byId = new Map(shape.nodes.map((n) => [n.id, n]));
    // `on` edges first with their event, then the `next` edge without one —
    // the same pairs `resolveTarget` reads, in the same order mermaid draws.
    expect(byId.get("review")!.transitions).toEqual([
      { event: "approved", target: "merge" },
      { event: "rejected", target: FAILED },
      { target: "merge" },
    ]);
    expect(byId.get("merge")!.transitions).toEqual([{ target: DONE }]);
  });

  test("title comes from the def, else the id — leaves and composites alike", () => {
    const workflow: WorkflowDef = {
      initial: "a",
      states: {
        a: { type: "script", file: "./a.ts", title: "A leaf with a title", next: "b" },
        b: {
          title: "A titled composite",
          initial: "c",
          states: {
            c: { type: "agent", prompt: "work", next: DONE },
          },
        },
      },
    };
    const shape = toWorkflowShape(workflow);
    expect(shape.nodes.map((n) => n.title)).toEqual([
      "A leaf with a title",
      "A titled composite",
      "c", // the untitled def falls back to its id
    ]);
  });

  test("holds structure only: no prompt, no script file, no model, no engine setting (REQ-4)", () => {
    const workflow: WorkflowDef = {
      initial: "start",
      agent: { model: "x", permission: { edit: "allow" } },
      states: {
        start: {
          type: "agent",
          prompt: "the whole prompt text",
          agent: { model: "y" },
          runner: "claude-code",
          retries: 3,
          timeoutMs: 1000,
          outputType: { safeParse: () => ({ success: true }) },
          validate: () => undefined,
          next: DONE,
        },
      },
    };
    const shape = toWorkflowShape(workflow);
    expect(shape).toEqual({
      start: "start",
      nodes: [
        {
          id: "start",
          title: "start",
          kind: "agent",
          transitions: [{ target: "[*]" }],
        },
      ],
    });
    expect(JSON.stringify(shape)).not.toContain("the whole prompt text");
    expect(JSON.stringify(shape)).not.toContain("claude-code");
  });

  // The old "exactly the edges renderMermaid draws" guard moved to
  // darkf/src/kit/render.test.ts — the drawing now lives in the kit, and a
  // core test cannot import it (core is a leaf, .dependency-cruiser.mjs).
});
