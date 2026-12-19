// The kit's shape renderer: draws a `WorkflowShape` as a Mermaid
// stateDiagram-v2 (docs/specs/_built/journal/design.md, "The shape and the diagram
// (core, kit and CLI)", D-13). The drawing code of the deleted
// `renderMermaid(workflow)` moved onto the shape unchanged — same lines, in
// the same order — so a diagram draws from the shape of a `workflow-start`
// record alone, with no `workflow.ts` in reach (REQ-4, REQ-8, REQ-11, D-10).
//
// The mapper (core `toWorkflowShape`) emits the transitions in the order the
// drawing draws them — `on` edges with their event first, then the plain
// `next` edge — and stores the sentinels in the shape's own notation: `[*]`
// done (`DONE`) passes through as mermaid's own end pseudostate, `[-]`
// failed (`FAILED`) becomes a drawn, styled FAILED node.

import { FAILED, type ShapeNode, type WorkflowShape } from "../core/index.ts";

const TYPE_ICON: Record<"agent" | "script", string> = {
  agent: "🤖",
  script: "▸",
};

const CLASS_COLORS = {
  darkfAgent: "#6d8dfa",
  darkfScript: "#3fae6a",
  darkfFailed: "#e05252",
} as const;

// A node id, never rendered as literal "[-]" — `[*]` is stateDiagram-v2's one
// hardcoded pseudostate token; `[-]` has no built-in meaning, so left as the
// literal sentinel it would render as a structurally broken diagram (a plain
// state named "[-]"), not merely an unlabeled one.
const FAILED_NODE_ID = "FAILED";

/**
 * Draws the shape as a Mermaid state diagram. A leaf draws its label with its
 * display title — `id : icon title`, the def's own `title` when it holds one,
 * else the id — and one edge per transition; a composite opens a mermaid
 * block on its first child and its children draw inside it, with no label of
 * its own. The nodes come in the mapper's order — definition order, a
 * composite before its own children — so the lines come out in the order the
 * old `renderMermaid` drew them (REQ-11, D-13).
 */
export function renderShape(shape: WorkflowShape): string {
  const lines: string[] = ["stateDiagram-v2", `[*] --> ${shape.start}`];
  const agentIds: string[] = [];
  const scriptIds: string[] = [];
  const usesFailed = { value: false };

  // The shape flattens the nesting into `parent`; the drawing re-raises it.
  // Keyed by parent id, "" for the top level; within a level the mapper's
  // definition order rules.
  const children = new Map<string, ShapeNode[]>();
  for (const node of shape.nodes) {
    const key = node.parent ?? "";
    const level = children.get(key);
    if (level) level.push(node);
    else children.set(key, [node]);
  }

  function draw(parent: string): void {
    for (const node of children.get(parent) ?? []) {
      if (node.kind === "composite") {
        lines.push(`state ${node.id} {`);
        lines.push(`  [*] --> ${node.initial}`);
        draw(node.id);
        lines.push(`}`);
        continue;
      }

      if (node.kind === "agent") agentIds.push(node.id);
      else scriptIds.push(node.id);
      lines.push(`${node.id} : ${TYPE_ICON[node.kind]} ${node.title}`);

      for (const transition of node.transitions) {
        // `[*]` is mermaid's own end pseudostate, so the DONE sentinel
        // passes through as written; only the FAILED sentinel becomes a
        // drawn node (FAILED_NODE_ID above).
        const t = transition.target === FAILED ? FAILED_NODE_ID : transition.target;
        if (t === FAILED_NODE_ID) usesFailed.value = true;
        lines.push(
          transition.event === undefined
            ? `${node.id} --> ${t}`
            : `${node.id} --> ${t} : ${transition.event}`,
        );
      }
    }
  }

  draw("");

  if (usesFailed.value) {
    lines.push(`${FAILED_NODE_ID} : ✗ failed`);
  }
  lines.push(`classDef darkfAgent fill:${CLASS_COLORS.darkfAgent}`);
  lines.push(`classDef darkfScript fill:${CLASS_COLORS.darkfScript}`);
  if (agentIds.length) lines.push(`class ${agentIds.join(",")} darkfAgent`);
  if (scriptIds.length) lines.push(`class ${scriptIds.join(",")} darkfScript`);
  if (usesFailed.value) {
    lines.push(`classDef darkfFailed fill:${CLASS_COLORS.darkfFailed}`);
    lines.push(`class ${FAILED_NODE_ID} darkfFailed`);
  }

  return lines.join("\n");
}
