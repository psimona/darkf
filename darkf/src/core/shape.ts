// The canonical shape of a workflow: nodes, nesting and transitions by event.
// No prompt, no script file, no model and no engine setting (REQ-4) — a
// visualizer draws the flow of the workflow from the shape in `workflow-start`
// alone (D-10). `toWorkflowShape` maps a `WorkflowDef` onto these types; the
// engine assembles the shape once with it and stores it in the
// `workflow-start` body.
//
// docs/specs/_built/journal/design.md, "Domain Types" and "Core Logic".

import { isComposite, type StateDef, type WorkflowDef } from "./types.ts";

/**
 * The flow of a workflow: the start node and every node, in definition order.
 */
export interface WorkflowShape {
  /** The id of the node the run enters first. */
  start: string;
  /** Every node of the workflow, composites and leaves, flattened. */
  nodes: ShapeNode[];
}

export interface ShapeNode {
  /** The state id from the definition. */
  id: string;
  /** The def's own `title` when it holds one, else the id. */
  title: string;
  kind: "agent" | "script" | "composite";
  /** The enclosing composite's id. Absent at the top level. */
  parent?: string;
  /** Composite only: the first child's id. */
  initial?: string;
  /** The transitions by event. Empty for a composite. */
  transitions: ShapeTransition[];
}

export interface ShapeTransition {
  /** The event that takes the edge. Absent for a `next` edge. */
  event?: string;
  /**
   * A node id, or the sentinels: `[*]` done (`DONE`), `[-]` failed (`FAILED`)
   * — the same notation the mermaid renderer already special-cases.
   */
  target: string;
}

/**
 * Walks the `WorkflowDef` once and emits one `ShapeNode` per state, with the
 * parent, the first child of a composite and the transitions by event
 * (REQ-4). The nodes come in definition order, a composite before its own
 * children, and each leaf holds its `on` edges first, then its `next` edge —
 * the same order the mermaid drawing draws in, so the renderer can move onto
 * the shape (REQ-11, D-13). Pure structure: no prompt, no script file, no
 * model, no engine setting.
 */
export function toWorkflowShape(workflow: WorkflowDef): WorkflowShape {
  const nodes: ShapeNode[] = [];

  function walk(states: Record<string, StateDef>, parent: string | undefined): void {
    for (const [id, def] of Object.entries(states)) {
      if (isComposite(def)) {
        nodes.push({
          id,
          title: def.title ?? id,
          kind: "composite",
          ...(parent === undefined ? {} : { parent }),
          initial: def.initial,
          transitions: [], // composites own no transitions; their leaves route (REQ-4)
        });
        walk(def.states, id);
        continue;
      }
      // `on` edges first with their event, then the `next` edge without one
      // (REQ-4) — `resolveTarget` reads the same pairs, `on` before `next`.
      const transitions: ShapeTransition[] = Object.entries(def.on ?? {}).map(
        ([event, target]) => ({ event, target }),
      );
      if (def.next !== undefined) transitions.push({ target: def.next });
      nodes.push({
        id,
        title: def.title ?? id,
        kind: def.type,
        ...(parent === undefined ? {} : { parent }),
        transitions,
      });
    }
  }

  walk(workflow.states, undefined);
  return { start: workflow.initial, nodes };
}
