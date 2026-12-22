import { describe, expect, test } from "bun:test";
import type { PlanNode } from "./digest.ts";
import { visibleTreeRows } from "./run-view.tsx";

function node(overrides: Partial<PlanNode> & { id: string; kind: PlanNode["kind"] }): PlanNode {
  return { active: false, isCurrentLeaf: false, visits: 0, ...overrides };
}

describe("visibleTreeRows", () => {
  const root = [
    node({
      id: "Build",
      kind: "composite",
      children: [node({ id: "Plan", kind: "agent" }), node({ id: "Verify", kind: "script" })],
    }),
    node({ id: "Review", kind: "agent" }),
  ];

  test("collapsed composites hide their children", () => {
    expect(visibleTreeRows(root, () => false).map((row) => row.path)).toEqual(["Build", "Review"]);
  });

  test("opening a composite includes its children in render order", () => {
    expect(visibleTreeRows(root, (path) => path === "Build").map((row) => row.path)).toEqual([
      "Build",
      "Build/Plan",
      "Build/Verify",
      "Review",
    ]);
  });

  test("an active composite is expanded without manual state", () => {
    const activeRoot = [
      node({
        id: "Build",
        kind: "composite",
        active: true,
        children: [node({ id: "Plan", kind: "agent", isCurrentLeaf: true })],
      }),
    ];
    expect(visibleTreeRows(activeRoot, () => false).map((row) => row.path)).toEqual([
      "Build",
      "Build/Plan",
    ]);
  });
});
