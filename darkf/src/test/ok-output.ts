import type { OutputSchema } from "../core/index.ts";

// The minimal schema every test fixture's agent leaf declares once
// validateWorkflow rejects a missing outputType
// (docs/specs/_built/mandatory-agent-output-types/). Fixtures exercise routing,
// retries, nudges, and the journal — never their output shape — so the
// declaration is deliberately the most permissive one the rule accepts
// (a schema that rejects nothing). A test-local convenience, not kit API.
export const okOutputType: OutputSchema = {
  safeParse: () => ({ success: true }),
};
