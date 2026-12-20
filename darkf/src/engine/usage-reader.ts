// The Usage reader: reads the usage of an agent dispatch from its result
// and journals one `agent-usage` record per attempt
// (docs/specs/_built/journal/design.md, component row "Usage reader", "Agent usage
// (kit runners and engine)", REQ-16). The runner reports the usage of its
// attempt in `NodeResult.usage`; when the run advances on from an agent
// node, the engine writes that attempt's record — the input tokens, the
// output tokens, the cached input tokens and the dollar cost when the
// harness reported them. There is no usage file (REQ-16): the journal is
// the usage's only ride, and the run fold sums the records (REQ-8).
//
// The report is input the engine must check (design.md, security facts):
// `isNodeResult` passes `usage` through unchecked, and this reader checks
// the fields where it reads them (core/types.ts, "NodeResult"). A report
// that does not fill the body the registry defines writes no record — the
// engine never writes a body that breaks the one-body-per-type table
// (REQ-1), and a missing record never changes the run's outcome (D-16).
//
// Nothing here ever throws and nothing blocks the dispatch loop. The
// engine owns every journal write (D-14) — a workflow never sees this
// reader, so it cannot write a journal line (REQ-1).

import {
  type AgentUsageBody,
  type KnownJournalRecord,
  RecordType,
  type WorkflowTick,
} from "../core/index.ts";

/** What a usage reader hands its record to. */
export interface UsageReaderDeps {
  /** The engine's record sink: the journal writer's `append` (+ `onEvent`). */
  emit: (record: KnownJournalRecord) => void;
}

export interface UsageReader {
  /**
   * The run advanced on from an agent node: journal the accepted attempt's
   * usage (REQ-16). The tick is the visit's own tick, carrying the
   * accepted attempt (D-5, D-8) — one record per attempt, never a run
   * total. A result that reports no usage, or one the body type cannot
   * hold, writes none. Never throws.
   */
  record(tick: WorkflowTick, usage: unknown): void;
}

/**
 * Build the Usage reader for one run. Its records ride the same emit point
 * as the Node recorder's and the other writers' — the journal file and the
 * live `onEvent` stream carry the same records.
 */
export function createUsageReader(deps: UsageReaderDeps): UsageReader {
  return {
    record(tick, usage) {
      const body = usageBodyOf(usage);
      if (body === undefined) return;
      deps.emit({ type: RecordType.AgentUsage, tick, body });
    },
  };
}

/** A token count or a cost: a finite number, or nothing. */
function finiteNumber(value: unknown): number | undefined {
  return typeof value === "number" && Number.isFinite(value) ? value : undefined;
}

/**
 * The body the reported usage can honestly fill (REQ-16): the input and
 * the output tokens are required, the reasoning tokens, cached input tokens
 * and dollar cost ride only when the harness reported them. Anything else —
 * a missing or non-numeric token count, a non-object report — fills no
 * body, and no record is written from it.
 */
function usageBodyOf(usage: unknown): AgentUsageBody | undefined {
  if (typeof usage !== "object" || usage === null) return undefined;
  const reported = usage as Record<string, unknown>;
  const inputTokens = finiteNumber(reported.inputTokens);
  const outputTokens = finiteNumber(reported.outputTokens);
  if (inputTokens === undefined || outputTokens === undefined) return undefined;
  const reasoningTokens = finiteNumber(reported.reasoningTokens);
  const cachedInputTokens = finiteNumber(reported.cachedInputTokens);
  const costUsd = finiteNumber(reported.costUsd);
  return {
    inputTokens,
    outputTokens,
    ...(reasoningTokens !== undefined ? { reasoningTokens } : {}),
    ...(cachedInputTokens !== undefined ? { cachedInputTokens } : {}),
    ...(costUsd !== undefined ? { costUsd } : {}),
  };
}
