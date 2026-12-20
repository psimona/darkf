// The usage numbers of one agent attempt (REQ-16,
// docs/specs/_built/journal/design.md, "Agent usage"). Both the body of the
// `agent-usage` journal record (the `BodyFor` table in records.ts) and the
// `usage` field of NodeResult hang off this type: the runner reports it, the
// engine records it. This file stays the shared home so core's dispatch data
// and the record registry can both reference it without importing each other.

/**
 * One agent attempt's usage, as the harness reported it. There is no usage
 * file — the engine writes one `agent-usage` record per attempt from this
 * body (REQ-16).
 */
export interface AgentUsageBody {
  inputTokens: number;
  /** Visible output tokens (tool arguments included), without reasoning tokens. */
  outputTokens: number;
  /** Chain-of-thought tokens when the harness reports them separately. */
  reasoningTokens?: number;
  /** When the harness reports them. */
  cachedInputTokens?: number;
  /** When the harness reports one. */
  costUsd?: number;
}
