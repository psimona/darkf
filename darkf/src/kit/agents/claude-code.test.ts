import { describe, expect, spyOn, test } from "bun:test";
import type { AgentStateDef } from "../../core/index.ts";
import { claudeCodeRunner, parseClaudeUsage } from "./claude-code.ts";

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
      const info = {
        runId: "r",
        validEvents: [],
        hasFallback: true,
        attempt: 1,
        step: 1,
        // Never created: the rejection comes before any file or process.
        rootDir: "/nonexistent",
      };

      await expect(claudeCodeRunner.run("N", def, {}, info)).rejects.toThrow(
        'agent state "N" has no model pin',
      );
      expect(spawn).not.toHaveBeenCalled();
      spawn.mockRestore();
    },
  );
});
