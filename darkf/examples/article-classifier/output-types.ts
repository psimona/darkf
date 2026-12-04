import { zodOutputType } from "@psimona/darkf/src/kit/validation/zod.ts";
import { z } from "zod";

// Classify's claim is its event (the category routes the transition);
// Record reads handoff.event, never handoff.output. The declaration stays
// permissive — the rule guarantees a declaration, not a good one
// (docs/specs/_built/mandatory-agent-output-types/, NG-1).
export const classifyOutput = zodOutputType(z.unknown());
