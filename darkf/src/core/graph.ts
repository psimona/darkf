// Pure, synchronous structure of a WorkflowDef — no dispatch, no I/O, no
// async. Anything that just wants to know the graph's shape (a renderer, a
// validator, a future web viewer) depends on this, not on the execution loop.
import {
  type AgentStateDef,
  DONE,
  FAILED,
  isComposite,
  type StateDef,
  type Target,
  type WorkflowDef,
} from "./types.ts";

export interface RegistryEntry {
  def: StateDef;
  scopePath: string[];
}

export class DuplicateStateIdError extends Error {
  constructor(public readonly id: string) {
    super(`Duplicate state id "${id}"`);
  }
}

export function buildRegistry(workflow: WorkflowDef): Map<string, RegistryEntry> {
  const registry = new Map<string, RegistryEntry>();

  function walk(states: Record<string, StateDef>, scopePath: string[]) {
    for (const [id, def] of Object.entries(states)) {
      if (registry.has(id)) {
        throw new DuplicateStateIdError(id);
      }
      registry.set(id, { def, scopePath });
      if (isComposite(def)) {
        walk(def.states, [...scopePath, id]);
      }
    }
  }

  walk(workflow.states, []);
  return registry;
}

/** Descend composites via their `initial` field, recursively, down to a leaf. */
export function enter(registry: Map<string, RegistryEntry>, id: string): string {
  let current = id;
  for (;;) {
    const entry = registry.get(current);
    if (!entry) return current; // unresolved — caller checks registry.has() and reports the crash
    if (!isComposite(entry.def)) return current;
    current = entry.def.initial;
  }
}

/** Exact event-name match against `on`, else the `next` fallback. No throw — undefined means no route. */
export function resolveTarget(def: StateDef, event: string | undefined): Target | undefined {
  if (isComposite(def)) return undefined;
  if (event !== undefined && def.on?.[event] !== undefined) return def.on[event];
  return def.next;
}

export type WorkflowValidationError =
  | { kind: "unresolved-target"; from: string | null; target: string }
  | { kind: "initial-cycle"; cycle: string[] }
  | { kind: "dead-end-leaf"; state: string }
  | { kind: "unknown-runner"; state: string; runner: string; known: string[] }
  | { kind: "missing-runner"; state: string }
  | { kind: "missing-model"; state: string }
  | { kind: "missing-output-type"; state: string };

/** The runners a workflow has available, as names only — `core` never sees the objects. */
export interface AvailableRunners {
  /** Names an agent state can select through `runner`. */
  names: string[];
  /** Whether a default runner exists for agent states that name none. */
  hasDefault: boolean;
}

/**
 * The `agent` bag a state dispatches with. The workflow's default bag belongs
 * to the default runner only: a state that names a runner keeps its own bag, so
 * no model or permission setting carries over to another harness. Always a new
 * object, merged shallowly.
 */
export function effectiveAgent(
  def: AgentStateDef,
  defaultAgent?: WorkflowDef["agent"],
): Record<string, unknown> {
  return { ...(def.runner === undefined ? defaultAgent : undefined), ...def.agent };
}

/**
 * Eager, whole-graph structural check over an already-built registry — a
 * second, cheap pass over the same flat `Map` `buildRegistry` produced, not
 * a second tree-walk. Collects every problem found; never stops at the
 * first. `DONE`/`FAILED` are valid targets only for a leaf's `on`/`next`,
 * never for any `initial` (composite or top-level). Every agent leaf must
 * declare an `outputType` (docs/specs/_built/mandatory-agent-output-types/). Without
 * `runners`, the runner checks are skipped.
 */
export function validateWorkflow(
  registry: Map<string, RegistryEntry>,
  workflow: WorkflowDef,
  runners?: AvailableRunners,
): WorkflowValidationError[] {
  const errors: WorkflowValidationError[] = [];
  const { initial } = workflow;

  if (!registry.has(initial)) {
    errors.push({ kind: "unresolved-target", from: null, target: initial });
  }

  for (const [id, entry] of registry) {
    if (isComposite(entry.def)) {
      if (!registry.has(entry.def.initial)) {
        errors.push({ kind: "unresolved-target", from: id, target: entry.def.initial });
      }
      continue;
    }

    const def = entry.def;
    const targets = Object.values(def.on ?? {});
    if (def.next !== undefined) targets.push(def.next);
    for (const target of targets) {
      if (target !== DONE && target !== FAILED && !registry.has(target)) {
        errors.push({ kind: "unresolved-target", from: id, target });
      }
    }

    if (Object.keys(def.on ?? {}).length === 0 && def.next === undefined) {
      errors.push({ kind: "dead-end-leaf", state: id });
    }

    if (def.type === "agent") {
      const { model } = effectiveAgent(def, workflow.agent);
      if (typeof model !== "string" || model === "") {
        errors.push({ kind: "missing-model", state: id });
      }
      const { outputType } = def;
      if (
        typeof outputType !== "object" ||
        outputType === null ||
        typeof outputType.safeParse !== "function"
      ) {
        errors.push({ kind: "missing-output-type", state: id });
      }
    }

    if (runners && def.type === "agent") {
      if (def.runner === undefined) {
        if (!runners.hasDefault) errors.push({ kind: "missing-runner", state: id });
      } else if (!runners.names.includes(def.runner)) {
        errors.push({
          kind: "unknown-runner",
          state: id,
          runner: def.runner,
          known: runners.names,
        });
      }
    }
  }

  // Every composite in the registry is a chain-walk start, plus the
  // workflow's own top-level `initial` — a hazard sitting in the registry is
  // live regardless of how (or whether) a run happens to reach it.
  const chainStarts = [initial];
  for (const [id, entry] of registry) {
    if (isComposite(entry.def)) chainStarts.push(id);
  }

  const foundCycles: string[][] = [];
  for (const start of chainStarts) {
    const visited: string[] = [];
    let current = start;
    for (;;) {
      const seenAt = visited.indexOf(current);
      if (seenAt !== -1) {
        foundCycles.push(visited.slice(seenAt));
        break;
      }
      const entry = registry.get(current);
      if (!entry || !isComposite(entry.def)) break; // unresolved or leaf — not a cycle
      visited.push(current);
      current = entry.def.initial;
    }
  }

  // The same cycle is found once per feeder composite (A -> B -> A starting
  // from A, and again starting from B) — dedupe by rotating each to start at
  // its lexicographically smallest member before comparing.
  const seenCanonical = new Set<string>();
  for (const cycle of foundCycles) {
    let minIdx = 0;
    for (let i = 1; i < cycle.length; i++) {
      if (cycle[i]! < cycle[minIdx]!) minIdx = i;
    }
    const rotated = [...cycle.slice(minIdx), ...cycle.slice(0, minIdx)];
    const key = rotated.join("\u0000");
    if (!seenCanonical.has(key)) {
      seenCanonical.add(key);
      errors.push({ kind: "initial-cycle", cycle: rotated });
    }
  }

  return errors;
}
