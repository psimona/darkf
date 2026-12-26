import { describe, expect, test } from "bun:test";
import {
  type AgentRunnerKind,
  type AgentUsageBody,
  CrashKind,
  JOURNAL_FORMAT_VERSION,
  type KnownJournalRecord,
  RecordType,
  type TaskList,
  type WorkflowStartBody,
  type WorkflowTick,
} from "../core/index.ts";
import {
  agentStallWarning,
  classifyTerminal,
  foldJournal,
  foldReport,
  foldTaskList,
  limitWarning,
  nudgeWarning,
  stallWarning,
} from "./status.ts";

// The typed record shapes the engine writes since the journal feature
// (docs/specs/_built/journal). Journals written before it have no reader anymore
// (NG-6: the old layout breaks, with no migration and no fallback).
const R = "run-id";

function tick(at: number, path: string[] = [], step = 1, attempt = 1): WorkflowTick {
  return { at, path, step, attempt };
}

// Line 1 of every journal: the run's identity (REQ-2). The shape rides the
// body (REQ-4); the folds read identity only, so one minimal shape serves
// every fixture.
const SHAPE = {
  start: "S",
  nodes: [{ id: "S", title: "S", kind: "script" as const, transitions: [] }],
};

function start(at = 1000): KnownJournalRecord {
  return {
    type: RecordType.WorkflowStart,
    tick: { at, path: [], step: 0, attempt: 0 },
    body: {
      formatVersion: JOURNAL_FORMAT_VERSION,
      runId: R,
      pid: 4242,
      source: { dirty: false },
      shape: SHAPE,
    },
  };
}

function runEnd(outcome: "succeeded" | "failed" | "crashed", at: number): KnownJournalRecord {
  return {
    type: RecordType.RunEnd,
    tick: { at, path: [], step: 0, attempt: 0 },
    body: { outcome },
  };
}

interface OpenOpts {
  /** The enclosing composites; the leaf comes last in the tick path. */
  path?: string[];
  step?: number;
  attempt?: number;
  runner?: string;
  runnerKind?: AgentRunnerKind;
  agentSessionId?: string;
}

function opened(node: string, at: number, opts: OpenOpts = {}): KnownJournalRecord {
  const { path = [], step = 1, attempt = 1, runner, runnerKind, agentSessionId } = opts;
  return {
    type: RecordType.NodeStarted,
    tick: tick(at, [...path, node], step, attempt),
    body: {
      ...(runner !== undefined ? { runner } : {}),
      ...(runnerKind !== undefined ? { runnerKind } : {}),
      ...(agentSessionId !== undefined ? { agentSessionId } : {}),
    },
  };
}

function heartbeat(
  node: string,
  at: number,
  progress: { agentStepCount?: number; agentIdleMs?: number } = {},
  opts: OpenOpts = {},
): KnownJournalRecord {
  const { path = [], step = 1, attempt = 1 } = opts;
  return {
    type: RecordType.Heartbeat,
    tick: tick(at, [...path, node], step, attempt),
    body: {
      ...(progress.agentStepCount !== undefined ? { agentStepCount: progress.agentStepCount } : {}),
      ...(progress.agentIdleMs !== undefined ? { agentIdleMs: progress.agentIdleMs } : {}),
    },
  };
}

function nudged(
  node: string,
  at: number,
  attempt: number,
  reason: CrashKind,
  opts: OpenOpts = {},
): KnownJournalRecord {
  const { path = [], step = 1 } = opts;
  return {
    type: RecordType.NodeNudge,
    tick: tick(at, [...path, node], step, attempt),
    body: { reason },
  };
}

function waited(
  node: string,
  at: number,
  backoff: { probe: number; nextAttemptAt: number; waitedMs: number; detail?: string },
  opts: OpenOpts = {},
): KnownJournalRecord {
  const { path = [], step = 1, attempt = 1 } = opts;
  return {
    type: RecordType.WaitMarker,
    tick: tick(at, [...path, node], step, attempt),
    body: backoff,
  };
}

function succeeded(
  node: string,
  at: number,
  event?: string,
  opts: OpenOpts = {},
): KnownJournalRecord {
  const { path = [], step = 1, attempt = 1, agentSessionId } = opts;
  return {
    type: RecordType.NodeSucceeded,
    tick: tick(at, [...path, node], step, attempt),
    body: {
      ...(event !== undefined ? { event } : {}),
      ...(agentSessionId !== undefined ? { agentSessionId } : {}),
    },
  };
}

function crashed(
  node: string,
  at: number,
  attempt: number,
  reason: CrashKind,
  text?: string,
  opts: OpenOpts = {},
): KnownJournalRecord {
  const { path = [], step = 1 } = opts;
  return {
    type: RecordType.NodeCrashed,
    tick: tick(at, [...path, node], step, attempt),
    body: { reason, ...(text !== undefined ? { text } : {}) },
  };
}

function lines(records: KnownJournalRecord[]): string {
  return records.map((r) => JSON.stringify(r)).join("\n");
}

test("foldJournal on an empty journal returns the empty digest", () => {
  expect(foldJournal("")).toEqual({
    current: null,
    visits: {},
    runtimeMs: null,
    hasBegin: false,
    hasEnd: false,
  });
});

test("foldJournal on a succeeded run detects begin/end, final event, visits, runtime", () => {
  const digest = foldJournal(
    lines([
      start(1000),
      opened("S", 2000),
      succeeded("S", 2500, "done"),
      runEnd("succeeded", 3000),
    ]),
  );
  expect(digest.hasBegin).toBe(true);
  expect(digest.hasEnd).toBe(true);
  expect(digest.outcome).toBe("succeeded");
  // The routing event is the one result fact the journal holds (D-2).
  expect(digest.finalResult).toEqual({ event: "done" });
  // The run is over: no dispatch is open, so the digest is nowhere (REQ-8).
  expect(digest.current).toBeNull();
  expect(digest.visits).toEqual({ S: 1 });
  expect(digest.runtimeMs).toBe(3000 - 1000);
  // The workflow-start tick anchors a live run's total elapsed.
  expect(digest.runStartedAt).toBe(1000);
});

test("foldJournal on a crashed run records the crash kind and attempt", () => {
  const digest = foldJournal(
    lines([
      start(1000),
      opened("Solo", 2000, { attempt: 2 }),
      crashed("Solo", 2600, 2, CrashKind.RunnerError, "boom"),
      runEnd("crashed", 2650),
    ]),
  );
  expect(digest.hasEnd).toBe(true);
  expect(digest.outcome).toBe("crashed");
  expect(digest.crash).toEqual({ attempt: 2, reason: CrashKind.RunnerError });
  expect(digest.current).toBeNull();
  expect(digest.visits).toEqual({ Solo: 1 });
});

test("a crash whose run-end never made it to disk still grades the crash", () => {
  // The process died between the node-crashed record and the run-end
  // record; the crash the engine recorded is how it ended.
  const digest = foldJournal(
    lines([start(1000), opened("Solo", 2000), crashed("Solo", 2600, 2, CrashKind.Timeout)]),
  );
  expect(digest.hasEnd).toBe(false);
  expect(digest.outcome).toBeUndefined();
  expect(digest.crash).toEqual({ attempt: 2, reason: CrashKind.Timeout });
});

test("foldJournal on a failed run detects hasEnd/finalResult, same as succeeded", () => {
  const digest = foldJournal(
    lines([
      start(1000),
      opened("RunFailure", 2000),
      succeeded("RunFailure", 2500, "gave_up"),
      runEnd("failed", 3000),
    ]),
  );
  expect(digest.hasBegin).toBe(true);
  expect(digest.hasEnd).toBe(true);
  expect(digest.outcome).toBe("failed");
  expect(digest.finalResult).toEqual({ event: "gave_up" });
  expect(digest.current).toBeNull();
});

test("foldJournal on a still-running run shows the running node", () => {
  const digest = foldJournal(lines([start(1000), opened("Write", 2000)]));
  expect(digest.current).toEqual({
    state: "Write",
    phase: "running",
    startedAt: 2000,
    lastHeartbeat: 2000,
  });
  expect(digest.hasEnd).toBe(false);
  expect(digest.visits).toEqual({ Write: 1 });
});

test("foldJournal surfaces a running node's agentSessionId, omits it when absent", () => {
  const withSession = foldJournal(
    lines([start(), opened("Write", 2000, { agentSessionId: "sess-123" })]),
  );
  expect(withSession.current).toEqual({
    state: "Write",
    phase: "running",
    startedAt: 2000,
    lastHeartbeat: 2000,
    agentSessionId: "sess-123",
  });

  const withoutSession = foldJournal(lines([start(), opened("Write", 2000)]));
  expect(withoutSession.current?.agentSessionId).toBeUndefined();
});

test("foldJournal: heartbeats neither inflate visits nor reset liveness", () => {
  const digest = foldJournal(
    lines([start(1000), opened("Write", 2000), heartbeat("Write", 2030), heartbeat("Write", 2060)]),
  );
  expect(digest.visits).toEqual({ Write: 1 });
  expect(digest.current?.phase).toBe("running");
  expect(digest.current?.lastHeartbeat).toBe(2060);
  expect(digest.runtimeMs).toBe(2060 - 1000); // heartbeats advance the span
});

test("stallWarning fires only for a running node with stale heartbeats", () => {
  const NOW = 200_000;
  const stale = foldJournal(lines([start(1000), opened("Write", 2000)]));
  // lastHeartbeat = 2000, now = 200_000 → far past the 90s stall window
  expect(stallWarning(stale, NOW)).toContain("stall suspected");
  const fresh = foldJournal(lines([start(1000), opened("Write", NOW - 1000)]));
  expect(stallWarning(fresh, NOW)).toBeNull();
  const done = foldJournal(
    lines([
      start(1000),
      opened("Write", 2000),
      succeeded("Write", 3000),
      runEnd("succeeded", 3000),
    ]),
  );
  expect(stallWarning(done, NOW)).toBeNull();
});

test("foldJournal surfaces a running node's nudgeAttempt/nudgeReason, omits them when absent", () => {
  const nudging = foldJournal(
    lines([
      start(),
      opened("Write", 2000, { agentSessionId: "sess-1" }),
      nudged("Write", 2050, 2, CrashKind.HandoffMissing),
      nudged("Write", 2100, 3, CrashKind.HandoffMissing),
    ]),
  );
  expect(nudging.current).toEqual({
    state: "Write",
    phase: "running",
    startedAt: 2000,
    lastHeartbeat: 2100, // the newest record on the visit, nudge or not
    agentSessionId: "sess-1",
    nudgeAttempt: 2,
    nudgeReason: CrashKind.HandoffMissing,
  });

  const plain = foldJournal(lines([start(), opened("Write", 2000)]));
  expect(plain.current?.nudgeAttempt).toBeUndefined();
  expect(plain.current?.nudgeReason).toBeUndefined();
});

test("foldJournal surfaces a running node's agentStepCount/agentIdleMs, omits them when absent", () => {
  const withProgress = foldJournal(
    lines([
      start(),
      opened("Write", 1000),
      heartbeat("Write", 2000, { agentStepCount: 5, agentIdleMs: 1200 }),
    ]),
  );
  expect(withProgress.current?.agentStepCount).toBe(5);
  expect(withProgress.current?.agentIdleMs).toBe(1200);

  const plain = foldJournal(lines([start(), opened("Write", 2000)]));
  expect(plain.current?.agentStepCount).toBeUndefined();
  expect(plain.current?.agentIdleMs).toBeUndefined();
});

test("agentStallWarning fires only once agent idle time (as of now) exceeds the threshold", () => {
  const NOW = 20 * 60_000; // 20 minutes
  // lastHeartbeat at t=0, agentIdleMs=1000 as of that heartbeat → live idle
  // is ~20 minutes by `now`, past the 15-minute default.
  const stale = foldJournal(
    lines([
      start(),
      opened("Write", 0),
      heartbeat("Write", 0, { agentStepCount: 3, agentIdleMs: 1000 }),
    ]),
  );
  const warning = agentStallWarning(stale, NOW);
  expect(warning).toContain("agent stall suspected");
  expect(warning).toContain("steps so far: 3");

  // Fresh heartbeat, same idle-as-of-heartbeat value → live idle is small.
  const fresh = foldJournal(
    lines([
      start(),
      opened("Write", NOW - 1000),
      heartbeat("Write", NOW - 1000, { agentStepCount: 3, agentIdleMs: 1000 }),
    ]),
  );
  expect(agentStallWarning(fresh, NOW)).toBeNull();
});

test("agentStallWarning never fires without agentIdleMs evidence (script dispatch, or no progress reported yet)", () => {
  const NOW = 20 * 60_000;
  const noProgress = foldJournal(lines([start(), opened("Build", 0)]));
  expect(agentStallWarning(noProgress, NOW)).toBeNull();
});

test("nudgeWarning fires only for a running node with an active nudge", () => {
  const nudging = foldJournal(
    lines([
      start(),
      opened("Write", 2000, { agentSessionId: "sess-1" }),
      nudged("Write", 2050, 2, CrashKind.HandoffMissing),
      nudged("Write", 2100, 3, CrashKind.HandoffMissing),
    ]),
  );
  expect(nudgeWarning(nudging)).toBe("nudging attempt 2/3 (handoff-missing) — supervisor decides");

  const plain = foldJournal(lines([start(), opened("Write", 2000)]));
  expect(nudgeWarning(plain)).toBeNull();

  const done = foldJournal(
    lines([
      start(),
      opened("Write", 2000, { agentSessionId: "sess-1" }),
      nudged("Write", 2050, 2, CrashKind.HandoffMissing),
      succeeded("Write", 2500, "ok", { attempt: 2 }),
    ]),
  );
  expect(nudgeWarning(done)).toBeNull();
});

test("foldJournal surfaces a running node's limitBackoff, omits it when absent", () => {
  const waiting = foldJournal(
    lines([
      start(),
      opened("Write", 2000),
      waited("Write", 2100, {
        probe: 1,
        nextAttemptAt: 2600,
        waitedMs: 600,
        detail: "Usage limit reached for 5 hour.",
      }),
    ]),
  );
  expect(waiting.current?.limitBackoff).toEqual({
    probe: 1,
    nextAttemptAt: 2600,
    waitedMs: 600,
    detail: "Usage limit reached for 5 hour.",
  });

  const plain = foldJournal(lines([start(), opened("Write", 2000)]));
  expect(plain.current?.limitBackoff).toBeUndefined();
});

test("limitWarning renders the probe countdown from the latest wait marker", () => {
  const NOW = 3_600_000;
  // 22 minutes until the next attempt; defaults give a 24h/30min = 48 total.
  const digest = foldJournal(
    lines([
      start(NOW - 8 * 60_000),
      opened("Write", NOW - 8 * 60_000),
      waited("Write", NOW - 1_000, {
        probe: 3,
        nextAttemptAt: NOW + 22 * 60_000,
        waitedMs: 90 * 60_000,
      }),
    ]),
  );
  expect(limitWarning(digest, NOW)).toBe("usage limit — probe 3/48, next attempt in 22m");
});

test("limitWarning is null for a plain running heartbeat, and once the wait ends (the visit re-opened)", () => {
  const plain = foldJournal(lines([start(), opened("Write", 2000)]));
  expect(limitWarning(plain)).toBeNull();

  // The post-wait re-dispatch opens the visit again (same path, no
  // wait-marker since) — the warning must clear while the probe dispatch
  // itself is running.
  const probing = foldJournal(
    lines([
      start(),
      opened("Write", 2000),
      waited("Write", 2100, { probe: 1, nextAttemptAt: 2600, waitedMs: 600 }),
      opened("Write", 2600),
    ]),
  );
  expect(limitWarning(probing)).toBeNull();
});

test("foldJournal counts one visit per dispatch (REQ-3) — a retried visit's re-entry opens again", () => {
  // Write dispatched twice (the retry's re-entry; D-8 puts the attempt in
  // every record), then Test dispatched once.
  const digest = foldJournal(
    lines([
      start(1000),
      opened("Write", 1100, { attempt: 1 }),
      opened("Write", 1200, { attempt: 2 }),
      succeeded("Write", 1300, "ok", { attempt: 2 }),
      opened("Test", 1400),
    ]),
  );
  expect(digest.visits).toEqual({ Write: 2, Test: 1 });
});

test("foldJournal tolerates a torn trailing line (the parser skips it)", () => {
  const digest = foldJournal(`${lines([start(), opened("S", 2000)])}\n{torn`);
  expect(digest.current).toEqual({
    state: "S",
    phase: "running",
    startedAt: 2000,
    lastHeartbeat: 2000,
  });
});

test("classifyTerminal: the run-end outcome is authoritative, PID state irrelevant", () => {
  const done = lines([start(), runEnd("succeeded", 3000)]);
  expect(classifyTerminal(done, false)).toBe("succeeded");
  expect(classifyTerminal(done, true)).toBe("succeeded");

  const failed = lines([
    start(),
    opened("RunFailure", 2000),
    succeeded("RunFailure", 2500, "gave_up"),
    runEnd("failed", 3000),
  ]);
  expect(classifyTerminal(failed, true)).toBe("failed");
  expect(classifyTerminal(failed, false)).toBe("failed");

  const crashedRun = lines([
    start(),
    opened("S", 2000),
    crashed("S", 2600, 1, CrashKind.Timeout),
    runEnd("crashed", 2650),
  ]);
  expect(classifyTerminal(crashedRun, true)).toBe("crashed");
});

test("classifyTerminal: a crash recorded without a run-end still grades crashed", () => {
  // The process died between the node-crashed record and the run-end record.
  const died = lines([start(), opened("S", 2000), crashed("S", 2600, 1, CrashKind.Timeout)]);
  expect(classifyTerminal(died, false)).toBe("crashed");
});

test("classifyTerminal: no terminal outcome -> running if PID alive, else orphaned", () => {
  const runningJournal = lines([start(), opened("S", 2000)]);
  expect(classifyTerminal(runningJournal, true)).toBe("running");
  expect(classifyTerminal(runningJournal, false)).toBe("orphaned");
  expect(classifyTerminal("", false)).toBe("orphaned"); // missing journal + dead PID
  expect(classifyTerminal("", true)).toBe("running");
});

describe("foldReport", () => {
  test("one dispatch row per node-started->terminal pair", () => {
    const journal = lines([
      start(0),
      opened("Implement", 100),
      succeeded("Implement", 600, "implemented"),
      opened("Verify", 600),
      succeeded("Verify", 1600, "green"),
      runEnd("succeeded", 1600),
    ]);

    const report = foldReport(journal);
    expect(report.spanMs).toBe(1600);
    expect(report.dispatches).toHaveLength(2);
    expect(report.dispatches[0]).toEqual({
      state: "Implement",
      durationMs: 500,
      phase: "succeeded",
      event: "implemented",
    });
    expect(report.dispatches[1]).toEqual({
      state: "Verify",
      durationMs: 1000,
      phase: "succeeded",
      event: "green",
    });
    expect(report.visits).toEqual({ Implement: 1, Verify: 1 });
  });

  test("copies the node-started runner fields onto succeeded and crashed rows", () => {
    const journal = lines([
      start(),
      opened("Plan", 100, { runner: "claude", runnerKind: "claude-code" }),
      succeeded("Plan", 200, "ok"),
      opened("Build", 200, { runnerKind: "opencode" }),
      succeeded("Build", 300, "ok"),
      opened("Review", 300, { runner: "custom" }),
      crashed("Review", 400, 1, CrashKind.MalformedResult),
      runEnd("crashed", 400),
    ]);

    expect(
      foldReport(journal).dispatches.map((d) => [d.state, d.runner, d.runnerKind, d.durationMs]),
    ).toEqual([
      ["Plan", "claude", "claude-code", 100],
      ["Build", undefined, "opencode", 100],
      ["Review", "custom", undefined, 100],
    ]);
    const report = foldReport(journal);
    expect(report.dispatches[2]!.reason).toBe(CrashKind.MalformedResult);
    expect(report.crashReasons).toEqual(["malformed-result"]);
  });

  test("copies the supervisor session fields from workflow-start and omits them when absent", () => {
    const withSupervisor = lines([
      {
        type: RecordType.WorkflowStart,
        tick: { at: 1000, path: [], step: 0, attempt: 0 },
        body: {
          formatVersion: JOURNAL_FORMAT_VERSION,
          runId: R,
          pid: 4242,
          source: { dirty: false },
          shape: SHAPE,
          supervisorSessionId: "ses_open_1",
          supervisorHarness: "opencode",
        } satisfies WorkflowStartBody,
      },
      runEnd("succeeded", 1100),
    ]);
    const report = foldReport(withSupervisor);
    expect(report.supervisorSessionId).toBe("ses_open_1");
    expect(report.supervisorHarness).toBe("opencode");

    const without = foldReport(lines([start(), runEnd("succeeded", 1100)]));
    expect(without.supervisorSessionId).toBeUndefined();
    expect(without.supervisorHarness).toBeUndefined();
  });

  test("the run-end record is not a dispatch row", () => {
    // The legacy report carried the FAILED end marker as a zero-duration
    // row; the typed run-end outcome is the run's grading (D-24), not a
    // dispatch.
    const journal = lines([
      start(1000),
      opened("RunFailure", 2000),
      succeeded("RunFailure", 2500, "gave_up"),
      runEnd("failed", 3000),
    ]);
    const report = foldReport(journal);
    expect(report.dispatches).toHaveLength(1);
    expect(report.dispatches[0]!.state).toBe("RunFailure");
  });

  test("sums the agent-usage records of the run (REQ-16)", () => {
    const usage = (at: number, body: AgentUsageBody): KnownJournalRecord => ({
      type: RecordType.AgentUsage,
      tick: tick(at, ["Plan"]),
      body,
    });
    const journal = lines([
      start(0),
      opened("Plan", 100),
      usage(150, {
        inputTokens: 10,
        outputTokens: 4,
        reasoningTokens: 6,
        cachedInputTokens: 2,
        costUsd: 0.5,
      }),
      usage(200, { inputTokens: 1, outputTokens: 1 }),
      usage(250, { inputTokens: 3, outputTokens: 2, reasoningTokens: 4, costUsd: 0.25 }),
    ]);
    const report = foldReport(journal);
    expect(report.usage).toEqual({
      attempts: 3,
      inputTokens: 14,
      outputTokens: 7,
      reasoningTokens: 10,
      cachedInputTokens: 2,
      costUsd: 0.75,
    });
  });
});

describe("foldTaskList", () => {
  const LIST: TaskList = {
    id: "x",
    tasks: [
      { id: "T-1", title: "a", status: "done" },
      { id: "T-2", title: "b", status: "done" },
      { id: "T-3", title: "c", status: "in-progress" },
      { id: "T-4", title: "d", status: "pending" },
      { id: "T-5", title: "e", status: "failed" },
    ],
  };

  test("strict counts: done only; failed/pending/in-progress are all not-done", () => {
    expect(foldTaskList(LIST).done).toBe(2);
    expect(foldTaskList(LIST).total).toBe(5);
  });

  test("current is the file's in-progress task, null when nothing is in-progress", () => {
    expect(foldTaskList(LIST).current?.id).toBe("T-3");
    expect(
      foldTaskList({ id: "x", tasks: [{ id: "T-1", title: "a", status: "pending" }] }).current,
    ).toBeNull();
  });

  test("no stall when exactly one (or zero) task is in-progress", () => {
    expect(foldTaskList(LIST).stall).toBeNull();
    expect(foldTaskList({ id: "x", tasks: [] }).stall).toBeNull();
  });

  test("stall when the list names more than one current task", () => {
    const digest = foldTaskList({
      id: "x",
      tasks: [
        { id: "T-1", title: "a", status: "in-progress" },
        { id: "T-2", title: "b", status: "in-progress" },
      ],
    });
    expect(digest.stall).toContain("2 tasks in-progress");
    expect(digest.current?.id).toBe("T-1");
  });
});
