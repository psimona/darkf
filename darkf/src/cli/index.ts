#!/usr/bin/env bun
import { randomUUID } from "node:crypto";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import packageJson from "../../package.json";
import { withoutBackplaneToken, withoutBackplaneTokenInProcess } from "../core/backplane-env.ts";
import {
  type AgentRunner,
  buildRegistry,
  effectiveAgent,
  foldRun,
  type HeartbeatBody,
  isComposite,
  type NodeNudgeBody,
  type NodeResult,
  type OutcomeBody,
  type ParsedJournal,
  type ParsedRecord,
  parseJournal,
  RecordType,
  type ScriptRunner,
  toWorkflowShape,
  validateWorkflow,
  type WorkflowDef,
  type WorkflowStartBody,
  type WorkflowValidationError,
} from "../core/index.ts";
import { journalFile, pidFile } from "../core/run-paths.ts";
import { run, selectRunner } from "../engine/index.ts";
import {
  currentBootId,
  darkfRootOf as darkfRootFor,
  gitRootOf,
  hostDiedSince,
  isPidAlive,
  listEntries,
  type RegistryEntry,
  type RegistryStatus,
  readEntry,
  readJournalText,
  resolveRun,
  SCHEMA_VERSION,
  writeEntry,
} from "../kit/registry.ts";
import { renderShape } from "../kit/render.ts";
import {
  AGENT_STALL_MS,
  agentStallWarning,
  classifyTerminal,
  foldJournal,
  foldReport,
  limitWarning,
  nudgeWarning,
  stallWarning,
  type TerminalState,
} from "../kit/status.ts";
import { normalizeBackplaneAddress } from "./backplane-address.ts";
import { changelogHead } from "./changelog.ts";
import { detectLaunchSupervisor, userConfigFile } from "./config.ts";
import { DAEMON_PACKAGE, registryBaseUrl } from "./daemon-registry.ts";
import { type StartDeps, startDaemon } from "./daemon-start.ts";
import type { StartResult, StatusReply } from "./daemon-types.ts";
import { readRunRepository, readWorkflowSourceState } from "./git-source.ts";
import { resolveHelp } from "./help.ts";
import { readLoginState } from "./login-source.ts";
import { logProcessLine, processLogTail, teeProcessLog, writePidFile } from "./process-files.ts";
import { renderReportingBlock } from "./reporting-block.ts";
import {
  describeFailure,
  failingSkills,
  type ProbeDeps,
  type SkillsDeps,
  skillsCheck,
  skillsProbeGate,
  syncAll,
} from "./setup.ts";
import { daemonSocketFile, queryStatus } from "./status-client.ts";
import { readState, type UpdateDeps, updateGate, upgradeWithSkills } from "./update.ts";

const INDEX_PATH = fileURLToPath(import.meta.url);
// Fixed, not yet measured against a cold `bun` import on real hosts — see
// docs/specs/_built/registry-lifecycle/spec.md's open questions.
const READY_TIMEOUT_MS = 10_000;
const READY_POLL_MS = 100;
const MONITOR_SUB_POLL_MS = 500;
const DEFAULT_MONITOR_WINDOW_S = 30;
const MESSAGE_MAX_LEN = 2048;
const PROCESS_LOG_TAIL_CHARS = 2000;

/**
 * Test seam for the daemon hook (design.md "Test seam"): command hooks accept
 * the spawn function, the environment, the working directory, and the clock,
 * as UpdateDeps does for the update gate. Production code passes no mock
 * switch (D-4, OQ-1).
 */
export interface DaemonHookDeps {
  now?: () => number;
  spawnImpl?: typeof Bun.spawn;
  env?: Record<string, string | undefined>;
  cwd?: string;
}

function daemonHookDeps(overrides: DaemonHookDeps = {}): StartDeps {
  return {
    env: overrides.env ?? process.env,
    cwd: overrides.cwd ?? process.cwd(),
    spawnImpl: overrides.spawnImpl ?? Bun.spawn,
  };
}

interface WorkflowModule {
  workflow: WorkflowDef;
  input?: NodeResult;
  /** Default runner, for agent states that name none. */
  agentRunner?: AgentRunner;
  /** Runners an agent state selects by name through `runner`. */
  agentRunners?: Record<string, AgentRunner>;
  /** Opt-in override for run-aware script dispatch — e.g. a script needing
   *  `.darkf/run/<runId>/...` for its own artifacts (see DispatchInfo's own
   *  docs in darkf-core). Omitted: falls back to darkf-engine's default,
   *  which only ever passes a script's default export the plain `handoff`. */
  scriptRunner?: ScriptRunner;
}

async function loadWorkflow(dir: string): Promise<WorkflowModule> {
  const url = pathToFileURL(resolve(dir, "workflow.ts")).href;
  const mod = await withoutBackplaneTokenInProcess(() => import(url));
  return mod as WorkflowModule;
}

/**
 * Workflow reference resolution. A ref with a path separator (or an existing
 * relative path) is a filesystem path. A bare name is looked up in:
 *   1. `<cwd>/darkf/<name>`           — project workspace
 *   2. `<darkf>/workflows/<name>` — shipped with darkf
 * A candidate counts only if it contains a workflow.ts.
 *
 * `<cwd>/.darkf/workflows/<name>` was the original location and is no
 * longer resolved at all (see docs/specs/_built/registry-lifecycle/spec.md):
 * `.darkf/` is darkf's own runtime/run-storage directory, meant to be
 * gitignored wholesale, which was never possible while committed workflow
 * config lived inside it too.
 */
function selfRoot(): string {
  // src/cli/index.ts → the package root (where examples/ and workflows/ live).
  return resolve(dirname(INDEX_PATH), "..", "..");
}

function workflowCandidates(ref: string): string[] {
  if (ref.includes("/") || ref.includes("\\") || ref === "." || ref === "..") return [resolve(ref)];
  // Back-compat: a bare name that names a dir relative to cwd stays a path
  // (the pre-resolution behavior). Otherwise it is a workflow reference:
  // project workspace first, then workflows shipped with darkf.
  return [
    resolve(ref),
    resolve(process.cwd(), "darkf", ref),
    resolve(selfRoot(), "workflows", ref),
  ];
}

function resolveWorkflowDir(ref: string): string {
  const candidates = workflowCandidates(ref);
  for (const candidate of candidates) {
    if (existsSync(join(candidate, "workflow.ts"))) return candidate;
  }
  const available = listWorkflows()
    .map((w) => `${w.name} (${w.source})`)
    .join(", ");
  console.error(`no workflow for '${ref}' — tried:`);
  for (const candidate of candidates) console.error(`  ${candidate}`);
  console.error(
    `available: ${available || "(none)"} — or pass a path to a dir containing workflow.ts`,
  );
  process.exit(1);
}

export interface WorkflowListing {
  name: string;
  source: "workspace" | "built-in";
}

export function listWorkflows(): WorkflowListing[] {
  const roots: Array<[string, WorkflowListing["source"]]> = [
    [resolve(process.cwd(), "darkf"), "workspace"],
    [resolve(selfRoot(), "workflows"), "built-in"],
  ];
  const out: WorkflowListing[] = [];
  for (const [root, source] of roots) {
    if (!existsSync(root)) continue;
    for (const entry of readdirSync(root)) {
      if (existsSync(join(root, entry, "workflow.ts"))) out.push({ name: entry, source });
    }
  }
  return out;
}

async function reportCmd(args: string[]): Promise<void> {
  const { runId } = parseFlags(args);
  const res = resolveRun(darkfRootFor(), runId);
  // Report works on ANY resolvable run — finished runs (terminal/orphaned)
  // are the primary subject, not an error.
  const entry = "entry" in res && res.entry ? res.entry : undefined;
  const journalPath = "journalPath" in res ? res.journalPath : undefined;
  if (!entry || !journalPath) {
    console.error(`no run for '${runId ?? "(latest)"}' (${res.kind})`);
    process.exit(1);
  }
  const journalText = readJournalText(journalPath);
  if (!journalText) {
    console.error("journal is empty or missing");
    process.exit(1);
  }
  const report = foldReport(journalText);
  const seconds = (ms: number) => `${(ms / 1000).toFixed(1)}s`;
  // Identity comes from the journal's `workflow-start` body (REQ-2, REQ-8);
  // the registry entry only fills what the journal carries no readable
  // value for — the engine version is a registry-only field.
  console.log(`run: ${report.runId ?? entry.runId}`);
  if (report.supervisorSessionId && report.supervisorHarness) {
    console.log(`supervisor: ${report.supervisorHarness} ${report.supervisorSessionId}`);
  }
  console.log(`message: ${report.message ?? entry.message ?? "(none)"}`);
  if (entry.engineVersion) console.log(`engine: ${entry.engineVersion}`);
  console.log(`span: ${seconds(report.spanMs)}, ${report.dispatches.length} dispatches`);
  const visits = Object.entries(report.visits);
  if (visits.length) console.log(`visits: ${JSON.stringify(Object.fromEntries(visits))}`);

  console.log("\ndispatches:");
  for (const d of report.dispatches) {
    const outcome =
      d.phase === "succeeded"
        ? `-> ${d.event ?? "(no event)"}`
        : d.phase === "failed"
          ? `-> FAILED${d.event ? ` ${d.event}` : ""}`
          : `-> CRASHED ${d.reason ? JSON.stringify(d.reason) : ""}`;
    const ran =
      (d.runner ? `  runner=${d.runner}` : "") + (d.runnerKind ? `  kind=${d.runnerKind}` : "");
    console.log(`  ${d.state.padEnd(12)} ${seconds(d.durationMs).padStart(9)}  ${outcome}${ran}`);
  }
  if (report.crashReasons.length) {
    console.log(`crashes: ${report.crashReasons.length}`);
    for (const r of new Set(report.crashReasons)) console.log(`  ${r}`);
  }

  // The summed usage of the run's agent attempts (REQ-16): the fold sums
  // the `agent-usage` records of the journal — there is no usage file.
  const usage = report.usage;
  if (usage.attempts > 0) {
    const costPart = usage.costUsd !== undefined ? ` $${usage.costUsd.toFixed(2)},` : "";
    const cachedPart =
      usage.cachedInputTokens !== undefined ? ` (${usage.cachedInputTokens} cached)` : "";
    const reasoning = usage.reasoningTokens ?? 0;
    const generated = usage.outputTokens + reasoning;
    const reasoningPart = reasoning > 0 ? ` + ${reasoning} reasoning (${generated} generated)` : "";
    const noun = usage.attempts === 1 ? "agent attempt" : "agent attempts";
    console.log(
      `usage (${usage.attempts} ${noun}):${costPart} ${usage.inputTokens} in${cachedPart}, ${usage.outputTokens} out${reasoningPart}`,
    );
  }

  // The flow of the workflow, drawn from the shape the run's own journal
  // carries — no `workflow.ts` in reach (REQ-4, REQ-8, D-10).
  if (report.shape) {
    console.log("\ndiagram:");
    console.log(renderShape(report.shape));
  }
}

function describeValidationError(err: WorkflowValidationError): string {
  switch (err.kind) {
    case "unresolved-target":
      return `${err.from ?? "<top-level initial>"} -> "${err.target}": no such state`;
    case "initial-cycle":
      return `initial cycle: ${err.cycle.join(" -> ")} -> ${err.cycle[0]}`;
    case "dead-end-leaf":
      return `"${err.state}": dead end, no on/next`;
    case "unknown-runner":
      return `"${err.state}": unknown runner "${err.runner}", known: ${err.known.join(", ") || "none"}`;
    case "missing-runner":
      return `"${err.state}": names no runner and the workflow has no default agentRunner`;
    case "missing-model":
      return `"${err.state}": no model, pin agent: { model } on the state or, without a runner, on the workflow`;
    case "missing-output-type":
      return `"${err.state}": agent leaf has no outputType — declare the schema of its handoff output (OutputSchema, see output-validation)`;
  }
}

/**
 * Workflow checks (skill-setup spec: command split). `darkf validate <ref>`
 * inherits doctor's artifact-level checks unchanged: workflow resolution,
 * module load, exports, structure validation. Skill state is deliberately
 * not checked here — a workflow can be sound on a machine whose skills are
 * stale; the two verdicts stay independent.
 */
/** Shared ok/FAIL line printer for `validate` and `doctor`: logs each check
 *  as it runs and remembers whether any of them failed. */
function makeChecker(): {
  check: (label: string, ok: boolean, detail?: string) => void;
  failed: () => boolean;
} {
  let fail = false;
  const check = (label: string, ok: boolean, detail?: string) => {
    console.log(`${ok ? "ok  " : "FAIL"} ${label}${detail ? ` — ${detail}` : ""}`);
    if (!ok) fail = true;
  };
  return { check, failed: () => fail };
}

/** Every runner export that is present but cannot be dispatched to. */
function unrunnableRunners({ agentRunner, agentRunners }: WorkflowModule): string[] {
  const present: Array<[string, unknown]> = Object.entries(agentRunners ?? {}).map(
    ([name, runner]) => [`agentRunners.${name}`, runner],
  );
  if (agentRunner !== undefined) present.unshift(["agentRunner", agentRunner]);
  return present
    .filter(([, runner]) => typeof (runner as Partial<AgentRunner> | null)?.run !== "function")
    .map(([name]) => name);
}

/** Asks each runner about the models its agent states use, one call per runner. */
async function modelWarnings(
  mod: WorkflowModule,
  registry: ReturnType<typeof buildRegistry>,
  cwd: string,
): Promise<string[]> {
  // runner -> model -> the states that use it
  const used = new Map<AgentRunner, Map<string, string[]>>();
  for (const [state, { def }] of registry) {
    if (isComposite(def) || def.type !== "agent") continue;
    const runner = selectRunner(mod, def);
    const { model } = effectiveAgent(def, mod.workflow.agent);
    if (typeof runner?.checkModels !== "function" || typeof model !== "string" || !model) continue;
    const models = used.get(runner) ?? new Map<string, string[]>();
    models.set(model, [...(models.get(model) ?? []), state]);
    used.set(runner, models);
  }

  const warnings: string[] = [];
  for (const [runner, models] of used) {
    try {
      for (const { model, message } of await runner.checkModels!([...models.keys()], cwd)) {
        for (const state of models.get(model) ?? []) warnings.push(`"${state}": ${message}`);
      }
    } catch (err) {
      const states = [...models.values()].flat().map((state) => `"${state}"`);
      const detail = err instanceof Error ? err.message : String(err);
      warnings.push(`${states.join(", ")}: could not check the model: ${detail}`);
    }
  }
  return warnings;
}

async function validateCmd(args: string[]): Promise<number> {
  const ref = args[0];
  const { check, failed } = makeChecker();

  // 1. workflow resolution
  if (ref === undefined) {
    check("workflow ref", false, "usage: darkf validate <ref-or-path>");
    return Promise.resolve(1);
  }
  const candidates = workflowCandidates(ref);
  let resolved: string | null = null;
  for (const candidate of candidates) {
    if (existsSync(join(candidate, "workflow.ts"))) {
      resolved = candidate;
      break;
    }
  }
  check("workflow resolves", resolved !== null, resolved ?? candidates.join(", "));

  // 2. module loads + exports
  if (resolved) {
    try {
      const mod = await loadWorkflow(resolved);
      check("workflow.ts loads", true);
      check(
        "exports `workflow`",
        typeof mod.workflow?.states === "object" && typeof mod.workflow?.initial === "string",
      );
      const unrunnable = unrunnableRunners(mod);
      if (unrunnable.length === 0) {
        check("agent runners", true);
      } else {
        for (const name of unrunnable) {
          check("agent runners", false, `${name} has no run function`);
        }
      }
      if (typeof mod.workflow?.states === "object" && typeof mod.workflow?.initial === "string") {
        try {
          const registry = buildRegistry(mod.workflow);
          const errors = validateWorkflow(registry, mod.workflow, {
            names: Object.keys(mod.agentRunners ?? {}),
            hasDefault: mod.agentRunner !== undefined,
          });
          if (errors.length === 0) {
            check("workflow structure", true);
          } else {
            for (const err of errors) {
              check("workflow structure", false, describeValidationError(err));
            }
          }
          // Advisory only: a warning never changes the exit code.
          for (const warning of await modelWarnings(mod, registry, process.cwd())) {
            console.log(`warn agent models — ${warning}`);
          }
        } catch (err) {
          check("workflow structure", false, err instanceof Error ? err.message : String(err));
        }
      } else {
        check("workflow structure", false, "skipped — invalid or missing `workflow` export");
      }
    } catch (err) {
      check("workflow.ts loads", false, err instanceof Error ? err.message : String(err));
      check("exports `workflow`", false, "skipped — module failed to load");
      check("agent runners", false, "skipped — module failed to load");
      check("workflow structure", false, "skipped — module failed to load");
    }
  } else {
    check("workflow.ts loads", false, "skipped — no resolved workflow");
    check("exports `workflow`", false, "skipped — no resolved workflow");
    check("agent runners", false, "skipped — no resolved workflow");
  }

  return Promise.resolve(failed() ? 1 : 0);
}

/**
 * Environment checks (skill-setup spec: command split). `darkf doctor` takes
 * no ref and is strictly machine-level: agent binaries, cwd sanity, and the
 * skills section. Read-only — fixing skill drift is always `darkf setup`.
 */
function doctorCmd(args: string[]): number {
  if (args[0] !== undefined) {
    // The command is young; no silent compatibility shim.
    console.log("usage: darkf doctor takes no ref — darkf validate <ref> for workflow checks");
    return 1;
  }
  const { check, failed } = makeChecker();

  // 1. agent binaries
  for (const bin of ["claude", "opencode"]) {
    check(`agent binary '${bin}'`, Bun.which(bin) !== null);
  }

  // 2. cwd sanity — the run-1 mistake: targeting a repo while sitting in the darkf checkout
  const cwd = process.cwd();
  const insideSelf = cwd.startsWith(selfRoot());
  check(
    "cwd is not inside the darkf checkout",
    !insideSelf,
    insideSelf ? `${cwd} is inside ${selfRoot()} — agents run in this cwd` : cwd,
  );
  const gitRoot = gitRootOf();
  check("cwd is inside a git repo", existsSync(join(gitRoot, ".git")), gitRoot);

  // 3. skills — every known harness always named; `harness not present` is
  // informational and always passes (the binaries check above is the failure
  // signal for an absent binary).
  for (const h of skillsCheck(skillsDeps())) {
    const label = `skills (${h.host})`;
    if (!h.present) {
      check(label, true, "harness not present");
      continue;
    }
    const failing = failingSkills(h);
    if (failing.length === 0) {
      const total = Object.keys(h.states).length;
      check(label, true, `${total}/${total} installed`);
    } else {
      check(
        label,
        false,
        `${failing.map(([skill, state]) => describeFailure(skill, state)).join("; ")} — run: darkf setup`,
      );
    }
  }

  // 4. version skew (self-update 2026-12-05): this CLI vs the @psimona/darkf
  // this repo resolves, vs the newest release the update gate has recorded.
  // The workflow code imports the project copy while the engine executing it
  // is this CLI — a minor-version drift between them means validate and the
  // run can disagree about structure rules. Offline: the published-newest
  // side reads the recorded `latestSeen`, never the network.
  const { installed, latestSeen } = updateVersions();
  const published =
    latestSeen !== undefined && Bun.semver.order(installed, latestSeen) < 0
      ? `, published ${latestSeen} available — run: darkf upgrade`
      : "";
  const depVersion = readProjectDarkfVersion(gitRootOf());
  if (depVersion === undefined) {
    check(
      "darkf version skew",
      true,
      `engine ${installed}${published ? `${published}, no @psimona/darkf dependency here` : " current, no @psimona/darkf dependency here"}`,
    );
  } else {
    const skew = skewBetween(installed, depVersion);
    const detail = `engine ${installed}, dependency ${depVersion}${published}`;
    check(
      "darkf version skew",
      skew === undefined,
      skew === undefined ? detail : `${detail} — ${skew}`,
    );
  }

  return failed() ? 1 : 0;
}

/** The version of the @psimona/darkf this repo resolves, or undefined when
 *  there is none (or its package.json is unreadable). */
function readProjectDarkfVersion(root: string): string | undefined {
  try {
    const pkg = JSON.parse(
      readFileSync(join(root, "node_modules", "@psimona", "darkf", "package.json"), "utf8"),
    ) as { version?: unknown };
    return typeof pkg.version === "string" ? pkg.version : undefined;
  } catch {
    return undefined;
  }
}

/** The engine's own version and the newest recorded published release. */
function updateVersions(): { installed: string; latestSeen?: string } {
  return {
    installed: packageJson.version,
    latestSeen: readState(updateStateFile()).latestSeen,
  };
}

/** Why the engine and the dependency versions disagree, or undefined when
 *  they agree on major.minor (patch drift is normal under a caret range). */
function skewBetween(engine: string, dep: string): string | undefined {
  const mm = (v: string) => v.split(".").slice(0, 2).join(".");
  return mm(engine) === mm(dep) ? undefined : "engine and dependency minor versions drift";
}

function workflowsCmd(): void {
  const workflows = listWorkflows();
  if (workflows.length === 0) {
    console.log(
      "no workflows found — add <repo>/darkf/<name>/workflow.ts or darkf/workflows/<name>/workflow.ts",
    );
    return;
  }
  for (const w of workflows) console.log(`${w.name.padEnd(24)} ${w.source}`);
}

/** The newest section of the installed package's changelog — the answer the
 *  upgrade notice points at. Read-only; a missing file prints one line, it
 *  never fails the command. */
function changelogCmd(): void {
  let text: string;
  try {
    text = readFileSync(installedChangelogPath(), "utf8");
  } catch {
    console.log(`no changelog found at ${installedChangelogPath()}`);
    return;
  }
  console.log(changelogHead(text));
}

async function renderCmd(dir: string): Promise<void> {
  const { workflow } = await loadWorkflow(dir);
  console.log(renderShape(toWorkflowShape(workflow)));
}

// The one arg parser `run` and `start` share so the two can't drift: a `<dir>`
// and an optional `[message]`. A given `message` overrides the workflow
// module's own `input` export; omitted, the module's `input` (or `{}`) is used.
function parseRunArgs(args: string[]): {
  dir: string;
  message?: string;
  allowDirtyWorkflow: boolean;
} {
  const allowDirtyWorkflow = args.includes("--allow-dirty-workflow");
  const positional = args.filter((a) => a !== "--allow-dirty-workflow");
  return { dir: positional[0] ?? ".", message: positional[1], allowDirtyWorkflow };
}

// Start-time config guard (registry-lifecycle, lesson-2 companion): a
// workflow config edit left uncommitted *will* be swept into a run commit or
// reset away by the run itself — a consumer repo lost config edits both ways.
// Scoped to the bare `darkf/` directory — the user/consumer-repo convention
// for versioned workflow config — never `.darkf` (dot-prefixed), which is
// darkf's own runtime/run-storage directory (registry, journals, the runs'
// process files) and is expected to be gitignored entirely, not checked for
// "config drift."
// Fails OPEN (returns null) on anything that isn't a clean, unambiguous
// "yes, these files are dirty": not a git repo, git not installed, or no
// `darkf/` directory at all — never blocks a run over something this check
// can't actually verify.
function dirtyWorkflowConfigFiles(cwd: string): string[] | null {
  if (!existsSync(join(cwd, "darkf"))) return null;
  let out: { exitCode: number; stdout: Buffer };
  try {
    out = Bun.spawnSync(["git", "status", "--porcelain", "--", "darkf"], {
      cwd,
    });
  } catch {
    return null;
  }
  if (out.exitCode !== 0) return null;
  const text = new TextDecoder().decode(out.stdout).trim();
  return text.length > 0 ? text.split("\n") : null;
}

function inputFor(
  message: string | undefined,
  moduleInput: NodeResult | undefined,
): NodeResult | undefined {
  return message !== undefined ? { output: { message } } : moduleInput;
}

export async function runCmd(
  dir: string,
  message?: string,
  deps: DaemonHookDeps = {},
): Promise<void> {
  const cwd = deps.cwd ?? process.cwd();
  const darkfRoot = darkfRootFor(cwd);
  const runId = randomUUID();

  // The process log tees from before the workflow module loads, so even a
  // crash at load time is on record (D-6); the pid file waits for the load
  // (D-6) and doubles as the run's own process record (REQ-5).
  teeProcessLog(darkfRoot, runId);
  let loaded: WorkflowModule;
  try {
    loaded = await loadWorkflow(dir);
  } catch (err) {
    // Bun prints the uncaught error straight to the fd, past the tee —
    // hand it a tagged line so the log self-documents the failure.
    logProcessLine(darkfRoot, runId, "stderr", String(err));
    throw err;
  }
  const { workflow, input, agentRunner, agentRunners, scriptRunner } = loaded;
  writePidFile(darkfRoot, runId);

  // Pre-generated (rather than left to `run()`'s own default) and written to
  // the registry *before* dispatch starts, mirroring `startCmd`'s own
  // sequencing — this is the blocking-run path's equivalent of a detached
  // run's worker entry, so a live run started via `darkf run` is just as
  // discoverable (e.g. by a visualizer) as one started via `darkf start`,
  // not only visible after the fact via the final `journal:` line below.
  writeEntry(darkfRoot, {
    schemaVersion: SCHEMA_VERSION,
    runId,
    pid: process.pid,
    cwd,
    gitRoot: gitRootOf(cwd),
    workflowDir: dir,
    startedAt: Date.now(),
    message: message !== undefined ? truncateMessage(message) : undefined,
    status: "running",
    finishedAt: null,
    agentRunnerKind: agentRunner?.kind,
    engineVersion: packageJson.version,
  });

  // Daemon start hook (REQ-1, REQ-2): the registry entry exists, so the
  // daemon can report this run. A start failure never changes the run.
  startDaemon(daemonHookDeps(deps));

  // The git state of the workflow source (REQ-2): the commit and whether the
  // source differs from it. The repository remote comes from the root git
  // repository of the invocation cwd — the repo the run works in. The run
  // folder alone then tells which source a run came from (D-15).
  const sourceState = readWorkflowSourceState(dir);
  const repository = readRunRepository(cwd);
  const supervisor = detectLaunchSupervisor();

  const result = await withoutBackplaneTokenInProcess(() =>
    run({
      workflow,
      input: inputFor(message, input),
      // The run's own message: the workflow-start body carries it (REQ-2).
      message,
      agentRunner,
      agentRunners,
      scriptRunner,
      // The script folder derives as `<workflowDir>/scripts` (path-model
      // REQ-9); the engine derives it from the workflow dir.
      workflowDir: dir,
      // Run artifacts live under the invocation cwd (RunOptions' documented
      // default), NOT the workflow dir — repo-targeting workflows are invoked
      // from their target repo, and agent runners use cwd as their cwd.
      cwd,
      darkfRoot,
      runId,
      repositoryRemote: repository?.remote,
      source: { commit: sourceState.commit, dirty: sourceState.dirty },
      ...(supervisor !== undefined ? { supervisor } : {}),
    }),
  );

  const finalStatus: RegistryStatus =
    result.node.phase === "succeeded"
      ? "succeeded"
      : result.node.phase === "failed"
        ? "failed"
        : "crashed";
  try {
    const entry = readEntry(darkfRoot, runId);
    if (entry) writeEntry(darkfRoot, { ...entry, status: finalStatus, finishedAt: Date.now() });
  } catch {
    // best-effort, same as workerCmd — the journal already records the outcome
  }

  for (const step of result.trace) {
    const scope = step.scopePath.length ? `${step.scopePath.join(">")} > ` : "";
    console.log(`${scope}${step.state} -> event=${step.result.event ?? "(none)"}`);
  }

  console.log(`\nstatus: ${result.node.phase}`);
  if (result.node.phase === "crashed") {
    console.log(`reason: ${JSON.stringify(result.node.reason)} (attempt ${result.node.attempt})`);
  }
  if (result.node.phase === "succeeded" || result.node.phase === "failed") {
    console.log("output:", result.node.result.output);
  }
  console.log(`journal: ${journalFile(darkfRoot, result.runId)}`);
}

function sleep(ms: number): Promise<void> {
  return new Promise((r) => setTimeout(r, ms));
}

function truncateMessage(message: string): string {
  return message.length > MESSAGE_MAX_LEN ? message.slice(0, MESSAGE_MAX_LEN) : message;
}

export async function startCmd(
  dir: string,
  message?: string,
  allowDirtyWorkflow = false,
  deps: DaemonHookDeps = {},
): Promise<number> {
  const cwd = deps.cwd ?? process.cwd();
  const darkfRoot = darkfRootFor(cwd);

  if (!allowDirtyWorkflow) {
    const dirty = dirtyWorkflowConfigFiles(cwd);
    if (dirty) {
      console.error(
        `darkf start: darkf/ has uncommitted changes — a run can sweep them into a ` +
          `commit or reset them away:\n${dirty.map((f) => `  ${f}`).join("\n")}\n` +
          `Commit or stash first, or pass --allow-dirty-workflow to proceed anyway.`,
      );
      return 1;
    }
  }

  const runId = randomUUID();
  const startedAt = Date.now();
  const bootId = currentBootId();

  const workerArgs = [INDEX_PATH, "__worker", dir, runId];
  if (message !== undefined) workerArgs.push(message);
  // The worker tees its own stdout and stderr into process/log (D-6), so
  // the launcher passes no fds — the child's streams stay discarded.
  const child = Bun.spawn([process.execPath, ...workerArgs], {
    detached: true,
    stdio: ["ignore", "ignore", "ignore"],
    env: withoutBackplaneToken(),
  });
  child.unref();
  const pid = child.pid;

  // Wait for positive evidence the workflow module actually loaded (the
  // `process/pid` file `workerCmd` writes in one atomic step once the load
  // has finished, D-6), not just "the pid still exists at some arbitrary
  // moment" — a live pid at +250ms proved nothing about whether the module
  // import had even finished, let alone succeeded.
  const deadline = Date.now() + READY_TIMEOUT_MS;
  let ready = false;
  for (;;) {
    if (existsSync(pidFile(darkfRoot, runId))) {
      ready = true;
      break;
    }
    if (!isPidAlive(pid)) break; // died before ever signaling ready
    if (Date.now() >= deadline) break; // timed out — still alive, see below
    await sleep(READY_POLL_MS);
  }

  if (!ready && !isPidAlive(pid)) {
    // Confirmed dead before ever loading the workflow module — the one
    // case `failed-start` exists for. No fake "running" identity printed.
    const tail = processLogTail(darkfRoot, runId, PROCESS_LOG_TAIL_CHARS);
    console.error(
      `darkf start: worker (pid ${pid}) exited during startup, before loading the workflow:\n${tail}`,
    );
    writeEntry(darkfRoot, {
      schemaVersion: SCHEMA_VERSION,
      runId,
      pid,
      cwd,
      gitRoot: gitRootOf(cwd),
      workflowDir: dir,
      startedAt,
      message: message !== undefined ? truncateMessage(message) : undefined,
      status: "failed-start",
      finishedAt: Date.now(),
      startFailureDetail: tail,
      bootId,
      engineVersion: packageJson.version,
    });
    startDaemon(daemonHookDeps(deps));
    return 1;
  }

  if (!ready) {
    // Timed out but still alive: a slow module import, not a failure. Proceed
    // optimistically — the alternative (killing a live, legitimately-working
    // process) is worse than occasionally missing a slow-but-real success
    // within this window. See spec's open question on the timeout value.
    console.error(
      `darkf start: worker (pid ${pid}) had not signaled ready after ${READY_TIMEOUT_MS}ms but is still alive; proceeding`,
    );
  }

  // `agentRunnerKind` isn't known here — this process never loads the
  // workflow module, only spawns the worker that does — so `workerCmd`
  // merges it in once it has (see there).
  writeEntry(darkfRoot, {
    schemaVersion: SCHEMA_VERSION,
    runId,
    pid,
    cwd,
    gitRoot: gitRootOf(cwd),
    workflowDir: dir,
    startedAt,
    message: message !== undefined ? truncateMessage(message) : undefined,
    status: "running",
    finishedAt: null,
    bootId,
    engineVersion: packageJson.version,
  });

  // Daemon start hook (REQ-1, REQ-2): the registry entry exists, so the
  // daemon can report this run. A start failure never changes the output or
  // exit code of `start`.
  startDaemon(daemonHookDeps(deps));

  console.log(JSON.stringify({ runId, pid }));
  return 0;
}

function missingLoginResult(command: "login" | "logout"): number {
  if (command === "login") {
    console.log("login: none");
    return 1;
  }
  console.log("logout: no login stored");
  console.log("daemon: not running");
  console.log("run data: kept");
  return 0;
}

async function forwardDaemonCommand(
  command: "login" | "logout",
  args: string[],
  deps: DaemonHookDeps,
): Promise<number> {
  const resolved = daemonHookDeps(deps);
  const env = resolved.env ?? process.env;
  let address: string | undefined;
  let forwardArgs = args;

  if (command === "login") {
    const first = args[0];
    if (first !== undefined && !first.startsWith("-")) {
      address = normalizeBackplaneAddress(first);
      if (address === undefined) {
        console.error(
          `darkf login: invalid backplane address '${first}' — use an https URL (http is allowed only for localhost)`,
        );
        return 2;
      }
      forwardArgs = [address, ...args.slice(1)];
    }
  }
  if (address === undefined) {
    const login = readLoginState(env);
    if (login.kind === "active") address = login.address;
  }

  const registryBase = registryBaseUrl(address);
  if (registryBase === undefined) return missingLoginResult(command);
  try {
    const child = resolved.spawnImpl(
      ["bun", "x", "--registry", registryBase, `${DAEMON_PACKAGE}@latest`, command, ...forwardArgs],
      { stdio: ["inherit", "inherit", "inherit"] },
    );
    return await child.exited;
  } catch (err) {
    console.error(`darkf ${command}: ${err instanceof Error ? err.message : String(err)}`);
    return 1;
  }
}

// `darkf login` and `darkf logout` forward to the daemon binary (REQ-1). A
// non-zero daemon result keeps the daemon's error and exit code. Only a
// successful login calls the start helper, because the stored login now
// exists (design.md "Start rule").
export async function loginCmd(args: string[] = [], deps: DaemonHookDeps = {}): Promise<number> {
  const code = await forwardDaemonCommand("login", args, deps);
  if (code !== 0) return code;
  startDaemon(daemonHookDeps(deps));
  return 0;
}

export async function logoutCmd(args: string[] = [], deps: DaemonHookDeps = {}): Promise<number> {
  return await forwardDaemonCommand("logout", args, deps);
}

// The detached worker: the process that actually calls run(), then best-effort
// updates the registry. Its own exit code is not the point — the journal is the
// one durable record — so a registry-update failure is swallowed, not fatal.
async function workerCmd(dir: string, runId: string, message?: string): Promise<void> {
  const cwd = process.cwd();
  const darkfRoot = darkfRootFor(cwd);

  // The process log tees from the worker's first output, so a crash before
  // or during the module load is on record for `startCmd`'s failed-start
  // report (D-6).
  teeProcessLog(darkfRoot, runId);
  let loaded: WorkflowModule;
  try {
    loaded = await loadWorkflow(dir);
  } catch (err) {
    // Bun prints the uncaught error straight to the fd, past the tee —
    // hand it a tagged line so the log self-documents the failure.
    logProcessLine(darkfRoot, runId, "stderr", String(err));
    throw err;
  }
  const { workflow, input, agentRunner, agentRunners, scriptRunner } = loaded;

  // The ready flag: written in one atomic step only once the workflow
  // module has actually loaded (D-6) — if `loadWorkflow` above throws, this
  // line never runs, and `startCmd` reports `failed-start` instead of a
  // fake `running`.
  writePidFile(darkfRoot, runId);

  // `startCmd` wrote the entry before this worker loaded the workflow module,
  // so it couldn't know the runner's `kind` yet — merge it in now, best-effort
  // like every other registry update here (the journal stays authoritative).
  if (agentRunner?.kind !== undefined) {
    try {
      const entry = readEntry(darkfRoot, runId);
      if (entry) writeEntry(darkfRoot, { ...entry, agentRunnerKind: agentRunner.kind });
    } catch {
      // best-effort, same as the final status update below
    }
  }

  // The git state of the workflow source and the remote of the root
  // repository of the invocation cwd, read the same way the blocking-run path
  // reads them, and handed to `run()` for the `workflow-start` body (D-15).
  const sourceState = readWorkflowSourceState(dir);
  const repository = readRunRepository(cwd);
  const supervisor = detectLaunchSupervisor();

  const result = await withoutBackplaneTokenInProcess(() =>
    run({
      workflow,
      input: inputFor(message, input),
      // The run's own message: the workflow-start body carries it (REQ-2).
      message,
      agentRunner,
      agentRunners,
      scriptRunner,
      workflowDir: dir,
      cwd,
      darkfRoot,
      runId,
      repositoryRemote: repository?.remote,
      source: { commit: sourceState.commit, dirty: sourceState.dirty },
      ...(supervisor !== undefined ? { supervisor } : {}),
    }),
  );

  const status: RegistryStatus =
    result.node.phase === "succeeded"
      ? "succeeded"
      : result.node.phase === "failed"
        ? "failed"
        : "crashed";
  try {
    const entry = readEntry(darkfRoot, runId);
    if (entry) writeEntry(darkfRoot, { ...entry, status, finishedAt: Date.now() });
  } catch {
    // best-effort: the journal already records the outcome; never fatal here
  }
}

function parseFlags(args: string[]): { runId?: string; window?: number; once?: boolean } {
  let runId: string | undefined;
  let window: number | undefined;
  let once = false;
  for (let i = 0; i < args.length; i++) {
    const arg = args[i]!;
    if (arg === "--run") runId = args[++i];
    else if (arg === "--window") window = Number(args[++i]);
    else if (arg === "--once") once = true;
  }
  return { runId, window, once };
}

function statusExit(state: TerminalState): number {
  switch (state) {
    case "succeeded":
      return 0;
    case "crashed":
      return 1;
    case "orphaned":
      return 2;
    case "running":
      return 3;
    case "failed":
      return 4;
    case "host-died":
      return 5;
    case "failed-start":
      return 6;
  }
}

function formatMs(ms: number): string {
  if (ms < 1000) return `${ms}ms`;
  const s = ms / 1000;
  if (s < 60) return `${s.toFixed(1)}s`;
  const m = Math.floor(s / 60);
  return `${m}m ${Math.round(s % 60)}s`;
}

function printDigest(entry: RegistryEntry, state: TerminalState, journalText: string): void {
  const digest = foldJournal(journalText);
  console.log(`run: ${entry.runId}`);
  console.log(`root: ${entry.cwd}`);
  if (entry.message) console.log(`message: ${entry.message}`);
  if (entry.engineVersion) console.log(`engine: ${entry.engineVersion}`);
  console.log(`state: ${state}`);
  if (digest.current) {
    console.log(`current node: ${digest.current.state} (${digest.current.phase})`);
  }
  if (digest.crash) {
    console.log(
      `crash: attempt=${digest.crash.attempt} reason=${JSON.stringify(digest.crash.reason)}`,
    );
  }
  if (Object.keys(digest.visits).length > 0) {
    console.log(`visits: ${JSON.stringify(digest.visits)}`);
    const [node, count] = Object.entries(digest.visits).sort((a, b) => b[1] - a[1])[0] ?? [];
    if (count !== undefined && count >= 4) {
      console.log(
        `warn: ${node} visited ${count}x — possible review/thrash cycling (check the journal, or wrap the loop in a composite with maxCycles)`,
      );
    }
  }
  if (digest.current?.phase === "running" && digest.current.startedAt !== undefined) {
    // Live elapsed, computed at print time — journal-frozen runtime goes stale
    // during long nodes (spec: docs/specs/_built/live-runtime).
    console.log(
      `elapsed: ${formatMs(Date.now() - digest.current.startedAt)} (node ${digest.current.state})`,
    );
    const stall = stallWarning(digest);
    if (stall) console.log(`warn: ${stall}`);
    const agentStall = agentStallWarning(digest);
    if (agentStall) console.log(`warn: ${agentStall}`);
    const nudge = nudgeWarning(digest);
    if (nudge) console.log(`warn: ${nudge}`);
    const limit = limitWarning(digest);
    if (limit) console.log(`warn: ${limit}`);
  }
  if (digest.runtimeMs !== null) console.log(`runtime: ${formatMs(digest.runtimeMs)}`);
  if (state === "orphaned") console.log("orphaned: true");
  if (state === "host-died") {
    const lastAt = parseJournal(journalText).records.at(-1)?.tick.at;
    const since =
      lastAt !== undefined ? ` (last journal event ${new Date(lastAt).toISOString()})` : "";
    console.log(`host-died: true${since}`);
  }
  if (state === "failed-start") {
    console.log("failed-start: true");
    if (entry.startFailureDetail) console.log(`worker log tail:\n${entry.startFailureDetail}`);
  }
}

/**
 * Local status output (docs/specs/_built/detached-run-monitor): print the
 * existing digest and return its exit code. The reporting block is added after
 * this output and never changes the exit code (REQ-4, D-8, D-12).
 */
function printLocalStatus(args: string[], cwd?: string): number {
  const { runId } = parseFlags(args);
  const res = resolveRun(darkfRootFor(cwd), runId);

  switch (res.kind) {
    case "none":
      console.log(
        res.recentFinished
          ? `nothing to monitor (most recent finished run: ${res.recentFinished.runId})`
          : "nothing to monitor",
      );
      return 7;
    case "noSuchRun":
      console.error(`no such run: ${runId}`);
      return 4;
    case "ambiguous": {
      console.error(`ambiguous: multiple runs are cached "running"; use --run <runId>`);
      for (const e of res.entries) console.error(`  ${e.runId}  ${e.cwd}`);
      return 5;
    }
    default: {
      const journalText = readJournalText(res.journalPath);
      const state = classifyTerminal(journalText, isPidAlive(res.entry.pid), {
        cachedStatus: res.entry.status,
        hostDied: hostDiedSince(res.entry),
      });
      printDigest(res.entry, state, journalText);
      return statusExit(state);
    }
  }
}

/**
 * The reporting block hook (daemon-hook design.md "Status rule"): keep the
 * local output and exit code, then print the login, daemon, and run reporting
 * lines. With no login, send no query. With a login, start the daemon and
 * send one status query with a 2 second limit unless the spawn failed
 * (REQ-1, REQ-3, REQ-4, NFR-1).
 */
export async function statusCmd(args: string[] = [], deps: DaemonHookDeps = {}): Promise<number> {
  const code = printLocalStatus(args, deps.cwd);

  const env = deps.env ?? process.env;
  const now = deps.now ?? (() => Date.now());
  const login = readLoginState(env);

  let start: StartResult;
  let reply: StatusReply;
  if (login.kind === "none") {
    start = { kind: "skipped", reason: "no login" };
    reply = { kind: "none", reason: "no login" };
  } else {
    start = startDaemon(daemonHookDeps(deps));
    if (start.kind === "failed") {
      reply = { kind: "none", reason: "spawn failed" };
    } else {
      const runIds = listEntries(darkfRootFor(deps.cwd)).map((entry) => entry.runId);
      reply = await queryStatus({
        socketPath: daemonSocketFile(env),
        runIds,
        now,
      });
    }
  }

  console.log(renderReportingBlock({ login, start, reply }));
  return code;
}

/**
 * One journal record, printed as the monitor's live line. Lifecycle records
 * print their transition; a `heartbeat` or `wait-marker` is a liveness pulse
 * on an open dispatch, not a transition — one compact line, or it drowns the
 * monitor every 30s. The rest (workflow-start, run-end, log, handoff,
 * agent-usage, artifacts, record-rejected, raw envelopes) print through the
 * digest lines and the terminal verdict below, never as their own line.
 */
function printRecord(record: ParsedRecord, prevAt: number | null, visitStartedAt?: number): void {
  const state = record.tick.path.at(-1);
  if (state === undefined) return; // run-level records carry no node to name
  const dwell = prevAt !== null ? ` (dwell ${record.tick.at - prevAt}ms)` : "";
  switch (record.type) {
    case RecordType.NodeStarted:
      console.log(`${state} running attempt=${record.tick.attempt}${dwell}`);
      return;
    case RecordType.NodeSucceeded: {
      const event = (record.body as OutcomeBody | undefined)?.event;
      console.log(`${state} succeeded${event !== undefined ? ` event=${event}` : ""}${dwell}`);
      return;
    }
    case RecordType.NodeFailed:
      console.log(`${state} failed${dwell}`);
      return;
    case RecordType.NodeCrashed:
      console.log(`${state} crashed${dwell}`);
      return;
    case RecordType.NodeNudge: {
      const body = record.body as NodeNudgeBody | undefined;
      const reason = body?.reason;
      const detail = body?.text?.replace(/\s+/g, " ").trim();
      console.log(
        `${state} nudge — re-entering attempt ${record.tick.attempt} (${reason ?? "unknown"}${detail ? `: ${detail}` : ""})${dwell}`,
      );
      return;
    }
    case RecordType.Heartbeat:
    case RecordType.WaitMarker: {
      // Agent-level liveness, distinct from the engine-heartbeat idle above —
      // see docs/specs/_built/agent-liveness/spec.md. Absent for script
      // dispatches or runners that don't report progress; a wait marker
      // carries no progress body at all.
      const startedAt = visitStartedAt ?? record.tick.at;
      const elapsed = record.tick.at - startedAt;
      let line = `${state} still running — ${(elapsed / 1000).toFixed(0)}s elapsed`;
      const body =
        record.type === RecordType.Heartbeat ? (record.body as HeartbeatBody) : undefined;
      if (typeof body?.agentIdleMs === "number") {
        const agentIdleSec = Math.round(body.agentIdleMs / 1000);
        line += `, agent step ${body.agentStepCount ?? 0}, idle ${agentIdleSec}s`;
        if (body.agentIdleMs > AGENT_STALL_MS) line += " — warn: agent stall suspected";
      }
      console.log(line);
      return;
    }
    default:
      return;
  }
}

// Dwell hint (P2): flag an open dispatch whose elapsed time exceeds 3× the
// median of that node's completed visits (floor 2 min) — the supervisor's
// cue to inspect or `steer`, printed once per visit. An unattended run: a
// GREEN agent thrashed for 35 minutes before anyone looked; a hint at
// minute 10 would have surfaced it. Purely advisory — never exits.
function dwellHint(parsed: ParsedJournal, runId: string, hinted: Set<string>): void {
  const run = foldRun(parsed);
  const open = run.current;
  if (open === null) return;
  const leaf = open.path.at(-1) ?? "";
  const durations: number[] = [];
  for (const visit of run.visits) {
    if ((visit.path.at(-1) ?? "") === leaf) durations.push(visit.durationMs);
  }
  if (durations.length === 0) return;
  const sorted = [...durations].sort((a, b) => a - b);
  const median = sorted[Math.floor(sorted.length / 2)]!;
  const dwell = Date.now() - open.startedAt;
  const threshold = Math.max(median * 3, 120_000);
  const key = `${leaf}:${open.startedAt}`;
  if (dwell > threshold && !hinted.has(key)) {
    hinted.add(key);
    const mins = (ms: number) => Math.round(ms / 60_000);
    console.log(
      `hint: ${leaf} running ${mins(dwell)}m (median ${mins(median)}m) — inspect with darkf recent/status, or nudge: darkf steer ${runId} "<message>"`,
    );
  }
}

async function monitorRun(
  entry: RegistryEntry,
  journalPath: string,
  windowSec: number,
  once: boolean,
): Promise<number> {
  const pid = entry.pid;
  const deadline = Date.now() + windowSec * 1000;
  const hinted = new Set<string>();
  let lastLimitProbe = 0;

  // Open the window: if the run's own start line is already there, print it
  // once as context (not a transition) and tail only records added from this
  // point on.
  let text = readJournalText(journalPath);
  let parsed = parseJournal(text);
  const begin = parsed.records[0];
  const beginMessage =
    begin?.type === RecordType.WorkflowStart
      ? (begin.body as WorkflowStartBody | undefined)?.message
      : undefined;
  if (beginMessage !== undefined) console.log(`started with: ${JSON.stringify(beginMessage)}`);
  let lastSeen = parsed.records.length;
  let lastAt = parsed.records.at(-1)?.tick.at ?? null;

  for (;;) {
    text = readJournalText(journalPath);
    parsed = parseJournal(text);
    // The open visit per node path, walked from the top each poll: a
    // heartbeat's compact line needs the visit's own start to measure
    // elapsed time against.
    const openStarts = new Map<string, number>();
    for (let i = 0; i < parsed.records.length; i++) {
      const record = parsed.records[i]!;
      const key = record.tick.path.join(">");
      if (record.type === RecordType.NodeStarted) openStarts.set(key, record.tick.at);
      else if (
        record.type === RecordType.NodeSucceeded ||
        record.type === RecordType.NodeFailed ||
        record.type === RecordType.NodeCrashed
      ) {
        openStarts.delete(key);
      }
      if (i >= lastSeen) {
        printRecord(record, lastAt, openStarts.get(key));
        lastAt = record.tick.at;
      }
    }
    lastSeen = parsed.records.length;
    dwellHint(parsed, entry.runId, hinted);

    // Usage-limit wait (docs/specs/_built/usage-limit-backoff/spec.md): re-render
    // the wait line when the probe advances, so a monitored wait shows the
    // countdown instead of silence — same one-line warn style as the status
    // digest's stallWarning/nudgeWarning.
    const limitDigest = foldJournal(text);
    const backoff = limitDigest.current?.limitBackoff;
    if (limitDigest.current?.phase === "running" && backoff && backoff.probe !== lastLimitProbe) {
      const warning = limitWarning(limitDigest);
      if (warning) console.log(`warn: ${warning}`);
      lastLimitProbe = backoff.probe;
    }

    // Re-check liveness every sub-poll: the journal's last record is
    // authoritative for succeeded/crashed, and a dead PID with no terminal
    // record is orphaned/host-died.
    const state = classifyTerminal(text, isPidAlive(pid), {
      cachedStatus: entry.status,
      hostDied: hostDiedSince(entry),
    });
    if (state === "succeeded") {
      console.log("succeeded");
      return 0;
    }
    if (state === "failed") {
      const digest = foldJournal(text);
      console.log(
        `failed: ${digest.finalResult ? JSON.stringify(digest.finalResult) : "(no result)"}`,
      );
      return 3;
    }
    if (state === "crashed") {
      const digest = foldJournal(text);
      console.log(`crashed: ${digest.crash ? JSON.stringify(digest.crash.reason) : "(no reason)"}`);
      return 1;
    }
    if (state === "host-died") {
      const lastRecordAt = parseJournal(text).records.at(-1)?.tick.at;
      const since =
        lastRecordAt !== undefined
          ? ` (last journal event ${new Date(lastRecordAt).toISOString()})`
          : "";
      console.log(`host-died: true${since}`);
      return 4;
    }
    if (state === "failed-start") {
      console.log("failed-start: true");
      if (entry.startFailureDetail) console.log(`worker log tail:\n${entry.startFailureDetail}`);
      return 5;
    }
    if (state === "orphaned") {
      console.log("orphaned: worker PID is gone and the journal has no terminal marker");
      return 2;
    }

    if (Date.now() >= deadline) {
      console.log(`window of ${windowSec}s elapsed, still running`);
      return 6;
    }
    if (once) {
      console.log("still running");
      return 6;
    }
    await sleep(MONITOR_SUB_POLL_MS);
  }
}

async function monitorCmd(args: string[]): Promise<number> {
  const { runId, window, once } = parseFlags(args);
  const windowSec = window ?? DEFAULT_MONITOR_WINDOW_S;
  const res = resolveRun(darkfRootFor(), runId);

  switch (res.kind) {
    case "none":
      console.log("nothing to monitor");
      return 7;
    case "noSuchRun":
      console.error(`no such run: ${runId}`);
      return 4;
    case "ambiguous": {
      console.error(`ambiguous: multiple runs are cached "running"; use --run <runId>`);
      for (const e of res.entries) console.error(`  ${e.runId}  ${e.cwd}`);
      return 5;
    }
    case "terminal": {
      const digest = foldJournal(readJournalText(res.journalPath));
      if (res.outcome === "succeeded") {
        console.log("succeeded");
        return 0;
      }
      if (res.outcome === "failed") {
        console.log(
          `failed: ${digest.finalResult ? JSON.stringify(digest.finalResult) : "(no result)"}`,
        );
        return 3;
      }
      console.log(`crashed: ${digest.crash ? JSON.stringify(digest.crash.reason) : "(no reason)"}`);
      return 1;
    }
    case "orphaned": {
      const journalText = readJournalText(res.journalPath);
      const state = classifyTerminal(journalText, false, {
        cachedStatus: res.entry.status,
        hostDied: hostDiedSince(res.entry),
      });
      if (state === "host-died") {
        const lastRecordAt = parseJournal(journalText).records.at(-1)?.tick.at;
        const since =
          lastRecordAt !== undefined
            ? ` (last journal event ${new Date(lastRecordAt).toISOString()})`
            : "";
        console.log(`host-died: true${since}`);
        return 4;
      }
      if (state === "failed-start") {
        console.log("failed-start: true");
        if (res.entry.startFailureDetail) {
          console.log(`worker log tail:\n${res.entry.startFailureDetail}`);
        }
        return 5;
      }
      console.log("orphaned: worker PID is gone and the journal has no terminal marker");
      return 2;
    }
    case "resolved":
      return await monitorRun(res.entry, res.journalPath, windowSec, once ?? false);
  }
}

// Per-install state location for the self-update feature (self-update D-2):
// XDG state semantics, not `.darkf/` (NG-5 — nothing per-project). The first
// candidate whose defining environment variable exists wins; tests point
// elsewhere by injecting `stateFile` through UpdateDeps.
function updateStateFile(): string {
  const xdg = process.env.XDG_STATE_HOME;
  if (xdg) return join(xdg, "darkf", "last-update-check.json");
  return join(process.env.HOME ?? "", ".local", "state", "darkf", "last-update-check.json");
}

// The update cadence tunable (self-update 2026-12-05): XDG config semantics —
// `~/.config/darkf/config.json`, `{"checkIntervalHours": 24}` restores the
// once-per-interval check for hosts that must not pay a registry request per
// command. Absent file = check every invocation. The path helper is shared
// with the supervisor-session opt-out (cli/config.ts).

// The installed package's own changelog, for `darkf changelog`.
function installedChangelogPath(): string {
  return resolve(dirname(INDEX_PATH), "..", "..", "CHANGELOG.md");
}

// Same XDG state scheme, for the daily skills probe (skill-setup spec).
function skillsProbeStateFile(): string {
  const xdg = process.env.XDG_STATE_HOME;
  if (xdg) return join(xdg, "darkf", "last-skills-check.json");
  return join(process.env.HOME ?? "", ".local", "state", "darkf", "last-skills-check.json");
}

// The bundled skills dir is package-relative (sibling of workflows/), so a
// global install and a sibling checkout both work — the same selfRoot()
// mechanism workflows/ resolution already uses.
function skillsDeps(): SkillsDeps {
  return {
    home: process.env.HOME ?? "",
    bundledDir: resolve(dirname(INDEX_PATH), "..", "..", "skills"),
    existsBinary: (name: string) => Bun.which(name) !== null,
  };
}

function probeDeps(): ProbeDeps {
  return { ...skillsDeps(), stateFile: skillsProbeStateFile() };
}

async function main(): Promise<void> {
  const [cmd, ...rest] = process.argv.slice(2);

  // Help (docs/specs/_built/cli-help/spec.md): answered before the gates below, so
  // it stays offline and writes no state (REQ-4).
  const help = resolveHelp(process.argv.slice(2));
  if (help) {
    if (help.stdout) process.stdout.write(help.stdout);
    if (help.stderr) process.stderr.write(help.stderr);
    process.exit(help.code);
  }

  // Self-update gate (REQ-1..REQ-5, REQ-11): runs before every dispatch, so
  // its notice is the first line of stdout (NFR-3). The gate itself skips
  // `upgrade`, which fetches on its own. Silent by contract (REQ-4).
  const updateDeps: UpdateDeps = {
    now: () => Date.now(),
    fetchImpl: fetch,
    spawnImpl: Bun.spawnSync,
    stateFile: updateStateFile(),
    configFile: userConfigFile(),
    installed: packageJson.version,
  };
  await updateGate(cmd, updateDeps);

  // Daily skills probe (skill-setup spec): after the update gate, before the
  // command's own output. setup and upgrade are exempt (they sync the skills
  // themselves) and refresh the probe stamp. Never fatal — the outcome never
  // changes the invoking command's exit code.
  await skillsProbeGate(cmd, probeDeps());

  if (cmd === "upgrade") {
    // Skill sync after the install (skill-setup spec): the new package may
    // ship new skill content, and the running process resolves the new
    // bundled copies on disk. Best-effort: a sync failure is reported and
    // exits non-zero, but never masks the upgrade itself.
    process.exit(await upgradeWithSkills(updateDeps, skillsDeps()));
    return;
  }
  if (cmd === "setup") {
    process.exit(syncAll(skillsDeps()));
    return;
  }
  if (cmd === "workflows") {
    workflowsCmd();
    return;
  }
  if (cmd === "changelog") {
    changelogCmd();
    return;
  }
  if (cmd === "report") {
    await reportCmd(rest);
    return;
  }
  if (cmd === "doctor") {
    process.exit(doctorCmd(rest));
    return;
  }
  if (cmd === "validate") {
    process.exit(await validateCmd(rest));
    return;
  }
  if (cmd === "render") {
    await renderCmd(resolveWorkflowDir(rest[0] ?? "."));
    return;
  }
  if (cmd === "run") {
    const { dir, message } = parseRunArgs(rest);
    await runCmd(resolveWorkflowDir(dir), message);
    return;
  }
  if (cmd === "start") {
    const { dir, message, allowDirtyWorkflow } = parseRunArgs(rest);
    process.exit(await startCmd(resolveWorkflowDir(dir), message, allowDirtyWorkflow));
    return;
  }
  if (cmd === "status") {
    process.exit(await statusCmd(rest));
    return;
  }
  if (cmd === "login") {
    process.exit(await loginCmd(rest));
    return;
  }
  if (cmd === "logout") {
    process.exit(await logoutCmd(rest));
    return;
  }
  if (cmd === "monitor") {
    process.exit(await monitorCmd(rest));
    return;
  }
  if (cmd === "__worker") {
    await workerCmd(rest[0] ?? ".", rest[1] ?? "", rest[2]);
    return;
  }
  // A bare `darkf` keeps running the workflow in the current directory.
  // Any other unknown word is not a workflow reference: `darkf run` is the
  // only way to run one.
  if (cmd === undefined) {
    await runCmd(resolveWorkflowDir("."), undefined);
    return;
  }
  console.error(`darkf: unknown command '${cmd}'. To run a workflow: darkf run ${cmd}`);
  console.error("       list the commands: darkf --help");
  process.exit(2);
}

// Dispatch only when this file is the process entry point — the `darkf` bin,
// or the spawned `__worker` (startCmd spawns this same file directly). The
// package public surface (src/exports.ts) re-exports `listWorkflows` from
// here; importing it must not execute the CLI against the host's own argv.
if (import.meta.main) main();
