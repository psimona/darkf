import { afterAll, beforeAll, describe, expect, spyOn, test } from "bun:test";
import { chmodSync, existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { AgentStateDef, DispatchInfo } from "../../core/index.ts";
import { claudeCodeRunner, claudeUsageBody, parseClaudeUsage } from "./claude-code.ts";
import { handoffPath } from "./handoff.ts";

describe("parseClaudeUsage", () => {
  test("parses a full claude -p json envelope", () => {
    const u = parseClaudeUsage(
      JSON.stringify({
        type: "result",
        total_cost_usd: 0.421,
        duration_ms: 134_000,
        num_turns: 12,
        session_id: "s1",
        usage: {
          input_tokens: 1000,
          cache_read_input_tokens: 50_000,
          cache_creation_input_tokens: 200,
          output_tokens: 4_500,
        },
      }),
    );
    expect(u.costUsd).toBe(0.421);
    expect(u.durationMs).toBe(134_000);
    expect(u.numTurns).toBe(12);
    expect(u.inputTokens).toBe(1000);
    expect(u.cacheReadTokens).toBe(50_000);
    expect(u.outputTokens).toBe(4_500);
  });

  test("degrades to zeros/nulls on missing fields and invalid json", () => {
    const empty = parseClaudeUsage(JSON.stringify({}));
    expect(empty.costUsd).toBeNull();
    expect(empty.inputTokens).toBe(0);
    const junk = parseClaudeUsage("not json at all");
    expect(junk.costUsd).toBeNull();
    expect(junk.outputTokens).toBe(0);
  });
});

describe("claudeUsageBody", () => {
  test("maps the parsed telemetry onto the agent-usage body; cached input is cache read + creation", () => {
    const body = claudeUsageBody({
      costUsd: 0.421,
      durationMs: 134_000,
      numTurns: 12,
      inputTokens: 1000,
      cacheReadTokens: 50_000,
      cacheCreationTokens: 200,
      outputTokens: 4_500,
    });
    expect(body).toEqual({
      inputTokens: 1000,
      outputTokens: 4500,
      cachedInputTokens: 50200,
      costUsd: 0.421,
    });
  });

  test("omits the cost when the envelope reported none (REQ-16)", () => {
    const body = claudeUsageBody({
      costUsd: null,
      durationMs: null,
      numTurns: null,
      inputTokens: 5,
      cacheReadTokens: 0,
      cacheCreationTokens: 0,
      outputTokens: 1,
    });
    expect(body).toEqual({ inputTokens: 5, outputTokens: 1, cachedInputTokens: 0 });
    expect("costUsd" in body).toBe(false);
  });
});

describe("claudeCodeRunner", () => {
  test("warns only about ids that are neither an alias nor a claude- id", async () => {
    const known = ["sonnet", "opus[1m]", "haiku", "claude-sonnet-5-5", "claude-opus-5-5[1m]"];
    const foreign = ["zai-coding-plan/glm-5.3", "sonet"];

    const warnings = await claudeCodeRunner.checkModels!([...known, ...foreign], "/nonexistent");

    expect(warnings.map((w) => w.model)).toEqual(foreign);
    expect(warnings[0]!.message).toContain('"zai-coding-plan/glm-5.3"');
  });

  test.each([undefined, {}, { model: "" }, { model: 7 }])(
    "rejects a dispatch with agent %p without starting the CLI",
    async (agent) => {
      const spawn = spyOn(Bun, "spawn");
      const def: AgentStateDef = { type: "agent", prompt: "p", agent };
      const info: DispatchInfo = {
        runId: "r",
        validEvents: [],
        hasFallback: true,
        attempt: 1,
        step: 1,
        // Never created: the rejection comes before any file or process.
        cwd: "/nonexistent",
        runDir: "/nonexistent/.darkf/run/r",
        dirs: {
          handoff: "/nonexistent/.darkf/run/r/record/handoff",
          artifacts: "/nonexistent/.darkf/run/r/record/artifacts",
          scratch: "/nonexistent/.darkf/run/r/scratch",
        },
      };

      await expect(claudeCodeRunner.run("N", def, {}, info)).rejects.toThrow(
        'agent state "N" has no model pin',
      );
      expect(spawn).not.toHaveBeenCalled();
      spawn.mockRestore();
    },
  );
});

// Success path with a fake `claude` binary, the same way the opencode
// runner tests stand in for their CLI: the fake prints the result envelope
// and writes the handoff file, and `Bun.which` is mocked to resolve it.
describe("claudeCodeRunner success path", () => {
  let fakeDir: string;
  let realWhich: typeof Bun.which;

  beforeAll(() => {
    fakeDir = mkdtempSync(join(tmpdir(), "darkf-claude-fake-"));
    realWhich = Bun.which;
    Bun.which = ((bin: string) =>
      bin === "claude" ? join(fakeDir, "claude") : realWhich(bin)) as typeof Bun.which;
  });

  afterAll(() => {
    Bun.which = realWhich;
    rmSync(fakeDir, { recursive: true, force: true });
  });

  const RUN_ID = "a1b2c3d4-1111-4222-8333-444455556666";
  const def: AgentStateDef = { type: "agent", prompt: "p", agent: { model: "sonnet" } };

  /** The visit's handoff folder under a scratch root — what `info.dirs.handoff` carries. */
  function handoffDirOf(root: string): string {
    return join(root, ".darkf", "run", RUN_ID, "record", "handoff");
  }

  function info(root: string): DispatchInfo {
    const runDirPath = join(root, ".darkf", "run", RUN_ID);
    return {
      runId: RUN_ID,
      validEvents: ["ok"],
      hasFallback: false,
      attempt: 1,
      step: 1,
      cwd: root,
      runDir: runDirPath,
      dirs: {
        handoff: join(runDirPath, "record", "handoff"),
        artifacts: join(runDirPath, "record", "artifacts"),
        scratch: join(runDirPath, "scratch"),
      },
    };
  }

  test("the Claude CLI receives no backplane token", async () => {
    const root = mkdtempSync(join(tmpdir(), "darkf-claude-run-"));
    const envelope = {
      type: "result",
      total_cost_usd: 0,
      session_id: "s-env",
      usage: { input_tokens: 1, output_tokens: 1 },
    };
    const handoffFile = handoffPath(handoffDirOf(root), 1, "N", 1);
    const tokenFile = join(root, "token.txt");
    writeFileSync(
      join(fakeDir, "claude"),
      [
        "#!/bin/sh",
        `if [ -n "$DARKF_BACKPLANE_TOKEN" ]; then printf '%s' "$DARKF_BACKPLANE_TOKEN" > "${tokenFile}"; else printf 'hidden' > "${tokenFile}"; fi`,
        `echo '${JSON.stringify(envelope)}'`,
        `mkdir -p "$(dirname "${handoffFile}")"`,
        `echo '{"event":"ok"}' > "${handoffFile}"`,
      ].join("\n"),
    );
    chmodSync(join(fakeDir, "claude"), 0o755);
    const saved = process.env.DARKF_BACKPLANE_TOKEN;
    process.env.DARKF_BACKPLANE_TOKEN = "claude-secret-token";
    try {
      await claudeCodeRunner.run("N", def, {}, info(root));
      expect(readFileSync(tokenFile, "utf8")).toBe("hidden");
    } finally {
      if (saved === undefined) delete process.env.DARKF_BACKPLANE_TOKEN;
      else process.env.DARKF_BACKPLANE_TOKEN = saved;
      rmSync(root, { recursive: true, force: true });
    }
  });

  test("success: the envelope's usage rides the returned NodeResult, no usage file is written (REQ-16)", async () => {
    const root = mkdtempSync(join(tmpdir(), "darkf-claude-run-"));
    const envelope = {
      type: "result",
      total_cost_usd: 0.421,
      session_id: "s1",
      usage: {
        input_tokens: 1000,
        cache_read_input_tokens: 50_000,
        cache_creation_input_tokens: 200,
        output_tokens: 4_500,
      },
    };
    const handoffFile = handoffPath(handoffDirOf(root), 1, "N", 1);
    writeFileSync(
      join(fakeDir, "claude"),
      [
        "#!/bin/sh",
        `echo '${JSON.stringify(envelope)}'`,
        `mkdir -p "$(dirname "${handoffFile}")"`,
        `echo '{"event":"ok"}' > "${handoffFile}"`,
      ].join("\n"),
    );
    chmodSync(join(fakeDir, "claude"), 0o755);

    const result = await claudeCodeRunner.run("N", def, {}, info(root));

    expect(result).toEqual({
      event: "ok",
      agentSessionId: "s1",
      usage: {
        inputTokens: 1000,
        outputTokens: 4500,
        cachedInputTokens: 50200,
        costUsd: 0.421,
      },
    });
    // There is no usage file (REQ-16): the run directory holds no `usage/` folder.
    expect(existsSync(join(root, ".darkf", "run", RUN_ID, "usage"))).toBe(false);
    rmSync(root, { recursive: true, force: true });
  });
});
