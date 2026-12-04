import { zodOutputType } from "@psimona/darkf/src/kit/validation/zod.ts";
import { z } from "zod";

// The stub runner reports plain events and nothing downstream reads the
// handoff output. The declarations stay permissive — the rule guarantees a
// declaration, not a good one
// (docs/specs/_built/mandatory-agent-output-types/, NG-1).
export const planOutput = zodOutputType(z.unknown());
export const reviewOutput = zodOutputType(z.unknown());
