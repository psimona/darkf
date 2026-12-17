import { zodOutputType } from "@psimona/darkf/src/kit/validation/zod.ts";
import { z } from "zod";

// Plan's handoff output is the one dev-loop claim a consumer actually
// reads: ValidatePlan runs parseTaskList on it and persists tasks.json.
// This schema mirrors that narrowing
// (docs/specs/_built/task-list-json/spec.md), so a malformed list costs an
// in-session nudge instead of a full Plan/ValidatePlan loop round.
const priority = z.enum(["must", "should", "could", "won't"]);
const taskList = z.object({
  id: z.string(),
  spec: z.object({ prd: z.string().optional(), design: z.string().optional() }).optional(),
  requirements: z
    .array(
      z.object({
        id: z.string(),
        kind: z.enum(["req", "nfr", "ng"]),
        text: z.string(),
        priority: priority.optional(),
      }),
    )
    .optional(),
  tasks: z.array(
    z.object({
      id: z.string(),
      title: z.string(),
      status: z.enum(["pending", "in-progress", "done", "failed"]),
      satisfies: z.array(z.string()).optional(),
      priority: priority.optional(),
    }),
  ),
});
export const planOutput = zodOutputType(taskList);

// The other agent leaves route by event; their consumers (Test, MarkDone,
// Finish) read the working tree and tasks.json, never the handoff output.
// Their declarations stay permissive — the rule guarantees a declaration,
// not a good one (docs/specs/_built/mandatory-agent-output-types/, NG-1).
export const implementOutput = zodOutputType(z.unknown());
export const fixOutput = zodOutputType(z.unknown());
export const reviewOutput = zodOutputType(z.unknown());
export const documentOutput = zodOutputType(z.unknown());
export const feedbackOutput = zodOutputType(z.unknown());

// MergeRepair routes on its event, but its output fields carry the verdict
// the human reads when it gives up — so unlike the permissive leaves above,
// this one narrows the shape: a missing "repaired" flag costs an in-session
// nudge instead of a silent lane swap.
export const mergeRepairOutput = zodOutputType(
  z.object({ repaired: z.boolean(), summary: z.string() }),
);
