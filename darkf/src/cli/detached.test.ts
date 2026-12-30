import { afterAll, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import {
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { parseJournal } from "../core/index.ts";
import {
  journalFile,
  logFile,
  pidFile,
  processDir,
  runDir as runDirPath,
} from "../core/run-paths.ts";
import {
  darkfRootOf,
  isPidAlive,
  journalTerminal,
  listEntries,
  type RegistryEntry,
  readEntry,
  readJournalText,
  SCHEMA_VERSION,
  writeEntry,
} from "../kit/registry.ts";

// A run's journal path, derived the way the registry reader now does: under
// the darkfRoot recomputed from the entry's `gitRoot` — entries record no
// storage root (path-model REQ-5).
function entryJournal(entry: RegistryEntry): string {
  return journalFile(darkfRootOf(entry.gitRoot), entry.runId);
}

// --- paths (the CLI entry is spawned as a subprocess; never imported here) ---
const pkgDir = resolve(import.meta.dir, "..", "..");
const repoRoot = resolve(pkgDir, "..");
const indexTs = join(pkgDir, "src", "cli", "index.ts");
const installedVersion = (
  JSON.parse(readFileSync(join(pkgDir, "package.json"), "utf8")) as { version: string }
).version;
const haikuExample = join(pkgDir, "examples", "haiku-readme");

const roots: string[] = [];
const workerPids: number[] = [];
afterAll(() => {
  for (const pid of workerPids) {
    try {
      process.kill(pid, "SIGKILL");
    } catch {
      // already gone
    }
  }
  for (const root of roots) rmSync(root, { recursive: true, force: true });
});

function makeProjectRoot(): string {
  const root = mkdtempSync(join(tmpdir(), "darkf-cli-int-"));
  roots.push(root);
  mkdirSync(join(root, ".git"));
  mkdirSync(join(root, "node_modules", "@psimona"), { recursive: true });
  symlinkSync(join(repoRoot, "darkf"), join(root, "node_modules", "@psimona", "darkf"));
  // A real install of @psimona/darkf pulls its one runtime dependency (zod)
  // into the project's node_modules; the shipped examples' schema files
  // import it, so the simulated root needs it too.
  symlinkSync(join(repoRoot, "darkf", "node_modules", "zod"), join(root, "node_modules", "zod"));
  return root;
}

function writeFixture(root: string, name: string, files: Record<string, string>): string {
  const dir = join(root, name);
  for (const [rel, content] of Object.entries(files)) {
    const p = join(dir, rel);
    mkdirSync(dirname(p), { recursive: true });
    writeFileSync(p, content);
  }
  return dir;
}

async function runCli(
  args: string[],
  cwd: string,
  extraEnv: Record<string, string> = {},
): Promise<{ code: number; stdout: string; stderr: string }> {
  // Strip inherited harness signals so a test decides what the launch sees;
  // self-update gate: real-CLI spawns stay off the network and notice-free.
  const baseEnv: Record<string, string | undefined> = { ...process.env };
  delete baseEnv.CLAUDE_CODE_SESSION_ID;
  delete baseEnv.OPENCODE_SESSION_ID;
  const proc = Bun.spawn([process.execPath, indexTs, ...args], {
    cwd,
    stdout: "pipe",
    stderr: "pipe",
    env: { ...baseEnv, DARKF_NO_UPDATE_CHECK: "1", ...extraEnv },
  });
  const [stdout, stderr, code] = await Promise.all([
    new Response(proc.stdout).text(),
    new Response(proc.stderr).text(),
    proc.exited,
  ]);
  return { code, stdout, stderr };
}

function startRun(root: string, dir: string): Promise<{ runId: string; pid: number }> {
  return runCli(["start", dir], root).then((res) => {
    expect(res.code, `start ${dir} should exit 0, got ${res.code}: ${res.stderr}`).toBe(0);
    const parsed = JSON.parse(res.stdout.trim()) as { runId: string; pid: number };
    workerPids.push(parsed.pid);
    return parsed;
  });
}

const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

/** How many dispatches the journal has opened so far: its `node-started`
 *  records. The first dispatch's own record is the "the run is past startup"
 *  signal the orphan and host-died tests wait on. */
function journalDispatchCount(root: string, runId: string): number {
  const entry = readEntry(root, runId);
  if (!entry) return 0;
  return parseJournal(readJournalText(entryJournal(entry))).records.filter(
    (r) => r.type === "node-started",
  ).length;
}
function journalTerminalState(
  root: string,
  runId: string,
): "succeeded" | "failed" | "crashed" | undefined {
  const entry = readEntry(root, runId);
  if (!entry) return undefined;
  return journalTerminal(readJournalText(entryJournal(entry)));
}
async function waitForTerminal(root: string, runId: string, timeoutMs: number): Promise<string> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const term = journalTerminalState(root, runId);
    if (term) return term;
    await sleep(50);
  }
  throw new Error(`run ${runId} did not reach a terminal state within ${timeoutMs}ms`);
}
async function waitFor(fn: () => boolean, timeoutMs: number, what: string): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (fn()) return;
    await sleep(25);
  }
  throw new Error(`timed out waiting for: ${what}`);
}
function killWorker(pid: number): void {
  try {
    process.kill(pid, "SIGKILL");
  } catch {
    // already gone
  }
}

/** The process files of a run (REQ-5, D-6): the process folder holds the
 *  pid file — the ready flag, carrying the worker's own pid — and the log,
 *  and the deleted `ready`/`worker.log` pair is gone. */
function expectProcessFiles(root: string, runId: string, pid?: number): void {
  const runDir = runDirPath(root, runId);
  const pidBody = JSON.parse(readFileSync(pidFile(root, runId), "utf8")) as {
    pid: number;
    startedAt: number;
    bootId?: string;
  };
  expect(typeof pidBody.startedAt).toBe("number");
  if (pid !== undefined) expect(pidBody.pid).toBe(pid);
  expect(readdirSync(processDir(root, runId)).sort()).toEqual(["log", "pid"]);
  expect(existsSync(join(runDir, "ready"))).toBe(false);
  expect(existsSync(join(runDir, "worker.log"))).toBe(false);
}

// --- fixtures (all use a stub agentRunner / no LLM) ---
const SUCCEED: Record<string, string> = {
  "workflow.ts": `import { type AgentRunner, EXIT, type WorkflowDef } from "@psimona/darkf/src/core/index.ts";
export const agentRunner: AgentRunner = {
  async run(id) {
    if (id === "Plan") return { event: "approved" };
    return { event: "done" };
  },
};
export const workflow: WorkflowDef = {
  initial: "Plan",
  states: {
    Plan: { type: "agent", agent: { model: "test-model" }, prompt: "plan", outputType: { safeParse: () => ({ success: true }) }, on: { approved: "Implement" } },
    Implement: {
      initial: "Write",
      states: {
        Write: { type: "script", file: "write.ts", next: "Test" },
        Test: { type: "script", file: "test.ts", on: { passed: "Review" } },
      },
    },
    Review: { type: "agent", agent: { model: "test-model" }, prompt: "review", outputType: { safeParse: () => ({ success: true }) }, on: { done: EXIT } },
  },
};
`,
  "scripts/write.ts": `import type { NodeResult } from "@psimona/darkf/src/core/index.ts";
export default async function write(): Promise<NodeResult> {
  await new Promise((r) => setTimeout(r, 600));
  return {};
}
`,
  "scripts/test.ts": `import type { NodeResult } from "@psimona/darkf/src/core/index.ts";
export default function test(): NodeResult {
  return { event: "passed" };
}
`,
};
const CRASH: Record<string, string> = {
  "workflow.ts": `import { EXIT, type WorkflowDef } from "@psimona/darkf/src/core/index.ts";
export const workflow: WorkflowDef = {
  initial: "Warmup",
  states: {
    Warmup: { type: "script", file: "warmup.ts", next: "Boom" },
    Boom: { type: "script", file: "does-not-exist.ts", on: { ok: EXIT } },
  },
};
`,
  "scripts/warmup.ts": `import type { NodeResult } from "@psimona/darkf/src/core/index.ts";
export default async function warmup(): Promise<NodeResult> {
  await new Promise((r) => setTimeout(r, 600));
  return {};
}
`,
};
const SLOW: Record<string, string> = {
  "workflow.ts": `import { EXIT, type WorkflowDef } from "@psimona/darkf/src/core/index.ts";
export const workflow: WorkflowDef = {
  initial: "S",
  states: { S: { type: "script", file: "sleep.ts", on: { ok: EXIT } } },
};
`,
  "scripts/sleep.ts": `import type { NodeResult } from "@psimona/darkf/src/core/index.ts";
export default async function sleep(): Promise<NodeResult> {
  await new Promise((r) => setTimeout(r, 4000));
  return { event: "ok", output: "woke" };
}
`,
};
const BROKEN: Record<string, string> = {
  "workflow.ts": `throw new Error("boom at module load");
export const workflow = null as never;
`,
};
const ENV_PROBE: Record<string, string> = {
  "workflow.ts": `import { writeFileSync } from "node:fs";
import { EXIT, type WorkflowDef } from "@psimona/darkf/src/core/index.ts";
writeFileSync(process.env.PROBE_MODULE_OUT!, process.env.DARKF_BACKPLANE_TOKEN ?? "hidden");
export const workflow: WorkflowDef = {
  initial: "Probe",
  states: { Probe: { type: "script", file: "probe.ts", on: { ok: EXIT } } },
};
`,
  "scripts/probe.ts": `import { writeFileSync } from "node:fs";
import type { NodeResult } from "@psimona/darkf/src/core/index.ts";
export default function probe(): NodeResult {
  writeFileSync(process.env.PROBE_SCRIPT_OUT!, process.env.DARKF_BACKPLANE_TOKEN ?? "hidden");
  return { event: "ok" };
}
`,
};

// --- backplane token isolation ---

test("run and start hide the backplane token from workflow modules and scripts", async () => {
  for (const command of ["run", "start"]) {
    const root = makeProjectRoot();
    writeFixture(root, "env-probe", ENV_PROBE);
    const moduleOut = join(root, "module-token.txt");
    const scriptOut = join(root, "script-token.txt");
    const res = await runCli([command, "env-probe"], root, {
      DARKF_BACKPLANE_TOKEN: "env-secret-token",
      PROBE_MODULE_OUT: moduleOut,
      PROBE_SCRIPT_OUT: scriptOut,
      HOME: root,
      XDG_STATE_HOME: join(root, "state"),
    });
    expect(res.code, `${command} should exit 0: ${res.stderr}`).toBe(0);
    if (command === "start") {
      const jsonLine = res.stdout
        .split("\n")
        .map((line) => line.trim())
        .find((line) => line.startsWith("{"));
      expect(jsonLine, `start should print a JSON result: ${res.stdout}`).toBeDefined();
      const parsed = JSON.parse(jsonLine!) as { runId: string; pid: number };
      workerPids.push(parsed.pid);
      await waitFor(() => existsSync(scriptOut), 5000, `script output for ${command}`);
      await waitForTerminal(root, parsed.runId, 5000);
    }
    expect(readFileSync(moduleOut, "utf8")).toBe("hidden");
    expect(readFileSync(scriptOut, "utf8")).toBe("hidden");
  }
});

// --- start ordering ---

test("start fails loudly (nonzero, no fake identity) when the worker crashes on startup", async () => {
  const root = makeProjectRoot();
  writeFixture(root, "broken", BROKEN);

  const res = await runCli(["start", "broken"], root);
  expect(res.code).not.toBe(0);
  expect(res.stdout.trim()).toBe(""); // no {runId,pid} printed for a confirmed-dead worker
  expect(res.stderr).toContain("exited during startup");
  expect(res.stderr).toContain("boom at module load"); // process/log tail, self-documenting

  // registry-lifecycle: no "running" entry is left behind — instead, a
  // self-documenting "failed-start" entry carrying the same failure detail,
  // so RCA never needs a foreground reproduction.
  const entries = listEntries(root);
  expect(entries.length).toBe(1);
  expect(entries[0]?.status).toBe("failed-start");
  expect(entries[0]?.startFailureDetail).toContain("boom at module load");
  expect(entries[0]?.finishedAt).not.toBeNull();
  expect(entries[0]?.bootId).toBeDefined();

  // The log carries the crash as a tagged line, and with the engine never
  // having run, the run directory holds its process folder only.
  const failedRunId = entries[0]!.runId;
  const failedLog = readFileSync(logFile(root, failedRunId), "utf8");
  expect(failedLog).toContain("[stderr]");
  expect(failedLog).toContain("boom at module load");
  expect(readdirSync(runDirPath(root, failedRunId))).toEqual(["process"]);
});

test("status and monitor report failed-start for a worker that crashed before loading the workflow", async () => {
  const root = makeProjectRoot();
  writeFixture(root, "broken", BROKEN);
  await runCli(["start", "broken"], root);
  const [entry] = listEntries(root);
  expect(entry).toBeDefined();
  const runId = entry!.runId;

  const st = await runCli(["status", "--run", runId], root);
  expect(st.code).toBe(6);
  expect(st.stdout).toContain("state: failed-start");
  expect(st.stdout).toContain("failed-start: true");
  expect(st.stdout).toContain("boom at module load");

  const mon = await runCli(["monitor", "--run", runId], root);
  expect(mon.code).toBe(5);
  expect(mon.stdout).toContain("failed-start: true");
});

// --- succeeded (detached run that runs past the grace window) ---

test("status and monitor report succeeded for a detached run", async () => {
  const root = makeProjectRoot();
  writeFixture(root, "succeed", SUCCEED);
  const { runId, pid } = await startRun(root, "succeed");

  // while it is still mid-run (the fixture sleeps 600ms, start returned at
  // ~250ms), a bare `status` auto-resolves the single running run
  const stRunning = await runCli(["status"], root);
  expect(stRunning.code).toBe(3);
  expect(stRunning.stdout).toContain("state: running");

  expect(await waitForTerminal(root, runId, 5000)).toBe("succeeded");
  expectProcessFiles(root, runId, pid); // pid file carries the worker's own pid
  // The engine's tree: record/ and scratch/ next to process/ (REQ-11).
  expect(readdirSync(runDirPath(root, runId)).sort()).toEqual(["process", "record", "scratch"]);

  const st = await runCli(["status", "--run", runId], root);
  expect(st.code).toBe(0);
  expect(st.stdout).toContain("state: succeeded");
  expect(st.stdout).toContain(`run: ${runId}`);
  // The engine that started the run is stamped and printed (2026-12-05).
  expect(readEntry(root, runId)?.engineVersion).toBe(installedVersion);
  expect(st.stdout).toContain(`engine: ${installedVersion}`);

  const rep = await runCli(["report", "--run", runId], root);
  expect(rep.code).toBe(0);
  expect(rep.stdout).toContain(`engine: ${installedVersion}`);

  const mon = await runCli(["monitor", "--run", runId], root);
  expect(mon.code).toBe(0);
  expect(mon.stdout).toContain("succeeded");

  // once the only run has finished, a bare `status` is "nothing to monitor"
  await waitFor(
    () => readEntry(root, runId)?.status === "succeeded",
    3000,
    "registry to cache succeeded",
  );
  const bare = await runCli(["status"], root);
  expect(bare.code).toBe(7);
  expect(bare.stdout).toContain(runId); // mentioned as the most recent finished run
});

// --- succeeded (the actual haiku-readme example, via a real worker run) ---

test("status and monitor report succeeded for a run of the haiku-readme example", async () => {
  const root = makeProjectRoot();
  cpSync(haikuExample, join(root, "haiku-readme"), { recursive: true });
  const runId = randomUUID();
  writeEntry(root, {
    schemaVersion: SCHEMA_VERSION,
    runId,
    pid: process.pid,
    // cwd is the invocation directory (the project root), not the workflow dir
    cwd: root,
    gitRoot: root,
    workflowDir: join(root, "haiku-readme"),
    startedAt: Date.now(),
    status: "running",
    finishedAt: null,
  });

  const worker = await runCli(["__worker", "haiku-readme", runId], root);
  expect(worker.code).toBe(0);
  expect(journalTerminalState(root, runId)).toBe("succeeded");

  const st = await runCli(["status", "--run", runId], root);
  expect(st.code).toBe(0);
  expect(st.stdout).toContain("state: succeeded");

  const mon = await runCli(["monitor", "--run", runId], root);
  expect(mon.code).toBe(0);
  expect(mon.stdout).toContain("succeeded");
});

// --- per-state runners ---

// Two stubs that report which one ran, and a default `kind` unlike the named one.
const TWO_RUNNERS: Record<string, string> = {
  "workflow.ts": `import { type AgentRunner, EXIT, type WorkflowDef } from "@psimona/darkf/src/core/index.ts";
export const agentRunner: AgentRunner = {
  kind: "opencode",
  async run() { return { by: "default" }; },
};
export const agentRunners: Record<string, AgentRunner> = {
  other: {
    kind: "claude-code",
    async run(_id, _def, handoff) { return { first: handoff.output, second: "other" }; },
  },
};
export const workflow: WorkflowDef = {
  initial: "A",
  states: {
    A: { type: "agent", agent: { model: "test-model" }, prompt: "a", outputType: { safeParse: () => ({ success: true }) }, next: "B" },
    B: { type: "agent", runner: "other", agent: { model: "test-model" }, prompt: "b", outputType: { safeParse: () => ({ success: true }) }, next: EXIT },
  },
};
`,
};

test("run passes agentRunners to the engine and records the default runner's kind", async () => {
  const root = makeProjectRoot();
  writeFixture(root, "two-runners", TWO_RUNNERS);

  const res = await runCli(["run", "two-runners"], root);

  expect(res.stdout).toContain("status: succeeded");
  expect(res.stdout).toContain('by: "default"');
  expect(res.stdout).toContain('second: "other"');
  expect(listEntries(root)[0]?.agentRunnerKind).toBe("opencode");

  // The foreground run keeps the same process files (REQ-5, D-6): a pid
  // file written after the module load and a tagged log copy, and the
  // engine's record/ and scratch/ next to them.
  const fgRunId = listEntries(root)[0]!.runId;
  expectProcessFiles(root, fgRunId);
  expect(readdirSync(runDirPath(root, fgRunId)).sort()).toEqual(["process", "record", "scratch"]);
  expect(readFileSync(logFile(root, fgRunId), "utf8")).toContain("[stdout] status: succeeded");
});

test("the detached worker passes agentRunners and records the default runner's kind", async () => {
  const root = makeProjectRoot();
  writeFixture(root, "two-runners", TWO_RUNNERS);
  // The entry exists before the worker starts, so its `kind` merge has a target.
  const runId = randomUUID();
  writeEntry(root, {
    schemaVersion: SCHEMA_VERSION,
    runId,
    pid: process.pid,
    cwd: root,
    gitRoot: root,
    workflowDir: join(root, "two-runners"),
    startedAt: Date.now(),
    status: "running",
    finishedAt: null,
  });

  const worker = await runCli(["__worker", "two-runners", runId], root);

  expect(worker.code).toBe(0);
  expect(journalTerminalState(root, runId)).toBe("succeeded");
  expect(readEntry(root, runId)?.agentRunnerKind).toBe("opencode");
});

test("report shows the runner name and kind of each agent dispatch", async () => {
  const root = makeProjectRoot();
  writeFixture(root, "two-runners", TWO_RUNNERS);
  await runCli(["run", "two-runners"], root);
  const runId = listEntries(root)[0]!.runId;

  const res = await runCli(["report", "--run", runId], root);

  expect(res.code).toBe(0);
  expect(res.stdout).toMatch(/^ {2}A .*-> \(no event\) {2}kind=opencode$/m);
  expect(res.stdout).toMatch(/^ {2}B .*-> \(no event\) {2}runner=other {2}kind=claude-code$/m);
});

test("run crashes on an unknown runner name before any dispatch", async () => {
  const root = makeProjectRoot();
  const workflow = TWO_RUNNERS["workflow.ts"]!.replace('runner: "other"', 'runner: "typo"');
  writeFixture(root, "typo", { "workflow.ts": workflow });

  const res = await runCli(["run", "typo"], root);

  expect(res.stdout).toContain("status: crashed");
  expect(res.stdout).toContain(
    '{"kind":"unknown-runner","state":"B","runner":"typo","known":["other"]}',
  );
  expect(res.stdout).not.toContain("A -> event=");
});

// --- crashed ---

test("status and monitor report crashed (with reason) for a run that crashes mid-run", async () => {
  const root = makeProjectRoot();
  writeFixture(root, "crash", CRASH);
  const { runId } = await startRun(root, "crash");
  expect(await waitForTerminal(root, runId, 5000)).toBe("crashed");

  const st = await runCli(["status", "--run", runId], root);
  expect(st.code).toBe(1);
  expect(st.stdout).toContain("state: crashed");
  expect(st.stdout).toContain("runner-error");

  const mon = await runCli(["monitor", "--run", runId], root);
  expect(mon.code).toBe(1);
  expect(mon.stdout).toContain("crashed");
  expect(mon.stdout).toContain("runner-error");
});

// --- orphan (kill the worker while it is mid-run, journal has no end marker) ---

test("status and monitor report orphaned when the worker is killed mid-run", async () => {
  const root = makeProjectRoot();
  writeFixture(root, "slow", SLOW);
  const { runId, pid } = await startRun(root, "slow");

  // wait until the journal holds the first dispatch's own record (the
  // run has opened its first visit, not only started up)
  await waitFor(
    () => journalDispatchCount(root, runId) >= 1,
    3000,
    "journal to hold the first dispatch's record",
  );
  killWorker(pid);
  await waitFor(() => !isPidAlive(pid), 3000, "worker to be confirmed dead");

  const st = await runCli(["status", "--run", runId], root);
  expect(st.code).toBe(2);
  expect(st.stdout).toContain("state: orphaned");
  expect(st.stdout).toContain("orphaned: true");

  const mon = await runCli(["monitor", "--run", runId], root);
  expect(mon.code).toBe(2);
  expect(mon.stdout).toContain("orphaned");
});

// --- host-died (registry's bootId doesn't match the current host) ---

test("status and monitor report host-died, not orphaned, when the recorded bootId doesn't match", async () => {
  const root = makeProjectRoot();
  writeFixture(root, "slow", SLOW);
  const { runId, pid } = await startRun(root, "slow");

  await waitFor(
    () => journalDispatchCount(root, runId) >= 1,
    3000,
    "journal to hold the first dispatch's record",
  );
  killWorker(pid);
  await waitFor(() => !isPidAlive(pid), 3000, "worker to be confirmed dead");

  // Simulate "this entry was written on a boot that's no longer current" —
  // the real trigger (an actual host reboot) can't be reproduced in a test.
  const entry = readEntry(root, runId)!;
  writeEntry(root, { ...entry, bootId: "not-the-real-boot-id" });

  const st = await runCli(["status", "--run", runId], root);
  expect(st.code).toBe(5);
  expect(st.stdout).toContain("state: host-died");
  expect(st.stdout).toContain("host-died: true");

  const mon = await runCli(["monitor", "--run", runId], root);
  expect(mon.code).toBe(4);
  expect(mon.stdout).toContain("host-died: true");
});

test("status still reports orphaned (not host-died) when bootId is absent (pre-this-change entry)", async () => {
  const root = makeProjectRoot();
  writeFixture(root, "slow", SLOW);
  const { runId, pid } = await startRun(root, "slow");

  await waitFor(
    () => journalDispatchCount(root, runId) >= 1,
    3000,
    "journal to hold the first dispatch's record",
  );
  killWorker(pid);
  await waitFor(() => !isPidAlive(pid), 3000, "worker to be confirmed dead");

  const entry = readEntry(root, runId)!;
  writeEntry(root, { ...entry, bootId: undefined });

  const st = await runCli(["status", "--run", runId], root);
  expect(st.code).toBe(2);
  expect(st.stdout).toContain("state: orphaned");
});

// --- ambiguous (two concurrent detached runs) ---

test("status and monitor are ambiguous with two concurrent detached runs, no --run", async () => {
  const root = makeProjectRoot();
  writeFixture(root, "slow", SLOW);
  const a = await startRun(root, "slow");
  const b = await startRun(root, "slow");
  try {
    const st = await runCli(["status"], root);
    expect(st.code).toBe(5);
    expect(st.stderr).toContain(a.runId);
    expect(st.stderr).toContain(b.runId);

    const mon = await runCli(["monitor"], root);
    expect(mon.code).toBe(5);

    // but --run disambiguates and resolves to a live run
    const stOne = await runCli(["status", "--run", a.runId], root);
    expect(stOne.code).toBe(3); // still running
  } finally {
    killWorker(a.pid);
    killWorker(b.pid);
  }
});

// --- no such run ---

test("status and monitor report no-such-run for an unknown --run", async () => {
  const root = makeProjectRoot();
  const st = await runCli(["status", "--run", "does-not-exist"], root);
  expect(st.code).toBe(4);
  expect(st.stderr).toContain("no such run");

  const mon = await runCli(["monitor", "--run", "does-not-exist"], root);
  expect(mon.code).toBe(4);
});

// --- nothing to monitor ---

test("status and monitor report nothing-to-monitor with zero runs", async () => {
  const root = makeProjectRoot();
  const st = await runCli(["status"], root);
  expect(st.code).toBe(7);
  expect(st.stdout).toContain("nothing to monitor");

  const mon = await runCli(["monitor"], root);
  expect(mon.code).toBe(7);
});

// --- workflow reference resolution: darkf/<name> ---

test("a bare name resolves against <cwd>/darkf/<name>", async () => {
  const root = makeProjectRoot();
  writeFixture(root, "darkf/succeed", SUCCEED);

  const res = await runCli(["render", "succeed"], root);
  expect(res.code).toBe(0);
  expect(res.stdout).toContain("stateDiagram-v2");
});

test("darkf workflows lists workspace entries from darkf/", async () => {
  const root = makeProjectRoot();
  writeFixture(root, "darkf/current-style", SUCCEED);

  const res = await runCli(["workflows"], root);
  expect(res.code).toBe(0);
  expect(res.stdout).toContain("current-style");
});

test("the old <cwd>/.darkf/workflows/<name> location is no longer resolved — removed, not kept as a fallback", async () => {
  const root = makeProjectRoot();
  writeFixture(root, ".darkf/workflows/legacy-style", SUCCEED);

  const res = await runCli(["render", "legacy-style"], root);
  expect(res.code).not.toBe(0);
  expect(res.stderr).toContain("no workflow for 'legacy-style'");

  const list = await runCli(["workflows"], root);
  expect(list.stdout).not.toContain("legacy-style");
});

// --- start-time dirty-workflow-config guard ---

function git(args: string[], cwd: string): void {
  const res = Bun.spawnSync(["git", ...args], {
    cwd,
    env: {
      ...process.env,
      GIT_AUTHOR_NAME: "t",
      GIT_AUTHOR_EMAIL: "t@t",
      GIT_COMMITTER_NAME: "t",
      GIT_COMMITTER_EMAIL: "t@t",
    },
  });
  if (!res.success) {
    throw new Error(`git ${args.join(" ")} failed: ${new TextDecoder().decode(res.stderr)}`);
  }
}

function makeRealGitRoot(): string {
  const root = mkdtempSync(join(tmpdir(), "darkf-cli-git-int-"));
  roots.push(root);
  git(["init", "-q"], root);
  mkdirSync(join(root, "node_modules", "@psimona"), { recursive: true });
  symlinkSync(join(repoRoot, "darkf"), join(root, "node_modules", "@psimona", "darkf"));
  return root;
}

test("start refuses to launch when darkf/ has uncommitted changes, names the files", async () => {
  const root = makeRealGitRoot();
  writeFixture(root, "darkf/succeed", SUCCEED);
  git(["add", "-A"], root);
  git(["commit", "-q", "-m", "init"], root);

  // Dirty an already-committed workflow file.
  writeFileSync(join(root, "darkf/succeed/workflow.ts"), "// edited, uncommitted\n");

  const res = await runCli(["start", "darkf/succeed"], root);
  expect(res.code).toBe(1);
  expect(res.stderr).toContain("uncommitted changes");
  expect(res.stderr).toContain("workflow.ts");
  expect(res.stderr).toContain("--allow-dirty-workflow");
  expect(listEntries(root)).toEqual([]); // refused before ever spawning a worker
});

test("--allow-dirty-workflow overrides the guard", async () => {
  const root = makeRealGitRoot();
  writeFixture(root, "darkf/succeed", SUCCEED);
  git(["add", "-A"], root);
  git(["commit", "-q", "-m", "init"], root);
  writeFileSync(
    join(root, "darkf/succeed/workflow.ts"),
    `${SUCCEED["workflow.ts"]}\n// uncommitted edit\n`,
  );

  const res = await runCli(["start", "darkf/succeed", "--allow-dirty-workflow"], root);
  expect(res.code).toBe(0);
  const parsed = JSON.parse(res.stdout.trim()) as { runId: string; pid: number };
  workerPids.push(parsed.pid);
});

// --- the git source state in workflow-start (REQ-2, design.md "Writing the
// --- workflow-start record (engine)", steps 1–2) ---

/** The git state the first journal line carries: `workflow-start`'s body. */
function journalWorkflowStart(
  root: string,
  runId: string,
): {
  message?: string;
  repositoryRemote?: string;
  source: { commit?: string; dirty: boolean };
  supervisorSessionId?: string;
  supervisorHarness?: string;
} {
  const entry = readEntry(root, runId);
  expect(entry).toBeTruthy();
  const firstLine = readJournalText(entryJournal(entry!)).split("\n")[0]!;
  const parsed = JSON.parse(firstLine) as {
    type: string;
    body: {
      message?: string;
      repositoryRemote?: string;
      source: { commit?: string; dirty: boolean };
      supervisorSessionId?: string;
      supervisorHarness?: string;
    };
  };
  expect(parsed.type).toBe("workflow-start");
  return parsed.body;
}

/** A git read of the fixture root, for the `HEAD` the tests compare against. */
function gitOut(args: string[], cwd: string): string {
  const res = Bun.spawnSync(["git", ...args], { cwd });
  if (!res.success) {
    throw new Error(`git ${args.join(" ")} failed: ${new TextDecoder().decode(res.stderr)}`);
  }
  return new TextDecoder().decode(res.stdout).trim();
}

test("a foreground run records the git source and its own message in workflow-start", async () => {
  const root = makeRealGitRoot();
  // The run folder is runtime data, gitignored like a real project keeps it,
  // so the committed source reads back clean.
  writeFileSync(join(root, ".gitignore"), ".darkf/\n");
  writeFixture(root, "darkf/succeed", SUCCEED);
  git(["add", "-A"], root);
  git(["commit", "-q", "-m", "init"], root);
  git(["remote", "add", "origin", "https://user:token123@github.com/psimona/darkf.git"], root);
  const head = gitOut(["rev-parse", "HEAD"], root);

  const res = await runCli(["run", "darkf/succeed", "hello journal"], root);
  expect(res.stdout).toContain("status: succeeded");

  const body = journalWorkflowStart(root, listEntries(root)[0]!.runId);
  expect(body.source).toEqual({ commit: head, dirty: false });
  // The remote arrives without its credentials (design.md security facts).
  expect(body.repositoryRemote).toBe("https://github.com/psimona/darkf.git");
  expect(body.message).toBe("hello journal");
});

test("the repository remote comes from the run's working repo, not the workflow source repo", async () => {
  const root = makeRealGitRoot();
  writeFixture(root, "darkf/succeed", SUCCEED);
  git(["add", "-A"], root);
  git(["commit", "-q", "-m", "init"], root);
  git(["remote", "add", "origin", "https://github.com/psimona/target-repo.git"], root);

  const workflowRepo = makeRealGitRoot();
  writeFixture(workflowRepo, "succeed", SUCCEED);
  git(["add", "-A"], workflowRepo);
  git(["commit", "-q", "-m", "init"], workflowRepo);
  git(["remote", "add", "origin", "https://github.com/psimona/workflow-repo.git"], workflowRepo);

  const res = await runCli(["run", join(workflowRepo, "succeed")], root);
  expect(res.stdout).toContain("status: succeeded");

  const body = journalWorkflowStart(root, listEntries(root)[0]!.runId);
  expect(body.repositoryRemote).toBe("https://github.com/psimona/target-repo.git");
});

test("an uncommitted workflow edit marks the recorded source dirty", async () => {
  const root = makeRealGitRoot();
  writeFileSync(join(root, ".gitignore"), ".darkf/\n");
  writeFixture(root, "darkf/succeed", SUCCEED);
  git(["add", "-A"], root);
  git(["commit", "-q", "-m", "init"], root);
  const head = gitOut(["rev-parse", "HEAD"], root);
  writeFileSync(
    join(root, "darkf/succeed/workflow.ts"),
    `${SUCCEED["workflow.ts"]}\n// uncommitted edit\n`,
  );

  const res = await runCli(["run", "darkf/succeed"], root);
  expect(res.stdout).toContain("status: succeeded");

  const body = journalWorkflowStart(root, listEntries(root)[0]!.runId);
  expect(body.source).toEqual({ commit: head, dirty: true });
});

test("the detached worker records the git source too", async () => {
  const root = makeRealGitRoot();
  writeFileSync(join(root, ".gitignore"), ".darkf/\n");
  writeFixture(root, "darkf/succeed", SUCCEED);
  git(["add", "-A"], root);
  git(["commit", "-q", "-m", "init"], root);
  const head = gitOut(["rev-parse", "HEAD"], root);
  const runId = randomUUID();
  // The entry exists before the worker starts, as `start` leaves it.
  writeEntry(root, {
    schemaVersion: SCHEMA_VERSION,
    runId,
    pid: process.pid,
    cwd: root,
    gitRoot: root,
    workflowDir: join(root, "darkf", "succeed"),
    startedAt: Date.now(),
    status: "running",
    finishedAt: null,
  });

  const worker = await runCli(["__worker", "darkf/succeed", runId], root);
  expect(worker.code).toBe(0);
  expect(journalTerminalState(root, runId)).toBe("succeeded");

  expect(journalWorkflowStart(root, runId).source).toEqual({ commit: head, dirty: false });
});

// --- supervisor session in workflow-start (supervisor-session idea) ---

/** A temp config home with no config file, so host config never leaks in. */
function emptyConfigHome(): string {
  const dir = mkdtempSync(join(tmpdir(), "darkf-cli-config-"));
  roots.push(dir);
  return dir;
}

function writeSupervisorConfig(configHome: string, recordSupervisorSession: boolean): void {
  mkdirSync(join(configHome, "darkf"), { recursive: true });
  writeFileSync(
    join(configHome, "darkf", "config.json"),
    JSON.stringify({ recordSupervisorSession }),
  );
}

function optInConfigHome(): string {
  const configHome = emptyConfigHome();
  writeSupervisorConfig(configHome, true);
  return configHome;
}

test("run records the supervisor session and harness when opted in, and report prints them", async () => {
  const root = makeProjectRoot();
  writeFixture(root, "succeed", SUCCEED);
  const res = await runCli(["run", "succeed"], root, {
    OPENCODE_SESSION_ID: "ses_open_cli",
    XDG_CONFIG_HOME: optInConfigHome(),
  });
  expect(res.stdout).toContain("status: succeeded");

  const runId = listEntries(root)[0]!.runId;
  const body = journalWorkflowStart(root, runId);
  expect(body.supervisorSessionId).toBe("ses_open_cli");
  expect(body.supervisorHarness).toBe("opencode");

  const rep = await runCli(["report", "--run", runId], root);
  expect(rep.code).toBe(0);
  expect(rep.stdout).toContain("supervisor: opencode ses_open_cli");
});

test("without the opt-in the user config keeps supervisor recording off", async () => {
  const root = makeProjectRoot();
  writeFixture(root, "succeed", SUCCEED);
  const res = await runCli(["run", "succeed"], root, {
    OPENCODE_SESSION_ID: "ses_open_cli",
    XDG_CONFIG_HOME: emptyConfigHome(),
  });
  expect(res.stdout).toContain("status: succeeded");

  const runId = listEntries(root)[0]!.runId;
  const body = journalWorkflowStart(root, runId);
  expect(body.supervisorSessionId).toBeUndefined();
  expect(body.supervisorHarness).toBeUndefined();
  const rep = await runCli(["report", "--run", runId], root);
  expect(rep.stdout).not.toContain("supervisor:");
});

test("the detached worker records the supervisor session too", async () => {
  const root = makeProjectRoot();
  writeFixture(root, "succeed", SUCCEED);
  const res = await runCli(["start", "succeed"], root, {
    CLAUDE_CODE_SESSION_ID: "claude-ses-detached",
    XDG_CONFIG_HOME: optInConfigHome(),
  });
  expect(res.code).toBe(0);
  const parsed = JSON.parse(res.stdout.trim()) as { runId: string; pid: number };
  workerPids.push(parsed.pid);
  expect(await waitForTerminal(root, parsed.runId, 5000)).toBe("succeeded");

  const body = journalWorkflowStart(root, parsed.runId);
  expect(body.supervisorSessionId).toBe("claude-ses-detached");
  expect(body.supervisorHarness).toBe("claude-code");
});

test("an empty env value is ignored and another signal is still recorded", async () => {
  const root = makeProjectRoot();
  writeFixture(root, "succeed", SUCCEED);
  const res = await runCli(["run", "succeed"], root, {
    CLAUDE_CODE_SESSION_ID: "",
    OPENCODE_SESSION_ID: "ses_open_cli",
    XDG_CONFIG_HOME: optInConfigHome(),
  });
  expect(res.stdout).toContain("status: succeeded");

  const runId = listEntries(root)[0]!.runId;
  const body = journalWorkflowStart(root, runId);
  expect(body.supervisorSessionId).toBe("ses_open_cli");
  expect(body.supervisorHarness).toBe("opencode");
});

test("recordSupervisorSession false in the user config omits the fields for every run", async () => {
  const root = makeProjectRoot();
  writeFixture(root, "succeed", SUCCEED);
  const configHome = emptyConfigHome();
  writeSupervisorConfig(configHome, false);
  const res = await runCli(["run", "succeed"], root, {
    OPENCODE_SESSION_ID: "ses_open_cli",
    XDG_CONFIG_HOME: configHome,
  });
  expect(res.stdout).toContain("status: succeeded");

  const runId = listEntries(root)[0]!.runId;
  const body = journalWorkflowStart(root, runId);
  expect(body.supervisorSessionId).toBeUndefined();
  expect(body.supervisorHarness).toBeUndefined();
  const rep = await runCli(["report", "--run", runId], root);
  expect(rep.stdout).not.toContain("supervisor:");
});

// --- linked worktree storage ---

test("a run launched from a linked worktree stores its journal at the main repository root", async () => {
  const main = makeRealGitRoot();
  writeFileSync(join(main, ".gitignore"), ".darkf/\nnode_modules/\n");
  writeFixture(main, "darkf/succeed", SUCCEED);
  git(["add", "-A"], main);
  git(["commit", "-q", "-m", "init"], main);

  const wtParent = mkdtempSync(join(tmpdir(), "darkf-cli-worktree-"));
  roots.push(wtParent);
  const worktree = join(wtParent, "wt");
  git(["worktree", "add", "-q", "-b", "feature/worktree-storage", worktree], main);
  mkdirSync(join(worktree, "node_modules", "@psimona"), { recursive: true });
  symlinkSync(join(repoRoot, "darkf"), join(worktree, "node_modules", "@psimona", "darkf"));

  const res = await runCli(["run", "darkf/succeed"], worktree);
  expect(res.code).toBe(0);
  expect(res.stdout).toContain("status: succeeded");

  const entries = listEntries(main);
  expect(entries).toHaveLength(1);
  const entry = entries[0]!;
  expect(entry.cwd).toBe(worktree);
  // the worktree records its own git root, and the darkf root is derived
  // from it — the main checkout (REQ-2, REQ-3, REQ-5)
  expect(entry.gitRoot).toBe(worktree);
  expect(darkfRootOf(entry.gitRoot)).toBe(main);
  expect(existsSync(entryJournal(entry))).toBe(true);
  expect(existsSync(join(worktree, ".darkf"))).toBe(false);
  expect(res.stdout).toContain(join(main, ".darkf", "run", entry.runId));

  // Reading from the worktree resolves the same run: status and report
  // derive the journal path through the shared module from the entry's
  // gitRoot, so they read what the worktree-launched run wrote (REQ-13).
  const st = await runCli(["status", "--run", entry.runId], worktree);
  expect(st.code).toBe(0);
  expect(st.stdout).toContain(`run: ${entry.runId}`);
  const rep = await runCli(["report", "--run", entry.runId], worktree);
  expect(rep.code).toBe(0);
  expect(rep.stdout).toContain(`run: ${entry.runId}`);
});

// --- detached survival ---

test("the detached worker keeps running (and the journal grows) after the launcher exits", async () => {
  const root = makeProjectRoot();
  writeFixture(root, "slow", SLOW);
  const { runId, pid } = await startRun(root, "slow"); // the `start` process has already exited here

  // the launcher is gone, but the worker is still alive and past its first dispatch
  expect(isPidAlive(pid)).toBe(true);
  await waitFor(() => journalDispatchCount(root, runId) >= 1, 3000, "journal to grow past startup");

  // it completes on its own once the launcher is no longer around
  expect(await waitForTerminal(root, runId, 8000)).toBe("succeeded");
});
