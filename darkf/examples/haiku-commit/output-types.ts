import { zodOutputType } from "@psimona/darkf/src/kit/validation/zod.ts";
import { z } from "zod";

// Check judges the README by reading the file from disk, not the handoff
// output. The declaration stays permissive — the rule guarantees a
// declaration, not a good one
// (docs/specs/_built/mandatory-agent-output-types/, NG-1).
export const writeOutput = zodOutputType(z.unknown());
