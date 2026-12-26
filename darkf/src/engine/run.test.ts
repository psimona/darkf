import { afterAll, expect, test } from "bun:test";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { mkdir, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, relative } from "node:path";
import { pathToFileURL } from "node:url";
import {
  AgentFailure,
  type AgentRunner,
  type AgentUsageBody,
  CrashKind,
  type DispatchInfo,
  EXIT,
  FAILED,
  type FileRef,
  foldRun,
  type HandoffBody,
  JOURNAL_FORMAT_VERSION,
  type KnownJournalRecord,
  type NodeResult,
  type ParsedRecord,
  parseJournal,
  type RecordRejectedBody,
  RecordType,
  type ScriptRunner,
  toWorkflowShape,
  type WorkflowDef,
  type WorkflowStartBody,
} from "../core/index.ts";
import {
  handoffFileName,
  journalFile,
  runDir,
  visitArtifactsFolderName,
} from "../core/run-paths.ts";

import { okOutputType } from "../test/ok-output.ts";
import { createNodeRecorder } from "./node-recorder.ts";
import { run as engineRun, type NodeFunctions, type NodeWriter, type RunOptions } from "./run.ts";

const noopAgent: AgentRunner = { run: async () => ({}) };
const noopScript: ScriptRunner = { run: async () => ({}) };

// Every run journals unconditionally now — keep that out of the repo by
// rooting every test run under a scratch temp dir instead of cwd.
const testRootDir = mkdtempSync(join(tmpdir(), "darkf-engine-test-"));
afterAll(() => rmSync(testRootDir, { recursive: true, force: true }));

function run(opts: Omit<RunOptions, "cwd">) {
  return engineRun({ ...opts, cwd: testRootDir });
}

/** The typed journal a run wrote, read back through `parseJournal`. */
function readJournal(runId: string): ParsedRecord[] {
  const path = join(testRootDir, ".darkf", "run", runId, "record", "journal.jsonl");
  return parseJournal(readFileSync(path, "utf8")).records;
}

test("runs a flat workflow to completion via on/next", async () => {
  const workflow: WorkflowDef = {
    initial: "Plan",
    states: {
      Plan: {
        type: "agent",
        outputType: okOutputType,
        agent: { model: "test-model" },
        prompt: "plan",
        on: { approved: "Build" },
      },
      Build: { type: "script", file: "build.ts", next: "Review" },
      Review: {
        type: "agent",
        outputType: okOutputType,
        agent: { model: "test-model" },
        prompt: "review",
        on: { done: EXIT, changes_requested: "Build" },
      },
    },
  };

  let reviewCalls = 0;
  const agentRunner: AgentRunner = {
    run: async (id) => {
      if (id === "Plan") return { event: "approved" };
      reviewCalls++;
      return { event: reviewCalls === 1 ? "changes_requested" : "done" };
    },
  };

  const result = await run({ workflow, agentRunner, scriptRunner: noopScript });

  expect(result.node.phase).toBe("succeeded");
  expect(result.trace.map((t) => t.state)).toEqual(["Plan", "Build", "Review", "Build", "Review"]);
});

test("supports a cross-scope edge directly out of a composite", async () => {
  const workflow: WorkflowDef = {
    initial: "Plan",
    states: {
      Plan: {
        type: "agent",
        outputType: okOutputType,
        agent: { model: "test-model" },
        prompt: "plan",
        on: { approved: "Implement" },
      },
      Implement: {
        initial: "Write",
        states: {
          Write: { type: "script", file: "write.ts", next: "Test" },
          Test: { type: "script", file: "test.ts", on: { passed: "Review" } },
        },
      },
      Review: {
        type: "agent",
        outputType: okOutputType,
        agent: { model: "test-model" },
        prompt: "review",
        on: { done: EXIT },
      },
    },
  };

  const agentRunner: AgentRunner = {
    run: async (id) => (id === "Plan" ? { event: "approved" } : { event: "done" }),
  };
  const scriptRunner: ScriptRunner = {
    run: async (id) => (id === "Test" ? { event: "passed" } : {}),
  };

  const result = await run({ workflow, agentRunner, scriptRunner });

  expect(result.node.phase).toBe("succeeded");
  expect(result.trace.map((t) => t.state)).toEqual(["Plan", "Write", "Test", "Review"]);
});

test("supports re-entry into a leaf inside a different composite", async () => {
  const workflow: WorkflowDef = {
    initial: "Implement",
    states: {
      Implement: {
        initial: "Write",
        states: {
          Write: { type: "script", file: "write.ts", next: "Test" },
          Test: { type: "script", file: "test.ts", on: { passed: "Review", failed: "Write" } },
        },
      },
      Review: {
        type: "agent",
        outputType: okOutputType,
        agent: { model: "test-model" },
        prompt: "review",
        on: { done: EXIT, changes_requested: "Write" },
      },
    },
  };

  let testAttempts = 0;
  let reviewCalls = 0;
  const scriptRunner: ScriptRunner = {
    run: async (id) => {
      if (id === "Test") {
        testAttempts++;
        return { event: testAttempts === 1 ? "failed" : "passed" };
      }
      return {};
    },
  };
  const agentRunner: AgentRunner = {
    run: async () => {
      reviewCalls++;
      return { event: reviewCalls === 1 ? "changes_requested" : "done" };
    },
  };

  const result = await run({ workflow, agentRunner, scriptRunner });

  expect(result.node.phase).toBe("succeeded");
  expect(result.trace.map((t) => t.state)).toEqual([
    "Write",
    "Test",
    "Write",
    "Test",
    "Review",
    "Write",
    "Test",
    "Review",
  ]);
});

test("crashes with a no-transition reason when a returned event matches no route", async () => {
  const workflow: WorkflowDef = {
    initial: "Solo",
    states: { Solo: { type: "script", file: "solo.ts", on: { ok: EXIT } } },
  };
  const scriptRunner: ScriptRunner = { run: async () => ({ event: "not_ok" }) };

  const result = await run({ workflow, agentRunner: noopAgent, scriptRunner });

  expect(result.node.phase).toBe("crashed");
  if (result.node.phase === "crashed") {
    expect(result.node.reason).toEqual({ kind: "no-transition", state: "Solo", event: "not_ok" });
  }
});

test("crashes eagerly with invalid-workflow for a dead-end leaf, before any dispatch", async () => {
  const workflow: WorkflowDef = {
    initial: "Solo",
    states: { Solo: { type: "script", file: "solo.ts" } }, // no on, no next
  };
  let calls = 0;
  const scriptRunner: ScriptRunner = {
    run: async () => {
      calls++;
      return {};
    },
  };

  const result = await run({ workflow, agentRunner: noopAgent, scriptRunner });

  expect(calls).toBe(0); // never dispatched — caught before the first enter()
  expect(result.node.phase).toBe("crashed");
  if (result.node.phase === "crashed") {
    expect(result.node.reason).toEqual({
      kind: "invalid-workflow",
      errors: [{ kind: "dead-end-leaf", state: "Solo" }],
    });
  }
});

test("crashes eagerly with invalid-workflow for an unresolved on/next target", async () => {
  const workflow: WorkflowDef = {
    initial: "Solo",
    states: { Solo: { type: "script", file: "solo.ts", next: "Nope" } },
  };

  const result = await run({ workflow, agentRunner: noopAgent, scriptRunner: noopScript });

  expect(result.node.phase).toBe("crashed");
  if (result.node.phase === "crashed") {
    expect(result.node.reason).toEqual({
      kind: "invalid-workflow",
      errors: [{ kind: "unresolved-target", from: "Solo", target: "Nope" }],
    });
  }
});

test("crashes eagerly with invalid-workflow for a composite initial-cycle, instead of hanging", async () => {
  const workflow: WorkflowDef = {
    initial: "A",
    states: {
      A: { initial: "B", states: { LeafA: { type: "script", file: "leaf.ts", next: EXIT } } },
      B: { initial: "A", states: { LeafB: { type: "script", file: "leaf.ts", next: EXIT } } },
    },
  };

  const result = await run({ workflow, agentRunner: noopAgent, scriptRunner: noopScript });

  expect(result.node.phase).toBe("crashed");
  if (result.node.phase === "crashed") {
    expect(result.node.reason).toEqual({
      kind: "invalid-workflow",
      errors: [{ kind: "initial-cycle", cycle: ["A", "B"] }],
    });
  }
});

test("crashes eagerly with invalid-workflow for an agent leaf without an outputType, before any dispatch", async () => {
  const workflow: WorkflowDef = {
    initial: "Solo",
    states: { Solo: { type: "agent", agent: { model: "test-model" }, prompt: "p", next: EXIT } },
  };
  let calls = 0;
  const agentRunner: AgentRunner = {
    run: async () => {
      calls++;
      return {};
    },
  };

  const result = await run({ workflow, agentRunner, scriptRunner: noopScript });

  expect(calls).toBe(0); // never dispatched — caught before the first enter()
  expect(result.node.phase).toBe("crashed");
  if (result.node.phase === "crashed") {
    expect(result.node.reason).toEqual({
      kind: "invalid-workflow",
      errors: [{ kind: "missing-output-type", state: "Solo" }],
    });
  }
});

test("crashes with a duplicate-id reason instead of throwing", async () => {
  const workflow: WorkflowDef = {
    initial: "A",
    states: {
      A: { type: "script", file: "a.ts", next: "B" },
      Wrapper: {
        initial: "A",
        states: { A: { type: "script", file: "a.ts" } },
      },
    },
  } as unknown as WorkflowDef;

  const result = await run({ workflow, agentRunner: noopAgent, scriptRunner: noopScript });

  expect(result.node.phase).toBe("crashed");
  if (result.node.phase === "crashed") {
    expect(result.node.reason).toEqual({ kind: "duplicate-id", id: "A" });
  }
});

test("retries a crashing leaf up to `retries` times then succeeds", async () => {
  const workflow: WorkflowDef = {
    initial: "Flaky",
    states: { Flaky: { type: "script", file: "flaky.ts", retries: 2, on: { ok: EXIT } } },
  };

  let calls = 0;
  const scriptRunner: ScriptRunner = {
    run: async () => {
      calls++;
      if (calls < 3) throw new Error("transient boom");
      return { event: "ok" };
    },
  };

  const result = await run({ workflow, agentRunner: noopAgent, scriptRunner });

  expect(result.node.phase).toBe("succeeded");
  expect(calls).toBe(3);
});

test("crashes with runner-error after exhausting retries", async () => {
  const workflow: WorkflowDef = {
    initial: "Flaky",
    states: { Flaky: { type: "script", file: "flaky.ts", retries: 1, on: { ok: EXIT } } },
  };

  let calls = 0;
  const scriptRunner: ScriptRunner = {
    run: async () => {
      calls++;
      throw new Error("always boom");
    },
  };

  const result = await run({ workflow, agentRunner: noopAgent, scriptRunner });

  expect(calls).toBe(2); // 1 initial attempt + 1 retry
  expect(result.node.phase).toBe("crashed");
  if (result.node.phase === "crashed") {
    expect(result.node.reason).toEqual({ kind: "runner-error", error: "always boom" });
    expect(result.node.attempt).toBe(2);
  }
});

test("crashes with a timeout reason when a runner exceeds timeoutMs", async () => {
  const workflow: WorkflowDef = {
    initial: "Slow",
    states: { Slow: { type: "script", file: "slow.ts", timeoutMs: 10, on: { ok: EXIT } } },
  };

  const scriptRunner: ScriptRunner = {
    run: async () => {
      await new Promise((r) => setTimeout(r, 50));
      return { event: "ok" };
    },
  };

  const result = await run({ workflow, agentRunner: noopAgent, scriptRunner });

  expect(result.node.phase).toBe("crashed");
  if (result.node.phase === "crashed") {
    expect(result.node.reason).toEqual({ kind: "timeout", elapsedMs: 10 });
  }
});

test("onEvent fires for every transition, including retries", async () => {
  const workflow: WorkflowDef = {
    initial: "Flaky",
    states: { Flaky: { type: "script", file: "flaky.ts", retries: 1, on: { ok: EXIT } } },
  };

  let calls = 0;
  const scriptRunner: ScriptRunner = {
    run: async () => {
      calls++;
      if (calls === 1) throw new Error("boom");
      return { event: "ok" };
    },
  };

  const events: KnownJournalRecord[] = [];
  await run({ workflow, agentRunner: noopAgent, scriptRunner, onEvent: (e) => events.push(e) });

  // The typed stream: the run's begin, the leaf's dispatches, the visit's
  // handoff, then the run's end. The begin marker is the `workflow-start`
  // record (REQ-2); the end marker is the `run-end` record (D-24). The
  // visit's handoff record follows the terminal record (REQ-15, design.md
  // "Ending a leaf visit (engine)").
  expect(events.map((e) => e.type)).toEqual([
    RecordType.WorkflowStart, // line 1: the run's own identity (REQ-2)
    RecordType.NodeStarted, // attempt 1 opens
    RecordType.NodeStarted, // attempt 2 (retry re-entry; the Node recorder dedupes opens per visit)
    RecordType.NodeSucceeded, // leaf success (Flaky)
    RecordType.Handoff, // the visit's handoff file, referenced (REQ-15)
    RecordType.RunEnd,
  ]);
  // The leaf's records share the visit's path, step and terminal attempt.
  const flaky = events.filter((e) => e.tick.path[0] === "Flaky");
  expect(flaky.map((e) => e.type)).toEqual([
    RecordType.NodeStarted,
    RecordType.NodeStarted,
    RecordType.NodeSucceeded,
    RecordType.Handoff,
  ]);
  expect(flaky.map((e) => e.tick.attempt)).toEqual([1, 2, 2, 2]);
  expect(flaky.every((e) => e.tick.step === 1 && e.tick.path.length === 1)).toBe(true);
  expect(events.at(-1)!.type).toBe(RecordType.RunEnd);
});

test("always journals typed records to .darkf/run/<runId>/record/journal.jsonl, unconditionally", async () => {
  const workflow: WorkflowDef = {
    initial: "Solo",
    states: { Solo: { type: "script", file: "solo.ts", on: { ok: EXIT } } },
  };
  const scriptRunner: ScriptRunner = { run: async () => ({ event: "ok" }) };

  const result = await run({ workflow, agentRunner: noopAgent, scriptRunner });

  const records = readJournal(result.runId);
  // The run's begin opens the journal (REQ-2), the dispatch opens, the
  // visit closes with its verdict, the visit's handoff follows, the run
  // ends — every line a typed record of the registry (REQ-1, REQ-3,
  // REQ-15).
  expect(records.map((r) => r.type)).toEqual([
    RecordType.WorkflowStart,
    RecordType.NodeStarted,
    RecordType.NodeSucceeded,
    RecordType.Handoff,
    RecordType.RunEnd,
  ]);
  const [, started, succeeded, handoff, runEnd] = records;
  expect(started?.tick).toMatchObject({ path: ["Solo"], step: 1, attempt: 1 });
  expect(succeeded?.tick).toMatchObject({ path: ["Solo"], step: 1, attempt: 1 });
  expect(handoff?.tick).toMatchObject({ path: ["Solo"], step: 1, attempt: 1 });
  // The run's own records carry the run-level tick: the empty path, step 0,
  // attempt 0 (REQ-2), and the outcome of the run (REQ-3, D-24).
  expect(runEnd?.tick).toEqual({
    at: expect.any(Number),
    path: [],
    step: 0,
    attempt: 0,
  });
  if (runEnd?.type === RecordType.RunEnd) expect(runEnd.body).toEqual({ outcome: "succeeded" });
});

// --- workflow-start: line 1 carries the run's own identity (REQ-2, REQ-4) ---

test("the journal opens with workflow-start as line 1, carrying run id, formatVersion, git source and shape", async () => {
  const workflow: WorkflowDef = {
    initial: "Solo",
    states: { Solo: { type: "script", file: "solo.ts", on: { ok: EXIT } } },
  };
  const scriptRunner: ScriptRunner = { run: async () => ({ event: "ok" }) };

  const result = await run({
    workflow,
    agentRunner: noopAgent,
    scriptRunner,
    message: "demo run",
    repositoryRemote: "git@github.com:psimona/darkf.git",
    source: { commit: "abc123", dirty: false },
  });

  // `head -1` shows the `workflow-start` record with the run id (REQ-2): the
  // first physical line of the file, before the first dispatch's records.
  const journalPath = join(testRootDir, ".darkf", "run", result.runId, "record", "journal.jsonl");
  const firstLine = JSON.parse(readFileSync(journalPath, "utf8").split("\n")[0]!) as {
    type: string;
    tick: { at: number; path: string[]; step: number; attempt: number };
    body: { runId: string; formatVersion: number };
  };
  expect(firstLine.type).toBe("workflow-start");
  expect(firstLine.body.runId).toBe(result.runId);
  expect(firstLine.body.formatVersion).toBe(JOURNAL_FORMAT_VERSION);
  // The run-level tick: the empty path, step 0, attempt 0 (REQ-2).
  expect(firstLine.tick).toEqual({
    at: expect.any(Number),
    path: [],
    step: 0,
    attempt: 0,
  });

  const start = readJournal(result.runId)[0];
  expect(start?.type).toBe(RecordType.WorkflowStart);
  if (start?.type === RecordType.WorkflowStart) {
    // The parse keeps a raw envelope beside the known record, so the body
    // needs the same narrowing the run fold applies (run-fold.ts, bodyOf).
    const body = start.body as WorkflowStartBody;
    expect(body).toEqual({
      formatVersion: JOURNAL_FORMAT_VERSION,
      runId: result.runId,
      pid: process.pid,
      message: "demo run",
      repositoryRemote: "git@github.com:psimona/darkf.git",
      source: { commit: "abc123", dirty: false },
      // The flow of the workflow: the shape `toWorkflowShape` maps from the
      // definition, no `workflow.ts` content beyond it (REQ-4).
      shape: toWorkflowShape(workflow),
    });
    expect(body.shape.start).toBe(workflow.initial);
    expect(body.shape.nodes.map((n) => n.id)).toEqual(["Solo"]);
  }
});

test("the journal records the caller-supplied supervisor session in workflow-start", async () => {
  const workflow: WorkflowDef = {
    initial: "Solo",
    states: { Solo: { type: "script", file: "solo.ts", on: { ok: EXIT } } },
  };
  const scriptRunner: ScriptRunner = { run: async () => ({ event: "ok" }) };

  const result = await run({
    workflow,
    agentRunner: noopAgent,
    scriptRunner,
    supervisor: { sessionId: "ses_open_1", harness: "opencode" },
  });

  const start = readJournal(result.runId)[0];
  expect(start?.type).toBe(RecordType.WorkflowStart);
  if (start?.type === RecordType.WorkflowStart) {
    const body = start.body as WorkflowStartBody;
    expect(body.supervisorSessionId).toBe("ses_open_1");
    expect(body.supervisorHarness).toBe("opencode");
  }
});

test("a caller that read no git state leaves the workflow-start source dirty with no commit", async () => {
  const workflow: WorkflowDef = {
    initial: "Solo",
    states: { Solo: { type: "script", file: "solo.ts", on: { ok: EXIT } } },
  };
  const scriptRunner: ScriptRunner = { run: async () => ({ event: "ok" }) };

  const result = await run({ workflow, agentRunner: noopAgent, scriptRunner });

  const start = readJournal(result.runId)[0];
  expect(start?.type).toBe(RecordType.WorkflowStart);
  if (start?.type === RecordType.WorkflowStart) {
    const body = start.body as WorkflowStartBody;
    // The shape a source outside a git repository leaves (design.md,
    // "Failure Behavior"): no commit, dirty — and the optional identity
    // fields stay absent.
    expect(body.source).toEqual({ dirty: true });
    expect(body.source.commit).toBeUndefined();
    expect(body.repositoryRemote).toBeUndefined();
    expect(body.message).toBeUndefined();
    expect(body.supervisorSessionId).toBeUndefined();
    expect(body.supervisorHarness).toBeUndefined();
  }
});

test("a run that dies in the registry build leaves a journal that still opens with workflow-start", async () => {
  const workflow: WorkflowDef = {
    initial: "A",
    states: {
      A: { type: "script", file: "a.ts", next: "B" },
      Wrapper: {
        initial: "A",
        states: { A: { type: "script", file: "a.ts" } },
      },
    },
  } as unknown as WorkflowDef;

  const result = await run({ workflow, agentRunner: noopAgent, scriptRunner: noopScript });

  // The write precedes the registry build (REQ-2): even the duplicate-id
  // crash there cannot lose the run's identity.
  expect(result.node.phase).toBe("crashed");
  const records = readJournal(result.runId);
  expect(records[0]?.type).toBe(RecordType.WorkflowStart);
  if (records[0]?.type === RecordType.WorkflowStart) {
    expect((records[0].body as WorkflowStartBody).runId).toBe(result.runId);
  }
});

test("validate rejects a well-formed but semantically bad result, consuming a retry", async () => {
  const workflow: WorkflowDef = {
    initial: "Picky",
    states: {
      Picky: {
        type: "script",
        file: "picky.ts",
        retries: 1,
        on: { ok: EXIT },
        validate: (result) =>
          result.output === "good" ? undefined : "expected output to be 'good'",
      },
    },
  };

  let calls = 0;
  const scriptRunner: ScriptRunner = {
    run: async () => {
      calls++;
      return { event: "ok", output: calls === 1 ? "bad" : "good" };
    },
  };

  const result = await run({ workflow, agentRunner: noopAgent, scriptRunner });

  expect(calls).toBe(2);
  expect(result.node.phase).toBe("succeeded");
});

test("crashes with cycle-limit when a multi-leaf loop exceeds a composite's maxCycles", async () => {
  const workflow: WorkflowDef = {
    initial: "Implement",
    states: {
      Implement: {
        initial: "Write",
        maxCycles: 3,
        states: {
          Write: { type: "script", file: "write.ts", next: "Test" },
          Test: { type: "script", file: "test.ts", on: { failed: "Write" } },
        },
      },
    },
  };

  const scriptRunner: ScriptRunner = {
    run: async (id) => (id === "Test" ? { event: "failed" } : {}),
  };

  const result = await run({ workflow, agentRunner: noopAgent, scriptRunner });

  expect(result.node.phase).toBe("crashed");
  if (result.node.phase === "crashed") {
    expect(result.node.reason).toEqual({ kind: "cycle-limit", composite: "Implement", cycles: 3 });
  }
});

test("maxCycles does not fire when the loop finishes within budget", async () => {
  const workflow: WorkflowDef = {
    initial: "Implement",
    states: {
      Implement: {
        initial: "Write",
        maxCycles: 10,
        states: {
          Write: { type: "script", file: "write.ts", next: "Test" },
          Test: { type: "script", file: "test.ts", on: { passed: EXIT, failed: "Write" } },
        },
      },
    },
  };

  let calls = 0;
  const scriptRunner: ScriptRunner = {
    run: async (id) => {
      if (id !== "Test") return {};
      calls++;
      return { event: calls === 1 ? "failed" : "passed" };
    },
  };

  const result = await run({ workflow, agentRunner: noopAgent, scriptRunner });

  expect(result.node.phase).toBe("succeeded");
});

test("maxCycles resets when a composite is re-entered after leaving it", async () => {
  // Router dispatches Implement twice; each pass is exactly 4 leaf dispatches
  // (Write, Test-failed, Write, Test-passed) under maxCycles: 4 — individually
  // within budget, but 8 combined would exceed it if the counter never reset
  // between passes (the exact bug cluster-tdd-loop-port reproduced: a cap
  // sized for one scope's dispatch count tripping on a second, healthy scope).
  const workflow: WorkflowDef = {
    initial: "Router",
    states: {
      Router: { type: "script", file: "router.ts", on: { go: "Implement", done: EXIT } },
      Implement: {
        initial: "Write",
        maxCycles: 4,
        states: {
          Write: { type: "script", file: "write.ts", next: "Test" },
          Test: { type: "script", file: "test.ts", on: { failed: "Write", passed: "Router" } },
        },
      },
    },
  };

  let routerCalls = 0;
  let testCalls = 0;
  const scriptRunner: ScriptRunner = {
    run: async (id) => {
      if (id === "Router") {
        routerCalls++;
        return { event: routerCalls <= 2 ? "go" : "done" };
      }
      if (id === "Test") {
        testCalls++;
        return { event: testCalls % 2 === 1 ? "failed" : "passed" };
      }
      return {};
    },
  };

  const result = await run({ workflow, agentRunner: noopAgent, scriptRunner });

  expect(result.node.phase).toBe("succeeded");
  expect(result.trace.map((t) => t.state)).toEqual([
    "Router",
    "Write",
    "Test",
    "Write",
    "Test",
    "Router",
    "Write",
    "Test",
    "Write",
    "Test",
    "Router",
  ]);
});

test("maxCycles still fires for a genuinely runaway single pass, unaffected by the reset", async () => {
  // Same shape as the re-entry test above, but Test never passes — one
  // continuous pass through Implement must still trip its own maxCycles,
  // proving the fix didn't weaken the breaker for its original job.
  const workflow: WorkflowDef = {
    initial: "Implement",
    states: {
      Implement: {
        initial: "Write",
        maxCycles: 4,
        states: {
          Write: { type: "script", file: "write.ts", next: "Test" },
          Test: { type: "script", file: "test.ts", on: { failed: "Write" } },
        },
      },
    },
  };

  const scriptRunner: ScriptRunner = {
    run: async (id) => (id === "Test" ? { event: "failed" } : {}),
  };

  const result = await run({ workflow, agentRunner: noopAgent, scriptRunner });

  expect(result.node.phase).toBe("crashed");
  if (result.node.phase === "crashed") {
    expect(result.node.reason).toEqual({ kind: "cycle-limit", composite: "Implement", cycles: 4 });
  }
});

test("a composite's cycle counter is not reset just because a nested composite is freshly entered", async () => {
  // A (inside Outer) -> Inner (nested inside Outer, generous maxCycles) -> back
  // to A. Outer's own counter must keep accumulating across that hop into
  // Inner and back — proving composites reset independently by their own
  // presence in the previous dispatch's scopePath, not by a descendant's.
  const workflow: WorkflowDef = {
    initial: "Outer",
    states: {
      Outer: {
        initial: "A",
        maxCycles: 2,
        states: {
          A: { type: "script", file: "a.ts", on: { toInner: "Inner" } },
          Inner: {
            initial: "B",
            maxCycles: 10,
            states: {
              B: { type: "script", file: "b.ts", on: { back: "A" } },
            },
          },
        },
      },
    },
  };

  const scriptRunner: ScriptRunner = {
    run: async (id) => (id === "A" ? { event: "toInner" } : { event: "back" }),
  };

  const result = await run({ workflow, agentRunner: noopAgent, scriptRunner });

  expect(result.node.phase).toBe("crashed");
  if (result.node.phase === "crashed") {
    expect(result.node.reason).toEqual({ kind: "cycle-limit", composite: "Outer", cycles: 2 });
  }
  expect(result.trace.map((t) => t.state)).toEqual(["A", "B"]);
});

test("crashes with validation-failed after exhausting retries", async () => {
  const workflow: WorkflowDef = {
    initial: "Picky",
    states: {
      Picky: {
        type: "script",
        file: "picky.ts",
        on: { ok: EXIT },
        validate: () => "always rejected",
      },
    },
  };

  const scriptRunner: ScriptRunner = { run: async () => ({ event: "ok" }) };

  const result = await run({ workflow, agentRunner: noopAgent, scriptRunner });

  expect(result.node.phase).toBe("crashed");
  if (result.node.phase === "crashed") {
    expect(result.node.reason).toEqual({ kind: "validation-failed", message: "always rejected" });
    expect(result.node.attempt).toBe(1);
  }
});

test("threads agentSessionId and previousFailure into DispatchInfo across nudges and retries", async () => {
  const workflow: WorkflowDef = {
    initial: "Agentic",
    states: {
      Agentic: {
        type: "agent",
        outputType: okOutputType,
        agent: { model: "test-model" },
        prompt: "do it",
        retries: 1,
        on: { ok: EXIT },
        validate: (result) => (result.event === "ok" ? undefined : "expected event 'ok'"),
      },
    },
  };

  const infos: DispatchInfo[] = [];
  const agentRunner: AgentRunner = {
    run: async (_id, _def, _handoff, info) => {
      infos.push(info);
      if (info.attempt === 1) return { event: "retry_me", agentSessionId: "sess-123" };
      return { event: "ok" };
    },
  };

  const result = await run({ workflow, agentRunner, scriptRunner: noopScript });

  expect(result.node.phase).toBe("succeeded");
  expect(infos[0]).toMatchObject({
    attempt: 1,
    agentSessionId: undefined,
    previousFailure: undefined,
  });
  // A validate rejection with a session nudges in-session (up to three,
  // docs/specs/_built/output-validation): the attempt stays 1 while previousFailure
  // and the carried session id thread through every nudge dispatch.
  expect(infos).toHaveLength(5); // fresh + 3 nudges + the capped fallback
  for (const info of infos.slice(1, 4)) {
    expect(info).toMatchObject({
      attempt: 1,
      agentSessionId: "sess-123",
      previousFailure: { kind: "validation-failed", message: "expected event 'ok'" },
    });
  }
  // Only after the three-nudge cap does the fresh attempt run, still
  // threaded with the failure and the session id.
  expect(infos[4]).toMatchObject({
    attempt: 2,
    agentSessionId: "sess-123",
    previousFailure: { kind: "validation-failed", message: "expected event 'ok'" },
  });
});

test("threads step, cwd and runDir into DispatchInfo, step constant across retries of one visit", async () => {
  const workflow: WorkflowDef = {
    initial: "Plan",
    states: {
      Plan: {
        type: "agent",
        outputType: okOutputType,
        agent: { model: "test-model" },
        prompt: "plan",
        retries: 1,
        on: { approved: "Build" },
        validate: (result) => (result.event === "approved" ? undefined : "expected 'approved'"),
      },
      Build: { type: "script", file: "build.ts", on: { done: EXIT } },
    },
  };

  const infos: DispatchInfo[] = [];
  let planCalls = 0;
  const agentRunner: AgentRunner = {
    run: async (_id, _def, _handoff, info) => {
      infos.push(info);
      planCalls++;
      if (planCalls === 1) return { event: "retry_me" };
      return { event: "approved" };
    },
  };
  const scriptRunner: ScriptRunner = {
    run: async (_id, _def, _handoff, _scriptsDir, info) => {
      infos.push(info);
      return { event: "done" };
    },
  };

  const result = await run({ workflow, agentRunner, scriptRunner });

  expect(result.node.phase).toBe("succeeded");
  expect(infos.map((i) => i.step)).toEqual([1, 1, 2]);
  // Every dispatch carries the invocation cwd and its run's own folder
  // (path-model REQ-7) — the runDir of the scratch root this test runs in.
  expect(infos.every((i) => i.cwd === testRootDir)).toBe(true);
  expect(infos.every((i) => i.runDir === runDir(testRootDir, i.runId))).toBe(true);
  // The dirs carry exactly the three run folders — no `workspace` key
  // (path-model REQ-7, REQ-8) — and handoff hangs off runDir.
  const [info] = infos;
  expect(Object.keys(info!.dirs).sort()).toEqual(["artifacts", "handoff", "scratch"]);
  expect(info!.dirs.handoff).toBe(join(info!.runDir, "record", "handoff"));
  expect(info!.dirs.artifacts).toBe(join(info!.runDir, "record", "artifacts"));
  expect(info!.dirs.scratch).toBe(join(info!.runDir, "scratch"));
});

test("darkfRoot separates run storage from the worktree cwd", async () => {
  const workflow: WorkflowDef = {
    initial: "Solo",
    states: { Solo: { type: "script", file: "solo.ts", on: { ok: EXIT } } },
  };
  const workDir = mkdtempSync(join(tmpdir(), "darkf-engine-work-"));
  const storageDir = mkdtempSync(join(tmpdir(), "darkf-engine-store-"));
  const infos: DispatchInfo[] = [];
  const scriptRunner: ScriptRunner = {
    run: async (_id, _def, _handoff, _scriptsDir, info) => {
      infos.push(info);
      return { event: "ok" };
    },
  };

  const result = await engineRun({
    workflow,
    agentRunner: noopAgent,
    scriptRunner,
    cwd: workDir,
    darkfRoot: storageDir,
    runId: "split-root",
  });

  expect(result.node.phase).toBe("succeeded");
  expect(infos[0]).toMatchObject({ cwd: workDir, runDir: runDir(storageDir, "split-root") });
  expect(
    existsSync(join(storageDir, ".darkf", "run", "split-root", "record", "journal.jsonl")),
  ).toBe(true);
  expect(existsSync(join(workDir, ".darkf"))).toBe(false);
  rmSync(workDir, { recursive: true, force: true });
  rmSync(storageDir, { recursive: true, force: true });
});

test("a fresh run creates process/, record/ and scratch/ under the run dir and no workspace/ folder (REQ-11)", async () => {
  const workflow: WorkflowDef = {
    initial: "Solo",
    states: { Solo: { type: "script", file: "solo.ts", on: { ok: EXIT } } },
  };
  const scriptRunner: ScriptRunner = { run: async () => ({ event: "ok" }) };

  const result = await run({ workflow, agentRunner: noopAgent, scriptRunner });

  expect(result.node.phase).toBe("succeeded");
  const freshRunDir = join(testRootDir, ".darkf", "run", result.runId);
  expect(existsSync(join(freshRunDir, "process"))).toBe(true);
  expect(existsSync(join(freshRunDir, "record"))).toBe(true);
  expect(existsSync(join(freshRunDir, "record", "journal.jsonl"))).toBe(true);
  expect(existsSync(join(freshRunDir, "record", "handoff"))).toBe(true);
  expect(existsSync(join(freshRunDir, "record", "artifacts"))).toBe(true);
  expect(existsSync(join(freshRunDir, "scratch"))).toBe(true);
  // The old `workspace/` name is gone: scratch is the folder (REQ-11, D-7).
  expect(existsSync(join(freshRunDir, "workspace"))).toBe(false);
});

test("the journal file carries the same records the engine fires through onEvent, in run order", async () => {
  const workflow: WorkflowDef = {
    initial: "Solo",
    states: { Solo: { type: "script", file: "solo.ts", on: { ok: EXIT } } },
  };
  const scriptRunner: ScriptRunner = { run: async () => ({ event: "ok" }) };
  const seed = { output: { hello: "world" } };

  const live: KnownJournalRecord[] = [];
  const result = await run({
    workflow,
    agentRunner: noopAgent,
    scriptRunner,
    input: seed,
    onEvent: (record) => live.push(record),
  });

  // The recorder hands each record to the writer and the observer — the
  // journal file and the live stream are the same records in the same order
  // (REQ-1, D-14). The run's seed is not a lifecycle record; the
  // `workflow-start` record carries the run's own identity (REQ-2) and opens
  // both.
  const records = readJournal(result.runId);
  expect(records).toEqual(live);
  expect(records[0]?.type).toBe(RecordType.WorkflowStart);
});

test("the end record is the journal's last record and the visit closed with the routing event", async () => {
  const workflow: WorkflowDef = {
    initial: "Solo",
    states: { Solo: { type: "script", file: "solo.ts", on: { ok: EXIT } } },
  };
  const scriptRunner: ScriptRunner = { run: async () => ({ event: "ok" }) };

  const result = await run({ workflow, agentRunner: noopAgent, scriptRunner });

  const records = readJournal(result.runId);
  const last = records.at(-1)!;
  expect(last.type).toBe(RecordType.RunEnd);
  // The visit's handoff record sits between the terminal record and the
  // run's end (REQ-15, design.md "Ending a leaf visit (engine)").
  expect(records.at(-2)?.type).toBe(RecordType.Handoff);
  const terminal = records.at(-3)!;
  expect(terminal.type).toBe(RecordType.NodeSucceeded);
  if (terminal.type === RecordType.NodeSucceeded) {
    expect(terminal.body).toEqual({ event: "ok" });
  }
});

test("a crashed run closes the visit with node-crashed and ends with run-end crashed", async () => {
  const workflow: WorkflowDef = {
    initial: "Solo",
    states: { Solo: { type: "script", file: "solo.ts", on: { ok: EXIT } } },
  };
  const scriptRunner: ScriptRunner = { run: async () => ({}) }; // no event -> no-transition

  const result = await run({ workflow, agentRunner: noopAgent, scriptRunner });

  expect(result.node.phase).toBe("crashed");
  const records = readJournal(result.runId);
  expect(records.map((r) => r.type)).toEqual([
    RecordType.WorkflowStart,
    RecordType.NodeStarted,
    RecordType.NodeCrashed,
    RecordType.RunEnd,
  ]);
  const crashed = records.at(-2)!;
  if (crashed.type === RecordType.NodeCrashed) {
    expect(crashed.body).toEqual({ reason: CrashKind.NoTransition });
    expect(crashed.tick).toMatchObject({ path: ["Solo"], step: 1, attempt: 1 });
  }
  const runEnd = records.at(-1)!;
  if (runEnd.type === RecordType.RunEnd) expect(runEnd.body).toEqual({ outcome: "crashed" });
});

test("a run-level guard crash opens no visit — the journal holds workflow-start and the run-end record only", async () => {
  const workflow: WorkflowDef = {
    initial: "A",
    states: {
      A: { type: "script", file: "a.ts", next: "B" },
      Wrapper: { initial: "A", states: { A: { type: "script", file: "a.ts" } } },
    },
  } as unknown as WorkflowDef;

  const result = await run({ workflow, agentRunner: noopAgent, scriptRunner: noopScript });

  expect(result.node.phase).toBe("crashed");
  const records = readJournal(result.runId);
  // The registry build crashed before any dispatch: the journal holds the
  // `workflow-start` record — written before the registry build, so the
  // crash did not lose it (REQ-2) — and the run's end record on the
  // run-level tick (REQ-3, D-24). No started record, no terminal record.
  expect(records.map((r) => r.type)).toEqual([RecordType.WorkflowStart, RecordType.RunEnd]);
  const [start, runEnd] = records;
  if (start?.type === RecordType.WorkflowStart) {
    expect(start.tick).toEqual({ at: expect.any(Number), path: [], step: 0, attempt: 0 });
    expect((start.body as WorkflowStartBody).runId).toBe(result.runId);
  }
  if (runEnd?.type === RecordType.RunEnd) {
    expect(runEnd.tick).toEqual({ at: expect.any(Number), path: [], step: 0, attempt: 0 });
    expect(runEnd.body).toEqual({ outcome: "crashed" });
  }
});

test("a custom script runner receives scriptsDir, and a script node sees cwd set to DispatchInfo.cwd (REQ-9)", async () => {
  const workflow: WorkflowDef = {
    initial: "S",
    states: {
      S: { type: "script", file: "probe.ts", next: EXIT },
    },
  };
  const dir = mkdtempSync(join(tmpdir(), "darkf-script-info-"));
  mkdirSync(join(dir, "scripts"), { recursive: true });
  await writeFileSync(
    join(dir, "scripts", "probe.ts"),
    "export default function (handoff, info) {\n  return { output: { cwd: info?.cwd ?? null } };\n}\n",
  );
  const rootDir = mkdtempSync(join(tmpdir(), "darkf-script-root-"));
  let receivedScriptsDir = "";
  const opts: RunOptions = {
    workflow,
    scriptRunner: {
      async run(_id, def, handoff, scriptsDir, info) {
        receivedScriptsDir = scriptsDir;
        const url = pathToFileURL(`${scriptsDir}/${def.file}`).href;
        const mod = await import(url);
        const fn = mod.default as (h: NodeResult, i: DispatchInfo) => NodeResult;
        return await fn(handoff, info);
      },
    },
    workflowDir: dir,
    cwd: rootDir,
  };
  const result = await engineRun(opts);
  const finalStatus = result.node;
  const out =
    finalStatus.phase === "succeeded"
      ? (finalStatus.result?.output as { cwd?: string } | undefined)
      : undefined;
  // The runner was handed the workflow's script folder (REQ-9)...
  expect(receivedScriptsDir).toBe(join(dir, "scripts"));
  // ...and the script ran with cwd set to DispatchInfo.cwd (REQ-9).
  expect(out?.cwd).toBe(rootDir);
  rmSync(dir, { recursive: true, force: true });
  rmSync(rootDir, { recursive: true, force: true });
});

test("an agent runner's onProgress is folded into the heartbeat records as agentStepCount/agentIdleMs", async () => {
  const workflow: WorkflowDef = {
    initial: "Agentic",
    states: {
      Agentic: {
        type: "agent",
        outputType: okOutputType,
        agent: { model: "test-model" },
        prompt: "go",
        next: EXIT,
      },
    },
  };
  const agentRunner: AgentRunner = {
    run: async (_id, _def, _handoff, _info, onProgress) => {
      onProgress?.({ at: Date.now(), stepCount: 7, lastEvent: "step-finish" });
      await new Promise((r) => setTimeout(r, 250));
      return {};
    },
  };

  const result = await run({ workflow, agentRunner, scriptRunner: noopScript, heartbeatMs: 50 });
  expect(result.node.phase).toBe("succeeded");

  const heartbeats = readJournal(result.runId).filter(
    (r): r is Extract<ParsedRecord, { type: "heartbeat" }> => r.type === "heartbeat",
  );
  expect(heartbeats.length).toBeGreaterThanOrEqual(2);
  const last = heartbeats.at(-1)!;
  expect(last.body!.agentStepCount).toBe(7);
  expect(typeof last.body!.agentIdleMs).toBe("number");
  // Every heartbeat rides the open visit's tick — it refreshes, and never
  // opens, a visit (REQ-3).
  for (const beat of heartbeats) {
    expect(beat.tick).toMatchObject({ path: ["Agentic"], step: 1, attempt: 1 });
  }
});

test("open dispatches heartbeat the journal, and a fold shows one visit per dispatch (live runtime)", async () => {
  const workflow: WorkflowDef = {
    initial: "S",
    states: { S: { type: "script", file: "slow.ts", next: EXIT } },
  };
  const dir = mkdtempSync(join(tmpdir(), "darkf-hb-scripts-"));
  mkdirSync(join(dir, "scripts"), { recursive: true });
  await writeFileSync(
    join(dir, "scripts", "slow.ts"),
    "export default async function () { await new Promise((r) => setTimeout(r, 700)); return {}; }\n",
  );
  const rootDir = mkdtempSync(join(tmpdir(), "darkf-hb-root-"));
  const result = await engineRun({ workflow, workflowDir: dir, cwd: rootDir, heartbeatMs: 200 });
  expect(result.node.phase).toBe("succeeded");

  const journal = readFileSync(
    join(rootDir, ".darkf", "run", result.runId, "record", "journal.jsonl"),
    "utf8",
  );
  const parsed = parseJournal(journal);
  const heartbeats = parsed.records.filter((r) => r.type === "heartbeat");
  // initial dispatch + >= 2 heartbeats during a 700ms node at 200ms cadence
  expect(heartbeats.length).toBeGreaterThanOrEqual(2);
  const beatTimes = heartbeats.map((r) => r.tick.at);
  expect(beatTimes.at(-1)!).toBeGreaterThan(beatTimes[0]!);
  // REQ-3's check: a fold of a journal with heartbeats shows one visit per
  // dispatch — the heartbeats refreshed the open visit and never opened one.
  const digest = foldRun(parsed);
  expect(digest.visits).toHaveLength(1);
  expect(digest.visitCounts).toEqual({ S: 1 });
  expect(digest.current).toBeNull();
  expect(digest.visits[0]).toMatchObject({
    path: ["S"],
    step: 1,
    attempt: 1,
    phase: "succeeded",
  });
  expect(digest.visits[0]?.event).toBeUndefined();
  expect(digest.outcome).toBe("succeeded");
  rmSync(dir, { recursive: true, force: true });
  rmSync(rootDir, { recursive: true, force: true });
});

// --- session-nudge (docs/specs/_built/session-nudge/spec.md) ---

test("nudges a handoff-missing AgentFailure in-session, consuming no retry", async () => {
  const workflow: WorkflowDef = {
    initial: "Agentic",
    states: {
      Agentic: {
        type: "agent",
        outputType: okOutputType,
        agent: { model: "test-model" },
        prompt: "do it",
        on: { ok: EXIT },
      },
    },
  };

  const infos: DispatchInfo[] = [];
  const agentRunner: AgentRunner = {
    run: async (_id, _def, _handoff, info) => {
      infos.push(info);
      if (infos.length === 1) {
        throw new AgentFailure("handoff not written", {
          agentSessionId: "sess-1",
          crashReason: { kind: "handoff-missing" },
        });
      }
      return { event: "ok" };
    },
  };

  const result = await run({ workflow, agentRunner, scriptRunner: noopScript });

  expect(result.node.phase).toBe("succeeded");
  expect(infos.length).toBe(2);
  // Both calls belong to the same outer attempt — no `def.retries` was spent.
  expect(infos[0]).toMatchObject({
    attempt: 1,
    agentSessionId: undefined,
    previousFailure: undefined,
  });
  expect(infos[1]).toMatchObject({
    attempt: 1,
    agentSessionId: "sess-1",
    previousFailure: { kind: "handoff-missing" },
  });
});

// --- runner-failure-identity (docs/specs/_built/runner-failure-identity/spec.md) ---

// A workflow outside the package loads its runner from its own copy of the
// package, so the `AgentFailure` it throws is not an instance of the engine's
// class. A query string on the specifier gives a second module instance in one
// process, which is the same situation.
async function secondCopyOfAgentFailure(): Promise<typeof AgentFailure> {
  const copy = (await import(`../core/types.ts?copy=${Math.random()}`)) as {
    AgentFailure: typeof AgentFailure;
  };
  expect(copy.AgentFailure).not.toBe(AgentFailure);
  return copy.AgentFailure;
}

test("nudges an AgentFailure whose class comes from a second module copy", async () => {
  const OtherAgentFailure = await secondCopyOfAgentFailure();
  const workflow: WorkflowDef = {
    initial: "Agentic",
    states: {
      Agentic: {
        type: "agent",
        outputType: okOutputType,
        agent: { model: "test-model" },
        prompt: "do it",
        on: { ok: EXIT },
      },
    },
  };

  const infos: DispatchInfo[] = [];
  const agentRunner: AgentRunner = {
    run: async (_id, _def, _handoff, info) => {
      infos.push(info);
      if (infos.length === 1) {
        throw new OtherAgentFailure("handoff not written", {
          agentSessionId: "sess-1",
          crashReason: { kind: "handoff-missing" },
        });
      }
      return { event: "ok" };
    },
  };

  const result = await run({ workflow, agentRunner, scriptRunner: noopScript });

  // Same outcome as the single-copy test above: nudged in-session, no retry spent.
  expect(result.node.phase).toBe("succeeded");
  expect(infos.length).toBe(2);
  expect(infos[1]).toMatchObject({
    attempt: 1,
    agentSessionId: "sess-1",
    previousFailure: { kind: "handoff-missing" },
  });
});

test("records the crash reason of an AgentFailure from a second module copy", async () => {
  const OtherAgentFailure = await secondCopyOfAgentFailure();
  const workflow: WorkflowDef = {
    initial: "Agentic",
    states: {
      Agentic: {
        type: "agent",
        outputType: okOutputType,
        agent: { model: "test-model" },
        prompt: "do it",
        retries: 0,
        on: { ok: EXIT },
      },
    },
  };
  const agentRunner: AgentRunner = {
    run: async () => {
      throw new OtherAgentFailure("boom", {
        agentSessionId: "sess-9",
        crashReason: { kind: "handoff-unparseable", parseError: "bad json" },
      });
    },
  };

  const result = await run({ workflow, agentRunner, scriptRunner: noopScript });

  expect(result.node).toMatchObject({
    phase: "crashed",
    reason: { kind: "handoff-unparseable", parseError: "bad json" },
  });
});

test("nudges no-transition when an unroutable event comes back in a returned NodeResult", async () => {
  const workflow: WorkflowDef = {
    initial: "Agentic",
    states: {
      Agentic: {
        type: "agent",
        outputType: okOutputType,
        agent: { model: "test-model" },
        prompt: "do it",
        on: { ok: EXIT },
      },
    },
  };

  const infos: DispatchInfo[] = [];
  const agentRunner: AgentRunner = {
    run: async (_id, _def, _handoff, info) => {
      infos.push(info);
      if (infos.length === 1) return { event: "not_a_route", agentSessionId: "sess-2" };
      return { event: "ok" };
    },
  };

  const result = await run({ workflow, agentRunner, scriptRunner: noopScript });

  expect(result.node.phase).toBe("succeeded");
  expect(infos.length).toBe(2);
  expect(infos[1]).toMatchObject({
    attempt: 1,
    agentSessionId: "sess-2",
    previousFailure: { kind: "no-transition", state: "Agentic", event: "not_a_route" },
  });
});

test("exhausts the 3-nudge budget, then falls through and spends one def.retries slot", async () => {
  const workflow: WorkflowDef = {
    initial: "Agentic",
    states: {
      Agentic: {
        type: "agent",
        outputType: okOutputType,
        agent: { model: "test-model" },
        prompt: "do it",
        retries: 1,
        on: { ok: EXIT },
      },
    },
  };

  const infos: DispatchInfo[] = [];
  const agentRunner: AgentRunner = {
    run: async (_id, _def, _handoff, info) => {
      infos.push(info);
      if (infos.length <= 4) {
        throw new AgentFailure("handoff not written", {
          agentSessionId: "sess-3",
          crashReason: { kind: "handoff-missing" },
        });
      }
      return { event: "ok" };
    },
  };

  const result = await run({ workflow, agentRunner, scriptRunner: noopScript });

  expect(result.node.phase).toBe("succeeded");
  // 1 initial + 3 nudges, all on outer attempt 1; the 5th call is a fresh
  // outer attempt 2 (retries: 1 affords exactly one).
  expect(infos.length).toBe(5);
  expect(infos.slice(0, 4).map((i) => i.attempt)).toEqual([1, 1, 1, 1]);
  expect(infos[4]).toMatchObject({ attempt: 2 });
});

test("a nudge that fails with runner-error ends the nudge loop without spending further nudges", async () => {
  const workflow: WorkflowDef = {
    initial: "Agentic",
    states: {
      Agentic: {
        type: "agent",
        outputType: okOutputType,
        agent: { model: "test-model" },
        prompt: "do it",
        on: { ok: EXIT },
      },
    },
  };

  let calls = 0;
  const agentRunner: AgentRunner = {
    run: async () => {
      calls++;
      if (calls === 1) {
        throw new AgentFailure("handoff not written", {
          agentSessionId: "sess-4",
          crashReason: { kind: "handoff-missing" },
        });
      }
      throw new Error("provider died mid-nudge");
    },
  };

  const result = await run({ workflow, agentRunner, scriptRunner: noopScript });

  expect(calls).toBe(2); // initial dispatch + exactly one nudge, which crashes non-nudgeably
  expect(result.node.phase).toBe("crashed");
  if (result.node.phase === "crashed") {
    expect(result.node.reason).toEqual({ kind: "runner-error", error: "provider died mid-nudge" });
  }
});

test("nudge-start is emitted immediately with nudgeAttempt/nudgeReason, not gated behind a heartbeat", async () => {
  const workflow: WorkflowDef = {
    initial: "Agentic",
    states: {
      Agentic: {
        type: "agent",
        outputType: okOutputType,
        agent: { model: "test-model" },
        prompt: "do it",
        on: { ok: EXIT },
      },
    },
  };

  let calls = 0;
  const agentRunner: AgentRunner = {
    run: async () => {
      calls++;
      if (calls === 1) {
        throw new AgentFailure("handoff not written", {
          agentSessionId: "sess-5",
          crashReason: { kind: "handoff-missing" },
        });
      }
      return { event: "ok" };
    },
  };

  const events: KnownJournalRecord[] = [];
  await run({ workflow, agentRunner, scriptRunner: noopScript, onEvent: (e) => events.push(e) });

  // The dispatch opens once, the nudge re-entry refreshes it, the visit
  // closes — one record per fact, all on the same attempt (REQ-3).
  const node = events.filter((e) => e.tick.path[0] === "Agentic");
  expect(node.map((e) => e.type)).toEqual([
    RecordType.NodeStarted,
    RecordType.NodeNudge,
    RecordType.NodeSucceeded,
  ]);
  expect(node.every((e) => e.tick.attempt === 1)).toBe(true);
  const nudge = node.find((e) => e.type === "node-nudge");
  if (nudge?.type === "node-nudge") {
    expect(nudge.body).toEqual({ reason: CrashKind.HandoffMissing });
  } else {
    throw new Error("no node-nudge record");
  }
});

test("a nudge re-entry refreshes the open visit, and a fold of the journal shows one visit per dispatch", async () => {
  const workflow: WorkflowDef = {
    initial: "Agentic",
    states: {
      Agentic: {
        type: "agent",
        outputType: okOutputType,
        agent: { model: "test-model" },
        prompt: "do it",
        on: { ok: EXIT },
      },
    },
  };

  let calls = 0;
  const agentRunner: AgentRunner = {
    run: async () => {
      calls++;
      if (calls === 1) {
        throw new AgentFailure("handoff not written", {
          agentSessionId: "sess-5",
          crashReason: { kind: "handoff-missing" },
        });
      }
      return { event: "ok" };
    },
  };

  const result = await run({ workflow, agentRunner, scriptRunner: noopScript, heartbeatMs: 15 });
  expect(result.node.phase).toBe("succeeded");

  const parsed = parseJournal(
    readFileSync(
      join(testRootDir, ".darkf", "run", result.runId, "record", "journal.jsonl"),
      "utf8",
    ),
  );
  const node = parsed.records.filter((r) => r.tick.path.at(-1) === "Agentic");
  // The dispatch opens once, the nudge re-entry refreshes it, the visit
  // closes — one record per fact, all on the same attempt (REQ-3). The
  // fake runner wrote no handoff file, so the visit's handoff is not
  // recorded and the marker names `file-missing` (REQ-17) — the journal
  // file carries it; the live stream does not (the writer's reject path).
  expect(node.map((r) => r.type)).toEqual([
    RecordType.NodeStarted,
    RecordType.NodeNudge,
    RecordType.NodeSucceeded,
    RecordType.RecordRejected,
  ]);
  expect(node.every((r) => r.tick.attempt === 1)).toBe(true);
  const nudge = node.find(
    (r): r is Extract<ParsedRecord, { type: "node-nudge" }> => r.type === "node-nudge",
  );
  expect(nudge?.body).toEqual({ reason: CrashKind.HandoffMissing });
  // REQ-3's check: the fold shows one visit per dispatch — the nudge and
  // the heartbeats refreshed the open visit and never opened one.
  const digest = foldRun(parsed);
  expect(digest.visitCounts).toEqual({ Agentic: 1 });
  expect(digest.visits).toHaveLength(1);
  expect(digest.visits[0]).toMatchObject({
    path: ["Agentic"],
    step: 1,
    attempt: 1,
    phase: "succeeded",
    event: "ok",
  });
  expect(digest.current).toBeNull();
  expect(digest.outcome).toBe("succeeded");
});

test("a shared per-attempt deadline bounds the whole nudge sequence, not a fresh timeout per nudge", async () => {
  const workflow: WorkflowDef = {
    initial: "Agentic",
    states: {
      Agentic: {
        type: "agent",
        outputType: okOutputType,
        agent: { model: "test-model" },
        prompt: "do it",
        timeoutMs: 100,
        on: { ok: EXIT },
      },
    },
  };

  let calls = 0;
  const agentRunner: AgentRunner = {
    run: async () => {
      calls++;
      if (calls === 1) {
        throw new AgentFailure("handoff not written", {
          agentSessionId: "sess-6",
          crashReason: { kind: "handoff-missing" },
        });
      }
      // The nudge itself runs past the attempt's remaining budget (~100ms
      // total, already spent on call 1 plus engine overhead) — this must
      // surface as `timeout`, not get a fresh 100ms of its own.
      await new Promise((r) => setTimeout(r, 300));
      return { event: "ok" };
    },
  };

  const result = await run({ workflow, agentRunner, scriptRunner: noopScript });

  expect(calls).toBe(2);
  expect(result.node.phase).toBe("crashed");
  if (result.node.phase === "crashed") {
    expect(result.node.reason).toEqual({ kind: "timeout", elapsedMs: 100 });
  }
});

// --- output-validation (docs/specs/_built/output-validation/spec.md) ---

test("a failing outputType nudges in-session with the message in previousFailure, capped at three before the fresh retry", async () => {
  const workflow: WorkflowDef = {
    initial: "Shaped",
    states: {
      Shaped: {
        type: "agent",
        agent: { model: "test-model" },
        prompt: "shape it",
        retries: 1,
        on: { ok: EXIT },
        outputType: {
          safeParse: (value) =>
            value === "fixed"
              ? { success: true }
              : { success: false, message: "output: expected the string 'fixed'" },
        },
      },
    },
  };

  const infos: DispatchInfo[] = [];
  const agentRunner: AgentRunner = {
    run: async (_id, _def, _handoff, info) => {
      infos.push(info);
      return infos.length <= 4
        ? { event: "retry_me", output: "bad", agentSessionId: "sess-shape" }
        : { event: "ok", output: "fixed" };
    },
  };

  const events: KnownJournalRecord[] = [];
  const result = await run({
    workflow,
    agentRunner,
    scriptRunner: noopScript,
    onEvent: (e) => events.push(e),
  });

  expect(result.node.phase).toBe("succeeded");
  // 1 fresh + exactly 3 nudges, all inside outer attempt 1; the 5th call is
  // the capped fallback to a fresh attempt (retries: 1 affords exactly one).
  expect(infos).toHaveLength(5);
  expect(infos.slice(0, 4).map((i) => i.attempt)).toEqual([1, 1, 1, 1]);
  expect(infos[4]).toMatchObject({ attempt: 2 });
  // The first dispatch is not a nudge. Each nudge dispatch carries the
  // outputType message in previousFailure — the text the corrective prompt
  // quotes (nudgeMessage's job, covered in kit/agents/handoff.test.ts;
  // engine/ must not import kit/ — engine-does-not-import-harness).
  expect(infos[0]).toMatchObject({ previousFailure: undefined });
  for (const info of infos.slice(1, 4)) {
    expect(info).toMatchObject({
      agentSessionId: "sess-shape",
      previousFailure: {
        kind: "validation-failed",
        message: "output: expected the string 'fixed'",
      },
    });
  }
  // The journal says what failed, not only that a nudge happened.
  const nudges = events.filter(
    (e): e is Extract<KnownJournalRecord, { type: "node-nudge" }> => e.type === "node-nudge",
  );
  expect(nudges).toHaveLength(3);
  for (const nudge of nudges) {
    expect(nudge.body).toEqual({
      reason: CrashKind.ValidationFailed,
      text: "output: expected the string 'fixed'",
    });
  }
});

test("a failing validate nudges in-session with the script's message in previousFailure, capped at three before the fresh retry", async () => {
  const workflow: WorkflowDef = {
    initial: "Picky",
    states: {
      Picky: {
        type: "agent",
        outputType: okOutputType,
        agent: { model: "test-model" },
        prompt: "be good",
        retries: 1,
        on: { ok: EXIT },
        validate: (result) =>
          result.output === "good" ? undefined : "output must be the string 'good'",
      },
    },
  };

  const infos: DispatchInfo[] = [];
  const agentRunner: AgentRunner = {
    run: async (_id, _def, _handoff, info) => {
      infos.push(info);
      return infos.length <= 4
        ? { event: "retry_me", output: "bad", agentSessionId: "sess-picky" }
        : { event: "ok", output: "good" };
    },
  };

  const result = await run({ workflow, agentRunner, scriptRunner: noopScript });

  expect(result.node.phase).toBe("succeeded");
  // 1 fresh + exactly 3 nudges, then the capped fresh retry — the nudge
  // count stops at three, and no retry was spent on the nudges themselves.
  expect(infos).toHaveLength(5);
  expect(infos[0]).toMatchObject({ previousFailure: undefined });
  for (const info of infos.slice(1, 4)) {
    expect(info).toMatchObject({
      agentSessionId: "sess-picky",
      previousFailure: {
        kind: "validation-failed",
        message: "output must be the string 'good'",
      },
    });
  }
});

test("regression: a validate-only leaf still rejects the same inputs, now nudging before it retries", async () => {
  // The Compatibility contract, checked directly
  // (docs/specs/_built/output-validation/spec.md): a leaf with `validate` and no
  // `outputType` — the pre-spec shape — rejects the same inputs with the
  // same message and ends in the same `validation-failed` crash shape as
  // before. Only the path there changed: with a session, up to three
  // same-session nudges run before the fresh retry spends its
  // `def.retries` slot.
  const MESSAGE = "rejected: output was not 'good'";
  const workflow: WorkflowDef = {
    initial: "Picky",
    states: {
      Picky: {
        type: "agent",
        outputType: okOutputType,
        agent: { model: "test-model" },
        prompt: "be good",
        retries: 1,
        on: { ok: EXIT },
        validate: (result) => (result.output === "good" ? undefined : MESSAGE),
      },
    },
  };

  const infos: DispatchInfo[] = [];
  const agentRunner: AgentRunner = {
    run: async (_id, _def, _handoff, info) => {
      infos.push(info);
      // The same bad input every time — what the leaf rejected before the
      // feature, it must keep rejecting now.
      return { event: "retry_me", output: "bad", agentSessionId: "sess-regress" };
    },
  };

  const result = await run({ workflow, agentRunner, scriptRunner: noopScript });

  // Same rejection as before, end to end: the identical crash shape the
  // no-session test above asserts, reached only after the fresh retry
  // spent the one retries: 1 slot (the nudges spent none).
  expect(result.node.phase).toBe("crashed");
  if (result.node.phase === "crashed") {
    expect(result.node.reason).toEqual({ kind: "validation-failed", message: MESSAGE });
    expect(result.node.attempt).toBe(2);
  }
  // Nudges before it retries: fresh + 3 in-session nudges on attempt 1,
  // then the fresh attempt 2 — which nudges again within its own attempt
  // (the per-attempt budget the other nudgeable kinds share) before the
  // crash. Every dispatch after the first threads the same rejection
  // message and the carried session id.
  expect(infos).toHaveLength(8);
  expect(infos.map((i) => i.attempt)).toEqual([1, 1, 1, 1, 2, 2, 2, 2]);
  expect(infos[0]).toMatchObject({ previousFailure: undefined });
  for (const info of infos.slice(1)) {
    expect(info).toMatchObject({
      agentSessionId: "sess-regress",
      previousFailure: { kind: "validation-failed", message: MESSAGE },
    });
  }
});

test("a workflow routing to FAILED ends with phase 'failed', never crashed/unresolved-target", async () => {
  const workflow: WorkflowDef = {
    initial: "RunFailure",
    states: { RunFailure: { type: "script", file: "run_failure.ts", on: { gave_up: FAILED } } },
  };
  const scriptRunner: ScriptRunner = {
    run: async () => ({ event: "gave_up", output: { kind: "stuck_signature" } }),
  };

  const result = await run({ workflow, agentRunner: noopAgent, scriptRunner });

  expect(result.node.phase).toBe("failed");
  if (result.node.phase === "failed") {
    expect(result.node.result.output).toEqual({ kind: "stuck_signature" });
  }
});

test("a [-]-routed visit closes with node-failed carrying the routing event, and the run ends failed", async () => {
  const workflow: WorkflowDef = {
    initial: "RunFailure",
    states: { RunFailure: { type: "script", file: "run_failure.ts", on: { gave_up: FAILED } } },
  };
  const scriptRunner: ScriptRunner = {
    run: async () => ({ event: "gave_up", output: { kind: "cap_exceeded" } }),
  };

  const result = await run({ workflow, agentRunner: noopAgent, scriptRunner });

  expect(result.node.phase).toBe("failed");
  const records = readJournal(result.runId);
  expect(records.map((r) => r.type)).toEqual([
    RecordType.WorkflowStart,
    RecordType.NodeStarted,
    RecordType.NodeFailed,
    RecordType.Handoff,
    RecordType.RunEnd,
  ]);
  // The visit's handoff record follows the terminal record and precedes
  // the run's end (REQ-15, design.md "Ending a leaf visit (engine)").
  const terminal = records.at(-3)!;
  if (terminal.type === RecordType.NodeFailed) {
    // The terminal record holds the routing event, no output (REQ-3, D-2).
    expect(terminal.body).toEqual({ event: "gave_up" });
    expect(terminal.tick).toMatchObject({ path: ["RunFailure"], step: 1, attempt: 1 });
  }
  const runEnd = records.at(-1)!;
  if (runEnd.type === RecordType.RunEnd) expect(runEnd.body).toEqual({ outcome: "failed" });
});

// --- usage-limit-backoff (docs/specs/_built/usage-limit-backoff/spec.md) ---

const usageLimitFailure = () =>
  new AgentFailure("Usage limit reached for 5 hour.", {
    agentSessionId: "sess-limit",
    crashReason: { kind: "usage-limit", detail: "Usage limit reached for 5 hour." },
  });

test("a usage-limit failure waits the interval, then re-dispatches the SAME attempt without consuming a retry", async () => {
  const workflow: WorkflowDef = {
    initial: "Agentic",
    states: {
      Agentic: {
        type: "agent",
        outputType: okOutputType,
        agent: { model: "test-model" },
        prompt: "do it",
        usageLimitRetryMs: 100,
        on: { ok: EXIT },
      },
    },
  };

  const infos: DispatchInfo[] = [];
  const dispatchTimes: number[] = [];
  const agentRunner: AgentRunner = {
    run: async (_id, _def, _handoff, info) => {
      infos.push(info);
      dispatchTimes.push(Date.now());
      if (infos.length === 1) throw usageLimitFailure();
      return { event: "ok" };
    },
  };

  const result = await run({ workflow, agentRunner, scriptRunner: noopScript });

  expect(result.node.phase).toBe("succeeded");
  expect(infos.length).toBe(2);
  // Same outer attempt (retries: 0 default — success itself proves none was
  // consumed), with the session id and the wall forwarded unchanged.
  expect(infos[1]).toMatchObject({
    attempt: 1,
    agentSessionId: "sess-limit",
    previousFailure: { kind: "usage-limit", detail: "Usage limit reached for 5 hour." },
  });
  // The retry fired after the shortened interval — not the 30-min default.
  const waited = dispatchTimes[1]! - dispatchTimes[0]!;
  expect(waited).toBeGreaterThanOrEqual(90);
  expect(waited).toBeLessThan(2000);
});

test("while waiting, running heartbeats carry limitBackoff (probe, nextAttemptAt, waitedMs)", async () => {
  const workflow: WorkflowDef = {
    initial: "Agentic",
    states: {
      Agentic: {
        type: "agent",
        outputType: okOutputType,
        agent: { model: "test-model" },
        prompt: "do it",
        usageLimitRetryMs: 100,
        on: { ok: EXIT },
      },
    },
  };

  let calls = 0;
  const agentRunner: AgentRunner = {
    run: async () => {
      calls++;
      if (calls === 1) throw usageLimitFailure();
      return { event: "ok" };
    },
  };

  const result = await run({
    workflow,
    agentRunner,
    scriptRunner: noopScript,
    heartbeatMs: 20,
  });
  expect(result.node.phase).toBe("succeeded");

  const waits = readJournal(result.runId).filter(
    (r): r is Extract<ParsedRecord, { type: "wait-marker" }> => r.type === "wait-marker",
  );
  // Wait-start record (immediate, nudge-start precedent) + interval
  // re-marks during the 100ms sleep at 20ms cadence.
  expect(waits.length).toBeGreaterThanOrEqual(2);
  const first = waits[0]!;
  expect(first.body).toEqual({
    probe: 1,
    nextAttemptAt: expect.any(Number),
    waitedMs: 100,
    detail: "Usage limit reached for 5 hour.",
  });
  expect(first.body!.nextAttemptAt).toBeGreaterThan(first.tick.at);
  // Every wait-marker refreshes the open visit on the same attempt (REQ-3).
  for (const wait of waits) {
    expect(wait.tick).toMatchObject({ path: ["Agentic"], step: 1, attempt: 1 });
  }
});

test("exhausting usageLimitMaxWaitMs crashes with the last usage-limit reason; probe count and total wait journaled", async () => {
  const workflow: WorkflowDef = {
    initial: "Agentic",
    states: {
      Agentic: {
        type: "agent",
        outputType: okOutputType,
        agent: { model: "test-model" },
        prompt: "do it",
        usageLimitRetryMs: 50,
        usageLimitMaxWaitMs: 120,
        on: { ok: EXIT },
      },
    },
  };

  let calls = 0;
  const agentRunner: AgentRunner = {
    run: async () => {
      calls++;
      throw usageLimitFailure();
    },
  };

  const result = await run({ workflow, agentRunner, scriptRunner: noopScript });

  // Waits: 50 (probe 1), then 100 <= 120 (probe 2); the third failure sees
  // 100 + 50 > 120 and takes the crashed() path. Never a fourth dispatch.
  expect(calls).toBe(3);
  expect(result.node.phase).toBe("crashed");
  if (result.node.phase === "crashed") {
    expect(result.node.reason).toEqual({
      kind: "usage-limit",
      detail: "Usage limit reached for 5 hour.",
    });
  }

  const journalPath = join(testRootDir, ".darkf", "run", result.runId, "record", "journal.jsonl");
  const events = parseJournal(readFileSync(journalPath, "utf8")).records;
  const lastWait = events
    .filter((r): r is Extract<ParsedRecord, { type: "wait-marker" }> => r.type === "wait-marker")
    .at(-1);
  expect(lastWait).toBeDefined();
  expect(lastWait!.body).toEqual({
    probe: 2,
    nextAttemptAt: expect.any(Number),
    waitedMs: 100,
    detail: "Usage limit reached for 5 hour.",
  });
  // The capped wait closes with the crash and the run's own end record.
  expect(events.map((r) => r.type).slice(-2)).toEqual([RecordType.NodeCrashed, RecordType.RunEnd]);
});

test("the attempt deadline is recomputed after each usage-limit wait, so a slept interval never eats the next dispatch's timeout", async () => {
  const workflow: WorkflowDef = {
    initial: "Agentic",
    states: {
      Agentic: {
        type: "agent",
        outputType: okOutputType,
        agent: { model: "test-model" },
        prompt: "do it",
        timeoutMs: 80,
        usageLimitRetryMs: 50,
        on: { ok: EXIT },
      },
    },
  };

  let calls = 0;
  const agentRunner: AgentRunner = {
    run: async () => {
      calls++;
      if (calls === 1) throw usageLimitFailure();
      // Longer than the ORIGINAL budget's remainder (80ms - ~50ms slept) but
      // shorter than a recomputed one — without the recompute this surfaces
      // as `timeout`, with it the dispatch succeeds.
      await new Promise((r) => setTimeout(r, 60));
      return { event: "ok" };
    },
  };

  const result = await run({ workflow, agentRunner, scriptRunner: noopScript });

  expect(calls).toBe(2);
  expect(result.node.phase).toBe("succeeded");
});

// Bare-payload coercion (run 0a1b2ca3): an agent result without an `event`
// field is a payload, not an envelope — the engine wraps it so the payload
// always rides `handoff.output` and a payload-internal `output` key can
// never hijack the channel downstream.

test("wraps an event-less agent result as { output: payload }", async () => {
  const workflow: WorkflowDef = {
    initial: "Work",
    states: {
      Work: {
        type: "agent",
        outputType: okOutputType,
        agent: { model: "test-model" },
        prompt: "work",
        next: "Gate",
      },
      Gate: { type: "script", file: "gate.ts", next: EXIT },
    },
  };
  let seen: NodeResult | undefined;
  const scriptRunner: ScriptRunner = {
    run: async (_id, _def, handoff) => {
      seen = handoff;
      return { event: undefined };
    },
  };
  const agentRunner: AgentRunner = {
    run: async () => ({ behavior_ok: true, gaps: [] }) as unknown as NodeResult,
  };

  const result = await run({ workflow, agentRunner, scriptRunner });

  expect(result.node.phase).toBe("succeeded");
  expect(seen?.output).toEqual({ behavior_ok: true, gaps: [] });
});

test("hybrid payload: flat claim plus nested output survives to handoff.output", async () => {
  // The exact run 0a1b2ca3 shape: the nested summary used to shadow the
  // passing verdict when the raw object rode the handoff unwrapped.
  const workflow: WorkflowDef = {
    initial: "Verify",
    states: {
      Verify: {
        type: "agent",
        outputType: okOutputType,
        agent: { model: "test-model" },
        prompt: "verify",
        next: "Gate",
      },
      Gate: { type: "script", file: "gate.ts", next: EXIT },
    },
  };
  let seen: NodeResult | undefined;
  const scriptRunner: ScriptRunner = {
    run: async (_id, _def, handoff) => {
      seen = handoff;
      return { event: undefined };
    },
  };
  const agentRunner: AgentRunner = {
    run: async () =>
      ({
        behavior_ok: true,
        gaps: [],
        output: { summary: "All 7 MUST requirements verified" },
      }) as unknown as NodeResult,
  };

  const result = await run({ workflow, agentRunner, scriptRunner });

  expect(result.node.phase).toBe("succeeded");
  const output = seen?.output as { behavior_ok?: boolean; output?: { summary?: string } };
  expect(output.behavior_ok).toBe(true);
  expect(output.output?.summary).toBe("All 7 MUST requirements verified");
});

test("envelope results (event present) are passed through untouched", async () => {
  const workflow: WorkflowDef = {
    initial: "Work",
    states: {
      Work: {
        type: "agent",
        outputType: okOutputType,
        agent: { model: "test-model" },
        prompt: "work",
        on: { done: "Gate" },
      },
      Gate: { type: "script", file: "gate.ts", next: EXIT },
    },
  };
  let seen: NodeResult | undefined;
  const scriptRunner: ScriptRunner = {
    run: async (_id, _def, handoff) => {
      seen = handoff;
      return { event: undefined };
    },
  };
  const payload = { verdict: "clean" };
  const agentRunner: AgentRunner = {
    run: async () => ({ event: "done", output: payload }),
  };

  const result = await run({ workflow, agentRunner, scriptRunner });

  expect(result.node.phase).toBe("succeeded");
  expect(seen?.output).toEqual(payload);
});

test("script results are never coerced", async () => {
  const workflow: WorkflowDef = {
    initial: "Prep",
    states: {
      Prep: { type: "script", file: "prep.ts", next: "Gate" },
      Gate: { type: "script", file: "gate.ts", next: EXIT },
    },
  };
  let seen: unknown; // asserted as a raw shape, not a typed envelope
  const scriptRunner: ScriptRunner = {
    run: async (id, _def, handoff) => {
      if (id === "Prep") return { probe: 1 } as unknown as NodeResult; // no event, no output
      seen = handoff;
      return { event: undefined };
    },
  };

  const result = await run({ workflow, agentRunner: noopAgent, scriptRunner });

  expect(result.node.phase).toBe("succeeded");
  expect(seen).toEqual({ probe: 1 }); // raw handoff, not wrapped
});

// Records what each dispatch received, tagged with the stub runner that got it.
function recordingRunner(
  tag: string,
  calls: { tag: string; id: string; agent: unknown; sessionId?: string }[],
): AgentRunner {
  return {
    run: async (id, def, _handoff, info) => {
      calls.push({ tag, id, agent: def.agent, sessionId: info.agentSessionId });
      return {};
    },
  };
}

test("dispatches each state to the runner it resolves to, with that state's agent bag", async () => {
  const workflow: WorkflowDef = {
    initial: "Plan",
    states: {
      Plan: {
        type: "agent",
        outputType: okOutputType,
        prompt: "plan",
        runner: "other",
        agent: { model: "model-a" },
        next: "Build",
      },
      Build: {
        type: "agent",
        outputType: okOutputType,
        prompt: "build",
        agent: { model: "model-b" },
        next: EXIT,
      },
    },
  };
  const calls: Parameters<typeof recordingRunner>[1] = [];

  const result = await run({
    workflow,
    agentRunner: recordingRunner("default", calls),
    agentRunners: { other: recordingRunner("other", calls) },
  });

  expect(result.node.phase).toBe("succeeded");
  expect(calls).toMatchObject([
    { tag: "other", id: "Plan", agent: { model: "model-a" } },
    { tag: "default", id: "Build", agent: { model: "model-b" } },
  ]);
});

test("a workflow whose agent states all name a runner needs no agentRunner", async () => {
  const workflow: WorkflowDef = {
    initial: "Plan",
    states: {
      Plan: {
        type: "agent",
        outputType: okOutputType,
        agent: { model: "test-model" },
        prompt: "plan",
        runner: "other",
        next: EXIT,
      },
    },
  };

  const result = await run({ workflow, agentRunners: { other: noopAgent } });

  expect(result.node.phase).toBe("succeeded");
});

test.each(["typo", "toString"])("runner %p never falls back to the default", async (name) => {
  const workflow: WorkflowDef = {
    initial: "Plan",
    states: {
      Plan: {
        type: "agent",
        outputType: okOutputType,
        agent: { model: "test-model" },
        prompt: "plan",
        runner: name,
        next: EXIT,
      },
    },
  };
  const calls: Parameters<typeof recordingRunner>[1] = [];

  const result = await run({
    workflow,
    agentRunner: recordingRunner("default", calls),
    agentRunners: {},
  });

  expect(result.node).toMatchObject({
    phase: "crashed",
    reason: {
      kind: "invalid-workflow",
      errors: [{ kind: "unknown-runner", state: "Plan", runner: name, known: [] }],
    },
  });
  expect(calls).toEqual([]);
});

test("an unknown runner on a later state crashes before the first dispatch", async () => {
  const workflow: WorkflowDef = {
    initial: "Plan",
    states: {
      Plan: {
        type: "agent",
        outputType: okOutputType,
        agent: { model: "test-model" },
        prompt: "p",
        next: "Build",
      },
      Build: {
        type: "agent",
        outputType: okOutputType,
        agent: { model: "test-model" },
        prompt: "p",
        runner: "typo",
        next: EXIT,
      },
    },
  };
  const calls: Parameters<typeof recordingRunner>[1] = [];
  const runner = recordingRunner("default", calls);

  const result = await run({ workflow, agentRunner: runner, agentRunners: { other: runner } });

  expect(result.node).toMatchObject({
    phase: "crashed",
    reason: {
      kind: "invalid-workflow",
      errors: [{ kind: "unknown-runner", state: "Build", runner: "typo", known: ["other"] }],
    },
  });
  expect(calls).toEqual([]);
});

test("without a default runner, a state naming none crashes before any dispatch", async () => {
  const workflow: WorkflowDef = {
    initial: "Plan",
    states: {
      Plan: {
        type: "agent",
        outputType: okOutputType,
        agent: { model: "test-model" },
        prompt: "p",
        runner: "other",
        retries: 2,
        next: "Build",
      },
      Build: {
        type: "agent",
        outputType: okOutputType,
        agent: { model: "test-model" },
        prompt: "p",
        retries: 2,
        next: EXIT,
      },
    },
  };
  const calls: Parameters<typeof recordingRunner>[1] = [];

  const result = await run({
    workflow,
    agentRunners: { other: recordingRunner("other", calls) },
  });

  expect(result.node).toMatchObject({
    phase: "crashed",
    attempt: 0,
    reason: { kind: "invalid-workflow", errors: [{ kind: "missing-runner", state: "Build" }] },
  });
  expect(calls).toEqual([]);
});

test("merges the workflow's agent bag under default-runner states only, without modifying the workflow", async () => {
  const shared = { model: "default-model", auto: true, extra: { a: 1 } };
  const workflow: WorkflowDef = {
    initial: "Inherit",
    agent: shared,
    states: {
      Inherit: { type: "agent", outputType: okOutputType, prompt: "p", next: "Override" },
      Override: {
        type: "agent",
        outputType: okOutputType,
        prompt: "p",
        agent: { model: "own-model", extra: { b: 2 } },
        next: "Named",
      },
      Named: {
        type: "agent",
        outputType: okOutputType,
        prompt: "p",
        runner: "same",
        agent: { model: "named-model" },
        next: EXIT,
      },
    },
  };
  // structuredClone cannot carry outputType's safeParse function — the one
  // function every agent leaf now declares. Serialize with functions stubbed
  // instead: the assertion is about def.agent mutation, and any other change
  // to the def still changes the string.
  const snapshot = (value: unknown) =>
    JSON.stringify(value, (_key, v) => (typeof v === "function" ? "fn" : v));
  const before = snapshot(workflow);
  const calls: Parameters<typeof recordingRunner>[1] = [];
  // The named runner is the very same object as the default one.
  const runner = recordingRunner("same", calls);

  const result = await run({ workflow, agentRunner: runner, agentRunners: { same: runner } });

  expect(result.node.phase).toBe("succeeded");
  expect(calls.map((c) => c.agent)).toStrictEqual([
    shared,
    { model: "own-model", auto: true, extra: { b: 2 } },
    { model: "named-model" },
  ]);
  expect(snapshot(workflow)).toBe(before);
});

test("a runner writing to its def.agent reaches neither the workflow nor the next attempt", async () => {
  const workflow: WorkflowDef = {
    initial: "Plan",
    agent: { model: "default-model" },
    states: {
      Plan: {
        type: "agent",
        outputType: okOutputType,
        prompt: "p",
        runner: "other",
        agent: { model: "own" },
        retries: 1,
        next: EXIT,
      },
    },
  };
  const seen: unknown[] = [];
  const mutating: AgentRunner = {
    run: async (_id, def, _handoff, info) => {
      seen.push(def.agent?.model);
      if (def.agent) def.agent.model = "mutated";
      if (info.attempt === 1) throw new Error("boom");
      return {};
    },
  };

  const result = await run({ workflow, agentRunners: { other: mutating } });

  expect(result.node.phase).toBe("succeeded");
  expect(seen).toEqual(["own", "own"]);
  expect((workflow.states.Plan as { agent: unknown }).agent).toEqual({ model: "own" });
});

test("a session id from one runner never reaches the next state's runner", async () => {
  const workflow: WorkflowDef = {
    initial: "Plan",
    states: {
      Plan: {
        type: "agent",
        outputType: okOutputType,
        agent: { model: "test-model" },
        prompt: "p",
        runner: "first",
        next: "Build",
      },
      Build: {
        type: "agent",
        outputType: okOutputType,
        agent: { model: "test-model" },
        prompt: "p",
        next: EXIT,
      },
    },
  };
  const calls: Parameters<typeof recordingRunner>[1] = [];

  const result = await run({
    workflow,
    agentRunner: recordingRunner("default", calls),
    agentRunners: {
      first: { run: async () => ({ event: "planned", agentSessionId: "sess-first" }) },
    },
  });

  expect(result.node.phase).toBe("succeeded");
  expect(result.trace[0]?.result.agentSessionId).toBe("sess-first");
  expect(calls).toMatchObject([{ id: "Build" }]);
  expect(calls[0]?.sessionId).toBeUndefined();
});

test.each([undefined, "", 7])("a model of %p crashes before any dispatch", async (model) => {
  const workflow: WorkflowDef = {
    initial: "Plan",
    states: {
      Plan: {
        type: "agent",
        outputType: okOutputType,
        agent: { model: "test-model" },
        prompt: "p",
        next: "Build",
      },
      Build: {
        type: "agent",
        outputType: okOutputType,
        agent: { model },
        prompt: "p",
        retries: 2,
        next: EXIT,
      },
    },
  };
  const calls: Parameters<typeof recordingRunner>[1] = [];

  const result = await run({ workflow, agentRunner: recordingRunner("default", calls) });

  expect(result.node).toMatchObject({
    phase: "crashed",
    attempt: 0,
    reason: { kind: "invalid-workflow", errors: [{ kind: "missing-model", state: "Build" }] },
  });
  expect(calls).toEqual([]);
});

test("the default bag's model satisfies default-runner states only", async () => {
  const workflow: WorkflowDef = {
    initial: "Plan",
    agent: { model: "default-model" },
    states: {
      Plan: { type: "agent", outputType: okOutputType, prompt: "p", next: "Build" },
      Build: { type: "agent", outputType: okOutputType, prompt: "p", runner: "other", next: EXIT },
    },
  };
  const calls: Parameters<typeof recordingRunner>[1] = [];
  const runner = recordingRunner("same", calls);

  const result = await run({ workflow, agentRunner: runner, agentRunners: { other: runner } });

  expect(result.node).toMatchObject({
    phase: "crashed",
    reason: { kind: "invalid-workflow", errors: [{ kind: "missing-model", state: "Build" }] },
  });
  expect(calls).toEqual([]);
});

test("the node-started record of an agent dispatch records the selected runner and its kind", async () => {
  const agent = { model: "test-model" };
  const workflow: WorkflowDef = {
    initial: "Default",
    states: {
      Default: { type: "agent", outputType: okOutputType, agent, prompt: "p", next: "Named" },
      Named: {
        type: "agent",
        outputType: okOutputType,
        agent,
        prompt: "p",
        runner: "claude",
        next: "Kindless",
      },
      Kindless: {
        type: "agent",
        outputType: okOutputType,
        agent,
        prompt: "p",
        runner: "custom",
        next: "BareDefault",
      },
      BareDefault: { type: "script", file: "a.ts", next: EXIT },
    },
  };
  const slow: AgentRunner["run"] = async () => {
    await new Promise((r) => setTimeout(r, 120));
    return {};
  };
  const events: KnownJournalRecord[] = [];

  const result = await run({
    workflow,
    agentRunner: { kind: "opencode", run: slow },
    agentRunners: { claude: { kind: "claude-code", run: slow }, custom: { run: slow } },
    scriptRunner: noopScript,
    heartbeatMs: 25,
    onEvent: (e) => events.push(e),
  });

  expect(result.node.phase).toBe("succeeded");
  // The runner fields ride the `node-started` record of the dispatch's open;
  // an agent dispatch adds its effective model (agent-telemetry REQ-1).
  const starts = (state: string) =>
    events.filter(
      (e): e is Extract<KnownJournalRecord, { type: "node-started" }> =>
        e.type === "node-started" && e.tick.path[0] === state,
    );
  const heartbeats = (state: string) =>
    events.filter((e) => e.type === "heartbeat" && e.tick.path[0] === state).length;
  expect(starts("Default")[0]!.body).toEqual({ runnerKind: "opencode", model: "test-model" });
  expect(starts("Named")[0]!.body).toEqual({
    runner: "claude",
    runnerKind: "claude-code",
    model: "test-model",
  });
  expect(starts("Kindless")[0]!.body).toEqual({ runner: "custom", model: "test-model" });
  // A script dispatch opens with no runner record at all — and no model (REQ-2).
  expect(starts("BareDefault")[0]!.body).toEqual({});
  // The slow agent dispatches heartbeat while open; the progress fields,
  // not the runner fields, ride those records.
  for (const state of ["Default", "Named", "Kindless"]) {
    expect(starts(state).length).toBe(1);
    expect(heartbeats(state)).toBeGreaterThanOrEqual(2);
  }
});

// --- the dispatch model on the node-started record (agent-telemetry REQ-1, REQ-2) ---

test("the recorder copies the open fields' model into the node-started body (REQ-1)", () => {
  const emitted: KnownJournalRecord[] = [];
  const recorder = createNodeRecorder((record) => emitted.push(record));

  recorder.opened(
    { at: 1765354000000, path: ["build"], step: 3, attempt: 1 },
    { runner: "opencode", runnerKind: "opencode", agentSessionId: "ses_1", model: "glm-5.3-flash" },
  );

  expect(emitted).toHaveLength(1);
  expect(emitted[0]!.type).toBe(RecordType.NodeStarted);
  expect(emitted[0]!.body).toEqual({
    runner: "opencode",
    runnerKind: "opencode",
    agentSessionId: "ses_1",
    model: "glm-5.3-flash",
  });
});

test("an open with no model leaves model out of the node-started body (REQ-2)", () => {
  const emitted: KnownJournalRecord[] = [];
  const recorder = createNodeRecorder((record) => emitted.push(record));

  recorder.opened({ at: 1765354000000, path: ["lint"], step: 1, attempt: 0 }, { runner: "custom" });

  expect(emitted).toHaveLength(1);
  const body = emitted[0]!.body as Record<string, unknown>;
  expect("model" in body).toBe(false);
});

// --- the effective model run() records at dispatch (agent-telemetry REQ-1, REQ-2) ---

test("an agent dispatch records its effective model — the default bag's model, or the state's pin — agreeing with what the runner received (REQ-1)", async () => {
  const workflow: WorkflowDef = {
    initial: "Inherit",
    agent: { model: "default-model" },
    states: {
      // No own `agent` bag: the workflow default model is the effective one.
      Inherit: { type: "agent", outputType: okOutputType, prompt: "p", next: "Pinned" },
      Pinned: {
        type: "agent",
        outputType: okOutputType,
        prompt: "p",
        agent: { model: "pinned-model" },
        next: EXIT,
      },
    },
  };
  const seen: { id: string; model: unknown }[] = [];
  const agentRunner: AgentRunner = {
    run: async (id, def) => {
      seen.push({ id, model: (def.agent as { model?: unknown } | undefined)?.model });
      return {};
    },
  };

  const result = await run({ workflow, agentRunner, scriptRunner: noopScript });

  expect(result.node.phase).toBe("succeeded");
  const started = (state: string) =>
    readJournal(result.runId).find(
      (r): r is Extract<ParsedRecord, { type: "node-started" }> =>
        r.type === "node-started" && r.tick.path[0] === state,
    );
  // No own bag: the workflow default model rides the record (REQ-1).
  expect(started("Inherit")!.body).toEqual({ model: "default-model" });
  // Own pin: the pin wins over the workflow default (REQ-1).
  expect(started("Pinned")!.body).toEqual({ model: "pinned-model" });
  // One computation per visit: the recorded model is the model the runner
  // dispatched with (design.md "Recording the model at dispatch").
  expect(seen).toEqual([
    { id: "Inherit", model: "default-model" },
    { id: "Pinned", model: "pinned-model" },
  ]);
});

test("a script dispatch's node-started record carries no model field (REQ-2)", async () => {
  const workflow: WorkflowDef = {
    initial: "Solo",
    states: { Solo: { type: "script", file: "solo.ts", on: { ok: EXIT } } },
  };
  const scriptRunner: ScriptRunner = { run: async () => ({ event: "ok" }) };

  const result = await run({ workflow, agentRunner: noopAgent, scriptRunner });

  const started = readJournal(result.runId).find((r) => r.type === RecordType.NodeStarted);
  expect(started?.type).toBe(RecordType.NodeStarted);
  expect("model" in (started!.body as Record<string, unknown>)).toBe(false);
});

test("a nudge re-entry adds no second node-started record (REQ-1)", async () => {
  const workflow: WorkflowDef = {
    initial: "Agentic",
    states: {
      Agentic: {
        type: "agent",
        outputType: okOutputType,
        agent: { model: "test-model" },
        prompt: "do it",
        on: { ok: EXIT },
      },
    },
  };
  let calls = 0;
  const agentRunner: AgentRunner = {
    run: async () => {
      calls++;
      if (calls === 1) {
        throw new AgentFailure("handoff not written", {
          agentSessionId: "sess-model",
          crashReason: { kind: "handoff-missing" },
        });
      }
      return { event: "ok" };
    },
  };

  const events: KnownJournalRecord[] = [];
  const result = await run({
    workflow,
    agentRunner,
    scriptRunner: noopScript,
    onEvent: (e) => events.push(e),
  });

  expect(result.node.phase).toBe("succeeded");
  // The dispatch opens once with the model; the nudge refreshes the open
  // visit and opens no second one (REQ-1, requirement 3 of the journal spec).
  const node = events.filter((e) => e.tick.path[0] === "Agentic");
  expect(node.map((e) => e.type)).toEqual([
    RecordType.NodeStarted,
    RecordType.NodeNudge,
    RecordType.NodeSucceeded,
  ]);
  const started = node.find(
    (e): e is Extract<KnownJournalRecord, { type: "node-started" }> => e.type === "node-started",
  );
  expect(started!.body).toEqual({ model: "test-model" });
});

// --- handoff records (REQ-15): the visit's handoff file and its record ---
//
// design.md, "Ending a leaf visit (engine)" step 2: after the terminal
// record, a script's result becomes the visit's handoff file — the engine
// writes `{event, output}` to `record/handoff/<step>-<node>.<attempt>.json`
// and journals the `handoff` record with its `FileRef`. An agent wrote its
// own file there (the prompt contract names the same run-paths path), and
// the engine hashes it and journals the same record.

/** The bytes of a run file, by the FileRef path a record carried. */
function readRunFile(runId: string, refPath: string): Buffer {
  return readFileSync(join(testRootDir, ".darkf", "run", runId, refPath));
}

test("a script visit ends with its handoff file and a handoff record whose FileRef matches it", async () => {
  const workflow: WorkflowDef = {
    initial: "Solo",
    states: { Solo: { type: "script", file: "solo.ts", on: { ok: EXIT } } },
  };
  const scriptRunner: ScriptRunner = {
    run: async () => ({ event: "ok", output: { n: 1 } }),
  };

  const result = await run({ workflow, agentRunner: noopAgent, scriptRunner });

  const records = readJournal(result.runId);
  const terminal = records.findIndex((r) => r.type === RecordType.NodeSucceeded);
  const handoff = records[terminal + 1];
  expect(handoff?.type).toBe(RecordType.Handoff);
  if (handoff?.type === RecordType.Handoff) {
    // The record rides the visit's tick, after the terminal record (REQ-15).
    expect(handoff.tick).toMatchObject({ path: ["Solo"], step: 1, attempt: 1 });
    const file = (handoff.body as HandoffBody).file;
    // The path is relative to the run directory (D-1), the name carries the
    // 5-digit step and the attempt (D-8, D-22).
    expect(file.path).toBe(join("record", "handoff", "00001-Solo.1.json"));
    expect(file.mediaType).toBe("application/json");
    // The reference carries the file's hash and byte count (D-1, D-17), and
    // the file holds exactly the result's `{event, output}`.
    const bytes = readRunFile(result.runId, file.path);
    expect(file.bytes).toBe(bytes.byteLength);
    expect(createHash("sha256").update(bytes).digest("hex")).toBe(file.sha256);
    expect(JSON.parse(bytes.toString("utf8"))).toEqual({ event: "ok", output: { n: 1 } });
  }
});

test("each handoff file of a run has its matching handoff record, named by step and node", async () => {
  const workflow: WorkflowDef = {
    initial: "Plan",
    states: {
      Plan: { type: "script", file: "plan.ts", next: "Build" },
      Build: { type: "script", file: "build.ts", on: { done: EXIT } },
    },
  };
  const scriptRunner: ScriptRunner = {
    run: async (id) => (id === "Plan" ? { event: "planned" } : { event: "done" }),
  };

  const result = await run({ workflow, agentRunner: noopAgent, scriptRunner });

  // REQ-15's check: each handoff file in record/handoff/ has a matching
  // `handoff` record with its FileRef in the journal.
  const handoffs = readJournal(result.runId).filter(
    (r): r is Extract<ParsedRecord, { type: "handoff" }> => r.type === "handoff",
  );
  expect(handoffs.map((r) => r.body!.file.path)).toEqual([
    join("record", "handoff", "00001-Plan.1.json"),
    join("record", "handoff", "00002-Build.1.json"),
  ]);
  for (const handoff of handoffs) {
    const bytes = readRunFile(result.runId, handoff.body!.file.path);
    expect(handoff.body!.file.sha256).toBe(createHash("sha256").update(bytes).digest("hex"));
  }
});

test("the handoff file name carries the accepted attempt, and only it is written", async () => {
  const workflow: WorkflowDef = {
    initial: "Flaky",
    states: { Flaky: { type: "script", file: "flaky.ts", retries: 2, on: { ok: EXIT } } },
  };

  let calls = 0;
  const scriptRunner: ScriptRunner = {
    run: async () => {
      calls++;
      if (calls < 3) throw new Error("transient boom");
      return { event: "ok" };
    },
  };

  const result = await run({ workflow, agentRunner: noopAgent, scriptRunner });

  expect(result.node.phase).toBe("succeeded");
  expect(calls).toBe(3);
  // The visit's handoff file is the accepted attempt's file (D-8): the two
  // crashed attempts left no file, the third names attempt 3.
  const handoffs = readJournal(result.runId).filter((r) => r.type === "handoff");
  expect(handoffs).toHaveLength(1);
  expect(handoffs[0]?.tick).toMatchObject({ path: ["Flaky"], step: 1, attempt: 3 });
  if (handoffs[0]?.type === RecordType.Handoff) {
    expect((handoffs[0].body as HandoffBody).file.path).toBe(
      join("record", "handoff", "00001-Flaky.3.json"),
    );
  }
});

test("an agent visit's handoff record hashes the file the agent wrote", async () => {
  const workflow: WorkflowDef = {
    initial: "Agentic",
    states: {
      Agentic: {
        type: "agent",
        outputType: okOutputType,
        agent: { model: "test-model" },
        prompt: "do it",
        on: { ok: EXIT },
      },
    },
  };
  const agentRunner: AgentRunner = {
    run: async (id, _def, _handoff, info) => {
      // The agent writes its own handoff file — the prompt contract names
      // the run-paths name composed onto the visit's handoff folder, which
      // the engine hashes at visit end (REQ-15, D-22).
      const file = join(info.dirs.handoff, handoffFileName(info.step, id, info.attempt));
      await writeFile(file, JSON.stringify({ event: "ok", output: "done" }), "utf8");
      return { event: "ok", output: "done" };
    },
  };

  const result = await run({ workflow, agentRunner, scriptRunner: noopScript });

  const handoff = readJournal(result.runId).find((r) => r.type === RecordType.Handoff);
  expect(handoff?.type).toBe(RecordType.Handoff);
  if (handoff?.type === RecordType.Handoff) {
    expect(handoff.tick).toMatchObject({ path: ["Agentic"], step: 1, attempt: 1 });
    const file = (handoff.body as HandoffBody).file;
    expect(file.path).toBe(join("record", "handoff", "00001-Agentic.1.json"));
    // The engine hashed the agent's file, never rewrote it: the reference's
    // hash matches the bytes on disk, and the content is the agent's own.
    const bytes = readRunFile(result.runId, file.path);
    expect(createHash("sha256").update(bytes).digest("hex")).toBe(file.sha256);
    expect(JSON.parse(bytes.toString("utf8"))).toEqual({ event: "ok", output: "done" });
  }
});

test("an agent that wrote no handoff file leaves a record-rejected marker naming file-missing", async () => {
  const workflow: WorkflowDef = {
    initial: "Agentic",
    states: {
      Agentic: {
        type: "agent",
        outputType: okOutputType,
        agent: { model: "test-model" },
        prompt: "do it",
        on: { ok: EXIT },
      },
    },
  };
  // The runner resolves without the file convention: no handoff file exists
  // at visit end.
  const agentRunner: AgentRunner = { run: async () => ({ event: "ok" }) };

  const result = await run({ workflow, agentRunner, scriptRunner: noopScript });

  expect(result.node.phase).toBe("succeeded"); // the run goes on (D-16)
  const records = readJournal(result.runId);
  expect(records.some((r) => r.type === RecordType.Handoff)).toBe(false);
  // A file the engine would record but that is not there is not recorded —
  // the marker names the reason and the file (REQ-17, design.md "Failure
  // Behavior"), on the visit's tick.
  const rejected = records.find((r) => r.type === RecordType.RecordRejected);
  expect(rejected?.type).toBe(RecordType.RecordRejected);
  if (rejected?.type === RecordType.RecordRejected) {
    expect(rejected.body as RecordRejectedBody).toEqual({
      reason: "file-missing",
      path: join("record", "handoff", "00001-Agentic.1.json"),
    });
    expect(rejected.tick).toMatchObject({ path: ["Agentic"], step: 1, attempt: 1 });
  }
});

// Ending a leaf visit, step 3 (docs/specs/_built/journal/design.md, "Ending a leaf
// visit (engine)"): the visit's one `artifacts` record. The check-in helper
// (the kit's `checkInArtifact`, a later task) copies a file into
// `record/artifacts/`, hashes it and hands its FileRef to the engine's node
// writer (REQ-7); the tests below play that helper's role.

/** Node functions a test controls: they capture the engine's node writer. */
function capturingNodeFunctions() {
  const writers: NodeWriter[] = [];
  const nodeFunctions: NodeFunctions = {
    bind: (writer) => {
      writers.push(writer);
    },
  };
  return { nodeFunctions, writers };
}

/** The test's stand-in for the check-in helper: copy into the visit's check-in folder, hash, hand the FileRef over (REQ-7). */
async function checkInFile(
  writer: NodeWriter,
  info: DispatchInfo,
  nodeId: string,
  name: string,
  content: string,
): Promise<FileRef> {
  const dir = join(info.dirs.artifacts, visitArtifactsFolderName(info.step, nodeId, info.attempt));
  await mkdir(dir, { recursive: true });
  await writeFile(join(dir, name), content, "utf8");
  const bytes = Buffer.from(content, "utf8");
  const ref: FileRef = {
    path: relative(info.runDir, join(dir, name)),
    sha256: createHash("sha256").update(bytes).digest("hex"),
    bytes: bytes.byteLength,
    mediaType: "text/plain",
  };
  writer.checkIn(ref);
  return ref;
}

test("a script that checks a file in leaves the visit's one artifacts record whose FileRef matches the copy", async () => {
  const workflow: WorkflowDef = {
    initial: "Solo",
    states: { Solo: { type: "script", file: "solo.ts", on: { ok: EXIT } } },
  };
  const { nodeFunctions, writers } = capturingNodeFunctions();
  const scriptRunner: ScriptRunner = {
    run: async (id, _def, _handoff, _scriptsDir, info) => {
      const writer = writers.at(-1);
      if (!writer) throw new Error("the engine handed no node writer");
      await checkInFile(writer, info, id, "report.txt", "artifact bytes");
      return { event: "ok" };
    },
  };

  const result = await run({ workflow, agentRunner: noopAgent, scriptRunner, nodeFunctions });

  expect(result.node.phase).toBe("succeeded");
  const records = readJournal(result.runId);
  // One artifacts record per visit — never one per file (REQ-7), on the
  // visit's tick, after the visit's terminal and handoff records.
  const artifactRecords = records.filter(
    (r): r is Extract<ParsedRecord, { type: "artifacts" }> => r.type === RecordType.Artifacts,
  );
  expect(artifactRecords).toHaveLength(1);
  const record = artifactRecords[0]!;
  expect(record.tick).toMatchObject({ path: ["Solo"], step: 1, attempt: 1 });
  const [file] = record.body!.files;
  expect(file).toEqual({
    path: join("record", "artifacts", "00001-Solo.1", "report.txt"),
    sha256: createHash("sha256").update("artifact bytes", "utf8").digest("hex"),
    bytes: Buffer.byteLength("artifact bytes", "utf8"),
    mediaType: "text/plain",
  });
  // The hash in the record matches the copy in record/artifacts/ (REQ-7).
  const bytes = readRunFile(result.runId, file.path);
  expect(createHash("sha256").update(bytes).digest("hex")).toBe(file.sha256);
});

test("a checked-in file that is gone by visit end leaves a marker naming file-missing and no artifacts record", async () => {
  const workflow: WorkflowDef = {
    initial: "Solo",
    states: { Solo: { type: "script", file: "solo.ts", on: { ok: EXIT } } },
  };
  const { nodeFunctions, writers } = capturingNodeFunctions();
  const scriptRunner: ScriptRunner = {
    run: async (id, _def, _handoff, _scriptsDir, info) => {
      const writer = writers.at(-1);
      if (!writer) throw new Error("the engine handed no node writer");
      const ref = await checkInFile(writer, info, id, "report.txt", "vanishing bytes");
      rmSync(join(testRootDir, ".darkf", "run", info.runId, ref.path));
      return { event: "ok" };
    },
  };

  const result = await run({ workflow, agentRunner: noopAgent, scriptRunner, nodeFunctions });

  expect(result.node.phase).toBe("succeeded"); // the run goes on (D-16)
  const records = readJournal(result.runId);
  expect(records.some((r) => r.type === RecordType.Artifacts)).toBe(false);
  // The file the record would name is not recorded — the marker names the
  // reason and the file, and carries no FileRef (REQ-17, design.md
  // "Failure Behavior"), on the visit's tick.
  const rejected = records.find((r) => r.type === RecordType.RecordRejected);
  expect(rejected?.type).toBe(RecordType.RecordRejected);
  if (rejected?.type === RecordType.RecordRejected) {
    expect(rejected.body as RecordRejectedBody).toEqual({
      reason: "file-missing",
      path: join("record", "artifacts", "00001-Solo.1", "report.txt"),
    });
    expect(rejected.tick).toMatchObject({ path: ["Solo"], step: 1, attempt: 1 });
  }
});

test("each visit that checks files in leaves its own one artifacts record", async () => {
  const workflow: WorkflowDef = {
    initial: "Plan",
    states: {
      Plan: { type: "script", file: "plan.ts", next: "Build" },
      Build: { type: "script", file: "build.ts", on: { ok: EXIT } },
    },
  };
  const { nodeFunctions, writers } = capturingNodeFunctions();
  const scriptRunner: ScriptRunner = {
    run: async (id, _def, _handoff, _scriptsDir, info) => {
      const writer = writers.at(-1);
      if (!writer) throw new Error("the engine handed no node writer");
      if (id === "Plan") await checkInFile(writer, info, id, "plan.txt", "the plan");
      // Build checks nothing in — its visit writes no artifacts record.
      return { event: "ok" };
    },
  };

  const result = await run({ workflow, agentRunner: noopAgent, scriptRunner, nodeFunctions });

  expect(result.node.phase).toBe("succeeded");
  const artifactRecords = readJournal(result.runId).filter(
    (r): r is Extract<ParsedRecord, { type: "artifacts" }> => r.type === RecordType.Artifacts,
  );
  expect(artifactRecords).toHaveLength(1);
  const record = artifactRecords[0]!;
  expect(record.tick).toMatchObject({ path: ["Plan"], step: 1, attempt: 1 });
  expect(record.body!.files).toHaveLength(1);
  expect(record.body!.files[0]?.path).toBe(join("record", "artifacts", "00001-Plan.1", "plan.txt"));
});

test("a node's log hand-over lands as a log record on the visit's tick (REQ-14)", async () => {
  const workflow: WorkflowDef = {
    initial: "Solo",
    states: { Solo: { type: "script", file: "solo.ts", on: { ok: EXIT } } },
  };
  const { nodeFunctions, writers } = capturingNodeFunctions();
  const scriptRunner: ScriptRunner = {
    run: async () => {
      const writer = writers.at(-1);
      if (!writer) throw new Error("the engine handed no node writer");
      writer.log({ level: "info", message: "from the node" });
      writer.log({ level: "error", message: "a".repeat(600) });
      return { event: "ok" };
    },
  };

  const result = await run({ workflow, agentRunner: noopAgent, scriptRunner, nodeFunctions });

  expect(result.node.phase).toBe("succeeded");
  const logs = readJournal(result.runId).filter(
    (r): r is Extract<ParsedRecord, { type: "log" }> => r.type === RecordType.Log,
  );
  expect(logs).toHaveLength(2);
  // The engine stamps the visit's tick and passes the body through
  // verbatim — the 512-byte cut is the log function's job (NFR-2).
  expect(logs[0]!.tick).toMatchObject({ path: ["Solo"], step: 1, attempt: 1 });
  expect(logs[0]!.body).toEqual({ level: "info", message: "from the node" });
  expect(logs[1]!.body).toEqual({ level: "error", message: "a".repeat(600) });
});

// --- agent-usage records (REQ-16): one per agent attempt, no usage file ---
//
// design.md, "Agent usage (kit runners and engine)": each runner reports
// the usage of its dispatch in `NodeResult.usage`, and when the run
// advances on from an agent node the engine writes that attempt's one
// `agent-usage` record — there is no usage file. The engine strips the
// usage before the result becomes the next node's handoff (design.md,
// "Dispatch data").

test("three agent attempts leave three agent-usage records, and a fold sums the tokens of a run (REQ-16)", async () => {
  const workflow: WorkflowDef = {
    initial: "Plan",
    states: {
      Plan: {
        type: "agent",
        outputType: okOutputType,
        agent: { model: "test-model" },
        prompt: "plan",
        on: { go: "Build" },
      },
      Build: {
        type: "agent",
        outputType: okOutputType,
        agent: { model: "test-model" },
        prompt: "build",
        on: { go: "Ship" },
      },
      Ship: {
        type: "agent",
        outputType: okOutputType,
        agent: { model: "test-model" },
        prompt: "ship",
        on: { done: EXIT },
      },
    },
  };
  const reported: AgentUsageBody[] = [
    {
      inputTokens: 120,
      outputTokens: 45,
      reasoningTokens: 30,
      cachedInputTokens: 80,
      costUsd: 0.5,
    },
    { inputTokens: 10, outputTokens: 5 },
    { inputTokens: 1, outputTokens: 2, reasoningTokens: 1, cachedInputTokens: 1, costUsd: 0.25 },
  ];
  let calls = 0;
  const agentRunner: AgentRunner = {
    run: async (id) => {
      const usage = reported[calls++];
      return { event: id === "Ship" ? "done" : "go", usage };
    },
  };

  const result = await run({ workflow, agentRunner, scriptRunner: noopScript });

  expect(result.node.phase).toBe("succeeded");
  const records = readJournal(result.runId);
  const usageRecords = records.filter(
    (r): r is Extract<ParsedRecord, { type: "agent-usage" }> => r.type === "agent-usage",
  );
  // One record per attempt, each on its attempt's own visit tick (D-8) —
  // never a run total. The optional fields ride only where the harness
  // reported them (REQ-16).
  expect(usageRecords.map((r) => r.tick)).toMatchObject([
    { path: ["Plan"], step: 1, attempt: 1 },
    { path: ["Build"], step: 2, attempt: 1 },
    { path: ["Ship"], step: 3, attempt: 1 },
  ]);
  expect(usageRecords.map((r) => r.body)).toEqual(reported);
  // The fold sums the records of the run — from the journal alone (REQ-8,
  // REQ-16). No usage file exists to read instead.
  const digest = foldRun(
    parseJournal(readFileSync(journalFile(testRootDir, result.runId), "utf8")),
  );
  expect(digest.usage).toEqual({
    attempts: 3,
    inputTokens: 131,
    outputTokens: 52,
    reasoningTokens: 31,
    cachedInputTokens: 81,
    costUsd: 0.75,
  });
});

test("usage from inline nudges in one accepted attempt sums into one record", async () => {
  const workflow: WorkflowDef = {
    initial: "Agentic",
    states: {
      Agentic: {
        type: "agent",
        outputType: okOutputType,
        agent: { model: "test-model" },
        prompt: "do it",
        on: { ok: EXIT },
      },
    },
  };
  let calls = 0;
  const agentRunner: AgentRunner = {
    run: async () => {
      calls++;
      return calls === 1
        ? {
            event: "wrong",
            agentSessionId: "sess-nudge",
            usage: {
              inputTokens: 100,
              outputTokens: 10,
              reasoningTokens: 30,
              cachedInputTokens: 40,
            },
          }
        : {
            event: "ok",
            agentSessionId: "sess-nudge",
            usage: { inputTokens: 50, outputTokens: 5, reasoningTokens: 20, cachedInputTokens: 10 },
          };
    },
  };
  const result = await run({ workflow, agentRunner, scriptRunner: noopScript });
  expect(result.node.phase).toBe("succeeded");
  const usageRecords = readJournal(result.runId).filter((r) => r.type === "agent-usage");
  expect(usageRecords).toHaveLength(1);
  expect((usageRecords[0] as { body?: AgentUsageBody } | undefined)?.body).toEqual({
    inputTokens: 150,
    outputTokens: 15,
    reasoningTokens: 50,
    cachedInputTokens: 50,
  });
});

test("the agent-usage record carries the accepted attempt; an attempt the engine discarded rides no record", async () => {
  const workflow: WorkflowDef = {
    initial: "Flaky",
    states: {
      Flaky: {
        type: "agent",
        outputType: okOutputType,
        agent: { model: "test-model" },
        prompt: "flaky",
        retries: 1,
        // Reject the first attempt's payload, accept the second's.
        validate: (result) => (result.output === "bad" ? "reject the first attempt" : undefined),
        on: { ok: EXIT },
      },
    },
  };
  let calls = 0;
  const agentRunner: AgentRunner = {
    run: async () => {
      calls++;
      return calls === 1
        ? { event: "ok", output: "bad", usage: discardedUsage }
        : { event: "ok", output: "good", usage: acceptedUsage };
    },
  };
  const discardedUsage: AgentUsageBody = { inputTokens: 999, outputTokens: 999 };
  const acceptedUsage: AgentUsageBody = { inputTokens: 7, outputTokens: 3 };

  const result = await run({ workflow, agentRunner, scriptRunner: noopScript });

  expect(result.node.phase).toBe("succeeded");
  const usageRecords = readJournal(result.runId).filter((r) => r.type === "agent-usage");
  // The run advanced on from the accepted attempt: its one record, stamped
  // with attempt 2 (D-8). The engine discarded the first attempt's result —
  // its usage rides no record (REQ-16 records the advance's attempt).
  expect(usageRecords).toHaveLength(1);
  expect(usageRecords[0]?.tick).toMatchObject({ path: ["Flaky"], step: 1, attempt: 2 });
  expect((usageRecords[0] as { body?: AgentUsageBody } | undefined)?.body).toEqual(acceptedUsage);
});

test("the usage rides no handoff: the next node and the run result receive the result without it", async () => {
  const workflow: WorkflowDef = {
    initial: "Plan",
    states: {
      Plan: {
        type: "agent",
        outputType: okOutputType,
        agent: { model: "test-model" },
        prompt: "plan",
        next: "Build",
      },
      Build: { type: "script", file: "build.ts", on: { ok: EXIT } },
    },
  };
  let received: NodeResult | undefined;
  const agentRunner: AgentRunner = {
    run: async () => ({
      event: "approved",
      output: "the plan",
      usage: { inputTokens: 120, outputTokens: 45 },
    }),
  };
  const scriptRunner: ScriptRunner = {
    run: async (_id, _def, handoff) => {
      received = handoff;
      return { event: "ok" };
    },
  };

  const result = await run({ workflow, agentRunner, scriptRunner });

  expect(result.node.phase).toBe("succeeded");
  // The engine stripped the usage before the result became the next node's
  // handoff (design.md, "Dispatch data"): the journal holds the record, and
  // nothing downstream reads the field.
  expect(received).toBeDefined();
  expect("usage" in received!).toBe(false);
  expect(received).toEqual({ event: "approved", output: "the plan" });
  expect(result.trace[0]?.result).toEqual({ event: "approved", output: "the plan" });
});

test("a run whose attempts report no usage — or a report no agent-usage body can hold — writes no record and goes on", async () => {
  const workflow: WorkflowDef = {
    initial: "Solo",
    states: {
      Solo: {
        type: "agent",
        outputType: okOutputType,
        agent: { model: "test-model" },
        prompt: "solo",
        on: { done: EXIT },
      },
    },
  };

  // No report at all: the record's body holds the tokens, and a runner
  // that reported none leaves nothing to write (REQ-16).
  const silent = await run({
    workflow,
    agentRunner: { run: async () => ({ event: "done" }) },
    scriptRunner: noopScript,
  });
  expect(silent.node.phase).toBe("succeeded");
  expect(readJournal(silent.runId).some((r) => r.type === RecordType.AgentUsage)).toBe(false);

  // A malformed report: the reader checks the fields where it reads them
  // (core/types.ts "NodeResult"), writes no record it cannot fill the body
  // of, and never changes the run's outcome (D-16). The cast is the
  // fixture's point: a runner that reports a body the declared type does
  // not hold, and the engine must still check it.
  const malformed = await run({
    workflow,
    agentRunner: {
      run: async () =>
        ({
          event: "done",
          usage: { inputTokens: "many", outputTokens: 1 },
        }) as unknown as NodeResult,
    },
    scriptRunner: noopScript,
  });
  expect(malformed.node.phase).toBe("succeeded");
  expect(readJournal(malformed.runId).some((r) => r.type === RecordType.AgentUsage)).toBe(false);
});
