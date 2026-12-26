import { describe, expect, test } from "bun:test";
import { parseJournal } from "./journal.ts";
import { CrashKind, JOURNAL_FORMAT_VERSION, RecordType, type WorkflowTick } from "./records.ts";
import { foldRun } from "./run-fold.ts";
import type { WorkflowShape } from "./shape.ts";

const RUN_TICK: WorkflowTick = { at: 1_700_000_000_000, path: [], step: 0, attempt: 0 };

function tick(at: number, path: string[] = ["classify"], step = 1, attempt = 1): WorkflowTick {
  return { at, path, step, attempt };
}

const SHAPE: WorkflowShape = {
  start: "classify",
  nodes: [{ id: "classify", title: "classify", kind: "script", transitions: [] }],
};

function workflowStartBody() {
  return {
    formatVersion: JOURNAL_FORMAT_VERSION,
    runId: "r1",
    pid: 42,
    message: "demo run",
    repositoryRemote: "git@github.com:psimona/darkf.git",
    source: { commit: "abc123", dirty: false },
    shape: SHAPE,
  };
}

function journal(...lines: (object | string)[]): string {
  return `${lines.map((l) => (typeof l === "string" ? l : JSON.stringify(l))).join("\n")}\n`;
}

function fold(...lines: (object | string)[]) {
  return foldRun(parseJournal(journal(...lines)));
}

describe("foldRun", () => {
  test("a journal with heartbeats folds one visit per dispatch (REQ-3)", () => {
    const digest = fold(
      { type: RecordType.WorkflowStart, tick: RUN_TICK, body: workflowStartBody() },
      {
        type: RecordType.NodeStarted,
        tick: tick(1_000),
        body: { runner: "cc", runnerKind: "claude-code" },
      },
      {
        type: RecordType.Heartbeat,
        tick: tick(2_000),
        body: { agentStepCount: 3, agentIdleMs: 500 },
      },
      { type: RecordType.Heartbeat, tick: tick(3_000), body: { agentStepCount: 7 } },
      { type: RecordType.NodeSucceeded, tick: tick(4_000), body: { event: "ok" } },
    );
    expect(digest.visits).toHaveLength(1);
    expect(digest.visitCounts).toEqual({ classify: 1 });
    const visit = digest.visits[0]!;
    expect(visit.phase).toBe("succeeded");
    expect(visit.event).toBe("ok");
    expect(visit.startedAt).toBe(1_000);
    expect(visit.endedAt).toBe(4_000);
    expect(visit.durationMs).toBe(3_000);
    expect(visit.attempt).toBe(1);
    expect(visit.runner).toBe("cc");
    expect(visit.runnerKind).toBe("claude-code");
  });

  test("heartbeat, node-nudge and wait-marker refresh the open visit and open no new one (REQ-3)", () => {
    const digest = fold(
      { type: RecordType.WorkflowStart, tick: RUN_TICK, body: workflowStartBody() },
      { type: RecordType.NodeStarted, tick: tick(1_000), body: { agentSessionId: "s1" } },
      {
        type: RecordType.WaitMarker,
        tick: tick(3_000),
        body: {
          probe: 2,
          nextAttemptAt: 9_000,
          waitedMs: 60_000,
          detail: "Usage limit reached for 5 hour.",
        },
      },
      {
        type: RecordType.Heartbeat,
        tick: tick(4_000),
        body: { agentStepCount: 9, agentIdleMs: 1_000 },
      },
      { type: RecordType.NodeNudge, tick: tick(5_000), body: { reason: CrashKind.UsageLimit } },
    );
    expect(digest.visits).toHaveLength(0);
    expect(digest.visitCounts).toEqual({ classify: 1 });
    const current = digest.current!;
    expect(current.path).toEqual(["classify"]);
    expect(current.step).toBe(1);
    expect(current.startedAt).toBe(1_000);
    expect(current.lastAt).toBe(5_000);
    expect(current.lastHeartbeatAt).toBe(4_000);
    expect(current.agentStepCount).toBe(9);
    expect(current.agentIdleMs).toBe(1_000);
    expect(current.nudges).toBe(1);
    expect(current.lastNudge).toEqual({ reason: CrashKind.UsageLimit, attempt: 1 });
    expect(current.wait).toEqual({
      probe: 2,
      nextAttemptAt: 9_000,
      waitedMs: 60_000,
      detail: "Usage limit reached for 5 hour.",
    });
    expect(current.agentSessionId).toBe("s1");
  });

  test("a refresh record on a closed or never-opened path opens no visit (REQ-3)", () => {
    const afterTerminal = fold(
      { type: RecordType.NodeStarted, tick: tick(1_000) },
      { type: RecordType.NodeSucceeded, tick: tick(2_000), body: {} },
      { type: RecordType.Heartbeat, tick: tick(3_000), body: { agentStepCount: 1 } },
      { type: RecordType.NodeNudge, tick: tick(4_000), body: { reason: CrashKind.Timeout } },
    );
    expect(afterTerminal.current).toBeNull();
    expect(afterTerminal.visits).toHaveLength(1);
    const neverOpened = fold(
      { type: RecordType.WorkflowStart, tick: RUN_TICK, body: workflowStartBody() },
      { type: RecordType.Heartbeat, tick: tick(1_000) },
      {
        type: RecordType.WaitMarker,
        tick: tick(2_000),
        body: { probe: 1, nextAttemptAt: 3_000, waitedMs: 1 },
      },
    );
    expect(neverOpened.current).toBeNull();
    expect(neverOpened.visitCounts).toEqual({});
  });

  test("each terminal closes its own visit, with the terminal record's evidence", () => {
    const digest = fold(
      { type: RecordType.NodeStarted, tick: tick(1_000, ["a"], 1), body: {} },
      { type: RecordType.NodeFailed, tick: tick(2_000, ["a"], 1), body: { event: "reject" } },
      { type: RecordType.NodeStarted, tick: tick(3_000, ["b"], 2), body: {} },
      {
        type: RecordType.NodeCrashed,
        tick: tick(4_000, ["b"], 2, 2),
        body: { reason: CrashKind.Timeout, text: "too slow" },
      },
    );
    expect(digest.visits).toHaveLength(2);
    expect(digest.visitCounts).toEqual({ a: 1, b: 1 });
    expect(digest.visits[0]).toMatchObject({ path: ["a"], phase: "failed", event: "reject" });
    expect(digest.visits[1]).toMatchObject({
      path: ["b"],
      step: 2,
      attempt: 2,
      phase: "crashed",
      crashReason: CrashKind.Timeout,
    });
    expect(digest.current).toBeNull();
  });

  test("a revisit of the same node at a new step is a second visit", () => {
    const digest = fold(
      { type: RecordType.NodeStarted, tick: tick(1_000, ["loop"], 1) },
      { type: RecordType.NodeSucceeded, tick: tick(2_000, ["loop"], 1), body: {} },
      { type: RecordType.NodeStarted, tick: tick(3_000, ["loop"], 2) },
      { type: RecordType.NodeSucceeded, tick: tick(4_000, ["loop"], 2), body: {} },
    );
    expect(digest.visitCounts).toEqual({ loop: 2 });
    expect(digest.visits).toHaveLength(2);
    expect(digest.visits.map((v) => v.step)).toEqual([1, 2]);
  });

  test("a visit inside a composite keeps its full path and counts on the leaf id", () => {
    const digest = fold(
      { type: RecordType.NodeStarted, tick: tick(1_000, ["outer", "inner"]) },
      { type: RecordType.NodeSucceeded, tick: tick(2_000, ["outer", "inner"]), body: {} },
    );
    expect(digest.visitCounts).toEqual({ inner: 1 });
    expect(digest.visits[0]!.path).toEqual(["outer", "inner"]);
  });

  test("a node-started for an already-open path supersedes the stale open", () => {
    const digest = fold(
      { type: RecordType.WorkflowStart, tick: RUN_TICK, body: workflowStartBody() },
      { type: RecordType.NodeStarted, tick: tick(1_000) },
      { type: RecordType.NodeStarted, tick: tick(2_000) },
    );
    // The stale open never got a terminal record, so it completes no visit;
    // the newest open is where the run is.
    expect(digest.visits).toHaveLength(0);
    expect(digest.visitCounts).toEqual({ classify: 2 });
    expect(digest.current!.startedAt).toBe(2_000);
  });

  test("sums the agent-usage records of a run; optional fields sum only from reported attempts (REQ-16)", () => {
    const digest = fold(
      {
        type: RecordType.AgentUsage,
        tick: tick(1_000, ["a"]),
        body: {
          inputTokens: 100,
          outputTokens: 10,
          reasoningTokens: 30,
          cachedInputTokens: 40,
          costUsd: 0.01,
        },
      },
      {
        type: RecordType.AgentUsage,
        tick: tick(2_000, ["b"]),
        body: { inputTokens: 200, outputTokens: 20 },
      },
      {
        type: RecordType.AgentUsage,
        tick: tick(3_000, ["c"]),
        body: { inputTokens: 300, outputTokens: 30, reasoningTokens: 10, cachedInputTokens: 60 },
      },
    );
    expect(digest.usage).toEqual({
      attempts: 3,
      inputTokens: 600,
      outputTokens: 60,
      reasoningTokens: 40,
      cachedInputTokens: 100,
      costUsd: 0.01,
    });
  });

  test("a run without agent attempts has a zero usage with no optional sums (REQ-16)", () => {
    const digest = fold({
      type: RecordType.WorkflowStart,
      tick: RUN_TICK,
      body: workflowStartBody(),
    });
    expect(digest.usage).toEqual({ attempts: 0, inputTokens: 0, outputTokens: 0 });
    expect("reasoningTokens" in digest.usage).toBe(false);
    expect("cachedInputTokens" in digest.usage).toBe(false);
    expect("costUsd" in digest.usage).toBe(false);
  });

  test("reports what the run is, where it is and how it ended from the journal alone (REQ-8)", () => {
    const partial = fold(
      { type: RecordType.WorkflowStart, tick: RUN_TICK, body: workflowStartBody() },
      { type: RecordType.NodeStarted, tick: tick(1_000) },
    );
    // What the run is, and where it is mid-run.
    expect(partial.runId).toBe("r1");
    expect(partial.pid).toBe(42);
    expect(partial.message).toBe("demo run");
    expect(partial.repositoryRemote).toBe("git@github.com:psimona/darkf.git");
    expect(partial.source).toEqual({ commit: "abc123", dirty: false });
    expect(partial.shape).toEqual(SHAPE);
    expect(partial.formatVersion).toBe(JOURNAL_FORMAT_VERSION);
    expect(partial.startedAt).toBe(RUN_TICK.at);
    expect(partial.outcome).toBeNull();
    expect(partial.current!.startedAt).toBe(1_000);

    const ended = fold(
      { type: RecordType.WorkflowStart, tick: RUN_TICK, body: workflowStartBody() },
      { type: RecordType.NodeStarted, tick: tick(1_000) },
      { type: RecordType.NodeSucceeded, tick: tick(2_000), body: { event: "ok" } },
      { type: RecordType.RunEnd, tick: tick(3_000), body: { outcome: "succeeded" } },
    );
    // How it ended.
    expect(ended.outcome).toBe("succeeded");
    expect(ended.endedAt).toBe(3_000);
    expect(ended.current).toBeNull();
  });

  test("folds the supervisor session id and harness from workflow-start and omits them when absent", () => {
    const withSupervisor = fold({
      type: RecordType.WorkflowStart,
      tick: RUN_TICK,
      body: {
        ...workflowStartBody(),
        supervisorSessionId: "ses_open_1",
        supervisorHarness: "opencode",
      },
    });
    expect(withSupervisor.supervisorSessionId).toBe("ses_open_1");
    expect(withSupervisor.supervisorHarness).toBe("opencode");

    const without = fold({
      type: RecordType.WorkflowStart,
      tick: RUN_TICK,
      body: workflowStartBody(),
    });
    expect(without.supervisorSessionId).toBeUndefined();
    expect(without.supervisorHarness).toBeUndefined();
  });

  test("a failed run keeps its outcome, crashed runs carry the crash kind", () => {
    const failed = fold(
      { type: RecordType.NodeStarted, tick: tick(1_000, ["gate"]) },
      { type: RecordType.NodeFailed, tick: tick(2_000, ["gate"]), body: { event: "fail" } },
      { type: RecordType.RunEnd, tick: tick(3_000), body: { outcome: "failed" } },
    );
    expect(failed.outcome).toBe("failed");
    const crashed = fold(
      { type: RecordType.NodeStarted, tick: tick(1_000, ["gate"]) },
      {
        type: RecordType.NodeCrashed,
        tick: tick(2_000, ["gate"]),
        body: { reason: CrashKind.MaxSteps },
      },
      { type: RecordType.RunEnd, tick: tick(3_000), body: { outcome: "crashed" } },
    );
    expect(crashed.outcome).toBe("crashed");
    expect(crashed.visits[0]!.crashReason).toBe(CrashKind.MaxSteps);
  });

  test("a run that dies in the registry build folds its identity with no outcome and no visit", () => {
    const digest = fold({
      type: RecordType.WorkflowStart,
      tick: RUN_TICK,
      body: workflowStartBody(),
    });
    expect(digest.runId).toBe("r1");
    expect(digest.shape).toEqual(SHAPE);
    expect(digest.outcome).toBeNull();
    expect(digest.current).toBeNull();
    expect(digest.visits).toHaveLength(0);
    expect(digest.visitCounts).toEqual({});
  });

  test("records of unknown types refresh the open visit and break nothing (REQ-10)", () => {
    const digest = fold(
      { type: RecordType.NodeStarted, tick: tick(1_000) },
      { type: "future-thing", tick: tick(1_500), body: { whatever: true } },
      { type: RecordType.NodeSucceeded, tick: tick(2_000), body: {} },
    );
    expect(digest.visits).toHaveLength(1);
    expect(digest.current).toBeNull();
    const stillOpen = fold(
      { type: RecordType.NodeStarted, tick: tick(1_000) },
      { type: "future-thing", tick: tick(1_500) },
    );
    expect(stillOpen.current!.lastAt).toBe(1_500);
    expect(stillOpen.visits).toHaveLength(0);
  });

  test("never throws on a journal whose bodies do not narrow (D-12: the body is the version's contract)", () => {
    const digest = fold(
      { type: RecordType.WorkflowStart, tick: RUN_TICK, body: { nonsense: true } },
      { type: RecordType.NodeStarted, tick: tick(1_000), body: { runner: 7 } },
      { type: RecordType.AgentUsage, tick: tick(1_500), body: { inputTokens: "many" } },
      { type: RecordType.Heartbeat, tick: tick(2_000), body: { agentStepCount: "high" } },
      { type: RecordType.NodeCrashed, tick: tick(3_000), body: { reason: "mystery" } },
      { type: RecordType.RunEnd, tick: tick(4_000), body: { outcome: "weird" } },
    );
    // The fold reads what it can and leaves the rest out, without failing.
    expect(digest.runId).toBeUndefined();
    expect(digest.startedAt).toBe(RUN_TICK.at);
    expect(digest.usage).toEqual({ attempts: 1, inputTokens: 0, outputTokens: 0 });
    expect(digest.visits[0]!.phase).toBe("crashed");
    expect(digest.visits[0]!.crashReason).toBeUndefined();
    expect(digest.outcome).toBeNull();
    expect(digest.endedAt).toBeUndefined();
  });

  test("folds an empty journal to an empty digest", () => {
    const digest = foldRun(parseJournal(""));
    expect(digest).toEqual({
      formatVersion: 0,
      outcome: null,
      current: null,
      visits: [],
      visitCounts: {},
      usage: { attempts: 0, inputTokens: 0, outputTokens: 0 },
    });
  });
});
