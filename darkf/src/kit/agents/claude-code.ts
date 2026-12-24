import { mkdir } from "node:fs/promises";
import { dirname } from "node:path";
import { withoutBackplaneToken } from "../../core/backplane-env.ts";
import {
  AgentFailure,
  type AgentRunner,
  type AgentUsageBody,
  type NodeResult,
} from "../../core/index.ts";
import { buildPrompt, handoffPath, nudgeMessage, readHandoff } from "./handoff.ts";

// Mirrors darkf-engine's own DEFAULT_TIMEOUT_MS (run.ts) so this runner can
// kill its own subprocess in step with the engine's timeout instead of
// leaving it running past the point where the engine has moved on — see
// docs/specs/_built/agent-handoff/spec.md's retry-overwrite race note.
const DEFAULT_TIMEOUT_MS = 60 * 60 * 1000;

interface ClaudeCodeStdout {
  session_id?: string;
  total_cost_usd?: number;
  duration_ms?: number;
  num_turns?: number;
  usage?: {
    input_tokens?: number;
    cache_read_input_tokens?: number;
    cache_creation_input_tokens?: number;
    output_tokens?: number;
  };
}

export interface AgentUsage {
  costUsd: number | null;
  durationMs: number | null;
  numTurns: number | null;
  inputTokens: number;
  cacheReadTokens: number;
  cacheCreationTokens: number;
  outputTokens: number;
}

/** Parse the `claude -p --output-format json` envelope into usage telemetry.
 *  Tolerant: any missing/invalid field degrades to null/0, never throws. */
export function parseClaudeUsage(stdout: string): AgentUsage {
  let parsed: ClaudeCodeStdout | undefined;
  try {
    parsed = JSON.parse(stdout) as ClaudeCodeStdout;
  } catch {
    parsed = undefined;
  }
  const u = parsed?.usage;
  const n = (v: number | undefined) => (typeof v === "number" && Number.isFinite(v) ? v : 0);
  return {
    costUsd: typeof parsed?.total_cost_usd === "number" ? parsed.total_cost_usd : null,
    durationMs: typeof parsed?.duration_ms === "number" ? parsed.duration_ms : null,
    numTurns: typeof parsed?.num_turns === "number" ? parsed.num_turns : null,
    inputTokens: n(u?.input_tokens),
    cacheReadTokens: n(u?.cache_read_input_tokens),
    cacheCreationTokens: n(u?.cache_creation_input_tokens),
    outputTokens: n(u?.output_tokens),
  };
}

/**
 * The attempt's usage as `NodeResult.usage` carries it (REQ-16,
 * docs/specs/_built/journal/design.md, "Agent usage (kit runners and engine)").
 * The engine journals it as the attempt's one `agent-usage` record and
 * strips the field before the result becomes the next node's handoff.
 * Claude Code reports cached input as two counts — cache read and cache
 * creation — and both are cached input tokens, the same two counts the old
 * usage summary added (`cache-read` + `cache-write`). The cost rides only
 * when the envelope reported one.
 */
export function claudeUsageBody(u: AgentUsage): AgentUsageBody {
  return {
    inputTokens: u.inputTokens,
    outputTokens: u.outputTokens,
    cachedInputTokens: u.cacheReadTokens + u.cacheCreationTokens,
    ...(u.costUsd !== null ? { costUsd: u.costUsd } : {}),
  };
}

function parseAgentSessionId(stdout: string): string | undefined {
  try {
    return (JSON.parse(stdout) as ClaudeCodeStdout).session_id;
  } catch {
    return undefined;
  }
}

// Claude Code has no command that lists models, so this is a check on the id's
// shape only: an alias or a `claude-` name, optionally with the `[1m]` suffix.
// It catches another harness's id, not a misspelled version.
const CLAUDE_MODEL = /^(claude-.+|default|fable|haiku|opus|opusplan|sonnet)(\[1m\])?$/;

export const claudeCodeRunner: AgentRunner = {
  kind: "claude-code",
  async checkModels(models) {
    return models
      .filter((model) => !CLAUDE_MODEL.test(model))
      .map((model) => ({
        model,
        message: `model "${model}" is neither a Claude Code alias nor a "claude-" id`,
      }));
  },
  async run(id, def, handoff, info) {
    const agentConfig = def.agent ?? {};
    // No default model, as in opencodeRunner: the CLI's own default would
    // otherwise be picked silently.
    const model = agentConfig.model;
    if (typeof model !== "string" || model === "") {
      throw new Error(
        `agent state "${id}" has no model pin — pin agent: { model } in the workflow.`,
      );
    }

    const path = handoffPath(info.storageRoot, info.runId, info.step, id, info.attempt);
    await mkdir(dirname(path), { recursive: true });

    const permissionMode =
      (agentConfig.permissionMode as string | undefined) ?? "bypassPermissions";
    // Same-session nudge (docs/specs/_built/session-nudge/spec.md): when the
    // previous attempt failed in a repairable way and we have its session
    // id, send a short corrective message into that session instead of
    // replaying the full prompt. `--resume` itself is unconditional on
    // `info.agentSessionId` either way (see below) — only the prompt text
    // changes for a nudge.
    const nudge = nudgeMessage(info, path);
    const prompt = nudge ?? buildPrompt(def, handoff, info, path);

    // Resolve once: spawn can miss PATH lookups in daemonized workers.
    const bin = Bun.which("claude") ?? "claude";
    const args = [bin, "-p", "--output-format", "json", "--permission-mode", permissionMode];
    args.push("--model", model);
    if (info.agentSessionId) args.push("--resume", info.agentSessionId);
    args.push(prompt);

    const proc = Bun.spawn(args, {
      cwd: info.rootDir,
      stdout: "pipe",
      stderr: "pipe",
      env: withoutBackplaneToken(),
    });
    const timeoutMs = def.timeoutMs ?? DEFAULT_TIMEOUT_MS;
    const killTimer = setTimeout(() => proc.kill(), timeoutMs);

    let stdout: string;
    let exitCode: number;
    try {
      stdout = await new Response(proc.stdout).text();
      exitCode = await proc.exited;
    } finally {
      clearTimeout(killTimer);
    }

    if (exitCode !== 0) {
      const stderr = await new Response(proc.stderr).text();
      const reason = `claude exited ${exitCode}: ${stderr.trim()}`;
      // stdout is already read into memory above — a second parse against
      // data already in hand, not new capture plumbing. There's no
      // partial-progress signal on this path the way opencode's incremental
      // NDJSON has one: a crash before the terminal result object prints
      // leaves nothing parseable, and that's a plain Error, same as today.
      const sessionId = parseAgentSessionId(stdout);
      if (sessionId) {
        throw new AgentFailure(reason, {
          agentSessionId: sessionId,
          crashReason: { kind: "runner-error", error: reason },
        });
      }
      throw new Error(reason);
    }

    // Agent usage (REQ-16): the attempt's numbers ride the returned result —
    // there is no usage file. The engine journals one `agent-usage` record
    // from it when the run advances on, and strips the field before the
    // result becomes the next node's handoff.
    const usage = claudeUsageBody(parseClaudeUsage(stdout));

    const agentSessionId = parseAgentSessionId(stdout) ?? info.agentSessionId;
    let raw: unknown;
    try {
      raw = await readHandoff(path);
    } catch (e) {
      const err = e as NodeJS.ErrnoException;
      if (err?.code === "ENOENT") {
        throw new AgentFailure("handoff not written", {
          agentSessionId,
          crashReason: { kind: "handoff-missing" },
        });
      }
      const parseError = err instanceof Error ? err.message : String(err);
      throw new AgentFailure(`handoff unparseable: ${parseError}`, {
        agentSessionId,
        crashReason: { kind: "handoff-unparseable", parseError },
      });
    }
    if (raw !== null && typeof raw === "object" && !Array.isArray(raw)) {
      const result = raw as Record<string, unknown>;
      if (result.agentSessionId === undefined) result.agentSessionId = agentSessionId;
      // The runner measures the dispatch; the handoff contract keeps agents
      // from writing this field, and the runner's report wins regardless.
      result.usage = usage;
    }
    return raw as NodeResult;
  },
};
