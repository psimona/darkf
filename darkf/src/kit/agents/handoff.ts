import { readFile } from "node:fs/promises";
import { join } from "node:path";
import type { AgentStateDef, DispatchInfo, NodeResult } from "../../core/index.ts";
import { handoffFileName } from "../../core/run-paths.ts";

// Shared, harness-agnostic half of the agent-handoff contract. See
// docs/specs/_built/agent-handoff/spec.md and docs/specs/_built/journal/design.md
// (D-22). Per-harness runners own everything else (invocation, native
// structured-output vs. prompt fallback, agentSessionId, subprocess lifecycle).

/**
 * The handoff file of one visit:
 * `<handoffDir>/<step, 5 digits>-<nodeId>.<attempt>.json` — the name from
 * the one path module (REQ-15, D-8, D-22), composed onto the visit's
 * handoff folder, which `DispatchInfo.dirs.handoff` carries (REQ-7).
 */
export function handoffPath(
  handoffDir: string,
  step: number,
  nodeId: string,
  attempt: number,
): string {
  return join(handoffDir, handoffFileName(step, nodeId, attempt));
}

/**
 * Fixed instruction block for harnesses with no native "write structured
 * output to this path" flag. Appended to the node's own prompt; tells the
 * agent exactly what to write and where.
 */
export function handoffContractText(path: string): string {
  return `When you are done, write your result as JSON to this exact path: ${path}

The JSON object may have any of these optional fields:
- "event": a string naming the outcome (omit if this step has no outgoing choice to make)
- "output": any JSON value to hand to the next step
- "agentSessionId": omit unless you have a specific reason to set it

Write nothing else to that path. Create the file's parent directories if they don't exist yet.`;
}

/** Read + `JSON.parse`, nothing else. Shape validation is the engine's job (`isNodeResult`), not this file's. */
export async function readHandoff(path: string): Promise<unknown> {
  const text = await readFile(path, "utf8");
  return JSON.parse(text);
}

/** Builds one agent's prompt from its state def, the previous step's
 *  handoff, and the valid outgoing events — identical for every harness,
 *  so each runner calls this instead of building its own. */
export function buildPrompt(
  def: AgentStateDef,
  handoff: NodeResult,
  info: { validEvents: string[]; hasFallback: boolean },
  path: string,
): string {
  const parts = [def.prompt, `Input from the previous step:\n${JSON.stringify(handoff)}`];

  if (info.validEvents.length > 0) {
    const fallbackNote = info.hasFallback ? ` If none apply, you may omit "event" instead.` : "";
    parts.push(
      `Your "event" must be exactly one of: ${info.validEvents.join(", ")}.${fallbackNote}`,
    );
  }

  parts.push(handoffContractText(path));
  return parts.join("\n\n");
}

/**
 * Shared same-session repair text for the nudgeable `CrashReason` kinds
 * (docs/specs/_built/session-nudge/spec.md, docs/specs/_built/output-validation/spec.md).
 * `undefined` means "don't nudge" — either there's no `previousFailure`, no
 * `agentSessionId` to resume, or the failure isn't one of the repairable
 * kinds. Both runners call this identically; only the CLI invocation that
 * sends the message differs per harness.
 */
export function nudgeMessage(info: DispatchInfo, path: string): string | undefined {
  const failure = info.previousFailure;
  if (!failure || !info.agentSessionId) return undefined;
  const validEvents = info.validEvents.join(", ");
  switch (failure.kind) {
    case "handoff-missing":
      return `Your previous turn ended without writing the result file. Ignore any blocked tool calls and write the JSON handoff to ${path} now. Valid events: ${validEvents}.`;
    case "handoff-unparseable":
      return `The JSON at ${path} failed to parse (${failure.parseError}). Rewrite it as a single valid JSON object with the contract fields.`;
    case "no-transition":
      return `You reported event ${failure.event}; this state only routes ${validEvents}. Re-issue the handoff with a routable event.`;
    case "validation-failed":
      return `Your output failed validation: ${failure.message}\n\nRewrite the handoff's "output" field to fix this and write it again to ${path}.`;
    default:
      return undefined;
  }
}
