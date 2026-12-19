// Tests for the kit's shape renderer (docs/specs/_built/journal/design.md, "The
// shape and the diagram (core, kit and CLI)"). The drawing moved off the
// deleted `renderMermaid(workflow)` onto the shape unchanged, so the moved
// tests keep their expectations and the golden test pins the old text byte
// for byte (REQ-11, D-13).

import { expect, test } from "bun:test";
import {
  DONE,
  FAILED,
  toWorkflowShape,
  type WorkflowDef,
  type WorkflowShape,
} from "../core/index.ts";
import { renderShape } from "./render.ts";

test("renderShape maps DONE to mermaid's own end pseudostate", () => {
  const workflow: WorkflowDef = {
    initial: "Solo",
    states: { Solo: { type: "script", file: "solo.ts", on: { ok: DONE } } },
  };
  const out = renderShape(toWorkflowShape(workflow));
  expect(out).toContain("Solo --> [*] : ok");
  expect(out).not.toContain("FAILED");
});

test("renderShape gives FAILED a real, styled node instead of the literal '[-]' token", () => {
  const workflow: WorkflowDef = {
    initial: "RunFailure",
    states: { RunFailure: { type: "script", file: "run_failure.ts", on: { gave_up: FAILED } } },
  };
  const out = renderShape(toWorkflowShape(workflow));
  expect(out).not.toContain("[-]");
  expect(out).toContain("RunFailure --> FAILED : gave_up");
  expect(out).toContain("FAILED : ✗ failed");
  expect(out).toContain("class FAILED darkfFailed");
});

test("renderShape omits the FAILED node entirely when no edge targets it", () => {
  const workflow: WorkflowDef = {
    initial: "Solo",
    states: { Solo: { type: "script", file: "solo.ts", on: { ok: DONE } } },
  };
  const out = renderShape(toWorkflowShape(workflow));
  expect(out).not.toContain("darkfFailed");
});

test("renders the shape alone — no workflow definition in reach (REQ-4)", () => {
  const shape: WorkflowShape = {
    start: "solo",
    nodes: [
      {
        id: "solo",
        title: "solo",
        kind: "script",
        transitions: [{ event: "ok", target: "[*]" }],
      },
    ],
  };
  expect(renderShape(shape)).toBe(
    [
      "stateDiagram-v2",
      "[*] --> solo",
      "solo : ▸ solo",
      "solo --> [*] : ok",
      "classDef darkfAgent fill:#6d8dfa",
      "classDef darkfScript fill:#3fae6a",
      "class solo darkfScript",
    ].join("\n"),
  );
});

test("draws exactly the text renderMermaid drew, byte for byte (REQ-11, D-13)", () => {
  // An untitled workflow: the mapper's titles fall back to the ids, so the
  // drawing must be indistinguishable from the old renderer's output — the
  // composite block, its first-child line and the child edges included.
  const workflow: WorkflowDef = {
    initial: "plan",
    states: {
      plan: { type: "agent", prompt: "plan", on: { ok: "build", blocked: "plan" }, next: FAILED },
      build: {
        initial: "code",
        states: {
          code: { type: "agent", prompt: "code", next: "test" },
          test: { type: "script", file: "./test.ts", on: { ok: DONE, flaky: "code" } },
        },
      },
    },
  };
  expect(renderShape(toWorkflowShape(workflow))).toBe(
    [
      "stateDiagram-v2",
      "[*] --> plan",
      "plan : 🤖 plan",
      "plan --> build : ok",
      "plan --> plan : blocked",
      "plan --> FAILED",
      "state build {",
      "  [*] --> code",
      "code : 🤖 code",
      "code --> test",
      "test : ▸ test",
      "test --> [*] : ok",
      "test --> code : flaky",
      "}",
      "FAILED : ✗ failed",
      "classDef darkfAgent fill:#6d8dfa",
      "classDef darkfScript fill:#3fae6a",
      "class plan,code darkfAgent",
      "class test darkfScript",
      "classDef darkfFailed fill:#e05252",
      "class FAILED darkfFailed",
    ].join("\n"),
  );
});

test("labels a leaf with its display title; a composite keeps no label line (REQ-4)", () => {
  const workflow: WorkflowDef = {
    initial: "ship",
    states: {
      ship: { type: "agent", prompt: "ship", title: "Ship it", next: "build" },
      build: {
        title: "Build the thing",
        initial: "code",
        states: { code: { type: "script", file: "./code.ts", next: DONE } },
      },
    },
  };
  const out = renderShape(toWorkflowShape(workflow));
  expect(out).toContain("ship : 🤖 Ship it");
  expect(out).toContain("state build {");
  expect(out).not.toContain("Build the thing");
});

test("draws exactly the edges the shape carries, in the shape's order (REQ-11)", () => {
  const workflow: WorkflowDef = {
    initial: "plan",
    states: {
      plan: { type: "agent", prompt: "plan", on: { ok: "build" }, next: FAILED },
      build: {
        initial: "code",
        states: {
          code: { type: "agent", prompt: "code", next: "test" },
          test: { type: "script", file: "./test.ts", next: DONE },
        },
      },
    },
  };
  const shape = toWorkflowShape(workflow);
  // The drawn edges, in draw order, minus the composite first-child lines.
  const drawn = renderShape(shape)
    .split("\n")
    .map((l) => l.trim())
    .filter((l) => l.includes(" --> ") && !l.startsWith("[*] -->"));
  // The edges the shape asks for, in transition order: `on` edges with their
  // event, then the plain `next` edge; `[*]` passes through, `[-]` becomes
  // the drawn FAILED node.
  const asked = shape.nodes.flatMap((n) =>
    n.transitions.map((t) => {
      const target = t.target === FAILED ? "FAILED" : t.target;
      return t.event === undefined ? `${n.id} --> ${target}` : `${n.id} --> ${target} : ${t.event}`;
    }),
  );
  expect(drawn).toEqual(asked);
});
