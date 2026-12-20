import { expect, test } from "bun:test";
import { type KnownJournalRecord, RecordType } from "../core/index.ts";
import { createUsageReader } from "./usage-reader.ts";

function reader() {
  const emitted: KnownJournalRecord[] = [];
  const usage = createUsageReader({ emit: (record) => emitted.push(record) });
  return { usage, emitted };
}

const TICK = { at: 1_700_000_000_000, path: ["Ship"], step: 1, attempt: 2 };

test("the reported usage becomes the attempt's one agent-usage record (REQ-16)", () => {
  const { usage, emitted } = reader();

  usage.record(TICK, { inputTokens: 120, outputTokens: 45 });

  expect(emitted).toHaveLength(1);
  const record = emitted[0]!;
  expect(record.type).toBe(RecordType.AgentUsage);
  expect(record.tick).toEqual(TICK);
  if (record.type !== RecordType.AgentUsage) throw new Error("not an agent-usage record");
  expect(record.body).toEqual({ inputTokens: 120, outputTokens: 45 });
});

test("the cached input tokens and the dollar cost ride only when the harness reported them", () => {
  const { usage, emitted } = reader();

  usage.record(TICK, {
    inputTokens: 120,
    outputTokens: 45,
    reasoningTokens: 30,
    cachedInputTokens: 80,
    costUsd: 0.013,
  });

  if (emitted[0]?.type !== RecordType.AgentUsage) throw new Error("not an agent-usage record");
  expect(emitted[0].body).toEqual({
    inputTokens: 120,
    outputTokens: 45,
    reasoningTokens: 30,
    cachedInputTokens: 80,
    costUsd: 0.013,
  });

  usage.record(TICK, { inputTokens: 1, outputTokens: 2, cachedInputTokens: 0, costUsd: 0 });
  if (emitted[1]?.type !== RecordType.AgentUsage) throw new Error("not an agent-usage record");
  expect(emitted[1].body).toEqual({
    inputTokens: 1,
    outputTokens: 2,
    cachedInputTokens: 0,
    costUsd: 0,
  });
});

test("a report the body cannot hold writes no record (REQ-1)", () => {
  const { usage, emitted } = reader();

  usage.record(TICK, undefined);
  usage.record(TICK, {});
  usage.record(TICK, { inputTokens: 120 });
  usage.record(TICK, { outputTokens: 45 });
  // The counts are input the engine checks where it reads them
  // (core/types.ts "NodeResult"): a non-numeric or non-finite token count
  // fills no body the registry defines.
  usage.record(TICK, { inputTokens: "many", outputTokens: 45 });
  usage.record(TICK, { inputTokens: Number.NaN, outputTokens: 45 });
  usage.record(TICK, { inputTokens: 1, outputTokens: Number.POSITIVE_INFINITY });
  usage.record(TICK, "120 tokens");
  usage.record(TICK, null);
  usage.record(TICK, []);

  expect(emitted).toEqual([]);
});

test("an optional field that is not a finite number rides no body — the required ones still do", () => {
  const { usage, emitted } = reader();

  usage.record(TICK, {
    inputTokens: 120,
    outputTokens: 45,
    reasoningTokens: "30",
    cachedInputTokens: "80",
    costUsd: null,
  });

  expect(emitted).toHaveLength(1);
  if (emitted[0]?.type !== RecordType.AgentUsage) throw new Error("not an agent-usage record");
  expect(emitted[0].body).toEqual({ inputTokens: 120, outputTokens: 45 });
});
