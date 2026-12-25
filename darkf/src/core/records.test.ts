import { describe, expect, test } from "bun:test";
import {
  type BodyFor,
  CrashKind,
  JOURNAL_FORMAT_VERSION,
  type KnownJournalRecord,
  type NodeStartedBody,
  type RecordRejectedBody,
  RecordType,
} from "./records.ts";
import type { CrashReason } from "./types.ts";

// The engine maps a CrashReason to its kind. This table fails to compile when
// the CrashReason union grows a kind the registry does not hold.
const kindOfReason: Record<CrashReason["kind"], CrashKind> = {
  "runner-error": CrashKind.RunnerError,
  "usage-limit": CrashKind.UsageLimit,
  timeout: CrashKind.Timeout,
  "handoff-missing": CrashKind.HandoffMissing,
  "handoff-unparseable": CrashKind.HandoffUnparseable,
  "malformed-result": CrashKind.MalformedResult,
  "validation-failed": CrashKind.ValidationFailed,
  "no-transition": CrashKind.NoTransition,
  "unresolved-target": CrashKind.UnresolvedTarget,
  "duplicate-id": CrashKind.DuplicateId,
  "max-steps": CrashKind.MaxSteps,
  "cycle-limit": CrashKind.CycleLimit,
  "invalid-workflow": CrashKind.InvalidWorkflow,
};

describe("RecordType registry", () => {
  test("is closed: fourteen members, and the values are the strings on disk", () => {
    expect((Object.values(RecordType) as string[]).sort()).toEqual(
      [
        "workflow-start",
        "node-nudge",
        "node-started",
        "node-succeeded",
        "node-failed",
        "node-crashed",
        "handoff",
        "agent-usage",
        "artifacts",
        "log",
        "heartbeat",
        "record-rejected",
        "wait-marker",
        "run-end",
      ].sort(),
    );
  });

  test("the body table covers the registry exactly, in both directions", () => {
    type BodyKeys = keyof BodyFor;
    type Exact = [BodyKeys] extends [RecordType]
      ? [RecordType] extends [BodyKeys]
        ? true
        : false
      : false;
    const exact: Exact = true;
    expect(exact).toBe(true);
  });

  test("a known record narrows to its own body type", () => {
    const record: KnownJournalRecord = {
      type: RecordType.AgentUsage,
      tick: { at: 1, path: ["build"], step: 3, attempt: 1 },
      body: { inputTokens: 10, outputTokens: 20 },
    };
    // The body of an agent-usage record holds token counts, so `cachedInputTokens`
    // compiles on exactly this member of the union.
    expect(record.body?.cachedInputTokens).toBeUndefined();
  });
});

describe("CrashKind", () => {
  test("holds every kind of CrashReason, and no other", () => {
    // The `kindOfReason` table above compiles only while every CrashReason kind
    // maps to a CrashKind; this snapshot pins the closed set itself.
    expect((Object.values(CrashKind) as string[]).sort()).toEqual(
      [
        "runner-error",
        "usage-limit",
        "timeout",
        "handoff-missing",
        "handoff-unparseable",
        "malformed-result",
        "validation-failed",
        "no-transition",
        "unresolved-target",
        "duplicate-id",
        "max-steps",
        "cycle-limit",
        "invalid-workflow",
      ].sort(),
    );
    expect(Object.values(kindOfReason).sort()).toEqual(Object.values(CrashKind).sort());
  });
});

describe("JOURNAL_FORMAT_VERSION", () => {
  test("is the one integer the workflow-start body carries", () => {
    // 2 names the `scratch/` run layout; 1 named `workspace/` and the reader
    // rejects it (path-model REQ-12, D-7).
    expect(JOURNAL_FORMAT_VERSION).toBe(2);
    expect(typeof JOURNAL_FORMAT_VERSION).toBe("number");
  });
});

describe("journal envelope", () => {
  test("a workflow-start record serializes as one plain line with its tick", () => {
    const line = {
      type: RecordType.WorkflowStart,
      tick: { at: 1765354000000, path: [], step: 0, attempt: 0 },
      body: {
        formatVersion: JOURNAL_FORMAT_VERSION,
        runId: "b56e1ff1",
        pid: 4242,
        source: { dirty: false },
      },
    };
    const parsed = JSON.parse(JSON.stringify(line)) as {
      type: string;
      tick: { at: number; path: string[]; step: number; attempt: number };
      body: { formatVersion: number; runId: string; pid: number; source: { dirty: boolean } };
    };
    expect(parsed.type).toBe("workflow-start");
    expect(parsed.tick).toEqual({ at: 1765354000000, path: [], step: 0, attempt: 0 });
    expect(parsed.body.formatVersion).toBe(JOURNAL_FORMAT_VERSION);
    expect(parsed.body.runId).toBe("b56e1ff1");
  });

  test("a record-rejected body carries only a reason and an optional path", () => {
    const body: RecordRejectedBody = { reason: "file-too-large", path: "record/artifacts/x" };
    expect(body.reason).toBe("file-too-large");
  });
});

describe("NodeStartedBody.model", () => {
  test("an agent dispatch body holds its effective model (agent-telemetry REQ-1)", () => {
    const record: KnownJournalRecord = {
      type: RecordType.NodeStarted,
      tick: { at: 1765354000000, path: ["build"], step: 3, attempt: 1 },
      body: { runner: "opencode", agentSessionId: "ses_1", model: "glm-5.3-flash" },
    };
    const parsed = JSON.parse(JSON.stringify(record)) as {
      body: { runner?: string; agentSessionId?: string; model?: string };
    };
    expect(parsed.body.model).toBe("glm-5.3-flash");
    expect(parsed.body.runner).toBe("opencode");
    expect(parsed.body.agentSessionId).toBe("ses_1");
  });

  test("a script dispatch body holds no model field (agent-telemetry REQ-2)", () => {
    const body: NodeStartedBody = {};
    const parsed = JSON.parse(JSON.stringify({ type: RecordType.NodeStarted, body })) as {
      body: Record<string, unknown>;
    };
    expect("model" in parsed.body).toBe(false);
  });

  test("a quote or line break in the model survives the JSON round trip", () => {
    const body: NodeStartedBody = { model: 'a "model"\nname' };
    const parsed = JSON.parse(JSON.stringify(body)) as { model: string };
    expect(parsed.model).toBe('a "model"\nname');
  });
});
