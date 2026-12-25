import { existsSync, readFileSync } from "node:fs";
import { mkdir } from "node:fs/promises";
import { dirname, join } from "node:path";
import { withoutBackplaneToken } from "../../core/backplane-env.ts";
import {
  AgentFailure,
  type AgentProgress,
  type AgentRunner,
  type AgentUsageBody,
  type DispatchInfo,
  type NodeResult,
} from "../../core/index.ts";
import {
  buildPrompt,
  handoffContractText,
  handoffPath,
  nudgeMessage,
  readHandoff,
} from "./handoff.ts";

// Mirrors darkf-engine's own DEFAULT_TIMEOUT_MS (run.ts), same reason
// claude-code.ts does: kill the subprocess in step with the engine's own
// timeout instead of leaving it running past the point the engine moved on.
const DEFAULT_TIMEOUT_MS = 60 * 60 * 1000;

export interface StepFinishScan {
  reason?: string;
  sessionId?: string;
  stepCount: number;
  /** The dispatch's usage, summed over the step-finish events (REQ-16).
   *  Undefined when no step-finish part carried readable token counts. */
  usage?: AgentUsageBody;
}

// opencode's `--format json` is NDJSON (one event object per line). The
// step-finish event carries `part.reason` — the terminal reason for the
// turn: "stop" (clean), "tool-calls" (ended between tool calls), "length"
// (output budget exhausted). Unattended runs 2026-10-09: THREE crash classes
// (silent resume hang, finish=length authoring abort, finish=tool-calls
// mid-turn death) all surfaced as `exit 0` + missing handoff → a bare
// ENOENT minutes after the real failure. Capture the reason and make a
// missing handoff fail loudly with it, so retries and RCA start from facts.
// NB: the stream's outer `type` is `step_finish` (underscore). The
// hyphenated "step-finish" appears only one level down, in `part.type`
// (captured from opencode 2.3.0, 2026-11-28). The SDK's part types use the
// hyphen, which is not what `run --format json` puts on the outer event.
//
// Extended (docs/specs/_built/session-nudge/spec.md) to also pull `part.sessionID`
// and a count of step-finish events seen, in the same single pass:
// `stepCount` is the positive-evidence gate for ever reporting a session id
// at all — this is the resumability fix for the session that hung 15
// minutes on zero persisted messages (2026-10-08):
// 2026-10-08): the hang's root cause was resuming a session with no
// evidence it had done anything, not resuming as such.
export function scanStepFinish(stdout: string): StepFinishScan {
  let reason: string | undefined;
  let sessionId: string | undefined;
  let stepCount = 0;
  let usage: AgentUsageBody | undefined;
  for (const line of stdout.split("\n")) {
    if (!line.trim()) continue;
    try {
      const event = JSON.parse(line) as {
        type?: string;
        part?: unknown;
      };
      if (event.type === "step_finish") {
        stepCount++;
        const part = event.part as { reason?: string; sessionID?: string } | undefined;
        if (part?.reason) reason = part.reason;
        if (part?.sessionID) sessionId = part.sessionID;
        usage = addUsage(usage, stepUsageOf(part));
      }
    } catch {
      // ignore: not every line is guaranteed parseable
    }
  }
  return { reason, sessionId, stepCount, usage };
}

// Agent usage (docs/specs/_built/journal/design.md, "Agent usage (kit runners and
// engine)", REQ-16): each step-finish part carries the usage of ONE
// assistant message — `tokens` (input, output, reasoning, cache read and
// write) and `cost`, per its `messageID` (opencode SDK `StepFinishPart`,
// read from the installed 2.4.5 types) — so the dispatch's usage is the
// sum over its step-finish events. The runner reports the total in
// `NodeResult.usage`; the engine journals one `agent-usage` record per
// attempt. OpenCode 2.4.5 counts reasoning separately from output, so speed
// normalization needs both: generated tokens are output + reasoning.
// Cached input is cache read + cache write, the same two counts the Claude
// Code envelope reports.

/** A token count or a cost: a finite number, or nothing. */
function finite(value: unknown): number | undefined {
  return typeof value === "number" && Number.isFinite(value) ? value : undefined;
}

/** The usage one step-finish part reports, or nothing when it reports no
 *  readable token counts — the same fill rule the engine's usage reader
 *  applies to a reported `NodeResult.usage`. */
function stepUsageOf(part: unknown): AgentUsageBody | undefined {
  if (typeof part !== "object" || part === null) return undefined;
  const tokens = (part as { tokens?: unknown }).tokens;
  if (typeof tokens !== "object" || tokens === null) return undefined;
  const t = tokens as {
    input?: unknown;
    output?: unknown;
    reasoning?: unknown;
    cache?: { read?: unknown; write?: unknown };
  };
  const inputTokens = finite(t.input);
  const outputTokens = finite(t.output);
  if (inputTokens === undefined || outputTokens === undefined) return undefined;
  const reasoningTokens = finite(t.reasoning);
  const read = finite(t.cache?.read);
  const write = finite(t.cache?.write);
  const cost = finite((part as { cost?: unknown }).cost);
  return {
    inputTokens,
    outputTokens,
    ...(reasoningTokens !== undefined ? { reasoningTokens } : {}),
    ...(read !== undefined || write !== undefined
      ? { cachedInputTokens: (read ?? 0) + (write ?? 0) }
      : {}),
    ...(cost !== undefined ? { costUsd: cost } : {}),
  };
}

/** The attempt total: the field-wise sum of every step that reported
 *  usage. A field rides only when at least one step reported it. */
function addUsage(
  total: AgentUsageBody | undefined,
  step: AgentUsageBody | undefined,
): AgentUsageBody | undefined {
  if (step === undefined) return total;
  if (total === undefined) return step;
  return {
    inputTokens: total.inputTokens + step.inputTokens,
    outputTokens: total.outputTokens + step.outputTokens,
    ...(total.reasoningTokens !== undefined || step.reasoningTokens !== undefined
      ? { reasoningTokens: (total.reasoningTokens ?? 0) + (step.reasoningTokens ?? 0) }
      : {}),
    ...(total.cachedInputTokens !== undefined || step.cachedInputTokens !== undefined
      ? { cachedInputTokens: (total.cachedInputTokens ?? 0) + (step.cachedInputTokens ?? 0) }
      : {}),
    ...(total.costUsd !== undefined || step.costUsd !== undefined
      ? { costUsd: (total.costUsd ?? 0) + (step.costUsd ?? 0) }
      : {}),
  };
}

// Agent-liveness (docs/specs/_built/agent-liveness/spec.md): a stalled LLM backend
// still produces a healthy engine heartbeat, because the engine only knows
// the process is alive, not whether the agent is making progress. Reading
// stdout incrementally (rather than once, at exit, as `scanStepFinish`'s
// caller used to) gives a real per-event liveness signal to fold into the
// heartbeat. No polyfill: Bun's stream primitives are enough for a line
// splitter this small.
const PROGRESS_THROTTLE_MS = 30_000;

/** Reads `stream` to completion, decoding incrementally and calling `onLine`
 *  for each newline-delimited line as it arrives (unterminated trailing
 *  content, if any, is flushed as a final line). Returns the full decoded
 *  text — the same value `await new Response(stream).text()` would have
 *  produced — so existing full-text parsing (`scanStepFinish`) keeps
 *  working unchanged. */
export async function readIncrementally(
  stream: ReadableStream<Uint8Array>,
  onLine: (line: string) => void,
): Promise<string> {
  const reader = stream.getReader();
  const decoder = new TextDecoder();
  let full = "";
  let buffered = "";
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    const chunk = decoder.decode(value, { stream: true });
    full += chunk;
    buffered += chunk;
    for (;;) {
      const newlineAt = buffered.indexOf("\n");
      if (newlineAt === -1) break;
      onLine(buffered.slice(0, newlineAt));
      buffered = buffered.slice(newlineAt + 1);
    }
  }
  const tail = decoder.decode();
  full += tail;
  buffered += tail;
  if (buffered.length > 0) onLine(buffered);
  return full;
}

// Retry-with-feedback (P0): the engine replays the identical prompt on
// retry — attempt 2 had no idea why attempt 1 failed. Record this
// dispatch's failure reason; if the same dispatch key runs again, the
// retry's prompt opens with the reason so it can correct course (e.g.
// "handoff not written", "handoff unparseable", exit stderr tail).
// Unaffected by same-session nudging (docs/specs/_built/session-nudge/spec.md):
// this cache covers the fresh-session case, nudging covers the
// same-session case, and the two never fire on the same attempt.
const lastFailures = new Map<string, string>();

import { runDir as runDirPath } from "../../core/run-paths.ts";

// The engine that launched this runner may lag the darkf tree in use: a
// pre-path-model engine fills `storageRoot` instead of `runDir`. Derive the
// run folder either way, through the path module (D-19) — no `.darkf` join.
// Remove the bridge once a released engine fills `runDir`; until then this
// is the one deliberate old-name read the old-names search finds here.
function runDirOf(info: DispatchInfo): string {
  return (
    info.runDir ?? runDirPath((info as unknown as { storageRoot: string }).storageRoot, info.runId)
  );
}

// Run-context digest (P1): the planning phase may publish a digest at
// `<runDir>/context.md` (the consumer repo's next_task builds it).
// Fresh-session-per-dispatch means every agent re-reads prd/design via tool
// calls (1–3 min each dispatch); a pre-extracted digest appended to the
// prompt replaces most of those round-trips. Absent file → empty string.
function contextBlock(runDir: string): string {
  const path = join(runDir, "context.md");
  if (!existsSync(path)) return "";
  try {
    return readFileSync(path, "utf8");
  } catch {
    return "";
  }
}

// Usage-limit detection (docs/specs/_built/usage-limit-backoff/spec.md, Detection):
// a provider quota wall surfaces as an API-level error — opencode exits
// non-zero with the provider's message in its output. Scan stderr and
// non-JSON stdout lines ONLY: stdout's NDJSON lines are event objects, i.e.
// agent-authored content — a limit-shaped string inside one must never match
// (a false positive turns a real crash into a silent hours-long wait; the
// worse error). Markers, case-insensitive, from the 2026-11-01 live capture
// ("Usage limit reached for 5 hour. Your limit will reset at ..."): the
// quoted reset time is display text darkf never parses — see the spec's Wait
// section for why a fixed interval is the honest response. Returns the first
// matched line; callers consult this on the non-zero-exit branch only, so a
// limit-shaped string on the exit-0 + missing-handoff path stays a
// `handoff-missing` on its existing nudge/repair path.
const USAGE_LIMIT_MARKERS = ["usage limit", "rate limit", "limit exceeded", "429"];

export function matchUsageLimit(stderr: string, stdout: string): string | undefined {
  for (const text of [stderr, stdout]) {
    for (const line of text.split("\n")) {
      if (!line.trim()) continue;
      try {
        JSON.parse(line);
        continue; // event object — agent-authored, never matched
      } catch {
        // not JSON — runner/provider output
      }
      const lowered = line.toLowerCase();
      if (USAGE_LIMIT_MARKERS.some((marker) => lowered.includes(marker))) return line;
    }
  }
  return undefined;
}

// Provider errors (docs/roadmap/run-resilience/tickets/opencode-provider-error-lost.md):
// with `--format json`, opencode reports a provider failure as a top-level
// `error` event on stdout, exits 1 and writes nothing to stderr. The event is
// opencode's own, not agent-authored, so reading it does not reopen the
// false-positive hazard `matchUsageLimit` guards against. Re-check the type
// table against opencode's source (core/src/session/to-session-error.ts)
// when upgrading the supported version.
export interface ProviderError {
  type?: string;
  message?: string;
  status?: number;
}

const WAITING_ERROR_TYPES = new Set([
  "provider.quota",
  "provider.rate-limit",
  "provider.go-limit",
  "provider.chatgpt-limit",
  "provider.chatgpt-workspace-limit",
  "provider.budget-limit",
]);

/** The last top-level `error` event on stdout, if any. */
export function scanProviderError(stdout: string): ProviderError | undefined {
  let found: ProviderError | undefined;
  for (const line of stdout.split("\n")) {
    if (!line.trim()) continue;
    try {
      const event = JSON.parse(line) as { type?: unknown; error?: unknown };
      if (event.type !== "error" || event.error === null || typeof event.error !== "object") {
        continue;
      }
      const err = event.error as Record<string, unknown>;
      found = {
        type: typeof err.type === "string" ? err.type : undefined,
        message: typeof err.message === "string" ? err.message : undefined,
        status: typeof err.status === "number" ? err.status : undefined,
      };
    } catch {
      // ignore: not every line is guaranteed parseable
    }
  }
  return found;
}

function describeProviderError(err: ProviderError): string {
  const head = `${err.type ?? "error"}${err.status !== undefined ? ` (${err.status})` : ""}`;
  return err.message ? `${head}: ${err.message}` : head;
}

/** A waiting limit: a known waiting type, or an untyped error whose message
 *  holds one of the plain-text markers. Everything else is not waited on. */
function providerLimitDetail(err: ProviderError): string | undefined {
  const text = err.message ?? describeProviderError(err);
  if (err.type !== undefined) return WAITING_ERROR_TYPES.has(err.type) ? text : undefined;
  const lowered = text.toLowerCase();
  return USAGE_LIMIT_MARKERS.some((marker) => lowered.includes(marker)) ? text : undefined;
}

// `opencode models` answers in about a second; this only bounds a hung one.
const MODEL_LIST_TIMEOUT_MS = 20_000;

/** The ids `opencode models` lists for `cwd`, so project config counts. */
async function listModels(cwd: string): Promise<Set<string>> {
  const bin = Bun.which("opencode") ?? "opencode";
  const proc = Bun.spawn([bin, "models"], {
    cwd,
    stdout: "pipe",
    stderr: "pipe",
    timeout: MODEL_LIST_TIMEOUT_MS,
    env: withoutBackplaneToken(),
  });
  const [stdout, exitCode] = await Promise.all([new Response(proc.stdout).text(), proc.exited]);
  const ids = stdout
    .split("\n")
    .map((line) => line.trim())
    .filter(Boolean);
  if (exitCode !== 0 || ids.length === 0) {
    throw new Error(`\`opencode models\` exited ${exitCode} with ${ids.length} models`);
  }
  return new Set(ids);
}

export const opencodeRunner: AgentRunner = {
  kind: "opencode",
  async checkModels(models, cwd) {
    const listed = await listModels(cwd);
    // `-m` takes provider/model#variant; the list holds provider/model.
    return models
      .filter((model) => !listed.has(model.split("#")[0]!))
      .map((model) => ({ model, message: `model "${model}" is not in \`opencode models\`` }));
  },
  async run(id, def, handoff, info: DispatchInfo, onProgress?: (p: AgentProgress) => void) {
    const path = handoffPath(info.dirs.handoff, info.step, id, info.attempt);
    await mkdir(dirname(path), { recursive: true });

    const agentConfig = def.agent ?? {};
    // No default model: silent-model-fallback (run-resilience fog ticket)
    // moved silent → warn over time; shipping publicly finishes the arc.
    // The workflow's pins are the contract — their absence is a crash.
    const model = agentConfig.model as string | undefined;
    if (!model) {
      throw new Error(
        `agent state "${id}" has no model pin — pin agent: { model } in the workflow.`,
      );
    }
    // Opt-in per agent state: agent: { auto: true } passes opencode's --auto,
    // which approves every ask-level permission for the dispatch (explicit
    // deny rules still hold). Deliberately NOT a runner default — an
    // unattended run (2026-10-13) crashed twice on `rm -rf *` asks that
    // headless mode auto-rejects (finish=tool-calls, handoff not written),
    // but blanket --auto would also silently approve force-push asks in
    // unattended runs. Each workflow chooses.
    const auto = agentConfig.auto === true;

    const dispatchKey = `${info.runId}:${info.step}:${id}`;

    // Same-session nudge (docs/specs/_built/session-nudge/spec.md): when the
    // previous attempt failed in a repairable way and we have its session
    // id, send a short corrective message into that session instead of a
    // fresh prompt. `-s` resume is scoped strictly to this case — see the
    // "No -s outside a nudge" note below.
    const nudge = nudgeMessage(info, path);

    // Post-limit continuation (docs/specs/_built/usage-limit-backoff/spec.md, Wait
    // and resume): when the engine re-dispatches this attempt after waiting
    // out a usage limit, resume the interrupted session with a short
    // continuation prompt instead of replaying the full fresh prompt — the
    // dispatch itself doubles as the limit probe (a still-limited provider
    // rejects it before processing; a lifted limit continues mid-flight with
    // all pre-wall work intact). A present agentSessionId IS the evidence
    // gate: the runner only ever attaches one when `scanStepFinish` counted
    // step events (stepCount > 0), the same bar that makes `-s` safe for
    // nudges. Without a session id the dispatch is fresh, exactly as before.
    const continuation =
      info.previousFailure?.kind === "usage-limit" && info.agentSessionId !== undefined
        ? `A provider usage limit interrupted your previous turn. Continue where you left off.\n\n${handoffContractText(path)}`
        : undefined;

    let prompt: string;
    if (nudge) {
      prompt = nudge;
    } else if (continuation) {
      prompt = continuation;
    } else {
      const promptParts: string[] = [];

      const feedback = lastFailures.get(dispatchKey);
      if (feedback) {
        promptParts.push(
          `Your previous attempt at this step failed: ${feedback}. Avoid that failure; if your output contract was the problem, follow it exactly.`,
        );
        lastFailures.delete(dispatchKey);
      }

      const digest = contextBlock(runDirOf(info));
      if (digest) {
        promptParts.push(
          `Run context digest (pre-extracted from the spec documents — use it to orient; consult the full docs only for depth):\n\n${digest}`,
        );
      }

      promptParts.push(buildPrompt(def, handoff, info, path));
      prompt = promptParts.join("\n\n");
    }

    // --auto is opt-in per agent state (see `auto` above): the global
    // ~/.config/opencode/opencode.json policy ("*": "allow", with
    // rm -rf/force-push asking, "question": "deny") is normally enough for
    // headless runs, but any ask a workflow's agents can plausibly hit
    // (e.g. scratch-dir `rm -rf`) needs --auto or a narrower config allow.
    // Resolve once: spawn can miss PATH lookups in daemonized workers.
    //
    // No -s outside a nudge: an unattended run (2026-10-08) — the
    // task_plan dispatch resumed req_gate's session via `-s` and hung 15
    // minutes with ZERO messages persisted (opencode.db: session's last row
    // predates the dispatch), then exited 0 without writing the handoff →
    // terminal runner crash. `scanStepFinish`'s `stepCount` guard (above) is
    // what makes `-s` safe again — the hang's root cause was resuming a
    // session with no evidence it had done anything, not resuming as such —
    // but it's deliberately only ever used for two explicitly-scoped cases:
    // a nudge (immediately after a nudgeable failure in the same outer
    // attempt) and the post-limit continuation (usage-limit-backoff spec —
    // same evidence gate, same reasoning). A fresh or exhausted-nudge
    // dispatch always starts a brand-new session, exactly as today, even
    // when `info.agentSessionId` happens to be set.
    const bin = Bun.which("opencode") ?? "opencode";
    const args = [
      bin,
      "run",
      ...(nudge || continuation ? ["-s", info.agentSessionId!] : []),
      ...(auto ? ["--auto"] : []),
      "-m",
      model,
      "--format",
      "json",
    ];
    args.push(prompt);

    // No --dir: verified live that opencode resolves relative paths against
    // the spawned process's actual OS cwd when --dir is omitted — Bun.spawn's
    // own `cwd` option (same mechanism claude-code.ts already uses) is
    // sufficient, no extra flag needed.
    const proc = Bun.spawn(args, {
      cwd: info.cwd,
      stdout: "pipe",
      stderr: "pipe",
      env: withoutBackplaneToken(),
    });
    const timeoutMs = def.timeoutMs ?? DEFAULT_TIMEOUT_MS;
    const killTimer = setTimeout(() => proc.kill(), timeoutMs);

    let stdout = "";
    let exitCode: number;
    let stepCount = 0;
    let lastEventAt = Date.now();
    let lastEvent = "";
    let lastProgressAt = 0;
    const onLine = (line: string) => {
      if (!line.trim()) return;
      lastEventAt = Date.now();
      try {
        const event = JSON.parse(line) as { type?: string };
        if (event.type) lastEvent = event.type;
        if (event.type === "step_finish") stepCount++;
      } catch {
        // ignore: not every line is guaranteed parseable (same tolerance
        // scanStepFinish's final pass already has)
      }
      if (onProgress && lastEventAt - lastProgressAt >= PROGRESS_THROTTLE_MS) {
        lastProgressAt = lastEventAt;
        onProgress({ at: lastEventAt, stepCount, lastEvent });
      }
    };
    try {
      stdout = await readIncrementally(proc.stdout, onLine);
      exitCode = await proc.exited;
    } finally {
      clearTimeout(killTimer);
    }

    if (exitCode !== 0) {
      const stderr = await new Response(proc.stderr).text();
      const providerError = scanProviderError(stdout);
      const detailText = [stderr.trim(), providerError ? describeProviderError(providerError) : ""]
        .filter(Boolean)
        .join("\n");
      const reason = `opencode exited ${exitCode}: ${detailText.slice(-400)}`;
      lastFailures.set(dispatchKey, reason);
      const scan = scanStepFinish(stdout);
      // Usage-limit classification (docs/specs/_built/usage-limit-backoff/spec.md):
      // consulted on this non-zero-exit branch ONLY, before the generic
      // throw — a quota wall is a known temporary condition, and the engine
      // waits it out instead of burning retries against it. The session id
      // stays evidence-gated (stepCount > 0) exactly as below. No match
      // keeps the existing runner-error throw unchanged.
      const limitLine =
        matchUsageLimit(stderr, stdout) ??
        (providerError ? providerLimitDetail(providerError) : undefined);
      if (limitLine !== undefined) {
        throw new AgentFailure(reason, {
          agentSessionId: scan.stepCount > 0 ? scan.sessionId : undefined,
          crashReason: { kind: "usage-limit", detail: limitLine },
        });
      }
      throw new AgentFailure(reason, {
        agentSessionId: scan.stepCount > 0 ? scan.sessionId : undefined,
        crashReason: { kind: "runner-error", error: reason },
      });
    }

    // agentSessionId is only ever attached — on the returned NodeResult
    // below or on a thrown AgentFailure above — when `stepCount > 0`;
    // absent that evidence, the engine runs the next attempt fresh exactly
    // as it does for a runner that never resumes.
    if (!existsSync(path)) {
      const scan = scanStepFinish(stdout);
      const reason = `handoff not written (opencode finish=${scan.reason ?? "unknown"})`;
      lastFailures.set(dispatchKey, reason);
      throw new AgentFailure(reason, {
        agentSessionId: scan.stepCount > 0 ? scan.sessionId : undefined,
        crashReason: { kind: "handoff-missing" },
      });
    }
    try {
      const raw = await readHandoff(path);
      lastFailures.delete(dispatchKey);
      const scan = scanStepFinish(stdout);
      if (scan.stepCount > 0 && raw !== null && typeof raw === "object" && !Array.isArray(raw)) {
        const result = raw as Record<string, unknown>;
        if (result.agentSessionId === undefined) result.agentSessionId = scan.sessionId;
        // Agent usage (REQ-16): the steps' summed usage rides the result —
        // the engine journals it and strips the field before the result
        // becomes the next node's handoff. The runner measures the
        // dispatch; the handoff contract keeps agents from writing this
        // field, and the runner's report wins regardless.
        if (scan.usage !== undefined) result.usage = scan.usage;
      }
      return raw as NodeResult;
    } catch (e) {
      const parseError = e instanceof Error ? e.message : String(e);
      const reason = `handoff unparseable: ${parseError}`;
      lastFailures.set(dispatchKey, reason);
      const scan = scanStepFinish(stdout);
      throw new AgentFailure(reason, {
        agentSessionId: scan.stepCount > 0 ? scan.sessionId : undefined,
        crashReason: { kind: "handoff-unparseable", parseError },
      });
    }
  },
};
