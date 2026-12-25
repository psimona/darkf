import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { chmodSync, existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { AgentFailure, type AgentStateDef, type DispatchInfo } from "../../core/index.ts";
import { handoffPath } from "./handoff.ts";
import { matchUsageLimit, opencodeRunner, readIncrementally, scanStepFinish } from "./opencode.ts";

function ndjson(events: unknown[]): string {
  return events.map((e) => JSON.stringify(e)).join("\n");
}

/** A stream that yields exactly `chunks`, as given — lets a test control
 *  chunk boundaries precisely (mid-line). */
function streamOf(chunks: string[]): ReadableStream<Uint8Array> {
  const encoder = new TextEncoder();
  let i = 0;
  return new ReadableStream({
    pull(controller) {
      if (i >= chunks.length) {
        controller.close();
        return;
      }
      controller.enqueue(encoder.encode(chunks[i++]));
    },
  });
}

/** Same, but splits raw bytes at `splitAt` — lets a test put a chunk
 *  boundary in the middle of a multi-byte UTF-8 character. */
function streamOfBytesSplitAt(text: string, splitAt: number): ReadableStream<Uint8Array> {
  const bytes = new TextEncoder().encode(text);
  const chunks = [bytes.slice(0, splitAt), bytes.slice(splitAt)];
  let i = 0;
  return new ReadableStream({
    pull(controller) {
      if (i >= chunks.length) {
        controller.close();
        return;
      }
      controller.enqueue(chunks[i++]!);
    },
  });
}

describe("scanStepFinish", () => {
  test("reports stepCount 0 and no session id on an empty stream", () => {
    const scan = scanStepFinish("");
    expect(scan.stepCount).toBe(0);
    expect(scan.sessionId).toBeUndefined();
    expect(scan.reason).toBeUndefined();
  });

  test("ignores lines that aren't step-finish or aren't parseable JSON", () => {
    const stdout = ndjson([
      { type: "message", part: { sessionID: "sess-x" } },
      { type: "step_finish", part: { reason: "stop", sessionID: "sess-1" } },
    ]);
    const scan = scanStepFinish(`not json\n${stdout}\n`);
    expect(scan.stepCount).toBe(1);
    expect(scan.sessionId).toBe("sess-1");
    expect(scan.reason).toBe("stop");
  });

  test("counts every step-finish event and keeps the LAST reason/sessionID seen", () => {
    const stdout = ndjson([
      { type: "step_finish", part: { reason: "tool-calls", sessionID: "sess-1" } },
      { type: "step_finish", part: { reason: "stop", sessionID: "sess-1" } },
      { type: "step_finish", part: { reason: "length" } }, // no sessionID on this one
    ]);
    const scan = scanStepFinish(stdout);
    expect(scan.stepCount).toBe(3);
    expect(scan.reason).toBe("length");
    // sessionID carries forward from the last event that had one.
    expect(scan.sessionId).toBe("sess-1");
  });

  test("reads a captured opencode 2.3.0 event: outer step_finish, inner part.type step-finish", () => {
    const captured =
      '{"type":"step_finish","timestamp":1795852863406,"sessionID":"ses_dded41c03ffe0K2HQarugg1jY8","part":{"id":"prt_2212c07ae001VpNCu4zfPKY2pA","sessionID":"ses_dded41c03ffe0K2HQarugg1jY8","messageID":"msg_2212be8c80010pl7Mc2TCmrkp5","type":"step-finish","reason":"tool-calls","cost":0,"tokens":{"input":11196,"output":106,"reasoning":93,"cache":{"read":0,"write":0}}}}';
    const scan = scanStepFinish(captured);
    expect(scan.stepCount).toBe(1);
    expect(scan.sessionId).toBe("ses_dded41c03ffe0K2HQarugg1jY8");
    expect(scan.reason).toBe("tool-calls");
    // Agent usage (REQ-16): the step's tokens and cost ride the scan —
    // cached input is cache read + cache write.
    expect(scan.usage).toEqual({
      inputTokens: 11196,
      outputTokens: 106,
      reasoningTokens: 93,
      cachedInputTokens: 0,
      costUsd: 0,
    });
  });

  test("sums the usage of every step-finish event, per field", () => {
    const stdout = ndjson([
      {
        type: "step_finish",
        part: {
          reason: "tool-calls",
          cost: 0.01,
          tokens: { input: 100, output: 10, reasoning: 4, cache: { read: 40, write: 2 } },
        },
      },
      {
        type: "step_finish",
        part: {
          reason: "stop",
          cost: 0.02,
          tokens: { input: 300, output: 30, reasoning: 0, cache: { read: 60, write: 0 } },
        },
      },
    ]);
    const scan = scanStepFinish(stdout);
    expect(scan.usage).toEqual({
      inputTokens: 400,
      outputTokens: 40,
      reasoningTokens: 4,
      cachedInputTokens: 102,
      costUsd: 0.03,
    });
  });

  test("usage is undefined when no step-finish part carries token counts", () => {
    const stdout = ndjson([
      { type: "step_finish", part: { reason: "stop", sessionID: "sess-1" } },
      { type: "step_finish", part: { reason: "stop", tokens: { input: 1 } } }, // no output
    ]);
    const scan = scanStepFinish(stdout);
    expect(scan.stepCount).toBe(2);
    expect(scan.usage).toBeUndefined();
  });

  test("stepCount is the positive-evidence gate: zero means no session id should ever be attached", () => {
    // No step-finish at all — e.g. the process died before any turn
    // completed. A caller must not attach `sessionId` in this case even if
    // one happened to be present on a non-step-finish event.
    const stdout = ndjson([{ type: "message", part: { sessionID: "sess-ghost" } }]);
    const scan = scanStepFinish(stdout);
    expect(scan.stepCount).toBe(0);
    expect(scan.sessionId).toBeUndefined();
  });
});

describe("readIncrementally", () => {
  test("returns the full text unchanged, equivalent to reading the stream whole", async () => {
    const text = "line one\nline two\nline three\n";
    const full = await readIncrementally(streamOf([text]), () => {});
    expect(full).toBe(text);
  });

  test("calls onLine once per line, in order, as they arrive — not all at once at the end", async () => {
    const seen: string[] = [];
    const full = await readIncrementally(
      streamOf(["line one\nli", "ne two\n", "line three\n"]),
      (line) => seen.push(line),
    );
    expect(seen).toEqual(["line one", "line two", "line three"]);
    expect(full).toBe("line one\nline two\nline three\n");
  });

  test("flushes an unterminated trailing line once the stream ends", async () => {
    const seen: string[] = [];
    const full = await readIncrementally(streamOf(["line one\nno newline here"]), (line) =>
      seen.push(line),
    );
    expect(seen).toEqual(["line one", "no newline here"]);
    expect(full).toBe("line one\nno newline here");
  });

  test("an empty stream produces no lines and empty text", async () => {
    const seen: string[] = [];
    const full = await readIncrementally(streamOf([]), (line) => seen.push(line));
    expect(seen).toEqual([]);
    expect(full).toBe("");
  });

  test("decodes a multi-byte UTF-8 character split across a chunk boundary", async () => {
    // "café\n" — "é" is 2 bytes (0xC3 0xA9); split the stream mid-character.
    const text = "café\n";
    const bytes = new TextEncoder().encode(text);
    const splitAt = bytes.length - 2; // inside "é"'s 2-byte sequence
    const seen: string[] = [];
    const full = await readIncrementally(streamOfBytesSplitAt(text, splitAt), (line) =>
      seen.push(line),
    );
    expect(full).toBe(text);
    expect(seen).toEqual(["café"]);
  });
});

// --- usage-limit-backoff (docs/specs/_built/usage-limit-backoff/spec.md) ---

describe("matchUsageLimit", () => {
  test("matches the captured usage-limit line, case-insensitively, returning the line itself", () => {
    const captured = "Usage limit reached for 5 hour. Your limit will reset at 2026-11-01 06:58:19";
    expect(matchUsageLimit(`${captured}\n`, "")).toBe(captured);
    expect(matchUsageLimit("", "USAGE LIMIT EXHAUSTED — retry later\n")).toBe(
      "USAGE LIMIT EXHAUSTED — retry later",
    );
  });

  test("matches the full conservative marker set: rate limit, limit exceeded, 429", () => {
    expect(matchUsageLimit("rate limit exceeded for org\n", "")).toBe(
      "rate limit exceeded for org",
    );
    expect(matchUsageLimit("", "limit exceeded: reduce your request rate\n")).toBe(
      "limit exceeded: reduce your request rate",
    );
    expect(matchUsageLimit("HTTP 429: too many requests\n", "")).toBe(
      "HTTP 429: too many requests",
    );
  });

  test("scans stderr first, then stdout, returning the first matched line", () => {
    expect(matchUsageLimit("first stderr rate limit\n", "second stdout usage limit\n")).toBe(
      "first stderr rate limit",
    );
    expect(matchUsageLimit("", "stdout usage limit\n")).toBe("stdout usage limit");
  });

  test("never matches an agent-authored JSON line, even when its text contains a marker", () => {
    const json = JSON.stringify({
      type: "message",
      part: { text: "the agent mused about the usage limit" },
    });
    expect(matchUsageLimit("", json)).toBeUndefined();
    expect(matchUsageLimit(`${json}\nplain usage limit line\n`, "")).toBe("plain usage limit line");
  });

  test("an ordinary non-limit API error does not match", () => {
    expect(matchUsageLimit("opencode: API error 500: backend exploded\n", "")).toBeUndefined();
    expect(matchUsageLimit("", '{"type":"step_finish","part":{"reason":"stop"}}')).toBeUndefined();
  });
});

// Runner-level classification and resume paths. A fake `opencode` binary
// stands in for the real CLI: it records argv (NUL-separated, prompts contain
// newlines), emits NDJSON, optionally writes the handoff file, and exits with
// a scripted code — so `Bun.spawn` runs unmocked. `Bun.which` is mocked to
// resolve it: it snapshots PATH at process start, so mutating the env at
// test time has no effect.
describe("opencodeRunner usage-limit classification + resume", () => {
  let fakeDir: string;
  let realWhich: typeof Bun.which;

  beforeAll(() => {
    fakeDir = mkdtempSync(join(tmpdir(), "darkf-opencode-fake-"));
    realWhich = Bun.which;
    Bun.which = ((bin: string) =>
      bin === "opencode" ? join(fakeDir, "opencode") : realWhich(bin)) as typeof Bun.which;
  });

  afterAll(() => {
    Bun.which = realWhich;
    rmSync(fakeDir, { recursive: true, force: true });
  });

  const RUN_ID = "f1e2d3c4-1111-4222-8333-444455556666";
  const def: AgentStateDef = {
    type: "agent",
    prompt: "FRESH-PROMPT-MARKER do the task",
    agent: { model: "test-model" },
  };

  /** Installs a scripted fake binary and a per-test scratch root. The
   *  builder receives the root and the argv log path, both baked into the
   *  script text. */
  function install(build: (root: string, argvFile: string) => string): {
    root: string;
    argvFile: string;
  } {
    const root = mkdtempSync(join(tmpdir(), "darkf-opencode-run-"));
    const argvFile = join(root, "argv.bin");
    writeFileSync(join(fakeDir, "opencode"), `#!/bin/sh\n${build(root, argvFile)}\n`);
    chmodSync(join(fakeDir, "opencode"), 0o755);
    return { root, argvFile };
  }

  function readArgv(argvFile: string): string[] {
    return readFileSync(argvFile, "utf8")
      .split("\0")
      .filter((arg) => arg.length > 0);
  }

  /** The visit's handoff folder under a scratch root — what `info.dirs.handoff` carries. */
  function handoffDirOf(root: string): string {
    return join(root, ".darkf", "run", RUN_ID, "record", "handoff");
  }

  function info(root: string, over: Partial<DispatchInfo> = {}): DispatchInfo {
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
      ...over,
    };
  }

  function successScript(root: string, argvFile: string, sessionId: string): string {
    const handoffFile = handoffPath(handoffDirOf(root), 1, "N", 1);
    return [
      `printf '%s\\0' "$@" > "${argvFile}"`,
      `echo '{"type":"step_finish","part":{"reason":"stop","sessionID":"${sessionId}"}}'`,
      `mkdir -p "$(dirname "${handoffFile}")"`,
      `echo '{"event":"ok"}' > "${handoffFile}"`,
    ].join("\n");
  }

  test("opencode run receives no backplane token", async () => {
    const tokenFile = (root: string) => join(root, "token.txt");
    const { root } = install((root, argvFile) =>
      [
        `if [ -n "$DARKF_BACKPLANE_TOKEN" ]; then printf '%s' "$DARKF_BACKPLANE_TOKEN" > "${tokenFile(root)}"; else printf 'hidden' > "${tokenFile(root)}"; fi`,
        successScript(root, argvFile, "sess-env"),
      ].join("\n"),
    );
    const saved = process.env.DARKF_BACKPLANE_TOKEN;
    process.env.DARKF_BACKPLANE_TOKEN = "opencode-secret-token";
    try {
      const result = await opencodeRunner.run("N", def, {}, info(root));
      expect(result.event).toBe("ok");
      expect(readFileSync(tokenFile(root), "utf8")).toBe("hidden");
    } finally {
      if (saved === undefined) delete process.env.DARKF_BACKPLANE_TOKEN;
      else process.env.DARKF_BACKPLANE_TOKEN = saved;
      rmSync(root, { recursive: true, force: true });
    }
  });

  test("a non-zero exit with the captured limit message classifies usage-limit, with the evidence-gated session id", async () => {
    const { root } = install((_root, _argvFile) =>
      [
        `echo 'Usage limit reached for 5 hour. Your limit will reset at 2026-11-01 06:58:19' 1>&2`,
        `echo '{"type":"step_finish","part":{"reason":"stop","sessionID":"sess-wall"}}'`,
        `exit 3`,
      ].join("\n"),
    );

    let thrown: unknown;
    try {
      await opencodeRunner.run("N", def, {}, info(root));
    } catch (err) {
      thrown = err;
    }

    expect(thrown).toBeInstanceOf(AgentFailure);
    const failure = thrown as AgentFailure;
    expect(failure.crashReason).toEqual({
      kind: "usage-limit",
      detail: "Usage limit reached for 5 hour. Your limit will reset at 2026-11-01 06:58:19",
    });
    expect(failure.agentSessionId).toBe("sess-wall");
    rmSync(root, { recursive: true, force: true });
  });

  test("a non-zero exit with a non-limit API error stays runner-error", async () => {
    const { root } = install((_root, _argvFile) =>
      [`echo 'API error: 500 backend exploded' 1>&2`, `exit 1`].join("\n"),
    );

    let thrown: unknown;
    try {
      await opencodeRunner.run("N", def, {}, info(root));
    } catch (err) {
      thrown = err;
    }

    expect(thrown).toBeInstanceOf(AgentFailure);
    const failure = thrown as AgentFailure;
    expect(failure.crashReason).toEqual({
      kind: "runner-error",
      error: expect.stringContaining("500 backend exploded"),
    });
    rmSync(root, { recursive: true, force: true });
  });

  async function failWith(script: string): Promise<AgentFailure> {
    const { root } = install(() => script);
    let thrown: unknown;
    try {
      await opencodeRunner.run("N", def, {}, info(root));
    } catch (err) {
      thrown = err;
    }
    rmSync(root, { recursive: true, force: true });
    expect(thrown).toBeInstanceOf(AgentFailure);
    return thrown as AgentFailure;
  }

  const errorEvent = (type: string, message: string, status?: number) =>
    `echo '${JSON.stringify({ type: "error", sessionID: "ses_1", error: { type, message, ...(status ? { status } : {}) } })}'\nexit 1`;

  test("captured provider.auth event: message in the crash reason, runner-error", async () => {
    const failure = await failWith(
      `echo '{"type":"step_start"}'\n${errorEvent("provider.auth", "This API key has expired.", 401)}`,
    );
    expect(failure.crashReason).toEqual({
      kind: "runner-error",
      error: "opencode exited 1: provider.auth (401): This API key has expired.",
    });
  });

  test("captured provider.no-route event: message in the crash reason, runner-error", async () => {
    const failure = await failWith(errorEvent("provider.no-route", "Model unavailable: foo"));
    expect(failure.crashReason).toEqual({
      kind: "runner-error",
      error: "opencode exited 1: provider.no-route: Model unavailable: foo",
    });
  });

  for (const type of [
    "provider.quota",
    "provider.rate-limit",
    "provider.go-limit",
    "provider.chatgpt-limit",
    "provider.chatgpt-workspace-limit",
    "provider.budget-limit",
  ]) {
    test(`${type} error event classifies usage-limit`, async () => {
      const failure = await failWith(
        `echo '{"type":"step_finish","part":{"reason":"stop","sessionID":"sess-q"}}'\n${errorEvent(type, "Plan exhausted, wait.")}`,
      );
      expect(failure.crashReason).toEqual({ kind: "usage-limit", detail: "Plan exhausted, wait." });
      expect(failure.agentSessionId).toBe("sess-q");
    });
  }

  for (const type of ["provider.free-limit", "provider.model-budget-limit", "provider.mystery"]) {
    test(`${type} error event does not wait`, async () => {
      const failure = await failWith(errorEvent(type, "usage limit hit, switch models"));
      expect(failure.crashReason?.kind).toBe("runner-error");
    });
  }

  test("an untyped error event with a limit marker classifies usage-limit", async () => {
    const failure = await failWith(
      `echo '{"type":"error","error":{"message":"Usage limit reached for 5 hour."}}'\nexit 1`,
    );
    expect(failure.crashReason).toEqual({
      kind: "usage-limit",
      detail: "Usage limit reached for 5 hour.",
    });
  });

  test("a non-error JSON event mentioning a limit never matches on a non-zero exit", async () => {
    const failure = await failWith(
      `echo '{"type":"text","part":{"text":"usage limit reached"}}'\nexit 1`,
    );
    expect(failure.crashReason?.kind).toBe("runner-error");
  });

  test("an exit-0 + missing-handoff output with a limit string inside an agent JSON line stays handoff-missing", async () => {
    const { root } = install((_root, _argvFile) =>
      [
        `echo '{"type":"message","part":{"text":"note to self: mind the usage limit"}}'`,
        `exit 0`,
      ].join("\n"),
    );

    let thrown: unknown;
    try {
      await opencodeRunner.run("N", def, {}, info(root));
    } catch (err) {
      thrown = err;
    }

    expect(thrown).toBeInstanceOf(AgentFailure);
    expect((thrown as AgentFailure).crashReason).toEqual({ kind: "handoff-missing" });
    rmSync(root, { recursive: true, force: true });
  });

  test("resume: previousFailure usage-limit + agentSessionId dispatches -s and the continuation prompt, not the fresh prompt", async () => {
    const { root, argvFile } = install((dir, argv) => successScript(dir, argv, "sess-9"));

    const result = await opencodeRunner.run("N", def, {}, {
      ...info(root),
      previousFailure: { kind: "usage-limit", detail: "Usage limit reached for 5 hour." },
      agentSessionId: "sess-9",
    } as DispatchInfo);

    expect(result).toEqual({ event: "ok", agentSessionId: "sess-9" });
    const argv = readArgv(argvFile);
    expect(argv).toContain("-s");
    expect(argv).toContain("sess-9");
    const prompt = argv.at(-1)!;
    expect(prompt).toContain("A provider usage limit interrupted your previous turn.");
    expect(prompt).toContain("Continue where you left off.");
    // The handoff contract text still closes the continuation prompt...
    expect(prompt).toContain("write your result as JSON to this exact path");
    // ...and the full fresh prompt is NOT replayed.
    expect(prompt).not.toContain("FRESH-PROMPT-MARKER");
    rmSync(root, { recursive: true, force: true });
  });

  test("resume without a session id (no persisted evidence) dispatches fresh, without -s", async () => {
    const { root, argvFile } = install((dir, argv) => successScript(dir, argv, "sess-unused"));

    const result = await opencodeRunner.run("N", def, {}, {
      ...info(root),
      previousFailure: { kind: "usage-limit", detail: "Usage limit reached for 5 hour." },
    } as DispatchInfo);

    expect(result).toEqual({ event: "ok", agentSessionId: "sess-unused" });
    const argv = readArgv(argvFile);
    expect(argv).not.toContain("-s");
    const prompt = argv.at(-1)!;
    // The fresh prompt path, unchanged.
    expect(prompt).toContain("FRESH-PROMPT-MARKER");
    expect(prompt).not.toContain("Continue where you left off");
    rmSync(root, { recursive: true, force: true });
  });

  test("success: the steps' summed usage rides the returned NodeResult, no usage file is written (REQ-16)", async () => {
    const { root } = install((dir, _argvFile) => {
      const handoffFile = handoffPath(handoffDirOf(dir), 1, "N", 1);
      return [
        `echo '{"type":"step_finish","part":{"reason":"tool-calls","sessionID":"sess-u","cost":0.01,"tokens":{"input":100,"output":10,"reasoning":4,"cache":{"read":40,"write":2}}}}'`,
        `echo '{"type":"step_finish","part":{"reason":"stop","sessionID":"sess-u","cost":0.02,"tokens":{"input":300,"output":30,"reasoning":0,"cache":{"read":60,"write":0}}}}'`,
        `mkdir -p "$(dirname "${handoffFile}")"`,
        `echo '{"event":"ok"}' > "${handoffFile}"`,
      ].join("\n");
    });

    const result = await opencodeRunner.run("N", def, {}, info(root));

    expect(result).toEqual({
      event: "ok",
      agentSessionId: "sess-u",
      usage: {
        inputTokens: 400,
        outputTokens: 40,
        reasoningTokens: 4,
        cachedInputTokens: 102,
        costUsd: 0.03,
      },
    });
    // There is no usage file (REQ-16): the run directory holds no `usage/` folder.
    expect(existsSync(join(root, ".darkf", "run", RUN_ID, "usage"))).toBe(false);
    rmSync(root, { recursive: true, force: true });
  });
});
